import { describe, expect, it } from "vitest";
import * as orch from "../src/orchestrator/agent";
import { READ_FILE_TOOL } from "../src/lib/keep";
import { SHEET_TOOL_DESCRIPTION, SHEET_TOOL_SCHEMA } from "../src/onboarding/agent";
import { fileTools } from "../src/onboarding/setup";
import { tutorToolList } from "../src/orchestrator/passOn";

// The runtime's limits for one page tool (types/claude/sample.d.ts, SampleTool).
// A tool over any of them makes the whole call fail with invalid_request, so
// one long tool breaks every message of that chat (v1.3.4's Organize chat).
const bytes = (s: string) => new TextEncoder().encode(s).length;
type Tool = { name: string; description: string; inputSchema?: unknown };
const problems = (t: Tool) => [
  ...(/^[A-Za-z0-9_-]{1,128}$/.test(t.name) ? [] : [`${t.name}: bad name`]),
  ...(bytes(t.description) <= 1024 ? [] : [`${t.name}: description ${bytes(t.description)} B > 1 KB`]),
  ...(bytes(JSON.stringify(t.inputSchema ?? {})) <= 4096 ? [] : [`${t.name}: schema ${bytes(JSON.stringify(t.inputSchema))} B > 4 KB`]),
];

// A student with many long course names: the tutor's note_gap lists them.
const courses = Array.from({ length: 30 }, (_, i) => `Einführung in die technische Informatik und Programmierung ${i}`);
const panel = (Object.values(orch) as unknown[]).filter((v): v is Tool => !!v && typeof v === "object" && "name" in v && "description" in v);

describe("page tools stay within the runtime's limits", () => {
  it.each([
    ["panel", [...panel, READ_FILE_TOOL]],
    ["setup", [{ name: "update_sheet", description: SHEET_TOOL_DESCRIPTION, inputSchema: SHEET_TOOL_SCHEMA }, READ_FILE_TOOL, ...fileTools([], () => {})]],
    ["tutor", tutorToolList("the Ask chat", () => {}, courses)],
  ] as [string, Tool[]][])("%s", (_, tools) => {
    expect(tools.flatMap(problems)).toEqual([]);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
  });

  it("panel covers every tool the Organize chat sends", () => {
    expect(panel.map((t) => t.name)).toEqual(expect.arrayContaining(["change", "start_job", "look_up", "open_ask", "read_calendar", "run_nightly_now", "update_studydesk", "redo_placement", "new_quest", "dismiss"]));
  });

  it("the change operations still reach Claude, in the instructions", () => {
    for (const op of ["set_target_grade", "add_homework", "tick_todo", "add_action", "set_digest", "drop_course"]) expect(orch.RULES).toContain(`op:"${op}"`);
  });
});
