import { describe, expect, test } from "vitest";
import practice from "../../src/questions/practice.json";
import questions from "../../src/questions/questions.json";
import { PRACTICE, QUESTIONS, validateQuestions } from "../../src/worker/questions";

type Q = { id: string; level: number; text: string; choices: string[]; answerIndex: number; explanation: string };
const all: Q[] = [...practice, ...questions];

describe("問題データ", () => {
  test("練習 1 問・本番 10 問", () => {
    expect(practice).toHaveLength(1);
    expect(questions).toHaveLength(10);
  });

  test("ID が重複せず、練習問題の ID は本番と区別できる", () => {
    expect(new Set(all.map((q) => q.id)).size).toBe(all.length);
    expect(practice[0].id.startsWith("practice")).toBe(true);
  });

  test.each(all.map((q) => [q.id, q] as const))("%s: 4 択で選択肢が重複せず、正解の番号が範囲内", (_id, q) => {
    expect(q.text.length).toBeGreaterThan(0);
    expect(q.choices).toHaveLength(4);
    expect(new Set(q.choices).size).toBe(4);
    expect(q.answerIndex).toBeGreaterThanOrEqual(0);
    expect(q.answerIndex).toBeLessThan(4);
    expect(q.explanation.length).toBeGreaterThan(0);
  });

  test("出題される本番問題は q1 から q10 の順で、全問正解が先頭", () => {
    expect(QUESTIONS.map((q) => q.id)).toEqual(Array.from({ length: 10 }, (_, i) => `q${i + 1}`));
    for (const q of [PRACTICE, ...QUESTIONS]) {
      expect(q.choices).toHaveLength(4);
      expect(new Set(q.choices).size).toBe(4);
      expect(q.answerIndex).toBe(0);
    }
    expect(QUESTIONS.slice(0, 3).map((q) => q.choices[0])).toEqual([
      "毎日の何気ない小さな出費", "自分が現在住んでいる自治体", "ウエルシア",
    ]);
  });

  test("最新版の第5・6・9問と正解を出題する", () => {
    expect(QUESTIONS[4].text).toContain("婚活");
    expect(QUESTIONS[4].choices[QUESTIONS[4].answerIndex]).toBe("約 40 人");
    expect(QUESTIONS[5].choices[QUESTIONS[5].answerIndex]).toBe("窓際FIRE");
    expect(QUESTIONS[5].explanationFigure).toBeUndefined();
    expect(QUESTIONS[8].choices[QUESTIONS[8].answerIndex]).toBe("0.01%ルール");
  });

  test("本番は難易度の低い順", () => {
    const levels = questions.map((q) => q.level);
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
  });

  test("解説は記号ではなく答えの文面で示す（「A です」などを含まない）", () => {
    for (const q of all) expect(q.explanation).not.toMatch(/(^|[^A-Za-z])[A-D]\s*(です|が正解)/);
  });

  test("解説の括弧（）と「」は対応している（閉じ忘れで行分けが止まらないように）", () => {
    for (const q of all) {
      const depth = { paren: 0, quote: 0 };
      for (const ch of q.explanation) {
        if (ch === "（") depth.paren += 1;
        else if (ch === "）") depth.paren -= 1;
        else if (ch === "「") depth.quote += 1;
        else if (ch === "」") depth.quote -= 1;
        expect(depth.paren, `${q.id}: 閉じ括弧が開きより先にある`).toBeGreaterThanOrEqual(0);
        expect(depth.quote, `${q.id}: 閉じ括弧が開きより先にある`).toBeGreaterThanOrEqual(0);
      }
      expect(depth.paren, `${q.id}: （ が閉じられていない`).toBe(0);
      expect(depth.quote, `${q.id}: 「 が閉じられていない`).toBe(0);
    }
  });

  test("解説の太字の印（**）は閉じられていて、画面には記号が残らない", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    for (const q of all) {
      for (const line of explanationLines(q.explanation)) {
        for (const segment of line) {
          expect(segment.text).not.toContain("**");
        }
      }
    }
  });
});

describe("図の数値と解説文の一致", () => {
  test("第 8 問の解説はピラミッドの各層の割合をすべて含む", async () => {
    const { WEALTH_PYRAMID_SHARES } = await import("../../src/worker/explanation-figure-data");
    const { QUESTIONS } = await import("../../src/worker/questions");
    const q8 = QUESTIONS.find((q) => q.id === "q8");
    for (const share of WEALTH_PYRAMID_SHARES) {
      expect(q8?.explanation).toContain(`${share}%`);
    }
    // 合計は 100%（世帯数から計算した値なので、ずれるなら入力ミス）
    expect(WEALTH_PYRAMID_SHARES.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });

  test("第 4 問の解説の金額は、積立グラフの凡例と同じ値（万円単位で四捨五入）", async () => {
    // かつて本文が「約 670 万円」、凡例が「671万円」で、同じ画面に違う数字が出ていた
    const { TSUMITATE_VALUES_MANEN, TSUMITATE_NEUTRAL_VALUES_MANEN } = await import("../../src/worker/tsumitate-sim-data");
    const { QUESTIONS } = await import("../../src/worker/questions");
    const q4 = QUESTIONS.find((q) => q.id === "q4");
    const endValue = Math.round(TSUMITATE_VALUES_MANEN[TSUMITATE_VALUES_MANEN.length - 1]);
    const endNeutral = Math.round(TSUMITATE_NEUTRAL_VALUES_MANEN[TSUMITATE_NEUTRAL_VALUES_MANEN.length - 1]);
    expect(q4?.explanation).toContain(`約 ${endValue} 万円`);
    expect(q4?.explanation).toContain(`約 ${endNeutral} 万円`);
  });
});

describe("validateQuestions", () => {
  test("answerIndex が整数でない問題データは読み込み時に弾く", () => {
    const broken = [{ id: "q1", level: 1, text: "x", choices: ["a", "b", "c", "d"], answerIndex: 1.5, explanation: "x" }];
    expect(() => validateQuestions(broken)).toThrow();
  });

  test("知らない figure の問題データは読み込み時に弾く", () => {
    const broken = [{ id: "q1", level: 1, text: "x", choices: ["a", "b", "c", "d"], answerIndex: 0, explanation: "x", figure: "unknown-diagram" }];
    expect(() => validateQuestions(broken)).toThrow();
    const ok = [{ id: "q1", level: 1, text: "x", choices: ["a", "b", "c", "d"], answerIndex: 0, explanation: "x", figure: "wealth-pyramid" }];
    expect(validateQuestions(ok)).toHaveLength(1);
  });

  test("知らない explanationFigure の問題データは読み込み時に弾く", () => {
    const broken = [{ id: "q1", level: 1, text: "x", choices: ["a", "b", "c", "d"], answerIndex: 0, explanation: "x", explanationFigure: "unknown-diagram" }];
    expect(() => validateQuestions(broken)).toThrow();
    const ok = [{ id: "q1", level: 1, text: "x", choices: ["a", "b", "c", "d"], answerIndex: 0, explanation: "x", explanationFigure: "rule-of-72" }];
    expect(validateQuestions(ok)).toHaveLength(1);
  });
});
