import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { StateView } from "../../src/shared/types";

beforeAll(async () => {
  await GlobalRegistrator.register({ url: "https://quiz.example/" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "visibilityState");
  document.body.innerHTML = "";
  window.sessionStorage.clear();
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const SEND_FAILED = "回答を送信できませんでした";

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
  return { ok: true, status: 200, json: async () => body, headers: { get: () => null } } as unknown as Response;
}

function apiError(status: number, error: string): Response {
  return { ok: false, status, json: async () => ({ error }), headers: { get: () => null } } as unknown as Response;
}

/** 応答しないまま残る送信。打ち切られたときだけ失敗する（届いたかどうか分からないまま接続が詰まった状態） */
function hanging(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
}

const networkFailure = () => Promise.reject(new TypeError("Failed to fetch"));

type AnswerReply = (init?: RequestInit) => Promise<Response>;

/**
 * /api/state は今の状態（最初は第 3 問の出題中）を返し、/api/answer は replies を順に使う（最後の 1 つは使い回す）。
 * 回答が受け付けられたら、状態取得も締切待ちを返す
 */
function scriptedFetch(replies: AnswerReply[]) {
  const answers: { body: unknown; at: number }[] = [];
  let current: StateView = questionState(3, 25_000);
  const impl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (String(input).endsWith("/api/answer")) {
      answers.push({ body: JSON.parse(String(init?.body)), at: performance.now() });
      const reply = replies[Math.min(answers.length - 1, replies.length - 1)];
      return reply(init).then((res) => {
        if (res.ok) current = answerWaitState(3);
        return res;
      });
    }
    return Promise.resolve(ok(current));
  };
  return {
    impl,
    answers,
    /** 次の状態取得から返す状態を変える */
    serverMovesTo(state: StateView) {
      current = state;
    },
  };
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
  return { dispose };
}

function choiceButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>(".btn-choice")];
}

async function pressChoice(text: string): Promise<number> {
  await vi.waitFor(() => expect(choiceButtons()).toHaveLength(4), { timeout: 3000, interval: 20 });
  const button = choiceButtons().find((b) => b.textContent?.includes(text));
  if (!button) throw new Error(`選択肢「${text}」が見つかりません`);
  const pressedAt = performance.now();
  button.click();
  return pressedAt;
}

/** 画面ロックから戻ったときと同じく、すぐに状態を取り直させる */
function refreshNow() {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  document.dispatchEvent(new window.Event("visibilitychange"));
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  document.dispatchEvent(new window.Event("visibilitychange"));
}

