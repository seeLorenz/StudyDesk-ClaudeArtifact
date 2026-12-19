import { describe, expect, it } from "vitest";
import { planQuest, type PlanInput, doneTasks, recentBlockers, formatDue, busyMinutes, urgentHomework, questCourseNames } from "../src/quests/plan";
import { parseCards, parseSections, writeQuest, QuestIncomplete, claudeWriter, type Ask } from "../src/quests/write";
import { handIn, lockedParts, gateFailed, emptyProgress, isFinished, ungraded, allHandedIn, dismissParts, questOutcome } from "../src/quests/handin";
import { sampleSemester, sampleWriter, sampleGradingAsk, SAMPLE_SKILLS } from "../src/quests/seed";
import { addDays } from "../src/mastery/days";
import { expectedMinutes, slownessFactor } from "../src/mastery/timing";
import type { Attempt } from "../src/mastery/types";
import type { ProblemPart, Quest } from "../src/quests/types";
import { addAnki, ankiDeck, deckSizes } from "../src/quests/anki";
import { readingOf, readMinutes, textSize } from "../src/quests/reading";
import { partMinutes } from "../src/quests/config";

const TUE = "2026-11-03";
// Short lessons keep the sample quest's full shape; "realistic part times" below covers the default.
const sem = { ...sampleSemester(TUE, 0), questSettings: { lessonMinutes: 4 } };
const base: PlanInput = { semester: sem, today: TUE, nowLocal: `${TUE}T08:00`, attempts: [] as Attempt[], reviews: [], doneTaskIds: new Set<string>(), blockerSkillIds: [] };

function plan(over: Partial<PlanInput> = {}): Quest {
  const r = planQuest({ ...base, ...over });
  if (r.kind !== "quest") throw new Error(r.kind);
  return r.quest;
}

describe("planQuest", () => {
  it("teaches in short cycles, one idea at a time, with the homework last", () => {
    const q = plan();
    expect(q.parts.map((p) => p.kind)).toEqual(["practice", "lesson", "lesson", "lesson", "assignment"]);
    const check = q.parts[0] as ProblemPart;
    expect(check.problems.map((p) => p.skillId)).toEqual(["sk_factorial-quotients", "sk_rational-limits", "sk_nth-root-limits"]);
    expect(q.parts.slice(1, 4).map((p) => (p as ProblemPart).skillIds![0])).toEqual(["sk_series-def", "sk_ratio-test", "sk_root-test"]);
    // each lesson has its own short problem right after the explanation
    const ratio = q.parts[2] as ProblemPart;
    expect(ratio.problems).toHaveLength(1);
    expect(ratio.problems[0].expMinutes).toBe(7);
    const hw = q.parts[4] as ProblemPart;
    expect(hw.problems.map((p) => p.label)).toEqual(["4.2a", "4.2b"]);
    // 210 goal − 90 lectures = 120 free; a new student gets half.
    expect(q.budgetMinutes).toBe(60);
    expect(q.plannedMinutes).toBeLessThanOrEqual(66);
    expect(q.reason).toContain("Sheet 4 is due tomorrow 11:00");
    expect(q.reason).toMatch(/4\.2a and 4\.2b need: [a-z]/);
  });

  it("uses the student's own times once there are enough of them", () => {
    const quick = (skillId: string, i: number): Attempt => ({
      id: `a${skillId}${i}`, skillId, questId: null, part: "practice", day: `2026-11-0${i}`, verdict: "solved", points: 1, maxPoints: 1,
      hintsUsed: 0, sawWorkedExample: false, activeSeconds: 60, startedAt: 0, gradedAt: i,
    });
    const attempts = [1, 2].map((i) => quick("sk_geometric", i));
    const q = plan({ attempts });
    // slowness = median(1 min ÷ 4 min) clamped to 1, so a ratio-test task is 7 min.
    const hw = q.parts.find((p) => p.kind === "assignment") as ProblemPart;
    expect(hw.problems[0].expMinutes).toBe(7);
  });

  it("leaves out tasks that don't fit and warns when the sheet is due tomorrow", () => {
    const q = plan({ budgetOverride: 30 });
    const hw = q.parts.find((p) => p.kind === "assignment") as ProblemPart;
    expect(hw.problems.map((p) => p.label)).toEqual(["4.2a"]);
    expect(q.notes.join(" ")).toContain("4.2b doesn't fit today");
  });

  it("returns no_time on a day off", () => {
    const sun = "2026-11-08";
    const r = planQuest({ ...base, today: sun, nowLocal: `${sun}T08:00` });
    expect(r.kind).toBe("no_time");
  });

  it("moves on to the next sheet and brings back yesterday's skills", () => {
    const q1 = plan();
    const done = new Set(sem.assignments[0].tasks.map((t) => t.id));
    const solved = (skillId: string): Attempt => ({
      id: `a-${skillId}`, skillId, questId: q1.id, part: "practice", day: TUE, verdict: "solved", points: 1, maxPoints: 1,
      hintsUsed: 0, sawWorkedExample: false, activeSeconds: 300, startedAt: 0, gradedAt: 1,
    });
    const attempts = ["sk_ratio-test", "sk_root-test", "sk_factorial-quotients"].map(solved);
    const wed = "2026-11-04";
    const q = plan({ today: wed, nowLocal: `${wed}T08:00`, attempts, doneTaskIds: done, budgetOverride: 90 });
    expect(q.parts[0].kind).toBe("practice");
    expect((q.parts[0] as ProblemPart).problems.length).toBeGreaterThan(0);
    const hw = q.parts.find((p) => p.kind === "assignment") as ProblemPart;
    expect(hw.title).toContain("Sheet 5");
  });

  it("puts a blocker fundamental first", () => {
    const q = plan({ blockerSkillIds: ["sk_nth-root-limits"] });
    const gate = q.parts.find((p) => p.kind === "practice") as ProblemPart;
    expect(gate.problems[0].skillId).toBe("sk_nth-root-limits");
  });
});

describe("a deadline without its sheet", () => {
  it("still takes the day, and asks for the sheet", () => {
    const semester = { ...sem, assignments: [{ id: "kz", courseId: "calc", title: "Kreuzerl", dueAt: "2026-11-04T11:00", tasks: [] }] };
    const q = plan({ semester });
    expect(q.reason).toBe("Kreuzerl is due tomorrow 11:00, so today is Calculus 1.");
    expect(q.notes.join(" ")).toContain("doesn't have the sheet for Kreuzerl");
    expect(q.parts.some((p) => p.kind === "assignment")).toBe(false);
  });
});

