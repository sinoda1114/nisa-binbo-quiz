import type { ApiErrorCode, QuestionOutcome } from "../shared/types";

/** 会場 QR の URL フラグメント（#c=...）から参加コードを取り出す。フラグメントはサーバーへ送られない */
export function joinCodeFromHash(hash: string): string {
  if (!hash.startsWith("#")) return "";
  const raw = hash.slice(1);
  if (!raw.startsWith("c=")) return "";
  try {
    return decodeURIComponent(raw.slice(2));
  } catch {
    return raw.slice(2);
  }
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
  if (code === "name-taken" && rejoin) return "その名前はすでに完走しています。会場のスタッフにお声がけください";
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
  }
}
