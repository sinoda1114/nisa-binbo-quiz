import { exports } from "cloudflare:workers";
import practice from "../../src/questions/practice.json";
import questions from "../../src/questions/questions.json";
import type { AnswerResponse, StateView } from "../../src/shared/types";
import { FEEDBACK_MS, RANKING_MS, START_DELAY_MS } from "../../src/worker/event-room";
import { GRACE_MS, TIME_LIMIT_MS } from "../../src/worker/scoring";
import { stepAt } from "../../src/worker/steps";

export const RESET_ANSWER = "test-reset-answer";
export const ADMIN_TOKEN = "test-admin-token-0123456789abcdef";
export const JOIN_CODE = "test-join-code-0123456789abcdefgh";
const ORIGIN = "https://quiz.example";

const ALL = [...practice, ...questions];

/** 参加者 1 人ぶんのブラウザ。Cookie を覚えて送り返す */
export class Player {
  cookie: string | null = null;

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookie) headers.set("Cookie", this.cookie);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    headers.set("Origin", ORIGIN);
    const res = await exports.default.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }));
    const setCookie = res.headers.get("Set-Cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0];
    return res;
  }

  post(path: string, body: unknown) {
    return this.request(path, { method: "POST", body: JSON.stringify(body) });
  }

  async join(nickname: string, code = JOIN_CODE, rejoin = false) {
    return this.post("/api/join", { nickname, code, ...(rejoin ? { rejoin: true } : {}) });
  }

  async state(): Promise<StateView> {
    return (await (await this.request("/api/state")).json()) as StateView;
  }

  async answer(qid: string, choiceIndex: number) {
    return this.post("/api/answer", { qid, choiceIndex });
  }

  async answerJson(qid: string, choiceIndex: number): Promise<AnswerResponse> {
    return (await (await this.answer(qid, choiceIndex)).json()) as AnswerResponse;
  }

  async next(step: number): Promise<StateView> {
    return (await (await this.post("/api/next", { step })).json()) as StateView;
  }

  /** 今の問題に答える。correct なら正解の文面の位置を、そうでなければ別の位置を押す */
  async answerCurrent(correct: boolean): Promise<StateView> {
    const s = await this.state();
    if (!s.question) throw new Error(`no question in phase ${s.phase}`);
    const q = ALL.find((x) => x.id === s.question?.qid);
    if (!q) throw new Error("unknown question");
    const right = s.question.choices.indexOf(q.choices[q.answerIndex]);
    const index = correct ? right : (right + 1) % 4;
    return (await this.answerJson(s.question.qid, index)).state;
  }

  /** 練習を終え、同期クイズを correctFlags のとおりに答える。時間はテスト用に進める。答え終えた後のランキングでは止まる */
  async play(correctFlags: boolean[]): Promise<StateView> {
    let s = await this.state();
    let i = 0;
    while (s.phase !== "waiting-reveal" && s.phase !== "result") {
      if (s.phase === "practice") {
        s = await this.answerCurrent(true);
      } else if (s.phase === "feedback" && s.lastResult?.isPractice) {
        s = await this.next(s.step);
      } else if (s.phase === "waiting-start") {
        await startQuiz();
        s = await this.state();
      } else if (s.phase === "question") {
        if (i >= correctFlags.length) return s;
        s = await this.answerCurrent(correctFlags[i++]);
      } else if (s.phase === "answer-wait" || s.phase === "feedback") {
        // 進行の確認だけなら判定画面で止まる必要はない。1 段まとめて終わらせて次の問題へ進める
        await finishSyncStep();
        s = await this.state();
      } else if (s.phase === "ranking") {
        if (i >= correctFlags.length) return s;
        await finishSyncStep();
        s = await this.state();
      } else {
        throw new Error(`unexpected phase ${s.phase}`);
      }
    }
    return s;
  }
}

/** Durable Object の中で、回答と割り込みの順序を決定的に再現する */
export async function runRoom<T>(f: (instance: unknown, state: DurableObjectState) => Promise<T>): Promise<T> {
  const { env } = await import("cloudflare:workers");
  const { runInDurableObject } = await import("cloudflare:test");
  const { EVENT_ID } = await import("../../src/worker/event-id");
  const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID));
  return runInDurableObject(stub, f);
}

/** Durable Object の起き直し（デプロイやシークレットの更新で起きる）。メモリ上の状態はすべて失われ、ストレージだけが残る */
export async function evictRoom(): Promise<void> {
  const { env } = await import("cloudflare:workers");
  const { evictDurableObject } = await import("cloudflare:test");
  const { EVENT_ID } = await import("../../src/worker/event-id");
  await evictDurableObject(env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID)));
}

