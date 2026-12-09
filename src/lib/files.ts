import type { Attachment } from "../chat/types";
import { uid } from "../chat/types";
import { classify, type FileClass } from "./intake";
import { officeText } from "./office";
import { asJpegIfHeic, isHeic } from "./heic";

export const MAX_TEXT_CHARS = 60_000;

export type PendingAttachment = Attachment & {
  blob?: Blob;
  /** The original file, for places that keep it (Start New Semester). */
  file?: File;
  status: "reading" | "ready" | "error";
  error?: string;
  /** A zip, video or other file that is only kept and opened by Start New Semester and Organize (src/lib/keep.ts). */
  deferred?: FileClass;
  /** PDFs: the pages with figures, drawn as JPEGs, sent to Claude with the text (`figurePages` says which). */
  figureImages?: Blob[];
};

/** What is kept of an attachment once it was sent: no bytes. */
export const storedAttachment = ({ id, name, kind, text, thumb, figurePages, moreFigurePages }: PendingAttachment): Attachment => ({ id, name, kind, text, thumb, figurePages, moreFigurePages });

export type LabeledImage = { image: Blob; label: string };

/** The pictures Claude gets with these attachments: images as they are, PDFs' figure pages. */
export const attachmentImages = (files: PendingAttachment[]): LabeledImage[] =>
  files.flatMap((a) => (a.kind === "image" && a.blob ? [{ image: a.blob, label: a.name }] : (a.figureImages ?? []).map((image, i) => ({ image, label: `${a.name}, page ${a.figurePages![i]}` }))));

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|xml|html?|css|js|ts|tsx|jsx|py|java|c|cpp|h|cs|go|rs|rb|php|sql|tex|bib|yaml|yml|ini|log)$/i;

export function kindOf(file: File): Attachment["kind"] | null {
  if (/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) return "image";
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (file.type.startsWith("text/") || TEXT_EXT.test(file.name)) return "text";
  return null;
}

function clip(text: string): string {
  return text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) + "\n\n[…cut off: the file is longer than StudyDesk sends at once]" : text;
}

async function thumbnail(blob: Blob): Promise<string | undefined> {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 160 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.7);
  } catch {
    return undefined;
  }
}

let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?raw")]).then(
      ([pdfjs, worker]) => {
        const url = URL.createObjectURL(new Blob([worker.default], { type: "text/javascript" }));
        pdfjs.GlobalWorkerOptions.workerSrc = url;
        return pdfjs;
      },
    );
  }
  return pdfjsPromise;
}

export type PdfRead = {
  text: string;
  pages: number;
  bookmarks: Array<{ title: string; page: number | null; depth: number }>;
  scan: boolean;
  /** The pages with the most figure on them, drawn as JPEGs (only when asked for). */
  figures: Array<{ page: number; image: Blob }>;
  /** Other pages with figures, left out to keep the question small. */
  moreFigures: number[];
};

/** Most pages of one PDF sent to Claude as pictures. */
export const FIGURE_PAGES = 5;
/** Pages looked at for figures: past this (a long script or scan), finding them takes longer than the student should wait. */
const FIGURE_SCAN = 20;
/** From this score on, a page holds a figure (see figureScore). */
const FIGURE_MIN = 8;

type Ops = Record<string, number>;

/**
 * How much figure one page holds, from its drawing commands: one point per
 * drawn line, curve or rectangle (a thin filled rectangle doesn't count: it's
 * a fraction bar or table rule), and for each picture three points per
 * percent of the page it covers (a small logo stays under FIGURE_MIN). Pure.
 */
