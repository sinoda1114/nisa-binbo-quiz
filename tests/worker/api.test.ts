import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AdminStats, AnswerResponse, RankingView, StateView } from "../../src/shared/types";
import questions from "../../src/questions/questions.json";
import { RESET_ANSWER, JOIN_CODE, Player, adminRequest, finishSyncStep, insertTimedOutAnswer, moveSyncToFeedback, rewindDelivery, rewindSync, runRoom, setStatus, startQuiz, resetAll} from "./helpers";
import { START_DELAY_MS } from "../../src/worker/event-room";
import { EVENT_ID } from "../../src/worker/event-id";
import { applyOrder, shuffleOrder } from "../../src/worker/shuffle";

/** vitest.config.ts で結合テストへ入れる秘密の値と同じもの */
const TEST_SHUFFLE_SECRET = "test-shuffle-secret-0123456789abcdef";

const ALL_RIGHT = Array(10).fill(true);


type RoomAnswer = { ok: true; value: AnswerResponse & { clockNow?: number } } | { ok: false; error: "no-participant" | "not-current" };
type RoomInternals = {
  answer(pid: string, qid: string, displayIndex: number): Promise<RoomAnswer>;
  setStatus(status: "open" | "revealed"): Promise<{ ok: true; status: string } | { ok: false }>;
  next(pid: string, step: number): Promise<RoomAnswer | { ok: true; value: StateView & { clockNow: number } }>;
  reset(): Promise<void>;
  getState(pid: string | null): Promise<StateView & { clockNow: number }>;
  adminStats(): Promise<AdminStats>;
  ranking(pid: string): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
  start(): Promise<{ ok: true; status: string } | { ok: false }>;
};

function pidOf(state: DurableObjectState, nickname: string): string {
  const row = state.storage.sql.exec<{ pid: string }>("SELECT pid FROM participants WHERE nickname = ?", nickname).toArray()[0];
  if (!row) throw new Error("participant not found");
  return row.pid;
}

beforeEach(async () => {
  // 誤答のテストが残す永久カウント（リセット回答・PIN の累計）を分離する。残ると後のリセットが locked になる
  const { env } = await import("cloudflare:workers");
  await (env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(EVENT_ID)) as unknown as { testOnlyClearAdminAuth(): void }).testOnlyClearAdminAuth();
  const res = await resetAll();
  expect(res.status).toBe(200);
});

