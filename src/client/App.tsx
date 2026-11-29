import { For, Match, Show, Switch, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import type { RankingSummary, StateView } from "../shared/types";
import * as api from "./api";
import { joinCodeFromHash, joinErrorMessage, outcomeLabel, secondsLeft } from "./ui-logic";

const DISCLAIMER = "このクイズは教育目的で、投資助言ではありません。制度の内容は 2026 年 12 月時点のものです。";

export function App() {
  const [state, setState] = createSignal<StateView | null>(null);
  const [bootError, setBootError] = createSignal(false);
  let refreshing = false;
  let revision = 0;
  let terminalReveal = false;
  let lastResultCheck = 0;

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    const started = revision;
    try {
      const nextState = await api.getState();
      const resetAfterReveal = terminalReveal && nextState.eventStatus !== "revealed" && nextState.nickname === null;
      if (started === revision && (!terminalReveal || nextState.eventStatus === "revealed" || resetAfterReveal)) {
        terminalReveal = nextState.eventStatus === "revealed";
        setState(nextState);
      }
      setBootError(false);
    } catch {
      setBootError(true);
    } finally {
      refreshing = false;
    }
  }

  function receive(nextState: StateView) {
    if (terminalReveal && nextState.eventStatus !== "revealed") return;
    const current = state();
    if (current && nextState.eventStatus !== "revealed" && nextState.step < current.step) return;
    if (current?.phase === "feedback" && (nextState.phase === "question" || nextState.phase === "practice") && nextState.step === current.step) return;
    terminalReveal ||= nextState.eventStatus === "revealed";
    revision += 1;
    setState(nextState);
    setBootError(false);
  }

  onMount(() => {
    void refresh();
    // 受付開始や結果発表を待つ画面だけを定期確認する。出題中は端末側の残り時間で進める
    const timer = setInterval(() => {
      const s = state();
      if (!s) return;
      if (s.phase === "result") {
        const now = Date.now();
        if (now - lastResultCheck >= 15000) {
          lastResultCheck = now;
          void refresh();
        }
        return;
      }
      if ((!s.nickname && s.eventStatus !== "revealed") || s.phase === "waiting-reveal" || s.phase === "closed") {
        void refresh();
      } else {
        // 出題・判定・ランキングの画面でも、結果発表だけは操作なしで受け取る
        void api.getState().then((nextState) => {
          if (nextState.eventStatus === "revealed") receive(nextState);
        }).catch(() => undefined);
      }
    }, 2500);
    onCleanup(() => clearInterval(timer));
  });

  return (
    <main class="desk">
      <Show
        when={state()}
        fallback={
          <section class="sheet" aria-live="polite">
            <p class="kicker">NISA貧乏クイズ</p>
            <h1 class="title">{bootError() ? "通信できません" : "読み込み中です"}</h1>
            <p class="lead">
              {bootError()
                ? "受付の状態を取得できませんでした。通信を確かめて、再読み込みしてください。"
                : "会場の準備を確かめています…"}
            </p>
            <Show when={bootError()}>
              <button class="btn btn-primary" type="button" onClick={() => void refresh()}>
                再読み込み
              </button>
            </Show>
          </section>
        }
      >
        {(s) => (
          <Switch>
            <Match when={s().phase === "lobby" || s().phase === "closed"}>
              <JoinScreen state={s()} onJoined={receive} />
            </Match>
            <Match when={s().phase === "practice" || s().phase === "question"}>
              <QuestionScreen state={s()} onAnswered={receive} refresh={refresh} />
            </Match>
            <Match when={s().phase === "feedback"}>
              <FeedbackScreen state={s()} onNext={receive} refresh={refresh} />
            </Match>
            <Match when={s().phase === "ranking"}>
              <RankingScreen state={s()} onNext={receive} refresh={refresh} />
            </Match>
            <Match when={s().phase === "waiting-reveal"}>
              <FinishedScreen state={s()} />
            </Match>
            <Match when={s().phase === "result"}>
              <ResultScreen state={s()} />
            </Match>
          </Switch>
        )}
      </Show>
    </main>
  );
}

const JOIN_CODE_STORAGE_KEY = "nisa-binbo-quiz.join-code";

