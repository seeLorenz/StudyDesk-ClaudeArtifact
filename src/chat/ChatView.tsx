import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSentToTop } from "./useSentToTop";
import type { Chat, Message, Note, NoteTurn } from "./types";
import { markLast, uid } from "./types";
import { MessageRow } from "./MessageRow";
import { InputBox } from "./InputBox";
import { SelectionReply } from "./SelectionReply";
import { askClaude, failure, type AskError } from "../platform/claude";
import { tutorTools } from "../orchestrator/passOn";
import { cleanTitle, mainTurns, noteTurns, titleFrom, titleTurns, withImages } from "./prompts";
import { attachmentImages, storedAttachment, type LabeledImage, type PendingAttachment } from "../lib/files";
import { RECALL_IMAGES } from "../lib/keep";
import type { Anchor } from "../lib/highlight";

type Props = {
  initial: Chat;
  save: (chat: Chat) => Promise<void>;
  onSaveError: (message: string) => void;
  /** Standing instructions for Claude in this chat; defaults to the general study assistant. */
  rules?: string;
  placeholder?: string;
  /** A question to send as soon as the chat opens (handed over from the StudyDesk chat). */
  autoSend?: string;
  /** Example questions for the empty chat (the nightly run's, for the student's courses). */
  starters?: string[];
};

const STARTERS = [
  "Explain the difference between mitosis and meiosis",
  "Walk me through solving 2x² − 8x + 6 = 0",
  "What caused the French Revolution? Keep it to the main causes",
];

