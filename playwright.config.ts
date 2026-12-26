import { defineConfig } from "@playwright/test";
import { BASE_URL, FAST_BASE_URL } from "./tests/e2e/test-config";

const loopbackHosts = ["127.0.0.1", "localhost", "[::1]"];
const noProxy = [process.env.NO_PROXY, process.env.no_proxy]
  .flatMap((value) => (value ?? "").split(","))
  .map((host) => host.trim())
  .filter(Boolean);
const noProxyValue = [...new Set([...noProxy, ...loopbackHosts])].join(",");
process.env.NO_PROXY = noProxyValue;
process.env.no_proxy = noProxyValue;

const LOAD_SPEC = "load-20.spec.ts";
/** 20 人の通しも本番と同じ待ち時間で走らせるときは、ほかのテストと同じサーバー（同じ部屋）を使うので並列にしない */
const loadUsesRealServer = process.env.E2E_LOAD_REAL === "1";

export default defineConfig({
  testDir: "./tests/e2e",
  workers: loadUsesRealServer ? 1 : 2,
  // 部屋はサーバーごとに 1 つなので、同じサーバーを使うテストは 1 つずつ、違うサーバーのテストは同時に走らせる
  projects: [
    { name: "real-timing", testIgnore: LOAD_SPEC, workers: 1 },
    { name: "fast-timing", testMatch: LOAD_SPEC, workers: 1 },
  ],
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: BASE_URL,
    trace: { mode: "retain-on-failure", screenshots: false },
    screenshot: "only-on-failure",
  },
  webServer: [
    // 本番と同じ待ち時間のサーバー（sync-rejoin.spec.ts）
    {
      command: "npm run dev:e2e",
      url: `${BASE_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
    // 待ち時間だけを短くしたサーバー（load-20.spec.ts。tests/e2e/test-config.ts の FAST_TIMING）
    {
      command: "npm run dev:e2e:fast",
      url: `${FAST_BASE_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
