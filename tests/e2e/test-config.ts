// この値はローカル専用であり、本番環境では使わない。
export const BASE_URL = "http://127.0.0.1:4178";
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
