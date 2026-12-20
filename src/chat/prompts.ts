import type { Attachment, Chat, Message, Note } from "./types";
import type { Turn } from "../platform/claude";
import type { LabeledImage } from "../lib/files";
import { GRAPH_RULE } from "../lib/graph";

/** Every tutor prompt (chat, review, side notes) carries this, so it never claims a change it didn't make. */
const HONEST = `You can't change the student's plan or data yourself. Only your tools can, and the page shows under your answer what they did, so never write that you passed on, saved or changed something. If they ask for a change no tool of yours makes, say so and tell them to ask in Organize.`;

const MAIN_RULES = `You are StudyDesk, a study assistant for high school and university students.
- Answer clearly and correctly at the student's level. Use Markdown. Use headings only for long answers.
- Write math with $...$ inline and $$...$$ for display formulas. Use only commands KaTeX supports (no \\SI, \\si, \\ce) and write \\% for a percent sign.
${GRAPH_RULE}
- The student can highlight any part of your answer and ask about it separately, so keep answers focused and don't end with offers like "let me know if you want more".
- If the student attached files or images, use them.`;

const NOTE_RULES = `You are StudyDesk, a study assistant for high school and university students.
The student highlighted a passage in the conversation below and asked a question about it.
Your answer appears in a small side note next to that passage, NOT in the main chat. So:
- Answer only the question about the highlighted passage, using the conversation as context.
- Be brief: usually 2 to 6 sentences, or a short list. A small example is fine when it helps.
- Don't restate the passage, don't continue the main conversation, don't greet.
- Use Markdown; write math with $...$ inline and $$...$$ for display formulas. Use only commands KaTeX supports (no \\SI, \\si, \\ce) and write \\% for a percent sign.
- A side note has room for one small graph at most: add it when the question is about a shape or change claim (why a function isn't differentiable there, where a limit goes), following this rule:
${GRAPH_RULE}`;

const MAX_PROMPT_CHARS = 180_000;

const pageList = (ps: number[]) => `${ps.length === 1 ? "page" : "pages"} ${ps.join(", ")}`;

/** Tells Claude which PDF pages it was shown as pictures, so it never guesses a figure it didn't see. Pure. */
export function figureNote(a: Attachment): string {
  if (!a.figurePages?.length) return "";
  const more = a.moreFigurePages?.length ? ` ${pageList(a.moreFigurePages)} also have figures but weren't attached: if you need one, ask the student for a screenshot of it.` : "";
  return `\n(${pageList(a.figurePages)} of this file ${a.figurePages.length === 1 ? "has a figure" : "have figures"}: they're attached as images when the list of attached images names them. If it doesn't, you can't see them: never guess what they show; ask the student to send the page again.${more})`;
}

/** Adds the list of attached images, this message's first, to the last turn, and splits the images for askClaude. Pure. */
export function withImages(turns: Turn[], now: LabeledImage[], earlier: LabeledImage[] = []): { turns: Turn[]; images: Blob[]; earlierImages: Blob[] } {
  const list = [...now.map((i) => `${i.label} (this message)`), ...earlier.map((i) => `${i.label} (sent earlier)`)];
  const out = list.length ? turns.map((t, i) => (i === turns.length - 1 ? { ...t, content: `${t.content}\n\nAttached images, in order:\n${list.map((l, k) => `${k + 1}. ${l}`).join("\n")}` } : t)) : turns;
  return { turns: out, images: now.map((i) => i.image), earlierImages: earlier.map((i) => i.image) };
}

export function messageContent(m: Message): string {
  let out = m.text;
  for (const a of m.attachments ?? []) {
    if (a.kind === "image") out += `\n\n[Image attached: ${a.name}]`;
    else if (a.text || a.figurePages?.length) out += `\n\n<file name="${a.name}">\n${a.text ?? "(a scan: no text)"}${figureNote(a)}\n</file>`;
  }
  return out.trim() || "(empty message)";
}