const sameAnswer = { qid: "q3", choiceIndex: 2 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("回答の送信に失敗したときの自動再送", () => {
  test("通信の失敗で送れなかった回答は、同じ答えで自動で送り直し、締切待ちへ進む", async () => {
    const script = scriptedFetch([networkFailure, () => Promise.resolve(ok({ result: null, state: answerWaitState(3) }))]);
    const { dispose } = await renderApp(script.impl);
    try {
      await pressChoice("う");
      await vi.waitFor(() => expect(document.body.textContent).toContain("第 3 問の締切を待っています"), { timeout: 3000, interval: 20 });
      expect(script.answers.map((a) => a.body)).toEqual([sameAnswer, sameAnswer]);
      expect(document.body.textContent).not.toContain(SEND_FAILED);
    } finally {
      dispose();
    }
  });

  test("締切後（409 not-current）の失敗は送り直さず、締め切りの案内を出す", async () => {
    const script = scriptedFetch([() => Promise.resolve(apiError(409, "not-current"))]);
    const { dispose } = await renderApp(script.impl);
    try {
      await pressChoice("う");
      await vi.waitFor(() => expect(document.body.textContent).toContain("この問題は締め切られました"), { timeout: 3000, interval: 20 });
      await sleep(1_000);
      expect(script.answers).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  test(
    "応答が来ないときは 8 秒後に同じ答えだけを押し直せる",
    { timeout: 20_000 },
    async () => {
      const script = scriptedFetch([hanging]);
      const { dispose } = await renderApp(script.impl);
      try {
        const pressedAt = await pressChoice("う");
        await vi.waitFor(() => expect(document.body.textContent).toContain(SEND_FAILED), { timeout: 15_000, interval: 50 });
        const shownAfter = performance.now() - pressedAt;
        expect(shownAfter).toBeGreaterThanOrEqual(7_900);
        expect(shownAfter).toBeLessThan(11_000);
        expect(script.answers.map((a) => a.body)).toEqual([sameAnswer]);
        expect(choiceButtons().map((button) => button.disabled)).toEqual([true, true, false, true]);
        expect(document.body.textContent).toContain("同じ答えをもう一度押してください");
      } finally {
        dispose();
      }
    },
  );

  test("通信失敗後に再読み込みしても、同じ問題は最初の答えだけを再送する", async () => {
    const script = scriptedFetch([
      () => Promise.resolve(apiError(400, "invalid-request")),
      () => Promise.resolve(ok({ result: null, state: { ...answerWaitState(3), submittedChoiceText: "う" } })),
    ]);
    const first = await renderApp(script.impl);
    try {
      await pressChoice("う");
      await vi.waitFor(() => expect(document.body.textContent).toContain(SEND_FAILED));
      expect(choiceButtons().map((button) => button.disabled)).toEqual([true, true, false, true]);
    } finally { first.dispose(); }
    document.body.innerHTML = "";
    const second = await renderApp(script.impl);
    try {
      await vi.waitFor(() => expect(choiceButtons()).toHaveLength(4));
      expect(choiceButtons().map((button) => button.disabled)).toEqual([true, true, false, true]);
      choiceButtons()[0].click();
      expect(script.answers).toHaveLength(1);
      choiceButtons()[2].click();
      await vi.waitFor(() => expect(document.body.textContent).toContain("受け付けた答え: う"));
      expect(script.answers.map((a) => a.body)).toEqual([sameAnswer, sameAnswer]);
    } finally { second.dispose(); }
  });

  test.each([
    { change: "選択肢の並び", nickname: "たろう", choices: ["え", "う", "い", "あ"] },
    { change: "名前", nickname: "はなこ", choices: ["あ", "い", "う", "え"] },
  ])("画面を開いたまま別の参加に替わり $change が変わったら、前の選択で固定しない", async ({ nickname, choices }) => {
    const script = scriptedFetch([() => Promise.resolve(apiError(400, "invalid-request"))]);
    const { dispose } = await renderApp(script.impl);
    try {
      await pressChoice("う");
      await vi.waitFor(() => expect(document.body.textContent).toContain(SEND_FAILED));
      const next = questionState(3, 25_000);
      script.serverMovesTo({ ...next, nickname, question: { ...next.question!, choices } });
      refreshNow();
      await vi.waitFor(() => expect(choiceButtons().map((button) => button.disabled)).toEqual([false, false, false, false]));
      expect(choiceButtons()[0].textContent).toContain(choices[0]);
      expect(document.body.textContent).not.toContain(SEND_FAILED);
    } finally { dispose(); }
  });

  test("別タブですでに答えていた場合は、サーバーが受け付けた答えを表示する", async () => {
    const script = scriptedFetch([
      () => Promise.resolve(ok({ result: null, state: { ...answerWaitState(3), submittedChoiceText: "あ" } })),
    ]);
    const { dispose } = await renderApp(script.impl);
    try {
      await pressChoice("う");
      await vi.waitFor(() => expect(document.body.textContent).toContain("受け付けた答え: あ"));
    } finally { dispose(); }
  });

  test("通信猶予中に受け付けた答えも集計中の画面に表示する", async () => {
    const script = scriptedFetch([
      () => Promise.resolve(ok({ result: null, state: { ...answerWaitState(3), nextChangeMs: 2_000, submittedChoiceText: "あ" } })),
    ]);
    const { dispose } = await renderApp(script.impl);
    try {
      await pressChoice("う");
      await vi.waitFor(() => expect(document.querySelector(".advance-label")?.textContent).toBe("回答を集計しています"));
      expect(document.body.textContent).toContain("受け付けた答え: あ");
    } finally { dispose(); }
  });

  test("送り直す前の待ちの間に、状態取得で締切待ちへ進んだら（回答は届いていた）送り直さない", async () => {
    const script = scriptedFetch([networkFailure]);
    const { dispose } = await renderApp(script.impl);
    try {
      await pressChoice("う");
      // 回答はサーバーに届いて記録されたが、応答の途中で接続が切れた。すぐの取り直しで締切待ちになる
      script.serverMovesTo(answerWaitState(3));
      refreshNow();
      await vi.waitFor(() => expect(document.body.textContent).toContain("第 3 問の締切を待っています"), { timeout: 3000, interval: 20 });
      await sleep(1_500);
      expect(script.answers).toHaveLength(1);
      expect(document.body.textContent).not.toContain(SEND_FAILED);
    } finally {
      dispose();
    }
  });

  test("送り直す前の待ちの間に次の問題へ進んだら、前の問題の答えは送り直さず、次の問題に失敗の案内も出さない", async () => {
    const script = scriptedFetch([networkFailure]);
    const { dispose } = await renderApp(script.impl);
    try {
      await pressChoice("う");
      // 画面ロックの間に締切・判定が過ぎ、戻ったときにはもう第 4 問だった
      script.serverMovesTo(questionState(4, 25_000));
      refreshNow();
      await vi.waitFor(() => expect(document.body.textContent).toContain("第4問の問題文"), { timeout: 3000, interval: 20 });
      await sleep(1_500);
      expect(script.answers).toHaveLength(1);
      expect(document.body.textContent).not.toContain(SEND_FAILED);
      expect(choiceButtons().every((b) => !b.disabled)).toBe(true);
    } finally {
      dispose();
    }
  });
});
