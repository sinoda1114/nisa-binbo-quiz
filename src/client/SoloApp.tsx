import { Match, Show, Switch, createSignal, onCleanup } from "solid-js";
import type { QuestionFigureId, ResultView, StateView } from "../shared/types";
import { FEEDBACK_MS, GRACE_MS, TIME_LIMIT_MS } from "../shared/timing";
import { AnswerWaitScreen, FeedbackScreen, QuestionScreen, QuizRules, ResultScreen } from "./App";

type SoloQuestion = { qid: string; text: string; choices: string[]; figure?: QuestionFigureId };

export function SoloApp() {
  const [state, setState] = createSignal<StateView | null>(null);
  const [started, setStarted] = createSignal(false);
  const [nickname, setNickname] = createSignal("");
  const [error, setError] = createSignal("");
  let index = -1;
  let deadline = 0;
  let timer: number | undefined;
  let sending = false;
  let loading = false;
  let pending: ResultView | undefined;
  let expired = false;
  /** 時間内に押したが、まだ判定を受け取れていない答え。通信の失敗で時間切れに変えないために残す */
  let unconfirmed: { choice: string; answeredAfterMs: number } | undefined;
  let disposed = false;
  const requests = new Set<AbortController>();
  let retryAction: () => void = () => {};
  const answers: NonNullable<StateView["summary"]>["answers"] = [];
  let score = 0;
  let totalTimeMs = 0;
  let elapsedMs = 0;

  const base = (): StateView => ({
    phase: index < 0 ? "practice" : "question", eventStatus: "open", nickname: nickname().trim() || null,
    step: index + 1, questionNumber: index < 0 ? null : index + 1, totalQuestions: 10,
    question: null, lastResult: null, ranking: null, summary: null,
  });
  const clearTimer = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined; };
  onCleanup(() => { disposed = true; clearTimer(); for (const request of requests) request.abort(); });

  async function soloRequest<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    requests.add(controller);
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetch(path, { ...init, signal: controller.signal });
      if (!response.ok) throw new Error("request failed");
      return await response.json() as T;
    } finally {
      window.clearTimeout(timeout);
      requests.delete(controller);
    }
  }

  async function loadQuestion(next: number) {
    if (loading) return;
    loading = true;
    clearTimer(); setError("");
    try {
      const id = next < 0 ? "practice1" : `q${next + 1}`;
      const question = await soloRequest<SoloQuestion>(`/api/solo/question/${id}`);
      if (disposed) return;
      index = next; pending = undefined; expired = false; unconfirmed = undefined;
      deadline = performance.now() + TIME_LIMIT_MS + GRACE_MS;
      setState({ ...base(), question: { ...question, remainingMs: TIME_LIMIT_MS } });
      timer = window.setTimeout(() => {
        expired = true;
        if (pending) showFeedback(pending);
        else if (!sending) void submitAtDeadline();
      }, TIME_LIMIT_MS + GRACE_MS);
      window.scrollTo(0, 0);
    } catch { if (!disposed) { retryAction = () => void loadQuestion(next); setError("問題を読み込めませんでした。もう一度お試しください。"); } }
    finally { loading = false; }
  }

  function showFeedback(result: ResultView) {
    clearTimer(); pending = undefined;
    if (index >= 0) {
      if (result.correct) score += 10;
      totalTimeMs += elapsedMs;
      answers.push({ qid: result.qid, outcome: result.timedOut ? "timeout" : result.correct ? "correct" : "wrong", questionText: state()?.question?.text, chosenText: result.chosenText, correctText: result.correctText, explanation: result.explanation, visualExplanation: result.visualExplanation, figure: result.figure, figureShares: result.figureShares, explanationFigureData: result.explanationFigureData });
    }
    setState({ ...base(), phase: "feedback", lastResult: result, nextChangeMs: index < 0 ? undefined : FEEDBACK_MS });
    if (index >= 0) timer = window.setTimeout(advance, FEEDBACK_MS);
    window.scrollTo(0, 0);
  }

  /** 締切後の判定。押した答えが残っていれば、押した時刻のまま送り直す。失敗の案内は submit が出す */
  function submitAtDeadline() {
    return submit(unconfirmed?.choice ?? null, unconfirmed?.answeredAfterMs).catch(() => {});
  }

  async function submit(choice: string | null, answeredAfterMs = performance.now() - (deadline - TIME_LIMIT_MS - GRACE_MS)) {
    const current = state();
    if (sending || !current?.question) return;
    sending = true; setError("");
    if (choice !== null) unconfirmed = { choice, answeredAfterMs };
    elapsedMs = Math.min(TIME_LIMIT_MS, Math.max(0, answeredAfterMs));
    try {
      const result = await soloRequest<ResultView>("/api/solo/answer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ qid: current.question.qid, choice }) });
      if (disposed) return;
      if (index < 0 || expired || performance.now() >= deadline) showFeedback(result);
      else {
        pending = result;
        setState({ ...current, phase: "answer-wait", nextChangeMs: Math.max(0, deadline - performance.now()) });
      }
    } catch (error) {
      if (disposed) return;
      if (expired || performance.now() >= deadline) {
        retryAction = () => void submitAtDeadline();
        setError(`${choice === null ? "時間切れの" : ""}判定を取得できませんでした。もう一度お試しください。`);
      }
      throw error;
    } finally { sending = false; }
  }

  function advance() {
    clearTimer();
    if (index === 9) {
      setState({ ...base(), phase: "result", summary: { score, totalTimeMs, answers: [...answers] } });
      window.scrollTo(0, 0);
    } else void loadQuestion(index + 1);
  }

  const noop = async () => {};
  return <main class="desk">
    <Show when={started()} fallback={<section class="sheet"><p class="kicker">一人用</p><h1 class="title">NISA貧乏クイズ</h1><QuizRules solo /><label class="field"><span>お名前（12文字まで・任意）</span><input value={nickname()} onInput={(event) => setNickname(event.currentTarget.value)} maxlength="12" autocomplete="nickname" placeholder="例: 篠田" /></label><button class="btn btn-primary" type="button" onClick={() => { setStarted(true); void loadQuestion(-1); }}>練習を始める</button></section>}>
    <Show when={state()} fallback={<section class="sheet"><p class="lead">問題を読み込んでいます…</p></section>}>
      {(current) => <Switch>
        <Match when={current().phase === "practice" || current().phase === "question"}>
          <QuestionScreen state={current()} onAnswered={() => {}} refresh={noop} beginAction={() => 0} soloAnswer={(choiceIndex) => submit(current().question!.choices[choiceIndex])} />
        </Match>
        <Match when={current().phase === "answer-wait"}><AnswerWaitScreen state={current()} solo /></Match>
        <Match when={current().phase === "feedback"}>
          <FeedbackScreen state={current()} onNext={() => {}} refresh={noop} beginAction={() => 0} soloNext={advance} />
        </Match>
        <Match when={current().phase === "result"}><ResultScreen state={current()} /></Match>
      </Switch>}
    </Show>
    </Show>
    <Show when={error()}><section class="sheet"><p role="alert" class="error">{error()}</p><button class="btn btn-primary" type="button" onClick={() => retryAction()}>もう一度試す</button></section></Show>
  </main>;
}
