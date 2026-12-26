import { describe, expect, test } from "vitest";
import questions from "../../src/questions/questions.json";
import type { AdminReview } from "../../src/shared/types";
import { exports } from "cloudflare:workers";
import { ADMIN_TOKEN, adminRequest } from "./helpers";

const ORIGIN = "https://quiz.example";

describe("管理画面の問題の振り返り", () => {
  test("管理トークンがなければ 403", async () => {
    const res = await exports.default.fetch(new Request(`${ORIGIN}/api/admin/review`, { headers: { Origin: ORIGIN } }));
    expect(res.status).toBe(403);
  });

  test("本番の全問を出題順に、正解と解説つきで返す", async () => {
    const res = await adminRequest("/api/admin/review");
    expect(res.status).toBe(200);
    const review = (await res.json()) as AdminReview;
    expect(review.questions).toHaveLength(questions.length);
    for (const [index, entry] of review.questions.entries()) {
      const source = questions[index];
      expect(entry.qid).toBe(source.id);
      expect(entry.text).toBe(source.text);
      expect(entry.choices).toEqual(source.choices);
      expect(entry.correctIndex).toBe(source.answerIndex);
      expect(entry.explanation).toBe(source.explanation);
    }
  });

  test("正解の番号が選択肢の範囲に入り、図のデータが付く問題では数値も返る", async () => {
    const res = await adminRequest("/api/admin/review");
    const review = (await res.json()) as AdminReview;
    for (const entry of review.questions) {
      expect(entry.correctIndex).toBeGreaterThanOrEqual(0);
      expect(entry.correctIndex).toBeLessThan(entry.choices.length);
    }
    const withFigure = review.questions.filter((entry) => entry.explanationFigureData !== undefined);
    const sourceWithFigure = questions.filter((q) => q.explanationFigure !== undefined);
    expect(withFigure.length).toBe(sourceWithFigure.length);
    const pyramid = review.questions.find((entry) => entry.figure === "wealth-pyramid");
    if (pyramid) expect(pyramid.figureShares?.length).toBeGreaterThan(0);
  });
});
