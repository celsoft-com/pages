// / is not a bundle. Every top-level path is a peer scope, the home page included: it lives in
// this bundle and is served at /, so nothing sits above everything else.
export const ROOT_BUNDLE = "/root";

// The home page is stored at /root and served at /. / itself is never a page path: it would be a
// second name for the same page, and a scope at / would hold the whole site.
export const HOME_IS_AT_ROOT =
  `The home page is stored at ${ROOT_BUNDLE} and served at /. Publish at ${ROOT_BUNDLE} to write one; ` +
  "until one exists, / serves the generated contents, a list of every public page.";

// What a read of /root says when nothing is stored there. It is not missing: / is serving the
// generated contents, and a client told only that nothing is there cannot tell that from a lost page.
export const HOME_IS_GENERATED =
  `No page is stored at ${ROOT_BUNDLE}, so / serves the generated contents, a list of every public page. ` +
  `Publish at ${ROOT_BUNDLE} to replace it with a home page of your own.`;

// Normalized until it stays the same, so a normalized path always normalizes to itself. The gate checks a path
// read once and a lookup may read that again, so one that came out different the second time, such as
// /%2574rip or /trip.md.md, would be gated as one place and answered from another.
const settled = (once: (input: string) => string) => (input: string): string => {
  let path = once(input);
  for (let next = once(path); next !== path; next = once(path)) path = next;
  return path;
};

export const normalizePath = settled((input) => {
  let path = input.trim();
  try {
    path = decodeURIComponent(path);
  } catch {
    // leave as-is when the caller passed raw text rather than an encoded URL
  }
  path = path.split("?")[0].split("#")[0];
  path = path.replace(/\\/g, "/");
  path = path.toLowerCase();

  const segments = path
    .split("/")
    .filter((s) => s.length > 0 && s !== ".")
    .filter((s) => s !== "..");

  if (segments.length > 0) {
    const last = segments[segments.length - 1];
    const stripped = last.replace(/\.(md|markdown|html?)$/, "");
    if (stripped.length > 0) segments[segments.length - 1] = stripped;
    if (segments[segments.length - 1] === "index") segments.pop();
  }

  if (segments.length === 0) return "/";
  return "/" + segments.join("/");
});

export function isValidPath(path: string): boolean {
  return /^\/(?:[a-z0-9._~-]+(?:\/[a-z0-9._~-]+)*)?$/.test(path);
}

// Assets keep their filename whole. The page normalizer strips .html/.md and pops a trailing
// "index", which would turn an asset at /foo/index.html into /foo and /notes.md into /notes.
export const normalizeAssetPath = settled((input) => {
  let path = input.trim();
  try {
    path = decodeURIComponent(path);
  } catch {
    // leave as-is when the caller passed raw text rather than an encoded URL
  }
  path = path.split("?")[0].split("#")[0];
  path = path.replace(/\\/g, "/");
  path = path.toLowerCase();

  const segments = path.split("/").filter((s) => s.length > 0 && s !== "." && s !== "..");
  if (segments.length === 0) return "/";
  return "/" + segments.join("/");
});

// Paths the site serves as themselves rather than as a page: its own routes and the platform's.
export const SERVED_AS_IS = [
  "/assets", "/data", "/docs", "/drop", "/p", "/preview", "/preview-assets", "/preview-layout", "/admin", "/api", "/login", "/signup", "/forgot", "/reset",
  "/consent", "/invites", "/tokens", "/mcp", "/.well-known", "/favicon.ico", "/robots.txt",
];

// Where a browser reads what a link names: a page's path becomes its /p URL and /root becomes /, while
// the site's own routes, outside addresses and fragments are left as written. Templates reach it as a
// page's url and the page_url filter, so a link built from a path never has to know the scheme.
export function pageHref(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//")) return value;
  const at = value.search(/[?#]/);
  const path = at === -1 ? value : value.slice(0, at);
  const rest = at === -1 ? "" : value.slice(at);
  if (path === "/" || path === ROOT_BUNDLE || path === `${ROOT_BUNDLE}/`) return `/${rest}`;
  if (SERVED_AS_IS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return value;
  return `/p${path}${rest}`;
}