describe("参加", () => {
  test("受付前は新規参加できない（409）", async () => {
    const res = await new Player().join("たろう");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "not-open" });
  });

  test("受付中は参加でき、Cookie が発行され、練習問題から始まる", async () => {
    await setStatus("open");
    const p = new Player();
    const res = await p.join("たろう");
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toMatch(/pid=.+; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=Lax/);
    const joined = (await res.json()) as { state: StateView };
    expect(joined.state.phase).toBe("practice");
    expect(joined.state.question?.remainingMs).toBeGreaterThan(19_000);
    expect(joined.state.question?.remainingMs).toBeLessThanOrEqual(20_000);
    const s = await p.state();
    expect(s.phase).toBe("practice");
    expect(s.nickname).toBe("たろう");
    expect(s.question?.remainingMs).toBeLessThanOrEqual(20_000);
  });

  test("参加コードがない・違うと 403", async () => {
    await setStatus("open");
    expect((await new Player().join("たろう", "")).status).toBe(403);
    const res = await new Player().join("たろう", "wrong-code-0123456789abcdefghijk");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "bad-code" });
    expect((await new Player().post("/api/join", { nickname: "たろう" })).status).toBe(400);
  });

  test("使えない名前は 400", async () => {
    await setStatus("open");
    const res = await new Player().join("ta​ro");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid-name", reason: "invalid-char" });
  });

  test("未完走の人と同じ名前（全角・大文字の違いを含む）なら、同じ参加者として再入場できる", async () => {
    await setStatus("open");
    const first = new Player();
    await first.join("Taro");
    await first.play([true, true]);
    const again = new Player();
    const res = await again.join("ＴＡＲＯ", JOIN_CODE, true);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rejoined: boolean }).rejoined).toBe(true);
    const s = await again.state();
    expect(s.nickname).toBe("Taro");
    expect(s.questionNumber).toBe(3);
  });

  test("未完走の人と名前が重なっただけでは再入場せず、再入場を明示したときだけ同じ参加者になる", async () => {
    await setStatus("open");
    const first = new Player();
    await first.join("かぶり");
    const accidental = await new Player().join("かぶり");
    expect(accidental.status).toBe(409);
    expect(await accidental.json()).toEqual({ error: "name-taken" });
    const intentional = await new Player().join("かぶり", JOIN_CODE, true);
    expect(intentional.status).toBe(200);
    expect(((await intentional.json()) as { rejoined: boolean }).rejoined).toBe(true);
  });

  test("再入場を明示しても該当する名前がなければ、新規参加せず 409", async () => {
    await setStatus("open");
    const p = new Player();
    const res = await p.join("いない名前", JOIN_CODE, true);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "not-found" });
    expect(p.cookie).toBeNull();
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.participants).toBe(0);
  });

  test("完走した人への再入場と、有効な Cookie を持ったままの他人への再入場は拒否する", async () => {
    await setStatus("open");
    const done = new Player();
    const target = new Player();
    const other = new Player();
    await done.join("かんそうした");
    await target.join("のっとりたい");
    await other.join("べつのひと");
    await done.play(ALL_RIGHT);
    expect((await new Player().join("かんそうした", JOIN_CODE, true)).status).toBe(409);
    expect((await other.join("のっとりたい", JOIN_CODE, true)).status).toBe(409);
    expect((await other.state()).nickname).toBe("べつのひと");
  });

  test("完走した人の名前は使用中（409）", async () => {
    await setStatus("open");
    await new Player().join("はなこ").then(() => undefined);
    const done = new Player();
    await done.join("はなこ2");
    await done.play(ALL_RIGHT);
    const res = await new Player().join("はなこ2");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "name-taken" });
  });

  test("受付終了後は新規参加できないが、参加済みの人は続けられ、再入場もできる", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("じろう");
    await setStatus("closed");
    expect((await new Player().join("さぶろう")).status).toBe(409);
    expect((await p.state()).phase).toBe("practice");
    expect((await new Player().join("じろう", JOIN_CODE, true)).status).toBe(200);
  });

  test("練習中に Cookie を持ったまま別の名前で参加すると、同じ参加者の名前を直す", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("いちろう");
    const firstCookie = p.cookie;
    expect((await p.join("いちろう")).status).toBe(200);
    expect(p.cookie).toBe(firstCookie);
    const other = await p.join("にろう");
    expect(other.status).toBe(200);
    expect((await p.state()).nickname).toBe("にろう");
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.participants).toBe(1);
  });

  test("本番を 1 問でも答えた端末から、別の名前では参加できない（409 already-joined）", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("ごろう");
    await p.play([true]);
    const res = await p.join("ろくろう");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already-joined" });
    expect((await p.state()).nickname).toBe("ごろう");
  });

  test("本番 1 問目の配信後すぐ別名で参加し直しても、制限時間を巻き戻せない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("はやかえり");
    await p.next((await p.answerCurrent(true)).step);
    const res = await p.join("はやかえり二号");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already-joined" });
    expect((await p.state()).nickname).toBe("はやかえり");
  });

  test("時間切れが未確定でも、配信から猶予を過ぎていれば別の名前では参加できない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("じゅうろう");
    await p.next((await p.answerCurrent(true)).step);
    await rewindDelivery(34_000);
    const res = await p.join("じゅういちろう");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already-joined" });
    expect((await p.state()).nickname).toBe("じゅうろう");
  });

  test("再入場で pid を受け取った行は、別名での参加し直しで消えない", async () => {
    await setStatus("open");
    const victim = new Player();
    await victim.join("ひ被害");
    const attacker = new Player();
    expect((await attacker.join("ひ被害", JOIN_CODE, true)).status).toBe(200);
    const res = await attacker.join("ひ加害");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already-joined" });
    const victimState = await victim.state();
    expect(victimState.nickname).toBe("ひ被害");
    expect(victimState.phase).toBe("practice");
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.participants).toBe(1);
  });

  test("時間切れの確定と競合しても、猶予内に届いた回答は時間切れを上書きする", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("きょうそう");
    await startQuiz();
    const s = await p.state();
    expect(s.phase).toBe("question");
    const qid = s.question?.qid ?? "";
    await insertTimedOutAnswer("きょうそう", 0, qid);
    const q = questions.find((x) => x.id === qid);
    const right = s.question?.choices.indexOf(q?.choices[q.answerIndex] ?? "") ?? -1;
    const res = await p.answerJson(qid, right);
    expect(res.result).toBeNull();
    await moveSyncToFeedback();
    const fb = await p.state();
    expect(fb.lastResult?.correct).toBe(true);
    expect(fb.lastResult?.timedOut).toBe(false);
  });


  test("通信猶予の終わり際に届いた回答は正しく採点され、あとの時間切れ確定で上書きされない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("ぎりぎり2");
    await startQuiz();
    const st = await p.state();
    expect(st.phase).toBe("question");
    const qid = st.question?.qid ?? "";
    const q = questions.find((x) => x.id === qid);
    if (!q) throw new Error("unknown question");
    // 表示上の正解番号は、時刻を動かす前に取る（通信猶予をリクエストの実行時間に依存させない）
    const before = await p.state();
    const right = before.question?.choices.indexOf(q.choices[q.answerIndex]) ?? 0;
    // 受付時点で通信猶予に 500ms 残る時刻へ合わせて、同じコールバックの中でそのまま回答する。
    // 時刻の設定と受付が 1 回の同期的な処理なので、CI の負荷で受付時刻がずれない
    const res = await runRoom(async (instance, state) => {
      const room = instance as unknown as RoomInternals;
      state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'step_started_at'", String(Date.now() - 22_500));
      const result = await room.answer(pidOf(state, "ぎりぎり2"), qid, right);
      if (!result.ok) throw new Error("answer rejected");
      return result.value;
    });
    // 判定は締切まで隠れるので、応答の result は null。採点はストレージと公開後の判定で確かめる
    expect(res.result).toBeNull();
    // 判定の公開時刻を過ぎると、未回答者だけが時間切れとして確定する。受付済みの回答は INSERT OR IGNORE で残る
    await moveSyncToFeedback();
    const fb = await p.state();
    expect(fb.lastResult?.correct).toBe(true);
    expect(fb.lastResult?.timedOut).toBe(false);
    await adminRequest("/api/admin/stats");
    const row = await runRoom(async (_instance, state) => {
      const pid = pidOf(state, "ぎりぎり2");
      return state.storage.sql
        .exec<{ correct: number; timed_out: number }>("SELECT correct, timed_out FROM answers WHERE pid = ? AND q_index = 0", pid)
        .toArray()[0];
    });
    expect(row).toMatchObject({ correct: 1, timed_out: 0 });
  });


  test("通信猶予の間は、HTTP の回答応答も正誤を返さない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("ゆうよ");
    await startQuiz();
    const st = await p.state();
    const qid = st.question?.qid ?? "";
    const q = questions.find((x) => x.id === qid);
    if (!q) throw new Error("unknown question");
    const right = st.question?.choices.indexOf(q.choices[q.answerIndex]) ?? 0;
    // 20 秒の表示制限は過ぎたが通信猶予に 2.5 秒残る時点で、HTTP で答える。
    // Workers の Vitest では Worker も Durable Object もテストと同じ isolate で動き、Date を固定すると
    // Durable Object 内の Date.now も同じ値を返す。時計を止めてから絶対時刻で合わせるので、
    // 回答の往復に実時間がかかっても受付時刻は変わらず、通信猶予の窓への受付は決定的になる
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const frozen = Date.now();
      await runRoom(async (_instance, state) => {
        state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'step_started_at'", String(frozen - 20_500));
      });
      const res = await p.answerJson(qid, right);
      // 表示制限を過ぎても正誤は公開前なので、応答の result は null でなければならない。
      // 応答の state でも判定が隠れていることを確かめる（render が先に判定を入れる退行を検出する）
      expect(res.result).toBeNull();
      expect(res.state.phase).toBe("answer-wait");
      expect(res.state.lastResult).toBeNull();
      // 回答そのものは受け付けられ、判定の公開後には正しい判定が見える
      await moveSyncToFeedback();
      const fb = await p.state();
      expect(fb.lastResult?.correct).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });


  test("回答の受付から記録までが 1 回の同期処理で終わる（途中で他の処理が割り込めない）", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("どうき");
    await startQuiz();
    const st = await p.state();
    expect(st.phase).toBe("question");
    const qid = st.question?.qid ?? "";
    const written = await runRoom(async (instance, state) => {
      const room = instance as unknown as RoomInternals;
      const pid = pidOf(state, "どうき");
      // await する前に同期的に読む。応答を待つ前に行があれば、受付から記録までに await が無い証拠になる
      const pending = room.answer(pid, qid, 0);
      const syncRow = state.storage.sql
        .exec<{ n: number }>("SELECT COUNT(*) AS n FROM answers WHERE pid = ? AND q_index = 0", pid)
        .toArray()[0]?.n;
      const result = await pending;
      return { syncRow, ok: result.ok };
    });
    expect(written.syncRow).toBe(1);
    expect(written.ok).toBe(true);
  });


  test("同じ問題への再送は、問題が切り替わったあとも同じ判定を返す", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("さいそう");
    await startQuiz();
    const st = await p.state();
    const qid = st.question?.qid ?? "";
    const q = questions.find((x) => x.id === qid);
    if (!q) throw new Error("unknown question");
    const stateBefore = await p.state();
    const right = stateBefore.question?.choices.indexOf(q.choices[q.answerIndex]) ?? 0;
    // 締切前に答える（判定はまだ隠れる）
    const first = await p.answerJson(qid, right);
    expect(first.result).toBeNull();
    // 判定の公開と次の問題への切り替えを過ぎてから、同じ回答を再送する
    await finishSyncStep();
    const resend = await p.answerJson(qid, right);
    expect(resend.result?.correct).toBe(true);
    expect(resend.result?.timedOut).toBe(false);
    // もう一度送っても同じ判定が変わらない
    const again = await p.answerJson(qid, right);
    expect(again.result?.correct).toBe(true);
  });


  test("結果発表への切り替えと競合しても、発表前に届いた回答を記録する", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("はっぴょう");
    await startQuiz();
    const s = await p.state();
    expect(s.phase).toBe("question");
    const qid = s.question?.qid ?? "";
    const res = await runRoom(async (instance, state) => {
      const room = instance as unknown as RoomInternals;
      const pid = pidOf(state, "はっぴょう");
      const pending = room.answer(pid, qid, 0);
      const revealing = room.setStatus("revealed");
      const row = state.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'status'").toArray()[0];
      // 発表前に受け付けた回答の保存が終わるまで、結果発表は公開されない
      expect(row?.value).not.toBe("revealed");
      const result = await pending;
      await revealing;
      const stored = state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM answers WHERE pid = ? AND q_index = 0", pid).one().n;
      return { result, stored };
    });
    expect(res.result.ok).toBe(true);
    if (!res.result.ok) throw new Error("answer failed");
    expect(res.result.value.result).toBeNull();
    expect(res.stored).toBe(1);
  });


  test("締切の終わり際に届いた回答は、判定と順位に正しく反映される", async () => {
    await setStatus("open");
    const [a, b] = [new Player(), new Player()];
    await a.join("ぎりぎり3");
    await b.join("みている3");
    await startQuiz();
    const st = await a.state();
    const qid = st.question?.qid ?? "";
    const q = questions.find((x) => x.id === qid);
    if (!q) throw new Error("unknown question");
    // 表示上の正解番号は、時刻を動かす前に取る（通信猶予をリクエストの実行時間に依存させない）
    const before = await a.state();
    const right = before.question?.choices.indexOf(q.choices[q.answerIndex]) ?? 0;
    // 通信猶予に 500ms 残す時点で答える。時刻の設定と受付は 1 回の同期的な処理なので、CI の負荷で受付時刻がずれない
    await runRoom(async (instance, state) => {
      const room = instance as unknown as RoomInternals;
      state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'step_started_at'", String(Date.now() - 22_500));
      const result = await room.answer(pidOf(state, "ぎりぎり3"), qid, right);
      if (!result.ok) throw new Error("answer rejected");
    });
    // 判定の公開へ進める。終わり際の回答も正しく判定へ反映される
    await moveSyncToFeedback();
    const [fa, fb] = [await a.state(), await b.state()];
    expect(fa.phase).toBe("feedback");
    expect(fa.lastResult?.correct).toBe(true);
    expect(fa.lastResult?.timedOut).toBe(false);
    expect(fb.lastResult?.timedOut).toBe(true);
    // 段を終わらせ、状態の取得で次の段へ実際に進んだことを確かめる（SQL の参照だけでは進行が実行されない）
    await finishSyncStep();
    const advanced = await a.state();
    expect(advanced.phase).toBe("question");
    expect(advanced.question?.qid).not.toBe(qid);
    // 段の切り替えをまたいでも採点は変わらない
    const row = await runRoom(async (_instance, state) => {
      const pid = pidOf(state, "ぎりぎり3");
      return state.storage.sql
        .exec<{ correct: number; timed_out: number }>("SELECT correct, timed_out FROM answers WHERE pid = ? AND q_index = 0", pid)
        .toArray()[0];
    });
    expect(row).toMatchObject({ correct: 1, timed_out: 0 });
  });


  test("対象外の回答の処理中でも、現在の問題の時間切れ確定を飛ばさない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("さきよみ");
    await startQuiz();
    await p.state();
    const res = await runRoom(async (instance, state) => {
      const room = instance as unknown as RoomInternals;
      state.storage.sql.exec("UPDATE meta SET value = CAST(value AS INTEGER) - 33000 WHERE key = 'step_started_at'");
      const pending = room.answer(pidOf(state, "さきよみ"), questions[1].id, 0);
      await room.adminStats();
      const rows = state.storage.sql
        .exec<{ n: number }>("SELECT COUNT(*) AS n FROM answers WHERE pid = ? AND q_index = 0", pidOf(state, "さきよみ"))
        .one().n;
      const result = await pending;
      return { rows, result };
    });
    expect(res.rows).toBe(1);
    expect(res.result).toEqual({ ok: false, error: "not-current" });
  });

  test("締切後に届いた回答の処理中でも、公開済みの判定を締切待ちに戻さない", async () => {
    await setStatus("open");
    const [a, b] = [new Player(), new Player()];
    await a.join("おくれた");
    await b.join("みている");
    await startQuiz();
    const s = await a.state();
    const qid = s.question?.qid ?? "";
    const res = await runRoom(async (instance, state) => {
      const room = instance as unknown as RoomInternals;
      state.storage.sql.exec("UPDATE meta SET value = CAST(value AS INTEGER) - 33000 WHERE key = 'step_started_at'");
      const before = await room.getState(pidOf(state, "みている"));
      const pending = room.answer(pidOf(state, "おくれた"), qid, 0);
      const during = await room.getState(pidOf(state, "みている"));
      const answerResult = await pending;
      return { before, during, answerResult };
    });
    expect(res.before.phase).toBe("feedback");
    expect(res.during.phase).toBe("feedback");
    expect(res.during.lastResult?.timedOut).toBe(true);
    expect(res.answerResult.ok).toBe(true);
  });

  test("段の切り替わり直後に最初へ届いた回答でも、受信時点の新しい問題として受け付ける", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("さいしょ");
    await startQuiz();
    await p.state();
    await rewindSync(63_001);
    const res = await p.answer(questions[1].id, 0);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { state?: { questionNumber?: number | null; phase: string } };
    expect(body.state?.questionNumber).toBe(2);
  });

  test("旧・個別進行の本番回答が残る部屋では同期開始を拒否する", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("ふるいひと");
    await runRoom(async (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO answers (pid, q_index, qid, choice_index, correct, elapsed_ms, timed_out, answered_at) VALUES (?, 0, ?, 0, 1, 1000, 0, ?)",
        pidOf(state, "ふるいひと"),
        questions[0].id,
        Date.now(),
      );
    });
    const res = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "invalid-transition", reason: "stale-data" });
  });

  test("旧・個別進行で本番の配信時刻だけが残る部屋でも同期開始を拒否する", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("はいしんずみ");
    await runRoom(async (_instance, state) => {
      state.storage.sql.exec("UPDATE participants SET cursor = 1, delivered_at = ? WHERE pid = ?", Date.now(), pidOf(state, "はいしんずみ"));
    });
    const res = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(res.status).toBe(409);
  });

  test("本番の途中で結果発表しても、その問題の受付が終わっていなければ未回答の人を時間切れにしない", async () => {
    await setStatus("open");
    const [a, b] = [new Player(), new Player()];
    await a.join("こたえる");
    await b.join("こたえない2");
    await startQuiz();
    const st = await a.state();
    expect(st.phase).toBe("question");
    const qid = st.question?.qid ?? "";
    // 第 1 問の受付中（配信から 10 秒）に発表する
    await runRoom(async (_instance, state) => {
      state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'step_started_at'", String(Date.now() - 10_000));
    });
    const res = await adminRequest("/api/admin/status", { status: "revealed" });
    expect(res.status).toBe(200);
    const rows = await runRoom(async (_instance, state) => {
      const pid = pidOf(state, "こたえない2");
      return state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM answers WHERE pid = ?", pid).toArray()[0]?.n ?? 0;
    });
    expect(rows).toBe(0);
  });


  test("練習中に使用中の名前へ直そうとしても、元の参加者は消えず 409", async () => {
    await setStatus("open");
    const target = new Player();
    await target.join("ねらわれる");
    const p = new Player();
    await p.join("なおすまえ");
    const res = await p.join("ねらわれる");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "name-taken" });
    expect((await p.state()).nickname).toBe("なおすまえ");
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.participants).toBe(2);
  });

  test("受付終了後でも、練習中の参加者は未使用の名前に直せる", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("まちがい");
    await setStatus("closed");
    const res = await p.join("なおした");
    expect(res.status).toBe(200);
    expect((await p.state()).nickname).toBe("なおした");
  });

  test("照合キーが同じ表記ゆれの名前直しでも、表示名は新しい表記になる", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("Ｔａｒｏ");
    expect((await p.join("Taro")).status).toBe(200);
    expect((await p.state()).nickname).toBe("Taro");
  });

  test("結果発表後に使用中の名前で参加しても、参加者行は消えない", async () => {
    await setStatus("open");
    const target = new Player();
    await target.join("ひょうたん");
    const p = new Player();
    await p.join("れんしゅうちゅう");
    await setStatus("closed");
    await startQuiz();
    await setStatus("revealed");
    const res = await p.join("ひょうたん");
    expect(res.status).toBe(409);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.participants).toBe(2);
  });

  test("同じ Cookie の 2 つのタブで名前を直しても、参加者は二重に増えない", async () => {
    await setStatus("open");
    const firstTab = new Player();
    await firstTab.join("たぶもと");
    const secondTab = new Player();
    secondTab.cookie = firstTab.cookie;
    expect((await firstTab.join("たぶいち")).status).toBe(200);
    expect((await secondTab.join("たぶに")).status).toBe(200);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.participants).toBe(1);
    expect((await secondTab.state()).nickname).toBe("たぶに");
  });

  test("参加者数が上限に達すると、新規参加は 409（full）", async () => {
    await setStatus("open");
    for (let i = 0; i < 100; i++) expect((await new Player().join(`p${i}`)).status).toBe(200);
    const res = await new Player().join("おそい");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "full" });
  }, 20_000);

  test("Cookie なしで状態を見ると、受付中は lobby、受付終了後は closed", async () => {
    expect((await new Player().state()).phase).toBe("lobby");
    await setStatus("open");
    expect((await new Player().state()).phase).toBe("lobby");
    await setStatus("closed");
    expect((await new Player().state()).phase).toBe("closed");
  });

  test("未定義の API は JSON の 404 を返す", async () => {
    const res = await new Player().request("/api/no-such");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not-found" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  test("API 応答にはサーバー時刻のヘッダが付く", async () => {
    const before = Date.now();
    const res = await new Player().request("/api/state");
    const after = Date.now();
    const serverNow = Number(res.headers.get("X-Server-Now"));
    expect(Number.isFinite(serverNow)).toBe(true);
    expect(serverNow).toBeGreaterThanOrEqual(before - 1_000);
    expect(serverNow).toBeLessThanOrEqual(after + 1_000);
  });

  test("同じ出題では、サーバー時刻と残り時間を足した締切が変わらない", async () => {
    await setStatus("open");
    const p = new Player();
    const joinRes = await p.join("たろう");
    const joined = (await joinRes.json()) as { state: StateView };
    const joinDeadline = Number(joinRes.headers.get("X-Server-Now")) + (joined.state.question?.remainingMs ?? -1);
    const firstRes = await p.request("/api/state");
    const first = (await firstRes.json()) as StateView;
    await new Promise((resolve) => setTimeout(resolve, 100));
    const secondRes = await p.request("/api/state");
    const second = (await secondRes.json()) as StateView;
    const deadline = (res: Response, state: StateView) => Number(res.headers.get("X-Server-Now")) + (state.question?.remainingMs ?? -1);
    expect(first.question).not.toBeNull();
    expect(second.question?.qid).toBe(first.question?.qid);
    expect(deadline(secondRes, second)).toBe(deadline(firstRes, first));
    expect(deadline(firstRes, first)).toBe(joinDeadline);
  });

  test("改ざんした Cookie は参加者として扱わない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("しろう");
    p.cookie = `${p.cookie?.slice(0, -2)}xx`;
    expect((await p.state()).phase).toBe("lobby");
    expect((await p.answer("practice1", 0)).status).toBe(401);
  });
});

