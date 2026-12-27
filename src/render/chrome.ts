import { EndpointError } from "@celsoft/platform";
import { normalizePath } from "../pages/path";
import type { PagesApp } from "../pages-app";
import { getPage } from "../pages/service";
import { readableBy } from "../privacy";
import { getSettings } from "../settings";
import type { LayoutView, SiteSettings } from "../types";
import type { LayoutScripts } from "./policy";
import { renderTemplate, type TemplateContext } from "./template";

// The settings and the two stored templates they name, rendered for the page they will wrap. A
// named page that has gone renders as the built-in piece rather than failing every page on the site.
// One on a private path still wraps every page, since naming it in the settings is choosing to show it;
// what it renders by name follows the page it wraps.
export interface Chrome {
  site: SiteSettings;
  header: string;
  footer: string;
}

async function template(app: PagesApp, path: string, context: TemplateContext): Promise<string> {
  if (!path) return "";
  if (!context.view) {
    const stored = await getPage(app, path);
    return stored ? renderTemplate(stored.body, context) : "";
  }
  // A preview names the template an error is in; a reader's page never names one.
  const drafted = await context.view.page(path);
  return drafted ? renderTemplate(drafted.body, context, path) : "";
}

// The head, header and footer alone have their scripts let through: the context answered is for the page's own fences.
export async function loadChrome(
  app: PagesApp,
  input: TemplateContext["input"],
  view?: LayoutView,
  scripts?: LayoutScripts,
): Promise<{ chrome: Chrome; context: TemplateContext }> {
  const settings = view?.site ?? (await getSettings(app));
  const site = scripts ? { ...settings, head: scripts.mark(settings.head) } : settings;
  const context = { app, input, site: { title: site.title, description: site.description }, view };
  const [header, footer] = await Promise.all([
    template(app, site.header, { ...context, scripts }),
    template(app, site.footer, { ...context, scripts }),
  ]);
  return { chrome: { site, header, footer }, context };
}

// A name that points at nothing would silently render the built-in piece on every page, so a path
// is only accepted once a template is stored there. Naming one shows it to everyone, so one the caller may not
// read is refused, in the same words.
export async function templatePath(app: PagesApp, field: "header" | "footer", raw: string): Promise<string> {
  if (raw.trim() === "") return "";
  const path = normalizePath(raw);
  if (!(await readableBy(app, (p) => getPage(app, p))(path)))
    throw new EndpointError(
      400,
      `No page is stored at ${path} to use as the ${field}. Publish the template there first, as an html page.`,
    );
  return path;
}