describe("gaps from Ask", () => {
  const gapSem = { ...sem, gaps: [{ skillId: "sk_nth-root-limits", at: 100 }] };
  const solved = (gradedAt: number): Attempt => ({ id: `a${gradedAt}`, skillId: "sk_nth-root-limits", questId: null, part: "practice", day: TUE, verdict: "solved", points: 1, maxPoints: 1, hintsUsed: 0, sawWorkedExample: false, activeSeconds: 60, startedAt: gradedAt, gradedAt });
  const gate = (semester: typeof sem, attempts: Attempt[]) => (plan({ semester, attempts }).parts.find((p) => p.kind === "practice") as ProblemPart).problems.map((p) => p.skillId);

  it("checks an open gap first, until the skill is solved after it was noted", () => {
    expect(gate(gapSem, [solved(50)])[0]).toBe("sk_nth-root-limits");
    expect(gate(sem, [])[0]).toBe("sk_factorial-quotients");
    expect(gate(gapSem, [])[0]).toBe("sk_nth-root-limits");
    expect(gate(gapSem, [solved(150)])).toEqual(gate(sem, [solved(150)]));
  });
});

describe("exams shape the quest", () => {
  const allDone = new Set(sem.assignments.flatMap((a) => a.tasks.map((t) => t.id)));
  const examSem = (skillIds: string[], days = 3, questSettings = {}) => ({
    ...sem,
    questSettings,
    keyDates: [{ courseId: "calc", date: addDays(TUE, days), kind: "exam" as const, title: "Quiz 1", skillIds }],
  });
  const skillsOf = (q: Quest) => q.parts.flatMap((p) => (p as ProblemPart).problems.map((x) => x.skillId));

  it("covers only the exam's skills, no new material unless asked", () => {
    const exam = ["sk_series-def", "sk_geometric"];
    const q = plan({ semester: examSem(exam), doneTaskIds: allDone });
    expect(new Set(skillsOf(q))).toEqual(new Set(exam));
    expect(q.reason).toContain("Quiz 1 is Friday");
    const asked = plan({ semester: examSem(exam, 3, { newSkillsBeforeExams: 1 }), doneTaskIds: allDone, budgetOverride: 90 });
    expect(skillsOf(asked).filter((id) => !exam.includes(id))).toHaveLength(1);
  });

  it("homework due before the exam wins the day, otherwise the exam does", () => {
    const lin = { ...sem.courses[0], id: "lin", name: "Linear algebra" };
    const two = (days: number) => ({
      ...sem,
      courses: [...sem.courses, lin],
      skills: [...sem.skills, { ...sem.skills[0], id: "sk_lin", courseId: "lin", topicId: "t_fund", prereqSkillIds: [] }],
      keyDates: [{ courseId: "lin", date: addDays(TUE, days), kind: "exam" as const, title: "LA exam", skillIds: [] }],
    });
    expect(plan({ semester: two(3) }).courseId).toBe("calc"); // Sheet 4 is due tomorrow
    expect(plan({ semester: two(1) }).courseId).toBe("lin");
  });

  it("teaches an exam skill's unknown prerequisites first instead of skipping it", () => {
    // The comparison test builds on the geometric series, which builds on the definition; none is known yet.
    const q = plan({ semester: examSem(["sk_comparison"]), doneTaskIds: allDone, budgetOverride: 120 });
    expect(skillsOf(q)).toEqual(["sk_series-def", "sk_geometric", "sk_comparison"]);
  });

  it("gives the day to the next course when the picked one has nothing to do", () => {
    const empty = { ...sem.courses[0], id: "orient", name: "Orientation" };
    const q = plan({ semester: { ...sem, courses: [empty, ...sem.courses], assignments: [] } });
    expect(q.courseId).toBe("calc");
    expect(planQuest({ ...base, semester: { ...sem, courses: [empty, ...sem.courses], assignments: [] }, courseId: "orient" }).kind).toBe("nothing_to_do");
  });
});

