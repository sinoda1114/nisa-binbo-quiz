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
      expect(document.querySelector(".capture-only .review-section")).toBeNull();
      expect(document.querySelector("[data-action='save-result-image']")).toBeTruthy();
    } finally {
      dispose();
    }
  });

  test("同点で順位が分かれるとき、行に合計時間が出て根拠の注記が出る", async () => {
    vi.useFakeTimers();
    const state = resultState();
    state.ranking = {
      checkpoint: null,
      final: true,
      summary: {
        top: [
          { rank: 1, nickname: "はやと", score: 80, totalTimeMs: 42_300, isMe: false },
          { rank: 2, nickname: "たろう", score: 80, totalTimeMs: 55_700, isMe: true },
          { rank: 3, nickname: "しげる", score: 60, totalTimeMs: 61_200, isMe: false },
        ],
        me: { rank: 2, nickname: "たろう", score: 80, totalTimeMs: 55_700, isMe: true },
        total: 3,
      },
    };
    const { dispose } = await renderApp(state);
    try {
      const rows = [...document.querySelectorAll(".ranking-list li")];
      expect(rows).toHaveLength(3);
      expect(rows[0].querySelector(".rank-time")?.textContent).toBe("42.3秒");
      expect(rows[1].querySelector(".rank-time")?.textContent).toBe("55.7秒");
      // 同点（80点）で順位が分かれているので、短い合計時間の方が上位という注記が出る
      const note = document.querySelector(".tie-note");
      expect(note?.textContent).toContain("同点");
      expect(note?.textContent).toContain("回答時間の合計");
    } finally {
      dispose();
    }
  });

  test("同点でないときは注記が出ない", async () => {
    vi.useFakeTimers();
    const state = resultState();
    state.ranking = {
      checkpoint: null,
      final: true,
      summary: {
        top: [
          { rank: 1, nickname: "はやと", score: 90, totalTimeMs: 42_300, isMe: false },
          { rank: 2, nickname: "たろう", score: 80, totalTimeMs: 55_700, isMe: true },
        ],
        me: { rank: 2, nickname: "たろう", score: 80, totalTimeMs: 55_700, isMe: true },
        total: 2,
      },
    };
    const { dispose } = await renderApp(state);
    try {
      expect(document.querySelector(".tie-note")).toBeNull();
      // 行の時間は同点でなくても出る
      expect(document.querySelector(".ranking-list li .rank-time")?.textContent).toBe("42.3秒");
    } finally {
      dispose();
    }
  });

  test("上位に入らない本人が同点のときも注記が出て、本人の行に合計時間が出る", async () => {
    vi.useFakeTimers();
    const state = resultState();
    state.ranking = {
      checkpoint: 5,
      final: false,
      summary: {
        top: [
          { rank: 1, nickname: "いちばん", score: 50, totalTimeMs: 30_000, isMe: false },
          { rank: 2, nickname: "にばん", score: 40, totalTimeMs: 40_000, isMe: false },
          { rank: 3, nickname: "さんばん", score: 30, totalTimeMs: 45_000, isMe: false },
          { rank: 4, nickname: "よんばん", score: 30, totalTimeMs: 50_000, isMe: false },
          { rank: 5, nickname: "ごばん", score: 20, totalTimeMs: 55_000, isMe: true },
        ],
        me: { rank: 6, nickname: "たろう", score: 20, totalTimeMs: 70_000, isMe: true },
        total: 6,
      },
    };
    // 上位の行に本人がいない形にする（5位は他人）
    state.ranking.summary.top[4] = { rank: 5, nickname: "ごばん", score: 20, totalTimeMs: 55_000, isMe: false };
    const { dispose } = await renderApp(state);
    try {
      // 5位（20点・55秒）と本人（20点・70秒）で同点の順位分かれなので注記が出る
      expect(document.querySelector(".tie-note")?.textContent).toContain("同点");
      const myRank = document.querySelector(".my-rank");
      expect(myRank?.textContent).toContain("6 位 / 6 人");
      expect(myRank?.textContent).toContain("20点・70.0秒");
    } finally {
      dispose();
    }
  });

  test("同点で順位が違うのに1桁で同じ秒数に丸まるときは3桁で出す", async () => {
    vi.useFakeTimers();
    const state = resultState();
    state.ranking = {
      checkpoint: null,
      final: true,
      summary: {
        top: [
          { rank: 1, nickname: "はやと", score: 80, totalTimeMs: 42_310, isMe: false },
          { rank: 2, nickname: "たろう", score: 80, totalTimeMs: 42_340, isMe: true },
        ],
        me: { rank: 2, nickname: "たろう", score: 80, totalTimeMs: 42_340, isMe: true },
        total: 2,
      },
    };
    const { dispose } = await renderApp(state);
    try {
      const times = [...document.querySelectorAll(".rank-time")].map((el) => el.textContent);
      expect(times).toEqual(["42.310秒", "42.340秒"]);
    } finally {
      dispose();
    }
  });
});
