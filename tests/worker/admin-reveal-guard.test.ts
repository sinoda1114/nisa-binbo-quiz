import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AdminStats } from "../../src/shared/types";
import { START_DELAY_MS } from "../../src/worker/event-room";
import { Player, adminRequest, evictRoom, resetAll, setStatus } from "./helpers";

beforeEach(async () => {
  const res = await resetAll();
  expect(res.status).toBe(200);
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("結果発表の開始前ガード", () => {
  test("同期クイズを始める前は、受付中・受付終了のどちらからでも結果発表へ進めない", async () => {
    await setStatus("open");
    await new Player().join("まえがえ");

    const beforeStart = await adminRequest("/api/admin/status", { status: "revealed" });
    expect(beforeStart.status).toBe(409);
    let stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.eventStatus).toBe("open");
    expect(stats.syncStarted).toBe(false);

    await setStatus("closed");
    const closedBeforeStart = await adminRequest("/api/admin/status", { status: "revealed" });
    expect(closedBeforeStart.status).toBe(409);
    stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.eventStatus).toBe("closed");
    expect(stats.syncStarted).toBe(false);

    const started = await adminRequest("/api/admin/start", { confirm: "START" });
    expect(started.status).toBe(200);
    // 開始操作の直後は 3 秒の予告中で、第1問はまだ出ていない
    stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.syncStarted).toBe(false);
    expect((await adminRequest("/api/admin/status", { status: "revealed" })).status).toBe(409);

    // 予告が終わると開始の記録は Durable Object のストレージに残る。デプロイや待機で起き直しても発表できる
    vi.setSystemTime(Date.now() + START_DELAY_MS);
    await evictRoom();
    stats = (await (await adminRequest("/api/admin/stats")).json()) as AdminStats;
    expect(stats.syncStarted).toBe(true);
    expect((await adminRequest("/api/admin/status", { status: "revealed" })).status).toBe(200);
  });
});
