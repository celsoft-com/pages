import { asc, sql } from "drizzle-orm";
import { listAssets } from "./assets/service";
import { contains, segmentsOf } from "./bundle";
import { ROOT_BUNDLE } from "./pages/path";
import type { PagesApp } from "./pages-app";
import { allowed } from "./privacy";
import { pageSummaries } from "./schema";
import type { Asset } from "./types";

// A file is hidden with the page it is filed under: when the nearest page at or above it was never
// published, only whoever may write the file's path is served it, and nothing else says it is there.

export interface PageState {
  path: string;
  published: boolean;
  servedBefore?: number;
}

export type PageStates = Map<string, PageState>;

export async function pageStates(app: PagesApp): Promise<PageStates> {
  const { path, summary } = pageSummaries;
  const rows = await app.db
    .select({
      path,
      published: sql<boolean>`coalesce((${summary}->>'published')::boolean, true)`,
      servedBefore: sql<number | null>`(${summary}->>'servedBefore')::float8`,
    })
    .from(pageSummaries)
    .orderBy(asc(path));
  return new Map(rows.map((row) => [row.path, { ...row, servedBefore: row.servedBefore ?? undefined }]));
}

// The never-published page a path is filed under. /root hides nothing: it holds the icon and the stylesheets
// of the whole site, which an unpublished home page must not take down.
export function hiderOf(pages: PageStates, path: string): PageState | null {
  const segments = segmentsOf(path);
  for (let depth = segments.length; depth > 0; depth--) {
    const page = pages.get(`/${segments.slice(0, depth).join("/")}`);
    if (page) return page.published || page.path === ROOT_BUNDLE ? null : page;
  }
  return null;
}

// The page hiding a file, or null when it is served. A file stored under a hash of its bytes is in no folder.
export function hiddenBy(pages: PageStates, file: Pick<Asset, "path" | "createdAt">): string | null {
  const hider = file.path ? hiderOf(pages, file.path) : null;
  return hider && !(hider.servedBefore !== undefined && file.createdAt < hider.servedBefore) ? hider.path : null;
}

// What a page never published records as it arrives at a path. Live pages under it may be using the files
// already there, so those stay served. It is settled once, because reading it off the site each time would
// let publishing a page under a draft expose files uploaded before it. Under a page that already hides
// files, that page's own answer stands, or arriving would uncover them.
export function servedBeforeAt(pages: PageStates, path: string, now: number): number | undefined {
  const hider = hiderOf(pages, path);
  if (hider) return hider.servedBefore;
  const live = [...pages.values()].some((page) => page.published && page.path !== path && contains(path, page.path));
  return live ? now : undefined;
}

// The hidden ones of these files, or of every file, each by its path with the page hiding it.
export async function hiddenFiles(app: PagesApp, files?: readonly Asset[]): Promise<Map<string, string>> {
  const [pages, all] = await Promise.all([pageStates(app), files ?? listAssets(app)]);
  return new Map(
    all.flatMap((file) => {
      const page = hiddenBy(pages, file);
      return page === null ? [] : [[file.path!, page] as const];
    }),
  );
}

// Leaves out each hidden file the caller may not write, as a listing leaves out a page never published.
export async function withoutHidden<T>(
  app: PagesApp,
  files: readonly T[],
  pathOf: (file: T) => string | null | undefined,
  hidden: ReadonlyMap<string, string>,
): Promise<T[]> {
  const isHidden = (file: T) => hidden.has(pathOf(file) ?? "");
  const writable = new Set(await allowed(app, files.filter(isHidden), (file) => pathOf(file)!, "write"));
  return files.filter((file) => !isHidden(file) || writable.has(file));
}
