/** 文字列から 32 bit の種を作る（FNV-1a）。 */
function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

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

/**
 * 選択肢の並び順を返す。order[i] は「画面の i 番目に出す元の選択肢の番号」。
 * シードは `${pid}:${qid}` を想定し、同じシードなら必ず同じ並びになる。
 */
export function shuffleOrder(seed: string, length: number): number[] {
  const rand = mulberry32(hashSeed(seed));
  const order = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function applyOrder<T>(items: readonly T[], order: readonly number[]): T[] {
  return order.map((i) => items[i]);
}
