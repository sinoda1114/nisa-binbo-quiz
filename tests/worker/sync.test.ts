import { beforeEach, describe, expect, test } from "vitest";
import { Player, adminRequest, finishSyncStep, moveSyncToFeedback, setStatus, startQuiz } from "./helpers";

beforeEach(async () => {
  const res = await adminRequest("/api/admin/reset", { confirm: "RESET" });
  expect(res.status).toBe(200);
  await setStatus("open");
});

describe("同期クイズ", () => {
  test("練習のあと待機し、開始すると全員が同じ第 1 問に入る", async () => {
    const a = new Player();
    const b = new Player();
    await a.join("あおい");
    await b.join("ひなた");
    const fb = await a.answerCurrent(true);
    expect(fb.phase).toBe("feedback");
    const waiting = await a.next(fb.step);
    expect(waiting.phase).toBe("waiting-start");
    await startQuiz();
    const [sa, sb] = [await a.state(), await b.state()];
    expect(sa.phase).toBe("question");
    expect(sb.phase).toBe("question");
    expect(sa.question?.qid).toBe("q1");
    expect(sb.question?.qid).toBe("q1");
    expect(sa.step).toBe(sb.step);
  });

  test("回答後すぐには正解を出さず、締切後に全員へ判定を出して自動で次へ進む", async () => {
    const a = new Player();
    const b = new Player();
    await a.join("あおい");
    await b.join("ひなた");
    await startQuiz();
    const before = await a.state();
    const answered = await a.answerCurrent(true);
    expect(answered.phase).toBe("answer-wait");
    expect(answered.lastResult).toBeNull();
    expect((await b.state()).phase).toBe("question");
    await moveSyncToFeedback();
    const [fa, fb] = [await a.state(), await b.state()];
    expect(fa.phase).toBe("feedback");
    expect(fb.phase).toBe("feedback");
    expect(fa.lastResult).toMatchObject({ qid: before.question?.qid, correct: true });
    expect(fb.lastResult).toMatchObject({ qid: before.question?.qid, timedOut: true });
    await finishSyncStep();
    expect((await a.state()).question?.qid).toBe("q2");
    expect((await b.state()).question?.qid).toBe("q2");
  });

  test("5 問目と 9 問目のあとに全員へ同じ途中順位を出し、10 問目のあと完走待ちになる", async () => {
    const p = new Player();
    await p.join("たろう");
    await startQuiz();
    let s = await p.state();
    for (let i = 1; i <= 10; i++) {
      expect(s.phase).toBe("question");
      expect(s.questionNumber).toBe(i);
      await p.answerCurrent(true);
      await moveSyncToFeedback();
      expect((await p.state()).phase).toBe("feedback");
      await finishSyncStep();
      s = await p.state();
      if (i === 5 || i === 9) {
        expect(s.phase).toBe("ranking");
        expect(s.ranking?.checkpoint).toBe(i);
        await finishSyncStep();
        s = await p.state();
      }
    }
    expect(s.phase).toBe("waiting-reveal");
    expect(s.summary?.score).toBe(100);
  });
});
