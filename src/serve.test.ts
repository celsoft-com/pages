import { readFileSync } from "node:fs";
import { testApp } from "@celsoft/platform/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX } from "./render/policy";
import { assets } from "./schema";
import { assetFile } from "./store";
import { withoutNonce } from "./test/platform";
import app from "./worker";

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

const call = (name: string, input: Record<string, unknown>) => t.as(owner).call(name, input) as Promise<any>;

describe("/p", () => {
  it("themes markdown and runs its templates", async () => {
    await call("put_item", { path: "/trip/stops", id: "louvre", fields: { name: "Louvre" } });
    await call("publish_page", {
      path: "/trip",
      content: '# Trip\n\n```pages\n{% for s in collections["/trip/stops"] %}<b>{{ s.name }}</b>{% endfor %}\n```',
    });
    const response = await t.fetch("/p/trip");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("<title>Trip</title>");
    expect(body).toContain("<b>Louvre</b>");
  });

  it("serves html exactly as written", async () => {
    const html = "<!doctype html><title>Raw</title><p>as is</p>";
    await call("publish_page", { path: "/raw", content: html });
    expect(await (await t.fetch("/p/raw")).text()).toBe(html);
  });

  it("sends /p/root to /", async () => {
    await call("publish_page", { path: "/root", content: "# Home" });
    const response = await t.fetch("/p/root", { redirect: "manual" });
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/");
  });

  it("answers 404 for a page that is not there", async () => {
    expect((await t.fetch("/p/missing")).status).toBe(404);
  });

  it("reads the live copy, never the draft", async () => {
    await call("publish_page", { path: "/about", content: "# Live" });
    await call("update_page", { path: "/about", content: "# Draft", draft: true });
    expect(await (await t.fetch("/p/about")).text()).toContain("<title>Live</title>");
  });
});

describe("/preview", () => {
  it("renders the working copy for whoever may write the page", async () => {
    await call("publish_page", { path: "/about", content: "# Live" });
    await call("update_page", { path: "/about", content: "# Draft", draft: true });
    const response = await t.as(owner).fetch("/preview/about");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).toContain(">Draft</h1>");
    expect(body).not.toContain(">Live</h1>");
  });

  it("answers anyone else exactly as it answers a path with nothing there", async () => {
    await call("publish_page", { path: "/about", content: "# Live" });
    await call("update_page", { path: "/about", content: "# Draft", draft: true });
    const guest = await t.signUp("guest@example.com");
    for (const caller of [t, t.as(guest)]) {
      const drafted = await caller.fetch("/preview/about");
      const missing = await caller.fetch("/preview/nothing");
      expect(drafted.status).toBe(404);
      expect(withoutNonce(await drafted.text()).replaceAll("about", "nothing")).toBe(withoutNonce(await missing.text()));
    }
  });
});

describe("/", () => {
  it("lists public pages until /root is published", async () => {
    await call("publish_page", { path: "/about", content: "# About" });
    expect(await (await t.fetch("/")).text()).toContain('<a href="/p/about">About</a>');
    await call("publish_page", { path: "/root", content: "# Welcome" });
    expect(await (await t.fetch("/")).text()).toContain("<title>Welcome</title>");
  });
});

describe("/data", () => {
  it("serves a collection as a bare array in order", async () => {
    await call("put_item", { path: "/trip/stops", id: "b", fields: { n: 2 } });
    await call("put_item", { path: "/trip/stops", id: "a", fields: { n: 1, where: { lat: 1.5 } } });
    const response = await t.fetch("/data/trip/stops.json");
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual([
      { id: "b", n: 2 },
      { id: "a", n: 1, where: { lat: 1.5 } },
    ]);
  });

  it("serves the index of collections", async () => {
    await call("put_item", { path: "/trip/stops", id: "a", fields: {} });
    expect(await (await t.fetch("/data/_collections.json")).json()).toMatchObject([
      { path: "/trip/stops", url: "/data/trip/stops.json", count: 1 },
    ]);
  });

  it("answers the old site's JSON 404 without .json or for a missing collection", async () => {
    await call("put_item", { path: "/trip/stops", id: "a", fields: {} });
    for (const url of ["/data/trip/stops", "/data/nothing.json"]) {
      const response = await t.fetch(url);
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toMatch(/application\/json/);
      expect(await response.json()).toEqual({ error: "Not found" });
    }
  });

  it("answers a refused private collection exactly as a missing one", async () => {
    await call("put_item", { path: "/diary/days", id: "a", fields: {} });
    await call("publish_page", { path: "/diary", content: "# Diary" });
    await call("set_privacy", { path: "/diary", private: true });
    expect((await t.as(owner).fetch("/data/diary/days.json")).status).toBe(200);
    const answer = async (url: string) => {
      const response = await t.fetch(url);
      const headers = [...response.headers].filter(([name]) => name !== "date");
      return { status: response.status, headers, body: await response.text() };
    };
    const refused = await answer("/data/diary/days.json");
    expect(refused.status).toBe(404);
    expect(refused).toEqual(await answer("/data/nothing.json"));
    expect(refused.body).toBe('{"error":"Not found"}');
  });
});

