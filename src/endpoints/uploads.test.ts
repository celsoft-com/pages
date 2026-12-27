import { createHash } from "node:crypto";
import { testApp } from "@celsoft/platform/testing";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as store from "../store";
import app from "../worker";

// How many files are stored before storage fails, as it can partway through a batch.
let storesBefore = Infinity;
vi.mock("../store", async (original) => {
  const real = await original<typeof store>();
  return { ...real, newAssetFile: () => (storesBefore-- > 0 ? real.newAssetFile() : "../storage-is-down") };
});

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  storesBefore = Infinity;
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

interface Sent {
  path: string;
  type: string;
  body: string;
}

// A soundscape: a script, the JSON naming its sounds, pictures and audio, each holding which take it is.
const TYPES: [string, string][] = [
  ["player.js", "text/javascript"],
  ["scenes.json", "application/json"],
  ["style.css", "text/css"],
  ["cover.jpg", "image/jpeg"],
  ["icons/play.svg", "image/svg+xml"],
  ["audio/wind.mp3", "audio/mpeg"],
  ["audio/rain.ogg", "audio/ogg"],
  ["audio/door.wav", "audio/wav"],
  ["clip.mp4", "video/mp4"],
  ["notes.pdf", "application/pdf"],
];
const batch = (take: string, folder = "/sound"): Sent[] =>
  TYPES.map(([name, type]) => ({ path: `${folder}/${name}`, type, body: `${name} ${take}` }));

type Who = typeof owner;

async function tool(who: Who, name: string, args: object) {
  const { result, error } = (await t.as(who).mcp("tools/call", { name, arguments: args })) as any;
  expect(error).toBeUndefined();
  const text = result.content[0].text as string;
  return result.isError ? { refused: text } : JSON.parse(text);
}

// What a client's shell does: create the uploads, then curl -T each to its URL.
async function sendAhead(who: Who, files: Sent[]): Promise<{ upload: string }[]> {
  const { uploads } = await tool(who, "create_upload", {
    files: files.map(({ path, type, body }) => ({
      name: path.split("/").pop(),
      type,
      bytes: Buffer.byteLength(body),
      sha256: createHash("sha256").update(body).digest("hex"),
    })),
  });
  for (const [i, { url }] of uploads.entries()) {
    const { pathname, search } = new URL(url);
    const body = files[i].body;
    const put = await t.fetch(pathname + search, { method: "PUT", headers: { "content-length": `${Buffer.byteLength(body)}` }, body });
    expect(put.status).toBe(200);
  }
  return uploads.map(({ upload }: { upload: string }) => ({ upload }));
}

const publish = async (who: Who, files: Sent[]) =>
  tool(who, "upload_asset", { files: await sendAhead(who, files), paths: files.map((file) => file.path) });

const served = async (files: Sent[], from = "/assets") =>
  Promise.all(files.map(async ({ path }) => (await t.as(owner).fetch(`${from}${path}`)).text()));
const bodies = (files: Sent[]) => files.map((file) => file.body);
const storedFiles = async () => (await t.files.list("asset-files")).files.length;

