import { beforeEach, describe, expect, test } from "vitest";
import workerApp from "../../src/worker";
import type { Env } from "../../src/worker/env";
import { adminRequest } from "./helpers";

beforeEach(async () => {
  const res = await adminRequest("/api/admin/reset", { confirm: "RESET" });
  expect(res.status).toBe(200);
});

describe("管理トークンの設定値", () => {
  test("設定した管理トークンに空白や ASCII 以外の文字があると設定ミスとして 500", async () => {
    const { env } = await import("cloudflare:workers");
    for (const invalid of ["space in token-0123456789abcdef0", "é-token-0123456789abcdef01234567"]) {
      const res = await workerApp.fetch(
        new Request("https://quiz.example/api/admin/stats", { headers: { Authorization: "Bearer test-admin-token-0123456789abcdef" } }),
        { ...env, ADMIN_TOKEN: invalid } as Env,
      );
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "internal" });
    }
  });
});