describe("出題と回答", () => {
  beforeEach(async () => {
    await setStatus("open");
  });

  test("出題中の応答に、正解の番号も解説も含まれない", async () => {
    const p = new Player();
    await p.join("みき");
    const raw = await (await p.request("/api/state")).text();
    expect(raw).not.toMatch(/answerIndex|explanation|correctText/);
  });

  test("練習問題は得点・順位に入らず、本番の 1 問目に進む", async () => {
    const p = new Player();
    await p.join("ゆう");
    const fb = await p.answerCurrent(true);
    expect(fb.phase).toBe("feedback");
    expect(fb.lastResult).toMatchObject({ qid: "practice1", isPractice: true, correct: true });
    const waiting = await p.next(fb.step);
    expect(waiting.phase).toBe("waiting-start");
    await startQuiz();
    const q1 = await p.state();
    expect(q1.phase).toBe("question");
    expect(q1.questionNumber).toBe(1);
    const end = await p.play(Array(10).fill(false));
    expect(end.summary?.score).toBe(0);
    expect(end.summary?.answers).toHaveLength(10);
  });

  test("選択肢の並びは、同じ人なら再読み込みしても変わらず、画面の番号から正しく採点される", async () => {
    const p = new Player();
    await p.join("けん");
    const a = await p.state();
    const b = await p.state();
    expect(b.question?.choices).toEqual(a.question?.choices);
    const fb = await p.answerCurrent(true);
    expect(fb.lastResult?.correct).toBe(true);
    expect(fb.lastResult?.chosenText).toBe(fb.lastResult?.correctText);
  });

  test("選択肢の並びは参加者ごとの鍵つきシャッフルどおりに並ぶ", async () => {
    const [x, y] = [new Player(), new Player()];
    await x.join("えま");
    await y.join("のあ");
    await startQuiz();
    const pids = await runRoom(async (_instance, state) => ({ x: pidOf(state, "えま"), y: pidOf(state, "のあ") }));
    for (let i = 0; i < 3; i++) {
      const [sx, sy] = [await x.state(), await y.state()];
      expect(sx.question?.qid).toBe(sy.question?.qid);
      const qid = sx.question?.qid ?? "";
      const source = questions.find((q) => q.id === qid);
      if (!source) throw new Error(`unknown qid ${qid}`);
      for (const [state, pid] of [[sx, pids.x], [sy, pids.y]] as const) {
        const order = await shuffleOrder(TEST_SHUFFLE_SECRET, pid, qid, source.choices.length);
        expect(state.question?.choices).toEqual(applyOrder(source.choices, order));
      }
      await finishSyncStep();
    }
  });

  test("同じ問題に 2 回答えても、最初の回答のまま変わらない", async () => {
    const p = new Player();
    await p.join("りく");
    const s = await p.state();
    const first = await p.answerJson(s.question?.qid ?? "", 0);
    const second = await p.answerJson(s.question?.qid ?? "", 1);
    expect(second.result).toEqual(first.result);
    expect(second.state.lastResult).toEqual(first.state.lastResult);
  });

  test("次の問題へ進んだ後に前の問題の回答が再送されても、その問題の判定を返す", async () => {
    const p = new Player();
    await p.join("さき");
    await startQuiz();
    const s = await p.state();
    const qid = s.question?.qid ?? "";
    const first = await p.answerJson(qid, 0);
    expect(first.result).toBeNull();
    await finishSyncStep();
    const current = await p.state();
    expect(current.question?.qid).toBe("q2");
    const again = await p.answerJson(qid, 2);
    expect(again.result?.qid).toBe(qid);
    expect(again.result).not.toBeNull();
    expect(again.state.question?.qid).toBe("q2");
  });

  test("本番前の「次へ」を 2 回送っても、待機画面までの 1 段しか進まない", async () => {
    const p = new Player();
    await p.join("そら");
    const fb = await p.answerCurrent(true);
    const a = await p.next(fb.step);
    const b = await p.next(fb.step);
    expect(a.phase).toBe("waiting-start");
    expect(b.phase).toBe("waiting-start");
    expect(b.questionNumber).toBeNull();
  });

  test("答える前に「次へ」を送っても進まない", async () => {
    const p = new Player();
    await p.join("はる");
    const s = await p.state();
    expect((await p.next(s.step)).phase).toBe("practice");
  });

  test("まだ出題していない先の問題には答えられない（409）", async () => {
    const p = new Player();
    await p.join("かい");
    expect((await p.answer("q3", 0)).status).toBe(409);
  });

  test("知らない問題 ID や範囲外の番号は 400", async () => {
    const p = new Player();
    await p.join("れん");
    expect((await p.answer("x1", 0)).status).toBe(400);
    expect((await p.answer("practice1", 4)).status).toBe(400);
    expect((await p.post("/api/answer", { qid: "practice1" })).status).toBe(400);
  });

  test("締切（20 秒）を過ぎても猶予の 3 秒以内なら回答は有効で、回答時間は 20 秒に丸める", async () => {
    const p = new Player();
    await p.join("ひな");
    await startQuiz();
    await rewindSync(21_000);
    await p.answerCurrent(true);
    await moveSyncToFeedback();
    const fb = await p.state();
    expect(fb.lastResult).toMatchObject({ correct: true, timedOut: false });
  });

  test("猶予も過ぎてから開き直すと、時間切れとして正解と解説が出る", async () => {
    const p = new Player();
    await p.join("いと");
    await startQuiz();
    await rewindSync(34_000);
    const s = await p.state();
    expect(s.phase).toBe("feedback");
    expect(s.lastResult).toMatchObject({ qid: "q1", correct: false, timedOut: true, chosenText: null });
    expect(s.lastResult?.correctText.length).toBeGreaterThan(0);
  });

  test("猶予を過ぎてから届いた回答は、時間切れとして記録する", async () => {
    const p = new Player();
    await p.join("つむぎ");
    await startQuiz();
    const s = await p.state();
    await rewindSync(34_000);
    const fb = await p.answerJson(s.question?.qid ?? "", 0);
    expect(fb.result).toMatchObject({ timedOut: true, correct: false });
  });

  test("再開すると、残り時間は流れ続けている", async () => {
    const p = new Player();
    await p.join("めい");
    await startQuiz();
    await p.state();
    await rewindSync(10_000);
    const s = await p.state();
    expect(s.question?.remainingMs).toBeLessThanOrEqual(20_000);
    expect(s.question?.remainingMs).toBeGreaterThan(8_000);
  });
});

