import { defineConfig } from "vitest/config";

// 単体テスト（純粋ロジック）。Worker + Durable Object の結合テストは別設定で追加する。
export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
});
