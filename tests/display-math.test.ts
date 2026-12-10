import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/lib/markdown";

// The lesson in issues/2026-12-09: KaTeX can draw this formula, but Markdown
// didn't take it for math (content on the $$ lines), so it showed as text with
// \\ \, \; eaten as Markdown escapes, and the repair never ran (no KaTeX error).
const aligned = "$$\\begin{aligned} f(x) &= (1+x)^\\alpha \\\\\nf'(x) &= \\alpha(1+x)^{\\alpha-1} \\\\\n&\;\;\\vdots\n\\end{aligned}$$";

describe("display math written with content on the $$ lines", () => {
  it.each([
    ["on its own", aligned],
    ["after a sentence", `Die Ableitungen: ${aligned} und so weiter.`],
    ["in a list item", `- Schritt 1:\n  ${aligned.replace(/\n/g, "\n  ")}`],
    ["in a quote", `> ${aligned.replace(/\n/g, "\n> ")}`],
  ])("renders as KaTeX %s", (_, src) => {
    const html = renderMarkdown(src);
    expect(html).toContain('class="katex-display"');
    expect(html).not.toContain("\\begin{aligned}</");
    expect(html).not.toMatch(/<p>[^<]*\$\$/);
  });
  it("keeps one-line $$ and \\[ \\] blocks working", () => {
    expect(renderMarkdown("Text\n\n$$x^2$$\n\nmore")).toContain("katex");
    expect(renderMarkdown("Text \\[a \\\\ b\\] more")).toContain("katex-display");
    expect(renderMarkdown("$$\na\n$$")).toContain("katex-display");
  });
});

describe("display math that was already a block", () => {
  it.each([
    ["in a quote", "> Note:\n>\n> $$\n> a \\\\ b\n> $$"],
    ["in a list item", "- Step:\n\n  $$\n  a \\\\ b\n  $$"],
  ])("still renders %s", (_, src) => {
    const html = renderMarkdown(src);
    expect(html).toContain('class="katex-display"');
    expect(html).not.toContain("$$");
  });
  it("leaves two one-line inline formulas and money alone", () => {
    expect(renderMarkdown("It costs $5 and\n$10 more.")).not.toContain("katex");
    expect(renderMarkdown("$a$ and\n$b$")).not.toContain("katex-display");
  });
});
