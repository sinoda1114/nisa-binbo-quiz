export const RESULT_IMAGE_NAME = "nisa-binbo-quiz-result.png";
const PAPER = "#f6f1e6";

export function resultShareMessage(score: number, rank: number | null, total: number | null): string {
  if (rank !== null && total !== null) return `NISA貧乏クイズの結果は${score}点、${rank}位/${total}人でした。`;
  return `NISA貧乏クイズの結果は${score}点でした。`;
}

export function xShareHref(message: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(message)}`;
}

export type ClipboardWriteItem = {
  readonly types: readonly string[];
  getType: (type: string) => Promise<Blob>;
};

export type PngClipboard = {
  createItem: (items: Record<string, Blob | Promise<Blob>>) => ClipboardWriteItem;
  write: (items: readonly ClipboardWriteItem[]) => Promise<void>;
};

export function readPngClipboard(): PngClipboard | null {
  if (typeof ClipboardItem === "undefined") return null;
  const clipboard = navigator.clipboard;
  if (!clipboard || typeof clipboard.write !== "function") return null;
  return {
    createItem: (items) => new ClipboardItem(items),
    write: (items) => {
      const real: ClipboardItem[] = [];
      for (const item of items) {
        if (!(item instanceof ClipboardItem)) return Promise.reject(new Error("画像をクリップボードに載せられません"));
        real.push(item);
      }
      return clipboard.write(real);
    },
  };
}

export function downloadBlob(blob: Blob, filename: string): boolean {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return true;
}

export function paperWithoutControls(source: HTMLElement): HTMLElement {
  const clone = source.cloneNode(true);
  if (!(clone instanceof HTMLElement)) throw new Error("結果の紙を写せません");
  clone.querySelectorAll("button, [data-share], [data-no-capture]").forEach((node) => node.remove());
  clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  clone.querySelectorAll("[aria-labelledby]").forEach((node) => node.removeAttribute("aria-labelledby"));
  clone.querySelectorAll(".capture-only").forEach((node) => {
    node.classList.remove("capture-only");
    node.removeAttribute("aria-hidden");
  });
  const nodes: HTMLElement[] = [clone];
  clone.querySelectorAll("*").forEach((node) => {
    if (node instanceof HTMLElement) nodes.push(node);
  });
  for (const node of nodes) node.style.animation = "none";
  clone.style.setProperty("--display", "Hiragino Mincho ProN, YuMincho, serif");
  clone.style.fontFamily = "-apple-system, BlinkMacSystemFont, Hiragino Sans, Yu Gothic, sans-serif";
  return clone;
}

export function captureResultPng(source: HTMLElement): Promise<Blob> {
  const width = Math.max(1, Math.round(source.getBoundingClientRect().width));
  const clone = paperWithoutControls(source);
  clone.style.width = `${width}px`;
  clone.style.margin = "0";
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.position = "fixed";
  host.style.left = "-10000px";
  host.style.top = "0";
  host.style.width = `${width}px`;
  host.style.pointerEvents = "none";
  host.appendChild(clone);
  document.body.appendChild(host);
  return finishCapture(clone, host);
}

async function finishCapture(clone: HTMLElement, host: HTMLElement): Promise<Blob> {
  try {
    const rect = clone.getBoundingClientRect();
    const scale = rect.width * rect.height * 4 > 16_000_000 ? 1 : 2;
    const { domToBlob } = await import("modern-screenshot");
    const blob = await domToBlob(clone, { scale, backgroundColor: PAPER, type: "image/png", font: false });
    if (blob.size === 0) throw new Error("画像が空です");
    return blob.type === "image/png" ? blob : new Blob([blob], { type: "image/png" });
  } finally {
    host.remove();
  }
}
