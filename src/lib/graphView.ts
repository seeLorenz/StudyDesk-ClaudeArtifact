// Draws the ```graph blocks of rendered Markdown (design/graphs.md) as SVG
// with sliders. Plain DOM, because Markdown is rendered with innerHTML: a
// re-render throws the old graph away and mountGraphs draws it again.

import { formatValue, parseGraph, sampleFn, ticks, type Env, type Graph, type Item } from "./graph";

const SVG = "http://www.w3.org/2000/svg";
const COLORS = ["var(--accent)", "var(--hl-edge)", "var(--danger)", "var(--ink-2)"];
const PLAY_MS = 3000;
/** Slider positions per graph, so a re-render (a note opening nearby) doesn't reset them. */
const saved = new Map<string, Env>();

function svg(tag: string, attrs: Record<string, string | number>, parent: Element): SVGElement {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  parent.append(n);
  return n;
}

function html<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: Element, text = ""): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  n.className = cls;
  n.textContent = text;
  parent.append(n);
  return n;
}

/** Draws every graph block inside root (called right after root's HTML was set). */
export function mountGraphs(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>(".sd-graph[data-graph]").forEach((box) => {
    // On wide screens the graph floats beside the paragraph it explains (CSS), so it goes before that paragraph.
    let prev = box.previousElementSibling;
    while (prev?.classList.contains("note-host")) prev = prev.previousElementSibling;
    if (prev?.tagName === "P") prev.before(box);
    try {
      const g = parseGraph(box.dataset.graph!);
      if (g) return draw(box, g);
      box.textContent = "Drawing the graph…";
    } catch (e) {
      box.textContent = `This graph couldn't be drawn: ${e instanceof Error ? e.message : e}.`;
    }
    box.classList.add("is-note");
  });
}

function draw(box: HTMLElement, g: Graph): void {
  const key = box.dataset.graph!;
  const env: Env = saved.get(key) ?? Object.fromEntries(g.sliders.map((s) => [s.name, s.value]));
  saved.set(key, env);
  const W = Math.round(Math.min(560, Math.max(280, box.clientWidth || 520)));
  const H = Math.round(W * (W < 420 ? 0.75 : 0.5));
  const [x0, x1] = g.x;
  const [y0, y1] = g.y;
  const sx = (x: number) => ((x - x0) / (x1 - x0)) * W;
  const sy = (y: number) => H - ((y - y0) / (y1 - y0)) * H;

  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": g.items.map((i) => i.label).filter(Boolean).join(", ") || "Graph" }, box);
  // Grid, axes and tick numbers never change; the plot layer between them is redrawn on every slider move.
  // Numbers sit above the plot so no curve hides them; at the window's very edge they'd be cut off, so those ticks get a grid line only.
  const inside = (t: number, a: number, b: number) => t !== 0 && t - a > (b - a) * 0.03 && b - t > (b - a) * 0.03;
  const xt = ticks(x0, x1);
  const yt = ticks(y0, y1, 5);
  // Where the axes are, or the window's edge when 0 is outside it.
  const xAxisY = Math.min(Math.max(sy(0), 0), H);
  const yAxisX = Math.min(Math.max(sx(0), 0), W);
  for (const t of xt) svg("line", { x1: sx(t), x2: sx(t), y1: 0, y2: H, class: "graph-grid" }, root);
  for (const t of yt) svg("line", { x1: 0, x2: W, y1: sy(t), y2: sy(t), class: "graph-grid" }, root);
  svg("line", { x1: 0, x2: W, y1: xAxisY, y2: xAxisY, class: "graph-axis" }, root);
  svg("line", { x1: yAxisX, x2: yAxisX, y1: 0, y2: H, class: "graph-axis" }, root);
  const plot = svg("g", {}, root);
  // With the x-axis above the window, its numbers go along the bottom, away from the curves' top edge.
  const xNumY = sy(0) < 0 ? H - 6 : Math.min(xAxisY + 16, H - 4);
  for (const t of xt) if (inside(t, x0, x1)) svg("text", { x: sx(t), y: xNumY, "text-anchor": "middle", class: "graph-tick" }, root).textContent = formatValue(t);
  for (const t of yt) if (inside(t, y0, y1)) svg("text", { x: Math.max(yAxisX - 6, 26), y: sy(t) + 4, "text-anchor": "end", class: "graph-tick" }, root).textContent = formatValue(t);

  // Curve and line names go in a legend under the graph: inside it they collided with each other and the curves, and got cut off at the edge.
  const named = g.items.map((item, i) => ({ item, color: COLORS[i % COLORS.length] })).filter(({ item }) => item.label && item.kind !== "point");
  if (named.length) {
    const legend = html("div", "graph-legend", box);
    for (const { item, color } of named) {
      html("span", item.dashed ? "is-dashed" : "", legend, item.label).style.setProperty("--key", color);
    }
  }

  const controls = html("div", "graph-controls", box);
  const outputs: Array<() => void> = [];
  const shown = g.show.length ? html("div", "graph-show", box) : null;

  const redraw = () => {
    plot.replaceChildren();
    const taken: Array<[number, number]> = [];
    g.items.forEach((item, i) => drawItem(plot, item, env, COLORS[i % COLORS.length], { sx, sy, x0, x1, y: g.y, taken }));
    outputs.forEach((o) => o());
    if (shown) shown.textContent = g.show.map((s) => `${s.label} = ${formatValue(s.value(env))}`).join("   ·   ");
  };

  for (const s of g.sliders) {
    const row = html("label", "graph-slider", controls);
    html("span", "graph-name", row, s.name);
    const input = html("input", "", row);
    Object.assign(input, { type: "range", min: String(s.min), max: String(s.max), step: String((s.max - s.min) / 1000), value: String(env[s.name]) });
    const out = html("output", "", row);
    outputs.push(() => ((out.textContent = formatValue(env[s.name])), (input.value = String(env[s.name]))));
    const play = html("button", "mini-btn", row, "▶ Play");
    play.type = "button";
    let frame = 0;
    const stop = (label: string) => (cancelAnimationFrame(frame), (frame = 0), (play.textContent = label));
    input.addEventListener("input", () => {
      stop("▶ Play");
      env[s.name] = Number(input.value);
      redraw();
    });
    // Play glides from the starting value to the far end of the range, slowing down at the end (where limits live).
    const to = s.value - s.min < s.max - s.value ? s.max : s.min;
    play.addEventListener("click", (e) => {
      e.preventDefault();
      if (frame) return stop("▶ Play");
      const start = performance.now();
      play.textContent = "■ Stop";
      const step = (now: number) => {
        if (!box.isConnected) return;
        const p = Math.min(1, (now - start) / PLAY_MS);
        env[s.name] = s.value + (to - s.value) * (1 - (1 - p) ** 3);
        redraw();
        if (p < 1) frame = requestAnimationFrame(step);
        else stop("↺ Replay");
      };
      frame = requestAnimationFrame(step);
    });
  }
  if (!g.sliders.length) controls.remove();
  redraw();
}

