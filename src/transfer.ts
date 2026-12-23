import { EndpointError } from "@celsoft/platform";
import {
  assetBody,
  assetKeyFor,
  getAsset,
  listAssets,
  refuseTilde,
  removeAsset,
  restoreAssetRow,
  writeAsset,
} from "./assets/service";
import { contains, segmentsOf } from "./bundle";
import {
  getCollection,
  listCollections,
  MANIFEST_PATH,
  normalizeCollectionPath,
  removeCollectionFile,
  writeCollectionFile,
} from "./data/service";
import { hiddenBy, hiderOf, type PageStates, pageStates, servedBeforeAt } from "./hidden";
import { ROOT_IS_NOT_A_BUNDLE, bundleContents, referencesInto, type BrokenReference } from "./inventory";
import { normalizeAssetPath, normalizePath } from "./pages/path";
import { allowed, privatePaths, scopeOf } from "./privacy";
import {
  findInPages,
  getStoredPage,
  listPagesForWriter,
  noPageAt,
  previewOf,
  removePageFile,
  writePageFile,
  type PageMatch,
} from "./pages/service";
import { type PagesApp, pointsFor } from "./pages-app";
import type { Asset, Collection, Page } from "./types";

export type Verb = "copy" | "move" | "delete";
export type Kind = "page" | "collection" | "asset";
export type Scope = Kind | "bundle";
// What becomes of the files a page never published was hiding when it goes and they stay.
export type HiddenFiles = "delete" | "make_public";

export interface Resource {
  kind: Kind;
  from: string;
  to: string | null;
  replaced: boolean;
  title?: string;
  // Pages only: false for one never published, which arrives as a working copy.
  published?: boolean;
  // A never-published page landed on a live one, which stayed up and took it as its working copy.
  ontoLive?: true;
  items?: number;
  rev?: number;
  refs?: Record<string, string>;
  bytes?: number;
}

export interface Transfer {
  verb: Verb;
  scope: Scope;
  from: string;
  to: string | null;
  applied: boolean;
  resources: Resource[];
  breaks: BrokenReference[];
  // Files the caller chose to let everyone read as the page hiding them went.
  madePublic: string[];
}

// One normalizer per kind of path. Asset paths keep their filename whole; the page rules
// would eat the extension and pop a trailing "index".
export function normalizeFor(scope: Scope, raw: string): string {
  if (scope === "asset") return normalizeAssetPath(raw);
  if (scope === "collection") return normalizeCollectionPath(raw);
  return normalizePath(raw);
}

interface Sources {
  pages: Page[];
  collections: Collection[];
  assets: Asset[];
}

async function gather(app: PagesApp, scope: Scope, verb: Verb, from: string): Promise<Sources> {
  if (scope === "page") {
    const page = await getStoredPage(app, from);
    if (!page) throw new EndpointError(400, noPageAt(from));
    return { pages: [page], collections: [], assets: [] };
  }

  if (scope === "collection") {
    if (from === MANIFEST_PATH)
      throw new EndpointError(
        400,
        `${MANIFEST_PATH} is the reserved collection index and cannot be copied, moved or deleted.`,
      );
    const collection = await getCollection(app, from);
    if (!collection) throw new EndpointError(400, `No collection exists at ${from}`);
    return { pages: [], collections: [collection], assets: [] };
  }

  if (scope === "asset") {
    const assets = await listAssets(app);
    const found = assets.find((a) => a.path === from);
    if (found) return { pages: [], collections: [], assets: [found] };

    // A hash-keyed asset has no path, so it can be deleted by its key but never re-homed.
    const hashed = assets.find((a) => !a.path && `/${a.key}` === from);
    if (hashed && verb === "delete") return { pages: [], collections: [], assets: [hashed] };
    if (hashed)
      throw new EndpointError(
        400,
        `Asset ${hashed.key} is stored under a content hash, so it has no path to ${verb} it to. Upload it ` +
          `again with a path to file it into a bundle; its current URL keeps working either way.`,
      );
    throw new EndpointError(400, `No asset exists at ${from}`);
  }

  if (from === MANIFEST_PATH)
    throw new EndpointError(400, `${MANIFEST_PATH} is the reserved collection index and is in no bundle.`);

  const [pages, collections, assets] = await Promise.all([
    listPagesForWriter(app),
    listCollections(app),
    listAssets(app),
  ]);
  const inScope: Sources = { pages: [], collections: [], assets: [] };

  for (const summary of pages)
    if (contains(from, summary.path)) {
      const page = await getStoredPage(app, summary.path);
      if (page) inScope.pages.push(page);
    }
  for (const summary of collections)
    if (summary.path !== MANIFEST_PATH && contains(from, summary.path)) {
      const collection = await getCollection(app, summary.path);
      if (collection) inScope.collections.push(collection);
    }
  for (const asset of assets) if (asset.path && contains(from, asset.path)) inScope.assets.push(asset);

  if (inScope.pages.length + inScope.collections.length + inScope.assets.length === 0)
    throw new EndpointError(400, `Nothing is at or under ${from}.`);
  return inScope;
}

