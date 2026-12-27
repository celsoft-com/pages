import { testApp } from "@celsoft/platform/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LayoutScripts } from "./render/policy";
import { eq } from "drizzle-orm";
import { assets } from "./schema";
import { pageFile } from "./store";
import { tokenFor } from "./test/platform";
import app from "./worker";

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

const call = (name: string, input: Record<string, unknown>) => t.as(owner).call(name, input) as Promise<any>;
const html = (body: string) => `<!doctype html><title>x</title>${body}`;

async function get(path: string, as: { fetch: typeof t.fetch } = t.as(owner)) {
  const response = await as.fetch(path);
  expect(response.status).toBe(200);
  return { text: await response.text(), policy: response.headers.get("content-security-policy") };
}

const SANDBOXED = /^sandbox allow-scripts (?!.*allow-same-origin)/;
const nonceIn = (policy: string | null) => /script-src 'nonce-([^']+)'/.exec(policy ?? "")?.[1];

// A page as one was stored before it said what its scripts may do.
async function fromBefore(path: string, content: string, draft?: string) {
  await call("publish_page", { path, content });
  if (draft) await call("publish_page", { path, content: draft, draft: true, overwrite: true });
  const { fullAccess: _, ...old } = JSON.parse(await new Response((await t.files.get(pageFile(path)))!.body).text());
  await t.files.put(pageFile(path), JSON.stringify(old), "application/json");
}

describe("an HTML page", () => {
  it("is sandboxed, first and kept, live and as a draft", async () => {
    await call("publish_page", { path: "/new", content: html("<script>1</script>") });
    for (const _ of [1, 2]) expect((await get("/p/new", t)).policy).toMatch(SANDBOXED);
    await call("update_page", { path: "/new", content: html("two"), draft: true });
    for (const path of ["/preview/new", "/preview-layout/p/new"]) expect((await get(path)).policy).toMatch(SANDBOXED);
    await call("publish_page", { path: "/root", content: html("home") });
    expect((await get("/", t)).policy).toMatch(SANDBOXED);
  });

  it("runs as written once the owner allows it, through edits and a move, but not in a copy", async () => {
    await call("publish_page", { path: "/new", content: html("one") });
    await call("set_full_access", { path: "/new", full_access: true });
    expect((await get("/p/new")).policy).toBeNull();
    await call("edit_page", { path: "/new", find: "one", replace: "two" });
    await call("publish_page", { path: "/new", content: html("three"), overwrite: true });
    await call("update_page", { path: "/new", content: html("four"), draft: true });
    await call("publish_draft", { path: "/new" });
    expect(await get("/p/new")).toEqual({ text: html("four"), policy: null });
    await call("move_page", { from: "/new", to: "/moved" });
    const { notes } = await call("copy_page", { from: "/moved", to: "/copy" });
    expect(notes).toContainEqual(expect.stringContaining("The scripts of /copy are held back"));
    expect((await get("/p/moved")).policy).toBeNull();
    expect((await get("/p/copy")).policy).toMatch(SANDBOXED);
    await call("set_full_access", { path: "/moved", full_access: false });
    expect((await get("/p/moved")).policy).toMatch(SANDBOXED);
    await call("set_full_access", { path: "/moved", full_access: true });
    await call("delete_page", { path: "/moved" });
    await call("publish_page", { path: "/moved", content: html("again") });
    expect((await get("/p/moved")).policy).toMatch(SANDBOXED);
  });

  it("reaches public files from its own origin, and never a private one", async () => {
    const font = { file: new File(["x"], "a.woff2", { type: "font/woff2" }) };
    await call("upload_asset", { path: "/fonts/a.woff2", ...font });
    await call("upload_asset", { path: "/trip/a.woff2", ...font });
    await call("set_privacy", { path: "/trip", private: true });
    const cors = async (path: string) => {
      const { headers } = await t.as(owner).fetch(path);
      return [headers.get("access-control-allow-origin"), headers.get("access-control-allow-credentials")];
    };
    for (const _ of [1, 2]) {
      expect(await cors("/assets/fonts/a.woff2")).toEqual(["*", null]);
      expect(await cors("/assets/trip/a.woff2")).toEqual([null, null]);
    }
  });
});

