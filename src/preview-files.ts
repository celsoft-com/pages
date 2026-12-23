import { hiddenFiles } from "./hidden";
import { normalizeAssetPath } from "./pages/path";
import type { PagesApp } from "./pages-app";
import { visibleFrom } from "./privacy";

// Where a file's writer reads it while it is hidden. A route of its own, as /preview is, because the gate and
// the handler of /assets cannot tell a writer from a stranger.
export const PREVIEW_ASSETS = "/preview-assets";

export const previewAssetPath = (path: string) => `${PREVIEW_ASSETS}${encodeURI(path)}`;

// Where each language writes an address: the text before it, then the address itself.
export const IN_CSS = /(url\(\s*["']?|@import\s+["'])([^"')\s]+)/gi;
export const IN_JS = /(["'`])((?:\.{0,2}\/|https?:\/\/)[^"'`\s]+)/g;
export const IN_HTML = /(["'`(=,]\s*)([^"'`()\s<>,]+)/g;

// Sends every address in the text that names a file to where `to` says it is, leaving those it answers null. An
// address is resolved as the browser would from where the text is served live, so a relative one is found too.
export function redirectFiles(
  app: PagesApp,
  text: string,
  pattern: RegExp,
  servedAt: string,
  to: (path: string) => string | null,
): string {
  const site = new URL(`${app.env.APP_URL}`).origin;
  return text.replace(pattern, (whole, before: string, address: string) => {
    if (!URL.canParse(address, `${site}${servedAt}`)) return whole;
    const url = new URL(address, `${site}${servedAt}`);
    if (url.origin !== site || !url.pathname.startsWith("/assets/")) return whole;
    const target = to(normalizeAssetPath(url.pathname.slice("/assets".length)));
    return target === null ? whole : `${before}${target}${url.search}${url.hash}`;
  });
}

// The hidden files a preview may point at. One behind another private path is left as it is: a changed address
// would tell a writer who cannot open that path that the file is there.
export async function hiddenInPreview(app: PagesApp, scope: string | null): Promise<Set<string>> {
  return new Set(await visibleFrom(app, scope, [...(await hiddenFiles(app)).keys()], (path) => path));
}

// A page's preview with its hidden files at the address its writer can read them.
export async function showHidden(app: PagesApp, html: string, servedAt: string, scope: string | null): Promise<string> {
  const hidden = await hiddenInPreview(app, scope);
  if (hidden.size === 0) return html;
  return redirectFiles(app, html, IN_HTML, servedAt, (path) => (hidden.has(path) ? previewAssetPath(path) : null));
}