describe("/assets", () => {
  it("serves the bytes with their content type", async () => {
    const asset = {
      key: "trip~map.svg",
      path: "/trip/map.svg",
      filename: "map.svg",
      contentType: "image/svg+xml",
      size: 6,
      createdAt: Date.now(),
    };
    await t.files.put(assetFile(asset), "<svg/>", asset.contentType);
    await t.db.insert(assets).values({ key: asset.key, path: asset.path, asset });
    const response = await t.fetch("/assets/trip/map.svg");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(await response.text()).toBe("<svg/>");
    expect((await t.fetch("/assets/trip/none.svg")).status).toBe(404);
  });

  // Uploads a file and answers how a browser is told to treat it, from the first answer and from the kept copy.
  const headersOf = async (name: string, type: string) => {
    const path = `/up/${name.toLowerCase()}`;
    await call("upload_asset", { file: new File(["<script>alert(1)</script>"], name, { type }), path });
    const answers = [];
    for (const kept of ["miss", "hit"]) {
      const { status, headers } = await t.fetch(`/assets${encodeURI(path)}`);
      expect([status, headers.get("platform-cache"), headers.get("x-content-type-options")], name).toEqual([200, kept, "nosniff"]);
      // No stored file may become a service worker, which would outlive the page that registered it.
      expect(headers.get("service-worker-allowed"), name).toBe("https://none.invalid/");
      answers.push([headers.get("content-disposition"), headers.get("content-security-policy")]);
    }
    expect(answers[1]).toEqual(answers[0]);
    return answers[0];
  };
  it("opens a file under its own name, and a photo or a PDF with no policy", async () => {
    expect(await headersOf("It's (1).pdf", "application/pdf")).toEqual(["inline; filename*=UTF-8''It%27s%20%281%29.pdf", null]);
    expect(await headersOf("Photo.png", "image/png")).toEqual(["inline; filename*=UTF-8''Photo.png", null]);
  });

  it("opens one that can run a script, for a page to frame, in an origin of its own that holds no session", async () => {
    for (const [name, type] of [
      ["Clip.html", "text/html"],
      ["Clip.html", "Text/HTML; charset=utf-8"],
      ["Logo.svg", "image/svg+xml"],
      ["Feed.xml", "application/xml"],
      ["Page.xhtml", "application/xhtml+xml"],
    ])
      expect(await headersOf(name, type)).toEqual([`inline; filename*=UTF-8''${name}`, SANDBOX]);
    expect(SANDBOX).toMatch(/^sandbox /);
    expect(SANDBOX).not.toContain("allow-same-origin");
  });

  it("downloads one whose type can't be read for certain, locked", async () => {
    for (const type of ["text/html,x", "text", "text/html x"])
      expect(await headersOf("Odd.bin", type)).toEqual(["attachment; filename*=UTF-8''Odd.bin", "sandbox; default-src 'none'"]);
  });

  it("sends a script with no policy, which would stop a worker it starts", async () => {
    for (const type of ["text/javascript", "application/javascript; charset=utf-8", "application/x-javascript"])
      expect(await headersOf("Worker.js", type)).toEqual(["inline; filename*=UTF-8''Worker.js", null]);
  });
});

