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
      inputs[0].value = "recovery-token-0123456789abcdef0123456789";
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = "secret-answer";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      await flush();
      expect(button.disabled).toBe(false);
      button.click();
      await flush(5);
      expect(resetRequest).toEqual({
        path: "/api/admin/reset",
        auth: "Bearer recovery-token-0123456789abcdef0123456789",
        body: { confirm: "RESET", answer: "secret-answer", generation: 7 },
      });
      expect(document.body.textContent).toContain("テストデータを消去しました");
    } finally {
      dispose();
    }
  });


  test("PIN のような短い値は消去 API へ送らず、消去欄の近くに理由を出す", async () => {
    let resetCalled = false;
    const confirmMock = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmMock);
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/reset") {
        resetCalled = true;
        return jsonResponse({ ok: true });
      }
      return headers.Authorization ? jsonResponse(stats({ generation: 7 })) : forbiddenResponse();
    });
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      const box = document.querySelector("details.reset-box");
      const inputs = box?.querySelectorAll<HTMLInputElement>("input[type=password]");
      const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "テストデータを消去");
      if (!box || !inputs || inputs.length !== 2 || !button) throw new Error("reset form not rendered");
      inputs[0].value = "0123456789";
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = "secret-answer";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      await flush();
      button.click();
      await flush(3);
      expect(resetCalled).toBe(false);
      expect(confirmMock).not.toHaveBeenCalled();
      expect(box.textContent).toContain("PIN では送れません");
    } finally {
      dispose();
    }
  });

  test("消去の失敗理由を消去欄の近くに出す", async () => {
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/reset") {
        return { ok: false, json: async () => ({ error: "bad-reset-answer" }), headers: { get: () => null } } as unknown as Response;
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
      inputs[0].value = "recovery-token-0123456789abcdef0123456789";
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = "wrong-answer";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      await flush();
      button.click();
      await flush(5);
      expect(box.textContent).toContain("秘密の質問の回答が違います");
    } finally {
      dispose();
    }
  });

  test("秘密の質問の回答が空白だけなら消去 API へ送らず、消去欄の近くに理由を出す", async () => {
    let resetCalled = false;
    const confirmMock = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmMock);
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/reset") {
        resetCalled = true;
        return jsonResponse({ ok: true });
      }
      return headers.Authorization ? jsonResponse(stats({ generation: 7 })) : forbiddenResponse();
    });
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      const box = document.querySelector("details.reset-box");
      const inputs = box?.querySelectorAll<HTMLInputElement>("input[type=password]");
      const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "テストデータを消去");
      if (!box || !inputs || inputs.length !== 2 || !button) throw new Error("reset form not rendered");
      inputs[0].value = "recovery-token-0123456789abcdef0123456789";
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = " 　 ";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      await flush();
      button.click();
      await flush(3);
      expect(resetCalled).toBe(false);
      expect(confirmMock).not.toHaveBeenCalled();
      expect(box.textContent).toContain("秘密の質問の回答を入力してください");
    } finally {
      dispose();
    }
  });

  test("PIN が使えない状態で消去用トークンを打ち間違えたら（pin-retired）、トークンの確認を案内する", async () => {
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/reset") {
        return { ok: false, status: 403, json: async () => ({ error: "pin-retired" }), headers: { get: () => null } } as unknown as Response;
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
      inputs[0].value = "mistyped-token-0123456789abcdef0123456789";
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = "secret-answer";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      await flush();
      button.click();
      await flush(5);
      expect(box.textContent).toContain("消去用トークンが違います");
    } finally {
      dispose();
    }
  });

  test("ログアウトして入り直すと消去用の入力値は残らない", async () => {
    const credential = "recovery-token-0123456789abcdef0123456789";
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/logout") return jsonResponse({ ok: true });
      return headers.Authorization ? jsonResponse(stats({ generation: 7 })) : forbiddenResponse();
    });
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      let inputs = document.querySelectorAll<HTMLInputElement>("details.reset-box input[type=password]");
      expect(inputs).toHaveLength(2);
      inputs[0].value = credential;
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = "secret-answer";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      const logout = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "ログアウト");
      expect(logout).toBeTruthy();
      logout?.click();
      await flush(6);
      await submitToken("0123456789abcdef0123456789abcdef");
      inputs = document.querySelectorAll<HTMLInputElement>("details.reset-box input[type=password]");
      expect(inputs).toHaveLength(2);
      expect(inputs[0].value).toBe("");
      expect(inputs[1].value).toBe("");
    } finally {
      dispose();
    }
  });

  test("入力中に世代が変わると、新しい世代の消去 API は送らない", async () => {
    let generation = 7;
    let resetCalled = false;
    const confirmMock = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmMock);
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (path === "/api/admin/reset") {
        resetCalled = true;
        return jsonResponse({ ok: true });
      }
      return headers.Authorization ? jsonResponse(stats({ generation })) : forbiddenResponse();
    });
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      const box = document.querySelector("details.reset-box");
      const inputs = box?.querySelectorAll<HTMLInputElement>("input[type=password]");
      const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "テストデータを消去");
      if (!box || !inputs || inputs.length !== 2 || !button) throw new Error("reset form not rendered");
      inputs[0].value = "recovery-token-0123456789abcdef0123456789";
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = "secret-answer";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      await flush();
      generation = 8;
      await new Promise((resolve) => setTimeout(resolve, 2300));
      await flush();
      button.click();
      await flush(3);
      expect(resetCalled).toBe(false);
      expect(confirmMock).not.toHaveBeenCalled();
      expect(box.textContent).toContain("消去対象のデータが変わりました");
    } finally {
      dispose();
    }
  });


  test("消去欄を閉じると入力値と世代を破棄する", async () => {
    const { dispose } = await renderAdmin(async (path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      return headers.Authorization ? jsonResponse(stats({ generation: 7 })) : forbiddenResponse();
    });
    try {
      await submitToken("0123456789abcdef0123456789abcdef");
      const box = document.querySelector<HTMLDetailsElement>("details.reset-box");
      const inputs = box?.querySelectorAll<HTMLInputElement>("input[type=password]");
      if (!box || !inputs || inputs.length !== 2) throw new Error("reset form not rendered");
      inputs[0].value = "recovery-token-0123456789abcdef0123456789";
      inputs[0].dispatchEvent(new window.Event("input", { bubbles: true }));
      inputs[1].value = "secret-answer";
      inputs[1].dispatchEvent(new window.Event("input", { bubbles: true }));
      box.open = false;
      box.dispatchEvent(new window.Event("toggle"));
      box.open = true;
      box.dispatchEvent(new window.Event("toggle"));
      await flush();
      expect(inputs[0].value).toBe("");
      expect(inputs[1].value).toBe("");
    } finally {
      dispose();
    }
  });

});
