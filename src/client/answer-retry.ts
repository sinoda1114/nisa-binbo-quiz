import { ApiError, NetworkError } from "./api";

/** 押してから失敗の案内を出すまでの上限。送り直しを入れる前の、1 回の送信の打ち切り（8 秒）と同じにする */
export const ANSWER_SEND_BUDGET_MS = 8_000;
/** 失敗してから送り直すまでの待ち。通信の失敗ではこのまま、5xx では回を追って延ばす */
export const ANSWER_RETRY_DELAY_MS = 500;
/** 5xx が続いたときの待ちの上限 */
export const ANSWER_SERVER_ERROR_MAX_DELAY_MS = 2_000;
/** 5xx の待ちに掛ける揺らぎの幅（±25%） */
export const ANSWER_SERVER_ERROR_JITTER = 0.25;
/**
 * 残りがこれより短ければ、送り直さずに失敗を返す（届く見込みの薄い短すぎる送信はしない）。
 * 送り直しの待ち（0.5 秒）より短くして、失敗にかかる時間やタイマーの遅れで送信の時刻が後ろへずれても、
 * 7.5 秒前後の最後の送り直しを落とさない
 */
export const ANSWER_MIN_ATTEMPT_MS = 250;

export interface AnswerRetryOptions {
  /** 画面が閉じたときなどに中断する。中断後は送り直さない（送信中の 1 回はそのまま終わらせる） */
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** 0 以上 1 未満の乱数。5xx の待ちの揺らぎに使う（テストで固定する） */
  random?: () => number;
}

/**
 * 送り直してよい失敗か。通信の失敗（fetch 自体の失敗を api.ts が包んだ NetworkError）とサーバーの 5xx だけを送り直す。
 * 4xx（締切後の not-current など）は送り直しても結果が変わらない。応答の本文が読めない（SyntaxError や本文の TypeError）などの
 * 想定外の失敗と、8 秒の打ち切り（AbortError）も送り直さない
 */
export function isRetryableAnswerError(error: unknown): boolean {
  if (error instanceof ApiError) return error.status >= 500;
  return error instanceof NetworkError;
}

/**
 * 押してからの経過時間を測る既定の時計。performance.now() は端末のスリープ中に止まる環境があるので、
 * スリープ中も進む Date.now() でも測り、長いほうを採る（端末の時刻が巻き戻っても、経過を短く見積もらない）
 */
function elapsedSince(): () => number {
  const wallStart = Date.now();
  const monoStart = performance.now();
  return () => Math.max(Date.now() - wallStart, performance.now() - monoStart);
}

/** 渡された時計（テスト用）で経過時間を測る */
function elapsedOn(now: () => number): () => number {
  const startedAt = now();
  return () => now() - startedAt;
}

/**
 * 次の送り直しまでの待ち。通信の失敗（オフライン）はサーバーに届いていないので、復帰にすぐ気づけるよう 0.5 秒おきのままにする。
 * 5xx はサーバーが苦しいことがあり、会場の全員がほぼ同時に押すので、続くたびに倍へ延ばし（2 秒で頭打ち）、
 * 揺らぎを入れて送り直しの拍子をばらす
 */
function retryDelay(error: unknown, serverErrors: number, random: () => number): number {
  if (!(error instanceof ApiError)) return ANSWER_RETRY_DELAY_MS;
  const base = Math.min(ANSWER_RETRY_DELAY_MS * 2 ** (serverErrors - 1), ANSWER_SERVER_ERROR_MAX_DELAY_MS);
  return base * (1 - ANSWER_SERVER_ERROR_JITTER + 2 * ANSWER_SERVER_ERROR_JITTER * random());
}

/** 待つ。中断されたら、待ち時間の途中でもすぐ終わる */
function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * 回答を送る。通信の失敗（電波の切り替わりやオフライン）やサーバーの 5xx ですぐに失敗したら、
 * 押してから ANSWER_SEND_BUDGET_MS の間、同じ内容を送り直す（待ちは retryDelay）。
 * 1 回の送信は残りの時間いっぱいまで待つ。遅い通信の応答を途中で見切ると、待てば受け付けられた回答まで失敗にしてしまうため。
 * サーバーは同じ問題への 2 件目以降で記録を変えないので（仕様書 §4）、前の送信が実は届いていても二重にはならない。
 * send には、その 1 回を待つ上限（ミリ秒）を渡す
 */
export async function sendAnswerWithRetry<T>(send: (timeoutMs: number) => Promise<T>, options: AnswerRetryOptions = {}): Promise<T> {
  const sleep = options.sleep ?? sleepUnlessAborted;
  const elapsed = options.now ? elapsedOn(options.now) : elapsedSince();
  const random = options.random ?? Math.random;
  const remaining = () => ANSWER_SEND_BUDGET_MS - elapsed();
  let serverErrors = 0;
  for (;;) {
    try {
      return await send(remaining());
    } catch (error) {
      if (options.signal?.aborted || !isRetryableAnswerError(error)) throw error;
      if (error instanceof ApiError) serverErrors += 1;
      const delay = retryDelay(error, serverErrors, random);
      if (remaining() - delay < ANSWER_MIN_ATTEMPT_MS) throw error;
      await sleep(delay, options.signal);
      // 待ちは画面ロックなどで予定より延びることがある。待った後の残りでもう一度確かめる
      if (options.signal?.aborted || remaining() < ANSWER_MIN_ATTEMPT_MS) throw error;
    }
  }
}
