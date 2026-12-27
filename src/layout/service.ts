import { EndpointError } from "@celsoft/platform";
import { and, asc, eq, or, sql } from "drizzle-orm";
import {
  assetKeyFor,
  assetText,
  getAsset,
  hashKey,
  putAsset,
  refuseLongText,
  refuseTilde,
  removeAsset,
  textTypeFor,
} from "../assets/service";
import { normalizeAssetPath, normalizePath } from "../pages/path";
import {
  deriveTitle,
  getPage,
  getStoredPage,
  removePageFile,
  replaceExact,
  savePage,
  writePageFile,
} from "../pages/service";
import { type PagesApp, pointsFor } from "../pages-app";
import { allowed, readableBy } from "../privacy";
import { layoutPieces } from "../schema";
import { getSettings, saveSettings } from "../settings";
import type { LayoutPart, LayoutView, Page, SiteSettings } from "../types";
import { layoutProblems, type Problem } from "./check";

// The layout draft is a set of pieces, each the whole new content of one setting, template or text file.
// They sit in their own table until they are published, so no page, asset or setting a reader is served
// from ever holds one. Publishing swaps them with what is live, and what was live becomes "previous",
// which restoring swaps back the same way.
type Copy = "draft" | "previous";

export const SETTING_PARTS = ["head", "header", "footer", "theme"] as const;
type SettingPart = (typeof SETTING_PARTS)[number];
const isSetting = (part: LayoutPart): part is SettingPart => (SETTING_PARTS as readonly string[]).includes(part);

export interface Piece {
  part: LayoutPart;
  // Empty for a setting.
  path: string;
}

export interface StoredPiece extends Piece {
  // Null when there is nothing there: a template or file the publish that is being put back had added.
  content: string | null;
  // The hash of the live content this was made from, null when nothing was live.
  base: string | null;
  updatedAt: Date;
}

export const nameOf = ({ part, path }: Piece) => (path ? `the ${part} ${path}` : `the ${part}`);

const digest = async (content: string | null) =>
  content === null ? null : hashKey(new Blob([content]));

export async function readPieces(app: PagesApp, copy: Copy): Promise<StoredPiece[]> {
  const { part, path, content, base, updatedAt } = layoutPieces;
  return app.db
    .select({ part, path, content, base, updatedAt })
    .from(layoutPieces)
    .where(eq(layoutPieces.copy, copy))
    .orderBy(asc(part), asc(path));
}

// The pieces this caller may write, as pieceFor would let them name each one. A setting is the site's, which
// every tool here is gated at. Whatever lists or discards pieces goes through this, so a private path's piece
// is neither named to nor thrown away by an account that could not open it.
export async function writablePieces(app: PagesApp, copy: Copy): Promise<StoredPiece[]> {
  return allowed(app, await readPieces(app, copy), ({ path }) => path, "write");
}

// The piece a caller named, its path normalized as its kind is, once they may write what it would replace.
export async function pieceFor(app: PagesApp, part: LayoutPart, raw: string | undefined): Promise<Piece> {
  if (isSetting(part)) {
    if (raw !== undefined) throw new EndpointError(400, `The ${part} is one setting of the whole site, so it takes no path.`);
    return { part, path: "" };
  }
  const path = (part === "asset" ? normalizeAssetPath : normalizePath)(raw ?? "");
  if (path === "/") throw new EndpointError(400, `path must name the ${part}, for example ${EXAMPLES[part]}`);
  if (part === "asset") refuseTilde(path);
  await app.access.require(pointsFor(path), "write");
  return { part, path };
}

const EXAMPLES = { template: "/root/chrome/header", asset: "/root/site.css" };

// What is live where a piece would go, null when nothing is. A template that could not be replaced
// without losing something, and a file that is not text, are refused here, so no draft ever holds one.
async function liveContent(app: PagesApp, { part, path }: Piece, site: SiteSettings): Promise<string | null> {
  if (isSetting(part)) return site[part];
  if (part === "asset") {
    const asset = await getAsset(app, assetKeyFor(path));
    return asset && assetText(app, asset);
  }
  const page = await getStoredPage(app, path);
  if (!page) return null;
  if (!page.published)
    throw new EndpointError(
      400,
      `${path} holds a page that has never been published. Publish it with publish_draft or remove it with ` +
        "discard_draft before drafting it as part of the layout.",
    );
  if (page.contentType !== "html")
    throw new EndpointError(
      400,
      `${path} is a markdown page, not a template. Revise it with edit_page or update_page and draft true.`,
    );
  return page.body;
}

type Content = Piece & { content: string | null };

// The template a header or footer names, once the caller may read it among these pieces and the live pages.
// A preview and a reader's page cannot tell who is asking, so naming one is where it is refused, in the same
// words as for a path with nothing there.
async function namedTemplate(app: PagesApp, live: SiteSettings, pieces: Content[], part: "header" | "footer", raw: string) {
  if (raw.trim() === "") return "";
  const path = normalizePath(raw);
  if (!(await readableBy(app, viewOf(app, live, pieces).page)(path)))
    throw new EndpointError(
      400,
      `No template is stored or drafted at ${path} to use as the ${part}. Save the template first, or in the same call.`,
    );
  return path;
}

