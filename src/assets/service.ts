import { createHash } from "node:crypto";
import { EndpointError } from "@celsoft/platform";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { normalizeAssetPath } from "../pages/path";
import { type PagesApp, pointsFor } from "../pages-app";
import { assets } from "../schema";
import { size, sizeOver } from "../size";
import { assetFile, encodeKey, newAssetFile } from "../store";
import type { Asset } from "../types";
import { fileHeaders, isDocument, serveAs } from "./headers";

function extensionFor(filename: string, contentType: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot > 0) return filename.slice(dot).toLowerCase();
  const guess: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/svg+xml": ".svg",
    "text/css": ".css",
    "application/pdf": ".pdf",
  };
  return guess[contentType] ?? "";
}

// Read as it streams, since a file may be larger than a Worker's memory.
export async function hashKey(body: Blob): Promise<string> {
  const hash = createHash("sha256");
  const reader = body.stream().getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read()) hash.update(read.value);
  return hash.digest("hex").slice(0, 32);
}

export function assetKeyFor(path: string): string {
  return encodeKey(normalizeAssetPath(path));
}

// A path's slashes become ~ in its key, so /a~b and /a/b would be one file.
export function refuseTilde(path: string): void {
  if (path.includes("~"))
    throw new EndpointError(400, `${path} holds a ~, which an asset path cannot: it stands for / where files are stored.`);
}

// The most one uploaded file may be, which is the platform's own ceiling.
export const MAX_FILE = 100 * 1024 * 1024;

// A file sent ahead may be named by its path, such as icons/a.png, and only the last part is its name. A
// filename is never a path: an export writes it to disk, so a slash there could climb out.
function filenameOf(name: string): string {
  const filename = name.slice(name.lastIndexOf("/") + 1);
  if (filename === "" || /[\\\u0000-\u001f\u007f]/.test(filename) || filename === "." || filename === "..")
    throw new EndpointError(400, `${JSON.stringify(name)} is not a filename: it may hold no backslash or control character.`);
  return filename;
}

export function assetUrlFor(asset: Asset): string {
  return `/assets/${asset.path ? asset.path.replace(/^\//, "") : asset.key}`;
}

const AT_ONCE = 4;

