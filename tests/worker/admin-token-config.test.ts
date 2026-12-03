import { beforeEach, describe, expect, test } from "vitest";
import workerApp from "../../src/worker";
import type { Env } from "../../src/worker/env";
import { adminRequest, resetAll} from "./helpers";

beforeEach(async () => {
  const res = await resetAll();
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
      expect(await res.json()).toEqual({ error: "server-misconfigured" });
    }
  });

  test("リセットの回答が長すぎると設定ミスとして 500。要求本文の上限に乗らない回答は受け付けない", async () => {
    const { env } = await import("cloudflare:workers");
    const tooLong = await workerApp.fetch(
      new Request("https://quiz.example/api/admin/stats", { headers: { Authorization: "Bearer test-admin-token-0123456789abcdef" } }),
      { ...env, ADMIN_RESET_ANSWER: "あ".repeat(400) } as Env,
    );
    // ひらがな 400 字は UTF-8 で 1200 バイト。1024 バイトの上限を超える
    expect(tooLong.status).toBe(500);
    expect(await tooLong.json()).toEqual({ error: "server-misconfigured" });
    const ok = await workerApp.fetch(
      new Request("https://quiz.example/api/admin/stats", { headers: { Authorization: "Bearer test-admin-token-0123456789abcdef" } }),
      { ...env, ADMIN_RESET_ANSWER: "あ".repeat(300) } as Env,
    );
    expect(ok.status).toBe(200);
  });
});
