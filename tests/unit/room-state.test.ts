import { describe, expect, it } from "vitest";
import type { StateView } from "../../src/shared/types";
import { normalizeRoomState } from "../../src/worker/room-state";

const state = { phase: "lobby", eventStatus: "waiting", nickname: null, step: 0 } as StateView;

describe("normalizeRoomState", () => {
  it("素の StateView、StateView+clockNow、{state,clockNow} をそろえる", () => {
    expect(normalizeRoomState(state, 99)).toEqual({ state, clockNow: 99 });
    expect(normalizeRoomState({ ...state, clockNow: 12 }, 99)).toEqual({ state, clockNow: 12 });
    expect(normalizeRoomState({ state, clockNow: 34 }, 99)).toEqual({ state, clockNow: 34 });
  });

  it("デプロイ前の古い StateView に無い nextChangeMs は undefined のまま残す（画面が手動の「次へ」を出せるように）", () => {
    expect(normalizeRoomState(state, 99).state.nextChangeMs).toBeUndefined();
    expect(normalizeRoomState({ ...state, clockNow: 12 }, 99).state.nextChangeMs).toBeUndefined();
    expect(normalizeRoomState({ state, clockNow: 34 }, 99).state.nextChangeMs).toBeUndefined();
  });

  it("新しいサーバーが返す明示の null はそのまま残す", () => {
    const withNull = { ...state, nextChangeMs: null };
    expect(normalizeRoomState(withNull, 99).state.nextChangeMs).toBeNull();
  });
});
