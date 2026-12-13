import type { AnswerResponse, StateView } from "../shared/types";
import { remainingAtArrival, serverClockOffset } from "./ui-logic";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly reason?: string,
    message = "API request failed",
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * fetch 自体が失敗した（電波の切り替わりやオフラインで応答が来なかった）ことを示す。
 * 応答を受け取った後の本文の読み取りの失敗（同じ TypeError のことがある）と区別するために包む
 */
export class NetworkError extends Error {
  constructor(readonly cause: TypeError) {
    super(cause.message);
    this.name = "NetworkError";
  }
}

let clockOffset: number | null = null;

function adjustRemainingWithServerClock(value: unknown, serverNow: number, clientNow: number): void {
  if (clockOffset === null) return;
  const offset = clockOffset;
  const adjust = (state: unknown) => {
    if (!state || typeof state !== "object") return;
    const nextChange = (state as { nextChangeMs?: unknown }).nextChangeMs;
    if (typeof nextChange === "number") {
      (state as { nextChangeMs: number }).nextChangeMs = remainingAtArrival(serverNow, nextChange, clientNow, offset);
    }
    const question = (state as { question?: unknown }).question;
    if (!question || typeof question !== "object") return;
    const remaining = (question as { remainingMs?: unknown }).remainingMs;
    if (typeof remaining === "number") {
      (question as { remainingMs: number }).remainingMs = remainingAtArrival(serverNow, remaining, clientNow, offset);
    }
  };
  adjust(value);
  adjust((value as { state?: unknown } | null)?.state);
}

/** 1 回の通信を待つ上限。回答を送り直すときは、押してからの残り時間を上限に渡す（answer-retry.ts） */
const REQUEST_TIMEOUT_MS = 8000;

interface RequestOptions {
  /** この 1 回を待つ上限 */
  timeoutMs?: number;
  /**
   * 5xx では本文を読まずに ApiError を投げる。本文の配信が止まっても、送り直しの判断を打ち切りまで遅らせないため。
   * 5xx の本文の code を画面で使わない API（回答）だけで使う
   */
  statusOnlyOn5xx?: boolean;
}

async function request<T>(path: string, init?: RequestInit & { signal?: AbortSignal }, options: RequestOptions = {}): Promise<T> {
  const { timeoutMs = REQUEST_TIMEOUT_MS, statusOnlyOn5xx = false } = options;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const outer = init?.signal;
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", () => controller.abort(), { once: true });
  }
  try {
    const res = await fetch(path, { ...init, signal: controller.signal }).catch((error: unknown) => {
      // 打ち切り（AbortError の DOMException）はそのまま投げる。送り直しの対象にしない
      throw error instanceof TypeError ? new NetworkError(error) : error;
    });
    if (statusOnlyOn5xx && res.status >= 500) {
      // 読まない本文の受信をやめる。失敗しても判定は変わらないので待たない
      res.body?.cancel().catch(() => {});
      throw new ApiError(res.status, "internal");
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; reason?: string } | null;
      throw new ApiError(res.status, body?.error ?? "internal", body?.reason);
    }
    const body = (await res.json()) as T;
    const serverNowHeader = res.headers.get("X-Server-Now");
    const serverNow = serverNowHeader === null || serverNowHeader.trim() === "" ? Number.NaN : Number(serverNowHeader);
    if (Number.isFinite(serverNow)) {
      const clientNow = performance.now();
      clockOffset = serverClockOffset(clockOffset, serverNow, clientNow);
      adjustRemainingWithServerClock(body, serverNow, clientNow);
    }
    return body;
  } finally {
    clearTimeout(timeout);
  }
}

function post<T>(path: string, body: unknown, options?: RequestOptions): Promise<T> {
  return request<T>(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    options,
  );
}

export function getState(signal?: AbortSignal): Promise<StateView> {
  return request<StateView>("/api/state", { signal });
}

export function join(nickname: string, code: string, rejoin: boolean): Promise<{ rejoined: boolean; state: StateView }> {
  return post("/api/join", { nickname, code, rejoin });
}

/** timeoutMs はこの 1 回を待つ上限。送り直しは呼び出し側（answer-retry.ts）が行う */
export function answer(qid: string, choiceIndex: number, timeoutMs?: number): Promise<AnswerResponse> {
  return post("/api/answer", { qid, choiceIndex }, { timeoutMs, statusOnlyOn5xx: true });
}

export function next(step: number): Promise<StateView> {
  return post("/api/next", { step });
}