/** Turns for the main chat: standing rules, then the conversation, newest last. Oldest turns drop first. */
export function mainTurns(messages: Message[], rules: string = MAIN_RULES): Turn[] {
  const convo: Turn[] = messages
    .filter((m) => m.role === "user" || (m.text.trim() && !m.error))
    .map((m) => ({ role: m.role, content: messageContent(m) }));
  let size = convo.reduce((n, t) => n + t.content.length, 0);
  while (size > MAX_PROMPT_CHARS && convo.length > 1) size -= convo.shift()!.content.length;
  // The rules are a user turn, so the conversation may open with StudyDesk (e.g. a review chat's first message).
  return [{ role: "user", content: `${rules}\n\n${HONEST}` }, ...convo];
}

function transcript(chat: Chat, uptoMessageId: string, budget: number): string {
  const idx = chat.messages.findIndex((m) => m.id === uptoMessageId);
  const lines = chat.messages
    .slice(0, idx === -1 ? undefined : idx + 1)
    .filter((m) => m.text.trim())
    .map((m) => `${m.role === "user" ? "STUDENT" : "STUDYDESK"}:\n${messageContent(m)}`);
  let text = lines.join("\n\n");
  if (text.length > budget) text = "[…earlier conversation left out…]\n" + text.slice(-budget);
  return text;
}

function where(note: Note): string {
  const c = note.context;
  if (!c) return "";
  const parts = ["", "", "WHERE IT IS: the student highlighted this exact spot in the text above" + (c.section ? `, in the section "${c.section}"` : "") + "."];
  if (c.formula && c.formula !== note.label) parts.push(`They selected "${note.label}" inside the formula ${c.formula}.`);
  parts.push("Here is that part of the answer, with the highlighted text between ⟦ and ⟧:", "", c.excerpt, "", "The question is about that marked spot only. Don't guess between other places where the same words or numbers appear.");
  return parts.join("\n");
}

/** Turns for a side note: rules + conversation + highlighted passage, then the note's own back-and-forth. */
export function noteTurns(chat: Chat, note: Note): Turn[] {
  return passageNoteTurns(NOTE_RULES, `<conversation>\n${transcript(chat, note.messageId, 60_000)}\n</conversation>`, note);
}

/**
 * Side-note turns for any page: `rules`, then the page text the passage sits
 * in (`context`), the highlighted passage, and the note's own back-and-forth.
 */
export function passageNoteTurns(rules: string, context: string, note: Note): Turn[] {
  const head = `${rules}
${HONEST}

${context}

HIGHLIGHTED PASSAGE:
"""${note.label}"""${where(note)}`;
  const turns: Turn[] = [{ role: "user", content: head }];
  for (const t of note.turns) {
    if (t.role === "assistant" && (!t.text.trim() || t.error)) continue;
    turns.push({ role: t.role, content: t.role === "user" ? messageContent({ id: "", role: "user", text: t.text, attachments: t.attachments, createdAt: 0 }) : t.text });
  }
  return turns;
}

export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 48 ? line.slice(0, 46).trimEnd() + "…" : line || "New chat";
}

/** Asks for a chat's topic title from its first question and answer. */
export function titleTurns(question: string, answer: string): Turn[] {
  return [
    {
      role: "user",
      content: `Name this study chat for the student's list of recent chats: the topic in 2 to 6 words, specific enough to tell it apart from other chats on the same course (e.g. "Wärmemenge: spezifische Wärme", "Ratio test for series"). Use the language the student wrote in. Reply with the title only.

STUDENT:
${question.slice(0, 2000)}

STUDYDESK:
${answer.slice(0, 2000)}`,
    },
  ];
}

/** Claude's title reply as one clean line; "" when it's unusable, so the first-words title stays. */
export function cleanTitle(reply: string): string {
  const line = reply.trim().split("\n")[0].replace(/^(#+\s*|\*+|title:\s*)/i, "").replace(/\*+$/, "").replace(/^["'„“«]+|["'“”»]+$/g, "").replace(/[.]$/, "").trim();
  return line.length > 60 ? "" : line;
}
