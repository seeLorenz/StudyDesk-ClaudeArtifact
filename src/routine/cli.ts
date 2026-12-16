// The nightly run's program, as the cloud session runs it:
//
//   node routine.mjs --dir <work folder> --key <schedule key>
//
// Built into one dependency-free file (vite.routine.config.ts) and published
// next to the page as routine.mjs, so the session runs exactly the code the
// student's StudyDesk runs. Every time it runs it prints the next step for the
// session: download the data, answer Claude calls, upload the results. The
// session repeats until it prints "NIGHTLY RUN FINISHED".
//
// Everything printed here is the session's instructions; keep it plain.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { MasteryData } from "../platform/masteryStore";
import type { OutboxDoc } from "./apply";
import { deferredAsk, type PendingCall } from "./deferred";
import { nightlySettings, runNightly, type NightInput, type RoutineDoc, type ScheduleInfo, type Write } from "./nightly";
import { readReleases, releaseCheckProblem, releaseStepLines } from "./release";
import { DIGEST_FILE, type Digest, type DigestSettings } from "./digest";
import { seal, toB64 } from "./seal";
import { COLLECTION_KINDS, COLLECTION_KIND_LIST, DOC_KINDS, DOC_KIND_LIST, diffSnapshots, emptySnapshot, joinSnapshot, type Snapshot } from "../updates/layout";
import { joinAll, partIdsOf, PARTS_COL, PARTS_DOC, splitDoc } from "../platform/bigDoc";
import { dataVersionOf, upgrade } from "../updates/migrations";
import { validateSnapshot } from "../updates/validate";
import { DATA_VERSION, isRelease, RELEASE_BRANCH, RELEASE_REPO } from "../updates/version";
import { keepBackups, offer, readUpdates, type Pending, type ReleaseDoc } from "../updates/plan";

const ME = "data/users/me";
/** Collections to download (under data/users/me). Paths alternate collection/document. */
// Everything StudyDesk stores (src/updates/layout.ts), so the data can be upgraded here after an update.
// Parts of big documents (src/platform/bigDoc.ts) are downloaded too and joined on read.
const COLLECTIONS = [...Object.values(COLLECTION_KINDS).map((p) => p.join("/")), `${PARTS_DOC}/${PARTS_COL}`];
// "calendar" is the page's latest read of the coming days, "calendarWant" the latest study-times plan; neither is part of backups, so they aren't DOC_KINDs.
const DOCS = [...(Object.values(DOC_KINDS) as string[]), "release", "calendar", "calendarWant"];
const BATCH_BYTES = 800_000;

type Night = { now: number; today: string; nowLocal: string; timeZone: string; seed: number };

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? "" : null;
}

function say(lines: string[]): void {
  process.stdout.write(lines.join("\n") + "\n");
}

// ---------- fixed time and ids for the whole night ----------

function localParts(ts: number, timeZone: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function freeze(night: Night): void {
  process.env.TZ = night.timeZone;
  const realDate = Date;
  Date.now = () => night.now;
  void realDate;
  // A seeded generator, so ids come out the same on every run of the same night.
  let s = night.seed >>> 0 || 1;
  Math.random = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x1_0000_0000;
  };
}

// ---------- reading the downloaded data ----------

type Loaded = { data: Record<string, unknown>; version: number | null };

/** Every downloaded document, keyed by its path with the user's id written as "me". */
function loadAll(root: string): Map<string, Loaded> {
  const out = new Map<string, Loaded>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith(".json")) {
        const rel = relative(root, p).split(sep).join("/").replace(/\.json$/, "");
        const key = rel.replace(/^(?:.*?\/)?data\/users\/[^/]+\//, `${ME}/`);
        try {
          out.set(key, unwrap(JSON.parse(readFileSync(p, "utf8"))));
        } catch {
          /* not a document */
        }
      }
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

/** A saved document may hold its fields directly, or under "data" next to "version"/"id". */
function unwrap(x: unknown): Loaded {
  const o = (x ?? {}) as Record<string, unknown>;
  if (o && typeof o === "object" && o.data && typeof o.data === "object" && ("version" in o || "id" in o || "doc_id" in o)) {
    const v = Number(o.version);
    return { data: o.data as Record<string, unknown>, version: Number.isFinite(v) ? v : null };
  }
  return { data: o, version: null };
}

function partsOf(all: Map<string, Loaded>): Record<string, Record<string, unknown>> {
  const prefix = `${ME}/${PARTS_DOC}/${PARTS_COL}/`;
  return Object.fromEntries([...all.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v.data]));
}

