import { For, Show } from "solid-js";
import type { VisualExplanation as VisualData } from "../shared/types";

/** 回答後に届いたデータだけで表示する。本番と振り返りで同じ図を使う。 */
export function VisualExplanation(props: { data: VisualData; detailed?: boolean }) {
  return <figure class="visual-explanation" aria-label="解説の図">
    <Show when={props.data.style === "ratio"}>
      <div class="visual-ratio" aria-hidden="true"><div class="visual-ratio-circle" style={{ "--ratio": `${props.data.ratioPct ?? 0}%` }} /><span>{props.data.items[0]?.value}</span></div>
    </Show>
    <div class="visual-items" classList={{ "visual-items-compare": props.data.style === "compare" }}>
      <For each={props.data.items}>{(item, index) => <>
        <Show when={index() > 0 && props.data.style !== "compare" && props.data.style !== "ratio"}>
          <span class="visual-operator" aria-hidden="true">{props.data.style === "add" && index() === 1 ? "+" : props.data.style === "add" ? "=" : "→"}</span>
        </Show>
        <div class="visual-item"><span class="visual-label">{item.label}</span><strong>{item.value}</strong></div>
      </>}</For>
    </div>
    <Show when={props.detailed}><figcaption>{props.data.note}</figcaption></Show>
  </figure>;
}
