import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(async () => { await GlobalRegistrator.register({ url: "https://quiz.example/presenter" }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ""; });
afterAll(async () => { await GlobalRegistrator.unregister(); });

test("セッションが無くても管理トークンを入力して進行画面を開ける", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 403 })
    .mockResolvedValue({ ok: true, json: async () => ({ participants: 2, answered: 0, state: { phase: "waiting-start" } }) });
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
  const [{ render }, { createComponent }, { PresenterApp }] = await Promise.all([import("solid-js/web"), import("solid-js"), import("../../src/client/PresenterApp")]);
  const dispose = render(() => createComponent(PresenterApp, {}), document.body);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const input = document.querySelector("input")!;
    input.value = "12345678901234567890123456789012";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("クイズ開始を待っています");
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer 12345678901234567890123456789012");
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("Bearer 12345678901234567890123456789012");
  } finally { dispose(); }
});
