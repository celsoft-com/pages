import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readExport, Site, SiteError } from "./content-sites.mjs";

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
