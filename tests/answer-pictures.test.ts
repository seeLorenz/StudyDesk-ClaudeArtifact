import { describe, expect, it } from "vitest";
import { picturesThatFit } from "../src/quests/images";

describe("pictures in one answer", () => {
  it("keeps only what one grading question can carry", () => {
    // A 6-page handwritten PDF (5 pictures) into an answer that already has 1 photo, view allows 5: 4 fit.
    expect(picturesThatFit(5, 1, 5)).toBe(4);
    // A photo into a full answer is refused.
    expect(picturesThatFit(1, 5, 5)).toBe(0);
    // Already over (e.g. the view's limit shrank since): nothing new, never negative.
    expect(picturesThatFit(1, 7, 5)).toBe(0);
  });

  it("doesn't cap when the limit is unknown", () => {
    expect(picturesThatFit(3, 10, 0)).toBe(3);
    expect(picturesThatFit(0, 2, 5)).toBe(0);
  });
});
