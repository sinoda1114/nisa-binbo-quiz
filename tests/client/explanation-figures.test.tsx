import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import { render } from "solid-js/web";
import { createSignal, Show } from "solid-js";
import { ExplanationFigure } from "../../src/client/ExplanationFigures";
import { WealthPyramid } from "../../src/client/WealthPyramid";
import { WEALTH_PYRAMID_SHARES, explanationFigureData } from "../../src/worker/explanation-figure-data";
import type { ExplanationFigureId } from "../../src/shared/types";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

function renderFigure(id: ExplanationFigureId): HTMLElement {
  // host は document にぶら下げない。dispose すると中身が外れるので、検証が終わるまで捨てない
  const host = document.createElement("div");
  render(() => <ExplanationFigure data={explanationFigureData(id)} />, host);
  return host;
}

const ALL_IDS: ExplanationFigureId[] = ["nisa-quota", "nisa-period", "tsumitate-sim", "buffett-bet", "rule-of-72", "tax-breakdown"];

describe("ExplanationFigure", () => {
  test("すべての図が role=img の svg と aria-label を持つ", () => {
    for (const id of ALL_IDS) {
      const host = renderFigure(id);
      const svg = host.querySelector('svg[role="img"]');
      expect(svg, id).not.toBeNull();
      expect(svg?.getAttribute("aria-label")?.length, id).toBeGreaterThan(10);
    }
  });

  test("積立シミュレーションは 3 本の線を 120 点で描く", () => {
    const host = renderFigure("tsumitate-sim");
    const lines = host.querySelectorAll("polyline");
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line.getAttribute("points")?.trim().split(/\s+/)).toHaveLength(120);
    }
  });

  test("積立シミュレーションの線はグラフの描画領域に収まる", () => {
    // かつて上限がデータの最大値を下回り、線が領域の上端を越えていた（レビュー指摘）
    const host = renderFigure("tsumitate-sim");
    for (const line of host.querySelectorAll("polyline")) {
      const ys = (line.getAttribute("points") ?? "").trim().split(/\s+/).map((p) => Number(p.split(",")[1]));
      for (const y of ys) {
        expect(y).toBeGreaterThanOrEqual(12);
        expect(y).toBeLessThanOrEqual(150);
      }
    }
  });

  test("積立グラフの凡例は線種を区別し、金額を重複して読み上げない", () => {
    const host = renderFigure("tsumitate-sim");
    const chart = host.querySelector('svg[role="img"]');
    expect(chart?.getAttribute("aria-label")).not.toContain("889");
    const samples = host.querySelectorAll(".expl-legend-item svg line");
    expect(Array.from(samples, (line) => line.getAttribute("stroke-dasharray"))).toEqual([null, "2 2.5", "4 3"]);
  });

  test("積立グラフの底の注記は月末の値だと分かる書き方にする（月次データなので「一時」と書かない）", () => {
    // 日次では 2020-03-23 に元本の約 8 割まで下がっていた。月末の約 9 割を「一時」と書くと誤りになる
    const host = renderFigure("tsumitate-sim");
    const chart = host.querySelector('svg[role="img"]');
    expect(chart?.textContent).toContain("2020年3月末");
    expect(chart?.textContent).not.toContain("一時");
    expect(chart?.getAttribute("aria-label")).toContain("2020 年 3 月末");
    expect(chart?.getAttribute("aria-label")).not.toContain("一時");
  });

  test("凡例の線見本には、グラフ用の横幅いっぱいの枠が当たらない（凡例の金額が細く折り返されないように）", () => {
    // かつて .expl-figure svg の規則が凡例の線見本（幅 20 の svg）にも当たり、横幅いっぱいの枠になって「889万 / 円」と折り返していた
    const style = document.createElement("style");
    style.textContent = readFileSync(new URL("../../src/client/index.css", import.meta.url), "utf8");
    // 計算済みのスタイルを読むため、この試験だけは document に付ける（append は Workers の型と衝突するので appendChild）
    document.head.appendChild(style);
    const host = document.createElement("div");
    document.body.appendChild(host);
    try {
      render(() => <ExplanationFigure data={explanationFigureData("tsumitate-sim")} />, host);
      const chart = host.querySelector('svg[role="img"]') as Element;
      expect(getComputedStyle(chart).width).toBe("100%");
      expect(getComputedStyle(chart).borderTopStyle).toBe("solid");
      const samples = host.querySelectorAll(".expl-legend-item svg");
      expect(samples).toHaveLength(3);
      for (const sample of samples) {
        expect(getComputedStyle(sample).width).not.toBe("100%");
        expect(getComputedStyle(sample).borderTopStyle).not.toBe("solid");
      }
    } finally {
      host.remove();
      style.remove();
    }
  });

  test("配当の条件は折り返せる図の外に表示する", () => {
    const host = renderFigure("tax-breakdown");
    expect(host.querySelector("svg")?.textContent).not.toContain("株式数比例配分方式");
    expect(host.querySelector("figcaption")?.textContent).toContain("株式数比例配分方式");
  });

  test("各図に肝心の数値が入る", () => {
    const expectations: [ExplanationFigureId, string][] = [
      ["nisa-quota", "1,800 万円"],
      ["nisa-period", "無期限"],
      ["tsumitate-sim", "889万円"],
      ["buffett-bet", "+125.8%"],
      ["rule-of-72", "72 年"],
      ["tax-breakdown", "20.315%"],
    ];
    for (const [id, text] of expectations) {
      expect(renderFigure(id).textContent, id).toContain(text);
    }
  });
});

