import { For } from "solid-js";
import type { ExplanationFigureData } from "../shared/types";

// 判定画面で解説に添える図。すべて手作りの SVG で、外部の図版は使わない（転載を避ける）。
// 出題画面には出さない。答えに触れる数値はサーバーが判定の応答でだけ返し、
// クライアントは受け取ったデータを描くだけにする（バンドルに正解を入れない）。

type FigureData<K extends ExplanationFigureData["id"]> = Extract<ExplanationFigureData, { id: K }>;

/** 練習問題: 1 年の投資枠の内訳と非課税の上限 */
function NisaQuotaFigure(props: { data: FigureData<"nisa-quota"> }) {
  // 合計 360 万円を 240px として按比例（右に合計のラベルを置く余地を残す）
  const scale = 240 / props.data.totalManen;
  const wTsumitate = props.data.tsumitateManen * scale;
  const wGrowth = props.data.growthManen * scale;
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 108" role="img" aria-label={`1 年に投資できる枠は、つみたて投資枠 ${props.data.tsumitateManen} 万円と成長投資枠 ${props.data.growthManen} 万円の合計 ${props.data.totalManen} 万円。非課税で持てる上限は ${props.data.limitManen.toLocaleString("ja-JP")} 万円`}>
        <text x="8" y="17" class="ef-label">1 年に投資できる枠（合計 {props.data.totalManen} 万円）</text>
        <rect x="8" y="24" width={wTsumitate} height="18" fill="var(--navy-mid)" />
        <rect x={8 + wTsumitate} y="24" width={wGrowth} height="18" fill="var(--navy-light)" />
        <text x={8 + wTsumitate / 2} y="38" class="ef-inbar" text-anchor="middle">つみたて {props.data.tsumitateManen}万</text>
        <text x={8 + wTsumitate + wGrowth / 2} y="38" class="ef-inbar" text-anchor="middle">成長投資枠 {props.data.growthManen}万</text>
        <text x={8 + wTsumitate + wGrowth + 8} y="38" class="ef-value">{props.data.totalManen}万円</text>
        <text x="8" y="68" class="ef-label">非課税で持てる上限（買ったときの値段）</text>
        <rect x="8" y="74" width="288" height="13" rx="2" fill="var(--vermillion)" />
        <text x="152" y="85" class="ef-inbar-small" text-anchor="middle">{props.data.limitManen.toLocaleString("ja-JP")} 万円（売った分の枠は翌年以降に使い直せる）</text>
      </svg>
    </figure>
  );
}

/** 第 1 問: 制度ごとの非課税期間の比較。years が null は無期限 */
function NisaPeriodFigure(props: { data: FigureData<"nisa-period"> }) {
  // 1 年を 10px として比例。無期限は矢印で端まで伸ばす
  const rowY = (index: number) => 8 + index * 38;
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 122" role="img" aria-label={`非課税期間の比較。${props.data.rows.map((r) => `${r.label} は ${r.years === null ? "無期限" : `${r.years} 年`}`).join("、")}`}>
        <For each={props.data.rows}>
          {(row, index) => {
            const y = rowY(index());
            const indefinite = row.years === null;
            const width = indefinite ? 254 : (row.years ?? 0) * 10;
            return (
              <g>
                <text x="8" y={y + 12} class="ef-label">{row.label}</text>
                <rect x="8" y={y + 18} width={width} height="14" rx="2" fill={indefinite ? "var(--vermillion)" : index() === 0 ? "var(--navy-pale)" : "var(--navy-mid)"} />
                {indefinite ? (
                  <>
                    <polygon points={`${8 + width + 8},${y + 18} ${8 + width + 26},${y + 25} ${8 + width + 8},${y + 32}`} fill="var(--vermillion)" />
                    <text x={8 + width / 2} y={y + 29} class="ef-inbar" text-anchor="middle">無期限</text>
                  </>
                ) : (
                  <text x={8 + width + 8} y={y + 30} class="ef-value">{row.years} 年</text>
                )}
              </g>
            );
          }}
        </For>
      </svg>
    </figure>
  );
}

