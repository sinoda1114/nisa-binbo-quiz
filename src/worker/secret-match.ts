import { MIN_SECRET_LENGTH } from "./cookie";

const encoder = new TextEncoder();

/** Workers 独自の定数時間比較。tsconfig に DOM の型も入っているため、型を補う */
type WorkersSubtle = SubtleCrypto & { timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean };

/**
 * 送られた値が秘密の値（管理トークン・参加コード）と同じかを定数時間で比べる。
 * 長さの違いも漏らさないよう、両方を SHA-256 にかけてから比べる。設定された値が短すぎるときは、設定ミスとして例外にする。
 */
export async function matchesSecret(given: string | undefined, expected: string, name: string, minLength = MIN_SECRET_LENGTH): Promise<boolean> {
  if (expected.length < minLength) throw new Error(`${name} must be at least ${minLength} characters`);
  if (!given) return false;
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(given)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return (crypto.subtle as WorkersSubtle).timingSafeEqual(a, b);
}
