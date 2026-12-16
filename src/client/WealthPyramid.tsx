import { For } from "solid-js";

type Tier = {
  name: string;
  range: string;
  fill: string;
  textFill: string;
};

/** 野村総合研究所の 2023 年の推計をもとに自作した 5 段のピラミッド。
 *  NRI の図版そのものは使わない（転載を避ける）。幅は世帯数の割合を表さない
 *  （出題画面で割合を見せないため。層の上下関係だけを示す形）。
 *  層の名前と資産額は問題文の一部なのでクライアントに置くが、
 *  世帯の割合は正解に触れるので置かない（判定の応答でサーバーから届く） */
const TIERS: Tier[] = [
  { name: "超富裕層", range: "5億円以上", fill: "var(--ok)", textFill: "#ffffff" },
  { name: "富裕層", range: "1億円以上5億円未満", fill: "var(--navy-mid)", textFill: "#ffffff" },
  { name: "準富裕層", range: "5,000万円以上1億円未満", fill: "var(--navy-light)", textFill: "#ffffff" },
  { name: "アッパーマス層", range: "3,000万円以上5,000万円未満", fill: "var(--vermillion)", textFill: "#ffffff" },
  { name: "マス層", range: "3,000万円未満", fill: "var(--navy-pastel)", textFill: "var(--ink)" },
];

// 台形の境界の幅（中心 x=160 からの全幅）。層の高さは 34、隙間は 3
const WIDTHS = [96, 140, 184, 228, 272, 316];
const TIER_HEIGHT = 34;
const TIER_GAP = 3;
const CENTER_X = 160;

function tierGeometry(index: number) {
  const y0 = 4 + index * (TIER_HEIGHT + TIER_GAP);
  const y1 = y0 + TIER_HEIGHT;
  const w0 = WIDTHS[index];
  const w1 = WIDTHS[index + 1];
  const points = `${CENTER_X - w0 / 2},${y0} ${CENTER_X + w0 / 2},${y0} ${CENTER_X + w1 / 2},${y1} ${CENTER_X - w1 / 2},${y1}`;
  return { y0, y1, points };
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
      <svg viewBox="0 -76 320 272" role="img" aria-label={ariaLabel()}>
        <polygon points="160,-76 112,4 208,4" fill="var(--ok)" />
        <For each={TIERS}>
          {(tier, index) => {
            const geo = tierGeometry(index());
            const lineY = geo.y0 + 15;
            const rangeY = geo.y0 + 28;
            const share = () => props.shares?.[index()];
            return (
              <g>
                <polygon points={geo.points} fill={tier.fill} />
                <text x={CENTER_X} y={lineY} text-anchor="middle" class="pyramid-tier-name" fill={tier.textFill}>
                  {share() !== undefined ? `${tier.name} ${share()}%` : tier.name}
                </text>
                <text x={CENTER_X} y={rangeY} text-anchor="middle" class="pyramid-tier-range" fill={tier.textFill}>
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
