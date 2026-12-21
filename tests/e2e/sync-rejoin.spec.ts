import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import questions from "../../src/questions/questions.json" with { type: "json" };
import type { StateView } from "../../src/shared/types";
import { ADMIN_TOKEN, BASE_URL, JOIN_CODE } from "./test-config";

const QR_URL = `/#c=${encodeURIComponent(JOIN_CODE)}`;
const names = ["あおい", "ひなた", "補助1", "補助2", "補助3", "補助4"];

async function joinToInterstitial(page: Page, nickname: string) {
  await page.goto(QR_URL);
  await page.getByLabel("ニックネーム（12文字まで）").fill(nickname);
  await page.getByRole("button", { name: "参加する" }).click();
  await expect(page.getByText("練習です", { exact: true }).first()).toBeVisible();
  await page.locator(".btn-choice").first().click();
  await expect(page.getByText("練習の判定")).toBeVisible();
  await page.getByRole("button", { name: "次へ進む" }).click();
  await expect(page.getByRole("heading", { name: "ここから本番です" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "クイズのルールと流れ" })).toBeVisible();
}

async function joinFromScreen(page: Page, nickname: string) {
  await joinToInterstitial(page, nickname);
  await page.getByRole("button", { name: "本番の待機画面へ進む" }).click();
  await expect(page.getByRole("heading", { name: /準備できました/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "クイズのルールと流れ" })).toHaveCount(0);
}

async function waitForQuestion(page: Page, number: number) {
  await expect(page.locator(".quiz-topline .kicker")).toHaveText(`第 ${number} 問 / 10 問`, { timeout: 60_000 });
  await expect(page.locator(".btn-choice")).toHaveCount(4);
}

async function questionSeconds(page: Page): Promise<number> {
  return Number(await page.locator(".count-number").innerText());
}

async function expectQuestionSecondsClose(page: Page, peer: Page) {
  const [mine, peers] = await Promise.all([questionSeconds(page), questionSeconds(peer)]);
  expect(Math.abs(mine - peers)).toBeLessThanOrEqual(2);
}

function answerText(number: number, correct: boolean): string {
  const question = questions[number - 1];
  const index = correct ? question.answerIndex : (question.answerIndex + 1) % question.choices.length;
  return question.choices[index];
}

async function answerOnScreen(page: Page, number: number, correct: boolean) {
  await page.locator(".btn-choice").filter({ has: page.getByText(answerText(number, correct), { exact: true }) }).click();
  await expect(page.getByRole("heading", { name: `第 ${number} 問の締切を待っています` })).toBeVisible();
}

async function answerThroughApi(context: BrowserContext, number: number) {
  const stateResponse = await context.request.get(`${BASE_URL}/api/state`);
  expect(stateResponse.ok()).toBeTruthy();
  const state = await stateResponse.json() as StateView;
  expect(state.question?.qid).toBe(`q${number}`);
  const choiceIndex = state.question!.choices.indexOf(answerText(number, true));
  expect(choiceIndex).toBeGreaterThanOrEqual(0);
  const response = await context.request.post(`${BASE_URL}/api/answer`, {
    headers: { Origin: BASE_URL },
    data: { qid: state.question!.qid, choiceIndex },
  });
  expect(response.ok()).toBeTruthy();
  expect((await response.json()).result).toBeNull();
}

async function confirmButton(page: Page, name: string) {
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name }).click();
}

