import { endpoint, EndpointError, upload } from "@celsoft/platform";
import { z } from "zod";
import { assetText, assetUrlFor, findAsset, listAssets, putAsset } from "../assets/service";
import { normalizeAssetPath } from "../pages/path";
import { sliceText } from "../pages/service";
import { pointsFor, SITE_POINT } from "../pages-app";
import { allowed } from "../privacy";
import { atPath, BUNDLES, CONTENT_IS_DATA, site } from "./shared";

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
        "fetching its url over HTTP and saving it where you are working. " +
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
            bytes: z.number(),
          }),
        ),
      }),
    },
    async (_input, app) => ({
      // Each is checked at the path its URL names, as /assets checks it.
      assets: (await allowed(app, await listAssets(app), (asset) => asset.path ?? `/${asset.key}`)).map((asset) => ({
        filename: asset.filename,
        ...(asset.path ? { path: asset.path } : {}),
        url: `${app.env.APP_URL}${assetUrlFor(asset)}`,
        bytes: asset.size,
      })),
    }),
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
      if (!asset) throw new EndpointError(400, `No asset exists at ${path}`);
      const content = await assetText(app, asset);
      const narrowed = find !== undefined || offset !== undefined || limit !== undefined;
      return {
        path: asset.path ?? null,
        url: `${app.env.APP_URL}${assetUrlFor(asset)}`,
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
        "Store an image or file and return its URL for use on any page. Pass path to file it into a bundle; " +
        "without one it is stored under a hash of its bytes, which keeps working forever but sits in no bundle and " +
        "under no private path, so anyone can read it: give a file for a private page a path inside that page's. " +
        "An image uploaded to /root/favicon.ico, .svg, .png, .webp or .jpg becomes the site icon, served at " +
        "/favicon.ico. Over the API the file goes as multipart form data; an AI client sends it as base64. " +
        "The size ceiling is the host's, so there is no larger door and no way to send a file in pieces: " +
        "something bigger has to be made smaller first. " +
        BUNDLES,
      access: {
        point: ({ path }: { path?: string }) => (path === undefined ? [SITE_POINT] : pointsFor(normalizeAssetPath(path))),
        level: "write",
      },
      input: z.object({
        file: upload().describe("The file; its name and type are kept"),
        path: z
          .string()
          .optional()
          .describe(
            "Where to file it, for example /gallery/images/photo.jpg. It is served at /assets plus that path, " +
              "and sits in the bundle that path names.",
          ),
      }),
      output: z.object({
        url: z.string().describe("Fetch this over HTTP to read the bytes back. get_asset returns only text."),
        path: z.string().nullable().describe("Null when it was stored under a hash of its bytes instead"),
        filename: z.string(),
        content_type: z.string(),
        bytes: z.number(),
      }),
    },
    async ({ file, path }, app) => {
      const asset = await putAsset(app, {
        filename: file.name,
        contentType: file.type || "application/octet-stream",
        bytes: await file.arrayBuffer(),
        path,
      });
      return {
        url: `${app.env.APP_URL}${assetUrlFor(asset)}`,
        path: asset.path ?? null,
        filename: asset.filename,
        content_type: asset.contentType,
        bytes: asset.size,
      };
    },
  ),
};
