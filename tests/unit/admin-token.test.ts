import { describe, expect, test } from "vitest";
import { isAdminTokenFormat, isTrivialToken } from "../../src/shared/admin-token";

describe("isAdminTokenFormat", () => {
  test("空白を含まない表示 ASCII だけを管理トークンとして認める", () => {
    expect(isAdminTokenFormat("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isAdminTokenFormat("!x~".repeat(11))).toBe(true);
    expect(isAdminTokenFormat("13572468")).toBe(true);

    expect(isAdminTokenFormat("")).toBe(false);
    expect(isAdminTokenFormat("1234567")).toBe(false);
    expect(isAdminTokenFormat(undefined)).toBe(false);
    expect(isAdminTokenFormat(null)).toBe(false);
    expect(isAdminTokenFormat("0123456789abcdef 0123456789abcdef")).toBe(false);
    expect(isAdminTokenFormat("0123456789abcdef0123456789abcdef ")).toBe(false);
    expect(isAdminTokenFormat("0123456789abcdef\t0123456789abcdef")).toBe(false);
    expect(isAdminTokenFormat("é123456789abcdef0123456789abcdef")).toBe(false);
    expect(isAdminTokenFormat("0123456789abcdef0123456789abcdef\n")).toBe(false);
  });
});

describe("isTrivialToken", () => {
  test("同じ文字の繰り返しと連番は弾く", () => {
    expect(isTrivialToken("00000000")).toBe(true);
    expect(isTrivialToken("aaaaaaaaaaaaaaaa")).toBe(true);
    expect(isTrivialToken("12345678")).toBe(true);
    expect(isTrivialToken("87654321")).toBe(true);
    expect(isTrivialToken("abcdefgh")).toBe(true);
  });

  test("乱数由来の値や部分的な連番は弾かない", () => {
    expect(isTrivialToken("13572468")).toBe(false);
    expect(isTrivialToken("24681357")).toBe(false);
    expect(isTrivialToken("test-admin-token-0123456789abcdef")).toBe(false);
    expect(isTrivialToken("recovery-token-0123456789abcdef0123456789")).toBe(false);
  });
});
