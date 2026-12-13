import { useRef, useState } from "react";
import { FileIcon } from "../chat/FileIcon";
import { attachmentImages, readAttachment } from "../lib/files";
import { uid } from "../chat/types";
import { maxImages } from "../platform/claude";
import { picturesThatFit } from "./images";
import type { AnswerFile } from "./types";

// The answer box of one quest problem. Like every input in StudyDesk it takes
// typed text, pasted or dropped images, PDFs and text files. Unlike the chat
// box it keeps what was written until the part is handed in.

type Props = {
  id: string;
  text: string;
  files: AnswerFile[];
  disabled?: boolean;
  onText: (text: string) => void;
  /** New files, with the image bytes (kept in memory only, for grading). */
  onAddFile: (file: AnswerFile, blob?: Blob) => void;
  onRemoveFile: (id: string) => void;
  onActivity: () => void;
};

export function AnswerBox({ id, text, files, disabled, onText, onAddFile, onRemoveFile, onActivity }: Props) {
  const [over, setOver] = useState(false);
  const [reading, setReading] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Pictures already in this answer, counted ahead of re-renders while files are read.
  const pictures = useRef(0);
  pictures.current = files.filter((f) => f.kind === "image").length;

  const add = async (list: File[]) => {
    onActivity();
    const limit = await maxImages();
    for (const file of list) {
      const tmp = Math.random().toString(36).slice(2);
      setReading((r) => [...r, tmp]);
      readAttachment(file).then((a) => {
        setReading((r) => r.filter((x) => x !== tmp));
        if (a.status === "error") {
          setError(a.error ?? "That file couldn't be read.");
          return;
        }
        // A PDF's pages with drawings or handwriting are graded like photos of the work.
        const pages = a.kind === "pdf" ? attachmentImages([a]) : [];
        const fit = picturesThatFit(a.kind === "image" ? 1 : pages.length, pictures.current, limit);
        if (a.kind === "image" && !fit) {
          setError(`One answer can carry at most ${limit} pictures. Remove one to add ${a.name}.`);
          return;
        }
        pictures.current += fit;
        const missing = [...(a.figurePages?.slice(fit) ?? []), ...(a.moreFigurePages ?? [])].sort((x, y) => x - y);
        setError(
          !missing.length
            ? null
            : limit && pictures.current >= limit
            ? `${a.name}: one answer can carry at most ${limit} pictures, so pages ${missing.join(", ")} aren't in it. Remove pictures you don't need to make room.`
            : `${a.name}: only pages ${(a.figurePages ?? []).slice(0, fit).join(", ")} go with your answer as pictures. Add photos of pages ${missing.join(", ")} too.`,
        );
        onAddFile({ id: a.id, name: a.name, kind: a.kind, text: a.text, thumb: a.thumb }, a.blob);
        if (a.kind === "pdf") for (const p of pages.slice(0, fit)) onAddFile({ id: uid(), name: p.label, kind: "image" }, p.image);
      });
    }
  };

  return (
    <div
      className={"answer" + (over ? " is-over" : "") + (disabled ? " is-disabled" : "")}
      onDragOver={(e) => {
        if (disabled || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (disabled || !e.dataTransfer.files.length) return;
        e.preventDefault();
        setOver(false);
        add(Array.from(e.dataTransfer.files));
      }}
    >
      <textarea
        id={id}
        value={text}
        disabled={disabled}
        rows={4}
        placeholder="Write your answer, or paste or drop a photo of your work"
        aria-label="Your answer"
        onFocus={onActivity}
        onChange={(e) => {
          onActivity();
          onText(e.target.value);
        }}
        onPaste={(e) => {
          const pasted = Array.from(e.clipboardData.files);
          if (pasted.length) {
            if (!e.clipboardData.getData("text/plain")) e.preventDefault();
            add(pasted);
          }
        }}
      />
      <div className="answer-foot">
        {files.map((f) => (
          <span key={f.id} className="file-chip" title={f.name}>
            {f.thumb ? <img src={f.thumb} alt="" /> : <FileIcon kind={f.kind} />}
            <span className="file-name">{f.name}</span>
            {!disabled && (
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onRemoveFile(f.id)}>
                ×
              </button>
            )}
          </span>
        ))}
        {reading.length > 0 && <span className="answer-note">Reading file…</span>}
        {error && <span className="answer-note is-error">{error}</span>}
        {!disabled && (
          <label className="mini-btn">
            Attach photo or file
            <input
              className="file-pick"
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,.heic,.heif,application/pdf,text/*,.md,.tex"
              onChange={(e) => {
                add(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </label>
        )}
      </div>
    </div>
  );
}
