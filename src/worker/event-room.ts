import { DurableObject } from "cloudflare:workers";
import type { AdminStats, AnswerResponse, EventStatus, Phase, QuestionView, StateView } from "../shared/types";
import { FEEDBACK_MS, RANKING_MS, START_DELAY_MS } from "../shared/timing";
import type { Env } from "./env";
import { decideJoin } from "./name";
import type { RankInput } from "./ranking";
import { hmacSha256Hex } from "./cookie";
import { PRACTICE_INDEX, type ParticipantRow, RoomStore } from "./room-store";
import { matchesSecret } from "./secret-match";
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

export { FEEDBACK_MS, RANKING_MS, START_DELAY_MS };

/** 同期クイズの最初の段。STEPS の 0 は個別に進める練習、1 は本番 1 問目 */
const FIRST_MAIN_STEP = 1;
/** 同期開始を拒否した理由。管理画面が次の操作（リセットなど）を案内できるようにする */
export type StartRejectReason = "closing" | "already-finished" | "not-open" | "no-participants" | "stale-data";

/** 短い管理 PIN を総当たりから守るため、送信元ごと・全体の失敗をまとめて数える期間とロック時間 */
const ADMIN_FAILURE_WINDOW_MS = 10 * 60 * 1000;
const ADMIN_FAILURE_LOCK_MS = 10 * 60 * 1000;
export const ADMIN_IP_MAX_FAILURES = 5;
export const ADMIN_GLOBAL_MAX_FAILURES = 100;
const ADMIN_AUTH_KEY_PREFIX = "admin-auth:";
const RESET_LOCK_KEY_PREFIX = "admin-auth:reset-lock:";
// 秘密の質問は 3 回外すと完全にロックする。10 分ではなく永久。総当たりの試行を根本から絞る
const RESET_ANSWER_MAX_FAILURES = 3;
/** PIN の失敗の累計の上限。時間窓の上限は繰り返し解除されるため、累計で総当たりの総量を止める。
    管理トークンの値ごとに数えるので、運営者がトークンを入れ替えれば解除できる（攻撃者には入れ替えられない） */
export const ADMIN_PIN_CUMULATIVE_MAX_FAILURES = 500;
const PIN_CUMULATIVE_KEY_PREFIX = "admin-auth:pin-cumulative:";
const ADMIN_PENDING_MS = 60 * 1000;
/** 照合中の確定を待つ最長時間。これを超えた待機は 429 に倒す */
const ADMIN_AUTH_WAIT_MAX_MS = 4_000;
/** キーごとの待機者の上限。集中したら待たせず 429 に倒し、回答処理を守る */
const ADMIN_AUTH_MAX_WAITERS = 4;
const ADMIN_CLEANUP_INTERVAL_MS = 60 * 1000;

type AdminAuthState = { failures: number[]; pending: { id: string; at: number }[]; lockedUntil: number };

