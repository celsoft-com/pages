import { type Context, Drop, type Emitter, Liquid, type Tag } from "liquidjs";
import { getCollection, normalizeCollectionPath } from "../data/service";
import { listable } from "../pages/contents";
import { normalizePath, pageHref } from "../pages/path";
import { buildStamp, describeBuild } from "../build";
import { countWords, getPage, listPages } from "../pages/service";
import type { PagesApp } from "../pages-app";
import { visibleFrom } from "../privacy";
import type { LayoutView, Page, PageSummary } from "../types";
import { FENCE } from "./markdown";
import type { LayoutScripts } from "./policy";
import { escapeHtml } from "./theme";

// The page a template renders for, or null for chrome rendered around something that is not one.
export interface TemplateScope {
  page: Page | null;
  // The private path the request was admitted on, whose pages a template may list too; null for the site.
  scope: string | null;
}

// minutes is a reading time at a steady 230 words a minute, at least one; a page that wants another
// figure sets its own in meta and prints that instead.
function pageValue(page: Page | PageSummary) {
  const words = "words" in page ? page.words : countWords(page.body);
  return {
    path: page.path,
    url: pageHref(page.path),
    title: page.title,
    format: page.contentType,
    updated: new Date(page.updatedAt).toISOString(),
    words,
    minutes: Math.max(1, Math.ceil(words / 230)),
    meta: page.meta,
  };
}

// The deploy serving this render, from what the platform tells the Worker.
function buildValue(app: PagesApp) {
  const stamp = buildStamp(app.env);
  return {
    description: describeBuild(stamp),
    commit: stamp.commit,
    branch: stamp.branch,
    built: stamp.builtAt,
    target: stamp.target,
  };
}

// Read on first use and once per render, so a template that never touches site.pages costs no list.
class SiteDrop extends Drop {
  private cached: Promise<ReturnType<typeof pageValue>[]> | null = null;

  constructor(
    private readonly app: PagesApp,
    private readonly scope: string | null,
    readonly title: string,
    readonly description: string,
  ) {
    super();
  }

  get pages() {
    this.cached ??= listPages(this.app)
      .then((all) => visibleFrom(this.app, this.scope, listable(all), (page) => page.path))
      .then((pages) => pages.map(pageValue));
    return this.cached;
  }
}

// collections["/trip/items"] is the served contract, the item array in collection order, read only
// when a template names it. A collection this response may not see answers as one that is missing.
class CollectionsDrop extends Drop {
  private readonly cache = new Map<string, Promise<unknown[] | undefined>>();

  constructor(
    private readonly app: PagesApp,
    private readonly scope: string | null,
  ) {
    super();
  }

  liquidMethodMissing(key: string | number) {
    const path = normalizeCollectionPath(String(key));
    if (!this.cache.has(path))
      this.cache.set(
        path,
        visibleFrom(this.app, this.scope, [path], (p) => p).then(async ([open]) =>
          open === undefined ? undefined : (await getCollection(this.app, path))?.items,
        ),
      );
    return this.cache.get(path);
  }
}

const MAX_DEPTH = 100;

declare class RenderingTag extends Tag {
  render(ctx: Context, emitter: Emitter): Generator<unknown, unknown, unknown>;
}

// A drafted template that renders itself without end fills memory well before the render limit's time is up,
// so a draft's render also stops at a depth, and says so. One engine renders one template at a time, in order,
// so a count of the tags entered and not yet left is how deep it is.
function limitDepth(liquid: Liquid): void {
  let depth = 0;
  for (const name of ["render", "include", "layout"]) {
    // Typed as the abstract tag, though each of these renders.
    const Base = liquid.tags[name] as unknown as typeof RenderingTag;
    liquid.registerTag(
      name,
      class extends Base {
        *render(ctx: Context, emitter: Emitter): Generator<unknown, unknown, unknown> {
          if (depth >= MAX_DEPTH) throw new Error(`templates render one another more than ${MAX_DEPTH} deep`);
          depth += 1;
          try {
            return yield* super.render(ctx, emitter);
          } finally {
            depth -= 1;
          }
        }
      },
    );
  }
}

