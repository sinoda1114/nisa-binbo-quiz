import { beforeEach, describe, expect, test } from "vitest";
import { resultView } from "../../src/worker/views";
import { PRACTICE_INDEX } from "../../src/worker/room-store";
import { Player, moveSyncToFeedback, resetAll, setStatus, startQuiz } from "./helpers";

beforeEach(async () => {
  const res = await resetAll();
  expect(res.status).toBe(200);
  await setStatus("open");
});

describe("問題の図（figure）の配信", () => {
  test("第 8 問の出題では question.figure に wealth-pyramid が入る", async () => {
    const p = new Player();
    await p.join("ずかた");
    const s = await p.play(Array(7).fill(true));
    expect(s.phase).toBe("question");
    expect(s.question?.qid).toBe("q8");
    expect(s.question?.figure).toBe("wealth-pyramid");
  });

  test("第 8 問の判定では lastResult.figure に wealth-pyramid が入る", async () => {
    const p = new Player();
    await p.join("ずかた");
    await p.play(Array(7).fill(true));
    await p.answerCurrent(true);
    await moveSyncToFeedback();
    const fb = await p.state();
    expect(fb.phase).toBe("feedback");
    expect(fb.lastResult?.qid).toBe("q8");
    expect(fb.lastResult?.figure).toBe("wealth-pyramid");
  });

  test("第 8 問の判定では lastResult.figureShares に 5 層の割合が入り、出題には載らない", async () => {
    const p = new Player();
    await p.join("ずかた");
    const s = await p.play(Array(7).fill(true));
    // 出題の QuestionView には割合を載せない（正解が漏れるため）
    expect((s.question as unknown as Record<string, unknown> | undefined)?.figureShares).toBeUndefined();
    await p.answerCurrent(true);
    await moveSyncToFeedback();
    const fb = await p.state();
    expect(fb.lastResult?.qid).toBe("q8");
    expect(fb.lastResult?.figureShares).toEqual([0.21, 2.76, 7.25, 10.35, 79.43]);
  });

  test("figure を持たない問題では、出題・判定とも undefined のまま", async () => {
    const p = new Player();
    await p.join("ずかた");
    await startQuiz();
    const s = await p.state();
    expect(s.question?.qid).toBe("q1");
    expect(s.question?.figure).toBeUndefined();
    await p.answerCurrent(true);
    await moveSyncToFeedback();
    const fb = await p.state();
    expect(fb.lastResult?.qid).toBe("q1");
    expect(fb.lastResult?.figure).toBeUndefined();
  });
});

describe("解説の図（explanationFigure）の配信", () => {
  test("練習の判定では lastResult.explanationFigure に nisa-quota が入る", async () => {
    const p = new Player();
    await p.join("ずかた");
    const fb = await p.answerCurrent(true);
    expect(fb.phase).toBe("feedback");
    expect(fb.lastResult?.isPractice).toBe(true);
    expect(fb.lastResult?.explanationFigure).toBe("nisa-quota");
  });

  test("第 1 問の判定では lastResult.explanationFigure に nisa-period が入る", async () => {
    const p = new Player();
    await p.join("ずかた");
    await p.play([]);
    await p.answerCurrent(true);
    await moveSyncToFeedback();
    const fb = await p.state();
    expect(fb.phase).toBe("feedback");
    expect(fb.lastResult?.qid).toBe("q1");
    expect(fb.lastResult?.explanationFigure).toBe("nisa-period");
  });

  test("出題には explanationFigure を載せない（答えが漏れないようにするため）", async () => {
    const p = new Player();
    await p.join("ずかた");
    await p.play([]);
    const s = await p.state();
    expect(s.question?.qid).toBe("q1");
    expect((s.question as unknown as Record<string, unknown> | undefined)?.explanationFigure).toBeUndefined();
  });

  test("explanationFigure を持たない問題では undefined のまま", async () => {
    const p = new Player();
    await p.join("ずかた");
    await p.play([true]);
    await p.answerCurrent(true);
    await moveSyncToFeedback();
    const fb = await p.state();
    expect(fb.lastResult?.qid).toBe("q2");
    expect(fb.lastResult?.explanationFigure).toBeUndefined();
  });

  test("resultView は問題データの explanationFigure をそのまま載せる", () => {
    const a = { qid: "q1", choiceIndex: 0, correct: true, elapsedMs: 1000, timedOut: false };
    const cases: [number, string][] = [
      [PRACTICE_INDEX, "nisa-quota"],
      [0, "nisa-period"],
      [3, "tsumitate-sim"],
      [5, "buffett-bet"],
      [6, "rule-of-72"],
      [9, "tax-breakdown"],
    ];
    for (const [qIndex, figure] of cases) {
      expect(resultView(qIndex, a).explanationFigure).toBe(figure);
    }
    expect(resultView(1, a).explanationFigure).toBeUndefined();
  });

  test("resultView は図の数値データを載せ、id とデータの種類が対応する", () => {
    const a = { qid: "q1", choiceIndex: 0, correct: true, elapsedMs: 1000, timedOut: false };
    const cases: [number, string][] = [
      [PRACTICE_INDEX, "nisa-quota"],
      [0, "nisa-period"],
      [3, "tsumitate-sim"],
      [5, "buffett-bet"],
      [6, "rule-of-72"],
      [9, "tax-breakdown"],
    ];
    for (const [qIndex, id] of cases) {
      const view = resultView(qIndex, a);
      expect(view.explanationFigureData?.id).toBe(id);
    }
    // データを持つ図では内容が入る（積立は 120 点、税率は合計 20.315）
    const sim = resultView(3, a).explanationFigureData;
    expect(sim?.id).toBe("tsumitate-sim");
    if (sim?.id === "tsumitate-sim") expect(sim.valuesManen).toHaveLength(120);
    const tax = resultView(9, a).explanationFigureData;
    if (tax?.id === "tax-breakdown") expect(tax.incomePct + tax.reconstructionPct + tax.localPct).toBeCloseTo(tax.totalPct);
    // 図を持たない問題ではデータも欠ける
    expect(resultView(1, a).explanationFigureData).toBeUndefined();
    expect(resultView(1, a).figureShares).toBeUndefined();
  });
});
