import { For } from "solid-js";
import type { ExplanationFigureId } from "../shared/types";
import { TSUMITATE_DIP_INDEX, TSUMITATE_MONTHLY_MANEN, TSUMITATE_NEUTRAL_VALUES_MANEN, TSUMITATE_VALUES_MANEN } from "./tsumitate-sim-data";

// 判定画面で解説に添える図。すべて手作りの SVG で、外部の図版は使わない（転載を避ける）。
// 出題画面には出さない。答えに触れる数値を含むため、判定が出るまで参加者には見せない設計。

const INK = "#1c140e";
const MUTED = "#4c433a";
const LINE = "#d9d0c2";
const NAVY = "#123252";
const NAVY_MID = "#274a75";
const NAVY_LIGHT = "#4a6d94";
const NAVY_PALE = "#8ea6bf";
const VERMILLION = "#8e2418";
const GOLD = "#6b3e09";

/** 練習問題: 1 年の投資枠の内訳と非課税の上限 */
function NisaQuotaFigure() {
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 108" role="img" aria-label="1 年に投資できる枠は、つみたて投資枠 120 万円と成長投資枠 240 万円の合計 360 万円。非課税で持てる上限は 1,800 万円">
        <text x="8" y="16" class="ef-label">1 年に投資できる枠（合計 360 万円）</text>
        <rect x="8" y="22" width="80" height="18" fill={NAVY_MID} />
        <rect x="88" y="22" width="160" height="18" fill={NAVY_LIGHT} />
        <text x="48" y="35" class="ef-inbar" text-anchor="middle">つみたて 120万</text>
        <text x="168" y="35" class="ef-inbar" text-anchor="middle">成長投資枠 240万</text>
        <text x="254" y="36" class="ef-value">360万円</text>
        <text x="8" y="66" class="ef-label">非課税で持てる上限（買ったときの値段）</text>
        <rect x="8" y="72" width="288" height="12" rx="2" fill={VERMILLION} />
        <text x="152" y="82" class="ef-inbar-small" text-anchor="middle">1,800 万円（売った分の枠は翌年以降に使い直せる）</text>
      </svg>
    </figure>
  );
}

/** 第 1 問: 制度ごとの非課税期間の比較 */
function NisaPeriodFigure() {
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 118" role="img" aria-label="非課税期間の比較。一般 NISA は 5 年、つみたて NISA は 20 年、2024 年からの新しい NISA は無期限">
        <text x="8" y="20" class="ef-label">一般 NISA（〜2023年に投資）</text>
        <rect x="8" y="26" width="50" height="14" rx="2" fill={NAVY_PALE} />
        <text x="64" y="37" class="ef-value">5 年</text>
        <text x="8" y="58" class="ef-label">つみたて NISA（2018年創設）</text>
        <rect x="8" y="64" width="200" height="14" rx="2" fill={NAVY_MID} />
        <text x="214" y="75" class="ef-value">20 年</text>
        <text x="8" y="96" class="ef-label">新しい NISA（2024年〜）</text>
        <rect x="8" y="102" width="262" height="14" rx="2" fill={VERMILLION} />
        <polygon points="270,102 288,109 270,116" fill={VERMILLION} />
        <text x="150" y="113" class="ef-inbar" text-anchor="middle">無期限</text>
      </svg>
    </figure>
  );
}

// 積立シミュレーションのグラフの座標系。viewBox は 320 × 178
const CHART_X0 = 10;
const CHART_X1 = 284;
const CHART_Y_BOTTOM = 150;
const CHART_Y_TOP = 12;
const CHART_VMAX = 920; // 万円。終点 888.8 万円が収まる上限

function chartX(index: number, count: number): number {
  return CHART_X0 + (index * (CHART_X1 - CHART_X0)) / (count - 1);
}
function chartY(valueManen: number): number {
  return CHART_Y_BOTTOM - (valueManen / CHART_VMAX) * (CHART_Y_BOTTOM - CHART_Y_TOP);
}
function polyline(values: readonly number[]): string {
  return values.map((v, i) => `${chartX(i, values.length).toFixed(1)},${chartY(v).toFixed(1)}`).join(" ");
}

