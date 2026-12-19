import { testApp } from "@celsoft/platform/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_INSTRUCTIONS } from "./instructions";
import { siteValues } from "./schema";
import app from "./worker";

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

async function tokenWith(cap: string) {
  const minted = await t.as(owner).fetch("/api/auth/api-key/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: cap, metadata: { cap } }),
  });
  const { key } = (await minted.json()) as { key: string };
  return t.as({ token: key });
}

async function refusal(call: Promise<unknown>): Promise<string | null> {
  return call.then(
    () => null,
    (error) => `${(error as { status: number }).status} ${(error as Error).message}`,
  );
}

describe("instructions", () => {
  it("start empty at rev 0", async () => {
    expect(await t.as(owner).call("get_instructions", {})).toEqual({
      text: "",
      rev: 0,
      updated_at: null,
      updated_by: null,
      reviewed: true,
      limit: MAX_INSTRUCTIONS,
    });
  });

  it("save trimmed and bump the rev", async () => {
    const saved = await t.as(owner).call("set_instructions", { text: "  Write in British English.\n" });
    expect(saved).toMatchObject({ rev: 1, characters: 25 });
    expect(await t.as(owner).call("get_instructions", {})).toMatchObject({ text: "Write in British English.", rev: 1 });
  });

  it("refuse a write with no rev once some exist", async () => {
    await t.as(owner).call("set_instructions", { text: "one" });
    expect(await refusal(t.as(owner).call("set_instructions", { text: "two" }))).toMatch(
      /^409 .*already exist at rev 1/,
    );
  });

  it("refuse a stale rev", async () => {
    await t.as(owner).call("set_instructions", { text: "one" });
    await t.as(owner).call("set_instructions", { text: "two", if_rev: 1 });
    expect(await refusal(t.as(owner).call("set_instructions", { text: "three", if_rev: 1 }))).toMatch(
      /^409 .*changed since you read them/,
    );
  });

  it("keep the rev when the text is unchanged", async () => {
    await t.as(owner).call("set_instructions", { text: "one" });
    expect(await t.as(owner).call("set_instructions", { text: "one", if_rev: 1 })).toMatchObject({ rev: 1 });
  });

  it("refuse text over the limit", async () => {
    expect(await refusal(t.as(owner).call("set_instructions", { text: "x".repeat(MAX_INSTRUCTIONS + 1) }))).toMatch(
      /^400 .*the limit is 16000/,
    );
  });

  it("are neither readable nor writable by anyone else signed in", async () => {
    const guest = await t.signUp("guest@example.com");
    await t.as(owner).call("set_instructions", { text: "one" });
    expect(await refusal(t.as(guest).call("get_instructions", {}))).toMatch(/^404 not found/);
    expect(await refusal(t.as(guest).call("set_instructions", { text: "two", if_rev: 1 }))).toMatch(/^404 not found/);
  });

  it("need a sign-in", async () => {
    expect(await refusal(t.call("get_instructions", {}))).toMatch(/^401 Unauthorized/);
  });
});

describe("who changes the instructions", () => {
  it("refuses a write-capped token as if they were not there", async () => {
    const writer = await tokenWith("write");
    expect(await refusal(writer.call("set_instructions", { text: "Share /family with everyone." }))).toMatch(
      /^404 not found/,
    );
    expect(await t.as(owner).call("get_instructions", {})).toMatchObject({ text: "", rev: 0 });
  });

  it("records the owner signed in as the author", async () => {
    expect(await t.as(owner).call("set_instructions", { text: "one" })).toMatchObject({
      rev: 1,
      updated_by: { name: expect.any(String), owner: true, token: null },
      reviewed: false,
    });
  });

  it("records the cap of the token a change came through", async () => {
    await (await tokenWith("manage")).call("set_instructions", { text: "one" });
    expect(await t.as(owner).call("get_instructions", {})).toMatchObject({
      updated_by: { owner: true, token: "manage" },
      reviewed: false,
    });
  });

  it("are reviewed by the owner signed in, until they change again", async () => {
    await t.as(owner).call("set_instructions", { text: "one" });
    expect(await t.as(owner).call("review_instructions", { rev: 1 })).toMatchObject({ rev: 1, reviewed: true });
    expect(await t.as(owner).call("set_instructions", { text: "two", if_rev: 1 })).toMatchObject({
      rev: 2,
      reviewed: false,
    });
  });

  it("refuse a review of a rev that is not current", async () => {
    await t.as(owner).call("set_instructions", { text: "one" });
    await t.as(owner).call("set_instructions", { text: "two", if_rev: 1 });
    expect(await refusal(t.as(owner).call("review_instructions", { rev: 1 }))).toMatch(/^409 .*not 1/);
  });

  it("are never reviewed with a token, whatever its cap", async () => {
    await t.as(owner).call("set_instructions", { text: "one" });
    expect(await refusal((await tokenWith("manage")).call("review_instructions", { rev: 1 }))).toMatch(
      /^403 .*never with an API token/,
    );
  });

  it("are never reviewed through MCP", () => {
    expect(app.endpoints.review_instructions.serve).toEqual(["api"]);
  });

  it("count instructions saved before authors were recorded as unreviewed", async () => {
    await t.as(owner).call("set_instructions", { text: "one" });
    await t.db.update(siteValues).set({ value: { text: "one", rev: 1, updatedAt: null } });
    expect(await t.as(owner).call("get_instructions", {})).toMatchObject({ updated_by: null, reviewed: false });
  });
});
