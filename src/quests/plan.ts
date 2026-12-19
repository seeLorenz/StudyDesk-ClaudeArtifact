// Plans one day's quest in plain code: which skills, which homework tasks,
// how many minutes. Claude only writes the text afterwards (write.ts).
// design/quest-creation.md and design/grading-and-mastery.md, "Main design
// choices" 5 to 7.

import { CONFIG } from "../mastery/config";
import { addDays, daysBetween } from "../mastery/days";
import { isRequired } from "../mastery/mastery";
import { dueSkills, replay } from "../mastery/replay";
import { expectedMinutes, questBudget, slownessFactor } from "../mastery/timing";
import type { Attempt, Day, ReviewItem, Skill, SkillState } from "../mastery/types";
import { ankiMinutes, applyQuestSettings, QUEST_CONFIG, partMinutes } from "./config";
import type { Reading } from "./reading";
import type { Assignment, AssignmentTask, Focus, KeyDate, ProblemPart, Quest, QuestProblem, Semester, TimetableEntry } from "./types";

export type PlanInput = {
  semester: Semester;
  today: Day;
  /** Local time now, "YYYY-MM-DDTHH:MM", to tell which deadlines have passed. */
  nowLocal: string;
  attempts: Attempt[];
  reviews: ReviewItem[];
  /** Assignment tasks already handed in through a quest. */
  doneTaskIds: Set<string>;
  /** Fundamentals a recent grading named as the cause of a wrong answer. They go first. */
  blockerSkillIds: string[];
  /** Plan this course instead of the most urgent one. */
  courseId?: string;
  /** Minutes to plan instead of the computed budget (e.g. the student asks for a quest on a rest day). */
  budgetOverride?: number;
  questId?: string;
  /** Minutes already taken today according to the student's calendar, when it's connected. */
  calendarBusyMinutes?: number;
  /** Cards per skill in the student's Anki decks, when Anki is on (anki.ts). Those skills become deck tests with an Anki step first. */
  deckSizes?: Map<string, number>;
  /** The student's reading rate and reading minutes per day (reading.ts). */
  reading?: Reading;
};

