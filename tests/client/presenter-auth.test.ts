import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(async () => { await GlobalRegistrator.register({ url: "https://quiz.example/presenter" }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ""; });
afterAll(async () => { await GlobalRegistrator.unregister(); });

async function renderPresenter(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
  const [{ render }, { createComponent }, { PresenterApp }] = await Promise.all([import("solid-js/web"), import("solid-js"), import("../../src/client/PresenterApp")]);
  const dispose = render(() => createComponent(PresenterApp, {}), document.body);
  await vi.advanceTimersByTimeAsync(0);
  return dispose;
}

function enterToken(token: string) {
  const input = document.querySelector("input")!;
  input.value = token;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function okWaiting() {
  return { ok: true, json: async () => ({ participants: 2, answered: 0, state: { phase: "waiting-start" } }) };
}

test("セッションが無くても管理トークンを入力して進行画面を開ける", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: "forbidden" }) })
    .mockResolvedValue({ ok: true, json: async () => ({ participants: 2, answered: 0, state: { phase: "waiting-start" } }) });
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
  const [{ render }, { createComponent }, { PresenterApp }] = await Promise.all([import("solid-js/web"), import("solid-js"), import("../../src/client/PresenterApp")]);
  const dispose = render(() => createComponent(PresenterApp, {}), document.body);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const input = document.querySelector("input")!;
    input.value = "12345678901234567890123456789012";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("クイズ開始を待っています");
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer 12345678901234567890123456789012");
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("Bearer 12345678901234567890123456789012");
  } finally { dispose(); }
});

test("認証済みの長いトークンでは 503 の後も自動で再接続する", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: "forbidden" }) })
    .mockResolvedValueOnce(okWaiting())
    .mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValue(okWaiting());
  const dispose = await renderPresenter(fetchMock);
  try {
    enterToken("12345678901234567890123456789012");
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("クイズ開始を待っています");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(document.querySelector("form")).toBeNull();
    expect(document.body.textContent).toContain("自動で再接続");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(document.body.textContent).toContain("クイズ開始を待っています");
    expect(fetchMock.mock.calls[3][1].headers.Authorization).toBe("Bearer 12345678901234567890123456789012");
  } finally { dispose(); }
});

test("初回の PIN 認証が通信障害で失敗したときは PIN を自動再送しない", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: "forbidden" }) })
    .mockResolvedValueOnce({ ok: false, status: 503 });
  const dispose = await renderPresenter(fetchMock);
  try {
    enterToken("12345678");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(document.querySelector("form")).not.toBeNull();
  } finally { dispose(); }
});

test("遅れて届いた問題は通信にかかった時間を差し引いて秒数を表示する", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn(() => new Promise((resolve) => {
    setTimeout(() => resolve({ ok: true, json: async () => ({
      participants: 2, answered: 0,
      state: { phase: "question", questionNumber: 1, totalQuestions: 10, step: 1,
        question: { qid: "q1", text: "問題", choices: ["あ", "い", "う", "え"], remainingMs: 10_000 }, nextChangeMs: 13_000 },
    }) }), 3_500);
  }));
  const dispose = await renderPresenter(fetchMock);
  try {
    await vi.advanceTimersByTimeAsync(3_500);
    expect(document.querySelector(".count-number")?.textContent).toBe("7");
  } finally { dispose(); }
});

test("次の取得が速ければ、最初に短く見積もった残り時間を修正する", async () => {
  vi.useFakeTimers();
  const question = (remainingMs: number) => ({ ok: true, json: async () => ({
    participants: 2, answered: 0,
    state: { phase: "question", questionNumber: 1, totalQuestions: 10, step: 1,
      question: { qid: "q1", text: "問題", choices: ["あ", "い", "う", "え"], remainingMs }, nextChangeMs: remainingMs + 3_000 },
  }) });
  const fetchMock = vi.fn()
    .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(question(10_000)), 3_500)))
    .mockResolvedValue(question(8_500));
  const dispose = await renderPresenter(fetchMock);
  try {
    await vi.advanceTimersByTimeAsync(3_500);
    expect(document.querySelector(".count-number")?.textContent).toBe("7");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(document.querySelector(".count-number")?.textContent).toBe("9");
  } finally { dispose(); }
});

test("判定中も、次の取得で残り時間の見積もりを修正する", async () => {
  vi.useFakeTimers();
  const feedback = (nextChangeMs: number) => ({ ok: true, json: async () => ({
    participants: 2, answered: 1,
    state: { phase: "feedback", questionNumber: 1, totalQuestions: 10, step: 1, nextChangeMs,
      lastResult: { qid: "q1", isPractice: false, correct: false, timedOut: true, chosenText: null, correctText: "あ", explanation: "解説" } },
  }) });
  const fetchMock = vi.fn()
    .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(feedback(10_000)), 3_500)))
    .mockResolvedValue(feedback(8_500));
  const dispose = await renderPresenter(fetchMock);
  try {
    await vi.advanceTimersByTimeAsync(3_500);
    expect(document.querySelector(".advance-count-number")?.textContent).toBe("7");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(document.querySelector(".advance-count-number")?.textContent).toBe("9");
  } finally { dispose(); }
});

test("PIN が永久に止まっているときは、非常用トークンを案内する", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: "forbidden" }) })
    .mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "pin-retired" }) });
  const dispose = await renderPresenter(fetchMock);
  try {
    expect(document.body.textContent).toContain("管理トークンを入力してください");
    enterToken("48207315");
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("非常用トークンを入力してください");
  } finally { dispose(); }
});
