import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { ADMIN_TOKEN_UNTHROTTLED_LENGTH, isAdminTokenFormat } from "../shared/admin-token";
import { adminStepLabel, adminTokenErrorMessage } from "./admin-ui-logic";
import type { AdminReview, AdminStats, EventStatus } from "../shared/types";
import { AdminReviewView } from "./AdminReview";

const START_REJECT_MESSAGES: Record<string, string> = {
  closing: "結果の発表を処理しています。終わってからもう一度押してください",
  "already-finished": "この部屋では結果の発表または完走が済んでいます。次の回にはリセットが必要です",
  "not-open": "受付を開いて、参加を集めてから開始してください",
  "no-participants": "参加者がいません。受付を開いて参加を集めてから開始してください",
  "stale-data": "以前の回答や配信の記録が残っています。「テストデータの消去」でリセットしてから開始してください",
};

const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  waiting: "受付前",
  open: "受付中",
  closed: "受付終了",
  revealed: "結果発表済み",
};

// PIN のロックは送信元と全体の両方にかかる。運営者は待つほか、非常用トークンを同じ入力欄に入れればすぐに入れる
function rateLimitMessage(err: Error, action = "開き直してください"): string {
  const retryAfter = Number((err as Error & { retryAfter?: number }).retryAfter);
  const hint = "非常用トークンを入力すれば、待たずに入れます";
  if (!Number.isFinite(retryAfter) || retryAfter <= 0) return `確認が多すぎます。10分ほど待ってから${action}。${hint}`;
  const minutes = Math.ceil(retryAfter / 60);
  return `確認が多すぎます。${minutes}分ほど待ってから${action}。${hint}`;
}

async function adminRequest<T>(path: string, token: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const bodyText = (await res.json().catch(() => null)) as { error?: string; reason?: string } | null;
      const err = new Error(bodyText?.error ?? `HTTP ${res.status}`) as Error & { reason?: string };
      if (bodyText?.reason) err.reason = bodyText.reason;
      const retryAfter = Number(res.headers.get("Retry-After"));
      if (Number.isFinite(retryAfter)) (err as Error & { retryAfter?: number }).retryAfter = retryAfter;
      throw err;
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw new Error("timeout");
    throw err;
  } finally {
    window.clearTimeout(timeout);
  }
}

// サーバー側のログアウトは同時に1つだけに束ねる。自動（設定不備や Cookie 確認の失敗）と手動が重なると、
// 遅れて届いた終了の応答（Set-Cookie の削除）が、入り直しで発行された新しい Cookie を消すことがある。
// 入り直しはこの待ちを完了してから始める
let pendingServerLogout: Promise<boolean> | null = null;
// 削除を確認できないまま終わったログアウトがあるか。Cookie が端末に残っているかもしれないので、
// 確認できるまで次のサインインへ進まず、警告も消さない
let serverLogoutUnconfirmed = false;

// 再読み込みをまたいで「ログアウトを確認できていない」ことを覚える鍵。秘密は入れない。
// localStorage にするのは、タブを閉じてもセッション Cookie が生きている間は穴が残るためで、
// ブラウザーを閉じれば Cookie 自体が消えるので、残ったフラグは次回の安い削除要求で済む
const LOGOUT_PENDING_KEY = "admin-logout-pending";
function markLogoutPending(): void {
  try { window.localStorage.setItem(LOGOUT_PENDING_KEY, "1"); } catch { /* 書けない環境ではページ内のフラグだけでカバーする */ }
}
function clearLogoutPending(): void {
  try { window.localStorage.removeItem(LOGOUT_PENDING_KEY); } catch { /* 読み書きできない環境では無視する */ }
}
function logoutPendingPersisted(): boolean {
  try { return window.localStorage.getItem(LOGOUT_PENDING_KEY) === "1"; } catch { return false; }
}

