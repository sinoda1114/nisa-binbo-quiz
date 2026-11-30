import { DurableObject } from "cloudflare:workers";
import type { AdminStats, AnswerResponse, EventStatus, Phase, QuestionView, StateView } from "../shared/types";
import type { Env } from "./env";
import { decideJoin } from "./name";
import type { RankInput } from "./ranking";
import { PRACTICE_INDEX, type ParticipantRow, RoomStore } from "./room-store";
import { GRACE_MS, TIME_LIMIT_MS, isExpired, judgeAnswer, timeoutAnswer } from "./scoring";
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
type ClockedState = StateView & { clockNow: number };
type ClockedAnswer = AnswerResponse & { clockNow: number };
type PendingAnswer = { pid: string; promise: Promise<unknown> };

/** 参加者数の上限。想定は 10〜20 人。名前を変えて参加を繰り返されても、順位の計算が重くならないようにする */
export const MAX_PARTICIPANTS = 100;
export type RoomResult<T> = { ok: true; value: T } | { ok: false; error: "no-participant" | "not-current" };

/** 判定を見せる時間。正解は全員の受付が終わるまで出さず、そのあと自動で次へ進む */
export const FEEDBACK_MS = 12_000;
/** 途中ランキングを見せる時間 */
export const RANKING_MS = 15_000;
/** 同期クイズの最初の段。STEPS の 0 は個別に進める練習、1 は本番 1 問目 */
const FIRST_MAIN_STEP = 1;
/** 同期開始の予告時間。全端末が nextChangeMs で開始時刻に合わせて取り直すので、第1問の見え始めがポーリングの位相でずれないようにする */
export const START_DELAY_MS = 3_000;
/** 同期開始を拒否した理由。管理画面が次の操作（リセットなど）を案内できるようにする */
export type StartRejectReason = "closing" | "already-finished" | "not-open" | "no-participants" | "stale-data";

/** 管理画面から切り替えられる遷移。結果発表のあとは戻さない（全員の画面が最終順位に切り替わったあとなので） */
const TRANSITIONS: Record<EventStatus, readonly EventStatus[]> = {
  waiting: ["open"],
  open: ["closed", "revealed"],
  closed: ["open", "revealed"],
  revealed: [],
};

function syncStepDuration(step: ReturnType<typeof stepAt>): number | null {
  if (step.kind === "question") return TIME_LIMIT_MS + GRACE_MS + FEEDBACK_MS;
  if (step.kind === "ranking") return RANKING_MS;
  return null;
}

function feedbackStartsAt(startedAt: number): number {
  return startedAt + TIME_LIMIT_MS + GRACE_MS;
}

/** 参加者が次に取り直すまでの目安。問題では判定の公開時刻、判定と順位では次の段の開始時刻 */
function nextSyncChangeMs(sync: { step: number; startedAt: number }, step: ReturnType<typeof stepAt>, now: number): number | null {
  const duration = syncStepDuration(step);
  if (duration === null) return null;
  if (step.kind === "question" && now < sync.startedAt) return Math.max(0, sync.startedAt - now);
  if (step.kind === "question" && now < feedbackStartsAt(sync.startedAt)) return Math.max(0, feedbackStartsAt(sync.startedAt) - now);
  return Math.max(0, sync.startedAt + duration - now);
}

