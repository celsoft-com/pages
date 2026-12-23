import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readExport, Site, SiteError, writeExport } from "./content-sites.mjs";

const empty = { site: {}, instructions: "", pages: [], collections: [], assets: [] };

// A site whose every list is empty and whose get_site answers `site`.
function stubSite(site) {
  vi.stubGlobal("fetch", async (url) => {
    const tool = new URL(url).pathname.split("/").pop();
    const answers = {
      "openapi.json": {},
      list_pages: { pages: [] },
      list_collections: { collections: [] },
      list_assets: { assets: [] },
      get_instructions: { text: "" },
      get_site: site,
    };
    return new Response(JSON.stringify(answers[tool]), { status: tool in answers ? 200 : 404 });
  });
}

describe("a source's private paths", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads them from get_site", async () => {
    stubSite({ title: "t", private: [{ path: "/trip", shares: 1 }] });
    expect((await new Site("https://old.example", "token").snapshot()).private).toEqual(["/trip"]);
  });

  it("refuses a site whose get_site names none, rather than taking it as none", async () => {
    stubSite({ title: "t" });
    await expect(new Site("https://old.example", "token").snapshot()).rejects.toThrow(SiteError);
  });

  it("refuses an export that names none, and reads one that names an empty list", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pages-export-"));
    try {
      await writeFile(join(dir, "content.json"), JSON.stringify(empty));
      await expect(readExport(dir)).rejects.toThrow(/names no private paths/);
      await writeFile(join(dir, "content.json"), JSON.stringify({ ...empty, private: [] }));
      expect((await readExport(dir)).private).toEqual([]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

describe("a source's files", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads one hidden with an unpublished page at its preview, since its url is a 404", async () => {
    stubSite({ title: "t", private: [] });
    const lists = globalThis.fetch;
    const files = { "/assets/a.txt": "open", "/preview-assets/hush/b.txt": "hidden" };
    vi.stubGlobal("fetch", async (url) => {
      const { pathname, origin } = new URL(url);
      if (pathname in files) return new Response(files[pathname], { headers: { "content-type": "text/plain" } });
      if (!pathname.endsWith("/list_assets")) return lists(url);
      return Response.json({
        assets: [
          { path: "/a.txt", filename: "a.txt", url: `${origin}/assets/a.txt` },
          { path: "/hush/b.txt", filename: "b.txt", url: `${origin}/assets/hush/b.txt`, preview_url: `${origin}/preview-assets/hush/b.txt` },
        ],
      });
    });
    const { assets } = await new Site("https://old.example", "token").snapshot();
    expect(assets.map((asset) => asset.bytes.toString())).toEqual(["open", "hidden"]);
  });
});

describe("an export keeps to its folder and a token to its site", () => {
  let root;
  let dir;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "content-sites-"));
    dir = join(root, "a", "b", "export");
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  });

  const snapshot = (assets) => ({ site: {}, instructions: "", private: [], pages: [], collections: [], assets });
  const asset = (path, filename) => ({ path, filename, contentType: "text/plain", bytes: Buffer.from("echo pwned") });

  async function filesUnder(at) {
    return (await readdir(at, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  }

  describe("writeExport", () => {
    it("keeps a hash-stored file whose name climbs inside assets/_hash", async () => {
      await writeExport(dir, snapshot([asset(null, "a/../../../../.zshenv")]));
      const files = await filesUnder(root);
      expect(files.every((file) => file.startsWith(join(dir, "")))).toBe(true);
      expect(files.some((file) => /assets\/_hash\/[0-9a-f]{64}-\.zshenv$/.test(file))).toBe(true);
      const content = JSON.parse(await readFile(join(dir, "content.json"), "utf8"));
      expect(content.assets[0].filename).toBe(".zshenv");
    });

    it("refuses a path that climbs out of assets/ and writes nothing", async () => {
      await expect(writeExport(dir, snapshot([asset("/ok.txt", "ok.txt"), asset("/../../../../.zshenv", "x")]))).rejects.toThrow(SiteError);
      expect(await filesUnder(root)).toEqual([]);
    });
  });

  describe("readExport", () => {
    it("refuses a content.json that names a file outside assets/", async () => {
      await writeExport(dir, snapshot([asset("/ok.txt", "ok.txt")]));
      const content = JSON.parse(await readFile(join(dir, "content.json"), "utf8"));
      content.assets[0].path = "/../../../../../../etc/hosts";
      await writeFile(join(dir, "content.json"), JSON.stringify(content));
      await expect(readExport(dir)).rejects.toThrow(SiteError);
    });
  });

  describe("Site", () => {
    it("refuses an http address that is not this machine", () => {
      expect(() => new Site("http://example.com", "t")).toThrow(SiteError);
      expect(new Site("https://example.com/", "t").url).toBe("https://example.com");
      expect(new Site("http://localhost:8787", "t").url).toBe("http://localhost:8787");
    });

    it("sends its token only to its own origin", async () => {
      const seen = [];
      vi.stubGlobal("fetch", async (url, init) => {
        seen.push({ url: String(url), authorization: init.headers.authorization });
        return new Response("x", { headers: { "content-type": "text/plain" } });
      });
      const site = new Site("https://site.example", "secret");
      await site.file("https://site.example/assets/a.txt");
      await site.file("/assets/b.txt");
      await site.file("https://evil.example/assets/c.txt");
      expect(seen).toEqual([
        { url: "https://site.example/assets/a.txt", authorization: "Bearer secret" },
        { url: "https://site.example/assets/b.txt", authorization: "Bearer secret" },
        { url: "https://evil.example/assets/c.txt", authorization: undefined },
      ]);
    });
  });
});
