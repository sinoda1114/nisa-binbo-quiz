import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { StateView } from "../../src/shared/types";

beforeAll(async () => {
  await GlobalRegistrator.register({ url: "https://quiz.example/" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function resultState(): StateView {
  return {
    phase: "result",
    eventStatus: "revealed",
    nickname: "たろう",
    step: 20,
    questionNumber: null,
    totalQuestions: 10,
    question: null,
    nextChangeMs: null,
    lastResult: null,
    ranking: {
      checkpoint: null,
      final: true,
      summary: {
        top: [{ rank: 3, nickname: "たろう", score: 70, totalTimeMs: 80_000, isMe: true }],
        me: { rank: 3, nickname: "たろう", score: 70, totalTimeMs: 80_000, isMe: true },
        total: 18,
      },
    },
    summary: {
      score: 70,
      totalTimeMs: 80_000,
      answers: [
        {
          qid: "q1",
          outcome: "wrong",
          questionText: "第1問の問題文",
          chosenText: "選んだ答え",
          correctText: "正しい答え",
        },
      ],
    },
  };
}

function ok(body: unknown): Response {
  return { ok: true, json: async () => body, headers: { get: () => null } } as unknown as Response;
}

async function renderApp(initialState: StateView) {
  const fetchMock = vi.fn(async () => ok(initialState));
  vi.stubGlobal("fetch", fetchMock);
  window.fetch = fetchMock as unknown as typeof fetch;
  vi.resetModules();
  const [{ render }, { createComponent }, { App }] = await Promise.all([
    import("solid-js/web"),
    import("solid-js"),
    import("../../src/client/App"),
  ]);
  const dispose = render(() => createComponent(App, {}), document.body);
  await vi.advanceTimersByTimeAsync(0);
  return { dispose, fetchMock };
}

describe("最終結果", () => {
  test("結果画面から問題の振り返りへ進み、結果へ戻れる", async () => {
    vi.useFakeTimers();
    const { dispose } = await renderApp(resultState());
    try {
      expect(document.body.textContent).toContain("結果発表");
      expect(document.querySelector(".result-sheet > .review-section")).toBeNull();
      expect(document.querySelector("[data-action='save-result-image']")?.textContent).toContain("結果を画像で保存");
      expect(document.querySelector("[data-action='post-result-x']")?.textContent).toContain("X に投稿する");
      const open = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "問題を復習する");
      expect(open).toBeTruthy();
      open?.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector(".capture-only")).toBeNull();
      expect(document.body.textContent).toContain("みんなで話そう");
      expect(document.body.textContent).toContain("節約のためにやめた習慣");
      const share = document.querySelector("[data-share]");
      expect(share).toBeTruthy();
      expect((share?.parentElement as HTMLElement | null)?.hidden).toBe(true);
      expect(document.body.textContent).toContain("問題の振り返り");
      expect(document.body.textContent).toContain("第1問の問題文");
      expect(document.body.textContent).toContain("あなたの答え");
      expect(document.body.textContent).toContain("選んだ答え");
      expect(document.body.textContent).toContain("正しい答え");
      const back = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "最終結果に戻る");
      expect(back).toBeTruthy();
      back?.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.body.textContent).toContain("結果発表");
      expect(document.querySelector(".result-sheet > .review-section")).toBeNull();
      expect(document.querySelector(".capture-only .review-section")).toBeTruthy();
      expect(document.querySelector("[data-action='save-result-image']")).toBeTruthy();
    } finally {
      dispose();
    }
  });
});
