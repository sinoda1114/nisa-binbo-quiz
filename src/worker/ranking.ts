import type { Answer, RankedEntry, RankingSummary } from "../shared/types";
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
  return sorted.map((e, i) => {
    const firstSame = sorted.findIndex((o) => o.score === e.score && o.totalTimeMs === e.totalTimeMs);
    return { ...e, rank: (firstSame === -1 ? i : firstSame) + 1 };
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

export function summarize(ranked: readonly RankedEntry[], pid: string, topN = 5): RankingSummary {
  return {
    top: ranked.slice(0, topN),
    me: ranked.find((e) => e.pid === pid) ?? null,
    total: ranked.length,
  };
}
