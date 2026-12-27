import { endpoint, EndpointError, upload } from "@celsoft/platform";
import { z } from "zod";
import { isDocument } from "../assets/headers";
import { assetText, assetUrlFor, findAsset, listAssets, MAX_FILE, MAX_TEXT, putAssets } from "../assets/service";
import { stoppedInText } from "../pages/scripts";
import { hiddenFiles, withoutHidden } from "../hidden";
import { normalizeAssetPath } from "../pages/path";
import { sliceText } from "../pages/service";
import { type PagesApp, pointsFor, SITE_POINT } from "../pages-app";
import { allowed } from "../privacy";
import type { Asset } from "../types";
import { atPath, BUNDLES, CONTENT_IS_DATA, FILE_PREVIEW_URL, previewAssetUrl, site } from "./shared";

const previewOfHidden = (app: PagesApp, asset: Asset, hidden: ReadonlyMap<string, string>) =>
  asset.path && hidden.has(asset.path) ? { preview_url: previewAssetUrl(app, asset.path) } : {};

const STORED = z.object({
  url: z.string().describe("Fetch this over HTTP to read the bytes back. get_asset returns only text."),
  preview_url: FILE_PREVIEW_URL,
  path: z.string().nullable().describe("Null when it was stored under a hash of its bytes instead"),
  filename: z.string(),
  content_type: z.string(),
  bytes: z.number(),
  stopped: z
    .array(z.string())
    .optional()
    .describe(
      "Present when an HTML, SVG or XML file does something that is stopped where it is opened or framed, each in " +
        "words. Tell the owner, and publish it with publish_page instead if it needs that.",
    ),
});

const endingOf = (name: string) => /\.[^./]+$/.exec(name.toLowerCase())?.[0] ?? "";

// Files sent ahead are only ids in the call, so a list out of order would put one file's bytes at another's
// path with nothing to show for it. Their endings catch the worst of that.
function pairUp(files: File[], paths: string[] | undefined): { file: File; path: string }[] {
  if (paths?.length !== files.length)
    throw new EndpointError(400, `paths must name where each file goes: ${files.length} sent, ${paths?.length ?? 0} named.`);
  return files.map((file, i) => {
    const path = normalizeAssetPath(paths[i]);
    if (endingOf(file.name) !== endingOf(path))
      throw new EndpointError(
        400,
        `${file.name} cannot go to ${path}: they end differently. Check that paths are in the order of files; nothing was stored.`,
      );
    return { file, path: paths[i] };
  });
}

