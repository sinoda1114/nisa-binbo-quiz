import { beforeEach, describe, expect, test } from "vitest";
import { JOIN_CODE, Player, adminRequest, finishSyncStep, moveSyncToFeedback, rewindSync, runRoom, setStatus, startQuiz, resetAll} from "./helpers";
import { START_DELAY_MS } from "../../src/worker/event-room";
import { IDLE_POLL_INTERVAL_MS } from "../../src/client/ui-logic";

beforeEach(async () => {
  const res = await resetAll();
  expect(res.status).toBe(200);
  await setStatus("open");
});

describe("同期クイズ", () => {
  test("開始予告は待機中の 5 秒の取得間隔より 3 秒長い", () => {
    expect(START_DELAY_MS).toBeGreaterThanOrEqual(IDLE_POLL_INTERVAL_MS + 3_000);
  });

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

  test("複数タブから別の答えを送っても、締切待ちに最初に受け付けた答えを表示する", async () => {
    const player = new Player();
    await player.join("複数タブ");
    await startQuiz();
    const question = (await player.state()).question!;
    const first = await player.answerJson(question.qid, 0);
    const second = await player.answerJson(question.qid, 1);
    expect(first.result).toBeNull();
    expect(second.result).toBeNull();
    expect(first.state.lastResult).toBeNull();
    expect(second.state.lastResult).toBeNull();
    expect(first.state.submittedChoiceText).toBe(question.choices[0]);
    expect(second.state.submittedChoiceText).toBe(question.choices[0]);
    expect((await player.state()).submittedChoiceText).toBe(question.choices[0]);
  });

  test("別の答えを遅れて再送しても、得点・回答時間の合計・順位は最初の回答のまま変わらない", async () => {
    const player = new Player();
    await player.join("再送する人");
    await startQuiz();
    const question = (await player.state()).question!;
    await player.answerJson(question.qid, 0);
    const recorded = async () => runRoom(async (_room, ctx) =>
      ctx.storage.sql.exec("SELECT choice_index, correct, elapsed_ms, timed_out, answered_at FROM answers WHERE q_index = 0").toArray());
    const first = await recorded();
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (const choice of [0, 1, 2, 3]) await player.answerJson(question.qid, choice);
    expect(first).toHaveLength(1);
    expect(await recorded()).toEqual(first);
  });

  test("問題の切り替わりに合わせた次回取得の目安を返す", async () => {
    const p = new Player();
    await p.join("じかん");
    await startQuiz();
    const question = await p.state();
    expect(question.phase).toBe("question");
    expect(question.nextChangeMs).toBeGreaterThan(20_000);
    expect(question.nextChangeMs).toBeLessThanOrEqual(23_000);
    await moveSyncToFeedback();
    const feedback = await p.state();
    expect(feedback.phase).toBe("feedback");
    expect(feedback.nextChangeMs).toBeGreaterThan(18_000);
    expect(feedback.nextChangeMs).toBeLessThanOrEqual(20_000);
  });

  test("第10問に答えた直後は再入場でき、全員が完走の段へ移ってからはできない", async () => {
    const p = new Player();
    await p.join("ぎりぎり");
    const checkpoint = await p.play(Array(9).fill(true));
    expect(checkpoint.phase).toBe("ranking");
    await finishSyncStep();
    const beforeLast = await p.state();
    expect(beforeLast.phase).toBe("question");
    expect(beforeLast.questionNumber).toBe(10);
    await p.answerCurrent(true);
    const during = await new Player().join("ぎりぎり", JOIN_CODE, true);
    expect(during.status).toBe(200);
    await finishSyncStep();
    expect((await p.state()).phase).toBe("waiting-reveal");
    const after = await new Player().join("ぎりぎり", JOIN_CODE, true);
    expect(after.status).toBe(409);
  });

  test("結果発表後は同期進行を止める", async () => {
    const p = new Player();
    await p.join("とまる");
    await startQuiz();
    const before = await p.state();
    expect(before.step).toBe(1);
    await setStatus("revealed");
    await rewindSync(120_000);
    const after = await p.state();
    expect(after.phase).toBe("result");
    expect(after.step).toBe(1);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as { byStep: Record<string, number>; finished: number };
    expect(stats.byStep.q1).toBe(0);
    expect(stats.byStep.result).toBe(1);
    expect(stats.byStep.done ?? 0).toBe(0);
    expect(stats.finished).toBe(0);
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
