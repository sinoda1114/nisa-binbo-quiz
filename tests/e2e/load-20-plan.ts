// 20 人の通し試験の回答計画と、その計画から独立に求めた期待値。
// 画面やサーバーの採点結果を、ここで計算した値と突き合わせる。
import practice from "../../src/questions/practice.json" with { type: "json" };
import questions from "../../src/questions/questions.json" with { type: "json" };

/** C: 正解を押す / W: 不正解を押す / T: 押さずに時間切れ */
export type Mark = "C" | "W" | "T";

/** 練習の扱い。answer-* は練習に答えて待機画面まで進む。stay-* は同期開始の時点でその画面にとどまる。
 *  stay-question の人は開始の直前に参加し、練習の問題を開いたまま開始を迎える（練習の制限時間に掛からないように） */
export type PracticePlan = "answer-correct" | "answer-wrong" | "stay-interstitial" | "stay-feedback" | "stay-question";

/** 人の手で起きる出来事（本番リハーサルの役割 A/B/C を広げたもの） */
export type Role =
  | "rejoin-q3" // 第3問の出題中に Cookie を消し、名前で入り直して答える
  | "offline-q4" // 第4問の出題中に通信が切れ、締切をまたいで復帰する（時間切れ）
  | "reload-q6" // 第6問の出題中に再読み込みしてから答える
  | "offline-answer-q8" // 第8問で通信断の間に押す。押し直さなくても、復帰すると同じ答えが自動で送り直される
  | "fast-twin" // slow-twin と同じ答え方で、毎問先に答える
  | "slow-twin" // fast-twin が答え終えてから答える（同点は回答時間の合計で順位が付く）
  | "slow-network" // 会場の Wi-Fi が混んだときを模して、通信に毎回 400ms の遅れを足す
  | "freeze-q7" // 第7問の出題中にスマホをロックしたときを模して画面の処理を止め、判定の間に再開する（時間切れ）
  | "name-race"; // 同じ名前で同時に参加し、負けた方は別の名前で入る

export interface ParticipantPlan {
  key: string;
  /** 参加に使う名前。name-race の 2 人は同じ名前を同時に送る */
  name: string;
  /** 先に試して断られる名前（重複名の扱いの確認） */
  takenNameFirst?: string;
  /** name-race で負けた方が入り直す名前 */
  fallbackName?: string;
  practice: PracticePlan;
  answers: Mark[];
  roles: Role[];
}

const marks = (pattern: string): Mark[] => pattern.replace(/\s+/g, "").split("") as Mark[];

export const TOTAL = questions.length;
export const CHECKPOINTS = [5, 9] as const;

