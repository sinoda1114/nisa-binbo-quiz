/** 1 問ぶんの回答記録。時間切れは choiceIndex: null、elapsedMs は制限時間（TIME_LIMIT_MS）。 */
export interface Answer {
  qid: string;
  /** 元の（シャッフル前の）選択肢の番号 */
  choiceIndex: number | null;
  correct: boolean;
  elapsedMs: number;
  timedOut: boolean;
}

export interface RankedEntry {
  pid: string;
  nickname: string;
  rank: number;
  score: number;
  totalTimeMs: number;
}

/** 参加者に返す順位の 1 行。他の参加者の pid は含めない。 */
export interface PublicRankEntry {
  rank: number;
  nickname: string;
  score: number;
  totalTimeMs: number;
  isMe: boolean;
}

export interface RankingSummary {
  top: PublicRankEntry[];
  me: PublicRankEntry | null;
  total: number;
}

export type EventStatus = "waiting" | "open" | "closed" | "revealed";

export type Phase =
  | "lobby"
  | "waiting-start"
  | "practice"
  | "answer-wait"
  | "question"
  | "feedback"
  | "ranking"
  | "waiting-reveal"
  | "result"
  | "closed";

/** 問題とともに出す図の識別子 */
export type QuestionFigureId = "wealth-pyramid";

/** 出題中の問題。正解は含めない。choices は参加者ごとに並べ替えた順 */
export interface QuestionView {
  qid: string;
  text: string;
  choices: string[];
  /** 締切（猶予を含まない）までの残り時間。端末の時計に頼らないよう、残り時間で渡す */
  remainingMs: number;
  /** 問題とともに出す図。持たない問題では欠ける */
  figure?: QuestionFigureId;
}

/** 判定画面で解説に添える図。出題には載せない（答えが漏れないようにするため） */
export type ExplanationFigureId = "nisa-quota" | "nisa-period" | "tsumitate-sim" | "buffett-bet" | "rule-of-72" | "tax-breakdown";

/** 判定画面の図にサーバーから渡す数値データ。正解に触れるのでクライアントのバンドルには置かず、
 *  判定の応答でだけ返す。図の見た目（配置・色）はクライアント、数値はサーバーという分担 */
export type ExplanationFigureData =
  | { id: "nisa-quota"; tsumitateManen: number; growthManen: number; totalManen: number; limitManen: number }
  | { id: "nisa-period"; rows: { label: string; years: number | null }[] }
  | { id: "tsumitate-sim"; valuesManen: number[]; neutralValuesManen: number[]; monthlyManen: number; dipIndex: number }
  | { id: "buffett-bet"; indexReturnPct: number; indexAnnualPct: number; hedgeReturnPct: number; hedgeAnnualPct: number; hedgeFeePct: number }
  | { id: "rule-of-72"; formula: string; rows: { ratePct: number; years: number }[] }
  | { id: "tax-breakdown"; incomePct: number; reconstructionPct: number; localPct: number; totalPct: number };

export type VisualExplanation = { style: "add" | "flow" | "ratio" | "compare"; items: { label: string; value: string }[]; note: string; ratioPct?: number };

/** 直前に答えた問題の判定 */
export interface ResultView {
  qid: string;
  isPractice: boolean;
  correct: boolean;
  timedOut: boolean;
  /** 選んだ答えの文面。時間切れは null */
  chosenText: string | null;
  correctText: string;
  explanation: string;
  briefExplanation?: { lead: string; detail: string; text?: string };
  visualExplanation?: VisualExplanation;
  /** 問題に付く図。判定では割合まで表示に足せる */
  figure?: QuestionFigureId;
  /** figure="wealth-pyramid" のとき、各層の世帯割合（%）が上（超富裕層）から順に入る。
   *  正解に触れるのでクライアントのバンドルには置かず、判定の応答でだけ返す */
  figureShares?: number[];
  /** 解説に添える図。出題には載せない */
  explanationFigure?: ExplanationFigureId;
  /** explanationFigure の数値データ。正解に触れるのでクライアントのバンドルには置かず、判定の応答でだけ返す */
  explanationFigureData?: ExplanationFigureData;
}

