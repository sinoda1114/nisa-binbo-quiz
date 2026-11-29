export const NICKNAME_MAX = 12;
/** 見た目の 1 文字に含めてよいコードポイント数（家族の絵文字の肌色つきで 11）。結合文字の大量の重ね書きを防ぐ */
const CODE_POINTS_PER_GRAPHEME_MAX = 11;

export type NicknameResult =
  | { ok: true; nickname: string; nameKey: string }
  | { ok: false; reason: "empty" | "too-long" | "invalid-char" };

/** 異体字セレクタ（\uFE00–FE0F, \u{E0100}–\u{E01EF}）。見た目をほぼ変えないので、照合キーからは取り除く */
const VARIATION_SELECTORS = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;

/**
 * Unicode が正式に定めた絵文字（RGI_Emoji。家族の絵文字・肌色つき・旗の絵文字を含む）の 1 文字全体に当たる。
 * ゼロ幅接合子やタグ文字は、この中にあるときだけ正しい使い方として認める。
 */
const WHOLE_RGI_EMOJI = /^\p{RGI_Emoji}$/v;

/**
 * 入力の長さの打ち切り（UTF-16 の単位）。中身の処理（正規表現・正規化）の前に、極端に長い入力を弾く。
 * 見た目 12 文字 × 1 文字 11 コードポイント × 補助平面 2 単位 = 264 に、前後の空白の余裕を足した値。
 */
const RAW_LENGTH_MAX = 512;

/** 異体字セレクタ \uFE0F（または肌色の修飾）が続いていない絵文字の位置。キーキャップの基底文字（数字・#・*）も含む */
const PICTOGRAPH_WITHOUT_VS = /(?:\p{Extended_Pictographic}|[0-9#*](?=\u20E3))(?![\uFE0F\u{1F3FB}-\u{1F3FF}])/gu;

/** 1 文字に含まれる絵文字の数の上限（補う位置の組み合わせを試す回数を抑える） */
const PICTOGRAPHS_PER_GRAPHEME_MAX = 4;

/**
 * 禁止する文字。制御文字（Cc）、書式文字（Cf。正式な絵文字の中のものを除く）、点字の空白（\u2800）、
 * 半角スペース・全角スペース以外の空白と改行（Z。\u00A0・\u2028・\u2029 など）、
 * 表示されない前提の文字（Default_Ignorable_Code_Point。異体字セレクタだけは許して照合キーから除く）。
 * ゼロ幅非接合子（\u200C）も Cf として禁止する（日本のイベントで必要になる場面がないため）。
 */
const FORBIDDEN = /[\p{Cc}\p{Cf}\u2800]|(?![ \u3000])\p{Z}|(?![\uFE00-\uFE0F\u{E0100}-\u{E01EF}])\p{Default_Ignorable_Code_Point}/u;

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

function graphemes(s: string): string[] {
  return Array.from(segmenter.segment(s), (g) => g.segment);
}

/** 絵文字の形を指定する異体字セレクタ \uFE0F。正式な絵文字を探すときだけ取り除く（文字の形を指定する \uFE0E は残す） */
const EMOJI_PRESENTATION = /\uFE0F/gu;

/**
 * 正式な絵文字なら、その正式な形を返す（そうでなければ null）。
 * \uFE0F の付け方の揺れ（省いた・余分に付けた）を吸収するため、いったん全部取り除き、
 * 絵文字の後ろに \uFE0F を補う位置の組み合わせを全部試して RGI_Emoji 全体に当たる形を探す（補わない形も含む）。
 */
function canonicalEmoji(g: string): string | null {
  if (WHOLE_RGI_EMOJI.test(g)) return g;
  const bare = g.replace(EMOJI_PRESENTATION, "");
  const positions = Array.from(bare.matchAll(PICTOGRAPH_WITHOUT_VS), (m) => (m.index ?? 0) + m[0].length);
  if (positions.length > PICTOGRAPHS_PER_GRAPHEME_MAX) return null;
  for (let mask = 0; mask < 1 << positions.length; mask++) {
    let filled = bare;
    for (let i = positions.length - 1; i >= 0; i--) {
      if (mask & (1 << i)) filled = filled.slice(0, positions[i]) + "\uFE0F" + filled.slice(positions[i]);
    }
    if (WHOLE_RGI_EMOJI.test(filled)) return filled;
  }
  return null;
}

/** 1 文字のコードポイント数が上限を超えるか */
function hasOverlongGrapheme(chars: readonly string[]): boolean {
  return chars.some((g) => Array.from(g).length > CODE_POINTS_PER_GRAPHEME_MAX);
}

/** 大文字小文字の同一視。toUpperCase → toLowerCase のあと、語末のシグマ ς を σ に、ß（大文字 ẞ の小文字）を ss に揃える */
function foldCase(s: string): string {
  return s.toUpperCase().toLowerCase().replace(/ς/g, "σ").replace(/ß/g, "ss");
}

export function parseNickname(raw: unknown): NicknameResult {
  if (typeof raw !== "string") return { ok: false, reason: "empty" };
  if (raw.length > RAW_LENGTH_MAX) return { ok: false, reason: "too-long" };
  const rawChars = graphemes(raw);
  // 重い判定（正式な絵文字の照合）の前に、1 文字のコードポイント数と文字数をおおまかに確かめる
  if (hasOverlongGrapheme(rawChars)) return { ok: false, reason: "too-long" };
  if (graphemes(raw.trim()).length > RAW_LENGTH_MAX / 2) return { ok: false, reason: "too-long" };
  // 前後の空白を取り除く前に、1 文字ずつ検査する（前後の改行やタブを黙って受け入れない）。
  // 禁止文字か \uFE0F を含む文字は、正式な絵文字かを確かめ、表示名もその正式な形にそろえる
  const checked: string[] = [];
  for (const g of rawChars) {
    const isForbidden = FORBIDDEN.test(g);
    if (!isForbidden && !g.includes("\uFE0F")) {
      checked.push(g);
      continue;
    }
    const emoji = canonicalEmoji(g);
    if (emoji === null && isForbidden) return { ok: false, reason: "invalid-char" };
    checked.push(emoji ?? g);
  }
  const nickname = checked.join("").normalize("NFC").trim();
  if (nickname.length === 0) return { ok: false, reason: "empty" };
  // NFC で結合文字が分かれて増えることがあるので、正規化した表示名でも確かめる
  const chars = graphemes(nickname);
  if (chars.length > NICKNAME_MAX || hasOverlongGrapheme(chars)) return { ok: false, reason: "too-long" };
  // NFKC で全角英数・半角カナをそろえ、大文字小文字を同一視する。絵文字のゼロ幅接合子は残す（別の名前として扱う）
  const nameKey = foldCase(nickname.replace(VARIATION_SELECTORS, "").normalize("NFKC").trim());
  if (nameKey.length === 0) return { ok: false, reason: "empty" };
  return { ok: true, nickname, nameKey };
}

export type JoinDecision = "new" | "rejoin" | "taken";

/**
 * 同じ名前の参加者がいれば、その人が完走しているかで再入場か使用中かを決める（F-01, F-12）。
 * 再入場を明示すれば名前だけで入れるので、名前を知っている他人も入れる。身内のイベントなので割り切る（2026-11-28 運営判断）。
 */
export function decideJoin(existing: { finished: boolean } | undefined): JoinDecision {
  if (!existing) return "new";
  return existing.finished ? "taken" : "rejoin";
}