export function figureScore(fnArray: number[], argsArray: unknown[][], OPS: Ops, pageArea: number): number {
  // How many numbers each path step takes.
  const ARGS = new Map([[OPS.moveTo, 2], [OPS.lineTo, 2], [OPS.curveTo, 6], [OPS.curveTo2, 4], [OPS.curveTo3, 4], [OPS.rectangle, 4]]);
  const IMAGE = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  const stack: number[][] = [];
  let ctm = [1, 0, 0, 1];
  const apply = (m: number[]) => (ctm = [ctm[0] * m[0] + ctm[2] * m[1], ctm[1] * m[0] + ctm[3] * m[1], ctm[0] * m[2] + ctm[2] * m[3], ctm[1] * m[2] + ctm[3] * m[3]]);
  const area = () => Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]);
  let score = 0;
  fnArray.forEach((fn, i) => {
    const args = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) apply(args as number[]);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(args[0])) apply(args[0] as number[]);
    } else if (fn === OPS.constructPath) {
      const [steps, nums] = args as [number[], number[]];
      const filled = fnArray[i + 1] === OPS.fill || fnArray[i + 1] === OPS.eoFill;
      let k = 0;
      for (const op of steps) {
        if (op === OPS.rectangle) score += !filled || Math.min(Math.abs(nums[k + 2]), Math.abs(nums[k + 3])) * Math.sqrt(area()) >= 2 ? 1 : 0;
        else if (op !== OPS.moveTo && ARGS.has(op)) score++;
        k += ARGS.get(op) ?? 0;
      }
    } else if (IMAGE.has(fn)) score += (300 * area()) / pageArea;
  });
  return score;
}

/** Reads a PDF: page-marked text up to `limit`, its bookmarks, whether it is a scan (no text at all), and up to `figures` figure pages as pictures. */
export async function readPdf(file: Blob, limit = MAX_TEXT_CHARS, figures = 0): Promise<PdfRead> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  // Every PDF is let go when read: many PDFs in a row otherwise pile up in memory.
  try {
    return await readOpenPdf(doc, limit, figures ? pdfjs.OPS : null, figures);
  } finally {
    void task.destroy();
  }
}

type PdfDoc = Awaited<ReturnType<Awaited<ReturnType<typeof loadPdfjs>>["getDocument"]>["promise"]>;

