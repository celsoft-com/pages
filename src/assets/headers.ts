const LOCKED = { "content-security-policy": "sandbox; default-src 'none'", "x-content-type-options": "nosniff" };
const SCRIPT = /^(text|application)\/(x-)?(java|ecma)script$/;

const typeOf = (headers: Headers) => (headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();

// Serves a file as a type its upload did not give, with the whole policy whatever type that was.
export function serveAs(headers: Headers, type: string): void {
  for (const [name, value] of Object.entries({ ...LOCKED, "content-type": type })) headers.set(name, value);
}

// What Pages changes in the headers app.files.response sends. The platform names a file after where it is stored,
// which here is only an id, and downloads HTML. A page may show HTML in a frame, so it opens and runs its scripts,
// but in an origin of its own: no session, no cookies and no storage of this site's. Never add allow-same-origin.
export function fileHeaders(headers: Headers, filename: string): void {
  const html = typeOf(headers) === "text/html";
  const how = html ? "inline" : headers.get("content-disposition")?.split(";", 1)[0] ?? "attachment";
  const name = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  headers.set("content-disposition", `${how}; filename*=UTF-8''${name}`);
  if (html) headers.set("content-security-policy", "sandbox allow-scripts");
}

// A drafted layout file is text in the database and never goes through app.files.response, so this sends what
// that would: a script without the policy, which would stop a worker's fetches, and nothing as a service worker.
export function draftHeaders(contentType: string, filename: string): Headers {
  const headers = new Headers({ ...LOCKED, "content-type": contentType, "service-worker-allowed": "https://none.invalid/" });
  if (SCRIPT.test(typeOf(headers))) headers.delete("content-security-policy");
  fileHeaders(headers, filename);
  return headers;
}