/** `taken`: the [left, baseline] of point labels already placed, so labels in a crowded corner stack instead of overlapping. */
type Scale = { sx: (x: number) => number; sy: (y: number) => number; x0: number; x1: number; y: [number, number]; taken: Array<[number, number]> };

function drawItem(plot: SVGElement, item: Item, env: Env, color: string, { sx, sy, x0, x1, y, taken }: Scale): void {
  const stroke = { stroke: color, fill: "none", class: "graph-stroke" + (item.dashed ? " is-dashed" : "") };
  const [W, H] = [sx(x1), sy(y[0])];
  const at = (p: [(e: Env) => number, (e: Env) => number]) => [p[0](env), p[1](env)];

  if (item.kind === "fn") {
    const [from, to] = item.domain ? at(item.domain) : [x0, x1];
    const parts = sampleFn(item.f, env, Math.max(from, x0), Math.min(to, x1), y);
    for (const pts of parts) svg("path", { d: "M" + pts.map(([px, py]) => `${sx(px).toFixed(1)},${sy(py).toFixed(1)}`).join("L"), ...stroke }, plot);
  } else if (item.kind === "point") {
    const [px, py] = at(item.at);
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    svg("circle", { cx: sx(px), cy: sy(py), r: 4.5, stroke: color, fill: item.hollow ? "var(--surface)" : color, "stroke-width": 2 }, plot);
    if (!item.label) return;
    // Up and to the right of the point, or to its left near the right edge.
    const w = 7.5 * item.label.length;
    const left = Math.max(4, sx(px) + 8 + w > W ? sx(px) - 8 - w : sx(px) + 8);
    let ty = Math.min(Math.max(sy(py) - 8, 14), H - 6);
    for (let k = 0; k < 8 && taken.some(([l, b]) => Math.abs(b - ty) < 15 && l < left + w && left < l + w); k++) ty = ty + 16 > H - 6 ? 14 : ty + 16;
    taken.push([left, ty]);
    svg("text", { x: left, y: ty, fill: color, class: "graph-label" }, plot).textContent = item.label;
  } else {
    let [ax, ay] = at(item.a);
    let [bx, by] = at(item.b);
    if (![ax, ay, bx, by].every(Number.isFinite) || (ax === bx && ay === by)) return;
    if (item.kind === "line" && ax === bx) [ay, by] = [y[0], y[1]];
    else if (item.kind === "line") {
      // Extend through the window: the x-range where the line is inside it, left to right.
      const m = (by - ay) / (bx - ax);
      const yAt = (x: number) => ay + m * (x - ax);
      let [lo, hi] = [x0, x1];
      if (m !== 0) {
        const [p, q] = [ax + (y[0] - ay) / m, ax + (y[1] - ay) / m].sort((a, b) => a - b);
        [lo, hi] = [Math.max(lo, p), Math.min(hi, q)];
      }
      [ax, ay, bx, by] = [lo, yAt(lo), hi, yAt(hi)];
    }
    svg("line", { x1: sx(ax), y1: sy(ay), x2: sx(bx), y2: sy(by), ...stroke }, plot);
  }
}