/** One downloaded document, joined with its parts when it was split. */
function doc<T>(all: Map<string, Loaded>, path: string): T | null {
  const d = all.get(`${ME}/${path}`)?.data ?? null;
  return (d && partIdsOf(d).length ? joinAll(d, partsOf(all)) : d) as T | null;
}

function collection<T>(all: Map<string, Loaded>, path: string): Array<{ id: string; data: T }> {
  const prefix = `${ME}/${path}/`;
  return [...all.entries()].filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/")).map(([k, v]) => ({ id: k.slice(prefix.length), data: v.data as T }));
}

// ---------- steps ----------

function downloadStep(dir: string, url: string | null, folder = "data"): void {
  const data = join(dir, folder);
  const where = url ? `url "${url}"` : `the StudyDesk url`;
  say([
    "NEXT STEP: download the student's StudyDesk data (into files, not into this conversation).",
    "",
    `Use ArtifactData with ${where} and always out_dir "${data}":`,
    ...DOCS.map((d) => `- action "get", collection "${ME}", doc_id "${d}" (a missing document just answers "No document": that's fine)`),
    ...COLLECTIONS.map((c) => `- action "list", collection "${ME}/${c}", query {"limit": 1000}; while the result has a next_cursor, list again with query {"limit": 1000, "cursor": <next_cursor>}`),
    "",
    `When every call is done (empty collections are fine), create the empty file ${join(data, "READY")} and run this program again with the same arguments.`,
  ]);
}

function formatCall(c: PendingCall, dir: string): string {
  const parts = [
    `# ${c.label}`,
    "",
    `Answer this as StudyDesk's Claude. The conversation below is exactly what StudyDesk sends; reply as the assistant's next turn.`,
    `Write ONLY that reply, in exactly the format the conversation asks for, into the file ${join(dir, "answers", `${c.id}.md`)}. No preamble, no comments about this file.`,
    c.web
      ? `You may search the web and fetch pages for this one, and open any of the student's data you downloaded under ${join(dir, "data")} when it matters: the semester, past quests with their grades (quests/records), mastery, the calendar read, and each file's kept text (files/uploads).`
      : "Answer from the conversation alone; no web needed.",
  ];
  if (c.images.length) parts.push(`The student's photos for this call, in order (open each with Read): ${c.images.map((_, i) => join(dir, "calls", `${c.id}-${i + 1}.jpg`)).join(", ")}. "image N" in the text means the N-th of these.`);
  c.turns.forEach((t, i) => {
    parts.push("", `<<<<< TURN ${i + 1}: ${t.role.toUpperCase()} >>>>>`, t.content);
  });
  parts.push("", "<<<<< END OF CONVERSATION >>>>>");
  return parts.join("\n");
}

async function callsStep(dir: string, calls: PendingCall[]): Promise<void> {
  mkdirSync(join(dir, "calls"), { recursive: true });
  mkdirSync(join(dir, "answers"), { recursive: true });
  for (const c of calls) {
    writeFileSync(join(dir, "calls", `${c.id}.md`), formatCall(c, dir));
    for (let i = 0; i < c.images.length; i++) writeFileSync(join(dir, "calls", `${c.id}-${i + 1}.jpg`), Buffer.from(await c.images[i].arrayBuffer()));
  }
  say([
    `NEXT STEP: answer ${calls.length} ${calls.length === 1 ? "call" : "calls"} from StudyDesk.`,
    "",
    "Each file below is one conversation StudyDesk would send to Claude. Read it, answer it carefully with your full judgment (this is the real answer the student gets), and write only the reply into the answer file it names. Work through them one by one.",
    ...calls.map((c) => `- ${join(dir, "calls", `${c.id}.md`)}  (${c.label})`),
    "",
    "When every answer file is written, run this program again with the same arguments.",
  ]);
}