const namesTemplate = (part: LayoutPart): part is "header" | "footer" => part === "header" || part === "footer";

export async function saveDraftPieces(app: PagesApp, pieces: (Piece & { content: string })[]): Promise<void> {
  const site = await getSettings(app);
  const drafted = pieces.some(({ part }) => namesTemplate(part)) ? [...(await readPieces(app, "draft")), ...pieces] : [];
  const rows = await Promise.all(
    pieces.map(async ({ part, path, content }) => {
      refuseLongText(nameOf({ part, path }), content);
      if (content.includes("\0")) throw new EndpointError(400, `${nameOf({ part, path })} must be text.`);
      const live = await liveContent(app, { part, path }, site);
      if (part === "asset" && live === null) textTypeFor(path);
      const value = namesTemplate(part) ? await namedTemplate(app, site, drafted, part, content) : content;
      return { copy: "draft" as const, part, path, content: value, base: await digest(live) };
    }),
  );
  // The base stays what it was when the piece was first drafted, so a live change made since still shows.
  await app.db
    .insert(layoutPieces)
    .values(rows)
    .onConflictDoUpdate({
      target: [layoutPieces.copy, layoutPieces.part, layoutPieces.path],
      set: { content: sql`excluded.content`, updatedAt: new Date() },
    });
}

// The draft's content for a piece, or the live one when it is not drafted.
export async function readPiece(app: PagesApp, piece: Piece): Promise<{ content: string; drafted: boolean }> {
  const drafted = (await readPieces(app, "draft")).find((p) => p.part === piece.part && p.path === piece.path);
  const content = drafted?.content ?? (await liveContent(app, piece, await getSettings(app)));
  if (content === null) throw new EndpointError(400, `Nothing is drafted or live as ${nameOf(piece)}.`);
  return { content, drafted: drafted !== undefined };
}

export async function editDraftPiece(app: PagesApp, piece: Piece, input: { find: string; replace: string; all: boolean }) {
  const { content } = await readPiece(app, piece);
  const { text, ...edited } = replaceExact(content, input, nameOf(piece), "read_layout_draft");
  await saveDraftPieces(app, [{ ...piece, content: text }]);
  return edited;
}

export async function discardDraftPieces(app: PagesApp, piece: Piece | null): Promise<number> {
  const pieces = piece ? [piece] : await writablePieces(app, "draft");
  if (pieces.length === 0) return 0;
  const gone = await app.db
    .delete(layoutPieces)
    .where(
      and(
        eq(layoutPieces.copy, "draft"),
        or(...pieces.map(({ part, path }) => and(eq(layoutPieces.part, part), eq(layoutPieces.path, path)))),
      ),
    )
    .returning({ part: layoutPieces.part });
  return gone.length;
}

// The live layout with the draft's pieces in place, for a render.
export function viewOf(app: PagesApp, live: SiteSettings, pieces: Content[]): LayoutView {
  const site = { ...live };
  const templates = new Map<string, string>();
  for (const { part, path, content } of pieces) {
    if (part === "template") templates.set(path, content ?? "");
    else if (isSetting(part)) Object.assign(site, { [part]: content ?? "" });
  }
  return {
    site,
    page: async (path) => {
      const body = templates.get(path);
      const stored = await getPage(app, path);
      if (body === undefined) return stored;
      const now = Date.now();
      const added: Page = {
        path,
        contentType: "html",
        title: deriveTitle("", path),
        body,
        meta: {},
        published: true,
        draft: null,
        fullAccess: false,
        createdAt: now,
        updatedAt: now,
      };
      return stored ? { ...stored, body } : added;
    },
  };
}

export interface DraftPiece extends Piece {
  content: string;
  updatedAt: Date;
  isNew: boolean;
  liveChanged: boolean;
  pageDraft: boolean;
}

// The draft beside what is live now, and everything that stops it being published, as far as this caller may
// write it.
export async function inspectDraft(app: PagesApp): Promise<{ pieces: DraftPiece[]; problems: Problem[] }> {
  const [stored, live] = await Promise.all([writablePieces(app, "draft"), getSettings(app)]);
  const refused: Problem[] = [];
  const pieces = await Promise.all(
    stored.map(async ({ part, path, content, base, updatedAt }) => {
      const now = await liveContent(app, { part, path }, live).then(digest, (error: Error) => {
        refused.push({ part, path, message: error.message });
        return null;
      });
      const page = part === "template" ? await getStoredPage(app, path) : null;
      return {
        part,
        path,
        content: content ?? "",
        updatedAt,
        isNew: base === null,
        liveChanged: now !== base,
        pageDraft: (page?.draft ?? null) !== null,
      };
    }),
  );
  return { pieces, problems: [...refused, ...(await layoutProblems(app, viewOf(app, live, stored), stored))] };
}