// The files only this page hides, which anyone could read once it has gone from here. One the caller may not
// write is left out: it is behind a private path of its own, and naming it would tell them it is there.
async function filesLeftOpen(app: PagesApp, page: Page, to: string | null): Promise<Asset[]> {
  const [before, files] = await Promise.all([pageStates(app), listAssets(app)]);
  const after: PageStates = new Map(before);
  after.delete(page.path);
  if (to !== null && !before.get(to)?.published)
    after.set(to, { path: to, published: false, servedBefore: servedBeforeAt(before, to, Date.now()) });
  const open = files.filter((file) => hiddenBy(before, file) === page.path && hiddenBy(after, file) === null);
  return allowed(app, open, (file) => file.path!, "write");
}

function refuseLeavingOpen(verb: Verb, page: string, files: Asset[]): never {
  const one = files.length === 1;
  throw new EndpointError(
    400,
    `${files.map((file) => file.path).join(", ")} ${one ? "is" : "are"} hidden until ${page} is published, and would ` +
      `stay behind for anyone to read. Nothing was changed. ` +
      (verb === "move" ? `Use move_bundle to take ${one ? "it" : "them"} along, still hidden. Or pass` : "Pass") +
      ` hidden_files: "delete" to delete ${one ? "it" : "them"} with this call, or hidden_files: "make_public" to let ` +
      `anyone read ${one ? "it" : "them"}.`,
  );
}

function retarget(path: string, from: string, to: string): string {
  return from === to ? path : to + path.slice(from.length);
}

