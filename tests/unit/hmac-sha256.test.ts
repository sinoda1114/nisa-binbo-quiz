import { describe, expect, test } from "vitest";
import { hmacSha256, sha256 } from "../../src/worker/hmac-sha256";

function hex(data: Uint8Array): string {
  return [...data].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("sha256", () => {
  test("空文字列と abc は既知の値に一致する", () => {
    const enc = new TextEncoder();
    expect(hex(sha256(enc.encode("")))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(hex(sha256(enc.encode("abc")))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("長い入力（複数ブロック）が Web Crypto と一致する", async () => {
    const enc = new TextEncoder();
    const data = enc.encode("あいうえお".repeat(200));
    const expected = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    expect(hex(sha256(data))).toBe(hex(expected));
  });
});

describe("hmacSha256", () => {
  test("RFC 4231 のテストケース 1", () => {
    const key = new Uint8Array(20).fill(0x0b);
    const msg = new TextEncoder().encode("Hi There");
    expect(hex(hmacSha256(key, msg))).toBe("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  });

  test("RFC 4231 のテストケース 2（Jefe）", () => {
    const key = new TextEncoder().encode("Jefe");
    const msg = new TextEncoder().encode("what do ya want for nothing?");
    expect(hex(hmacSha256(key, msg))).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  });

  test("長い鍵（ブロックサイズ超過）が Web Crypto と一致する", async () => {
    const enc = new TextEncoder();
    const key = enc.encode("x".repeat(100));
    const msg = enc.encode("message");
    const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, msg));
    expect(hex(hmacSha256(key, msg))).toBe(hex(expected));
  });

  test("シャッフルで使う形（秘密・pid:qid）が Web Crypto と一致する", async () => {
    const enc = new TextEncoder();
    for (const [secret, msg] of [
      ["shuffle-secret-0123456789abcdef0123", "pid-1:q1"],
      ["shuffle-secret-0123456789abcdef0123", "550e8400-e29b-41d4-a716-446655440000:q10"],
      ["another-secret-0123456789abcdef-0123", "pid-1:practice"],
    ]) {
      const key = enc.encode(secret);
      const data = enc.encode(msg);
      const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const expected = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, data));
      expect(hex(hmacSha256(key, data))).toBe(hex(expected));
    }
  });
});
