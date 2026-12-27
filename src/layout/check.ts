import { type Template, toValueSync } from "liquidjs";
import { templateInput, engine, renderStrict } from "../render/template";
import { normalizePath, ROOT_BUNDLE } from "../pages/path";
import type { PagesApp } from "../pages-app";
import { readableBy } from "../privacy";
import type { LayoutPart, LayoutView } from "../types";

export interface Problem {
  part: LayoutPart;
  path: string;
  // 1 based. Left out when the problem is not on one line.
  line?: number;
  message: string;
}

interface Drafted {
  part: LayoutPart;
  path: string;
}

// What liquidjs throws: a token says where, and the message repeats it at the end.
interface LiquidFailure extends Error {
  token?: { file?: string; getPosition(): [number, number] };
}

const WHERE = /(, file:\S+)?, line:\d+, col:\d+$/;

const problemFrom = (error: LiquidFailure, path: string): Problem => ({
  part: "template",
  path: error.token?.file ? normalizePath(error.token.file) : path,
  ...(error.token ? { line: error.token.getPosition()[0] } : {}),
  message: error.message.replace(WHERE, ""),
});

// The templates this one renders by name, wherever in it, with the line that does.
function* rendersIn(templates: Template[]): Generator<{ name: string; line: number }> {
  for (const template of templates) {
    const { file } = template as { file?: unknown };
    if (typeof file === "string") yield { name: normalizePath(file), line: template.token.getPosition()[0] };
    if (template.children) yield* rendersIn(toValueSync(template.children(false, true)) as Template[]);
  }
}

// Reads each drafted template and every one it leads to, once each: a template may render itself, to draw a
// tree, and liquidjs's own analysis follows that until memory runs out.
async function brokenTemplates(app: PagesApp, view: LayoutView, drafted: string[]): Promise<Problem[]> {
  const found: Problem[] = [];
  const liquid = engine(app, null, view);
  const seen = new Set(drafted);
  // A set takes additions while it is walked.
  for (const path of seen) {
    const page = await view.page(path);
    if (!page) continue;
    try {
      for (const { name, line } of rendersIn(liquid.parse(page.body, path))) {
        if (seen.has(name)) continue;
        if (await view.page(name)) seen.add(name);
        else found.push({ part: "template", path, line, message: `it renders ${name}, and no template is stored or drafted there` });
      }
    } catch (error) {
      found.push(problemFrom(error as LiquidFailure, path));
    }
  }
  return found;
}

// Everything that would break a reader's page and can be known before one asks for it: a drafted template
// that does not parse, or renders one that is missing or does not; a header or footer naming nothing; and a
// header or footer that fails on the home page. A page the caller may not read counts as missing, so no problem
// says that it exists or quotes it.
export async function layoutProblems(app: PagesApp, draft: LayoutView, pieces: Drafted[]): Promise<Problem[]> {
  const view = { ...draft, page: readableBy(app, draft.page) };
  const drafted = pieces.flatMap((piece) => (piece.part === "template" ? [piece.path] : []));
  const found = await brokenTemplates(app, view, drafted);

  const named = (["header", "footer"] as const).filter((part) => view.site[part] !== "");
  for (const part of named)
    if (pieces.some((piece) => piece.part === part) && !(await view.page(view.site[part])))
      found.push({ part, path: "", message: `it names ${view.site[part]}, and no template is stored or drafted there` });

  if (found.length === 0 && pieces.some(({ part }) => part === "template" || part === "header" || part === "footer")) {
    const { title, description } = view.site;
    const context = { app, input: templateInput(await view.page(ROOT_BUNDLE)), site: { title, description }, view };
    for (const part of named) {
      const template = await view.page(view.site[part]);
      if (!template) continue;
      try {
        await renderStrict(template.body, context, template.path);
      } catch (error) {
        found.push(problemFrom(error as LiquidFailure, template.path));
      }
    }
  }
  return found;
}
