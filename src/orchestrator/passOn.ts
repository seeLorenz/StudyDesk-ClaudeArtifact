// The tutor's links to the rest of StudyDesk. design/orchestrator.md, "The
// tutor passes organizing remarks on" and "The tutor logs gaps".
//
// Every tutor conversation (Ask chats, select-to-reply notes, the mistake
// review) gets these tools. The tutor never says it did something: each tool
// reports through `onMark` only once it really happened, and the page shows
// that line quietly under the answer.

import { canUseTools } from "../platform/claude";
import { latestOf, publish } from "../platform/deskBus";

export const PASS_ON_EVENT = "studydesk:pass-on";

export type PassOn = { text: string; where: string };

export function passOn(p: PassOn): void {
  window.dispatchEvent(new CustomEvent<PassOn>(PASS_ON_EVENT, { detail: p }));
}

const schema = (properties: Record<string, unknown>, required: string[]) =>
  ({ type: "object", properties, required }) as unknown as Claude.sample.SampleToolInputSchema;

function passOnTool(where: string, onMark: (line: string) => void): Claude.sample.SampleTool {
  return {
    name: "pass_to_studydesk",
    description:
      "Hands an organizing remark from the student to StudyDesk's planner, word for word: a new or moved date or deadline, being sick or busy, wanting to stop or study less, a course or chapter that changed, a result from school. Still answer the learning part normally. Don't mention it in your answer: the page shows it.",
    inputSchema: schema({ remark: { type: "string", description: "The student's words, word for word." } }, ["remark"]),
    execute: (input) => {
      const text = String(input.remark ?? "").trim();
      if (!text) throw new Error("Nothing to pass on.");
      passOn({ text, where });
      onMark(`Passed on to StudyDesk: "${text.length > 80 ? text.slice(0, 78) + "…" : text}"`);
      return "Passed on. StudyDesk takes care of it in its own chat.";
    },
  };
}

function gapTool(where: string, onMark: (line: string) => void, courses: string[]): Claude.sample.SampleTool {
  return {
    name: "note_gap",
    description: `Saves a gap you noticed in the student's fundamentals or a course skill (they're unsure of it, got it wrong, or say they lack it), so their next quests check it. Call it without asking, once per gap. If the skill isn't in the course yet, the result lists the course's fundamentals: use one of those ids, or call again with new: true. Don't mention it in your answer: the page shows it.`,
    inputSchema: schema(
      {
        course: { type: "string", description: `The course it matters for, one of: ${courses.join("; ")}.` },
        skill: { type: "string", description: "A skill id from an earlier result, or a short skill name in the course's language, like \"Divide by a fraction\"." },
        new: { type: "boolean", description: "true: add it as a new fundamental." },
      },
      ["course", "skill"],
    ),
    execute: (input, { signal }) =>
      new Promise<string>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Stopped.")));
        publish("op", {
          ops: [{ op: "add_gap", course: input.course, skill: input.skill, new: input.new === true }],
          words: `Gap noticed by the tutor in ${where}`,
          done: ({ lines, errors }) => {
            if (errors.length || !lines.length) return reject(new Error(errors.join(" ") || "Not saved."));
            onMark(lines[0]);
            resolve("Saved.");
          },
        }, "tutor");
      }),
  };
}

/** The tools every tutor call gets; none where this view can't run page tools. */
export async function tutorTools(where: string, onMark: (line: string) => void): Promise<Claude.sample.SampleTool[] | undefined> {
  if (!(await canUseTools().catch(() => false))) return undefined;
  return tutorToolList(where, onMark, latestOf("draft")?.courses.map((c) => c.name) ?? []);
}

/** The tutor's tools for these course names. */
export function tutorToolList(where: string, onMark: (line: string) => void, courses: string[]): Claude.sample.SampleTool[] {
  return [passOnTool(where, onMark), ...(courses.length ? [gapTool(where, onMark, courses)] : [])];
}