/** Big documents become parts plus a main document; parts already stored aren't written again. */
function splitUploads(writes: UploadWrite[], versions: Map<string, number | null>): UploadWrite[] {
  const parts: UploadWrite[] = [];
  const rest: UploadWrite[] = [];
  for (const w of writes) {
    if (w.mode === "delete") {
      rest.push(w);
      continue;
    }
    const { main, parts: ps } = splitDoc(w.path.join("."), w.data);
    for (const [id, p] of Object.entries(ps)) if (!versions.has(`${ME}/${PARTS_DOC}/${PARTS_COL}/${id}`)) parts.push({ path: [PARTS_DOC, PARTS_COL, id], data: p, mode: "create" });
    rest.push({ ...w, data: main });
  }
  return [...parts, ...rest];
}

function uploadStep(dir: string, url: string, writes0: UploadWrite[], versions: Map<string, number | null>, upgrade?: { from: number; to: number }): void {
  const writes = splitUploads(writes0, versions);
  const up = join(dir, "upload");
  mkdirSync(up, { recursive: true });
  type Entry = { op: "set"; collection: string; doc_id: string; file_path: string; if_version?: number } | { op: "delete"; collection: string; doc_id: string };
  const batches: Entry[][] = [[]];
  let size = 0;
  writes.forEach((w, i) => {
    const file = join(up, `${String(i).padStart(3, "0")}.json`);
    const path = w.path;
    const collection = [ME, ...path.slice(0, -1)].join("/");
    const text = w.mode === "delete" ? "" : JSON.stringify(w.data);
    let entry: Entry;
    if (w.mode === "delete") entry = { op: "delete", collection, doc_id: path[path.length - 1] };
    else {
      writeFileSync(file, text);
      entry = { op: "set", collection, doc_id: path[path.length - 1], file_path: file };
      const v = versions.get(`${ME}/${path.join("/")}`);
      if (w.mode === "replace" && v) entry.if_version = v;
    }
    let batch = batches[batches.length - 1];
    if (batch.length >= 50 || size + text.length > BATCH_BYTES) {
      batch = [];
      batches.push(batch);
      size = 0;
    }
    batch.push(entry);
    size += text.length;
  });
  if (upgrade) {
    say([
      `NEXT STEP: upgrade the student's StudyDesk data from data version ${upgrade.from} to ${upgrade.to} (StudyDesk was updated and the page hasn't been opened since).`,
      "",
      `Use ArtifactData action "batch" with url "${url}", one call per list below, in this order. Use the entries exactly as given.`,
      "If a batch is refused because a document's version changed: for that document only, get it (action \"get\") to learn its version and redo the entry with \"if_version\".",
      ...batches.filter((b) => b.length).map((b, i) => `\nBatch ${i + 1}:\n${JSON.stringify(b)}`),
      "",
      `When every batch is saved, delete the folder ${join(dir, "data")} (the downloaded data is out of date now) and run this program again with the same arguments.`,
    ]);
    return;
  }
  say([
    "NEXT STEP: save tonight's results into the student's StudyDesk.",
    "",
    `Use ArtifactData action "batch" with url "${url}", one call per list below, in this order. Use the entries exactly as given.`,
    "If a batch is refused because a document already exists or its version changed: for that document only, get it (action \"get\") to learn its version and redo the entry with \"if_version\". For mastery/attempts, mastery/reviews, routine/outbox and quests/records documents that already exist, skip the entry instead (they were saved before, possibly by another run of tonight).",
    ...batches.filter((b) => b.length).map((b, i) => `\nBatch ${i + 1}:\n${JSON.stringify(b)}`),
    "",
    `When every batch is saved, run this program again with the same arguments plus --saved.`,
  ]);
}

