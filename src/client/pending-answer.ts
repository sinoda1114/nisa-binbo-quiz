import { GRACE_MS, TIME_LIMIT_MS } from "../shared/timing";

const PENDING_ANSWER_KEY = "nisa-binbo-quiz.pending-answer";

/** 選択肢の並びは参加者ごとに違う。リセット後に同じ名前で参加し直した人へ古い番号を当てないよう、並びごと照合する */
type QuestionContext = { nickname: string | null; step: number; qid: string; choices: readonly string[] };
type PendingAnswer = QuestionContext & { choiceIndex: number; expiresAt: number };

export function clearPendingAnswer(): void {
  try { window.sessionStorage.removeItem(PENDING_ANSWER_KEY); } catch { /* 保存できない場合は画面内だけで選択を保持する */ }
}

/** 再読み込み後も、受付済みか分からない回答は同じ選択肢だけを送り直せるようにする。 */
export function pendingAnswer(context: QuestionContext): number | null {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(PENDING_ANSWER_KEY) ?? "null") as Partial<PendingAnswer> | null;
    if (!saved) return null;
    if (context.nickname && saved.nickname === context.nickname && saved.step === context.step && saved.qid === context.qid && JSON.stringify(saved.choices) === JSON.stringify(context.choices) &&
      Number.isInteger(saved.choiceIndex) && saved.choiceIndex! >= 0 && saved.choiceIndex! < context.choices.length &&
      typeof saved.expiresAt === "number" && saved.expiresAt > Date.now()) return saved.choiceIndex!;
    clearPendingAnswer();
  } catch { clearPendingAnswer(); }
  return null;
}

export function rememberPendingAnswer(context: QuestionContext, choiceIndex: number, remainingMs: number): void {
  if (!context.nickname) return;
  const lifetime = Math.min(TIME_LIMIT_MS, Math.max(0, remainingMs)) + GRACE_MS + 1_000;
  try {
    const value: PendingAnswer = { ...context, choiceIndex, expiresAt: Date.now() + lifetime };
    window.sessionStorage.setItem(PENDING_ANSWER_KEY, JSON.stringify(value));
  } catch { /* 保存できない場合は画面内だけで選択を保持する */ }
}