function readStoredJoinCode(): string {
  try {
    return window.sessionStorage.getItem(JOIN_CODE_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberJoinCode(code: string): void {
  if (!code) return;
  try {
    window.sessionStorage.setItem(JOIN_CODE_STORAGE_KEY, code);
  } catch {
    // 記憶できなくても、今回の参加だけは進められる
  }
}

function JoinScreen(props: { state: StateView; onJoined: (state: StateView) => void }) {
  const [nickname, setNickname] = createSignal("");
  const [rejoin, setRejoin] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [code, setCode] = createSignal(joinCodeFromHash(window.location.hash) || readStoredJoinCode());
  onMount(() => {
    const update = () => {
      const fromHash = joinCodeFromHash(window.location.hash);
      if (fromHash) {
        rememberJoinCode(fromHash);
        setCode(fromHash);
      }
    };
    window.addEventListener("hashchange", update);
    onCleanup(() => window.removeEventListener("hashchange", update));
  });
  const open = () => props.state.eventStatus === "open";
  const canRejoin = () => props.state.eventStatus !== "waiting";

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy()) return;
    setBusy(true);
    setError("");
    const asRejoin = rejoin();
    try {
      const res = await api.join(nickname().trim(), code(), asRejoin);
      rememberJoinCode(code());
      window.history.replaceState(null, "", window.location.pathname);
      props.onJoined(res.state);
    } catch (err) {
      setError(err instanceof api.ApiError ? joinErrorMessage(err.code, err.reason, asRejoin) : joinErrorMessage("internal"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="sheet">
      <p class="kicker">家計簿の一ページ</p>
      <h1 class="title">NISA貧乏クイズ</h1>
      <Show when={!open() && (!rejoin() || props.state.eventStatus === "waiting")}>
        <div class="notice">
          <p class="headline">{props.state.eventStatus === "waiting" ? "受付開始前です" : props.state.eventStatus === "revealed" ? "結果発表は終わりました" : "受付は終了しました"}</p>
          <p class="lead">
            {props.state.eventStatus === "waiting"
              ? "会場で開始の合図があるまでお待ちください。開くとこの画面で参加できます。"
              : "これからの参加はできません。途中まで答えていた人は、同じ名前で戻れます。"}
          </p>
        </div>
      </Show>
      <Show when={open() || canRejoin()}>
        <div class="mode" role="group" aria-label="参加方法">
          <Show when={open()}>
            <button class="mode-btn" classList={{ "is-active": !rejoin() }} type="button" disabled={busy()} onClick={() => setRejoin(false)}>
              はじめて
            </button>
          </Show>
          <Show when={canRejoin()}>
            <button class="mode-btn" classList={{ "is-active": rejoin() }} type="button" disabled={busy()} onClick={() => setRejoin(true)}>
              途中から戻る
            </button>
          </Show>
        </div>
        <form class="join-form" onSubmit={submit}>
          <label class="field">
            <span>ニックネーム（12文字まで）</span>
            <input
              value={nickname()}
              onInput={(e) => setNickname(e.currentTarget.value)}
              autocomplete="nickname"
              required
              disabled={busy() || (!rejoin() && !open())}
              placeholder="例: たろう"
            />
          </label>
          <Show when={!code()}>
            <p class="warning">参加コードが URL にありません。会場の QR コードから開いたか確かめてください。</p>
          </Show>
          <Show when={error()}>
            <p class="error" role="alert">{error()}</p>
          </Show>
          <button class="btn btn-primary" type="submit" disabled={busy() || (!rejoin() && !open())}>
            {busy() ? "確認中です…" : rejoin() ? "続きから戻る" : "参加する"}
          </button>
        </form>
      </Show>
      <p class="fineprint">LINE などのアプリ内ブラウザで開いている場合は、標準のブラウザで開いてください。</p>
    </section>
  );
}

function QuestionScreen(props: {
  state: StateView;
  onAnswered: (state: StateView) => void;
  refresh: () => Promise<void>;
}) {
  const [leftMs, setLeftMs] = createSignal(0);
  const [selected, setSelected] = createSignal<number | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const isPractice = () => props.state.phase === "practice";
  const question = () => props.state.question;
  let lastQid: string | null = null;
  let headingRef!: HTMLHeadingElement;

  onMount(() => {
    const reloadWhenVisible = () => {
      if (document.visibilityState === "visible") void props.refresh();
    };
    document.addEventListener("visibilitychange", reloadWhenVisible);
    onCleanup(() => document.removeEventListener("visibilitychange", reloadWhenVisible));
  });

  createEffect(() => {
    const q = question();
    if (!q) return;
    if (q.qid !== lastQid) {
      lastQid = q.qid;
      setSelected(null);
      setBusy(false);
      setError("");
      window.scrollTo(0, 0);
      headingRef?.focus();
    }
    setLeftMs(q.remainingMs);
    const startedAt = performance.now();
    let asked = false;
    let retry: ReturnType<typeof setInterval> | undefined;
    const interval = setInterval(() => {
      const rest = Math.max(0, q.remainingMs - (performance.now() - startedAt));
      setLeftMs(rest);
      if (rest === 0 && !asked) {
        asked = true;
        // サーバーには通信遅れの 3 秒猶予がある。判定へ進むまで、通信が戻るのを待ち続ける
        retry = setInterval(() => void props.refresh(), 3400);
      }
    }, 100);
    onCleanup(() => {
      clearInterval(interval);
      if (retry !== undefined) clearInterval(retry);
    });
  });

  async function choose(index: number) {
    const q = question();
    if (!q || busy() || leftMs() === 0) return;
    setSelected(index);
    setBusy(true);
    setError("");
    try {
      const res = await api.answer(q.qid, index);
      props.onAnswered(res.state);
    } catch (err) {
      setBusy(false);
      if (err instanceof api.ApiError && err.code === "not-current") {
        setError("この問題は締め切られました。状態を確かめています…");
        await props.refresh();
      } else {
        setError("回答を送信できませんでした。通信を確かめて、もう一度押してください");
        await props.refresh();
      }
    }
  }

  return (
    <section class="sheet quiz-sheet">
      <div class="quiz-topline">
        <p class="kicker">{isPractice() ? "練習です" : `第 ${props.state.questionNumber} 問 / ${props.state.totalQuestions} 問`}</p>
        <div class="count" classList={{ danger: secondsLeft(leftMs()) <= 5 }} aria-live="polite">
          <span class="count-number">{secondsLeft(leftMs())}</span>
          <span class="count-unit">秒</span>
        </div>
      </div>
      <div class="meter" style={{ "--fill": `${(leftMs() / 30000) * 100}%` }} />
      <Show when={isPractice()}>
        <p class="practice-stamp">練習です</p>
      </Show>
      <h1 class="question-text" tabindex="-1" ref={headingRef}>{question()?.text}</h1>
      <div class="choices" aria-label="回答の選択肢">
        <For each={question()?.choices ?? []}>
          {(choice, index) => (
            <button
              class="btn btn-choice"
              classList={{ "is-selected": selected() === index() }}
              type="button"
              disabled={busy() || leftMs() === 0}
              onClick={() => void choose(index())}
            >
              <span class="choice-key">{index() + 1}</span>
              <span>{choice}</span>
            </button>
          )}
        </For>
      </div>
      <Show when={leftMs() === 0}>
        <p class="warning" aria-live="assertive">時間切れです。結果を確かめています…</p>
      </Show>
      <Show when={error()}>
        <p class="error" role="alert">{error()}</p>
      </Show>
    </section>
  );
}

function FeedbackScreen(props: {
  state: StateView;
  onNext: (state: StateView) => void;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const result = () => props.state.lastResult;
  let stampRef!: HTMLDivElement;
  onMount(() => stampRef?.focus());

  async function advance() {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      props.onNext(await api.next(props.state.step));
    } catch {
      setError("次へ進めませんでした。状態を確かめています…");
      await props.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="sheet">
      <p class="kicker">{result()?.isPractice ? "練習の判定" : `第 ${props.state.questionNumber} 問の判定`}</p>
      <div class="stamp" tabindex="-1" ref={stampRef} classList={{ correct: result()?.correct === true, wrong: result()?.correct !== true }}>
        {result()?.timedOut ? "時間切れ" : result()?.correct ? "正解" : "不正解"}
      </div>
      <Show when={result()?.chosenText}>
        {(chosen) => <p class="lead">あなたの答え: {chosen()}</p>}
      </Show>
      <div class="answer-box">
        <p class="answer-label">正解</p>
        <p class="answer-text">{result()?.correctText}</p>
      </div>
      <p class="explanation">{result()?.explanation}</p>
      <p class="fineprint">{DISCLAIMER}</p>
      <Show when={error()}>
        <p class="error" role="alert">{error()}</p>
      </Show>
      <button class="btn btn-primary" type="button" disabled={busy()} onClick={() => void advance()}>
        {busy() ? "進んでいます…" : "次へ進む"}
      </button>
    </section>
  );
}

function RankingList(props: { summary: RankingSummary }) {
  const inTop = () => props.summary.me !== null && props.summary.top.some((entry) => entry.isMe);
  return (
    <div class="ranking-box">
      <ol class="ranking-list">
        <For each={props.summary.top}>
          {(entry) => (
            <li classList={{ me: entry.isMe }}>
              <span class="rank">{entry.rank}位</span>
              <span class="rank-name">{entry.nickname}</span>
              <span class="rank-score">{entry.score}点</span>
            </li>
          )}
        </For>
      </ol>
      <Show when={props.summary.me && !inTop()}>
        <p class="my-rank">あなたは {props.summary.me?.rank} 位 / {props.summary.total} 人（{props.summary.me?.score}点）</p>
      </Show>
    </div>
  );
}

function RankingScreen(props: {
  state: StateView;
  onNext: (state: StateView) => void;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  let headingRef!: HTMLHeadingElement;
  onMount(() => headingRef?.focus());
  async function advance() {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      props.onNext(await api.next(props.state.step));
    } catch {
      setError("次へ進めませんでした。状態を確かめています…");
      await props.refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <section class="sheet">
      <p class="kicker">途中経過</p>
      <h1 class="headline" tabindex="-1" ref={headingRef}>{props.state.ranking?.checkpoint} 問目までの順位</h1>
      <Show when={props.state.ranking?.summary}>
        {(summary) => <RankingList summary={summary()} />}
      </Show>
      <Show when={error()}>
        <p class="error" role="alert">{error()}</p>
      </Show>
      <button class="btn btn-primary" type="button" disabled={busy()} onClick={() => void advance()}>
        {busy() ? "進んでいます…" : "次へ進む"}
      </button>
    </section>
  );
}

function AnswerOutcomes(props: { state: StateView }) {
  return (
    <ol class="outcome-list" aria-label="全問の結果">
      <For each={props.state.summary?.answers ?? []}>
        {(answer, index) => {
          const outcome = () => outcomeLabel(answer.outcome);
          return (
            <li classList={{ correct: answer.outcome === "correct", wrong: answer.outcome !== "correct" }}>
              <span class="outcome-q">{index() + 1}</span>
              <span class="outcome-mark">{outcome().mark}</span>
              <span class="outcome-label">{outcome().label}</span>
            </li>
          );
        }}
      </For>
    </ol>
  );
}

function FinishedScreen(props: { state: StateView }) {
  let headingRef!: HTMLHeadingElement;
  onMount(() => headingRef?.focus());
  return (
    <section class="sheet">
      <p class="kicker">完走</p>
      <h1 class="headline" tabindex="-1" ref={headingRef}>お疲れさまでした</h1>
      <div class="score-card">
        <span class="score-label">得点</span>
        <strong>{props.state.summary?.score ?? 0}点</strong>
      </div>
      <Show when={props.state.ranking?.summary}>
        {(summary) => (
          <>
            <h2 class="subhead">暫定順位</h2>
            <RankingList summary={summary()} />
          </>
        )}
      </Show>
      <AnswerOutcomes state={props.state} />
      <div class="notice">
        <p class="lead">結果発表をお待ちください。発表されると、この画面が最終順位に切り替わります。</p>
      </div>
    </section>
  );
}

function ResultScreen(props: { state: StateView }) {
  let headingRef!: HTMLHeadingElement;
  onMount(() => headingRef?.focus());
  return (
    <section class="sheet">
      <p class="kicker">最終結果</p>
      <h1 class="headline" tabindex="-1" ref={headingRef}>結果発表</h1>
      <div class="score-card final">
        <span class="score-label">あなたの得点</span>
        <strong>{props.state.summary?.score ?? 0}点</strong>
      </div>
      <Show when={props.state.ranking?.summary}>
        {(summary) => <RankingList summary={summary()} />}
      </Show>
      <AnswerOutcomes state={props.state} />
      <p class="fineprint">{DISCLAIMER}</p>
    </section>
  );
}
