import { describe, expect, it } from "vitest";
import { cleanTitle, mainTurns, noteTurns, titleTurns } from "../src/chat/prompts";
import type { Chat } from "../src/chat/types";

const chat: Chat = {
  id: "c", title: "t", createdAt: 0, updatedAt: 0,
  messages: [
    { id: "u1", role: "user", text: "What is osmosis?", createdAt: 1 },
    { id: "a1", role: "assistant", text: "Osmosis is the diffusion of water across a membrane.", createdAt: 2 },
    { id: "u2", role: "user", text: "And diffusion?", createdAt: 3 },
    { id: "a2", role: "assistant", text: "Later answer", createdAt: 4 },
  ],
  notes: [],
};

describe("prompts", () => {
  it("main turns start and end with the student", () => {
    const t = mainTurns(chat.messages.slice(0, 3));
    expect(t[0].role).toBe("user");
    expect(t.at(-1)).toEqual({ role: "user", content: "And diffusion?" });
  });

  it("note turns include the passage and only the conversation up to it", () => {
    const t = noteTurns(chat, {
      id: "n", messageId: "a1", quote: "a membrane", label: "a membrane", nth: 0, collapsed: false, createdAt: 5,
      turns: [{ role: "user", text: "Which membrane?" }, { role: "assistant", text: "" }],
    });
    expect(t[0].content).toContain('"""a membrane"""');
    expect(t[0].content).not.toContain("Later answer");
    expect(t.at(-1)).toEqual({ role: "user", content: "Which membrane?" });
  });
});

describe("chat titles", () => {
  it("keeps Claude's topic title as one clean line", () => {
    expect(cleanTitle('"Wärmemenge: spezifische Wärme"')).toBe("Wärmemenge: spezifische Wärme");
    expect(cleanTitle("**Ratio test for series.**\n")).toBe("Ratio test for series");
    expect(cleanTitle("Title: Eigenvalues of 2x2 matrices\nBecause the student asked…")).toBe("Eigenvalues of 2x2 matrices");
    expect(cleanTitle("# „Kettenregel“")).toBe("Kettenregel");
  });

  it("returns nothing for an unusable reply, so the first words stay", () => {
    expect(cleanTitle("")).toBe("");
    expect(cleanTitle("   \n")).toBe("");
    expect(cleanTitle("x".repeat(61))).toBe("");
  });

  it("asks from the first question and answer, in the student's language", () => {
    const [t] = titleTurns("löse und hilf mir zu verstehen: Q = c·m·ΔT", "Die spezifische Wärme…");
    expect(t.content).toContain("löse und hilf mir zu verstehen");
    expect(t.content).toContain("language the student wrote in");
    expect(titleTurns("a".repeat(5000), "b")[0].content.length).toBeLessThan(3000);
  });
});
