import type { ApiErrorCode, QuestionOutcome, StateView } from "../shared/types";

/** 会場 QR の URL フラグメント（#c=...）から参加コードを取り出す。フラグメントはサーバーへ送られない */
export function joinCodeFromHash(hash: string): string {
  if (!hash.startsWith("#")) return "";
  for (const part of hash.slice(1).split("&")) {
    if (!part.startsWith("c=")) continue;
    const raw = part.slice(2);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return "";
}


export type StateSource = "poll" | "join" | "action";

/** 状態応答を画面に採用するか。定期取得はリセット後の状態も採用し、参加・出題・次への応答は古い巻き戻しを拒否する */
export function stateAcceptance(
  current: StateView | null,
  next: StateView,
  terminalReveal: boolean,
  source: StateSource,
): { accept: boolean; terminalReveal: boolean } {
  let accept = true;
  if (source !== "poll") {
    if (terminalReveal && next.eventStatus !== "revealed") {
      accept = false;
    } else if (current && next.eventStatus !== "revealed" && next.step < current.step) {
      accept = false;
    } else if (current?.phase === "feedback" && (next.phase === "question" || next.phase === "practice") && next.step === current.step) {
      accept = false;
    }
  }
  return { accept, terminalReveal: accept ? next.eventStatus === "revealed" : terminalReveal };
}


/** 同じ問題の締切見積もり。remainingMs は補正していないサーバーの値なので、通信遅延ぶんだけ本当の締切より後ろにずれる。小さい見積もりほど遅延が小さく、本当の締切を前倒ししない */
export function questionDeadlineAt(previousDeadlineAt: number, now: number, remainingMs: number, isNewQuestion: boolean): number {
  const estimate = now + remainingMs;
  return isNewQuestion ? estimate : Math.min(previousDeadlineAt, estimate);
}

/** 残りミリ秒を画面用に秒へ直す。29.1 秒は「あと 30 秒」と見せ、0 未満にはしない */
export function secondsLeft(ms: number): number {
  return Math.max(0, Math.ceil(ms / 1000));
}

const JOIN_MESSAGES: Partial<Record<ApiErrorCode, string>> = {
  "name-taken": "すでに使われています。他の名前を入力してください",
  "not-open": "現在は受付時間外です",
  "bad-code": "会場の QR コードから開き直してください",
  "not-found": "その名前の途中参加者は見つかりませんでした",
  full: "参加人数の上限に達しました",
  "already-joined": "この端末ではすでに参加しています",
  "invalid-name": "ニックネームは 1〜12 文字で入力してください",
};

export function joinErrorMessage(code: string, reason?: string, rejoin = false): string {
  if (code === "invalid-name" && reason === "invalid-char") return "使えない文字が含まれています。別の名前を入力してください";
  if (code === "name-taken" && rejoin) return "この名前では戻れません。会場のスタッフにお声がけください";
  return JOIN_MESSAGES[code as ApiErrorCode] ?? "参加できませんでした。通信を確かめて、もう一度お試しください";
}

export function outcomeLabel(outcome: QuestionOutcome): { mark: string; label: string } {
  switch (outcome) {
    case "correct":
      return { mark: "◯", label: "正解" };
    case "wrong":
      return { mark: "×", label: "不正解" };
    case "timeout":
      return { mark: "−", label: "時間切れ" };
    case "unanswered":
      return { mark: "−", label: "未回答" };
    default:
      return { mark: "?", label: "不明" };
  }
}
