import { exports } from "cloudflare:workers";
import practice from "../../src/questions/practice.json";
import questions from "../../src/questions/questions.json";
import type { AnswerResponse, StateView } from "../../src/shared/types";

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

  /** 練習を終え、本番を correctFlags のとおりに答え、ランキングも読み進める。答え終えた後のランキングでは止まる */
  async play(correctFlags: boolean[]): Promise<StateView> {
    let s = await this.state();
    let i = 0;
    while (s.phase !== "waiting-reveal" && s.phase !== "result") {
      if (s.phase === "practice") s = await this.answerCurrent(true);
      else if (s.phase === "question") {
        if (i >= correctFlags.length) return s;
        s = await this.answerCurrent(correctFlags[i++]);
      } else if (s.phase === "ranking" && i >= correctFlags.length) return s;
      else if (s.phase === "feedback" || s.phase === "ranking") s = await this.next(s.step);
      else throw new Error(`unexpected phase ${s.phase}`);
    }
    return s;
  }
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

export async function setStatus(status: "open" | "closed" | "revealed") {
  const res = await adminRequest("/api/admin/status", { status });
  if (!res.ok) throw new Error(`status ${status}: ${res.status}`);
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
