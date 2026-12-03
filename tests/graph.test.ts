import { describe, expect, it } from "vitest";
import { compile, formatValue, parseGraph, sampleFn, ticks } from "../src/lib/graph";
import { renderMarkdown } from "../src/lib/markdown";
import { textSize } from "../src/quests/reading";

const at = (src: string, env: Record<string, number> = {}) => compile(src, ["x", "h"])(env);

describe("compile", () => {
  it("follows the usual precedence and implied multiplication", () => {
    expect(at("1+2*3^2")).toBe(19);
    expect(at("-x^2", { x: 3 })).toBe(-9);
    expect(at("2^-1")).toBe(0.5);
    expect(at("2x(x+1)", { x: 2 })).toBe(12);
    expect(at("((1+h)^2-1)/h", { h: 0.5 })).toBeCloseTo(2.5);
    expect(at("max(abs(x), 2) + ln(e) + sin(pi)", { x: -3 })).toBeCloseTo(4);
  });
  it("refuses anything that isn't math", () => {
    expect(() => at("alert(1)")).toThrow(/unknown "alert"/);
    expect(() => at("x.constructor")).toThrow();
    expect(() => at("constructor(1)")).toThrow(/unknown "constructor"/);
    expect(() => at("(x+1")).toThrow(/expected "\)"/);
    expect(() => at("y + 1")).toThrow(/unknown "y"/);
  });
});

describe("parseGraph", () => {
  const spec = { x: [-1, 3], y: [-1, 9], sliders: [{ name: "h", min: 0.01, max: 2, value: 2 }], draw: [{ fn: "x^2" }, { line: [[1, 1], ["1+h", "(1+h)^2"]] }], show: [{ label: "slope", value: "((1+h)^2-1)/h" }] };
  it("reads a valid graph", () => {
    const g = parseGraph(JSON.stringify(spec))!;
    expect(g.items.map((i) => i.kind)).toEqual(["fn", "line"]);
    expect(g.show[0].value({ h: 1 })).toBe(3);
  });
  it("waits on unfinished JSON and explains a broken graph", () => {
    expect(parseGraph(JSON.stringify(spec).slice(0, 40))).toBeNull();
    expect(() => parseGraph(JSON.stringify({ ...spec, draw: [{ fn: "x^2 + k" }] }))).toThrow(/unknown "k"/);
    expect(() => parseGraph(JSON.stringify({ ...spec, x: [3, 1] }))).toThrow(/small to large/);
  });
});

describe("fitY", () => {
  const y = (draw: unknown[], x = [-1, 3], sliders: unknown[] = []) => parseGraph(JSON.stringify({ x, sliders, draw }))!.y;
  it("fits the curves snugly and keeps a nearby x-axis in view", () => {
    const [lo, hi] = y([{ fn: "x^2" }]);
    expect(lo).toBeLessThan(0);
    expect(lo).toBeGreaterThan(-1);
    expect(hi).toBeGreaterThan(9);
    expect(hi).toBeLessThan(10);
    // Far from 0 (the screenshot's exponent around -6): no empty band down to the axis.
    expect(y([{ fn: "3*ln(cos(2x))/x^2" }], [-0.6, 0.6])[1]).toBeLessThan(-4);
  });
  it("isn't stretched by an asymptote, and covers every slider position", () => {
    const [lo, hi] = y([{ fn: "1/(x-1)" }], [-2, 4]);
    expect(hi - lo).toBeLessThan(40);
    expect(y([{ fn: "a*x" }], [0, 1], [{ name: "a", min: 1, max: 5, value: 1 }])[1]).toBeGreaterThan(5);
  });
  it("keeps a \"y\" that Claude gave", () => {
    expect(parseGraph(JSON.stringify({ x: [0, 1], y: [-2, 2], draw: [{ fn: "x" }] }))!.y).toEqual([-2, 2]);
  });
});

describe("sampleFn", () => {
  it("breaks a curve at an asymptote instead of joining the branches", () => {
    expect(sampleFn(compile("1/(x-1)", ["x"]), {}, -2, 4, [-5, 5])).toHaveLength(2);
    expect(sampleFn(compile("x^2", ["x"]), {}, -2, 2, [-1, 5])).toHaveLength(1);
  });
});

it("ticks and readouts are short and readable", () => {
  expect(ticks(-1, 3)).toEqual([-1, 0, 1, 2, 3]);
  expect(ticks(0, 0.3)).toEqual([0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3]);
  expect(formatValue(2.0100000001)).toBe("2.01");
  expect(formatValue(0 / 0)).toBe("undefined");
});

it("a graph block renders as an empty box holding its description, and reads like one displayed formula", () => {
  const md = 'Look:\n\n```graph\n{"x":[0,1],"y":[0,1],"draw":[{"fn":"x"}]}\n```\n';
  expect(renderMarkdown(md)).toMatch(/<div data-graph="\{&quot;x&quot;:\[0,1\][^"]*" class="sd-graph"><\/div>/);
  expect(textSize(md)).toBe(textSize("Look: $$x$$"));
});
