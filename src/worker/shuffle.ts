import { MIN_SECRET_LENGTH } from "./cookie";

/** 種つきの擬似乱数（mulberry32）。0 以上 1 未満を返す関数。 */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 32 bit の種から並び順を作る（フィッシャー–イェーツ）。order[i] は「画面の i 番目に出す元の選択肢の番号」。 */
export function orderFromSeed(seed: number, length: number): number[] {
  const rand = mulberry32(seed >>> 0);
  const order = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/**
 * 参加者ごとの選択肢の並び順。種は HMAC-SHA256(secret, `${pid}:${qid}`) なので、
 * 同じ参加者・同じ問題なら必ず同じ並びになり、鍵を知らない参加者には計算できない。
 */
export async function shuffleOrder(secret: string, pid: string, qid: string, length: number): Promise<number[]> {
  if (pid.includes(":")) throw new Error("pid must not contain ':'");
  if (secret.length < MIN_SECRET_LENGTH) throw new Error(`SHUFFLE_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const mac = new DataView(await crypto.subtle.sign("HMAC", key, enc.encode(`${pid}:${qid}`)));
  return orderFromSeed(mac.getUint32(0), length);
}

export function applyOrder<T>(items: readonly T[], order: readonly number[]): T[] {
  return order.map((i) => items[i]);
}
