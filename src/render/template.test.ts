import { testApp } from "@celsoft/platform/testing";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as service from "../pages/service";
import app from "../worker";

// Storage on a Worker is a network read, so every page read here waits as one would there.
const reads = new Map<string, number>();
vi.mock("../pages/service", async (original) => {
  const real = await original<typeof service>();
  return {
    ...real,
    getPage: async (...args: Parameters<typeof real.getPage>) => {
      if (slow) {
        reads.set(args[1], (reads.get(args[1]) ?? 0) + 1);
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return real.getPage(...args);
    },
  };
});
let slow = false;

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  slow = false;
  reads.clear();
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

const call = (name: string, input: Record<string, unknown>) => t.as(owner).call(name, input) as Promise<any>;

// sean.celsoft.com's home page: recent renders title once and row for the rest, and row renders title.
const TEMPLATES = {
  "/root/templates/title": "{{ p.title }}",
  "/root/templates/row": '<a class="row" href="{{ p.path }}">{% render "/root/templates/title", p: p, pages: pages %}</a>',
  "/root/templates/recent":
    '{%- assign stream = pages | where: "meta.date" | sort: "meta.date" | reverse -%}' +
    "{%- for p in stream -%}{%- if forloop.first %}" +
    '<b>{% render "/root/templates/title", p: p, pages: pages %}</b>' +
    '{%- else %}{% render "/root/templates/row", p: p, pages: pages %}{%- endif -%}{%- endfor %}',
};

it("renders nested templates within the limit when every read waits, reading each file once", async () => {
  for (const [path, content] of Object.entries(TEMPLATES)) await call("publish_page", { path, content, format: "html" });
  for (let i = 1; i <= 8; i++)
    await call("publish_page", { path: `/essay/e${i}`, content: `# Essay ${i}`, meta: { date: `2026-01-0${i}` } });
  await call("publish_page", { path: "/root", content: '# Home\n\n```pages\n{% render "/root/templates/recent", pages: site.pages %}\n```' });
  slow = true;
  const html = await (await t.fetch("/")).text();
  expect(html).not.toContain("Template error");
  expect(html).toContain('<a class="row" href="/essay/e1">Essay 1</a>');
  for (const path of Object.keys(TEMPLATES)) expect(reads.get(path)).toBe(1);
}, 30000);

describe("a template on a private path", () => {
  const PRIVATE = "the private plan";
  const fence = (source: string) => `# Page\n\n\`\`\`pages\n${source}\n\`\`\``;
  const read = async (url: string, as: { fetch: typeof t.fetch } = t) => {
    const response = await as.fetch(url);
    expect(response.status).toBe(200);
    return response.text();
  };
  const template = (path: string, content: string) => call("publish_page", { path, content, format: "html" });

  async function siteWriter() {
    const writer = await t.signUp("writer@example.com");
    await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${writer.id}::uuid, 3)`);
    return t.as(writer);
  }

  beforeEach(async () => {
    await template("/secret/plan", PRIVATE);
    await call("set_privacy", { path: "/secret", private: true });
  });

  it.each(["render", "include", "layout"])("reads as missing to {%% %s %%} on a page outside that path", async (tag) => {
    const writer = await siteWriter();
    const publish = (path: string, content: string, format = "markdown") =>
      writer.call("publish_page", { path, content, format } as never);
    await publish("/leak", fence(`{% ${tag} "/secret/plan" %}`));
    await publish("/none", fence(`{% ${tag} "/secret/none" %}`));
    await publish("/shared", `{% ${tag} "/secret/plan" %}`, "html");
    await publish("/nested", fence('{% render "/shared" %}'));

    const leak = await read("/p/leak");
    expect(leak).toContain("Template error");
    expect(leak.replaceAll("/secret/plan", "/secret/none")).toBe(await read("/p/none"));
    for (const url of ["/p/leak", "/p/nested", "/preview/leak", "/preview/nested", "/preview-layout/p/leak"])
      expect(await read(url, t.as(owner))).not.toContain(PRIVATE);
    expect(await read("/p/nested")).not.toContain(PRIVATE);
  });

  it.each(["render", "include", "layout"])("still answers {%% %s %%} on a page inside that path, and only there", async (tag) => {
    const content = fence(`{% ${tag} "/secret/plan" %}`);
    await call("publish_page", { path: "/secret/page", content });
    await call("publish_page", { path: "/other/page", content });
    await call("set_privacy", { path: "/other", private: true });
    for (const root of ["/p", "/preview", "/preview-layout/p"]) {
      expect(await read(`${root}/secret/page`, t.as(owner))).toContain(PRIVATE);
      expect(await read(`${root}/other/page`, t.as(owner))).not.toContain(PRIVATE);
    }
  });

  it("follows the same rule when the layout draft holds it", async () => {
    await call("publish_page", { path: "/leak", content: fence('{% render "/secret/plan" %}') });
    await call("publish_page", { path: "/secret/page", content: fence('{% render "/secret/plan" %}') });
    await call("save_layout_draft", { templates: [{ path: "/secret/plan", content: "the drafted plan" }] });
    expect(await read("/preview-layout/p/secret/page", t.as(owner))).toContain("the drafted plan");
    const leak = await read("/preview-layout/p/leak", t.as(owner));
    expect(leak).toContain("Template error");
    expect(leak).not.toMatch(/the (drafted|private) plan/);
  });

  it("still wraps every page as the header the settings name, though what it renders follows the page", async () => {
    await template("/secret/header", '<nav>the header</nav>{% if page.path == "/nav" %}{% render "/secret/plan" %}{% endif %}');
    await call("set_site_info", { header: "/secret/header" });
    await call("publish_page", { path: "/about", content: "# About" });
    await call("publish_page", { path: "/nav", content: "# Nav" });
    for (const root of ["/p", "/preview-layout/p"]) {
      expect(await read(`${root}/about`, t.as(owner))).toContain("the header");
      const nav = await read(`${root}/nav`, t.as(owner));
      expect(nav).toContain("Template error");
      expect(nav).not.toContain(PRIVATE);
    }
  });
});
