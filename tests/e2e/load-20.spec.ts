// 20 人がそれぞれのスマホ（独立したブラウザーコンテキスト）で同時に参加し、
// 受付 → 練習 → 同期開始 → 10 問 → 途中順位 → 最終結果まで通す試験。
// 既定は待ち時間を短くした開発サーバー（FAST_TIMING）。E2E_LOAD_REAL=1 で本番と同じ待ち時間のサーバーに対して走る。
import { type APIRequestContext, type Browser, type BrowserContext, type BrowserContextOptions, type CDPSession, type LaunchOptions, type Page, type Request, expect, test } from "@playwright/test";
import type { AdminStats, StateView } from "../../src/shared/types";
import { parseNickname } from "../../src/worker/name";
import {
  CHECKPOINTS,
  type Mark,
  PLAN,
  type ParticipantPlan,
  TOTAL,
  choiceText,
  correctText,
  expectedCorrect,
  hasRole,
  practiceChoiceText,
  rankBounds,
  scoreAt,
  stampText,
  topScores,
} from "./load-20-plan";
import { ADMIN_TOKEN, BASE_URL, FAST_ADMIN_PIN, FAST_BASE_URL, FAST_TIMING, JOIN_CODE, type QuizTiming, REAL_TIMING, TEST_BINDINGS } from "./test-config";

const REAL = process.env.E2E_LOAD_REAL === "1";
const TIMING: QuizTiming = REAL ? REAL_TIMING : FAST_TIMING;
const ORIGIN = REAL ? BASE_URL : FAST_BASE_URL;
const QR_URL = `/#c=${encodeURIComponent(JOIN_CODE)}`;
/** 管理画面に入力する値。短縮サーバーは本番と同じ PIN 運用、本番の待ち時間のサーバーは長い管理トークン */
const ADMIN_LOGIN = REAL ? ADMIN_TOKEN : FAST_ADMIN_PIN;
/** テストから管理 API を直接呼ぶときの値。PIN 運用では本番の手順どおり非常用トークンを使う */
const ADMIN_API_TOKEN = REAL ? ADMIN_TOKEN : TEST_BINDINGS.ADMIN_RECOVERY_TOKEN;
/** 混んだ会場の Wi-Fi を模した通信の遅れ */
const SLOW_NETWORK_LATENCY_MS = 400;
const NAME_LABEL = "ニックネーム（12文字まで）";
const OFFLINE_WARNING = "通信が途切れています";
/** 同じ問題が全員の画面に出そろうまでの許容幅（ポーリング 1.5 秒の取りこぼし 1 回分＋余裕） */
const DISPLAY_SPREAD_MAX_MS = 3_000;
/** 選択肢を押してから回答 API の応答が届くまでの上限（明らかな詰まりだけを落とす。実測値はテストの注記に残す） */
const ANSWER_LATENCY_MAX_MS = 5_000;
/** 押す・入力するなどの操作の待ち時間の上限。締切を過ぎてボタンが押せなくなったとき、テスト全体の時間切れまで止まらずにすぐ失敗させる */
const ACTION_TIMEOUT_MS = 10_000;
/** ページの読み込みの待ち時間の上限。開発サーバーが依存を変換し直す初回の読み込みは遅いことがある */
const NAVIGATION_TIMEOUT_MS = 60_000;

interface Participant {
  plan: ParticipantPlan;
  /** 実際に入った名前（同名で負けた人は fallbackName） */
  name: string;
  context: BrowserContext;
  page: Page;
  /** 通信の遅れや画面の凍結に使う DevTools のセッション */
  cdp?: CDPSession;
  /** 画面の処理を止めている間は true。止まった画面は読めないので確認から外す */
  frozen?: boolean;
}

interface Timeline {
  question: Record<string, number>;
  judged: Record<string, number>;
}

/** 各端末で、第 N 問と第 N 問の判定が最初に画面へ出た時刻（端末の時計）を記録する。
 *  締切前に判定が一瞬でも出ていないか、同じ問題が同時に出たかを、テスト側のポーリング間隔に左右されず確かめる */
function installTimeline() {
  const timeline: Timeline = { question: {}, judged: {} };
  (window as unknown as { __quizTimeline: Timeline }).__quizTimeline = timeline;
  const check = () => {
    for (const el of Array.from(document.querySelectorAll(".kicker"))) {
      const text = el.textContent ?? "";
      const question = /^第 (\d+) 問 \/ \d+ 問$/.exec(text);
      if (question && timeline.question[question[1]] === undefined) timeline.question[question[1]] = Date.now();
      const judged = /^第 (\d+) 問の判定$/.exec(text);
      if (judged && timeline.judged[judged[1]] === undefined) timeline.judged[judged[1]] = Date.now();
    }
  };
  new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true });
}

async function timelineOf(page: Page): Promise<Timeline> {
  return page.evaluate(() => (window as unknown as { __quizTimeline: Timeline }).__quizTimeline);
}

type ContextFactory = (options: BrowserContextOptions) => Promise<BrowserContext>;

/** 端末 1 台ぶんのコンテキストを作る。既定は同じブラウザーの中の独立したコンテキスト。
 *  E2E_BROWSER_PER_PARTICIPANT=1 では 1 台ずつ別のブラウザーを起動する。Chromium を単一プロセスでしか起動できない
 *  サンドボックスでは、単一プロセスの Chromium が 2 つ目のコンテキストを作れないため */
