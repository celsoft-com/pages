import { call } from "../.platform/client";
import { render } from "./main.js";
import { area, attempt, button, el, field, flash, form, input, link, muted, panel, pill, submit, text, when } from "./ui.js";

export async function settingsView() {
  const site = await call("get_site", {});
  const theme = el(
    "select",
    { name: "theme", id: "theme" },
    ...[
      ["default", "The built-in theme"],
      ["none", "None: my head, header and footer are the whole page"],
    ].map(([value, label]) => el("option", { value, textContent: label, selected: site.theme === value })),
  );
  return el(
    "div",
    {},
    text("h1", "Settings"),
    panel(
      form(
        [
          field("Site title", input("title", { value: site.title })),
          field("Description", input("description", { value: site.description })),
          field("Head: HTML placed in every themed page's head, such as a stylesheet link", area("head", site.head)),
          field("Header: the path of a template page, or empty for the built-in header", input("header", { value: site.header, placeholder: "/root/chrome/header" })),
          field("Footer: the path of a template page, or empty for the built-in footer", input("footer", { value: site.footer, placeholder: "/root/chrome/footer" })),
          field("Theme", theme),
        ],
        submit("Save", "", { className: "primary" }),
        async (values) => {
          await call("set_site_info", values);
          flash("Saved. It is live on every themed page now.");
          await render();
        },
      ),
    ),
    muted("The chrome is live on every markdown page the moment it is saved, so a broken tag breaks all of them. HTML pages are never wrapped."),
  );
}

// Whoever saved the instructions, as the owner reads it: a session that read attacker text could
// have written them, so the owner is told who, and through what, until they have read them.
function author(by) {
  if (!by) return "an unrecorded author";
  const who = by.owner ? `you (${by.name})` : by.name;
  return by.token ? `${who} with an API token capped at ${by.token}` : `${who}, signed in or through Claude`;
}

// Shown on every screen while the instructions changed since the owner last read them, because
// every Claude session follows them and nobody else will notice a rule slipped in.
export function unreviewedBanner(instructions, here) {
  if (instructions.reviewed) return null;
  return panel(
    el("p", {}, pill("Unreviewed", true), ` The instructions every Claude session follows changed ${when(instructions.updated_at)}, saved by ${author(instructions.updated_by)}. `,
      here ? "Read them below; mark them reviewed once they say only what you want." : link("Review them", "#/instructions"),
    ),
    here ? button("They are mine: mark reviewed", attempt(async () => {
      await call("review_instructions", { rev: instructions.rev });
      flash("Reviewed.");
      await render();
    }), { className: "primary" }) : null,
  );
}

// The owner's rules for how the site is written, which every Claude session reads first. The rev
// makes a save refused, not lost, when Claude changed them since this screen was opened. A save
// here is the owner's own text, so it is reviewed as it is saved.
export async function instructionsView() {
  const current = await call("get_instructions", {});
  return el(
    "div",
    {},
    text("h1", "Instructions"),
    unreviewedBanner(current, true),
    muted(`Every session reads these before it writes anything. Keep them short: ${current.text.length} of ${current.limit} characters.`),
    panel(
      form(
        [field("Instructions", area("text", current.text, { className: "body" }))],
        submit("Save", "", { className: "primary" }),
        async ({ text: value }) => {
          const saved = await call("set_instructions", { text: value, ...(current.rev > 0 ? { if_rev: current.rev } : {}) });
          if (!saved.reviewed) await call("review_instructions", { rev: saved.rev });
          flash("Saved.");
          await render();
        },
      ),
    ),
  );
}
