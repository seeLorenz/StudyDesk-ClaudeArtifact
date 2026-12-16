// Every failure Claude's runtime can report gets its own advice, and a failed
// reply keeps its code through a reload so a student can report it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorCopy, failure } from "../src/platform/claude";
import type { Chat } from "../src/chat/types";

// Typed as a Record so a code added to the runtime's types fails the type check until it's listed here.
const expected: Record<Claude.sample.SampleErrorCode, RegExp> = {
  cancelled: /^Stopped\.$/,
  not_granted: /isn't allowed/,
  sampling_disabled: /isn't allowed/,
  not_declared: /Reload the page/,
  capability_disabled: /Reload the page/,
  capability_removed: /Reload the page/,
  tools_unavailable: /browser or the Claude desktop app/,
  rate_limited: /Claude is busy/,
  session_expired: /Sign in again/,
  prompt_too_large: /too much text/,
  image_rejected: /couldn't take one of the images/,
  images_unavailable: /Describe the image/,
  refused: /declined/,
  empty_completion: /no answer.*Rephrase/,
  invalid_request: /StudyDesk bug.*error code/,
  transform_error: /StudyDesk bug.*error code/,
  queue_overflow: /StudyDesk bug.*error code/,
  upstream_error: /temporary problem.*in a minute/,
  invalid_json: /temporary problem.*in a minute/,
};

describe("errorCopy", () => {
  it.each(Object.entries(expected))("%s has its own advice", (code, copy) => {
    expect(errorCopy({ code, message: "x" })).toMatch(copy);
  });

  it("treats a code it doesn't know like a temporary problem, as the runtime says", () => {
    expect(errorCopy({ code: "something_new", message: "" })).toBe(errorCopy({ code: "upstream_error", message: "" }));
  });
});

describe("failure", () => {
  it("keeps the code and the runtime's message, cut to a safe length", () => {
    const f = failure({ code: "invalid_request", message: "m".repeat(900) });
    expect(f).toMatchObject({ errorCode: "invalid_request", error: errorCopy({ code: "invalid_request", message: "" }) });
    expect(f.errorDetail).toHaveLength(500);
  });

  it("saves no code when the student pressed Stop", () => {
    expect(failure({ code: "cancelled", message: "aborted" })).toEqual({ error: "Stopped." });
  });
});

describe("a failed reply after a reload", () => {
  const err = { code: "upstream_error", message: "Service unavailable (503)" };
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it("keeps its code in the Organize chat", async () => {
    const before = await (await import("../src/platform/orchestratorStore")).openOrchestratorStore();
    await before.saveDay("sem1", "2026-12-16", [{ id: "r1", role: "assistant", text: "", createdAt: 1, ...failure(err) }]);
    vi.resetModules();
    const after = await (await import("../src/platform/orchestratorStore")).openOrchestratorStore();
    expect((await after.loadMessages("sem1"))[0]).toMatchObject({ errorCode: "upstream_error", errorDetail: err.message });
  });

  it("keeps its code in an Ask chat and its side notes", async () => {
    const before = await (await import("../src/platform/store")).openStore();
    const failed = { role: "assistant" as const, text: "", ...failure(err) };
    const note = { id: "n1", messageId: "m1", quote: "q", label: "q", nth: 0, collapsed: false, createdAt: 1, turns: [failed] };
    await before.saveChat({ id: "c1", title: "t", createdAt: 1, updatedAt: 1, messages: [{ id: "m1", createdAt: 1, ...failed }], notes: [note] });
    vi.resetModules();
    const after = await (await import("../src/platform/store")).openStore();
    const chats = await new Promise<Chat[]>((r) => after.watchChats(r, () => {}));
    expect(chats[0].messages[0]).toMatchObject({ errorCode: "upstream_error", errorDetail: err.message });
    expect(chats[0].notes[0].turns[0]).toMatchObject({ errorCode: "upstream_error" });
  });
});
