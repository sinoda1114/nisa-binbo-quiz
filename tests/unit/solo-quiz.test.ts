import { describe, expect, test, vi } from "vitest";
import { soloQuestion, soloAnswer } from "../../src/worker/solo-quiz";
import { PRACTICE, QUESTIONS } from "../../src/worker/questions";

describe("一人用クイズ", () => {
  test("練習と全10問の出題には答えや解説を含めない", () => {
    for (const q of [PRACTICE, ...QUESTIONS]) {
      const view = soloQuestion(q.id);
      expect(view?.choices).toHaveLength(4);
      expect(view).not.toHaveProperty("answerIndex");
      expect(view).not.toHaveProperty("explanation");
      expect(view).not.toHaveProperty("briefExplanation");
      expect(view).not.toHaveProperty("visualExplanation");
      const result = soloAnswer(q.id, q.choices[q.answerIndex]);
      expect(result?.briefExplanation?.lead).toBeTruthy();
      expect(result?.briefExplanation?.detail).toBeTruthy();
      expect(result?.briefExplanation?.text).toBeTruthy();
      expect(result?.visualExplanation?.items.length).toBeGreaterThanOrEqual(2);
      expect(result?.visualExplanation?.note).toBeTruthy();
      expect(result?.explanation).toBe(q.explanation);
    }
    expect(soloQuestion("unknown")).toBeNull();
  });
  test("並べ替えで範囲外の乱数を引いたら引き直す", () => {
    const values = [0, 0xffffffff, 1, 0];
    const random = vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
      (array as Uint32Array)[0] = values.shift()!;
      return array;
    });
    try {
      expect(soloQuestion("q1")?.choices).toHaveLength(4);
      expect(random).toHaveBeenCalledTimes(4);
    } finally { random.mockRestore(); }
  });
  test("回答後に正誤・正解・解説と図を返す", () => {
    const q = QUESTIONS[3];
    expect(soloAnswer(q.id, q.choices[q.answerIndex])).toMatchObject({ correct: true, correctText: q.choices[q.answerIndex], explanation: q.explanation, explanationFigure: "tsumitate-sim" });
    expect(soloAnswer(q.id, q.choices[1])).toMatchObject({ correct: false });
    expect(soloAnswer(q.id, "存在しない選択肢")).toBeNull();
    expect(soloAnswer("unknown", "x")).toBeNull();
  });
  test("時間切れでは回答なしの判定と正解を返す", () => {
    expect(soloAnswer("q1", null)).toMatchObject({ timedOut: true, correct: false, chosenText: null, correctText: QUESTIONS[0].choices[0] });
  });
  test("第8問は出題で割合を隠し、回答後に表示する", () => {
    expect(soloQuestion("q8")).toMatchObject({ figure: "wealth-pyramid" });
    expect(soloQuestion("q8")).not.toHaveProperty("figureShares");
    expect(soloAnswer("q8", QUESTIONS[7].choices[0])?.figureShares).toHaveLength(5);
  });
});
