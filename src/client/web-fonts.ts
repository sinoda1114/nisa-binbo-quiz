/** 書体の読み込みで最初の表示を止めないよう、index.html では印刷用にしてある。読み終えたら画面にも使う。
 *  CSP（public/_headers）がインラインの onload を止めるので、ここで切り替える */
export function enableWebFonts(): void {
  const link = document.querySelector<HTMLLinkElement>("#web-fonts");
  if (!link) return;
  const enable = () => { link.media = "all"; };
  if (link.sheet) enable();
  else link.addEventListener("load", enable, { once: true });
}
