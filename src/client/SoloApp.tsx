import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import type { QuestionFigureId, ResultView } from "../shared/types";
import { explanationLines } from "./ui-logic";
import { ExplanationFigure } from "./ExplanationFigures";
import { WealthPyramid } from "./WealthPyramid";
import { FEEDBACK_MS, TIME_LIMIT_MS } from "../shared/timing";

type SoloQuestion = { qid: string; text: string; choices: string[]; figure?: QuestionFigureId };

export function SoloApp() {
  const [index, setIndex] = createSignal(-2);
  const [question, setQuestion] = createSignal<SoloQuestion>();
  const [result, setResult] = createSignal<ResultView>();
  const [score, setScore] = createSignal(0);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [seconds, setSeconds] = createSignal(TIME_LIMIT_MS / 1000);
  const [feedbackSeconds, setFeedbackSeconds] = createSignal(FEEDBACK_MS / 1000);

  createEffect(() => {
    const q = question();
    if (!q || result()) return;
    const deadline = Date.now() + TIME_LIMIT_MS;
    setSeconds(Math.ceil(TIME_LIMIT_MS / 1000));
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setSeconds(remaining);
      if (remaining === 0) { window.clearInterval(timer); void answer(null); }
    }, 200);
    onCleanup(() => window.clearInterval(timer));
  });

  createEffect(() => {
    if (!result() || index() === -1) return;
    const deadline = Date.now() + FEEDBACK_MS;
    setFeedbackSeconds(Math.ceil(FEEDBACK_MS / 1000));
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setFeedbackSeconds(remaining);
      if (remaining === 0) { window.clearInterval(timer); advance(); }
    }, 200);
    onCleanup(() => window.clearInterval(timer));
  });

  async function loadQuestion(next: number) {
    if (busy()) return;
    setBusy(true); setError("");
    try {
      const id = next === -1 ? "practice1" : `q${next + 1}`;
      const response = await fetch(`/api/solo/question/${id}`);
      if (!response.ok) throw new Error();
      const data: SoloQuestion = await response.json();
      setQuestion(data); setResult(undefined); setIndex(next);
      window.scrollTo(0, 0);
    } catch { setError("問題を読み込めませんでした。もう一度お試しください。"); }
    finally { setBusy(false); }
  }

  async function answer(choice: string | null) {
    if (busy() || result()) return;
    const q = question();
    if (!q) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/solo/answer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ qid: q.qid, choice }) });
      if (!response.ok) throw new Error();
      const data: ResultView = await response.json();
      if (index() >= 0 && data.correct) setScore((n) => n + 1);
      setResult(data); window.scrollTo(0, 0);
    } catch { setError("回答を確認できませんでした。もう一度お試しください。"); }
    finally { setBusy(false); }
  }

  function advance() {
    if (index() === 9) { setIndex(10); setQuestion(undefined); setResult(undefined); window.scrollTo(0, 0); }
    else void loadQuestion(index() + 1);
  }

  return <main class="desk"><section class="sheet solo-quiz">
    <p class="kicker">NISA貧乏クイズ　ひとり体験</p>
    <Show when={index() === -2}>
      <h1>ひとりでクイズを体験</h1>
      <p>練習問題と本番の10問を試せます。回答時間は本番と同じ20秒、判定は30秒で次へ進みます。</p>
      <p>本番の参加者やランキングには反映されません。</p>
      <button class="btn btn-primary" type="button" disabled={busy()} onClick={() => void loadQuestion(-1)}>練習問題から始める</button>
    </Show>
    <Show when={question() && !result()}>
      <p class="kicker">{index() === -1 ? "練習問題" : `第 ${index() + 1} 問 / 10 問`}</p>
      <p class="solo-timer" role="timer">残り {seconds()} 秒</p>
      <h1>{question()?.text}</h1>
      <div class="solo-choices"><For each={question()?.choices}>{(choice) => <button class="solo-choice" type="button" disabled={busy() || seconds() === 0} onClick={() => void answer(choice)}>{choice}</button>}</For></div>
      <Show when={question()?.figure === "wealth-pyramid"}><WealthPyramid showSource={false} /></Show>
    </Show>
    <Show when={result()} keyed>{(r) => <>
      <p class="kicker">{r.isPractice ? "練習の判定" : `第 ${index() + 1} 問の判定`}</p>
      <h1>{r.timedOut ? "時間切れ" : r.correct ? "正解！" : "不正解"}</h1>
      <Show when={!r.isPractice}><p>あと {feedbackSeconds()} 秒で次へ進みます</p></Show>
      <Show when={r.chosenText}><p>あなたの答え：{r.chosenText}</p></Show>
      <div class="answer-box"><p class="answer-label">正解</p><p class="answer-text">{r.correctText}</p></div>
      <Show when={r.figure === "wealth-pyramid"}><WealthPyramid shares={r.figureShares} /></Show>
      <div class="explanation"><For each={explanationLines(r.explanation)}>{(line) => <p class="explanation-line"><For each={line}>{(segment) => segment.bold ? <strong>{segment.text}</strong> : segment.text}</For></p>}</For></div>
      <Show when={r.explanationFigureData} keyed>{(data) => <ExplanationFigure data={data} />}</Show>
      <button class="btn btn-primary" type="button" disabled={busy()} onClick={advance}>{index() === 9 ? "結果を見る" : "次の問題へ"}</button>
    </>}</Show>
    <Show when={index() === 10}>
      <h1>お疲れさまでした</h1>
      <p>本番の10問中 <strong>{score()} 問正解</strong>です。</p>
      <button class="btn btn-primary" type="button" onClick={() => { setScore(0); setIndex(-2); }}>もう一度</button>
    </Show>
    <Show when={error()}><p role="alert" class="error">{error()}</p><Show when={question() && !result() && seconds() === 0}><button class="btn btn-primary" type="button" disabled={busy()} onClick={() => void answer(null)}>時間切れの判定をもう一度確認</button></Show></Show>
    <p class="fineprint">このクイズは教育目的で、投資助言ではありません。制度の内容は 2026 年 12 月時点のものです。</p>
  </section></main>;
}