function requestServerLogout(): Promise<boolean> {
  if (!pendingServerLogout) {
    markLogoutPending();
    pendingServerLogout = adminRequest("/api/admin/logout", "", {})
      .then(() => true, () => false)
      .then((ok) => {
        pendingServerLogout = null;
        serverLogoutUnconfirmed = !ok;
        if (ok) clearLogoutPending();
        return ok;
      });
  }
  return pendingServerLogout;
}


function actionErrorMessage(err: unknown, startReason?: string, action = ""): string {
  if (startReason) return startReason;
  if (!(err instanceof Error)) return "操作できませんでした";
  if (err.message === "reset-requires-recovery") return "消去には非常用トークンが必要です。PIN や管理セッションでは消せません";
  if (err.message === "bad-reset-answer") return "秘密の質問の回答が違います。3回間違えると消去がロックされます";
  if (err.message === "reset-locked") return "秘密の質問の回答がロックされています。運営者はシークレットを更新してください";
  if (err.message === "stale-generation") return "表示が古くなっています。集計の更新後にもう一度お願いします";
  if (err.message === "config-skew") return "サーバー側の設定反映を待っています。少し待ってからもう一度お願いします";
  if (err.message === "invalid-transition") return "その状態には移れません";
  // PIN 運用では、非常用トークンと違う値は PIN の照合へ進む。PIN が使えない状態（pin-retired）でも原因は打ち間違い
  if ((err.message === "forbidden" || err.message === "pin-retired") && action === "reset") return "消去用トークンが違います。PIN 運用では非常用トークン、長い管理トークン運用では管理トークンを確かめてください。打ち間違いは PIN の失敗回数に数えられることがあります";
  // 照合中の枠が期限切れになったときの応答。結果が分からないままなので、やり直しを案内する
  if (err.message === "auth-expired") return "確認が古くなりました。状態を確かめてから、もう一度お願いします";
  if (err.message === "rate-limited") return action === "reset" ? "消去の確認が多すぎます。10分ほど待ってからもう一度お願いします。PIN の確認枠も消費していることがあります" : rateLimitMessage(err);
  return "操作できませんでした";
}

