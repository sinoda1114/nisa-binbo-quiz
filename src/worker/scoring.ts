import type { Answer } from "../shared/types";

export const POINTS_PER_CORRECT = 10;
export const TIME_LIMIT_MS = 30_000;
/** 通信の遅れに備えた締切の猶予（N-08） */
export const GRACE_MS = 3_000;

export interface JudgeInput {
  qid: string;
  deliveredAt: number;
  receivedAt: number;
  /** 元の（シャッフル前の）選択肢の番号 */
  choiceIndex: number;
  answerIndex: number;
}

export function isExpired(deliveredAt: number, now: number): boolean {
  return now >= deliveredAt + TIME_LIMIT_MS + GRACE_MS;
}

export function timeoutAnswer(qid: string): Answer {
  return { qid, choiceIndex: null, correct: false, elapsedMs: TIME_LIMIT_MS, timedOut: true };
}

export function judgeAnswer(input: JudgeInput): Answer {
  const { qid, deliveredAt, receivedAt, choiceIndex, answerIndex } = input;
  if (isExpired(deliveredAt, receivedAt)) return timeoutAnswer(qid);
  const elapsedMs = Math.min(Math.max(receivedAt - deliveredAt, 0), TIME_LIMIT_MS);
  return { qid, choiceIndex, correct: choiceIndex === answerIndex, elapsedMs, timedOut: false };
}

export function scoreOf(answers: readonly Answer[]): number {
  return answers.filter((a) => a.correct).length * POINTS_PER_CORRECT;
}

export function totalTimeMs(answers: readonly Answer[]): number {
  return answers.reduce((sum, a) => sum + Math.min(a.elapsedMs, TIME_LIMIT_MS), 0);
}