// Every limit is generous for a page and finite for a loop nobody meant to write: a template runs on
// the request path, and one that never finishes takes the site down with it. The render limit counts
// waiting too, so each template is read from storage and parsed once per render: Liquid checks a file
// exists before reading it, and a row rendered in a loop would otherwise be read again on every pass.
// A template this response may not show reads as one that is missing, as a collection does.
export function engine(app: PagesApp, scope: string | null, view?: LayoutView, scripts?: LayoutScripts): Liquid {
  const read = new Map<string, Promise<Page | null>>();
  const named = (file: string): Promise<Page | null> => {
    const path = normalizePath(file);
    if (!read.has(path))
      read.set(
        path,
        Promise.all([visibleFrom(app, scope, [path], (p) => p), view ? view.page(path) : getPage(app, path)]).then(
          ([open, page]) => (open.length > 0 ? page : null),
        ),
      );
    return read.get(path)!;
  };
  const liquid = new Liquid({
    cache: true,
    fs: {
      exists: async (file) => (await named(file)) !== null,
      existsSync: () => false,
      readFile: async (file) => marked((await named(file))?.body ?? "", scripts),
      readFileSync: () => "",
      resolve: (_dir, file) => file,
      contains: async () => true,
      containsSync: () => true,
    },
    root: ["/"],
    extname: "",
    relativeReference: false,
    outputEscape: "escape",
    strictFilters: true,
    ownPropertyOnly: true,
    parseLimit: 1e6,
    renderLimit: 2000,
    memoryLimit: 5e7,
  });
  if (view) limitDepth(liquid);
  liquid.registerFilter("page_url", (value: unknown) => pageHref(String(value ?? "")));
  return liquid;
}

export interface TemplateContext {
  app: PagesApp;
  input: TemplateScope;
  site: { title: string; description: string };
  // The layout draft, when this render is a preview of it, whose templates stand in for the live ones.
  view?: LayoutView;
  // Lets the scripts these templates write run. Only for the header and footer, never for a page's own fences.
  scripts?: LayoutScripts;
}

const marked = (source: string, scripts?: LayoutScripts) => scripts?.mark(source) ?? source;

// Throws where renderTemplate shows the error. A file is named in what is thrown.
export async function renderStrict(source: string, context: TemplateContext, file?: string): Promise<string> {
  const liquid = engine(context.app, context.input.scope, context.view, context.scripts);
  return liquid.render(liquid.parse(marked(source, context.scripts), file), {
    page: context.input.page ? pageValue(context.input.page) : null,
    site: new SiteDrop(context.app, context.input.scope, context.site.title, context.site.description),
    collections: new CollectionsDrop(context.app, context.input.scope),
    build: buildValue(context.app),
  });
}

// A template that fails renders its error where its output would have gone, so one bad fence costs
// its own block and not the page around it, and whoever looks at the page sees why.
export async function renderTemplate(source: string, context: TemplateContext, file?: string): Promise<string> {
  try {
    return await renderStrict(source, context, file);
  } catch (error) {
    return `<pre class="pages-error">Template error: ${escapeHtml((error as Error).message)}</pre>`;
  }
}

// A fence renders to HTML before markdown runs, and markdown must not see that HTML: a rendered list
// indented or broken across lines would be read as a code block or a paragraph. Each fence becomes a
// comment marked leaves alone, and the output is put back once marked is done.
export async function expandFences(
  markdown: string,
  context: TemplateContext,
  render: (source: string) => string,
): Promise<string> {
  const outputs: string[] = [];
  const held = markdown.replace(FENCE, (_whole, source: string) => {
    outputs.push(source);
    return `<!--pages-fence-${outputs.length - 1}-->`;
  });
  const rendered = await Promise.all(outputs.map((source) => renderTemplate(source, context)));
  return render(held).replace(/<!--pages-fence-(\d+)-->/g, (_whole, index: string) => rendered[Number(index)]);
}

export function templateInput(page: Page | null, scope: string | null = null): TemplateScope {
  return { page, scope };
}