/** 1 イベント = 1 インスタンス。参加者・進行・時間切れ・イベント状態を持つ唯一の場所。 */
export class EventRoom extends DurableObject<Env> {
  private readonly store: RoomStore;
  /** 参加者・問題ごとの選択肢の並び。Durable Object が起き直しても、同じ種から同じ並びを計算できる */
  private readonly orderCache = new Map<string, number[]>();
  /** 発表前に受け付け、並びの計算や描画を待っている回答。結果発表はこれらが終わるまで公開を待つ */
  private readonly pendingAnswers = new Map<number, Set<PendingAnswer>>();
  /** 結果発表への切り替えを始めたか。true の間に届いた回答は、発表後の回答として記録しない */
  private revealClosing = false;
  /** 結果発表への切り替えを始めた時刻。待ち時間の間に締切をまたいでも、この時刻で時間切れを判定する */
  private revealClosingAt: number | null = null;
  /** 結果発表を始めたイベントの世代。リセット後の新しいイベントに、古い発表処理を適用しない */
  private revealGeneration: number | null = null;
  /** リセットのたびに進める世代。リセット前に始まった結果発表を新しいイベントに適用しない */
  private generation = 0;

  private readonly settledSyncQuestions = new Set<number>();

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
    this.ensureSyncProgress(this.expiryNow(now));
    // 練習の時間切れがまだ記録されていなくても、締切を過ぎた問題はここで確定する
    this.settleExpiredPractice(now);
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

  /** 本番の同期クイズを始める。受付は同時に閉じ、全員を同じ第 1 問へ揃える */
  async start(): Promise<{ ok: true; status: EventStatus } | { ok: false; reason: StartRejectReason }> {
    if (this.revealClosing) return { ok: false, reason: "closing" };
    // 保存済みの段だけで判定すると、誰も状態を取らない間に終わった回へ成功を返す。先に現在時刻へ追いつかせる
    this.ensureSyncProgress(this.expiryNow(Date.now()));
    // 発表済みの部屋は受付へ戻せないので、同期進行の有無にかかわらず先に判定する（管理者へリセットを案内できるように）
    if (this.store.status() === "revealed") return { ok: false, reason: "already-finished" };
    const existingSync = this.store.syncProgress();
    if (existingSync) {
      const current = this.store.status();
      if (stepAt(existingSync.step).kind === "done") return { ok: false, reason: "already-finished" };
      return { ok: true, status: current };
    }
    const status = this.store.status();
    if (status !== "open" && status !== "closed") return { ok: false, reason: "not-open" };
    // 誤って参加登録より先に開始すると、受付へ戻せず誰も参加できない部屋になる
    if (this.store.participantCount() === 0) return { ok: false, reason: "no-participants" };
    // 旧・個別進行の本番回答が残る部屋を同期開始すると、古い正誤と回答時間が新しい回に混ざる。
    // リハーサルや旧版のデータは reset で明示的に消してから始める
    if (
      this.store.allParticipants().some(
        (p) =>
          this.store.hasMainAnswer(p.pid) ||
          (p.cursor >= FIRST_MAIN_STEP && (p.deliveredAt !== null || p.finishedAt !== null)),
      )
    ) {
      return { ok: false, reason: "stale-data" };
    }
    const now = Date.now();
    const startsAt = now + START_DELAY_MS;
    this.store.setStatus("closed");
    this.store.setSyncProgress(FIRST_MAIN_STEP, startsAt);
    this.store.moveAllToStep(FIRST_MAIN_STEP, startsAt);
    return { ok: true, status: "closed" };
  }

  async getState(pid: string | null): Promise<ClockedState> {
    const status = this.store.status();
    const now = Date.now();
    this.ensureSyncProgress(this.expiryNow(now));
    const row = pid ? this.progressPractice(pid, now, status) : null;
    if (!row) return { ...anonymousView(status), clockNow: now };
    return { ...(await this.render(row, status, now, now)), clockNow: now };
  }

