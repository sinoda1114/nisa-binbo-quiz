export const NICKNAME_MAX = 12;
/** 見た目の 1 文字に含めてよいコードポイント数（家族の絵文字の肌色つきで 11）。結合文字の大量の重ね書きを防ぐ */
const CODE_POINTS_PER_GRAPHEME_MAX = 11;

export type NicknameResult =
  | { ok: true; nickname: string; nameKey: string }
  | { ok: false; reason: "empty" | "too-long" | "invalid-char" };

/** 異体字セレクタ（\uFE00–FE0F, \u{E0100}–\u{E01EF}）。見た目をほぼ変えないので、照合キーからは取り除く */
const VARIATION_SELECTORS = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;

/** 絵文字どうしの間にあるゼロ幅接合子（家族の絵文字など）。正しい使い方なので検査の前に除いて考える */
const EMOJI_ZWJ = /(?<=\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?)\u200D(?=\p{Extended_Pictographic})/gu;

/** 旗の絵文字（🏴 + タグ文字 + 終端）。正しい使い方なので検査の前に除いて考える */
const FLAG_TAG_SEQUENCE = /\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}/gu;

/**
 * 禁止する文字。制御文字（Cc）、書式文字（Cf。上の 2 つの正しい使い方を除く）、点字の空白（\u2800）、
 * 表示されない前提の文字（Default_Ignorable_Code_Point。異体字セレクタだけは許して照合キーから除く）。
 * ゼロ幅非接合子（\u200C）も Cf として禁止する（日本のイベントで必要になる場面がないため）。
 */
const FORBIDDEN = /[\p{Cc}\p{Cf}\u2800]|(?![\uFE00-\uFE0F\u{E0100}-\u{E01EF}])\p{Default_Ignorable_Code_Point}/u;

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

function graphemes(s: string): string[] {
  return Array.from(segmenter.segment(s), (g) => g.segment);
}

/** 大文字小文字の同一視。toUpperCase → toLowerCase で ß なども揃え、語末のシグマ ς を σ に揃える */
function foldCase(s: string): string {
  return s.toUpperCase().toLowerCase().replace(/ς/g, "σ");
}

export function parseNickname(raw: unknown): NicknameResult {
  if (typeof raw !== "string") return { ok: false, reason: "empty" };
  // 前後の空白を取り除く前に検査する（前後の改行やタブを黙って受け入れない）
  const withoutValidSequences = raw.replace(FLAG_TAG_SEQUENCE, "").replace(EMOJI_ZWJ, "");
  if (FORBIDDEN.test(withoutValidSequences)) return { ok: false, reason: "invalid-char" };
  const nickname = raw.normalize("NFC").trim();
  if (nickname.length === 0) return { ok: false, reason: "empty" };
  const chars = graphemes(nickname);
  if (chars.length > NICKNAME_MAX || chars.some((g) => Array.from(g).length > CODE_POINTS_PER_GRAPHEME_MAX)) {
    return { ok: false, reason: "too-long" };
  }
  // NFKC で全角英数・半角カナをそろえ、大文字小文字を同一視する。絵文字のゼロ幅接合子は残す（別の名前として扱う）
  const nameKey = foldCase(nickname.replace(VARIATION_SELECTORS, "").normalize("NFKC").trim());
  if (nameKey.length === 0) return { ok: false, reason: "empty" };
  return { ok: true, nickname, nameKey };
}

export type JoinDecision = "new" | "rejoin" | "taken";

/**
 * 同じ名前の参加者がいれば、その人が完走しているかで再入場か使用中かを決める（F-01, F-12）。
 * 名前だけで再入場できるので、名前を知っている他人も入れる。身内のイベントなので割り切る（2026-11-28 運営判断）。
 */
export function decideJoin(existing: { finished: boolean } | undefined): JoinDecision {
  if (!existing) return "new";
  return existing.finished ? "taken" : "rejoin";
}
