import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Phase, StateView } from "../../src/shared/types";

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

const ACTIVE_POLL_MS = 1_500;
const IDLE_POLL_MS = 5_000;
const RESULT_POLL_MS = 15_000;

function stateFor(phase: Phase): StateView {
  const state: StateView = {
    phase,
    eventStatus: "open",
    nickname: "たろう",
    step: 1,
    questionNumber: phase === "question" ? 1 : null,
    totalQuestions: 10,
    question: null,
    nextChangeMs: null,
    lastResult: null,
    ranking: null,
    summary: null,
  };
  if (phase === "question") {
    state.question = { qid: "q1", text: "第1問の問題文", choices: ["あ", "い", "う", "え"], remainingMs: 27_000 };
    state.nextChangeMs = 30_000;
  }
  return state;
}

function ok(body: unknown): Response {
  return { ok: true, json: async () => body, headers: { get: () => null } } as unknown as Response;
}

async function renderApp(fetchImpl: typeof fetch) {
  const fetchMock = vi.fn(fetchImpl);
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

describe("状態取得の間隔", () => {
  test("出題中は 1.5 秒ごとに取り直す", async () => {
    vi.useFakeTimers();
    const { dispose, fetchMock } = await renderApp(async () => ok(stateFor("question")));
    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
    }
  });

  test.each(["lobby", "waiting-start", "waiting-reveal", "closed"] as const)("%s の待機中は 5 秒ごとに取り直す", async (phase) => {
    vi.useFakeTimers();
    const { dispose, fetchMock } = await renderApp(async () => ok(stateFor(phase)));
    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS - ACTIVE_POLL_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
    }
  });

  test("結果発表後は 15 秒ごとに取り直す", async () => {
    vi.useFakeTimers();
    const { dispose, fetchMock } = await renderApp(async () => ok(stateFor("result")));
    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(RESULT_POLL_MS - IDLE_POLL_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  test("待機中から出題へ変わったら、次の取得は 1.5 秒後へ戻る", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const { dispose, fetchMock } = await renderApp(async () => {
      calls += 1;
      return ok(stateFor(calls === 1 ? "waiting-start" : "question"));
    });
    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(document.body.textContent).toContain("第 1 問");
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
    }
  });
});
