import type { Asset } from "./types";

// Where each kind of resource lives in app.files. A page's or collection's slashes become folders, so a
// bundle is a folder there too, and the file is the truth: the row in the matching summary table is written
// after it by the one function that writes each kind, and deleted after it, so a listing can miss a file for
// a moment but never name one that is not there for long.
//
// An uploaded file is the other way round: its row says where its bytes are. Every write puts them somewhere
// new, so any number of files go live together when their rows switch in one transaction.

export function pageFile(path: string): string {
  return `pages${path}.json`;
}

// A collection may sit at /, which has no name of its own to file under.
export function collectionFile(path: string): string {
  return path === "/" ? "data/_root.json" : `data${path}.json`;
}

export function assetFile(asset: Pick<Asset, "key" | "file">): string {
  return asset.file ?? `assets/${asset.key}`;
}

export function newAssetFile(): string {
  return `asset-files/${crypto.randomUUID()}`;
}

export function encodeKey(path: string): string {
  if (path === "/") return "_root";
  return path.replace(/^\//, "").replace(/\//g, "~");
}
