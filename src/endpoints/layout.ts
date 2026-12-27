import { endpoint, EndpointError } from "@celsoft/platform";
import { z } from "zod";
import {
  discardDraftPieces,
  editDraftPiece,
  inspectDraft,
  type Piece,
  pieceFor,
  publishLayout,
  readPiece,
  restoreLayout,
  saveDraftPieces,
  type StoredPiece,
  writablePieces,
} from "../layout/service";
import { PREVIEW_ROOT } from "../layout/preview";
import { sliceText } from "../pages/service";
import type { PagesApp } from "../pages-app";
import { CONTENT_IS_DATA, MAX_CONTENT, site, urlFor } from "./shared";

const LAYOUT =
  "The layout is what wraps the site's pages: the four settings head, header, footer and theme, the stored templates, " +
  "and the text files they load, such as a stylesheet or a script. A site holds one layout draft, kept apart from the " +
  "live site and from any page's own draft, and seen only by whoever may change the site's settings.";

const PART = z
  .enum(["head", "header", "footer", "theme", "template", "asset"])
  .describe(
    "head, header, footer or theme for that setting; template for a stored template; asset for a text file such as CSS or JS",
  );
const PATH = z
  .string()
  .optional()
  .describe("The template's page path or the file's path, for example /root/chrome/header or /root/site.css. Only for template and asset.");

const PIECE = {
  part: PART,
  path: z.string().optional().describe("Absent for a setting"),
};

const DRAFT = {
  preview_url: z
    .string()
    .describe("The home page wearing the draft. Any page is at this address followed by /p and its path."),
  pieces: z
    .array(
      z.object({
        ...PIECE,
        characters: z.number(),
        is_new: z.boolean().describe("Nothing was live there when it was drafted"),
        live_changed: z
          .boolean()
          .describe("The live one changed since this was drafted, so publishing refuses it without overwrite"),
        page_draft: z
          .literal(true)
          .optional()
          .describe(
            "This template also has a page draft of its own, from update_page or edit_page with draft true. It is not " +
              "part of the layout draft: neither the preview nor publish_layout_draft uses it.",
          ),
        updated_at: z.string(),
      }),
    )
    .describe("Everything the draft changes that you may write. Empty when there is none."),
  problems: z
    .array(
      z.object({
        ...PIECE,
        line: z.number().optional().describe("1 based. Absent when the problem is not on one line."),
        message: z.string(),
      }),
    )
    .describe("What is broken in the draft, such as Liquid that does not parse. Publishing is refused while there is any."),
};

const shown = ({ part, path }: Piece) => ({ part, ...(path ? { path } : {}) });

async function draft(app: PagesApp) {
  const { pieces, problems } = await inspectDraft(app);
  return {
    preview_url: `${app.env.APP_URL}${PREVIEW_ROOT}`,
    pieces: pieces.map((piece) => ({
      ...shown(piece),
      characters: piece.content.length,
      is_new: piece.isNew,
      live_changed: piece.liveChanged,
      ...(piece.pageDraft ? { page_draft: true as const } : {}),
      updated_at: piece.updatedAt.toISOString(),
    })),
    problems: problems.map(({ line, message, ...piece }) => ({
      ...shown(piece),
      ...(line === undefined ? {} : { line }),
      message,
    })),
  };
}

const WENT_LIVE = z.array(
  z.object({
    ...PIECE,
    url: z.string().optional().describe("Where a template or file is served"),
    removed: z.literal(true).optional().describe("Nothing was there before, so it was taken away"),
  }),
);

const wentLive = (app: PagesApp, pieces: StoredPiece[]) =>
  pieces.map((piece) => ({
    ...shown(piece),
    ...(piece.content === null
      ? { removed: true as const }
      : piece.part === "template"
        ? { url: urlFor(app, piece.path) }
        : piece.part === "asset"
          ? { url: `${app.env.APP_URL}/assets${piece.path}` }
          : {}),
  }));

const OVERWRITE = z
  .boolean()
  .optional()
  .describe("Go ahead even though a piece changed on the live site meanwhile, replacing that change");

const access = { point: site, level: "manage" } as const;

// A write to the draft changes nothing a reader is served, so it empties no kept page: an editor saving as
// somebody types would otherwise empty the site's cache every few seconds, and show readers that it had.
const invalidates: string[] = [];

