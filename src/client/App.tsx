import { For, Index, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import type { ExplanationFigureData, RankingSummary, StateView } from "../shared/types";
import { DISCUSSION_TOPICS } from "../shared/discussion-topics";
import { FEEDBACK_MS, GRACE_MS, TIME_LIMIT_MS } from "../shared/timing";
import * as api from "./api";
import { sendAnswerWithRetry } from "./answer-retry";
import { clearPendingAnswer, pendingAnswer, rememberPendingAnswer } from "./pending-answer";
import { ResultShare } from "./ResultShare";
import { ACTIVE_POLL_INTERVAL_MS, breakAfterPeriod, explanationLines, joinCodeFromHash, joinErrorMessage, outcomeLabel, pollIntervalMs, questionDeadlineAt, secondsLeft, stateAcceptance, type StateSource } from "./ui-logic";
import { WealthPyramid } from "./WealthPyramid";
import { ExplanationFigure } from "./ExplanationFigures";
import { VisualExplanation } from "./VisualExplanation";

const DISCLAIMER = "このクイズは教育目的で、投資助言ではありません。制度の内容は 2026 年 12 月時点のものです。";

export function App() {
  const [state, setState] = createSignal<StateView | null>(null);
  const [bootError, setBootError] = createSignal(false);
  let refreshing = false;
  let refreshAgain = false;
  let revision = 0;
  let terminalReveal = false;
  let transitionTimer: number | undefined;
  let pollTimer: number | undefined;
  let disposed = false;
  let lastStateSyncAt: number | null = null;
  let lastPollStartedAt: number | null = null;
  let lastPollFailed = false;

  function scheduleTransitionRefresh(nextState: StateView) {
    if (transitionTimer !== undefined) window.clearTimeout(transitionTimer);
    transitionTimer = undefined;
    if (typeof nextState.nextChangeMs !== "number" || !Number.isFinite(nextState.nextChangeMs)) return;
    // サーバー時計で補正した残り時間に、判定の境界をまたぐための短い余裕を足す
    transitionTimer = window.setTimeout(() => {
      transitionTimer = undefined;
      // 出題や判定の時刻に古い取得が詰まっていると、その端末だけ共通の制限時間を失う。止めて取り直す
      pollAbort?.abort();
      void refresh(true);
    }, nextState.nextChangeMs + 40);
  }

  function schedulePoll() {
    if (disposed) return;
    if (pollTimer !== undefined) window.clearTimeout(pollTimer);
    const current = state();
    const startCritical = !current || current.phase === "waiting-start" || (current.phase === "feedback" && current.lastResult?.isPractice === true);
    const interval = lastPollFailed && startCritical ? ACTIVE_POLL_INTERVAL_MS : pollIntervalMs(current);
    const basis = lastPollStartedAt ?? lastStateSyncAt;
    const elapsed = basis === null ? interval : performance.now() - basis;
    const delay = Math.max(0, interval - elapsed);
    pollTimer = window.setTimeout(() => {
      pollTimer = undefined;
      void refresh();
    }, delay);
  }

  function acceptState(nextState: StateView, source: StateSource) {
    const decision = stateAcceptance(state(), nextState, terminalReveal, source);
    if (!decision.accept) return;
    terminalReveal = decision.terminalReveal;
    if (decision.progressed) revision += 1;
    setState(nextState);
    scheduleTransitionRefresh(nextState);
    schedulePoll();
    setBootError(false);
  }

  function beginAction() {
    // 操作を始めた時点より前に作られた定期取得の応答を捨てる
    revision += 1;
    return revision;
  }

  let pollAbort: AbortController | null = null;

  async function refresh(force = false) {
    if (refreshing) {
      if (force) refreshAgain = true;
      return;
    }
    refreshing = true;
    if (pollTimer !== undefined) {
      window.clearTimeout(pollTimer);
      pollTimer = undefined;
    }
    try {
      do {
        refreshAgain = false;
        const started = revision;
        const pollStartedAt = performance.now();
        const controller = new AbortController();
        pollAbort = controller;
        try {
          const nextState = await api.getState(controller.signal);
          lastPollFailed = false;
          if (started === revision) acceptState(nextState, "poll");
          setBootError(false);
        } catch {
          if (!controller.signal.aborted) lastPollFailed = true;
          // 回答などの操作が先に確定しているなら、この古い取得の失敗で通信警告を出さない。
          // 切替時刻に自分で止めた取得も警告を出さない
          if (started === revision && !controller.signal.aborted) setBootError(true);
        } finally {
          if (pollAbort === controller) pollAbort = null;
          lastStateSyncAt = performance.now();
          lastPollStartedAt = pollStartedAt;
        }
      } while (refreshAgain);
    } finally {
      refreshing = false;
      schedulePoll();
    }
  }

  function receiveJoin(nextState: StateView, actionRevision: number) {
    if (actionRevision !== revision) {
      void refresh(true);
      return;
    }
    acceptState(nextState, "join");
  }

  function receiveAction(nextState: StateView, actionRevision: number) {
    if (actionRevision !== revision) {
      // 定期取得か新しい参加が先に状態を進めた。古い操作応答は捨てて、現在の状態を取り直す
      void refresh(true);
      return;
    }
    acceptState(nextState, "action");
  }

  onMount(() => {
    void refresh();
    // 画面ロックや別のアプリから戻ったときは、どの画面でもすぐ取り直す。ロック前の取得が応答しないまま残っていると、
    // 定期取得はそれが終わるまで出ないので、通信のタイムアウト（8 秒）まで古い問題や残り秒数のままになる。止めてから取り直す
    const resume = () => {
      pollAbort?.abort();
      void refresh(true);
    };
    const resumeWhenVisible = () => {
      if (document.visibilityState === "visible") resume();
    };
    // 戻る・進むでページごと復元されたとき（bfcache）。初回表示の pageshow では取り直さない
    const resumeFromCache = (event: PageTransitionEvent) => {
      if (event.persisted) resume();
    };
    document.addEventListener("visibilitychange", resumeWhenVisible);
    window.addEventListener("pageshow", resumeFromCache);
    onCleanup(() => {
      disposed = true;
      if (pollTimer !== undefined) window.clearTimeout(pollTimer);
      if (transitionTimer !== undefined) window.clearTimeout(transitionTimer);
      document.removeEventListener("visibilitychange", resumeWhenVisible);
      window.removeEventListener("pageshow", resumeFromCache);
    });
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
          <>
          <Show when={bootError()}>
            <p class="warning" role="alert">通信が途切れています。画面は自動で追いつきます。通信を確かめてください。</p>
          </Show>
          <Switch
            fallback={
              <section class="sheet">
                <p class="kicker">NISA貧乏クイズ</p>
                <h1 class="title">画面を更新してください</h1>
                <p class="lead">アプリが新しくなりました。再読み込みすると続きから参加できます。</p>
                <button class="btn btn-primary" type="button" onClick={() => window.location.reload()}>
                  再読み込み
                </button>
              </section>
            }
          >
            <Match when={s().phase === "lobby" || s().phase === "closed"}>
              <JoinScreen state={s()} onJoined={receiveJoin} beginAction={beginAction} />
            </Match>
            <Match when={s().phase === "waiting-start"}>
              <WaitingStartScreen state={s()} />
            </Match>
            <Match when={s().phase === "practice" || s().phase === "question"}>
              <QuestionScreen state={s()} onAnswered={receiveAction} refresh={refresh} beginAction={beginAction} />
            </Match>
            <Match when={s().phase === "answer-wait"}>
              <AnswerWaitScreen state={s()} />
            </Match>
            <Match when={s().phase === "feedback"}>
              <FeedbackScreen state={s()} onNext={receiveAction} refresh={refresh} beginAction={beginAction} />
            </Match>
            <Match when={s().phase === "ranking"}>
              <RankingScreen state={s()} onNext={receiveAction} refresh={refresh} beginAction={beginAction} />
            </Match>
            <Match when={s().phase === "waiting-reveal"}>
              <FinishedScreen state={s()} />
            </Match>
            <Match when={s().phase === "result"}>
              <ResultScreen state={s()} />
            </Match>
          </Switch>
          </>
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

function JoinScreen(props: { state: StateView; onJoined: (state: StateView, actionRevision: number) => void; beginAction: () => number }) {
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
  createEffect(() => {
    if (props.state.eventStatus === "waiting") setRejoin(false);
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy()) return;
    setBusy(true);
    setError("");
    const asRejoin = rejoin();
    const actionRevision = props.beginAction();
    try {
      // 送信の前に消す。参加の識別子は画面側から見えず、同じ名前の別の参加に古い案内を復元できないため。
      // 再入場はサーバー上の段（練習の判定）から再開するので、案内をもう一度読むだけで進行に支障はない
      clearPreMainFlag();
      if (!asRejoin) clearPendingAnswer();
      const res = await api.join(nickname(), code(), asRejoin);
      // 再入場でも消す。参加の識別子は画面側からは見えないので、同じ名前の別の参加に古い案内を復元しないための代償。
      // 再入場はサーバー上の段（練習の判定）から再開するので、案内をもう一度読むだけで進行に支障はない
      rememberJoinCode(code());
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      props.onJoined(res.state, actionRevision);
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
      <QuizRules totalQuestions={props.state.totalQuestions} />
      <p class="fineprint">LINE などのアプリ内ブラウザで開いている場合は、標準のブラウザで開いてください。</p>
    </section>
  );
}

export function QuizRules(props: { solo?: boolean; totalQuestions?: number; afterPractice?: boolean }) {
  return <section class="rules-box" aria-label="クイズのルール">
    <h2 class="subhead">クイズのルールと流れ</h2>
    <div class="rules-flow" aria-label="1問の流れ">
      <div class="rules-flow-step"><span>① 問題に答える</span><strong>{TIME_LIMIT_MS / 1000} 秒</strong></div>
      <div class="rules-flow-step"><span>② 判定と解説</span><strong>{FEEDBACK_MS / 1000} 秒</strong></div>
    </div>
    <ul class="rules-list">
      <li>{props.afterPractice ? "ここから" : "まず練習を1問行い、そのあと"}本番は {props.totalQuestions ?? 10} 問です。</li>
      <li>各問題は4択で、回答時間は {TIME_LIMIT_MS / 1000} 秒です。</li>
      <li>正解は10点、不正解・時間切れは0点です。</li>
      <li>締切後に判定と解説が表示され、{FEEDBACK_MS / 1000} 秒後に次へ進みます。</li>
      <Show when={!props.solo} fallback={<li>一人用では、他の参加者との順位は表示されません。</li>}>
        <li>本番は全員同時に始まり、5問目と9問目の後に途中順位を表示します。</li>
        <li>同点の場合は、回答時間の合計が短い人が上位になります。</li>
      </Show>
    </ul>
  </section>;
}

function WaitingStartScreen(props: { state: StateView }) {
  let headingRef!: HTMLHeadingElement;
  onMount(() => headingRef?.focus());
  return (
    <section class="sheet">
      <p class="kicker">受付完了</p>
      <h1 class="headline" tabindex="-1" ref={headingRef}>{props.state.nickname} さん、準備できました</h1>
      <div class="notice">
        <p class="lead">全員の準備が整うと、本番の第 1 問が同時に始まります。画面をこのままお待ちください。</p>
      </div>
      <Show when={typeof props.state.nextChangeMs === "number"}>
        <AutoAdvanceNote nextChangeMs={props.state.nextChangeMs} resetKey={props.state.step} label="第 1 問の開始まで" />
      </Show>
    </section>
  );
}

export function AnswerWaitScreen(props: { state: StateView; solo?: boolean }) {
  let headingRef!: HTMLHeadingElement;
  onMount(() => headingRef?.focus());
  return (
    <section class="sheet">
      <p class="kicker">集計中です</p>
      <h1 class="headline" tabindex="-1" ref={headingRef}>
        {props.state.questionNumber === null ? "結果を確かめています" : `第 ${props.state.questionNumber} 問の締切を待っています`}
      </h1>
      <div class="notice">
        <p class="lead">{props.solo ? "回答の受付が終わると、正解・不正解の判定と解説が表示されます。" : "全員分の受付が終わると、正解・不正解の判定と解説が同時に表示されます。"}</p>
      </div>
      <Show when={props.state.submittedChoiceText}>{(choice) => <p class="lead">受け付けた答え: {choice()}</p>}</Show>
      <Show when={typeof props.state.nextChangeMs === "number"}>
        <AutoAdvanceNote nextChangeMs={Math.max(0, (props.state.nextChangeMs ?? 0) - GRACE_MS)} resetKey={props.state.step} label="回答の締切まで" loadingAtZero caption={props.state.questionNumber === null ? "締切後に正解と解説を表示します。" : props.state.questionNumber === props.state.totalQuestions ? "締切後に正解と解説を表示し、結果へ進みます。" : !props.solo && (props.state.questionNumber === 5 || props.state.questionNumber === 9) ? "締切後に正解と解説を表示し、途中順位へ進みます。" : "締切後に正解と解説を表示し、次の問題へ進みます。"} />
      </Show>
    </section>
  );
}

export function QuestionScreen(props: {
  state: StateView;
  presenter?: boolean;
  onAnswered: (state: StateView, actionRevision: number) => void;
  refresh: (force?: boolean) => Promise<void>;
  beginAction: () => number;
  soloAnswer?: (index: number) => Promise<void>;
}) {
  const [leftMs, setLeftMs] = createSignal(props.state.question?.remainingMs ?? 0);
  const [selected, setSelected] = createSignal<number | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const isPractice = () => props.state.phase === "practice";
  const question = () => props.state.question;
  let lastQuestionKey: string | null = null;
  let deadlineAt = 0;
  let headingRef!: HTMLHeadingElement;
  let sending: AbortController | null = null;

  // 締切待ちや判定へ進んでこの画面が閉じたら、送り直しをやめる（状態取得で回答の記録を確かめられたため）
  onCleanup(() => sending?.abort());

  // 画面に戻ったときの取り直しは App がまとめて行う（出題以外の画面も対象にするため）

  createEffect(() => {
    const q = question();
    if (!q) return;
    // 名前か並びが違えば別の参加（リセット後の参加し直しなど）なので、同じ問題でも選択と締切を引き継がない
    const questionKey = JSON.stringify([props.state.nickname, props.state.step, q.qid, q.choices]);
    const isNewQuestion = questionKey !== lastQuestionKey;
    if (isNewQuestion) {
      lastQuestionKey = questionKey;
      // 前の問題の送り直しが残っていれば止める（画面ロックから戻ったら次の問題だったときなど）
      sending?.abort();
      const restored = props.presenter || props.soloAnswer ? null : pendingAnswer({ nickname: props.state.nickname, step: props.state.step, qid: q.qid, choices: q.choices });
      setSelected(restored);
      setBusy(false);
      setError(restored === null ? "" : "前に選んだ答えを確認しています。同じ答えをもう一度押してください");
      window.scrollTo(0, 0);
      headingRef?.focus();
    }
    const now = performance.now();
    // 投影では通信時間を安全側に引くため、次の速い応答で残り時間が増えることもある。
    deadlineAt = props.presenter ? now + q.remainingMs : questionDeadlineAt(deadlineAt, now, q.remainingMs, isNewQuestion);
    const interval = setInterval(() => {
      setLeftMs(Math.max(0, deadlineAt - performance.now()));
    }, 100);
    setLeftMs(Math.max(0, deadlineAt - now));
    onCleanup(() => clearInterval(interval));
  });

  async function choose(index: number) {
    const q = question();
    if (!q || busy() || leftMs() === 0 || (!props.soloAnswer && selected() !== null && selected() !== index)) return;
    setSelected(index);
    if (!props.soloAnswer) rememberPendingAnswer({ nickname: props.state.nickname, step: props.state.step, qid: q.qid, choices: q.choices }, index, leftMs());
    setBusy(true);
    const actionRevision = props.beginAction();
    setError("");
    if (props.soloAnswer) {
      try { await props.soloAnswer(index); }
      catch { setBusy(false); setError("回答を送信できませんでした。通信を確かめて、もう一度押してください"); }
      return;
    }
    const controller = new AbortController();
    sending = controller;
    try {
      // 通信の失敗やサーバーの 5xx ですぐに失敗したら、押してから 8 秒の間、同じ答えを自動で送り直す（打ち切りは送り直さない）
      const res = await sendAnswerWithRetry((timeoutMs) => api.answer(q.qid, index, timeoutMs), { signal: controller.signal });
      props.onAnswered(res.state, actionRevision);
    } catch (err) {
      // 画面が閉じたあとは案内も取り直しも要らない（閉じた時点の状態取得で進行に追いついている）
      if (controller.signal.aborted) return;
      setBusy(false);
      if (err instanceof api.ApiError && err.code === "not-current") {
        setError("この問題は締め切られました。状態を確かめています…");
        await props.refresh(true);
      } else {
        setError("回答を送信できませんでした。通信を確かめて、同じ答えをもう一度押してください");
        await props.refresh(true);
      }
    } finally {
      if (sending === controller) sending = null;
    }
  }

  return (
    <section class="sheet quiz-sheet">
      <div class="quiz-topline">
        <p class="kicker">{isPractice() ? "練習です" : `第 ${props.state.questionNumber} 問 / ${props.state.totalQuestions} 問`}</p>
        <div class="count" classList={{ danger: secondsLeft(leftMs()) <= 5 }}>
          <span class="count-number">{secondsLeft(leftMs())}</span>
          <span class="count-unit">秒</span>
        </div>
      </div>
      <div class="meter" style={{ "--fill": `${Math.min(100, (leftMs() / TIME_LIMIT_MS) * 100)}%` }} />
      <Show when={isPractice()}>
        <p class="practice-stamp">練習です</p>
        <p class="practice-note" id="practice-note">答えは点数に入りません</p>
      </Show>
      <h1 class="question-text" tabindex="-1" ref={headingRef} aria-describedby={isPractice() ? "practice-note" : undefined}>{breakAfterPeriod(question()?.text ?? "")}</h1>
      <div class="choices" aria-label="回答の選択肢">
        <For each={question()?.choices ?? []}>
          {(choice, index) => (
            <button
              class="btn btn-choice"
              classList={{ "is-selected": selected() === index() }}
              type="button"
              disabled={props.presenter || busy() || leftMs() === 0 || (!props.soloAnswer && selected() !== null && selected() !== index())}
              onClick={() => void choose(index())}
            >
              <Show when={!props.presenter}><span class="choice-key">{index() + 1}</span></Show>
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
      <Show when={question()?.figure === "wealth-pyramid"}>
        <WealthPyramid showSource={false} />
      </Show>
    </section>
  );
}

/** 自動で切り替わる画面の残り秒数。取得のたびにサーバー側の見積もりへ合わせ、通信の遅れが少ない見積もり（小さい値）を残す。
 *  resetKey（画面の段）が変わったら見積もりを捨てる。残すのは同じ段の中だけにしないと、
 *  通信断からの復帰で前の段の過ぎた締切を引き継いで残り秒数が出なくなる */
function AutoAdvanceNote(props: { nextChangeMs: number | null | undefined; resetKey: unknown; label?: string; caption?: string; loadingAtZero?: boolean; allowCorrection?: boolean }) {
  const [leftMs, setLeftMs] = createSignal<number | null>(null);
  let deadlineAt = 0;
  let lastKey: unknown;
  createEffect(() => {
    const key = props.resetKey;
    const ms = props.nextChangeMs;
    if (key !== lastKey) {
      lastKey = key;
      deadlineAt = 0;
    }
    if (typeof ms !== "number" || !Number.isFinite(ms)) {
      setLeftMs(null);
      return;
    }
    const estimate = performance.now() + ms;
    deadlineAt = deadlineAt === 0 || props.allowCorrection ? estimate : Math.min(deadlineAt, estimate);
    const tick = () => setLeftMs(Math.max(0, deadlineAt - performance.now()));
    tick();
    const interval = setInterval(tick, 200);
    onCleanup(() => clearInterval(interval));
  });
  const seconds = () => secondsLeft(leftMs() ?? 0);
  const label = () => props.label ?? "次の画面まで";
  return (
    <div class="advance-note" classList={{ danger: seconds() <= 5 }}>
      <div class="advance-heading">
        <span class="advance-label">{props.loadingAtZero && leftMs() === 0 ? "回答を集計しています" : label()}</span>
        <Show when={!(props.loadingAtZero && leftMs() === 0)} fallback={<span class="wait-spinner" role="status" aria-label="集計中" />}><Show when={leftMs() !== null} fallback={<span class="advance-soon">まもなく切り替わります</span>}>
          <span class="advance-count">
            <span class="advance-count-number">{seconds()}</span>
            <span class="advance-count-unit">秒</span>
          </span>
        </Show></Show>
      </div>
      <p class="advance-caption" aria-live="polite">{leftMs() === 0 ? (props.loadingAtZero ? "まもなく正解と解説を表示します。" : "まもなく切り替わります。") : (props.caption ?? "自動で次の画面へ進みます。")}</p>
    </div>
  );
}

// 「ここから本番です」の案内を開いたことは、開いた人の名前とともに localStorage に覚え、再読み込みやブラウザの開き直しでも案内から再開できるようにする。
// 名残がほかの参加に混ざらないよう、新しい参加が始まるとき・待機画面へ進めたとき・本番に追いついたときは忘れ、違う名前で残っていれば復元しない
const PREMAIN_KEY = "premain-open";
function clearPreMainFlag() {
  try {
    window.localStorage.removeItem(PREMAIN_KEY);
  } catch {
    // 保存できない環境でも動きは変えない
  }
}

export function FeedbackScreen(props: {
  state: StateView;
  presenter?: boolean;
  onNext: (state: StateView, actionRevision: number) => void;
  refresh: (force?: boolean) => Promise<void>;
  beginAction: () => number;
  soloNext?: () => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const nextDestination = () => {
    if (props.state.questionNumber === props.state.totalQuestions) return props.soloNext ? "結果発表" : "結果待ち";
    if (!props.soloNext && (props.state.questionNumber === 5 || props.state.questionNumber === 9)) return "途中順位";
    return "次の問題";
  };
  // 練習の判定から進むときは、いったん「ここから本番です」の画面を自分のペースで読んでもらう。
  // 開いたことの保存と復元は、再読み込みで練習の判定へ戻っても案内から再開するためのもの
  // 復元するのは同じ名前の参加のときだけ。違う名前で残っていた名残はここで捨てる
  const readPreMain = () => {
    if (props.soloNext) return false;
    try {
      const saved = window.localStorage.getItem(PREMAIN_KEY);
      if (saved === null) return false;
      if (saved !== (props.state.nickname ?? "")) {
        window.localStorage.removeItem(PREMAIN_KEY);
        return false;
      }
      return true;
    } catch {
      return false;
    }
  };
  const [showPreMain, setShowPreMainRaw] = createSignal(readPreMain());
  const setShowPreMain = (open: boolean) => {
    setShowPreMainRaw(open);
    try {
      if (open) {
        window.localStorage.setItem(PREMAIN_KEY, props.state.nickname ?? "");
      } else {
        window.localStorage.removeItem(PREMAIN_KEY);
      }
    } catch {
      // プライベートモードなどで保存できなくても、画面上の動きは変えない
    }
  };
  const result = () => props.state.lastResult;
  // 解説の文字列を先にメモ化し、文字列が変わったときだけ行配列を作り直す。
  // 配列を直接メモ化すると、状態取得ごとの新しい配列が「変更」と見なされ、段落が作り直されて選択範囲が失われる
  let stampRef!: HTMLDivElement;
  let preMainRef!: HTMLHeadingElement;
  onMount(() => stampRef?.focus());
  // 判定画面が外れるときは必ず保存を消す。本番の出題へ進むときは画面の内側ではなく外れるので、ここで掃除する
  onCleanup(() => { if (!props.soloNext) clearPreMainFlag(); });
  // 案内画面の表示・非表示の切り替わりにだけフォーカスを移す。
  // 通信復帰で本番の判定へ直接切り替わると部品は作り直されないので、onMount ではなくここで判定へフォーカスする
  // 本番の結果へ追いついたら案内の状態自体も戻す。練習の結果がまた届く経路ができても案内が再び出ないようにする
  createEffect(() => {
    if (showPreMain() && result()?.isPractice === false) setShowPreMain(false);
  });
  let wasPreMain = false;
  createEffect(() => {
    const nowPreMain = showPreMain() && result()?.isPractice === true;
    // 切り替わりの瞬間だけ移す。定期取得のたびに動かすと、ボタンへ進んだ利用者からフォーカスを奪い続ける
    if (nowPreMain !== wasPreMain) {
      if (nowPreMain) {
        preMainRef?.focus();
      } else {
        stampRef?.focus();
      }
      wasPreMain = nowPreMain;
    }
  });

  async function advance() {
    if (busy()) return;
    setBusy(true);
    setError("");
    const actionRevision = props.beginAction();
    try {
      props.onNext(await api.next(props.state.step), actionRevision);
      // 進めたことが確定してから忘れる。応答待ちのあいだや失敗時は案内にとどまり、やり直せるようにする
      setShowPreMain(false);
    } catch {
      setError("次へ進めませんでした。状態を確かめています…");
      await props.refresh(true);
    } finally {
      setBusy(false);
    }
  }

  // 本番への切り替えを告げる中間画面。サーバーの段ではなく、練習の判定と待機画面の間に画面側で挟む。
  // 開いたまま端末をロックして本番に追いつかれたときは、定期取得で練習以外の結果が届くので閉じる
  const preMain = (
    <section class="sheet">
      <p class="kicker">練習終了</p>
      <h1 class="headline" tabindex="-1" ref={preMainRef}>ここから本番です</h1>
      <div class="notice">
        <p class="lead">本番のルールを確認したら、待機画面へ進んでください。最初の問題は司会の合図で全員同時に始まります。</p>
      </div>
      <QuizRules totalQuestions={props.state.totalQuestions} afterPractice />
      <Show when={error()}>
        <p class="error" role="alert">{error()}</p>
      </Show>
      <button class="btn btn-primary" type="button" disabled={busy()} onClick={() => void advance()}>
        {busy() ? "進んでいます…" : "本番の待機画面へ進む"}
      </button>
    </section>
  );

  return (
    <Show when={!(showPreMain() && result()?.isPractice)} fallback={preMain}>
    <section class="sheet">
      <p class="kicker">{result()?.isPractice ? "練習の判定" : `第 ${props.state.questionNumber} 問の判定`}</p>
      <Show when={!props.presenter}><div class="stamp" tabindex="-1" ref={stampRef} classList={{ correct: result()?.correct === true, wrong: result()?.correct !== true, timeout: result()?.timedOut === true }}>
        {result()?.timedOut ? "時間切れ" : result()?.correct ? "正解" : "不正解"}
      </div></Show>
      <Show when={!result()?.isPractice && props.state.nextChangeMs !== undefined}>
        <AutoAdvanceNote
          nextChangeMs={props.state.nextChangeMs}
          resetKey={props.state.step}
          allowCorrection={props.presenter}
          label={`${nextDestination()}まで`}
          caption={`自動で${nextDestination()}へ進みます。`}
        />
      </Show>
      <Show when={result()?.chosenText}>
        {(chosen) => <p class="lead">あなたの答え: {chosen()}</p>}
      </Show>
      <div class="answer-box">
        <p class="answer-label">答え</p>
        <p class="answer-text">{result()?.correctText}</p>
      </div>
      <Show when={result()?.briefExplanation?.text}>{(text) => <div><For each={explanationLines(breakAfterPeriod(text()))}>{(line) => <p class="explanation-line"><For each={line}>{(part) => part.bold ? <strong>{part.text}</strong> : part.text}</For></p>}</For></div>}</Show>
      <Show when={result()?.figure === "wealth-pyramid"}><WealthPyramid shares={result()?.figureShares} /></Show>
      <Show when={result()?.figure !== "wealth-pyramid" ? result()?.visualExplanation : undefined}>{(data) => <VisualExplanation data={data()} />}</Show>
      <Show when={result()?.explanationFigureData} keyed>{(data) => <ExplanationFigure data={data} />}</Show>
      <Show when={result()?.briefExplanation} fallback={<div class="explanation"><For each={explanationLines(breakAfterPeriod(result()?.explanation ?? ""))}>{(line) => <p class="explanation-line"><For each={line}>{(part) => part.bold ? <strong>{part.text}</strong> : part.text}</For></p>}</For></div>}>
        {(brief) => <Show when={!result()?.visualExplanation}><div class="brief-diagram" aria-label="解説の要点"><span>{brief().lead}</span><span aria-hidden="true">↓</span><strong>{brief().detail}</strong></div></Show>}
      </Show>
      <p class="fineprint">{DISCLAIMER}</p>
      <Show when={error()}>
        <p class="error" role="alert">{error()}</p>
      </Show>
      <Show when={result()?.isPractice || props.state.nextChangeMs === undefined}>
        <button
          class="btn btn-primary"
          type="button"
          disabled={busy()}
          onClick={() => (props.soloNext ? props.soloNext() : result()?.isPractice ? setShowPreMain(true) : void advance())}
        >
          {busy() ? "進んでいます…" : result()?.isPractice ? "次へ進む" : "次の画面へ進む"}
        </button>
      </Show>
    </section>
    </Show>
  );
}

export function RankingList(props: { summary: RankingSummary }) {
  const inTop = () => props.summary.me !== null && props.summary.top.some((entry) => entry.isMe);
  // 同点の比較は、上位の行に入らず下に単独で出る本人も対象にする。本人だけが同点の相手ということがある
  const entries = () => {
    const me = props.summary.me;
    return me !== null && !inTop() ? [...props.summary.top, me] : [...props.summary.top];
  };
  // 得点が同じなのに順位が分かれている組があるか。あるときだけ根拠の注記を出す
  const hasSplitTie = () => entries().some((entry, i) => entries().some((other, j) => i !== j && other.score === entry.score && other.rank !== entry.rank));
  // 順位が違うのに小数 1 桁で同じ秒数に丸まると根拠が読めない。そういう組があるときだけ桁を増やす。
  // 時間はミリ秒の整数なので、時間が違う限り小数 3 桁で必ず分かれる
  const timeDigits = () => (entries().some((entry, i) => entries().some((other, j) =>
    i !== j && other.score === entry.score && other.rank !== entry.rank && other.totalTimeMs !== entry.totalTimeMs
      && (other.totalTimeMs / 1000).toFixed(1) === (entry.totalTimeMs / 1000).toFixed(1),
  )) ? 3 : 1);
  const formatTime = (ms: number) => `${(ms / 1000).toFixed(timeDigits())}秒`;
  return (
    <div class="ranking-box" data-no-capture>
      <ol class="ranking-list">
        <For each={props.summary.top}>
          {(entry) => (
            <li classList={{ me: entry.isMe }}>
              <span class="rank">{entry.rank}位</span>
              <span class="rank-name">{entry.nickname}</span>
              <span class="rank-score">{entry.score}点</span>
              <span class="rank-time">{formatTime(entry.totalTimeMs)}</span>
            </li>
          )}
        </For>
      </ol>
      <Show when={hasSplitTie()}>
        <p class="tie-note">同点のときは回答時間の合計が短い方が上位です。各行の秒数が合計時間です</p>
      </Show>
      <Show when={props.summary.me && !inTop()}>
        <p class="my-rank">あなたは {props.summary.me?.rank} 位 / {props.summary.total} 人（{props.summary.me?.score}点・{formatTime(props.summary.me?.totalTimeMs ?? 0)}）</p>
      </Show>
    </div>
  );
}

function RankingScreen(props: {
  state: StateView;
  onNext: (state: StateView, actionRevision: number) => void;
  refresh: (force?: boolean) => Promise<void>;
  beginAction: () => number;
}) {
  let headingRef!: HTMLHeadingElement;
  onMount(() => headingRef?.focus());
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  async function advance() {
    if (busy()) return;
    setBusy(true);
    setError("");
    const actionRevision = props.beginAction();
    try {
      props.onNext(await api.next(props.state.step), actionRevision);
    } catch {
      setError("次へ進めませんでした。状態を確かめています…");
      await props.refresh(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="sheet">
      <p class="kicker">途中経過</p>
      <h1 class="headline" tabindex="-1" ref={headingRef}>{props.state.ranking?.checkpoint} 問目までの順位</h1>
      <Show when={props.state.nextChangeMs !== undefined}>
        <AutoAdvanceNote nextChangeMs={props.state.nextChangeMs} resetKey={props.state.step} label="次の画面まで" />
      </Show>
      <Show when={props.state.ranking?.summary}>
        {(summary) => <RankingList summary={summary()} />}
      </Show>
      <Show when={error()}>
        <p class="error" role="alert">{error()}</p>
      </Show>
      <Show when={props.state.nextChangeMs === undefined}>
        <button class="btn btn-primary" type="button" disabled={busy()} onClick={() => void advance()}>
          {busy() ? "進んでいます…" : "次の画面へ進む"}
        </button>
      </Show>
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

function AnswerReview(props: { state: StateView }) {
  const detailed = createMemo(() => (props.state.summary?.answers ?? [])
    .map((answer, index) => ({ answer, number: index + 1 }))
    .filter((entry) => typeof entry.answer.questionText === "string" && typeof entry.answer.correctText === "string"));
  const [reviewIndex, setReviewIndex] = createSignal(0);
  let reviewHeading!: HTMLHeadingElement;
  function moveReview(offset: number) {
    const next = reviewIndex() + offset;
    if (next < 0 || next >= detailed().length) return;
    setReviewIndex(next);
    reviewHeading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  const chosenText = (answer: { chosenText?: string | null; outcome: string }) => answer.chosenText ?? (answer.outcome === "timeout" ? "時間切れ" : "答えていません");
  return (
    <Show when={detailed().length > 0}>
      <section class="review-section" aria-labelledby="review-heading">
        <h2 class="subhead" id="review-heading" tabindex="-1" ref={reviewHeading}>問題を振り返って話そう</h2>
        <ol class="review-list">
          <Index each={detailed().slice(reviewIndex(), reviewIndex() + 1)}>
            {(entry) => {
              const answer = () => entry().answer;
              const outcome = () => outcomeLabel(answer().outcome);
              return (
                <li classList={{ correct: answer().outcome === "correct", wrong: answer().outcome !== "correct" }}>
                  <div class="review-head">
                    <span class="review-q">第 {entry().number} 問</span>
                    <span class="review-outcome">{outcome().mark} {outcome().label}</span>
                  </div>
                  <p class="review-question">{breakAfterPeriod(answer().questionText ?? "")}</p>
                  <dl class="review-answers">
                    <div>
                      <dt>あなたの答え</dt>
                      <dd>{chosenText(answer())}</dd>
                    </div>
                    <div>
                      <dt>答え</dt>
                      <dd>{answer().correctText}</dd>
                    </div>
                  </dl>
                  <Show when={answer().explanation}>
                    {(text) => <section class="explanation" aria-label="解説"><h3>解説</h3>
                      <Show when={answer().figure === "wealth-pyramid"}><WealthPyramid shares={answer().figureShares} /></Show>
                      <Show when={answer().figure !== "wealth-pyramid" ? answer().visualExplanation : undefined}>{(data) => <VisualExplanation data={data()} detailed />}</Show>
                        <Show when={answer().explanationFigureData}>{(data) => <ExplanationFigure data={data()} />}</Show>
                        <For each={explanationLines(breakAfterPeriod(text()))}>{(line) => <p class="explanation-line"><For each={line}>{(part) => part.bold ? <strong>{part.text}</strong> : part.text}</For></p>}</For>
                    </section>}
                  </Show>
                  <Show when={DISCUSSION_TOPICS[answer().qid]}>
                    {(topic) => <p class="review-discussion"><strong>みんなで話そう：</strong>{topic()}</p>}
                  </Show>
                </li>
              );
            }}
          </Index>
        </ol>
        <nav class="review-nav" aria-label="問題の切り替え">
          <button class="btn btn-secondary" type="button" disabled={reviewIndex() === 0} onClick={() => moveReview(-1)}>前の問題</button>
          <span>{reviewIndex() + 1} / {detailed().length}</span>
          <button class="btn btn-secondary" type="button" disabled={reviewIndex() >= detailed().length - 1} onClick={() => moveReview(1)}>次の問題</button>
        </nav>
      </section>
    </Show>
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
      <AnswerOutcomes state={props.state} />
      <div class="notice">
        <p class="lead">結果発表をお待ちください。発表されると、この画面が最終順位に切り替わります。</p>
      </div>
    </section>
  );
}

function QuestionReviewScreen(props: { state: StateView; onBack: () => void }) {
  let headingRef!: HTMLHeadingElement;
  onMount(() => headingRef?.focus());
  return (
    <>
      <p class="kicker">問題の振り返り</p>
      <h1 class="headline" tabindex="-1" ref={headingRef}>問題の振り返り</h1>
      <button class="btn btn-secondary" type="button" onClick={props.onBack}>最終結果に戻る</button>
      <AnswerReview state={props.state} />
      <div class="review-nav">
        <button class="btn btn-secondary" type="button" onClick={props.onBack}>最終結果に戻る</button>
      </div>
    </>
  );
}

export function ResultScreen(props: { state: StateView }) {
  let headingRef!: HTMLHeadingElement;
  let sheetRef!: HTMLElement;
  const [mode, setMode] = createSignal<"result" | "review">("result");
  const reviewAvailable = createMemo(() => (props.state.summary?.answers ?? []).some((answer) => typeof answer.questionText === "string" && typeof answer.correctText === "string"));
  onMount(() => headingRef?.focus());
  return (
    <section class="sheet result-sheet" ref={sheetRef}>
      <Show when={mode() === "result"} fallback={<QuestionReviewScreen state={props.state} onBack={() => { setMode("result"); window.setTimeout(() => headingRef?.focus(), 0); }} />}>
        <p class="kicker">最終結果</p>
        <h1 class="headline" tabindex="-1" ref={headingRef}>結果発表</h1>
        <div class="score-card final">
          <span class="score-label">{props.state.nickname ? `${props.state.nickname}さんの得点` : "あなたの得点"}</span>
          <strong>{props.state.summary?.score ?? 0}点</strong>
        </div>
        <Show when={props.state.ranking?.summary.me ?? props.state.ranking?.summary.top.find((entry) => entry.isMe)}>
          {(entry) => <p class="final-rank">{entry().rank} 位 / {props.state.ranking?.summary.total ?? 0} 人</p>}
        </Show>
        <Show when={props.state.ranking?.summary}>
          {(summary) => <RankingList summary={summary()} />}
        </Show>
        <AnswerOutcomes state={props.state} />
        <Show when={reviewAvailable()}>
          <button class="btn btn-secondary review-open" type="button" onClick={() => setMode("review")}>
            問題を復習する
          </button>
        </Show>
        <p class="fineprint">{DISCLAIMER}</p>
      </Show>
      <div hidden={mode() !== "result"}>
        <ResultShare state={props.state} paper={() => sheetRef} />
      </div>
    </section>
  );
}
