import { describe, expect, test } from "vitest";
import {
  GRACE_MS,
  TIME_LIMIT_MS,
  isExpired,
  judgeAnswer,
  scoreOf,
  timeoutAnswer,
  totalTimeMs,
} from "../../src/worker/scoring";
import { finishSummary } from "../../src/worker/views";

const deliveredAt = 1_000_000;

describe("judgeAnswer", () => {
  test("回答時間は 20 秒", () => {
    expect(TIME_LIMIT_MS).toBe(20_000);
  });

  test("正解なら correct で、経過時間はサーバー時刻の差", () => {
    const a = judgeAnswer({ qid: "q1", deliveredAt, receivedAt: deliveredAt + 4_200, choiceIndex: 2, answerIndex: 2 });
    expect(a).toEqual({ qid: "q1", choiceIndex: 2, correct: true, elapsedMs: 4_200, timedOut: false });
  });

  test("誤答は correct=false", () => {
    const a = judgeAnswer({ qid: "q1", deliveredAt, receivedAt: deliveredAt + 1_000, choiceIndex: 0, answerIndex: 2 });
    expect(a.correct).toBe(false);
    expect(a.timedOut).toBe(false);
  });

  test("20 秒を過ぎても 3 秒の猶予内なら有効で、経過時間は 20 秒で頭打ち", () => {
    const a = judgeAnswer({ qid: "q1", deliveredAt, receivedAt: deliveredAt + TIME_LIMIT_MS + GRACE_MS - 1, choiceIndex: 1, answerIndex: 1 });
    expect(a).toMatchObject({ correct: true, timedOut: false, elapsedMs: TIME_LIMIT_MS });
  });

  test("猶予ちょうどで時間切れで不正解", () => {
    const a = judgeAnswer({ qid: "q1", deliveredAt, receivedAt: deliveredAt + TIME_LIMIT_MS + GRACE_MS, choiceIndex: 1, answerIndex: 1 });
    expect(a).toEqual(timeoutAnswer("q1"));
  });

  test("時計のずれで負の経過時間になっても 0 に丸める", () => {
    const a = judgeAnswer({ qid: "q1", deliveredAt, receivedAt: deliveredAt - 50, choiceIndex: 1, answerIndex: 1 });
    expect(a.elapsedMs).toBe(0);
  });
});

describe("timeoutAnswer", () => {
  test("時間切れは choiceIndex=null・20 秒・不正解", () => {
    expect(timeoutAnswer("q3")).toEqual({ qid: "q3", choiceIndex: null, correct: false, elapsedMs: 20_000, timedOut: true });
  });
});

describe("isExpired", () => {
  test("締切 + 猶予ちょうどで期限切れになる", () => {
    expect(isExpired(deliveredAt, deliveredAt + 22_999)).toBe(false);
    expect(isExpired(deliveredAt, deliveredAt + 23_000)).toBe(true);
  });
});

describe("scoreOf / totalTimeMs", () => {
  const answers = [
    judgeAnswer({ qid: "q1", deliveredAt, receivedAt: deliveredAt + 5_000, choiceIndex: 0, answerIndex: 0 }),
    judgeAnswer({ qid: "q2", deliveredAt, receivedAt: deliveredAt + 7_000, choiceIndex: 1, answerIndex: 0 }),
    timeoutAnswer("q3"),
    judgeAnswer({ qid: "q4", deliveredAt, receivedAt: deliveredAt + 2_000, choiceIndex: 3, answerIndex: 3 }),
  ];

  test("正解 1 問 10 点", () => {
    expect(scoreOf(answers)).toBe(20);
  });

  test("回答時間の合計（時間切れは 20 秒）", () => {
    expect(totalTimeMs(answers)).toBe(5_000 + 7_000 + 20_000 + 2_000);
  });

  test("空なら 0 点・0 秒", () => {
    expect(scoreOf([])).toBe(0);
    expect(totalTimeMs([])).toBe(0);
  });
});

describe("finishSummary", () => {
  test("回答の行がある問題だけに問題文と答えを付ける", () => {
    const summary = finishSummary([judgeAnswer({ qid: "q1", deliveredAt, receivedAt: deliveredAt + 5_000, choiceIndex: 0, answerIndex: 0 })], 1);
    expect(summary.answers[0]).toMatchObject({ qid: "q1", questionText: expect.any(String), correctText: expect.any(String) });
    expect(summary.answers[1]).toEqual({ qid: "q2", outcome: "unanswered" });
    expect(JSON.stringify(summary.answers.slice(1))).not.toMatch(/questionText|correctText/);
  });
});
