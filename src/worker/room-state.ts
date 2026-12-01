import type { StateView } from "../shared/types";

/** デプロイ中に混在する三つの形（素の StateView、StateView+clockNow、{state,clockNow}）をそろえる。
 *  nextChangeMs は埋めない: 旧サーバーは項目を返さず undefined のままなので、画面が手動の「次へ」を出せる。
 *  新しいサーバーは明示の null（管理者の操作や確定処理待ち）を返し、画面は自動で追従する */
export function normalizeRoomState(value: unknown, fallbackNow: number): { state: StateView; clockNow: number } {
  if (value && typeof value === "object" && typeof (value as { clockNow?: unknown }).clockNow === "number") {
    const clockNow = (value as { clockNow: number }).clockNow;
    const nested = (value as { state?: unknown }).state;
    if (nested && typeof nested === "object") return { state: nested as StateView, clockNow };
    const { clockNow: _clockNow, ...state } = value as StateView & { clockNow: number };
    return { state, clockNow };
  }
  return { state: value as StateView, clockNow: fallbackNow };
}
