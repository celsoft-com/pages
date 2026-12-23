import { templateInput, engine, renderStrict } from "../render/template";
import { normalizePath, ROOT_BUNDLE } from "../pages/path";
import type { PagesApp } from "../pages-app";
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
  content: string | null;
}

// What liquidjs throws: a token says where, and the message repeats it at the end.
interface LiquidFailure extends Error {
  token?: { file?: string; getPosition(): [number, number] };
}

const WHERE = /(, file:\S+)?, line:\d+, col:\d+$/;
const MISSING = /Failed to lookup "([^"]+)"/;

function problemFrom(error: LiquidFailure, template: { path: string; content: string }): Problem {
  const missing = MISSING.exec(error.message)?.[1];
  if (missing !== undefined) {
    const line = template.content.split("\n").findIndex((text) => text.includes(missing)) + 1;
    return {
      part: "template",
      path: template.path,
      ...(line > 0 ? { line } : {}),
      message: `it renders ${missing}, and no template is stored or drafted there`,
    };
  }
  return {
    part: "template",
    path: error.token?.file ? normalizePath(error.token.file) : template.path,
    ...(error.token ? { line: error.token.getPosition()[0] } : {}),
    message: error.message.replace(WHERE, ""),
  };
}

// Everything that would break a reader's page and can be known before one asks for it: a drafted template
// that does not parse, or renders one that is missing or does not; a header or footer naming nothing; and a
// header or footer that fails on the home page.
export async function layoutProblems(app: PagesApp, view: LayoutView, pieces: Drafted[]): Promise<Problem[]> {
  const found: Problem[] = [];
  const templates = pieces.filter((piece) => piece.part === "template");
  for (const { path, content } of templates) {
    const liquid = engine(app, view);
    try {
      await liquid.analyze(liquid.parse(content ?? "", path), { partials: true });
    } catch (error) {
      found.push(problemFrom(error as LiquidFailure, { path, content: content ?? "" }));
    }
  }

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
        found.push(problemFrom(error as LiquidFailure, { path: template.path, content: template.body }));
      }
    }
  }
  return found.filter(
    (one, i) => found.findIndex((other) => JSON.stringify(other) === JSON.stringify(one)) === i,
  );
}
