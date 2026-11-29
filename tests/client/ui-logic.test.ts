import { describe, expect, it } from "vitest";
import type { StateView } from "../../src/shared/types";
import { joinCodeFromHash, joinErrorMessage, outcomeLabel, secondsLeft, stateAcceptance } from "../../src/client/ui-logic";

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
    lastResult: null,
    ranking: null,
    summary: null,
    ...overrides,
  };
}

describe("stateAcceptance", () => {
  it("定期取得と参加応答は、リセット後の巻き戻しでも採用する", () => {
    const current = state({ step: 5, nickname: "たろう" });
    const reset = state({ phase: "practice", step: 0, questionNumber: null });
    expect(stateAcceptance(current, reset, false, "poll")).toEqual({ accept: true, terminalReveal: false });
    expect(stateAcceptance(current, reset, false, "join").accept).toBe(true);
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
    expect(stateAcceptance(current, state({ phase: "lobby", eventStatus: "waiting", nickname: null, step: 0 }), true, "poll")).toEqual({ accept: true, terminalReveal: false });
  });

  it("判定から同じ段の出題へ戻る操作応答を拒否する", () => {
    const current = state({ phase: "feedback", step: 4 });
    const old = state({ phase: "question", step: 4 });
    expect(stateAcceptance(current, old, false, "action").accept).toBe(false);
  });
});