/** 第 4 問: 毎月 3 万円の積立の評価額の移り変わり。データは tsumitate-sim-data.ts（生成物） */
function TsumitateSimFigure() {
  const count = TSUMITATE_VALUES_MANEN.length;
  // 元本は毎月 3 万円の累積で、index i の時点で 3 × (i + 1) 万円
  const principal = TSUMITATE_VALUES_MANEN.map((_, i) => TSUMITATE_MONTHLY_MANEN * (i + 1));
  const dipX = chartX(TSUMITATE_DIP_INDEX, count);
  const dipY = chartY(TSUMITATE_VALUES_MANEN[TSUMITATE_DIP_INDEX]);
  // ラベルの数値は解説の文言に合わせてある。データを再生成したときは解説とずれないか確認する
  // 線の名前は凡例で示す（終点のラベルは線同士が交差して読めなくなるため）
  const legendY = 186;
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 196" role="img" aria-label="2016 年 12 月から毎月 3 万円を積み立てた試算の折れ線グラフ。元本 360 万円に対し、2026 年 11 月の評価額は約 889 万円。円相場が動かなかった場合は約 670 万円。2020 年 3 月には一時、元本の約 9 割まで下がった">
        <line x1={CHART_X0} y1={CHART_Y_BOTTOM} x2={CHART_X1} y2={CHART_Y_BOTTOM} stroke={LINE} />
        <polyline points={polyline(principal)} fill="none" stroke={GOLD} stroke-width="1.6" stroke-dasharray="4 3" />
        <polyline points={polyline(TSUMITATE_NEUTRAL_VALUES_MANEN)} fill="none" stroke={NAVY_PALE} stroke-width="1.6" stroke-dasharray="2 2.5" />
        <polyline points={polyline(TSUMITATE_VALUES_MANEN)} fill="none" stroke={NAVY} stroke-width="2.2" />
        <circle cx={dipX} cy={dipY} r="2.4" fill={VERMILLION} />
        <line x1="72" y1="52" x2={dipX - 3} y2={dipY - 4} stroke={VERMILLION} stroke-width="0.8" />
        <text x="20" y="36" class="ef-tiny" fill={VERMILLION}>2020年3月</text>
        <text x="20" y="47" class="ef-tiny" fill={VERMILLION}>一時 元本の約9割</text>
        <text x="10" y="164" class="ef-tiny" fill={MUTED}>2016年12月</text>
        <text x="284" y="164" class="ef-tiny" fill={MUTED} text-anchor="end">2026年11月</text>
        <line x1="10" y1={legendY - 3} x2="24" y2={legendY - 3} stroke={NAVY} stroke-width="2.2" />
        <text x="27" y={legendY} class="ef-tiny" fill={INK}>評価額 889万円</text>
        <line x1="112" y1={legendY - 3} x2="126" y2={legendY - 3} stroke={NAVY_PALE} stroke-width="1.6" stroke-dasharray="2 2.5" />
        <text x="129" y={legendY} class="ef-tiny" fill={INK}>為替なし 670万円</text>
        <line x1="228" y1={legendY - 3} x2="242" y2={legendY - 3} stroke={GOLD} stroke-width="1.6" stroke-dasharray="4 3" />
        <text x="245" y={legendY} class="ef-tiny" fill={INK}>元本 360万円</text>
      </svg>
      <figcaption class="expl-figure-source">全世界株式連動 ETF（ACWI）の円換算での試算（配当再投資、税引前、毎月末に 3 万円を購入）。将来を保証するものではありません</figcaption>
    </figure>
  );
}

/** 第 6 問: バフェットの賭けの 10 年間の騰落率 */
function BuffettBetFigure() {
  // 125.8% を 250px として比例させる
  const scale = 250 / 125.8;
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 118" role="img" aria-label="10 年間の騰落率の比較。インデックスファンドはプラス 125.8 パーセント、ヘッジファンドは最も良いものでもプラス 87.7 パーセント">
        <text x="8" y="20" class="ef-label">インデックスファンド（S&amp;P 500）</text>
        <rect x="8" y="24" width={125.8 * scale} height="18" rx="2" fill={NAVY} />
        <text x={8 + 125.8 * scale + 6} y="38" class="ef-value">+125.8%</text>
        <text x="8" y="52" class="ef-small" fill={MUTED}>年平均 8.5%</text>
        <text x="8" y="76" class="ef-label">ヘッジファンド（最も良いもの）</text>
        <rect x="8" y="80" width={87.7 * scale} height="18" rx="2" fill={NAVY_PALE} />
        <text x={8 + 87.7 * scale + 6} y="94" class="ef-value">+87.7%</text>
        <text x="8" y="108" class="ef-small" fill={MUTED}>年平均 6.5%・手数料は年 約2.5%</text>
      </svg>
      <figcaption class="expl-figure-source">2008〜2017 年の 10 年間。バフェットの株主への手紙より</figcaption>
    </figure>
  );
}

