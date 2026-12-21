import { describe, expect, it, vi } from "vitest";
import { alreadyInCalendar, applyWant, datedEntries, entryPlan, inCalendarTurns, parseInCalendar, busyLines, calendarTaskSetup, calendarWant, parseTimes, pickTimes, planStep, studyEntries, type CalendarWritten } from "../src/quests/times";
import type { Semester } from "../src/quests/types";
import { addDays } from "../src/mastery/days";
import { aheadIsStale } from "../src/platform/calendar";
import type { QuestRecord } from "../src/quests/types";
import { toEvents } from "../src/platform/calendar";
import { calendarTaskNotice } from "../src/orchestrator/signals";

const want = (times: { start: string; end: string }[], day = "2026-11-24", questId = "q1") =>
  calendarWant(day, questId, studyEntries({ day, times, courseName: "Analysis", quest: { reason: "Exam on Friday.", parts: [] } as never, timeZone: "Europe/Vienna", url: null }));
const rec = (id: string, handedIn: string[] = [], date = "2026-11-24") =>
  ({ quest: { id, date, parts: [{ id: "p1" }, { id: "p2" }] }, progress: { handedIn } }) as unknown as QuestRecord;

describe("study times", () => {
  it("reads blocks from a reply: sorted, valid, no overlaps, at most three", () => {
    expect(parseTimes("16:00-17:00\n9:30 – 10:15\n16:30-16:45\n25:00-26:00\n18:00-17:00\n19:00-19:30\n20:00-20:30")).toEqual([
      { start: "09:30", end: "10:15" },
      { start: "16:00", end: "17:00" },
      { start: "19:00", end: "19:30" },
    ]);
    expect(parseTimes("no time tomorrow")).toEqual([]);
  });

  it("keys the plan by day and times, so only a changed plan is written again", () => {
    expect(want([{ start: "16:00", end: "17:00" }]).key).toBe(want([{ start: "16:00", end: "17:00" }]).key);
    expect(want([{ start: "16:00", end: "17:00" }]).key).not.toBe(want([{ start: "16:30", end: "17:30" }]).key);
  });

  it("replaces the earlier entries and records the new ones", async () => {
    const remove = vi.fn(async () => {});
    const create = vi.fn(async () => "new1");
    const old: CalendarWritten = { key: "old", day: "2026-11-23", ids: ["old1"], taskSeenAt: 5 };
    const w = want([{ start: "16:00", end: "17:00" }]);
    const next = await applyWant(w, old, "2026-11-23", { create, remove });
    expect(remove).toHaveBeenCalledWith(["old1"]);
    expect(next).toEqual({ key: w.key, day: w.day, ids: ["new1"], sigs: ["2026-11-24 16:00-17:00 Study · Analysis"], taskSeenAt: 5 });
    expect(await applyWant(w, next, "2026-11-23", { create, remove })).toBeNull();
    expect(await applyWant(w, null, "2026-11-25", { create, remove })).toBeNull();
  });

  it("saves a half-written plan without its key, so the next try starts clean", async () => {
    let n = 0;
    const create = async () => {
      if (n++) throw new Error("quota");
      return "a";
    };
    const next = await applyWant(want([{ start: "08:00", end: "09:00" }, { start: "10:00", end: "11:00" }]), null, "2026-11-24", { create, remove: async () => {} });
    expect(next).toMatchObject({ key: "", ids: ["a"], sigs: ["2026-11-24 08:00-09:00 Study · Analysis"] });
  });

  it("keeps entries that stay and only touches what changed", async () => {
    const two = want([{ start: "08:00", end: "09:00" }, { start: "16:00", end: "17:00" }]);
    const written = (await applyWant(two, null, "2026-11-24", { create: async (e) => e.start, remove: async () => {} }))!;
    const remove = vi.fn(async () => {});
    const create = vi.fn(async () => "x");
    const next = await applyWant(want([{ start: "08:00", end: "09:00" }]), written, "2026-11-24", { create, remove });
    expect(remove).toHaveBeenCalledWith(["16:00"]);
    expect(create).not.toHaveBeenCalled();
    expect(next?.ids).toEqual(["08:00"]);
  });

  it("never treats StudyDesk's own entries as commitments", () => {
    const raw = [
      { summary: "Study · Analysis", description: "[StudyDesk] Exam on Friday.", start: { dateTime: "2026-11-24T16:00:00+01:00" }, end: { dateTime: "2026-11-24T17:00:00+01:00" } },
      { summary: "Lecture", start: { dateTime: "2026-11-24T08:00:00+01:00" }, end: { dateTime: "2026-11-24T10:00:00+01:00" } },
    ];
    expect(toEvents(raw).map((e) => e.title)).toEqual(["Lecture"]);
  });
});