function contextFactory(browser: Browser, launchOptions: LaunchOptions): { newContext: ContextFactory; closeBrowsers: () => Promise<void> } {
  if (process.env.E2E_BROWSER_PER_PARTICIPANT !== "1") {
    return { newContext: (options) => browser.newContext(options), closeBrowsers: async () => {} };
  }
  const launched: Browser[] = [];
  return {
    newContext: async (options) => {
      const own = await browser.browserType().launch(launchOptions);
      launched.push(own);
      return own.newContext(options);
    },
    // テストの終わりに、起動したブラウザーがすべて閉じるまで待つ
    closeBrowsers: async () => {
      await Promise.allSettled(launched.map((own) => own.close()));
    },
  };
}

/** 手で作ったコンテキストには設定ファイルの操作の待ち時間が効かないので、ここで決める */
function limitWaits(context: BrowserContext): BrowserContext {
  context.setDefaultTimeout(ACTION_TIMEOUT_MS);
  context.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
  return context;
}

/** スマホ 1 台ぶんのコンテキストを作る。作った時点で contexts に入れ、途中で失敗しても後片づけから漏らさない */
async function newPhoneContext(newContext: ContextFactory, contexts: BrowserContext[]): Promise<BrowserContext> {
  const context = limitWaits(await newContext({ baseURL: ORIGIN, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }));
  contexts.push(context);
  await context.addInitScript(installTimeline);
  return context;
}

async function adminStats(request: APIRequestContext): Promise<AdminStats> {
  const response = await request.get(`${ORIGIN}/api/admin/stats`, { headers: { Authorization: `Bearer ${ADMIN_API_TOKEN}` } });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as AdminStats;
}

async function stateOf(p: Participant): Promise<StateView> {
  const response = await p.context.request.get(`${ORIGIN}/api/state`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as StateView;
}

async function devtools(p: Participant): Promise<CDPSession> {
  p.cdp ??= await p.context.newCDPSession(p.page);
  return p.cdp;
}

/** 通信に毎回遅れを足す（DevTools のネットワーク制御。ページを移動しても続く） */
async function slowNetwork(p: Participant) {
  const cdp = await devtools(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: SLOW_NETWORK_LATENCY_MS, downloadThroughput: -1, uploadThroughput: -1 });
}

/** スマホのロックを模して、画面の処理（タイマー・通信の受け取り）を止める・再開する */
async function setFrozen(p: Participant, frozen: boolean) {
  const cdp = await devtools(p);
  await cdp.send("Page.setWebLifecycleState", { state: frozen ? "frozen" : "active" });
  p.frozen = frozen;
}

async function confirmButton(page: Page, name: string) {
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name }).click();
}

async function joinOutcome(page: Page): Promise<"joined" | "taken"> {
  const practiceKicker = page.locator(".quiz-topline .kicker", { hasText: "練習です" });
  const taken = page.getByText("すでに使われています。他の名前を入力してください");
  await expect(practiceKicker.or(taken)).toBeVisible({ timeout: 20_000 });
  return (await taken.isVisible()) ? "taken" : "joined";
}

async function submitJoin(page: Page, name: string) {
  await page.getByLabel(NAME_LABEL).fill(name);
  await page.getByRole("button", { name: "参加する" }).click();
}

async function join(p: Participant) {
  await p.page.goto(QR_URL);
  if (p.plan.takenNameFirst) {
    // 照合キーが同じ名前は、表記が違っても使用中として断られる
    await submitJoin(p.page, p.plan.takenNameFirst);
    expect(await joinOutcome(p.page)).toBe("taken");
  }
  await submitJoin(p.page, p.name);
  expect(await joinOutcome(p.page)).toBe("joined");
}

/** 同じ名前を 2 人が同時に送ると、片方だけが入れる。負けた方は別の名前で入る。
 *  練習の制限時間は参加した時点から数えるので、勝った方は負けた方の入り直しを待たずに練習へ進む */
async function joinRaceThenPractice(racers: Participant[]) {
  await Promise.all(racers.map((p) => p.page.goto(QR_URL)));
  await Promise.all(racers.map((p) => p.page.getByLabel(NAME_LABEL).fill(p.plan.name)));
  await Promise.all(racers.map((p) => p.page.getByRole("button", { name: "参加する" }).click()));
  const outcomes = await Promise.all(racers.map((p) => joinOutcome(p.page)));
  expect(outcomes.filter((o) => o === "joined")).toHaveLength(1);
  const winner = racers[outcomes.indexOf("joined")];
  const loser = racers[outcomes.indexOf("taken")];
  loser.name = loser.plan.fallbackName as string;
  await Promise.all([
    practice(winner),
    (async () => {
      await submitJoin(loser.page, loser.name);
      expect(await joinOutcome(loser.page)).toBe("joined");
      await practice(loser);
    })(),
  ]);
}

async function practice(p: Participant) {
  const page = p.page;
  await expect(page.locator(".practice-note")).toHaveText("答えは点数に入りません");
  if (p.plan.practice === "stay-question") return;
  const correct = p.plan.practice !== "answer-wrong";
  await page.locator(".btn-choice").filter({ has: page.getByText(practiceChoiceText(correct), { exact: true }) }).click();
  await expect(page.locator(".kicker", { hasText: "練習の判定" })).toBeVisible();
  await expect(page.locator(".stamp")).toHaveText(correct ? "正解" : "不正解");
  if (p.plan.practice === "stay-feedback") return;
  await page.getByRole("button", { name: "次へ進む" }).click();
  await expect(page.getByRole("heading", { name: "ここから本番です" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "クイズのルールと流れ" })).toBeVisible();
  if (p.plan.practice === "stay-interstitial") return;
  await page.getByRole("button", { name: "本番の待機画面へ進む" }).click();
  await expect(page.getByRole("heading", { name: `${p.name} さん、準備できました` })).toBeVisible();
  await expect(page.getByRole("heading", { name: "クイズのルールと流れ" })).toHaveCount(0);
}

