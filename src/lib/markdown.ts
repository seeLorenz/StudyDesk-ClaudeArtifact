import { Marked } from "marked";
import markedKatex from "marked-katex-extension";
import katex from "katex";
import DOMPurify from "dompurify";
import { WISH_URL } from "../agents/capabilities";
import { applyMathFixes } from "./mathFix";
import "katex/dist/katex.min.css";

const md = new Marked({ gfm: true, breaks: false });
// nonStandard lets $x$ work without spaces around it (supported at runtime, missing from the types).
// A formula that still fails shows its source in the normal text colour, not alarm red.
const katexOpts = { throwOnError: false, output: "htmlAndMathml", errorColor: "inherit" } as const;
md.use(markedKatex({ ...katexOpts, nonStandard: true } as Parameters<typeof markedKatex>[0]));
// The extension reads $$ math over several lines only with $$ alone on its own lines. Written any
// other way (e.g. "$$\begin{aligned} a \\ b \end{aligned}$$" in a sentence), it used to show as
// text with \\ and \, eaten as Markdown escapes. This reads it as display math wherever it stands.
md.use({
  extensions: [
    {
      name: "displayMathAnywhere",
      level: "inline",
      start: (src: string) => src.indexOf("$$"),
      tokenizer: (src: string) => {
        const m = /^\$\$((?:\\[\s\S]|[^\\$])+?)\$\$/.exec(src);
        return m?.[1].includes("\n") ? { type: "displayMathAnywhere", raw: m[0], text: m[1].trim() } : undefined;
      },
      renderer: (t) => katex.renderToString(t.text as string, { ...katexOpts, displayMode: true }),
    },
  ],
});

// A ```graph block becomes an empty box that graphView.ts draws into (design/graphs.md).
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
md.use({ renderer: { code: (code, lang) => (lang?.trim() === "graph" ? `<div class="sd-graph" data-graph="${attr(code)}"></div>` : false) } });

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
    if (node.getAttribute("href")?.startsWith(WISH_URL)) node.setAttribute("class", "mini-btn primary");
  }
});

/** Claude often writes \( \) and \[ \] for math; KaTeX here reads $ and $$.
 *  Inside math a bare % would start a TeX comment and break the formula, so it is escaped. */
export function normalizeMath(src: string): string {
  const parts = src.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return parts
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part
            .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `\n$$\n${m.trim()}\n$$\n`)
            .replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => `$${m.trim()}$`)
            .replace(/\$\$[\s\S]+?\$\$|\$[^$\n]+\$/g, (m) => m.replace(/(?<!\\)%/g, "\\%")),
    )
    .join("");
}

/** Markers Claude leaves for the app (e.g. [[check:passed:p3]]) are never shown. */
export function stripMarkers(src: string): string {
  return src.replace(/\[\[check:[^\]]*\]\]/g, "").trimEnd();
}

export function renderMarkdown(src: string): string {
  const html = md.parse(applyMathFixes(normalizeMath(stripMarkers(src))), { async: false }) as string;
  // <annotation> keeps each formula's TeX source, which side notes send to Claude.
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true, mathMl: true, svg: true }, ADD_TAGS: ["annotation"], ADD_ATTR: ["encoding"] });
}