export async function adminRequest(path: string, body?: unknown, token = ADMIN_TOKEN): Promise<Response> {
  const headers = new Headers({ Authorization: `Bearer ${token}`, Origin: ORIGIN });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return exports.default.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

/** 現在の世代を確かめてから消す。テスト間の分離に使う */
export async function resetAll(token?: string): Promise<Response> {
  const statsRes = await adminRequest("/api/admin/stats", undefined, token);
  const stats = (await statsRes.json()) as { generation: number };
  return adminRequest("/api/admin/reset", { confirm: "RESET", answer: RESET_ANSWER, generation: stats.generation }, token);
}

export async function setStatus(status: "open" | "closed" | "revealed") {
  const res = await adminRequest("/api/admin/status", { status });
  if (!res.ok) throw new Error(`status ${status}: ${res.status}`);
}

export async function startQuiz() {
  const res = await adminRequest("/api/admin/start", { confirm: "START" });
  if (!res.ok) throw new Error(`start: ${res.status}`);
  // テストでは開始予告の時間を巻き戻し、即座に開始済みの状態にする。
  // すでに進行中なら開始時刻は過去なので、条件つきの更新は効かず時計を壊さない
  const { env } = await import("cloudflare:workers");
  const { runInDurableObject } = await import("cloudflare:test");
  const { EVENT_ID } = await import("../../src/worker/event-id");
  const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID));
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.sql.exec(
      "UPDATE meta SET value = CAST(value AS INTEGER) - ? WHERE key = 'step_started_at' AND CAST(value AS INTEGER) > ?",
      START_DELAY_MS,
      Date.now(),
    );
  });
}

async function shiftSyncStart(calculate: (step: number, now: number) => number) {
  const { env } = await import("cloudflare:workers");
  const { runInDurableObject } = await import("cloudflare:test");
  const { EVENT_ID } = await import("../../src/worker/event-id");
  const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID));
  await runInDurableObject(stub, (_instance, state) => {
    const step = Number(state.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'quiz_step'").toArray()[0]?.value);
    if (!Number.isInteger(step)) throw new Error("quiz has not started");
    state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'step_started_at'", String(calculate(step, Date.now())));
  });
}

/** 同期の段の開始時刻を ms だけ過去にずらす（時計を進めたのと同じ） */
export async function rewindSync(ms: number) {
  const { env } = await import("cloudflare:workers");
  const { runInDurableObject } = await import("cloudflare:test");
  const { EVENT_ID } = await import("../../src/worker/event-id");
  const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID));
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.sql.exec("UPDATE meta SET value = CAST(value AS INTEGER) - ? WHERE key = 'step_started_at'", ms);
  });
}

/** 現在の同期問題を、ちょうど回答受付の終わった時刻まで進める（判定はまだ画面に残る） */
export async function moveSyncToFeedback() {
  await shiftSyncStart((_step, now) => now - TIME_LIMIT_MS - GRACE_MS);
}

/** 現在の同期の段を、ちょうど終わる時刻まで進める。次の state 取得で次の段へ進む */
export async function finishSyncStep() {
  await shiftSyncStart((step, now) => {
    const s = stepAt(step);
    const duration = s.kind === "question" ? TIME_LIMIT_MS + GRACE_MS + FEEDBACK_MS : s.kind === "ranking" ? RANKING_MS : 0;
    if (!duration) throw new Error(`cannot finish step ${step}`);
    return now - duration;
  });
}

/** 配信時刻を ms だけ過去にずらす（時計を進めたのと同じ。締切と時間切れの確認に使う） */
export async function rewindDelivery(ms: number) {
  const { env } = await import("cloudflare:workers");
  const { runInDurableObject } = await import("cloudflare:test");
  const { EVENT_ID } = await import("../../src/worker/event-id");
  const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID));
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.sql.exec("UPDATE participants SET delivered_at = delivered_at - ? WHERE delivered_at IS NOT NULL", ms);
  });
}

/** テスト用に時間切れの回答を直接入れる（時間切れの確定と回答処理の競合を再現する） */
export async function insertTimedOutAnswer(nickname: string, qIndex: number, qid: string) {
  const { env } = await import("cloudflare:workers");
  const { runInDurableObject } = await import("cloudflare:test");
  const { EVENT_ID } = await import("../../src/worker/event-id");
  const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID));
  await runInDurableObject(stub, (_instance, state) => {
    const row = state.storage.sql.exec<{ pid: string }>("SELECT pid FROM participants WHERE nickname = ?", nickname).toArray()[0];
    if (!row) throw new Error("participant not found");
    state.storage.sql.exec(
      "INSERT INTO answers (pid, q_index, qid, choice_index, correct, elapsed_ms, timed_out, answered_at) VALUES (?, ?, ?, NULL, 0, 30000, 1, ?)",
      row.pid,
      qIndex,
      qid,
      Date.now(),
    );
  });
}
