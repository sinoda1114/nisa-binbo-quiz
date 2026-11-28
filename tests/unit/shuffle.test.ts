import { describe, expect, test } from "vitest";
import { applyOrder, shuffleOrder } from "../../src/worker/shuffle";

describe("shuffleOrder", () => {
  test("0..n-1 の並べ替えになっている", () => {
    const order = shuffleOrder("pid-1:q1", 4);
    expect([...order].sort()).toEqual([0, 1, 2, 3]);
  });

  test("同じシードなら同じ並び（再開しても変わらない）", () => {
    expect(shuffleOrder("pid-1:q1", 4)).toEqual(shuffleOrder("pid-1:q1", 4));
  });

  test("参加者が違えば並びが変わる（20 人中に複数の並びが出る）", () => {
    const patterns = new Set(Array.from({ length: 20 }, (_, i) => shuffleOrder(`pid-${i}:q1`, 4).join("")));
    expect(patterns.size).toBeGreaterThan(5);
  });

  test("正解の位置が偏らない（4000 人で各位置 20〜30%）", () => {
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) {
      const order = shuffleOrder(`${crypto.randomUUID()}:q1`, 4);
      counts[order.indexOf(0)]++;
    }
    for (const c of counts) {
      expect(c / 4000).toBeGreaterThan(0.2);
      expect(c / 4000).toBeLessThan(0.3);
    }
  });
});

describe("applyOrder", () => {
  test("並び順に従って選択肢を並べ、元の配列は変えない", () => {
    const choices = ["A", "B", "C", "D"];
    expect(applyOrder(choices, [2, 0, 3, 1])).toEqual(["C", "A", "D", "B"]);
    expect(choices).toEqual(["A", "B", "C", "D"]);
  });
});
