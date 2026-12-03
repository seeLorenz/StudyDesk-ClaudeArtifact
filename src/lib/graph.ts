// Interactive graphs Claude can put into any text (design/graphs.md): a
// ```graph block holds a JSON description that is checked here and drawn by
// graphView.ts. Expressions go through a small parser, never eval.

export type Env = Record<string, number>;
export type Expr = (env: Env) => number;
type Pt = [Expr, Expr];

export type Slider = { name: string; min: number; max: number; value: number };
export type Item = { label?: string; dashed?: boolean } & (
  | { kind: "fn"; f: Expr; domain?: Pt }
  | { kind: "point"; at: Pt; hollow?: boolean }
  | { kind: "line" | "segment"; a: Pt; b: Pt }
);
export type Graph = { x: [number, number]; y: [number, number]; sliders: Slider[]; items: Item[]; show: Array<{ label: string; value: Expr }> };

/** The prompt rule that tells Claude about graphs. */
export const GRAPH_RULE = `- Graphs: for each step you write, ask whether the student has to picture a shape or a change to get it (how a curve behaves, where it breaks or turns, what happens as something shrinks or grows, how a parameter or an approximation changes a curve, a slope or an area as meaning). If yes and it can be drawn as curves in x, add a graph for it: one per such idea, as many as the text has. No graph for a definition, an algebra step, a step in a proof's logic, or a result you just computed. When the student already learned the skill (practice, hints, worked solutions, reviews), skip graphs unless the mistake being fixed is about the picture (a wrong slope sign, a misjudged limit). If the student asks for a picture, or for fewer, do that.
  Write it as a \`\`\`graph code block of JSON right after the paragraph whose step it illustrates, inside the explanation, not as an extra at the end. Your text must make the point on its own and the graph only illustrates it, so never write about the graph ("The graph shows…", "In the graph below…"). Example:
{"x":[-1,3],"sliders":[{"name":"h","min":0.01,"max":2,"value":2}],"draw":[{"fn":"x^2","label":"f(x) = x²"},{"line":[[1,1],["1+h","(1+h)^2"]],"label":"secant","dashed":true},{"point":["1+h","(1+h)^2"]}],"show":[{"label":"slope","value":"((1+h)^2-1)/h"}]}
  "draw" items: "fn" (a curve in x, optional "domain":[a,b]), "point" (optional "hollow":true for an excluded point), "line" (through two points), "segment" (between two points); each may have a "label" of a few plain-text words and "dashed":true. Numbers may be expressions in x and slider names with + - * / ^, sin cos tan asin acos atan sinh cosh tanh exp ln log10 sqrt abs floor sign min max, pi, e. The student drags sliders, and Play glides one from its "value" to the far end of its range. Choose "x" so the behaviour your text talks about fills the window. Leave out "y": the page fits it to what's drawn (give "y":[from,to] only to show one specific region).`;

const FNS: Record<string, (...a: number[]) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, exp: Math.exp, ln: Math.log, log10: Math.log10,
  sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, sign: Math.sign, min: Math.min, max: Math.max,
};
const CONSTS: Env = { pi: Math.PI, e: Math.E };

