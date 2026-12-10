// 第 4 問の解説グラフ用データを作る。
// 全世界株式連動 ETF（ACWI）を円換算で毎月末 3 万円ずつ買ったときの評価額の移り変わりを、
// Yahoo Finance の月次データ（調整後終値 = 配当再投資込み）から計算して src/worker/tsumitate-sim-data.ts に書き出す。
// 為替は JPY=X の月次。税引前・手数料なしの試算。実行: npm run build:tsumitate-data
//
// 月のバケット: キャンドルのタイムスタンプは取引所のタイムゾーン（ACWI はニューヨーク、JPY=X はロンドン）の
// 月初 0 時で、UTC では前月末の 23〜21 時にずれることがある。どちらのタイムゾーンでも月初の同日に収まるよう、
// 2 時間足してから月を読む。

import { writeFileSync } from "node:fs";

const START = { year: 2016, month: 12 };
const END = { year: 2026, month: 11 };
const MONTHLY_YEN = 30000;

async function fetchMonthly(symbol) {
  // period は START の半年前から END の翌月末まで。START/END から導いて直値を持たない
  const period1 = Math.floor(Date.UTC(START.year, START.month - 1 - 6, 1) / 1000);
  const period2 = Math.floor(Date.UTC(END.year, END.month, 1) / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?period1=${period1}&period2=${period2}&interval=1mo&events=div`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`${symbol}: HTTP ${res.status}`);
  const result = (await res.json()).chart.result[0];
  const rows = new Map();
  const ts = result.timestamp;
  const adj = result.indicators.adjclose[0].adjclose;
  for (let i = 0; i < ts.length; i++) {
    if (adj[i] == null) continue;
    const d = new Date((ts[i] + 2 * 3600) * 1000);
    rows.set(`${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`, adj[i]);
  }
  return rows;
}

const acwi = await fetchMonthly("ACWI");
const fx = await fetchMonthly("JPY=X");

const months = [];
for (let y = START.year, m = START.month; y < END.year || (y === END.year && m <= END.month); ) {
  months.push({ y, m, key: `${y}-${m}` });
  m += 1;
  if (m === 13) { y += 1; m = 1; }
}
if (months.length !== 120) throw new Error(`months should be 120, got ${months.length}`);
for (const { key } of months) {
  if (!acwi.has(key)) throw new Error(`ACWI missing ${key}`);
  if (!fx.has(key)) throw new Error(`JPY=X missing ${key}`);
}

const fx0 = fx.get(months[0].key);
let shares = 0;
let sharesNeutral = 0;
const values = [];
const neutralValues = [];
for (const { key } of months) {
  const price = acwi.get(key);
  const rate = fx.get(key);
  shares += MONTHLY_YEN / (price * rate);
  sharesNeutral += MONTHLY_YEN / (price * fx0);
  values.push(Math.round((shares * price * rate) / 1000) / 10); // 万円・小数 1 位
  neutralValues.push(Math.round((sharesNeutral * price * fx0) / 1000) / 10);
}

const end = values[values.length - 1];
const endNeutral = neutralValues[neutralValues.length - 1];
const mar2020 = months.findIndex(({ key }) => key === "2020-3");
const dipRatio = values[mar2020] / (3 * (mar2020 + 1));
console.log(`終点: ${end} 万円 / 為替なし: ${endNeutral} 万円 / 元本: 360 万円`);
console.log(`2020-03: 元本の ${(dipRatio * 100).toFixed(1)}%`);
console.log(`USDJPY: ${fx0.toFixed(2)} -> ${fx.get(months[months.length - 1].key).toFixed(2)}`);

const out = `// このファイルは scripts/build-tsumitate-data.mjs が生成する。手で編集しない。
// 元データ: Yahoo Finance の月次（ACWI 調整後終値 = 配当再投資込み、JPY=X）。
// 2016-12〜2026-11 に毎月末 3 万円を円換算で投じた試算。税引前・手数料なし。
// 生成時の検証値: 終点 ${end} 万円、為替なし ${endNeutral} 万円、2020-03 は元本の ${(dipRatio * 100).toFixed(1)}%。

/** 各月末の評価額（万円）。index 0 が 2016-12、index 119 が 2026-11 */
export const TSUMITATE_VALUES_MANEN: readonly number[] = ${JSON.stringify(values)};

/** 円相場が 2016-12 から動かなかった場合の評価額（万円） */
export const TSUMITATE_NEUTRAL_VALUES_MANEN: readonly number[] = ${JSON.stringify(neutralValues)};

/** 毎月の投資額（万円）。元本は index i の時点で 3 × (i + 1) 万円 */
export const TSUMITATE_MONTHLY_MANEN = ${MONTHLY_YEN / 10000};

/** 2020 年 3 月の index。グラフの注記位置に使う */
export const TSUMITATE_DIP_INDEX = ${mar2020};
`;
writeFileSync(new URL("../src/worker/tsumitate-sim-data.ts", import.meta.url), out);
console.log("src/worker/tsumitate-sim-data.ts を書き出しました");
