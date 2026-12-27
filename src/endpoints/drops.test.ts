import { createHash } from "node:crypto";
import { testApp } from "@celsoft/platform/testing";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "../worker";

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

type Who = typeof owner;

async function tool(who: Who, name: string, args: object) {
  const { result } = (await t.as(who).mcp("tools/call", { name, arguments: args })) as any;
  const text = result.content[0].text as string;
  return result.isError ? { refused: text } : JSON.parse(text);
}

async function link(who = owner): Promise<{ url: string; drop: string; key: string }> {
  const made = await tool(who, "create_drop_link", { purpose: "The video for your trip page" });
  return { ...made, drop: made.url.split("/").pop() };
}
const writer = async () => {
  const who = await t.signUp("writer@example.com");
  await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${who.id}::uuid, 3)`);
  return who;
};

const post = (who: Who, path: string, body: object) =>
  t.as(who).fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// What the page's script does with one file.
async function add(who: Who, drop: string, name: string, type: string, body: string) {
  const bytes = Buffer.byteLength(body);
  const sha256 = createHash("sha256").update(body).digest("hex");
  const created = await post(who, "/api/platform/uploads", { files: [{ name, type, bytes, sha256 }] });
  const { upload, url } = ((await created.json()) as any).uploads[0];
  const { pathname, search } = new URL(url);
  await t.fetch(pathname + search, { method: "PUT", headers: { "content-length": `${bytes}` }, body });
  return post(who, `/api/v1/drops/${drop}/files`, { upload, name, type, bytes });
}

const status = async (who: Who, drop: string) => (await t.as(who).fetch(`/api/v1/drops/${drop}`)).status;

describe("a drop link", () => {
  it("takes files in the browser, which the client then publishes where it was asked to", async () => {
    const { url, drop, key } = await link();
    expect(new URL(url).pathname).toBe(`/drop/${drop}`);
    expect(await (await t.as(owner).fetch(`/api/v1/drops/${drop}`)).json()).toMatchObject({
      purpose: "The video for your trip page",
      added: 0,
      max_bytes: 104857600,
    });
    expect(await (await add(owner, drop, "IMG 0042.MOV", "video/quicktime", "waves")).json()).toEqual({ added: 1 });
    expect(await (await add(owner, drop, "IMG 0043.JPG", "image/jpeg", "beach")).json()).toEqual({ added: 2 });
    expect(((await t.as(owner).call("list_assets", {})) as any).assets).toEqual([]);

    const dropped = await tool(owner, "get_dropped_files", { key });
    expect(dropped).toMatchObject({ purpose: "The video for your trip page", expired: [], files: [{ name: "IMG 0042.MOV", bytes: 5 }, { name: "IMG 0043.JPG" }] });
    const reply = await tool(owner, "upload_asset", {
      files: dropped.files.map(({ upload }: { upload: string }) => ({ upload })),
      paths: ["/trip/arrival.mov", "/trip/beach.jpg"],
    });
    expect(reply.files).toMatchObject([{ path: "/trip/arrival.mov", filename: "IMG 0042.MOV" }, { path: "/trip/beach.jpg" }]);
    const video = await t.fetch("/assets/trip/arrival.mov");
    expect([video.headers.get("content-type"), await video.text()]).toEqual(["video/quicktime", "waves"]);
  });

  it("is refused to another signed-in user, to read or to add to, and never says what it holds", async () => {
    const other = await writer();
    const { drop, key } = await link();
    expect(await status(owner, drop)).toBe(200);
    const refused = await t.as(other).fetch(`/api/v1/drops/${drop}`);
    const unknown = await t.as(other).fetch("/api/v1/drops/0199d1f0-0000-7000-8000-000000000000");
    expect([refused.status, await refused.text()]).toEqual([unknown.status, await unknown.text()]);
    expect(refused.status).toBe(404);
    expect((await add(other, drop, "a.txt", "text/plain", "a")).status).toBe(404);
    expect(await tool(other, "get_dropped_files", { key })).toHaveProperty("refused");
    // Being the right user is not enough without the key, and the link's own id is not it.
    expect(await tool(owner, "get_dropped_files", { key: drop })).toHaveProperty("refused");
    expect((await tool(owner, "get_dropped_files", { key })).files).toEqual([]);
    expect((await t.fetch(`/api/v1/drops/${drop}`)).status).toBe(401);
  });

  it("is refused once it expires, and goes when the next is made", async () => {
    const { drop, key } = await link();
    await add(owner, drop, "a.txt", "text/plain", "a");
    await t.db.execute(sql`update drops set expires_at = now() - interval '1 minute'`);
    expect(await status(owner, drop)).toBe(404);
    expect((await add(owner, drop, "b.txt", "text/plain", "b")).status).toBe(404);
    // What was added in time can still be published.
    expect((await tool(owner, "get_dropped_files", { key })).files).toMatchObject([{ name: "a.txt" }]);
    await t.db.execute(sql`update drops set expires_at = now() - interval '61 minutes'`);
    await link();
    expect(await tool(owner, "get_dropped_files", { key })).toHaveProperty("refused");
  });

  it("tells the client which files waited too long to publish", async () => {
    const { drop, key } = await link();
    await add(owner, drop, "old.txt", "text/plain", "a");
    const hoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    await t.db.execute(sql`update drops set files = jsonb_set(files, '{0,addedAt}', to_jsonb(${hoursAgo}::text))`);
    expect(await tool(owner, "get_dropped_files", { key })).toMatchObject({ files: [], expired: ["old.txt"] });
  });

  it("gives nobody another's file by an id they recorded", async () => {
    const other = await writer();
    const { drop, key } = await link();
    await add(owner, drop, "a.txt", "text/plain", "mine");
    const [{ upload }] = (await tool(owner, "get_dropped_files", { key })).files;
    const { drop: theirs } = await link(other);
    await post(other, `/api/v1/drops/${theirs}/files`, { upload, name: "a.txt", type: "text/plain", bytes: 4 });
    expect(await tool(other, "upload_asset", { file: { upload }, path: "/stolen.txt" })).toHaveProperty("refused");
    expect((await t.fetch("/assets/stolen.txt")).status).toBe(404);
  });
});

// A script in a stored page runs as whoever is reading it, on this origin, and can call the API as them. Nothing
// there may tell it which files they handed to Claude, or give it the key to ask, or it could publish them itself.
describe("what a script on the site can reach", () => {
  it("is no tool or address that names a dropped file or its upload", async () => {
    const { drop } = await link();
    await add(owner, drop, "secret-plan.pdf", "application/pdf", "x");
    for (const name of ["get_dropped_files", "create_drop_link"])
      for (const method of ["GET", "POST"])
        expect((await t.as(owner).fetch(`/api/v1/${name}`, { method })).status, `${method} ${name}`).toBe(404);
    const answers = await Promise.all(
      ["", "/files"].map(async (rest) => (await t.as(owner).fetch(`/api/v1/drops/${drop}${rest}`)).text()),
    );
    for (const answer of answers) expect(answer).not.toMatch(/secret-plan|"upload"/);
    expect((await t.as(owner).fetch("/api/v1/drops")).status).toBe(404);
    expect((await t.as(owner).fetch("/mcp", { method: "POST" })).status).toBe(401);
  });
});

describe("the drop page", () => {
  it("is one shell for everyone, which no page can frame or script", async () => {
    const { drop, key } = await link();
    const page = await t.fetch(`/drop/${drop}`);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(await (await t.as(owner).fetch("/drop/anything")).text()).toBe(html);
    expect(html).not.toContain("trip page");
    const policy = page.headers.get("content-security-policy")!;
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).toMatch(/script-src \S+\/admin\/assets\/;/);
    expect(policy).not.toContain("unsafe");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    for (const [, src] of html.matchAll(/(?:src|href)="([^"]+\/admin\/assets\/[^"]+)"/g))
      expect((await t.fetch(new URL(src).pathname)).status, src).toBe(200);
  });

  // A form is all another site's page can post here unasked, and the platform refuses a foreign one first.
  it("takes nothing a form could post", async () => {
    const { drop, key } = await link();
    const body = { upload: "0199d1f0-0000-7000-8000-000000000000", name: "a", type: "", bytes: 1 };
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      const init = { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) };
      expect((await t.as(owner).fetch(`/api/v1/drops/${drop}/files`, init)).status, type).toBeGreaterThanOrEqual(400);
    }
    expect((await post(owner, `/drop/${drop}`, body)).status).toBe(405);
    expect((await tool(owner, "get_dropped_files", { key })).files).toEqual([]);
  });
});
