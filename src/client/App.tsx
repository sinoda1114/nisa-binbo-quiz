import { createResource } from "solid-js";

export function App() {
  const [health] = createResource(async () => {
    const res = await fetch("/api/health");
    return (await res.json()) as { ok: boolean; eventStatus: string };
  });
  return (
    <main class="mx-auto max-w-md p-6 text-lg">
      <h1 class="text-2xl font-bold">NISA貧乏クイズ</h1>
      <p class="mt-4">準備中です（受付状態: {health()?.eventStatus ?? "…"}）</p>
    </main>
  );
}
