import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { jsonResponse, registerAdminDom, renderAdmin, stats, submitToken, cleanupAdminDom, unregisterAdminDom } from "./admin-app-test-utils";

beforeAll(registerAdminDom);
afterEach(cleanupAdminDom);
afterAll(unregisterAdminDom);

describe("管理画面のトークン入力", () => {
  test("使えない文字のトークンは送信せず、貼り付けを確かめる案内を出す", async () => {
    const { dispose, fetchMock } = await renderAdmin(vi.fn() as unknown as typeof fetch);
    try {
      await submitToken("space in token-0123456789abcdef0");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("管理トークンに使えない文字が入っています。貼り付けを確かめてください");
      expect(document.querySelector("input[type=password]")).not.toBeNull();
    } finally {
      dispose();
    }
  });

  test("使えるトークンでは管理情報を取得してサインインする", async () => {
    const { dispose, fetchMock } = await renderAdmin(async () => jsonResponse(stats()));
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/stats",
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer 0123456789abcdef0123456789abcdef" }) }),
      );
      expect(document.body.textContent).toContain("状態");
      expect(document.querySelector("input[type=password]")).toBeNull();
    } finally {
      dispose();
    }
  });
});