// ---------- updates (design/updates.md) ----------

type UploadWrite = Write | { path: string[]; data: null; mode: "delete" };

/** The downloaded data as one snapshot (src/updates/layout.ts). */
function snapshotOf(all: Map<string, Loaded>): Snapshot {
  const s = emptySnapshot() as Record<string, unknown>;
  for (const k of DOC_KIND_LIST) s[k] = doc(all, DOC_KINDS[k]);
  for (const k of COLLECTION_KIND_LIST) s[k] = Object.fromEntries(collection<Record<string, unknown>>(all, COLLECTION_KINDS[k].join("/")).map((x) => [x.id, x.data]));
  return joinSnapshot(s as Snapshot, partsOf(all));
}

/**
 * Auto-update (design/updates.md): after tonight's results are saved, a newer release is installed the way the
 * Update button does it: fresh download, backup into the file store, the update recorded as pending, publish.
 * The page finishes it on its next load (upgrade, checks, "Go back" if they fail). Returns false when there's nothing to do.
 */
function autoUpdateStep(dir: string, url: string, release: ReleaseDoc | null, version: string): boolean {
  const after = join(dir, "after");
  if (!existsSync(join(after, "READY"))) {
    downloadStep(dir, url, "after");
    return true;
  }
  const all = loadAll(after);
  const snapshot = snapshotOf(all);
  const doc = readUpdates(snapshot.updates);
  const to = !doc.pending && !doc.failure ? offer(version, release, doc) : null;
  if (!to || existsSync(join(dir, "published"))) return false;
  const idFile = join(dir, "backup-id.txt");
  const backupId = existsSync(idFile) ? readFileSync(idFile, "utf8").trim() : "";
  if (!/^[0-9a-f]{32}$/.test(backupId)) {
    const file = join(dir, "backup.json");
    const text = JSON.stringify({ kind: "studydesk-backup", appVersion: version, dataVersion: doc.dataVersion, at: new Date().toISOString(), ...snapshot });
    writeFileSync(file, text);
    say([
      `NEXT STEP: StudyDesk ${to.latest} is out and the student has automatic updates on. First save a backup of their data.`,
      "",
      `Upload the backup into the student's StudyDesk file store: Artifact action "publish" with url "${url}", file_path "${file}" and asset true. Write the uploaded file's id (32 hex characters) into ${idFile}, then run this program again with the same arguments.`,
    ]);
    return true;
  }
  const rel = join(dir, "releases-build");
  const folder = join(rel, to.latest);
  const k = keepBackups(doc.backups, { assetId: backupId, appVersion: version, dataVersion: doc.dataVersion, at: Date.now(), bytes: readFileSync(join(dir, "backup.json"), "utf8").length });
  const pending: Pending = { kind: "update", from: version, to: to.latest, jobId: null, startedAt: Date.now(), backupId, notes: to.notes };
  const file = join(dir, "updates.json");
  writeFileSync(file, JSON.stringify({ ...doc, backups: k.keep, pending, stale: [...(doc.stale ?? []), ...k.drop.map((b) => b.assetId)], updatedAt: Date.now() }));
  const v = all.get(`${ME}/updates`)?.version;
  say([
    `NEXT STEP: install StudyDesk ${to.latest} onto the student's own StudyDesk. Their data stays where it is: publishing to the same link replaces only the page and its program.`,
    "",
    `1. ArtifactData action "set" with url "${url}", collection "${ME}", doc_id "updates", file_path "${file}"${v ? `, if_version ${v}` : ""}.`,
    `2. git clone -q --depth 1 --branch ${RELEASE_BRANCH} https://github.com/${RELEASE_REPO}.git ${rel}`,
    `   ${folder} must hold index.html, routine.mjs and capabilities.json; if it doesn't, stop here and reply "StudyDesk ${to.latest} isn't built yet." NIGHTLY RUN FINISHED`,
    `3. Artifact action "read" with url "${url}" (claude.ai refuses a publish to a link this session hasn't read; don't look through what comes back).`,
    `4. Artifact action "publish" with url "${url}" (never without it: that would make a new, empty StudyDesk), file_path "${join(folder, "index.html")}", files {"routine.mjs": "${join(folder, "routine.mjs")}"} and capabilities = the JSON object in ${join(folder, "capabilities.json")}, exactly as it is. Nothing else. If it's refused because the page changed since you read it, read it again and publish again.`,
    "",
    `Then create the empty file ${join(dir, "published")} and run this program again with the same arguments.`,
  ]);
  return true;
}

