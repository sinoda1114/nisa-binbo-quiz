import { vi } from "vitest";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AdminStats } from "../../src/shared/types";

type Dispose = () => void;

export function stats(overrides: Partial<AdminStats> = {}): AdminStats {
  return {
    eventStatus: "revealed",
    participants: 1,
    finished: 0,
    byStep: { practice: 0, "waiting-start": 0, done: 0, result: 1 },
    questions: [],
    ...overrides,
  };
}

export function jsonResponse(body: unknown): Response {
  return { ok: true, json: async () => body } as Response;
}

export async function registerAdminDom(): Promise<void> {
  await GlobalRegistrator.register({ url: "https://quiz.example/admin" });
}

export async function renderAdmin(fetchImpl: typeof fetch): Promise<{ dispose: Dispose; fetchMock: ReturnType<typeof vi.fn> }> {
  const fetchMock = vi.fn(fetchImpl);
  vi.stubGlobal("fetch", fetchMock);
  window.fetch = fetchMock as unknown as typeof fetch;
  const [{ render }, { createComponent }, { AdminApp }] = await Promise.all([
    import("solid-js/web"),
    import("solid-js"),
    import("../../src/client/AdminApp"),
  ]);
  const dispose = render(() => createComponent(AdminApp, {}), document.body);
  return { dispose, fetchMock };
}

export async function flush(times = 2): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

export async function submitToken(token: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>("input[type=password]");
  const form = document.querySelector("form");
  if (!input || !form) throw new Error("sign-in form not rendered");
  input.value = token;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await flush();
}

export function cleanupAdminDom(): void {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
}

export async function unregisterAdminDom(): Promise<void> {
  await GlobalRegistrator.unregister();
}
