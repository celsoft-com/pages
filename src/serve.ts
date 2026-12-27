import { EndpointError, page, route } from "@celsoft/platform";
import { z } from "zod";
import { fileHeaders, LOCKED } from "./assets/headers";
import { assetResponse, findAsset } from "./assets/service";
import { hiddenFiles } from "./hidden";
import { dropPage } from "./drop-page";
import { docsPage, referencePage } from "./docs/pages";
import { favicon } from "./favicon";
import { getCollection, manifest, MANIFEST_PATH, normalizeCollectionPath } from "./data/service";
import { contentsHtml, topLevel } from "./pages/contents";
import { loadLayoutPreview, PREVIEW_ROOT, redirectPage } from "./layout/preview";
import { normalizeAssetPath, normalizePath, ROOT_BUNDLE } from "./pages/path";
import { getPage, getStoredPage, listPages, previewOf } from "./pages/service";
import { type PagesApp, pointsFor, SITE_POINT } from "./pages-app";
import { PREVIEW_ASSETS, showHidden } from "./preview-files";
import { publicOnly, scopeOfPoint } from "./privacy";
import { addressOf, privateRedirect } from "./redirects";
import { loadChrome } from "./render/chrome";
import { renderMarkdown } from "./render/markdown";
import { expandFences, templateInput } from "./render/template";
import { layout } from "./render/theme";
import type { Kind } from "./transfer";
import type { LayoutView, Page } from "./types";

export const CACHE = { seconds: 3600 };
const REST = z.object({ path: z.string() });

// Every route is gated where its path sits: by the private path at or above it, or by the site.
const at = (normalize: (raw: string) => string, level: "read" | "write" | "manage" = "read") => ({
  point: ({ path }: { path: string }) => pointsFor(normalize(path)),
  level,
});

const notFound = (path: string) => new EndpointError(404, `Nothing is published at ${path}.`);

// Nothing is stored where the gate admitted the caller: a redirect a move left behind this gate, or the 404.
async function movedOrMissing(app: PagesApp, kind: Kind, path: string, shown: string): Promise<Response> {
  const moved = await privateRedirect(app, addressOf(kind, path));
  if (moved) return moved;
  throw notFound(shown);
}

type Gate = { point: string | null };

// Markdown is themed and runs its templates; HTML is served exactly as written. A view is the layout draft.
async function rendered(app: PagesApp, stored: Page, gate: Gate, view?: LayoutView): Promise<string> {
  if (stored.contentType === "html") return stored.body;
  const { chrome, context } = await loadChrome(app, templateInput(stored, scopeOfPoint(gate.point)), view);
  const content = await expandFences(stored.body, context, renderMarkdown);
  return layout({ title: stored.title, chrome, content });
}

// The page at /root is the home page; without one, / is the directory of the site's top-level pages.
async function homeHtml(app: PagesApp, gate: Gate, view?: LayoutView): Promise<string> {
  const stored = await (view ? view.page(ROOT_BUNDLE) : getPage(app, ROOT_BUNDLE));
  if (stored) return rendered(app, stored, gate, view);
  const { chrome } = await loadChrome(app, templateInput(null), view);
  return contentsHtml({ chrome, pages: await publicOnly(app, topLevel(await listPages(app)), (p) => p.path) });
}

const home = page({
  path: "/",
  routes: {
    "/": route(
      { access: { point: () => pointsFor(ROOT_BUNDLE), level: "read" }, cache: CACHE },
      (_params, app, _request, gate) => homeHtml(app, gate),
    ),
  },
});

const pages = page({
  path: "/p",
  routes: {
    "/*path": route({ params: REST, access: at(normalizePath), cache: CACHE }, async ({ path: raw }, app, _request, gate) => {
      const path = normalizePath(raw);
      // The home page is served at /, so it has one URL, not two.
      if (path === ROOT_BUNDLE) return new Response(null, { status: 301, headers: { location: "/" } });
      const stored = await getPage(app, path);
      if (!stored) return movedOrMissing(app, "page", path, `/p${path}`);
      return rendered(app, stored, gate);
    }),
  },
});

// The index of every collection belongs to no path, so only the site gates it.
const dataPath = (raw: string) => (normalizeCollectionPath(raw) === MANIFEST_PATH ? "/" : normalizeCollectionPath(raw));

// Collection /a/b is served at /data/a/b.json as a bare array of its items, in collection order. A missing
// path and a refused private one get the same JSON 404 the old site sent, so a page's fetch reads them alike.
const data = page({
  path: "/data",
  notFound: () => Response.json({ error: "Not found" }, { headers: { "access-control-allow-origin": "*" } }),
  routes: {
    "/*path": route({ params: REST, access: at(dataPath), cache: CACHE }, async ({ path: raw }, app) => {
      if (!/\.json$/i.test(raw)) throw notFound(`/data/${raw}`);
      const path = normalizeCollectionPath(raw);
      const headers = { "access-control-allow-origin": "*" };
      if (path === MANIFEST_PATH) return Response.json(await manifest(app), { headers });
      const collection = await getCollection(app, path);
      if (!collection) return movedOrMissing(app, "collection", path, `/data/${raw}`);
      return Response.json(collection.items, { headers });
    }),
  },
});

