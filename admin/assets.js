import { call } from "../.platform/client";
import { sendAhead } from "../drop-page/send.js";
import { render } from "./main.js";
import { confirmInPlace, el, field, flash, form, input, link, muted, panel, pill, submit, text } from "./ui.js";

const size = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

// The most that goes up in the call itself. The Worker holds such a body whole, so a larger file is sent ahead.
const IN_THE_CALL = 10 * 1024 * 1024;

// Files go up through upload_asset and come back over plain HTTP at their url.
export async function assetsView() {
  const { assets } = await call("list_assets", {});
  const rows = assets.length
    ? assets.map((a) =>
        el(
          "tr",
          {},
          el(
            "td",
            {},
            link(a.path ?? a.filename, a.preview_url ?? a.url, { target: "_blank" }),
            a.preview_url ? [" ", pill("never published", true)] : null,
            text("div", a.path ? a.filename : "stored by hash, with no path", { className: "small muted" }),
          ),
          el("td", { className: "small muted" }, size(a.bytes)),
          el(
            "td",
            { className: "actions" },
            // A file stored by hash has no path, so it is named by its key, the last part of its url.
            confirmInPlace("Delete", `Delete ${a.path ?? a.filename} for good`, async () => {
              await call("delete_asset", { path: a.path ?? `/${a.url.split("/assets/")[1]}` });
              flash(`Deleted ${a.path ?? a.filename}.`);
              await render();
            }),
          ),
        ),
      )
    : [el("tr", {}, el("td", { colSpan: 3, className: "muted" }, "No files yet."))];

  const upload = form(
    [
      field("File", input("file", { type: "file", required: true })),
      field("Path, which files it under that folder, for example /gallery/photo.jpg", input("path", { placeholder: "/gallery/photo.jpg" })),
    ],
    submit("Upload", "", { className: "primary" }),
    async ({ file, path }) => {
      const sent = file.size > IN_THE_CALL ? { upload: (await sendAhead(file)).upload } : file;
      const stored = await call("upload_asset", { file: sent, ...(path.trim() ? { path: path.trim() } : {}) });
      flash(`Uploaded to ${stored.url}.`);
      await render();
    },
  );

  return el(
    "div",
    {},
    text("h1", "Assets"),
    panel(upload),
    muted("A file in the /root folder named favicon.ico, .svg, .png, .webp or .jpg is the site icon."),
    panel(el("table", {}, el("thead", {}, el("tr", {}, ...["File", "Size", ""].map((h) => text("th", h)))), el("tbody", {}, ...rows))),
  );
}