describe("a batch of files sent ahead", () => {
  it("is served, each with its declared type", async () => {
    const files = batch("one");
    const reply = await publish(owner, files);
    expect(reply.files.map((file: { path: string }) => file.path)).toEqual(files.map((file) => file.path));
    for (const { path, type, body } of files) {
      const response = await t.fetch(`/assets${path}`);
      expect([response.status, response.headers.get("content-type"), await response.text()], path).toEqual([200, type, body]);
    }
  });

  it("replaces every file or none, and leaves no bytes behind", async () => {
    await publish(owner, batch("one"));
    expect(await storedFiles()).toBe(10);
    storesBefore = 9;
    expect(await publish(owner, batch("two"))).toHaveProperty("refused");
    expect(await served(batch("one"))).toEqual(bodies(batch("one")));
    expect(await storedFiles()).toBe(10);

    storesBefore = Infinity;
    expect(await publish(owner, batch("three"))).not.toHaveProperty("refused");
    expect(await served(batch("three"))).toEqual(bodies(batch("three")));
    await vi.waitFor(async () => expect(await storedFiles()).toBe(10));
  });

  it("can be published again with the same uploads after a failure", async () => {
    const files = batch("one");
    const sent = await sendAhead(owner, files);
    const args = { files: sent, paths: files.map((file) => file.path) };
    storesBefore = 4;
    expect(await tool(owner, "upload_asset", args)).toHaveProperty("refused");
    storesBefore = Infinity;
    expect(await tool(owner, "upload_asset", args)).not.toHaveProperty("refused");
    expect(await served(files)).toEqual(bodies(files));
  });

  it("is never seen half changed while it goes live", async () => {
    // Takes of different lengths, so one listing shows which take each file is from.
    const takes = ["one", "three"].map((take) => batch(take));
    await publish(owner, takes[0]);
    const sent = await sendAhead(owner, takes[1]);
    let done = false;
    const publishing = tool(owner, "upload_asset", { files: sent, paths: takes[1].map((file) => file.path) }).finally(() => (done = true));
    const sizes = (files: Sent[]) => Object.fromEntries(files.map((file) => [file.path, Buffer.byteLength(file.body)]));
    let switched = false;
    let looks = 0;
    while (!done || looks < 3) {
      const { assets } = (await t.as(owner).call("list_assets", {})) as any;
      const seen = Object.fromEntries(assets.map((file: { path: string; bytes: number }) => [file.path, file.bytes]));
      const isNew = seen["/sound/scenes.json"] === sizes(takes[1])["/sound/scenes.json"];
      expect(seen).toEqual(sizes(takes[isNew ? 1 : 0]));
      // Once one new file is served, every file read after it is new too.
      const contents = await served(takes[0], "/preview-assets");
      if (switched || isNew) expect(contents).toEqual(bodies(takes[1]));
      switched ||= isNew;
      looks++;
    }
    expect(await publishing).not.toHaveProperty("refused");
    expect(await served(takes[1])).toEqual(bodies(takes[1]));
  });

  it("goes in over the API as form data too", async () => {
    const files = batch("one");
    await t.as(owner).call("upload_asset", {
      files: files.map(({ path, type, body }) => new File([body], path.split("/").pop()!, { type })),
      paths: files.map((file) => file.path),
    } as never);
    expect(await served(files)).toEqual(bodies(files));
  });

  it("stays private under a private path and hidden under a page never published", async () => {
    await t.as(owner).call("publish_page", { path: "/trip", title: "Trip", content: "Hi" } as never);
    await t.as(owner).call("set_privacy", { path: "/trip", private: true } as never);
    await t.as(owner).call("publish_page", { path: "/soon", title: "Soon", content: "Hi", draft: true } as never);
    const files = [batch("one", "/trip")[0], batch("one", "/soon")[1], batch("one", "/open")[2]];
    const reply = await publish(owner, files);
    expect(reply.files.map((file: object) => "preview_url" in file)).toEqual([false, true, false]);
    const statuses = await Promise.all(files.map(async (file) => (await t.fetch(`/assets${file.path}`)).status));
    expect(statuses).toEqual([404, 404, 200]);
    expect((await t.as(owner).fetch(`/assets${files[0].path}`)).status).toBe(200);
  });

  it("is refused whole when the caller cannot write one of its paths", async () => {
    const writer = await t.signUp("writer@example.com");
    await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${writer.id}::uuid, 3)`);
    await t.as(owner).call("set_privacy", { path: "/trip", private: true } as never);
    const files = [batch("one", "/open")[0], batch("one", "/trip")[1]];
    expect(await publish(writer, files)).toEqual({ refused: "You cannot put a file at /trip/scenes.json, so nothing was stored." });
    expect(await storedFiles()).toBe(0);
    expect(await publish(writer, [files[0]])).not.toHaveProperty("refused");
  });

  it("is refused when its paths are missing, repeated or out of order, and nothing is stored", async () => {
    const files = batch("one").slice(0, 2);
    const sent = await sendAhead(owner, files);
    const refusal = async (paths?: string[]) => (await tool(owner, "upload_asset", { files: sent, paths })).refused;
    expect(await refusal()).toMatch(/2 sent, 0 named/);
    expect(await refusal(["/a.js"])).toMatch(/2 sent, 1 named/);
    expect(await refusal(["/a.json", "/a.js"])).toMatch(/end differently/);
    expect(await tool(owner, "upload_asset", {})).toMatchObject({ refused: expect.stringMatching(/one file as file/) });
    expect(await storedFiles()).toBe(0);
    const twice = await sendAhead(owner, [files[0], files[0]]);
    expect((await tool(owner, "upload_asset", { files: twice, paths: ["/a.js", "/A.js"] })).refused).toMatch(/Two of these/);
    expect(await storedFiles()).toBe(0);
  });
});

describe("one file sent ahead", () => {
  it("goes to its path, or under a hash of its bytes without one", async () => {
    const [file] = batch("one");
    const [first, second] = [await sendAhead(owner, [file]), await sendAhead(owner, [file])];
    expect(await tool(owner, "upload_asset", { file: first[0], path: file.path })).toMatchObject({ path: file.path });
    const hashed = await tool(owner, "upload_asset", { file: second[0] });
    const sha256 = createHash("sha256").update(file.body).digest("hex");
    expect(new URL(hashed.url).pathname).toBe(`/assets/${sha256.slice(0, 32)}.js`);
    expect(await (await t.fetch(new URL(hashed.url).pathname)).text()).toBe(file.body);
  });

  it("says a file is too large in terms a client can pass on", async () => {
    const reply = await tool(owner, "create_upload", {
      files: [{ name: "trip.mp4", type: "video/mp4", bytes: 140 * 1024 * 1024, sha256: "0".repeat(64) }],
    });
    expect(reply.refused).toMatch(/trip\.mp4 is \d+ bytes; this app takes files of at most 104857600/);
  });
});

describe("moving and copying files", () => {
  const seed = () => publish(owner, batch("one"));

  it("moves a bundle without storing its bytes again", async () => {
    await seed();
    const before = (await t.files.list("asset-files")).files.map((file) => file.path).sort();
    await t.as(owner).call("move_bundle", { from: "/sound", to: "/noise", confirm: true } as never);
    expect(await served(batch("one", "/noise"))).toEqual(bodies(batch("one")));
    expect((await t.fetch("/preview-assets/sound/clip.mp4")).status).toBe(404);
    expect((await t.files.list("asset-files")).files.map((file) => file.path).sort()).toEqual(before);
  });

  it("copies to bytes of its own, which outlive the original", async () => {
    await seed();
    await t.as(owner).call("copy_asset", { from: "/sound/clip.mp4", to: "/copy.mp4" } as never);
    await t.as(owner).call("delete_asset", { path: "/sound/clip.mp4" } as never);
    expect(await (await t.fetch("/assets/copy.mp4")).text()).toBe("clip.mp4 one");
    expect(await storedFiles()).toBe(10);
  });

  it("drops the bytes a move or a delete leaves unused", async () => {
    await seed();
    await t.as(owner).call("move_asset", { from: "/sound/clip.mp4", to: "/sound/other.mp4" } as never);
    await publish(owner, [batch("two")[8]]);
    await t.as(owner).call("move_asset", { from: "/sound/clip.mp4", to: "/sound/other.mp4", overwrite: true } as never);
    expect(await (await t.fetch("/assets/sound/other.mp4")).text()).toBe("clip.mp4 two");
    expect(await storedFiles()).toBe(10);
    await t.as(owner).call("delete_bundle", { path: "/sound", confirm: true } as never);
    expect(await storedFiles()).toBe(0);
  });
});
