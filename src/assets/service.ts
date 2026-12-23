import { EndpointError } from "@celsoft/platform";
import { eq, or } from "drizzle-orm";
import { normalizeAssetPath } from "../pages/path";
import { type PagesApp, pointsFor } from "../pages-app";
import { assets } from "../schema";
import { assetFile, encodeKey } from "../store";
import type { Asset } from "../types";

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

export async function hashKey(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function assetKeyFor(path: string): string {
  return encodeKey(normalizeAssetPath(path));
}

// A path's slashes become ~ in its key, so /a~b and /a/b would be one file.
export function refuseTilde(path: string): void {
  if (path.includes("~"))
    throw new EndpointError(400, `${path} holds a ~, which an asset path cannot: it stands for / where files are stored.`);
}

// A filename is a name, never a path: an export writes it to disk, so a / or \ there could climb out.
function refuseFilename(filename: string): void {
  if (/[/\\\u0000-\u001f\u007f]/.test(filename) || filename === "." || filename === "..")
    throw new EndpointError(400, `${JSON.stringify(filename)} is not a filename: it may hold no slash or control character.`);
}

export function assetUrlFor(asset: Asset): string {
  return `/assets/${asset.path ? asset.path.replace(/^\//, "") : asset.key}`;
}

// The only way an asset is written, transfer.ts included: the bytes first, then the row a listing
// reads, so a listing never names bytes that were not stored.
export async function writeAsset(app: PagesApp, asset: Asset, body: ArrayBuffer | ReadableStream): Promise<void> {
  await app.files.put(assetFile(asset.key), body, asset.contentType);
  await app.db
    .insert(assets)
    .values({ key: asset.key, path: asset.path ?? null, asset })
    .onConflictDoUpdate({ target: assets.key, set: { path: asset.path ?? null, asset } });
}

// Puts back only the row of an asset whose bytes were already gone, for a transfer's undo.
export async function restoreAssetRow(app: PagesApp, asset: Asset): Promise<void> {
  await app.db.insert(assets).values({ key: asset.key, path: asset.path ?? null, asset }).onConflictDoNothing();
}

export async function removeAsset(app: PagesApp, key: string): Promise<void> {
  await app.files.delete(assetFile(key));
  await app.db.delete(assets).where(eq(assets.key, key));
}

export async function putAsset(
  app: PagesApp,
  input: {
    filename: string;
    contentType: string;
    bytes: ArrayBuffer;
    path?: string;
  },
): Promise<Asset> {
  const rooted = input.path === undefined ? null : normalizeAssetPath(input.path);
  if (rooted === "/") throw new EndpointError(400, "path must name a file, for example /gallery/images/photo.jpg");
  if (rooted) refuseTilde(rooted);
  refuseFilename(input.filename);

  const key = rooted
    ? assetKeyFor(rooted)
    : `${await hashKey(input.bytes)}${extensionFor(input.filename, input.contentType)}`;
  // A file with no path is served at /assets/<key>, so it is written under the gate that address is read
  // through, as a file with a path is under its own path's.
  if (!rooted) await app.access.require(pointsFor(normalizeAssetPath(key)), "write");

  // Replacing a file keeps its date, which says whether a page never published hides it; see hidden.ts.
  const existing = await getAsset(app, key);
  const asset: Asset = {
    key,
    ...(rooted ? { path: rooted } : {}),
    filename: input.filename,
    contentType: input.contentType,
    size: input.bytes.byteLength,
    createdAt: existing?.createdAt ?? Date.now(),
  };
  await writeAsset(app, asset, input.bytes);
  return asset;
}

export async function getAsset(app: PagesApp, key: string): Promise<Asset | null> {
  const [row] = await app.db.select({ asset: assets.asset }).from(assets).where(eq(assets.key, key));
  return row?.asset ?? null;
}

// The stored bytes as a stream, read once, for a write that copies them elsewhere.
export async function assetBody(app: PagesApp, key: string): Promise<ReadableStream | null> {
  return (await app.files.get(assetFile(key)))?.body ?? null;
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
    throw new EndpointError(400, `${where} is ${bytes} bytes and the most a tool handles as text is ${MAX_TEXT}.`);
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
      `${name} is ${asset.size} bytes and the most a tool returns is ${MAX_TEXT}. Fetch ${url} over HTTP to read it.`,
    );
  const body = await assetBody(app, asset.key);
  if (!body) throw new EndpointError(400, `No asset exists at ${name}`);
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await new Response(body).arrayBuffer());
    if (text.includes("\0")) throw binary();
    return text;
  } catch {
    throw binary();
  }
}
