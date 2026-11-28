import { describe, expect, test } from "vitest";
import { STEPS, buildSteps, stepAt } from "../../src/worker/steps";

describe("進行の段取り", () => {
  test("練習 → 1〜5 問 → 5 問目の順位 → 6〜9 問 → 9 問目の順位 → 10 問 → 完走", () => {
    const kinds = buildSteps(10, [5, 9]).map((s) =>
      s.kind === "question" ? `q${s.index + 1}` : s.kind === "ranking" ? `r${s.checkpoint}` : s.kind,
    );
    expect(kinds).toEqual(["practice", "q1", "q2", "q3", "q4", "q5", "r5", "q6", "q7", "q8", "q9", "r9", "q10", "done"]);
  });

  test("本番の段取りは 14 段で、最後は完走", () => {
    expect(STEPS).toHaveLength(14);
    expect(STEPS.at(-1)).toEqual({ kind: "done" });
  });

  test("範囲外の段は完走として扱う", () => {
    expect(stepAt(99)).toEqual({ kind: "done" });
    expect(stepAt(-1)).toEqual({ kind: "done" });
  });
});
