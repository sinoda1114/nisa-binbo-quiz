import { describe, expect, test } from "vitest";
import { signPid, verifyPid } from "../../src/worker/cookie";

const secret = "test-secret-0123456789abcdef-0123456";
const pid = "3f1c2b9e-6d1a-4c7e-9a52-1b2c3d4e5f60";

describe("cookie", () => {
  test("署名した値は検証で元の pid に戻る", async () => {
    expect(await verifyPid(await signPid(pid, secret), secret)).toBe(pid);
  });

  test("pid を書き換えると無効", async () => {
    const signed = await signPid(pid, secret);
    const forged = signed.replace(pid, "00000000-0000-4000-8000-000000000000");
    expect(await verifyPid(forged, secret)).toBeNull();
  });

  test("署名を書き換えると無効", async () => {
    const signed = await signPid(pid, secret);
    const mid = pid.length + 10;
    const swapped = signed[mid] === "A" ? "B" : "A";
    expect(await verifyPid(signed.slice(0, mid) + swapped + signed.slice(mid + 1), secret)).toBeNull();
  });

  test("署名の最後の文字の捨てられるビットだけを変えた別表記も無効（表記は 1 通りだけ）", async () => {
    const signed = await signPid(pid, secret);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const i = alphabet.indexOf(signed.at(-1)!);
    const alias = alphabet[(i & ~3) | ((i + 1) & 3)];
    expect(await verifyPid(signed.slice(0, -1) + alias, secret)).toBeNull();
  });

  test("別の鍵で署名したものは無効", async () => {
    expect(await verifyPid(await signPid(pid, "other-secret-0123456789abcdefghij"), secret)).toBeNull();
  });

  test("鍵が 32 文字未満なら署名も検証も例外にする（設定ミスで弱い鍵を使わない）", async () => {
    await expect(signPid(pid, "short")).rejects.toThrow();
    await expect(verifyPid("a.b", "short")).rejects.toThrow();
  });

  test("UUID の形でない pid は署名しない（区切りの . を含む値で壊れた Cookie を作らない）", async () => {
    await expect(signPid("a.b", secret)).rejects.toThrow();
  });

  test.each([undefined, "", "no-dot", ".", "abc.", ".abc", "a.b.c", "abc.!!!"])("壊れた値 %s は無効", async (v) => {
    expect(await verifyPid(v, secret)).toBeNull();
  });
});
