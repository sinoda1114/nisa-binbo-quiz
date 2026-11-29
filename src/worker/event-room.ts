import { DurableObject } from "cloudflare:workers";
import type { AdminStats, AnswerResponse, EventStatus, Phase, QuestionView, StateView } from "../shared/types";
import type { Env } from "./env";
import { decideJoin } from "./name";
import type { RankInput } from "./ranking";
import { type ParticipantRow, RoomStore } from "./room-store";
import { TIME_LIMIT_MS, isExpired, judgeAnswer, timeoutAnswer } from "./scoring";
import { applyOrder, shuffleOrder } from "./shuffle";
import { STEPS, TOTAL_QUESTIONS, stepAt } from "./steps";
import {
  type RankingKind,
  finishSummary,
  qIndexOfId,
  questionAt,
  questionIndexOf,
  rankingView,
  resultView,
} from "./views";

export type JoinResult =
  | { ok: true; pid: string; rejoined: boolean }
  | { ok: false; error: "not-open" | "name-taken" | "full" | "already-joined" | "not-found" };

/** Worker へ返す内部形。clockNow は HTTP 本文に出さず、X-Server-Now にだけ使う */
type ClockedState = { state: StateView; clockNow: number };
type ClockedAnswer = AnswerResponse & { clockNow: number };

/** 参加者数の上限。想定は 10〜20 人。名前を変えて参加を繰り返されても、順位の計算が重くならないようにする */
export const MAX_PARTICIPANTS = 100;
export type RoomResult<T> = { ok: true; value: T } | { ok: false; error: "no-participant" | "not-current" };

/** 管理画面から切り替えられる遷移。結果発表のあとは戻さない（全員の画面が最終順位に切り替わったあとなので） */
const TRANSITIONS: Record<EventStatus, readonly EventStatus[]> = {
  waiting: ["open"],
  open: ["closed", "revealed"],
  closed: ["open", "revealed"],
  revealed: [],
};

