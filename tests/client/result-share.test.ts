import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { paperWithoutControls, resultShareMessage, xShareHref } from "../../src/client/result-share";

beforeAll(async () => {
  await GlobalRegistrator.register({ url: "https://quiz.example/" });
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

describe("結果の投稿文", () => {
  test("点数と順位を入れた X の投稿 URL を作る", () => {
    const message = resultShareMessage(70, 3, 18);
    expect(message).toBe("NISA貧乏クイズの結果は70点、3位/18人でした。");
    expect(xShareHref(message)).toBe(`https://x.com/intent/post?text=${encodeURIComponent(message)}`);
  });

  test("順位がないときは点数だけの文にする", () => {
    expect(resultShareMessage(40, null, null)).toBe("NISA貧乏クイズの結果は40点でした。");
  });
});

describe("結果画像の写し", () => {
  test("ボタンとシェア操作だけを除き、結果の本文は残す", () => {
    const paper = document.createElement("section");
    const question = document.createElement("p");
    question.textContent = "第1問の問題文";
    const share = document.createElement("div");
    share.setAttribute("data-share", "");
    const save = document.createElement("button");
    save.textContent = "結果を画像で保存";
    share.appendChild(save);
    paper.appendChild(question);
    paper.appendChild(share);
    const clone = paperWithoutControls(paper);
    expect(clone.textContent).toContain("第1問の問題文");
    expect(clone.textContent).not.toContain("結果を画像で保存");
    expect(clone.querySelector("button")).toBeNull();
    expect(clone.querySelector("[data-share]")).toBeNull();
    const ranking = document.createElement("div");
    ranking.setAttribute("data-no-capture", "");
    ranking.textContent="ほかの参加者";
    paper.appendChild(ranking);
    expect(paperWithoutControls(paper).textContent).not.toContain("ほかの参加者");
  });
});
