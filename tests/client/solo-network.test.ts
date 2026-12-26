import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(async () => { await GlobalRegistrator.register({ url: "https://quiz.example/solo" }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ""; });
afterAll(async () => { await GlobalRegistrator.unregister(); });

test("一人用の回答が応答しないときは打ち切り、締切後の判定へ進める", async () => {
  vi.useFakeTimers();
  let answerCalls = 0;
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/question/")) {
      return Promise.resolve({ ok: true, json: async () => ({ qid: "practice1", text: "練習問題", choices: ["あ", "い", "う", "え"] }) });
    }
    answerCalls += 1;
    if (answerCalls === 1) return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
    return Promise.resolve({ ok: true, json: async () => ({ qid: "practice1", isPractice: true, correct: false, timedOut: true, chosenText: null, correctText: "あ", explanation: "解説" }) });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
  const [{ render }, { createComponent }, { SoloApp }] = await Promise.all([import("solid-js/web"), import("solid-js"), import("../../src/client/SoloApp")]);
  const dispose = render(() => createComponent(SoloApp, {}), document.body);
  try {
    [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("練習を始める"))!.click();
    await vi.advanceTimersByTimeAsync(0);
    document.querySelector<HTMLButtonElement>(".btn-choice")!.click();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(document.body.textContent).toContain("回答を送信できませんでした");
    expect(document.querySelector<HTMLButtonElement>(".btn-choice")?.disabled).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(answerCalls).toBe(2);
    expect(document.querySelector(".stamp")?.textContent).toContain("時間切れ");
  } finally { dispose(); }
});

test.each([
  { pressedAt: 18_000, when: "締切と猶予を過ぎてから", retryByButton: true },
  { pressedAt: 13_000, when: "選択肢が押せなくなった猶予の間に", retryByButton: false },
])("時間内に押した答えの送信が $when 失敗しても、時間切れに変えず同じ答えを送る", async ({ pressedAt, retryByButton }) => {
  vi.useFakeTimers();
  const sent: { choice: string | null }[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/question/")) {
      return Promise.resolve({ ok: true, json: async () => ({ qid: "practice1", text: "練習問題", choices: ["あ", "い", "う", "え"] }) });
    }
    sent.push(JSON.parse(String(init?.body)));
    if (sent.length === 1) return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
    return Promise.resolve({ ok: true, json: async () => ({ qid: "practice1", isPractice: true, correct: true, timedOut: false, chosenText: "い", correctText: "い", explanation: "解説" }) });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
  const [{ render }, { createComponent }, { SoloApp }] = await Promise.all([import("solid-js/web"), import("solid-js"), import("../../src/client/SoloApp")]);
  const dispose = render(() => createComponent(SoloApp, {}), document.body);
  try {
    [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("練習を始める"))!.click();
    await vi.advanceTimersByTimeAsync(pressedAt);
    document.querySelectorAll<HTMLButtonElement>(".btn-choice")[1].click();
    await vi.advanceTimersByTimeAsync(8_000);
    if (retryByButton) [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("もう一度試す"))!.click();
    await vi.advanceTimersByTimeAsync(retryByButton ? 0 : 2_000);
    expect(sent.map((body) => body.choice)).toEqual(["い", "い"]);
    expect(document.querySelector(".stamp")?.textContent).toContain("正解");
  } finally { dispose(); }
});
