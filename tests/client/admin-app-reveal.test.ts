import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { AdminStats } from "../../src/shared/types";
import { cleanupAdminDom, forbiddenResponse, jsonResponse, registerAdminDom, renderAdmin, stats, submitToken, unregisterAdminDom } from "./admin-app-test-utils";

beforeAll(registerAdminDom);
afterEach(cleanupAdminDom);
afterAll(unregisterAdminDom);

async function renderWithSyncStarted(syncStarted: boolean, eventStatus: "open" | "revealed" = "open") {
  return renderAdmin(async (_path, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    return headers.Authorization
      ? jsonResponse(stats({ eventStatus, syncStarted }))
      : forbiddenResponse();
  });
}

function revealButton(): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "結果を発表");
  if (!button) throw new Error("reveal button not rendered");
  return button;
}

describe("管理画面の結果発表ガード", () => {
  test("同期クイズの開始前は結果発表を押せず、開始後に押せることを示す", async () => {
    const { dispose } = await renderWithSyncStarted(false);
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      expect(revealButton().disabled).toBe(true);
      expect(document.body.textContent).toContain("同期クイズを開始すると結果を発表できます");
    } finally {
      dispose();
    }
  });

  test("同期クイズの開始後は結果発表を押せる", async () => {
    const { dispose } = await renderWithSyncStarted(true);
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      expect(revealButton().disabled).toBe(false);
    } finally {
      dispose();
    }
  });

  test("開始せずに発表済みの部屋では、開始すれば発表できるという案内を出さない", async () => {
    const { dispose } = await renderWithSyncStarted(false, "revealed");
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      expect(revealButton().disabled).toBe(true);
      expect(document.body.textContent).not.toContain("同期クイズを開始すると結果を発表できます");
    } finally {
      dispose();
    }
  });

  test("開始状態を返さない旧版の応答では、開始前の案内ではなく更新待ちの案内を出す", async () => {
    const { dispose } = await renderAdmin(async (_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = stats({ eventStatus: "closed" }) as Partial<AdminStats>;
      delete body.syncStarted;
      return headers.Authorization ? jsonResponse(body) : forbiddenResponse();
    });
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      expect(revealButton().disabled).toBe(true);
      expect(document.body.textContent).not.toContain("同期クイズを開始すると結果を発表できます");
      expect(document.body.textContent).toContain("サーバー側の更新を待っています");
    } finally {
      dispose();
    }
  });

  test("開始状態を返さない旧版の応答でも、発表済みなら更新待ちの案内を出さない", async () => {
    const { dispose } = await renderAdmin(async (_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = stats({ eventStatus: "revealed" }) as Partial<AdminStats>;
      delete body.syncStarted;
      return headers.Authorization ? jsonResponse(body) : forbiddenResponse();
    });
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      expect(document.body.textContent).not.toContain("サーバー側の更新を待っています");
    } finally {
      dispose();
    }
  });
});
