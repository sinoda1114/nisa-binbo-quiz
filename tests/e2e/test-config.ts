// この値はローカル専用であり、本番環境では使わない。
export const BASE_URL = "http://127.0.0.1:4178";
/** 待ち時間を短くした E2E 専用の開発サーバー（tests/e2e/vite.fast.config.ts）。20 人の通し試験が使う */
export const FAST_BASE_URL = "http://127.0.0.1:4179";
export const ADMIN_TOKEN = "test-admin-token-0123456789abcdef";
export const JOIN_CODE = "test-join-code-0123456789abcdefgh";
export const TEST_BINDINGS = {
  COOKIE_SECRET: "test-cookie-secret-0123456789abcdef",
  SHUFFLE_SECRET: "test-shuffle-secret-0123456789abcdef",
  ADMIN_TOKEN,
  JOIN_CODE,
  ADMIN_RECOVERY_TOKEN: "test-recovery-token-0123456789abcdef",
  ADMIN_RESET_ANSWER: "test-reset-answer",
};

/** 短縮サーバーの管理 PIN。本番と同じく短い PIN で運用し、PIN のログインと管理セッションの経路を通す。
 *  公開リポジトリにある値なので、本番・Preview の ADMIN_TOKEN には使わない */
export const FAST_ADMIN_PIN = "48207315";
/** 短縮サーバーのシークレット。PIN 運用では、リセットや API の直接の呼び出しに非常用トークンを使う（本番の手順と同じ） */
export const FAST_BINDINGS = { ...TEST_BINDINGS, ADMIN_TOKEN: FAST_ADMIN_PIN };

/** 同期クイズの待ち時間 */
export interface QuizTiming {
  timeLimitMs: number;
  graceMs: number;
  feedbackMs: number;
  rankingMs: number;
  startDelayMs: number;
}

/** 本番の待ち時間。src/worker/scoring.ts と src/worker/event-room.ts の定数と同じ値 */
export const REAL_TIMING: QuizTiming = { timeLimitMs: 30_000, graceMs: 3_000, feedbackMs: 12_000, rankingMs: 15_000, startDelayMs: 8_000 };

/** 短縮サーバー（tests/e2e/vite.fast.config.ts）だけの短い待ち時間。本番のコードと値は変えず、テスト用の開発サーバーが読み込むときだけ差し替える。
 *  制限時間の定数は練習と本番で共通なので、練習も 12 秒で締め切られ、時間切れ・未回答の問題も 12 秒として数える。
 *  開始予告は待機中の取得間隔（5 秒）より短くすると開始へ遅れる端末が出るため、本番と同じ 8 秒のままにする */
export const FAST_TIMING: QuizTiming = { timeLimitMs: 12_000, graceMs: 3_000, feedbackMs: 6_000, rankingMs: 8_000, startDelayMs: 8_000 };
