import { describe, expect, test } from "vitest";
import { decideJoin, parseNickname } from "../../src/worker/name";

describe("parseNickname", () => {
  test("前後の空白を除いた表示名と、正規化した照合キーを返す", () => {
    expect(parseNickname("  Taro ")).toEqual({ ok: true, nickname: "Taro", nameKey: "taro" });
  });

  test("全角英数と半角英数、大文字と小文字は同じ照合キー", () => {
    const a = parseNickname("ＴＡＲＯ１");
    const b = parseNickname("taro1");
    expect(a.ok && b.ok && a.nameKey === b.nameKey).toBe(true);
  });

  test("半角カナと全角カナは同じ照合キー", () => {
    const a = parseNickname("ﾀﾛｳ");
    const b = parseNickname("タロウ");
    expect(a.ok && b.ok && a.nameKey === b.nameKey).toBe(true);
  });

  test("ゼロ幅文字を混ぜて重複判定をすり抜けられない", () => {
    expect(parseNickname("ta​ro")).toEqual({ ok: false, reason: "invalid-char" });
  });

  test("空・空白だけは不可", () => {
    expect(parseNickname("   ")).toEqual({ ok: false, reason: "empty" });
  });

  test("12 文字までは可、13 文字は不可（絵文字は 1 文字と数える）", () => {
    expect(parseNickname("あ".repeat(12)).ok).toBe(true);
    expect(parseNickname("あ".repeat(13))).toEqual({ ok: false, reason: "too-long" });
    expect(parseNickname("😀".repeat(12)).ok).toBe(true);
  });

  test("制御文字は不可", () => {
    expect(parseNickname("ta\nro")).toEqual({ ok: false, reason: "invalid-char" });
  });

  test("文字列以外は不可", () => {
    expect(parseNickname(123)).toEqual({ ok: false, reason: "empty" });
  });
});

describe("decideJoin", () => {
  test("未使用の名前は新規", () => {
    expect(decideJoin(undefined)).toBe("new");
  });
  test("未完走の人の名前は再入場", () => {
    expect(decideJoin({ finished: false })).toBe("rejoin");
  });
  test("完走した人の名前は使用中", () => {
    expect(decideJoin({ finished: true })).toBe("taken");
  });
});
