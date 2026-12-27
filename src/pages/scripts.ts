import { assetKeyFor, assetText, getAsset, MAX_TEXT } from "../assets/service";
import { normalizeCollectionPath } from "../data/service";
import { hiddenFiles } from "../hidden";
import type { PagesApp } from "../pages-app";
import { IN_HTML, IN_JS } from "../preview-files";
import { allowed, publicOnly } from "../privacy";
import { loadChrome } from "../render/chrome";
import { activeIn } from "../render/markdown";
import { LayoutScripts } from "../render/policy";
import { templateInput } from "../render/template";
import type { Page } from "../types";
import { normalizeAssetPath } from "./path";

const STOPPED: [string, RegExp][] = [
  ["saving anything in the browser, such as localStorage or a cookie", /\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b/],
  ["calling the site as the person signed in", /\bcredentials\s*:\s*["'`](include|same-origin)|["'`]\/api\//],
  ["starting a worker", /\bnew\s+(Shared)?Worker\s*\(|\bserviceWorker\s*\.\s*register\b/],
];

// How many of a site's scripts one check reads, following what a page loads and what that imports.
const MAX_SCRIPTS = 20;

interface Address {
  // A file, or a collection.
  file: boolean;
  path: string;
}

function addressesIn(app: PagesApp, text: string, pattern: RegExp, servedAt: string): Address[] {
  const site = new URL(`${app.env.APP_URL}`).origin;
  return [...text.matchAll(pattern)].flatMap(([, , address]) => {
    if (!URL.canParse(address, `${site}${servedAt}`)) return [];
    const url = new URL(address, `${site}${servedAt}`);
    const [, kind, rest] = /^\/(assets|data)(\/.+)$/.exec(url.pathname) ?? [];
    if (url.origin !== site || !rest) return [];
    const file = kind === "assets";
    return [{ file, path: file ? normalizeAssetPath(rest) : normalizeCollectionPath(rest) }];
  });
}

// The text and every script of the site's own it leads to, with the files and collections they name, and those of
// them that not everyone may open. A path this caller may not open is left out, so nothing says it is private.
async function read(app: PagesApp, text: string, servedAt: string) {
  const texts = [text];
  const files = new Set<string>();
  const data = new Set<string>();
  const closed = new Set<string>();
  let found = addressesIn(app, text, IN_HTML, servedAt);
  while (found.length > 0) {
    for (const { path } of found.filter((address) => !address.file)) data.add(path);
    const next = [...new Set(found.filter((address) => address.file && !files.has(address.path)).map(({ path }) => path))];
    for (const path of next) files.add(path);
    const assets = (
      await Promise.all((await allowed(app, next, (path) => path)).map((path) => getAsset(app, assetKeyFor(path))))
    ).filter((asset) => asset !== null);
    for (const path of (await hiddenFiles(app, assets)).keys()) closed.add(path);
    found = [];
    for (const asset of assets) {
      if (texts.length > MAX_SCRIPTS) break;
      if (!/javascript|ecmascript/i.test(asset.contentType) || asset.size > MAX_TEXT) continue;
      const script = await assetText(app, asset).catch(() => "");
      texts.push(script);
      found.push(...addressesIn(app, script, IN_JS, `/assets${asset.path}`));
    }
  }
  const named = await allowed(app, [...files, ...data], (path) => path);
  const open = new Set(await publicOnly(app, named, (path) => path));
  for (const path of named) if (!open.has(path)) closed.add(path);
  return { texts, closed: [...closed].sort() };
}

// What the text of an HTML page or file does that a sandbox stops, in words for the site's owner.
export const stoppedInText = (...texts: string[]): string[] =>
  STOPPED.filter(([, pattern]) => texts.some((text) => pattern.test(text))).map(([what]) => what);

const WRITES_SCRIPT = /\bdocument\.write(ln)?\s*\([^;]*<scr|\son[a-z]+\s*=\s*\\?["'`]|\bsetAttribute\(\s*["'`]on/;

// What the site's layout does that a Markdown page without full access stops: a script a template prints from a
// record, or one that writes more scripts into the page. An older layout may do either.
export async function stoppedInLayout(app: PagesApp): Promise<string[]> {
  const scripts = new LayoutScripts();
  const { chrome } = await loadChrome(app, templateInput(null), undefined, scripts);
  const html = [chrome.site.head, chrome.header, chrome.footer].join("\n");
  const [, ...files] = (await read(app, html, "/")).texts;
  const inline = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script/gi)].map(([, source]) => source);
  return scripts.stops(html) || [...inline, ...files].some((source) => WRITES_SCRIPT.test(source))
    ? ["running every script in the site's layout"]
    : [];
}

// What a page does that it can't without full access. An address or a script built from pieces is not seen.
export async function stoppedIn(app: PagesApp, page: Page, layout?: Promise<string[]>): Promise<string[]> {
  if (page.fullAccess) return [];
  if (page.contentType === "markdown") {
    const { script, form } = activeIn(page.body);
    return [
      ...(script ? ["running the script in its own text"] : []),
      ...(form ? ["sending the form in its own text"] : []),
      ...(await (layout ?? stoppedInLayout(app))),
    ];
  }
  const { texts, closed } = await read(app, page.body, `/p${page.path}`);
  return [
    ...stoppedInText(...texts),
    ...(closed.length > 0 ? [`showing files and data that aren't public: ${closed.join(", ")}`] : []),
  ];
}
