// What a stored page's scripts may do. A script on the site's own origin acts as whoever reads it, so:
// - an HTML page runs in a sandbox, an origin of its own with no session, cookies or storage;
// - a Markdown page stays on the site's origin, since a sandboxed page sends no session for its own private
//   images either, and only the layout's scripts run. When its text holds a form, no form on the page is sent:
//   the site's API takes one, and a click would act as the reader;
// - a page with full access runs as written.

export interface Rendered {
  html: string;
  // The Content-Security-Policy it is sent with, or null for a page with full access.
  policy: string | null;
}

// Never add allow-same-origin: it hands the page the session back.
export const SANDBOX =
  "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads " +
  "allow-top-navigation-by-user-activation";

const SCRIPT_OR_REST = /<!--[\s\S]*?-->|<script\b(?:[^>]*>[\s\S]*?<\/script\s*>)?|<[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const HANDLER = /(\s(?:on[a-z]+|href|src|action|formaction)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const ENTITIES: Record<string, string> = { quot: '"', apos: "'", "#39": "'", "#34": '"', lt: "<", gt: ">", amp: "&" };

const decoded = (value: string) => value.replace(/&(quot|apos|#39|#34|lt|gt|amp);/g, (_whole, name: string) => ENTITIES[name]);

// The code in one tag's event attributes and javascript: addresses.
const codeIn = (tag: string): string[] =>
  [...tag.matchAll(HANDLER)].flatMap(([, name, ...values]) => {
    const value = decoded(values.find((found) => found !== undefined) ?? "");
    return /^\s*on/i.test(name) || /^\s*javascript:/i.test(value) ? [value] : [];
  });

// Lets a layout's scripts run and no other. It is given each source the layout is written in: a <script> there
// gets the nonce, and the code in an onclick or a javascript: address is allowed by its hash. Neither happens for
// anything a template prints, such as a page's title or a record's text.
export class LayoutScripts {
  readonly nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  private readonly code = new Set<string>();
  private ownBase = false;

  // The text inside a script is left alone, where a tag may be part of a string.
  mark(source: string): string {
    return source.replace(SCRIPT_OR_REST, (found) => {
      if (found.startsWith("<!--")) return found;
      if (/^<script\b/i.test(found)) return `<script nonce="${this.nonce}"${found.slice("<script".length)}`;
      for (const code of codeIn(found)) this.code.add(code);
      if (/^<base\b/i.test(found)) this.ownBase = true;
      return found;
    });
  }

  // Whether finished layout HTML holds a script this does not let run, since a template printed it.
  stops(html: string): boolean {
    let stopped = false;
    html.replace(SCRIPT_OR_REST, (found) => {
      if (/^<script\b/i.test(found)) stopped ||= !found.includes(`nonce="${this.nonce}"`) && !/^<script[^>]*\stype=["']?application\/(ld\+)?json/i.test(found);
      else if (!found.startsWith("<!--")) stopped ||= codeIn(found).some((code) => !this.code.has(code));
      return found;
    });
    return stopped;
  }

  // A layout's script may load others and use eval, as it always could. Only a page's first <base> counts, so
  // with one in the layout's head a body can't send its relative addresses elsewhere; without one, none is let in.
  async policy(bodyHasForm: boolean): Promise<string> {
    const hashes = await Promise.all([...this.code].map(hash));
    const code = hashes.length > 0 ? ` 'unsafe-hashes' ${hashes.join(" ")}` : "";
    return (
      `script-src 'nonce-${this.nonce}' 'strict-dynamic' 'unsafe-eval'${code}; worker-src * data: blob:` +
      (this.ownBase ? "" : "; base-uri 'none'") +
      (bodyHasForm ? "; form-action 'none'" : "")
    );
  }
}

async function hash(code: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
}

// Goes after a body, and shows nothing. It ends any tag the body left open, in either kind of quote, which would
// otherwise take in the layout's next script tag and its nonce.
export const BODY_END = `<!--'">-->`;

export function sendPage({ html, policy }: Rendered): Response {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  if (policy) headers.set("content-security-policy", policy);
  return new Response(html, { headers });
}
