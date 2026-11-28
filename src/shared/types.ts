/** 1 問ぶんの回答記録。時間切れは choiceIndex: null、elapsedMs: 30000。 */
export interface Answer {
  qid: string;
  /** 元の（シャッフル前の）選択肢の番号 */
  choiceIndex: number | null;
  correct: boolean;
  elapsedMs: number;
  timedOut: boolean;
}

export interface RankedEntry {
  pid: string;
  nickname: string;
  rank: number;
  score: number;
  totalTimeMs: number;
}

export interface RankingSummary {
  top: RankedEntry[];
  me: RankedEntry | null;
  total: number;
}

export type EventStatus = "waiting" | "open" | "closed" | "revealed";
