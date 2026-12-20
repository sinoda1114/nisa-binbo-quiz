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
      expect(document.querySelector(".advance-meter")).toBeNull();
    } finally {
      dispose();
    }
  });
});
