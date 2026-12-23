import { assetText, getAsset, assetKeyFor, listAssets, MAX_TEXT, textTypeFor } from "../assets/service";
import type { PagesApp } from "../pages-app";
import { hiddenInPreview, IN_CSS, IN_HTML, IN_JS, previewAssetPath, redirectFiles } from "../preview-files";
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
  target: Target;
}

const isStyle = (type: string) => /^text\/css\b/i.test(type);
const isScript = (type: string) => /javascript|ecmascript/i.test(type);

type Target = (path: string) => string | null;

function redirectFile(app: PagesApp, path: string, file: PreviewFile, to: Target): string {
  const pattern = isStyle(file.contentType) ? IN_CSS : isScript(file.contentType) ? IN_JS : null;
  return pattern ? redirectFiles(app, file.text, pattern, `/assets${encodeURI(path)}`, to) : file.text;
}

// Where the preview serves a file: its own copy of one the draft changes, a hidden one where its writer reads
// it, and null for every other, which stays at /assets.
const targetIn = (files: ReadonlyMap<string, unknown>, hidden: ReadonlySet<string>): Target => (path) =>
  files.has(path) ? `${PREVIEW_ROOT}/assets${encodeURI(path)}` : hidden.has(path) ? previewAssetPath(path) : null;

export const redirectPage = (app: PagesApp, preview: LayoutPreview, html: string, servedAt: string): string =>
  redirectFiles(app, html, IN_HTML, servedAt, preview.target);

// The drafted files, and each live stylesheet or script that leads to one: a page linking a live stylesheet
// that imports a drafted one has to be sent to a copy that imports the draft. Every other file stays at /assets.
async function previewFiles(
  app: PagesApp,
  drafted: Map<string, string>,
  hidden: ReadonlySet<string>,
): Promise<Map<string, PreviewFile>> {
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
  const drafts = targetIn(files, new Set());
  for (let grew = true; grew; ) {
    grew = false;
    for (const [path, file] of live)
      if (!files.has(path) && redirectFile(app, path, file, drafts) !== file.text) {
        files.set(path, file);
        grew = true;
      }
  }
  const target = targetIn(files, hidden);
  return new Map([...files].map(([path, file]) => [path, { ...file, text: redirectFile(app, path, file, target) }]));
}

// The layout draft as a preview renders it. Only for a route gated to whoever may manage the site.
// Scope is the private path its gate admitted the request on, or null.
export async function loadLayoutPreview(app: PagesApp, scope: string | null): Promise<LayoutPreview> {
  const [pieces, live, hidden] = await Promise.all([readPieces(app, "draft"), getSettings(app), hiddenInPreview(app, scope)]);
  const drafted = new Map(pieces.flatMap((p) => (p.part === "asset" ? [[p.path, p.content ?? ""] as const] : [])));
  const files = await previewFiles(app, drafted, hidden);
  return { view: viewOf(app, live, pieces), files, target: targetIn(files, hidden) };
}
