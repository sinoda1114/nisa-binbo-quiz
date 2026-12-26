import type { Answer, EventStatus } from "../shared/types";

/**
 * Durable Object の SQLite の形。1 イベント = 1 インスタンスなので、全参加者がこの 3 表に入る。
 * 得点は保存せず、answers から都度計算する（不整合を避ける。仕様書 §2.2）。
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS participants (
  pid TEXT PRIMARY KEY,
  nickname TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  joined_at INTEGER NOT NULL,
  cursor INTEGER NOT NULL DEFAULT 0,
  delivered_at INTEGER,
  finished_at INTEGER,
  rejoined_at INTEGER
);
CREATE TABLE IF NOT EXISTS answers (
  pid TEXT NOT NULL REFERENCES participants(pid),
  q_index INTEGER NOT NULL,
  qid TEXT NOT NULL,
  choice_index INTEGER,
  correct INTEGER NOT NULL,
  elapsed_ms INTEGER NOT NULL,
  timed_out INTEGER NOT NULL,
  answered_at INTEGER NOT NULL,
  PRIMARY KEY (pid, q_index)
);
`;

/** 練習問題の q_index（本番は 0〜9） */
export const PRACTICE_INDEX = -1;

const EVENT_STATUSES: readonly EventStatus[] = ["waiting", "open", "closed", "revealed"];

export interface ParticipantRow {
  pid: string;
  nickname: string;
  cursor: number;
  deliveredAt: number | null;
  finishedAt: number | null;
  rejoinedAt: number | null;
}

type ParticipantSql = {
  pid: string;
  nickname: string;
  cursor: number;
  delivered_at: number | null;
  finished_at: number | null;
  rejoined_at: number | null;
};

type AnswerSql = {
  pid: string;
  q_index: number;
  qid: string;
  choice_index: number | null;
  correct: number;
  elapsed_ms: number;
  timed_out: number;
};

function toParticipant(r: ParticipantSql): ParticipantRow {
  return {
    pid: r.pid,
    nickname: r.nickname,
    cursor: r.cursor,
    deliveredAt: r.delivered_at,
    finishedAt: r.finished_at,
    rejoinedAt: r.rejoined_at,
  };
}

function toAnswer(r: AnswerSql): Answer {
  return {
    qid: r.qid,
    choiceIndex: r.choice_index,
    correct: r.correct === 1,
    elapsedMs: r.elapsed_ms,
    timedOut: r.timed_out === 1,
  };
}

/** SQL の読み書きだけを受け持つ。呼び出しはすべて同期なので、1 つのメソッドの途中に他のリクエストが割り込まない */
export class RoomStore {
  constructor(private readonly sql: SqlStorage) {}

  ensureSchema(): void {
    this.sql.exec(SCHEMA);
    // 既存の Durable Object にあとから列を足す。CREATE TABLE IF NOT EXISTS だけでは既存の表に入らない
    const columns = this.sql.exec<{ name: string }>("PRAGMA table_info(participants)").toArray().map((c) => c.name);
    if (!columns.includes("rejoined_at")) this.sql.exec("ALTER TABLE participants ADD COLUMN rejoined_at INTEGER");
  }

  status(): EventStatus {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'status'").toArray()[0];
    const value = row?.value as EventStatus | undefined;
    return value && EVENT_STATUSES.includes(value) ? value : "waiting";
  }

  setStatus(status: EventStatus): void {
    this.sql.exec("INSERT INTO meta (key, value) VALUES ('status', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", status);
  }

