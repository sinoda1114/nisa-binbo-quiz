import { describe, expect, test } from "vitest";
import { ApiError } from "../../src/client/api";
import { ANSWER_RETRY_DELAY_MS, ANSWER_SEND_BUDGET_MS, sendAnswerWithRetry } from "../../src/client/answer-retry";

/** 時計を進めるだけの偽の時計。送信にかかった時間と、送り直す前の待ちを、実時間を使わずに再現する */
function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

const networkError = () => new TypeError("Failed to fetch");
const timeoutError = () => new DOMException("The operation was aborted.", "AbortError");

describe("回答の自動再送", () => {
  test("通信の失敗で送れなかったら、同じ送信をもう一度行い、その応答を返す", async () => {
    const clock = fakeClock();
    let calls = 0;
    const result = await sendAnswerWithRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw networkError();
        return "受付済み";
      },
      clock,
    );
    expect(result).toBe("受付済み");
    expect(calls).toBe(2);
  });

  test("サーバーの 5xx は送り直す", async () => {
    const clock = fakeClock();
    let calls = 0;
    const result = await sendAnswerWithRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new ApiError(500, "internal");
        return "受付済み";
      },
      clock,
    );
    expect(result).toBe("受付済み");
    expect(calls).toBe(2);
  });

  test.each([
    ["締切後", 409, "not-current"],
    ["Cookie 切れ", 401, "no-participant"],
    ["本文の不正", 400, "invalid-request"],
  ])("4xx（%s）は送り直しても結果が変わらないので、その失敗をそのまま返す", async (_label, status, code) => {
    const clock = fakeClock();
    let calls = 0;
    const failure = new ApiError(status, code);
    await expect(
      sendAnswerWithRetry(async () => {
        calls += 1;
        throw failure;
      }, clock),
    ).rejects.toBe(failure);
    expect(calls).toBe(1);
  });

  test("1 回目は 8 秒まで待ち、応答が来ないまま打ち切ったら送り直さずに失敗を返す（遅い通信の応答を途中で見切らない）", async () => {
    const clock = fakeClock();
    const timeouts: number[] = [];
    await expect(
      sendAnswerWithRetry(async (timeoutMs) => {
        timeouts.push(timeoutMs);
        clock.advance(timeoutMs);
        throw timeoutError();
      }, clock),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(timeouts).toEqual([ANSWER_SEND_BUDGET_MS]);
    expect(clock.now()).toBe(ANSWER_SEND_BUDGET_MS);
  });

  test("途中で失敗したら、押してから 8 秒までの残りを上限に送り直す", async () => {
    const clock = fakeClock();
    const timeouts: number[] = [];
    await expect(
      sendAnswerWithRetry(async (timeoutMs) => {
        timeouts.push(timeoutMs);
        if (timeouts.length === 1) {
          // 3 秒たって接続が切れた
          clock.advance(3_000);
          throw networkError();
        }
        clock.advance(timeoutMs);
        throw timeoutError();
      }, clock),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(timeouts).toEqual([ANSWER_SEND_BUDGET_MS, ANSWER_SEND_BUDGET_MS - 3_000 - ANSWER_RETRY_DELAY_MS]);
    expect(clock.now()).toBe(ANSWER_SEND_BUDGET_MS);
  });

  test("すぐ失敗する通信（端末がオフライン）では、0.5 秒おきに送り直し、8 秒を使い切る前に失敗を返す", async () => {
    const clock = fakeClock();
    const startedAt: number[] = [];
    await expect(
      sendAnswerWithRetry(async () => {
        startedAt.push(clock.now());
        throw networkError();
      }, clock),
    ).rejects.toBeInstanceOf(TypeError);
    // 残りが 1 秒を切る送信は始めない（7 秒の送信が最後）
    expect(startedAt).toEqual(Array.from({ length: 15 }, (_, i) => i * 500));
  });

  test("途中で通信が戻れば、その時点の送信で受け付けられる", async () => {
    const clock = fakeClock();
    const startedAt: number[] = [];
    const result = await sendAnswerWithRetry(
      async () => {
        startedAt.push(clock.now());
        // 2.2 秒で通信が戻る
        if (clock.now() < 2_200) throw networkError();
        return "受付済み";
      },
      clock,
    );
    expect(result).toBe("受付済み");
    expect(startedAt).toEqual([0, 500, 1_000, 1_500, 2_000, 2_500]);
  });

  test("画面が閉じて中断されたら、送り直さずに失敗を返す", async () => {
    const clock = fakeClock();
    const controller = new AbortController();
    let calls = 0;
    const failure = networkError();
    await expect(
      sendAnswerWithRetry(
        async () => {
          calls += 1;
          controller.abort();
          throw failure;
        },
        { ...clock, signal: controller.signal },
      ),
    ).rejects.toBe(failure);
    expect(calls).toBe(1);
  });

  test("送り直す前の待ちの間に中断されたら、次の送信をしない", async () => {
    const clock = fakeClock();
    const controller = new AbortController();
    let calls = 0;
    await expect(
      sendAnswerWithRetry(
        async () => {
          calls += 1;
          throw networkError();
        },
        {
          now: clock.now,
          signal: controller.signal,
          sleep: async (ms) => {
            clock.advance(ms);
            controller.abort();
          },
        },
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(calls).toBe(1);
  });

  test("実際の待ち（既定の sleep）は、中断されたらすぐ終わる", async () => {
    const controller = new AbortController();
    let calls = 0;
    const startedAt = performance.now();
    const sending = sendAnswerWithRetry(
      async () => {
        calls += 1;
        throw networkError();
      },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 50);
    await expect(sending).rejects.toBeInstanceOf(TypeError);
    expect(calls).toBe(1);
    // 0.5 秒の待ちを最後まで待たずに終わる
    expect(performance.now() - startedAt).toBeLessThan(ANSWER_RETRY_DELAY_MS);
  });
});
