import { describe, expect, test } from "vitest";
import { adminTokenErrorMessage } from "../../src/client/admin-ui-logic";

describe("adminTokenErrorMessage", () => {
  test("空白や ASCII 以外の文字だけを、貼り付けを確かめる案内にする", () => {
    const message = "管理トークンに使えない文字が入っています。貼り付けを確かめてください";
    expect(adminTokenErrorMessage("0123456789abcdef0123456789abcdef")).toBeNull();
    expect(adminTokenErrorMessage("!x~".repeat(11))).toBeNull();
    expect(adminTokenErrorMessage("1234567")).toBe("管理トークンは8文字以上で入力してください");
    expect(adminTokenErrorMessage("0123456789abcdef 0123456789abcdef")).toBe(message);
    expect(adminTokenErrorMessage("é123456789abcdef0123456789abcdef")).toBe(message);
  });
});
