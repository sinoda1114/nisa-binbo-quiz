import { e2eViteConfig } from "./vite.config";

// 20 人の通し試験の短縮サーバー（ポート 4179）。待ち時間を短くし、管理画面は本番と同じ PIN 運用にする
export default e2eViteConfig(true);