export async function planTransfer(
  app: PagesApp,
  input: {
    scope: Scope;
    verb: Verb;
    from: string;
    to?: string;
    overwrite?: boolean;
    ifRev?: number;
    hiddenFiles?: HiddenFiles;
  },
): Promise<{
  transfer: Transfer;
  sources: Sources;
  targets: Map<string, string>;
}> {
  const { scope, verb } = input;
  const from = normalizeFor(scope, input.from);
  const to = verb === "delete" ? null : normalizeFor(scope, String(input.to ?? ""));

  if (scope === "bundle" && (from === "/" || to === "/")) throw new EndpointError(400, ROOT_IS_NOT_A_BUNDLE);

  if (to !== null) {
    if (from === to)
      throw new EndpointError(400, `${from} and ${to} are the same path, so there is nothing to ${verb}.`);
    if (scope === "bundle" && (contains(from, to) || contains(to, from)))
      throw new EndpointError(
        400,
        `${to} is nested inside ${from}, so the ${verb} would consume its own target. Pick a path outside ${from}.`,
      );
    if (scope === "collection" && to === MANIFEST_PATH)
      throw new EndpointError(400, `${MANIFEST_PATH} is reserved for the index of collections. Pick another path.`);
    if (scope === "asset" && to === "/")
      throw new EndpointError(400, "to must name a file, for example /gallery/images/photo.jpg");
  }

  const sources = await gather(app, scope, verb, from);

  const targets = new Map<string, string>();
  if (to !== null) {
    for (const page of sources.pages) targets.set(`page${page.path}`, retarget(page.path, from, to));
    for (const c of sources.collections) targets.set(`collection${c.path}`, retarget(c.path, from, to));
    for (const a of sources.assets) if (a.path) targets.set(`asset${a.path}`, retarget(a.path, from, to));
    for (const [key, target] of targets) if (key.startsWith("asset")) refuseTilde(target);
  }

  if (input.ifRev !== undefined) {
    const [collection] = sources.collections;
    if (sources.collections.length !== 1 || collection.path !== from)
      throw new EndpointError(
        400,
        `if_rev checks one collection, but ${from} covers ${sources.collections.length}. ` +
          `Name a single collection, or drop if_rev.`,
      );
    if (collection.rev !== input.ifRev)
      throw new EndpointError(
        409,
        `Collection ${from} has changed since you read it: you have rev ${input.ifRev}, it is now ` +
          `rev ${collection.rev}. Call list_items again before you ${verb} it.`,
      );
  }

  // A target can sit inside a private path below the one the caller named, so each is checked on its own
  // before anything there is described.
  for (const target of targets.values()) await app.access.require(pointsFor(target), "write");

  const occupied = await collisions(app, targets);
  if (occupied.length > 0 && input.overwrite !== true)
    throw new EndpointError(
      400,
      `${occupied.join("; ")}. Nothing was changed. Pass overwrite: true to replace ` +
        `${occupied.length === 1 ? "it" : "them"}, or pick another path.`,
    );

  const [page] = sources.pages;
  const leftOpen = scope === "page" && verb !== "copy" && !page.published ? await filesLeftOpen(app, page, to) : [];
  if (leftOpen.length > 0 && input.hiddenFiles === undefined) refuseLeavingOpen(verb, page.path, leftOpen);
  const madePublic = input.hiddenFiles === "make_public" ? leftOpen.map((file) => file.path!) : [];
  // With no target, a file goes the way of a delete.
  if (input.hiddenFiles === "delete") sources.assets.push(...leftOpen);

  // A move takes the source path away, so a reference from outside the operation breaks just
  // as surely as it does on a delete. One inside is rewritten, so it does not.
  const doomed = new Set(verb === "copy" ? [] : sources.collections.map((c) => c.path));
  const breaks = doomed.size === 0 ? [] : await referencesInto(app, doomed);

  const resources: Resource[] = [
    ...sources.pages.map((page) => resourceFor("page", page.path, targets, { title: previewOrLive(page).title, published: page.published }),
    ),
    ...sources.collections.map((c) =>
      resourceFor("collection", c.path, targets, {
        items: c.items.length,
        rev: c.rev,
        refs: rewriteRefs(c.refs, from, to, sources),
      }),
    ),
    ...sources.assets.map((a) => resourceFor("asset", a.path ?? `/${a.key}`, targets, { bytes: a.size })),
  ];

  return {
    transfer: { verb, scope, from, to, applied: false, resources, breaks, madePublic },
    sources,
    targets,
  };
}

const previewOrLive = (page: Page): Page => (page.published ? page : previewOf(page));

function resourceFor(kind: Kind, path: string, targets: Map<string, string>, extra: Partial<Resource>): Resource {
  return {
    kind,
    from: path,
    to: targets.get(`${kind}${path}`) ?? null,
    replaced: false,
    ...extra,
  };
}

function rewriteRefs(
  refs: Record<string, string>,
  from: string,
  to: string | null,
  sources: Sources,
): Record<string, string> {
  if (to === null) return refs;
  const moving = new Set(sources.collections.map((c) => c.path));
  return Object.fromEntries(
    Object.entries(refs).map(([field, target]) => [field, moving.has(target) ? retarget(target, from, to) : target]),
  );
}