describe("ランキング", () => {
  beforeEach(async () => {
    await setStatus("open");
  });

  test("5 問目の後に途中ランキング、9 問目の後に直前ランキングが出る", async () => {
    const p = new Player();
    await p.join("あおい");
    const r5 = await p.play([true, true, true, true, true]);
    expect(r5.phase).toBe("ranking");
    expect(r5.ranking?.checkpoint).toBe(5);
    const r9 = await p.play([true, true, true, true]);
    expect(r9.phase).toBe("ranking");
    expect(r9.ranking?.checkpoint).toBe(9);
  });

  test("途中ランキングは、同期している全員を時間切れ込みで並べ、自分の順位を返す", async () => {
    const [a, b, c] = [new Player(), new Player(), new Player()];
    await a.join("A");
    await b.join("B");
    await c.join("C");
    await startQuiz();
    for (let questionNumber = 1; questionNumber <= 5; questionNumber++) {
      await a.answerCurrent(true);
      if (questionNumber % 2 === 1) await b.answerCurrent(true);
      if (questionNumber === 1) await c.answerCurrent(true);
      await finishSyncStep();
    }
    const r = (await (await b.request("/api/ranking")).json()) as RankingView;
    expect(r.checkpoint).toBe(5);
    expect(r.summary.total).toBe(3);
    expect(r.summary.top.map((e) => e.nickname)).toEqual(["A", "B", "C"]);
    expect(r.summary.me).toMatchObject({ nickname: "B", rank: 2, score: 30, isMe: true });
    expect(JSON.stringify(r)).not.toMatch(/pid/);
  });

  test("問題の途中ではランキングを返さない（409）", async () => {
    const p = new Player();
    await p.join("D");
    expect((await p.request("/api/ranking")).status).toBe(409);
  });

  test("完走後は順位を出さず全問の正誤を返し、結果発表後は全員を含む最終順位に切り替わる", async () => {
    const [a, b] = [new Player(), new Player()];
    await a.join("E");
    await b.join("F");
    const done = await a.play([true, true, false, true, true, true, true, true, true, true]);
    expect(done.phase).toBe("waiting-reveal");
    expect(done.summary?.score).toBe(90);
    const third = done.summary?.answers[2];
    expect(third).toMatchObject({
      qid: "q3",
      outcome: "wrong",
      questionText: questions[2].text,
      correctText: questions[2].choices[questions[2].answerIndex],
    });
    expect(third?.chosenText).toEqual(expect.any(String));
    expect(third?.chosenText).not.toBe(questions[2].choices[questions[2].answerIndex]);
    // 発表前の完走の段では順位を返さない（開発者ツールで覗けないようにする）
    expect(done.ranking).toBeNull();
    expect((await a.request("/api/ranking")).status).toBe(409);
    await setStatus("revealed");
    const fa = await a.state();
    const fbState = await b.state();
    expect(fa.phase).toBe("result");
    expect(fbState.phase).toBe("result");
    expect(fa.ranking).toMatchObject({ final: true });
    expect(fa.ranking?.summary.total).toBe(2);
    expect(fbState.ranking?.summary.me).toMatchObject({ nickname: "F", rank: 2, score: 0 });
  });

  test("結果発表後は回答を受け付けない（記録が増えない）", async () => {
    const p = new Player();
    await p.join("G");
    await startQuiz();
    const s = await p.state();
    await setStatus("revealed");
    const after = await p.answerJson(s.question?.qid ?? "", 0);
    expect(after.result).toBeNull();
    expect(after.state.phase).toBe("result");
    expect(after.state.summary?.answers).toHaveLength(10);
    expect(after.state.summary?.answers.every((a) => a.outcome === "unanswered")).toBe(true);
  });

  test("最終結果の合計時間は、未回答を 20 秒とする最終順位の計算と一致する", async () => {
    const p = new Player();
    await p.join("T");
    await p.play([true]);
    await setStatus("revealed");
    const s = await p.state();
    expect(s.summary?.totalTimeMs).toBe(s.ranking?.summary.me?.totalTimeMs);
  });
});

