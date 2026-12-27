import { EndpointError, endpoint } from "@celsoft/platform";
import { z } from "zod";
import { checkLinks } from "../pages/links";
import {
  deriveTitle,
  discardWorkingCopy,
  editPage,
  getStoredPage,
  listPagesForWriter,
  mergeMeta,
  neverPublished,
  noPageAt,
  previewOf,
  publishDraft,
  saveDraft,
  savePage,
  setFullAccess,
  sliceText,
  startDraft,
  validateMeta,
  workingCopy,
} from "../pages/service";
import { stoppedIn, stoppedInLayout } from "../pages/scripts";
import { type PagesApp, pointsFor } from "../pages-app";
import { allowed } from "../privacy";
import { runTransfer } from "../transfer";
import type { Page } from "../types";
import { atPath, BUNDLES, CONTENT_IS_DATA, HIDDEN_FILES, MAX_CONTENT, previewUrlFor, requirePath, site, urlFor } from "./shared";

const PATH = z.string().describe("Page path, for example /about");
const FORMAT = z.enum(["markdown", "html"]);
const PAGE_META = z
  .record(z.string(), z.string())
  .describe("Facts about the page beside its body, all strings. Empty when none are set.");

const PUBLISHED = z
  .boolean()
  .describe("False for a page that has never been published: it has only a draft, and readers get a 404 at url");

const FULL_ACCESS = z
  .boolean()
  .describe(
    "Whether the page's scripts run as the site itself. False for every new page: an HTML page then runs in a sandbox, " +
      "with no sign-in, storage, workers or private files, and a script or a form in a markdown page's own text does nothing.",
  );

const STOPPED = z
  .array(z.string())
  .optional()
  .describe(
    "Present when the page does something that is stopped while full_access is false, each in words. Tell the owner " +
      "which, and that they can turn on Full access for the page in the site's admin, on that page's own screen. No tool " +
      "and no API token can. An address a script builds from pieces is not seen, so an absent list is no promise.",
  );

const PAGE = {
  path: z.string(),
  url: z.string().describe("Where a browser reads it once it is published"),
  title: z.string().describe("As written, in the working copy for a draft"),
  format: FORMAT.describe("markdown or html"),
  meta: PAGE_META,
  published: PUBLISHED,
  full_access: FULL_ACCESS,
  stopped: STOPPED,
};

const PREVIEW_URL = z
  .string()
  .optional()
  .describe("Where the working copy is rendered, for anyone who may write the page. Present only for a draft write.");

// The reply to a write: the live page, or the working copy and where to look at it.
async function described(app: PagesApp, page: Page, draft = false) {
  const shown = draft ? previewOf(page) : page;
  return {
    path: page.path,
    url: urlFor(app, page.path),
    title: shown.title,
    format: shown.contentType,
    meta: shown.meta,
    published: page.published,
    full_access: page.fullAccess,
    ...(await stopped(app, shown)),
    ...(draft ? { preview_url: previewUrlFor(app, page.path) } : {}),
  };
}

async function stopped(app: PagesApp, shown: Page): Promise<{ stopped?: string[] }> {
  const found = await stoppedIn(app, shown);
  return found.length > 0 ? { stopped: found } : {};
}

function detectFormat(content: string, declared?: string): "markdown" | "html" {
  if (declared === "markdown" || declared === "html") return declared;
  return /^\s*(<!doctype html|<html[\s>])/i.test(content) ? "html" : "markdown";
}

