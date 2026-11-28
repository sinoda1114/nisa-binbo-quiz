/// <reference types="@cloudflare/vitest-plugin/types" />
import type { Env as AppEnv } from "../../src/worker/env";

// 結合テストで env と exports に型を付ける（wrangler types の代わり）
declare global {
  namespace Cloudflare {
    interface Env extends AppEnv {}
    interface GlobalProps {
      mainModule: typeof import("../../src/worker/index");
      durableNamespaces: "EventRoom";
    }
  }
}