export interface RankingView {
  /** 途中ランキングなら問題番号（5 か 9）。完走後・結果発表後は null */
  checkpoint: number | null;
  /** 結果発表後の最終順位なら true */
  final: boolean;
  summary: RankingSummary;
}

/** 1 問ぶんの結果。未回答（結果発表の時点でまだ答えていない。配信済みも含む）と時間切れを区別する */
export type QuestionOutcome = "correct" | "wrong" | "timeout" | "unanswered";

export interface FinishSummary {
  score: number;
  totalTimeMs: number;
  /** 本番の全問ぶん、問題の順に並ぶ。問題と答えは結果を保存できるように添える。
   *  デプロイ切替中の旧サーバーは詳細を返さないので、画面は欠けていても動く */
  answers: { qid: string; outcome: QuestionOutcome; questionText?: string; chosenText?: string | null; correctText?: string; explanation?: string; figure?: QuestionFigureId; figureShares?: number[]; explanationFigureData?: ExplanationFigureData; visualExplanation?: VisualExplanation }[];
}

export interface StateView {
  phase: Phase;
  eventStatus: EventStatus;
  nickname: string | null;
  /** 現在の段の番号。POST /api/next に渡す（二重送信で 2 段進まないように） */
  step: number;
  /** 本番の何問目か（1〜10）。練習・その他は null */
  questionNumber: number | null;
  totalQuestions: number;
  question: QuestionView | null;
  /** 締切待ちにサーバーが受け付けた本人の答え。旧サーバーでは欠ける */
  submittedChoiceText?: string | null;
  /** 同期クイズで次に画面が変わるまでの時間。開始や結果発表など管理者の操作を待つときは null。
   *  デプロイ切替中の旧サーバーは項目自体を返さず undefined になる（手動で進めるボタンの出し分けに使う） */
  nextChangeMs?: number | null;
  /** 同期開始の予告時間。デプロイ切替中の旧サーバーは返さず undefined になる */
  startDelayMs?: number;
  lastResult: ResultView | null;
  ranking: RankingView | null;
  summary: FinishSummary | null;
}

/** POST /api/answer の応答。result は送った問題の判定（再送でも同じ）、state は今の進行状態 */
export interface AnswerResponse {
  result: ResultView | null;
  state: StateView;
}

export interface AdminStats {
  eventStatus: EventStatus;
  participants: number;
  finished: number;
  /** 段ごとの在席人数。キーは "practice" / "waiting-start" / "q1"〜"q10" / "r5" / "r9" / "done" / "result" */
  byStep: Record<string, number>;
  /** 本番の問題ごとの回答数と正答数（ニックネームを含まない。イベント後、全消去の前に控える。仕様書 §7） */
  questions: { qid: string; answered: number; correct: number }[];
  /** イベントの世代。リセットのたびに進む。確認画面を開いた時点の値を送り、開いたままの画面からの消去を弾く */
  generation: number;
  /** 同期クイズが開始済みか。結果発表は開始後だけにする。デプロイ切替中の古い応答では欠けることがある */
  syncStarted?: boolean;
  /** 同じ値になっているシークレットの名前の組。重複がなければ付けない */
  duplicateSecrets?: string[][];
}

/** 管理画面の問題の振り返りに返す 1 問ぶん。正解を含むので、認証済みの管理 API でだけ返す */
export interface AdminReviewQuestion {
  qid: string;
  text: string;
  /** 元の並びの選択肢（参加者ごとのシャッフルはしない） */
  choices: string[];
  correctIndex: number;
  explanation: string;
  figure?: QuestionFigureId;
  figureShares?: number[];
  explanationFigureData?: ExplanationFigureData;
  visualExplanation?: VisualExplanation;
}

/** GET /api/admin/review の応答。本番の全問ぶん、出題の順に並ぶ */
export interface AdminReview {
  questions: AdminReviewQuestion[];
}

export type ApiErrorCode =
  | "not-open"
  | "already-joined"
  | "not-found"
  | "bad-code"
  | "full"
  | "name-taken"
  | "invalid-name"
  | "invalid-request"
  | "forbidden"
  | "internal"
  | "no-participant"
  | "not-current"
  | "not-available"
  | "invalid-transition"
  | "rate-limited"
  | "server-misconfigured"
  | "auth-expired"
  | "pin-retired"
  | "stale-generation"
  | "reset-requires-recovery";