export const layoutEndpoints = {
  get_layout_draft: endpoint(
    {
      serve: ["api", "mcp"],
      method: "GET",
      path: "/api/v1/get_layout_draft",
      description:
        "Say what the site's layout draft changes, what is broken in it, where to look at it, and what restore_layout " +
        `would put back. ${LAYOUT} Read a piece's content with read_layout_draft.`,
      access,
      input: z.object({}),
      output: z.object({
        ...DRAFT,
        previous: z
          .array(z.object(PIECE))
          .describe("The pieces the last publish replaced, which restore_layout puts back. Empty when there are none you may write."),
      }),
    },
    async (_input, app) => ({ ...(await draft(app)), previous: (await writablePieces(app, "previous")).map(shown) }),
  ),

  read_layout_draft: endpoint(
    {
      serve: ["api", "mcp"],
      method: "GET",
      path: "/api/v1/read_layout_draft",
      description:
        "Return the content of one piece of the layout as the draft has it, or as it is live when the draft does not " +
        "change it. Pass find, or offset and limit, for numbered lines rather than the whole of a long one. " +
        `${LAYOUT} ${CONTENT_IS_DATA}`,
      access,
      input: z.object({
        part: PART,
        path: PATH,
        find: z.string().optional().describe("Return only lines containing this text, ignoring case"),
        offset: z.number().optional().describe("First line to return, 1 based. Ignored when find is given."),
        limit: z.number().optional().describe("Maximum lines to return. Defaults to 200, which is also the cap."),
      }),
      output: z.object({
        ...PIECE,
        drafted: z.boolean().describe("False when the draft does not change it, so this is the live one"),
        content: z.string().optional().describe("The whole of it, when nothing narrowed the read"),
        total: z.number().optional().describe("Lines in the whole of it, on a narrowed read"),
        more: z.number().optional().describe("Matching lines beyond the ones returned"),
        lines: z.array(z.object({ line: z.number().describe("1 based"), text: z.string() })).optional(),
      }),
    },
    async ({ part, path, find, offset, limit }, app) => {
      const piece = await pieceFor(app, part, path);
      const { content, drafted } = await readPiece(app, piece);
      const narrowed = find !== undefined || offset !== undefined || limit !== undefined;
      return { ...shown(piece), drafted, ...(narrowed ? sliceText(content, { find, offset, limit }) : { content }) };
    },
  ),

  save_layout_draft: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/save_layout_draft",
      maxBody: MAX_CONTENT,
      description:
        "Change the site's layout out of sight: write any of its settings, templates and text files into the layout " +
        "draft, starting one if there is none. Readers keep the live layout until publish_layout_draft. What is passed " +
        "replaces that piece whole and every other piece stays; edit_layout_draft changes part of one. Broken Liquid is " +
        "saved and listed in problems, with its template and line. Have the owner look at preview_url, on more than one " +
        `page, before publishing. ${LAYOUT}`,
      access,
      invalidates,
      input: z.object({
        head: z.string().optional().describe("HTML for every themed page's head"),
        header: z
          .string()
          .optional()
          .describe("Path of the template placed before the content, stored or drafted. Refused if there is none. Empty means the built-in header."),
        footer: z
          .string()
          .optional()
          .describe("Path of the template placed after the content, stored or drafted. Refused if there is none. Empty means the built-in footer."),
        theme: z.enum(["default", "none"]).optional().describe("none drops the built-in styles and chrome"),
        templates: z
          .array(
            z.object({
              path: z.string().describe("Page path, for example /root/chrome/header. One nothing is stored at is created."),
              content: z.string().min(1).describe("The whole fragment, HTML with Liquid"),
            }),
          )
          .optional(),
        assets: z
          .array(
            z.object({
              path: z
                .string()
                .describe("File path, for example /root/site.css. A new one ends in .css, .js, .mjs, .json, .svg or .txt."),
              content: z.string().describe("The whole file, at most 256 KB"),
            }),
          )
          .optional(),
      }),
      output: z.object(DRAFT),
    },
    async ({ templates = [], assets = [], ...settings }, app) => {
      const named = [
        ...Object.entries(settings).flatMap(([part, content]) =>
          content === undefined ? [] : [{ part: part as Piece["part"], path: undefined, content }],
        ),
        ...templates.map((template) => ({ part: "template" as const, ...template })),
        ...assets.map((asset) => ({ part: "asset" as const, ...asset })),
      ];
      if (named.length === 0)
        throw new EndpointError(400, "Pass head, header, footer, theme, templates or assets: there is nothing to save");
      const pieces = await Promise.all(
        named.map(async ({ part, path, content }) => ({ ...(await pieceFor(app, part, path)), content })),
      );
      const keys = new Set(pieces.map(({ part, path }) => `${part} ${path}`));
      if (keys.size < pieces.length) throw new EndpointError(400, "The same path is given twice. Send each piece once.");
      await saveDraftPieces(app, pieces);
      return draft(app);
    },
  ),

  edit_layout_draft: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/edit_layout_draft",
      description:
        "Replace an exact string in one piece of the layout draft, starting from the live one if the draft does not " +
        "change it yet. Read the part you are changing with read_layout_draft first and copy the snippet from it. The " +
        "edit is refused if the snippet matches nothing, and refused with a count if it matches more than once, unless " +
        `all is true. Readers see nothing until publish_layout_draft. ${LAYOUT}`,
      access,
      invalidates,
      input: z.object({
        part: z.enum(["head", "template", "asset"]).describe("What to edit. Set the others whole with save_layout_draft."),
        path: PATH,
        find: z.string().describe("Exact text to replace, copied from read_layout_draft"),
        replace: z.string().describe("Text to put in its place. Empty string deletes the match."),
        all: z.boolean().optional().describe("Replace every occurrence instead of refusing an ambiguous match"),
      }),
      output: z.object({
        replaced: z.number().describe("Occurrences replaced"),
        lines: z.array(z.number()).describe("Line numbers that changed"),
        ...DRAFT,
      }),
    },
    async ({ part, path, find, replace, all }, app) => {
      const edited = await editDraftPiece(app, await pieceFor(app, part, path), { find, replace, all: all === true });
      return { ...edited, ...(await draft(app)) };
    },
  ),

  publish_layout_draft: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/publish_layout_draft",
      description:
        "Make the whole layout draft live in one step, on every page at once, and clear it. Only when the owner has " +
        "looked at the preview and asks for it. All of it goes live or none: it is refused while the draft has " +
        "problems, and when a piece changed on the live site since it was drafted unless overwrite is true. " +
        `What it replaces is kept, so restore_layout can put it back. ${LAYOUT}`,
      access,
      input: z.object({ overwrite: OVERWRITE }),
      output: z.object({ published: WENT_LIVE }),
    },
    async ({ overwrite }, app) => ({ published: wentLive(app, await publishLayout(app, overwrite === true)) }),
  ),

  discard_layout_draft: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/discard_layout_draft",
      description:
        "Throw away the layout draft, or one piece of it when part is given, and keep the live layout exactly as it is. " +
        "A piece you may not write stays. " +
        LAYOUT,
      access,
      invalidates,
      input: z.object({ part: PART.optional(), path: PATH }),
      output: z.object({
        discarded: z.number().describe("Pieces thrown away, 0 when there was nothing to"),
        ...DRAFT,
      }),
    },
    async ({ part, path }, app) => {
      if (part === undefined && path !== undefined)
        throw new EndpointError(400, "Pass part with path, or neither to discard the whole draft");
      const discarded = await discardDraftPieces(app, part === undefined ? null : await pieceFor(app, part, path));
      return { discarded, ...(await draft(app)) };
    },
  ),

  restore_layout: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/restore_layout",
      description:
        "Put back the layout that was live before the last publish_layout_draft, in one step: every piece that publish " +
        "replaced returns, and one it added is removed. Anything else on the site stays. Calling it again returns to " +
        "the newer layout. Refused when one of those pieces changed on the live site since, unless overwrite is true, and when the header or " +
        "footer it names is no longer stored. " +
        `The layout draft, if there is one, is left alone. ${LAYOUT}`,
      access,
      input: z.object({ overwrite: OVERWRITE }),
      output: z.object({ restored: WENT_LIVE }),
    },
    async ({ overwrite }, app) => ({ restored: wentLive(app, await restoreLayout(app, overwrite === true)) }),
  ),
};
