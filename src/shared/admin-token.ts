const ADMIN_TOKEN_FORMAT = /^[\x21-\x7E]+$/;

/** 管理トークンの最短長。短い値を使う場合でも、8桁未満は総当たりの費用が低すぎるため拒否する */
export const ADMIN_TOKEN_MIN_LENGTH = 8;

/** この長さ以上の管理トークンなら、オンライン総当たりを現実的でないとして PIN のロックをかけない */
export const ADMIN_TOKEN_UNTHROTTLED_LENGTH = 32;

export function isAdminTokenFormat(token: unknown): boolean {
  return typeof token === "string" && token.length >= ADMIN_TOKEN_MIN_LENGTH && ADMIN_TOKEN_FORMAT.test(token);
}

/** 連番や同じ文字の繰り返しだけの値か。試行の上限があっても最初の数百候補に入るため、設定検査で弾く */
export function isTrivialToken(token: string): boolean {
  if (new Set(token).size === 1) return true;
  const codes = [...token].map((ch) => ch.codePointAt(0) ?? 0);
  const ascending = codes.every((code, i) => i === 0 || code === codes[i - 1] + 1);
  const descending = codes.every((code, i) => i === 0 || code === codes[i - 1] - 1);
  return ascending || descending;
}
