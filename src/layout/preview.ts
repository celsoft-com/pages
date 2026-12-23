import { assetText, getAsset, assetKeyFor, listAssets, MAX_TEXT, textTypeFor } from "../assets/service";
import { normalizeAssetPath } from "../pages/path";
import type { PagesApp } from "../pages-app";
import { getSettings } from "../settings";
import type { LayoutView } from "../types";
import { readPieces, viewOf } from "./service";

export const PREVIEW_ROOT = "/preview-layout";

interface PreviewFile {
  text: string;
  contentType: string;
}

export interface LayoutPreview {
  view: LayoutView;
  // The files a preview serves in place of the live ones, by path.
  files: Map<string, PreviewFile>;
}

const isStyle = (type: string) => /^text\/css\b/i.test(type);
const isScript = (type: string) => /javascript|ecmascript/i.test(type);

// Where each language writes an address: the text before it, then the address itself.
const IN_CSS = /(url\(\s*["']?|@import\s+["'])([^"')\s]+)/gi;
const IN_JS = /(["'`])((?:\.{0,2}\/|https?:\/\/)[^"'`\s]+)/g;
const IN_HTML = /(["'`(=,]\s*)([^"'`()\s<>,]+)/g;

// Every address in the text that names one of these files, sent to the preview's copy instead. An address is
// resolved as the browser would from where the text is served live, so a relative one is found too.
function redirect(app: PagesApp, text: string, pattern: RegExp, servedAt: string, has: (path: string) => boolean) {
  const site = new URL(`${app.env.APP_URL}`).origin;
  return text.replace(pattern, (whole, before: string, address: string) => {
    if (!URL.canParse(address, `${site}${servedAt}`)) return whole;
    const url = new URL(address, `${site}${servedAt}`);
    if (url.origin !== site || !url.pathname.startsWith("/assets/")) return whole;
    const path = normalizeAssetPath(url.pathname.slice("/assets".length));
    return has(path) ? `${before}${PREVIEW_ROOT}/assets${encodeURI(path)}${url.search}${url.hash}` : whole;
  });
}

function redirectFile(app: PagesApp, path: string, file: PreviewFile, has: (path: string) => boolean): string {
  const pattern = isStyle(file.contentType) ? IN_CSS : isScript(file.contentType) ? IN_JS : null;
  return pattern ? redirect(app, file.text, pattern, `/assets${encodeURI(path)}`, has) : file.text;
}

export const redirectPage = (app: PagesApp, preview: LayoutPreview, html: string, servedAt: string): string =>
  preview.files.size === 0 ? html : redirect(app, html, IN_HTML, servedAt, (path) => preview.files.has(path));

// The drafted files, and each live stylesheet or script that leads to one: a page linking a live stylesheet
// that imports a drafted one has to be sent to a copy that imports the draft. Every other file stays at /assets.
async function previewFiles(app: PagesApp, drafted: Map<string, string>): Promise<Map<string, PreviewFile>> {
  const files = new Map<string, PreviewFile>();
  if (drafted.size === 0) return files;
  for (const [path, text] of drafted)
    files.set(path, { text, contentType: (await getAsset(app, assetKeyFor(path)))?.contentType ?? textTypeFor(path) });

  const candidates = (await listAssets(app)).filter(
    (asset) =>
      asset.path && !drafted.has(asset.path) && asset.size <= MAX_TEXT && (isStyle(asset.contentType) || isScript(asset.contentType)),
  );
  const live = new Map<string, PreviewFile>();
  await Promise.all(
    candidates.map(async (asset) => {
      // One that is not text after all leads nowhere.
      const text = await assetText(app, asset).catch(() => null);
      if (text !== null) live.set(asset.path!, { text, contentType: asset.contentType });
    }),
  );
  for (let grew = true; grew; ) {
    grew = false;
    for (const [path, file] of live)
      if (!files.has(path) && redirectFile(app, path, file, (p) => files.has(p)) !== file.text) {
        files.set(path, file);
        grew = true;
      }
  }
  return new Map([...files].map(([path, file]) => [path, { ...file, text: redirectFile(app, path, file, (p) => files.has(p)) }]));
}

// The layout draft as a preview renders it. Only for a route gated to whoever may manage the site.
export async function loadLayoutPreview(app: PagesApp): Promise<LayoutPreview> {
  const [pieces, live] = await Promise.all([readPieces(app, "draft"), getSettings(app)]);
  const drafted = new Map(pieces.flatMap((p) => (p.part === "asset" ? [[p.path, p.content ?? ""] as const] : [])));
  return { view: viewOf(app, live, pieces), files: await previewFiles(app, drafted) };
}
