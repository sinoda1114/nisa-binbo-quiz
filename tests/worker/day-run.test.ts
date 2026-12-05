import { beforeEach, describe, expect, test } from "vitest";
import { EVENT_ID } from "../../src/worker/event-id";
import { JOIN_CODE, Player, adminRequest, finishSyncStep, moveSyncToFeedback, resetAll, setStatus, startQuiz } from "./helpers";

beforeEach(async () => {
  const res = await resetAll();
  expect(res.status).toBe(200);
  await setStatus("open");
});

/** Durable Object の起き直し（デプロイやシークレットの更新で起きる）。メモリ上の状態はすべて失われ、ストレージだけが残る */
async function evictRoom() {
  const { env } = await import("cloudflare:workers");
  const { evictDurableObject } = await import("cloudflare:test");
  await evictDurableObject(env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID)));
}

/** 問題番号 n（1〜10）への回答方針。true は正解、false は不正解、null は答えない */
type Plan = (n: number) => boolean | null;

function expectedScore(plan: Plan, upTo: number): number {
  return 10 * Array.from({ length: upTo }, (_, k) => plan(k + 1)).filter((d) => d === true).length;
}

describe("当日の通し", () => {
  test("6 人・途中の起き直し・Cookie を失った人の再入場を含めても、得点と順位が回答どおりになる", async () => {
    const plans: Record<string, Plan> = {
      A: () => true,
      B: (n) => n % 2 === 1,
      C: () => false,
      D: (n) => (n % 2 === 0 ? true : null),
      E: () => null,
      F: (n) => n !== 7,
    };
    const names = Object.keys(plans);
    const players = names.map(() => new Player());
    for (const [i, p] of players.entries()) expect((await p.join(names[i])).status).toBe(200);
    // 練習は不正解でも得点に入らない。D は判定で止まり、E は練習を開かないまま開始を迎える
    for (const i of [0, 1, 2, 5]) {
      const fb = await players[i].answerCurrent(false);
      expect((await players[i].next(fb.step)).phase).toBe("waiting-start");
    }
    await players[3].answerCurrent(true);
    await startQuiz();

    for (let n = 1; n <= 10; n++) {
      if (n === 4) await evictRoom();
      if (n === 6) {
        // F は Cookie を失い、名前で戻る（同じ参加者として続きから答える）
        const back = new Player();
        expect((await back.join("F", JOIN_CODE, true)).status).toBe(200);
        players[5] = back;
      }
      for (const [i, p] of players.entries()) {
        const decision = plans[names[i]](n);
        if (decision === null) continue;
        expect((await p.state()).phase).toBe("question");
        await p.answerCurrent(decision);
      }
      await moveSyncToFeedback();
      for (const p of players) expect((await p.state()).phase).toBe("feedback");
      await finishSyncStep();
      if (n === 5 || n === 9) {
        for (const p of players) {
          const s = await p.state();
          expect(s.phase).toBe("ranking");
          expect(s.ranking?.summary.total).toBe(names.length);
          expect(s.ranking?.summary.me?.score).toBe(expectedScore(plans[s.nickname!], n));
          const tops = s.ranking!.summary.top.map((e) => e.score);
          expect(tops).toEqual([...tops].sort((a, b) => b - a));
        }
        await finishSyncStep();
      }
    }

    for (const p of players) {
      const s = await p.state();
      expect(s.phase).toBe("waiting-reveal");
      expect(s.summary?.score).toBe(expectedScore(plans[s.nickname!], 10));
      expect(s.summary?.answers.map((a) => a.outcome)).not.toContain("unanswered");
    }
    await setStatus("revealed");
    for (const p of players) {
      const s = await p.state();
      expect(s.phase).toBe("result");
      expect(s.ranking?.final).toBe(true);
      expect(s.ranking?.summary.total).toBe(names.length);
      expect(s.ranking?.summary.me?.score).toBe(expectedScore(plans[s.nickname!], 10));
    }
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as { questions: { answered: number }[]; finished: number };
    expect(stats.finished).toBe(names.length);
    expect(stats.questions.every((q) => q.answered === names.length)).toBe(true);
  });
});
