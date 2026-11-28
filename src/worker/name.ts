export const NICKNAME_MAX = 12;
/** 見た目の文字数とは別に、コードポイント数の上限も設ける（結合文字を大量に重ねる入力を防ぐ） */
const CODE_POINT_MAX = 48;

export type NicknameResult =
  | { ok: true; nickname: string; nameKey: string }
  | { ok: false; reason: "empty" | "too-long" | "invalid-char" };

/**
 * 照合キーから取り除く、見た目を変えない文字。
 * 異体字セレクタ（U+FE00–FE0F, U+E0100–E01EF）、結合書記素接合子（U+034F）、ゼロ幅接合子（U+200D）。
 * 絵文字では普通に使われるので、禁止せずに照合キーから外して重複判定をすり抜けられないようにする。
 */
const IGNORABLE = /[︀-️\u{E0100}-\u{E01EF}͏‍]/gu;

/**
 * 禁止する文字。制御文字（Cc）、ゼロ幅接合子以外の書式文字（Cf）、
 * 空白に見えるハングルの埋め字（U+115F, U+1160, U+3164, U+FFA0）と点字の空白（U+2800）。
 */
const FORBIDDEN = /[\p{Cc}ᅟᅠㅤﾠ⠀]|(?!‍)\p{Cf}/u;

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

function graphemeLength(s: string): number {
  let n = 0;
  for (const _ of segmenter.segment(s)) n++;
  return n;
}

export function parseNickname(raw: unknown): NicknameResult {
  if (typeof raw !== "string") return { ok: false, reason: "empty" };
  // 前後の空白を取り除く前に検査する（前後の改行やタブを黙って受け入れない）
  if (FORBIDDEN.test(raw)) return { ok: false, reason: "invalid-char" };
  const nickname = raw.normalize("NFC").trim();
  if (nickname.length === 0) return { ok: false, reason: "empty" };
  if (graphemeLength(nickname) > NICKNAME_MAX || Array.from(nickname).length > CODE_POINT_MAX) {
    return { ok: false, reason: "too-long" };
  }
  // NFKC で全角英数・半角カナをそろえ、大文字小文字を同一視する
  const nameKey = nickname.replace(IGNORABLE, "").normalize("NFKC").trim().toLowerCase();
  if (nameKey.length === 0) return { ok: false, reason: "empty" };
  return { ok: true, nickname, nameKey };
}

export type JoinDecision = "new" | "rejoin" | "taken";

/** 同じ名前の参加者がいれば、その人が完走しているかで再入場か使用中かを決める（F-01, F-12）。 */
export function decideJoin(existing: { finished: boolean } | undefined): JoinDecision {
  if (!existing) return "new";
  return existing.finished ? "taken" : "rejoin";
}