// ---------- the daily digest (design/digest.md) ----------

/**
 * Sends tonight's digest, sealed to the student's device, to their own GitHub repository: read the file's
 * current version, then write it. Returns the step to print, or null when it's sent (or failed: then
 * `digest-done` holds why). Runs before tonight's results are saved, so a failure lands in tonight's log.
 */
async function digestStep(dir: string, dg: DigestSettings, digest: Digest): Promise<string[] | null> {
  const done = join(dir, "digest-done");
  if (existsSync(done)) return null;
  const api = `https://api.github.com/repos/${dg.repo}/contents/${DIGEST_FILE}`;
  // A token in the environment variable goes in by name, so it never shows; a network secret is added by the environment itself.
  const curl = `curl -sS${process.env.STUDYDESK_DIGEST_TOKEN ? ' -H "Authorization: Bearer $STUDYDESK_DIGEST_TOKEN"' : ""} -H "Accept: application/vnd.github+json"`;
  const head = `NEXT STEP: send tonight's daily digest to the student's own GitHub repository ${dg.repo} (they turned the digest on in StudyDesk). It's encrypted to their own device, so it holds only ciphertext.`;
  const old = join(dir, "digest-old.json");
  const again = "then run this program again with the same arguments.";
  if (!existsSync(old)) return [head, "", `First see which version is there: ${curl} -o ${old} ${api}`, "", `If curl wrote no file, create ${old} empty. Don't open it; ${again}`];
  const body = join(dir, "digest-put.json");
  if (!existsSync(body)) {
    let sha: string | undefined;
    try {
      sha = (JSON.parse(readFileSync(old, "utf8")) as { sha?: string }).sha;
    } catch {
      /* not there yet */
    }
    const sealed = await seal(JSON.stringify(digest), dg.publicKey);
    writeFileSync(body, JSON.stringify({ message: `Digest ${digest.day}`, content: toB64(new TextEncoder().encode(JSON.stringify(sealed))), ...(sha && { sha }) }));
  }
  const res = join(dir, "digest-res.json");
  return [
    head,
    "",
    `${curl} -X PUT --data-binary @${body} -o ${res} -w "%{http_code}\\n" ${api}`,
    "",
    `If it printed 200 or 201, create the empty file ${done}. Otherwise write into ${done} the number it printed and the "message" in ${res} (or curl's error). Either way, ${again}`,
  ];
}

// ---------- main ----------

