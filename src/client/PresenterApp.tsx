import { Show, createSignal, onCleanup, onMount } from "solid-js";
import type { StateView } from "../shared/types";
import { FeedbackScreen, QuestionScreen, RankingList } from "./App";

type PresenterView = { state: StateView; participants: number; answered: number };

export function PresenterApp() {
  const [view, setView] = createSignal<PresenterView | null>(null);
  const [error, setError] = createSignal("");
  let timer: number | undefined;
  let controller: AbortController | undefined;
  let disposed = false;
  async function refresh() {
    controller?.abort();
    controller = new AbortController();
    const timeout = window.setTimeout(() => controller?.abort(), 6_000);
    try {
      const res = await fetch("/api/admin/presenter", { signal: controller.signal, cache: "no-store" });
      if (res.status === 401 || res.status === 403) throw new Error("管理画面にログインしてから開いてください。");
      if (!res.ok) throw new Error("通信できません。自動で再接続します。");
      const data = await res.json() as PresenterView;
      if (!disposed) { setView(data); setError(""); }
    } catch (err) {
      if (!disposed) { setView(null); setError(err instanceof DOMException && err.name === "AbortError" ? "通信が途切れました。自動で再接続します。" : err instanceof Error ? err.message : "通信できません。"); }
    } finally {
      window.clearTimeout(timeout);
      if (!disposed) timer = window.setTimeout(() => void refresh(), 1_500);
    }
  }
  onMount(() => void refresh());
  onCleanup(() => { disposed = true; controller?.abort(); window.clearTimeout(timer); });
  const noop = () => {};
  return <main class="desk">
    <Show when={error()}><p role="alert" class="warning">{error()} <a href="/admin">管理画面を開く</a></p></Show>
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
      </>}
    </Show>
  </main>;
}
