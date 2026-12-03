// The done screen's to-do list: what the setup run still needs from the
// student, boiled down so it can be worked through one item at a time.
// Pure, so it is tested; the questions themselves come from the setup run.

import { toDay } from "../mastery/days";
import type { Day } from "../mastery/types";
import { MAX_QUESTIONS } from "./setup";
import type { DraftCourse, SemesterDraft } from "./types";

export type TodoItem = {
  /** "upload", "conflicts" or "q-<courseId>"; ticked-off keys live in draft.todoDone. */
  key: string;
  title: string;
  /** Markdown, shown with select-to-reply. */
  body: string;
  /** The text put into the chat when the student starts this item. */
  chatPrompt: string;
  done: boolean;
  /**
   * The single questions or disagreements of this item, each ticked off
   * on its own (key "<item key>:<id>", also in draft.todoDone). The item is done
   * once every sub-item is, or when it is ticked as a whole.
   */
  subs?: TodoSub[];
};

export type TodoSub = { key: string; text: string; done: boolean };

/** A short, stable id for a sub-item's text, so a tick survives re-ordering. */
export function subId(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Builds an item with sub-items; the title, body and chat prompt name only what's still open. */
function withSubs(
  done: Set<string>,
  key: string,
  lines: string[],
  make: (open: string[], total: number) => { title: string; body: string; chatPrompt: string },
): TodoItem {
  const subs = lines.map((text) => {
    const k = `${key}:${subId(text)}`;
    return { key: k, text, done: done.has(k) || done.has(key) };
  });
  const open = subs.filter((x) => !x.done).map((x) => x.text);
  return { key, ...make(open.length ? open : lines, lines.length), done: done.has(key) || open.length === 0, subs };
}

/** A question that only asks for files: those are merged into one "upload" item. */
export const asksForFiles = (q: string) => /\b(upload|share|send)\b|\bsyllabus\b|LV-Beschreibung/i.test(q);

const label = (c: DraftCourse) => (c.short || c.name).trim();

/** Disagreements and questions shown per day, so the student is never handed a pile. */
export const ASKS_PER_DAY = 3;

type Ask = { key: string; sub: string; text: string; course: string; at: string };

/** Every disagreement and question, those of the course with the nearest exam or deadline first. */
function asksOf(draft: SemesterDraft, today: Day): Ask[] {
  return draft.courses
    .filter((c) => draft.results[c.id])
    .flatMap((c) => {
      const r = draft.results[c.id];
      const at = [...r.keyDates.map((k) => k.date), ...r.assignments.map((x) => x.dueAt)].filter((d) => d >= today).sort()[0] ?? "~";
      const ask = (key: string, text: string) => ({ key, sub: `${key}:${subId(text)}`, text, course: c.name, at });
      return [
        ...r.conflicts.map((t) => ask("conflicts", `**${label(c)}:** ${t}`)),
        ...r.questions.filter((q) => !asksForFiles(q)).slice(0, MAX_QUESTIONS).map((q) => ask(`q-${c.id}`, q)),
      ];
    })
    .sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
}

/**
 * Once per desk (draft.asksTrimmed): the open disagreements and questions,
 * for one call that keeps only what really needs the student. It clears
 * what setup asked before it asked only what's necessary.
 */
export function openAsks(draft: SemesterDraft, today: Day = toDay()): Ask[] {
  const done = new Set(draft.todoDone ?? []);
  return asksOf(draft, today).filter((a) => !done.has(a.key) && !done.has(a.sub));
}

export const trimPrompt = (asks: Ask[]) => `A student's study planner set up their courses and wrote these open items for them to check. "Disagreement" means a file contradicted what the student said and the student's word was used.

${asks.map((a, i) => `${i + 1}. ${a.course}: ${a.key === "conflicts" ? "disagreement: " : ""}${a.text.replace(/^\*\*[^*]*\*\*\s*/, "")}`).join("\n")}

Keep only the items that really need the student: a real contradiction on a date, the grading or what the course covers, or something the planner can't reasonably decide itself that changes what or when the student studies. Drop everything a sensible default covers. Reply with only the numbers to keep, separated by commas, or "none".`;

/** Ticks off every ask whose number isn't in Claude's reply, and marks the trim done. */
export function dropUnneeded(draft: SemesterDraft, asks: Ask[], reply: string): SemesterDraft {
  const keep = new Set((reply.match(/\d+/g) ?? []).map((n) => asks[+n - 1]?.sub));
  return { ...draft, asksTrimmed: true, todoDone: [...new Set([...(draft.todoDone ?? []), ...asks.filter((a) => !keep.has(a.sub)).map((a) => a.sub)])] };
}

export function setupTodo(draft: SemesterDraft, today: Day = toDay()): TodoItem[] {
  const done = new Set(draft.todoDone ?? []);
  // Must-ask for everyone, also desks set up before it existed; outside the daily limit.
  const items: TodoItem[] = [
    {
      key: "anki",
      title: "Do you use Anki?",
      body: "If you do, quests that teach vocabulary or other things to learn by heart come with a deck to import into Anki.",
      chatPrompt: "Next on your list: do you use Anki? If you do, quests that teach vocabulary or other things to learn by heart come with a deck you can import. You can change this any time.",
      done: draft.questSettings?.anki !== undefined || done.has("anki"),
    },
    {
      key: "place",
      title: "Where do you study?",
      body: "Your study times in the calendar then say where to go and what to open, like \"18:00, library: open part 1\". Deciding that ahead takes the decision away from your mood.",
      chatPrompt: "Next on your list: where do you usually study? A library, home, a café, maybe different places on different days. Your study times in the calendar will then say where to go and which part to open first.",
      done: done.has("place"),
    },
  ];
  // Things only the student can do (add_action): outside the daily limit, since they're usually tied to a date.
  for (const a of draft.actions ?? []) {
    const c = draft.courses.find((x) => x.id === a.courseId);
    const when = a.date ? `${a.date}${a.time ? ` ${a.time}` : ""}` : "";
    items.push({
      key: `act-${a.id}`,
      title: `${c ? `${label(c)}: ` : ""}${a.title}${when ? ` (${when})` : ""}`,
      body: [a.note, when && draft.calendarImportedAt && draft.calendarLive !== false && `It's in your calendar on ${when} too.`].filter(Boolean).join("\n\n") || "Tell StudyDesk once it's done.",
      chatPrompt: `Next on your list: ${a.title}${when ? ` (${when})` : ""}${c ? ` for ${c.name}` : ""}.${a.note ? ` ${a.note}` : ""} Tell me once it's done, or if it doesn't apply to you.`,
      done: done.has(`act-${a.id}`),
    });
  }
  const results = draft.courses.filter((c) => draft.results[c.id]);

  const needFiles = results.filter((c) => {
    const r = draft.results[c.id];
    return r.basis === "general" || r.questions.some(asksForFiles);
  });
  if (needFiles.length) {
    const names = needFiles.map(label).join(", ");
    items.push({
      key: "upload",
      title: `Add materials for ${needFiles.length} ${needFiles.length === 1 ? "course" : "courses"}`,
      body: `StudyDesk only guessed what **${names}** ${needFiles.length === 1 ? "covers" : "cover"}, or is missing sheets. Drop the course description with the weekly schedule and any current exercise sheets into the chat, and say which course each is for.`,
      chatPrompt: `Next on your list: materials. I only guessed what ${names} ${needFiles.length === 1 ? "covers" : "cover"}, or I'm missing sheets. Drop the course description (with the weekly schedule) and any current exercise sheets here, one course at a time, and tell me which course each file is for.`,
      done: done.has("upload"),
    });
  }

  // Deadlines whose sheet StudyDesk doesn't have (often found in the calendar): outside the daily limit, since they're due soon.
  const sheets = results.flatMap((c) => draft.results[c.id].assignments.filter((a) => !a.tasks.length && a.dueAt.slice(0, 10) >= today).map((a) => `**${label(c)}:** ${a.title}, due ${a.dueAt.replace("T", " ")}`));
  if (sheets.length)
    items.push(
      withSubs(done, "sheets", sheets, (open) => ({
        title: `${open.length} ${open.length === 1 ? "sheet" : "sheets"} StudyDesk doesn't have yet`,
        body: "Drop each sheet into the chat so a quest can work through it, or say if there's nothing to prepare.",
        chatPrompt: `Next on your list: sheets I know are due but don't have. Drop each one here (a file, photo or the text), or tell me if there's nothing to prepare:\n\n${open.map((l) => `- ${l}`).join("\n")}`,
      })),
    );

  // Files Claude put in a course without being sure; the Courses page asks about them too.
  const unsure = draft.uploads.filter((u) => u.courseUnsure && u.courseId);
  if (unsure.length) {
    const list = unsure.map((u) => `- ${u.fileName} → ${draft.courses.find((c) => c.id === u.courseId)?.name ?? "?"} (${u.courseUnsure})`).join("\n");
    items.push({
      key: "unsure",
      title: `${unsure.length} ${unsure.length === 1 ? "file" : "files"} StudyDesk isn't sure about`,
      body: `Say whether each belongs to the course it was put in:\n\n${list}`,
      chatPrompt: `Next on your list: files I wasn't sure about. Does each belong to the course I put it in?\n\n${list}`,
      done: done.has("unsure"),
    });
  }

  // Disagreements and questions, a few a day, nearest exam first. Exam dates
  // aren't listed: the Orchestrator checks each one in the two weeks before it.
  let left = ASKS_PER_DAY - Object.entries(draft.todoDoneOn ?? {}).filter(([k, d]) => k !== "anki" && k !== "place" && !k.startsWith("act-") && toDay(new Date(d)) === today && done.has(k)).length;
  const groups = new Map<string, string[]>();
  for (const x of asksOf(draft, today)) if (done.has(x.key) || done.has(x.sub) || left-- > 0) groups.set(x.key, [...(groups.get(x.key) ?? []), x.text]);

  for (const [key, lines] of groups) {
    if (key === "conflicts") {
      items.push(
        withSubs(done, key, lines, (open) => ({
          title: `${open.length} ${open.length === 1 ? "place where your files disagree" : "places where your files disagree"} with you`,
          body: "Your word was used. Say if the file was right instead.",
          chatPrompt: `Next on your list: where your files disagree with what you told me. I went with your word; tell me if a file was right instead:\n\n${open.map((l) => `- ${l}`).join("\n")}`,
        })),
      );
      continue;
    }
    const c = results.find((x) => `q-${x.id}` === key)!;
    items.push(
      withSubs(done, key, lines, (open, total) => ({
        title: `${label(c)}: ${open.length === total ? `${total} ${total === 1 ? "question" : "questions"}` : `${open.length} of ${total} questions left`}`,
        body: "Answer whatever you know, skip the rest.",
        chatPrompt: `Next on your list: ${c.name}. ${open.length === 1 ? "One question" : `${open.length} quick questions`}. Answer whatever you know, skip the rest:\n\n${open.map((q, i) => `${i + 1}. ${q}`).join("\n")}`,
      })),
    );
  }
  return items;
}

/** Every key Claude may tick: items and their sub-items. */
export function todoKeys(items: TodoItem[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of items) {
    out.set(t.key, t.title);
    for (const x of t.subs ?? []) out.set(x.key, x.text);
  }
  return out;
}

/** Courses whose answers or files changed since they were set up, so re-reading them would change something. */
export function staleCourses(draft: SemesterDraft): DraftCourse[] {
  return draft.courses.filter((c) => {
    const r = draft.results[c.id];
    if (!r) return false;
    return draft.uploads.some((u) => u.courseId === c.id && u.addedAt > r.finishedAt) || draft.facts.some((f) => f.courseId === c.id && f.addedAt > r.finishedAt);
  });
}