async function waitForQuestion(page: Page, q: number, timeout: number) {
  await expect(page.locator(".quiz-topline .kicker")).toHaveText(`第 ${q} 問 / ${TOTAL} 問`, { timeout });
  await expect(page.locator(".btn-choice")).toHaveCount(4);
}

async function shownChoices(page: Page): Promise<string[]> {
  return page.locator(".btn-choice span:nth-child(2)").allTextContents();
}

async function shownSeconds(page: Page): Promise<number> {
  return Number(await page.locator(".count-number").innerText());
}

interface QuestionRun {
  q: number;
  /** 判定を公開してよいサーバー時刻（締切 + 通信猶予） */
  deadlineAt: number;
  latencies: number[];
  /** 通信を遅くした人の、押してから応答が届くまでの時間（遅れが本当に掛かっているかの確認） */
  slowLatencies: number[];
  fastTwinAnswered: Promise<void>;
  markFastTwinAnswered: () => void;
}

/** 画面で選択肢を押し、回答 API の応答で締切前に判定が返らないことを確かめる */
async function answerOnScreen(p: Participant, run: QuestionRun, mark: Exclude<Mark, "T">) {
  const page = p.page;
  const startedAt = Date.now();
  // 押せなかったときに応答待ちだけが取り残されないよう、押す操作と応答を一緒に待つ
  const [answered] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/answer") && r.request().method() === "POST"),
    page.locator(".btn-choice").filter({ has: page.getByText(choiceText(run.q, mark === "C"), { exact: true }) }).click(),
  ]);
  const latency = Date.now() - startedAt;
  run.latencies.push(latency);
  if (hasRole(p.plan, "slow-network")) run.slowLatencies.push(latency);
  expect(answered.status(), `${p.name} の第 ${run.q} 問の回答`).toBe(200);
  const body = (await answered.json()) as { result: unknown; state: StateView };
  expect(body.result, `${p.name} に締切前の判定が返った`).toBeNull();
  expect(body.state.phase).toBe("answer-wait");
  expect(body.state.lastResult).toBeNull();
  await expect(page.getByRole("heading", { name: `第 ${run.q} 問の締切を待っています` })).toBeVisible();
  await expect(page.locator(".advance-meter")).toHaveCount(0);
}

/** 役割 C: 出題中に Cookie を消し、別の端末から開き直したのと同じ状態で名前を入れて戻る */
async function rejoinThenAnswer(p: Participant, run: QuestionRun, mark: Mark) {
  const page = p.page;
  const choices = await shownChoices(page);
  const secondsBefore = await shownSeconds(page);
  await p.context.clearCookies();
  await page.goto("about:blank");
  await page.goto(QR_URL);
  await page.getByRole("button", { name: "途中から戻る" }).click();
  // 打ち間違えた名前では戻れず、参加者も増えない
  await page.getByLabel(NAME_LABEL).fill("いないひと");
  await page.getByRole("button", { name: "続きから戻る" }).click();
  await expect(page.getByText("その名前の途中参加者は見つかりませんでした")).toBeVisible();
  await page.getByLabel(NAME_LABEL).fill(p.name);
  await page.getByRole("button", { name: "続きから戻る" }).click();
  await waitForQuestion(page, run.q, 10_000);
  // 同じ参加者に戻るので、選択肢の並びも締切も変わらない
  expect(await shownChoices(page)).toEqual(choices);
  expect(await shownSeconds(page)).toBeLessThanOrEqual(secondsBefore);
  if (mark !== "T") await answerOnScreen(p, run, mark);
}

/** 出題中に再読み込みしても、同じ並び・同じ締切のまま答えられる */
async function reloadThenAnswer(p: Participant, run: QuestionRun, mark: Mark) {
  const page = p.page;
  const choices = await shownChoices(page);
  const secondsBefore = await shownSeconds(page);
  await page.reload();
  await waitForQuestion(page, run.q, 10_000);
  expect(await shownChoices(page)).toEqual(choices);
  expect(await shownSeconds(page)).toBeLessThanOrEqual(secondsBefore);
  if (mark !== "T") await answerOnScreen(p, run, mark);
}

/** 通信断の間に押すと送れないが、押し直さなくても、復帰後に同じ答えが自動で送り直されて 1 回だけ記録される */
async function answerAfterOfflineFailure(p: Participant, run: QuestionRun, mark: Exclude<Mark, "T">) {
  const page = p.page;
  const isAnswerPost = (r: Request) => r.url().endsWith("/api/answer") && r.method() === "POST";
  await p.context.setOffline(true);
  const startedAt = Date.now();
  // 回線を戻す合図は、回答そのものの送信の失敗にする。定期取得の失敗で出る警告は、押す前に始まった取得が詰まると出ないことがある
  const firstFailure = page.waitForEvent("requestfailed", isAnswerPost);
  // 通信断の間の送信は応答を返さずに失敗するので、ここで捕まえるのは復帰後に送り直した回答の応答
  const resent = page.waitForResponse((r) => isAnswerPost(r.request()));
  const pressWhileOffline = async () => {
    await page.locator(".btn-choice").filter({ has: page.getByText(choiceText(run.q, mark === "C"), { exact: true }) }).click();
    await firstFailure;
    // 送り直しの途中なので、失敗の案内はまだ出ない
    await expect(page.getByText("回答を送信できませんでした")).toHaveCount(0);
    await p.context.setOffline(false);
  };
  // 押す操作が失敗しても待ち受けが取り残されないよう、すべてを一緒に待つ（answerOnScreen と同じ）
  const [, answered] = await Promise.all([firstFailure, resent, pressWhileOffline()]);
  // 通信断の間も含め、押してから送り直しの応答が届くまでを、ほかの回答と同じ集計に入れる
  run.latencies.push(Date.now() - startedAt);
  expect(answered.status(), `${p.name} の第 ${run.q} 問の送り直し`).toBe(200);
  const body = (await answered.json()) as { result: unknown; state: StateView };
  expect(body.result, `${p.name} に締切前の判定が返った`).toBeNull();
  expect(body.state.phase).toBe("answer-wait");
  await expect(page.getByRole("heading", { name: `第 ${run.q} 問の締切を待っています` })).toBeVisible();
  await expect(page.locator(".advance-meter")).toHaveCount(0);
  await expect(page.getByText(OFFLINE_WARNING, { exact: false })).toHaveCount(0, { timeout: 10_000 });
}

