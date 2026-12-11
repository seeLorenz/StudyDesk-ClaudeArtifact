// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildDigest, digestProblem, tally } from "../src/routine/digest";
import { seal, toB64 } from "../src/routine/seal";
import { scheduleFits } from "../src/platform/schedule";
import { applyOps } from "../src/orchestrator/changes";
import { sampleSemester } from "../src/quests/seed";
import { planQuest } from "../src/quests/plan";
import { emptyProgress } from "../src/quests/handin";
import type { ProblemPart, QuestRecord } from "../src/quests/types";
import type { Profile, SemesterDraft } from "../src/onboarding/types";

const TUE = "2026-11-03";
const NOW = Date.UTC(2026, 10, 3, 21, 0);
const sem = sampleSemester(TUE, 0);

function quest(date = TUE): QuestRecord {
  const r = planQuest({ semester: sem, today: date, nowLocal: `${date}T08:00`, attempts: [], reviews: [], doneTaskIds: new Set(), blockerSkillIds: [], questId: `q_${date}` });
  if (r.kind !== "quest") throw new Error(r.kind);
  return { quest: r.quest, progress: emptyProgress(r.quest.id) };
}

async function keyPair() {
  const k = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  return { k, pub: toB64(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))) };
}

/** What tools/digest.py does, in Web Crypto. */
async function open(s: { epk: string; iv: string; ct: string }, k: CryptoKeyPair, pub: string): Promise<unknown> {
  const b = (x: string) => Uint8Array.from(atob(x), (c) => c.charCodeAt(0));
  const epk = await crypto.subtle.importKey("raw", b(s.epk), { name: "X25519" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "X25519", public: epk } as EcdhKeyDeriveParams, k.privateKey, 256);
  const hkdf = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array([...b(s.epk), ...b(pub)]), info: new TextEncoder().encode("studydesk-digest v1") }, hkdf, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b(s.iv) }, key, b(s.ct))));
}

describe("the daily digest", () => {
  it("says plainly when nothing was handed in", () => {
    const t = tally(quest(), sem);
    expect(t.parts).toBeGreaterThan(0);
    expect(t).toMatchObject({ handedIn: 0, graded: 0, solved: 0 });
  });

  it("counts handed-in parts and graded problems, leaving dismissed parts out", () => {
    const r = quest();
    const [a, b] = r.quest.parts.filter((p): p is ProblemPart => p.kind !== "learn");
    r.progress.handedIn = [a.id, b.id];
    r.progress.dismissed = [b.id];
    a.problems.forEach((q, i) => (r.progress.work[q.id] = { answerText: "x", files: [], hintsShown: 0, sawSimilar: false, activeSeconds: 1, startedAt: 0, verdict: i ? "slip" : "solved" }));
    expect(tally(r, sem)).toMatchObject({ handedIn: 1, dismissed: 1, problems: r.quest.parts.flatMap((p) => (p.kind === "learn" || p.id === b.id ? [] : p.problems)).length, graded: a.problems.length, solved: 1 });
  });

  it("lists the last week's quests, tomorrow, and what's due in the next 14 days", () => {
    const old = quest("2026-10-20");
    const replaced = quest();
    replaced.progress.replacedAt = 1;
    const semester = { ...sem, assignments: [...sem.assignments, { id: "late", courseId: sem.courses[0].id, title: "Sheet 9", dueAt: "2026-12-01T10:00", tasks: [] }, { id: "nosheet", courseId: sem.courses[0].id, title: "Sheet 2", dueAt: "2026-11-05T11:00", tasks: [] }] };
    const draft = { actions: [{ id: "a1", courseId: null, title: "Register for the exam", date: "2026-11-04", time: null, note: "", addedAt: 0 }, { id: "a2", courseId: null, title: "Done already", date: "2026-11-04", time: null, note: "", addedAt: 0 }], todoDone: ["act-a2"], courses: [], results: {}, uploads: [] } as unknown as SemesterDraft;
    const tomorrow = quest("2026-11-04");
    const d = buildDigest({ now: NOW, today: TUE, log: ["Graded"], records: [old, replaced, quest()], semester, draft, tomorrow, want: { day: "2026-11-04", questId: tomorrow.quest.id, key: "", instructions: "", entries: [{ day: "2026-11-04", start: "15:00", end: "16:00", title: "", description: "", timeZone: "UTC", location: "library" }] } });
    expect(d.generatedAt).toBe("2026-11-03T21:00:00.000Z");
    expect(d.quests.map((q) => q.date)).toEqual([TUE]);
    expect(d.tomorrow).toMatchObject({ date: "2026-11-04", times: [{ start: "15:00", end: "16:00", place: "library" }] });
    const titles = d.ahead.map((x) => x.title);
    expect(titles[0]).toBe("Register for the exam");
    expect(titles).not.toContain("Sheet 9");
    expect(titles).not.toContain("Done already");
    expect(d.ahead.map((x) => `${x.date}${x.time ?? ""}`)).toEqual(d.ahead.map((x) => `${x.date}${x.time ?? ""}`).sort());
    expect(d.ahead.find((x) => x.title === "Sheet 2")).toMatchObject({ kind: "homework", time: "11:00", noSheet: true });
    expect(d.todo).toContain("Register for the exam (2026-11-04)");
    expect(d.todo).not.toContain("Done already (2026-11-04)");
  });

  it("is sealed so only the device's private key opens it", async () => {
    const { k, pub } = await keyPair();
    const s = await seal(JSON.stringify({ hi: "ä" }), pub);
    expect(s.ct).not.toContain("hi");
    expect(await open(s, k, pub)).toEqual({ hi: "ä" });
    const other = await keyPair();
    await expect(open(s, other.k, other.pub)).rejects.toThrow();
  });

  it("is turned on through the StudyDesk chat with a repository and a real public key", async () => {
    const { pub } = await keyPair();
    expect(digestProblem("me/digest", pub)).toBeNull();
    expect(digestProblem("not a repo", pub)).toContain("owner/name");
    expect(digestProblem("me/digest", "abc")).toContain("32-byte");
    const profile = { level: "university", school: "", country: "", gradeScale: { kind: "de_1_5" }, program: "", year: "", updatedAt: 0 } as unknown as Profile;
    const desk = { draft: { courses: [], results: {} } as unknown as SemesterDraft, profile };
    const on = applyOps(desk, [{ op: "set_digest", repo: "me/digest", publicKey: pub }], { studentWords: "" });
    expect(on.desk.profile.digest).toEqual({ repo: "me/digest", publicKey: pub });
    expect(applyOps(desk, [{ op: "set_digest", repo: "me/digest", publicKey: "x" }], { studentWords: "" }).errors[0]).toContain("set_digest");
    expect(applyOps(on.desk, [{ op: "set_digest", repo: "off" }], { studentWords: "" }).desk.profile.digest).toBeUndefined();
  });

  it("makes the nightly task again when the digest is on and its prompt predates it", () => {
    const s = { triggerId: "t", key: "k", timeZone: "UTC", time: "22:00", createdAt: 0 };
    expect(scheduleFits(s, "UTC")).toBe(true);
    expect(scheduleFits(s, "UTC", "22:00", null, true)).toBe(false);
    expect(scheduleFits({ ...s, prompt: 2 }, "UTC", "22:00", null, true)).toBe(true);
  });
});
