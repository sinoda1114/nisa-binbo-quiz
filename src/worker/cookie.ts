/** pid を HMAC-SHA256 で署名した Cookie の値。形式は `<pid>.<base64url 署名>`。 */

const encoder = new TextEncoder();

function toBase64Url(bytes: ArrayBuffer): string {
  let bin = "";
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export const MIN_SECRET_LENGTH = 32;

function importKey(secret: string): Promise<CryptoKey> {
  if (secret.length < MIN_SECRET_LENGTH) {
    return Promise.reject(new Error(`COOKIE_SECRET must be at least ${MIN_SECRET_LENGTH} characters`));
  }
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

const PID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;


export async function hmacSha256Hex(value: string, secret: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await importKey(secret), encoder.encode(value));
  return [...new Uint8Array(sig)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}


export async function signPid(pid: string, secret: string): Promise<string> {
  if (!PID_PATTERN.test(pid)) throw new Error("pid must be a lowercase UUID");
  const sig = await crypto.subtle.sign("HMAC", await importKey(secret), encoder.encode(pid));
  return `${pid}.${toBase64Url(sig)}`;
}

/** 署名が正しければ pid を返す。改ざん・形式不正は null。比較は crypto.subtle.verify（定数時間）に任せる。 */
export async function verifyPid(value: string | undefined, secret: string): Promise<string | null> {
  const key = await importKey(secret);
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [pid, sigText] = parts;
  // 署名するときだけでなく確かめる側でも UUID に限る。同じ鍵で別の用途に作った値を参加者の Cookie として流用できないようにする
  if (!pid || !PID_PATTERN.test(pid)) return null;
  const sig = fromBase64Url(sigText);
  // 表記を 1 通りに限る（最後の文字の捨てられるビットだけ違う別表記を受け付けない）
  if (!sig || toBase64Url(sig.buffer) !== sigText) return null;
  const valid = await crypto.subtle.verify("HMAC", key, sig, encoder.encode(pid));
  return valid ? pid : null;
}