  /** displayIndex は画面上の番号（0〜3）。参加者ごとの並びから元の番号に戻して採点する */
  async answer(pid: string, qid: string, displayIndex: number): Promise<RoomResult<ClockedAnswer>> {
    // 締切と回答時間は、回答を受け付けた時刻で決める（並びの計算を待つ時間を含めない）
    const receivedAt = Date.now();
    const qIndex = qIndexOfId(qid);
    if (qIndex === null) return { ok: false, error: "not-current" };
    const before = this.store.participant(pid);
    if (!before) return { ok: false, error: "no-participant" };
    // 結果発表への切り替えが始まっていれば、公開前でも新しい回答は受け付けない
    if (this.revealClosing) return { ok: false, error: "not-current" };
    // 受信時点まで同期進行を反映してから、回答対象の問題を決める。
    // 段の切り替わり直後に状態取得より先へ届いた回答でも、新しい問題として受け付ける
    this.ensureSyncProgress(this.expiryNow(receivedAt));
    const statusAtReceive = this.store.status();
    const syncAtReceive = this.store.syncProgress();
    const isPractice = qIndex === PRACTICE_INDEX;
    const currentStep = syncAtReceive && !isPractice ? stepAt(syncAtReceive.step) : stepAt(before.cursor);
    const wasCurrent =
      questionIndexOf(currentStep) === qIndex &&
      (isPractice ? before.deliveredAt !== null : syncAtReceive !== null && syncAtReceive.startedAt <= receivedAt);
    const deliveredAt = isPractice ? before.deliveredAt : (syncAtReceive?.startedAt ?? null);
    // 時間切れの確定や結果発表を待たせるのは、受付時点で本番の現在の問題だった回答だけに絞る。
    // 対象外の再送や未来の問題の先読みで、部屋の進行や順位を止められないようにする
    const shouldTrack =
      statusAtReceive !== "revealed" &&
      !isPractice &&
      wasCurrent &&
      deliveredAt !== null &&
      !isExpired(deliveredAt, receivedAt) &&
      // 記録済みの問題への再送は結果を変えないので、部屋の進行を止める理由がない
      this.store.answer(pid, qIndex) === null;
    const pending: PendingAnswer = { pid, promise: Promise.resolve() };
    const execution = (async (): Promise<RoomResult<ClockedAnswer>> => {
      const order = await this.orderFor(pid, qid, questionAt(qIndex).choices.length);
      const now = Date.now();
      this.ensureSyncProgress(this.expiryNow(now));
      const status = this.store.status();
      const row = this.store.participant(pid);
      if (!row) return { ok: false, error: "no-participant" };
      // 同じ問題への再送は記録を変えず、その問題の判定と、今の進行状態を別々に返す（仕様書 §4）
      const stored = this.store.answer(pid, qIndex);
      // 並びの計算を待つ間に結果発表へ切り替わっても、受付時点では発表前だった回答は残す。
      // 結果発表は pendingAnswers が空になるまで待つので、公開済みの最終順位があとから変わらない
      if (statusAtReceive !== "revealed") {
        if (!stored && !wasCurrent) return { ok: false, error: "not-current" };
        // 並びの計算を待つ間に時間切れの確定が割り込んでも、受付時刻が猶予内なら届いた回答で上書きする
        if (wasCurrent && deliveredAt !== null && (!stored || stored.timedOut)) {
          const q = questionAt(qIndex);
          const judged = judgeAnswer({
            qid,
            deliveredAt,
            receivedAt,
            choiceIndex: order[displayIndex],
            answerIndex: q.answerIndex,
          });
          this.store.recordAnswer(pid, qIndex, judged, now);
        }
      }
      const recorded = this.store.answer(pid, qIndex);
      const current = this.progressPractice(pid, now, status) ?? row;
      // 同期クイズでは、全員分の受付が終わるまで正解・解説を返さない。
      // 早く答えた人が通信の応答を見て他の人へ教えられないようにするため、回答直後の result も隠す
      const syncNow = this.store.syncProgress();
      const currentSyncQuestion = syncNow && questionIndexOf(stepAt(syncNow.step)) === qIndex;
      const hideUntilDeadline =
        status !== "revealed" &&
        currentSyncQuestion &&
        (now < feedbackStartsAt(syncNow.startedAt) || this.hasPendingAnswers(qIndex, pending));
      return {
        ok: true,
        value: {
          result: recorded && !hideUntilDeadline ? resultView(qIndex, recorded) : null,
          state: await this.render(current, status, now, now, pending),
          clockNow: now,
        },
      };
    })();
    pending.promise = execution;
    if (!shouldTrack) return execution;
    this.addPendingAnswer(qIndex, pending);
    try {
      return await execution;
    } finally {
      this.removePendingAnswer(qIndex, pending);
      // 追跡した回答が記録されずに終わっても、締切を過ぎた問題の行が欠けないようにする
      const settledNow = this.expiryNow(Date.now());
      if (
        deliveredAt !== null &&
        isExpired(deliveredAt, settledNow) &&
        this.store.participant(pid) !== null &&
        this.store.answer(pid, qIndex) === null
      ) {
        this.store.recordAnswer(pid, qIndex, timeoutAnswer(questionAt(qIndex).id), settledNow);
      }
      // 受付済みの回答が終わったあと、判定公開や次の段への進行をここで追いつかせる
      this.ensureSyncProgress(settledNow);
    }
  }