async function actOnQuestion(p: Participant, run: QuestionRun) {
  const mark = p.plan.answers[run.q - 1];
  if (run.q === 3 && hasRole(p.plan, "rejoin-q3")) return rejoinThenAnswer(p, run, mark);
  if (run.q === 6 && hasRole(p.plan, "reload-q6")) return reloadThenAnswer(p, run, mark);
  if (run.q === 4 && hasRole(p.plan, "offline-q4")) {
    // 役割 C: 出題中に通信が切れる。警告が出たまま締切をまたぐ（答えられないので時間切れ）
    expect(mark).toBe("T");
    await p.context.setOffline(true);
    await expect(p.page.getByText(OFFLINE_WARNING, { exact: false })).toBeVisible({ timeout: 10_000 });
    return;
  }
  if (run.q === 8 && hasRole(p.plan, "offline-answer-q8") && mark !== "T") return answerAfterOfflineFailure(p, run, mark);
  if (run.q === 7 && hasRole(p.plan, "freeze-q7")) {
    // スマホをロックしたまま締切をまたぐ（答えられないので時間切れ）
    expect(mark).toBe("T");
    await setFrozen(p, true);
    return;
  }
  if (hasRole(p.plan, "slow-twin")) {
    // 同じ答え方の相手より毎問遅く答える。同点は回答時間の合計の短い方が上位
    await run.fastTwinAnswered;
    await p.page.waitForTimeout(800);
  }
  if (mark !== "T") await answerOnScreen(p, run, mark);
  if (hasRole(p.plan, "fast-twin")) run.markFastTwinAnswered();
}

/** 判定の画面。通信断の人は締切後に復帰させ、判定へ追いつくことを確かめる */
async function expectFeedback(p: Participant, run: QuestionRun) {
  const page = p.page;
  const mark = p.plan.answers[run.q - 1];
  const timeout = run.deadlineAt - Date.now() + TIMING.feedbackMs;
  if (run.q === 4 && hasRole(p.plan, "offline-q4")) {
    await expect.poll(async () => (await stateOf(p)).phase, { timeout, intervals: [250] }).toBe("feedback");
    await p.context.setOffline(false);
    await expect(page.getByText(OFFLINE_WARNING, { exact: false })).toHaveCount(0, { timeout: 10_000 });
  }
  if (run.q === 7 && hasRole(p.plan, "freeze-q7")) {
    // 判定の間にロックを解く。止まっていた画面が、今の段（判定）へ追いつく
    await expect.poll(async () => (await stateOf(p)).phase, { timeout, intervals: [250] }).toBe("feedback");
    await setFrozen(p, false);
  }
  await expect(page.locator(".kicker", { hasText: `第 ${run.q} 問の判定` }), `${p.name} の第 ${run.q} 問の判定`).toBeVisible({ timeout });
  await expect(page.locator(".stamp"), `${p.name} の第 ${run.q} 問の判定`).toHaveText(stampText(mark));
  await expect(page.locator(".answer-text")).toHaveText(correctText(run.q));
  await expect(page.locator(".advance-meter")).toHaveCount(0);
  if (mark === "T") {
    await expect(page.getByText(/^あなたの答え:/)).toHaveCount(0);
  } else {
    await expect(page.getByText(`あなたの答え: ${choiceText(run.q, mark === "C")}`)).toBeVisible();
  }
}

interface RankRow {
  rank: number;
  name: string;
  score: number;
  me: boolean;
}

interface RankingRead {
  top: RankRow[];
  mine: { rank: number; total: number; score: number } | null;
}

async function readRanking(page: Page, expectedRows: number): Promise<RankingRead> {
  await expect(page.locator(".ranking-list li")).toHaveCount(expectedRows);
  const top = await page.locator(".ranking-list li").evaluateAll((items) =>
    items.map((li) => ({
      rank: Number((li.querySelector(".rank")?.textContent ?? "").replace("位", "")),
      name: li.querySelector(".rank-name")?.textContent ?? "",
      score: Number((li.querySelector(".rank-score")?.textContent ?? "").replace("点", "")),
      me: li.classList.contains("me"),
    })),
  );
  const myRank = page.locator(".my-rank");
  if ((await myRank.count()) === 0) return { top, mine: null };
  const match = /あなたは (\d+) 位 \/ (\d+) 人（(\d+)点(?:・[\d.]+秒)?）/.exec(await myRank.innerText());
  expect(match, "自分の順位の表示").not.toBeNull();
  return { top, mine: { rank: Number(match?.[1]), total: Number(match?.[2]), score: Number(match?.[3]) } };
}