export const PLAN: ParticipantPlan[] = [
  { key: "p01", name: "あおい", practice: "answer-correct", answers: marks("CCCCC CCCCC"), roles: [] },
  // 役割 B: 第2問と第7問を答えずに時間切れにする
  { key: "p02", name: "ひなた", takenNameFirst: "あおい", practice: "answer-wrong", answers: marks("CTCCC CTCCC"), roles: [] },
  // 役割 C（別ブラウザで入り直し）: 第3問の出題中に Cookie を消して戻り、その問題に答える
  { key: "p03", name: "さくら", practice: "answer-correct", answers: marks("CCCWC CCWCC"), roles: ["rejoin-q3"] },
  // 役割 C（通信断）: 第4問の出題中に切れて締切をまたぐ
  { key: "p04", name: "ゆうと", practice: "answer-wrong", answers: marks("CCCTC CCCCW"), roles: ["offline-q4"] },
  { key: "p05", name: "Ken", practice: "answer-correct", answers: marks("WCCCC CCCCC"), roles: [] },
  // 全角の「ｋｅｎ」は照合キーが Ken と同じなので断られる
  { key: "p06", name: "けい", takenNameFirst: "ｋｅｎ", practice: "answer-wrong", answers: marks("CCWCC WCCCC"), roles: [] },
  { key: "p07", name: "りく", practice: "answer-correct", answers: marks("CWCWC CWCWC"), roles: ["fast-twin"] },
  { key: "p08", name: "めい", practice: "answer-correct", answers: marks("CWCWC CWCWC"), roles: ["slow-twin"] },
  { key: "p09", name: "そうた", practice: "answer-wrong", answers: marks("CCCCC WWWWW"), roles: [] },
  { key: "p10", name: "ゆい", practice: "answer-correct", answers: marks("WWWWW CCCCC"), roles: ["slow-network"] },
  { key: "p11", name: "こはる", practice: "answer-wrong", answers: marks("CWWWW WTWWW"), roles: ["freeze-q7"] },
  // 1 問も押さない人。全問が時間切れ（制限時間いっぱいずつ。本番 30 秒・短縮サーバー 12 秒）として数えられる
  { key: "p12", name: "いつき", practice: "answer-wrong", answers: marks("TTTTT TTTTT"), roles: [] },
  // 練習だけ正解し、本番は全問不正解。練習が点数に入らないことの確認
  { key: "p13", name: "あかり", practice: "answer-correct", answers: marks("WWWWW WWWWW"), roles: [] },
  { key: "p14", name: "れん", practice: "answer-wrong", answers: marks("WCWCW CWCWC"), roles: ["offline-answer-q8"] },
  { key: "p15", name: "つむぎ", practice: "answer-correct", answers: marks("CCWWC CWWCC"), roles: ["reload-q6"] },
  // 同期開始の時点で、練習を終えきっていない 3 人。たけるは開始の直前に参加する
  { key: "p16", name: "かいと", practice: "stay-interstitial", answers: marks("CWCCW CCWCW"), roles: [] },
  { key: "p17", name: "ひまり", practice: "stay-feedback", answers: marks("WCCWC WCCWC"), roles: [] },
  { key: "p18", name: "たける", practice: "stay-question", answers: marks("CCWCW CCWCW"), roles: [] },
  // 同じ名前「そら」で同時に参加する 2 人。答え方は同じなので、どちらが「そら」になっても期待値は変わらない
  { key: "p19", name: "そら", fallbackName: "ゆな", practice: "answer-correct", answers: marks("WCWCW CWCWC"), roles: ["name-race"] },
  { key: "p20", name: "そら", fallbackName: "ゆな", practice: "answer-wrong", answers: marks("WCWCW CWCWC"), roles: ["name-race"] },
];

for (const p of PLAN) {
  if (p.answers.length !== TOTAL) throw new Error(`${p.key}: 回答計画が ${TOTAL} 問ぶんではありません`);
}

export function scoreAt(plan: ParticipantPlan, k: number): number {
  return plan.answers.slice(0, k).filter((m) => m === "C").length * 10;
}

/** 本番の第 q 問（1 始まり）を正しく答える人数 */
export function expectedCorrect(q: number): number {
  return PLAN.filter((p) => p.answers[q - 1] === "C").length;
}

/** 得点だけで決まる順位の範囲。同点の中の並びは回答時間の合計で決まるので、範囲で確かめる */
export function rankBounds(plan: ParticipantPlan, k: number): { min: number; max: number } {
  const mine = scoreAt(plan, k);
  const higher = PLAN.filter((p) => scoreAt(p, k) > mine).length;
  const atLeast = PLAN.filter((p) => scoreAt(p, k) >= mine).length;
  return { min: higher + 1, max: atLeast };
}

/** 上位 5 人の得点（高い順）。名前は同点の時間差で入れ替わり得るので、得点の並びで確かめる */
export function topScores(k: number, n = 5): number[] {
  return PLAN.map((p) => scoreAt(p, k)).sort((a, b) => b - a).slice(0, n);
}

/** 画面に出る判定の文言 */
export function stampText(mark: Mark): string {
  return mark === "C" ? "正解" : mark === "W" ? "不正解" : "時間切れ";
}

/** 第 q 問（1 始まり）の選択肢の文面。正解か、正解の次の選択肢 */
export function choiceText(q: number, correct: boolean): string {
  const question = questions[q - 1];
  const index = correct ? question.answerIndex : (question.answerIndex + 1) % question.choices.length;
  return question.choices[index];
}

export function correctText(q: number): string {
  return choiceText(q, true);
}

export function practiceChoiceText(correct: boolean): string {
  const question = practice[0];
  const index = correct ? question.answerIndex : (question.answerIndex + 1) % question.choices.length;
  return question.choices[index];
}

export function hasRole(plan: ParticipantPlan, role: Role): boolean {
  return plan.roles.includes(role);
}
