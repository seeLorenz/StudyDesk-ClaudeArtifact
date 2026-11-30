// Ask's example questions. The nightly run picks new ones each night to fit the
// student's courses and what they're studying now, and keeps them in the routine doc.
// design/scheduled-runs.md, "Ask's example questions".

import type { Ask } from "../quests/write";

export async function pickStarters(ask: Ask, o: { courses: { name: string; teachingLanguage: string }[]; quest: string[] }): Promise<string[]> {
  const reply = await ask([
    {
      role: "user",
      content: `Write 3 example questions a student could ask their study assistant now. They're shown as buttons on an empty chat, so each is one short line (at most 90 characters) the student might really type.

Their courses: ${o.courses.map((c) => `${c.name} (taught in ${c.teachingLanguage})`).join("; ")}.
${o.quest.length ? `Their latest study quest: ${o.quest.join("; ")}.` : ""}

Make them fit what they're studying and their courses, from different courses where you can, each in that course's language. Reply with only the 3 questions, one per line.`,
    },
  ]);
  return reply
    .split("\n")
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((l) => l && l.length <= 120)
    .slice(0, 3);
}
