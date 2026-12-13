import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError, NetworkError, answer } from "../../src/client/api";
import {
  ANSWER_MIN_ATTEMPT_MS,
  ANSWER_RETRY_DELAY_MS,
  ANSWER_SEND_BUDGET_MS,
  isRetryableAnswerError,
  sendAnswerWithRetry,
} from "../../src/client/answer-retry";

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

const networkError = () => new NetworkError(new TypeError("Failed to fetch"));
const timeoutError = () => new DOMException("The operation was aborted.", "AbortError");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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
    ).rejects.toBeInstanceOf(NetworkError);
    // 残りが ANSWER_MIN_ATTEMPT_MS を切る送信は始めない（7.5 秒の送信が最後）
    expect(startedAt).toEqual(Array.from({ length: 16 }, (_, i) => i * 500));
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

  test("7 秒を過ぎてから通信が戻っても、8 秒までに残りがあれば送り直して受け付けられる", async () => {
    const clock = fakeClock();
    const startedAt: number[] = [];
    const timeouts: number[] = [];
    const result = await sendAnswerWithRetry(
      async (timeoutMs) => {
        startedAt.push(clock.now());
        timeouts.push(timeoutMs);
        // 7.2 秒で通信が戻る
        if (clock.now() < 7_200) throw networkError();
        return "受付済み";
      },
      clock,
    );
    expect(result).toBe("受付済み");
    expect(startedAt.at(-1)).toBe(7_500);
    expect(timeouts.at(-1)).toBe(ANSWER_SEND_BUDGET_MS - 7_500);
  });

  test("失敗に時間がかかったり、待ちのタイマーが遅れたりしても、7.2 秒で戻った通信で最後の送り直しが届く", async () => {
    const clock = fakeClock();
    const startedAt: number[] = [];
    const result = await sendAnswerWithRetry(
      async () => {
        startedAt.push(clock.now());
        if (clock.now() < 7_200) {
          // オフラインの失敗にも 1ms かかる
          clock.advance(1);
          throw networkError();
        }
        return "受付済み";
      },
      {
        now: clock.now,
        // タイマーは 0.5 秒の待ちを毎回 4ms 遅れて終える
        sleep: async (ms) => clock.advance(ms + 4),
      },
    );
    expect(result).toBe("受付済み");
    expect(startedAt.at(-1)).toBeGreaterThan(7_500);
  });

  test("残りが ANSWER_MIN_ATTEMPT_MS を切る送信は、ずれがあっても始めない", async () => {
    const clock = fakeClock();
    const timeouts: number[] = [];
    await expect(
      sendAnswerWithRetry(
        async (timeoutMs) => {
          timeouts.push(timeoutMs);
          clock.advance(1);
          throw networkError();
        },
        { now: clock.now, sleep: async (ms) => clock.advance(ms + 4) },
      ),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(Math.min(...timeouts)).toBeGreaterThanOrEqual(ANSWER_MIN_ATTEMPT_MS);
  });

  test("5xx が続くと、送り直しの待ちを 0.5 → 1 → 2 秒と延ばし、2 秒で頭打ちにする（揺らぎの真ん中）", async () => {
    const clock = fakeClock();
    const startedAt: number[] = [];
    await expect(
      sendAnswerWithRetry(
        async () => {
          startedAt.push(clock.now());
          throw new ApiError(500, "internal");
        },
        { ...clock, random: () => 0.5 },
      ),
    ).rejects.toBeInstanceOf(ApiError);
    // 0.5 秒おきなら 16 回送るところを 6 回に減らす
    expect(startedAt).toEqual([0, 500, 1_500, 3_500, 5_500, 7_500]);
  });

  test("5xx の送り直しの待ちには ±25% の揺らぎを入れ、全員が同じ拍子で送り直さないようにする", async () => {
    const waitsWith = async (random: number) => {
      const waits: number[] = [];
      let calls = 0;
      await sendAnswerWithRetry(
        async () => {
          calls += 1;
          if (calls < 3) throw new ApiError(503, "internal");
          return "受付済み";
        },
        { now: () => 0, sleep: async (ms) => void waits.push(ms), random: () => random },
      );
      return waits;
    };
    expect(await waitsWith(0)).toEqual([ANSWER_RETRY_DELAY_MS * 0.75, ANSWER_RETRY_DELAY_MS * 2 * 0.75]);
    expect(await waitsWith(0.999_999)).toEqual([expect.closeTo(ANSWER_RETRY_DELAY_MS * 1.25, 0), expect.closeTo(ANSWER_RETRY_DELAY_MS * 2 * 1.25, 0)]);
  });

  test("通信の失敗（NetworkError）は、サーバーに負荷を掛けないので 0.5 秒おきのまま送り直す", async () => {
    const waits: number[] = [];
    let calls = 0;
    await sendAnswerWithRetry(
      async () => {
        calls += 1;
        if (calls < 4) throw networkError();
        return "受付済み";
      },
      { now: () => 0, sleep: async (ms) => void waits.push(ms), random: () => 0 },
    );
    expect(waits).toEqual([ANSWER_RETRY_DELAY_MS, ANSWER_RETRY_DELAY_MS, ANSWER_RETRY_DELAY_MS]);
  });

  test("送り直す前の待ちが延びて（画面ロックなど）残りが足りなくなったら、送らずに直前の失敗を返す", async () => {
    const clock = fakeClock();
    const startedAt: number[] = [];
    const failure = networkError();
    await expect(
      sendAnswerWithRetry(
        async () => {
          startedAt.push(clock.now());
          throw failure;
        },
        {
          now: clock.now,
          // 0.5 秒のはずの待ちが、タイマーの停止で 9 秒かかった
          sleep: async () => {
            clock.advance(9_000);
          },
        },
      ),
    ).rejects.toBe(failure);
    expect(startedAt).toEqual([0]);
  });

  test("送り直す前の待ちが延びても、残りが ANSWER_MIN_ATTEMPT_MS 以上あれば、その残りを上限に送る", async () => {
    const clock = fakeClock();
    const timeouts: number[] = [];
    const result = await sendAnswerWithRetry(
      async (timeoutMs) => {
        timeouts.push(timeoutMs);
        if (timeouts.length === 1) throw networkError();
        return "受付済み";
      },
      {
        now: clock.now,
        sleep: async () => {
          clock.advance(ANSWER_SEND_BUDGET_MS - ANSWER_MIN_ATTEMPT_MS);
        },
      },
    );
    expect(result).toBe("受付済み");
    expect(timeouts).toEqual([ANSWER_SEND_BUDGET_MS, ANSWER_MIN_ATTEMPT_MS]);
  });

  test.each([
    ["応答の本文が JSON でない", new SyntaxError("Unexpected token '<'")],
    ["想定外の例外", new Error("unexpected")],
    ["8 秒の打ち切り", new DOMException("The operation was aborted.", "AbortError")],
  ])("送り直しの対象は通信の失敗と 5xx だけ（%s は送り直さない）", async (_label, failure) => {
    const clock = fakeClock();
    let calls = 0;
    await expect(
      sendAnswerWithRetry(async () => {
        calls += 1;
        throw failure;
      }, clock),
    ).rejects.toBe(failure);
    expect(calls).toBe(1);
  });

  test("isRetryableAnswerError は TypeError と ApiError の 5xx だけを送り直しの対象にする", () => {
    expect(isRetryableAnswerError(networkError())).toBe(true);
    // fetch の外で起きた TypeError（本文の読み取りの失敗など）は通信の失敗とみなさない
    expect(isRetryableAnswerError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isRetryableAnswerError(new ApiError(500, "internal"))).toBe(true);
    expect(isRetryableAnswerError(new ApiError(503, "internal"))).toBe(true);
    expect(isRetryableAnswerError(new ApiError(409, "not-current"))).toBe(false);
    expect(isRetryableAnswerError(new SyntaxError("bad json"))).toBe(false);
    expect(isRetryableAnswerError("string")).toBe(false);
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
    ).rejects.toBeInstanceOf(NetworkError);
    expect(calls).toBe(1);
  });

  test("実際の待ち（既定の sleep）は、中断されたらすぐ終わる", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      let calls = 0;
      const sending = sendAnswerWithRetry(
        async () => {
          calls += 1;
          throw networkError();
        },
        { signal: controller.signal },
      );
      const settled = expect(sending).rejects.toBeInstanceOf(NetworkError);
      await vi.advanceTimersByTimeAsync(50);
      controller.abort();
      // 0.5 秒の待ちのタイマーを進めなくても終わり、待ちのタイマーも残さない
      await settled;
      expect(calls).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("既定の時計は端末のスリープ中も進む Date.now()。待ちの間に 9 秒眠ったら、送らずに直前の失敗を返す", async () => {
    let wall = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    // performance.now() はスリープ中に止まる環境を再現する（進めない）
    vi.spyOn(performance, "now").mockReturnValue(0);
    let calls = 0;
    const failure = networkError();
    await expect(
      sendAnswerWithRetry(
        async () => {
          calls += 1;
          throw failure;
        },
        {
          sleep: async () => {
            wall += 9_000;
          },
        },
      ),
    ).rejects.toBe(failure);
    expect(calls).toBe(1);
  });
});