/** One page as a JPEG of about the size Claude looks at (the platform shrinks pictures to about 1.2 megapixels). */
async function drawPage(doc: PdfDoc, p: number): Promise<Blob> {
  const page = await doc.getPage(p);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: 1400 / Math.max(base.width, base.height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
  page.cleanup();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The page couldn't be drawn."))), "image/jpeg", 0.85));
}

async function readOpenPdf(doc: PdfDoc, limit: number, OPS: Ops | null, figures: number): Promise<PdfRead> {
  const pages: string[] = [];
  const scored: Array<{ page: number; score: number }> = [];
  let total = 0;
  for (let p = 1; p <= doc.numPages && total < limit; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    if (OPS && p <= FIGURE_SCAN) {
      const { fnArray, argsArray } = await page.getOperatorList();
      const { width, height } = page.getViewport({ scale: 1 });
      const score = figureScore(fnArray, argsArray, OPS, width * height);
      if (score >= FIGURE_MIN) scored.push({ page: p, score });
    }
    page.cleanup();
    const text = content.items.map((it) => ("str" in it ? it.str + (it.hasEOL ? "\n" : " ") : "")).join("");
    pages.push(`--- page ${p} ---\n${text.trim()}`);
    total += text.length;
    // A long PDF gives the page a breath every few pages.
    if (p % 8 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  const text = pages.join("\n\n");
  const bookmarks: PdfRead["bookmarks"] = [];
  try {
    type Item = { title: string; dest: unknown; items: Item[] };
    const walk = async (items: Item[], depth: number) => {
      for (const it of items) {
        if (bookmarks.length >= 300) return;
        let page: number | null = null;
        try {
          const dest = typeof it.dest === "string" ? await doc.getDestination(it.dest) : (it.dest as unknown[] | null);
          if (Array.isArray(dest) && dest[0]) page = (await doc.getPageIndex(dest[0] as never)) + 1;
        } catch {
          // A bookmark without a page still helps.
        }
        bookmarks.push({ title: it.title, page, depth });
        if (it.items?.length) await walk(it.items, depth + 1);
      }
    };
    await walk(((await doc.getOutline()) ?? []) as Item[], 0);
  } catch {
    // No bookmarks.
  }
  // The pages with the most figure on them, in page order; the rest are named so Claude can ask for them.
  const chosen = new Set([...scored].sort((a, b) => b.score - a.score).slice(0, figures).map((s) => s.page));
  const drawn: PdfRead["figures"] = [];
  for (const p of [...chosen].sort((a, b) => a - b)) {
    try {
      drawn.push({ page: p, image: await drawPage(doc, p) });
    } catch {
      // A page that can't be drawn is named as not attached.
    }
  }
  return { text, pages: doc.numPages, bookmarks, scan: !text.replace(/--- page \d+ ---/g, "").trim(), figures: drawn, moreFigures: scored.map((s) => s.page).filter((p) => !drawn.some((d) => d.page === p)) };
}

const SCAN_ERROR = "This PDF has no selectable text (it may be a scan). Take a photo or screenshot of the page instead.";

async function pdfText(file: File, limit = MAX_TEXT_CHARS): Promise<string> {
  const pdf = await readPdf(file, limit);
  if (pdf.scan) throw new Error(SCAN_ERROR);
  return pdf.text;
}

/**
 * Read a dropped, pasted or picked file into an attachment. With `keepAll`
 * (the boxes that keep course files), zips, videos and any other file are
 * accepted as they are and opened when the message is sent.
 */
export async function readAttachment(file: File, opts: { keepAll?: boolean } = {}): Promise<PendingAttachment> {
  // iPhone photos become JPEGs first, so Claude can see them (src/lib/heic.ts).
  if (isHeic(file.name, file.type)) {
    try {
      file = await asJpegIfHeic(file);
    } catch (e) {
      return { id: uid(), name: file.name || "photo", kind: "image", status: "error", error: e instanceof Error ? e.message : "This photo couldn't be opened." };
    }
  }
  const kind = kindOf(file);
  const cls = classify(file.name || "file", file.type);
  const base = { id: uid(), name: file.name || (kind === "image" ? "pasted image" : "file"), status: "ready" as const, file };
  if (cls === "office") {
    try {
      return { ...base, kind: "text", text: clip(officeText(file.name, new Uint8Array(await file.arrayBuffer()))) };
    } catch {
      return { ...base, kind: "text", status: "error", error: "This file couldn't be opened. Save it as PDF and try again." };
    }
  }
  // Boxes that keep course files read PDFs when the message is sent, one at a
  // time: reading dozens at once as they're dropped would freeze the page.
  if (opts.keepAll && kind === "pdf") return { ...base, kind, deferred: "pdf" };
  if (!kind) {
    if (opts.keepAll) return { ...base, kind: "text", deferred: cls };
    return {
      ...base,
      kind: "text",
      status: "error",
      error: cls === "zip" ? "Drop course zips in Organize: StudyDesk unpacks and keeps them there." : cls === "video" ? "Claude can't watch or listen to videos. Describe what happens in it instead." : "StudyDesk can't read this kind of file here. Save it as PDF, or drop it in Organize.",
    };
  }
  try {
    if (kind === "image") return { ...base, kind, blob: file, thumb: await thumbnail(file) };
    if (kind === "pdf") {
      const pdf = await readPdf(file, MAX_TEXT_CHARS, FIGURE_PAGES);
      if (pdf.scan && !pdf.figures.length) throw new Error(SCAN_ERROR);
      return {
        ...base,
        kind,
        text: pdf.scan ? undefined : clip(pdf.text),
        ...(pdf.figures.length ? { figureImages: pdf.figures.map((f) => f.image), figurePages: pdf.figures.map((f) => f.page), moreFigurePages: pdf.moreFigures } : {}),
      };
    }
    return { ...base, kind, text: clip(await file.text()) };
  } catch (e) {
    // A scan has no text: the boxes that keep course files keep it for the agent.
    if (opts.keepAll && kind === "pdf") return { ...base, kind, deferred: "pdf" };
    return { ...base, kind, status: "error", error: e instanceof Error ? e.message : "The file couldn't be read." };
  }
}

/**
 * A file's full readable text for keeping (course materials): PDFs page by
 * page with "--- page N ---" markers, up to `limit` characters.
 */
export async function readFullText(file: File, limit: number): Promise<{ text: string; cut: boolean; pages: number | null }> {
  const kind = kindOf(file);
  let text = kind === "pdf" ? await pdfText(file, limit) : await file.text();
  const pages = kind === "pdf" ? (text.match(/^--- page \d+ ---$/gm) ?? []).length : null;
  const cut = text.length > limit;
  if (cut) text = text.slice(0, limit);
  return { text, cut, pages };
}
