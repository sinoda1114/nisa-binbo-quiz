import { For, Show, createSignal } from "solid-js";
import { DISCUSSION_TOPICS } from "../shared/discussion-topics";
import type { AdminReview, AdminStats } from "../shared/types";
import { ExplanationFigure } from "./ExplanationFigures";
import { VisualExplanation } from "./VisualExplanation";
import { WealthPyramid } from "./WealthPyramid";
import { explanationLines } from "./ui-logic";

/** 管理画面の問題の振り返り。運営者が進行役となって、1 問ずつ正解・解説・話す題を見せる */
export function AdminReviewView(props: { review: AdminReview; questionStats: AdminStats["questions"]; onClose: () => void }) {
  const [index, setIndex] = createSignal(0);
  let heading!: HTMLHeadingElement;
  const count = () => props.review.questions.length;
  const current = () => props.review.questions[index()];
  const rate = () => props.questionStats.find((entry) => entry.qid === current()?.qid);
  function move(offset: number) {
    const next = index() + offset;
    if (next < 0 || next >= count()) return;
    setIndex(next);
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  return (
    <section class="review-section" aria-labelledby="admin-review-heading">
      <div class="review-head">
        <h2 class="subhead" id="admin-review-heading" tabindex="-1" ref={heading}>問題の振り返り</h2>
        <button class="btn btn-secondary" type="button" onClick={props.onClose}>管理に戻る</button>
      </div>
      <Show when={current()}>
        {(q) => (
          <article class="review-list">
            <div class="review-head">
              <span class="review-q">第 {index() + 1} 問</span>
              <Show when={rate()}>
                {(r) => <span class="admin-review-rate">正答 {r().correct} / {r().answered}</span>}
              </Show>
            </div>
            <p class="review-question">{q().text}</p>
            <ol class="review-choices">
              <For each={q().choices}>
                {(choice, choiceIndex) => (
                  <li classList={{ correct: choiceIndex() === q().correctIndex }}>
                    <span>{choice}</span>
                    <Show when={choiceIndex() === q().correctIndex}>
                      <strong class="review-correct-mark">正解</strong>
                    </Show>
                  </li>
                )}
              </For>
            </ol>
            <section class="explanation" aria-label="解説">
              <h3>解説</h3>
              <Show when={q().figure === "wealth-pyramid"}><WealthPyramid shares={q().figureShares} /></Show>
              <Show when={q().figure !== "wealth-pyramid" ? q().visualExplanation : undefined}>{(data) => <VisualExplanation data={data()} detailed />}</Show>
              <Show when={q().explanationFigureData}>{(data) => <ExplanationFigure data={data()} />}</Show>
              <For each={explanationLines(q().explanation)}>{(line) => <p class="explanation-line"><For each={line}>{(part) => part.bold ? <strong>{part.text}</strong> : part.text}</For></p>}</For>
            </section>
            <Show when={DISCUSSION_TOPICS[q().qid]}>
              {(topic) => <p class="review-discussion"><strong>みんなで話そう：</strong>{topic()}</p>}
            </Show>
          </article>
        )}
      </Show>
      <nav class="review-nav" aria-label="問題の切り替え">
        <button class="btn btn-secondary" type="button" disabled={index() === 0} onClick={() => move(-1)}>前の問題</button>
        <span>{index() + 1} / {count()}</span>
        <button class="btn btn-secondary" type="button" disabled={index() >= count() - 1} onClick={() => move(1)}>次の問題</button>
      </nav>
    </section>
  );
}
