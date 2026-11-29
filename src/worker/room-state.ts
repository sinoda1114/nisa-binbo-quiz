import type { StateView } from "../shared/types";

/** デプロイ中に混在する三つの形（素の StateView、StateView+clockNow、{state,clockNow}）をそろえる */
export function normalizeRoomState(value: unknown, fallbackNow: number): { state: StateView; clockNow: number } {
  const normalizeState = (state: StateView): StateView => ({ ...state, nextChangeMs: state.nextChangeMs ?? null });
  if (value && typeof value === "object" && typeof (value as { clockNow?: unknown }).clockNow === "number") {
    const clockNow = (value as { clockNow: number }).clockNow;
    const nested = (value as { state?: unknown }).state;
    if (nested && typeof nested === "object") return { state: normalizeState(nested as StateView), clockNow };
    const { clockNow: _clockNow, ...state } = value as StateView & { clockNow: number };
    return { state: normalizeState(state), clockNow };
  }
  return { state: normalizeState(value as StateView), clockNow: fallbackNow };
}
