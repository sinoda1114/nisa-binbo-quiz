import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import questions from "../../src/questions/questions.json";
import type { AdminStats, AnswerResponse } from "../../src/shared/types";
import { EVENT_ID } from "../../src/worker/event-id";
import { FEEDBACK_MS, RANKING_MS, START_DELAY_MS } from "../../src/worker/event-room";
import { GRACE_MS, TIME_LIMIT_MS } from "../../src/worker/scoring";
import { Player, adminRequest, resetAll, setStatus } from "./helpers";

/** Durable Object の起き直し。メモリ上の状態はすべて失われ、ストレージだけが残る */
async function evictRoom() {
  const { env } = await import("cloudflare:workers");
  const { evictDurableObject } = await import("cloudflare:test");
  await evictDurableObject(env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID)));
}

let T0 = 0;
/** サーバーの時計を、開始の基準時刻から ms 後へ合わせる */
const at = (ms: number) => vi.setSystemTime(T0 + ms);

beforeEach(async () => {
  expect((await resetAll()).status).toBe(200);
  await setStatus("open");
  vi.useFakeTimers({ toFake: ["Date"] });
  T0 = Date.now();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("境界の時刻での通し", () => {
  test("締切の 1 ms 前まで判定を出さず、締切ちょうどで全員へ出し、起き直しをはさんでも得点と順位が合う", async () => {
    const players = [new Player(), new Player(), new Player()];
    await players[0].join("ア");
    await players[1].join("イ");
    await players[2].join("ウ");
    at(1000);
    expect((await adminRequest("/api/admin/start", { confirm: "START" })).status).toBe(200);
    const published = new Set<string>();
    let t = 1000 + START_DELAY_MS;
    for (let qi = 0; qi < questions.length; qi++) {
      const q = questions[qi];
      // 段の始まる 1 ms 前は、まだこの問題を配らない。出ている判定は締切を過ぎた問題のものだけ
      at(t - 1);
      for (const p of players) {
        const s = await p.state();
        expect(s.question?.qid).not.toBe(q.id);
        if (s.lastResult && !s.lastResult.isPractice) expect(published.has(s.lastResult.qid)).toBe(true);
      }
      at(t);
      const first = await players[0].state();
      expect(first.phase).toBe("question");
      expect(first.question?.qid).toBe(q.id);
      // ア: 5 秒で正解。イ: 猶予中（31 秒）に不正解。ウ: 答えない
      at(t + 5000);
      const right = first.question!.choices.indexOf(q.choices[q.answerIndex]);
      expect(((await (await players[0].answer(q.id, right)).json()) as AnswerResponse).result).toBeNull();
      if (qi === 3) await evictRoom();
      at(t + TIME_LIMIT_MS + 1000);
      const second = await players[1].state();
      const wrong = (second.question!.choices.indexOf(q.choices[q.answerIndex]) + 1) % 4;
      expect(((await (await players[1].answer(q.id, wrong)).json()) as AnswerResponse).result).toBeNull();
      // 締切の 1 ms 前の再送にも、判定を返さない
      at(t + TIME_LIMIT_MS + GRACE_MS - 1);
      expect(((await (await players[0].answer(q.id, right)).json()) as AnswerResponse).result).toBeNull();
      at(t + TIME_LIMIT_MS + GRACE_MS);
      published.add(q.id);
      const feedback = await Promise.all(players.map((p) => p.state()));
      expect(feedback.map((s) => s.phase)).toEqual(["feedback", "feedback", "feedback"]);
      expect(feedback[0].lastResult).toMatchObject({ qid: q.id, correct: true });
      expect(feedback[1].lastResult).toMatchObject({ qid: q.id, correct: false, timedOut: false });
      expect(feedback[2].lastResult).toMatchObject({ qid: q.id, timedOut: true });
      t += TIME_LIMIT_MS + GRACE_MS + FEEDBACK_MS;
      if (qi === 4 || qi === 8) {
        at(t);
        const r = await players[1].state();
        expect(r.phase).toBe("ranking");
        expect(r.ranking?.checkpoint).toBe(qi + 1);
        expect(r.ranking?.summary.total).toBe(3);
        expect(r.ranking?.summary.top[0]).toMatchObject({ nickname: "ア", score: (qi + 1) * 10, totalTimeMs: (qi + 1) * 5000 });
        // 猶予中の回答は 30 秒で頭打ち。時間切れのウと同点・同時間で同順位
        expect(r.ranking?.summary.me).toMatchObject({ nickname: "イ", rank: 2, score: 0, totalTimeMs: (qi + 1) * TIME_LIMIT_MS });
        if (qi === 4) await evictRoom();
        t += RANKING_MS;
      }
    }
    at(t);
    expect((await Promise.all(players.map((p) => p.state()))).map((s) => s.phase)).toEqual(["waiting-reveal", "waiting-reveal", "waiting-reveal"]);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.finished).toBe(3);
    expect(stats.questions.every((x) => x.answered === 3 && x.correct === 1)).toBe(true);
    at(t + 60_000);
    await setStatus("revealed");
    const result = await players[2].state();
    expect(result.ranking?.summary.top.map((e) => [e.nickname, e.rank, e.score, e.totalTimeMs])).toEqual([
      ["ア", 1, 100, 50_000],
      ["イ", 2, 0, 300_000],
      ["ウ", 2, 0, 300_000],
    ]);
  });
});
