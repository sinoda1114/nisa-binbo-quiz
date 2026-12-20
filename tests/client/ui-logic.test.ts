import { describe, expect, it } from "vitest";
import type { StateView } from "../../src/shared/types";
import { breakAfterPeriod, joinCodeFromHash, joinErrorMessage, outcomeLabel, questionDeadlineAt, remainingAtArrival, secondsLeft, serverClockOffset, stateAcceptance } from "../../src/client/ui-logic";

describe("句点の後の改行", () => {
  it("文ごとに区切り、既存の改行や末尾に余分な改行を加えない", () => {
    expect(breakAfterPeriod("一文目です。二文目です。\n三文目です。")).toBe("一文目です。\n二文目です。\n三文目です。");
  });
});

describe("joinCodeFromHash", () => {
  it("QR のフラグメントから参加コードを取り出す", () => {
    expect(joinCodeFromHash("#c=abc123")).toBe("abc123");
    expect(joinCodeFromHash("#c=abc%20123")).toBe("abc 123");
    expect(joinCodeFromHash("#c=a+b")).toBe("a+b");
    expect(joinCodeFromHash("#c=abc123&v=2")).toBe("abc123");
    expect(joinCodeFromHash("#v=2&c=abc123")).toBe("abc123");
  });

  it("参加コードがなければ空文字を返す", () => {
    expect(joinCodeFromHash("")).toBe("");
    expect(joinCodeFromHash("#other=abc")).toBe("");
    expect(joinCodeFromHash("#x=1#c=abc")).toBe("");
  });
});

describe("secondsLeft", () => {
  it("残り時間を切り上げて秒で返す", () => {
    expect(secondsLeft(29_100)).toBe(30);
    expect(secondsLeft(1)).toBe(1);
    expect(secondsLeft(0)).toBe(0);
    expect(secondsLeft(-100)).toBe(0);
  });
});

describe("joinErrorMessage", () => {
  it("API のエラーを参加者向けの文言にする", () => {
    expect(joinErrorMessage("name-taken")).toBe("すでに使われています。他の名前を入力してください");
    expect(joinErrorMessage("not-open")).toBe("現在は受付時間外です");
    expect(joinErrorMessage("bad-code")).toBe("会場の QR コードから開き直してください");
    expect(joinErrorMessage("not-found")).toBe("その名前の途中参加者は見つかりませんでした");
  });
});

describe("outcomeLabel", () => {
  it("結果一覧の記号と文言を返す", () => {
    expect(outcomeLabel("correct")).toEqual({ mark: "◯", label: "正解" });
    expect(outcomeLabel("wrong")).toEqual({ mark: "×", label: "不正解" });
    expect(outcomeLabel("timeout")).toEqual({ mark: "−", label: "時間切れ" });
    expect(outcomeLabel("unanswered")).toEqual({ mark: "−", label: "未回答" });
    expect(outcomeLabel("future-kind" as never)).toEqual({ mark: "?", label: "不明" });
  });
});

function state(overrides: Partial<StateView>): StateView {
  return {
    phase: "question",
    eventStatus: "open",
    nickname: "たろう",
    step: 5,
    questionNumber: 3,
    totalQuestions: 10,
    question: null,
    nextChangeMs: null,
    lastResult: null,
    ranking: null,
    summary: null,
    ...overrides,
  };
}

describe("stateAcceptance", () => {
  it("定期取得はリセット後の巻き戻しを採用し、参加応答の古い巻き戻しは拒否する", () => {
    const current = state({ step: 5, nickname: "たろう" });
    const reset = state({ phase: "practice", step: 0, questionNumber: null });
    expect(stateAcceptance(current, reset, false, "poll")).toEqual({ accept: true, terminalReveal: false, progressed: true });
    expect(stateAcceptance(current, reset, false, "join").accept).toBe(false);
  });

  it("判定表示中に遅れた参加応答の練習問題で上書きしない", () => {
    const current = state({ phase: "feedback", step: 0, questionNumber: null });
    const joinedPractice = state({ phase: "practice", step: 0, questionNumber: null });
    expect(stateAcceptance(current, joinedPractice, false, "join").accept).toBe(false);
  });

  it("受付画面からの参加応答は採用する", () => {
    const current = state({ phase: "lobby", step: 0, nickname: null, questionNumber: null });
    const joinedPractice = state({ phase: "practice", step: 0, questionNumber: null });
    expect(stateAcceptance(current, joinedPractice, false, "join").accept).toBe(true);
  });

  it("出題・次への操作応答では、古い段への巻き戻しを拒否する", () => {
    const current = state({ step: 5 });
    const old = state({ step: 2 });
    expect(stateAcceptance(current, old, false, "action").accept).toBe(false);
  });

  it("結果発表後に届いた発表前の操作応答を拒否し、定期取得のリセットは採用する", () => {
    const current = state({ phase: "result", eventStatus: "revealed", step: 20 });
    const beforeReveal = state({ eventStatus: "closed", step: 5 });
    expect(stateAcceptance(current, beforeReveal, true, "action").accept).toBe(false);
    expect(stateAcceptance(current, state({ phase: "lobby", eventStatus: "waiting", nickname: null, step: 0 }), true, "poll")).toEqual({ accept: true, terminalReveal: false, progressed: true });
  });

  it("判定から同じ段の出題へ戻る操作応答を拒否する", () => {
    const current = state({ phase: "feedback", step: 4 });
    const old = state({ phase: "question", step: 4 });
    expect(stateAcceptance(current, old, false, "action").accept).toBe(false);
  });

  it("残り時間だけの更新では進行とみなさず、段や発表状態の変化では進行とみなす", () => {
    const current = state({ step: 4, question: { qid: "q1", text: "", choices: [], remainingMs: 10_000 } });
    const timerOnly = state({ step: 4, question: { qid: "q1", text: "", choices: [], remainingMs: 9_000 } });
    expect(stateAcceptance(current, timerOnly, false, "poll").progressed).toBe(false);
    expect(stateAcceptance(current, state({ step: 5 }), false, "poll").progressed).toBe(true);
    expect(stateAcceptance(current, state({ step: 4, eventStatus: "revealed" }), false, "poll").progressed).toBe(true);
  });
});

