import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { render } from "solid-js/web";
import { ExplanationFigure } from "../../src/client/ExplanationFigures";
import type { ExplanationFigureId } from "../../src/shared/types";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

function renderFigure(id: ExplanationFigureId): HTMLElement {
  // host は document にぶら下げない。dispose すると中身が外れるので、検証が終わるまで捨てない
  const host = document.createElement("div");
  render(() => <ExplanationFigure id={id} />, host);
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
