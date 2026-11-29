import type { AnswerResponse, StateView } from "../shared/types";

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

function compensateNetworkDelay(value: unknown, roundTripMs: number): void {
  const adjust = (state: unknown) => {
    if (!state || typeof state !== "object") return;
    const question = (state as { question?: unknown }).question;
    if (!question || typeof question !== "object") return;
    const remaining = (question as { remainingMs?: unknown }).remainingMs;
    if (typeof remaining !== "number") return;
    // 応答が端末へ届くまでに進んだ時間を引く。往復のちょうど半分とは限らないが、引かないより締切に近い
    (question as { remainingMs: number }).remainingMs = Math.max(0, remaining - Math.min(1000, Math.round(roundTripMs / 2)));
  };
  adjust(value);
  adjust((value as { state?: unknown } | null)?.state);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const startedAt = performance.now();
  try {
    const res = await fetch(path, { ...init, signal: controller.signal });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; reason?: string } | null;
      throw new ApiError(res.status, body?.error ?? "internal", body?.reason);
    }
    const body = (await res.json()) as T;
    compensateNetworkDelay(body, performance.now() - startedAt);
    return body;
  } finally {
    clearTimeout(timeout);
  }
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function getState(): Promise<StateView> {
  return request<StateView>("/api/state");
}

export function join(nickname: string, code: string, rejoin: boolean): Promise<{ rejoined: boolean; state: StateView }> {
  return post("/api/join", { nickname, code, rejoin });
}

export function answer(qid: string, choiceIndex: number): Promise<AnswerResponse> {
  return post("/api/answer", { qid, choiceIndex });
}

export function next(step: number): Promise<StateView> {
  return post("/api/next", { step });
}
