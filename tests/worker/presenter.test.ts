import { beforeEach, describe, expect, test } from "vitest";
import { Player, adminRequest, finishSyncStep, moveSyncToFeedback, resetAll, runRoom, setStatus, startQuiz } from "./helpers";

beforeEach(async () => { await resetAll(); await setStatus("open"); });

describe("進行役の画面", () => {
  test("参加者に数えず、締切まで正解を隠し、判定で解説を表示する", async () => {
    const player = new Player();
    expect((await player.join("参加者" )).status).toBe(200);
    expect((await player.request("/api/admin/presenter")).status).toBe(403);
    await startQuiz();
    const during = await (await adminRequest("/api/admin/presenter")).json() as any;
    expect(during.state.phase).toBe("question");
    expect(during.state.question.text).toBe((await player.state()).question?.text);
    expect(during.state.lastResult).toBeNull();
    expect(during.participants).toBe(1);
    await player.answerCurrent(true);
    await moveSyncToFeedback();
    const after = await (await adminRequest("/api/admin/presenter")).json() as any;
    expect(after.state.phase).toBe("feedback");
    expect(after.state.lastResult.correctText).toBeTruthy();
    expect(after.participants).toBe(1);
    expect(after.answered).toBe(1);
    for (let question = 1; question <= 5; question++) {
      if (question > 1) await moveSyncToFeedback();
      await finishSyncStep();
      await adminRequest("/api/admin/presenter");
    }
    const ranking = await (await adminRequest("/api/admin/presenter")).json() as any;
    expect(ranking.state.phase).toBe("ranking");
    expect(ranking.state.ranking.checkpoint).toBe(5);
    expect(ranking.state.ranking.summary.total).toBe(1);
    const settling = await runRoom(async (instance) => {
      const room = instance as { pendingAnswers: Map<number, Set<{ pid: string; promise: Promise<void> }>>; presenterView: () => Promise<{ state: { phase: string; ranking: unknown } }> };
      room.pendingAnswers.set(4, new Set([{ pid: "test", promise: Promise.resolve() }]));
      try { return await room.presenterView(); } finally { room.pendingAnswers.clear(); }
    });
    expect(settling.state.phase).toBe("answer-wait");
    expect(settling.state.ranking).toBeNull();
  });
});