export const pageEndpoints = {
  list_pages: endpoint(
    {
      serve: ["api", "mcp"],
      method: "GET",
      path: "/api/v1/list_pages",
      description:
        "List every page published on this site that you may read: a private path's pages are listed only to " +
        "whoever may open them, and a page that has never been published only to whoever may write it, with " +
        "published false. " +
        BUNDLES,
      access: { point: site, level: "read" },
      input: z.object({}),
      output: z.object({
        pages: z.array(
          z.object({
            path: z.string(),
            title: z.string(),
            format: FORMAT.describe("markdown or html"),
            meta: PAGE_META,
            has_draft: z
              .boolean()
              .describe(
                "An unpublished working copy exists. Readers still see the live page. Always false to a caller who " +
                  "may not write the page.",
              ),
            published: PUBLISHED,
            url: z.string().describe("Where a browser reads it once it is published"),
            preview_url: z
              .string()
              .optional()
              .describe("Where the working copy is rendered. Present only when has_draft is true."),
          }),
        ),
      }),
    },
    async (_input, app) => {
      const pages = await allowed(app, await listPagesForWriter(app), (p) => p.path);
      const writable = new Set(await allowed(app, pages, (p) => p.path, "write"));
      return {
        pages: pages.map((p) => ({
          path: p.path,
          title: p.title,
          format: p.contentType,
          meta: p.meta,
          has_draft: p.hasDraft && writable.has(p),
          published: p.published,
          url: urlFor(app, p.path),
          ...(p.hasDraft && writable.has(p) ? { preview_url: previewUrlFor(app, p.path) } : {}),
        })),
      };
    },
  ),

  get_page: endpoint(
    {
      serve: ["api", "mcp"],
      method: "GET",
      path: "/api/v1/get_page",
      description:
        "Return the stored source of one page so it can be edited. Pass find, or offset and limit, to read only the " +
        "part you are working on: the reply is then numbered lines rather than the whole document, which is what " +
        "edit_page wants and costs a fraction of reading a long page to change one line of it. " +
        "Pass draft true to read the working copy instead of the live page; that needs write on the page, as its " +
        "preview does. A page that has never been published can be read only that way. " +
        CONTENT_IS_DATA +
        " " +
        BUNDLES,
      access: { point: atPath(), level: "read" },
      input: z.object({
        path: PATH,
        draft: z
          .boolean()
          .optional()
          .describe(
            "Read the unpublished working copy rather than what readers see. Refused when there is none, and to a " +
              "caller who may not write the page.",
          ),
        find: z.string().optional().describe("Return only lines containing this text, ignoring case"),
        offset: z.number().optional().describe("First line to return, 1 based. Ignored when find is given."),
        limit: z.number().optional().describe("Maximum lines to return. Defaults to 200, which is also the cap."),
      }),
      output: z.union([
        z
          .object({
            path: z.string(),
            title: z.string(),
            format: FORMAT.describe("markdown or html"),
            meta: PAGE_META,
            has_draft: z.boolean().describe("An unpublished working copy exists and you may write the page"),
            published: PUBLISHED,
            full_access: FULL_ACCESS,
            stopped: STOPPED,
            content: z.string().describe("The stored source, byte for byte"),
          })
          .describe("The whole page, when nothing narrowed the read"),
        z
          .object({
            path: z.string(),
            title: z.string(),
            format: FORMAT.describe("markdown or html"),
            meta: PAGE_META,
            has_draft: z.boolean().describe("An unpublished working copy exists and you may write the page"),
            published: PUBLISHED,
            full_access: FULL_ACCESS,
            stopped: STOPPED,
            total: z.number().describe("Lines in the whole page"),
            more: z.number().describe("Matching lines beyond the ones returned"),
            lines: z.array(z.object({ line: z.number().describe("1 based"), text: z.string() })),
          })
          .describe("Numbered lines, when find, offset or limit was passed"),
      ]),
    },
    async ({ path: raw, draft, find, offset, limit }, app) => {
      const path = requirePath(raw);
      // A working copy is unpublished work: to anyone who may not write the page it does not exist, as at /preview.
      if (draft) await app.access.require(pointsFor(path), "write");
      const writer = draft || (await app.access.filter([pointsFor(path)], "write")).length > 0;
      const stored = await getStoredPage(app, path);
      // To anyone who may not write it, a page never published answers as a path with nothing there.
      if (!stored || (!stored.published && !writer)) throw new EndpointError(400, noPageAt(path));
      if (!stored.published && !draft) throw new EndpointError(400, neverPublished(path));
      if (draft && !stored.draft)
        throw new EndpointError(400, `${path} has no working copy. Read it without draft to get the live page.`);
      const page = draft ? previewOf(stored) : stored;
      const head = {
        path: page.path,
        title: page.title,
        format: page.contentType,
        meta: page.meta,
        has_draft: writer && stored.draft !== null,
        published: stored.published,
        full_access: page.fullAccess,
        ...(writer ? await stopped(app, page) : {}),
      };
      if (find === undefined && offset === undefined && limit === undefined) return { ...head, content: page.body };
      const slice = sliceText(page.body, { find, offset, limit });
      return { ...head, total: slice.total, more: slice.more, lines: slice.lines };
    },
  ),

  edit_page: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/edit_page",
      maxBody: MAX_CONTENT,
      description:
        "Replace an exact string in a published page and leave every other byte of it alone. Read the part you are " +
        "changing with get_page first, passing find or offset and limit, and copy the snippet from what it returns. " +
        "The edit is refused if the snippet matches nothing, and refused with a count if it matches more than once, " +
        "so pass enough surrounding text to name one spot, or all true to change every occurrence. " +
        "Pass draft true to edit the working copy instead, starting one from the live page if there is none, so a " +
        "published page can be revised without readers seeing the change until publish_draft. A page that has never " +
        "been published has only a working copy, so without draft true the edit is refused rather than published. " +
        "If you are editing the page to change items in a list, move that list into a data collection instead and " +
        "let the page fetch it. " +
        BUNDLES,
      access: { point: atPath(), level: "write" },
      input: z.object({
        path: PATH,
        find: z.string().describe("Exact text to replace, copied from get_page"),
        replace: z.string().describe("Text to put in its place. Empty string deletes the match."),
        all: z.boolean().optional().describe("Replace every occurrence instead of refusing an ambiguous match"),
        draft: z
          .boolean()
          .optional()
          .describe("Edit the working copy, which readers do not see, instead of the live page"),
      }),
      output: z.object({
        path: z.string(),
        url: z.string(),
        replaced: z.number().describe("Occurrences replaced"),
        lines: z.array(z.number()).describe("Line numbers that changed"),
        stopped: STOPPED,
        preview_url: PREVIEW_URL,
      }),
    },
    async ({ path: raw, find, replace, all, draft }, app) => {
      const { page, replaced, lines } = await editPage(app, {
        path: requirePath(raw),
        find,
        replace,
        all: all === true,
        draft: draft === true,
      });
      return {
        path: page.path,
        url: urlFor(app, page.path),
        replaced,
        lines,
        ...(await stopped(app, draft ? previewOf(page) : page)),
        ...(draft ? { preview_url: previewUrlFor(app, page.path) } : {}),
      };
    },
  ),

  publish_page: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/publish_page",
      maxBody: MAX_CONTENT,
      description:
        "Create a page at a path, live at once. Markdown is rendered into the site theme; HTML is served exactly as written. " +
        "Either way its scripts are held back until the owner gives the page full access: see full_access and stopped in the reply. " +
        "Fails if the path is taken unless overwrite is true. " +
        "Pass draft true to store it unpublished instead: only whoever may write it can see it, at preview_url, and to " +
        "everyone else the path stays empty until publish_draft. Start a page that way whenever the owner wants to look " +
        "before readers do. " +
        "If the page lists repeating things, offer the owner a data collection first: keep the items in one with put_item and have the page fetch /data/<path>.json, so editing one of them later does not mean rewriting the page. " +
        BUNDLES,
      access: { point: atPath(), level: "write" },
      input: z.object({
        path: z
          .string()
          .describe(
            "Page path, for example /about. A page at /root is the home page, served at /; until one exists / " +
              "serves the generated contents, a list of every public page. / itself is not a page path.",
          ),
        content: z.string().describe("Markdown or a full HTML document"),
        format: FORMAT.optional().describe("Defaults to auto-detect"),
        title: z.string().optional().describe("Defaults to the first heading"),
        meta: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            "Facts about the page that are not its body, such as a date or a kind, as string values. Stored beside " +
              "the body rather than inside it, and returned by list_pages without reading any page. Keys start with a " +
              "letter; path and title are refused because the page already has them.",
          ),
        overwrite: z
          .boolean()
          .optional()
          .describe(
            "Replace an existing page at this path, meta included. Without draft that also publishes a page that " +
              "never was, in place of its draft.",
          ),
        draft: z
          .boolean()
          .optional()
          .describe(
            "Store the page without publishing it. With overwrite on a published page, only its working copy is " +
              "replaced and the live page stays up.",
          ),
      }),
      output: z.object({ ...PAGE, preview_url: PREVIEW_URL }),
    },
    async ({ path: raw, content, format, title, meta, overwrite, draft }, app) => {
      const path = requirePath(raw);
      if (content.length === 0) throw new EndpointError(400, "content is required");
      const existing = await getStoredPage(app, path);
      if (existing && overwrite !== true)
        throw new EndpointError(
          400,
          existing.published
            ? `A page already exists at ${path}. Pass overwrite: true to replace ${draft ? "its working copy, leaving it live" : "it"}.`
            : `A page already exists at ${path}, never published. Pass overwrite: true to replace it, or call ` +
              "publish_draft to make it live as it is.",
        );
      const fields = {
        path,
        contentType: detectFormat(content, format),
        title: title || deriveTitle(content, path),
        body: content,
        meta: meta === undefined ? {} : validateMeta(meta),
      };
      return described(app, draft ? await startDraft(app, fields) : await savePage(app, fields), draft === true);
    },
  ),

  update_page: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/update_page",
      maxBody: MAX_CONTENT,
      description:
        "Replace the content of an existing page, or change its title or meta without sending the body at all. " +
        "Pass draft true to write the working copy instead: readers keep seeing the live page, whoever may write it sees the " +
        "change at preview_url, and publish_draft makes it live. Revise a published page that way whenever a " +
        "half-finished change must not be seen. A page that has never been published has only a working copy, so " +
        "without draft true the update is refused rather than published. " +
        "If you are rewriting the page only to change items in a list, move that list into a data collection instead and let the page fetch it. " +
        BUNDLES,
      access: { point: atPath(), level: "write" },
      input: z.object({
        path: PATH,
        content: z.string().optional().describe("The new body. Leave it out to keep the body as it is."),
        title: z.string().optional().describe("Leave it out to keep the title"),
        meta: z
          .record(z.string(), z.string().nullable())
          .optional()
          .describe(
            "Keys to set, merged into what the page already has. A key set to null is removed; a key left out " +
              "is kept, so changing one fact costs one key.",
          ),
        draft: z
          .boolean()
          .optional()
          .describe(
            "Write the working copy, starting one from the live page if there is none, and leave the live page alone",
          ),
      }),
      output: z.object({ ...PAGE, preview_url: PREVIEW_URL }),
    },
    async ({ path: raw, content, title, meta, draft }, app) => {
      const path = requirePath(raw);
      const existing = await getStoredPage(app, path);
      if (!existing) throw new EndpointError(400, `${noPageAt(path)}. Use publish_page to create it.`);
      if (!existing.published && !draft) throw new EndpointError(400, neverPublished(path));
      if (content === undefined && title === undefined && meta === undefined)
        throw new EndpointError(400, "Pass content, title or meta: there is nothing to update");
      if (content === "") throw new EndpointError(400, "content must not be empty");

      const base = draft ? workingCopy(existing) : existing;
      const body = content ?? base.body;
      const fields = {
        contentType: content === undefined ? base.contentType : detectFormat(body, base.contentType),
        title: title || base.title,
        body,
        meta: meta === undefined ? base.meta : mergeMeta(base.meta, meta),
      };
      if (draft) return described(app, await saveDraft(app, path, fields), true);
      return described(app, await savePage(app, { path, ...fields }));
    },
  ),

  set_full_access: endpoint(
    {
      serve: ["api"],
      method: "POST",
      path: "/api/v1/set_full_access",
      description:
        "Let a page's scripts run as the site itself, or hold them back again. With full access a script in the page can " +
        "do whatever its reader can, the owner included, so it is for a page whose every writer the owner trusts. Only " +
        "the owner signed in to a browser may call this, as the admin does: an API token is refused, and it is no MCP tool.",
      access: { point: atPath(), level: "manage" },
      input: z.object({ path: PATH, full_access: z.boolean() }),
      output: z.object({ path: z.string(), full_access: FULL_ACCESS }),
    },
    async ({ path: raw, full_access: fullAccess }, app) => {
      // A token always carries a cap and a browser session never does.
      if (app.cap !== undefined)
        throw new EndpointError(403, "Only the owner, signed in to the site's admin, can change a page's full access.");
      const page = await setFullAccess(app, requirePath(raw), fullAccess);
      return { path: page.path, full_access: page.fullAccess };
    },
  ),

  list_stopped: endpoint(
    {
      serve: ["api"],
      method: "GET",
      path: "/api/v1/list_stopped",
      description:
        "Every page without full access that does something this stops, each with what, as stopped says for one page. " +
        "It reads every such page, so the admin asks for it after the list itself.",
      access: { point: site, level: "manage" },
      input: z.object({}),
      output: z.object({ pages: z.array(z.object({ path: z.string(), stopped: z.array(z.string()) })) }),
    },
    async (_input, app) => {
      const layout = stoppedInLayout(app);
      const [listed] = await Promise.all([allowed(app, await listPagesForWriter(app), (p) => p.path), layout]);
      const pages: { path: string; stopped: string[] }[] = [];
      for (const { path } of listed) {
        const page = await getStoredPage(app, path);
        const stopped = page ? await stoppedIn(app, page.published ? page : previewOf(page), layout) : [];
        if (stopped.length > 0) pages.push({ path, stopped });
      }
      return { pages };
    },
  ),

  publish_draft: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/publish_draft",
      description:
        "Make a page's working copy live: its body, title, format and meta replace what readers see, and the working " +
        "copy is cleared. A page that has never been published goes live for the first time. Look at preview_url first: with no build, the preview is the only place a broken template or " +
        "a bad fence is seen before a reader sees it. " +
        BUNDLES,
      access: { point: atPath(), level: "write" },
      input: z.object({ path: PATH }),
      output: z.object(PAGE),
    },
    async ({ path }, app) => {
      return described(app, await publishDraft(app, requirePath(path)));
    },
  ),

  discard_draft: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/discard_draft",
      description:
        "Throw away a page's working copy and keep the live page exactly as it is. A page that has never been " +
        "published is nothing but its working copy, so discarding it removes the page. Files that only such a page " +
        "hides are never left behind for anyone to read: the call is refused, naming them, until hidden_files says " +
        "to delete them or make them public. " +
        BUNDLES,
      access: { point: atPath(), level: "write" },
      input: z.object({ path: PATH, hidden_files: HIDDEN_FILES }),
      output: z.object({
        path: z.string(),
        discarded: z.boolean().describe("false when there was no working copy to throw away"),
        removed: z
          .literal(true)
          .optional()
          .describe("Present when the page had never been published, so nothing is left at the path"),
        files_deleted: z.array(z.string()).optional().describe("Files deleted with the page, as hidden_files asked"),
        files_made_public: z
          .array(z.string())
          .optional()
          .describe("Files anyone can read now that the page hiding them is gone, as hidden_files asked"),
      }),
    },
    async ({ path: raw, hidden_files: hiddenFiles }, app) => {
      const path = requirePath(raw);
      const page = await getStoredPage(app, path);
      if (!page) throw new EndpointError(400, noPageAt(path));
      if (page.published) return { path, discarded: await discardWorkingCopy(app, page) };
      const { resources, madePublic } = await runTransfer(app, { scope: "page", verb: "delete", from: path, hiddenFiles });
      const deleted = resources.filter((r) => r.kind === "asset").map((r) => r.from);
      return {
        path,
        discarded: true,
        removed: true as const,
        ...(deleted.length > 0 ? { files_deleted: deleted } : {}),
        ...(madePublic.length > 0 ? { files_made_public: madePublic } : {}),
      };
    },
  ),

  check_links: endpoint(
    {
      serve: ["api", "mcp"],
      method: "GET",
      path: "/api/v1/check_links",
      description:
        "Find links in page bodies that point at nothing on this site: a page under /p, an asset under /assets, a " +
        "collection under /data, or any other path the site does not answer. It reads what a page wrote out whole, " +
        "markdown links, href and src attributes starting with /, and quoted /data and /assets URLs, in live pages " +
        "only, stored templates included. A URL a template, a script or a fetch assembles from pieces is not seen, " +
        "so an empty result means none of the links it found are broken, not that the site has none; the reply says " +
        "how many it checked. Run it after any move or delete: nothing else checks links, and a broken one shows " +
        "nowhere until somebody clicks it. A link to a page that has never been published is broken for a reader, so " +
        "it is listed, marked never_published, and so is one to a file hidden with such a page. It reads every page, private ones included, so it is for whoever may " +
        "write the site.",
      access: { point: site, level: "write" },
      input: z.object({}),
      output: z.union([
        z
          .object({
            pages: z.number().describe("Pages read"),
            links: z.number().describe("0"),
            broken: z.array(z.unknown()).describe("Empty, and it means nothing was looked at"),
            warning: z.string().describe("Says so, so an empty broken list is not read as a clean bill of health"),
          })
          .describe("No links were found, so nothing was checked"),
        z
          .object({
            pages: z.number().describe("Pages read"),
            links: z.number().describe("Links checked"),
            broken: z.array(
              z.object({
                path: z.string().describe("The page holding the link"),
                line: z.number().describe("1 based"),
                link: z.string().describe("The link as written"),
                never_published: z
                  .literal(true)
                  .optional()
                  .describe(
                    "Present when the page it names exists as a draft, or the file it names is hidden with one: " +
                      "publishing that page mends the link",
                  ),
              }),
            ),
          })
          .describe("Links were found, so something was checked"),
      ]),
    },
    async (_input, app) => {
      const report = await checkLinks(app);
      if (report.links > 0) return report;
      return {
        ...report,
        warning:
          "No links written out whole were found in any page, so nothing was checked. Links a template or a script " +
          "assembles are not seen.",
      };
    },
  ),
};
