import { ErrorBoundary, Show, createResource } from "solid-js";

interface Health {
  ok: boolean;
  eventStatus: string;
}

async function fetchHealth(): Promise<Health> {
  const res = await fetch("/api/health");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Health;
}

export function App() {
  const [health] = createResource(fetchHealth);
  return (
    <main class="mx-auto max-w-md p-6 text-lg">
      <h1 class="text-2xl font-bold">NISA貧乏クイズ</h1>
      <ErrorBoundary fallback={<p class="mt-4">受付の状態を取得できませんでした。通信を確かめて、再読み込みしてください。</p>}>
        <Show when={health()} fallback={<p class="mt-4">読み込み中です…</p>}>
          {(h) => <p class="mt-4">準備中です（受付状態: {h().eventStatus}）</p>}
        </Show>
      </ErrorBoundary>
    </main>
  );
}
