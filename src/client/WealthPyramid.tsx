import { For } from "solid-js";

type Tier = {
  name: string;
  range: string;
  fill: string;
};

/** 野村総合研究所の 2023 年の推計をもとに自作した 5 段のピラミッド。
 *  NRI の図版そのものは使わない（転載を避ける）。幅は世帯数の割合を表さない
 *  （出題画面で割合を見せないため。層の上下関係だけを示す形）。
 *  層の名前と資産額は問題文の一部なのでクライアントに置くが、
 *  世帯の割合は正解に触れるので置かない（判定の応答でサーバーから届く） */
const TIERS: Tier[] = [
  { name: "超富裕層", range: "5億円以上", fill: "var(--ok)" },
  { name: "富裕層", range: "1億円以上5億円未満", fill: "var(--navy-mid)" },
  { name: "準富裕層", range: "5,000万円以上1億円未満", fill: "var(--navy-light)" },
  { name: "アッパーマス層", range: "3,000万円以上5,000万円未満", fill: "var(--vermillion)" },
  { name: "マス層", range: "3,000万円未満", fill: "var(--navy-pastel)" },
];

// 左側の三角形を 5 層に分け、右側に引き出し線と説明を置く。
const CENTER_X = 72;
const TIER_HEIGHT = 38;
const TOP_Y = 4;

function tierGeometry(index: number) {
  const y0 = TOP_Y + index * TIER_HEIGHT;
  const y1 = y0 + TIER_HEIGHT;
  const half0 = index * 14;
  const half1 = (index + 1) * 14;
  const points = `${CENTER_X - half0},${y0} ${CENTER_X + half0},${y0} ${CENTER_X + half1},${y1} ${CENTER_X - half1},${y1}`;
  return { y0, points, edge: CENTER_X + (half0 + half1) / 2 };
}

const SOURCE_NOTE = "出典: 野村総合研究所『日本における純金融資産保有額別の世帯数と資産規模』（2023 年の推計）";

/** 純金融資産の 5 層のピラミッド。shares（判定の応答でだけ届く）があるときは各層の世帯割合も出す */
export function WealthPyramid(props: { shares?: readonly number[]; showSource?: boolean }) {
  const ariaLabel = () => {
    const base = TIERS.map((t) => `${t.name} ${t.range}`).join("、");
    const shares = props.shares ? `。世帯の割合は、${TIERS.map((t, i) => `${t.name} ${props.shares?.[i]}%`).join("、")}` : "";
    return `純金融資産で分けた日本の世帯のピラミッド。上から、${base}${shares}`;
  };
  return (
    <figure class="wealth-pyramid">
      <svg viewBox="0 0 320 198" role="img" aria-label={ariaLabel()}>
        <For each={TIERS}>
          {(tier, index) => {
            const geo = tierGeometry(index());
            const lineY = geo.y0 + 15;
            const rangeY = geo.y0 + 28;
            const share = () => props.shares?.[index()];
            return (
              <g>
                <polygon points={geo.points} fill={tier.fill} stroke="var(--paper, #f6f1e6)" stroke-width="1.5" />
                <line x1={geo.edge} y1={geo.y0 + 19} x2="156" y2={geo.y0 + 19} stroke="currentColor" stroke-width="1" />
                <text x="162" y={lineY} class="pyramid-tier-name" fill="var(--ink)">
                  {share() !== undefined ? `${tier.name} ${share()}%` : tier.name}
                </text>
                <text x="162" y={rangeY} class="pyramid-tier-range" fill="var(--ink)">
                  {tier.range}
                </text>
              </g>
            );
          }}
        </For>
      </svg>
      {props.showSource !== false && <figcaption class="pyramid-source">{SOURCE_NOTE}</figcaption>}
    </figure>
  );
}
