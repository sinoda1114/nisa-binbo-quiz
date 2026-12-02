import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { TEST_BINDINGS } from "./test-config.js";

// Wrangler がテスト専用ディレクトリのローカル環境ファイルを読み込まないようにする。
const testDir = fileURLToPath(new URL(".", import.meta.url));
const appDir = fileURLToPath(new URL("./app/", import.meta.url));
const clientSrcDir = fileURLToPath(new URL("../../src/client", import.meta.url));
const sharedSrcDir = fileURLToPath(new URL("../../src/shared", import.meta.url));
const cacheDir = fileURLToPath(new URL("../../node_modules/.vite-e2e", import.meta.url));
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

export default defineConfig(({ command }) => {
  if (command !== "serve") {
    throw new Error("tests/e2e/vite.config.ts は開発サーバー専用です。build や deploy に使わないでください");
  }
  return {
    root: appDir,
    cacheDir,
    plugins: [
      solid(),
      cloudflare({
        configPath: "../wrangler.jsonc",
        config: { vars: TEST_BINDINGS },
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
