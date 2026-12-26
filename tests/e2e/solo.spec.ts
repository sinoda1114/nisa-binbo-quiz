import { expect, test } from "@playwright/test";

test("本番と同じ画面で一人用の全問を体験できる", async ({ page }) => {
  await page.clock.install();
  await page.goto("/solo");
  await expect(page.getByText("クイズのルールと流れ")).toBeVisible();
  await page.getByLabel("お名前（12文字まで・任意）").fill("篠田");
  await page.getByRole("button", { name: "練習を始める" }).click();
  await expect(page.getByText("練習です", { exact: true }).first()).toBeVisible();
  await expect(page.locator(".count-number")).toHaveText("20");
  await expect(page.locator(".meter")).toBeVisible();
  await page.locator(".btn-choice").filter({ hasText: "360 万円" }).click();
  await expect(page.locator(".stamp")).toHaveText("正解");
  await expect(page.getByLabel("解説の図")).toBeVisible();
  await page.getByRole("button", { name: "次へ進む" }).click();
  await expect(page.getByText("ラテマネー", { exact: false })).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(page.locator(".count-number")).toHaveText("10");
  await page.clock.fastForward(13_000);
  await expect(page.locator(".stamp")).toHaveText("時間切れ");
  await page.clock.fastForward(20_000);
  await expect(page.getByText("ふるさと納税で寄付", { exact: false })).toBeVisible();
  for (let i = 1; i < 10; i++) {
    await page.locator(".btn-choice").first().click();
    await expect(page.getByRole("heading", { name: `第 ${i + 1} 問の締切を待っています` })).toBeVisible();
    await expect(page.getByText("回答の締切まで")).toBeVisible();
    await page.clock.fastForward(23_000);
    await expect(page.locator(".stamp")).toBeVisible();
    if (i === 7) {
      await expect(page.locator(".wealth-pyramid")).toContainText("アッパーマス層");
      await expect(page.locator(".wealth-pyramid")).toContainText("3,000万円以上5,000万円未満");
      await expect(page.locator(".wealth-pyramid")).toContainText("富裕層");
    }
    await page.clock.fastForward(20_000);
    if (i < 9) await expect(page.locator(".quiz-topline .kicker")).toHaveText(`第 ${i + 2} 問 / 10 問`);
  }
  await expect(page.getByRole("heading", { name: "結果発表" })).toBeVisible();
  await expect(page.getByText("篠田さんの得点")).toBeVisible();
  await page.getByRole("button", { name: "問題を復習する" }).click();
  await expect(page.locator(".review-list > li")).toHaveCount(1);
  await expect(page.getByLabel("解説", { exact: true }).getByText("無意識に使っている少額のお金", { exact: false })).toBeVisible();
  await expect(page.getByLabel("解説", { exact: true }).getByLabel("解説の図")).toBeVisible();
  await page.getByRole("button", { name: "次の問題" }).click();
  await expect(page.locator(".review-q")).toHaveText("第 2 問");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByRole("heading", { name: "問題を振り返って話そう" })).toBeFocused();
  await expect(page.getByLabel("解説", { exact: true })).toContainText("返礼品は原則もらえません");
  await page.getByRole("button", { name: "前の問題" }).click();
  await expect(page.locator(".review-q")).toHaveText("第 1 問");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("回答が応答しなければ打ち切り、もう一度押して進める", async ({ page }) => {
  await page.clock.install();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let sent = 0;
  await page.route("**/api/solo/answer", async (route) => {
    sent++;
    if (sent === 1) await pending;
    await route.continue().catch(() => {});
  });
  await page.goto("/solo");
  await expect(page.getByText("クイズのルールと流れ")).toBeVisible();
  await page.getByRole("button", { name: "練習を始める" }).click();
  await expect(page.getByText("練習です", { exact: true }).first()).toBeVisible();
  const request = page.waitForRequest("**/api/solo/answer");
  await page.locator(".btn-choice").filter({ hasText: "360 万円" }).click();
  await request;
  await page.clock.fastForward(8_000);
  await expect(page.getByText("回答を送信できませんでした。", { exact: false })).toBeVisible();
  expect(sent).toBe(1);
  release();
  await page.locator(".btn-choice").filter({ hasText: "360 万円" }).click();
  await expect(page.locator(".stamp")).toHaveText("正解");
  expect(sent).toBe(2);
});

test("練習後に続けて押しても次の問題は一度だけ読み込む", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  await page.route("**/api/solo/question/q1", async (route) => { requests++; await pending; await route.continue(); });
  await page.goto("/solo");
  await expect(page.getByText("クイズのルールと流れ")).toBeVisible();
  await page.getByRole("button", { name: "練習を始める" }).click();
  await page.locator(".btn-choice").filter({ hasText: "360 万円" }).click();
  await expect(page.locator(".stamp")).toHaveText("正解");
  await page.getByRole("button", { name: "次へ進む" }).dblclick();
  await expect.poll(() => requests).toBe(1);
  release();
  await expect(page.getByText("ラテマネー", { exact: false })).toBeVisible();
  expect(requests).toBe(1);
});