describe("questionDeadlineAt", () => {
  it("新しい問題では今の見積もりを使い、同じ問題では締切を後ろへ動かさない", () => {
    expect(questionDeadlineAt(0, 1_000, 30_000, true)).toBe(31_000);
    expect(questionDeadlineAt(31_000, 2_000, 29_500, false)).toBe(31_000);
    expect(questionDeadlineAt(31_000, 2_000, 28_000, false)).toBe(30_000);
  });
});

describe("server clock compensation", () => {
  it("遅れの少ない観測を残し、届いた時点の残り時間を計算する", () => {
    expect(serverClockOffset(null, 10_000, 9_000)).toBe(1_000);
    expect(serverClockOffset(1_000, 10_000, 9_200)).toBe(1_000);
    expect(serverClockOffset(1_000, 10_000, 8_800)).toBe(1_200);
    expect(remainingAtArrival(10_000, 30_000, 9_000, 1_000)).toBe(30_000);
    expect(remainingAtArrival(10_000, 30_000, 9_500, 1_000)).toBe(29_500);
    expect(remainingAtArrival(10_000, 1_000, 10_500, 1_000)).toBe(0);
  });
});

describe("explanationLines", () => {
  it("句点ごとに行へ分ける", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("一つ目の文です。二つ目の文です。");
    expect(lines).toHaveLength(2);
    expect(lines[0].map((s) => s.text).join("")).toBe("一つ目の文です。");
    expect(lines[1].map((s) => s.text).join("")).toBe("二つ目の文です。");
  });

  it("改行でも行を分ける（句点のない見出し行が次の文に付かない）", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("一つ目の文です。\n【見出し】\n二つ目の文です。");
    expect(lines).toHaveLength(3);
    expect(lines[0].map((s) => s.text).join("")).toBe("一つ目の文です。");
    expect(lines[1].map((s) => s.text).join("")).toBe("【見出し】");
    expect(lines[2].map((s) => s.text).join("")).toBe("二つ目の文です。");
  });

  it("空行は行を作らない", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("前の文です。\n\n後ろの文です。");
    expect(lines).toHaveLength(2);
    expect(lines[1].map((s) => s.text).join("")).toBe("後ろの文です。");
  });

  it("** で囲まれた部分を太字として返す", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("合計は**年 360 万円**です。");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual([
      { text: "合計は", bold: false },
      { text: "年 360 万円", bold: true },
      { text: "です。", bold: false },
    ]);
  });

  it("1 行の中に太字が複数あっても分ける", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("**120 万円**と**240 万円**です。");
    expect(lines[0]).toEqual([
      { text: "120 万円", bold: true },
      { text: "と", bold: false },
      { text: "240 万円", bold: true },
      { text: "です。", bold: false },
    ]);
  });

  it("閉じられていない ** は記号ごと平文として残す", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("これは**壊れた印です。");
    expect(lines[0]).toEqual([{ text: "これは**壊れた印です。", bold: false }]);
  });

  it("句点がなければ 1 行になる", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("句点のない文");
    expect(lines).toHaveLength(1);
    expect(lines[0].map((s) => s.text).join("")).toBe("句点のない文");
  });

  it("括弧の中の句点では行を分けない", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("本文です（補足です。さらに補足）。次の文です。");
    expect(lines).toHaveLength(2);
    expect(lines[0].map((s) => s.text).join("")).toBe("本文です（補足です。さらに補足）。");
    expect(lines[1].map((s) => s.text).join("")).toBe("次の文です。");
  });

  it("かぎ括弧の中の句点でも行を分けない", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("「言った。と伝えられる」という書き方です。");
    expect(lines).toHaveLength(1);
  });

  it("閉じない括弧のあとに改行があると、後続の行では句点で分かれる", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("閉じない括弧（のある行\n次の文です。さらに次です。");
    expect(lines).toHaveLength(3);
    expect(lines[0].map((s) => s.text).join("")).toBe("閉じない括弧（のある行");
    expect(lines[1].map((s) => s.text).join("")).toBe("次の文です。");
    expect(lines[2].map((s) => s.text).join("")).toBe("さらに次です。");
  });

  it("太字が文をまたいでも記号は残らず行に分かれる", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("**重要です。**補足です。");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual([{ text: "重要です。", bold: true }]);
    expect(lines[1]).toEqual([{ text: "補足です。", bold: false }]);
  });

  it("中身のない **** は記号ごと平文にし、後ろの太字は残る", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    const lines = explanationLines("a****b**c**です。");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual([
      { text: "a****b", bold: false },
      { text: "c", bold: true },
      { text: "です。", bold: false },
    ]);
  });

  it("空行を作らない", async () => {
    const { explanationLines } = await import("../../src/client/ui-logic");
    expect(explanationLines("")).toEqual([]);
    expect(explanationLines("。")).toHaveLength(1);
  });
});
