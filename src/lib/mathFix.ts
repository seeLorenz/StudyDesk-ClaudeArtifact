// A formula KaTeX can't draw is sent to Claude once, with KaTeX's error, and the
// fixed version is remembered in this browser, so the student sees real maths
// from then on. Until then the formula shows as plain source text.

import katex from "katex";
import { askClaude } from "../platform/claude";

const KEY = "studydesk.mathfix.v1";
const MATH = /\$\$[\s\S]+?\$\$|\$[^$\n]+\$/g;
const fixes: Record<string, string> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch {
    return {};
  }
})();
const asked = new Set<string>();

const error = (formula: string): string | null => {
  const display = formula.startsWith("$$");
  try {
    katex.renderToString(formula.slice(display ? 2 : 1, display ? -2 : -1), { displayMode: display, throwOnError: true });
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

/** Swaps formulas that were fixed before for their fixed version. `src` is math-normalized Markdown. */
export function applyMathFixes(src: string): string {
  return src.replace(MATH, (m) => fixes[m] ?? m);
}

/** Asks Claude to fix the formulas in `src` (math-normalized Markdown) that KaTeX can't draw; true if any got fixed. */
export async function fixMath(src: string): Promise<boolean> {
  // Code is left out, so a `$` in a shell snippet is never taken for math.
  const broken = [...new Set(src.replace(/```[\s\S]*?```|`[^`\n]*`/g, "").match(MATH) ?? [])]
    .filter((m) => !asked.has(m) && !(m in fixes))
    .map((m) => ({ m, err: error(m) }))
    .filter((b): b is { m: string; err: string } => b.err !== null);
  if (!broken.length) return false;
  broken.forEach((b) => asked.add(b.m));
  try {
    const reply = await askClaude(
      [
        {
          role: "user",
          content: `KaTeX can't render these formulas. Rewrite each one so KaTeX renders it, with the same meaning and delimiters. Use only commands KaTeX supports. Reply with only a JSON array of the rewritten formulas, in the same order.\n\n${broken.map((b, i) => `${i + 1}. ${b.m}\n   KaTeX error: ${b.err}`).join("\n")}`,
        },
      ],
      { background: true },
    );
    const fixed = JSON.parse(reply.slice(reply.indexOf("["), reply.lastIndexOf("]") + 1)) as unknown[];
    let any = false;
    broken.forEach((b, i) => {
      const f = fixed[i];
      if (typeof f === "string" && f.startsWith("$") && !error(f)) {
        fixes[b.m] = f;
        any = true;
      }
    });
    if (any) {
      try {
        localStorage.setItem(KEY, JSON.stringify(fixes));
      } catch {
        /* storage blocked: the fix holds until the page is reloaded */
      }
    }
    return any;
  } catch {
    // Busy, offline or an unusable reply: the formula stays as source text.
    broken.forEach((b) => asked.delete(b.m));
    return false;
  }
}
