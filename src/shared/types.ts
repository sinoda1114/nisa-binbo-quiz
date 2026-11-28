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

/** 参加者に返す順位の 1 行。他の参加者の pid は含めない。 */
export interface PublicRankEntry {
  rank: number;
  nickname: string;
  score: number;
  totalTimeMs: number;
  isMe: boolean;
}

export interface RankingSummary {
  top: PublicRankEntry[];
  me: PublicRankEntry | null;
  total: number;
}

export type EventStatus = "waiting" | "open" | "closed" | "revealed";
