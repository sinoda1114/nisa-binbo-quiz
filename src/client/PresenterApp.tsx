import { Show, createSignal, onCleanup, onMount } from "solid-js";
import type { StateView } from "../shared/types";
import { FeedbackScreen, QuestionScreen, RankingList } from "./App";

type PresenterView = { state: StateView; participants: number; answered: number };

/** 応答が届くまでの時間を引き、投影の締切が実際より遅く見えないようにする。 */
function adjustPresenterTime(view: PresenterView, elapsedMs: number): PresenterView {
  const state = view.state;
  return {
    ...view,
    state: {
      ...state,
      ...(typeof state.nextChangeMs === "number" ? { nextChangeMs: Math.max(0, state.nextChangeMs - elapsedMs) } : {}),
      question: state.question ? { ...state.question, remainingMs: Math.max(0, state.question.remainingMs - elapsedMs) } : state.question,
    },
  };
}

export function PresenterApp() {
  const [view, setView] = createSignal<PresenterView | null>(null);
  const [error, setError] = createSignal("");
  const [authRequired, setAuthRequired] = createSignal(false);
  const [inputToken, setInputToken] = createSignal("");
  let token = "";
  let tokenVerified = false;
  let timer: number | undefined;
  let controller: AbortController | undefined;
  let disposed = false;
  let requestId = 0;
  async function refresh() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    controller?.abort();
    const currentController = new AbortController();
    controller = currentController;
    const currentRequest = ++requestId;
    const usedToken = token;
    const startedAt = performance.now();
    const wallStartedAt = Date.now();
    const timeout = window.setTimeout(() => currentController.abort(), 6_000);
    try {
      const res = await fetch("/api/admin/presenter", { signal: currentController.signal, cache: "no-store", headers: usedToken ? { Authorization: `Bearer ${usedToken}` } : {} });
      if (disposed || currentRequest !== requestId) return;
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        const code = await res.json().then((body) => (body as { error?: string } | null)?.error, () => undefined);
        if (disposed || currentRequest !== requestId) return;
        token = "";
        tokenVerified = false;
        setAuthRequired(true);
        throw new Error(res.status === 429 ? "認証が制限されています。時間を置くか非常用トークンを使ってください。"
          : code === "pin-retired" ? "PIN は失敗が上限に達したため使えません。非常用トークンを入力してください。"
            : usedToken ? "管理トークンが違います。" : "管理トークンを入力してください。");
      }
      if (!res.ok) throw new Error("通信できません。自動で再接続します。");
      const data = await res.json() as PresenterView;
      if (disposed || currentRequest !== requestId) return;
      const elapsed = Math.max(0, performance.now() - startedAt, Date.now() - wallStartedAt);
      tokenVerified = true;
      if (usedToken.length < 32) token = "";
      setAuthRequired(false);
      setView(adjustPresenterTime(data, elapsed));
      setError("");
    } catch (err) {
      if (!disposed && currentRequest === requestId) {
        // 初回の PIN は、応答が失われてもサーバーで試行として数えられ得るため自動再送しない。
        const unconfirmedToken = Boolean(usedToken && !tokenVerified && !authRequired());
        if (unconfirmedToken) { token = ""; setAuthRequired(true); }
        setView(null);
        setError(unconfirmedToken ? "認証を確認できませんでした。再入力してください。" : err instanceof DOMException && err.name === "AbortError" ? "通信が途切れました。自動で再接続します。" : err instanceof Error ? err.message : "通信できません。自動で再接続します。");
      }
    } finally {
      window.clearTimeout(timeout);
      if (!disposed && currentRequest === requestId && !authRequired()) timer = window.setTimeout(() => void refresh(), 1_500);
    }
  }
  onMount(() => void refresh());
  onCleanup(() => { disposed = true; requestId += 1; controller?.abort(); window.clearTimeout(timer); });
  const noop = () => {};
  return <main class="desk">
    <Show when={error()}><p role="alert" class="warning">{error()} <a href="/admin">管理画面を開く</a></p></Show>
    <Show when={authRequired()}><form class="sheet join-form" onSubmit={(event) => { event.preventDefault(); token = inputToken().trim(); tokenVerified = false; setInputToken(""); setAuthRequired(false); void refresh(); }}>
      <label class="field"><span>管理トークン</span><input type="password" value={inputToken()} onInput={(event) => setInputToken(event.currentTarget.value)} required autocomplete="off" /></label>
      <button class="btn btn-primary" type="submit">進行画面を開く</button>
    </form></Show>
    <Show when={view()} fallback={<section class="sheet"><h1>進行画面</h1><p>進行状況を確認しています。</p></section>}>
      {(v) => <>
        <p class="fineprint">進行画面 · 参加者 {v().participants} 人 <Show when={v().state.phase === "question" || v().state.phase === "feedback"}>· 回答 {v().answered} 人</Show></p>
        <Show when={v().state.phase === "question"}>
          <p class="fineprint">選択肢の並びは参加者ごとに異なります。</p>
          <QuestionScreen state={v().state} presenter onAnswered={noop} beginAction={() => 0} refresh={async () => { await refresh(); }} />
        </Show>
        <Show when={v().state.phase === "feedback"}>
          <FeedbackScreen state={v().state} presenter onNext={noop} beginAction={() => 0} refresh={async () => { await refresh(); }} />
        </Show>
        <Show when={v().state.phase === "ranking" || v().state.phase === "result"}>
          <section class="sheet"><h1>{v().state.phase === "ranking" ? `${v().state.ranking?.checkpoint} 問目までの順位` : "結果発表"}</h1>
            <Show when={v().state.ranking?.summary}>{(summary) => <RankingList summary={summary()} />}</Show>
          </section>
        </Show>
        <Show when={v().state.phase === "waiting-start" || v().state.phase === "waiting-reveal"}>
          <section class="sheet"><h1>{v().state.phase === "waiting-start" ? "クイズ開始を待っています" : "結果発表を待っています"}</h1><p>管理画面から進行できます。</p></section>
        </Show>
        <Show when={v().state.phase === "answer-wait"}><section class="sheet"><h1>回答を集計しています</h1><p>まもなく順位を表示します。</p></section></Show>
      </>}
    </Show>
  </main>;
}
