import { expect, test } from "@playwright/test";

test("一人で練習と本番を解き、時間切れと自動進行を体験できる", async ({ page }) => {
  await page.clock.install();
  await page.goto("/solo");
  await page.getByRole("button", { name: "練習問題から始める" }).click();
  await expect(page.getByText("残り 20 秒")).toBeVisible();
  await page.getByRole("button", { name: "360 万円", exact: true }).click();
  await expect(page.getByRole("heading", { name: "正解！" })).toBeVisible();
  await page.getByRole("button", { name: "次の問題へ" }).click();
  await expect(page.getByText("ラテマネー", { exact: false })).toBeVisible();
  await page.clock.fastForward(20_000);
  await expect(page.getByRole("heading", { name: "時間切れ" })).toBeVisible();
  await page.clock.fastForward(30_000);
  await expect(page.getByText("ふるさと納税で寄付", { exact: false })).toBeVisible();
  for (let i = 1; i < 10; i++) {
    await page.locator(".solo-choice").first().click();
    await expect(page.getByText("正解", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: i === 9 ? "結果を見る" : "次の問題へ" }).click();
  }
  await expect(page.getByRole("heading", { name: "お疲れさまでした" })).toBeVisible();
  await page.getByRole("button", { name: "もう一度" }).click();
  await expect(page.getByRole("heading", { name: "ひとりでクイズを体験" })).toBeVisible();
});