export const assetEndpoints = {
  list_assets: endpoint(
    {
      serve: ["api", "mcp"],
      method: "GET",
      path: "/api/v1/list_assets",
      description:
        "List the uploaded images and files you may read, with their URLs and, where they have one, their path. An asset " +
        "uploaded before paths existed is named by a hash of its bytes instead and sits in no bundle. " +
        "get_asset returns the contents of a text file such as CSS or JS. An image or any other file is read by " +
        "fetching its url over HTTP and saving it where you are working. A file under a page never published is " +
        "listed only to whoever may write it, and read at preview_url until that page is published. " +
        BUNDLES,
      access: { point: site, level: "read" },
      input: z.object({}),
      output: z.object({
        assets: z.array(
          z.object({
            filename: z.string(),
            path: z
              .string()
              .optional()
              .describe("Absent for an asset stored under a content hash, which sits in no bundle"),
            url: z.string().describe("Fetch this over HTTP to read the file"),
            preview_url: FILE_PREVIEW_URL,
            bytes: z.number(),
          }),
        ),
      }),
    },
    async (_input, app) => {
      const all = await listAssets(app);
      const hidden = await hiddenFiles(app, all);
      // Each is checked at the path its URL names, as /assets checks it.
      const readable = await allowed(app, all, (asset) => asset.path ?? `/${asset.key}`);
      const listed = await withoutHidden(app, readable, (asset) => asset.path, hidden);
      return {
        assets: listed.map((asset) => ({
          filename: asset.filename,
          ...(asset.path ? { path: asset.path } : {}),
          url: `${app.env.APP_URL}${assetUrlFor(asset)}`,
          ...previewOfHidden(app, asset, hidden),
          bytes: asset.size,
        })),
      };
    },
  ),

  get_asset: endpoint(
    {
      serve: ["api", "mcp"],
      method: "GET",
      path: "/api/v1/get_asset",
      description:
        "Return the contents of one stored text file, such as CSS, JS, SVG, JSON or plain text, up to 256 KB. Pass " +
        "find, or offset and limit, for numbered lines rather than the whole of a long one. An image, a PDF or any " +
        "other binary file is refused: fetch its url over HTTP. To change a stylesheet or a script without readers " +
        `seeing it first, use save_layout_draft or edit_layout_draft. ${CONTENT_IS_DATA} ${BUNDLES}`,
      access: { point: atPath(normalizeAssetPath), level: "read" },
      input: z.object({
        path: z.string().describe("The file's path, for example /root/site.css, as list_assets gives it"),
        find: z.string().optional().describe("Return only lines containing this text, ignoring case"),
        offset: z.number().optional().describe("First line to return, 1 based. Ignored when find is given."),
        limit: z.number().optional().describe("Maximum lines to return. Defaults to 200, which is also the cap."),
      }),
      output: z.object({
        path: z.string().nullable().describe("Null for a file stored under a hash of its bytes"),
        url: z.string(),
        preview_url: FILE_PREVIEW_URL,
        content_type: z.string(),
        bytes: z.number(),
        content: z.string().optional().describe("The whole file, when nothing narrowed the read"),
        total: z.number().optional().describe("Lines in the whole file, on a narrowed read"),
        more: z.number().optional().describe("Matching lines beyond the ones returned"),
        lines: z.array(z.object({ line: z.number().describe("1 based"), text: z.string() })).optional(),
      }),
    },
    async ({ path: raw, find, offset, limit }, app) => {
      if (raw.trim() === "") throw new EndpointError(400, "path is required");
      const path = normalizeAssetPath(raw);
      const asset = await findAsset(app, path.slice(1));
      const hidden = await hiddenFiles(app, asset ? [asset] : []);
      const [found] = await withoutHidden(app, asset ? [asset] : [], (file) => file.path, hidden);
      if (!asset || !found) throw new EndpointError(400, `No asset exists at ${path}`);
      const content = await assetText(app, asset);
      const narrowed = find !== undefined || offset !== undefined || limit !== undefined;
      return {
        path: asset.path ?? null,
        url: `${app.env.APP_URL}${assetUrlFor(asset)}`,
        ...previewOfHidden(app, asset, hidden),
        content_type: asset.contentType,
        bytes: asset.size,
        ...(narrowed ? sliceText(content, { find, offset, limit }) : { content }),
      };
    },
  ),

  upload_asset: endpoint(
    {
      serve: ["api", "mcp"],
      method: "POST",
      path: "/api/v1/upload_asset",
      description:
        "Store images, video, audio or any other files, up to 100 MB each, and return their URLs for use on any page. " +
        "One file goes as file, with its path. Several go as files, with paths naming where each goes in the same " +
        "order: they go live together, or none does if any is refused, so publish files that depend on each other, " +
        "such as audio and the JSON naming it, in one call. " +
        "HOW TO SEND A FILE: write only a small one, up to about 10 KB, as base64. For anything larger, or many files, " +
        "call create_upload with each file's name, type, size and SHA-256, send each to its URL from your shell " +
        "with curl -T, and pass { upload } here with the id it gave. With no shell, or when the shell cannot reach this site, " +
        "call create_drop_link and give the user the link: they add the files in their browser and you publish them. " +
        "THE USER: they need not know any of this, so never mention upload ids, URLs to send to, hashes or commands. " +
        "Once the files are live, give them the link of the page that shows them. When one is refused, say why in plain " +
        "words and what would fix it, such as: that video is 140 MB and the most this site takes is 100 MB, so it " +
        "needs a smaller export. Never shrink or crop a file unasked. " +
        "WHERE FILES GO: a path files it into a bundle. " +
        "A file sent without one is stored under a hash of its bytes, which keeps working forever but sits in no " +
        "bundle and under no private path, so anyone can read it: give a file for a private page a path inside that " +
        "page's. A file under a page never published is hidden with it until it is published, except in /root, which " +
        "holds the whole site's files. An image uploaded to /root/favicon.ico, .svg, .png, .webp or .jpg becomes the " +
        "site icon, served at /favicon.ico. " +
        "OPENED ON ITS OWN: every file opens in the browser if it can show it, in a frame too. A new HTML, SVG or XML " +
        "file is cut off from the site when it is opened or framed: it has no sign-in, cookies or storage, and it and the " +
        "page reach each other only with postMessage. An img tag shows an SVG as ever. stopped in the reply names what " +
        "a file does that this stops; publish that one with publish_page instead, where the owner can allow it. A new " +
        "version of a file from before files were cut off works as that one did. " +
        BUNDLES,
      // One point is checked here, and every path in the handler, before anything is stored.
      access: {
        point: ({ path, paths }: { path?: string; paths?: string[] }) => {
          const first = path ?? paths?.[0];
          return first === undefined ? [SITE_POINT] : pointsFor(normalizeAssetPath(first));
        },
        level: "write",
      },
      input: z.object({
        file: upload({ maxBytes: MAX_FILE }).optional().describe("One file; its name and type are kept"),
        path: z
          .string()
          .optional()
          .describe(
            "Where to file it, for example /gallery/images/photo.jpg. It is served at /assets plus that path, " +
              "and sits in the bundle that path names.",
          ),
        files: z
          .array(upload({ maxBytes: MAX_FILE }))
          .min(1)
          .max(200)
          .optional()
          .describe("Several files that go live together, instead of file"),
        paths: z
          .array(z.string())
          .max(200)
          .optional()
          .describe(
            "With files: the path of each, in the same order, for example /trip/media/arrival.mp4. Each must end as " +
              "its file's own name does, in .mp4 here, so a list out of order is refused.",
          ),
      }),
      output: z.union([STORED, z.object({ files: z.array(STORED).describe("Each file, in the order sent") })]),
    },
    async ({ file, path, files, paths }, app) => {
      if ((file === undefined) === (files === undefined))
        throw new EndpointError(400, "Send one file as file, or several as files.");
      const sent = file ? [{ file, path }] : pairUp(files!, paths);
      const placed = sent.flatMap((one) => (one.path === undefined ? [] : [normalizeAssetPath(one.path)]));
      const writable = new Set(await allowed(app, placed, (to) => to, "write"));
      const refused = placed.find((to) => !writable.has(to));
      if (refused) throw new EndpointError(404, `You cannot put a file at ${refused}, so nothing was stored.`);
      const stored = await putAssets(
        app,
        sent.map((one) => ({
          filename: one.file.name,
          contentType: one.file.type || "application/octet-stream",
          body: one.file,
          path: one.path,
        })),
      );
      const hidden = await hiddenFiles(app, stored);
      const stopped = await Promise.all(
        stored.map(async (asset, i) => {
          if (!asset.isolated || !isDocument(asset.contentType) || asset.size > MAX_TEXT) return {};
          const found = stoppedInText(await sent[i].file.text());
          return found.length > 0 ? { stopped: found } : {};
        }),
      );
      const results = stored.map((asset, i) => ({
        url: `${app.env.APP_URL}${assetUrlFor(asset)}`,
        ...previewOfHidden(app, asset, hidden),
        path: asset.path ?? null,
        filename: asset.filename,
        content_type: asset.contentType,
        bytes: asset.size,
        ...stopped[i],
      }));
      return file ? results[0] : { files: results };
    },
  ),
};
