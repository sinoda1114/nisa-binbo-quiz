/** 参加者が進む 1 段。練習・本番の 1 問・途中ランキング・完走のどれか。 */
export type Step =
  | { kind: "practice" }
  | { kind: "question"; index: number }
  | { kind: "ranking"; checkpoint: number }
  | { kind: "done" };

import { QUESTIONS } from "./questions";

/** 本番の問題数。問題データの件数に合わせる（固定値にすると、問題を増減したときに出題とずれる） */
export const TOTAL_QUESTIONS = QUESTIONS.length;
/** 途中ランキングを見せる問題番号（5 問目と、最後の 1 問の前の 9 問目。F-06, F-07） */
export const CHECKPOINTS: readonly number[] = [5, 9];

export function buildSteps(total: number, checkpoints: readonly number[]): Step[] {
  const steps: Step[] = [{ kind: "practice" }];
  for (let i = 0; i < total; i++) {
    steps.push({ kind: "question", index: i });
    if (checkpoints.includes(i + 1)) steps.push({ kind: "ranking", checkpoint: i + 1 });
  }
  steps.push({ kind: "done" });
  return steps;
}

/** 参加者の現在地（`cursor`）が指す段の並び。保存するのは段の番号なので、並びを変えるときは保存済みのデータとの対応に注意する */
export const STEPS: readonly Step[] = buildSteps(TOTAL_QUESTIONS, CHECKPOINTS);
export const DONE_STEP = STEPS.length - 1;

export function stepAt(cursor: number): Step {
  return STEPS[cursor] ?? { kind: "done" };
}
