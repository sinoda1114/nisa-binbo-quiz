import { describe, expect, test } from "vitest";
import { applyOrder, orderFromSeed, shuffleOrder } from "../../src/worker/shuffle";

const secret = "shuffle-secret-0123456789abcdef0123";

describe("shuffleOrder", () => {
  test("0..n-1 の並べ替えになっている", async () => {
    const order = await shuffleOrder(secret, "pid-1", "q1", 4);
    expect([...order].sort()).toEqual([0, 1, 2, 3]);
  });

  test("同じ参加者・同じ問題なら同じ並び（再開しても変わらない）", async () => {
    expect(await shuffleOrder(secret, "pid-1", "q1", 4)).toEqual(await shuffleOrder(secret, "pid-1", "q1", 4));
  });

  test("参加者が違えば並びが変わる（20 人中に複数の並びが出る）", async () => {
    const orders = await Promise.all(Array.from({ length: 20 }, (_, i) => shuffleOrder(secret, `pid-${i}`, "q1", 4)));
    expect(new Set(orders.map((o) => o.join(""))).size).toBeGreaterThan(5);
  });

  test("鍵が違えば並びが変わる（鍵を知らないと計算できない）", async () => {
    const pids = Array.from({ length: 20 }, (_, i) => `pid-${i}`);
    const a = await Promise.all(pids.map((p) => shuffleOrder(secret, p, "q1", 4)));
    const b = await Promise.all(pids.map((p) => shuffleOrder("another-secret-0123456789abcdef-0123", p, "q1", 4)));
    const same = a.filter((o, i) => o.join("") === b[i].join("")).length;
    expect(same).toBeLessThan(10);
  });

  test("正解の位置が偏らない（4000 人で各位置 20〜30%）", async () => {
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) {
      const order = await shuffleOrder(secret, crypto.randomUUID(), "q1", 4);
      counts[order.indexOf(0)]++;
    }
    for (const c of counts) {
      expect(c / 4000).toBeGreaterThan(0.2);
      expect(c / 4000).toBeLessThan(0.3);
    }
  });
});

test("pid に区切りの : が入っていたら例外にする", () => {
  expect(() => shuffleOrder(secret, "a:b", "q1", 4)).toThrow();
});

test("鍵が 32 文字未満なら例外にする", () => {
  expect(() => shuffleOrder("short", "pid-1", "q1", 4)).toThrow();
});

test("Web Crypto の HMAC-SHA256 から種を取る従来の計算と同じ並びになる（回帰）", async () => {
  const enc = new TextEncoder();
  for (const [pid, qid] of [
    ["pid-1", "q1"],
    ["550e8400-e29b-41d4-a716-446655440000", "q10"],
    ["another-participant", "practice"],
  ]) {
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new DataView(await crypto.subtle.sign("HMAC", key, enc.encode(`${pid}:${qid}`)));
    expect(shuffleOrder(secret, pid, qid, 4)).toEqual(orderFromSeed(mac.getUint32(0), 4));
  }
});

describe("orderFromSeed", () => {
  test("同じ種なら同じ並び", () => {
    expect(orderFromSeed(12345, 4)).toEqual(orderFromSeed(12345, 4));
  });
});

describe("applyOrder", () => {
  test("並び順に従って選択肢を並べ、元の配列は変えない", () => {
    const choices = ["A", "B", "C", "D"];
    expect(applyOrder(choices, [2, 0, 3, 1])).toEqual(["C", "A", "D", "B"]);
    expect(choices).toEqual(["A", "B", "C", "D"]);
  });
});