describe("集計と最終順位", () => {
  beforeEach(async () => {
    await setStatus("open");
  });

  test("正答率の集計は、画面を開き直していない人の時間切れも数える", async () => {
    const [a, b] = [new Player(), new Player()];
    await a.join("K");
    await b.join("L");
    await startQuiz();
    await a.answerCurrent(true);
    // b は答えない。時間切れの確定処理は、このテストでは stats が最初に起こす
    await rewindSync(33_001);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.questions[0]).toEqual({ qid: "q1", answered: 2, correct: 1 });
  });

  test("結果発表の時点で締切を過ぎた問題は、本人が開き直さなくても時間切れとして最終順位に入る", async () => {
    const [a, b] = [new Player(), new Player()];
    await a.join("M");
    await b.join("N");
    await startQuiz();
    await a.answerCurrent(true);
    // b は答えない。時間切れの確定処理は、このテストでは結果発表が最初に起こす
    await rewindSync(33_001);
    await setStatus("revealed");
    const s = await a.state();
    expect(s.ranking?.summary.total).toBe(2);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.questions[0]).toEqual({ qid: "q1", answered: 2, correct: 1 });
  });

  test("最終結果の内訳には、答えていない問題も unanswered として全問ぶん入る", async () => {
    const p = new Player();
    await p.join("O");
    await p.play([true, false]);
    await setStatus("revealed");
    const s = await p.state();
    expect(s.summary?.answers.map((a) => a.outcome).slice(0, 4)).toEqual(["correct", "wrong", "unanswered", "unanswered"]);
  });

  test("名前を変えて参加し直す前の、本番を 1 問も答えていない行は最終順位に出ない", async () => {
    const p = new Player();
    await p.join("まちがい");
    await p.join("ただしい");
    await p.play([true]);
    await setStatus("revealed");
    const s = await p.state();
    expect(s.ranking?.summary.total).toBe(1);
    expect(s.ranking?.summary.top.map((e) => e.nickname)).toEqual(["ただしい"]);
  });
});