/** 第 7 問: 72 の法則。年率と倍増年数 */
function RuleOf72Figure() {
  const rows: { rate: string; years: string; width: number; fill: string }[] = [
    { rate: "1%", years: "72 年", width: 190, fill: NAVY },
    { rate: "2%", years: "36 年", width: 95, fill: NAVY_MID },
    { rate: "12%", years: "6 年", width: 16, fill: VERMILLION },
  ];
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 108" role="img" aria-label="72 の法則。72 割る年率で資産が 2 倍になる年数が出る。年率 1 パーセントなら 72 年、2 パーセントなら 36 年、12 パーセントなら 6 年">
        <text x="8" y="16" class="ef-formula">72 ÷ 年率 ＝ 2倍になる年数</text>
        <For each={rows}>
          {(row, index) => {
            const y = 30 + index() * 26;
            return (
              <g>
                <text x="8" y={y + 12} class="ef-label">年率 {row.rate}</text>
                <rect x="86" y={y} width={row.width} height="15" rx="2" fill={row.fill} />
                <text x={86 + row.width + 6} y={y + 12} class="ef-value">{row.years}</text>
              </g>
            );
            }}
        </For>
      </svg>
    </figure>
  );
}

/** 第 10 問: 税率 20.315% の内訳と、NISA なら 0% であること */
function TaxBreakdownFigure() {
  // 20.315% を 270px として按比例。15% → 199.4、0.315% → 4.2、5% → 66.4
  const scale = 270 / 20.315;
  const wIncome = 15 * scale;
  const wRecon = 0.315 * scale;
  const wLocal = 5 * scale;
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 120" role="img" aria-label="税率 20.315 パーセントの内訳。所得税 15 パーセント、復興特別所得税 0.315 パーセント、住民税 5 パーセント。NISA 口座なら 0 パーセント">
        <text x="8" y="16" class="ef-label">NISA 口座以外での税率 20.315%</text>
        <rect x="8" y="24" width={wIncome} height="20" fill={NAVY} />
        <rect x={8 + wIncome} y="24" width={wRecon} height="20" fill={VERMILLION} />
        <rect x={8 + wIncome + wRecon} y="24" width={wLocal} height="20" fill={NAVY_LIGHT} />
        <text x={8 + wIncome / 2} y="38" class="ef-inbar" text-anchor="middle">所得税 15%</text>
        <text x={8 + wIncome + wRecon + wLocal / 2} y="38" class="ef-inbar-small" text-anchor="middle">住民税 5%</text>
        <line x1={8 + wIncome + wRecon / 2} y1="44" x2={8 + wIncome + wRecon / 2} y2="56" stroke={VERMILLION} stroke-width="1" />
        <text x={8 + wIncome + wRecon / 2 + 30} y="66" class="ef-tiny" fill={VERMILLION} text-anchor="middle">復興特別所得税 0.315%</text>
        <text x="8" y="92" class="ef-label">NISA 口座なら</text>
        <rect x="8" y="98" width="270" height="14" rx="2" fill="none" stroke={NAVY} stroke-dasharray="4 3" />
        <text x="143" y="109" class="ef-inbar-zero" text-anchor="middle">0%（税金はかからない）</text>
      </svg>
    </figure>
  );
}

/** 判定画面で解説に添える図の描き分け */
export function ExplanationFigure(props: { id: ExplanationFigureId }) {
  return (
    <>
      {props.id === "nisa-quota" && <NisaQuotaFigure />}
      {props.id === "nisa-period" && <NisaPeriodFigure />}
      {props.id === "tsumitate-sim" && <TsumitateSimFigure />}
      {props.id === "buffett-bet" && <BuffettBetFigure />}
      {props.id === "rule-of-72" && <RuleOf72Figure />}
      {props.id === "tax-breakdown" && <TaxBreakdownFigure />}
    </>
  );
}
