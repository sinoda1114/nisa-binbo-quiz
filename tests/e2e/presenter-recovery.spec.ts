import { expect, test } from "@playwright/test";

test("進行画面は通信障害から再接続し、遅れた秒数を補正する", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/admin/presenter", async (route) => {
    calls += 1;
    if (calls === 1) return route.fulfill({ status: 403, json: { error: "forbidden" } });
    if (calls === 2) return route.fulfill({ json: { participants: 2, answered: 0, state: { phase: "waiting-start" } } });
    if (calls === 3) return route.fulfill({ status: 503, json: { error: "internal" } });
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    return route.fulfill({ json: { participants: 2, answered: 0, state: {
      phase: "question", step: 1, questionNumber: 1, totalQuestions: 10, nextChangeMs: 13_000,
      question: { qid: "q1", text: "問題", choices: ["あ", "い", "う", "え"], remainingMs: 10_000 },
    } } });
  });
  await page.goto("/presenter");
  await page.getByLabel("管理トークン").fill("test-admin-token-0123456789abcdef");
  await page.getByRole("button", { name: "進行画面を開く" }).click();
  await expect(page.getByRole("heading", { name: "クイズ開始を待っています" })).toBeVisible();
  await expect(page.getByText("通信できません。自動で再接続します。", { exact: false })).toBeVisible();
  await expect(page.locator(".count-number")).toBeVisible({ timeout: 10_000 });
  const seconds = Number(await page.locator(".count-number").innerText());
  expect(seconds).toBeGreaterThanOrEqual(5);
  expect(seconds).toBeLessThanOrEqual(7);
  await expect(page.getByLabel("管理トークン")).toHaveCount(0);
  expect(calls).toBeGreaterThanOrEqual(4);
});
