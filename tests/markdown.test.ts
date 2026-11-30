import { describe, expect, it } from "vitest";
import { normalizeMath } from "../src/lib/markdown";

describe("normalizeMath", () => {
  it("escapes a bare % inside math so it isn't read as a TeX comment", () => {
    expect(normalizeMath("\\[ 1{,}035 \\quad\\text{(about 3.5 % more)} \\]")).toContain("3.5 \\% more");
    expect(normalizeMath("$x = 10%$ and $y = 5\\%$")).toBe("$x = 10\\%$ and $y = 5\\%$");
  });
  it("leaves % outside math and in code alone", () => {
    expect(normalizeMath("50% off, `a % b`")).toBe("50% off, `a % b`");
  });
});