// 積立シミュレーションのグラフの座標系。viewBox は 320 × 172
const CHART_X0 = 10;
const CHART_X1 = 284;
const CHART_Y_BOTTOM = 150;
const CHART_Y_TOP = 12;

function chartX(index: number, count: number): number {
  return CHART_X0 + (index * (CHART_X1 - CHART_X0)) / (count - 1);
}

/** 第 4 問: 毎月の積立の評価額の移り変わり。数値はサーバーから届いたデータだけを使う */
function TsumitateSimFigure(props: { data: FigureData<"tsumitate-sim"> }) {
  const values = props.data.valuesManen;
  const neutral = props.data.neutralValuesManen;
  const count = values.length;
  // 元本は毎月の積立の累積で、index i の時点で monthly × (i + 1) 万円
  const principal = values.map((_, i) => props.data.monthlyManen * (i + 1));
  // 上限は 3 系列すべての最大値に 2% の余裕を足して 10 万円単位で切り上げる（線が領域をはみ出さないように）
  const vmax = Math.ceil((Math.max(...values, ...neutral, ...principal) * 1.02) / 10) * 10;
  const chartY = (valueManen: number) => CHART_Y_BOTTOM - (valueManen / vmax) * (CHART_Y_BOTTOM - CHART_Y_TOP);
  const polyline = (series: readonly number[]) => series.map((v, i) => `${chartX(i, count).toFixed(1)},${chartY(v).toFixed(1)}`).join(" ");
  const dipX = chartX(props.data.dipIndex, count);
  const dipY = chartY(values[props.data.dipIndex]);
  // 底の月末の評価額が元本の何割か（10% 単位）。「2020年3月末 元本の約9割」の注記に使う。
  // データは月末の値なので「一時」とは書かない（日次の底は 2020-03-23 の約 8 割で、解説の本文に書く）
  const dipRatioWari = Math.round((values[props.data.dipIndex] / (props.data.monthlyManen * (props.data.dipIndex + 1))) * 10);
  // 凡例の数値はデータの終点から出す（解説とずれないように）
  const endValue = Math.round(values[count - 1]);
  const endNeutral = Math.round(neutral[count - 1]);
  const endPrincipal = Math.round(principal[count - 1]);
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 172" role="img" aria-label={`2016 年 12 月から毎月 ${props.data.monthlyManen} 万円を積み立てた試算の折れ線グラフ。2020 年 3 月末には、元本の約 ${dipRatioWari} 割まで下がっていた`}>
        <line x1={CHART_X0} y1={CHART_Y_BOTTOM} x2={CHART_X1} y2={CHART_Y_BOTTOM} stroke="var(--line)" />
        <polyline points={polyline(principal)} fill="none" stroke="var(--gold)" stroke-width="1.6" stroke-dasharray="4 3" />
        <polyline points={polyline(neutral)} fill="none" stroke="var(--navy-light)" stroke-width="1.6" stroke-dasharray="2 2.5" />
        <polyline points={polyline(values)} fill="none" stroke="var(--ok)" stroke-width="2.2" />
        <circle cx={dipX} cy={dipY} r="2.4" fill="var(--vermillion)" />
        <line x1="74" y1="54" x2={dipX - 3} y2={dipY - 4} stroke="var(--vermillion)" stroke-width="0.8" />
        <text x="18" y="36" class="ef-tiny" fill="var(--vermillion)">2020年3月末</text>
        <text x="18" y="49" class="ef-tiny" fill="var(--vermillion)">元本の約{dipRatioWari}割</text>
        <text x="10" y="165" class="ef-tiny" fill="var(--muted)">2016年12月</text>
        <text x="284" y="165" class="ef-tiny" fill="var(--muted)" text-anchor="end">2026年11月</text>
      </svg>
      <p class="expl-legend">
        <span class="expl-legend-item"><svg width="20" height="6" aria-hidden="true"><line x1="0" y1="3" x2="20" y2="3" stroke="var(--ok)" stroke-width="2" /></svg>評価額 {endValue}万円</span>
        <span class="expl-legend-item"><svg width="20" height="6" aria-hidden="true"><line x1="0" y1="3" x2="20" y2="3" stroke="var(--navy-light)" stroke-width="2" stroke-dasharray="2 2.5" /></svg>為替なし {endNeutral}万円</span>
        <span class="expl-legend-item"><svg width="20" height="6" aria-hidden="true"><line x1="0" y1="3" x2="20" y2="3" stroke="var(--gold)" stroke-width="2" stroke-dasharray="4 3" /></svg>元本 {endPrincipal}万円（毎月{props.data.monthlyManen}万円の積立）</span>
      </p>
      <figcaption class="expl-figure-source">全世界株式の指数に連動する ETF（ACWI）を円に換算した試算（分配金は再投資、税金・手数料は含めず、毎月末の終値で 3 万円を購入）。将来を保証するものではありません</figcaption>
    </figure>
  );
}

