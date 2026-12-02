import { describe, expect, test } from "vitest";
import { adminStepLabel } from "../../src/client/admin-ui-logic";

describe("adminStepLabel", () => {
  test("結果発表を含む管理集計の段を表示名にする", () => {
    expect(adminStepLabel("practice")).toBe("練習");
    expect(adminStepLabel("waiting-start")).toBe("開始待ち");
    expect(adminStepLabel("done")).toBe("完走");
    expect(adminStepLabel("result")).toBe("結果発表");
    expect(adminStepLabel("q1")).toBe("第 1 問");
    expect(adminStepLabel("r5")).toBe("5 問目の順位");
    expect(adminStepLabel("unknown-step")).toBe("unknown-step");
  });
});