  /** 練習の判定を読み終えて待機画面へ進む。本番は自動進行なので、同期開始後の next は何もしない */
  async next(pid: string, step: number): Promise<RoomResult<ClockedState>> {
    const status = this.store.status();
    const row = this.store.participant(pid);
    if (!row) return { ok: false, error: "no-participant" };
    if (!this.store.syncProgress() && status !== "revealed" && row.cursor === step) {
      const s = stepAt(step);
      const qIndex = questionIndexOf(s);
      if (s.kind === "practice" && qIndex !== null && this.store.answer(pid, qIndex) !== null) this.store.advance(pid, step);
    }
    return { ok: true, value: await this.getState(pid) };
  }

  async ranking(pid: string): Promise<RoomResult<StateView["ranking"]>> {
    this.ensureSyncProgress(this.expiryNow(Date.now()));
    const status = this.store.status();
    const row = this.store.participant(pid);
    if (!row) return { ok: false, error: "no-participant" };
    const sync = this.store.syncProgress();
    const step = stepAt(sync?.step ?? row.cursor);
    if (status !== "revealed" && this.resultsSettling(sync, step)) return { ok: true, value: null };
    return { ok: true, value: this.rankingFor(row, status) };
  }

  async adminStats(): Promise<AdminStats> {
    const now = Date.now();
    this.ensureSyncProgress(this.expiryNow(now));
    this.settleExpiredPractice(now);
    const participants = this.store.allParticipants();
    const sync = this.store.syncProgress();
    const byStep: Record<string, number> = { ...Object.fromEntries(STEPS.map((s) => [stepLabel(s), 0])), "waiting-start": 0 };
    for (const p of participants) {
      // 練習を終えて開始待ちにいる人は cursor が第1問を指すが、同期開始前なので出題済みではない。
      // 開始の予告中（startedAt が未来）も、参加者の画面と同じく開始待ちとして数える
      const label = (!sync || now < sync.startedAt) && p.cursor >= FIRST_MAIN_STEP ? "waiting-start" : stepLabel(stepAt(p.cursor));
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
    const now = Date.now();
    this.ensureSyncProgress(this.expiryNow(now));
    const current = this.store.status();
    if (current === next) return { ok: true, status: current };
    if (!TRANSITIONS[current].includes(next)) return { ok: false };
    // 同期クイズの開始後に受付へ戻すと、遅れて参加した人だけ問題を読めずに進めない
    if (next === "open" && this.store.syncProgress()) return { ok: false };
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
        while (this.hasAnyPendingAnswers()) await Promise.allSettled(this.allPendingAnswers());
        // 待っている間にリセットや状態変更が割り込むことがある。許可されない遷移を上書きしないよう確かめ直す
        const currentNow = this.store.status();
        if (currentNow === "revealed") return { ok: true, status: currentNow };
        if (generationAtStart !== this.generation || !TRANSITIONS[currentNow].includes("revealed")) return { ok: false };
        this.settleExpiredPractice(closingAt);
        // 発表の受付停止が第10問の締切をまたいだとき、ここで確定しないと時間切れの行が最後まで欠ける
        this.ensureSyncProgress(closingAt);
        const sync = this.store.syncProgress();
        const currentStep = sync ? stepAt(sync.step) : null;
        const qIndex = currentStep ? questionIndexOf(currentStep) : null;
        // 第10問の受付が終わったあとの発表では、全問分の採点が確定している。完走の段へ進む前でも完走として記録する
        if (sync && qIndex === TOTAL_QUESTIONS - 1 && closingAt >= feedbackStartsAt(sync.startedAt)) this.store.finishAll(closingAt);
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
    this.pendingAnswers.clear();
    this.settledSyncQuestions.clear();
    this.generation += 1;
    // 旧イベントの結果発表待ちが残っていても、新しいイベントの回答を止めない。古い発表処理は世代の違いで無効になる
    this.revealClosing = false;
    this.revealClosingAt = null;
    this.revealGeneration = null;
  }

  /** 練習の問題だけ、配信と時間切れを参加者ごとに確定する。本番は ensureSyncProgress が全員分を動かす */
  private progressPractice(pid: string, now: number, status: EventStatus): ParticipantRow | null {
    const row = this.store.participant(pid);
    if (!row || status === "revealed" || this.store.syncProgress()) return row;
    const qIndex = questionIndexOf(stepAt(row.cursor));
    if (qIndex !== PRACTICE_INDEX || this.store.answer(pid, qIndex) !== null) return row;
    if (row.deliveredAt === null) {
      this.store.markDelivered(pid, now);
    } else if (isExpired(row.deliveredAt, now)) {
      this.store.recordAnswer(pid, qIndex, timeoutAnswer(questionAt(qIndex).id), now);
    }
    return this.store.participant(pid);
  }

  /** 練習で時間切れになった行を確定する。本番の時間切れは同期進行の中で扱う */
  private settleExpiredPractice(now: number): void {
    if (this.store.status() === "revealed" || this.store.syncProgress()) return;
    for (const p of this.store.allParticipants()) {
      const qIndex = questionIndexOf(stepAt(p.cursor));
      if (qIndex !== PRACTICE_INDEX || p.deliveredAt === null || !isExpired(p.deliveredAt, now)) continue;
      if (this.store.answer(p.pid, qIndex) === null) {
        this.store.recordAnswer(p.pid, qIndex, timeoutAnswer(questionAt(qIndex).id), now);
      }
    }
  }

  /** 時間切れ判定に使う時刻。結果発表の待ち時間は、受付を止めた時刻に固定する */
  private expiryNow(now: number): number {
    return this.revealClosingAt === null ? now : Math.min(now, this.revealClosingAt);
  }

  /** 同期クイズの現在の段を、予定どおりに前へ進める。段の開始時刻は実時間でなく予定時刻を引き継ぐので、進行が少しずつ遅れない */
  private ensureSyncProgress(now: number): void {
    if (this.store.status() === "revealed") return;
    const sync = this.store.syncProgress();
    if (!sync) return;
    let { step, startedAt } = sync;
    let changed = false;
    for (let guard = 0; guard < 100; guard++) {
      const current = stepAt(step);
      const qIndex = questionIndexOf(current);
      if (qIndex !== null && qIndex !== PRACTICE_INDEX && now >= feedbackStartsAt(startedAt)) {
        this.settleSyncQuestion(qIndex, startedAt);
      }
      const duration = syncStepDuration(current);
      if (duration === null || now < startedAt + duration) break;
      step += 1;
      startedAt += duration;
      changed = true;
    }
    if (!changed) return;
    this.store.setSyncProgress(step, startedAt);
    const next = stepAt(step);
    const qIndex = questionIndexOf(next);
    this.store.moveAllToStep(step, qIndex !== null ? startedAt : null);
    if (next.kind === "done") this.store.finishAll(startedAt);
  }

  /** 同期クイズの締切を過ぎた問題を、未回答の全員ぶん時間切れとして記録する */
  private settleSyncQuestion(qIndex: number, startedAt: number): void {
    if (this.store.status() === "revealed" || this.settledSyncQuestions.has(qIndex)) return;
    const settledAt = feedbackStartsAt(startedAt);
    // 1 人ずつ検索すると、追いつきが重なったときに問い合わせの数が参加者数ぶん倍になる。既存の回答は先にまとめて読む
    const answeredPids = new Set(this.store.answeredPids(qIndex));
    for (const p of this.store.allParticipants()) {
      if (!answeredPids.has(p.pid) && !this.hasPendingParticipant(qIndex, p.pid)) {
        this.store.recordAnswer(p.pid, qIndex, timeoutAnswer(questionAt(qIndex).id), settledAt);
      }
    }
    // 処理中の回答は answer() の finally で個別に確定する。確定後のポーリングで全員を読み直さない
    this.settledSyncQuestions.add(qIndex);
  }

  private addPendingAnswer(qIndex: number, pending: PendingAnswer): void {
    const set = this.pendingAnswers.get(qIndex) ?? new Set<PendingAnswer>();
    set.add(pending);
    this.pendingAnswers.set(qIndex, set);
  }

  private removePendingAnswer(qIndex: number, pending: PendingAnswer): void {
    const set = this.pendingAnswers.get(qIndex);
    if (!set) return;
    set.delete(pending);
    if (set.size === 0) this.pendingAnswers.delete(qIndex);
  }

  private hasPendingAnswers(qIndex: number, except?: PendingAnswer): boolean {
    for (const pending of this.pendingAnswers.get(qIndex) ?? []) {
      if (pending !== except) return true;
    }
    return false;
  }

  private hasPendingParticipant(qIndex: number, pid: string): boolean {
    for (const pending of this.pendingAnswers.get(qIndex) ?? []) {
      if (pending.pid === pid) return true;
    }
    return false;
  }

  private hasAnyPendingAnswers(except?: PendingAnswer): boolean {
    for (const set of this.pendingAnswers.values()) {
      for (const pending of set) {
        if (pending !== except) return true;
      }
    }
    return false;
  }

  private allPendingAnswers(): Promise<unknown>[] {
    return [...this.pendingAnswers.values()].flatMap((set) => [...set].map((pending) => pending.promise));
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

  /** 締切内に受け付けた回答の確定を待つ間は、順位や完走集計を公開しない */
  private resultsSettling(sync: { step: number; startedAt: number } | null, step: ReturnType<typeof stepAt>, except?: PendingAnswer): boolean {
    return sync !== null && (step.kind === "ranking" || step.kind === "done") && this.hasAnyPendingAnswers(except);
  }

  private rankingFor(row: ParticipantRow, status: EventStatus): StateView["ranking"] {
    const sync = this.store.syncProgress();
    const step = stepAt(sync?.step ?? row.cursor);
    let kind: RankingKind | null = null;
    if (status === "revealed") kind = { kind: "final" };
    else if (sync && step.kind === "ranking") kind = { kind: "checkpoint", checkpoint: step.checkpoint };
    else if (sync && step.kind === "done") kind = { kind: "provisional" };
    if (!kind) return null;
    return rankingView(kind, this.rankInputs(), row.pid);
  }

  /** 読み込みはすべて同期で先に済ませ、最後に並びの計算（非同期）だけを待つ。待つ間に書き込みはしない */
  private async render(
    row: ParticipantRow,
    status: EventStatus,
    now: number,
    clockNow: number,
    exceptPending?: PendingAnswer,
  ): Promise<StateView> {
    const sync = this.store.syncProgress();
    const step = stepAt(sync?.step ?? row.cursor);
    const qIndex = questionIndexOf(step);
    const done = sync ? step.kind === "done" : false;
    const myAnswers = status === "revealed" || done ? this.store.mainAnswersFor(row.pid) : [];
    const resultsSettling = status !== "revealed" && this.resultsSettling(sync, step, exceptPending);
    // 判定の公開を処理中の回答で保留している間も、次の段の時刻を教えない（解けた時刻は確定処理次第なので、通常のポーリングに任せる）
    const feedbackSettling =
      sync !== null &&
      step.kind === "question" &&
      qIndex !== null &&
      qIndex !== PRACTICE_INDEX &&
      now >= feedbackStartsAt(sync.startedAt) &&
      this.hasPendingAnswers(qIndex, exceptPending);
    const settles = resultsSettling || feedbackSettling;
    const base: StateView = {
      phase: "result",
      eventStatus: status,
      nickname: row.nickname,
      step: sync?.step ?? row.cursor,
      questionNumber: step.kind === "question" ? step.index + 1 : null,
      totalQuestions: TOTAL_QUESTIONS,
      question: null,
      nextChangeMs: sync && status !== "revealed" && !this.revealClosing && !settles ? nextSyncChangeMs(sync, step, now) : null,
      lastResult: null,
      ranking: resultsSettling ? null : this.rankingFor(row, status),
      summary: null,
    };
    if (status === "revealed") return { ...base, phase: "result", summary: finishSummary(myAnswers) };
    if (!sync) {
      if (qIndex !== PRACTICE_INDEX) return { ...base, phase: "waiting-start", questionNumber: null };
      const answered = this.store.answer(row.pid, qIndex);
      if (answered) return { ...base, phase: "feedback", lastResult: resultView(qIndex, answered) };
      return { ...base, phase: "practice", question: await this.questionView(row, qIndex, row.deliveredAt ?? now, clockNow) };
    }
    if (step.kind === "ranking") {
      // 締切内に受け付けた回答の確定を待つ。先に順位を公開すると、確定後に表示中の順位が変わる
      if (resultsSettling) return { ...base, phase: "answer-wait", questionNumber: null, ranking: null };
      return { ...base, phase: "ranking" };
    }
    if (step.kind === "done") {
      // 第10問でも同じく、締切内の回答が確定するまで完走集計を出さない
      if (resultsSettling) return { ...base, phase: "answer-wait", questionNumber: null, ranking: null, summary: null };
      return { ...base, phase: "waiting-reveal", summary: finishSummary(myAnswers) };
    }
    if (qIndex === null) return { ...base, phase: "waiting-reveal", summary: finishSummary(myAnswers) };
    // 同期開始の予告中はまだ問題を配らない。nextChangeMs が始まる時刻を指すので、全端末が同時に第1問へ切り替わる
    if (qIndex !== PRACTICE_INDEX && now < sync.startedAt) return { ...base, phase: "waiting-start", questionNumber: null };
    const answered = this.store.answer(row.pid, qIndex);
    if (sync && now >= feedbackStartsAt(sync.startedAt) && !this.hasPendingAnswers(qIndex, exceptPending)) {
      const result = answered ?? timeoutAnswer(questionAt(qIndex).id);
      return { ...base, phase: "feedback", lastResult: resultView(qIndex, result) };
    }
    if (answered) return { ...base, phase: "answer-wait" };
    return { ...base, phase: "question", question: await this.questionView(row, qIndex, sync?.startedAt ?? now, clockNow) };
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

  private async questionView(row: ParticipantRow, qIndex: number, deliveredAt: number, now: number): Promise<QuestionView> {
    const q = questionAt(qIndex);
    const order = await this.orderFor(row.pid, q.id, q.choices.length);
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
    nextChangeMs: null,
    lastResult: null,
    ranking: null,
    summary: null,
  };
}