describe("mixed days", () => {
  const lin = { ...sem.courses[0], id: "lin", name: "Linear algebra" };
  const linSkill = { ...sem.skills[0], id: "sk_lin", name: "Solve a linear system", courseId: "lin", topicId: "t_fund", prereqSkillIds: [], isFundamental: false };
  const task = (n: number) => ({ id: `la-${n}`, label: `${n}`, skillId: "sk_lin", prompt: "Solve it.", maxPoints: 1 });
  const withLin = (dueIn: number | null, tasks = 1, studyGoal = sem.studyGoal) => ({
    ...sem,
    studyGoal,
    courses: [...sem.courses, lin],
    skills: [...sem.skills, linSkill],
    assignments: [...sem.assignments, ...(dueIn === null ? [] : [{ id: "la", courseId: "lin", title: "LA sheet", dueAt: `${addDays(TUE, dueIn)}T10:00`, tasks: Array.from({ length: tasks }, (_, i) => task(i + 1)) }])],
  });
  const linParts = (q: Quest) => q.parts.filter((p) => p.kind !== "learn" && p.courseId === "lin") as ProblemPart[];

  it("keeps the main block, and gives the rest of the day to another course's homework before new skills", () => {
    const q = plan({ semester: withLin(3), budgetOverride: 150 });
    expect(q.courseId).toBe("calc"); // Sheet 4 is due tomorrow
    const la = linParts(q);
    expect(la.some((p) => p.kind === "assignment" && p.title.startsWith("Linear algebra: LA sheet"))).toBe(true);
    expect(q.notes.join(" ")).toContain("Also today, Linear algebra: LA sheet is due");
    expect(questCourseNames(withLin(3), q)).toBe("Calculus 1 + Linear algebra");
    // Ids stay unique across the blocks.
    const ids = q.parts.flatMap((p) => (p.kind === "learn" ? [] : p.problems.map((x) => x.id)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(q.parts.map((p) => p.id)).size).toBe(q.parts.length);
  });

  it("brings back another course's skills as a short review, and none in the main course's exam week", () => {
    const solved: Attempt = { id: "a-lin", skillId: "sk_lin", questId: null, part: "practice", day: addDays(TUE, -1), verdict: "solved", points: 1, maxPoints: 1, hintsUsed: 0, sawWorkedExample: false, activeSeconds: 300, startedAt: 0, gradedAt: 1 };
    // One 5-minute attempt makes the pace 5 min a day, so the slack check would pull Sheet 5 in too: it's done here.
    const doneTaskIds = new Set(sem.assignments[1].tasks.map((t) => t.id));
    const q = plan({ semester: withLin(null), attempts: [solved], doneTaskIds, budgetOverride: 150 });
    const review = linParts(q);
    expect(review.map((p) => p.problems.map((x) => x.skillId))).toEqual([["sk_lin"]]);
    expect(review.reduce((m, p) => m + partMinutes(p), 0)).toBeLessThanOrEqual(150 * 0.25);
    const exam = { ...withLin(null), keyDates: [{ courseId: "calc", date: addDays(TUE, 3), kind: "exam" as const, title: "Quiz 1", skillIds: [] }] };
    expect(linParts(plan({ semester: exam, attempts: [solved], doneTaskIds, budgetOverride: 150 }))).toHaveLength(0);
  });

  it("writes each part for its own course", async () => {
    const semester = { ...withLin(3), courses: [sem.courses[0], { ...lin, teachingLanguage: "German" }] };
    const q = plan({ semester, budgetOverride: 150 });
    const prompts: string[] = [];
    const ask: Ask = async (turns) => (prompts.push(turns[0].content), "");
    const writer = claudeWriter(semester, q, [], ask);
    const la = linParts(q).find((p) => p.kind === "assignment")!;
    await writer.assignment(q, la).catch(() => {});
    expect(prompts[0]).toContain("Course: Linear algebra. Write in German");
  });

  // Nightly 2026-12-20: tomorrow's quest is planned from 00:00, so a sheet due at 00:00 is already past.
  it("a sheet due at the very minute the plan starts is past, not urgent", () => {
    const WED = addDays(TUE, 1);
    const sheet4 = sem.assignments[0];
    const s = { ...sem, assignments: [{ ...sheet4, dueAt: `${WED}T00:00` }, ...sem.assignments.slice(1)] };
    const night = { ...base, semester: s, today: WED, nowLocal: `${WED}T00:00` };
    expect(urgentHomework(night).has(sheet4.id)).toBe(false);
    const q = plan(night);
    expect(q.parts.some((p) => p.kind === "assignment" && p.assignmentId === sheet4.id)).toBe(false);
    // One minute later it's still open on the day before.
    expect(urgentHomework({ ...night, semester: { ...s, assignments: [{ ...sheet4, dueAt: `${WED}T00:01` }] } }).has(sheet4.id)).toBe(true);
  });

  it("a course the student picked keeps the whole day", () => {
    expect(linParts(plan({ semester: withLin(3), budgetOverride: 150, courseId: "calc" }))).toHaveLength(0);
  });

  it("slack check: a later sheet can't wait when doing the earlier ones first would make it late", () => {
    const due5 = (goal: number, tasks: number) => urgentHomework({ ...base, semester: withLin(5, tasks, sem.studyGoal.map(() => goal)) }).has("la");
    expect(due5(210, 2)).toBe(false); // plenty of time: it waits its turn
    expect(due5(40, 12)).toBe(true); // 12 tasks won't fit in 4 short days after Sheet 4
    expect(urgentHomework({ ...base, semester: withLin(2) }).has("la")).toBe(true); // due within 2 days
    // An exam would win the day, but the endangered sheet still gets its block.
    const crowded = { ...withLin(5, 12, sem.studyGoal.map(() => 40)), keyDates: [{ courseId: "calc", date: addDays(TUE, 3), kind: "exam" as const, title: "Quiz 1", skillIds: [] }] };
    const done = new Set(sem.assignments.flatMap((a) => a.tasks.map((t) => t.id)));
    expect(linParts(plan({ semester: crowded, doneTaskIds: done, budgetOverride: 60 })).some((p) => p.kind === "assignment")).toBe(true);
  });

  // Review 2026-12-03: earliest deadline first must hold when the slack check pulls work in.
  const sheets = (aDue: number, aTasks: number, bDue: number, bTasks: number, goal = 60) => ({
    ...withLin(null, 1, sem.studyGoal.map(() => goal)),
    assignments: [
      { id: "A", courseId: "calc", title: "A", dueAt: `${addDays(TUE, aDue)}T10:00`, tasks: Array.from({ length: aTasks }, (_, i) => ({ ...sem.assignments[0].tasks[0], id: `A-${i}`, label: `${i + 1}` })) },
      { id: "B", courseId: "lin", title: "B", dueAt: `${addDays(TUE, bDue)}T10:00`, tasks: Array.from({ length: bTasks }, (_, i) => task(i + 1)) },
    ],
  });
  const firstFlag = (s: ReturnType<typeof sheets>, id: string) => {
    for (let d = 0; d < 30; d++) if (urgentHomework({ ...base, semester: s, today: addDays(TUE, d), nowLocal: `${addDays(TUE, d)}T08:00` }).has(id)) return d;
    return -1;
  };

  it("slack check: when a later sheet would be late, the earlier sheets before it can't wait either", () => {
    // Find a B big enough to be pulled in while A alone fits.
    let n = 1;
    while (n < 200 && !urgentHomework({ ...base, semester: sheets(5, 3, 6, n) }).has("B")) n++;
    const u = urgentHomework({ ...base, semester: sheets(5, 3, 6, n) });
    expect(u.has("B")).toBe(true);
    expect(u.has("A")).toBe(true); // A is due first, so it's worked first
  });

  it("slack check: a sheet is flagged while starting today still finishes it, not once it's already late", () => {
    // One sheet, nothing else. The day it's first flagged, the study days left before it's due must still hold its work:
    // a flag that comes only when it can't be finished any more is too late.
    const one = (n: number) => ({ ...sheets(20, 0, 20, n), assignments: sheets(20, 0, 20, n).assignments.filter((a) => a.id === "B") });
    const perDay = (d: number) => {
      const r = planQuest({ ...base, semester: { ...one(1), assignments: [] }, today: addDays(TUE, d), nowLocal: `${addDays(TUE, d)}T08:00` });
      return r.kind === "quest" ? r.quest.budgetMinutes : 0;
    };
    const perTask = expectedMinutes(linSkill, [], slownessFactor(one(1).skills, []));
    for (const n of [20, 40, 60]) {
      const d = firstFlag(one(n), "B");
      expect(d).toBeGreaterThanOrEqual(0);
      let left = 0;
      for (let k = d; k < 20; k++) left += perDay(k);
      expect(n * perTask).toBeLessThanOrEqual(left);
    }
  });

  // Review 2026-12-05: the slack check counted task time only, while each task on a skill the student hasn't
  // learned also brings its lesson. A sheet of new skills was flagged only once the days left couldn't hold it.
  it("slack check: counts the lessons a sheet's new skills need, each skill once", () => {
    const skill = (i: number) => ({ ...linSkill, id: `sk_lin${i}` });
    const one = (n: number, distinct: boolean) => ({
      ...sheets(20, 0, 20, n),
      skills: [...sem.skills, ...Array.from({ length: n }, (_, i) => skill(i))],
      assignments: sheets(20, 0, 20, n).assignments.filter((a) => a.id === "B").map((a) => ({ ...a, tasks: a.tasks.map((t, i) => ({ ...t, skillId: distinct ? `sk_lin${i}` : "sk_lin0" })) })),
    });
    const perDay = (d: number) => {
      const r = planQuest({ ...base, semester: { ...one(1, true), assignments: [] }, today: addDays(TUE, d), nowLocal: `${addDays(TUE, d)}T08:00` });
      return r.kind === "quest" ? r.quest.budgetMinutes : 0;
    };
    const perTask = expectedMinutes(linSkill, [], slownessFactor(one(1, true).skills, []));
    const lesson = 4 + perTask * 0.5; // lessonMinutes 4 in this semester's settings
    for (const n of [10, 20]) {
      const d = firstFlag(one(n, true), "B");
      expect(d).toBeGreaterThanOrEqual(0);
      let left = 0;
      for (let k = d; k < 20; k++) left += perDay(k);
      expect(n * (perTask + lesson)).toBeLessThanOrEqual(left);
      // The same tasks on one skill need one lesson, so that sheet can wait longer.
      expect(firstFlag(one(n, false), "B")).toBeGreaterThan(d);
    }
  });

  it("another course's later sheet doesn't take time from the main course's earlier sheet", () => {
    // Main: calc (Sheet 4 due tomorrow). Calc's next sheet is due in 5 days, Linear algebra's in 6.
    const s = { ...withLin(6, 4), assignments: [sem.assignments[0], { ...sem.assignments[1], dueAt: `${addDays(TUE, 5)}T11:00` }, ...withLin(6, 4).assignments.filter((a) => a.id === "la")] };
    for (const budget of [60, 90, 120, 150]) {
      const q = plan({ semester: s, budgetOverride: budget });
      const has = (id: string) => q.parts.some((p) => p.kind === "assignment" && p.assignmentId === id);
      if (has("la")) expect(has(sem.assignments[1].id)).toBe(true);
    }
  });

  it("a deadline without its sheet doesn't hold back another course's sheet that can be worked on", () => {
    // Calculus has only a deadline in 3 days whose sheet isn't in yet; Linear algebra's real sheet is due in 4.
    const s = { ...withLin(4, 2), assignments: [{ id: "kz", courseId: "calc", title: "Kreuzerl", dueAt: `${addDays(TUE, 3)}T11:00`, tasks: [] }, ...withLin(4, 2).assignments.filter((a) => a.id === "la")] };
    const q = plan({ semester: s, budgetOverride: 120 });
    expect(q.courseId).toBe("calc"); // the missing sheet still takes the main block (design: "Missing sheets")
    expect(linParts(q).some((p) => p.kind === "assignment" && p.assignmentId === "la")).toBe(true);
  });
});

describe("helpers", () => {
  it("formats due dates", () => {
    expect(formatDue("2026-11-04T11:00", "2026-11-03")).toBe("tomorrow 11:00");
    expect(formatDue("2026-11-06T11:00", "2026-11-03")).toBe("Friday 11:00");
  });
  it("counts lecture minutes", () => {
    expect(busyMinutes(sem.timetable, 2)).toBe(90);
    expect(busyMinutes(sem.timetable, 0)).toBe(0);
  });
  it("parses sections", () => {
    const s = parseSections("=== P1 PROMPT ===\nSimplify $\\frac{a}{b}$\n=== p1 answer ===\n42\n");
    expect(s.get("P1 PROMPT")).toBe("Simplify $\\frac{a}{b}$");
    expect(s.get("P1 ANSWER")).toBe("42");
  });
});

describe("writing", () => {
  it("fills every part through the writer", async () => {
    const q = await writeQuest(plan(), sampleWriter(SAMPLE_SKILLS));
    for (const p of q.parts) {
      if (p.kind === "learn") expect(p.body).not.toBe("");
      else {
        if (p.kind === "lesson") expect(p.body).toContain("Worked example");
        for (const pr of p.problems) expect(pr.prompt && pr.answerKey).toBeTruthy();
      }
    }
  });

  it("retries once when a section is missing, then fails", async () => {
    const q = plan();
    const part = q.parts.find((p) => p.kind === "practice") as ProblemPart;
    let calls = 0;
    const good = part.problems.map((p) => `=== ${p.id} PROMPT ===\nx\n=== ${p.id} ANSWER ===\ny`).join("\n");
    const ask: Ask = async () => (++calls === 1 ? "=== P1 PROMPT ===\nonly this" : good);
    const out = await claudeWriter(sem, q, [], ask).practice(q, part);
    expect(calls).toBe(2);
    expect(out[0].prompt).toBe("x");
    const bad: Ask = async () => "nothing";
    await expect(claudeWriter(sem, q, [], bad).practice(q, part)).rejects.toThrow(/Couldn't write/);
  });
});

describe("hand-in and the gate", () => {
  it("grades a gate, locks later parts when a fundamental isn't understood, and finishes", async () => {
    const q = await writeQuest(plan(), sampleWriter(SAMPLE_SKILLS));
    const gate = q.parts.find((p) => p.kind === "practice") as ProblemPart;
    const work = {
      [gate.problems[0].id]: { answerText: "n+1", files: [], hintsShown: 0, sawSimilar: false, activeSeconds: 120, startedAt: 1 },
      [gate.problems[1].id]: { answerText: "", files: [], hintsShown: 0, sawSimilar: false, activeSeconds: 30, startedAt: 1 },
    };
    const res = await handIn({
      quest: q, problems: gate.problems.map((problem) => ({ problem, part: gate })), work, images: {},
      semester: sem, today: TUE, nowLocal: `${TUE}T09:00`, ask: sampleGradingAsk, now: 1000,
    });
    expect(res.attempts).toHaveLength(3);
    expect(res.attempts[0].activeSeconds).toBe(120);
    expect(res.reviews.length).toBe(2);
    const progress = { ...emptyProgress(q.id), work: res.work, handedIn: [gate.id] };
    expect(gateFailed(gate, progress)).toBe(true);
    const hw = q.parts.find((p) => p.kind === "assignment")!;
    expect(lockedParts(q, progress).has(hw.id)).toBe(true);
    expect(lockedParts(q, { ...progress, gatesCleared: [gate.id] }).has(hw.id)).toBe(false);
    expect(isFinished(q, progress)).toBe(false);
    const all = q.parts.map((p) => p.id);
    expect(ungraded(q, { ...progress, handedIn: all }).map((x) => x.problem.label ?? x.part.kind)).toEqual(["lesson", "lesson", "lesson", "4.2a", "4.2b"]);
    expect(isFinished(q, { ...progress, handedIn: all })).toBe(false);
    expect(doneTasks([{ quest: q, progress }]).size).toBe(0);
  });

  it("tells grading that open homework must not reveal the answer", async () => {
    const q = await writeQuest(plan(), sampleWriter(SAMPLE_SKILLS));
    const hw = q.parts.find((p) => p.kind === "assignment") as ProblemPart;
    let prompt = "";
    const ask: Ask = async (turns) => {
      prompt = turns[0].content;
      return sampleGradingAsk(turns);
    };
    await handIn({
      quest: q, problems: hw.problems.map((problem) => ({ problem, part: hw })),
      work: Object.fromEntries(hw.problems.map((p) => [p.id, { answerText: "ratio → 2, diverges", files: [], hintsShown: 1, sawSimilar: false, activeSeconds: 600, startedAt: 1 }])),
      images: {}, semester: sem, today: TUE, nowLocal: `${TUE}T09:00`, ask,
    });
    expect(prompt).toContain("do NOT give the full answer");
    expect(prompt).toContain("Hints used: 1");
  });

  it("hands the writer the student's recent wrong steps, cleared by a later clean solve", async () => {
    const { recentMistakes } = await import("../src/quests/plan");
    const name = (id: string) => SAMPLE_SKILLS.find((s) => s.id === id)?.name;
    const MON = addDays(TUE, -1);
    const q = (date: string, createdAt: number) => ({ ...plan(), id: `q_${date}_${createdAt}`, date, createdAt });
    const hw = (x: Quest) => (x.parts.find((p) => p.kind === "assignment") as ProblemPart).problems;
    const ratio = (x: Quest) => (x.parts[2] as ProblemPart).problems[0];
    const w = (o: object) => ({ answerText: "my work", files: [], ...o });
    const mon = q(MON, 1);
    const monWork = {
      // 4.2a wrong, blamed on a fundamental: filed under both skills
      [hw(mon)[0].id]: w({ verdict: "not_understood", firstWrongStep: "ratio (2n+2)!/(2n)! = 2", fundamentalSkillId: "sk_factorial-quotients" }),
      // a slip still waiting for the student's answer, a blank answer, and the lesson's ratio problem: not reasoning mistakes yet
      [hw(mon)[1].id]: w({ verdict: "slip", slipAnswer: null, firstWrongStep: "last line" }),
      [ratio(mon).id]: w({ answerText: "", verdict: "not_understood", firstWrongStep: "No answer." }),
    };
    const old = q(addDays(TUE, -20), 0);
    const oldWork = { [ratio(old).id]: w({ verdict: "not_understood", firstWrongStep: "too old" }) };
    let m = recentMistakes([{ quest: mon, progress: { work: monWork } }, { quest: old, progress: { work: oldWork } }], name, TUE);
    expect(Object.keys(m).sort()).toEqual([hw(mon)[0].skillId, "sk_factorial-quotients"].sort());
    expect(m["sk_factorial-quotients"][0]).toContain('went wrong at "ratio (2n+2)!/(2n)! = 2"; the grader traced it to: ' + name("sk_factorial-quotients"));
    // A disputed slip counts; the same skill solved cleanly later the same day clears it, wrong again later brings it back.
    const tue = q(TUE, 2);
    const tueWork = { [ratio(tue).id]: w({ verdict: "solved" }) };
    const sameDayEarlier = q(TUE, 1);
    const earlierWork = { [ratio(sameDayEarlier).id]: w({ verdict: "slip", slipAnswer: "disputed", firstWrongStep: "limit 1 means converges" }) };
    m = recentMistakes([{ quest: tue, progress: { work: tueWork } }, { quest: sameDayEarlier, progress: { work: earlierWork } }], name, TUE);
    expect(m[ratio(tue).skillId]).toBeUndefined();
    m = recentMistakes([{ quest: tue, progress: { work: earlierWork } }, { quest: sameDayEarlier, progress: { work: tueWork } }], name, TUE);
    expect(m[ratio(tue).skillId][0]).toContain(`${name(ratio(tue).skillId)} (lesson, ${TUE}): went wrong at "limit 1 means converges"`);
    // Newest first, at most 2 per skill.
    const days = [-4, -3, -2].map((d, i) => ({ quest: q(addDays(TUE, d), i), progress: { work: { [hw(mon)[0].id]: w({ verdict: "not_understood", firstWrongStep: `step ${d}` }) } } }));
    m = recentMistakes(days, name, TUE);
    expect(m[hw(mon)[0].skillId].map((l) => l.match(/step -\d/)![0])).toEqual(["step -2", "step -3"]);
    expect(recentMistakes([], name, TUE)).toEqual({});
  });

  it("puts the wrong steps only into the parts on those skills", async () => {
    const { lessonTurns, assignmentTurns } = await import("../src/quests/write");
    const q = await writeQuest(plan(), sampleWriter(SAMPLE_SKILLS));
    const hw = q.parts.find((p) => p.kind === "assignment") as ProblemPart;
    const lessons = q.parts.filter((p) => p.kind === "lesson") as ProblemPart[];
    const ctx = { course: sem.courses[0], skills: new Map(SAMPLE_SKILLS.map((s) => [s.id, s])), known: [], feel: [], mistakes: { [lessons[1].skillIds![0]]: ["Ratio test: went wrong at \"limit 1 means converges\""] } };
    expect(lessonTurns(q, lessons[1], ctx)[0].content).toContain("limit 1 means converges");
    expect(lessonTurns(q, lessons[0], ctx)[0].content).not.toContain("went wrong");
    expect(hw.problems[0].skillId).toBe(lessons[1].skillIds![0]);
    expect(assignmentTurns(hw, ctx)[0].content).toContain("limit 1 means converges");
  });

  it("collects recent blockers", () => {
    const q = plan();
    const rec = { quest: q, progress: { work: { p1: { verdict: "not_understood", fundamentalSkillId: "sk_rational-limits" } } } };
    expect(recentBlockers([rec], TUE)).toEqual(["sk_rational-limits"]);
  });
});

describe("points and the mistake review", () => {
  it("gives no finishing bonus when nothing was solved", async () => {
    const { questBonus } = await import("../src/mastery/replay");
    expect(questBonus(0, 7)).toBe(0);
    expect(questBonus(7, 7)).toBe(25);
    expect(questBonus(3, 6)).toBe(13);
  });

  it("lists not-understood problems and disputed slips, and opens with them", async () => {
    const { questMistakes, newReviewChat, reviewRules } = await import("../src/quests/review");
    const q = await writeQuest(plan(), sampleWriter(SAMPLE_SKILLS));
    const check = q.parts[0] as ProblemPart;
    const hw = q.parts.find((p) => p.kind === "assignment") as ProblemPart;
    const w = (verdict: "solved" | "slip" | "not_understood", slipAnswer: "confirmed" | "disputed" | null = null) => ({
      answerText: "x", files: [], hintsShown: 0, sawSimilar: false, activeSeconds: 1, startedAt: 1, attemptId: "a", verdict, points: 0, feedback: "f", slipAnswer,
    });
    const progress = {
      ...emptyProgress(q.id),
      work: { [check.problems[0].id]: w("solved"), [check.problems[1].id]: w("slip", "confirmed"), [check.problems[2].id]: w("slip", "disputed"), [hw.problems[0].id]: w("not_understood") },
    };
    const skills = new Map(SAMPLE_SKILLS.map((s) => [s.id, s]));
    const m = questMistakes(q, progress, skills, sem.assignments, `${TUE}T09:00`);
    expect(m.map((x) => x.problem.id)).toEqual([check.problems[2].id, hw.problems[0].id]);
    expect(m[1].homeworkOpen).toBe(true);
    expect(reviewRules(m, "Calculus 1", () => "English")).toContain("NEVER reveal it");
    expect(newReviewChat(q, m).messages[0].text).toContain("Task 4.2a");
    // Mixed day: a part from another course is discussed in that course's language; unknown language falls back.
    const mixed = { ...q, parts: q.parts.map((p) => (p === hw ? { ...p, courseId: "physics" } : p)) };
    const mm = questMistakes(mixed, progress, skills, sem.assignments, `${TUE}T09:00`);
    expect(mm.map((x) => x.courseId)).toEqual([q.courseId, "physics"]);
    const rules = reviewRules(mm, "Calculus 1 + Physics", (id) => (id === "physics" ? "" : "Deutsch"));
    expect(rules).toContain("Language: Deutsch");
    expect(rules).toContain("Language: the language the problem is written in");
  });
});

describe("round 4", () => {
  it("resolves a mistake only on a passed check problem, once", async () => {
    const { applyChecks, checkResults, questMistakes } = await import("../src/quests/review");
    const q = await writeQuest(plan(), sampleWriter(SAMPLE_SKILLS));
    const hw = q.parts.find((p) => p.kind === "assignment") as ProblemPart;
    const progress = {
      ...emptyProgress(q.id),
      work: Object.fromEntries(hw.problems.map((p, i) => [p.id, { answerText: "x", files: [], hintsShown: 0, sawSimilar: false, activeSeconds: 1, startedAt: 1, attemptId: `att${i}`, verdict: "not_understood" as const, points: 0, feedback: "f" }])),
    };
    const skills = new Map(SAMPLE_SKILLS.map((s) => [s.id, s]));
    const m = questMistakes(q, progress, skills, sem.assignments, `${TUE}T09:00`);
    const review = (attemptId: string) => ({ attemptId, kind: "real_error" as const, status: "open" as const, slipAnswer: null, slipQuestion: null, chatId: null, updatedAt: 0 });
    const chat = {
      id: "c", title: "", createdAt: 0, updatedAt: 0, notes: [],
      messages: [
        { id: "1", role: "assistant" as const, text: `Not quite. [[check:failed:${hw.problems[0].id}]]`, createdAt: 1 },
        { id: "2", role: "assistant" as const, text: `Right! [[check:passed:${hw.problems[0].id}]]`, createdAt: 2 },
        { id: "3", role: "assistant" as const, text: `Not yet [[check:failed:${hw.problems[1].id}]]`, createdAt: 3 },
      ],
    };
    const res = checkResults(chat);
    const out = applyChecks(m, res, [review("att0"), review("att1")], q.id, TUE, 5);
    expect(out.attempts.map((a) => [a.skillId, a.part, a.verdict])).toEqual([["sk_ratio-test", "review", "solved"]]);
    expect(out.reviews.map((r) => [r.attemptId, r.status])).toEqual([["att0", "resolved"]]);
    // already resolved: nothing new
    expect(applyChecks(m, res, [{ ...review("att0"), status: "resolved" }], q.id, TUE, 6).attempts).toHaveLength(0);
  });

  it("hides app markers from what the student sees", async () => {
    const { stripMarkers } = await import("../src/lib/markdown");
    expect(stripMarkers("Correct. [[check:passed:p3]]")).toBe("Correct.");
  });

  it("lessons come with a key rule, and lesson prompts ask for one", async () => {
    const { lessonTurns } = await import("../src/quests/write");
    const q = await writeQuest(plan(), sampleWriter(SAMPLE_SKILLS));
    const lesson = q.parts.find((p) => p.kind === "lesson") as ProblemPart;
    expect(lesson.keyRule).toBeTruthy();
    const ctx = { course: sem.courses[0], skills: new Map(SAMPLE_SKILLS.map((s) => [s.id, s])), known: [], feel: ["Ratio test: too hard (lesson, 2026-11-02)"] };
    const t = lessonTurns(q, lesson, ctx)[0].content;
    expect(t).toContain("=== KEY RULE ===");
    expect(t).toContain("Ratio test: too hard");
  });

  it("collects how parts felt and what was carried over", async () => {
    const { recentFeel, carriedOver } = await import("../src/quests/plan");
    const q1 = plan();
    const lesson = q1.parts.find((p) => p.kind === "lesson")!;
    const r1 = { quest: q1, progress: { ...emptyProgress(q1.id), ratings: { [lesson.id]: "hard" as const } } };
    const feel = recentFeel([r1], (id) => SAMPLE_SKILLS.find((s) => s.id === id)?.name, TUE);
    expect(feel[0]).toContain("too hard");
    const wed = "2026-11-04";
    const q2 = plan({ today: wed, nowLocal: `${wed}T08:00` });
    expect(carriedOver([r1], q2).map((c) => c.label)).toContain("4.2a");
  });
});

describe("writeQuest pacing", () => {
  it("writes at most two parts at once and keeps written parts when one fails", async () => {
    const base = sampleWriter(SAMPLE_SKILLS);
    let running = 0;
    let peak = 0;
    let calls = 0;
    const slow = <T,>(fn: () => Promise<T>) => async () => {
      running++;
      peak = Math.max(peak, running);
      calls++;
      const fail = calls === 3;
      await new Promise((r) => setTimeout(r, 5));
      running--;
      if (fail) throw { code: "rate_limited", message: "busy" };
      return fn();
    };
    const writer = {
      learn: (q: Quest, p: never) => slow(() => base.learn(q, p))(),
      lesson: (q: Quest, p: never) => slow(() => base.lesson(q, p))(),
      practice: (q: Quest, p: never) => slow(() => base.practice(q, p))(),
      assignment: (q: Quest, p: never) => slow(() => base.assignment(q, p))(),
    } as unknown as typeof base;
    const p = plan();
    let err: QuestIncomplete | null = null;
    try {
      await writeQuest(p, writer);
    } catch (e) {
      err = e as QuestIncomplete;
    }
    expect(peak).toBeLessThanOrEqual(2);
    expect(err).toBeInstanceOf(QuestIncomplete);
    expect(err!.code).toBe("rate_limited");
    const again = await writeQuest(err!.quest, base, undefined, { skip: new Set(err!.writtenIds) });
    expect(again.parts).toHaveLength(p.parts.length);
  });
});

describe("Anki deck", () => {
  it("reads front | back lines and skips NONE", () => {
    expect(parseCards("NONE")).toEqual([]);
    expect(parseCards("- el perro | the dog\nla casa | the house | home")).toEqual([
      { front: "el perro", back: "the dog" },
      { front: "la casa", back: "the house | home" },
    ]);
  });

  it("writes a deck once, then tests it after an Anki step, and exports one card per front", () => {
    const semester = { ...sampleSemester("2026-11-23"), questSettings: { anki: true } };
    const skill = semester.skills[0];
    const problem = (id: string) => ({ id, skillId: skill.id, prompt: "", answerKey: "", hints: [], similarSolved: null, expMinutes: 4, maxPoints: 2 });
    const cards = parseCards("el perro | the dog\nla casa | the house");
    const lessonQuest = { id: "q1", date: "2026-11-23", courseId: skill.courseId, createdAt: 1, plannedMinutes: 10, budgetMinutes: 10, reason: "", notes: [],
      parts: [{ kind: "lesson", id: "part1", title: "Animals", gate: false, skillIds: [skill.id], problems: [problem("p1")], cards }] } as Quest;
    const records = [{ quest: lessonQuest, progress: emptyProgress("q1") }];
    const later = { ...lessonQuest, id: "q2", createdAt: 2, parts: [{ ...lessonQuest.parts[0], cards: undefined, problems: [problem("p1")] }] } as Quest;
    addAnki(later, records, semester);
    expect(later.parts.map((p) => p.kind)).toEqual(["learn", "practice"]);
    expect((later.parts[1] as ProblemPart).problems[0].cards).toEqual(cards);
    expect(later.plannedMinutes).toBe(4 + 6); // the test's problem plus the Anki step; a test has no reading time
    const deck = ankiDeck(later, records, semester)!;
    expect(deck.count).toBe(2);
    expect(deck.text).toContain("#guid column:1\n#deck column:2\n");
    expect(deck.text).toContain("\tel perro\tthe dog");
    expect(ankiDeck(later, [], { ...semester })).toBeNull();
  });

  it("fits the Anki step into the quest's budget", () => {
    const semester = { ...sem, questSettings: { anki: true } };
    const cards = Array.from({ length: 8 }, (_, i) => ({ front: `t${i}`, back: `m${i}` }));
    const lessons = sem.skills.map((s, i) => ({ kind: "lesson", id: `l${i}`, title: s.name, gate: false, skillIds: [s.id], problems: [], cards }));
    const records = [{ quest: { id: "q0", date: "2026-11-01", courseId: "calc", createdAt: 0, plannedMinutes: 0, budgetMinutes: 0, reason: "", notes: [], parts: lessons } as Quest, progress: emptyProgress("q0") }];
    const q = plan({ semester, deckSizes: deckSizes(records, semester) });
    addAnki(q, records, semester);
    expect(q.parts[0].kind).toBe("learn");
    expect(q.plannedMinutes).toBeLessThanOrEqual(q.budgetMinutes * 1.1);
  });
});

describe("realistic part times", () => {
  it("sizes a text in word-equivalents, formulas counting extra", () => {
    expect(textSize("The sum $a+b$ is\n\n$$x^2$$\n\nfine, and \\(y\\) too.")).toBe(6 + 2 * 4 + 15);
  });

  it("gives lessons 8 reading minutes by default, so less fits in the same budget", () => {
    const q = plan({ semester: sampleSemester(TUE, 0) });
    expect(q.parts.map((p) => p.kind)).toEqual(["practice", "lesson", "lesson", "assignment"]);
    expect((q.parts[1] as ProblemPart).readMinutes).toBe(8);
    expect(q.readRate).toBe(60);
    expect(q.notes.join(" ")).toContain("doesn't fit today");
  });

  it("sets each lesson's reading minutes from its written text, and asks Claude for a length", async () => {
    const planned = plan();
    const q = await writeQuest({ ...planned, readRate: 30 }, sampleWriter(SAMPLE_SKILLS));
    const l = q.parts.find((p) => p.kind === "lesson") as ProblemPart;
    expect(l.readMinutes).toBe(readMinutes(l.body!, 30));
    expect(q.plannedMinutes).toBe(q.parts.reduce((s, p) => s + partMinutes(p), 0));
    let prompt = "";
    const ask: Ask = async (turns) => ((prompt ||= String(turns[0].content)), "");
    const slow = { ...planned, readRate: 30 };
    await claudeWriter(sem, slow, [], ask).lesson(slow, slow.parts[1] as ProblemPart).catch(() => {});
    expect(prompt).toContain("about 120 words"); // 4 min × 30
  });

  it("learns the reading rate from timed reads and counts reading per day", async () => {
    const q = await writeQuest(plan(), sampleWriter(SAMPLE_SKILLS));
    const lessons = q.parts.filter((p): p is ProblemPart => p.kind === "lesson");
    const size = textSize(lessons[0].body!);
    const progress = { ...emptyProgress(q.id), read: { [lessons[0].id]: 60 * (size / 20), [lessons[1].id]: 10 } };
    expect(readingOf([])).toEqual({ rate: 60, minutesByDay: new Map() });
    const r = readingOf([{ quest: q, progress }]);
    expect(r.rate).toBe(25); // 20 per minute, kept at the lower bound; the 10-second read doesn't count
    expect(r.minutesByDay.get(TUE)).toBeCloseTo((60 * (size / 20) + 10) / 60);
  });
});

describe("dismissing parts", () => {
  it("counts dismissed parts as done but never grades them; handed-in parts still are", () => {
    const q = plan();
    const [first, second, ...rest] = q.parts;
    const p0 = { ...emptyProgress(q.id), handedIn: [first.id] };
    const p1 = dismissParts(q, p0, [second.id]);
    expect(p1.dismissed).toEqual([second.id]);
    expect(allHandedIn(q, p1)).toBe(false);
    const p2 = dismissParts(q, p1); // the whole rest of the quest
    expect(p2.dismissed).toEqual([second.id, ...rest.map((p) => p.id)]);
    expect(allHandedIn(q, p2)).toBe(true);
    expect(new Set(ungraded(q, p2).map((x) => x.part.id))).toEqual(new Set([first.id]));
    expect(dismissParts(q, p2)).toBe(p2); // nothing left to dismiss
    // Dismissed whole, with nothing handed in: finished, nothing to grade, no summary.
    const all = dismissParts(q, emptyProgress(q.id));
    expect(isFinished(q, all)).toBe(true);
    expect(all.finishedAt).toBeNull();
  });
});

describe("questOutcome (done-quests list)", () => {
  // The sample quest: 5 parts, every problem worth points; a graded problem gets its points in work.
  const q = plan();
  const probs = q.parts.flatMap((p) => (p.kind === "learn" ? [] : p.problems));
  const max = probs.reduce((s, p) => s + p.maxPoints, 0);
  const graded = (ids: string[], right: boolean) => Object.fromEntries(q.parts.filter((p) => ids.includes(p.id)).flatMap((p) => (p.kind === "learn" ? [] : p.problems)).map((p) => [p.id, { verdict: right ? "solved" : "not_understood", points: right ? p.maxPoints : 0 }]));
  const prog = (handedIn: string[], work: Record<string, unknown> = {}, dismissed?: string[]) => ({ ...emptyProgress(q.id), handedIn, work, ...(dismissed && { dismissed }) }) as Parameters<typeof questOutcome>[1];
  const ids = q.parts.map((p) => p.id);

  it("an untouched past quest is missed, never done", () => {
    expect(questOutcome(q, prog([]))).toMatchObject({ kind: "missed", points: 0, max, handedIn: 0, parts: 5 });
  });
  it("all handed in and graded: the share right covers the whole quest", () => {
    const o = questOutcome(q, prog(ids, { ...graded(ids.slice(0, 2), true), ...graded(ids.slice(2), false) }));
    expect(o.kind).toBe("graded");
    expect(o.points).toBeGreaterThan(0);
    expect(o.points).toBeLessThan(max);
  });
  it("part handed in and graded, rest untouched: unfinished, with what was earned", () => {
    const o = questOutcome(q, prog([ids[0]], graded([ids[0]], true)));
    expect(o).toMatchObject({ kind: "unfinished", handedIn: 1, max });
    expect(o.points).toBeGreaterThan(0);
  });
  it("handed in but not graded yet: waiting, even when the rest is missing", () => {
    expect(questOutcome(q, prog([ids[0]])).kind).toBe("waiting");
    expect(questOutcome(q, prog(ids)).kind).toBe("waiting");
  });
  it("dismissed parts aren't counted as handed in, and earn nothing", () => {
    expect(questOutcome(q, dismissParts(q, prog([])))).toMatchObject({ kind: "dismissed", handedIn: 0 });
    // One part handed in and solved, the rest dismissed: graded, but only that part's points out of the whole quest.
    const p = dismissParts(q, prog([ids[0]], graded([ids[0]], true)));
    expect(questOutcome(q, p)).toMatchObject({ kind: "graded", handedIn: 1, max });
  });
});

describe("Explain it (Feynman)", () => {
  it("has the first skill coming back explained in the student's own words before the warm-up", () => {
    const miss: Attempt = { id: "m1", skillId: "sk_geometric", questId: null, part: "practice", day: "2026-11-02", verdict: "not_understood", points: 0, maxPoints: 2, hintsUsed: 0, sawWorkedExample: false, activeSeconds: 0, startedAt: 0, gradedAt: 1 };
    const q = plan({ attempts: [miss], budgetOverride: 120 });
    const [explain, warm] = q.parts as ProblemPart[];
    expect(explain).toMatchObject({ kind: "practice", explain: true });
    expect(explain.problems).toMatchObject([{ skillId: "sk_geometric", expMinutes: 6 }]);
    expect(warm.title).toContain("Warm-up");
    expect(warm.problems.map((p) => p.skillId)).toContain("sk_geometric");
    expect(plan().parts.some((p) => p.kind !== "learn" && p.explain)).toBe(false);
  });
});
