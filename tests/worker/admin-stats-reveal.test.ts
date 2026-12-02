import { beforeEach, describe, expect, test } from "vitest";
import type { AdminStats } from "../../src/shared/types";
import { Player, adminRequest, runRoom, setStatus } from "./helpers";

beforeEach(async () => {
  const res = await adminRequest("/api/admin/reset", { confirm: "RESET" });
  expect(res.status).toBe(200);
});

describe("結果発表後の管理集計", () => {
  test("開始予告中に結果を発表したあとの在席集計は、予定開始時刻を過ぎても変わらない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("よこくはっぴょう");
    const started = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(started.status).toBe(200);
    await runRoom(async (_instance, state) => {
      state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'step_started_at'", String(Date.now() + 60_000));
    });
    await setStatus("revealed");
    const justRevealed = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(justRevealed.byStep.result).toBe(1);
    expect(justRevealed.byStep["waiting-start"] ?? 0).toBe(0);
    expect(justRevealed.byStep.q1 ?? 0).toBe(0);
    await runRoom(async (_instance, state) => {
      state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'step_started_at'", String(Date.now() - 1_000));
    });
    const later = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(later.byStep).toEqual(justRevealed.byStep);
  });
});
