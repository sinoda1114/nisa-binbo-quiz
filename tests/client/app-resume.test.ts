import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { StateView } from "../../src/shared/types";

beforeAll(async () => {
  await GlobalRegistrator.register({ url: "https://quiz.example/" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  // テストで上書きした表示状態を、document 本来の値へ戻す
  Reflect.deleteProperty(document, "visibilityState");
  document.body.innerHTML = "";
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function questionState(number: number, remainingMs: number): StateView {
  return {
    phase: "question",
    eventStatus: "closed",
    nickname: "たろう",
    step: number,
    questionNumber: number,
    totalQuestions: 10,
    question: { qid: `q${number}`, text: `第${number}問の問題文`, choices: ["あ", "い", "う", "え"], remainingMs },
    nextChangeMs: remainingMs + 3000,
    lastResult: null,
    ranking: null,
    summary: null,
  };
}

function answerWaitState(number: number): StateView {
  return { ...questionState(number, 0), phase: "answer-wait", question: null, nextChangeMs: 20_000 };
}

function ok(body: unknown): Response {
  return { ok: true, json: async () => body, headers: { get: () => null } } as unknown as Response;
}

/** 応答しないまま残る取得。中断されたときだけ失敗する（画面ロック中に接続が切れた状態） */
function hanging(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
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
  return { dispose, fetchMock };
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new window.Event("visibilitychange"));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 1 回目は firstState、2 回目の定期取得（1.5 秒後）は応答しないまま残り、3 回目以降は nextState を返す */
function scriptedFetch(firstState: StateView, nextState: StateView) {
  let call = 0;
  return (_path: RequestInfo | URL, init?: RequestInit) => {
    call += 1;
    if (call === 1) return Promise.resolve(ok(firstState));
    if (call === 2) return hanging(init);
    return Promise.resolve(ok(nextState));
  };
}

/** 2 回目の定期取得が出て、応答しないまま残るまで待つ */
async function waitForHangingPoll(fetchMock: ReturnType<typeof vi.fn>) {
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 5000, interval: 50 });
}

/** 戻ったあと、通信のタイムアウト（8 秒）を待たずに取り直して、新しい問題が出ることを確かめる */
async function expectRefetchedQuickly(fetchMock: ReturnType<typeof vi.fn>) {
  await vi.waitFor(
    () => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(document.body.textContent).toContain("第 4 問");
    },
    { timeout: 1000, interval: 20 },
  );
}

// 2 回目の定期取得を最大 5 秒待つので、テストの上限は既定の 5 秒より長くする（遅い環境でも、待ちの失敗の文言で落ちるように）
describe("画面ロックや別のアプリから戻ったとき", { timeout: 10_000 }, () => {
  test("出題中: ロック前の取得が応答しないまま残っていても、戻った時点で取り直して新しい問題を出す", async () => {
    const { dispose, fetchMock } = await renderApp(scriptedFetch(questionState(3, 25_000), questionState(4, 28_000)));
    try {
      await waitForHangingPoll(fetchMock);
      expect(document.body.textContent).toContain("第 3 問");
      setVisibility("hidden");
      setVisibility("visible");
      await expectRefetchedQuickly(fetchMock);
    } finally {
      dispose();
    }
  });

  test("締切待ちの画面でも、戻った時点で取り直す", async () => {
    const { dispose, fetchMock } = await renderApp(scriptedFetch(answerWaitState(3), questionState(4, 28_000)));
    try {
      await waitForHangingPoll(fetchMock);
      expect(document.body.textContent).toContain("第 3 問の締切を待っています");
      setVisibility("hidden");
      setVisibility("visible");
      await expectRefetchedQuickly(fetchMock);
    } finally {
      dispose();
    }
  });

  test("前のページへの移動から戻した（bfcache）ときも取り直す", async () => {
    const { dispose, fetchMock } = await renderApp(scriptedFetch(questionState(3, 25_000), questionState(4, 28_000)));
    try {
      await waitForHangingPoll(fetchMock);
      const event = new window.Event("pageshow") as Event & { persisted?: boolean };
      Object.defineProperty(event, "persisted", { value: true });
      window.dispatchEvent(event);
      await expectRefetchedQuickly(fetchMock);
    } finally {
      dispose();
    }
  });

  test("隠れたときは取り直さない（戻ったときだけ）", async () => {
    const { dispose, fetchMock } = await renderApp(scriptedFetch(questionState(3, 25_000), questionState(4, 28_000)));
    try {
      await waitForHangingPoll(fetchMock);
      setVisibility("hidden");
      await sleep(300);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });
});
