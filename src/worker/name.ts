export const NICKNAME_MAX = 12;

export type NicknameResult =
  | { ok: true; nickname: string; nameKey: string }
  | { ok: false; reason: "empty" | "too-long" | "invalid-char" };

/** 制御文字（Cc）と、ゼロ幅文字などの書式文字（Cf）。重複判定のすり抜けを防ぐ。 */
const FORBIDDEN = /[\p{Cc}\p{Cf}]/u;

export function parseNickname(raw: unknown): NicknameResult {
  if (typeof raw !== "string") return { ok: false, reason: "empty" };
  const nickname = raw.normalize("NFC").trim();
  if (nickname.length === 0) return { ok: false, reason: "empty" };
  if (FORBIDDEN.test(nickname)) return { ok: false, reason: "invalid-char" };
  if (Array.from(nickname).length > NICKNAME_MAX) return { ok: false, reason: "too-long" };
  // NFKC で全角英数・半角カナをそろえ、大文字小文字を同一視する
  const nameKey = nickname.normalize("NFKC").trim().toLowerCase();
  return { ok: true, nickname, nameKey };
}

export type JoinDecision = "new" | "rejoin" | "taken";

/** 同じ名前の参加者がいれば、その人が完走しているかで再入場か使用中かを決める（F-01, F-12）。 */
export function decideJoin(existing: { finished: boolean } | undefined): JoinDecision {
  if (!existing) return "new";
  return existing.finished ? "taken" : "rejoin";
}
