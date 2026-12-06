import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AdminStats } from "../../src/shared/types";
import { Player, adminRequest, setStatus, resetAll} from "./helpers";

beforeEach(async () => {
  const res = await resetAll();
  expect(res.status).toBe(200);
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("開始予告中の管理集計", () => {
  test("開始予告中は参加者を開始待ちとして数え、同期開始済みにはしない", async () => {
    await setStatus("open");
    const p = new Player();
    await p.join("よこくしゅうけい");
    const started = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(started.status).toBe(200);
    const stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.byStep["waiting-start"]).toBe(1);
    expect(stats.byStep.q1).toBe(0);
    expect(stats.syncStarted).toBe(false);
  });
});
