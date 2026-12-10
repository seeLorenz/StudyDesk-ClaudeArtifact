import { describe, expect, it } from "vitest";
import { OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { figureScore } from "../src/lib/files";
import { figureNote, messageContent, withImages } from "../src/chat/prompts";

const A4 = 595 * 842;
const O = OPS as unknown as Record<string, number>;
const path = (steps: number[], nums: number[], paint = O.stroke): [number[], unknown[][]] => [[O.constructPath, paint], [[steps, nums, null], []]];
const score = (...parts: Array<[number[], unknown[][]]>) => figureScore(parts.flatMap((p) => p[0]), parts.flatMap((p) => p[1]), O, A4);

describe("figure pages", () => {
  it("counts drawn lines, curves and rectangles", () => {
    expect(score(path([O.moveTo, O.lineTo, O.lineTo, O.curveTo], [0, 0, 1, 1, 2, 2, 0, 0, 1, 1, 2, 2]), path([O.rectangle], [0, 0, 40, 20]))).toBe(4);
  });
  it("ignores thin filled rectangles (fraction bars, table rules) but not filled boxes", () => {
    const bars = Array.from({ length: 30 }, () => path([O.rectangle], [0, 0, 80, 0.4], O.fill));
    expect(score(...bars)).toBe(0);
    expect(score(path([O.rectangle], [0, 0, 30, 60], O.fill))).toBe(1);
  });
  it("weighs pictures by the share of the page they cover, through nested transforms", () => {
    const pic = (w: number, h: number): [number[], unknown[][]] => [[O.save, O.transform, O.paintImageXObject, O.restore], [[], [w, 0, 0, h, 50, 50], ["img", 10, 10], []]];
    expect(score(pic(100, 40))).toBeLessThan(8); // a logo
    expect(score(pic(450, 340))).toBeGreaterThan(70); // a photo or scan
    // Scaled by a form around it, and the scale ends with the form.
    const inForm: [number[], unknown[][]] = [[O.paintFormXObjectBegin, O.paintImageXObject, O.paintFormXObjectEnd, O.paintImageXObject], [[[300, 0, 0, 300, 0, 0], null], ["img"], [], ["img"]]];
    expect(score(inForm)).toBeCloseTo((300 * 300 * 300) / A4 + 300 / A4);
  });
});

describe("figures in the prompt", () => {
  const pdf = { id: "f", name: "Blatt 3.pdf", kind: "pdf" as const, text: "--- page 1 ---\nAufgabe 1", figurePages: [2], moreFigurePages: [7, 9] };
  it("names the pages Claude was shown and the ones it wasn't", () => {
    const note = figureNote(pdf);
    expect(note).toContain("page 2 of this file has a figure");
    expect(note).toContain("pages 7, 9 also have figures but weren't attached");
    expect(figureNote({ ...pdf, figurePages: undefined })).toBe("");
  });
  it("sends a scan with figure pages and no text", () => {
    const c = messageContent({ id: "m", role: "user", text: "Hilfe", createdAt: 0, attachments: [{ ...pdf, text: undefined, moreFigurePages: [] }] });
    expect(c).toContain('<file name="Blatt 3.pdf">\n(a scan: no text)');
    expect(c).not.toContain("weren't attached");
  });
  it("lists the attached images in order, this message's first", () => {
    const img = (label: string) => ({ image: new Blob(["x"]), label });
    const r = withImages([{ role: "user", content: "Q" }], [img("Blatt 3.pdf, page 2")], [img("photo.jpg")]);
    expect(r.turns[0].content).toBe("Q\n\nAttached images, in order:\n1. Blatt 3.pdf, page 2 (this message)\n2. photo.jpg (sent earlier)");
    expect([r.images.length, r.earlierImages.length]).toEqual([1, 1]);
    expect(withImages([{ role: "user", content: "Q" }], []).turns[0].content).toBe("Q");
  });
});