/** 全員の順位表示を、回答計画から独立に求めた得点と突き合わせる */
function checkRankings(participants: Participant[], reads: RankingRead[], k: number, final = false) {
  const byName = new Map(participants.map((p) => [p.name, p]));
  const shared = reads[0].top.map(({ rank, name, score }) => ({ rank, name, score }));
  reads.forEach((read, i) => {
    expect(read.top.map(({ rank, name, score }) => ({ rank, name, score })), `${participants[i].name} の上位表示が他の人と違う`).toEqual(shared);
  });
  if (final) {
    expect(shared, "最終順位は全員ぶん出る").toHaveLength(participants.length);
  }
  expect(shared.map((row) => row.score), final ? "最終順位の得点" : `${k} 問目までの上位 5 人の得点`).toEqual(topScores(k, final ? participants.length : 5));
  shared.forEach((row, i) => {
    const owner = byName.get(row.name);
    expect(owner, `上位表示に知らない名前 ${row.name}`).toBeDefined();
    expect(row.score, `${row.name} の上位表示の得点`).toBe(scoreAt((owner as Participant).plan, k));
    expect(row.rank === i + 1 || (i > 0 && row.rank === shared[i - 1].rank && row.score === shared[i - 1].score), `${row.name} の順位 ${row.rank}`).toBe(true);
  });
  const rankOf = new Map<string, number>();
  participants.forEach((p, i) => {
    const read = reads[i];
    const meRows = read.top.filter((row) => row.me);
    const expected = scoreAt(p.plan, k);
    const bounds = rankBounds(p.plan, k);
    if (meRows.length === 1) {
      expect(meRows[0].name).toBe(p.name);
      expect(meRows[0].score, `${p.name} の得点`).toBe(expected);
      expect(read.mine).toBeNull();
      rankOf.set(p.plan.key, meRows[0].rank);
    } else {
      expect(meRows, `${p.name} の上位表示に自分の印が複数ある`).toHaveLength(0);
      expect(read.mine, `${p.name} に自分の順位が出ていない`).not.toBeNull();
      expect(read.mine?.total, `${p.name} の順位の母数`).toBe(participants.length);
      expect(read.mine?.score, `${p.name} の得点`).toBe(expected);
      rankOf.set(p.plan.key, read.mine?.rank as number);
    }
    const rank = rankOf.get(p.plan.key) as number;
    expect(rank, `${p.name} の順位 ${rank}（得点 ${expected} 点なら ${bounds.min}〜${bounds.max} 位）`).toBeGreaterThanOrEqual(bounds.min);
    expect(rank, `${p.name} の順位 ${rank}（得点 ${expected} 点なら ${bounds.min}〜${bounds.max} 位）`).toBeLessThanOrEqual(bounds.max);
  });
  // 同点の並びは回答時間の合計で決まる。毎問遅く答えた方が下、1 問も押さない人（全問を制限時間いっぱいと数える）が最下位
  const fast = PLAN.find((p) => hasRole(p, "fast-twin")) as ParticipantPlan;
  const slow = PLAN.find((p) => hasRole(p, "slow-twin")) as ParticipantPlan;
  const silent = PLAN.find((p) => p.answers.every((m) => m === "T")) as ParticipantPlan;
  expect(rankOf.get(fast.key) as number, "同点のとき、早く答えた方が上位").toBeLessThan(rankOf.get(slow.key) as number);
  expect(rankOf.get(silent.key), "全問時間切れの人は最下位").toBe(participants.length);
}

/** 1 問も押さなかった人の行を含めて、全員の画面の判定一覧を読む */
async function readOutcomes(page: Page): Promise<string[]> {
  const list = page.getByRole("list", { name: "全問の結果" });
  await expect(list.locator("li")).toHaveCount(TOTAL);
  return list.locator(".outcome-label").allTextContents();
}

async function readAdminScreen(admin: Page) {
  const counts = await admin.locator(".admin-counts div").evaluateAll((divs) =>
    Object.fromEntries(divs.map((d) => [d.querySelector("span")?.textContent ?? "", Number(d.querySelector("strong")?.textContent ?? "NaN")])),
  );
  const perQuestion = await admin.locator("ol.admin-list li strong").allTextContents();
  const positions = await admin.locator("ul.admin-list li").allTextContents();
  return { counts, perQuestion, positions };
}

test.use({ baseURL: ORIGIN });

test.beforeEach(async ({ request }) => {
  const { generation } = await adminStats(request);
  const response = await request.post(`${ORIGIN}/api/admin/reset`, {
    headers: { Origin: ORIGIN, Authorization: `Bearer ${ADMIN_API_TOKEN}` },
    data: { confirm: "RESET", generation },
  });
  expect(response.ok()).toBeTruthy();
});