// Runs a few at a time and starts no more once one fails. It settles before it throws, so nothing is still
// being written when the caller cleans up.
async function eachOf<T>(items: readonly T[], run: (item: T) => Promise<unknown>): Promise<void> {
  const queue = items.values();
  const failures: unknown[] = [];
  const work = async () => {
    for (const item of queue) {
      if (failures.length > 0) return;
      await run(item).catch((error) => failures.push(error));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  if (failures.length > 0) throw failures[0];
}

// Where a row's bytes are, as assetFile works it out.
const PLACE = sql<string>`coalesce(${assets.asset}->>'file', 'assets/' || ${assets.key})`;

// Points these rows at their bytes, all of them in one transaction, and answers the rows as they now are and
// the ones they replaced. A replaced file keeps its date, which says whether a page never published hides it;
// see hidden.ts. An upload also keeps whether the file is isolated; a new one is, as is a photo or the
// like that becomes a document. A move names the rows it
// takes over from, and one that has changed since is refused: its bytes may already be gone. The lock makes that
// hold, and keeps two batches from each half-replacing the other.
export async function pointRows(app: PagesApp, next: readonly Asset[], from: readonly Asset[] = [], uploaded = false) {
  return app.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('assets', 0))`);
    const rowsOf = async (keys: string[]) =>
      (await tx.select({ asset: assets.asset }).from(assets).where(inArray(assets.key, keys))).map((row) => row.asset);
    if (from.length > 0) {
      const now = new Map((await rowsOf(from.map((asset) => asset.key))).map((asset) => [asset.key, assetFile(asset)]));
      const changed = from.find((asset) => now.get(asset.key) !== assetFile(asset));
      if (changed) throw new EndpointError(409, `${changed.path ?? changed.key} changed meanwhile. Try again.`);
    }
    const replaced = await rowsOf(next.map((asset) => asset.key));
    const before = new Map(replaced.map((asset) => [asset.key, asset]));
    const live = next.map((asset) => {
      const prior = before.get(asset.key);
      const newlyDocument = isDocument(asset.contentType) && !(prior && isDocument(prior.contentType));
      return {
        ...asset,
        createdAt: prior?.createdAt ?? asset.createdAt,
        ...(uploaded ? { isolated: prior && !newlyDocument ? prior.isolated : (true as const) } : {}),
      };
    });
    await tx
      .insert(assets)
      .values(live.map((asset) => ({ key: asset.key, path: asset.path ?? null, asset })))
      .onConflictDoUpdate({ target: assets.key, set: { path: sql`excluded.path`, asset: sql`excluded.asset` } });
    return { live, replaced };
  });
}

// Deletes bytes no row names. The write that left them has already gone through or been undone, so a failure
// here is only logged: it costs storage, and nobody can reach what stays.
export async function dropUnused(app: PagesApp, files: readonly string[]): Promise<void> {
  if (files.length === 0) return;
  try {
    const rows = await app.db.select({ file: PLACE }).from(assets).where(inArray(PLACE, [...files]));
    const used = new Set(rows.map((row) => row.file));
    await eachOf(files.filter((file) => !used.has(file)), (file) => app.files.delete(file));
  } catch (error) {
    console.error("deleting unused files failed", error);
  }
}

// The only way uploaded bytes are written. They are all stored first, where nothing is served from, then every
// row switches at once, so nobody is served some of the new files beside some of the old, and a failure
// changes nothing.
async function writeAssets(app: PagesApp, writes: { asset: Asset; body: Blob }[]): Promise<Asset[]> {
  const stored = writes.map(({ asset, body }) => ({ asset: { ...asset, file: newAssetFile() }, body }));
  try {
    await eachOf(stored, ({ asset, body }) => app.files.put(assetFile(asset), body, asset.contentType));
    const { live, replaced } = await pointRows(app, stored.map(({ asset }) => asset), [], true);
    // Kept pages are emptied once the endpoint answers, so nothing holds it up after the switch.
    app.waitUntil(dropUnused(app, replaced.map(assetFile)));
    return live;
  } catch (error) {
    await dropUnused(app, stored.map(({ asset }) => assetFile(asset)));
    throw error;
  }
}

// A second copy of a file's bytes, for a row of its own; null when they are gone.
export async function copyBytes(app: PagesApp, asset: Asset): Promise<string | null> {
  const body = await assetBody(app, asset);
  if (!body) return null;
  const copy = { ...asset, file: newAssetFile() };
  await app.files.put(assetFile(copy), body, asset.contentType);
  return copy.file;
}

export async function hasBytes(app: PagesApp, asset: Asset): Promise<boolean> {
  const body = await assetBody(app, asset);
  await body?.cancel();
  return body !== null;
}

// Takes away the row alone, and only while it still names the same bytes: a file uploaded over it since stays.
export async function removeRow(app: PagesApp, asset: Asset): Promise<void> {
  await app.db.delete(assets).where(and(eq(assets.key, asset.key), eq(PLACE, assetFile(asset))));
}

export async function removeAsset(app: PagesApp, key: string): Promise<void> {
  const asset = await getAsset(app, key);
  if (!asset) return;
  await removeRow(app, asset);
  await dropUnused(app, [assetFile(asset)]);
}

export interface NewFile {
  filename: string;
  contentType: string;
  body: Blob;
  path?: string;
}

// Stores files that go live together or not at all. The caller has checked write on every path given.
export async function putAssets(app: PagesApp, files: readonly NewFile[]): Promise<Asset[]> {
  const writes: { asset: Asset; body: Blob }[] = [];
  for (const { path: raw, filename: name, contentType, body } of files) {
    const path = raw === undefined ? null : normalizeAssetPath(raw);
    if (path === "/") throw new EndpointError(400, "path must name a file, for example /gallery/images/photo.jpg");
    if (path) refuseTilde(path);
    const filename = filenameOf(name);
    const key = path ? assetKeyFor(path) : `${await hashKey(body)}${extensionFor(filename, contentType)}`;
    // A file with no path is served at /assets/<key>, so it is written under the gate that address is read
    // through, as a file with a path is under its own path's.
    if (!path) await app.access.require(pointsFor(normalizeAssetPath(key)), "write");
    if (writes.some(({ asset }) => asset.key === key)) throw new EndpointError(400, `Two of these files would go to ${path ?? key}.`);
    writes.push({
      asset: { key, ...(path ? { path } : {}), filename, contentType, size: body.size, createdAt: Date.now() },
      body,
    });
  }
  return writeAssets(app, writes);
}

export async function putAsset(app: PagesApp, file: NewFile): Promise<Asset> {
  const [asset] = await putAssets(app, [file]);
  return asset;
}

export async function getAsset(app: PagesApp, key: string): Promise<Asset | null> {
  const [row] = await app.db.select({ asset: assets.asset }).from(assets).where(eq(assets.key, key));
  return row?.asset ?? null;
}

async function assetBody(app: PagesApp, asset: Asset): Promise<ReadableStream | null> {
  return (await app.files.get(assetFile(asset)))?.body ?? null;
}

async function served(app: PagesApp, asset: Asset, type?: string): Promise<Response> {
  const response = await app.files.response(assetFile(asset));
  if (response.status === 404) return response;
  if (type) serveAs(response.headers, type, asset.filename);
  else fileHeaders(response.headers, asset.filename, asset.isolated === true);
  return response;
}

// Serves a file's bytes, as the type it was uploaded with unless another is given. A file replaced since its row
// was read is looked up once more, so replacing one never gives a reader a 404 in between.
export async function assetResponse(app: PagesApp, asset: Asset, type?: string): Promise<Response> {
  const response = await served(app, asset, type);
  if (response.status !== 404) return response;
  const now = await getAsset(app, asset.key);
  return now && assetFile(now) !== assetFile(asset) ? served(app, now, type) : response;
}

// A URL under /assets/ is either a legacy hash key, stored verbatim, or a rooted path. A file with a
// path answers only at that path: its key spells the path with ~ for /, and the gate checked the path
// the URL names, so /assets/trip~note.txt must not reach /trip/note.txt past the gate on /trip.
export async function findAsset(app: PagesApp, raw: string): Promise<Asset | null> {
  const rows = await app.db
    .select({ asset: assets.asset })
    .from(assets)
    .where(or(eq(assets.key, raw), eq(assets.key, assetKeyFor(raw))));
  const path = normalizeAssetPath(raw);
  const found = rows.map((row) => row.asset);
  return found.find((asset) => asset.path === path) ?? found.find((asset) => !asset.path) ?? null;
}

export async function listAssets(app: PagesApp): Promise<Asset[]> {
  const rows = await app.db.select({ asset: assets.asset }).from(assets);
  return rows.map((row) => row.asset).sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteAsset(app: PagesApp, raw: string): Promise<boolean> {
  const asset = await findAsset(app, raw);
  if (!asset) return false;
  await removeAsset(app, asset.key);
  return true;
}

// The most text a tool reads or takes as one file: a tool's reply is context the client pays for.
export const MAX_TEXT = 256 * 1024;

const TEXT_TYPE = /^(text\/.+|application\/((x-)?javascript|ecmascript|json|xml|.+\+(json|xml))|image\/svg\+xml)$/i;

// The types a file nobody has uploaded yet may be started as, by its extension.
const TEXT_EXTENSIONS: Record<string, string> = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
};

export function textTypeFor(path: string): string {
  const type = TEXT_EXTENSIONS[path.slice(path.lastIndexOf(".")).toLowerCase()];
  if (!type)
    throw new EndpointError(
      400,
      `${path} is not a text file this can start. Its name must end in ${Object.keys(TEXT_EXTENSIONS).join(", ")}.`,
    );
  return type;
}

export function refuseLongText(where: string, text: string): void {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_TEXT)
    throw new EndpointError(400, `${where} is ${sizeOver(bytes, MAX_TEXT)}; a tool takes text up to ${size(MAX_TEXT)}.`);
}

// A text file's contents, exactly: decoded only when every byte survives going back.
export async function assetText(app: PagesApp, asset: Asset): Promise<string> {
  const name = asset.path ?? `/${asset.key}`;
  const url = `${app.env.APP_URL}${assetUrlFor(asset)}`;
  const binary = () =>
    new EndpointError(400, `${name} is ${asset.contentType}, not a text file. Fetch ${url} over HTTP to read it.`);
  if (!TEXT_TYPE.test(asset.contentType.split(";")[0].trim())) throw binary();
  if (asset.size > MAX_TEXT)
    throw new EndpointError(
      400,
      `${name} is ${sizeOver(asset.size, MAX_TEXT)}; a tool returns text up to ${size(MAX_TEXT)}. Fetch ${url} over HTTP to read it.`,
    );
  const body = await assetBody(app, asset);
  if (!body) throw new EndpointError(400, `No asset exists at ${name}`);
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await new Response(body).arrayBuffer());
    if (text.includes("\0")) throw binary();
    return text;
  } catch {
    throw binary();
  }
}
