// The daily digest: a few facts about the student's StudyDesk for a device of
// their own (a Raspberry Pi's morning overview, a phone widget). design/digest.md.
//
// Built at the end of each nightly run, encrypted to the device's public key
// (seal.ts) and pushed to a private GitHub repository the student chose. Pure.

import { addDays } from "../mastery/days";
import type { Day } from "../mastery/types";
import type { SemesterDraft } from "../onboarding/types";
import { setupTodo } from "../onboarding/todo";
import { questCourseNames } from "../quests/plan";
import type { QuestRecord, Semester } from "../quests/types";
import type { CalendarWant } from "../quests/times";
import { RELEASE_REPO } from "../updates/version";

/** Where the student wants the digest (profile.digest), set through the StudyDesk chat. */
export type DigestSettings = { repo: string; publicKey: string };

export const DIGEST_FILE = "digest.json";

/** What the student sets up once, for the StudyDesk chat to walk them through. Tokens never go into the chat. */
export const DIGEST_SETUP = `Setup, once, step by step: (1) a private GitHub repository, for example studydesk-digest; (2) a fine-grained GitHub token for only that repository with Contents read and write, added in their StudyDesk cloud environment at claude.ai/code (the gear beside the environment) as a network secret for api.github.com, or if that isn't offered as the environment variable STUDYDESK_DIGEST_TOKEN; (3) on the device, the script https://github.com/${RELEASE_REPO}/blob/main/tools/digest.py (Python 3 with "pip install cryptography"): "python3 digest.py keygen" prints the public key to give you; (4) a second token for the device, same repository, Contents read-only, as GITHUB_TOKEN for "python3 digest.py fetch owner/name". Tell them never to paste a token into the chat.`;
const AHEAD_DAYS = 14;
const PAST_DAYS = 7;

/** How one quest went. Honest by count: a quest nobody touched says 0 handed in, never "done". */
export type QuestTally = { date: Day; courses: string; parts: number; handedIn: number; dismissed: number; problems: number; graded: number; solved: number };

export type Digest = {
  v: 1;
  /** When this night's run made it (ISO). A stale one means the nightly run didn't run since. */
  generatedAt: string;
  /** The night's date in the student's time zone. */
  day: Day;
  /** Tonight's log, as the student sees it in StudyDesk. */
  log: string[];
  /** The last 7 days' quests, oldest first. */
  quests: QuestTally[];
  tomorrow: { date: Day; courses: string; minutes: number; parts: string[]; times: Array<{ start: string; end: string; place?: string }> } | null;
  /** Homework, exams, quizzes and the student's own to-dos in the next 14 days, soonest first. */
  ahead: Array<{ date: Day; time?: string; kind: "homework" | "exam" | "quiz" | "todo"; course: string; title: string; noSheet?: true }>;
  /** Open items on Organize's To do. */
  todo: string[];
};

/** "owner/name" and a base64 X25519 public key (32 bytes); null when either is off. Pure, used by the chat's set_digest. */
export function digestProblem(repo: string, publicKey: string): string | null {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return "repo must look like owner/name";
  try {
    if (atob(publicKey.trim()).length !== 32) return "publicKey must be the device's 32-byte public key in base64 (from the digest script's keygen)";
  } catch {
    return "publicKey isn't base64";
  }
  return null;
}

export function tally(r: QuestRecord, semester: Pick<Semester, "courses">): QuestTally {
  const dismissed = r.progress.dismissed ?? [];
  const problems = r.quest.parts.flatMap((p) => (p.kind === "learn" || dismissed.includes(p.id) ? [] : p.problems));
  const verdicts = problems.map((q) => r.progress.work[q.id]?.verdict);
  return {
    date: r.quest.date,
    courses: questCourseNames(semester, r.quest),
    parts: r.quest.parts.length,
    // Dismissed parts count as handed in for finishing the quest, not here.
    handedIn: r.progress.handedIn.filter((id) => !dismissed.includes(id)).length,
    dismissed: dismissed.length,
    problems: problems.length,
    graded: verdicts.filter(Boolean).length,
    solved: verdicts.filter((v) => v === "solved").length,
  };
}

export function buildDigest(o: { now: number; today: Day; log: string[]; records: QuestRecord[]; semester: Semester | null; draft: SemesterDraft | null; tomorrow: QuestRecord | null; want: CalendarWant | null }): Digest {
  const { today, semester } = o;
  const until = addDays(today, AHEAD_DAYS);
  const from = addDays(today, -(PAST_DAYS - 1));
  const sem = semester ?? { courses: [] };
  const name = (id: string | null) => sem.courses.find((c) => c.id === id)?.name ?? "";
  const soon = (d: Day) => d > today && d <= until;
  const ahead: Digest["ahead"] = [
    ...(semester?.assignments ?? []).filter((a) => soon(a.dueAt.slice(0, 10))).map((a) => ({ date: a.dueAt.slice(0, 10), time: a.dueAt.slice(11, 16) || undefined, kind: "homework" as const, course: name(a.courseId), title: a.title, ...(!a.tasks.length && { noSheet: true as const }) })),
    ...(semester?.keyDates ?? []).filter((k) => soon(k.date)).map((k) => ({ date: k.date, kind: k.kind, course: name(k.courseId), title: k.title })),
    ...(o.draft?.actions ?? []).filter((a) => a.date && soon(a.date) && !o.draft!.todoDone?.includes(`act-${a.id}`)).map((a) => ({ date: a.date!, time: a.time ?? undefined, kind: "todo" as const, course: name(a.courseId), title: a.title })),
  ];
  ahead.sort((x, y) => (`${x.date}${x.time ?? ""}` < `${y.date}${y.time ?? ""}` ? -1 : 1));
  const t = o.tomorrow?.quest;
  return {
    v: 1,
    generatedAt: new Date(o.now).toISOString(),
    day: today,
    log: o.log,
    quests: o.records
      .filter((r) => !r.progress.replacedAt && r.quest.date >= from && r.quest.date <= today)
      .sort((a, b) => (a.quest.date < b.quest.date ? -1 : 1))
      .map((r) => tally(r, sem)),
    tomorrow: t
      ? { date: t.date, courses: questCourseNames(sem, t), minutes: t.plannedMinutes, parts: t.parts.map((p) => p.title), times: (o.want?.questId === t.id ? o.want.entries : []).map((e) => ({ start: e.start, end: e.end, ...(e.location && { place: e.location }) })) }
      : null,
    ahead,
    todo: o.draft ? setupTodo(o.draft, today).filter((x) => !x.done).map((x) => x.title.replace(/\*\*/g, "")) : [],
  };
}
