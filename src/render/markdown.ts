import { marked } from "marked";
import { highlight } from "./highlight";

marked.setOptions({ gfm: true, breaks: false });
marked.use({ renderer: { code: ({ text, lang }) => highlight(text, lang) } });

export function renderMarkdown(source: string): string {
  return marked.parse(source, { async: false }) as string;
}

// A template to run where the page is, before the Markdown around it.
export const FENCE = /^```pages[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm;

const SCRIPT = /<script[\s>/]|<[^>]+\son[a-z]+\s*=|=\s*["']?\s*javascript:/i;
const FORM = /<form[\s>/]|\sformaction\s*=/i;

export const formIn = (html: string): boolean => FORM.test(html);

// Whether a page's own text runs a script or sends a form. One shown in a code block is only text.
export function activeIn(markdown: string): { script: boolean; form: boolean } {
  if (!/<script|\son[a-z]+\s*=|javascript:|<form|formaction/i.test(markdown)) return { script: false, form: false };
  const parts = [...[...markdown.matchAll(FENCE)].map(([, source]) => source), renderMarkdown(markdown.replace(FENCE, ""))];
  return { script: parts.some((part) => SCRIPT.test(part)), form: parts.some(formIn) };
}