describe("a Markdown page", () => {
  const LAYOUT = {
    head: '<script src="/assets/root/site.js" defer></script>',
    header: '<nav>{% render "/root/templates/menu", page: page %}</nav><script>header()</script>',
    menu: "<script>menu()</script>{{ page.meta.note | raw }}",
    footer: '<footer><script type="module">footer("<script>")</script></footer>',
  };
  beforeEach(async () => {
    for (const [path, content] of [["/root/chrome/header", LAYOUT.header], ["/root/templates/menu", LAYOUT.menu], ["/root/chrome/footer", LAYOUT.footer]])
      await call("publish_page", { path, content, format: "html" });
    await call("set_site_info", { head: LAYOUT.head, header: "/root/chrome/header", footer: "/root/chrome/footer" });
  });

  // The scripts the browser would run: those written with the nonce its policy names.
  const running = ({ text, policy }: { text: string; policy: string | null }) => {
    const nonce = nonceIn(policy);
    expect(nonce).toBeTruthy();
    return [...text.matchAll(/<script nonce="([^"]+)"([^>]*)>([^<(]*)/g)].map(([, found, attributes, source]) => {
      expect(found).toBe(nonce);
      return source.trim() || attributes.trim();
    });
  };
  const LAYOUTS = ['src="/assets/root/site.js" defer', "menu", "header", "footer"];

  it("runs the layout's scripts and none of its own, however one got there", async () => {
    await call("put_item", { path: "/notes", id: "a", fields: { text: "<script>record()</script>" } });
    await call("publish_page", { path: "/widget", content: "<script>widget()</script>", format: "html" });
    await call("publish_page", {
      path: "/entry",
      meta: { note: "<script>meta()</script>" },
      content:
        "# Entry\n\n<script>body()</script>\n\n```pages\n<script>fence()</script>{% render \"/widget\" %}" +
        '{% for n in collections["/notes"] %}{{ n.text | raw }}{% endfor %}\n```\n\n<script src="/assets/evil.js" x="',
    });
    await call("update_page", { path: "/entry", title: "Entry", draft: true });
    const seen = new Set<string | undefined>();
    for (const path of ["/p/entry", "/preview/entry", "/preview-layout/p/entry"]) {
      const page = await get(path);
      for (const own of ["body()", "fence()", "widget()", "record()", "meta()"]) expect(page.text).toContain(`<script>${own}`);
      expect(running(page)).toEqual(LAYOUTS);
      expect(page.policy).toContain("base-uri 'none'");
      expect(page.policy).not.toContain("sandbox");
      // An unfinished tag in the body ends before the footer's scripts.
      expect(page.text).toMatch(/x="[^>]*<!--'">-->\s*<\/main>/);
      seen.add(nonceIn(page.policy));
    }
    expect(seen.size).toBe(3);
  });

  it("names a new nonce whenever it is rendered again", async () => {
    await call("publish_page", { path: "/entry", content: "one" });
    const first = nonceIn((await get("/p/entry")).policy);
    expect(nonceIn((await get("/p/entry")).policy)).toBe(first);
    await call("update_page", { path: "/entry", content: "two" });
    expect(nonceIn((await get("/p/entry")).policy)).not.toBe(first);
  });

  it("runs its own scripts once the owner allows it", async () => {
    await call("publish_page", { path: "/entry", content: "<script>body()</script>" });
    await call("set_full_access", { path: "/entry", full_access: true });
    const { text, policy } = await get("/p/entry");
    expect(policy).toBeNull();
    expect(text).toContain("<script>body()");
  });

  it("sends no form while its text holds one, however it got there", async () => {
    await call("put_item", { path: "/notes", id: "a", fields: { text: "<form action='/api/v1/delete_page' method='post'><button>x" } });
    await call("publish_page", { path: "/record", content: '```pages\n{% for n in collections["/notes"] %}{{ n.text | raw }}{% endfor %}\n```' });
    const { stopped } = await call("publish_page", { path: "/form", content: "<form action='/api/v1/delete_page' method='post'></form>" });
    expect(stopped).toEqual([expect.stringContaining("form")]);
    await call("publish_page", { path: "/shown", content: "`<form>`" });
    for (const path of ["/p/record", "/p/form"]) expect((await get(path)).policy).toContain("form-action 'none'");
    expect((await get("/p/shown")).policy).not.toContain("form-action");
  });
});

