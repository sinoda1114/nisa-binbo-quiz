import { createSignal, onCleanup, Show } from "solid-js";
import type { StateView } from "../shared/types";
import { RESULT_IMAGE_NAME, captureResultPng, downloadBlob, readPngClipboard, resultShareMessage, xShareHref } from "./result-share";

function ownRank(state: StateView): { rank: number; total: number } | null {
  const summary = state.ranking?.summary;
  if (!summary) return null;
  const me = summary.me ?? summary.top.find((entry) => entry.isMe) ?? null;
  return me ? { rank: me.rank, total: summary.total } : null;
}

export function ResultShare(props: { state: StateView; paper: () => HTMLElement | undefined }) {
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  const [imageUrl, setImageUrl] = createSignal("");
  const [preparedPostText, setPreparedPostText] = createSignal<string | null>(null);
  const [preparedImageMethod, setPreparedImageMethod] = createSignal<"copied" | "saved" | null>(null);
  onCleanup(() => { if (imageUrl()) URL.revokeObjectURL(imageUrl()); });

  function capture(): Promise<Blob> {
    const paper = props.paper();
    if (!paper) return Promise.reject(new Error("結果の画面が見つかりません"));
    return captureResultPng(paper);
  }

  async function saveImage() {
    if (busy()) return;
    setBusy(true);
    setNotice("結果画像を作成しています。");
    try {
      const blob = await capture();
      setImageUrl((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(blob); });
      downloadBlob(blob, RESULT_IMAGE_NAME);
      setNotice("画像を書き出しました。保存されない場合は、画像を長押しで保存してください。");
    } catch {
      setNotice("画像を用意できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  function postMessage(): string {
    const rank = ownRank(props.state);
    return resultShareMessage(props.state.summary?.score ?? 0, rank?.rank ?? null, rank?.total ?? null);
  }

  async function preparePostImage() {
    if (busy()) return;
    const message = postMessage();
    setBusy(true);
    setNotice("投稿用の画像を作成し、コピーを試みています。");
    try {
      const png = capture();
      const clipboard = readPngClipboard();
      let copied: Promise<boolean> | null = null;
      if (clipboard) {
        try {
          const item = clipboard.createItem({ "image/png": png });
          copied = clipboard.write([item]).then(() => true, () => false);
        } catch {
          copied = null;
        }
      }
      let ready = "";
      if (copied && await copied) {
        setPreparedImageMethod("copied");
        ready = "画像をコピーしました。Xの投稿画面を開き、本文欄に画像を貼り付けてください。";
      } else {
        const blob = await png;
        setImageUrl((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(blob); });
        downloadBlob(blob, RESULT_IMAGE_NAME);
        setPreparedImageMethod("saved");
        ready = "画像をコピーできなかったため、保存用の画像を用意しました。Xの投稿画面で画像を選んで添えてください。保存されない場合は画像を長押しで保存できます。";
      }
      setPreparedPostText(message);
      setNotice(ready);
    } catch {
      setPreparedPostText(message);
      setPreparedImageMethod(null);
      setNotice("画像を用意できませんでした。「X の投稿画面を開く」から投稿文だけ開けます。画像をもう一度用意することもできます。");
    } finally {
      setBusy(false);
    }
  }

  async function postToX() {
    if (busy()) return;
    const message = postMessage();
    if (preparedPostText() === message) {
      window.open(xShareHref(message), "_blank", "noopener,noreferrer");
      setNotice(preparedImageMethod() === "copied" ? "X の投稿画面を開きました。コピーした画像を貼り付けてください。" : preparedImageMethod() === "saved" ? "X の投稿画面を開きました。保存した画像ファイルを添えてください。" : "X の投稿画面を開きました。画像は用意できていません。");
      return;
    }
    await preparePostImage();
  }

  return (
    <div class="result-share" data-share>
      <p class="share-invitation">NISA貧乏クイズはこんな感じでした！ぜひクイズやNISA貧乏バーの感想もつぶやいてみてください。</p>
      <div class="share-actions">
        <button class="btn btn-secondary" type="button" data-action="save-result-image" disabled={busy()} onClick={() => void saveImage()}>
          結果を画像で保存
        </button>
        <button class="btn btn-primary" type="button" data-action="post-result-x" disabled={busy()} onClick={() => void postToX()}>
          {preparedPostText() ? "X の投稿画面を開く" : "X に投稿する"}
        </button>
        <Show when={preparedPostText()}>
          <button class="btn btn-secondary" type="button" data-action="reprepare-result-image" disabled={busy()} onClick={() => void preparePostImage()}>
            画像をもう一度用意する
          </button>
        </Show>
      </div>
      <Show when={busy()}>
        <div class="share-skeleton" aria-hidden="true"><span /><span /><span /></div>
      </Show>
      <Show when={notice() === "画像をコピーしました。Xの投稿画面を開き、本文欄に画像を貼り付けてください。"} fallback={<p class="share-status" role="status">{notice()}</p>}>
        <p class="share-status share-copy-notice" role="status">{notice()}</p>
      </Show>
      <Show when={!busy() ? preparedPostText() : null}>
        {(text) => (
          <p class="share-status"><a href={xShareHref(text())} target="_blank" rel="noopener noreferrer">X の投稿画面が開かないときはこちら</a></p>
        )}
      </Show>
      <Show when={imageUrl()}>
        {(url) => (
          <details class="saved-image-preview">
            <summary>保存用の画像を開く</summary>
            <img src={url()} alt="保存用の最終結果画像" />
          </details>
        )}
      </Show>
      <p class="fineprint">X の投稿画面に画像は自動で付きません。コピーまたは保存した画像を添えてください。保存画像には得点と正誤一覧を表示し、他の参加者の名前は入れません。保存されない場合は「保存用の画像を開く」から画像を長押ししてください。</p>
    </div>
  );
}