/** 1 イベント = 1 インスタンス。参加者・進行・時間切れ・イベント状態を持つ唯一の場所。 */
export class EventRoom extends DurableObject<Env> {
  private readonly store: RoomStore;
  /** 参加者・問題ごとの選択肢の並び。Durable Object が起き直しても、同じ種から同じ並びを計算できる */
  private readonly orderCache = new Map<string, number[]>();
  /** 発表前に受け付け、並びの計算や描画を待っている回答。結果発表はこれらが終わるまで公開を待つ */
  private readonly pendingAnswers = new Set<Promise<unknown>>();
  /** 結果発表への切り替えを始めたか。true の間に届いた回答は、発表後の回答として記録しない */
  private revealClosing = false;
  /** 結果発表への切り替えを始めた時刻。待ち時間の間に締切をまたいでも、この時刻で時間切れを判定する */
  private revealClosingAt: number | null = null;
  /** 結果発表を始めたイベントの世代。リセット後の新しいイベントに、古い発表処理を適用しない */
  private revealGeneration: number | null = null;
  /** リセットのたびに進める世代。リセット前に始まった結果発表を新しいイベントに適用しない */
  private generation = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new RoomStore(ctx.storage.sql);
    this.store.ensureSchema();
  }

  async getStatus(): Promise<EventStatus> {
    return this.store.status();
  }

  /**
   * 1 つの端末（Cookie）では 1 人だけ参加できる。Cookie の持ち主と同じ名前ならそのまま続ける。
   * 違う名前のときは、持ち主がまだ練習の段にいれば（名前の打ち間違いの直しなど）同じ行の名前を直し、
   * 本番に入っていれば already-joined にする（問題を先に読んで制限時間を巻き戻したり、名前を変えて枠を使い切ったりしないように）。
   */
  async join(nickname: string, nameKey: string, currentPid: string | null, allowRejoin: boolean): Promise<JoinResult> {
    const now = Date.now();
    // 時間切れがまだ記録されていなくても、締切を過ぎた問題はここで確定する。
    // 確定前の行を「まだ答えていない」と誤って消し、別名で参加し直させない
    this.settleExpired(now);
    const existing = this.store.participantByNameKey(nameKey);
    const owner = currentPid ? this.store.participant(currentPid) : null;
    // 戻り先がないのに新しい参加者を作ると、その Cookie で元の席に戻れなくなる。打ち間違いは参加者を増やさず拒否する
    if (allowRejoin && !existing) return { ok: false, error: "not-found" };
    // 同じ参加者の再読み込みや再送信はそのまま返す。練習の段で表記ゆれだけ直したときは、表示名も新しい表記にそろえる
    if (existing && existing.pid === currentPid) {
      if (owner && owner.cursor === 0 && owner.rejoinedAt === null && existing.nickname !== nickname) {
        this.store.renameParticipant(existing.pid, nickname, nameKey);
      }
      return { ok: true, pid: existing.pid, rejoined: false };
    }
    if (owner && (owner.cursor >= 1 || this.store.hasMainAnswer(owner.pid))) return { ok: false, error: "already-joined" };
    // 再入場で発行された pid は別の端末と共有していることがある。共有している人の参加を巻き込まないよう、
    // いったん再入場があった行は「打ち間違いの直し」による改名を許可しない
    if (owner && owner.rejoinedAt !== null) return { ok: false, error: "already-joined" };
    const decision = decideJoin(existing ? { finished: existing.finishedAt !== null } : undefined);
    if (decision === "taken") return { ok: false, error: "name-taken" };
    if (existing && decision === "rejoin") {
      // 偶然の同名と、Cookie を失った本人の再入場を分ける。画面で「戻る」を選んだときだけ同じ席に入れる
      if (!allowRejoin) return { ok: false, error: "name-taken" };
      // 再入場は Cookie を失った人のための救済。有効な Cookie を持つ人が他人の名前を入れたときは、
      // その人の練習中の行を他人の名前へ変えて乗り換えず、名前の衝突として拒否する
      if (owner) return { ok: false, error: "name-taken" };
      this.store.markRejoined(existing.pid, now);
      return { ok: true, pid: existing.pid, rejoined: true };
    }
    // 練習の途中までなら名前を直せる。pid を変えずに更新するので、同じ Cookie の別タブと重なっても行が増えない。
    // 受付終了後でも既存の行の修正なので、新規参加とは分けて許可する
    if (owner) {
      this.store.renameParticipant(owner.pid, nickname, nameKey);
      return { ok: true, pid: owner.pid, rejoined: false };
    }
    if (this.store.status() !== "open") return { ok: false, error: "not-open" };
    if (this.store.participantCount() >= MAX_PARTICIPANTS) return { ok: false, error: "full" };
    const pid = crypto.randomUUID();
    this.store.insertParticipant(pid, nickname, nameKey, now);
    return { ok: true, pid, rejoined: false };
  }

  async getState(pid: string | null): Promise<ClockedState> {
    const status = this.store.status();
    const now = Date.now();
    const row = pid ? this.progress(pid, now, status) : null;
    if (!row) return { state: anonymousView(status), clockNow: now };
    return { state: await this.render(row, status, now, now), clockNow: now };
  }

  /** displayIndex は画面上の番号（0〜3）。参加者ごとの並びから元の番号に戻して採点する */
  async answer(pid: string, qid: string, displayIndex: number): Promise<RoomResult<ClockedAnswer>> {
    // 締切と回答時間は、回答を受け付けた時刻で決める（並びの計算を待つ時間を含めない）
    const receivedAt = Date.now();
    const qIndex = qIndexOfId(qid);
    if (qIndex === null) return { ok: false, error: "not-current" };
    // 配信済みかは、並びの計算（非同期）を待つ前に確かめる。時刻の大小ではなく、
    // このリクエストの同期な処理に入った時点で配信済みだったかで決める（同じミリ秒なら拒否しない）
    const before = this.store.participant(pid);
    if (!before) return { ok: false, error: "no-participant" };
    // 結果発表への切り替えが始まっていれば、公開前でも新しい回答は受け付けない
    if (this.revealClosing) return { ok: false, error: "not-current" };
    const statusAtReceive = this.store.status();
    const wasCurrent = questionIndexOf(stepAt(before.cursor)) === qIndex && before.deliveredAt !== null;
    const execution = (async (): Promise<RoomResult<ClockedAnswer>> => {
      const order = await this.orderFor(pid, qid, questionAt(qIndex).choices.length);
      const now = Date.now();
      const status = this.store.status();
      const row = this.store.participant(pid);
      if (!row) return { ok: false, error: "no-participant" };
      // 同じ問題への再送は記録を変えず、その問題の判定と、今の進行状態を別々に返す（仕様書 §4）
      const stored = this.store.answer(pid, qIndex);
      // 並びの計算を待つ間に結果発表へ切り替わっても、受付時点では発表前だった回答は残す。
      // 結果発表は pendingAnswers が空になるまで待つので、公開済みの最終順位があとから変わらない
      if (statusAtReceive !== "revealed") {
        // 受付時点で今の問題だった回答は、並びの計算を待つ間に「次へ」や時間切れの確定が割り込んでも記録する。
        // 次へ進んだ後に届いた回答は、受付時点の wasCurrent が false なのでここに入らない
        if (!stored && !wasCurrent) return { ok: false, error: "not-current" };
        // 並びの計算を待つ間に時間切れの確定が割り込んでも、受付時刻が猶予内なら届いた回答で上書きする。
        // すでに確定した時間切れに対して受付時刻も締切を過ぎている再送は、judgeAnswer が時間切れのまま返す
        if (wasCurrent && (!stored || stored.timedOut)) {
          const q = questionAt(qIndex);
          const judged = judgeAnswer({
            qid,
            deliveredAt: row.deliveredAt as number,
            receivedAt,
            choiceIndex: order[displayIndex],
            answerIndex: q.answerIndex,
          });
          this.store.recordAnswer(pid, qIndex, judged, now);
        }
      }
      const recorded = this.store.answer(pid, qIndex);
      const current = this.progress(pid, now, status) ?? row;
      return {
        ok: true,
        value: { result: recorded ? resultView(qIndex, recorded) : null, state: await this.render(current, status, now, now), clockNow: now },
      };
    })();
    // 発表前の回答だけを追跡する。発表後の回答は記録しないので、結果発表を待たせる必要はない
    if (statusAtReceive === "revealed") return execution;
    this.pendingAnswers.add(execution);
    try {
      return await execution;
    } finally {
      this.pendingAnswers.delete(execution);
    }
  }

  /** 判定やランキングを読み終えて次へ進む。step が今の段と違えば何もしない（二重送信で 2 段進まない） */
  async next(pid: string, step: number): Promise<RoomResult<ClockedState>> {
    const status = this.store.status();
    const row = this.store.participant(pid);
    if (!row) return { ok: false, error: "no-participant" };
    if (status !== "revealed" && row.cursor === step) {
      const s = stepAt(step);
      const qIndex = questionIndexOf(s);
      const canAdvance = s.kind === "ranking" || (qIndex !== null && this.store.answer(pid, qIndex) !== null);
      if (canAdvance) this.store.advance(pid, step);
    }
    return { ok: true, value: await this.getState(pid) };
  }

  async ranking(pid: string): Promise<RoomResult<StateView["ranking"]>> {
    const status = this.store.status();
    const row = this.store.participant(pid);
    if (!row) return { ok: false, error: "no-participant" };
    return { ok: true, value: this.rankingFor(row, status, Date.now()) };
  }

  async adminStats(): Promise<AdminStats> {
    // 画面を開き直していない人の時間切れも確定してから数える（正答率が再読み込みの有無で変わらないように）
    this.settleExpired(Date.now());
    const participants = this.store.allParticipants();
    const byStep: Record<string, number> = Object.fromEntries(STEPS.map((s) => [stepLabel(s), 0]));
    for (const p of participants) {
      const label = stepLabel(stepAt(p.cursor));
      byStep[label] = (byStep[label] ?? 0) + 1;
    }
    return {
      eventStatus: this.store.status(),
      participants: participants.length,
      finished: participants.filter((p) => p.finishedAt !== null).length,
      byStep,
      questions: this.questionCounts(),
    };
  }

  async setStatus(next: EventStatus): Promise<{ ok: true; status: EventStatus } | { ok: false }> {
    const current = this.store.status();
    if (current === next) return { ok: true, status: current };
    if (!TRANSITIONS[current].includes(next)) return { ok: false };
    if (next === "revealed") {
      // 発表前に受け付けた回答が残っている間は公開を待つ。再送されても、受付を止めた最初の時刻と世代を保つ
      if (!this.revealClosing) {
        this.revealClosing = true;
        this.revealClosingAt = Date.now();
        this.revealGeneration = this.generation;
      }
      const generationAtStart = this.revealGeneration ?? this.generation;
      const closingAt = this.revealClosingAt ?? Date.now();
      try {
        while (this.pendingAnswers.size > 0) await Promise.allSettled([...this.pendingAnswers]);
        // 待っている間にリセットや状態変更が割り込むことがある。許可されない遷移を上書きしないよう確かめ直す
        const currentNow = this.store.status();
        if (currentNow === "revealed") return { ok: true, status: currentNow };
        if (generationAtStart !== this.generation || !TRANSITIONS[currentNow].includes("revealed")) return { ok: false };
        // 結果発表の受付を止めた時点で締切を判定する。待ち時間に猶予をまたいでも時間切れを増やさない
        this.settleExpired(closingAt);
        this.store.setStatus(next);
      } finally {
        // リセット後の新しいイベントでは、reset が受付停止をすでに解いている。古い発表処理が新しい状態を消さないようにする
        if (generationAtStart === this.generation && generationAtStart === this.revealGeneration) {
          this.revealClosing = false;
          this.revealClosingAt = null;
          this.revealGeneration = null;
        }
      }
    } else {
      this.store.setStatus(next);
    }
    return { ok: true, status: next };
  }

  /** 荒らしの参加者などを、名前の照合キーで 1 人消す。回答も消える */
  async removeParticipant(nameKey: string): Promise<"removed" | "not-found" | "not-available"> {
    if (this.store.status() === "revealed") return "not-available";
    const p = this.store.participantByNameKey(nameKey);
    if (!p) return "not-found";
    this.store.deleteParticipant(p.pid);
    this.dropOrderCache(p.pid);
    return "removed";
  }

  /** リハーサルの後や、イベント終了後に、参加者・回答・イベント状態をすべて消す（仕様書 §7） */
  async reset(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.store.ensureSchema();
    this.orderCache.clear();
    this.generation += 1;
    // 旧イベントの結果発表待ちが残っていても、新しいイベントの回答を止めない。古い発表処理は世代の違いで無効になる
    this.revealClosing = false;
    this.revealClosingAt = null;
    this.revealGeneration = null;
  }

  /** 現在の問題を配信済みにし、締切を過ぎていれば時間切れを記録する（仕様書 §3）。結果発表後は何も書かない */
  private progress(pid: string, now: number, status: EventStatus): ParticipantRow | null {
    const row = this.store.participant(pid);
    if (!row || status === "revealed") return row;
    const qIndex = questionIndexOf(stepAt(row.cursor));
    if (qIndex === null || this.store.answer(pid, qIndex) !== null) return row;
    if (row.deliveredAt === null) {
      this.store.markDelivered(pid, now);
    } else if (isExpired(row.deliveredAt, this.expiryNow(now))) {
      this.store.recordAnswer(pid, qIndex, timeoutAnswer(questionAt(qIndex).id), now);
    }
    return this.store.participant(pid);
  }

  /** 時間切れ判定に使う時刻。結果発表の待ち時間は、受付を止めた時刻に固定する */
  private expiryNow(now: number): number {
    return this.revealClosingAt === null ? now : Math.min(now, this.revealClosingAt);
  }

  /** 出題済みで締切（猶予を含む）を過ぎた問題を、全員ぶん時間切れとして記録する。結果発表後は記録を増やさない */
  private settleExpired(now: number): void {
    if (this.store.status() === "revealed") return;
    for (const p of this.store.allParticipants()) {
      const qIndex = questionIndexOf(stepAt(p.cursor));
      if (qIndex === null || p.deliveredAt === null || !isExpired(p.deliveredAt, this.expiryNow(now))) continue;
      if (this.store.answer(p.pid, qIndex) === null) {
        this.store.recordAnswer(p.pid, qIndex, timeoutAnswer(questionAt(qIndex).id), now);
      }
    }
  }

  private questionCounts(): AdminStats["questions"] {
    const counts = new Map(this.store.countsByQuestion().map((c) => [c.qIndex, c]));
    return Array.from({ length: TOTAL_QUESTIONS }, (_, i) => ({
      qid: questionAt(i).id,
      answered: counts.get(i)?.answered ?? 0,
      correct: counts.get(i)?.correct ?? 0,
    }));
  }

  private rankInputs(): RankInput[] {
    const answers = this.store.mainAnswersByPid();
    return this.store
      .allParticipants()
      .map((p) => ({ pid: p.pid, nickname: p.nickname, answers: answers.get(p.pid) ?? [] }));
  }

  private rankingFor(row: ParticipantRow, status: EventStatus, now: number): StateView["ranking"] {
    const step = stepAt(row.cursor);
    let kind: RankingKind | null = null;
    if (status === "revealed") kind = { kind: "final" };
    else if (step.kind === "ranking") kind = { kind: "checkpoint", checkpoint: step.checkpoint };
    else if (step.kind === "done") kind = { kind: "provisional" };
    if (!kind) return null;
    // 順位を出す時点で、締切を過ぎた問題を全員ぶん確定する。管理画面を開いたかどうかで順位が変わらないように
    this.settleExpired(now);
    return rankingView(kind, this.rankInputs(), row.pid);
  }

  /** 読み込みはすべて同期で先に済ませ、最後に並びの計算（非同期）だけを待つ。待つ間に書き込みはしない */
  private async render(row: ParticipantRow, status: EventStatus, now: number, clockNow: number): Promise<StateView> {
    const step = stepAt(row.cursor);
    const qIndex = questionIndexOf(step);
    // 出題・判定では本人の全履歴も全員の履歴も読まない。完走・結果画面でだけ本人分を読む
    const myAnswers = status === "revealed" || step.kind === "done" ? this.store.mainAnswersFor(row.pid) : [];
    const base: StateView = {
      phase: "result",
      eventStatus: status,
      nickname: row.nickname,
      step: row.cursor,
      questionNumber: step.kind === "question" ? step.index + 1 : null,
      totalQuestions: TOTAL_QUESTIONS,
      question: null,
      lastResult: null,
      ranking: this.rankingFor(row, status, now),
      summary: null,
    };
    if (status === "revealed") return { ...base, phase: "result", summary: finishSummary(myAnswers) };
    if (step.kind === "ranking") return { ...base, phase: "ranking" };
    if (qIndex === null) return { ...base, phase: "waiting-reveal", summary: finishSummary(myAnswers) };
    const answered = this.store.answer(row.pid, qIndex);
    if (answered) return { ...base, phase: "feedback", lastResult: resultView(qIndex, answered) };
    const phase: Phase = step.kind === "practice" ? "practice" : "question";
    return { ...base, phase, question: await this.questionView(row, qIndex, clockNow) };
  }

  private dropOrderCache(pid: string): void {
    const prefix = `${pid}:`;
    for (const key of this.orderCache.keys()) if (key.startsWith(prefix)) this.orderCache.delete(key);
  }

  private async orderFor(pid: string, qid: string, length: number): Promise<number[]> {
    const key = `${pid}:${qid}`;
    const cached = this.orderCache.get(key);
    if (cached) return cached;
    const order = await shuffleOrder(this.env.SHUFFLE_SECRET, pid, qid, length);
    this.orderCache.set(key, order);
    return order;
  }

  private async questionView(row: ParticipantRow, qIndex: number, now: number): Promise<QuestionView> {
    const q = questionAt(qIndex);
    const order = await this.orderFor(row.pid, q.id, q.choices.length);
    const deliveredAt = row.deliveredAt ?? now;
    return {
      qid: q.id,
      text: q.text,
      choices: applyOrder(q.choices, order),
      remainingMs: Math.max(0, deliveredAt + TIME_LIMIT_MS - now),
    };
  }
}

function stepLabel(s: ReturnType<typeof stepAt>): string {
  if (s.kind === "question") return `q${s.index + 1}`;
  if (s.kind === "ranking") return `r${s.checkpoint}`;
  return s.kind;
}

function anonymousView(status: EventStatus): StateView {
  const phase: Phase = status === "closed" || status === "revealed" ? "closed" : "lobby";
  return {
    phase,
    eventStatus: status,
    nickname: null,
    step: 0,
    questionNumber: null,
    totalQuestions: TOTAL_QUESTIONS,
    question: null,
    lastResult: null,
    ranking: null,
    summary: null,
  };
}
