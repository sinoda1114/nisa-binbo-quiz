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
): { accept: boolean; terminalReveal: boolean; progressed: boolean } {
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
  const progressed = accept && (!current ||
    current.phase !== next.phase ||
    current.eventStatus !== next.eventStatus ||
    current.nickname !== next.nickname ||
    current.step !== next.step ||
    (current.question?.qid ?? null) !== (next.question?.qid ?? null) ||
    (current.lastResult?.qid ?? null) !== (next.lastResult?.qid ?? null));
  return { accept, terminalReveal: accept ? next.eventStatus === "revealed" : terminalReveal, progressed };
}

/** サーバー時刻と端末時刻の差。遅れの少ない応答ほど値が大きいので、大きい方を残す */
export function serverClockOffset(currentOffset: number | null, serverNow: number, clientNow: number): number {
  const observed = serverNow - clientNow;
  return currentOffset === null ? observed : Math.max(currentOffset, observed);
}

/** サーバーが remainingMs を作った時刻から、端末へ届いた時点までの残り時間を推定する */
export function remainingAtArrival(serverNow: number, remainingMs: number, clientNow: number, clockOffset: number): number {
  return Math.max(0, serverNow + remainingMs - (clientNow + clockOffset));
}

/** 同じ問題の締切見積もり。remainingMs はサーバー時計で補正した値なので、誤差があっても本当の締切より前には出ない。小さい見積もりほど遅延が小さい */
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

export type ExplanationSegment = { text: string; bold: boolean };

/** 解説文を句点（。）ごとの行へ分け、**で囲まれた部分を太字の区切りとして返す。閉じられていない ** は記号ごと平文に残す */
export function explanationLines(explanation: string): ExplanationSegment[][] {
  if (explanation === "") return [];
  const lines: ExplanationSegment[][] = [];
  // 句点の直後で分ける。ただし（）や「」の中の句点では分けない。行またぎの ** は使わない前提で、行ごとに太字を分ける
  const rawLines: string[] = [];
  {
    let depth = 0;
    let start = 0;
    for (let i = 0; i < explanation.length; i += 1) {
      const ch = explanation[i];
      if (ch === "（" || ch === "「") depth += 1;
      else if (ch === "）" || ch === "」") depth = Math.max(0, depth - 1);
      else if (ch === "。" && depth === 0) {
        rawLines.push(explanation.slice(start, i + 1));
        start = i + 1;
      }
    }
    if (start < explanation.length) rawLines.push(explanation.slice(start));
  }
  for (const rawLine of rawLines) {
    const segments: ExplanationSegment[] = [];
    let rest = rawLine;
    while (rest !== "") {
      const open = rest.indexOf("**");
      if (open === -1) {
        segments.push({ text: rest, bold: false });
        break;
      }
      const close = rest.indexOf("**", open + 2);
      if (close === -1 || close === open + 2) {
        // 閉じられていない、または中身のない印は記号ごと平文にする
        segments.push({ text: rest, bold: false });
        break;
      }
      if (open > 0) segments.push({ text: rest.slice(0, open), bold: false });
      segments.push({ text: rest.slice(open + 2, close), bold: true });
      rest = rest.slice(close + 2);
    }
    lines.push(segments);
  }
  return lines;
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
