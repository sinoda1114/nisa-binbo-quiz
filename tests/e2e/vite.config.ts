import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { TEST_BINDINGS } from "./test-config.js";

// Wrangler がテスト専用ディレクトリのローカル環境ファイルを読み込まないようにする。
const testDir = fileURLToPath(new URL(".", import.meta.url));
const clientSrcDir = fileURLToPath(new URL("../../src", import.meta.url));
const nodeModulesDir = fileURLToPath(new URL("../../node_modules", import.meta.url));
if (readdirSync(testDir).some((name) => name === ".dev.vars" || name.startsWith(".dev.vars.") || name === ".env" || name.startsWith(".env."))) {
  throw new Error("tests/e2e に環境ファイルを置かないでください");
}
for (const key of Object.keys(process.env)) {
  if (key.startsWith("CLOUDFLARE_")) delete process.env[key];
}
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV = "false";

export default defineConfig(({ command }) => {
  if (command !== "serve") {
    throw new Error("tests/e2e/vite.config.ts は開発サーバー専用です。build や deploy に使わないでください");
  }
  return {
    root: testDir,
    envDir: testDir,
    plugins: [
      solid(),
      cloudflare({
        configPath: "./wrangler.jsonc",
        config: { vars: TEST_BINDINGS },
        persistState: false,
        remoteBindings: false,
        tunnel: false,
        inspectorPort: false,
      }),
    ],
    server: {
      fs: {
        allow: [testDir, clientSrcDir, nodeModulesDir],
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
