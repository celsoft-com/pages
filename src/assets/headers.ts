import { SANDBOX } from "../render/policy";

const LOCKED = { "content-security-policy": "sandbox; default-src 'none'", "x-content-type-options": "nosniff" };

// What a browser opens as a document that can run a script.
const DOCUMENT = /^(text\/(html|xml|xsl)|application\/(xhtml\+xml|xml)|[^/]+\/.+\+xml|(multipart|message)\/.+)$/;
const WELL_FORMED = /^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/;

// A script or stylesheet sent with one of these types is refused under nosniff, so its name decides.
const NO_TYPE = ["application/octet-stream", "text/plain"];
const BY_NAME: [RegExp, string][] = [
  [/\.m?js$/i, "text/javascript"],
  [/\.css$/i, "text/css"],
];

const typeOf = (headers: Headers) => (headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();

export const isDocument = (contentType: string) => DOCUMENT.test(contentType.split(";", 1)[0].trim().toLowerCase());

const nameFile = (headers: Headers, how: "inline" | "attachment", filename: string) => {
  const name = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  headers.set("content-disposition", `${how}; filename*=UTF-8''${name}`);
};

// Serves a file as a type its upload did not give, with the whole policy whatever type that was.
export function serveAs(headers: Headers, type: string, filename: string): void {
  for (const [name, value] of Object.entries({ ...LOCKED, "content-type": type })) headers.set(name, value);
  nameFile(headers, "inline", filename);
}

// What Pages changes in the headers app.files.response sends, which name a file after where it is stored, here
// only an id, and download all but a few types. A page may frame a PDF, a drawing or a small HTML app, and a
// link may open any file, so every file opens. One that can run a script does so in an origin of its own, with
// no session, cookies or storage of this site's, unless it is from before files were isolated: that one is sent
// exactly as it was then, or updating the site would break what already uses it.
export function fileHeaders(headers: Headers, filename: string, isolated: boolean): void {
  if (!isolated) {
    for (const added of [...Object.keys(LOCKED), "service-worker-allowed"]) headers.delete(added);
    return nameFile(headers, "inline", filename);
  }
  const type = typeOf(headers);
  // A type that can't be read for certain might be read as a document's, so it stays locked and downloads.
  if (!WELL_FORMED.test(type)) return nameFile(headers, "attachment", filename);
  nameFile(headers, "inline", filename);
  if (DOCUMENT.test(type)) return headers.set("content-security-policy", SANDBOX);
  headers.delete("content-security-policy");
  const named = NO_TYPE.includes(type) && BY_NAME.find(([pattern]) => pattern.test(filename));
  if (named) headers.set("content-type", named[1]);
}

// A drafted layout file is text in the database and never goes through app.files.response, so this starts from
// what that would send.
export function draftHeaders(contentType: string, filename: string): Headers {
  const headers = new Headers({ ...LOCKED, "content-type": contentType, "service-worker-allowed": "https://none.invalid/" });
  fileHeaders(headers, filename, true);
  return headers;
}
