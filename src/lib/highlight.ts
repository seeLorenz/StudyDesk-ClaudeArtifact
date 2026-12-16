// Turning a text selection inside a rendered message into a stable anchor,
// and drawing that anchor back as highlighter marks after every render.
//
// Positions are character offsets into root.textContent, which is the same
// concatenation of text nodes that Range.toString() uses. Because a message
// always renders to the same DOM, an anchor stored as (quote, nth occurrence)
// finds the same text again on every load.

export type Anchor = { quote: string; label: string; nth: number; context?: PassageContext };

/** Open side notes, note numbers and graphs live inside the message DOM; their text is never part of the message's text. */
const NOTE_HOST = ".note-host, sup.sd-ref, .sd-graph";

/** The message's own text: every text node except those inside open side notes. */
export function messageText(root: HTMLElement): string {
  if (!root.querySelector(NOTE_HOST)) return root.textContent ?? "";
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(NOTE_HOST).forEach((n) => n.remove());
  return clone.textContent ?? "";
}

/** Character offset of (node, offset) within the message's own text. */
function offsetIn(root: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange();
  r.setStart(root, 0);
  r.setEnd(node, offset);
  const frag = r.cloneContents();
  frag.querySelectorAll(NOTE_HOST).forEach((n) => n.remove());
  return frag.textContent?.length ?? 0;
}

const katexOf = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest(".katex");

/** A vertical stack in KaTeX's HTML (fraction, sub/superscript, root): its selected rows, highest first. */
function rows(el: Element, range: Range) {
  return Array.from(el.querySelector(".vlist")?.children ?? [], (r) => ({
    tex: texOfHtml(r, range).trim(),
    lift: -(parseFloat((r as HTMLElement).style.top) || 0) - (parseFloat(r.querySelector<HTMLElement>(".pstrut")?.style.height ?? "") || 0),
  }))
    .filter((r) => r.tex)
    .sort((a, b) => b.lift - a.lift);
}

/**
 * TeX for the selected part of KaTeX's visual HTML. A formula cut by the
 * selection edge has no TeX source of its own, and its plain text is out of
 * reading order: KaTeX puts a fraction's denominator first, so f/2 read "2f".
 */
function texOfHtml(n: Node, range: Range): string {
  if (!range.intersectsNode(n)) return "";
  if (n.nodeType === 3) {
    const t = n.textContent ?? "";
    return t.slice(n === range.startContainer ? range.startOffset : 0, n === range.endContainer ? range.endOffset : t.length).replace(/\u200b/g, "");
  }
  if (!(n instanceof Element) || n.matches(".pstrut, .frac-line, .vlist-s, svg")) return "";
  if (n.matches(".mfrac")) {
    const r = rows(n, range);
    return r.length === 2 ? `\\frac{${r[0].tex}}{${r[1].tex}}` : (r[0]?.tex ?? "");
  }
  if (n.matches(".msupsub")) return rows(n, range).map((r) => `${r.lift > 0 ? "^" : "_"}{${r.tex}}`).join("");
  if (n.matches(".sqrt")) return `\\sqrt{${rows(n, range).map((r) => r.tex).join("")}}`;
  return Array.from(n.childNodes, (c) => texOfHtml(c, range)).join("");
}

/** The selected part of a formula, as $TeX$. */
function cutTex(k: Element, range: Range): string {
  const tex = texOfHtml(k.querySelector(".katex-html") ?? k, range).trim();
  return tex && `$${tex}$`;
}

/**
 * The selection as a person reads it: math becomes its TeX source ($x^3 + 4$)
 * instead of KaTeX's doubled screen-reader and visual text.
 */
export function readableText(range: Range, keepLines = false): string {
  const kStart = katexOf(range.startContainer);
  const kEnd = katexOf(range.endContainer);
  // Inside one formula the copy below holds no whole formula to read from.
  if (kStart && kStart === kEnd) return cutTex(kStart, range);
  const frag = range.cloneContents();
  // Keep blocks apart ("Step 2" and the paragraph under it must not run together).
  frag.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, tr, .katex-display").forEach((b) => b.append("\n"));
  frag.querySelectorAll(NOTE_HOST).forEach((n) => n.remove());
  const ks = frag.querySelectorAll(".katex");
  ks.forEach((k, i) => {
    // A formula cut by the selection edge: read the selected part from the page.
    const cut = i === 0 && kStart ? kStart : i === ks.length - 1 && kEnd ? kEnd : null;
    const tex = k.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    k.replaceWith(cut ? cutTex(cut, range) : tex ? `$${tex}$` : (k.querySelector(".katex-html") ?? k).textContent ?? "");
  });
  const text = frag.textContent ?? "";
  return keepLines
    ? text.replace(/[^\S\n]+/g, " ").replace(/ *\n[\s]*/g, "\n").trim()
    : text.replace(/\s+/g, " ").trim();
}