// Writes a template or file, or takes it away when the content is null.
async function writeLive(app: PagesApp, { part, path }: Piece, content: string | null): Promise<void> {
  if (part === "asset") {
    const key = assetKeyFor(path);
    if (content === null) return removeAsset(app, key);
    const asset = await getAsset(app, key);
    await putAsset(app, {
      path,
      filename: asset?.filename ?? path.slice(path.lastIndexOf("/") + 1),
      contentType: asset?.contentType ?? textTypeFor(path),
      body: new Blob([content]),
    });
    return;
  }
  const page = await getStoredPage(app, path);
  if (content !== null) {
    await savePage(app, { path, contentType: "html", title: page?.title ?? deriveTitle("", path), body: content });
    return;
  }
  // Somebody's page draft outlives the live copy it was started from, and files already served stay served.
  if (page?.draft)
    await writePageFile(app, { ...page, published: false, servedBefore: Date.now(), title: "", body: "", meta: {} });
  else await removePageFile(app, path);
}

// Puts one set of pieces live in place of what is there, and keeps what they replaced as the layout before.
// Pages and files are in storage and settings in the database, so no single transaction holds them all: the
// files go first and together, the settings and the record of it last, and any failure writes everything back.
async function swap(app: PagesApp, copy: Copy, overwrite: boolean): Promise<StoredPiece[]> {
  const [pieces, site] = await Promise.all([readPieces(app, copy), getSettings(app)]);
  for (const { path } of pieces) if (path) await app.access.require(pointsFor(path), "write");
  const before = await Promise.all(pieces.map((piece) => liveContent(app, piece, site)));
  const hashes = await Promise.all(before.map(digest));
  const changed = pieces.filter((piece, i) => piece.base !== hashes[i]);
  if (changed.length > 0 && !overwrite)
    throw new EndpointError(
      409,
      `${changed.map(nameOf).join(", ")} changed on the live site since ` +
        `${copy === "draft" ? "it was drafted" : "that layout was replaced"}. Nothing was published. Read the live ` +
        "copy, then pass overwrite: true to replace it anyway.",
    );

  const inverse = await Promise.all(
    pieces.map(async ({ part, path, content }, i) => ({
      copy: "previous" as const,
      part,
      path,
      content: before[i],
      base: await digest(content),
    })),
  );
  const settings = Object.fromEntries(
    pieces.flatMap(({ part, content }) => (isSetting(part) ? [[part, content ?? ""]] : [])),
  ) as Partial<SiteSettings>;
  const files = pieces.flatMap((piece, i) => (isSetting(piece.part) ? [] : [{ piece, before: before[i] }]));

  try {
    const writes = await Promise.allSettled(files.map(({ piece }) => writeLive(app, piece, piece.content)));
    const failed = writes.find((write) => write.status === "rejected");
    if (failed) throw failed.reason;
    await app.db.transaction(async (tx) => {
      await saveSettings(app, settings, tx);
      // Only the pieces as read: one saved meanwhile is a newer draft and stays.
      for (const { part, path, content } of pieces)
        await tx
          .delete(layoutPieces)
          .where(
            and(
              eq(layoutPieces.copy, copy),
              eq(layoutPieces.part, part),
              eq(layoutPieces.path, path),
              sql`${layoutPieces.content} is not distinct from ${content}`,
            ),
          );
      await tx.delete(layoutPieces).where(eq(layoutPieces.copy, "previous"));
      await tx.insert(layoutPieces).values(inverse);
    });
  } catch (error) {
    await Promise.allSettled(files.map(({ piece, before }) => writeLive(app, piece, before)));
    // A failed endpoint empties nothing, and a page rendered while the files were in place may be kept.
    await app.cache.clear();
    throw new EndpointError(500, `Nothing was published: a piece failed to write and the rest were put back. ${(error as Error).message}`);
  }
  return pieces;
}

export async function publishLayout(app: PagesApp, overwrite: boolean): Promise<StoredPiece[]> {
  const { pieces, problems } = await inspectDraft(app);
  if (pieces.length === 0) throw new EndpointError(400, "There is no layout draft to publish. Start one with save_layout_draft.");
  if (problems.length > 0)
    throw new EndpointError(
      400,
      `The layout draft has problems, so nothing was published. ${problems.map(sentence).join(" ")}`,
    );
  return swap(app, "draft", overwrite);
}

const sentence = (problem: Problem) =>
  `In ${nameOf(problem)}${problem.line === undefined ? "" : `, line ${problem.line}`}: ${problem.message}.`;

export async function restoreLayout(app: PagesApp, overwrite: boolean): Promise<StoredPiece[]> {
  const [pieces, site] = await Promise.all([readPieces(app, "previous"), getSettings(app)]);
  if (pieces.length === 0)
    throw new EndpointError(400, "No layout has been published from a draft, so there is none to put back.");
  // The path of a template named then may have been closed since.
  for (const { part, content } of pieces) if (namesTemplate(part)) await namedTemplate(app, site, pieces, part, content ?? "");
  return swap(app, "previous", overwrite);
}