describe("/favicon.ico", () => {
  it("serves the built-in icon until one is uploaded to /root", async () => {
    const response = await t.fetch("/favicon.ico");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
  });

  it("serves the first favicon name found in /root, with its own type", async () => {
    const upload = (name: string, type: string) =>
      call("upload_asset", { file: new File([name], name, { type }), path: `/root/${name}` });
    await upload("favicon.png", "image/png");
    await upload("favicon.svg", "image/svg+xml");
    const response = await t.fetch("/favicon.ico");
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(await response.text()).toBe("favicon.svg");
  });

  it("is never shown as a page, whatever type its upload gave", async () => {
    const file = new File(["<script>alert(1)</script>"], "favicon.svg", { type: "text/html" });
    await call("upload_asset", { file, path: "/root/favicon.svg" });
    const { headers } = await t.fetch("/favicon.ico");
    expect(["content-type", "content-security-policy"].map((name) => headers.get(name))).toEqual([
      "image/svg+xml",
      "sandbox; default-src 'none'",
    ]);
  });

  it("is never a script, so it cannot be a service worker over the whole site", async () => {
    const file = new File(["self.onfetch = () => {}"], "favicon.ico", { type: "text/javascript" });
    await call("upload_asset", { file, path: "/root/favicon.ico" });
    const { headers } = await t.fetch("/favicon.ico");
    expect([headers.get("content-type"), headers.get("x-content-type-options")]).toEqual(["image/x-icon", "nosniff"]);
  });
});

describe("frontend files", () => {
  it("serves robots.txt from public/", async () => {
    const response = await t.fetch("/robots.txt");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await response.text()).toBe(readFileSync("public/robots.txt", "utf8"));
  });
});

describe("caching", () => {
  it("keeps a page, and any write empties it", async () => {
    await call("publish_page", { path: "/about", content: "# About" });
    expect((await t.fetch("/p/about")).headers.get("platform-cache")).toBe("miss");
    expect((await t.fetch("/p/about")).headers.get("platform-cache")).toBe("hit");

    // A write anywhere empties every kept page, because a template on one page may read any other.
    await call("put_item", { path: "/elsewhere", id: "a", fields: { name: "A" } });
    const after = await t.fetch("/p/about");
    expect(after.headers.get("platform-cache")).toBe("miss");
  });

  it("serves the new content after the page itself changes", async () => {
    await call("publish_page", { path: "/about", content: "# About" });
    await t.fetch("/p/about");
    await call("update_page", { path: "/about", content: "# Changed" });
    expect(await (await t.fetch("/p/about")).text()).toContain("Changed");
  });

  it("keeps one copy whatever the query, and still asks a private path's gate first", async () => {
    await call("publish_page", { path: "/about", content: "# About" });
    await t.fetch("/p/about");
    expect((await t.fetch("/p/about?v=1")).headers.get("platform-cache")).toBe("hit");

    await call("set_privacy", { path: "/about", private: true });
    expect((await t.as(owner).fetch("/p/about?v=1")).status).toBe(200);
    expect((await t.as(owner).fetch("/p/about?v=2")).headers.get("platform-cache")).toBe("hit");
    for (const url of ["/p/about", "/p/about?v=1", "/p/about?v=2"]) expect((await t.fetch(url)).status, url).toBe(404);
  });

  it("never keeps a draft preview", async () => {
    await call("publish_page", { path: "/about", content: "# About" });
    await t.as(owner).fetch("/preview/about");
    expect((await t.as(owner).fetch("/preview/about")).headers.get("platform-cache")).toBeNull();
  });

  it("empties nothing on a read", async () => {
    await call("publish_page", { path: "/about", content: "# About" });
    await t.fetch("/p/about");
    await call("list_pages", {});
    expect((await t.fetch("/p/about")).headers.get("platform-cache")).toBe("hit");
  });
});

describe("links in templates", () => {
  it("give a page's url, and turn any path into one with page_url", async () => {
    await call("publish_page", { path: "/about", content: "# About" });
    await call("publish_page", {
      path: "/links",
      content:
        '# Links\n\n```pages\n{% for p in site.pages %}[{{ p.url }}]{% endfor %}' +
        ' {{ "/about" | page_url }} {{ "/root" | page_url }} {{ "/assets/a.png" | page_url }} {{ "https://x.example/" | page_url }}\n```',
    });
    const body = await (await t.fetch("/p/links")).text();
    expect(body).toContain("[/p/about][/p/links] /p/about / /assets/a.png https://x.example/");
  });
});
