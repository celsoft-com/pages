const HTML = "text/html";
const SCRIPT = /^(text|application)\/(x-)?(java|ecma)script$/;

// What the platform sends with every stored file, for one that never goes through app.files.response: a drafted
// layout file is text in the database.
export const LOCKED = { "content-security-policy": "sandbox; default-src 'none'", "x-content-type-options": "nosniff" };

// The platform sends every stored file with a policy that runs nothing, shows only a short list of types and
// downloads the rest. That breaks two things a page does with its files, so this loosens it for those, by the
// type the file is served as:
//
// - HTML, shown in a frame: it opens and runs its scripts, but in an origin of its own, so it has no session,
//   no cookies and no storage of this site's. Never add allow-same-origin.
// - A script, started as a worker: the policy would apply to the worker, which could then fetch and import
//   nothing. Opened by itself it still downloads.
//
// A worker of the other kind, a service worker, would outlive the page that registered it, so no file may be
// one: a browser refuses a scope on another origin. It is a header because a kept copy is served without asking.
export function fileHeaders(headers: Headers, filename: string): void {
  const type = (headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
  const how = type === HTML ? "inline" : headers.get("content-disposition")?.split(";", 1)[0] ?? "attachment";
  // The platform names a file after where it is stored, which here is only an id.
  const name = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  headers.set("content-disposition", `${how}; filename*=UTF-8''${name}`);
  headers.set("service-worker-allowed", "https://none.invalid/");
  if (type === HTML) headers.set("content-security-policy", "sandbox allow-scripts");
  if (SCRIPT.test(type)) headers.delete("content-security-policy");
}