test("20 人が同時に参加し、受付から最終結果まで通る", async ({ browser, launchOptions, request }) => {
  test.setTimeout(REAL ? 25 * 60_000 : 15 * 60_000);
  const { newContext, closeBrowsers } = contextFactory(browser, launchOptions);
  const contexts: BrowserContext[] = [];
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  const latencies: number[] = [];
  const slowLatencies: number[] = [];
  const spreads: number[] = [];
  const watch = (page: Page, label: string) => {
    page.on("pageerror", (err) => pageErrors.push(`${label}: ${err.message}`));
    page.on("response", (r) => {
      if (r.status() >= 500) serverErrors.push(`${label}: ${r.status()} ${r.url()}`);
    });
  };

  try {
    const adminContext = limitWaits(await newContext({ baseURL: ORIGIN }));
    contexts.push(adminContext);
    const admin = await adminContext.newPage();
    watch(admin, "管理画面");
    // 1 台でも作れなかったときも、作成中の残りを待ってから失敗させる（作りかけのブラウザーを後片づけから漏らさない）
    const created = await Promise.allSettled(
      PLAN.map(async (plan) => {
        const context = await newPhoneContext(newContext, contexts);
        const page = await context.newPage();
        watch(page, plan.key);
        const participant: Participant = { plan, name: plan.name, context, page };
        if (hasRole(plan, "slow-network")) await slowNetwork(participant);
        return participant;
      }),
    );
    const participants: Participant[] = created.map((result) => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });

    // 開始の直前に参加し、練習の問題を開いたまま開始を迎える人
    const lastMinute = participants.find((p) => p.plan.practice === "stay-question");
    if (!lastMinute) throw new Error("開始の直前に参加する人が計画にいません");

    await test.step("受付と練習: 管理画面で受付を開き、20 人が同時に参加して各自のペースで練習する（重複名を含む）", async () => {
      await admin.goto("/admin");
      await admin.getByLabel("管理トークン").fill(ADMIN_LOGIN);
      await admin.getByRole("button", { name: "開く" }).click();
      await expect(admin.locator(".admin-status")).toContainText("受付前");
      if (!REAL) {
        // PIN 運用では、管理画面を開き直しても PIN を打たずに管理セッションで続けられる
        // （長い管理トークンの運用はセッションを発行しないので、開き直すとトークンの再入力が要る）
        await admin.reload();
        await expect(admin.locator(".admin-status")).toContainText("受付前");
        await expect(admin.getByLabel("管理トークン")).toHaveCount(0);
      }
      await admin.getByRole("button", { name: "受付を開始" }).click();
      await expect(admin.locator(".admin-status")).toContainText("受付中");
      // 重複名の確認の相手（あおい・Ken）を先に入れておく。照合キーはサーバーと同じ正規化で求める
      const keyOf = (name: string) => {
        const parsed = parseNickname(name);
        if (!parsed.ok) throw new Error(`使えない名前 ${name}`);
        return parsed.nameKey;
      };
      const takenKeys = new Set(PLAN.flatMap((plan) => (plan.takenNameFirst ? [keyOf(plan.takenNameFirst)] : [])));
      const firsts = participants.filter((p) => takenKeys.has(keyOf(p.plan.name)));
      expect(firsts.map((p) => p.plan.key).sort()).toEqual(["p01", "p05"]);
      // 練習の制限時間は参加した時点から数えるので（短縮サーバーでは 12 秒）、各自が参加の直後に練習へ進む
      await Promise.all(firsts.map(async (p) => {
        await join(p);
        await practice(p);
      }));
      const racers = participants.filter((p) => hasRole(p.plan, "name-race"));
      const others = participants.filter((p) => !firsts.includes(p) && !racers.includes(p) && p !== lastMinute);
      await Promise.all([
        joinRaceThenPractice(racers),
        ...others.map(async (p) => {
          await join(p);
          await practice(p);
        }),
      ]);
      expect(new Set(participants.map((p) => p.name)).size).toBe(participants.length);
      await expect.poll(async () => (await adminStats(request)).participants).toBe(participants.length - 1);
      await expect(admin.locator(".admin-counts")).toContainText(`参加者${participants.length - 1}`);
    });

    await test.step("練習の集計: 2 人は練習の途中のまま開始を待ち、練習は本番の集計に入らない", async () => {
      const stats = await adminStats(request);
      expect(stats.byStep.practice).toBe(2);
      expect(stats.byStep["waiting-start"]).toBe(17);
      // 練習は本番の集計に入らない
      expect(stats.questions.every((q) => q.answered === 0 && q.correct === 0)).toBe(true);
      await expect(admin.locator("ul.admin-list")).toContainText("練習2 人");
      await expect(admin.locator("ul.admin-list")).toContainText("開始待ち17 人");
    });

    await test.step("同期開始: 開始の直前に 1 人が参加し、練習の問題を開いたまま受付が閉じ、全員が第 1 問へ入る", async () => {
      // 練習の制限時間（短縮サーバーでは 12 秒）のうちに開始するよう、参加してすぐに開始を押す
      await join(lastMinute);
      await practice(lastMinute);
      const justJoined = await stateOf(lastMinute);
      expect(justJoined.phase).toBe("practice");
      expect(justJoined.lastResult).toBeNull();
      expect(justJoined.question?.remainingMs ?? 0).toBeGreaterThan(0);
      const beforeStart = await adminStats(request);
      expect(beforeStart.participants).toBe(participants.length);
      expect(beforeStart.byStep.practice).toBe(3);
      await confirmButton(admin, "同期クイズを開始");
      await expect(admin.locator(".admin-status")).toContainText("受付終了");
      const late = await newPhoneContext(newContext, contexts);
      const latePage = await late.newPage();
      await latePage.goto(QR_URL);
      await expect(latePage.getByText("受付は終了しました")).toBeVisible();
      await expect(latePage.getByLabel(NAME_LABEL)).toBeDisabled();
      const lateJoin = await late.request.post(`${ORIGIN}/api/join`, { headers: { Origin: ORIGIN }, data: { nickname: "おそい", code: JOIN_CODE } });
      expect(lateJoin.status()).toBe(409);
      expect(await lateJoin.json()).toEqual({ error: "not-open" });
      await late.close();
      contexts.splice(contexts.indexOf(late), 1);
    });

    for (let q = 1; q <= TOTAL; q++) {
      await test.step(`第 ${q} 問: 全員に同時に出て、ほぼ同時に答え、締切後に全員へ判定が出る`, async () => {
        const firstWait = q === 1 ? TIMING.startDelayMs + 15_000 : TIMING.rankingMs + TIMING.feedbackMs + 15_000;
        await Promise.all(participants.map((p) => waitForQuestion(p.page, q, firstWait)));
        const shownAt = await Promise.all(participants.map(async (p) => (await timelineOf(p.page)).question[String(q)]));
        const spread = Math.max(...shownAt) - Math.min(...shownAt);
        spreads.push(spread);
        expect(spread, `第 ${q} 問が全員の画面に出そろうまでの幅`).toBeLessThanOrEqual(DISPLAY_SPREAD_MAX_MS);
        await Promise.all(participants.slice(1).map(async (p) => expect(p.page.locator(".question-text")).toHaveText(await participants[0].page.locator(".question-text").innerText())));

        const probe = participants[0];
        const stateResponse = await probe.context.request.get(`${ORIGIN}/api/state`);
        const serverNow = Number(stateResponse.headers()["x-server-now"]);
        const state = (await stateResponse.json()) as StateView;
        expect(state.questionNumber).toBe(q);
        expect(typeof state.nextChangeMs).toBe("number");
        if (q === 1) {
          // 待ち時間の差し替えが効いているか（効いていなければ本番の 20 秒で走ってしまう）
          expect(state.question?.remainingMs ?? Number.NaN).toBeLessThanOrEqual(TIMING.timeLimitMs);
          expect(state.nextChangeMs as number).toBeLessThanOrEqual(TIMING.timeLimitMs + TIMING.graceMs);
          expect(state.nextChangeMs as number).toBeGreaterThan(TIMING.timeLimitMs + TIMING.graceMs - 5_000);
        }
        let markFastTwinAnswered = () => {};
        const fastTwinAnswered = new Promise<void>((resolve) => {
          markFastTwinAnswered = resolve;
        });
        const run: QuestionRun = { q, deadlineAt: serverNow + (state.nextChangeMs as number), latencies, slowLatencies, fastTwinAnswered, markFastTwinAnswered };

        await Promise.all(participants.map((p) => actOnQuestion(p, run)));

        // 締切前: 誰の画面にも判定は出ず、API も正解を返さない
        expect(Date.now(), `第 ${q} 問の回答が締切までに終わらなかった（テスト環境が遅すぎる）`).toBeLessThan(run.deadlineAt - 500);
        await Promise.all(participants.filter((p) => !p.frozen).map((p) => expect(p.page.locator(".stamp")).toHaveCount(0)));
        const waiting = await stateOf(probe);
        expect(waiting.phase).toBe("answer-wait");
        expect(waiting.lastResult).toBeNull();
        const early = await probe.context.request.get(`${ORIGIN}/api/ranking`);
        expect(early.status()).toBe(409);
        const during = await adminStats(request);
        expect(during.questions[q - 1].answered, "締切前の回答数（時間切れはまだ数えない）").toBe(PLAN.filter((p) => p.answers[q - 1] !== "T").length);

        // 締切後: 全員に判定が出る。どの端末でも、判定が初めて出たのは締切の後
        await Promise.all(participants.map((p) => expectFeedback(p, run)));
        const judgedAt = await Promise.all(participants.map(async (p) => (await timelineOf(p.page)).judged[String(q)]));
        judgedAt.forEach((at, i) => expect(at, `${participants[i].name} の第 ${q} 問の判定が締切前に出た`).toBeGreaterThanOrEqual(run.deadlineAt - 50));

        const after = await adminStats(request);
        expect(after.questions[q - 1], `管理集計の第 ${q} 問`).toEqual({ qid: `q${q}`, answered: participants.length, correct: expectedCorrect(q) });
        const occupied = Object.entries(after.byStep).filter(([, n]) => n > 0);
        expect(occupied, "全員が同じ段にいる").toHaveLength(1);
        expect(occupied[0][1]).toBe(participants.length);

        if ((CHECKPOINTS as readonly number[]).includes(q)) {
          await Promise.all(participants.map((p) => expect(p.page.getByRole("heading", { name: `${q} 問目までの順位` })).toBeVisible({ timeout: TIMING.feedbackMs + 10_000 })));
          const reads = await Promise.all(participants.map((p) => readRanking(p.page, 5)));
          checkRankings(participants, reads, q);
          // 管理画面は 2 秒ごとに取り直すので、追いつくまで待つ
          await expect.poll(async () => (await readAdminScreen(admin)).positions, { timeout: 5_000 }).toContain(`${q} 問目の順位${participants.length} 人`);
          await expect
            .poll(async () => (await readAdminScreen(admin)).perQuestion.slice(0, q), { timeout: 5_000 })
            .toEqual(Array.from({ length: q }, (_, i) => `${expectedCorrect(i + 1)} / ${participants.length}`));
        }
      });
    }

    await test.step("完走: 全員が得点と全問の結果を見て、順位は発表まで出ない", async () => {
      const outcomesByPage = await Promise.all(
        participants.map(async (p) => {
          await expect(p.page.getByRole("heading", { name: "お疲れさまでした" })).toBeVisible({ timeout: TIMING.feedbackMs + 10_000 });
          await expect(p.page.locator(".score-card strong"), `${p.name} の得点`).toHaveText(`${scoreAt(p.plan, TOTAL)}点`);
          await expect(p.page.locator(".ranking-list li")).toHaveCount(0);
          return readOutcomes(p.page);
        }),
      );
      outcomesByPage.forEach((outcomes, i) => expect(outcomes, `${participants[i].name} の全問の結果`).toEqual(participants[i].plan.answers.map(stampText)));
      const stats = await adminStats(request);
      expect(stats.finished).toBe(participants.length);
      expect(stats.byStep.done).toBe(participants.length);
      const ranking = await participants[0].context.request.get(`${ORIGIN}/api/ranking`);
      expect(ranking.status(), "完走から発表までは順位を返さない").toBe(409);
    });

    await test.step("結果発表: 全員の画面が最終順位へ切り替わり、管理画面の集計と一致する", async () => {
      await confirmButton(admin, "結果を発表");
      await expect(admin.locator(".admin-status")).toContainText("結果発表済み");
      await Promise.all(participants.map((p) => expect(p.page.getByRole("heading", { name: "結果発表" })).toBeVisible({ timeout: 15_000 })));
      const reads = await Promise.all(participants.map((p) => readRanking(p.page, participants.length)));
      checkRankings(participants, reads, TOTAL, true);
      await Promise.all(participants.map((p) => expect(p.page.locator(".score-card.final strong"), `${p.name} の最終得点`).toHaveText(`${scoreAt(p.plan, TOTAL)}点`)));
      const outcomesByPage = await Promise.all(participants.map((p) => readOutcomes(p.page)));
      outcomesByPage.forEach((outcomes, i) => expect(outcomes).toEqual(participants[i].plan.answers.map(stampText)));

      const firstPage = participants[0].page;
      await expect(firstPage.getByRole("button", { name: "結果を画像で保存" })).toBeVisible();
      await expect(firstPage.getByRole("button", { name: "X に投稿する" })).toBeVisible();
      await firstPage.getByRole("button", { name: "問題を復習する" }).click();
      await expect(firstPage.getByRole("heading", { name: "問題の振り返り" })).toBeVisible();
      await expect(firstPage.getByRole("heading", { name: "問題を振り返って話そう" })).toBeVisible();
      await expect(firstPage.locator(".review-list > li")).toHaveCount(1);
      await firstPage.getByRole("button", { name: "次の問題" }).click();
      await expect(firstPage.locator(".review-q")).toHaveText("第 2 問");
      await firstPage.getByRole("button", { name: "最終結果に戻る" }).first().click();
      await expect(firstPage.getByRole("heading", { name: "結果発表" })).toBeVisible();
      await expect(firstPage.getByRole("button", { name: "結果を画像で保存" })).toBeVisible();
      const downloadPromise = firstPage.waitForEvent("download", { timeout: 20_000 });
      await firstPage.getByRole("button", { name: "結果を画像で保存" }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe("nisa-binbo-quiz-result.png");
      await expect(firstPage.locator(".share-status")).toContainText("画像を書き出しました");

      // 管理画面の集計と、参加者の画面に出た結果を突き合わせる
      await expect.poll(async () => (await readAdminScreen(admin)).counts["完走"], { timeout: 10_000 }).toBe(participants.length);
      const screen = await readAdminScreen(admin);
      expect(screen.counts["参加者"]).toBe(participants.length);
      const correctOnPhones = Array.from({ length: TOTAL }, (_, i) => outcomesByPage.filter((outcomes) => outcomes[i] === "正解").length);
      expect(screen.perQuestion).toEqual(correctOnPhones.map((n) => `${n} / ${participants.length}`));
      expect(correctOnPhones).toEqual(Array.from({ length: TOTAL }, (_, i) => expectedCorrect(i + 1)));
      const stats = await adminStats(request);
      expect(stats.eventStatus).toBe("revealed");
      expect(stats.byStep.result).toBe(participants.length);
      const scoreSum = participants.reduce((sum, p) => sum + scoreAt(p.plan, TOTAL), 0);
      expect(stats.questions.reduce((sum, q) => sum + q.correct, 0) * 10).toBe(scoreSum);

      // 完走した人の名前では入り直せない
      const returning = await newPhoneContext(newContext, contexts);
      const returningPage = await returning.newPage();
      await returningPage.goto(QR_URL);
      await returningPage.getByRole("button", { name: "途中から戻る" }).click();
      await returningPage.getByLabel(NAME_LABEL).fill(participants[0].name);
      await returningPage.getByRole("button", { name: "続きから戻る" }).click();
      await expect(returningPage.getByText("この名前では戻れません")).toBeVisible();
    });

    expect(pageErrors, "画面の未処理の例外").toEqual([]);
    expect(serverErrors, "サーバーの 5xx 応答").toEqual([]);
    expect(Math.max(...latencies), "押してから回答 API の応答が届くまでの最大").toBeLessThanOrEqual(ANSWER_LATENCY_MAX_MS);
    expect(slowLatencies.length, "通信を遅くした人の回答").toBeGreaterThan(0);
    expect(Math.min(...slowLatencies), "通信の遅れが掛かっている").toBeGreaterThanOrEqual(SLOW_NETWORK_LATENCY_MS);
  } finally {
    const sorted = [...latencies].sort((a, b) => a - b);
    const pick = (ratio: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
    if (sorted.length > 0) {
      const slow = slowLatencies.length > 0 ? `。通信を遅くした人の回答: ${Math.min(...slowLatencies)}〜${Math.max(...slowLatencies)}ms` : "";
      const summary = `回答 ${sorted.length} 件（押してから応答が届くまで）: 中央値 ${pick(0.5)}ms / 95% ${pick(0.95)}ms / 最大 ${sorted[sorted.length - 1]}ms。出そろいの幅（各問）: ${spreads.join(", ")}ms${slow}`;
      test.info().annotations.push({ type: "load", description: summary });
      console.log(summary);
    }
    // 閉じるのに失敗しても、起動したブラウザーは必ず閉じ、テストの本来の失敗を上書きしない
    await Promise.allSettled(contexts.map((context) => context.close()));
    await closeBrowsers();
  }
});
