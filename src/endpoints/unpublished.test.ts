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

async function refusal(promise: Promise<unknown>): Promise<string | null> {
  return promise.then(
    () => null,
    (error) => `${(error as { status: number }).status} ${(error as Error).message}`,
  );
}

const draft = (path: string, content = `# Hush ${path}`) => call("publish_page", { path, content, draft: true });
const listed = async (path: string, as: Call = call) =>
  (await as("list_pages")).pages.find((p: { path: string }) => p.path === path);
const live = async (path: string) => (await t.fetch(`/p${path}`, { redirect: "manual" })).status;

async function readToken() {
  const minted = await t.as(owner).fetch("/api/auth/api-key/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "reader", metadata: { cap: "read" } }),
  });
  return t.as({ token: ((await minted.json()) as { key: string }).key });
}

// Someone who may write the site but was given nothing on a path the owner closed.
async function siteWriter() {
  const writer = await t.signUp("writer@example.com");
  await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${writer.id}::uuid, 3)`);
  return t.as(writer);
}

describe("publish_page with draft true", () => {
  it("stores a page only its writers can see, at preview_url", async () => {
    const made = await call("publish_page", { path: "/a", content: "# Hush", meta: { kind: "post" }, draft: true });
    expect(made).toMatchObject({ path: "/a", title: "Hush", format: "markdown", meta: { kind: "post" }, published: false });
    expect(made.preview_url).toMatch(/\/preview\/a$/);
    expect(await live("/a")).toBe(404);
    const preview = await t.as(owner).fetch("/preview/a");
    expect(preview.status).toBe(200);
    expect(await preview.text()).toContain("Hush</h1>");
  });

  it("follows the overwrite rule on a taken path, published or not", async () => {
    await draft("/a");
    expect(await refusal(draft("/a", "again"))).toMatch(/^400 .*already exists at \/a.*overwrite: true/);
    await call("publish_page", { path: "/a", content: "again", draft: true, overwrite: true });
    expect(await call("get_page", { path: "/a", draft: true })).toMatchObject({ content: "again", published: false });

    await call("publish_page", { path: "/b", content: "# Live" });
    expect(await refusal(draft("/b"))).toMatch(/^400 .*already exists at \/b/);
  });

  it("writes the working copy of a published page and leaves it live", async () => {
    await call("publish_page", { path: "/b", content: "# Live" });
    const made = await call("publish_page", { path: "/b", content: "# Next", draft: true, overwrite: true });
    expect(made).toMatchObject({ title: "Next", published: true });
    expect(await call("get_page", { path: "/b" })).toMatchObject({ content: "# Live", has_draft: true });
    expect(await call("get_page", { path: "/b", draft: true })).toMatchObject({ content: "# Next" });
  });

  it("refuses / as a path, as a publish does", async () => {
    expect(await refusal(draft("/"))).toMatch(/^400 The home page is stored at \/root/);
  });
});

describe("to a reader a never-published page does not exist", () => {
  const PATHS = ["/hush", "/trip/hush", "/solo/hush", "/tree", "/root", "/root/chrome/header", "/part"];

  async function published() {
    await call("publish_page", { path: "/trip", content: "# Trip\n\n[hush](/p/trip/hush)" });
    await call("publish_page", { path: "/tree/leaf", content: "# Leaf" });
    await call("publish_page", {
      path: "/list",
      content:
        "# List\n\n```pages\n{% for p in site.pages %}[{{ p.path }}]{% endfor %}\n```\n\n" +
        '```pages\n{% render "/part" %}\n```',
    });
    // The site's header names a template whose page has gone.
    await call("publish_page", { path: "/root/chrome/header", content: "<nav>nav</nav>", format: "html" });
    await call("set_site_info", { header: "/root/chrome/header" });
    await call("delete_page", { path: "/root/chrome/header" });
  }

  const page = async (as: { fetch: typeof t.fetch }, url: string) => {
    const response = await as.fetch(url, { redirect: "manual" });
    return [url, response.status, response.headers.get("location"), await response.text()];
  };
  const tool = async (as: { call: unknown }, name: string, input: Record<string, unknown> = {}) =>
    (as.call as Call)(name, input).then(
      (result) => [name, input, result],
      (error) => [name, input, error.status, error.message],
    );

  // Everything a reader can ask, at each path and across the site.
  async function seenBy(as: { fetch: typeof t.fetch; call?: unknown }) {
    const seen: unknown[] = [];
    for (const path of PATHS)
      for (const url of [`/p${path}`, `/preview${path}`]) seen.push(await page(as, url));
    for (const url of ["/", "/p/list", "/p/trip", "/api/public/directory", "/data/_collections.json"])
      seen.push(await page(as, url));
    if (!as.call) return seen;
    const caller = as as { call: unknown };
    for (const path of PATHS) {
      for (const input of [{ path }, { path, draft: true }, { path, find: "hush" }])
        seen.push(await tool(caller, "get_page", input));
      seen.push(await tool(caller, "list_bundle", { path }));
      for (const name of ["publish_draft", "discard_draft", "delete_page", "share_path"])
        seen.push(await tool(caller, name, { path, label: "x" }));
      seen.push(await tool(caller, "publish_page", { path, content: "x" }));
      seen.push(await tool(caller, "update_page", { path, content: "x" }));
      seen.push(await tool(caller, "edit_page", { path, find: "a", replace: "b" }));
      seen.push(await tool(caller, "copy_page", { from: path, to: "/copy" }));
    }
    for (const path of ["/trip", "/solo"]) seen.push(await tool(caller, "list_bundle", { path }));
    for (const name of ["list_pages", "get_site", "list_collections", "check_links"]) seen.push(await tool(caller, name));
    seen.push(await tool(caller, "search_items", { query: "hush" }));
    return seen;
  }

  it("answers a stranger, a signed-in account and a read-capped token exactly as before it was written", async () => {
    await published();
    const readers = [{ fetch: t.fetch }, t.as(await t.signUp("guest@example.com")), await readToken()];
    const before = [];
    for (const reader of readers) before.push(await seenBy(reader as never));
    for (const path of PATHS) await draft(path);
    for (const [i, reader] of readers.entries()) expect(await seenBy(reader as never)).toEqual(before[i]);
  });

  it("answers someone holding a share link the same", async () => {
    await published();
    const { link } = await call("share_path", { path: "/trip", label: "Dana" });
    const headers = { "x-access-link": link.split("#link=")[1] };
    const holder = { fetch: ((url: string, init?: RequestInit) => t.fetch(url, { ...init, headers })) as typeof t.fetch };
    const before = await seenBy(holder);
    for (const path of PATHS) await draft(path);
    expect(await seenBy(holder)).toEqual(before);
  });

  it("hides one inside a private path from an account that may write the rest of the site", async () => {
    await published();
    await call("publish_page", { path: "/trip/kept/a", content: "[hush](/p/trip/kept/hush)" });
    await call("publish_page", { path: "/src/kept/hush", content: "# Src" });
    await call("set_privacy", { path: "/trip/kept", private: true });
    const writer = await siteWriter();
    const seen = async () => [
      await tool(writer, "get_page", { path: "/trip/kept/hush", draft: true }),
      await tool(writer, "list_pages"),
      await tool(writer, "list_bundle", { path: "/trip" }),
      await tool(writer, "check_links"),
      await tool(writer, "copy_bundle", { from: "/trip", to: "/copy" }),
      await tool(writer, "delete_bundle", { path: "/trip" }),
      await tool(writer, "copy_bundle", { from: "/tree", to: "/trip/kept" }),
      await tool(writer, "copy_bundle", { from: "/src", to: "/trip", confirm: true }),
      await tool(writer, "move_page", { from: "/tree/leaf", to: "/trip/kept/hush" }),
    ];
    const before = await seen();
    await draft("/trip/kept/hush");
    expect(await seen()).toEqual(before);
  });

  it("explains never published in get_page only to a caller who may write it", async () => {
    await draft("/hush");
    const { link } = await call("share_path", { path: "/hush", label: "Dana" });
    await call("set_privacy", { path: "/hush", private: false });
    const guest = t.as(await t.signUp("guest@example.com"));
    for (const reader of [guest, await readToken()]) {
      const as = (path: string) => refusal((reader.call as Call)("get_page", { path }));
      expect(await as("/hush")).toBe("400 No page exists at /hush");
      expect((await as("/hush"))!.replace("/hush", "/none")).toBe(await as("/none"));
    }
    expect(await refusal(call("get_page", { path: "/hush" }))).toMatch(/never been published/);

    const again = await call("share_path", { path: "/hush", label: "Eli" });
    for (const secret of [link, again.link]) {
      const headers = { "x-access-link": secret.split("#link=")[1] };
      const ask = async (path: string) => {
        const response = await t.fetch(`/api/v1/get_page?path=${path}`, { headers });
        return [response.status, (await response.text()).replaceAll(path, "")];
      };
      expect(await ask("/hush")).toEqual(await ask("/hush/none"));
    }
  });

  it("keeps an old redirect at its path working", async () => {
    await call("publish_page", { path: "/old", content: "# Old" });
    await call("move_page", { from: "/old", to: "/new" });
    await draft("/old");
    const response = await t.fetch("/p/old", { redirect: "manual" });
    expect([response.status, response.headers.get("location")]).toEqual([301, expect.stringMatching(/\/p\/new$/)]);
  });

  it("is refused as a header, as an unknown path is", async () => {
    const unknown = await refusal(call("set_site_info", { header: "/hush" }));
    await draft("/hush");
    expect(await refusal(call("set_site_info", { header: "/hush" }))).toBe(unknown);
  });
});

describe("to a writer it is marked never published", () => {
  it("in list_pages, get_page and list_bundle", async () => {
    await call("publish_page", { path: "/trip", content: "# Trip" });
    await draft("/trip/hush");
    const entry = await listed("/trip/hush");
    expect(entry).toMatchObject({ title: "Hush /trip/hush", published: false, has_draft: true });
    expect(entry.preview_url).toMatch(/\/preview\/trip\/hush$/);
    expect(await listed("/trip")).toMatchObject({ published: true, has_draft: false });

    expect(await call("get_page", { path: "/trip/hush", draft: true })).toMatchObject({ published: false, has_draft: true });
    expect(await refusal(call("get_page", { path: "/trip/hush" }))).toMatch(/^400 .*never been published.*draft true/);
    expect(await call("list_bundle", { path: "/trip" })).toMatchObject({
      has_page: true,
      pages: [{ path: "/trip" }, { path: "/trip/hush", published: false }],
    });
    expect(await call("list_bundle", { path: "/trip/hush" })).toMatchObject({ has_page: true });
    expect((await call("get_site")).pages).toBe(1);
  });

  it("in check_links, where a link to it is broken", async () => {
    await call("publish_page", { path: "/trip", content: "[hush](/p/hush) [gone](/p/gone)" });
    await draft("/hush");
    expect((await call("check_links")).broken).toEqual([
      { path: "/trip", line: 1, link: "/p/hush", never_published: true },
      { path: "/trip", line: 1, link: "/p/gone" },
    ]);
  });

  it("in share_path, whose link finds nothing until it is published", async () => {
    await draft("/hush");
    const { link, note } = await call("share_path", { path: "/hush", label: "Dana" });
    expect(note).toMatch(/never been published/);
    const headers = { "x-access-link": link.split("#link=")[1] };
    expect((await t.fetch("/p/hush", { headers })).status).toBe(404);
    expect((await t.fetch("/preview/hush", { headers })).status).toBe(404);
    await call("publish_draft", { path: "/hush" });
    expect((await t.fetch("/p/hush", { headers })).status).toBe(200);
  });
});

describe("writing a never-published page", () => {
  it("edits and updates it with draft true, and it stays unpublished", async () => {
    await call("publish_page", { path: "/a", content: "one two", meta: { kind: "post" }, draft: true });
    expect(await call("edit_page", { path: "/a", find: "two", replace: "2", draft: true })).toMatchObject({ replaced: 1 });
    expect(await call("update_page", { path: "/a", title: "New", meta: { tag: "x" }, draft: true })).toMatchObject({
      title: "New",
      meta: { kind: "post", tag: "x" },
      published: false,
    });
    expect(await call("get_page", { path: "/a", draft: true })).toMatchObject({ content: "one 2", title: "New" });
    expect(await listed("/a")).toMatchObject({ title: "New", published: false });
    expect(await live("/a")).toBe(404);
  });

  it("refuses both without draft and changes nothing", async () => {
    await draft("/a", "one two");
    expect(await refusal(call("edit_page", { path: "/a", find: "two", replace: "2" }))).toMatch(
      /^400 .*never been published.*draft true/,
    );
    expect(await refusal(call("update_page", { path: "/a", content: "x" }))).toMatch(
      /^400 .*never been published.*draft true/,
    );
    expect(await call("get_page", { path: "/a", draft: true })).toMatchObject({ content: "one two" });
    expect(await live("/a")).toBe(404);
  });

  it("goes live with publish_draft", async () => {
    await draft("/a");
    expect(await call("publish_draft", { path: "/a" })).toMatchObject({ title: "Hush /a" });
    expect(await live("/a")).toBe(200);
    expect(await listed("/a")).toMatchObject({ published: true, has_draft: false });
    expect(await call("get_page", { path: "/a" })).toMatchObject({ content: "# Hush /a", published: true });
  });

  it("goes live with publish_page only on overwrite, which replaces the draft", async () => {
    await draft("/a");
    expect(await refusal(call("publish_page", { path: "/a", content: "# Out" }))).toMatch(/^400 .*already exists/);
    expect(await live("/a")).toBe(404);
    await call("publish_page", { path: "/a", content: "# Out", overwrite: true });
    expect(await live("/a")).toBe(200);
    expect(await call("get_page", { path: "/a" })).toMatchObject({ content: "# Out", has_draft: false });
  });

  it("is removed by discard_draft and by delete_page", async () => {
    await draft("/a");
    expect(await call("discard_draft", { path: "/a" })).toEqual({ path: "/a", discarded: true, removed: true });
    expect(await listed("/a")).toBeUndefined();
    expect((await t.as(owner).fetch("/preview/a")).status).toBe(404);

    await draft("/a");
    await call("delete_page", { path: "/a" });
    expect(await listed("/a")).toBeUndefined();
  });

  it("leaves / serving the contents while the home page is a draft", async () => {
    await call("publish_page", { path: "/a", content: "# A" });
    await draft("/root");
    expect(await (await t.fetch("/")).text()).toContain("<h1>Contents</h1>");
    await call("publish_draft", { path: "/root" });
    expect(await (await t.fetch("/")).text()).toContain("Hush /root");
  });
});

describe("transfers keep it unpublished", () => {
  it("copies and moves one, leaving no redirect that would name it", async () => {
    await draft("/a");
    expect((await call("copy_page", { from: "/a", to: "/b" })).resources).toMatchObject([
      { to: "/b", title: "Hush /a", published: false, url: expect.stringMatching(/\/preview\/b$/) },
    ]);
    expect(await call("move_page", { from: "/a", to: "/c" })).not.toHaveProperty("redirects");
    expect((await call("list_redirects")).redirects).toEqual([]);
    expect(await live("/a")).toBe(404);
    for (const path of ["/b", "/c"]) {
      expect(await listed(path)).toMatchObject({ published: false });
      expect(await live(path)).toBe(404);
      expect(await call("get_page", { path, draft: true })).toMatchObject({ content: "# Hush /a" });
    }
  });

  it("moves one with its bundle, whose published pages still redirect", async () => {
    await call("publish_page", { path: "/trip", content: "# Trip" });
    await draft("/trip/hush");
    const moved = await call("move_bundle", { from: "/trip", to: "/tour", confirm: true });
    expect(moved.redirects).toEqual([{ from: "/p/trip", to: "/p/tour" }]);
    expect(await listed("/tour/hush")).toMatchObject({ published: false });
    expect(await live("/tour/hush")).toBe(404);
    expect(await live("/tour")).toBe(200);
  });

  it("leaves no private redirect either, and does not call it public when it leaves a private path", async () => {
    await call("set_privacy", { path: "/trip", private: true });
    await draft("/trip/hush");
    const moved = await call("move_page", { from: "/trip/hush", to: "/hush" });
    expect(moved).not.toHaveProperty("redirects");
    expect(moved.privacy_changes).toEqual([
      { kind: "page", path: "/hush", was: "private, under /trip", now: "public once published" },
    ]);
    expect(moved.notes.join(" ")).not.toMatch(/is now public|is now closed/);
    expect((await call("list_redirects")).redirects).toEqual([]);
  });

  it("needs overwrite to land on one", async () => {
    await draft("/a");
    await call("publish_page", { path: "/b", content: "# Live" });
    expect(await refusal(call("copy_page", { from: "/b", to: "/a" }))).toMatch(/^400 a page already exists at \/a/);
    expect(await refusal(call("copy_page", { from: "/a", to: "/b" }))).toMatch(/^400 a page already exists at \/b/);
  });

  it.each([
    ["copy_page", { from: "/src", to: "/dst" }],
    ["move_page", { from: "/src", to: "/dst" }],
    ["copy_bundle", { from: "/src", to: "/dst", confirm: true }],
    ["move_bundle", { from: "/src", to: "/dst", confirm: true }],
  ])("becomes the working copy of a live page %s lands it on, which stays up", async (verb, input) => {
    await draft("/src", "# Next");
    await call("publish_page", { path: "/dst", content: "# Live" });
    await call("update_page", { path: "/dst", content: "# Older draft", draft: true });
    const result = await call(verb, { ...input, overwrite: true });
    expect(result.notes.join(" ")).toMatch(/\/dst.* stays live/);
    expect(result).not.toHaveProperty("redirects");
    expect(await live("/dst")).toBe(200);
    expect(await call("get_page", { path: "/dst" })).toMatchObject({ content: "# Live", published: true, has_draft: true });
    expect(await call("get_page", { path: "/dst", draft: true })).toMatchObject({ content: "# Next" });
    if (verb.startsWith("move")) expect(await listed("/src")).toBeUndefined();
    else expect(await listed("/src")).toMatchObject({ published: false });
  });

  it("names one that stayed behind", async () => {
    await call("publish_page", { path: "/trip", content: "# Trip" });
    await draft("/trip/hush");
    expect((await call("move_page", { from: "/trip", to: "/tour" })).rest_of_bundle).toEqual([
      { kind: "page", path: "/trip/hush" },
    ]);
  });
});
