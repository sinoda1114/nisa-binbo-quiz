import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { isAdminTokenFormat } from "../shared/admin-token";
import type { AdminStats, EventStatus } from "../shared/types";

const STEP_LABELS: Record<string, string> = {
  practice: "練習",
  "waiting-start": "開始待ち",
  done: "完走",
  result: "結果発表",
};

const START_REJECT_MESSAGES: Record<string, string> = {
  closing: "結果の発表を処理しています。終わってからもう一度押してください",
  "already-finished": "この部屋では結果の発表または完走が済んでいます。次の回にはリセットが必要です",
  "not-open": "受付を開いて、参加を集めてから開始してください",
  "no-participants": "参加者がいません。受付を開いて参加を集めてから開始してください",
  "stale-data": "以前の回答や配信の記録が残っています。リセットしてから開始してください",
};

const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  waiting: "受付前",
  open: "受付中",
  closed: "受付終了",
  revealed: "結果発表済み",
};

function stepLabel(step: string): string {
  if (STEP_LABELS[step]) return STEP_LABELS[step];
  if (/^q\d+$/.test(step)) return `第 ${step.slice(1)} 問`;
  if (/^r\d+$/.test(step)) return `${step.slice(1)} 問目の順位`;
  return step;
}

async function adminRequest<T>(path: string, token: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const bodyText = (await res.json().catch(() => null)) as { error?: string; reason?: string } | null;
      const err = new Error(bodyText?.error ?? `HTTP ${res.status}`) as Error & { reason?: string };
      if (bodyText?.reason) err.reason = bodyText.reason;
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

export function AdminApp() {
  const [token, setToken] = createSignal("");
  const [signedIn, setSignedIn] = createSignal(false);
  const [stats, setStats] = createSignal<AdminStats | null>(null);
  // 操作の案内（開始を断った理由など）を集計の通信失敗で上書きしないよう、種類ごとに分けて保持する。
  // 表示は操作の案内を優先する
  const [messages, setMessages] = createSignal<{ stats: string; action: string }>({ stats: "", action: "" });
  const error = () => messages().action || messages().stats;
  const [busy, setBusy] = createSignal("");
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

  async function refresh() {
    if (!signedIn()) return;
    const sessionAtStart = session;
    const requestSeq = ++refreshSeq;
    try {
      const nextStats = await adminRequest<AdminStats>("/api/admin/stats", token());
      if (sessionAtStart !== session || requestSeq <= appliedRefreshSeq) return;
      appliedRefreshSeq = requestSeq;
      setStats(nextStats);
      clearError("stats");
    } catch (err) {
      if (sessionAtStart !== session || requestSeq <= appliedRefreshSeq) return;
      appliedRefreshSeq = requestSeq;
      showError("stats", err instanceof Error && err.message === "forbidden" ? "管理トークンが違います" : "管理情報を取得できませんでした");
      if (err instanceof Error && err.message === "forbidden") setSignedIn(false);
    }
  }

  async function run(action: string, f: () => Promise<unknown>) {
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
        showError("action", "応答に時間がかかっています。状態の表示を確かめてください");
      } else {
        showError(
          "action",
          startReason ?? (err instanceof Error && err.message === "invalid-transition" ? "その状態には移れません" : "操作できませんでした"),
        );
      }
    } finally {
      setBusy("");
    }
    // 操作そのものの完了と、その後の集計取得を分ける。集計が通信不良でも、次の操作を妨げない
    if (succeeded) void refresh();
  }

  function signIn(event: SubmitEvent) {
    event.preventDefault();
    // 管理トークンは空白を含まない表示 ASCII に限定する。サーバー側の設定要件と同じ基準で先に確かめる
    if (!isAdminTokenFormat(token())) {
      showError("stats", "管理トークンに使えない文字が入っています。貼り付けを確かめてください");
      return;
    }
    session += 1;
    setStats(null);
    clearError("stats");
    clearError("action");
    setSignedIn(true);
    void refresh();
  }

  function setStatus(status: EventStatus) {
    return run(status, () => adminRequest("/api/admin/status", token(), { status }));
  }

  onMount(() => {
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
          <form class="join-form" onSubmit={signIn}>
            <label class="field">
              <span>管理トークン</span>
              <input type="password" value={token()} onInput={(e) => setToken(e.currentTarget.value)} required autocomplete="off" />
            </label>
            <button class="btn btn-primary" type="submit">開く</button>
          </form>
        </Show>
        <Show when={signedIn()}>
          <div class="admin-status">
            <span>状態</span>
            <strong>{stats() ? EVENT_STATUS_LABELS[stats()!.eventStatus] : "確認中"}</strong>
          </div>
          <div class="admin-actions">
            <button class="btn" type="button" disabled={busy() !== ""} onClick={() => void setStatus("open")}>
              受付を開始
            </button>
            <button class="btn" type="button" disabled={busy() !== ""} onClick={() => void setStatus("closed")}>
              受付を終了
            </button>
            <button
              class="btn btn-primary"
              type="button"
              disabled={busy() !== ""}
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
              disabled={busy() !== ""}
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
            <button
              class="btn btn-danger"
              type="button"
              disabled={busy() !== ""}
              onClick={() => {
                if (window.confirm("参加者と回答をすべて消して、受付前の状態へ戻します。この操作は戻せません。よろしいですか。")) {
                  void run("reset", () => adminRequest("/api/admin/reset", token(), { confirm: "RESET" }));
                }
              }}
            >
              リセット
            </button>
          </div>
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
                      <For each={entries()}>{([step, count]) => <li><span>{stepLabel(step)}</span><strong>{count} 人</strong></li>}</For>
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
        <Show when={error()}>
          <p class="error" role="alert">{error()}</p>
        </Show>
        <p class="fineprint">このページは管理トークンを保存しません。再読み込みすると再入力が必要です。</p>
      </section>
    </main>
  );
}