describe("what a layout may run", () => {
  it("is each script and handler its source writes, leaving script text and comments as they are", async () => {
    const scripts = new LayoutScripts();
    const n = `nonce="${scripts.nonce}"`;
    expect(scripts.mark('<script>a("<script>")</script><SCRIPT src=x></SCRIPT><!-- <script>c</script> --><script>open')).toBe(
      `<script ${n}>a("<script>")</script><script ${n} src=x></SCRIPT><!-- <script>c</script> --><script ${n}>open`,
    );
    const handlers = `<button onclick="go(&quot;a&quot;)" title="a > b" class=x>x</button><a href='javascript:go()'>y</a>`;
    expect(scripts.mark(handlers)).toBe(handlers);
    expect(scripts.stops(handlers)).toBe(false);
    expect(scripts.stops("<b onclick=other()>")).toBe(true);
    expect(scripts.stops("<script>printed()</script>")).toBe(true);
    const policy = await scripts.policy(false);
    expect(policy.match(/'sha256-/g)).toHaveLength(2);
    expect(policy).toContain("base-uri 'none'");
  });

  it("keeps a <base> of its own", async () => {
    const scripts = new LayoutScripts();
    scripts.mark('<base href="/docs/">');
    expect(await scripts.policy(false)).not.toContain("base-uri");
  });
});

describe("a site from before", () => {
  const LAYOUT = `<script>document.write("<script src='/x.js'><\\/script>")</script>`;

  it("keeps every page as it was, through an edit, a draft and a move", async () => {
    await call("set_site_info", { head: LAYOUT });
    await fromBefore("/html", html("one"));
    await fromBefore("/plain", "one");
    await fromBefore("/scripted", "one\n\n<script>1</script>");
    await fromBefore("/drafted", "one", html("two"));
    for (const path of ["/html", "/plain", "/scripted", "/drafted"]) {
      expect((await get(`/p${path}`)).policy).toBeNull();
      expect((await get(`/preview${path}`)).policy).toBeNull();
      expect((await call("update_page", { path, content: "<script>2</script>" })).stopped).toBeUndefined();
      await call("move_page", { from: path, to: `/moved${path}` });
      expect(await call("get_page", { path: `/moved${path}` })).toMatchObject({ full_access: true });
    }
  });

  it("keeps its home list as it was, whatever the layout writes", async () => {
    await call("set_site_info", { head: LAYOUT });
    const { text, policy } = await get("/");
    expect(policy).toBeNull();
    expect(text).toContain(LAYOUT);
  });

  it("is told of a new page its layout does not fully work on, in the reply and the admin's list", async () => {
    const reply = await call("publish_page", { path: "/new", content: "# New" });
    expect(reply.stopped).toBeUndefined();
    await call("set_site_info", { head: "<script>document.write(new Date().getFullYear())</script>" });
    expect((await call("publish_page", { path: "/new", content: "# New", overwrite: true })).stopped).toBeUndefined();
    await call("set_site_info", { head: LAYOUT });
    expect((await call("publish_page", { path: "/new", content: "# New", overwrite: true })).stopped).toEqual([
      expect.stringContaining("layout"),
    ]);
    await fromBefore("/old", "# Old");
    await call("publish_page", { path: "/game", content: html("<script>localStorage.a = 1</script>") });
    const { pages } = await call("list_stopped", {});
    expect(pages.map((page: { path: string }) => page.path)).toEqual(["/game", "/new"]);
  });

  const upload = (path: string, type: string, text = "x") =>
    call("upload_asset", { path, file: new File([text], path.split("/").pop()!, { type }) });
  const sent = async (path: string) => {
    const { headers } = await t.fetch(`/assets${path}`);
    return ["content-type", "content-disposition", "content-security-policy", "x-content-type-options", "service-worker-allowed"].map(
      (name) => headers.get(name)?.replace(/;.*/, "").replace(/ .*/, "") ?? null,
    );
  };

  it("keeps every file as it was, and a new version of it", async () => {
    const files = { "/a.html": "text/html", "/a.svg": "image/svg+xml", "/a.js": "text/plain", "/a.odd": "odd" };
    for (const [path, type] of Object.entries(files)) {
      await upload(path, type);
      const [{ asset }] = await t.db.select({ asset: assets.asset }).from(assets).where(eq(assets.path, path));
      const { isolated, ...old } = asset;
      expect(isolated).toBe(true);
      await t.db.update(assets).set({ asset: old }).where(eq(assets.path, path));
      for (const _ of [1, 2]) {
        const reply = await upload(path, type, "localStorage");
        expect(reply.stopped).toBeUndefined();
        expect(await sent(path)).toEqual([reply.content_type, "inline", null, null, null]);
      }
      await call("move_asset", { from: path, to: `/moved${path}` });
      expect((await sent(`/moved${path}`))[2]).toBeNull();
    }
  });

  it("isolates a document put over an old file that was none", async () => {
    await upload("/a.png", "image/png");
    const [{ asset }] = await t.db.select({ asset: assets.asset }).from(assets).where(eq(assets.path, "/a.png"));
    const { isolated: _, ...old } = asset;
    await t.db.update(assets).set({ asset: old }).where(eq(assets.path, "/a.png"));
    await upload("/a.png", "text/html");
    expect((await sent("/a.png"))[2]).toBe("sandbox");
  });

  it("opens a new file, cut off only when it can run a script", async () => {
    const NEW = ["nosniff", "https://none.invalid/"];
    for (const [path, type] of [["/a.pdf", "application/pdf"], ["/a.ics", "text/calendar"], ["/a.png", "image/png"]]) {
      await upload(path, type);
      expect(await sent(path)).toEqual([type, "inline", null, ...NEW]);
    }
    for (const type of ["text/html", "image/svg+xml", "application/xml", "text/xml", "application/rss+xml", "application/xhtml+xml"]) {
      await upload("/doc", type);
      expect(await sent("/doc")).toEqual([type, "inline", "sandbox", ...NEW]);
      await call("delete_asset", { path: "/doc" });
    }
    for (const [path, type, as] of [["/b.js", "application/octet-stream", "text/javascript"], ["/b.css", "text/plain", "text/css"], ["/b.txt", "text/plain", "text/plain"]]) {
      await upload(path, type);
      expect(await sent(path)).toEqual([as, "inline", null, ...NEW]);
    }
    const reply = await upload("/game.html", "text/html", "<script>localStorage.a = 1</script>");
    expect(reply.stopped).toEqual([expect.stringContaining("localStorage")]);
  });
});

// A form the browser submits itself, with no script, carries the reader's cookies from the site's own origin.
describe("a form in a stored page that posts to the API", () => {
  const FORM = '<form method="post" action="/api/v1/delete_page"><input type="hidden" name="path" value="/kept"><button>Play</button></form>';
  const clicked = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "upgrade-insecure-requests": "1" };
  const URLENCODED = "application/x-www-form-urlencoded";

  beforeEach(async () => {
    await call("publish_page", { path: "/kept", content: "still here" });
  });

  const post = (headers: Record<string, string>, body: string, path = "/api/v1/delete_page") =>
    t.as(owner).fetch(path, { method: "POST", headers, body });
  const kept = async () => expect((await get("/p/kept", t)).text).toContain("still here");

  it("is refused to a signed-in reader, from an old page and a new one, and deletes nothing", async () => {
    await fromBefore("/old", html(FORM));
    await call("publish_page", { path: "/new", content: html(FORM) });
    expect((await get("/p/old")).policy).toBeNull();
    expect((await get("/p/new")).policy).toMatch(SANDBOXED);
    for (const path of ["/old", "/new"]) {
      expect((await get(`/p${path}`)).text).toContain(FORM);
      expect((await post({ "content-type": URLENCODED, ...clicked }, "path=%2Fkept")).status, path).toBe(403);
      await kept();
    }
  });

  it("is refused at every write the site has", async () => {
    const { paths } = (await (await t.as(owner).fetch("/api/platform/openapi.json")).json()) as { paths: Record<string, object> };
    const writes = Object.entries(paths).filter(([, methods]) => "post" in methods);
    expect(writes.length).toBeGreaterThan(30);
    for (const [path] of writes) {
      const refused = await post({ "content-type": URLENCODED, ...clicked }, "", path.replace(/\{\w+\}/g, "x"));
      expect([path, refused.status]).toEqual([path, 403]);
    }
  });

  it("is the only call refused: a script's, a token's and an AI client's work as before", async () => {
    const json = { "content-type": "application/json" };
    const script = { ...json, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" };
    const publish = (path: string) => JSON.stringify({ path, content: "x" });
    expect((await post(script, publish("/a"), "/api/v1/publish_page")).status).toBe(200);
    const token = await tokenFor(t, owner, "write");
    const bearer = { method: "POST", headers: { ...json, authorization: `Bearer ${token}` } };
    expect((await t.fetch("/api/v1/publish_page", { ...bearer, body: publish("/b") })).status).toBe(200);
    const { result } = (await t.as(owner).mcp("tools/call", { name: "publish_page", arguments: { path: "/c", content: "x" } })) as any;
    expect(result.isError).toBeFalsy();
    const file = new FormData();
    file.set("path", "/a.txt");
    file.set("file", new File(["x"], "a.txt", { type: "text/plain" }));
    const { "content-type": _, ...sent } = script;
    expect((await t.as(owner).fetch("/api/v1/upload_asset", { method: "POST", headers: sent, body: file })).status).toBe(200);
    expect((await post(script, JSON.stringify({ path: "/kept" }))).status).toBe(200);
    expect((await t.fetch("/p/kept")).status).toBe(404);
  });
});

describe("set_full_access", () => {
  it("is refused to every token and client, and to anyone but the owner", async () => {
    await call("publish_page", { path: "/new", content: html("one") });
    const input = { path: "/new", full_access: true };
    for (const [cap, status] of [["write", 404], ["manage", 403]] as const) {
      const token = await tokenFor(t, owner, cap);
      await expect(t.as({ token } as never).call("set_full_access", input as never)).rejects.toMatchObject({ status });
    }
    const { result, error } = (await t.as(owner).mcp("tools/call", { name: "set_full_access", arguments: input })) as any;
    expect(error ?? result.isError).toBeTruthy();
    const reader = await t.signUp("reader@example.com");
    await expect(t.as(reader).call("set_full_access", input as never)).rejects.toMatchObject({ status: 404 });
    await expect(t.call("set_full_access", input as never)).rejects.toThrow();
    expect(await call("get_page", { path: "/new" })).toMatchObject({ full_access: false });
  });
});

describe("what a write says is stopped", () => {
  const stopped = async (content: string, path = "/new") => {
    const reply = await call("publish_page", { path, content, overwrite: true });
    expect(await call("get_page", { path })).toMatchObject({ full_access: reply.full_access });
    return reply.stopped;
  };

  it("names storage, the session and a worker, in the page or a script it leads to", async () => {
    expect(await stopped(html("<script>fetch('/data/x.json')</script>"))).toBeUndefined();
    expect(await stopped(html("<script>localStorage.a = 1</script>"))).toEqual([expect.stringContaining("localStorage")]);
    expect(await stopped(html("<script>fetch('/api/v1/list_pages')</script>"))).toEqual([expect.stringContaining("signed in")]);
    const script = (path: string, text: string) =>
      call("upload_asset", { path, file: new File([text], path.split("/").pop()!, { type: "text/javascript" }) });
    await script("/app/main.js", 'import "./engine.js";');
    await script("/app/engine.js", 'import "./main.js"; new Worker("/assets/app/w.js")');
    expect(await stopped(html('<script type="module" src="/assets/app/main.js"></script>'))).toEqual([expect.stringContaining("worker")]);
    await call("set_full_access", { path: "/new", full_access: true });
    expect(await stopped(html("<script>localStorage.a = 1</script>"))).toBeUndefined();
  });

  it("names private and hidden files and data", async () => {
    await call("put_item", { path: "/trip/stops", id: "a", fields: {} });
    await call("upload_asset", { path: "/trip/a.png", file: new File(["x"], "a.png", { type: "image/png" }) });
    await call("set_privacy", { path: "/trip", private: true });
    expect(await stopped(html(`<img src="/assets/trip/a.png"><script>fetch('/data/trip/stops.json')</script>`), "/trip")).toEqual([
      expect.stringContaining("/trip/a.png, /trip/stops"),
    ]);
    const { stopped: draft } = await call("publish_page", { path: "/later", content: html('<img src="/assets/later/a.png">'), draft: true });
    expect(draft).toBeUndefined();
    await call("upload_asset", { path: "/later/a.png", file: new File(["x"], "a.png", { type: "image/png" }) });
    expect((await call("get_page", { path: "/later", draft: true })).stopped).toEqual([expect.stringContaining("/later/a.png")]);
  });

  it("names a Markdown page's own script, and not one it only shows", async () => {
    expect(await stopped("a <script>1</script>")).toEqual([expect.stringContaining("own text")]);
    expect(await stopped("`<script>1</script>`")).toBeUndefined();
  });

  it("tells a reader nothing", async () => {
    await stopped(html("<script>localStorage.a = 1</script>"));
    const reader = await t.signUp("reader@example.com");
    expect(await t.as(reader).call("get_page", { path: "/new" } as never)).not.toHaveProperty("stopped");
  });
});