test.beforeEach(async ({ request }) => {
  const stats = await request.get(`${BASE_URL}/api/admin/stats`, {
    headers: { Origin: BASE_URL, Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  const { generation } = (await stats.json()) as { generation: number };
  const response = await request.post(`${BASE_URL}/api/admin/reset`, {
    headers: { Origin: BASE_URL, Authorization: `Bearer ${ADMIN_TOKEN}` },
    data: { confirm: "RESET", generation },
  });
  expect(response.ok()).toBeTruthy();
});

test("通信が戻ると警告が消え、同期開始に追いつく", async ({ browser, request }) => {
  test.setTimeout(120_000);
  const response = await request.post(`${BASE_URL}/api/admin/status`, {
    headers: { Origin: BASE_URL, Authorization: `Bearer ${ADMIN_TOKEN}` },
    data: { status: "open" },
  });
  expect(response.ok()).toBeTruthy();
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await joinFromScreen(page, names[0]);
    await context.setOffline(true);
    await expect(page.getByRole("alert")).toContainText("通信が途切れています", { timeout: 10_000 });
    const start = await request.post(`${BASE_URL}/api/admin/start`, {
      headers: { Origin: BASE_URL, Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: { confirm: "START" },
    });
    expect(start.ok()).toBeTruthy();
    // ブラウザーを切断したまま、サーバーが第1問に進むのを別経路から確認する。
    await expect.poll(async () => {
      const state = await context.request.get(`${BASE_URL}/api/state`);
      return ((await state.json()) as StateView).questionNumber;
    }, { timeout: 15_000 }).toBe(1);
    await context.setOffline(false);
    await expect(page.getByRole("alert")).toHaveCount(0, { timeout: 25_000 });
    await waitForQuestion(page, 1);
  } finally {
    await context.close();
  }
});

test("案内画面にとどまったまま本番の判定へ追いついても、案内が残らない", async ({ browser, request }) => {
  test.setTimeout(120_000);
  const open = await request.post(`${BASE_URL}/api/admin/status`, {
    headers: { Origin: BASE_URL, Authorization: `Bearer ${ADMIN_TOKEN}` },
    data: { status: "open" },
  });
  expect(open.ok()).toBeTruthy();
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    // 練習を終えて「ここから本番です」の案内画面で止める
    await joinToInterstitial(page, names[1]);
    // 再読み込みしても案内画面から再開する
    await page.reload();
    await expect(page.getByRole("heading", { name: "ここから本番です" })).toBeVisible();
    // 端末をロックした場合を模して通信を止め、第 1 問の出題と締切が過ぎるまで待つ
    await context.setOffline(true);
    const start = await request.post(`${BASE_URL}/api/admin/start`, {
      headers: { Origin: BASE_URL, Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: { confirm: "START" },
    });
    expect(start.ok()).toBeTruthy();
    await expect.poll(async () => {
      const state = await context.request.get(`${BASE_URL}/api/state`);
      return ((await state.json()) as StateView).phase;
    }, { timeout: 60_000, intervals: [1_000] }).toBe("feedback");
    // 通信が戻ると、練習と本番で同じ判定画面の部品が使い回されても案内は閉じ、本番の判定が出る
    await context.setOffline(false);
    await expect(page.getByRole("heading", { name: "ここから本番です" })).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText("第 1 問の判定")).toBeVisible({ timeout: 15_000 });
  } finally {
    await context.close();
  }
});

test("複数参加者が同期して完走し、Cookie 消失から再入場できる", async ({ browser }) => {
  test.setTimeout(960_000);
  const contexts: BrowserContext[] = [];
  const createContext = async (mobile = false) => {
    const context = await browser.newContext({ baseURL: BASE_URL, ...(mobile ? { viewport: { width: 390, height: 844 } } : {}) });
    contexts.push(context);
    return context;
  };

  try {
    const adminContext = await createContext();
    const aContext = await createContext(true);
    const bContext = await createContext(true);
    const extraContexts = await Promise.all(names.slice(2).map(() => createContext()));
    const [admin, a, b] = await Promise.all([adminContext.newPage(), aContext.newPage(), bContext.newPage()]);

    await test.step("管理画面で受付を開き、参加者を登録する", async () => {
      await admin.goto("/admin");
      await admin.getByLabel("管理トークン").fill(ADMIN_TOKEN);
      await admin.getByRole("button", { name: "開く" }).click();
      await admin.getByRole("button", { name: "受付を開始" }).click();
      await expect(admin.locator(".admin-status")).toContainText("受付中");
      await Promise.all([joinFromScreen(a, names[0]), joinFromScreen(b, names[1])]);
      await Promise.all(extraContexts.map(async (context, index) => {
        const response = await context.request.post(`${BASE_URL}/api/join`, {
          headers: { Origin: BASE_URL },
          data: { nickname: names[index + 2], code: JOIN_CODE },
        });
        expect(response.ok()).toBeTruthy();
      }));
      const aFirstQuestionSeen = waitForQuestion(a, 1).then(() => Date.now());
      const bFirstQuestionSeen = waitForQuestion(b, 1).then(() => Date.now());
      const [, aSeenAt, bSeenAt] = await Promise.all([
        (async () => {
          await confirmButton(admin, "同期クイズを開始");
          await expect(admin.locator(".admin-status")).toContainText("受付終了");
        })(),
        aFirstQuestionSeen,
        bFirstQuestionSeen,
      ]);
      expect(Math.abs(aSeenAt - bSeenAt)).toBeLessThanOrEqual(2_500);

      const lateContext = await createContext(true);
      const late = await lateContext.newPage();
      await late.goto(QR_URL);
      await expect(late.getByText("受付は終了しました")).toBeVisible();
      await expect(late.getByLabel("ニックネーム（12文字まで）")).toBeDisabled();
      await expect(late.getByRole("button", { name: "参加する" })).toBeDisabled();
      const lateJoin = await lateContext.request.post(`${BASE_URL}/api/join`, {
        headers: { Origin: BASE_URL },
        data: { nickname: "おそい", code: JOIN_CODE },
      });
      expect(lateJoin.status()).toBe(409);
      expect(await lateJoin.json()).toEqual({ error: "not-open" });
    });

    for (let number = 1; number <= 10; number++) {
      await test.step(`第 ${number} 問を回答して次の画面へ進む`, async () => {
        await Promise.all([waitForQuestion(a, number), waitForQuestion(b, number)]);
        await expect(a.locator(".question-text")).toHaveText(await b.locator(".question-text").innerText());

        let correctResend: { qid: string; choiceIndex: number } | null = null;
        if (number === 2) {
          const stateResponse = await aContext.request.get(`${BASE_URL}/api/state`);
          expect(stateResponse.ok()).toBeTruthy();
          const state = await stateResponse.json() as StateView;
          const choiceIndex = state.question!.choices.indexOf(answerText(number, true));
          expect(choiceIndex).toBeGreaterThanOrEqual(0);
          correctResend = { qid: state.question!.qid, choiceIndex };
        }

        if (number === 3) {
          const choices = await b.locator(".btn-choice span:nth-child(2)").allTextContents();
          await expect.poll(async () => questionSeconds(b), { timeout: 8_000 }).toBeLessThanOrEqual(15);
          const beforeReload = await questionSeconds(b);
          await b.reload();
          await waitForQuestion(b, number);
          expect(await b.locator(".btn-choice span:nth-child(2)").allTextContents()).toEqual(choices);
          expect(await questionSeconds(b)).toBeLessThanOrEqual(beforeReload);
          await expectQuestionSecondsClose(b, a);

          await bContext.clearCookies();
          await b.goto("about:blank");
          await b.goto(QR_URL);
          await b.getByRole("button", { name: "途中から戻る" }).click();
          await b.getByLabel("ニックネーム（12文字まで）").fill(names[1]);
          await b.getByRole("button", { name: "続きから戻る" }).click();
          await waitForQuestion(b, number);
          expect(await b.locator(".btn-choice span:nth-child(2)").allTextContents()).toEqual(choices);
          expect(await questionSeconds(b)).toBeLessThanOrEqual(beforeReload);
          await expectQuestionSecondsClose(b, a);
          const response = await adminContext.request.get(`${BASE_URL}/api/admin/stats`, {
            headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
          });
          expect(response.ok()).toBeTruthy();
          expect((await response.json()).participants).toBe(6);
        }

        await Promise.all(extraContexts.map((context) => answerThroughApi(context, number)));
        await answerOnScreen(a, number, number === 1);
        if (correctResend) {
          const duplicate = await aContext.request.post(`${BASE_URL}/api/answer`, {
            headers: { Origin: BASE_URL },
            data: correctResend,
          });
          expect(duplicate.ok()).toBeTruthy();
          expect((await duplicate.json()).result).toBeNull();
        }
        if (number === 1) {
          await expect(a.locator(".stamp")).toHaveCount(0);
          await expect(b.locator(".count-number")).toHaveText("0", { timeout: 35_000 });
          await expect(b.locator(".btn-choice").first()).toBeDisabled();
          await expect(a.getByText("回答を集計しています", { exact: true })).toBeVisible();
        } else {
          await answerOnScreen(b, number, true);
        }
        await Promise.all([
          expect(a.locator(".stamp")).toHaveText(number === 1 ? "正解" : "不正解", { timeout: 40_000 }),
          expect(b.locator(".stamp")).toHaveText(number === 1 ? "時間切れ" : "正解", { timeout: 40_000 }),
        ]);

        if (number === 5 || number === 9) {
          await Promise.all([a, b].map(async (page) => {
            await expect(page.getByRole("heading", { name: `${number} 問目までの順位` })).toBeVisible({ timeout: 40_000 });
            await expect(page.locator(".ranking-list li")).toHaveCount(5);
          }));
          const aTop = await a.locator(".ranking-list li").allTextContents();
          expect(await b.locator(".ranking-list li").allTextContents()).toEqual(aTop);
          await expect(a.locator(".my-rank")).toContainText("6 位 / 6 人");
          await expect(b.locator(".ranking-list .me")).toContainText(names[1]);
        }
      });
    }

    await test.step("完走後に結果を発表し、完走者の再入場を拒否する", async () => {
      for (const [page, score] of [[a, 10], [b, 90]] as const) {
        await expect(page.getByRole("heading", { name: "お疲れさまでした" })).toBeVisible({ timeout: 40_000 });
        await expect(page.locator(".score-card")).toContainText(`${score}点`);
        await expect(page.getByRole("list", { name: "全問の結果" }).locator("li")).toHaveCount(10);
        // 順位は結果発表まで出さない。待ち画面に暫定順位が残っていると、発表との切り替わりが分からない
        await expect(page.getByRole("heading", { name: "暫定順位" })).toHaveCount(0);
        await expect(page.locator(".ranking-list li")).toHaveCount(0);
      }
      const bResults = b.getByRole("list", { name: "全問の結果" }).locator("li");
      await expect(bResults.first()).toContainText("時間切れ");
      await expect(bResults.nth(1).locator(".outcome-label")).toHaveText("正解");
      await confirmButton(admin, "結果を発表");
      await Promise.all([a, b].map((page) => expect(page.getByRole("heading", { name: "結果発表" })).toBeVisible({ timeout: 10_000 })));
      // 最終順位は全員ぶん出る（途中ランキングの上位 5 人とは違う）
      await Promise.all([a, b].map(async (page) => {
        await expect(page.locator(".ranking-list li")).toHaveCount(6);
      }));
      const finalTop = await a.locator(".ranking-list li").allTextContents();
      expect(await b.locator(".ranking-list li").allTextContents()).toEqual(finalTop);
      expect(finalTop.slice(0, 4).every((row) => row.includes("100点"))).toBe(true);
      expect(finalTop[4]).toContain("5位");
      expect(finalTop[4]).toContain(names[1]);
      expect(finalTop[4]).toContain("90点");
      expect(finalTop[5]).toContain("6位");
      expect(finalTop[5]).toContain(names[0]);
      expect(finalTop[5]).toContain("10点");
      const finalStateResponse = await aContext.request.get(`${BASE_URL}/api/state`);
      expect(finalStateResponse.ok()).toBeTruthy();
      expect(((await finalStateResponse.json()) as StateView).ranking?.final).toBe(true);
      await expect(a.locator(".score-card")).toContainText("10点");
      await expect(a.locator(".my-rank")).toHaveCount(0);
      await expect(a.locator(".ranking-list .me")).toContainText("6位");
      await expect(a.locator(".ranking-list .me")).toContainText(names[0]);
      await expect(b.locator(".score-card")).toContainText("90点");
      await expect(b.locator(".ranking-list .me")).toContainText(names[1]);
      const returning = await (await createContext(true)).newPage();
      await returning.goto(QR_URL);
      await returning.getByRole("button", { name: "途中から戻る" }).click();
      await returning.getByLabel("ニックネーム（12文字まで）").fill(names[0]);
      await returning.getByRole("button", { name: "続きから戻る" }).click();
      await expect(returning.getByRole("alert")).toContainText("この名前では戻れません");
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