/** Compiles an expression in the given variable names; throws with a readable message if it's not valid. */
export function compile(src: string, vars: string[]): Expr {
  const tokens = src.match(/\d*\.?\d+(?:e[+-]?\d+)?|[a-zA-Z_]\w*|\S/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const take = (t?: string) => {
    if (t && tokens[i] !== t) throw new Error(`expected "${t}" in "${src}"`);
    return tokens[i++];
  };
  const startsAtom = (t?: string) => !!t && /^[\w(]/.test(t);

  // sum := term (("+"|"-") term)* ; term := unary (("*"|"/"|implied) unary)* ; unary := "-" unary | power ; power := atom ("^" unary)?
  const sum = (): Expr => {
    let l = term();
    while (peek() === "+" || peek() === "-") {
      const op = take(), a = l, b = term();
      l = op === "+" ? (e) => a(e) + b(e) : (e) => a(e) - b(e);
    }
    return l;
  };
  const term = (): Expr => {
    let l = unary();
    while (peek() === "*" || peek() === "/" || startsAtom(peek())) {
      const op = peek() === "/" || peek() === "*" ? take() : "*";
      const a = l, b = unary();
      l = op === "/" ? (e) => a(e) / b(e) : (e) => a(e) * b(e);
    }
    return l;
  };
  const unary = (): Expr => {
    if (peek() === "-") return take(), ((a) => (e: Env) => -a(e))(unary());
    if (peek() === "+") return take(), unary();
    return power();
  };
  const power = (): Expr => {
    const a = atom();
    if (peek() !== "^") return a;
    take();
    const b = unary();
    return (e) => a(e) ** b(e);
  };
  const atom = (): Expr => {
    const t = take();
    if (t === undefined) throw new Error(`"${src}" ends too early`);
    if (t === "(") {
      const a = sum();
      take(")");
      return a;
    }
    if (/^\.?\d/.test(t)) {
      const n = Number(t);
      return () => n;
    }
    if (Object.hasOwn(FNS, t) && peek() === "(") {
      take("(");
      const args = [sum()];
      while (peek() === ",") take(), args.push(sum());
      take(")");
      const f = FNS[t];
      return (e) => f(...args.map((a) => a(e)));
    }
    if (vars.includes(t)) return (e) => e[t];
    if (Object.hasOwn(CONSTS, t)) return () => CONSTS[t];
    throw new Error(`unknown "${t}" in "${src}"`);
  };

  const out = sum();
  if (i < tokens.length) throw new Error(`unexpected "${tokens[i]}" in "${src}"`);
  return out;
}

const num = (v: unknown, what: string): number => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${what} must be a number`);
  return v;
};
const range = (v: unknown, what: string): [number, number] => {
  if (!Array.isArray(v) || v.length !== 2) throw new Error(`${what} must be [from, to]`);
  const [a, b] = [num(v[0], what), num(v[1], what)];
  if (a >= b) throw new Error(`${what} must go from small to large`);
  return [a, b];
};

/** Reads a graph block. null while the JSON is incomplete (still streaming); throws when it can't be drawn. */
export function parseGraph(src: string): Graph | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(src);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") throw new Error("the graph must be a JSON object");
  const x = range(raw.x, '"x"');
  const sliders = ((raw.sliders ?? []) as Array<Record<string, unknown>>).map((s): Slider => {
    if (typeof s.name !== "string" || !/^[a-zA-Z_]\w*$/.test(s.name)) throw new Error("each slider needs a name");
    const [min, max] = range([s.min, s.max], `slider ${s.name}`);
    const value = s.value === undefined ? min : Math.min(max, Math.max(min, num(s.value, `slider ${s.name}`)));
    return { name: s.name, min, max, value };
  });
  const vars = ["x", ...sliders.map((s) => s.name)];
  const expr = (v: unknown): Expr => {
    if (typeof v === "number") return () => v;
    if (typeof v === "string") return compile(v, vars);
    throw new Error("a value must be a number or an expression");
  };
  const pt = (v: unknown): Pt => {
    if (!Array.isArray(v) || v.length !== 2) throw new Error("a point must be [x, y]");
    return [expr(v[0]), expr(v[1])];
  };
  const items = ((raw.draw ?? []) as Array<Record<string, unknown>>).map((d): Item => {
    const base = { label: typeof d.label === "string" ? d.label : undefined, dashed: d.dashed === true };
    if (d.fn !== undefined) return { ...base, kind: "fn", f: expr(d.fn), domain: d.domain === undefined ? undefined : pt(d.domain) };
    if (d.point !== undefined) return { ...base, kind: "point", at: pt(d.point), hollow: d.hollow === true };
    for (const kind of ["line", "segment"] as const) {
      const v = d[kind];
      if (v === undefined) continue;
      if (!Array.isArray(v) || v.length !== 2) throw new Error(`a ${kind} needs two points`);
      return { ...base, kind, a: pt(v[0]), b: pt(v[1]) };
    }
    throw new Error("each drawn item needs fn, point, line or segment");
  });
  if (!items.length) throw new Error("nothing to draw");
  const show = ((raw.show ?? []) as Array<Record<string, unknown>>).map((s) => ({ label: String(s.label ?? ""), value: expr(s.value) }));
  return { x, y: raw.y === undefined ? fitY(items, sliders, x) : range(raw.y, '"y"'), sliders, items, show };
}

/**
 * A y-window around what's drawn, at each slider's start and both ends so
 * Play never runs off it. Spikes near an asymptote don't stretch it: curves
 * count only up to one body-height beyond their middle 90%.
 */
export function fitY(items: Item[], sliders: Slider[], [x0, x1]: [number, number]): [number, number] {
  const start: Env = Object.fromEntries(sliders.map((s) => [s.name, s.value]));
  const envs = [start, ...sliders.flatMap((s) => [s.min, s.max].map((v) => ({ ...start, [s.name]: v })))];
  const curve: number[] = [];
  const fixed: number[] = [];
  for (const env of envs)
    for (const it of items) {
      // A line's two points only fix its direction (a vertical one often uses a made-up second point), so lines don't count.
      if (it.kind === "line") continue;
      if (it.kind !== "fn") {
        for (const p of it.kind === "point" ? [it.at] : [it.a, it.b]) fixed.push(p[1](env));
        continue;
      }
      const [a, b] = it.domain ? [Math.max(x0, it.domain[0](env)), Math.min(x1, it.domain[1](env))] : [x0, x1];
      for (let k = 0; k <= 200; k++) curve.push(it.f({ ...env, x: a + ((b - a) * k) / 200 }));
    }
  const c = curve.filter(Number.isFinite).sort((p, q) => p - q);
  const ys = fixed.filter(Number.isFinite);
  if (c.length) {
    const [p5, p95] = [c[Math.floor(c.length * 0.05)], c[Math.ceil(c.length * 0.95) - 1]];
    const body = p95 - p5;
    ys.push(Math.max(c[0], p5 - body), Math.min(c[c.length - 1], p95 + body));
  }
  if (!ys.length) throw new Error("nothing can be drawn in this window");
  let [lo, hi] = [Math.min(...ys), Math.max(...ys)];
  // Show the x-axis when it's close by anyway.
  if (lo > 0 && lo < (hi - lo) * 0.3) lo = 0;
  if (hi < 0 && -hi < (hi - lo) * 0.3) hi = 0;
  const pad = hi > lo ? (hi - lo) * 0.08 : Math.max(1, Math.abs(lo) * 0.1);
  return [lo - pad, hi + pad];
}

/**
 * A curve as polylines in graph coordinates: split where it's undefined or
 * jumps across more than the window's height (an asymptote, a jump).
 */
export function sampleFn(f: Expr, env: Env, from: number, to: number, [y0, y1]: [number, number], steps = 400): Array<Array<[number, number]>> {
  const lines: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  let prev: number | null = null;
  for (let k = 0; k <= steps; k++) {
    const x = from + ((to - from) * k) / steps;
    const y = f({ ...env, x });
    const ok = Number.isFinite(y) && (prev === null || Math.abs(y - prev) < y1 - y0);
    if (!ok && cur.length) lines.push(cur), (cur = []);
    if (Number.isFinite(y)) cur.push([x, Math.max(y0 - (y1 - y0), Math.min(y1 + (y1 - y0), y))]);
    prev = Number.isFinite(y) ? y : null;
  }
  if (cur.length) lines.push(cur);
  return lines.filter((l) => l.length > 1);
}

/** Evenly spaced "nice" tick positions (1, 2 or 5 times a power of ten) covering [a, b]. */
export function ticks(a: number, b: number, target = 6): number[] {
  const raw = (b - a) / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let k = Math.ceil(a / step - 1e-9); k * step <= b + step * 1e-9; k++) out.push(Number((k * step).toPrecision(12)));
  return out;
}

/** A number as a short readout: up to 4 significant digits, "undefined" when it isn't a number. */
export function formatValue(v: number): string {
  if (!Number.isFinite(v)) return "undefined";
  return String(Number(v.toPrecision(4))).replace("-", "−");
}
