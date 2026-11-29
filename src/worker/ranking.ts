import type { Answer, PublicRankEntry, RankedEntry, RankingSummary } from "../shared/types";
import { TIME_LIMIT_MS, scoreOf, totalTimeMs } from "./scoring";

export interface RankInput {
  pid: string;
  nickname: string;
  answers: readonly Answer[];
}

interface Scored {
  pid: string;
  nickname: string;
  score: number;
  totalTimeMs: number;
}

/** 得点の高い順、同点は時間の短い順。得点も時間も同じなら同順位（1, 1, 3）。 */
function assignRanks(scored: readonly Scored[]): RankedEntry[] {
  const sorted = [...scored].sort((a, b) => b.score - a.score || a.totalTimeMs - b.totalTimeMs);
  // 並べ替えた後に 1 回だけ走査する。直前と同じ成績なら直前の順位を引き継ぐ
  let prev: RankedEntry | undefined;
  return sorted.map((e, i) => {
    const same = prev !== undefined && prev.score === e.score && prev.totalTimeMs === e.totalTimeMs;
    prev = { ...e, rank: same && prev ? prev.rank : i + 1 };
    return prev;
  });
}

function scoreFirst(p: RankInput, k: number): Scored {
  const head = p.answers.slice(0, k);
  return { pid: p.pid, nickname: p.nickname, score: scoreOf(head), totalTimeMs: totalTimeMs(head) };
}

/** 途中ランキング: 先頭 k 問を終えた人を、先頭 k 問の成績で並べる。 */
export function rankAtCheckpoint(participants: readonly RankInput[], k: number): RankedEntry[] {
  return assignRanks(participants.filter((p) => p.answers.length >= k).map((p) => scoreFirst(p, k)));
}

/** 完走後の暫定順位: 完走した人どうしで並べる。 */
export function rankProvisional(participants: readonly RankInput[], totalQuestions: number): RankedEntry[] {
  return rankAtCheckpoint(participants, totalQuestions);
}

/** 結果発表後の最終順位: 全員が対象。未回答は 0 点・30 秒として数える。 */
export function rankFinal(participants: readonly RankInput[], totalQuestions: number): RankedEntry[] {
  return assignRanks(
    participants.map((p) => {
      const s = scoreFirst(p, totalQuestions);
      const unanswered = Math.max(totalQuestions - Math.min(p.answers.length, totalQuestions), 0);
      return { ...s, totalTimeMs: s.totalTimeMs + unanswered * TIME_LIMIT_MS };
    }),
  );
}

function toPublic(e: RankedEntry, pid: string): PublicRankEntry {
  return { rank: e.rank, nickname: e.nickname, score: e.score, totalTimeMs: e.totalTimeMs, isMe: e.pid === pid };
}

/** 上位 topN 人と自分の順位。参加者に返す形なので pid を外す。 */
export function summarize(ranked: readonly RankedEntry[], pid: string, topN = 5): RankingSummary {
  const me = ranked.find((e) => e.pid === pid);
  return {
    top: ranked.slice(0, topN).map((e) => toPublic(e, pid)),
    me: me ? toPublic(me, pid) : null,
    total: ranked.length,
  };
}
