import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { anchorFromRange, passageContext, type Anchor } from "../lib/highlight";
import { InputBox } from "./InputBox";
import type { PendingAttachment } from "../lib/files";

type Pending = { messageId: string; anchor: Anchor; rect: DOMRect; range: Range };

type Props = {
  /** The scrolling chat area: selections are only picked up inside it. */
  scope: React.RefObject<HTMLElement>;
  disabled: boolean;
  onAsk: (messageId: string, anchor: Anchor, question: string, attachments: PendingAttachment[]) => void;
};

/** Opens the StudyDesk (Orchestrator) chat with the selected text quoted. */
export function askStudyDesk(quote: string) {
  window.dispatchEvent(new CustomEvent("studydesk:ask", { detail: { quote: quote.trim().slice(0, 600) } }));
}

const supportsHighlights = typeof CSS !== "undefined" && "highlights" in CSS;

/**
 * The floating "Reply" button that appears over selected text in Claude's
 * answers, and the small question box it turns into.
 */
export function SelectionReply({ scope, disabled, onAsk }: Props) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [asking, setAsking] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    const read = () => {
      if (asking) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return setPending(null);
      const range = sel.getRangeAt(0);
      const startBody = (range.startContainer.nodeType === 1 ? (range.startContainer as Element) : range.startContainer.parentElement)?.closest<HTMLElement>("[data-selectable]");
      const endBody = (range.endContainer.nodeType === 1 ? (range.endContainer as Element) : range.endContainer.parentElement)?.closest<HTMLElement>("[data-selectable]");
      if (!startBody || startBody !== endBody || !scope.current?.contains(startBody)) return setPending(null);
      // A page can nest another selection area (e.g. a chat inside the quest page); each handles its own.
      const owner = startBody.closest("[data-select-scope]");
      if (owner && owner !== scope.current) return setPending(null);
      const inNote = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest(".note-host");
      if (inNote(range.startContainer) || inNote(range.endContainer)) return setPending(null);
      const found = anchorFromRange(startBody, range);
      if (!found) return setPending(null);
      const anchor = { ...found, context: passageContext(startBody, range) };
      setPending({ messageId: startBody.dataset.msgBody!, anchor, rect: range.getBoundingClientRect(), range: range.cloneRange() });
    };
    const onChange = () => {
      clearTimeout(timer);
      timer = window.setTimeout(read, 120);
    };
    document.addEventListener("selectionchange", onChange);
    const onScroll = () => !asking && setPending(null);
    const scroller = scope.current;
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", onChange);
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [asking, scope]);

  // Keep the passage visibly marked while the selection is replaced by the input's focus.
  useEffect(() => {
    if (!supportsHighlights) return;
    const reg = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;
    if (asking && pending) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      reg.set("sd-pending", new (window as any).Highlight(pending.range));
    } else reg.delete("sd-pending");
    return () => void reg.delete("sd-pending");
  }, [asking, pending]);

  useEffect(() => {
    if (!asking) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [asking]);

  function close() {
    setAsking(false);
    setPending(null);
  }

  if (!pending || disabled) return null;

  const coarse = window.matchMedia?.("(pointer: coarse)").matches;
  const r = pending.rect;
  const width = asking ? Math.min(420, window.innerWidth - 32) : 232;
  const left = Math.max(16, Math.min(window.innerWidth - width - 16, r.left + r.width / 2 - width / 2));
  // On touch screens the system's own copy menu sits above the selection, so go below it.
  // The question box opens under the selected text, so the passage stays readable,
  // unless there's no room left below it on screen; then it opens above.
  const roomBelow = window.innerHeight - r.bottom;
  const below = asking ? roomBelow >= 160 || r.top < 160 : coarse || r.top < 72;
  const style: React.CSSProperties = below ? { left, top: r.bottom + 10, width } : { left, bottom: window.innerHeight - r.top + 10, width };

  // Rendered on <body>: a page wrapper with a transform (e.g. the quest page's
  // fade-in) would otherwise pin this "fixed" box to itself instead of the
  // screen, so on a scrolled page the question box opened out of sight.
  return createPortal(
    <div className={"sel-pop" + (asking ? " is-asking" : "")} style={style} ref={boxRef} role="dialog" aria-label="Ask about the selected text">
      {asking ? (
        <InputBox
          id="selection-question"
          placeholder="Ask about this passage"
          compact
          tone="dark"
          autoFocus
          sendLabel="Ask"
          onSend={(text, files) => {
            onAsk(pending.messageId, pending.anchor, text, files);
            window.getSelection()?.removeAllRanges();
            close();
          }}
        />
      ) : (
        <span className="sel-actions">
          <button
            type="button"
            className="reply-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAsking(true)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6.5 4L3 7.5 6.5 11M3.5 7.5H9a4 4 0 014 4V12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Reply
          </button>
          <button
            type="button"
            className="reply-btn"
            title="Tell Organize about this (change a date, plan, homework…)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              askStudyDesk(pending.anchor.label);
              window.getSelection()?.removeAllRanges();
              close();
            }}
          >
            Organize
          </button>
        </span>
      )}
    </div>,
    document.body,
  );
}
