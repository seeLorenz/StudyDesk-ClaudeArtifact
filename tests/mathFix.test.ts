import { describe, expect, it, vi } from "vitest";

const askClaude = vi.fn();
vi.mock("../src/platform/claude", () => ({ askClaude }));
const { applyMathFixes, fixMath } = await import("../src/lib/mathFix");

describe("fixMath", () => {
  it("asks Claude once for formulas KaTeX can't draw and swaps in the fix", async () => {
    askClaude.mockResolvedValueOnce('Here you go: ["$\\\\frac{a}{b}$"]');
    const src = "Fine $x^2$, broken $\\frac{a}{b$, code `$HOME`.";
    expect(await fixMath(src)).toBe(true);
    expect(askClaude).toHaveBeenCalledTimes(1);
    expect(askClaude.mock.calls[0][0][0].content).toContain("$\\frac{a}{b$");
    expect(askClaude.mock.calls[0][0][0].content).not.toContain("x^2");
    expect(applyMathFixes(src)).toBe("Fine $x^2$, broken $\\frac{a}{b}$, code `$HOME`.");
    expect(await fixMath(src)).toBe(false);
    expect(askClaude).toHaveBeenCalledTimes(1);
  });
  it("ignores a fix that still doesn't render", async () => {
    askClaude.mockResolvedValueOnce('["$\\\\frac{c}{d$"]');
    expect(await fixMath("$\\frac{c}{d$")).toBe(false);
    expect(applyMathFixes("$\\frac{c}{d$")).toBe("$\\frac{c}{d$");
  });
});
