import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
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
});