  metaValue(key: string): string | null {
    return this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]?.value ?? null;
  }

  setMetaValue(key: string, value: string): void {
    this.sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }

  /** 認証記録（admin-auth:）以外のイベント行だけを消す。認証行には触れないので、途中で止まってもロックは残る */
  deleteEventRows(keepMetaPrefix: string): void {
    this.sql.exec("DELETE FROM answers");
    this.sql.exec("DELETE FROM participants");
    // LIKE のワイルドカードや大小文字の揺れを避けるため、先頭からの一致で確実に比べる
    this.sql.exec("DELETE FROM meta WHERE substr(key, 1, ?) != ?", keepMetaPrefix.length, keepMetaPrefix);
  }

  deleteMetaPrefix(prefix: string): void {
    this.sql.exec("DELETE FROM meta WHERE substr(key, 1, ?) = ?", prefix.length, prefix);
  }

  deleteMetaValue(key: string): void {
    this.sql.exec("DELETE FROM meta WHERE key = ?", key);
  }

  metaEntries(prefix: string): { key: string; value: string }[] {
    return this.sql.exec<{ key: string; value: string }>("SELECT key, value FROM meta WHERE substr(key, 1, ?) = ?", prefix.length, prefix).toArray();
  }

  /** 同期クイズの現在の段と、その段が始まった時刻。未開始なら null */
  syncProgress(): { step: number; startedAt: number } | null {
    const rows = this.sql.exec<{ key: string; value: string }>("SELECT key, value FROM meta WHERE key IN ('quiz_step', 'step_started_at')").toArray();
    const values = new Map(rows.map((r) => [r.key, r.value]));
    const step = Number(values.get("quiz_step"));
    const startedAt = Number(values.get("step_started_at"));
    return Number.isInteger(step) && Number.isFinite(startedAt) ? { step, startedAt } : null;
  }

  setSyncProgress(step: number, startedAt: number): void {
    // 段と開始時刻は必ず同じ書き込みで更新する。分けると、途中で止まったときに新しい段へ古い開始時刻が残り、全員の締切と切替時刻がずれる
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('quiz_step', ?), ('step_started_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      String(step),
      String(startedAt),
    );
  }

  participant(pid: string): ParticipantRow | null {
    const row = this.sql
      .exec<ParticipantSql>("SELECT pid, nickname, cursor, delivered_at, finished_at, rejoined_at FROM participants WHERE pid = ?", pid)
      .toArray()[0];
    return row ? toParticipant(row) : null;
  }

  participantByNameKey(nameKey: string): ParticipantRow | null {
    const row = this.sql
      .exec<ParticipantSql>(
        "SELECT pid, nickname, cursor, delivered_at, finished_at, rejoined_at FROM participants WHERE name_key = ?",
        nameKey,
      )
      .toArray()[0];
    return row ? toParticipant(row) : null;
  }

  allParticipants(): ParticipantRow[] {
    return this.sql
      .exec<ParticipantSql>("SELECT pid, nickname, cursor, delivered_at, finished_at, rejoined_at FROM participants ORDER BY joined_at")
      .toArray()
      .map(toParticipant);
  }

  insertParticipant(pid: string, nickname: string, nameKey: string, now: number): void {
    this.sql.exec(
      "INSERT INTO participants (pid, nickname, name_key, joined_at) VALUES (?, ?, ?, ?)",
      pid,
      nickname,
      nameKey,
      now,
    );
  }

  /** 打ち間違いの直し。pid を変えずに名前だけ直すので、同じ Cookie の別タブからの重なった修正でも行が増えない */
  renameParticipant(pid: string, nickname: string, nameKey: string): void {
    this.sql.exec("UPDATE participants SET nickname = ?, name_key = ? WHERE pid = ?", nickname, nameKey, pid);
  }

  markDelivered(pid: string, now: number): void {
    this.sql.exec("UPDATE participants SET delivered_at = ? WHERE pid = ? AND delivered_at IS NULL", now, pid);
  }

  /** 同期クイズでは全員が同じ段にいる。問題なら共通の配信時刻、ランキングや完走なら空にする */
  moveAllToStep(step: number, deliveredAt: number | null): void {
    this.sql.exec("UPDATE participants SET cursor = ?, delivered_at = ?", step, deliveredAt);
  }

  /** 名前での再入場があった行に印を付ける。印のある行は「打ち間違いの直し」による改名を許可しない */
  markRejoined(pid: string, now: number): void {
    this.sql.exec("UPDATE participants SET rejoined_at = ? WHERE pid = ? AND rejoined_at IS NULL", now, pid);
  }

  /** 段を 1 つ進める。expectedCursor と一致するときだけ進めるので、二重に呼ばれても 1 段しか進まない */
  advance(pid: string, expectedCursor: number): void {
    this.sql.exec(
      "UPDATE participants SET cursor = cursor + 1, delivered_at = NULL WHERE pid = ? AND cursor = ?",
      pid,
      expectedCursor,
    );
  }

  /** 未回答の全員へ時間切れの行を 1 回の SQL で入れる。すでに行のある人（受付済みの回答を含む）は主キーで飛ばす */
  insertTimeoutsForUnanswered(qIndex: number, a: Answer, now: number): void {
    this.sql.exec(
      `INSERT OR IGNORE INTO answers (pid, q_index, qid, choice_index, correct, elapsed_ms, timed_out, answered_at)
       SELECT pid, ?, ?, ?, ?, ?, ?, ? FROM participants`,
      qIndex,
      a.qid,
      a.choiceIndex,
      a.correct ? 1 : 0,
      a.elapsedMs,
      a.timedOut ? 1 : 0,
      now,
    );
  }

  /** その問題に回答の行（時間切れを含む）がある参加者の一覧。全員分の確定をまとめて調べるときに使う */
  answeredPids(qIndex: number): string[] {
    return this.sql
      .exec<{ pid: string }>("SELECT pid FROM answers WHERE q_index = ?", qIndex)
      .toArray()
      .map((row) => row.pid);
  }

  answer(pid: string, qIndex: number): Answer | null {
    const row = this.sql
      .exec<AnswerSql>(
        "SELECT pid, q_index, qid, choice_index, correct, elapsed_ms, timed_out FROM answers WHERE pid = ? AND q_index = ?",
        pid,
        qIndex,
      )
      .toArray()[0];
    return row ? toAnswer(row) : null;
  }

  /** 回答を記録する。同じ問題に 2 回目が来ても最初の記録を残す。ただし時間切れだけは、猶予内に届いていた回答で上書きできる */
  recordAnswer(pid: string, qIndex: number, a: Answer, now: number): void {
    this.sql.exec(
      `INSERT INTO answers (pid, q_index, qid, choice_index, correct, elapsed_ms, timed_out, answered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(pid, q_index) DO UPDATE SET
         choice_index = excluded.choice_index,
         correct = excluded.correct,
         elapsed_ms = excluded.elapsed_ms,
         timed_out = excluded.timed_out,
         answered_at = excluded.answered_at
       WHERE answers.timed_out = 1 AND excluded.timed_out = 0`,
      pid,
      qIndex,
      a.qid,
      a.choiceIndex,
      a.correct ? 1 : 0,
      a.elapsedMs,
      a.timedOut ? 1 : 0,
      now,
    );
  }

  /** 全員を完走扱いにする。同期クイズでは、個別の第10問の回答時ではなく全員が完走の段へ移った時刻を使う */
  finishAll(now: number): void {
    this.sql.exec("UPDATE participants SET finished_at = ? WHERE finished_at IS NULL", now);
  }

  /** 参加者と、その人の回答をすべて消す */
  deleteParticipant(pid: string): void {
    this.sql.exec("DELETE FROM answers WHERE pid = ?", pid);
    this.sql.exec("DELETE FROM participants WHERE pid = ?", pid);
  }

  /** 本番の問題を 1 問でも答えたか */
  hasMainAnswer(pid: string): boolean {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM answers WHERE pid = ? AND q_index >= 0", pid).one().n > 0;
  }

  participantCount(): number {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM participants").one().n;
  }

  /** 時間切れを除いた、その問題に実際に答えた人数 */
  submittedCount(qIndex: number): number {
    return this.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM answers WHERE q_index = ? AND timed_out = 0 AND choice_index IS NOT NULL",
      qIndex,
    ).one().n;
  }

  /** 本番の問題ごとの回答数と正答数（q_index の順） */
  countsByQuestion(): { qIndex: number; answered: number; correct: number }[] {
    return this.sql
      .exec<{ q_index: number; answered: number; correct: number }>(
        "SELECT q_index, COUNT(*) AS answered, SUM(correct) AS correct FROM answers WHERE q_index >= 0 GROUP BY q_index ORDER BY q_index",
      )
      .toArray()
      .map((r) => ({ qIndex: r.q_index, answered: r.answered, correct: r.correct }));
  }

  /** 本人の本番の回答を問題の順で返す（練習は含めない） */
  mainAnswersFor(pid: string): Answer[] {
    return this.sql
      .exec<AnswerSql>(
        "SELECT pid, q_index, qid, choice_index, correct, elapsed_ms, timed_out FROM answers WHERE pid = ? AND q_index >= 0 ORDER BY q_index",
        pid,
      )
      .toArray()
      .map(toAnswer);
  }

  /** 本番の回答を、参加者ごとに問題の順で返す（練習は含めない） */
  mainAnswersByPid(): Map<string, Answer[]> {
    const rows = this.sql
      .exec<AnswerSql>(
        "SELECT pid, q_index, qid, choice_index, correct, elapsed_ms, timed_out FROM answers WHERE q_index >= 0 ORDER BY pid, q_index",
      )
      .toArray();
    const byPid = new Map<string, Answer[]>();
    for (const r of rows) byPid.set(r.pid, [...(byPid.get(r.pid) ?? []), toAnswer(r)]);
    return byPid;
  }
}
