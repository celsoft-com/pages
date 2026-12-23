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

type Call = (name: string, input?: Record<string, unknown>) => Promise<any>;
const call: Call = (name, input = {}) => t.as(owner).call(name, input) as Promise<any>;
const draft = (path: string, content = `# Hush ${path}`) => call("publish_page", { path, content, draft: true });
const publish = (path: string, content = `# Live ${path}`) => call("publish_page", { path, content });
const upload = (path: string, content = `bytes of ${path}`, type = "image/png") =>
  call("upload_asset", { file: new File([content], path.split("/").pop()!, { type }), path });
const status = async (path: string, as: { fetch: typeof t.fetch } = t) =>
  (await as.fetch(`/assets${path}`, { redirect: "manual" })).status;
const refusal = (promise: Promise<unknown>): Promise<string | null> =>
  promise.then(
    () => null,
    (error) => `${(error as { status: number }).status} ${(error as Error).message}`,
  );
const asOwner = async (url: string) => (await t.as(owner).fetch(url)).text();

async function readToken() {
  const minted = await t.as(owner).fetch("/api/auth/api-key/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "reader", metadata: { cap: "read" } }),
  });
  return t.as({ token: ((await minted.json()) as { key: string }).key });
}

async function siteWriter() {
  const writer = await t.signUp("writer@example.com");
  await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${writer.id}::uuid, 3)`);
  return t.as(writer);
}

describe("a file under a page never published", () => {
  it("is served only to whoever may write the page, and to everyone once it is published", async () => {
    await draft("/note/x");
    await upload("/note/x/a.png");
    expect(await status("/note/x/a.png")).toBe(404);
    const written = await t.as(owner).fetch("/preview-assets/note/x/a.png");
    expect([written.status, written.headers.get("content-type"), written.headers.get("cache-control")]).toEqual([
      200,
      "image/png",
      "no-store",
    ]);
    expect(await written.text()).toBe("bytes of /note/x/a.png");

    await call("publish_draft", { path: "/note/x" });
    expect(await status("/note/x/a.png")).toBe(200);
  });

  it("goes by the nearest page, whichever of the two is published", async () => {
    await publish("/trip");
    await draft("/trip/hush");
    await draft("/series");
    await publish("/series/two");
    await upload("/trip/a.png");
    await upload("/trip/hush/img/a.png");
    await upload("/series/one.png");
    await upload("/series/two/a.png");
    expect(await status("/trip/a.png")).toBe(200);
    expect(await status("/trip/hush/img/a.png")).toBe(404);
    expect(await status("/series/one.png")).toBe(404);
    expect(await status("/series/two/a.png")).toBe(200);
    // A neighbour whose name only starts the same is not under it.
    await upload("/series-old/a.png");
    expect(await status("/series-old/a.png")).toBe(200);
  });

  it("is hidden when it was uploaded before the draft too", async () => {
    await upload("/note/x/a.png");
    expect(await status("/note/x/a.png")).toBe(200);
    await draft("/note/x");
    expect(await status("/note/x/a.png")).toBe(404);
  });

  it("stays served when live pages were under the path as the draft began, whatever is done since", async () => {
    await publish("/trip/day1", "![](/assets/trip/shared.png)");
    await upload("/trip/shared.png");
    await draft("/trip");
    await upload("/trip/new.png");
    expect(await status("/trip/shared.png")).toBe(200);
    expect(await status("/trip/new.png")).toBe(404);

    await call("edit_page", { path: "/trip", find: "Hush", replace: "Quiet", draft: true });
    await call("publish_page", { path: "/trip", content: "again", draft: true, overwrite: true });
    await upload("/trip/shared.png", "replaced");
    expect(await (await t.fetch("/assets/trip/shared.png")).text()).toBe("replaced");
    await call("move_bundle", { from: "/trip", to: "/tour", confirm: true });
    expect(await status("/tour/shared.png")).toBe(200);
    expect(await status("/tour/new.png")).toBe(404);
  });

  it("is not uncovered by a page published, or drafted, elsewhere under the draft", async () => {
    await upload("/note/x/a.png");
    await upload("/note/x/more/b.png");
    await draft("/note/x");
    await publish("/note/x/day1");
    await publish("/note/x/more/day2");
    await draft("/note/x/more");
    expect(await status("/note/x/a.png")).toBe(404);
    expect(await status("/note/x/more/b.png")).toBe(404);
  });

  it("never covers the site's own files in /root", async () => {
    await upload("/root/site.css", "body {}", "text/css");
    await draft("/root");
    await draft("/root/chrome/header");
    await upload("/root/chrome/header/logo.png");
    expect(await status("/root/site.css")).toBe(200);
    expect(await status("/root/chrome/header/logo.png")).toBe(404);
  });

  it("leaves a file stored under a hash of its bytes alone", async () => {
    await draft("/note/x");
    const { url } = await call("upload_asset", { file: new File(["x"], "x.png", { type: "image/png" }) });
    expect((await t.fetch(new URL(url).pathname)).status).toBe(200);
  });

  it("is never kept as missing or as it was: publishing shows the newest bytes at once", async () => {
    await upload("/note/x/a.png", "old");
    await t.fetch("/assets/note/x/a.png");
    expect((await t.fetch("/assets/note/x/a.png")).headers.get("platform-cache")).toBe("hit");
    await draft("/note/x");
    for (const _ of [1, 2]) {
      const hidden = await t.fetch("/assets/note/x/a.png");
      expect([hidden.status, hidden.headers.get("cache-control"), hidden.headers.get("platform-cache")]).toEqual([404, "no-store", null]);
    }
    await upload("/note/x/a.png", "new");
    expect(await status("/note/x/a.png")).toBe(404);
    expect(await asOwner("/preview-assets/note/x/a.png")).toBe("new");
    await call("publish_draft", { path: "/note/x" });
    expect(await (await t.fetch("/assets/note/x/a.png")).text()).toBe("new");
  });
});

describe("to a reader a hidden file does not exist", () => {
  const FILES = ["/hush/a.css", "/trip/hush/a.css", "/solo/hush/a.css"];

  async function seenBy(as: { fetch: typeof t.fetch; call?: unknown }) {
    const seen: unknown[] = [];
    for (const path of FILES)
      for (const url of [`/assets${path}`, `/preview-assets${path}`, `/preview-layout/assets${path}`]) {
        const response = await as.fetch(url, { redirect: "manual" });
        const headers = [...response.headers].filter(([name]) => name !== "date" && name !== "server-timing");
        seen.push([url, response.status, headers, await response.text()]);
      }
    if (!as.call) return seen;
    const tools: [string, Record<string, unknown>][] = [["list_assets", {}], ["get_site", {}], ["check_links", {}]];
    for (const path of ["/hush", "/trip", "/trip/hush", "/solo"]) tools.push(["list_bundle", { path }]);
    for (const path of FILES) {
      tools.push(["get_asset", { path }], ["get_asset", { path, find: "a" }], ["delete_asset", { path }]);
      tools.push(["copy_asset", { from: path, to: "/copy.css" }], ["move_asset", { from: path, to: "/copy.css" }]);
    }
    for (const path of ["/hush", "/trip/hush"])
      tools.push(["discard_draft", { path }], ["delete_page", { path }], ["move_page", { from: path, to: "/copy" }]);
    for (const [name, input] of tools)
      seen.push(
        await (as.call as Call)(name, input).then(
          (result) => [name, input, result],
          (error) => [name, input, error.status, error.message],
        ),
      );
    return seen;
  }

  it("answers a stranger, a link holder, an account and a read-capped token exactly as before it was uploaded", async () => {
    await publish("/trip", "[hush](/assets/trip/hush/a.css)");
    for (const path of ["/hush", "/trip/hush", "/solo/hush"]) await draft(path);
    const { link } = await call("share_path", { path: "/trip", label: "Dana" });
    const headers = { "x-access-link": link.split("#link=")[1] };
    const holder = { fetch: ((url: string, init?: RequestInit) => t.fetch(url, { ...init, headers })) as typeof t.fetch };
    const readers = [{ fetch: t.fetch }, holder, t.as(await t.signUp("guest@example.com")), await readToken()];
    const before = [];
    for (const reader of readers) before.push(await seenBy(reader as never));
    for (const path of FILES) await upload(path, "a {}", "text/css");
    for (const [i, reader] of readers.entries()) expect(await seenBy(reader as never)).toEqual(before[i]);
  });

  it("hides one inside a private path from an account that may write the rest of the site", async () => {
    await publish("/trip");
    await publish("/trip/kept", "![](/assets/trip/kept/hush/a.png)");
    await call("set_privacy", { path: "/trip/kept", private: true });
    await draft("/trip/kept/hush");
    await draft("/open", "![](/assets/trip/kept/hush/a.png)");
    const writer = await siteWriter();
    const seen = async () => {
      const answers: unknown[] = [];
      for (const url of ["/assets/trip/kept/hush/a.png", "/preview-assets/trip/kept/hush/a.png", "/preview/open"])
        answers.push(await (await writer.fetch(url)).text());
      for (const [name, input] of [["list_assets", {}], ["list_bundle", { path: "/trip" }]] as const)
        answers.push(await (writer.call as Call)(name, input));
      return answers;
    };
    const before = await seen();
    await upload("/trip/kept/hush/a.png");
    expect(await seen()).toEqual(before);
    expect(JSON.stringify(await (writer.call as Call)("check_links"))).not.toContain("never_published");
  });
});

describe("to its writer", () => {
  it("is listed with where to read it, until it is published", async () => {
    await draft("/note/x");
    const made = await upload("/note/x/a.css", "a {}", "text/css");
    const preview = expect.stringMatching(/\/preview-assets\/note\/x\/a\.css$/);
    expect(made).toMatchObject({ url: expect.stringMatching(/\/assets\/note\/x\/a\.css$/), preview_url: preview });
    expect((await call("list_assets")).assets).toMatchObject([{ path: "/note/x/a.css", preview_url: preview }]);
    expect((await call("list_bundle", { path: "/note" })).assets).toMatchObject([{ preview_url: preview }]);
    expect(await call("get_asset", { path: "/note/x/a.css" })).toMatchObject({ content: "a {}", preview_url: preview });
    await call("publish_draft", { path: "/note/x" });
    expect((await call("list_assets")).assets[0]).not.toHaveProperty("preview_url");
  });

  it("shows in the page's preview, however the page is written", async () => {
    await draft("/note/x", "![](/assets/note/x/a.png)\n\n![](/assets/open.png)");
    await draft("/note/y", '<!doctype html><img src="../../assets/note/y/a.png?v=1"><div style="background:url(/assets/note/y/a.png)">');
    for (const path of ["/note/x/a.png", "/note/y/a.png", "/open.png"]) await upload(path);
    const themed = await asOwner("/preview/note/x");
    expect(themed).toContain('src="/preview-assets/note/x/a.png"');
    expect(themed).toContain('src="/assets/open.png"');
    expect(await asOwner("/preview/note/y")).toBe(
      '<!doctype html><img src="/preview-assets/note/y/a.png?v=1"><div style="background:url(/preview-assets/note/y/a.png)">',
    );
    await call("publish_draft", { path: "/note/x" });
    expect(await (await t.fetch("/p/note/x")).text()).toContain('src="/assets/note/x/a.png"');
  });

  it("shows in the layout preview, from a page, a drafted template and a drafted stylesheet", async () => {
    await draft("/art");
    await upload("/art/a.png");
    await publish("/about", "![](/assets/art/a.png)");
    await call("save_layout_draft", {
      head: '<link rel="stylesheet" href="/assets/art/site.css">',
      header: "/root/chrome/header",
      templates: [{ path: "/root/chrome/header", content: '<img id="logo" src="/assets/art/a.png">' }],
      assets: [{ path: "/art/site.css", content: "b { background: url(/assets/art/a.png) } i { background: url(a.png) }" }],
    });
    const page = await asOwner("/preview-layout/p/about");
    expect(page).toContain('<img id="logo" src="/preview-assets/art/a.png">');
    expect(page.match(/\/preview-assets\/art\/a\.png/g)).toHaveLength(2);
    expect(await asOwner("/preview-layout/assets/art/site.css")).toContain("url(/preview-assets/art/a.png)");
    const relative = await t.as(owner).fetch("/preview-layout/assets/art/a.png", { redirect: "manual" });
    expect([relative.status, relative.headers.get("location")]).toEqual([302, "/preview-assets/art/a.png"]);
  });

  it("is reported by check_links when a live page names it", async () => {
    await draft("/note/x");
    await upload("/note/x/a.png");
    await publish("/gallery", "![](/assets/note/x/a.png)");
    expect((await call("check_links")).broken).toEqual([
      { path: "/gallery", line: 1, link: "/assets/note/x/a.png", never_published: true },
    ]);
  });
});

describe("a page never published does not leave its files open", () => {
  const CALLS: [string, Record<string, unknown>][] = [
    ["discard_draft", { path: "/note/x" }],
    ["delete_page", { path: "/note/x" }],
    ["move_page", { from: "/note/x", to: "/y" }],
  ];

  async function note() {
    await draft("/note/x");
    await upload("/note/x/a.png");
    await upload("/note/x/b.png");
    await publish("/note/x/day1");
    await upload("/note/x/day1/c.png");
  }

  it.each(CALLS)("%s is refused, naming them, and changes nothing", async (name, input) => {
    await note();
    const refused = await refusal(call(name, input));
    // The site manager artifact knows this refusal by hidden_files and offers the two choices it names.
    expect(refused).toMatch(/^400 .*Nothing was changed.*hidden_files: "delete".*hidden_files: "make_public"/);
    expect(refused).toContain("/note/x/a.png");
    expect(refused).toContain("/note/x/b.png");
    expect(refused).not.toContain("c.png");
    expect(refused!.includes("move_bundle")).toBe(name === "move_page");
    expect(await call("get_page", { path: "/note/x", draft: true })).toMatchObject({ published: false });
    expect(await status("/note/x/a.png")).toBe(404);
  });

  it.each(CALLS)("%s deletes them when told to, and nothing else", async (name, input) => {
    await note();
    const done = await call(name, { ...input, hidden_files: "delete" });
    const gone = done.files_deleted ?? done.resources.filter((r: { kind: string }) => r.kind === "asset").map((r: { from: string }) => r.from);
    expect([...gone].sort()).toEqual(["/note/x/a.png", "/note/x/b.png"]);
    expect(done).not.toHaveProperty("redirects");
    expect((await call("list_assets")).assets.map((a: { path: string }) => a.path)).toEqual(["/note/x/day1/c.png"]);
    expect(await status("/note/x/a.png")).toBe(404);
  });

  it.each(CALLS)("%s makes them public when told to, and says so", async (name, input) => {
    await note();
    const done = await call(name, { ...input, hidden_files: "make_public" });
    const said = done.files_made_public ?? done.privacy_changes.map((c: { path: string }) => c.path);
    expect([...said].sort()).toEqual(["/note/x/a.png", "/note/x/b.png"]);
    expect(await status("/note/x/a.png")).toBe(200);
  });

  it.each(CALLS)("%s of a page with no such files is as it was", async (name, input) => {
    await draft("/note/x");
    await call(name, input);
    expect(await refusal(call("get_page", { path: "/note/x", draft: true }))).toMatch(/^400 No page exists/);
  });

  it("goes without asking while another page never published still hides them", async () => {
    await draft("/note");
    await draft("/note/x");
    await upload("/note/x/a.png");
    await call("discard_draft", { path: "/note/x" });
    expect(await status("/note/x/a.png")).toBe(404);
  });

  it("asks when it moves above its files, over live pages that would leave them served", async () => {
    await publish("/trip/day1");
    await draft("/trip/hush");
    await upload("/trip/hush/a.png");
    expect(await refusal(call("move_page", { from: "/trip/hush", to: "/trip" }))).toMatch(/^400 \/trip\/hush\/a\.png is hidden/);
  });
});

describe("transfers", () => {
  it("move_bundle takes hidden files along, still hidden, with no redirect naming them", async () => {
    await draft("/note/x");
    await upload("/note/x/a.png");
    const moved = await call("move_bundle", { from: "/note/x", to: "/y", confirm: true });
    expect(moved.resources[1]).toMatchObject({ to: "/y/a.png", url: expect.stringMatching(/\/preview-assets\/y\/a\.png$/) });
    expect(moved).not.toHaveProperty("redirects");
    expect(moved).not.toHaveProperty("privacy_changes");
    expect((await call("list_redirects")).redirects).toEqual([]);
    expect([await status("/note/x/a.png"), await status("/y/a.png")]).toEqual([404, 404]);
  });

  it("report a file named on its own that leaves its page or comes under one", async () => {
    await draft("/note/x");
    await upload("/note/x/a.png");
    await upload("/open.png");
    const out = await call("copy_asset", { from: "/note/x/a.png", to: "/a.png" });
    expect(out.privacy_changes).toEqual([
      { kind: "asset", path: "/a.png", was: "hidden until /note/x is published", now: "public" },
    ]);
    const into = await call("move_asset", { from: "/open.png", to: "/note/x/open.png" });
    expect(into.privacy_changes).toEqual([
      { kind: "asset", path: "/note/x/open.png", was: "public", now: "hidden until /note/x is published" },
    ]);
    expect(into).not.toHaveProperty("redirects");
    expect(await status("/open.png")).toBe(404);
  });

  it("report the files a draft hides where it lands", async () => {
    await upload("/b/a.png");
    await draft("/a");
    expect((await call("copy_page", { from: "/a", to: "/b" })).privacy_changes).toEqual([
      { kind: "asset", path: "/b/a.png", was: "public", now: "hidden until /b is published" },
    ]);
  });

  it("do not uncover what a page at the target hides", async () => {
    await publish("/trip/day1");
    await draft("/trip");
    await draft("/note");
    await upload("/note/in/a.png");
    await new Promise((done) => setTimeout(done, 5));
    await publish("/src/day1");
    await draft("/src");
    await call("move_bundle", { from: "/src", to: "/note/in", confirm: true });
    expect(await status("/note/in/a.png")).toBe(404);
  });
});
