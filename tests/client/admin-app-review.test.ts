import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { AdminReview } from "../../src/shared/types";
import { cleanupAdminDom, flush, forbiddenResponse, jsonResponse, registerAdminDom, renderAdmin, stats, submitToken, unregisterAdminDom } from "./admin-app-test-utils";

beforeAll(registerAdminDom);
afterEach(cleanupAdminDom);
afterAll(unregisterAdminDom);

const TOKEN = "0123456789abcdef0123456789abcdef";

function reviewFixture(): AdminReview {
  return {
    questions: [
      {
        qid: "q1",
        text: "テストの第1問です",
        choices: ["選択肢あ", "選択肢い", "選択肢う", "選択肢え"],
        correctIndex: 2,
        explanation: "第1問の**解説**です。",
      },
      {
        qid: "q2",
        text: "テストの第2問です",
        choices: ["選択肢か", "選択肢き", "選択肢く", "選択肢け"],
        correctIndex: 0,
        explanation: "第2問の解説です。",
      },
    ],
  };
}

function adminFetch(review: AdminReview, statOverrides = {}): typeof fetch {
  return (async (path: URL | RequestInfo, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (String(path) === "/api/admin/review") return headers.Authorization ? jsonResponse(review) : forbiddenResponse();
    return headers.Authorization ? jsonResponse(stats(statOverrides)) : forbiddenResponse();
  }) as typeof fetch;
}

async function openReview() {
  await submitToken(TOKEN);
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent === "問題の振り返り");
  if (!button) throw new Error("review button not rendered");
  button.click();
  await flush(4);
}

describe("管理画面の問題の振り返り", () => {
  test("開くと第1問の問題文・選択肢・正解の印・解説が出る", async () => {
    const { dispose } = await renderAdmin(adminFetch(reviewFixture()));
    try {
      await openReview();
      expect(document.querySelector(".review-question")?.textContent).toBe("テストの第1問です");
      const choices = [...document.querySelectorAll(".review-choices li")];
      expect(choices).toHaveLength(4);
      expect(choices[2].classList.contains("correct")).toBe(true);
      expect(choices[2].textContent).toContain("正解");
      expect(choices[0].classList.contains("correct")).toBe(false);
      expect(document.querySelector(".explanation")?.textContent).toContain("第1問の解説です。");
    } finally {
      dispose();
    }
  });

  test("次の問題へ進むと第2問に切り替わり、先頭では「前の問題」が押せない", async () => {
    const { dispose } = await renderAdmin(adminFetch(reviewFixture()));
    try {
      await openReview();
      const prev = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "前の問題") as HTMLButtonElement;
      const next = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "次の問題") as HTMLButtonElement;
      expect(prev().disabled).toBe(true);
      next().click();
      await flush();
      expect(document.querySelector(".review-question")?.textContent).toBe("テストの第2問です");
      expect(prev().disabled).toBe(false);
      expect(next().disabled).toBe(true);
      prev().click();
      await flush();
      expect(document.querySelector(".review-question")?.textContent).toBe("テストの第1問です");
    } finally {
      dispose();
    }
  });

  test("集計の正答数を問題ごとに表示する", async () => {
    const { dispose } = await renderAdmin(
      adminFetch(reviewFixture(), { questions: [{ qid: "q1", answered: 12, correct: 5 }, { qid: "q2", answered: 12, correct: 9 }] }),
    );
    try {
      await openReview();
      expect(document.querySelector(".admin-review-rate")?.textContent).toContain("正答 5 / 12");
    } finally {
      dispose();
    }
  });

  test("話す題が登録された問題では「みんなで話そう」を出す", async () => {
    const { dispose } = await renderAdmin(adminFetch(reviewFixture()));
    try {
      await openReview();
      expect(document.querySelector(".review-discussion")?.textContent).toContain("みんなで話そう");
    } finally {
      dispose();
    }
  });

  test("管理に戻るで集計の表示に戻り、読み込みに失敗したときは理由を出す", async () => {
    const failing = (async (path: URL | RequestInfo, init?: RequestInit) => {
      if (String(path) === "/api/admin/review") throw new Error("network down");
      return adminFetch(reviewFixture())("/api/admin/stats", init);
    }) as typeof fetch;
    const { dispose } = await renderAdmin(failing);
    try {
      await openReview();
      expect(document.querySelector(".error")?.textContent).toContain("読み込めませんでした");
      const back = [...document.querySelectorAll("button")].find((b) => b.textContent === "管理に戻る");
      back?.click();
      await flush();
      expect(document.querySelector(".admin-counts")).not.toBeNull();
    } finally {
      dispose();
    }
  });
});