describe("管理", () => {
  test("トークンがない・違うと 403", async () => {
    expect((await adminRequest("/api/admin/stats", undefined, "")).status).toBe(403);
    expect((await adminRequest("/api/admin/stats", undefined, "wrong-token-0123456789abcdefghij")).status).toBe(403);
    expect((await adminRequest("/api/admin/status", { status: "open" }, "nope")).status).toBe(403);
  });

  test("参加者数と、段ごとの在席人数を返す", async () => {
    await setStatus("open");
    const [a, b] = [new Player(), new Player()];
    await a.join("H");
    await b.join("I");
    await b.play([true, true]);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats).toMatchObject({ eventStatus: "closed", participants: 2, finished: 0 });
    expect(stats.byStep.practice ?? 0).toBe(0);
    expect(stats.byStep.q3).toBe(2);
    expect(stats.questions).toHaveLength(10);
    expect(stats.questions.slice(0, 3)).toEqual([
      { qid: "q1", answered: 2, correct: 1 },
      { qid: "q2", answered: 2, correct: 1 },
      { qid: "q3", answered: 0, correct: 0 },
    ]);
    expect(JSON.stringify(stats.questions)).not.toMatch(/[HI]"/);
  });

  test("同期開始前に練習を終えた人は、第1問ではなく開始待ちとして集計する", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("まちぼうけ");
    const fb = await p.answerCurrent(true);
    await p.next(fb.step);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.byStep["waiting-start"]).toBe(1);
    expect(stats.byStep.q1).toBe(0);
  });

  test("同期開始は予告の時間を置いて始まり、予告中は問題の配信も回答の受付もない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("よこく");
    const res = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(res.status).toBe(200);
    const waiting = await p.state();
    expect(waiting.phase).toBe("waiting-start");
    expect(waiting.question).toBeNull();
    expect(waiting.startDelayMs).toBe(30_000);
    expect(waiting.nextChangeMs).toBeGreaterThan(0);
    expect(waiting.nextChangeMs).toBeLessThanOrEqual(START_DELAY_MS);
    // 開始前の回答は、この問題を今の問題として扱わない
    const early = await p.answer(questions[0].id, 0);
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: "not-current" });
    // 開始時刻に達すると全員に第 1 問が出る
    await rewindSync(START_DELAY_MS);
    const started = await p.state();
    expect(started.phase).toBe("question");
    expect(started.question?.qid).toBe(questions[0].id);
  });

  test("同期開始は実際の状態を返し、結果発表後の再送は拒否する", async () => {
    await setStatus("open");
    await new Player().join("かくにん");
    const first = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, eventStatus: "closed" });
    const again = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, eventStatus: "closed" });
    await rewindSync(START_DELAY_MS);
    await setStatus("revealed");
    const afterReveal = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(afterReveal.status).toBe(409);
  });

  test("受付前から結果発表へは飛べず、結果発表の後は戻せない（409）", async () => {
    expect((await adminRequest("/api/admin/status", { status: "revealed" })).status).toBe(409);
    await setStatus("open");
    await new Player().join("おくれない");
    expect((await adminRequest("/api/admin/status", { status: "revealed" })).status).toBe(409);
    await startQuiz();
    await setStatus("revealed");
    expect((await adminRequest("/api/admin/status", { status: "open" })).status).toBe(409);
  });

  test("名前を指定して参加者を 1 人消せる。いなければ 404", async () => {
    await setStatus("open");
    await new Player().join("あらし");
    expect((await adminRequest("/api/admin/remove", { nickname: "アラシ" })).status).toBe(404);
    expect((await adminRequest("/api/admin/remove", { nickname: "あらし" })).status).toBe(200);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.participants).toBe(0);
  });

  test("結果発表後は個別削除できず、確定した最終順位が変わらない", async () => {
    await setStatus("open");
    const [a, b] = [new Player(), new Player()];
    await a.join("さくら");
    await b.join("うめ");
    await a.play([true]);
    await b.play([false]);
    await setStatus("revealed");
    const before = (await a.state()).ranking;
    const res = await adminRequest("/api/admin/remove", { nickname: "さくら" });
    expect(res.status).toBe(409);
    expect((await a.state()).ranking).toEqual(before);
  });

  test("リセットは確認の文字列がないと受け付けず、あれば参加者も状態も消える", async () => {
    await setStatus("open");
    await new Player().join("J");
    expect((await adminRequest("/api/admin/reset", {})).status).toBe(400);
    expect((await resetAll()).status).toBe(200);
    const generation = ((await (await adminRequest("/api/admin/stats")).json()) as AdminStats).generation;
    expect((await adminRequest("/api/admin/reset", { confirm: "RESET", answer: "wrong", generation })).status).toBe(403);
    expect((await adminRequest("/api/admin/reset", { confirm: "RESET" } as never)).status).toBe(400);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats).toMatchObject({ eventStatus: "waiting", participants: 0 });
  });

  test("受付を再開すると世代が進み、古い世代のリセットは再開後の参加者を消せない", async () => {
    await setStatus("open");
    await new Player().join("ひとりめ");
    await setStatus("closed");
    const closedGeneration = ((await (await adminRequest("/api/admin/stats")).json()) as AdminStats).generation;
    // 受付を開き直すと参加者が増え得るので、世代が進む
    await setStatus("open");
    const reopenedGeneration = ((await (await adminRequest("/api/admin/stats")).json()) as AdminStats).generation;
    expect(reopenedGeneration).toBeGreaterThan(closedGeneration);
    await new Player().join("ふたりめ");
    // 受付を閉じた時点の世代で確かめたリセットは、再開後の参加者まで消せないよう拒否される
    const stale = await adminRequest("/api/admin/reset", { confirm: "RESET", answer: RESET_ANSWER, generation: closedGeneration });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: string }).error).toBe("stale-generation");
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.participants).toBe(2);
  });
});

describe("書き込みの保護", () => {
  test("同じサイトからでも、JSON 以外の形式の本文は 400", async () => {
    const p = new Player();
    const res = await p.request("/api/join", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ nickname: "x", code: "y" }),
    });
    expect(res.status).toBe(400);
  });

  test("application/json に派生型を足したメディアタイプは 400", async () => {
    await setStatus("open");
    const p = new Player();
    const res = await p.request("/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json-patch+json" },
      body: JSON.stringify({ nickname: "x", code: JOIN_CODE }),
    });
    expect(res.status).toBe(400);
  });

  test("Cookie の名前は __Host-pid", async () => {
    await setStatus("open");
    const res = await new Player().join("Q");
    expect(res.headers.get("Set-Cookie")).toMatch(/^__Host-pid=/);
  });

  test("API の応答はキャッシュさせない", async () => {
    const res = await new Player().request("/api/state");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  test("別のサイトからのフォーム送信は弾く", async () => {
    const { exports } = await import("cloudflare:workers");
    const res = await exports.default.fetch(
      new Request("https://quiz.example/api/join", {
        method: "POST",
        headers: { Origin: "https://evil.example", "Content-Type": "text/plain" },
        body: JSON.stringify({ nickname: "x" }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });
});