// A hidden file answers as a path with nothing there, its writer included: the copy kept here is everyone's.
const assets = page({
  path: "/assets",
  routes: {
    "/*path": route({ params: REST, access: at(normalizeAssetPath), cache: CACHE }, async ({ path: raw }, app) => {
      const asset = await findAsset(app, raw);
      if (!asset || (await hiddenFiles(app, [asset])).size > 0)
        return movedOrMissing(app, "asset", normalizeAssetPath(raw), `/assets/${raw}`);
      return assetResponse(app, asset);
    }),
  },
});

// Any file, hidden or not, byte for byte, to whoever may write it. It is never kept, by a browser either.
const previewAssets = page({
  path: PREVIEW_ASSETS,
  routes: {
    "/*path": route({ params: REST, access: at(normalizeAssetPath, "write") }, async ({ path: raw }, app) => {
      const asset = await findAsset(app, raw);
      if (!asset) throw notFound(`${PREVIEW_ASSETS}/${raw}`);
      const response = await assetResponse(app, asset);
      response.headers.set("cache-control", "no-store");
      return response;
    }),
  },
});

// The working copy, with chrome and templates, at the page's path under /preview. It is a route of its
// own because a handler cannot tell who is asking: only someone who may write the page gets past the
// gate, and the answer is never kept, so readers of /p never meet a draft or learn that one exists.
const preview = page({
  path: "/preview",
  routes: {
    "/*path": route({ params: REST, access: at(normalizePath, "write") }, async ({ path: raw }, app, _request, gate) => {
      const path = normalizePath(raw);
      const stored = await getStoredPage(app, path);
      if (!stored) throw notFound(`/preview/${raw}`);
      return showHidden(app, await rendered(app, previewOf(stored), gate), `/p${path}`, scopeOfPoint(gate.point));
    }),
  },
});

// The live site wearing the layout draft, under the same addresses with a prefix. It takes manage, as changing
// the site's head does, since the draft holds one; to anyone else it is the 404 of a path with nothing there.
// It is never kept, and only it reads the draft, so /p, / and /assets cannot show one.
const previewHome = async (app: PagesApp, gate: Gate) => {
  const preview = await loadLayoutPreview(app, scopeOfPoint(gate.point));
  return redirectPage(app, preview, await homeHtml(app, gate, preview.view), "/");
};

const layoutPreview = page({
  path: PREVIEW_ROOT,
  routes: {
    "/": route({ access: { point: () => pointsFor(ROOT_BUNDLE), level: "manage" } }, (_params, app, _request, gate) =>
      previewHome(app, gate),
    ),
    "/p/*path": route({ params: REST, access: at(normalizePath, "manage") }, async ({ path: raw }, app, _request, gate) => {
      const path = normalizePath(raw);
      if (path === ROOT_BUNDLE) return previewHome(app, gate);
      const preview = await loadLayoutPreview(app, scopeOfPoint(gate.point));
      const stored = await preview.view.page(path);
      if (!stored) throw notFound(`${PREVIEW_ROOT}/p${path}`);
      return redirectPage(app, preview, await rendered(app, stored, gate, preview.view), `/p${path}`);
    }),
    // A file the draft does not change is at /assets, or at its preview while it is hidden: a drafted
    // stylesheet's relative address still finds it.
    "/assets/*path": route({ params: REST, access: at(normalizeAssetPath, "manage") }, async ({ path: raw }, app, request, gate) => {
      const path = normalizeAssetPath(raw);
      const { files, target } = await loadLayoutPreview(app, scopeOfPoint(gate.point));
      const file = files.get(path);
      // The platform sends only an HTML string out as no-store, and a browser must not keep these either.
      const headers = { "cache-control": "no-store" };
      if (file) {
        const sent = new Headers({ ...headers, ...LOCKED, "content-type": file.contentType });
        fileHeaders(sent, path.slice(path.lastIndexOf("/") + 1));
        return new Response(file.text, { headers: sent });
      }
      return new Response(null, {
        status: 302,
        headers: { ...headers, location: `${target(path) ?? `/assets${encodeURI(path)}`}${new URL(request.url).search}` },
      });
    }),
  },
});

// The icon sits in the /root folder, so it is gated where the home page is.
const icon = page({
  path: "/favicon.ico",
  routes: {
    "/": route({ access: { point: () => pointsFor(ROOT_BUNDLE), level: "read" }, cache: CACHE }, (_params, app) =>
      favicon(app),
    ),
  },
});

// The software's own documentation, the same on every site and readable by anyone the site is.
const SLUG = z.object({ slug: z.string() });
const GROUP = z.object({ group: z.string() });
const docs = page({
  path: "/docs",
  routes: {
    "/": route({ access: { point: () => SITE_POINT, level: "read" }, cache: CACHE }, (_params, app) => docsPage(app, "")),
    "/:slug": route({ params: SLUG, access: { point: () => SITE_POINT, level: "read" }, cache: CACHE }, ({ slug }, app) =>
      docsPage(app, slug),
    ),
    "/tools/:group": route(
      { params: GROUP, access: { point: () => SITE_POINT, level: "read" }, cache: CACHE },
      ({ group }, app) => referencePage(app, group),
    ),
  },
});

export const servedPages = [home, pages, data, assets, previewAssets, preview, layoutPreview, icon, docs, dropPage];