/** Count how often `needle` occurs in `hay` before position `end`. */
export function occurrenceIndex(hay: string, needle: string, start: number): number {
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1 && i < start) {
    n++;
    i = hay.indexOf(needle, i + 1);
  }
  return n;
}

/** Position of the nth occurrence of needle in hay, or -1. */
export function findNth(hay: string, needle: string, nth: number): number {
  let i = hay.indexOf(needle);
  for (let k = 0; k < nth && i !== -1; k++) i = hay.indexOf(needle, i + 1);
  return i;
}

/** Build an anchor from a range that lies inside root. Returns null for empty or whitespace-only selections. */
export function anchorFromRange(root: HTMLElement, range: Range, label: string = readableText(range)): Anchor | null {
  const full = messageText(root);
  let start = offsetIn(root, range.startContainer, range.startOffset);
  let end = offsetIn(root, range.endContainer, range.endOffset);
  while (start < end && /\s/.test(full[start])) start++;
  while (end > start && /\s/.test(full[end - 1])) end--;
  if (end - start < 1) return null;
  const quote = full.slice(start, end);
  const cleanLabel = label.replace(/\s+/g, " ").trim() || quote;
  return { quote, label: cleanLabel, nth: occurrenceIndex(full, quote, start) };
}

/**
 * Wrap the anchored text in <mark data-note=id> elements (one per text node it
 * spans) and put a numbered marker after it. Returns false when the text is
 * no longer in the message.
 */
export function drawAnchor(root: HTMLElement, noteId: string, anchor: Anchor, number: number, open: boolean): boolean {
  const full = messageText(root);
  const start = findNth(full, anchor.quote, anchor.nth);
  if (start === -1) return false;
  const end = start + anchor.quote.length;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(NOTE_HOST) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const pieces: Array<{ node: Text; from: number; to: number }> = [];
  let pos = 0;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const len = n.data.length;
    const a = Math.max(start, pos);
    const b = Math.min(end, pos + len);
    if (a < b) pieces.push({ node: n, from: a - pos, to: b - pos });
    pos += len;
    if (pos >= end) break;
  }

  let last: HTMLElement | null = null;
  for (const { node, from, to } of pieces) {
    // Skip the hidden MathML copy KaTeX keeps for screen readers.
    if (node.parentElement?.closest(".katex-mathml")) continue;
    let target = node;
    if (from > 0) target = target.splitText(from);
    if (to - from < target.data.length) target.splitText(to - from);
    if (!target.data.trim() && pieces.length > 1) continue;
    const mark = document.createElement("mark");
    mark.className = "sd-anchor" + (open ? " is-open" : "");
    mark.dataset.note = noteId;
    target.parentNode!.insertBefore(mark, target);
    mark.appendChild(target);
    last = mark;
  }
  if (!last) return false;
  const ref = document.createElement("sup");
  ref.className = "sd-ref";
  ref.dataset.note = noteId;
  ref.append(Object.assign(document.createElement("span"), { textContent: String(number) }));
  last.after(ref);
  return true;
}

/**
 * Marks inside a formula cover single glyphs, so a marked formula showed gaps
 * between symbols and between a fraction's rows. Paint one box behind each
 * line of a formula's marked part instead (CSS keeps those marks clear).
 * Measured, so call it again whenever the layout may have moved.
 */
