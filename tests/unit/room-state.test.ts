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
});
