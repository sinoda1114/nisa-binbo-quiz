import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { StateView } from "../../src/shared/types";
import { explanationFigureData } from "../../src/worker/explanation-figure-data";

beforeAll(async () => {
  await GlobalRegistrator.register({ url: "https://quiz.example/" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = "";
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function stateFor(overrides: Partial<StateView>): StateView {
  return {
    phase: "waiting-start",
    eventStatus: "open",
    nickname: "たろう",
    step: 1,
    questionNumber: null,
    totalQuestions: 10,
    question: null,
    nextChangeMs: null,
    startDelayMs: 8_000,
    lastResult: null,
    ranking: null,
    summary: null,
    ...overrides,
  };
}

function feedbackState(): StateView {
  return stateFor({
    phase: "feedback",
    questionNumber: 1,
    nextChangeMs: 30_000,
    lastResult: {
      qid: "q1",
      isPractice: false,
      correct: false,
      timedOut: false,
      chosenText: "インフレ",
      correctText: "複利",
      explanation: "解説です。",
    },
  });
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

describe("待機と判定の案内", () => {
  test("問題直後の解説は句点ごとに改行する", async () => {
    vi.useFakeTimers();
    const state = feedbackState();
    state.lastResult = { ...state.lastResult!, briefExplanation: { lead: "要点", detail: "補足", text: "一文目です。二文目です。" } };
    const { dispose } = await renderApp(state);
    try {
      expect([...document.querySelectorAll(".explanation-line")].map((line) => line.textContent)).toEqual(["一文目です。", "二文目です。"]);
    } finally { dispose(); }
  });
  test("判定画面では答えの見出しを「答え」と表示する", async () => {
    vi.useFakeTimers();
    const { dispose } = await renderApp(feedbackState());
    try {
      expect(document.querySelector(".answer-label")?.textContent).toBe("答え");
      expect(document.querySelector(".advance-label")?.textContent).toBe("次の問題まで");
      expect(document.querySelector(".advance-caption")?.textContent).toBe("自動で次の問題へ進みます。");
    } finally {
      dispose();
    }
  });

  test.each([[5, "途中順位"], [9, "途中順位"], [10, "結果待ち"]])("第 %i 問の後は%sを案内する", async (questionNumber, destination) => {
    vi.useFakeTimers();
    const { dispose } = await renderApp({ ...feedbackState(), questionNumber });
    try {
      expect(document.querySelector(".advance-label")?.textContent).toBe(`${destination}まで`);
      expect(document.querySelector(".advance-caption")?.textContent).toBe(`自動で${destination}へ進みます。`);
    } finally {
      dispose();
    }
  });

  test("複利の判定画面に積立の推移グラフを表示する", async () => {
    vi.useFakeTimers();
    const state = feedbackState();
    state.questionNumber = 4;
    state.lastResult = { ...state.lastResult!, qid: "q4", explanationFigureData: explanationFigureData("tsumitate-sim") };
    const { dispose, fetchMock } = await renderApp(state);
    try {
      expect(document.querySelector(".expl-figure svg")).not.toBeNull();
      expect(document.querySelector(".expl-figure")?.textContent).toContain("889");
      fetchMock.mockImplementation(async () => ok({ ...state, step: 20, questionNumber: 7, lastResult: { ...state.lastResult!, qid: "q7", explanationFigureData: explanationFigureData("rule-of-72") } }));
      await vi.advanceTimersByTimeAsync(1_500);
      expect(document.querySelector(".expl-figure")?.textContent).toContain("2倍になる年数");
      expect(document.querySelector(".expl-figure")?.textContent).not.toContain("889");
    } finally {
      dispose();
    }
  });

  test("開始前の待機画面にクイズのルールと流れと開始までのカウントダウンを出す", async () => {
    vi.useFakeTimers();
    const waiting = stateFor({ phase: "waiting-start", nextChangeMs: 7_000 });
    const { dispose } = await renderApp(waiting);
    try {
      expect(document.body.textContent).toContain("クイズのルールと流れ");
      expect(document.body.textContent).toContain("本番は 10 問");
      expect(document.body.textContent).toContain("回答時間は 20 秒");
      expect(document.body.textContent).toContain("正解は10点");
      expect(document.querySelector(".advance-count-number")?.textContent).toBe("7");
      expect(document.querySelector(".advance-meter")).toBeNull();
    } finally {
      dispose();
    }
  });

  test("集計中の画面に締切までの残り秒数を出す", async () => {
    vi.useFakeTimers();
    const waiting = stateFor({ phase: "answer-wait", questionNumber: 4, nextChangeMs: 5_000 });
    const { dispose } = await renderApp(waiting);
    try {
      expect(document.querySelector(".advance-count-number")?.textContent).toBe("2");
      expect(document.body.textContent).toContain("締切後に正解と解説を表示し、次の問題へ進みます。");
      expect(document.body.textContent).not.toContain("通信のための3秒");
      expect(document.querySelector(".wait-spinner")).toBeNull();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(document.querySelector(".advance-count-number")).toBeNull();
      expect(document.querySelector(".wait-spinner")).not.toBeNull();
      expect(document.querySelector(".advance-label")?.textContent).toContain("回答を集計しています");
      expect(document.body.textContent).toContain("第 4 問の締切を待っています");
      expect(document.querySelector(".advance-meter")).toBeNull();
    } finally {
      dispose();
    }
  });
});