export function AdminApp() {
  const [token, setToken] = createSignal("");
  const [signedIn, setSignedIn] = createSignal(false);
  const [sessionChecked, setSessionChecked] = createSignal(false);
  const [stats, setStats] = createSignal<AdminStats | null>(null);
  // 操作の案内（開始を断った理由など）を集計の通信失敗で上書きしないよう、種類ごとに分けて保持する。
  // 表示は操作の案内を優先する
  const [messages, setMessages] = createSignal<{ stats: string; action: string }>({ stats: "", action: "" });
  const error = () => messages().action || messages().stats;
  const [busy, setBusy] = createSignal("");
  const [resetToken, setResetToken] = createSignal("");
  const [resetAnswer, setResetAnswer] = createSignal("");
  const [resetMessage, setResetMessage] = createSignal("");
  const [resetError, setResetError] = createSignal("");
  const [resetGeneration, setResetGeneration] = createSignal<number | null>(null);
  const [reviewOpen, setReviewOpen] = createSignal(false);
  const [review, setReview] = createSignal<AdminReview | null>(null);
  const [reviewLoading, setReviewLoading] = createSignal(false);
  const [reviewError, setReviewError] = createSignal("");
  let resetBoxRef!: HTMLDetailsElement;
  createEffect(() => {
    if (!signedIn()) {
      setResetToken("");
      setResetAnswer("");
      setResetMessage("");
      setResetError("");
      setResetGeneration(null);
      setReviewOpen(false);
      setReview(null);
      setReviewError("");
    }
  });
  let session = 0;
  let refreshSeq = 0;
  let appliedRefreshSeq = 0;

  function showError(kind: "stats" | "action", message: string) {
    setMessages((prev) => ({ ...prev, [kind]: message }));
  }

  function clearError(kind: "stats" | "action") {
    setMessages((prev) => ({ ...prev, [kind]: "" }));
  }
  let timer: number | undefined;
  let refreshInFlight = false;
  let refreshQueued = false;
  let queuedInitial = false;

  async function refresh(force = false, initial = false) {
    if (!signedIn()) return;
    if (refreshInFlight) {
      // 操作直後の更新だけは保留し、操作前の古い集計で上書きされたままにしない。
      // 初回認証の区別も引き継ぐ。捨てると定期取得が PIN を無制限に再送し得る
      if (force) {
        refreshQueued = true;
        queuedInitial ||= initial;
      }
      return;
    }
    refreshInFlight = true;
    try {
      do {
        const passInitial = initial || queuedInitial;
        refreshQueued = false;
        queuedInitial = false;
        initial = false;
        const sessionAtStart = session;
        const requestSeq = ++refreshSeq;
        const usedToken = token();
        try {
          const nextStats = await adminRequest<AdminStats>("/api/admin/stats", usedToken);
          if (sessionAtStart !== session || requestSeq <= appliedRefreshSeq) continue;
          // 初回の PIN 認証では、PIN を捨てる前に Cookie だけで届くか確かめる。
          // Cookie を拒否するブラウザーだと、捨てた途端にすべての操作が 403 になり、再入力しても同じ繰り返しになる
          if (passInitial && usedToken && usedToken.length < ADMIN_TOKEN_UNTHROTTLED_LENGTH) {
            // 失敗の理由を分ける。403 なら Cookie が残っていない確定、それ以外（切断・タイムアウト・5xx）は判別できない。
            // どちらでも発行済みのセッションが端末に残り得るので、フォームへ戻す前に必ずログアウトを確かめる。
            // 確かめないまま戻すと、共有端末で次の人が再読み込みするだけで管理画面に入れてしまう
            const probe = await adminRequest("/api/admin/stats", "").then(
              () => "ok" as const,
              (err: unknown) => (err instanceof Error && err.message === "forbidden" ? "forbidden" as const : "error" as const),
            );
            if (sessionAtStart !== session) continue;
            if (probe !== "ok") {
              appliedRefreshSeq = requestSeq;
              const logoutOk = await requestServerLogout();
              if (sessionAtStart !== session) continue;
              if (!logoutOk) showError("action", "サーバーでのログアウトを確認できませんでした。通信を確かめて、もう一度ログアウトしてください");
              showError(
                "stats",
                probe === "forbidden"
                  ? "ブラウザーで Cookie が無効になっています。Cookie を有効にしてから入り直してください"
                  : "認証の確認の途中で通信が切れました。もう一度入力してください",
              );
              setToken("");
              setStats(null);
              setSignedIn(false);
              continue;
            }
          }
          appliedRefreshSeq = requestSeq;
          setStats(nextStats);
          clearError("stats");
          // PIN は初回の照合だけに使い、成功後は HttpOnly Cookie だけで管理 API を呼ぶ
          if (usedToken && usedToken.length < ADMIN_TOKEN_UNTHROTTLED_LENGTH) setToken("");
        } catch (err) {
          if (sessionAtStart !== session || requestSeq <= appliedRefreshSeq) continue;
          appliedRefreshSeq = requestSeq;
          showError(
            "stats",
            err instanceof Error && err.message === "forbidden"
              ? usedToken
                ? "管理トークンが違います"
                : "管理セッションが切れました。もう一度入力してください"
              : err instanceof Error && err.message === "pin-retired"
                ? "PIN は累計の失敗が上限に達したため使えなくなっています。非常用トークンを入力してください。運営者は管理トークンの入れ替えで PIN を復活させられます"
                : err instanceof Error && err.message === "rate-limited"
                  ? rateLimitMessage(err)
                : err instanceof Error && err.message === "server-misconfigured"
                  ? "サーバーの設定に問題があります。運営者は設定を確かめてください"
                  : "管理情報を取得できませんでした",
          );
          if (err instanceof Error && err.message === "rate-limited") clearError("action");
          // セッション切れは入力の誤りではないので、直前の操作エラーは消して再入力の案内だけを残す
          if (err instanceof Error && err.message === "forbidden" && !usedToken) clearError("action");
          // 初回認証は通信エラーでもフォームへ戻す。サーバーでは失敗として数えられていることがあり、
          // 定期取得で同じ PIN を送り続けると上限に達する。成功後の定期取得の通信エラーではサインインを保つ
          if (passInitial || (err instanceof Error && (err.message === "forbidden" || err.message === "rate-limited" || err.message === "server-misconfigured" || err.message === "pin-retired"))) {
            // 初回認証では、応答の途中で切れてもサーバーがセッションを発行済みのことがある。
            // 拒否（403・429）では発行されないことが確定しているので、それ以外（通信の失敗・設定不備など）では消す。
            // 消え終わるまでフォームを有効にしない。入り直しの新しい Cookie を古い削除が消す競合を避ける
            // 設定不備でも生きているセッションは残る。フォームへ戻すなら Cookie を消さないと、
            // 設定が直ったあとに共有端末の次の人が再読み込みするだけで管理画面に入れてしまう。
            // ログアウトの経路は設定の検査より前に置いてあるので、設定不備の間も消せる
            // pin-retired も 403 の確定的な拒否で、サーバーは Cookie を発行する前に返す。
            // ここでログアウトを呼ぶと、別タブで有効なセッションまで消してしまうので対象外にする
            if ((passInitial && err instanceof Error && err.message !== "forbidden" && err.message !== "rate-limited" && err.message !== "pin-retired") ||
              (err instanceof Error && err.message === "server-misconfigured")) {
              // 発行済みかもしれない Cookie の削除を試す。確認できなければ、その旨を残す。
              // 黙ってフォームへ戻ると、共有端末で次の人が再読み込みするだけで管理画面に入れてしまう
              const logoutRes = await requestServerLogout();
              // 待っているあいだに利用者が入り直していることがある。新しい認証を古い処理で消さない
              if (sessionAtStart !== session) continue;
              if (!logoutRes) showError("action", "サーバーでのログアウトを確認できませんでした。通信を確かめて、もう一度ログアウトしてください");
            }
            // フォームへ戻すときは入力値も消す。正しい PIN が残ると、共有端末で次の人が開くだけで入れてしまう
            setToken("");
            // 古い集計と操作ボタンを残さない。設定不備と通信障害を見分けられなくなるため
            setStats(null);
            setSignedIn(false);
          }
        }
      } while (refreshQueued && signedIn());
    } finally {
      refreshInFlight = false;
    }
  }

  let resumingSession = false;

  async function resumeSession() {
    if (resumingSession) return;
    resumingSession = true;
    const generation = session;
    try {
      // 前のページでログアウトを確認できていないなら、再開より先に削除をやり直す。
      // 生きている Cookie を残したまま再開すると、共有端末では再読み込みだけで管理画面が開いてしまう。
      // 削除を確認できるまでは再開しない。通信が断しているなら集計も届かないので、操作性は変わらない
      if (logoutPendingPersisted()) {
        const logoutOk = await requestServerLogout();
        if (generation !== session) return;
        if (!logoutOk) {
          showError("action", "サーバーでのログアウトを確認できませんでした。通信を確かめて再読み込みしてください");
          setSessionChecked(true);
          return;
        }
      }
      const nextStats = await adminRequest<AdminStats>("/api/admin/stats", "");
      // 確認の途中でログアウトされたら結果を捨てる。終えたセッションを生き返らせない
      if (generation !== session) return;
      setStats(nextStats);
      clearError("stats");
      clearError("action");
      setSignedIn(true);
      setSessionChecked(true);
    } catch (err) {
      if (generation !== session) return;
      if (err instanceof Error && err.message === "forbidden") {
        // セッションが無ければ入力フォームを出す。未ログインの通常状態なのでエラーは見せない。
        // 通信の失敗を案内したあとでも、未ログインが確かめられた時点で通信は戻っているので消す
        clearError("stats");
        setSessionChecked(true);
      } else if (err instanceof Error && err.message === "server-misconfigured") {
        // 設定の欠落は通信障害ではない。再試行を続けず、設定を確かめる案内を出す。
        // 生きているセッションが残ったまま未ログインに見せると、設定の復旧後に共有端末の次の人が
        // 再読み込みするだけで管理画面に入れる。ログアウトの経路は設定の検査より前にあるので、ここでも消せる
        const logoutOk = await requestServerLogout();
        if (generation !== session) return;
        // 古い操作エラーが設定不備の案内を隠さないよう先に消す。ログアウトの警告は必要なら出し直す
        clearError("action");
        if (!logoutOk) showError("action", "サーバーでのログアウトを確認できませんでした。通信を確かめて、もう一度ログアウトしてください");
        showError("stats", "サーバーの設定に問題があります。運営者は設定を確かめてください");
        setSessionChecked(true);
      } else {
        // 通信の失敗でフォームへ進むと、生きている Cookie があるのに PIN を打たせてしまう。
        // ロック中ならその入力は 429 になるだけなので、Cookie の再確認を続ける
        showError("stats", "管理画面の確認に失敗しました。通信の回復後に自動で再確認します");
        // ログアウトで世代が進んだあとの再確認は捨てる。終えたはずのセッションをいつまでも追わない
        window.setTimeout(() => {
          if (generation === session) void resumeSession();
        }, 3000);
      }
    } finally {
      resumingSession = false;
    }
  }

  async function run(action: string, f: () => Promise<unknown>, reportError: (message: string) => void = (message) => showError("action", message)) {
    if (busy()) return;
    setBusy(action);
    clearError("action");
    let succeeded = false;
    try {
      await f();
      succeeded = true;
    } catch (err) {
      const reason = err instanceof Error ? (err as Error & { reason?: string }).reason : undefined;
      const startReason = reason ? START_REJECT_MESSAGES[reason] : undefined;
      if (err instanceof Error && err.message === "timeout") {
        // サーバーでは処理が進んでいることがある（結果発表は回答の確定を待つ）。失敗と決めつけず状態を取り直す
        succeeded = true;
        reportError("応答に時間がかかっています。状態の表示を確かめてください");
      } else {
        reportError(actionErrorMessage(err, startReason, action));
      }
    } finally {
      setBusy("");
    }
    // 操作そのものの完了と、その後の集計取得を分ける。集計が通信不良でも、次の操作を妨げない
    if (succeeded) void refresh(true);
  }

  async function signIn(event: SubmitEvent) {
    event.preventDefault();
    if (busy()) return;
    // 削除の再試行を待つ間も送信を一件に制限する。await の前に立てないと、
    // 続けて押された分だけ同じ PIN を送り、1 回の入力ミスで複数の試行枠を使ってしまう
    setBusy("login");
    try {
      await signInInner();
    } finally {
      setBusy("");
    }
  }

  async function signInInner() {
    // ログアウトの処理中に PIN を送ると、遅れて届く終了の応答（Set-Cookie の削除）が新しいセッションを消す。
    // 自動のログアウトは busy に載らないので、束ねた待ちの完了を確かめてから始める
    if (pendingServerLogout) await pendingServerLogout;
    // 前のログアウトを確認できていないなら先に再試行する。届いたか分からない Cookie を残したまま
    // 新しい認証へ進むと、失敗したときに共有端末へ古いセッションが残る。確認できるまで警告も消さない
    if (serverLogoutUnconfirmed) {
      const retryOk = await requestServerLogout();
      if (!retryOk) {
        showError("action", "サーバーでのログアウトを確認できませんでした。通信を確かめて、もう一度試してください");
        return;
      }
    }
    // 管理トークンは空白を含まない表示 ASCII に限定する。サーバー側の設定要件と同じ基準で先に確かめる
    const tokenError = adminTokenErrorMessage(token());
    if (tokenError) {
      showError("stats", tokenError);
      return;
    }
    session += 1;
    setStats(null);
    clearError("stats");
    clearError("action");
    setSignedIn(true);
    void refresh(true, true);
  }



  function captureResetGenerationIfNeeded() {
    if (resetGeneration() === null && stats()) setResetGeneration(stats()!.generation);
  }

  function clearResetEntry() {
    setResetToken("");
    setResetAnswer("");
    setResetGeneration(null);
  }

  function resetDetailsToggled() {
    if (!resetBoxRef.open) {
      clearResetEntry();
      setResetMessage("");
      setResetError("");
      return;
    }
    captureResetGenerationIfNeeded();
  }

  function changeResetToken(value: string) {
    captureResetGenerationIfNeeded();
    setResetToken(value);
  }

  function changeResetAnswer(value: string) {
    captureResetGenerationIfNeeded();
    setResetAnswer(value);
  }

  async function openReview() {
    setReviewOpen(true);
    setReviewError("");
    // 問題は開くたびに取り直す。管理画面を開いたままデプロイが入っても、古い問題のまま進行しない
    setReview(null);
    setReviewLoading(true);
    try {
      setReview(await adminRequest<AdminReview>("/api/admin/review", token()));
    } catch {
      setReviewError("問題の振り返りを読み込めませんでした。通信を確かめて、もう一度開いてください");
    } finally {
      setReviewLoading(false);
    }
  }

  async function resetAll() {
    const current = stats();
    if (!current) return;
    const expectedGeneration = resetGeneration();
    if (expectedGeneration === null) {
      setResetError("消去欄をいったん閉じて開き直し、消す対象を確かめてください");
      return;
    }
    if (current.generation !== expectedGeneration) {
      clearResetEntry();
      setResetError("消去対象のデータが変わりました。消去欄をいったん閉じて開き直し、消す対象を確かめてください");
      return;
    }
    const credential = resetToken();
    if (credential.length < ADMIN_TOKEN_UNTHROTTLED_LENGTH || !isAdminTokenFormat(credential)) {
      setResetError(`消去用トークンは${ADMIN_TOKEN_UNTHROTTLED_LENGTH}文字以上で、空白を含まない表示 ASCII で入力してください。PIN では送れません`);
      return;
    }
    // サーバーは前後の空白を除いて照合し、空になる回答を 400 で断る。送る前に止めて理由を出す
    if (resetAnswer().trim() === "") {
      setResetError("秘密の質問の回答を入力してください。空白だけでは送れません");
      return;
    }
    if (!window.confirm(`参加者・回答・順位・進行をすべて消して、受付前の状態に戻します。現在の表示は参加者 ${current.participants} 人、状態は「${EVENT_STATUS_LABELS[current.eventStatus]}」です。この操作は戻せません。よろしいですか。`)) {
      clearResetEntry();
      return;
    }
    setResetMessage("");
    setResetError("");
    const answer = resetAnswer();
    await run("reset", async () => {
      await adminRequest("/api/admin/reset", credential, { confirm: "RESET", answer, generation: expectedGeneration });
      setResetMessage("テストデータを消去しました。受付前の状態に戻っています");
    }, setResetError);
    clearResetEntry();
  }

  async function logout() {
    if (busy()) return;
    setBusy("logout");
    clearError("action");
    // 入力途中のトークンは通信を始める前に消す。応答を待つ間、平文のトークンが画面に残らないように
    session += 1;
    setStats(null);
    setToken("");
    setSignedIn(false);
    clearError("stats");
    setSessionChecked(true);
    // 戻り値で確かめる。束ねた要求は失敗を false で返す（例外にはならない）ので、catch には届かない。
    // 消せたか分からないまま黙って戻すと、共有端末で次の人が再読み込みするだけで管理画面に入れてしまう
    const logoutOk = await requestServerLogout();
    if (!logoutOk) showError("action", "サーバーでのログアウトを確認できませんでした。通信を確かめて、もう一度ログアウトしてください");
    setBusy("");
  }

  function setStatus(status: EventStatus) {
    return run(status, () => adminRequest("/api/admin/status", token(), { status }));
  }

  const syncStarted = () => stats()?.syncStarted === true;
  const showRevealHint = () => {
    const s = stats();
    return s !== null && s.syncStarted === false && s.eventStatus !== "revealed";
  };
  const syncStartUnknown = () => {
    const s = stats();
    return s !== null && s.syncStarted === undefined && s.eventStatus !== "revealed";
  };

  onMount(() => {
    void resumeSession();
    timer = window.setInterval(() => void refresh(), 2000);
    onCleanup(() => window.clearInterval(timer));
  });

  const entries = () => Object.entries(stats()?.byStep ?? {}).filter(([, count]) => count > 0);

  return (
    <main class="desk">
      <section class="sheet admin-sheet">
        <p class="kicker">運営用</p>
        <h1 class="title">NISA貧乏クイズ管理</h1>
        <Show when={!signedIn()}>
          <Show
            when={sessionChecked()}
            fallback={
              <div>
                <p class="fineprint">管理セッションを確認しています</p>
                <button class="btn" type="button" disabled={busy() !== ""} onClick={() => void logout()}>
                  ログアウト
                </button>
              </div>
            }
          >
            <form class="join-form" onSubmit={signIn}>
              <label class="field">
                <span>管理トークン</span>
                <input type="password" value={token()} onInput={(e) => setToken(e.currentTarget.value)} required autocomplete="off" />
              </label>
              <button class="btn btn-primary" type="submit" disabled={busy() !== ""}>開く</button>
            </form>
          </Show>
          <Show when={sessionChecked()}>
            <button class="btn" type="button" disabled={busy() !== ""} onClick={() => void logout()}>
              管理セッションを終了
            </button>
          </Show>
        </Show>
        <Show when={signedIn()}>
          <p><a href="/presenter" target="_blank" rel="noopener">進行画面を開く（別タブ）</a></p>
          <Show when={reviewOpen()}>
            <Show when={review()} fallback={
              <div>
                <Show when={reviewLoading()}><p class="fineprint">問題の振り返りを読み込んでいます</p></Show>
                <Show when={reviewError()}><p class="error" role="alert">{reviewError()}</p></Show>
                <button class="btn" type="button" onClick={() => setReviewOpen(false)}>管理に戻る</button>
              </div>
            }>
              {(data) => <AdminReviewView review={data()} questionStats={stats()?.questions ?? []} onClose={() => setReviewOpen(false)} />}
            </Show>
          </Show>
          <Show when={!reviewOpen()}>
          <div class="admin-status">
            <span>状態</span>
            <strong>{stats() ? EVENT_STATUS_LABELS[stats()!.eventStatus] : "確認中"}</strong>
          </div>
          <div class="admin-actions">
            <button class="btn" type="button" disabled={busy() !== "" || stats() === null} onClick={() => void setStatus("open")}>
              受付を開始
            </button>
            <button class="btn" type="button" disabled={busy() !== "" || stats() === null} onClick={() => void setStatus("closed")}>
              受付を終了
            </button>
            <button
              class="btn btn-primary"
              type="button"
              disabled={busy() !== "" || stats() === null}
              onClick={() => {
                if (window.confirm("受付を閉じて、全員の本番クイズを始めます。よろしいですか。")) {
                  void run("start", () => adminRequest("/api/admin/start", token(), { confirm: "START" }));
                }
              }}
            >
              同期クイズを開始
            </button>
            <button
              class="btn btn-danger"
              type="button"
              disabled={busy() !== "" || stats() === null || !syncStarted()}
              onClick={() => {
                if (
                  window.confirm(
                    "最終結果を発表します。本番の途中で発表すると、その時点で全員の回答受付が止まり、残りの問題は出題されません。この操作は戻せません。よろしいですか。",
                  )
                )
                  void setStatus("revealed");
              }}
            >
              結果を発表
            </button>
            <button class="btn" type="button" disabled={busy() !== "" || stats() === null} onClick={() => void openReview()}>
              問題の振り返り
            </button>
            <button class="btn" type="button" disabled={busy() !== "" || stats() === null} onClick={() => void logout()}>
              ログアウト
            </button>
          </div>
          <details class="reset-box" ref={resetBoxRef} onToggle={() => resetDetailsToggled()}>
            <summary>テストデータの消去</summary>
            <p class="fineprint">参加者・回答・順位・進行をすべて消して、受付前に戻します。本番の進行中には使わないでください。実行には消去用トークンと秘密の質問の回答が必要です。PIN 運用では非常用トークン、長い管理トークン運用では管理トークンを入力してください。</p>
            <label class="field">
              <span>消去用トークン</span>
              <input type="password" value={resetToken()} onInput={(e) => changeResetToken(e.currentTarget.value)} autocomplete="off" data-1p-ignore data-lpignore="true" data-bwignore />
            </label>
            <label class="field">
              <span>秘密の質問の回答</span>
              <input type="password" value={resetAnswer()} onInput={(e) => changeResetAnswer(e.currentTarget.value)} autocomplete="off" data-1p-ignore data-lpignore="true" data-bwignore />
            </label>
            <button class="btn btn-danger" type="button" disabled={busy() !== "" || stats() === null || !resetToken() || !resetAnswer()} onClick={() => void resetAll()}>
              テストデータを消去
            </button>
            <Show when={resetMessage()}>
              <p class="fineprint" role="status">{resetMessage()}</p>
            </Show>
            <Show when={resetError()}>
              <p class="error" role="alert">{resetError()}</p>
            </Show>
          </details>
          <Show when={showRevealHint()}>
            <p class="fineprint">第1問が始まると結果を発表できます</p>
          </Show>
          <Show when={syncStartUnknown()}>
            <p class="fineprint">サーバー側の更新を待っています。結果を発表できるか確認できるまで、発表ボタンは使えません</p>
          </Show>
          <Show when={stats()}>
            {(s) => (
              <>
                <div class="admin-counts">
                  <div><span>参加者</span><strong>{s().participants}</strong></div>
                  <div><span>完走</span><strong>{s().finished}</strong></div>
                </div>
                <section>
                  <h2 class="subhead">現在の位置</h2>
                  <Show when={entries().length > 0} fallback={<p class="fineprint">参加者はいません</p>}>
                    <ul class="admin-list">
                      <For each={entries()}>{([step, count]) => <li><span>{adminStepLabel(step)}</span><strong>{count} 人</strong></li>}</For>
                    </ul>
                  </Show>
                </section>
                <section>
                  <h2 class="subhead">問題ごとの正答数</h2>
                  <ol class="admin-list">
                    <For each={s().questions}>
                      {(q, index) => <li><span>第 {index() + 1} 問</span><strong>{q.correct} / {q.answered}</strong></li>}
                    </For>
                  </ol>
                </section>
              </>
            )}
          </Show>
          </Show>
        </Show>
        <Show when={error()}>
          <p class="error" role="alert">{error()}</p>
        </Show>
        <p class="fineprint">このページは管理トークンそのものを保存しません。PIN で開いた端末には、12時間有効な管理セッションが残ります。共有端末ではログアウトしてください。</p>
      </section>
    </main>
  );
}