export function ChatView({ initial, save, onSaveError, rules, placeholder, autoSend, starters }: Props) {
  const [chat, setChat] = useState<Chat>(initial);
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [busyNoteId, setBusyNoteId] = useState<string | null>(null);
  const mainCtl = useRef<AbortController | null>(null);
  const noteCtl = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [dropped, setDropped] = useState<File[] | null>(null);
  const [dragging, setDragging] = useState(false);
  // The pictures sent with each message, kept while the chat is open so later questions can attach them again.
  const sentImages = useRef(new Map<string, LabeledImage[]>());
  /** The newest pictures from the messages up to `uptoId` (all when absent), as many as fit next to `now`. */
  const earlierImages = (now: LabeledImage[], uptoId?: string) => {
    const ms = chatRef.current.messages;
    const end = uptoId ? ms.findIndex((m) => m.id === uptoId) + 1 : ms.length;
    return ms.slice(0, end || ms.length).reverse().flatMap((m) => sentImages.current.get(m.id) ?? []).slice(0, Math.max(0, RECALL_IMAGES - now.length));
  };

  const persist = useCallback(() => {
    const c = chatRef.current;
    if (!c.messages.length) return;
    save(c).catch((e) => onSaveError(e instanceof Error ? e.message : "Your chat couldn't be saved."));
  }, [save, onSaveError]);

  const update = (fn: (c: Chat) => Chat) => {
    setChat((c) => {
      const next = fn(c);
      chatRef.current = next;
      return next;
    });
  };
  const patchMessage = (id: string, patch: Partial<Message>) =>
    update((c) => ({ ...c, messages: c.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) }));
  const patchNote = (id: string, fn: (n: Note) => Note) => update((c) => ({ ...c, notes: c.notes.map((n) => (n.id === id ? fn(n) : n)) }));
  const setLastNoteTurn = (id: string, patch: Partial<NoteTurn>) =>
    patchNote(id, (n) => ({ ...n, turns: n.turns.map((t, i) => (i === n.turns.length - 1 ? { ...t, ...patch } : t)) }));

  // A sent message moves to the top of the view, and the answer comes in below it.
  const lastSent = [...chat.messages].reverse().find((m) => m.role === "user")?.id;
  const { tail, tailRef } = useSentToTop(scrollRef, lastSent);

  // A title that arrives after the chat was closed (or deleted) is dropped, so it can't save the chat again.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const autoSent = useRef(false);
  useEffect(() => {
    if (autoSend && !autoSent.current && !chatRef.current.messages.length) {
      autoSent.current = true;
      void sendMain(autoSend, []);
    }
    // Runs once, when the chat opens with a handed-over question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function sendMain(text: string, attachments: PendingAttachment[]) {
    const now = Date.now();
    const userMsg: Message = {
      id: uid(),
      role: "user",
      text,
      createdAt: now,
      attachments: attachments.map(storedAttachment),
    };
    const reply: Message = { id: uid(), role: "assistant", text: "", createdAt: now + 1 };
    update((c) => ({
      ...c,
      title: c.messages.length ? c.title : titleFrom(text || attachments[0]?.name || "New chat"),
      updatedAt: now,
      messages: [...c.messages, userMsg, reply],
    }));
    setGeneratingId(reply.id);
    const ctl = new AbortController();
    mainCtl.current = ctl;
    const pics = attachmentImages(attachments);
    const earlier = earlierImages(pics);
    sentImages.current.set(userMsg.id, pics);
    try {
      const { turns, images, earlierImages: again } = withImages(mainTurns(chatRef.current.messages.filter((m) => m.id !== reply.id), rules), pics, earlier);
      const tools = await tutorTools(rules ? "the mistake review" : `the Ask chat "${chatRef.current.title}"`, (line) =>
        update((c) => ({ ...c, messages: c.messages.map((m) => (m.id === reply.id ? { ...m, marks: [...(m.marks ?? []), line] } : m)) })),
      );
      const answer = await askClaude(turns, { signal: ctl.signal, images, earlierImages: again, tools, onText: (t) => patchMessage(reply.id, { text: t }) });
      patchMessage(reply.id, { text: answer });
    } catch (e) {
      const err = e as AskError;
      patchMessage(reply.id, { text: err.text ?? chatRef.current.messages.find((m) => m.id === reply.id)?.text ?? "", ...failure(err) });
    } finally {
      setGeneratingId(null);
      mainCtl.current = null;
      update((c) => ({ ...c, updatedAt: Date.now() }));
      persist();
    }
    if (!rules && !chatRef.current.named) void nameChat();
  }

  /** Ask chats get a topic title from their first answered question; a skipped or failed try waits for the next answer. */
  async function nameChat() {
    const ms = chatRef.current.messages;
    const i = ms.findIndex((m) => m.role === "assistant" && m.text.trim() && !m.error);
    const q = ms.slice(0, i).find((m) => m.role === "user");
    if (i < 0 || !q) return;
    const title = cleanTitle(await askClaude(titleTurns(q.text || q.attachments?.[0]?.name || "", ms[i].text), { background: true }).catch(() => ""));
    if (!title || !alive.current) return;
    update((c) => ({ ...c, title, named: true }));
    persist();
  }

  async function runNote(noteId: string, files: PendingAttachment[]) {
    const note = chatRef.current.notes.find((n) => n.id === noteId);
    if (!note) return;
    noteCtl.current?.abort();
    const ctl = new AbortController();
    noteCtl.current = ctl;
    setBusyNoteId(noteId);
    try {
      const now = attachmentImages(files);
      const { turns, images, earlierImages: again } = withImages(noteTurns(chatRef.current, note), now, earlierImages(now, note.messageId));
      const tools = await tutorTools("a side note in an Ask chat", (line) => patchNote(noteId, (n) => markLast(n, line)));
      const answer = await askClaude(turns, { signal: ctl.signal, images, earlierImages: again, tools, onText: (t) => setLastNoteTurn(noteId, { text: t }) });
      setLastNoteTurn(noteId, { text: answer });
    } catch (e) {
      const err = e as AskError;
      setLastNoteTurn(noteId, { ...(err.text !== undefined ? { text: err.text } : {}), ...failure(err) });
    } finally {
      if (noteCtl.current === ctl) {
        noteCtl.current = null;
        setBusyNoteId(null);
      }
      update((c) => ({ ...c, updatedAt: Date.now() }));
      persist();
    }
  }

  function askAboutPassage(messageId: string, anchor: Anchor, question: string, files: PendingAttachment[]) {
    const note: Note = {
      id: uid(),
      messageId,
      quote: anchor.quote,
      label: anchor.label,
      nth: anchor.nth,
      ...(anchor.context ? { context: anchor.context } : {}),
      collapsed: false,
      createdAt: Date.now(),
      turns: [{ role: "user", text: question || "Explain this passage.", attachments: files.map(storedAttachment) }, { role: "assistant", text: "" }],
    };
    // Asking about a new passage tucks the other open notes of that message away.
    update((c) => ({ ...c, notes: [...c.notes.map((n) => (n.messageId === messageId ? { ...n, collapsed: true } : n)), note] }));
    void runNote(note.id, files);
  }

  const followUp = useCallback((noteId: string, question: string, files: PendingAttachment[]) => {
    patchNote(noteId, (n) => ({
      ...n,
      collapsed: false,
      turns: [...n.turns, { role: "user", text: question, attachments: files.map(storedAttachment) }, { role: "assistant", text: "" }],
    }));
    void runNote(noteId, files);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleNote = useCallback(
    (id: string, open?: boolean) => {
      patchNote(id, (n) => ({ ...n, collapsed: open === undefined ? !n.collapsed : !open }));
      persist();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [persist],
  );
  const deleteNote = useCallback(
    (id: string) => {
      if (busyNoteId === id) noteCtl.current?.abort();
      update((c) => ({ ...c, notes: c.notes.filter((n) => n.id !== id) }));
      persist();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [persist, busyNoteId],
  );
  const stopNote = useCallback(() => noteCtl.current?.abort(), []);

  // Number notes in the order they were made, per chat.
  const notesByMessage = useMemo(() => {
    const map = new Map<string, Array<{ note: Note; number: number }>>();
    [...chat.notes]
      .sort((a, b) => a.createdAt - b.createdAt)
      .forEach((note, i) => {
        const list = map.get(note.messageId) ?? [];
        list.push({ note, number: i + 1 });
        map.set(note.messageId, list);
      });
    return map;
  }, [chat.notes]);
  const empty: Array<{ note: Note; number: number }> = useMemo(() => [], []);

  return (
    <div
      className={"chat" + (dragging ? " is-dragging" : "")}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        setDropped(Array.from(e.dataTransfer.files));
      }}
    >
      <div
        className="scroll"
        ref={scrollRef}
        data-select-scope=""
      >
        {chat.messages.length === 0 ? (
          <div className="empty">
            <h1>What are you studying?</h1>
            <p>
              Ask a question, or paste a screenshot, PDF or your notes. When something in an answer is unclear,
              <strong> select it and press Reply</strong>. The answer opens in a side note, so the main chat stays clean.
            </p>
            <div className="starters">
              {(starters?.length ? starters : STARTERS).map((s) => (
                <button key={s} type="button" onClick={() => sendMain(s, [])}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="thread">
            {chat.messages.map((m) => (
              <MessageRow
                key={m.id}
                message={m}
                notes={notesByMessage.get(m.id) ?? empty}
                generating={generatingId === m.id}
                busyNoteId={busyNoteId}
                onToggleNote={toggleNote}
                onDeleteNote={deleteNote}
                onFollowUp={followUp}
                onStopNote={stopNote}
              />
            ))}
            <div ref={tailRef} style={{ height: tail }} aria-hidden="true" />
          </div>
        )}
      </div>
      <div className="composer-wrap">
        <div className="composer">
          <InputBox
            id="composer-text"
            placeholder={placeholder ?? "Ask anything, or paste a screenshot or notes"}
            busy={generatingId !== null}
            onSend={sendMain}
            onStop={() => mainCtl.current?.abort()}
            dropped={dropped}
            onDroppedHandled={() => setDropped(null)}
            autoFocus={chat.messages.length === 0}
          />
        </div>
        <p className="hint">Select text in an answer to ask about it in a side note.</p>
      </div>
      <SelectionReply scope={scrollRef} disabled={false} onAsk={askAboutPassage} />
      {dragging && <div className="drop-overlay">Drop files to attach them</div>}
    </div>
  );
}