/** 第 6 問: バフェットの賭けの 10 年間の騰落率 */
function BuffettBetFigure(props: { data: FigureData<"buffett-bet"> }) {
  // 大きい方の騰落率を 240px として比例（どちらを基準にしても見え方が変わらないように）
  const scale = 240 / Math.max(props.data.indexReturnPct, props.data.hedgeReturnPct);
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 122" role="img" aria-label={`10 年間の騰落率の比較。インデックスファンドはプラス ${props.data.indexReturnPct} パーセント、相手が選んだ 5 本のファンドのうち最も良いものでもプラス ${props.data.hedgeReturnPct} パーセント`}>
        <text x="8" y="18" class="ef-label">インデックスファンド（S&amp;P 500）</text>
        <rect x="8" y="23" width={props.data.indexReturnPct * scale} height="18" rx="2" fill="var(--ok)" />
        <text x={8 + props.data.indexReturnPct * scale + 8} y="37" class="ef-value">+{props.data.indexReturnPct}%</text>
        <text x="8" y="55" class="ef-small" fill="var(--muted)">年平均 {props.data.indexAnnualPct}%</text>
        <text x="8" y="80" class="ef-label">ヘッジファンド（相手が選んだ 5 本のうち最良）</text>
        <rect x="8" y="85" width={props.data.hedgeReturnPct * scale} height="18" rx="2" fill="var(--navy-pale)" />
        <text x={8 + props.data.hedgeReturnPct * scale + 8} y="99" class="ef-value">+{props.data.hedgeReturnPct}%</text>
        <text x="8" y="117" class="ef-small" fill="var(--muted)">年平均 {props.data.hedgeAnnualPct}%・相手側の運用の固定手数料は年 約{props.data.hedgeFeePct}%</text>
      </svg>
      <figcaption class="expl-figure-source">2008〜2017 年の 10 年間。バフェットの株主への手紙より</figcaption>
    </figure>
  );
}

/** 第 7 問: 72 の法則。年率と倍増年数 */
function RuleOf72Figure(props: { data: FigureData<"rule-of-72"> }) {
  // 倍増年数の最大を 165px として比例（右に年数のラベルが入る余地を残す）
  const maxYears = Math.max(...props.data.rows.map((r) => r.years));
  const scale = 165 / maxYears;
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 118" role="img" aria-label={`72 の法則。${props.data.formula}。${props.data.rows.map((r) => `年率 ${r.ratePct} パーセントなら ${r.years} 年`).join("、")}`}>
        <text x="8" y="17" class="ef-formula">{props.data.formula}</text>
        <For each={props.data.rows}>
          {(row, index) => {
            const y = 32 + index() * 28;
            const width = row.years * scale;
            const fill = index() === 0 ? "var(--ok)" : index() === 1 ? "var(--navy-mid)" : "var(--vermillion)";
            return (
              <g>
                <text x="8" y={y + 13} class="ef-label">年率 {row.ratePct}%</text>
                <rect x="92" y={y} width={width} height="16" rx="2" fill={fill} />
                <text x={92 + width + 8} y={y + 13} class="ef-value">{row.years} 年</text>
              </g>
            );
          }}
        </For>
      </svg>
    </figure>
  );
}

