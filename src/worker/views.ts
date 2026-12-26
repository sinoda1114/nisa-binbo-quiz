import { VISUAL_EXPLANATIONS } from "./visual-explanations";
import { BRIEF_EXPLANATIONS } from "./brief-explanations";
import type { AdminReview, Answer, FinishSummary, QuestionOutcome, RankingView, ResultView } from "../shared/types";
import { WEALTH_PYRAMID_SHARES, explanationFigureData } from "./explanation-figure-data";
import { type Question, PRACTICE, QUESTIONS } from "./questions";
import { rankAtCheckpoint, rankFinal, summarize, type RankInput } from "./ranking";
import { PRACTICE_INDEX } from "./room-store";
import { TIME_LIMIT_MS, scoreOf, totalTimeMs } from "./scoring";
import { type Step, TOTAL_QUESTIONS } from "./steps";

/** 段が問題なら、その q_index（練習は -1、本番は 0〜9）。問題でなければ null */
export function questionIndexOf(step: Step): number | null {
  if (step.kind === "practice") return PRACTICE_INDEX;
  if (step.kind === "question") return step.index;
  return null;
}

export function questionAt(qIndex: number): Question {
  return qIndex === PRACTICE_INDEX ? PRACTICE : QUESTIONS[qIndex];
}

/** 問題 ID から q_index を引く。知らない ID は null */
export function qIndexOfId(qid: string): number | null {
  if (qid === PRACTICE.id) return PRACTICE_INDEX;
  const i = QUESTIONS.findIndex((q) => q.id === qid);
  return i === -1 ? null : i;
}

export function resultView(qIndex: number, a: Answer): ResultView {
  const q = questionAt(qIndex);
  return {
    qid: q.id,
    isPractice: qIndex === PRACTICE_INDEX,
    correct: a.correct,
    timedOut: a.timedOut,
    chosenText: a.choiceIndex === null ? null : (q.choices[a.choiceIndex] ?? null),
    correctText: q.choices[q.answerIndex],
    explanation: q.explanation,
    briefExplanation: BRIEF_EXPLANATIONS[q.id],
    visualExplanation: VISUAL_EXPLANATIONS[q.id],
    figure: q.figure,
    figureShares: q.figure === "wealth-pyramid" ? [...WEALTH_PYRAMID_SHARES] : undefined,
    explanationFigure: q.explanationFigure,
    explanationFigureData: q.explanationFigure ? explanationFigureData(q.explanationFigure) : undefined,
  };
}

function outcomeOf(a: Answer | undefined): QuestionOutcome {
  if (!a) return "unanswered";
  if (a.timedOut) return "timeout";
  return a.correct ? "correct" : "wrong";
}

/** 得点と、本番の全問の結果（答えていない問題は unanswered） */
export function finishSummary(answers: readonly Answer[], visibleQuestions: number): FinishSummary {
  const byQid = new Map(answers.map((a) => [a.qid, a]));
  const unanswered = Math.max(QUESTIONS.length - answers.length, 0);
  return {
    score: scoreOf(answers),
    // 最終順位と同じ数え方にする。未回答の問題は 0 点・30 秒（仕様書 §3）
    totalTimeMs: totalTimeMs(answers) + unanswered * TIME_LIMIT_MS,
    answers: QUESTIONS.map((q, index) => {
      const answer = byQid.get(q.id);
      const base = { qid: q.id, outcome: outcomeOf(answer) };
      if (!answer && index >= visibleQuestions) return base;
      return {
        ...base,
        questionText: q.text,
        chosenText: answer?.choiceIndex == null ? null : (q.choices[answer.choiceIndex] ?? null),
        correctText: q.choices[q.answerIndex],
        explanation: q.explanation,
        visualExplanation: VISUAL_EXPLANATIONS[q.id],
        figure: q.figure,
        figureShares: q.figure === "wealth-pyramid" ? [...WEALTH_PYRAMID_SHARES] : undefined,
        explanationFigureData: q.explanationFigure ? explanationFigureData(q.explanationFigure) : undefined,
      };
    }),
  };
}

/** 管理画面の問題の振り返り。本番の全問を正解・解説つきで返す。運営者だけが見るのでシャッフル前の並びのまま */
export function adminReview(): AdminReview {
  return {
    questions: QUESTIONS.map((q) => ({
      qid: q.id,
      text: q.text,
      choices: [...q.choices],
      correctIndex: q.answerIndex,
      explanation: q.explanation,
      figure: q.figure,
      figureShares: q.figure === "wealth-pyramid" ? [...WEALTH_PYRAMID_SHARES] : undefined,
      explanationFigureData: q.explanationFigure ? explanationFigureData(q.explanationFigure) : undefined,
      visualExplanation: VISUAL_EXPLANATIONS[q.id],
    })),
  };
}

export type RankingKind = { kind: "checkpoint"; checkpoint: number } | { kind: "final" };

export function rankingView(kind: RankingKind, participants: readonly RankInput[], pid: string): RankingView {
  if (kind.kind === "checkpoint") {
    const summary = summarize(rankAtCheckpoint(participants, kind.checkpoint), pid);
    return { checkpoint: kind.checkpoint, final: false, summary };
  }
  // 最終順位は、本番を 1 問も答えていない人（名前を変えて参加し直す前の行など）を外す
  const ranked = rankFinal(
    participants.filter((p) => p.answers.length > 0),
    TOTAL_QUESTIONS,
  );
  // 最終順位は全員ぶんを出す（途中ランキングの上位 5 人とは違う）。表彰で全員の順位を見せるため
  return { checkpoint: null, final: true, summary: summarize(ranked, pid, ranked.length) };
}