async function collisions(app: PagesApp, targets: Map<string, string>): Promise<string[]> {
  const found: string[] = [];
  for (const [source, target] of targets) {
    const kind = source.slice(0, source.indexOf("/")) as Kind;
    if (kind === "page" && (await getStoredPage(app, target))) found.push(`a page already exists at ${target}`);
    if (kind === "collection") {
      const held = await getCollection(app, target);
      if (held) found.push(`${target} already holds ${held.items.length} item${held.items.length === 1 ? "" : "s"}`);
    }
    if (kind === "asset" && (await getAsset(app, assetKeyFor(target))))
      found.push(`an asset already exists at ${target}`);
  }
  return found;
}

interface Write {
  run: () => Promise<unknown>;
  undo: () => Promise<unknown>;
}

export async function applyTransfer(
  app: PagesApp,
  plan: {
    transfer: Transfer;
    sources: Sources;
    targets: Map<string, string>;
  },
): Promise<Transfer> {
  const { transfer, sources, targets } = plan;
  const move = transfer.verb === "move";
  const now = Date.now();
  const writes: Write[] = [];
  const states = await pageStates(app);

  // Everything is read and staged before a single byte is written, so a source that vanishes
  // partway costs no writes and a failed write can be unwound.
  for (const page of sources.pages) {
    const target = targets.get(`page${page.path}`);
    if (target === undefined) continue;
    const prior = await getStoredPage(app, target);
    // A never-published page never takes a live one off the site: it becomes its working copy.
    const ontoLive = !page.published && prior?.published === true;
    const next: Page = ontoLive
      ? { ...prior, draft: page.draft }
      : {
          ...page,
          path: target,
          servedBefore: page.published ? undefined : arrivesServing(states, transfer.scope, page, target, now),
          createdAt: move ? page.createdAt : (prior?.createdAt ?? now),
          updatedAt: now,
        };
    const resource = mark(transfer, "page", page.path, prior !== null);
    if (resource && ontoLive) resource.ontoLive = true;
    writes.push({
      run: () => writePageFile(app, next),
      undo: () => (prior ? writePageFile(app, prior) : removePageFile(app, target)),
    });
  }

  for (const collection of sources.collections) {
    const target = targets.get(`collection${collection.path}`);
    if (target === undefined) continue;
    const prior = await getCollection(app, target);
    // A replaced collection must never hand back a rev someone already holds.
    const rev = move ? Math.max(collection.rev, (prior?.rev ?? 0) + 1) : (prior?.rev ?? 0) + 1;
    const next: Collection = {
      path: target,
      items: collection.items,
      refs: transfer.resources.find((r) => r.kind === "collection" && r.from === collection.path)!.refs!,
      rev,
      revs: move ? collection.revs : Object.fromEntries(collection.items.map((item) => [item.id, rev])),
      createdAt: move ? collection.createdAt : (prior?.createdAt ?? now),
      updatedAt: now,
    };
    mark(transfer, "collection", collection.path, prior !== null, rev);
    writes.push({
      run: () => writeCollectionFile(app, next),
      undo: () => (prior ? writeCollectionFile(app, prior) : removeCollectionFile(app, target)),
    });
  }

  // Asset bytes are staged too, the sources' and any target's they replace, because a write that
  // has to be unwound needs them back after the stored copy is gone.
  const staged = new Map<string, ArrayBuffer>();
  const stage = async (key: string): Promise<boolean> => {
    const body = await assetBody(app, key);
    if (body) staged.set(key, await new Response(body).arrayBuffer());
    return body !== null;
  };
  const rewrite = (asset: Asset, bytesOf: string) => writeAsset(app, asset, staged.get(bytesOf)!);

  for (const asset of sources.assets) {
    if (!(await stage(asset.key)) && targets.has(`asset${asset.path}`))
      throw new EndpointError(400, `Asset ${asset.path} disappeared before the ${transfer.verb} began.`);
    const target = targets.get(`asset${asset.path}`);
    if (target === undefined) continue;
    const key = assetKeyFor(target);
    const prior = await getAsset(app, key);
    if (prior) await stage(prior.key);
    const next: Asset = {
      ...asset,
      key,
      path: target,
      createdAt: prior?.createdAt ?? (move ? asset.createdAt : now),
    };
    mark(transfer, "asset", asset.path ?? `/${asset.key}`, prior !== null);
    writes.push({
      run: () => rewrite(next, asset.key),
      undo: () => (prior ? rewrite(prior, prior.key) : removeAsset(app, key)),
    });
  }

  if (transfer.verb !== "copy") {
    for (const page of sources.pages)
      writes.push({
        run: () => removePageFile(app, page.path),
        undo: () => writePageFile(app, page),
      });
    for (const collection of sources.collections)
      writes.push({
        run: () => removeCollectionFile(app, collection.path),
        undo: () => writeCollectionFile(app, collection),
      });
    for (const asset of sources.assets)
      writes.push({
        run: () => removeAsset(app, asset.key),
        // A row whose bytes are already gone has nothing to put back but the row, and skipping it would
        // leave a listing that names a file nothing serves, with no way to remove it.
        undo: () => (staged.has(asset.key) ? rewrite(asset, asset.key) : restoreAssetRow(app, asset)),
      });
  }

  const done: Write[] = [];
  try {
    for (const write of writes) {
      await write.run();
      done.push(write);
    }
  } catch (error) {
    for (const write of done.reverse())
      try {
        await write.undo();
      } catch {
        // one failed rollback step must not strand the rest
      }
    const reason = error instanceof Error ? error.message : String(error);
    throw new EndpointError(400, `The ${transfer.verb} failed partway and was rolled back: ${reason}`);
  }

  return { ...transfer, applied: true };
}

