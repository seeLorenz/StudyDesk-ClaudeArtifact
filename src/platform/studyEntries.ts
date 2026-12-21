// Keeps StudyDesk's study entries in the student's calendar in step with
// today's quest, while the page is open. design/scheduled-runs.md, "Study
// times in the calendar". Plumbing; the decisions are in src/quests/times.ts.

import { createEntry, dayLines, deleteEntries, readCalendar } from "./calendar";
import { addDays, nowLocal } from "../mastery/days";
import { askClaude } from "./claude";
import { openOnboardingStore } from "./onboardingStore";
import { openOrchestratorStore } from "./orchestratorStore";
import type { QuestStore } from "./questStore";
import { studentTimeZone } from "./schedule";
import { questCourseNames } from "../quests/plan";
import { alreadyInCalendar, applyWant, datedEntries, entryPlan, busyLines, calendarWant, pickTimes, planStep, studyEntries } from "../quests/times";
import type { Day } from "../mastery/types";

const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export async function syncStudyEntries(qs: QuestStore, today: Day): Promise<void> {
  const [{ want, written }, records, semester] = await Promise.all([qs.loadEntries(), qs.loadRecords(), qs.loadSemester()]);
  const rec = records.filter((r) => r.quest.date === today && !r.progress.replacedAt).sort((a, b) => b.quest.createdAt - a.quest.createdAt)[0] ?? null;
  const d = new Date();
  const now = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  let plan = want;
  const step = planStep(want, rec, today, now);
  if (step === "pick" && rec) {
    // Today's calendar, read now: placing study time on a stale or empty read is how a block lands on a lecture.
    const [events, orch, profile] = await Promise.all([readCalendar(today, 1), openOrchestratorStore().then((o) => o.loadState()), openOnboardingStore().then((o) => o.loadProfile())]);
    const courseName = (semester && questCourseNames(semester, rec.quest)) || "Quest";
    const times = await pickTimes((t, o) => askClaude(t, { ...o, background: true }), {
      quest: rec.quest,
      courseName,
      weekday: WEEKDAY[d.getDay()],
      events: busyLines(dayLines(events, today), semester?.timetable ?? [], d.getDay()),
      notes: orch.memory.text,
      after: now,
    });
    plan = calendarWant(today, rec.quest.id, studyEntries({ day: today, times, courseName, quest: rec.quest, done: rec.progress.handedIn, timeZone: studentTimeZone(), url: profile?.handoff?.artifactUrl ?? null }));
  } else if (step && step !== "pick") plan = step;
  if (plan !== want) await qs.saveWant(plan!);
  const next = await applyWant(plan, written, today, { create: createEntry, remove: deleteEntries });
  if (next) await qs.saveWritten(next);
}

/** Longest stretch ahead checked against the calendar in one go; things further out wait until they're this close. */
const CHECK_DAYS = 120;

/**
 * Puts dated To do actions, homework deadlines and exams into the calendar once each, unless the
 * student's calendar already holds them (Claude checks); removes entries of things undone or moved.
 */
export async function syncActionEntries(qs: QuestStore, today: Day): Promise<void> {
  const [written, draft, profile, semester] = await Promise.all([qs.loadActionEntries(), openOnboardingStore().then((o) => o.loadDraft()), openOnboardingStore().then((o) => o.loadProfile()), qs.loadSemester()]);
  // A read that came back empty must not look like "everything was undone" and delete every entry.
  if (!semester || !draft) return;
  const items = datedEntries({ semester, actions: draft.actions ?? [], now: nowLocal(), timeZone: studentTimeZone(), url: profile?.handoff?.artifactUrl ?? null });
  const { check, remove, forget } = entryPlan(items, written, today);
  const soon = check.filter((i) => i.day <= addDays(today, CHECK_DAYS));
  if (!soon.length && !remove.length && !forget.length) return;
  // Read before anything changes: a failed read leaves everything for the next sync.
  const found = soon.length ? await alreadyInCalendar((t, o) => askClaude(t, { ...o, background: true }), soon, await readCalendar(addDays(today, -1), CHECK_DAYS + 2)) : { inCalendar: [], open: [] };
  const next = { ...written };
  for (const k of forget) delete next[k];
  try {
    if (remove.length) {
      await deleteEntries(remove.map((k) => written[k]).filter(Boolean));
      for (const k of remove) delete next[k];
    }
    for (const k of found.inCalendar) next[k] = "";
    for (const i of found.open) next[i.key] = await createEntry(i.entry);
  } finally {
    // Saved even after a failure, so an entry already created is never created twice.
    await qs.saveActionEntries(next);
  }
}
