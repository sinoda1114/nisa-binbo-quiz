import { beforeEach, describe, expect, test } from "vitest";
import workerApp from "../../src/worker";
import type { AdminStats } from "../../src/shared/types";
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

  test("署名鍵と管理の値が同じでも API は止めず、集計で名前だけを知らせる", async () => {
    const { env } = await import("cloudflare:workers");
    const same = "shared-value-0123456789abcdefghijk";
    const other = "other-value-0123456789abcdefghijkl";
    const stats = async (secrets: Partial<Env>, token: string) => {
      const res = await workerApp.fetch(
        new Request("https://quiz.example/api/admin/stats", { headers: { Authorization: `Bearer ${token}` } }),
        { ...env, ...secrets } as Env,
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(same);
      return (JSON.parse(text) as AdminStats).duplicateSecrets;
    };
    expect(await stats({ COOKIE_SECRET: same, ADMIN_TOKEN: same }, same)).toEqual([["COOKIE_SECRET", "ADMIN_TOKEN"]]);
    expect(await stats({ COOKIE_SECRET: `${same}\n`, ADMIN_TOKEN: other, ADMIN_RECOVERY_TOKEN: same }, other)).toEqual([["COOKIE_SECRET", "ADMIN_RECOVERY_TOKEN"]]);
    expect(await stats({ JOIN_CODE: ` ${same}`, ADMIN_TOKEN: same }, same)).toEqual([["JOIN_CODE", "ADMIN_TOKEN"]]);
    expect(await stats({ COOKIE_SECRET: same, ADMIN_TOKEN: other }, other)).toBeUndefined();
  });
});