describe("never on top of a lecture (24 Nov: a block sat on the Physik VU)", () => {
  const quest = { plannedMinutes: 180, parts: [{ title: "Lesson" }] } as never;

  it("drops a picked block that overlaps something fixed, or starts before now", async () => {
    const times = await pickTimes(async () => "10:30-11:30\n13:00-14:05\n15:00-16:00", { quest, courseName: "Math", weekday: "Tuesday", events: ["10:15-11:45 Physik VU"], notes: "", after: "10:20" });
    expect(times.map((t) => t.start)).toEqual(["13:00", "15:00"]);
    const early = await pickTimes(async () => "09:00-10:00\n12:00-13:00", { quest, courseName: "Math", weekday: "Tuesday", events: [], notes: "", after: "11:00" });
    expect(early.map((t) => t.start)).toEqual(["12:00"]);
  });

  it("counts the weekly timetable too, once per slot", () => {
    const timetable = [
      { weekday: 2, start: "10:15", end: "11:45", kind: "lecture", title: "Physik VU", courseId: null },
      { weekday: 2, start: "16:00", end: "17:30", kind: "exercise", title: "Math UE", courseId: null },
      { weekday: 3, start: "08:00", end: "09:00", kind: "lecture", title: "Other day", courseId: null },
    ] as never;
    expect(busyLines(["10:15-11:45 Physik für EEE VU, Gruppe 5"], timetable, 2)).toEqual(["10:15-11:45 Physik für EEE VU, Gruppe 5", "16:00-17:30 Math UE"]);
  });

  it("reads the calendar again when the last read has no timed events (made before this update)", () => {
    const now = Date.now();
    expect(aheadIsStale({ readAt: now, from: "2026-11-24", days: 14, busy: {} }, "2026-11-24", now)).toBe(true);
    expect(aheadIsStale({ readAt: now, from: "2026-11-24", days: 14, busy: {}, events: {}, lines: [] }, "2026-11-24", now)).toBe(false);
  });

  it("keeps the entry's note short", () => {
    const [e] = studyEntries({ day: "2026-11-24", times: [{ start: "13:00", end: "14:00" }], courseName: "Math", quest: { reason: "Sheet 7 is due tomorrow 11:00. Beispiel 7.1 and 7.2 need a lot.", parts: [] } as never, timeZone: "Europe/Vienna", url: null });
    expect(e.description).toBe("[StudyDesk] Sheet 7 is due tomorrow 11:00.");
  });

  it("makes each entry an if-then plan: time, place and the part to open first", () => {
    const quest = {
      reason: "Exam on Friday.",
      parts: [
        { id: "a", kind: "learn", title: "Series", estMinutes: 20 },
        { id: "b", kind: "lesson", title: "Ratio test", readMinutes: 5, problems: [{ expMinutes: 25 }] },
        { id: "c", kind: "assignment", title: "Sheet 4", problems: [{ expMinutes: 30 }] },
      ],
    } as never;
    const times = parseTimes("16:00-16:50 library\n18:00-18:45");
    expect(times).toEqual([{ start: "16:00", end: "16:50", place: "library" }, { start: "18:00", end: "18:45" }]);
    const [a, b] = studyEntries({ day: "2026-11-24", times, courseName: "Math", quest, timeZone: "Europe/Vienna", url: null });
    expect(a.description).toBe('[StudyDesk] 16:00, library: open part 1, "Series". Exam on Friday.');
    expect(a.location).toBe("library");
    expect(a.title).toBe("Study · Math · part 1");
    expect(b.description).toBe('[StudyDesk] 18:00: open part 3, "Sheet 4". Exam on Friday.');
    expect(b.location).toBeUndefined();
    const [later] = studyEntries({ day: "2026-11-24", times: [times[1]], courseName: "Math", quest, done: ["a"], timeZone: "Europe/Vienna", url: null });
    expect(later.description).toContain('open part 2, "Ratio test"');
    expect(calendarWant("2026-11-24", "q", [a]).instructions).toContain('"location":"library"');
  });
});

describe("today's quest and its entries", () => {
  it("picks times for a quest the page wrote or a replacement, but not for a finished one", () => {
    expect(planStep(null, rec("q1"), "2026-11-24", "10:00")).toBe("pick");
    expect(planStep(want([{ start: "16:00", end: "17:00" }], "2026-11-24", "old"), rec("q2"), "2026-11-24", "10:00")).toBe("pick");
    expect(planStep(null, rec("q1", ["p1", "p2"]), "2026-11-24", "10:00")).toBeNull();
    expect(planStep(want([{ start: "16:00", end: "17:00" }]), rec("q1"), "2026-11-24", "10:00")).toBeNull();
  });

  it("never replaces tomorrow's plan from the nightly run", () => {
    expect(planStep(want([{ start: "09:00", end: "10:00" }], "2026-11-25", "qt"), rec("q1"), "2026-11-24", "22:30")).toBeNull();
  });

  it("drops the entries still ahead once the quest is finished early", () => {
    const w = want([{ start: "09:00", end: "10:00" }, { start: "16:00", end: "17:00" }]);
    const trimmed = planStep(w, rec("q1", ["p1", "p2"]), "2026-11-24", "11:00");
    expect(trimmed !== "pick" && trimmed?.entries.map((e) => e.start)).toEqual(["09:00"]);
    expect(planStep(trimmed as never, rec("q1", ["p1", "p2"]), "2026-11-24", "11:30")).toBeNull();
  });
});

