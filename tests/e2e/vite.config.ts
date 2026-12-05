import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { type Plugin, defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { FAST_BINDINGS, FAST_TIMING, REAL_TIMING, TEST_BINDINGS } from "./test-config.js";

// Wrangler がテスト専用ディレクトリのローカル環境ファイルを読み込まないようにする。
const testDir = fileURLToPath(new URL(".", import.meta.url));
const appDir = fileURLToPath(new URL("./app/", import.meta.url));
const clientSrcDir = fileURLToPath(new URL("../../src/client", import.meta.url));
const sharedSrcDir = fileURLToPath(new URL("../../src/shared", import.meta.url));
for (const dir of [testDir, appDir]) {
  if (readdirSync(dir).some((name) => {
    const lower = name.toLowerCase();
    return lower === ".dev.vars" || lower.startsWith(".dev.vars.") || lower === ".env" || lower.startsWith(".env.");
  })) {
    throw new Error("tests/e2e に環境ファイルを置かないでください");
  }
}
for (const key of Object.keys(process.env)) {
  if (key.startsWith("CLOUDFLARE_") || key.startsWith("CF_")) delete process.env[key];
}
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV = "false";

/**
 * E2E 専用の開発サーバーが読み込むときだけ、同期クイズの待ち時間の定数を短い値へ差し替える。
 * 本番のビルド（ルートの vite.config.ts）は通らないので、本番の値とコードは変わらない。
 * 差し替え元の書き方が変わったら黙って本番の値で走らないよう、ちょうど 1 か所ずつ見つからなければ止める
 */
function fastTimingPlugin(): Plugin {
  const constant = (name: string, from: number, to: number): [string, string] => {
    const literal = (ms: number) => String(ms).replace(/\B(?=(\d{3})+$)/g, "_");
    return [`export const ${name} = ${literal(from)};`, `export const ${name} = ${to};`];
  };
  const targets: Record<string, [string, string][]> = {
    "/src/worker/scoring.ts": [
      constant("TIME_LIMIT_MS", REAL_TIMING.timeLimitMs, FAST_TIMING.timeLimitMs),
      constant("GRACE_MS", REAL_TIMING.graceMs, FAST_TIMING.graceMs),
    ],
    "/src/worker/event-room.ts": [
      constant("FEEDBACK_MS", REAL_TIMING.feedbackMs, FAST_TIMING.feedbackMs),
      constant("RANKING_MS", REAL_TIMING.rankingMs, FAST_TIMING.rankingMs),
      constant("START_DELAY_MS", REAL_TIMING.startDelayMs, FAST_TIMING.startDelayMs),
    ],
  };
  return {
    name: "nisa-e2e-fast-timing",
    enforce: "pre",
    transform(code, id) {
      const path = id.split("?", 1)[0];
      const target = Object.entries(targets).find(([suffix]) => path.endsWith(suffix));
      if (!target) return null;
      let replaced = code;
      for (const [from, to] of target[1]) {
        const count = replaced.split(from).length - 1;
        if (count !== 1) throw new Error(`短縮サーバー: ${target[0]} に「${from}」がちょうど 1 か所ありません（${count} か所）`);
        replaced = replaced.replace(from, to);
      }
      return { code: replaced, map: null };
    },
  };
}

/**
 * E2E 用の開発サーバーの設定。fast は 20 人の通し試験の短縮サーバー（tests/e2e/vite.fast.config.ts）で、
 * 待ち時間を短くし、管理画面を本番と同じ PIN 運用にする
 */
export function e2eViteConfig(fast: boolean) {
  // 2 台を同時に起動するので、依存の事前変換の置き場を分ける
  const cacheDir = fileURLToPath(new URL(fast ? "../../node_modules/.vite-e2e-fast" : "../../node_modules/.vite-e2e", import.meta.url));
  return defineConfig(({ command }) => {
    if (command !== "serve") {
      throw new Error("tests/e2e の Vite 設定は開発サーバー専用です。build や deploy に使わないでください");
    }
    return {
      root: appDir,
      cacheDir,
      plugins: [
        ...(fast ? [fastTimingPlugin()] : []),
        solid(),
        cloudflare({
          configPath: "../wrangler.jsonc",
          // 短縮サーバーは本番と同じく PIN 運用にする（20 人の試験で PIN のログインと管理セッションを通す）
          config: { vars: fast ? FAST_BINDINGS : TEST_BINDINGS },
          persistState: false,
          remoteBindings: false,
          tunnel: false,
          inspectorPort: false,
        }),
      ],
      server: {
        fs: {
          allow: [appDir, clientSrcDir, sharedSrcDir],
          deny: [
            ".env",
            ".env.*",
            ".dev.vars",
            ".dev.vars.*",
            "*.{crt,pem,key,p12,pfx,cer,der}",
            ".npmrc",
            ".yarnrc.yml",
            "**/.git/**",
          ],
        },
      },
    };
  });
}

export default e2eViteConfig(false);
