import { testApp } from "@celsoft/platform/testing";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as service from "../assets/service";
import { SANDBOX } from "../render/policy";
import { tokenFor, withoutNonce } from "../test/platform";
import app from "../worker";

// Set to a path to make storing the file there fail, as storage can.
let failing: string | null = null;
vi.mock("../assets/service", async (original) => {
  const real = await original<typeof service>();
  return {
    ...real,
    putAsset: async (...args: Parameters<typeof real.putAsset>) => {
      if (failing !== null && args[1].path === failing) throw new Error("storage is down");
      return real.putAsset(...args);
    },
  };
});

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  failing = null;
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

type Call = (name: string, input?: Record<string, unknown>) => Promise<any>;
const call: Call = (name, input = {}) => t.as(owner).call(name, input) as Promise<any>;
const refusal = (promise: Promise<unknown>): Promise<string | null> =>
  promise.then(
    () => null,
    (error) => `${(error as { status: number }).status} ${(error as Error).message}`,
  );
const upload = (path: string, content: string | Uint8Array<ArrayBuffer>, type = "text/css") =>
  call("upload_asset", { file: new File([content], path.split("/").pop()!, { type }), path });
const read = async (url: string) => (await t.fetch(url)).text();
const preview = async (url: string) => (await t.as(owner).fetch(`/preview-layout${url}`)).text();

const HEADER = "/root/chrome/header";
const LINK = '<link rel="stylesheet" href="/assets/root/site.css">';

// A site with its own layout, a themed page and a page of its own HTML.
async function site() {
  await call("publish_page", { path: HEADER, content: "<nav>old nav</nav>", format: "html" });
  await upload("/root/site.css", "body { color: red }");
  await call("set_site_info", { title: "Trips", header: HEADER, head: LINK });
  await call("publish_page", { path: "/about", content: "# About" });
  await call("publish_page", { path: "/raw", content: `<!doctype html>${LINK}<p>raw</p>` });
}

const change = () =>
  call("save_layout_draft", {
    head: `${LINK}<meta name="new-head">`,
    templates: [{ path: HEADER, content: "<nav>new nav on {{ page.path }}</nav>" }],
    assets: [{ path: "/root/site.css", content: "body { color: blue }" }],
  });

