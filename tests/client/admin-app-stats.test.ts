import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { jsonResponse, registerAdminDom, renderAdmin, stats, submitToken, cleanupAdminDom, unregisterAdminDom } from "./admin-app-test-utils";

beforeAll(registerAdminDom);
afterEach(cleanupAdminDom);
afterAll(unregisterAdminDom);

describe("管理画面の在席集計", () => {
  test("結果発表の人数を表示名つきで出す", async () => {
    const { dispose } = await renderAdmin(async () => jsonResponse(stats({ byStep: { result: 2 } })));
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      const row = [...document.querySelectorAll(".admin-list li")].find((li) => li.textContent?.includes("結果発表"));
      expect(row?.textContent).toContain("2 人");
    } finally {
      dispose();
    }
  });
});