export type PlanResult =
  | { kind: "quest"; quest: Quest }
  | { kind: "no_time"; freeMinutes: number; goalMinutes: number }
  | { kind: "nothing_to_do"; courseId: string };

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export function weekdayOf(day: Day): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function busyMinutes(timetable: TimetableEntry[], weekday: number): number {
  return timetable.filter((t) => t.weekday === weekday).reduce((s, t) => s + Math.max(0, minutesOf(t.end) - minutesOf(t.start)), 0);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Wednesday 11:00", or "today 11:00" / "tomorrow 11:00". */
export function formatDue(dueAt: string, today: Day): string {
  const [day, time] = dueAt.split("T");
  const diff = daysBetween(today, day);
  const when = diff === 0 ? "today" : diff === 1 ? "tomorrow" : WEEKDAYS[weekdayOf(day)];
  return time ? `${when} ${time}` : when;
}

const known = (st: SkillState | undefined) => st?.stage === "mastered" || st?.stage === "retained";
/** Never tried, or forgotten: needs an explanation, not just a problem. */
const needsTeaching = (st: SkillState | undefined) => !st || st.stage === "new" || st.stage === "lapsed";

const openTasks = (a: Assignment, done: Set<string>) => a.tasks.filter((t) => !done.has(t.id));

/** Open homework due after now (one due this very minute is past) up to the lookahead (or `days`), most urgent first. One without tasks (sheet not in StudyDesk yet) stays open until it's due. */
export function upcomingAssignments(semester: Semester, today: Day, nowLocal: string, done: Set<string>, courseId?: string, days = QUEST_CONFIG.assignmentLookaheadDays): Assignment[] {
  const until = addDays(today, days);
  return semester.assignments
    .filter((a) => (!courseId || a.courseId === courseId) && a.dueAt > nowLocal && a.dueAt.slice(0, 10) <= until)
    .filter((a) => !a.tasks.length || openTasks(a, done).length > 0)
    .sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
}

/**
 * Exams and quizzes in the next week. One without a skill list covers every
 * skill of its course the student's target grade needs.
 */
function examsSoon(semester: Semester, today: Day): KeyDate[] {
  const until = addDays(today, CONFIG.examCheckWindowDays);
  return semester.keyDates
    .filter((k) => k.date >= today && k.date <= until)
    .map((k) => {
      const target = semester.targets.find((t) => t.courseId === k.courseId);
      const ids = k.skillIds.length ? new Set(k.skillIds) : null;
      const skillIds = semester.skills
        .filter((s) => s.courseId === k.courseId && (!ids || ids.has(s.id)) && (!target || isRequired(s, target)))
        .map((s) => s.id);
      return { ...k, skillIds };
    });
}

/** The student's one-course focus, while it runs. */
export function focusNow(semester: Semester, today: Day): Focus | null {
  const f = semester.focus;
  return f && today <= f.until && semester.courses.some((c) => c.id === f.courseId) ? f : null;
}

/**
 * The course that needs today's quest most. A focus the student set wins. Homework that can't wait
 * (urgentHomework) wins if it's due before the exam; otherwise the exam with the most open
 * skills per day left; otherwise the earliest homework, else the first course.
 */
function pickCourse(input: PlanInput, exam: KeyDate | undefined, urgent: Set<string>): string {
  if (input.courseId) return input.courseId;
  const focus = focusNow(input.semester, input.today);
  if (focus) return focus.courseId;
  const all = upcomingAssignments(input.semester, input.today, input.nowLocal, input.doneTaskIds, undefined, QUEST_CONFIG.slackCheckDays);
  const pressing = all.find((a) => urgent.has(a.id));
  if (exam && !(pressing && pressing.dueAt.slice(0, 10) < exam.date)) return exam.courseId;
  return (pressing ?? upcomingAssignments(input.semester, input.today, input.nowLocal, input.doneTaskIds)[0])?.courseId ?? input.semester.courses[0].id;
}

/** A day's study minutes: the goal minus lectures (today: the live calendar too), sized by recent pace. */
function dayBudget(input: PlanInput, day: Day) {
  const weekday = weekdayOf(day);
  // A day off (set through the Orchestrator) has no study time.
  const goal = input.semester.daysOff?.includes(day) ? 0 : input.semester.studyGoal[weekday] ?? 0;
  const fixedBusy = busyMinutes(input.semester.timetable, weekday);
  // Today's calendar is the live source; the weekly timetable covers lectures that aren't in it.
  const busy = day === input.today && input.calendarBusyMinutes !== undefined ? Math.max(input.calendarBusyMinutes, fixedBusy) : fixedBusy;
  return { goal, busy, ...questBudget(goal, busy, input.attempts, input.today, input.reading?.minutesByDay) };
}

/**
 * Homework that needs work today. Homework is done one sheet at a time, earliest deadline first, so a
 * later sheet normally waits its turn. It can't wait when it's due within a couple of days, or when
 * the slack check says waiting would make it late: the expected time of its open tasks, and of the
 * lessons and checks they bring (as addHomework plans them, each skill once), plus every earlier
 * sheet's is more than the study time from tomorrow to the day before it's due. Then the earlier
 * sheets can't wait either, since they come first.
 */
export function urgentHomework(input: PlanInput): Set<string> {
  const { semester, today, attempts } = input;
  applyQuestSettings(semester.questSettings); // the student's lesson length, also when Organize asks
  const byId = new Map(semester.skills.map((s) => [s.id, s]));
  const slowness = slownessFactor(semester.skills, attempts);
  const { states } = replay(semester.skills, attempts, input.reviews);
  const exp = (s: Skill) => expectedMinutes(s, attempts, slowness);
  // A lesson: reading (none for a skill with an Anki deck: it becomes a test) and a short problem.
  const lesson = (s: Skill) => (input.deckSizes?.get(s.id) ? 0 : QUEST_CONFIG.lesson.readMinutes) + exp(s) * QUEST_CONFIG.lesson.problemShare;
  const taught = new Set<string>();
  const out = new Set<string>();
  const earlier: string[] = [];
  let need = 0;
  let free = 0;
  let day = addDays(today, 1);
  for (const a of upcomingAssignments(semester, today, input.nowLocal, input.doneTaskIds, undefined, QUEST_CONFIG.slackCheckDays)) {
    const due = a.dueAt.slice(0, 10);
    for (; day < due; day = addDays(day, 1)) free += dayBudget(input, day).budgetMinutes;
    for (const t of openTasks(a, input.doneTaskIds)) {
      const sk = byId.get(t.skillId);
      if (!sk) continue;
      need += exp(sk);
      // Unknown prerequisites: a fundamental gets a quick check, any other a lesson; then the task's own lesson.
      for (const id of [...sk.prereqSkillIds, sk.id]) {
        const p = byId.get(id);
        if (!p || taught.has(id) || !needsTeaching(states.get(id))) continue;
        taught.add(id);
        need += id !== sk.id && p.isFundamental ? exp(p) : lesson(p);
      }
    }
    earlier.push(a.id);
    if (need > free) earlier.forEach((id) => out.add(id));
    else if (due <= addDays(today, QUEST_CONFIG.urgentWithinDays)) out.add(a.id);
  }
  return out;
}

/**
 * Plans the course that needs it most, then mixes in other courses (mix). If that course has nothing
 * to do, the next course with the nearest deadline gets the main block instead. A course the student
 * chose or a focus they set keeps the whole day to that course.
 */
export function planQuest(input: PlanInput): PlanResult {
  const first = planCourse(input);
  if (first.kind === "no_time" || input.courseId || focusNow(input.semester, input.today)) return first;
  if (first.kind === "quest") return { kind: "quest", quest: mix(input, first.quest) };
  const { semester, today, nowLocal } = input;
  const next = (id: string) =>
    [...semester.keyDates.filter((k) => k.courseId === id && k.date >= today).map((k) => k.date), ...semester.assignments.filter((a) => a.courseId === id && a.dueAt > nowLocal).map((a) => a.dueAt.slice(0, 10))].sort()[0] ?? "~";
  const rest = semester.courses.filter((c) => c.id !== first.courseId).sort((a, b) => next(a.id).localeCompare(next(b.id)));
  for (const c of rest) {
    const r = planCourse({ ...input, courseId: c.id });
    if (r.kind === "quest") return { kind: "quest", quest: mix(input, r.quest) };
  }
  return first;
}

/**
 * Two or three courses a day (design/quest-creation.md, "Mixed days"). The main course's work that
 * can't wait comes first; then other courses: their homework, earliest deadline first, then a short
 * spaced review (at most mixedReviewShare of the day); the main course's later homework and new
 * skills get the rest. In the main course's exam week only other homework that can't wait gets in.
 */
function mix(input: PlanInput, full: Quest): Quest {
  const { semester, today } = input;
  const mainId = full.courseId;
  const core = planCourse({ ...input, courseId: mainId }, { core: true });
  let free = full.budgetMinutes - (core.kind === "quest" ? core.quest.plannedMinutes : 0);
  const examWeek = examsSoon(semester, today).some((k) => k.courseId === mainId);
  const urgent = urgentHomework(input);
  const lookahead = addDays(today, QUEST_CONFIG.assignmentLookaheadDays);
  // Only sheets StudyDesk has: a deadline whose sheet isn't in yet gives no work, so it holds nothing back here.
  const homework = upcomingAssignments(semester, today, input.nowLocal, input.doneTaskIds, undefined, QUEST_CONFIG.slackCheckDays).filter((a) => a.tasks.length && (urgent.has(a.id) || a.dueAt.slice(0, 10) <= lookahead));
  const due = (id: string) => homework.find((a) => a.courseId === id)?.dueAt ?? "~";
  // Earliest deadline first: another course's sheet that can wait, due after the main course's next one, waits for it.
  const mainNext = homework.find((a) => a.courseId === mainId && !urgent.has(a.id))?.dueAt ?? "~";
  const sideInput = { ...input, semester: { ...semester, assignments: semester.assignments.filter((a) => a.courseId === mainId || urgent.has(a.id) || a.dueAt < mainNext) } };
  const sides: Quest[] = [];
  for (const c of semester.courses.filter((x) => x.id !== mainId).sort((a, b) => due(a.id).localeCompare(due(b.id)))) {
    if (sides.length >= QUEST_CONFIG.maxCoursesPerDay - 1) break;
    const hw = homework.filter((a) => a.courseId === c.id && (urgent.has(a.id) || a.dueAt < mainNext));
    // Homework that can't wait always gets its block (its first task even over budget).
    const pressing = hw.some((a) => urgent.has(a.id));
    if (!pressing && (examWeek || free < QUEST_CONFIG.minBlockMinutes)) continue;
    const cap = Math.max(0, hw.length ? free : Math.min(free, full.budgetMinutes * QUEST_CONFIG.mixedReviewShare));
    const r = planCourse({ ...sideInput, courseId: c.id }, { side: true, cap });

    if (r.kind !== "quest") continue;
    sides.push(r.quest);
    free -= r.quest.plannedMinutes;
  }
  if (!sides.length) return full;
  // The main course's later homework and new skills get what's left.
  const main = planCourse({ ...input, courseId: mainId }, { cap: full.budgetMinutes - sides.reduce((m, q) => m + q.plannedMinutes, 0) });
  const blocks = main.kind === "quest" ? [main.quest, ...sides] : sides;
  const name = (q: Quest) => semester.courses.find((c) => c.id === q.courseId)!.name;
  let partN = 0;
  let pn = 0;
  const parts: Quest["parts"] = blocks.flatMap((q, i) =>
    q.parts.map((p) =>
      p.kind === "learn"
        ? { ...p, id: `part${++partN}` }
        : { ...p, id: `part${++partN}`, ...(i && { title: `${name(q)}: ${p.title}`, courseId: q.courseId }), problems: p.problems.map((x) => ({ ...x, id: `p${++pn}` })) },
    ),
  );
  const [head] = blocks;
  return {
    ...head,
    parts,
    plannedMinutes: parts.reduce((m, p) => m + partMinutes(p), 0),
    notes: [...head.notes, ...blocks.slice(1).flatMap((q) => [`Also today, ${name(q)}: ${q.reason}`, ...q.notes])],
  };
}

/** The quest's courses, main one first, as "Calculus + Physics". */
export function questCourseNames(semester: Pick<Semester, "courses">, quest: Quest): string {
  const ids = new Set([quest.courseId, ...quest.parts.flatMap((p) => (p.kind !== "learn" && p.courseId ? [p.courseId] : []))]);
  return [...ids].map((id) => semester.courses.find((c) => c.id === id)?.name).filter(Boolean).join(" + ");
}

/**
 * One course's block. `side`: a short block of another course on a mixed day (no new skills, no
 * Explain it, no notes about the day's time). `core`: only what can't wait (gaps, urgent homework,
 * reviews, exam skills). `cap`: the minutes this block may fill, instead of the day's budget.
 */
function planCourse(input: PlanInput, opts: { side?: boolean; core?: boolean; cap?: number } = {}): PlanResult {
  const { semester, today, attempts, reviews } = input;
  applyQuestSettings(semester.questSettings);
  const skills = semester.skills;
  const { states } = replay(skills, attempts, reviews);

  // Open exam skills: not known yet, or known and due for their check before the exam.
  const exams = examsSoon(semester, today);
  const dueAll = new Set(dueSkills(skills, states, attempts, exams, today));
  const open = (k: KeyDate) => k.skillIds.filter((id) => !known(states.get(id)) || dueAll.has(id)).length;
  const load = (k: KeyDate) => open(k) / Math.max(1, daysBetween(today, k.date));
  const exam = exams.filter((k) => open(k) > 0).sort((a, b) => load(b) - load(a) || (a.date < b.date ? -1 : 1))[0];

  const urgent = urgentHomework(input);
  const courseId = pickCourse(input, exam, urgent);
  const course = semester.courses.find((c) => c.id === courseId)!;
  const target = semester.targets.find((t) => t.courseId === courseId);
  const byId = new Map(skills.map((s) => [s.id, s]));
  const courseSkills = skills.filter((s) => s.courseId === courseId);
  const required = (s: Skill) => !target || isRequired(s, target);
  // In the week before this course's exams, the quest covers only their skills.
  const courseExams = exams.filter((k) => k.courseId === courseId);
  const examSkills = new Set(courseExams.flatMap((k) => k.skillIds));
  // Prerequisites the student doesn't know yet are needed for the exam too, so they count as its skills.
  for (const id of examSkills) for (const p of byId.get(id)?.prereqSkillIds ?? []) if (byId.has(p) && !known(states.get(p))) examSkills.add(p);
  const slowness = slownessFactor(skills, attempts);
  const expMin = (s: Skill) => Math.max(1, Math.round(expectedMinutes(s, attempts, slowness)));

  // ---- time ----
  const budget = dayBudget(input, today);
  const { goal, busy } = budget;
  const budgetMinutes = input.budgetOverride ?? budget.budgetMinutes;
  if (budgetMinutes <= 0) return { kind: "no_time", freeMinutes: budget.freeMinutes, goalMinutes: goal };
  const limit = (opts.cap ?? budgetMinutes) * (1 + QUEST_CONFIG.overBudgetTolerance);

  // ---- what goes in, in priority order ----
  const gate: string[] = []; // fundamentals checked before the homework
  const concepts: string[] = []; // non-fundamental prerequisites taught first
  const taskLearn: string[] = []; // skills taught right before the homework
  const tasks: Array<{ assignment: Assignment; task: AssignmentTask }> = [];
  const reviewIds: string[] = [];
  const newIds: string[] = [];
  let explainId: string | null = null;
  const planned = new Set<string>();
  const leftOut: string[] = [];
  const empty = () => !gate.length && !tasks.length && !reviewIds.length && !newIds.length;

  const lessonMin = (s: Skill) => Math.max(1, Math.round(expMin(s) * QUEST_CONFIG.lesson.problemShare));
  const cards = (id: string) => Math.min(QUEST_CONFIG.anki.cardsPerTest, input.deckSizes?.get(id) ?? 0);
  const minutes = () => {
    let m = 0;
    // A lesson on a skill with a deck becomes a test (no reading); the Anki step is counted once below.
    for (const id of [...concepts, ...taskLearn, ...newIds]) m += (cards(id) ? 0 : QUEST_CONFIG.lesson.readMinutes) + lessonMin(byId.get(id)!);
    for (const id of [...gate, ...reviewIds]) m += expMin(byId.get(id)!);
    for (const t of tasks) m += expMin(byId.get(t.task.skillId)!);
    if (explainId) m += QUEST_CONFIG.explainMinutes;
    return m + ankiMinutes([...concepts, ...taskLearn, ...newIds, ...gate, ...reviewIds].reduce((n, id) => n + cards(id), 0));
  };
  /** Adds a group if it fits (or if `force`); rolls it back otherwise. */
  const tryAdd = (apply: () => void, rollback: () => void, force = false) => {
    apply();
    if (force || minutes() <= limit) return true;
    rollback();
    return false;
  };

  // 1. Gaps the student showed in Ask (open until solved again, even if mastered before), then
  //    fundamentals that recent mistakes were traced back to.
  const gaps = (semester.gaps ?? []).filter((g) => !input.attempts.some((a) => a.skillId === g.skillId && a.verdict === "solved" && a.gradedAt > g.at)).map((g) => g.skillId);
  for (const id of [...gaps, ...input.blockerSkillIds]) {
    const s = byId.get(id);
    if (!s || s.courseId !== courseId || planned.has(id) || (known(states.get(id)) && !gaps.includes(id))) continue;
    tryAdd(
      () => (gate.push(id), planned.add(id)),
      () => (gate.pop(), planned.delete(id)),
    );
  }

  // 2. Real homework: each task brings the prerequisites and explanation it needs.
  //    Homework due within a couple of days comes before reviews; later homework after them.
  const lookahead = addDays(today, QUEST_CONFIG.assignmentLookaheadDays);
  const assignments = upcomingAssignments(semester, today, input.nowLocal, input.doneTaskIds, courseId, QUEST_CONFIG.slackCheckDays).filter(
    (a) => urgent.has(a.id) || a.dueAt.slice(0, 10) <= lookahead,
  );
  const addHomework = (list: Assignment[], urgent: boolean) => {
    for (const a of list) {
      for (const task of openTasks(a, input.doneTaskIds)) {
        const skill = byId.get(task.skillId);
        if (!skill) continue;
        const added = { gate: [] as string[], concepts: [] as string[], learn: [] as string[] };
        for (const pid of skill.prereqSkillIds) {
          const p = byId.get(pid);
          if (!p || planned.has(pid) || !needsTeaching(states.get(pid))) continue;
          (p.isFundamental ? added.gate : added.concepts).push(pid);
        }
        if (!planned.has(skill.id) && needsTeaching(states.get(skill.id))) added.learn.push(skill.id);
        const ok = tryAdd(
          () => {
            gate.push(...added.gate);
            concepts.push(...added.concepts);
            taskLearn.push(...added.learn);
            tasks.push({ assignment: a, task });
            [...added.gate, ...added.concepts, ...added.learn].forEach((id) => planned.add(id));
          },
          () => {
            gate.splice(gate.length - added.gate.length);
            concepts.splice(concepts.length - added.concepts.length);
            taskLearn.splice(taskLearn.length - added.learn.length);
            tasks.pop();
            [...added.gate, ...added.concepts, ...added.learn].forEach((id) => planned.delete(id));
          },
          urgent && tasks.length === 0, // urgent homework always gets at least one task
        );
        if (!ok) leftOut.push(`${a.title} ${task.label}`);
      }
    }
    for (const t of tasks) planned.add(t.task.skillId);
  };
  addHomework(assignments.filter((a) => urgent.has(a.id)), true);

  // 3. Reviews: skills still being learned, lapsed, or due on the review ladder.
  //    Before an exam only its skills; the rest wait until after it.
  const stageOrder = { lapsed: 0, mastered: 1, learning: 2, retained: 3, new: 4 } as const;
  const due = courseSkills
    .filter((s) => dueAll.has(s.id) && !planned.has(s.id) && (!examSkills.size || examSkills.has(s.id)))
    .sort((a, b) => stageOrder[states.get(a.id)!.stage] - stageOrder[states.get(b.id)!.stage] || b.weight - a.weight)
    .map((s) => s.id);
  for (const id of due) {
    const ok = tryAdd(
      () => (reviewIds.push(id), planned.add(id)),
      () => (reviewIds.pop(), planned.delete(id)),
    );
    if (!ok) leftOut.push(`review: ${byId.get(id)!.name}`);
  }

  // Explain it: the first skill coming back is explained in the student's own words before it's solved.
  if (reviewIds.length && !opts.side) tryAdd(() => (explainId = reviewIds[0]), () => (explainId = null));

  // 4. Skills the student hasn't started, those on the nearest exam first.
  const examRank = (s: Skill) => {
    const e = semester.keyDates.filter((x) => x.date >= today && x.skillIds.includes(s.id)).sort((a, b) => (a.date < b.date ? -1 : 1))[0];
    return e ? daysBetween(today, e.date) : 9999;
  };
  const topicRank = (s: Skill) => course.topics.findIndex((t) => t.id === s.topicId);
  const addNew = (list: Skill[], max: number) => {
    const fresh = list
      .filter((s) => !planned.has(s.id) && (states.get(s.id)?.stage ?? "new") === "new")
      .sort((a, b) => examRank(a) - examRank(b) || topicRank(a) - topicRank(b) || Number(b.isFundamental) - Number(a.isFundamental));
    let added = 0;
    // Passes until nothing more fits, so a skill whose prerequisite sorts after it still gets in.
    for (let grew = true; grew && added < max; ) {
      grew = false;
      for (const s of fresh) {
        if (added >= max) break;
        if (planned.has(s.id) || !s.prereqSkillIds.every((p) => known(states.get(p)) || planned.has(p) || !byId.has(p))) continue;
        if (!tryAdd(() => (newIds.push(s.id), planned.add(s.id)), () => (newIds.pop(), planned.delete(s.id)), empty())) continue;
        added++;
        grew = true;
      }
    }
  };
  // An exam's own skills (and what they build on) aren't new material: they come before later homework, as many as fit.
  addNew(skills.filter((s) => examSkills.has(s.id)), Infinity);

  if (!opts.core) addHomework(assignments.filter((a) => !urgent.has(a.id)), empty());

  // 5. Nothing due at all: start the next new skills. Before an exam only if the student asked for that.
  if (tasks.length === 0 && !opts.side && !opts.core) {
    addNew(
      courseSkills.filter((s) => required(s) && !examSkills.has(s.id)),
      examSkills.size ? QUEST_CONFIG.newBeforeExams : QUEST_CONFIG.maxNewSkills,
    );
  }

  if (empty()) return { kind: "nothing_to_do", courseId };

  // ---- assemble the parts ----
  let pn = 0;
  let partN = 0;
  const names = (ids: string[]) => ids.map((id) => byId.get(id)!.name);
  const practiceProblem = (id: string): QuestProblem => ({
    id: `p${++pn}`,
    skillId: id,
    prompt: "",
    answerKey: "",
    hints: [],
    similarSolved: null,
    expMinutes: expMin(byId.get(id)!),
    maxPoints: QUEST_CONFIG.practiceMaxPoints,
  });
  /** One idea: explanation, worked example, then a short problem of the student's own. */
  const lesson = (id: string): ProblemPart => ({
    kind: "lesson",
    id: `part${++partN}`,
    title: byId.get(id)!.name,
    gate: false,
    skillIds: [id],
    readMinutes: QUEST_CONFIG.lesson.readMinutes,
    body: "",
    problems: [{ ...practiceProblem(id), expMinutes: lessonMin(byId.get(id)!) }],
  });
  const practice = (ids: string[], title: string, isGate: boolean): ProblemPart => ({
    kind: "practice",
    id: `part${++partN}`,
    title,
    gate: isGate,
    problems: ids.map(practiceProblem),
  });

  const parts: Quest["parts"] = [];
  // Short cycles, one idea at a time, the real homework last.
  if (explainId) parts.push({ ...practice([explainId], byId.get(explainId)!.name, false), explain: true, problems: [{ ...practiceProblem(explainId), expMinutes: QUEST_CONFIG.explainMinutes }] });
  if (reviewIds.length) parts.push(practice(reviewIds, "Warm-up: skills coming back today", false));
  if (gate.length) parts.push(practice(gate, "Quick check: the basics the next steps use", true));
  for (const id of [...concepts, ...taskLearn, ...newIds]) parts.push(lesson(id));
  for (const a of assignments) {
    const mine = tasks.filter((t) => t.assignment.id === a.id);
    if (!mine.length) continue;
    parts.push({
      kind: "assignment",
      id: `part${++partN}`,
      title: `${a.title}, ${mine.length === 1 ? "task" : "tasks"} ${mine.map((t) => t.task.label).join(" and ")}`,
      gate: false,
      assignmentId: a.id,
      handedInToSchool: false,
      problems: mine.map(({ task }) => ({
        id: `p${++pn}`,
        skillId: task.skillId,
        label: task.label,
        assignmentTaskId: task.id,
        prompt: task.prompt,
        answerKey: "",
        hints: [],
        similarSolved: null,
        expMinutes: expMin(byId.get(task.skillId)!),
        maxPoints: task.maxPoints,
      })),
    });
  }

  // ---- why today ----
  let reason: string;
  if (courseExams.length && !tasks.length) {
    reason = `${courseExams.map((k) => `${k.title} is ${formatDue(k.date, today)}`).join(" and ")}, so today covers only exam skills.`;
  } else if (tasks.length) {
    const a = tasks[0].assignment;
    const mine = tasks.filter((t) => t.assignment.id === a.id);
    const lower = (x: string) => x.charAt(0).toLowerCase() + x.slice(1);
    const needs = [...new Set(mine.map((t) => lower(byId.get(t.task.skillId)!.name)))];
    // Skill names are verb phrases ("Solve …"), so they follow a colon; more than three task labels become a count.
    const labels = mine.map((t) => t.task.label);
    const who = labels.length > 3 ? `${labels.length} of its tasks` : labels.length < 3 ? labels.join(" and ") : `${labels[0]}, ${labels[1]} and ${labels[2]}`;
    reason = `${a.title} is due ${formatDue(a.dueAt, today)}. ${who} ${labels.length === 1 ? "needs" : "need"}: ${needs.join("; ")}.`;
  } else if (assignments.some((a) => !a.tasks.length)) {
    const a = assignments.find((x) => !x.tasks.length)!;
    reason = `${a.title} is due ${formatDue(a.dueAt, today)}, so today is ${course.name}.`;
  } else if (gate.length) {
    reason = `Recent mistakes came from ${names(gate).join(" and ")}, so today fixes that first.`;
  } else if (reviewIds.length && !newIds.length) {
    reason = `${reviewIds.length} ${reviewIds.length === 1 ? "skill is" : "skills are"} due to come back today.`;
  } else {
    reason = `No homework is due this week, so today starts ${names(newIds).join(" and ")}.`;
  }

  const notes: string[] = [];
  if (opts.side) {
    // A side block's notes are only about its own sheets (below).
  } else if (input.budgetOverride !== undefined) {
    notes.push(`You asked for a quest today, so it's about ${budgetMinutes} min.`);
  } else {
    notes.push(
      `Your time today: ${budget.freeMinutes} min free (study goal ${goal} min${busy ? `, minus ${busy} min ${input.calendarBusyMinutes !== undefined ? "in your calendar" : "of lectures"}` : ""}).`,
    );
    notes.push(
      budget.paceMinutes === null
        ? `StudyDesk doesn't know your pace yet, so this quest uses half of it.`
        : `You've been finishing about ${Math.round(budget.paceMinutes)} min a day, so this quest is sized to ${budgetMinutes} min.`,
    );
  }
  // A focus never hides other courses' deadlines.
  const focus = focusNow(semester, today);
  if (focus?.courseId === courseId) {
    const of = (id: string) => semester.courses.find((c) => c.id === id)?.name;
    const elsewhere = [
      ...upcomingAssignments(semester, today, input.nowLocal, input.doneTaskIds).filter((a) => a.courseId !== courseId).map((a) => `${of(a.courseId)} ${a.title} due ${formatDue(a.dueAt, today)}`),
      ...exams.filter((k) => k.courseId !== courseId).map((k) => `${of(k.courseId)} ${k.title} ${formatDue(k.date, today)}`),
    ];
    notes.push(`Only ${course.name} until ${new Date(`${focus.until}T12:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, as you asked.${elsewhere.length ? ` Still coming up in other courses: ${elsewhere.join("; ")}.` : ""}`);
  }
  for (const a of assignments) {
    if (!a.tasks.length) notes.push(`StudyDesk doesn't have the sheet for ${a.title} (due ${formatDue(a.dueAt, today)}) yet. Drop it into Organize and the next quest works through it.`);
    const missing = openTasks(a, input.doneTaskIds).filter((t) => !tasks.some((x) => x.task.id === t.id));
    if (missing.length && daysBetween(today, a.dueAt.slice(0, 10)) <= 1) {
      notes.push(
        `${a.title} ${missing.map((t) => t.label).join(", ")} ${missing.length === 1 ? "doesn't" : "don't"} fit today and ${a.title} is due ${formatDue(a.dueAt, today)}. Ask for a longer quest if you want to finish it.`,
      );
    }
  }

  const plannedMinutes = parts.reduce((s, p) => s + partMinutes(p), 0);

  return {
    kind: "quest",
    quest: {
      id: input.questId ?? `qst_${today}_${courseId}`,
      date: today,
      courseId,
      budgetMinutes,
      plannedMinutes,
      reason,
      notes,
      parts,
      readRate: input.reading?.rate ?? QUEST_CONFIG.reading.startRate,
      createdAt: Date.now(),
    },
  };
}

/** Fundamentals named as the cause of a wrong answer in the last few days, newest first. */
export function recentBlockers(records: Array<{ quest: Quest; progress: { work: Record<string, { fundamentalSkillId?: string | null; verdict?: string }> } }>, today: Day): string[] {
  const since = addDays(today, -CONFIG.examCheckWindowDays);
  const out: string[] = [];
  for (const r of [...records].sort((a, b) => (a.quest.date < b.quest.date ? 1 : -1))) {
    if (r.quest.date < since) continue;
    for (const w of Object.values(r.progress.work)) {
      if (w.verdict && w.verdict !== "solved" && w.fundamentalSkillId && !out.includes(w.fundamentalSkillId)) out.push(w.fundamentalSkillId);
    }
  }
  return out;
}

type GradedWork = { answerText?: string; files?: unknown[]; verdict?: string; slipAnswer?: string | null; firstWrongStep?: string | null; fundamentalSkillId?: string | null };

/**
 * The grader's "first wrong step" on recent wrong answers, by skill id, newest first and at most 2 per skill, for the quest writer.
 * Filed under the problem's skill and under the fundamental the grader blamed. A later clean solve of a skill clears what it holds.
 * Wrong = not understood, or a slip the student said was a real mistake (as in the mistake review). Blank answers and the placement check teach nothing about reasoning.
 */
export function recentMistakes(
  records: Array<{ quest: Quest; progress: { work: Record<string, GradedWork> } }>,
  skillName: (id: string) => string | undefined,
  today: Day,
): Record<string, string[]> {
  const since = addDays(today, -14);
  const out: Record<string, string[]> = {};
  for (const r of [...records].sort((a, b) => (a.quest.date === b.quest.date ? a.quest.createdAt - b.quest.createdAt : a.quest.date < b.quest.date ? -1 : 1))) {
    if (r.quest.date < since) continue;
    for (const part of r.quest.parts) {
      if (part.kind === "learn" || part.check) continue;
      for (const p of part.problems) {
        const w = r.progress.work[p.id];
        if (w?.verdict === "solved") delete out[p.skillId];
        const wrong = w?.verdict === "not_understood" || (w?.verdict === "slip" && w.slipAnswer === "disputed");
        const step = w?.firstWrongStep?.trim();
        if (!wrong || !step || !(w.answerText?.trim() || w.files?.length)) continue;
        const cause = w.fundamentalSkillId && w.fundamentalSkillId !== p.skillId ? skillName(w.fundamentalSkillId) : undefined;
        const line = `${skillName(p.skillId) ?? "a problem"} (${part.kind === "assignment" ? "homework" : part.kind}, ${r.quest.date}): went wrong at "${step.length > 300 ? `${step.slice(0, 300)}…` : step}"${cause ? `; the grader traced it to: ${cause}` : ""}`;
        for (const id of new Set([p.skillId, w.fundamentalSkillId ?? p.skillId])) out[id] = [line, ...(out[id] ?? []).filter((l) => l !== line)].slice(0, 2);
      }
    }
  }
  return out;
}

/** Assignment tasks handed in through any quest. */
export function doneTasks(records: Array<{ quest: Quest; progress: { work: Record<string, { attemptId?: string }> } }>): Set<string> {
  const done = new Set<string>();
  for (const r of records)
    for (const p of r.quest.parts)
      if (p.kind === "assignment")
        for (const q of p.problems) if (q.assignmentTaskId && r.progress.work[q.id]?.attemptId) done.add(q.assignmentTaskId);
  return done;
}

const FEEL = { easy: "too easy", right: "just right", hard: "too hard" } as const;

/** How recent parts felt, per skill, newest rating wins. For the writer. */
export function recentFeel(
  records: Array<{ quest: Quest; progress: { ratings?: Record<string, "easy" | "right" | "hard"> } }>,
  skillName: (id: string) => string | undefined,
  today: Day,
): string[] {
  const since = addDays(today, -14);
  const bySkill = new Map<string, string>();
  for (const r of [...records].sort((a, b) => a.quest.createdAt - b.quest.createdAt)) {
    if (r.quest.date < since) continue;
    for (const part of r.quest.parts) {
      const rating = r.progress.ratings?.[part.id];
      if (!rating) continue;
      const ids = part.kind === "learn" ? part.skillIds : part.skillIds ?? part.problems.map((p) => p.skillId);
      const kind = part.kind === "assignment" ? "homework" : part.kind === "lesson" ? "lesson" : part.kind;
      for (const id of new Set(ids)) {
        const n = skillName(id);
        if (n) bySkill.set(id, `${n}: ${FEEL[rating]} (${kind}, ${r.quest.date})`);
      }
    }
  }
  return [...bySkill.values()];
}

/** Homework tasks in `quest` that an earlier, unfinished quest already had. */
export function carriedOver(
  records: Array<{ quest: Quest; progress: { handedIn: string[] } }>,
  quest: Quest,
): Array<{ label: string; from: Day }> {
  const out: Array<{ label: string; from: Day }> = [];
  for (const part of quest.parts) {
    if (part.kind !== "assignment") continue;
    for (const p of part.problems) {
      const prev = records.find(
        (r) =>
          r.quest.date < quest.date &&
          r.quest.parts.some((x) => x.kind === "assignment" && !r.progress.handedIn.includes(x.id) && x.problems.some((q) => q.assignmentTaskId === p.assignmentTaskId)),
      );
      if (prev) out.push({ label: p.label ?? "", from: prev.quest.date });
    }
  }
  return out;
}