async function granted(name: string, level: number) {
  const user = await t.signUp(`${name}@example.com`);
  await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${user.id}::uuid, ${level})`);
  return t.as(user);
}
const siteWriter = () => granted("writer", 3);

async function readToken() {
  return t.as({ token: await tokenFor(t, owner, "read") });
}

describe("the preview", () => {
  it("shows a drafted template, stylesheet and head on a real page, and the live page shows none", async () => {
    await site();
    const readAll = async () =>
      (await Promise.all(["/p/about", "/p/raw", "/", "/assets/root/site.css"].map(read))).map(withoutNonce);
    const live = await readAll();
    const saved = await change();
    expect(saved.preview_url).toMatch(/\/preview-layout$/);
    expect(saved.problems).toEqual([]);
    expect(saved.pieces).toMatchObject([
      { part: "asset", path: "/root/site.css", is_new: false, live_changed: false },
      { part: "head" },
      { part: "template", path: HEADER },
    ]);

    const page = await preview("/p/about");
    expect(page).toContain("new nav on /about");
    expect(page).toContain('<meta name="new-head">');
    expect(page).toContain('href="/preview-layout/assets/root/site.css"');
    expect(page).toContain(">About</h1>");
    expect(await preview("/assets/root/site.css")).toBe("body { color: blue }");
    expect(await preview("/p/raw")).toBe(
      '<!doctype html><link rel="stylesheet" href="/preview-layout/assets/root/site.css"><p>raw</p>',
    );
    expect(await preview("")).toContain("<h1>Contents</h1>");
    expect(await preview("")).toContain("new nav on ");
    expect(withoutNonce(await preview("/p/root"))).toBe(withoutNonce(await preview("")));

    expect(await readAll()).toEqual(live);
  });

  it("is never kept", async () => {
    await site();
    await change();
    for (const [url, status] of [["", 200], ["/p/about", 200], ["/assets/root/site.css", 200], ["/assets/root/x.png", 302]]) {
      await t.as(owner).fetch(`/preview-layout${url}`, { redirect: "manual" });
      const response = await t.as(owner).fetch(`/preview-layout${url}`, { redirect: "manual" });
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("platform-cache")).toBeNull();
    }
  });

  it("sends every reference to a drafted file to its draft, and leaves the rest at /assets", async () => {
    await site();
    await upload("/root/logo.svg", "<svg/>", "image/svg+xml");
    // Neither is drafted: one leads to a drafted file and one does not.
    await upload("/root/base.css", '@import "parts/colors.css"; .a { background: url(/assets/root/logo.svg) }');
    await upload("/root/plain.css", ".plain {}");
    await upload("/root/app.js", 'import "./lib.js";', "text/javascript");
    await call("publish_page", {
      path: "/tour",
      content:
        '# Tour\n\n<link href="/assets/root/base.css?v=2"><link href=/assets/root/plain.css>' +
        '<script src="/assets/root/app.js"></script><img src="/assets/root/logo.svg">\n\n```pages\n{% render "/root/t/card" %}\n```',
    });
    await call("publish_page", { path: "/root/t/card", content: "card", format: "html" });
    await call("save_layout_draft", {
      templates: [{ path: "/root/t/card", content: '<style>@import url("/assets/root/site.css");</style>' }],
      assets: [
        { path: "/root/site.css", content: '@import "./parts/colors.css"; b { background: url(logo.svg) }' },
        { path: "/root/parts/colors.css", content: ":root { --c: blue }" },
        { path: "/root/lib.js", content: "export {}" },
      ],
    });

    const page = await preview("/p/tour");
    expect(page).toContain('href="/preview-layout/assets/root/base.css?v=2"');
    expect(page).toContain("href=/assets/root/plain.css>");
    expect(page).toContain('src="/preview-layout/assets/root/app.js"');
    expect(page).toContain('img src="/assets/root/logo.svg"');
    expect(page).toContain('@import url("/preview-layout/assets/root/site.css")');
    expect(await preview("/assets/root/base.css")).toBe(
      '@import "/preview-layout/assets/root/parts/colors.css"; .a { background: url(/assets/root/logo.svg) }',
    );
    expect(await preview("/assets/root/site.css")).toBe(
      '@import "/preview-layout/assets/root/parts/colors.css"; b { background: url(logo.svg) }',
    );
    expect(await preview("/assets/root/app.js")).toBe('import "/preview-layout/assets/root/lib.js";');
    const script = await t.as(owner).fetch("/preview-layout/assets/root/lib.js");
    expect(script.headers.get("content-type")).toBe("text/javascript");
    // What a drafted stylesheet names by a relative address and the draft does not change is still at /assets.
    const logo = await t.as(owner).fetch("/preview-layout/assets/root/logo.svg", { redirect: "manual" });
    expect([logo.status, logo.headers.get("location")]).toEqual([302, "/assets/root/logo.svg"]);
  });

  it("sends a drafted file as it would a stored one, so a script in one never runs with the owner's session", async () => {
    await upload("/root/clip.html", "<p>live</p>", "text/html");
    await call("save_layout_draft", {
      assets: [
        { path: "/root/logo.svg", content: "<svg><script>alert(1)</script></svg>" },
        { path: "/root/clip.html", content: "<script>alert(1)</script>" },
        { path: "/root/worker.js", content: "postMessage(1)" },
      ],
    });
    const headersOf = async (name: string) => {
      const { headers } = await t.as(owner).fetch(`/preview-layout/assets/root/${name}`);
      expect(["cache-control", "x-content-type-options", "service-worker-allowed"].map((header) => headers.get(header))).toEqual([
        "no-store",
        "nosniff",
        "https://none.invalid/",
      ]);
      return ["content-type", "content-disposition", "content-security-policy"].map((header) => headers.get(header));
    };
    expect(await headersOf("logo.svg")).toEqual(["image/svg+xml", "inline; filename*=UTF-8''logo.svg", SANDBOX]);
    expect(await headersOf("clip.html")).toEqual(["text/html", "inline; filename*=UTF-8''clip.html", SANDBOX]);
    expect(await headersOf("worker.js")).toEqual(["text/javascript", "inline; filename*=UTF-8''worker.js", null]);
  });

  it("answers a page that is not there, and a page never published, as not found", async () => {
    await call("publish_page", { path: "/hush", content: "# Hush", draft: true });
    expect((await t.as(owner).fetch("/preview-layout/p/none")).status).toBe(404);
    expect((await t.as(owner).fetch("/preview-layout/p/hush")).status).toBe(404);
  });

  it("names the template and line of an error only a page shows", async () => {
    await site();
    await call("save_layout_draft", {
      templates: [{ path: HEADER, content: '<nav>\n{% if page.path == "/about" %}{% render page.path %}{% endif %}</nav>' }],
    });
    await call("publish_page", { path: "/plain", content: "# Plain" });
    expect(await preview("/p/plain")).not.toContain("Template error");
    await call("save_layout_draft", {
      templates: [{ path: HEADER, content: "<nav>\n{% for i in (1..3) %}{% render page.meta.x %}{% endfor %}</nav>" }],
    });
    expect(await preview("/p/about")).toMatch(/Template error: .*file:\/root\/chrome\/header, line:2/);
  });
});

describe("to anyone who may not change the site's settings", () => {
  const URLS = ["", "/p/about", "/p/root", "/p/trip", "/p/none", "/assets/root/site.css", "/assets/none.css"];
  const TOOLS: [string, Record<string, unknown>][] = [
    ["get_layout_draft", {}],
    ["read_layout_draft", { part: "head" }],
    ["save_layout_draft", { head: "x" }],
    ["edit_layout_draft", { part: "head", find: "a", replace: "b" }],
    ["publish_layout_draft", {}],
    ["discard_layout_draft", {}],
    ["restore_layout", {}],
  ];
  const READS: [string, Record<string, unknown>][] = [
    ["get_site", {}],
    ["list_pages", {}],
    ["list_assets", {}],
    ["list_bundle", { path: "/root" }],
    ["get_page", { path: HEADER }],
    ["get_page", { path: HEADER, draft: true }],
    ["get_page", { path: "/root/t/new" }],
    ["get_asset", { path: "/root/site.css" }],
    ["get_asset", { path: "/root/new.css" }],
  ];

  // Everything they can ask, the parts that differ on every answer left out.
  async function seenBy(as: { fetch: typeof t.fetch; call?: unknown }) {
    const seen: unknown[] = [];
    const live = ["/", "/p/about", "/p/raw", "/assets/root/site.css", "/assets/root/new.css", "/p/root/t/new"];
    for (const url of [...URLS.map((url) => `/preview-layout${url}`), ...live, "/data/_collections.json"]) {
      const response = await as.fetch(url, { redirect: "manual" });
      const headers = [...response.headers]
        .filter(([name]) => name !== "date" && name !== "server-timing")
        .map(([name, value]) => [name, withoutNonce(value)]);
      seen.push([url, response.status, headers, withoutNonce(await response.text())]);
    }
    if (as.call)
      for (const [name, input] of [...TOOLS, ...READS])
        seen.push(
          await (as.call as Call)(name, input).then(
            (result) => [name, result],
            (error) => [name, error.status, error.message],
          ),
        );
    return seen;
  }

  it("the draft does not exist: every answer is as it was before", async () => {
    await site();
    await call("publish_page", { path: "/trip", content: "# Trip" });
    const { link } = await call("share_path", { path: "/trip", label: "Dana" });
    const headers = { "x-access-link": link.split("#link=")[1] };
    const holder = { fetch: ((url: string, init?: RequestInit) => t.fetch(url, { ...init, headers })) as typeof t.fetch };
    const readers = [{ fetch: t.fetch }, holder, t.as(await t.signUp("guest@example.com")), await siteWriter(), await readToken()];
    // Twice, so what is kept at the edge is the same before and after.
    for (const reader of readers) await seenBy(reader as never);
    const before = [];
    for (const reader of readers) before.push(await seenBy(reader as never));
    await change();
    await call("save_layout_draft", {
      templates: [{ path: "/root/t/new", content: "new" }],
      assets: [{ path: "/root/new.css", content: "new" }],
    });
    await call("edit_layout_draft", { part: "head", find: "new-head", replace: "newer" });
    for (const [i, reader] of readers.entries()) expect(await seenBy(reader as never)).toEqual(before[i]);
  });

  it("the preview answers as a path with nothing there", async () => {
    await site();
    await change();
    for (const reader of [t, t.as(await t.signUp("guest@example.com")), await siteWriter(), await readToken()]) {
      const answer = async (url: string) =>
        withoutNonce(await (await reader.fetch(url)).text()).replaceAll(url, "").replaceAll(encodeURIComponent(url), "");
      const nothing = await answer("/p/zzz");
      for (const url of URLS) {
        expect((await reader.fetch(`/preview-layout${url}`)).status).toBe(404);
        expect(await answer(`/preview-layout${url}`)).toBe(nothing);
      }
      for (const [name, input] of TOOLS)
        expect(await refusal((reader.call as Call)(name, input))).toMatch(/^(404 not found|403 |401 Unauthorized$)/);
    }
  });
});

describe("a private template, to a manager of the site who cannot open it", () => {
  const PLAN = "/secret/plan";
  const as = (user: { call: unknown }): Call => (name, input = {}) => (user.call as Call)(name, input);

  async function secret(content = "<nav>the plan</nav>") {
    await site();
    await call("publish_page", { path: PLAN, content, format: "html" });
    await call("set_privacy", { path: "/secret", private: true });
    const user = await granted("manager", 5);
    return { manager: as(user), preview: async () => (await user.fetch("/preview-layout/p/about")).text() };
  }

  it("cannot be named as the header or footer, and answers as a missing one", async () => {
    const { manager, preview } = await secret();
    for (const part of ["header", "footer"]) {
      const answer = (path: string) => refusal(manager("save_layout_draft", { [part]: path }));
      const closed = await answer(PLAN);
      expect(closed).toMatch(/^400 No template is stored or drafted at \/secret\/plan/);
      expect(closed!.replaceAll("plan", "none")).toBe(await answer("/secret/none"));
      expect(await preview()).not.toContain("the plan");
    }
    expect((await manager("get_layout_draft")).pieces).toEqual([]);
  });

  it("is still the owner's to name, preview and publish, and nobody else's to publish", async () => {
    const { manager } = await secret();
    expect((await call("save_layout_draft", { header: PLAN })).problems).toEqual([]);
    expect(await preview("/p/about")).toContain("the plan");
    expect((await manager("get_layout_draft")).problems).toEqual([
      { part: "header", message: expect.stringContaining("no template is stored or drafted there") },
    ]);
    expect(await refusal(manager("publish_layout_draft"))).toMatch(/^400 The layout draft has problems/);
    expect(await read("/p/about")).toContain("old nav");
    await call("publish_layout_draft");
    expect(await read("/p/about")).toContain("the plan");
  });

  it("shows in no problem, whether a drafted template renders it, it is the live header or it is the home page", async () => {
    const { manager } = await secret("the plan {% nope %}");
    const problems = async (path: string) =>
      (await manager("save_layout_draft", { templates: [{ path: HEADER, content: `{% render "${path}" %}` }] })).problems;
    const closed = await problems(PLAN);
    expect(closed).toMatchObject([{ part: "template", path: HEADER, line: 1 }]);
    expect(JSON.parse(JSON.stringify(closed).replaceAll("plan", "none"))).toEqual(await problems("/secret/none"));

    await call("set_site_info", { header: PLAN });
    const save = (content: string) => manager("save_layout_draft", { templates: [{ path: HEADER, content }] });
    expect((await save("<nav>fine</nav>")).problems).toEqual([]);

    await call("set_site_info", { header: HEADER });
    await call("publish_page", { path: "/root", title: "Hush hush", content: "# Hush hush" });
    await call("set_privacy", { path: "/root", private: true });
    await call("publish_page", { path: "/chrome/header", content: "<nav>old nav</nav>", format: "html" });
    await call("discard_layout_draft");
    const named = await manager("save_layout_draft", {
      header: "/chrome/header",
      templates: [{ path: "/chrome/header", content: "{% render page.title %}" }],
    });
    expect(JSON.stringify(named.problems)).not.toMatch(/hush/i);
  });

  it("is in no list of the draft or of the layout before, and nothing says what is at its path", async () => {
    const { manager } = await secret();
    await call("save_layout_draft", {
      theme: "none",
      templates: [{ path: PLAN, content: "<nav>the new plan</nav>" }],
      assets: [{ path: "/secret/plan.css", content: "b {}" }],
    });
    const mine = [{ part: "theme" }];
    const seen = await manager("get_layout_draft");
    expect(seen.pieces).toMatchObject(mine);
    expect((await call("get_layout_draft")).pieces).toHaveLength(3);
    for (const [name, input] of [
      ["save_layout_draft", { theme: "none" }],
      ["edit_layout_draft", { part: "head", find: "stylesheet", replace: "stylesheet" }],
      ["discard_layout_draft", { part: "head" }],
    ] as const)
      expect(JSON.stringify(await manager(name, input))).not.toContain("secret");

    // Live, the drafted template is now a markdown page, and then one never published.
    await call("publish_page", { path: PLAN, content: "# Plan", format: "markdown", overwrite: true });
    expect((await call("get_layout_draft")).problems).toMatchObject([{ path: PLAN, message: expect.stringContaining("markdown") }]);
    expect(await manager("get_layout_draft")).toMatchObject({ pieces: mine, problems: [] });
    await call("delete_page", { path: PLAN });
    await call("publish_page", { path: PLAN, content: "x", format: "html", draft: true });
    expect((await call("get_layout_draft")).problems).toMatchObject([{ path: PLAN, message: expect.stringContaining("never been published") }]);
    expect(await manager("get_layout_draft")).toMatchObject({ pieces: mine, problems: [] });
    expect(await refusal(manager("publish_layout_draft"))).toBe("404 not found");

    await call("discard_draft", { path: PLAN });
    await call("publish_layout_draft", { overwrite: true });
    expect((await call("get_layout_draft")).previous).toHaveLength(3);
    expect((await manager("get_layout_draft")).previous).toEqual(mine);
  });

  it("stays in the draft when they discard the whole of it, and goes when the owner does", async () => {
    const { manager } = await secret();
    await call("save_layout_draft", {
      theme: "none",
      templates: [{ path: PLAN, content: "new" }, { path: HEADER, content: "new" }],
      assets: [{ path: "/secret/plan.css", content: "b {}" }],
    });
    expect(await manager("discard_layout_draft")).toMatchObject({ discarded: 2, pieces: [], problems: [] });
    expect((await call("get_layout_draft")).pieces).toMatchObject([
      { part: "asset", path: "/secret/plan.css" },
      { part: "template", path: PLAN },
    ]);
    expect(await manager("discard_layout_draft")).toMatchObject({ discarded: 0 });
    expect(await refusal(manager("publish_layout_draft"))).toMatch(/^400 There is no layout draft/);
    expect(await call("discard_layout_draft")).toMatchObject({ discarded: 2, pieces: [] });
  });

  it("does not come back with the layout before, once its path was closed", async () => {
    await site();
    await call("save_layout_draft", { header: "/new", templates: [{ path: "/new", content: "<nav>new nav</nav>" }] });
    await call("publish_layout_draft");
    await call("set_privacy", { path: HEADER, private: true });
    const manager = as(await granted("manager", 5));
    expect(await refusal(manager("restore_layout"))).toMatch(/^400 No template is stored or drafted at \/root\/chrome\/header/);
    expect(await read("/p/about")).toContain("new nav");
    await call("restore_layout");
    expect(await read("/p/about")).toContain("old nav");
  });
});

describe("publish_layout_draft", () => {
  it("puts every piece live together, on pages kept before it too", async () => {
    await site();
    await read("/p/about");
    expect((await t.fetch("/p/about")).headers.get("platform-cache")).toBe("hit");
    await change();
    await call("save_layout_draft", { assets: [{ path: "/root/new.js", content: "1" }], theme: "none" });
    const { published } = await call("publish_layout_draft");
    expect(published).toHaveLength(5);

    const page = await t.fetch("/p/about");
    expect(page.headers.get("platform-cache")).toBe("miss");
    const body = await page.text();
    expect(body).toContain("new nav on /about");
    expect(body).toContain('<meta name="new-head">');
    expect(body).toContain('href="/assets/root/site.css"');
    expect(body).not.toContain('<div class="wrap">');
    expect(await read("/assets/root/site.css")).toBe("body { color: blue }");
    expect(await read("/assets/root/new.js")).toBe("1");
    expect(await call("get_site")).toMatchObject({ title: "Trips", theme: "none", header: HEADER });
    expect((await call("get_layout_draft")).pieces).toEqual([]);
    expect(await refusal(call("publish_layout_draft"))).toMatch(/^400 There is no layout draft/);
  });

  it("puts back what was written when one piece fails, and keeps the draft", async () => {
    await site();
    await call("save_layout_draft", { templates: [{ path: "/root/t/new", content: "new" }] });
    await change();
    await call("save_layout_draft", { assets: [{ path: "/root/new.js", content: "1" }] });
    const before = [await read("/p/about"), await read("/assets/root/site.css")];
    failing = "/root/new.js";
    expect(await refusal(call("publish_layout_draft"))).toMatch(/^500 /);
    failing = null;
    expect((await t.fetch("/p/about")).headers.get("platform-cache")).toBe("miss");
    expect([await read("/p/about"), await read("/assets/root/site.css")]).toEqual(before);
    expect((await t.fetch("/p/root/t/new")).status).toBe(404);
    const draft = await call("get_layout_draft");
    expect(draft).toMatchObject({ previous: [], problems: [] });
    expect(draft.pieces.map((p: { live_changed: boolean }) => p.live_changed)).toEqual([false, false, false, false, false]);
    expect((await call("publish_layout_draft")).published).toHaveLength(5);
  });

  it("refuses a piece that changed live since it was drafted, and replaces it with overwrite", async () => {
    await site();
    await change();
    await upload("/root/site.css", "body { color: green }");
    expect((await call("get_layout_draft")).pieces[0]).toMatchObject({ path: "/root/site.css", live_changed: true });
    expect(await refusal(call("publish_layout_draft"))).toMatch(/^409 the asset \/root\/site\.css changed on the live site/);
    expect(await read("/assets/root/site.css")).toBe("body { color: green }");
    expect(await read("/p/about")).toContain("old nav");
    await call("publish_layout_draft", { overwrite: true });
    expect(await read("/assets/root/site.css")).toBe("body { color: blue }");
    await call("restore_layout");
    expect(await read("/assets/root/site.css")).toBe("body { color: green }");
  });

  it("leaves a template's own page draft alone, and get_layout_draft says there is one", async () => {
    await site();
    await call("update_page", { path: HEADER, content: "<nav>page draft</nav>", draft: true });
    await change();
    const { pieces } = await call("get_layout_draft");
    expect(pieces.find((p: { part: string }) => p.part === "template")).toMatchObject({ page_draft: true });
    expect(pieces.find((p: { part: string }) => p.part === "asset")).not.toHaveProperty("page_draft");
    await call("publish_layout_draft");
    expect(await call("get_page", { path: HEADER, draft: true })).toMatchObject({ content: "<nav>page draft</nav>" });
  });
});

describe("restore_layout", () => {
  it("brings back the layout before, removes what the publish added, and goes forward again", async () => {
    await site();
    const before = [await read("/p/about"), await read("/assets/root/site.css")];
    await change();
    await call("save_layout_draft", {
      templates: [{ path: "/root/t/new", content: "new" }],
      assets: [{ path: "/root/new.js", content: "1" }],
    });
    await call("publish_layout_draft");
    const after = [await read("/p/about"), await read("/assets/root/site.css")];
    expect((await call("get_layout_draft")).previous).toHaveLength(5);

    const { restored } = await call("restore_layout");
    expect(restored).toContainEqual({ part: "template", path: "/root/t/new", removed: true });
    expect([await read("/p/about"), await read("/assets/root/site.css")]).toEqual(before);
    expect((await t.fetch("/assets/root/new.js")).status).toBe(404);
    expect((await t.fetch("/p/root/t/new")).status).toBe(404);

    await call("restore_layout");
    expect([await read("/p/about"), await read("/assets/root/site.css")]).toEqual(after);
    expect(await read("/assets/root/new.js")).toBe("1");
  });

  it("refuses when there is none, and when a piece changed since", async () => {
    await site();
    expect(await refusal(call("restore_layout"))).toMatch(/^400 No layout has been published/);
    await change();
    await call("publish_layout_draft");
    await call("set_site_info", { head: "" });
    expect(await refusal(call("restore_layout"))).toMatch(/^409 the head changed on the live site/);
    await call("restore_layout", { overwrite: true });
    expect(await read("/p/about")).toContain("old nav");
  });
});

describe("broken Liquid", () => {
  it("is reported when it is saved, with its template and line, and cannot be published", async () => {
    await site();
    const save = (content: string) => call("save_layout_draft", { templates: [{ path: HEADER, content }] });
    expect((await save("<nav>\n{% if page %}\n</nav>")).problems).toEqual([
      { part: "template", path: HEADER, line: 2, message: "tag {% if page %} not closed" },
    ]);
    expect((await save("\n\n{{ page.title | nope }}")).problems).toMatchObject([{ line: 3, message: "undefined filter: nope" }]);
    expect((await save('\n{% render "/root/t/none" %}')).problems).toMatchObject([
      { part: "template", path: HEADER, line: 2, message: expect.stringContaining("/root/t/none") },
    ]);
    expect(await refusal(call("publish_layout_draft"))).toMatch(/^400 .*the template \/root\/chrome\/header, line 2: /);
    expect(await read("/p/about")).toContain("old nav");
    expect((await call("get_layout_draft")).problems).toHaveLength(1);

    const fixed = await call("save_layout_draft", { templates: [{ path: "/root/t/none", content: "now there" }] });
    expect(fixed.problems).toEqual([]);
  });

  it("is not seen in templates that work: one that draws a tree, two that name each other, and Liquid shown as text", async () => {
    const templates = {
      "/root/t/tree":
        '{% if depth < 3 %}{% assign d = depth | plus: 1 %}<i>{{ d }}</i>{% render "/root/t/tree", depth: d %}{% endif %}',
      "/root/t/a": 'A{% render "/root/t/b" %}',
      "/root/t/b": '{% if false %}{% render "/root/t/a" %}{% endif %}B',
      "/root/t/frame": "[{% block body %}{% endblock %}]",
      "/root/t/framed": '{% layout "/root/t/frame" %}{% block body %}in{% endblock %}',
      "/root/t/card": '{% for p in pages limit: 2 %}{{ p.title | split: " " | first }}{% endfor %}{% if x %}{% include x %}{% endif %}',
      [HEADER]:
        '{% render "/root/t/tree", depth: 0 %}{% render "/root/t/a" %}{% render "/root/t/framed" %}' +
        '{% raw %}{{ x | nope }}{% endraw %}{% comment %}{% render "/zz" %}{% endcomment %}',
    };
    const saved = await call("save_layout_draft", {
      header: HEADER,
      templates: Object.entries(templates).map(([path, content]) => ({ path, content })),
    });
    expect(saved.problems).toEqual([]);
    expect(await preview("")).toContain("<i>1</i><i>2</i><i>3</i>AB[in]{{ x | nope }}");
  });

  it("is found in templates that render one another without end, before memory runs out", async () => {
    const saved = await call("save_layout_draft", {
      header: HEADER,
      templates: [
        { path: HEADER, content: 'x\n{% render "/root/t/back" %}' },
        { path: "/root/t/back", content: `{% render "${HEADER}" %}` },
      ],
    });
    expect(saved.problems).toEqual([
      { part: "template", path: expect.any(String), line: expect.any(Number), message: expect.stringMatching(/more than 100 deep/) },
    ]);
    expect(await preview("")).toContain("more than 100 deep");
    expect(await refusal(call("publish_layout_draft"))).toMatch(/^400 .*more than 100 deep/);
  });

  it("is found in a header that parses but fails, in a live template a drafted one renders, and in a name", async () => {
    await site();
    const failing = await call("save_layout_draft", { templates: [{ path: HEADER, content: "\n{% render page.nothing %}" }] });
    expect(failing.problems).toMatchObject([{ part: "template", path: HEADER, line: 2 }]);
    await call("publish_page", { path: "/root/t/live", content: "x\n\n{% if %}", format: "html" });
    const nested = await call("save_layout_draft", { templates: [{ path: HEADER, content: '{% render "/root/t/live" %}' }] });
    expect(nested.problems).toMatchObject([{ part: "template", path: "/root/t/live", line: 3 }]);
    await call("discard_layout_draft");
    expect(await refusal(call("save_layout_draft", { footer: "/root/chrome/none" }))).toMatch(
      /^400 No template is stored or drafted at \/root\/chrome\/none to use as the footer/,
    );
    await call("save_layout_draft", { footer: "/root/chrome/none", templates: [{ path: "/root/chrome/none", content: "x" }] });
    expect((await call("discard_layout_draft", { part: "template", path: "/root/chrome/none" })).problems).toEqual([
      { part: "footer", message: expect.stringContaining("/root/chrome/none") },
    ]);
  });
});

describe("working on the draft", () => {
  it("edits a piece from the live one, reads it back, and discards one or all", async () => {
    await site();
    expect(await call("read_layout_draft", { part: "asset", path: "/root/site.css" })).toEqual({
      part: "asset",
      path: "/root/site.css",
      drafted: false,
      content: "body { color: red }",
    });
    expect(
      await call("edit_layout_draft", { part: "asset", path: "/root/site.css", find: "red", replace: "$&$'" }),
    ).toMatchObject({ replaced: 1, lines: [1] });
    expect(await call("read_layout_draft", { part: "asset", path: "/root/site.css", find: "body" })).toMatchObject({
      drafted: true,
      total: 1,
      lines: [{ line: 1, text: "body { color: $&$' }" }],
    });
    await call("save_layout_draft", { head: "", theme: "none" });
    expect(await call("discard_layout_draft", { part: "asset", path: "/root/site.css" })).toMatchObject({
      discarded: 1,
      pieces: [{ part: "head" }, { part: "theme" }],
    });
    expect(await call("discard_layout_draft")).toMatchObject({ discarded: 2, pieces: [] });
    expect(await call("get_site")).toMatchObject({ head: LINK, theme: "default" });
  });

  it("refuses what is not a template or a text file", async () => {
    await site();
    await upload("/root/photo.jpg", "JPEG", "image/jpeg");
    await call("publish_page", { path: "/hush", content: "x", format: "html", draft: true });
    const template = (path: string) => refusal(call("save_layout_draft", { templates: [{ path, content: "x" }] }));
    const asset = (path: string, content = "x") => refusal(call("save_layout_draft", { assets: [{ path, content }] }));
    expect(await template("/about")).toMatch(/^400 \/about is a markdown page/);
    expect(await template("/hush")).toMatch(/^400 \/hush holds a page that has never been published/);
    expect(await template("/")).toMatch(/^400 path must name/);
    expect(await asset("/root/photo.jpg")).toMatch(/^400 \/root\/photo\.jpg is image\/jpeg, not a text file/);
    expect(await asset("/root/new.png")).toMatch(/^400 \/root\/new\.png is not a text file/);
    expect(await asset("/root/a~b.css")).toMatch(/^400 /);
    expect(await asset("/root/big.css", "x".repeat(256 * 1024 + 1))).toMatch(/^400 the asset \/root\/big\.css is 256 KB and 1 byte; a tool takes text up to 256 KB/);
    expect(await refusal(call("save_layout_draft", {}))).toMatch(/^400 Pass head/);
    expect((await call("get_layout_draft")).pieces).toEqual([]);
  });

  it("keeps pieces saved at the same moment", async () => {
    await Promise.all(
      ["a", "b", "c", "d"].map((name) =>
        call("save_layout_draft", { assets: [{ path: `/root/${name}.css`, content: name }] }),
      ),
    );
    expect((await call("get_layout_draft")).pieces).toHaveLength(4);
  });
});