/** 永久カウントの読み方。数字として読めない壊れた値は 0 ではなく無限大にし、上限の値に依らずロックが外れる側へ倒れないようにする */
function parseLockCount(raw: string | null): number {
  if (raw === null) return 0;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

function parseAdminAuthState(raw: string | null): AdminAuthState {
  if (!raw) return { failures: [], pending: [], lockedUntil: 0 };
  try {
    const value = JSON.parse(raw) as Partial<AdminAuthState>;
    return {
      failures: Array.isArray(value.failures) ? value.failures.filter((v): v is number => Number.isFinite(v)) : [],
      pending: Array.isArray(value.pending)
        ? value.pending.filter((v): v is { id: string; at: number } => typeof v?.id === "string" && Number.isFinite(v?.at))
        : [],
      lockedUntil: typeof value.lockedUntil === "number" && Number.isFinite(value.lockedUntil) ? value.lockedUntil : 0,
    };
  } catch {
    return { failures: [], pending: [], lockedUntil: 0 };
  }
}

function pruneAdminAuthState(state: AdminAuthState, now: number): AdminAuthState {
  return {
    failures: state.failures.filter((at) => now - at < ADMIN_FAILURE_WINDOW_MS),
    pending: state.pending.filter((p) => now - p.at < ADMIN_PENDING_MS),
    lockedUntil: state.lockedUntil,
  };
}

/** 全体の失敗を数えるキーかどうか。送信元のキーは HMAC の 16 進なので "global" で終わらず、末尾の一致で見分けられる */
function isGlobalAuthKey(attemptKey: string): boolean {
  return attemptKey.endsWith("global");
}

function adminAuthLimit(attemptKey: string): number {
  return isGlobalAuthKey(attemptKey) ? ADMIN_GLOBAL_MAX_FAILURES : ADMIN_IP_MAX_FAILURES;
}

/** 結果発表の時点で、問題文や答えを返してよい問題数。受付が終わった問題と表示中の問題までに限る */
function visibleQuestionCount(step: ReturnType<typeof stepAt>): number {
  if (step.kind === "question") return step.index + 1;
  if (step.kind === "ranking") return step.checkpoint;
  if (step.kind === "done") return TOTAL_QUESTIONS;
  return 0;
}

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
  /** 受付済みで記録の終わっていない回答。回答の処理は同期的なので外からはほぼ見えず、
      同じ tick の中で割り込んだ呼び出し（テストなど）に対する保険。結果発表はこれらが終わるまで公開を待つ */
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
  private adminAuthCleanupAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new RoomStore(ctx.storage.sql);
    this.store.ensureSchema();
  }

  async getStatus(): Promise<EventStatus> {
    return this.store.status();
  }

  /** 期限切れの管理認証記録を消す。送信元を変える攻撃で meta 表が増え続けないようにする */
  private cleanupAdminAuth(now: number): void {
    // 認証のたびに全行を書き直さない。期限切れの掃除は起きている DO では高々1分ごとにし、変わった行だけを書く
    if (now - this.adminAuthCleanupAt < ADMIN_CLEANUP_INTERVAL_MS) return;
    this.adminAuthCleanupAt = now;
    for (const row of this.store.metaEntries(ADMIN_AUTH_KEY_PREFIX)) {
      // 完全ロックの回数行と PIN の累計行は JSON ではなく永久に残す。掃除の対象外。
      // ここで消すと時間をまたいだ累計が積み上がらず、永久ロックが一度も発動しなくなる
      if (row.key.startsWith(RESET_LOCK_KEY_PREFIX) || row.key.startsWith(PIN_CUMULATIVE_KEY_PREFIX)) continue;
      const state = pruneAdminAuthState(parseAdminAuthState(row.value), now);
      const serialized = JSON.stringify(state satisfies AdminAuthState);
      if (state.lockedUntil > now || state.failures.length > 0 || state.pending.length > 0) {
        if (serialized !== row.value) this.store.setMetaValue(row.key, serialized);
      } else {
        this.store.deleteMetaValue(row.key);
      }
    }
  }

  /** 照合中の試行だけで枠が埋まったとき、確定を待って再判定する。確定すれば枠は外れ、失敗なら回数が増えるので待ちは必ず終わる */
  private readonly adminAuthSettleWaiters = new Map<string, Array<() => void>>();

  private waitForAdminAuthSettle(attemptKeys: string[], budgetMs: number): Promise<void> {
    // 予算は管理画面のタイムアウトより短く刻む。呼び出し側が消えたあとに枠だけ確保される状態を避ける
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        for (const attemptKey of attemptKeys) {
          const list = this.adminAuthSettleWaiters.get(attemptKey);
          if (!list) continue;
          const rest = list.filter((w) => w !== wake);
          if (rest.length === 0) this.adminAuthSettleWaiters.delete(attemptKey);
          else this.adminAuthSettleWaiters.set(attemptKey, rest);
        }
        resolve();
      };
      const wake = () => finish();
      const timer = setTimeout(finish, Math.min(budgetMs, ADMIN_PENDING_MS + 500));
      for (const attemptKey of attemptKeys) {
        const list = this.adminAuthSettleWaiters.get(attemptKey) ?? [];
        list.push(wake);
        this.adminAuthSettleWaiters.set(attemptKey, list);
      }
    });
  }

  private notifyAdminAuthSettled(attemptKey: string): void {
    const waiters = this.adminAuthSettleWaiters.get(attemptKey);
    if (!waiters) return;
    this.adminAuthSettleWaiters.delete(attemptKey);
    for (const wake of waiters) wake();
  }

  /** 照合の前に試行枠を確保する。確認と記録をこの1呼び出しで済ませるので、同時要求が上限を抜けない */
  /** 返り値はロック解除までの待ち時間。累計の上限へ達しているときは -1（永久。時間を置いても解けない） */
  async beginAdminAuth(attemptKeys: string[], attemptId: string, cumulativeKey?: string, now = Date.now()): Promise<number> {
    const startedAt = now;
    for (;;) {
      this.cleanupAdminAuth(now);
      const entries = attemptKeys.map((attemptKey) => {
        const key = ADMIN_AUTH_KEY_PREFIX + attemptKey;
        return { attemptKey, key, state: pruneAdminAuthState(parseAdminAuthState(this.store.metaValue(key)), now) };
      });
      // 永久の停止は確定済みの失敗だけで決める。照合中の試行には正しい PIN も混じり得るので、
      // 未確定の分まで数えると、上限の手前でまだ使える PIN に永久停止を返してしまう
      if (cumulativeKey !== undefined && this.#pinCumulativeCount(cumulativeKey) >= ADMIN_PIN_CUMULATIVE_MAX_FAILURES) return -1;
      let retryAfter = 0;
      const pendingFullKeys: string[] = [];
      for (const entry of entries) {
        const limit = adminAuthLimit(entry.attemptKey);
        if (entry.state.lockedUntil > now) {
          retryAfter = Math.max(retryAfter, entry.state.lockedUntil - now);
        } else if (entry.state.failures.length >= limit) {
          entry.state.lockedUntil = now + ADMIN_FAILURE_LOCK_MS;
          this.store.setMetaValue(entry.key, JSON.stringify(entry.state satisfies AdminAuthState));
          retryAfter = Math.max(retryAfter, ADMIN_FAILURE_LOCK_MS);
        } else if (entry.state.failures.length + entry.state.pending.length >= limit) {
          pendingFullKeys.push(entry.attemptKey);
        }
      }
      // 確定済みは上限に届かないが照合中を足すと上限に達するときは、並行の試行が上限を抜けないよう
      // 全体の枠が埋まっているのと同じく確定を待つ。確定で失敗が上限に達すれば次は永久停止になり、
      // 成功か失敗のどちらでも枠は外れるので待ちは必ず終わる
      if (cumulativeKey !== undefined) {
        const inFlightEntries = entries.filter((entry) => isGlobalAuthKey(entry.attemptKey));
        const inFlight = inFlightEntries.reduce((sum, entry) => sum + entry.state.pending.length, 0);
        if (inFlight > 0 && this.#pinCumulativeCount(cumulativeKey) + inFlight >= ADMIN_PIN_CUMULATIVE_MAX_FAILURES) {
          for (const entry of inFlightEntries) {
            if (!pendingFullKeys.includes(entry.attemptKey)) pendingFullKeys.push(entry.attemptKey);
          }
        }
      }
      if (retryAfter > 0) return retryAfter;
      if (pendingFullKeys.length === 0) {
        for (const entry of entries) {
          entry.state.pending.push({ id: attemptId, at: now });
          this.store.setMetaValue(entry.key, JSON.stringify(entry.state satisfies AdminAuthState));
        }
        return 0;
      }
      // 失敗ではなく照合中の試行だけで埋まっている。正しい PIN を拒否しないよう、先行の確定を待つ。
      // ただし無制限には待たない。攻撃で待機が積み上がるのを止めるため、上限を超えたら通常どおり 429 にする
      const remainingMs = startedAt + ADMIN_AUTH_WAIT_MAX_MS - now;
      const waitersFull = pendingFullKeys.some((attemptKey) => (this.adminAuthSettleWaiters.get(attemptKey)?.length ?? 0) >= ADMIN_AUTH_MAX_WAITERS);
      if (remainingMs <= 0 || waitersFull) {
        const oldestPending = Math.min(...entries.flatMap((entry) => entry.state.pending.map((p) => p.at)));
        return Number.isFinite(oldestPending) ? Math.max(1000, oldestPending + ADMIN_PENDING_MS - now) : 1000;
      }
      await this.waitForAdminAuthSettle(pendingFullKeys, remainingMs);
      now = Date.now();
    }
  }

  /** 照合結果を確定する。成功で消すのは送信元の失敗だけにし、全体の失敗は時間窓まで残す。
      予約が期限切れで消えたあとの遅い確定は反映しない。新しいロックを古い成功で外さないためで、
      戻り値は確定が有効だったかどうか（呼び出し元は無効ならセッションを発行しない） */
  async finishAdminAuth(attemptKeys: string[], attemptId: string, success: boolean, cumulativeKey?: string, now = Date.now()): Promise<boolean> {
    this.cleanupAdminAuth(now);
    let valid = false;
    let counted = false;
    for (const attemptKey of attemptKeys) {
      const key = ADMIN_AUTH_KEY_PREFIX + attemptKey;
      const state = pruneAdminAuthState(parseAdminAuthState(this.store.metaValue(key)), now);
      const wasPending = state.pending.some((p) => p.id === attemptId);
      state.pending = state.pending.filter((p) => p.id !== attemptId);
      if (wasPending) {
        valid = true;
        if (success) {
          if (!isGlobalAuthKey(attemptKey)) {
            state.failures = [];
            state.lockedUntil = 0;
          }
        } else {
          state.failures.push(now);
          if (state.failures.length >= adminAuthLimit(attemptKey)) state.lockedUntil = now + ADMIN_FAILURE_LOCK_MS;
        }
      }
      this.store.setMetaValue(key, JSON.stringify(state satisfies AdminAuthState));
      this.notifyAdminAuthSettled(attemptKey);
      counted ||= wasPending;
    }
    // 失敗の累計は時間窓に関係なく数え、正しい PIN で入っても消さない。消すと運営者が入るたびに攻撃者の分まで帳消しになる。
    // キーは管理トークンの値から決まるので、運営者がトークンを入れ替えれば数え直しになる（＝解除の口）
    if (cumulativeKey !== undefined && counted && !success) {
      const key = PIN_CUMULATIVE_KEY_PREFIX + cumulativeKey;
      this.store.setMetaValue(key, String(this.#pinCumulativeCount(cumulativeKey) + 1));
    }
    return valid;
  }

  /** 累計の読み出しはこのクラスの内側だけにする。RPC へ数を返す口を増やさない */
  #pinCumulativeCount(cumulativeKey: string): number {
    return parseLockCount(this.store.metaValue(PIN_CUMULATIVE_KEY_PREFIX + cumulativeKey));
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
    const now = Date.now();
    this.ensureSyncProgress(this.expiryNow(now));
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
    const startsAt = now + START_DELAY_MS;
    this.store.setStatus("closed");
    this.store.setSyncProgress(FIRST_MAIN_STEP, startsAt);
    this.store.moveAllToStep(FIRST_MAIN_STEP, startsAt);
    // 開始で回答が集まり始める。受付中に確認した世代のリセットが進行中のデータを消せないよう世代を進める。
    // 進めるのは永続側だけにする。メモリ側は結果発表の待ち合わせの照合に使う
    this.store.setMetaValue("reset_gen", String(this.currentGeneration() + 1));
    return { ok: true, status: "closed" };
  }

  async getState(pid: string | null): Promise<ClockedState> {
    const status = this.store.status();
    const now = Date.now();
    this.ensureSyncProgress(this.expiryNow(now));
    const row = pid ? this.progressPractice(pid, now, status) : null;
    if (!row) return { ...anonymousView(status), clockNow: now };
    return { ...this.render(row, status, now, now), clockNow: now };
  }

  /** displayIndex は画面上の番号（0〜3）。参加者ごとの並びから元の番号に戻して採点する */
  async answer(pid: string, qid: string, displayIndex: number): Promise<RoomResult<ClockedAnswer>> {
    // 受付から記録までは await を置かず 1 回の同期処理で終わらせる。並びの種（HMAC）も同期実装なので、
    // 処理の途中で Durable Object が止められて受付済みの回答だけ消える経路はない。
    // 途中で止まった場合は書き込み自体が無いので、再送が新しい回答として正しく処理される
    // 締切と回答時間は、回答を受け付けた時刻で決める（受付後の処理時間を含めない）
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
      const order = this.orderFor(pid, qid, questionAt(qIndex).choices.length);
      const now = Date.now();
      this.ensureSyncProgress(this.expiryNow(now));
      const status = this.store.status();
      const row = this.store.participant(pid);
      if (!row) return { ok: false, error: "no-participant" };
      // 同じ問題への再送は記録を変えず、その問題の判定と、今の進行状態を別々に返す（仕様書 §4）
      const stored = this.store.answer(pid, qIndex);
      // 受付時点では発表前だった回答は残す。処理は同期的なので結果発表へ途中で切り替わることはないが、
      // 結果発表は pendingAnswers が空になるまで待ち、公開済みの最終順位があとから変わらないようにする
      if (statusAtReceive !== "revealed") {
        if (!stored && !wasCurrent) return { ok: false, error: "not-current" };
        // 時間切れの確定で仮の行が先に入っていても、受付時刻が猶予内なら届いた回答で上書きする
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
          state: this.render(current, status, now, now, pending),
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
    const status = this.store.status();
    const byStep: Record<string, number> = {
      ...Object.fromEntries(STEPS.map((s) => [stepLabel(s), 0])),
      "waiting-start": 0,
      result: 0,
    };
    for (const p of participants) {
      // 練習を終えて開始待ちにいる人は cursor が第1問を指すが、同期開始前なので出題済みではない。
      // 開始の予告中（startedAt が未来）も、参加者の画面と同じく開始待ちとして数える
      const label =
        status === "revealed"
          ? "result"
          : (!sync || now < sync.startedAt) && p.cursor >= FIRST_MAIN_STEP
            ? "waiting-start"
            : stepLabel(stepAt(p.cursor));
      byStep[label] = (byStep[label] ?? 0) + 1;
    }
    return {
      eventStatus: status,
      participants: participants.length,
      finished: participants.filter((p) => p.finishedAt !== null).length,
      byStep,
      questions: this.questionCounts(),
      generation: this.currentGeneration(),
      syncStarted: sync !== null && now >= sync.startedAt,
    };
  }

  /** 参加者を作らず、同期中の公開段階だけを進行役へ返す。 */
  async presenterView(): Promise<{ state: StateView; participants: number; answered: number }> {
    const now = Date.now();
    this.ensureSyncProgress(this.expiryNow(now));
    const sync = this.store.syncProgress();
    const step = stepAt(sync?.step ?? 0);
    const status = this.store.status();
    const participants = this.store.allParticipants().length;
    const base: StateView = {
      phase: "waiting-start", eventStatus: status, nickname: null, step: sync?.step ?? 0,
      questionNumber: step.kind === "question" ? step.index + 1 : null, totalQuestions: TOTAL_QUESTIONS,
      question: null, nextChangeMs: sync ? nextSyncChangeMs(sync, step, now) : null,
      lastResult: null, ranking: null, summary: null,
    };
    if (status === "revealed") {
      base.phase = "result";
      base.ranking = rankingView({ kind: "final" }, this.rankInputs(), "");
      return { state: base, participants, answered: 0 };
    }
    if (!sync || now < sync.startedAt) return { state: base, participants, answered: 0 };
    if (step.kind === "ranking") {
      if (!this.resultsSettling(sync, step)) {
        base.phase = "ranking";
        base.ranking = rankingView({ kind: "checkpoint", checkpoint: step.checkpoint }, this.rankInputs(), "");
      } else {
        base.phase = "answer-wait";
        base.nextChangeMs = null;
      }
      return { state: base, participants, answered: 0 };
    }
    if (step.kind !== "question") {
      base.phase = "waiting-reveal";
      return { state: base, participants, answered: 0 };
    }
    const question = questionAt(step.index);
    const answered = this.store.submittedCount(step.index);
    if (now >= feedbackStartsAt(sync.startedAt) && !this.hasPendingAnswers(step.index)) {
      base.phase = "feedback";
      base.lastResult = resultView(step.index, timeoutAnswer(question.id));
    } else {
      base.phase = "question";
      base.question = {
        qid: question.id, text: question.text,
        choices: applyOrder(question.choices, this.orderFor("presenter", question.id, question.choices.length)),
        remainingMs: Math.max(0, sync.startedAt + TIME_LIMIT_MS - now), figure: question.figure,
      };
    }
    return { state: base, participants, answered };
  }

  async setStatus(next: EventStatus): Promise<{ ok: true; status: EventStatus } | { ok: false }> {
    const now = Date.now();
    this.ensureSyncProgress(this.expiryNow(now));
    const current = this.store.status();
    if (current === next) return { ok: true, status: current };
    if (!TRANSITIONS[current].includes(next)) return { ok: false };
    // 同期クイズの開始後に受付へ戻すと、遅れて参加した人だけ問題を読めずに進めない
    if (next === "open" && this.store.syncProgress()) return { ok: false };
    // 開始前に発表すると、その部屋では同期クイズを始められず、全員の参加し直しが要る。
    // 管理画面の誤操作でイベントを潰さないよう、第1問の開始時刻に達した部屋だけ発表できる
    const sync = this.store.syncProgress();
    if (next === "revealed" && (!sync || now < sync.startedAt)) return { ok: false };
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
      // 受付を開き直すと参加者が増え得る。開く前の世代で確認したリセットが、
      // 再開後の参加者まで消さないように世代を進める。進めるのは永続側だけにする。
      // メモリ側は結果発表の待ち合わせの照合に使うので、ここで動かすと発表処理が残る
      if (next === "open") {
        this.store.setMetaValue("reset_gen", String(this.currentGeneration() + 1));
      }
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

  /** リセットの回答の失敗が上限へ達しているか。回答の値ごとに数える。
      シークレットを更新すると別の値になるので、更新が解除の口になる */
  #resetAnswerLocked(answerKey: string): boolean {
    return parseLockCount(this.store.metaValue(`${RESET_LOCK_KEY_PREFIX}${answerKey}`)) >= RESET_ANSWER_MAX_FAILURES;
  }

  /** 回答の失敗を永久に数える。正解しても消えない。同期ストレージの読み書きだけで完結させ、並行の要求でも数え漏らさない */
  #noteResetAnswerFailure(answerKey: string): void {
    const key = `${RESET_LOCK_KEY_PREFIX}${answerKey}`;
    this.store.setMetaValue(key, String(parseLockCount(this.store.metaValue(key)) + 1));
  }

  /** リセットの試行を確定する。回答の照合は呼び出し元に委ねず、このバインディングのシークレットでここが行う。
      照合の結果を引数で受け取る作りだと、経路の追加やデプロイ切り替え中の別の版から確認なしで消去できてしまう。
      照合とキーの導出（await を挟む）ではストレージに触れず、ロックの確認・失敗の計上・世代の照合と消去は
      待ちを挟まない同期の1処理で行う。Durable Object は同期コードの途中で他の要求を割り込ませないので、
      並行して送られた要求も上限を超えて照合できない。3 回目の失敗が確定したあとの要求は、正解でも消去を実行しない */
  async tryResetWithAnswer(answer: string, expectedGeneration: number, answerFingerprint: string): Promise<"locked" | "wrong" | "reset" | "stale" | "skew"> {
    const configured = this.env.ADMIN_RESET_ANSWER;
    if (typeof configured !== "string" || configured.trim().length === 0) throw new Error("ADMIN_RESET_ANSWER is not configured");
    const normalizedConfigured = configured.trim().normalize("NFC");
    // シークレットを更新した直後は、ワーカーとこのバインディングで設定がずれることがある。
    // ずれたまま照合すると、新しい正答を誤答として数え、古い回答で消去が通ってしまう。
    // 呼び出し元が持つ設定の指紋と一致しなければ、消去も計上もせず再試行を促す。指紋は保存しないので、
    // ストレージを読む人が手元で候補を照合する材料にはならない
    const ownFingerprint = await hmacSha256Hex(`reset-fp:${normalizedConfigured}`, "reset-answer-fingerprint-fixed-key-000000");
    if (answerFingerprint !== ownFingerprint) return "skew";
    const answerOk = await matchesSecret(answer.trim().normalize("NFC"), normalizedConfigured, "ADMIN_RESET_ANSWER", 1);
    // 識別子は非常用トークンを鍵にした HMAC にする。鍵なしのハッシュだと、ストレージを読める人が
    // 3 回の上限とは無関係に手元で候補を照合できる（回答は推測しやすい値になりがち）。
    // 非常用トークンは 32 文字以上の乱数で、入れ替えは紛失時だけの稀な操作とし、
    // 入れ替えるとロックの累計は数え直しになる（解除の口は回答の更新が正規）。回答を更新しても識別子が変わりロックは解ける
    // 非常用トークンは起動時の設定検査が保証している（無ければワーカーが全経路を止める）
    const answerKey = await hmacSha256Hex(`reset-answer:${normalizedConfigured}`, this.env.ADMIN_RECOVERY_TOKEN as string);
    // ここから同期の確定処理。世代の違う要求は何も数えずに差し戻す。受付の再開前に開いた確認画面や、
    // 遅れて届いた再送が、現行のイベントの枠を誤って消費しないようにする。世代が違えば回答の正誤に関係なく
    // 同じ応答なので、この経路からは回答の当たり外れも分からない
    if (expectedGeneration !== this.currentGeneration()) return "stale";
    if (this.#resetAnswerLocked(answerKey)) return "locked";
    if (!answerOk) {
      this.#noteResetAnswerFailure(answerKey);
      return "wrong";
    }
    this.#applyReset();
    return "reset";
  }

  /** テスト専用。HTTP 経路からは公開しない。PIN 認証の失敗回数とロックをすべて消す。
      回答の完全ロックまで消える公開 RPC を本番に残さないため、テスト用のバインディングがない環境では例外にする */
  testOnlyClearAdminAuth(): void {
    if (this.env.NISA_TEST_AUTH_CLEAR !== "1") throw new Error("test-only method requires NISA_TEST_AUTH_CLEAR binding");
    this.store.deleteMetaPrefix(ADMIN_AUTH_KEY_PREFIX);
  }

  /** イベントの世代。リセットのたびに進む。Durable Object が起き直しても残るようストレージに置き、
      確認画面を開いた時点の値と消す直前の値を照合できるようにする */
  currentGeneration(): number {
    const raw = this.store.metaValue("reset_gen");
    const parsed = raw === null ? 0 : Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /** リハーサルの後や、イベント終了後に、参加者・回答・イベント状態をすべて消す（仕様書 §7）。
      秘密の質問・ロック・世代の確認を必ず通すため、消去の実行は RPC から届かないプライベートメソッドに閉じ込める。
      公開メソッドにすると、デプロイの切り替え中に残る旧版のワーカーや、今後の経路の追加から確認なしで呼べてしまう */
  #applyReset(): void {
    // イベントの参加者・回答は消すが、PIN の総当たりロックまで消えるとリセットが回避口になる。
    // deleteAll で消して書き戻すと途中の停止で鍵を失うので、認証行には触れずイベント行だけを消す
    // 永続側の世代は消す前に読む。reset_gen は認証行の接頭辞ではないので、イベント行と一緒に消える
    const nextGeneration = this.currentGeneration() + 1;
    this.store.deleteEventRows(ADMIN_AUTH_KEY_PREFIX);
    this.orderCache.clear();
    this.pendingAnswers.clear();
    this.settledSyncQuestions.clear();
    this.generation += 1;
    // 永続側の世代はイベント行を消したあとに進める。消す途中で止まっても世代だけ先行しないように
    this.store.setMetaValue("reset_gen", String(nextGeneration));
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
    // 回答の処理は同期的なので、ここで未回答なのは本当に答えていない人だけ。万一の欠けに備え、
    // 既存の行は INSERT OR IGNORE で飛ばし、timed_out の行だけは recordAnswer が本物の回答で上書きできるようにしてある
    this.store.insertTimeoutsForUnanswered(qIndex, timeoutAnswer(questionAt(qIndex).id), settledAt);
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
    // 完走から発表までの順位は返さない。返すと開発者ツールで覗けるうえ、表示の切り替わりが曖昧になる
    if (status === "revealed") kind = { kind: "final" };
    else if (sync && step.kind === "ranking") kind = { kind: "checkpoint", checkpoint: step.checkpoint };
    if (!kind) return null;
    return rankingView(kind, this.rankInputs(), row.pid);
  }

  /** 読み込みも並びの計算もすべて同期。await を置かないので、描画の途中で他の処理は割り込めない */
  private render(
    row: ParticipantRow,
    status: EventStatus,
    now: number,
    clockNow: number,
    exceptPending?: PendingAnswer,
  ): StateView {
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
      startDelayMs: START_DELAY_MS,
      lastResult: null,
      ranking: resultsSettling ? null : this.rankingFor(row, status),
      summary: null,
    };
    if (status === "revealed") return { ...base, phase: "result", summary: finishSummary(myAnswers, visibleQuestionCount(step)) };
    if (!sync) {
      if (qIndex !== PRACTICE_INDEX) return { ...base, phase: "waiting-start", questionNumber: null };
      const answered = this.store.answer(row.pid, qIndex);
      if (answered) return { ...base, phase: "feedback", lastResult: resultView(qIndex, answered) };
      return { ...base, phase: "practice", question: this.questionView(row, qIndex, row.deliveredAt ?? now, clockNow) };
    }
    if (step.kind === "ranking") {
      // 締切内に受け付けた回答の確定を待つ。先に順位を公開すると、確定後に表示中の順位が変わる
      if (resultsSettling) return { ...base, phase: "answer-wait", questionNumber: null, ranking: null };
      return { ...base, phase: "ranking" };
    }
    if (step.kind === "done") {
      // 第10問でも同じく、締切内の回答が確定するまで完走集計を出さない
      if (resultsSettling) return { ...base, phase: "answer-wait", questionNumber: null, ranking: null, summary: null };
      return { ...base, phase: "waiting-reveal", summary: finishSummary(myAnswers, TOTAL_QUESTIONS) };
    }
    if (qIndex === null) return { ...base, phase: "waiting-reveal", summary: finishSummary(myAnswers, visibleQuestionCount(step)) };
    // 同期開始の予告中はまだ問題を配らない。nextChangeMs が始まる時刻を指すので、全端末が同時に第1問へ切り替わる
    if (qIndex !== PRACTICE_INDEX && now < sync.startedAt) return { ...base, phase: "waiting-start", questionNumber: null };
    const answered = this.store.answer(row.pid, qIndex);
    if (sync && now >= feedbackStartsAt(sync.startedAt) && !this.hasPendingAnswers(qIndex, exceptPending)) {
      const result = answered ?? timeoutAnswer(questionAt(qIndex).id);
      return { ...base, phase: "feedback", lastResult: resultView(qIndex, result) };
    }
    if (answered) {
      const submittedChoiceText = answered.choiceIndex === null ? null : (questionAt(qIndex).choices[answered.choiceIndex] ?? null);
      return { ...base, phase: "answer-wait", submittedChoiceText };
    }
    return { ...base, phase: "question", question: this.questionView(row, qIndex, sync?.startedAt ?? now, clockNow) };
  }

  private dropOrderCache(pid: string): void {
    const prefix = `${pid}:`;
    for (const key of this.orderCache.keys()) if (key.startsWith(prefix)) this.orderCache.delete(key);
  }

  private orderFor(pid: string, qid: string, length: number): number[] {
    const key = `${pid}:${qid}`;
    const cached = this.orderCache.get(key);
    if (cached) return cached;
    const order = shuffleOrder(this.env.SHUFFLE_SECRET, pid, qid, length);
    this.orderCache.set(key, order);
    return order;
  }

  private questionView(row: ParticipantRow, qIndex: number, deliveredAt: number, now: number): QuestionView {
    const q = questionAt(qIndex);
    const order = this.orderFor(row.pid, q.id, q.choices.length);
    return {
      qid: q.id,
      text: q.text,
      choices: applyOrder(q.choices, order),
      remainingMs: Math.max(0, deliveredAt + TIME_LIMIT_MS - now),
      figure: q.figure,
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
