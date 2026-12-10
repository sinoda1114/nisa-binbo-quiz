import type { ExplanationFigureData, ExplanationFigureId } from "../shared/types";
import { TSUMITATE_DIP_INDEX, TSUMITATE_MONTHLY_MANEN, TSUMITATE_NEUTRAL_VALUES_MANEN, TSUMITATE_VALUES_MANEN } from "./tsumitate-sim-data";

/** 富のピラミッドの各層の世帯割合（%）。上（超富裕層）から順。
 *  野村総合研究所の 2023 年の推計の世帯数から計算した（NRI 自身は割合を公表していない）。
 *  正解に触れるので、判定の応答でだけ参加者へ返す */
export const WEALTH_PYRAMID_SHARES: readonly number[] = [0.21, 2.76, 7.25, 10.35, 79.43];

/** 判定画面の図の数値データ。正解に触れるのでクライアントのバンドルには置かず、判定の応答でだけ返す。
 *  キーが ExplanationFigureId のすべてを網羅する（型で強制される） */
const FIGURE_DATA: { [K in ExplanationFigureId]: Extract<ExplanationFigureData, { id: K }> } = {
  // つみたて投資枠は年 120 万円、成長投資枠は年 240 万円。非課税で持てる上限は 1,800 万円
  "nisa-quota": { id: "nisa-quota", tsumitateManen: 120, growthManen: 240, totalManen: 360, limitManen: 1800 },
  // 一般 NISA 5 年・つみたて NISA 20 年・2024 年からの新しい NISA は無期限（null）
  "nisa-period": {
    id: "nisa-period",
    rows: [
      { label: "一般 NISA（〜2023年に投資）", years: 5 },
      { label: "つみたて NISA（2018年創設）", years: 20 },
      { label: "新しい NISA（2024年〜）", years: null },
    ],
  },
  "tsumitate-sim": {
    id: "tsumitate-sim",
    valuesManen: [...TSUMITATE_VALUES_MANEN],
    neutralValuesManen: [...TSUMITATE_NEUTRAL_VALUES_MANEN],
    monthlyManen: TSUMITATE_MONTHLY_MANEN,
    dipIndex: TSUMITATE_DIP_INDEX,
  },
  // バフェットの株主への手紙（2017 年）より。手数料は相手側の運用にかかっていた年あたりの固定分
  "buffett-bet": { id: "buffett-bet", indexReturnPct: 125.8, indexAnnualPct: 8.5, hedgeReturnPct: 87.7, hedgeAnnualPct: 6.5, hedgeFeePct: 2.5 },
  "rule-of-72": {
    id: "rule-of-72",
    formula: "72 ÷ 年率（%）＝ 2倍になる年数の目安",
    rows: [
      { ratePct: 1, years: 72 },
      { ratePct: 2, years: 36 },
      { ratePct: 12, years: 6 },
    ],
  },
  // 所得税 15% + 復興特別所得税 0.315% + 住民税 5%
  "tax-breakdown": { id: "tax-breakdown", incomePct: 15, reconstructionPct: 0.315, localPct: 5, totalPct: 20.315 },
};

/** 図の識別子に対応する数値データ。questions.json の検証でも使う */
export function explanationFigureData(id: ExplanationFigureId): ExplanationFigureData {
  // 共有の定数を参照で返すと、利用側が書き換えたとき全参加者に影響する。応答ごとに複製する
  return structuredClone(FIGURE_DATA[id]);
}

/** 文字列が図の識別子として知られたものか（questions.json の入力検証に使う） */
export function isExplanationFigureId(value: string): value is ExplanationFigureId {
  return Object.hasOwn(FIGURE_DATA, value);
}
