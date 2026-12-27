import { inArray } from "drizzle-orm";
import { assetKeyFor, assetResponse } from "./assets/service";
import { DEFAULT_FAVICON } from "./favicon-default";
import { ROOT_BUNDLE } from "./pages/path";
import type { PagesApp } from "./pages-app";
import { assets } from "./schema";

// The site icon is a convention, not a setting: an asset named favicon.<ext> in the /root bundle
// is it. First name found wins, so uploading favicon.png to /root is the whole of changing it.
const TYPES: Record<string, string> = {
  "favicon.ico": "image/x-icon",
  "favicon.svg": "image/svg+xml",
  "favicon.png": "image/png",
  "favicon.webp": "image/webp",
  "favicon.jpg": "image/jpeg",
};
export const FAVICON_NAMES = Object.keys(TYPES);
const KEYS = FAVICON_NAMES.map((name) => assetKeyFor(`${ROOT_BUNDLE}/${name}`));

const defaultBytes = () => Uint8Array.from(atob(DEFAULT_FAVICON.base64), (c) => c.charCodeAt(0));

// Served at /favicon.ico whatever the real type, because a stored HTML page is verbatim and
// carries no link tag: the well-known URL is the only handle a browser has on those pages.
//
// The type comes from the name, never from the upload. This is the one uploaded file served outside a folder, so
// as JavaScript it could be a service worker over the whole site, the drop page and the admin with it.
export async function favicon(app: PagesApp): Promise<Response> {
  const rows = await app.db.select({ asset: assets.asset }).from(assets).where(inArray(assets.key, KEYS));
  const found = KEYS.flatMap((key) => rows.filter((row) => row.asset.key === key))[0];
  if (found) {
    const response = await assetResponse(app, found.asset);
    response.headers.set("content-type", TYPES[FAVICON_NAMES[KEYS.indexOf(found.asset.key)]]);
    response.headers.set("x-content-type-options", "nosniff");
    return response;
  }
  return new Response(defaultBytes(), { headers: { "content-type": DEFAULT_FAVICON.contentType } });
}