export function drawMathBoxes(root: HTMLElement) {
  root.querySelectorAll(".sd-math-box").forEach((b) => b.remove());
  // Per formula and note: the line boxes (by KaTeX's unbreakable .base), each the union of its marks.
  const boxes = new Map<string, { k: Element; mark: HTMLElement; l: number; t: number; r: number; b: number; lt: number; lb: number }[]>();
  root.querySelectorAll<HTMLElement>(".katex mark.sd-anchor").forEach((mark) => {
    const k = mark.closest(".katex")!;
    const key = mark.dataset.note!;
    const base = (mark.closest(".base") ?? k).getBoundingClientRect();
    const list = boxes.get(key) ?? boxes.set(key, []).get(key)!;
    for (const r of Array.from(mark.getClientRects())) {
      let box = list.find((x) => x.k === k && base.top < x.lb && base.bottom > x.lt);
      if (!box) list.push((box = { k, mark, l: r.left, t: r.top, r: r.right, b: r.bottom, lt: base.top, lb: base.bottom }));
      box.l = Math.min(box.l, r.left);
      box.t = Math.min(box.t, r.top);
      box.r = Math.max(box.r, r.right);
      box.b = Math.max(box.b, r.bottom);
      box.lt = Math.min(box.lt, base.top);
      box.lb = Math.max(box.lb, base.bottom);
    }
  });
  for (const list of boxes.values())
    for (const { k, mark, l, t, r, b } of list) {
      const el = document.createElement("span");
      el.className = mark.className.replace("sd-anchor", "sd-math-box");
      el.dataset.note = mark.dataset.note;
      k.prepend(el);
      // Offsets from where the box lands, which also holds when the formula wraps.
      // KaTeX's glyph boxes run tall: trim them to the band a text mark covers.
      // Side padding only on a formula of its own: inline, it would overlap the next text mark.
      const o = el.getBoundingClientRect();
      const pad = k.parentElement!.classList.contains("katex-display") ? 0.15 : 0;
      Object.assign(el.style, {
        left: `calc(${l - o.left}px - ${pad}em)`,
        top: `calc(${t - o.top}px + 0.15em)`,
        width: `calc(${r - l}px + ${2 * pad}em)`,
        height: `calc(${b - t}px - 0.3em)`,
      });
    }
}

/**
 * Put an open note's container right under the line it is about: after the
 * paragraph, list item, heading or formula that holds the end of its marked
 * passage. Several notes on the same block stack in the order placed.
 */
export function placeHost(root: HTMLElement, noteId: string, host: HTMLElement): boolean {
  const marks = root.querySelectorAll<HTMLElement>(`mark[data-note="${noteId}"]`);
  const last = marks[marks.length - 1];
  if (!last) return false;
  let block = last.closest<HTMLElement>("li, p, h1, h2, h3, h4, h5, h6, blockquote, pre, table, .katex-display");
  if (block?.classList.contains("katex-display") && block.parentElement?.tagName === "P") block = block.parentElement;
  if (!block || !root.contains(block)) {
    block = last;
    while (block.parentElement && block.parentElement !== root) block = block.parentElement;
  }
  if (block.tagName === "LI") {
    // Inside the item, before any nested list, so the note stays with its line.
    const nested = Array.from(block.children).find((c) => c.tagName === "UL" || c.tagName === "OL");
    if (nested) block.insertBefore(host, nested);
    else block.appendChild(host);
    return true;
  }
  let after: Element = block;
  while (after.nextElementSibling?.classList.contains("note-host")) after = after.nextElementSibling;
  after.after(host);
  return true;
}

export type PassageContext = {
  /** The part of the answer around the passage, with the passage between ⟦ and ⟧. */
  excerpt: string;
  /** The heading of the section the passage is in, if any. */
  section?: string;
  /** When the selection was part of a formula: the whole formula, as TeX. */
  formula?: string;
};

/**
 * Where the passage sits in the answer, so Claude knows exactly which "3"
 * the student means. A selection that starts or ends inside a formula is
 * widened to the whole formula for the excerpt.
 */
export function passageContext(root: HTMLElement, range: Range): PassageContext {
  const wide = range.cloneRange();
  const kStart = katexOf(range.startContainer);
  const kEnd = katexOf(range.endContainer);
  if (kStart && root.contains(kStart)) wide.setStartBefore(kStart);
  if (kEnd && root.contains(kEnd)) wide.setEndAfter(kEnd);

  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(wide.startContainer, wide.startOffset);
  const after = document.createRange();
  after.setStart(wide.endContainer, wide.endOffset);
  after.setEnd(root, root.childNodes.length);

  const pre = readableText(before, true);
  const mid = readableText(wide);
  const post = readableText(after, true);
  const excerpt = `${pre.length > 1500 ? "…" + pre.slice(-1500) : pre} ⟦${mid}⟧ ${post.length > 700 ? post.slice(0, 700) + "…" : post}`.trim();

  let section: string | undefined;
  for (const h of Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
    if (h.closest(NOTE_HOST)) continue;
    const pos = h.compareDocumentPosition(wide.startContainer);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING || h.contains(wide.startContainer)) section = (h.textContent ?? "").trim();
  }
  return { excerpt, section, formula: kStart || kEnd ? mid : undefined };
}
