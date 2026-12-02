import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { TEST_BINDINGS } from "./test-config";

// Wrangler がテスト専用ディレクトリのローカル環境ファイルを読み込まないようにする。
const testDir = fileURLToPath(new URL(".", import.meta.url));
if (readdirSync(testDir).some((name) => name === ".dev.vars" || name.startsWith(".dev.vars.") || name === ".env" || name.startsWith(".env."))) {
  throw new Error("tests/e2e に環境ファイルを置かないでください");
}
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV = "false";
delete process.env.CLOUDFLARE_ENV;

export default defineConfig({
  plugins: [
    solid(),
    cloudflare({
      configPath: "./tests/e2e/wrangler.jsonc",
      config: { vars: TEST_BINDINGS },
      persistState: false,
      remoteBindings: false,
      tunnel: false,
      inspectorPort: false,
    }),
  ],
});