describe("the calendar task notice", () => {
  const setup = calendarTaskSetup("https://claude.ai/artifact/x", "Europe/Vienna", "22:00");
  const base = { planned: true, taskSeenAt: null, setup, sent: [], today: "2026-11-24" };

  it("runs the task 90 minutes after the nightly run, with the student's calendar connector", () => {
    expect(setup).toContain("every day at 23:30 in Europe/Vienna");
    expect(setup).toContain("Google Calendar connector");
  });

  it("speaks once the first plan exists, and only once", () => {
    expect(calendarTaskNotice({ ...base, planned: false })).toBeNull();
    const n = calendarTaskNotice(base)!;
    expect(n.text).toContain(setup);
    expect(calendarTaskNotice({ ...base, sent: [{ key: n.key } as never] })).toBeNull();
  });

  it("stays quiet while the task runs, and speaks again when it has gone quiet", () => {
    const ran = (day: string) => new Date(`${day}T23:30`).getTime();
    expect(calendarTaskNotice({ ...base, taskSeenAt: ran("2026-11-23") })).toBeNull();
    const again = calendarTaskNotice({ ...base, taskSeenAt: ran("2026-11-20"), sent: [{ key: "calendar-task" } as never] })!;
    expect(again.key).toBe("calendar-task:2026-11-20");
    expect(again.text).toContain("hasn't run since 2026-11-20");
  });
});

