import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { clearPendingAnswer, pendingAnswer, rememberPendingAnswer } from "../../src/client/pending-answer";

beforeAll(async () => { await GlobalRegistrator.register({ url: "https://quiz.example/" }); });
afterEach(() => { window.sessionStorage.clear(); vi.useRealTimers(); });
afterAll(async () => { await GlobalRegistrator.unregister(); });

const question = { nickname: "たろう", step: 1, qid: "q1", choices: ["あ", "い", "う", "え"] };

test("記憶した答えは同じ参加者・同じ問題で期限内だけ復元する", () => {
  vi.useFakeTimers();
  rememberPendingAnswer(question, 2, 5_000);
  expect(pendingAnswer(question)).toBe(2);
  vi.advanceTimersByTime(9_000);
  expect(pendingAnswer(question)).toBeNull();
});

test.each([
  { ...question, nickname: "はなこ" },
  { ...question, qid: "q2" },
  { ...question, step: 2 },
  { ...question, choices: ["あ", "い", "う"] },
  // 並びは参加ごとに変わる。リセット後に同じ名前で参加し直した人へ、番号だけで復元しない
  { ...question, choices: ["え", "う", "い", "あ"] },
])("別の参加や問題へ古い答えを持ち越さない", (other) => {
  rememberPendingAnswer(question, 2, 5_000);
  expect(pendingAnswer(other)).toBeNull();
  expect(pendingAnswer(question)).toBeNull();
});

test("保存できない環境でも画面の操作は止めない", () => {
  const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  try {
    expect(() => rememberPendingAnswer(question, 1, 5_000)).not.toThrow();
    expect(() => clearPendingAnswer()).not.toThrow();
  } finally { storage.mockRestore(); }
});
