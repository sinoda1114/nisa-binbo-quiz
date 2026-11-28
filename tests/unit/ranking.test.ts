import { describe, expect, test } from "vitest";
import { rankAtCheckpoint, rankFinal, rankProvisional, summarize, type RankInput } from "../../src/worker/ranking";
import type { Answer } from "../../src/shared/types";

const ok = (ms: number): Answer => ({ qid: "x", choiceIndex: 0, correct: true, elapsedMs: ms, timedOut: false });
const ng = (ms: number): Answer => ({ qid: "x", choiceIndex: 1, correct: false, elapsedMs: ms, timedOut: false });
const p = (pid: string, answers: Answer[]): RankInput => ({ pid, nickname: pid.toUpperCase(), answers });

describe("rankAtCheckpoint", () => {
  test("先頭 k 問を終えた人だけを、先頭 k 問の得点と時間で並べる", () => {
    const list = [
      p("a", [ok(1000), ok(1000), ng(1000), ok(1000), ok(1000), ok(1000)]), // 先頭5問: 40点 5秒
      p("b", [ok(500), ok(500), ok(500), ok(500), ok(500)]), // 50点 2.5秒
      p("c", [ok(100), ok(100), ok(100), ok(100)]), // 4問だけ: 対象外
      p("d", [ok(2000), ok(2000), ng(2000), ok(2000), ok(2000)]), // 40点 10秒
    ];
    const r = rankAtCheckpoint(list, 5);
    expect(r.map((e) => [e.pid, e.rank, e.score, e.totalTimeMs])).toEqual([
      ["b", 1, 50, 2500],
      ["a", 2, 40, 5000],
      ["d", 3, 40, 10000],
    ]);
  });

  test("得点も時間も同じなら同順位で、次の順位は飛ぶ", () => {
    const list = [p("a", [ok(1000)]), p("b", [ok(1000)]), p("c", [ng(1000)])];
    expect(rankAtCheckpoint(list, 1).map((e) => e.rank)).toEqual([1, 1, 3]);
  });
});

describe("rankProvisional", () => {
  test("完走した人だけが対象", () => {
    const full = Array.from({ length: 10 }, () => ok(1000));
    const list = [p("a", full), p("b", full.slice(0, 9))];
    expect(rankProvisional(list, 10).map((e) => e.pid)).toEqual(["a"]);
  });
});

describe("rankFinal", () => {
  test("未完走の人も含め、未回答は 0 点・30 秒として数える", () => {
    const list = [
      p("a", [ok(1000), ok(1000)]), // 2問で終わり: 20点, 2秒 + 8問×30秒
      p("b", Array.from({ length: 10 }, () => ng(1000))), // 0点
      p("c", [ok(29_000), ok(29_000), ng(1000)]), // 20点, 59秒 + 7×30秒
    ];
    const r = rankFinal(list, 10);
    expect(r.map((e) => [e.pid, e.rank, e.score, e.totalTimeMs])).toEqual([
      ["a", 1, 20, 2_000 + 8 * 30_000],
      ["c", 2, 20, 59_000 + 7 * 30_000],
      ["b", 3, 0, 10_000],
    ]);
  });
});

describe("summarize", () => {
  const list = Array.from({ length: 8 }, (_, i) => p(`p${i}`, [ok(1000 + i * 100)]));
  const ranked = rankAtCheckpoint(list, 1);

  test("上位 5 人と自分の順位を返す", () => {
    const s = summarize(ranked, "p7", 5);
    expect(s.top.map((e) => e.nickname)).toEqual(["P0", "P1", "P2", "P3", "P4"]);
    expect(s.me).toMatchObject({ nickname: "P7", rank: 8, isMe: true });
    expect(s.total).toBe(8);
  });

  test("応答に他の参加者の pid を含めない", () => {
    const s = summarize(ranked, "p0", 5);
    expect(JSON.stringify(s)).not.toMatch(/"pid"/);
    expect(s.top.map((e) => e.isMe)).toEqual([true, false, false, false, false]);
  });

  test("対象外の人は me が null", () => {
    expect(summarize(ranked, "nobody", 5).me).toBeNull();
  });

  test("上位 5 位が同点で 6 人以上いても、表示は 5 人まで", () => {
    const tie = rankAtCheckpoint(Array.from({ length: 7 }, (_, i) => p(`t${i}`, [ok(1000)])), 1);
    expect(summarize(tie, "t0", 5).top).toHaveLength(5);
  });
});