// A page alone is as new to its target as a draft started there. In a bundle its files come with it, so its own
// date still tells them apart, unless a page there hides files that date would uncover.
function arrivesServing(states: PageStates, scope: Scope, page: Page, target: string, now: number): number | undefined {
  if (scope === "page") return servedBeforeAt(states, target, now);
  return hiderOf(states, target) ? undefined : page.servedBefore;
}

function mark(
  transfer: Transfer,
  kind: Kind,
  from: string,
  replaced: boolean,
  rev?: number,
): Resource | undefined {
  const resource = transfer.resources.find((r) => r.kind === kind && r.from === from);
  if (!resource) return undefined;
  resource.replaced = replaced;
  if (rev !== undefined) resource.rev = rev;
  return resource;
}

// A bundle touches more than one thing at a time, so it never applies without being asked twice.
export function needsConfirmation(transfer: Transfer): boolean {
  return transfer.scope === "bundle";
}

export async function runTransfer(
  app: PagesApp,
  input: {
    scope: Scope;
    verb: Verb;
    from: string;
    to?: string;
    overwrite?: boolean;
    confirm?: boolean;
    ifRev?: number;
    hiddenFiles?: HiddenFiles;
  },
): Promise<Transfer> {
  const plan = await planTransfer(app, input);
  if (needsConfirmation(plan.transfer) && input.confirm !== true) return plan.transfer;
  return applyTransfer(app, plan);
}

