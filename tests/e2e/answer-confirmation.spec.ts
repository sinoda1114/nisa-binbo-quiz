import { expect, test } from "@playwright/test";
import { ADMIN_TOKEN, JOIN_CODE } from "./test-config";

test("別タブで違う答えを押しても最初に受け付けた答えを表示する", async ({ page, context, baseURL }) => {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}`, Origin: baseURL! };
  const stats = await (await page.request.get("/api/admin/stats", { headers })).json() as { generation: number };
  expect((await page.request.post("/api/admin/reset", { headers, data: { confirm: "RESET", answer: "test-reset-answer", generation: stats.generation } })).ok()).toBe(true);
  expect((await page.request.post("/api/admin/status", { headers, data: { status: "open" } })).ok()).toBe(true);

  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/#c=${JOIN_CODE}`);
  await page.getByLabel("ニックネーム（12文字まで）").fill("回答確認");
  await page.getByRole("button", { name: "参加する" }).click();
  await expect(page.getByText("練習です", { exact: true }).first()).toBeVisible();
  const second = await context.newPage();
  await second.setViewportSize({ width: 320, height: 568 });
  await second.goto("/");
  await expect(second.getByText("練習です", { exact: true }).first()).toBeVisible();
  expect((await page.request.post("/api/admin/start", { headers, data: { confirm: "START" } })).ok()).toBe(true);

  await expect(page.locator(".quiz-topline .kicker")).toContainText("第 1 問", { timeout: 15_000 });
  await expect(second.locator(".quiz-topline .kicker")).toContainText("第 1 問", { timeout: 15_000 });
  await second.route("**/api/state", (route) => route.abort());
  const firstText = await page.locator(".btn-choice").first().locator("span").last().innerText();
  await page.locator(".btn-choice").first().click();
  await expect(page.getByText(`受け付けた答え: ${firstText}`)).toBeVisible();
  await second.locator(".btn-choice").nth(1).click();
  await expect(second.getByText(`受け付けた答え: ${firstText}`)).toBeVisible();
  expect(await second.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await second.close();
});
