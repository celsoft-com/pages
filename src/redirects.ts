import { eq } from "drizzle-orm";
import { pageHref } from "./pages/path";
import { type PagesApp, pointsFor } from "./pages-app";
import { privatePaths, scopeOf } from "./privacy";
import { privateRedirects } from "./schema";
import type { Kind, Transfer } from "./transfer";

export interface LeftRedirect {
  from: string;
  to: string;
  private?: true;
}

// Where a resource is read from: a page at its /p URL or /, a collection at /data, a file at /assets.
export function addressOf(kind: Kind, path: string): string {
  if (kind === "page") return pageHref(path);
  if (kind === "collection") return `/data${path === "/" ? "/index" : path}.json`;
  return `/assets${path}`;
}

// A move takes an address away, so it leaves a redirect from each old address to the new one, and a
// link into what moved keeps working. The platform's redirects answer everyone, even where the gate
// refuses, so one from inside a private path would name where its content went to a stranger: that
// one is kept here instead and answered by the route behind the old path's gate. One from a public
// address into a private path is not left at all, since anyone could follow it to the new name. A hidden file
// is treated as its never-published page is: it leaves none, and none is left to it.
export async function leaveRedirects(
  app: PagesApp,
  transfer: Transfer,
  hiddenThen: ReadonlyMap<string, string>,
  hiddenNow: ReadonlyMap<string, string>,
): Promise<{ left: LeftRedirect[]; withheld: string[] }> {
  const left: LeftRedirect[] = [];
  const withheld: string[] = [];
  if (!transfer.applied || transfer.verb !== "move") return { left, withheld };
  const privates = await privatePaths(app);
  for (const resource of transfer.resources) {
    // A never-published page had no address to take away, and a redirect would name it to everyone.
    if (resource.to === null || resource.published === false) continue;
    if (resource.kind === "asset" && hiddenThen.has(resource.from)) continue;
    const from = addressOf(resource.kind, resource.from);
    const to = addressOf(resource.kind, resource.to);
    if (from === "/" || from === to) continue;
    if (scopeOf(privates, resource.from) !== null) {
      await app.db
        .insert(privateRedirects)
        .values({ from, to, path: resource.from })
        .onConflictDoUpdate({ target: privateRedirects.from, set: { to, path: resource.from } });
      await app.redirects.remove(from);
      left.push({ from, to, private: true });
    } else if (scopeOf(privates, resource.to) !== null || (resource.kind === "asset" && hiddenNow.has(resource.to))) {
      withheld.push(from);
    } else {
      await app.redirects.set(from, to);
      await app.db.delete(privateRedirects).where(eq(privateRedirects.from, from));
      left.push({ from, to });
    }
  }
  return { left, withheld };
}

// The private redirect from an address, as a route answers it once its gate has admitted the caller and
// nothing is stored there.
export async function privateRedirect(app: PagesApp, address: string): Promise<Response | null> {
  const [row] = await app.db
    .select({ to: privateRedirects.to })
    .from(privateRedirects)
    .where(eq(privateRedirects.from, address));
  return row ? new Response(null, { status: 301, headers: { location: row.to } }) : null;
}

// The private redirects the caller may read, each checked where its old path is gated.
export async function listPrivateRedirects(app: PagesApp): Promise<{ from: string; to: string }[]> {
  const rows = await app.db
    .select({ from: privateRedirects.from, to: privateRedirects.to, path: privateRedirects.path })
    .from(privateRedirects)
    .orderBy(privateRedirects.from);
  const entries = rows.map((row) => pointsFor(row.path));
  const kept = new Set(await app.access.filter(entries, "read"));
  return rows.filter((_, i) => kept.has(entries[i])).map(({ from, to }) => ({ from, to }));
}

export async function removePrivateRedirect(app: PagesApp, from: string): Promise<boolean> {
  const gone = await app.db
    .delete(privateRedirects)
    .where(eq(privateRedirects.from, from))
    .returning({ from: privateRedirects.from });
  return gone.length > 0;
}