describe("api.answer の失敗の種類", () => {
  test("5xx は本文の到着を待たずに ApiError を返す（送り直しの判断を遅らせない）", async () => {
    const response = { ok: false, status: 503, headers: new Headers(), body: null, json: () => new Promise(() => {}) };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(response)));
    const error = await answer("q1", 0, 1_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(503);
    expect(isRetryableAnswerError(error)).toBe(true);
  });

  test("4xx は本文の code を読む（締切後の not-current を見分ける）", async () => {
    const response = { ok: false, status: 409, headers: new Headers(), body: null, json: () => Promise.resolve({ error: "not-current" }) };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(response)));
    const error = await answer("q1", 0, 1_000).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 409, code: "not-current" });
  });

  test("fetch 自体が失敗したら NetworkError に包む（送り直しの対象）", async () => {
    const cause = new TypeError("Failed to fetch");
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(cause)));
    const error = await answer("q1", 0, 1_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).cause).toBe(cause);
    expect(isRetryableAnswerError(error)).toBe(true);
  });

  test("応答の後で本文の読み取りが TypeError で失敗しても、NetworkError にはしない（送り直さない）", async () => {
    const decodeFailure = new TypeError("Decoding failed");
    const response = { ok: true, status: 200, headers: new Headers(), json: () => Promise.reject(decodeFailure) };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(response)));
    const error = await answer("q1", 0, 1_000).catch((e: unknown) => e);
    expect(error).toBe(decodeFailure);
    expect(isRetryableAnswerError(error)).toBe(false);
  });
});
