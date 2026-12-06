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
    startDelayMs: 8_000,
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

function feedbackState(isPractice: boolean): StateView {
  const state = stateFor("feedback");
  state.lastResult = {
    qid: isPractice ? "practice" : "q1",
    isPractice,
    correct: true,
    timedOut: false,
    chosenText: "あ",
    correctText: "あ",
    explanation: "練習の解説です。",
  };
  if (!isPractice) state.nextChangeMs = 12_000;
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

  test("本番の判定中は 1.5 秒ごとに取り直す", async () => {
    vi.useFakeTimers();
    const { dispose, fetchMock } = await renderApp(async () => ok(feedbackState(false)));
    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  test("練習の判定を読んでいる間は 5 秒ごとに取り直す", async () => {
    vi.useFakeTimers();
    const { dispose, fetchMock } = await renderApp(async () => ok(feedbackState(true)));
    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS - ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  test("応答が間隔より遅いときは、応答が戻ってから次の間隔を数える", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const resolveSecond: ((response: Response) => void)[] = [];
    const question = stateFor("question");
    const { dispose, fetchMock } = await renderApp(() => {
      calls += 1;
      if (calls === 2) {
        return new Promise<Response>((resolve) => {
          resolveSecond.push(resolve);
        });
      }
      return Promise.resolve(ok(question));
    });
    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      resolveSecond[0]?.(ok(question));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
    }
  });

  test("開始予告の切替時刻に取り直しが失敗しても、1.5 秒後に取り直す", async () => {
    vi.useFakeTimers();
    const waiting = stateFor("waiting-start");
    const waitingWithRemaining = (nextChangeMs: number) => ({ ...waiting, nextChangeMs });
    let calls = 0;
    const { dispose, fetchMock } = await renderApp(async () => {
      calls += 1;
      if (calls === 4) throw new Error("network down");
      return ok(waitingWithRemaining(calls === 1 ? 3_000 : calls === 2 ? 1_500 : 0));
    });
    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(5);
    } finally {
      dispose();
    }
  });

  test("開始前の待ちで取得が失敗したら、1.5 秒後に取り直す", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const { dispose, fetchMock } = await renderApp(async () => {
      calls += 1;
      if (calls === 2) throw new Error("network down");
      return ok(stateFor("waiting-start"));
    });
    try {
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
    }
  });

  test("開始予告の長さを返さない旧サーバーでは、開始前の待ちも 1.5 秒ごとに取り直す", async () => {
    vi.useFakeTimers();
    const oldServerState = stateFor("waiting-start") as StateView & { startDelayMs?: number };
    delete oldServerState.startDelayMs;
    const { dispose, fetchMock } = await renderApp(async () => ok(oldServerState));
    try {
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  test("開始予告の長さを返さない旧サーバーでは、練習の判定も 1.5 秒ごとに取り直す", async () => {
    vi.useFakeTimers();
    const oldServerState = feedbackState(true) as StateView & { startDelayMs?: number };
    delete oldServerState.startDelayMs;
    const { dispose, fetchMock } = await renderApp(async () => ok(oldServerState));
    try {
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  test("結果発表後は取得が失敗しても 15 秒ごとのまま取り直す", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const { dispose, fetchMock } = await renderApp(async () => {
      calls += 1;
      if (calls === 2) throw new Error("network down");
      return ok(stateFor("result"));
    });
    try {
      await vi.advanceTimersByTimeAsync(RESULT_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(RESULT_POLL_MS - ACTIVE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
    }
  });

  test("開始前の待ちでは、応答が遅れても要求を出した時刻から間隔を数える", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const pending: ((response: Response) => void)[] = [];
    const { dispose, fetchMock } = await renderApp(() => {
      calls += 1;
      if (calls === 2) return new Promise<Response>((resolve) => pending.push(resolve));
      return Promise.resolve(ok(stateFor("waiting-start")));
    });
    try {
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1_000);
      pending[0]?.(ok(stateFor("waiting-start")));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS - 1_000 - 1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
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
