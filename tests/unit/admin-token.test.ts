import { describe, expect, test } from "vitest";
import { isAdminTokenFormat } from "../../src/shared/admin-token";

describe("isAdminTokenFormat", () => {
  test("空白を含まない表示 ASCII だけを管理トークンとして認める", () => {
    expect(isAdminTokenFormat("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isAdminTokenFormat("!x~".repeat(11))).toBe(true);

    expect(isAdminTokenFormat("")).toBe(false);
    expect(isAdminTokenFormat(undefined)).toBe(false);
    expect(isAdminTokenFormat(null)).toBe(false);
    expect(isAdminTokenFormat("0123456789abcdef 0123456789abcdef")).toBe(false);
    expect(isAdminTokenFormat("0123456789abcdef0123456789abcdef ")).toBe(false);
    expect(isAdminTokenFormat("0123456789abcdef\t0123456789abcdef")).toBe(false);
    expect(isAdminTokenFormat("é123456789abcdef0123456789abcdef")).toBe(false);
    expect(isAdminTokenFormat("0123456789abcdef0123456789abcdef\n")).toBe(false);
  });
});
