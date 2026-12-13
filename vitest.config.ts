import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import solid from "vite-plugin-solid";

/** 結合テスト専用の秘密の値（本物の値は .dev.vars と Cloudflare のシークレットに置き、ここには書かない） */
const TEST_SECRETS = {
  COOKIE_SECRET: "test-cookie-secret-0123456789abcdef",
  SHUFFLE_SECRET: "test-shuffle-secret-0123456789abcdef",
  ADMIN_TOKEN: "test-admin-token-0123456789abcdef",
  JOIN_CODE: "test-join-code-0123456789abcdefgh",
  ADMIN_RECOVERY_TOKEN: "test-recovery-token-0123456789abcdef",
  ADMIN_RESET_ANSWER: "test-reset-answer",
  NISA_TEST_AUTH_CLEAR: "1",
};

export default defineConfig({
  test: {
    projects: [
      // 純粋ロジックの単体テスト（Node で動かす）
      { plugins: [solid()], test: { name: "unit", include: ["tests/unit/**/*.test.ts", "tests/client/**/*.test.ts", "tests/client/**/*.test.tsx"], environment: "node" } },
      // Worker と Durable Object の結合テスト（Workers のランタイムで動かす）
      {
        plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" }, miniflare: { bindings: TEST_SECRETS } })],
        test: { name: "worker", include: ["tests/worker/**/*.test.ts"], testTimeout: 20_000, hookTimeout: 20_000 },
      },
    ],
  },
});
