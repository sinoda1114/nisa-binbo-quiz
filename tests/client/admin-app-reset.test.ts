import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanupAdminDom, forbiddenResponse, flush, jsonResponse, registerAdminDom, renderAdmin, stats, submitToken, unregisterAdminDom } from "./admin-app-test-utils";

beforeAll(registerAdminDom);
afterEach(cleanupAdminDom);
afterAll(unregisterAdminDom);

describe("管理画面のテストデータ消去", () => {
  test("非常用トークン・秘密の回答・表示中の世代で消去 API を呼ぶ", async () => {
    let resetRequest: { path: unknown; body: unknown; auth: string | undefined } | null = null;
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/reset") {
        resetRequest = { path, body: JSON.parse(String(init?.body)), auth: headers.Authorization };
        return jsonResponse({ ok: true });
      }
      return headers.Authorization ? jsonResponse(stats({ generation: 7 })) : forbiddenResponse();
    });
    vi.stubGlobal("confirm", () => true);
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      const box = document.querySelector("details.reset-box");
      const inputs = box?.querySelectorAll<HTMLInputElement>("input[type=password]");
      const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "テストデータを消去");
      if (!box || !inputs || inputs.length !== 2 || !button) throw new Error("reset form not rendered");
      inputs[0].value = "recovery-token";
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = "secret-answer";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      await flush();
      expect(button.disabled).toBe(false);
      button.click();
      await flush(5);
      expect(resetRequest).toEqual({
        path: "/api/admin/reset",
        auth: "Bearer recovery-token",
        body: { confirm: "RESET", answer: "secret-answer", generation: 7 },
      });
      expect(document.body.textContent).toContain("テストデータを消去しました");
    } finally {
      dispose();
    }
  });
});
