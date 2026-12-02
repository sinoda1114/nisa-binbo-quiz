import { defineConfig } from "@playwright/test";
import { BASE_URL } from "./tests/e2e/test-config";

const loopbackHosts = ["127.0.0.1", "localhost", "[::1]"];
const noProxy = [process.env.NO_PROXY, process.env.no_proxy]
  .flatMap((value) => (value ?? "").split(","))
  .map((host) => host.trim())
  .filter(Boolean);
const noProxyValue = [...new Set([...noProxy, ...loopbackHosts])].join(",");
process.env.NO_PROXY = noProxyValue;
process.env.no_proxy = noProxyValue;

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: BASE_URL,
    trace: { mode: "retain-on-failure", screenshots: false },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run dev:e2e",
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