function escape(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A page hardcodes the URLs it fetches, so anything the transfer takes away strands whoever
// still names it. The exact URL catches fetch('/data/trip/items.json'); the parent catches a
// const BASE = "/data/trip/". A page is linked as /p plus its path, matched on segment boundaries so that a link to
// /p/trip does not report for /p/tripwire, and a link to /p/trip/day1 does not report for /p/trip.
export function stalePatterns(transfer: Transfer): RegExp[] {
  const patterns: RegExp[] = [];
  const prefixed = (root: string, path: string) => {
    patterns.push(new RegExp(escape(`${root}${path}`)));
    const parent = path.slice(0, path.lastIndexOf("/"));
    if (parent.length > 0) patterns.push(new RegExp(escape(`${root}${parent}/`)));
  };

  for (const resource of transfer.resources) {
    if (resource.to === resource.from) continue;
    // / names no resource. As a pattern it is a bare slash, which matches a CSS comment, a
    // regex literal and a division, so a page stored there is reported as breaking everything.
    if (segmentsOf(resource.from).length === 0) continue;
    if (resource.kind === "collection") prefixed("/data", resource.from);
    if (resource.kind === "asset") prefixed("/assets", resource.from);
    if (resource.kind === "page")
      patterns.push(new RegExp(`(?<![A-Za-z0-9._~-])${escape(`/p${resource.from}`)}(?![A-Za-z0-9._~/-])`));
  }
  return patterns;
}

export async function staleReferences(app: PagesApp, transfer: Transfer): Promise<PageMatch[]> {
  if (transfer.verb === "copy") return [];
  return findInPages(app, stalePatterns(transfer));
}

// A page verb takes the page and nothing else. The rest of its bundle stays exactly where it
// is, and saying so is the difference between a visible effect and a silent one.
export async function restOfBundle(app: PagesApp, transfer: Transfer): Promise<{ kind: string; path: string }[]> {
  if (transfer.scope !== "page") return [];
  // / is not a bundle, so a page stored there has no rest of a bundle: it would be the site.
  if (transfer.from === "/") return [];
  const contents = await bundleContents(app, transfer.from);
  const taken = new Set(transfer.resources.flatMap((r) => (r.to === null ? [r.from] : [r.from, r.to])));
  return [
    ...contents.pages.map((p) => ({ kind: "page", path: p.path })),
    ...contents.collections.map((c) => ({ kind: "collection", path: c.path })),
    ...contents.assets.map((a) => ({ kind: "asset", path: a.path! })),
  ].filter((entry) => !taken.has(entry.path));
}

// Moving or copying a resource across the edge of a private path opens it or closes it, and so does moving a
// file to or from under a page never published. Neither shows in the resource list and the dangerous
// direction is silent, so it is reported the way a broken reference is: named, not refused. What was hidden
// before is the caller's to pass, read before the transfer ran. Files that stayed are reported too, when
// the page hiding them went or one arrived over them.
export async function privacyChanges(
  app: PagesApp,
  transfer: Transfer,
  hiddenThen: ReadonlyMap<string, string>,
  hiddenNow: ReadonlyMap<string, string>,
): Promise<{ kind: string; path: string; was: string; now: string }[]> {
  if (!transfer.applied) return [];
  const privates = await privatePaths(app);
  const state = (scope: string | null, open: string) => (scope ? `private, under ${scope}` : open);
  const fileState = (scope: string | null, page: string | undefined) =>
    state(scope, page ? `hidden until ${page} is published` : "public");

  const touched = new Set(
    transfer.resources.flatMap((r) => (r.kind === "asset" ? [r.to, ...(transfer.verb === "copy" ? [] : [r.from])] : [])),
  );
  const flipped = [...new Set([...hiddenThen.keys(), ...hiddenNow.keys()])].filter(
    (path) => !touched.has(path) && hiddenThen.has(path) !== hiddenNow.has(path) && scopeOf(privates, path) === null,
  );
  const stayed = flipped.map((path) => ({
    kind: "asset",
    path,
    was: fileState(null, hiddenThen.get(path)),
    now: fileState(null, hiddenNow.get(path)),
  }));

  const moved = transfer.resources.flatMap((resource) => {
    if (resource.to === null) return [];
    const before = scopeOf(privates, resource.from);
    const after = scopeOf(privates, resource.to);
    if (resource.kind === "asset") {
      const [then, now] = [hiddenThen.get(resource.from), hiddenNow.get(resource.to)];
      if (before === after && (before !== null || !then === !now)) return [];
      return [{ kind: "asset", path: resource.to, was: fileState(before, then), now: fileState(after, now) }];
    }
    if (before === after) return [];
    const open = resource.published === false ? "public once published" : "public";
    return [{ kind: resource.kind, path: resource.to, was: state(before, open), now: state(after, open) }];
  });
  return [...moved, ...stayed];
}