/** 第 10 問: 税率の内訳と、NISA なら 0% であること */
function TaxBreakdownFigure(props: { data: FigureData<"tax-breakdown"> }) {
  // 税率の合計を 264px として按比例
  const scale = 264 / props.data.totalPct;
  const wIncome = props.data.incomePct * scale;
  const wRecon = props.data.reconstructionPct * scale;
  const wLocal = props.data.localPct * scale;
  return (
    <figure class="expl-figure">
      <svg viewBox="0 0 320 120" role="img" aria-label={`税率 ${props.data.totalPct} パーセントの内訳。所得税 ${props.data.incomePct} パーセント、復興特別所得税 ${props.data.reconstructionPct} パーセント、住民税 ${props.data.localPct} パーセント。NISA 口座なら 0 パーセント`}>
        <text x="8" y="17" class="ef-label">NISA 口座以外での税率 {props.data.totalPct}%</text>
        <rect x="8" y="25" width={wIncome} height="20" fill="var(--ok)" />
        <rect x={8 + wIncome} y="25" width={wRecon} height="20" fill="var(--vermillion)" />
        <rect x={8 + wIncome + wRecon} y="25" width={wLocal} height="20" fill="var(--navy-light)" />
        <text x={8 + wIncome / 2} y="39" class="ef-inbar" text-anchor="middle">所得税 {props.data.incomePct}%</text>
        <text x={8 + wIncome + wRecon + wLocal / 2} y="39" class="ef-inbar-small" text-anchor="middle">住民税 {props.data.localPct}%</text>
        <line x1={8 + wIncome + wRecon / 2} y1="45" x2={8 + wIncome + wRecon / 2} y2="57" stroke="var(--vermillion)" stroke-width="1" />
        <text x={8 + wIncome + wRecon / 2 + 40} y="68" class="ef-tiny" fill="var(--vermillion)" text-anchor="middle">復興特別所得税 {props.data.reconstructionPct}%</text>
        <text x="8" y="96" class="ef-label">NISA 口座なら</text>
        <rect x="8" y="102" width="264" height="14" rx="2" fill="none" stroke="var(--ok)" stroke-dasharray="4 3" />
        <text x="140" y="113" class="ef-inbar-zero" text-anchor="middle">0%（税金はかからない）</text>
      </svg>
      <figcaption class="expl-figure-source">※ 2026 年の内訳。上場株式の配当は「株式数比例配分方式」で受け取る場合に限る</figcaption>
    </figure>
  );
}

/** 判定画面で解説に添える図。数値はサーバーから届いたデータだけを使う。
 *  データが無いとき（デプロイ切替中の古い応答など）は何も出さない */
export function ExplanationFigure(props: { data: ExplanationFigureData }) {
  const data = props.data;
  switch (data.id) {
    case "nisa-quota":
      return <NisaQuotaFigure data={data} />;
    case "nisa-period":
      return <NisaPeriodFigure data={data} />;
    case "tsumitate-sim":
      return <TsumitateSimFigure data={data} />;
    case "buffett-bet":
      return <BuffettBetFigure data={data} />;
    case "rule-of-72":
      return <RuleOf72Figure data={data} />;
    case "tax-breakdown":
      return <TaxBreakdownFigure data={data} />;
  }
}
