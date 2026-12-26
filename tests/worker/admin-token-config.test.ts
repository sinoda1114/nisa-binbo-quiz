import { beforeEach, describe, expect, test } from "vitest";
import workerApp from "../../src/worker";
import type { Env } from "../../src/worker/env";
import { resetAll } from "./helpers";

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

  test("管理の値・署名鍵・参加コードに同じ値があると設定ミスとして 500", async () => {
    const { env } = await import("cloudflare:workers");
    const same = "shared-value-0123456789abcdefghijk";
    const health = (secrets: Partial<Env>) => workerApp.fetch(new Request("https://quiz.example/api/health"), { ...env, ...secrets } as Env);
    const duplicated: Partial<Env>[] = [
      { COOKIE_SECRET: same, ADMIN_TOKEN: same },
      { COOKIE_SECRET: same, ADMIN_RECOVERY_TOKEN: same },
      { COOKIE_SECRET: `${same}\n`, ADMIN_TOKEN: same },
      { JOIN_CODE: ` ${same}\n`, ADMIN_TOKEN: same },
      { JOIN_CODE: `${same} `, ADMIN_RECOVERY_TOKEN: same },
      { JOIN_CODE: `${same} `, COOKIE_SECRET: same },
    ];
    for (const secrets of duplicated) {
      const res = await health(secrets);
      expect(res.status, JSON.stringify(secrets)).toBe(500);
      expect(await res.json()).toEqual({ error: "server-misconfigured" });
    }
    expect((await health({ COOKIE_SECRET: same })).status).toBe(200);
  });
});