describe("判定画面で問題が変わったときの図の切り替わり", () => {
  test("App と同じ keyed の Show なら、feedback のまま問題が変わっても図が入れ替わる", () => {
    // 端末が中間の段を飛ばすと、phase が feedback のまま lastResult だけ次の問題に変わる。
    // keyed を外すと図が前の問題のまま残る（レビューで再現を確認された不具合）
    const host = document.createElement("div");
    const [data, setData] = createSignal(explanationFigureData("rule-of-72"));
    render(() => <Show when={data()} keyed>{(d) => <ExplanationFigure data={d} />}</Show>, host);
    expect(host.textContent).toContain("2倍になる年数");
    setData(explanationFigureData("tax-breakdown"));
    expect(host.textContent).toContain("20.315%");
    expect(host.textContent).not.toContain("2倍になる年数");
  });
});

describe("WealthPyramid の割合の出し分け", () => {
  function renderPyramid(shares?: readonly number[]): HTMLElement {
    const host = document.createElement("div");
    render(() => <WealthPyramid shares={shares} />, host);
    return host;
  }

  test("最上部に頂点があり、全ての層が表示される", () => {
    const host = renderPyramid(WEALTH_PYRAMID_SHARES);
    const svg = host.querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 320 198");
    expect(svg.querySelector("polygon")?.getAttribute("points")).toBe("72,4 72,4 86,42 58,42");
    expect(svg.querySelectorAll("line")).toHaveLength(5);
    expect(host.textContent).toContain("超富裕層 0.21%");
    expect(host.textContent).toContain("マス層 79.43%");
  });

  test("shares がなければ割合を出さない（出題画面。正解が漏れない）", () => {
    const host = renderPyramid(undefined);
    expect(host.textContent).toContain("アッパーマス層");
    expect(host.textContent).not.toContain("10.35");
    expect(host.textContent).not.toContain("79.43");
    expect(host.querySelector("svg")?.getAttribute("aria-label")).not.toContain("10.35");
  });

  test("shares があれば割合を出す（判定画面）", () => {
    const host = renderPyramid(WEALTH_PYRAMID_SHARES);
    expect(host.textContent).toContain("アッパーマス層 10.35%");
    expect(host.textContent).toContain("79.43%");
  });
});