async function main(): Promise<void> {
  const dir = arg("dir");
  const key = arg("key");
  if (!dir || !key) {
    say(["Usage: node routine.mjs --dir <work folder> --key <schedule key> [--url <StudyDesk url>] [--dry-run --tz <IANA zone>]"]);
    process.exitCode = 2;
    return;
  }
  mkdirSync(dir, { recursive: true });
  const url = arg("url") || (existsSync(join(dir, "url.txt")) ? readFileSync(join(dir, "url.txt"), "utf8").trim() : null);
  if (url) writeFileSync(join(dir, "url.txt"), url);

  if (!existsSync(join(dir, "data", "READY"))) return downloadStep(dir, url);
  if (!url) {
    say([`Write the StudyDesk url into ${join(dir, "url.txt")} (or pass --url), then run this program again.`]);
    return;
  }
  const all = loadAll(join(dir, "data"));
  const profile = doc<NightInput["profile"] & { schedule?: ScheduleInfo }>(all, "profile");
  const schedule = profile?.schedule;
  const dry = process.argv.includes("--dry-run");
  if (!dry && (!schedule || schedule.key !== key)) {
    say([
      "STOP. This scheduled task was replaced by a newer one (or the nightly run was turned off), so it does nothing tonight.",
      "Don't write anything. Reply \"Replaced: nothing to do.\" and end. NIGHTLY RUN FINISHED",
    ]);
    return;
  }

  // The night's fixed clock.
  const nightFile = join(dir, "night.json");
  let night: Night;
  if (existsSync(nightFile)) night = JSON.parse(readFileSync(nightFile, "utf8"));
  else {
    const now = Date.now();
    const timeZone = schedule?.timeZone ?? arg("tz") ?? "UTC";
    const p = localParts(now, timeZone);
    night = { now, today: p.day, nowLocal: `${p.day}T${p.time}`, timeZone, seed: (now % 2_147_483_647) || 7 };
    writeFileSync(nightFile, JSON.stringify(night));
  }
  freeze(night);

  if (!dry && profile?.nightly?.paused) {
    say(["STOP. The student paused the nightly run. Don't write anything. Reply \"Paused: nothing to do.\" and end. NIGHTLY RUN FINISHED"]);
    return;
  }
  // StudyDesk's data must be in the shape this program reads (design/updates.md).
  const stored = snapshotOf(all);
  const dataVersion = dataVersionOf(stored);
  if (dataVersion > DATA_VERSION) {
    say([`STOP. The student's data is from a newer StudyDesk (data version ${dataVersion}) than this nightly program (${DATA_VERSION}). Don't write anything. Reply "Data is newer than the program: nothing done." and end. NIGHTLY RUN FINISHED`]);
    return;
  }
  if (dataVersion < DATA_VERSION) {
    const up = upgrade(stored, dataVersion);
    const check = up.ok ? validateSnapshot(up.snapshot) : null;
    if (!up.ok || !check?.ok) {
      say([`STOP. StudyDesk was updated, but the student's data couldn't be upgraded here: ${up.ok ? check!.problems.slice(0, 5).join("; ") : up.error}. Nothing was written; the page tries again (with a backup) when the student opens it. Don't write anything. Reply with this sentence and end. NIGHTLY RUN FINISHED`]);
      return;
    }
    const writes: UploadWrite[] = diffSnapshots({ ...stored, updates: null }, { ...up.snapshot, updates: null }).map((w) =>
      w.data ? { path: w.path, data: w.data, mode: "replace" as const } : { path: w.path, data: null, mode: "delete" as const },
    );
    writes.push({ path: ["updates"], data: { ...(stored.updates ?? {}), dataVersion: DATA_VERSION, updatedAt: night.now }, mode: "replace" });
    const versions = new Map([...all.entries()].map(([k, v]) => [k, v.version]));
    return uploadStep(dir, url, writes, versions, { from: dataVersion, to: DATA_VERSION });
  }

  const routine = doc<RoutineDoc>(all, "routine");
  // Fired twice by mistake: the second stops. (A run the student started earlier in the day doesn't block tonight's.)
  if (!dry && routine?.nights.some((n) => n.day === night.today && n.status === "done" && night.now - n.startedAt < 3 * 3_600_000) && !process.argv.includes("--saved")) {
    say([`A run already finished in the last few hours (${night.today}). Don't write anything. NIGHTLY RUN FINISHED`]);
    return;
  }

  const answers = new Map<string, string>();
  const ansDir = join(dir, "answers");
  if (existsSync(ansDir)) for (const f of readdirSync(ansDir)) if (f.endsWith(".md")) answers.set(f.slice(0, -3), readFileSync(join(ansDir, f), "utf8").trim());

  const images = new Map(collection<{ dataUrl?: string }>(all, "quests/images").filter((x) => x.data.dataUrl).map((x) => [x.id, x.data.dataUrl!]));
  const uploads = new Map(collection<{ text?: string; image?: string; outline?: string }>(all, "files/uploads").map((x) => [x.id, x.data]));
  const mastery: MasteryData = {
    skills: collection<MasteryData["skills"][number]>(all, "mastery/skills").map((x) => x.data),
    targets: collection<MasteryData["targets"][number]>(all, "mastery/targets").map((x) => x.data),
    attempts: collection<MasteryData["attempts"][number]>(all, "mastery/attempts").map((x) => x.data),
    reviews: collection<MasteryData["reviews"][number]>(all, "mastery/reviews").map((x) => x.data),
  };
  const input: NightInput = {
    today: night.today,
    nowLocal: night.nowLocal,
    now: night.now,
    profile,
    draft: doc(all, "onboarding"),
    semester: doc(all, "semester"),
    calendar: doc(all, "calendar"),
    want: doc(all, "calendarWant"),
    url,
    notes: doc<{ memory?: { text?: string } }>(all, "orchestrator")?.memory?.text ?? "",
    records: collection<NightInput["records"][number]>(all, "quests/records").map((x) => x.data),
    mastery,
    outbox: collection<OutboxDoc>(all, "routine/outbox").map((x) => x.data),
    routine,
    images,
    uploads,
  };

  const d = deferredAsk(answers);
  const result = await runNightly(input, d);
  if (result.kind === "pending") {
    if (!d.pending.length) {
      say(["Something stopped without a call to answer. Reply with the log below and end.", ...result.log, "NIGHTLY RUN FINISHED"]);
      return;
    }
    return callsStep(dir, d.pending);
  }
  if (dry) {
    say([
      "NIGHTLY RUN FINISHED (dry run: nothing is saved).",
      `It would save ${result.writes.length} documents: ${result.writes.map((w) => w.path.join("/")).join(", ")}`,
      "Tonight's log would be:",
      ...result.log.map((l) => `- ${l}`),
      "",
      "Reply with that and end. Don't write anything into StudyDesk.",
    ]);
    return;
  }
  // A line found after the night ran goes into the printed log and tonight's entry, the last in the routine document.
  const addLine = (line: string) => {
    result.log.push(line);
    (result.writes.find((w) => w.path.join("/") === "routine")?.data as RoutineDoc | undefined)?.nights.at(-1)?.lines.push(line);
  };
  const dg = profile?.digest;
  if (dg) {
    const step = await digestStep(dir, dg, result.digest);
    if (step) return say(step);
    const failed = readFileSync(join(dir, "digest-done"), "utf8").trim();
    if (failed) addLine(`The daily digest couldn't be sent to ${dg.repo} (${failed}). Check the repository and its token in your StudyDesk cloud environment.`);
  }
  const unreadable = releaseCheckProblem(dir);
  if (unreadable) addLine(unreadable);
  if (process.argv.includes("--saved")) {
    // Only a release desk updates itself; a developer's branch build stays as it is.
    const version = schedule?.version ?? "";
    if (!dry && nightlySettings(profile?.nightly).autoUpdate && isRelease(version) && autoUpdateStep(dir, url, readReleases(dir, night.now) ?? null, version)) return;
    const installed = existsSync(join(dir, "published")) ? readReleases(dir, night.now)?.latest : null;
    say([
      "NIGHTLY RUN FINISHED. Tonight's log for the student:",
      ...result.log.map((l) => `- ${l}`),
      ...(installed ? [`- Installed StudyDesk ${installed} (a backup was saved first).`] : []),
      "",
      "Reply with that log and end the session. Don't write anything else.",
    ]);
    return;
  }
  // Is there a newer StudyDesk? The page shows "Update to vX"; nothing updates on its own.
  const release = readReleases(dir, night.now);
  if (release === undefined) return say(releaseStepLines(dir));
  const versions = new Map([...all.entries()].map(([k, v]) => [k, v.version]));
  const writes: UploadWrite[] = [...result.writes];
  if (release) writes.push({ path: ["release"], data: { ...release }, mode: "replace" });
  uploadStep(dir, url, writes, versions);
}

main().catch((e) => {
  say([`The nightly program failed: ${(e as Error)?.stack ?? String(e)}`, "Reply with this error and end. NIGHTLY RUN FINISHED"]);
  process.exitCode = 1;
});