describe("calendar entries for actions, deadlines and exams", () => {
  const act = (id: string, date: string | null, time: string | null = null) => ({ id, courseId: null, title: `Do ${id}`, date, time, note: "", addedAt: 0 });
  const semester = {
    courses: [{ id: "ana", name: "Analysis 1", short: "Ana" }],
    assignments: [
      { id: "s4", courseId: "ana", title: "Sheet 4", dueAt: "2026-12-22T00:00", tasks: [] },
      { id: "s5", courseId: "ana", title: "Sheet 5", dueAt: "2026-12-23T00:05", tasks: [] },
      { id: "s3", courseId: "ana", title: "Sheet 3", dueAt: "2026-12-21T09:00", tasks: [] },
    ],
    keyDates: [
      { courseId: "ana", date: "2027-01-28", kind: "exam", title: "Analysis 1 VO", skillIds: [] },
      { courseId: "ana", date: "2027-01-28", kind: "exam", title: "Analysis 1 VO", skillIds: [] },
    ],
  } as unknown as Semester;
  const items = datedEntries({ semester, actions: [act("a", "2026-12-21"), act("b", "2026-12-22", "23:50"), act("c", null), act("d", "2026-11-01")], now: "2026-12-21T10:00", timeZone: "Europe/Vienna", url: null });
  const by = (title: string) => items.find((i) => i.entry.title.includes(title))!;

  it("builds one entry per dated thing, with a reminder the day before", () => {
    expect(items.map((i) => i.entry.title)).toEqual(["Do a", "Do b", "Do d", "Due · Sheet 4 · Ana", "Due · Sheet 5 · Ana", "Due · Sheet 3 · Ana", "Exam · Analysis 1 VO"]);
    expect(by("Do a").entry).toMatchObject({ day: "2026-12-21", allDay: true, reminders: [900], description: "[StudyDesk]" });
    expect(by("Do b").entry).toMatchObject({ start: "23:50", end: "23:59", allDay: false, reminders: [1440, 10] });
    expect(by("Exam").entry).toMatchObject({ day: "2027-01-28", allDay: true, reminders: [900] });
  });

  it("puts a 00:00 deadline at the end of the day before, and checks the calendar around the real date", () => {
    expect(by("Sheet 4").entry).toMatchObject({ day: "2026-12-21", start: "23:45", end: "23:59" });
    expect(by("Sheet 4").day).toBe("2026-12-22");
    expect(by("Sheet 5").entry).toMatchObject({ day: "2026-12-23", start: "00:00", end: "00:05" });
  });

  it("counts a deadline as ahead only until its minute, an exam or action through its day", () => {
    expect(items.filter((i) => i.ahead).map((i) => i.entry.title)).toEqual(["Do a", "Do b", "Due · Sheet 4 · Ana", "Due · Sheet 5 · Ana", "Exam · Analysis 1 VO"]);
  });

  it("checks new things ahead, deletes entries of things gone that are still ahead, and only forgets past ones", () => {
    const hw = by("Sheet 4").key;
    const written = { [hw]: "", a: "ev-a", gone: "ev-x", "hw_2026-12-30_moved": "ev-m", "exam_2026-12-01_done": "ev-p" };
    const { check, remove, forget } = entryPlan(items, written, "2026-12-21");
    expect(check.map((i) => i.entry.title)).toEqual(["Do b", "Due · Sheet 5 · Ana", "Exam · Analysis 1 VO"]);
    expect(remove).toEqual(["gone", "hw_2026-12-30_moved"]);
    expect(forget).toEqual(["exam_2026-12-01_done"]);
  });

  it("keeps the key of a deadline stable and changes it when the date moves", () => {
    const moved = datedEntries({ semester: { ...semester, assignments: [{ ...semester.assignments[0], dueAt: "2026-12-29T00:00" }], keyDates: [] }, actions: [], now: "2026-12-21T10:00", timeZone: "Europe/Vienna", url: null });
    expect(moved[0].key).not.toBe(by("Sheet 4").key);
    expect(datedEntries({ semester, actions: [], now: "2026-12-21T11:00", timeZone: "UTC", url: "u" })[0].key).toBe(by("Sheet 4").key);
  });

  const ev = (date: string, title: string) => ({ title, date, weekday: 0, start: "11:00", end: "11:15", recurring: false, location: "", description: "" });

  it("reads Claude's answer strictly", () => {
    const two = items.slice(0, 2);
    expect(parseInCalendar("IN CALENDAR: 2", two)).toEqual(new Set([two[1].key]));
    expect(parseInCalendar("Looked at 2026-12-21.\nIN CALENDAR: none", two)).toEqual(new Set());
    expect(parseInCalendar("IN CALENDAR: 1, 7", two)).toEqual(new Set([two[0].key]));
    expect(parseInCalendar("**IN CALENDAR:** 1, 2", two)).toEqual(new Set([two[0].key, two[1].key]));
    expect(parseInCalendar("IN CALENDAR: 1 (Kreuzerl bis 2:00)", two)).toEqual(new Set([two[0].key]));
    expect(parseInCalendar("Item 2 is there.", two)).toBeNull();
    expect(parseInCalendar("IN CALENDAR: ", two)).toBeNull();
  });

  it("asks Claude only about things with calendar events around them", async () => {
    const [s4, s5, exam] = [by("Sheet 4"), by("Sheet 5"), by("Exam")];
    const asked: string[] = [];
    const events = [ev("2026-12-21", "Ana UE Kreuzerl bis 24:00"), ev("2027-01-27", "Ski trip")];
    const r = await alreadyInCalendar(async (t) => (asked.push(t[0].content), "IN CALENDAR: 1"), [s4, s5, exam], events);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Kreuzerl");
    expect(asked[0]).not.toContain("Sheet 5");
    expect([...r.inCalendar]).toEqual([s4.key]);
    expect(r.open.map((i) => i.key)).toEqual([s5.key, exam.key]);
  });

  it("keeps the question for a full semester under the call's 256 KB", () => {
    const day = (n: number) => addDays("2026-10-05", n);
    const assignments = Array.from({ length: 70 }, (_, n) => ({ id: `s${n}`, courseId: "ana", title: `Sheet ${n}`, dueAt: `${day(Math.floor(n / 5) * 7 + (n % 5))}T11:00`, tasks: [] }));
    const things = datedEntries({ semester: { ...semester, assignments, keyDates: [] }, actions: [], now: `${day(0)}T08:00`, timeZone: "Europe/Vienna", url: null });
    const events = Array.from({ length: 98 * 6 }, (_, n) => ({ ...ev(day(Math.floor(n / 6)), `Lecture ${Math.floor(n / 6) % 7}-${n % 6}`), description: "x".repeat(600) }));
    const text = inCalendarTurns(things, events)[0].content;
    expect(new TextEncoder().encode(text).length).toBeLessThan(100_000);
    expect(text).toContain("70. Homework deadline: Sheet 69");
  });

  it("writes only the certain ones when Claude fails, and makes no call when nothing is near", async () => {
    const [s4, s5] = [by("Sheet 4"), by("Sheet 5")];
    const fail = await alreadyInCalendar(() => Promise.reject({ code: "skipped" }), [s4, s5], [ev("2026-12-21", "Something")]);
    expect(fail.inCalendar.size).toBe(0);
    expect(fail.open).toEqual([s5]);
    let calls = 0;
    const none = await alreadyInCalendar(async () => (calls++, ""), [s5], []);
    expect(calls).toBe(0);
    expect(none.open).toEqual([s5]);
  });
});
