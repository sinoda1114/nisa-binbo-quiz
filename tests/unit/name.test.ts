import { describe, expect, test } from "vitest";
import { decideJoin, parseNickname } from "../../src/worker/name";

describe("parseNickname", () => {
  test("前後の空白を除いた表示名と、正規化した照合キーを返す", () => {
    expect(parseNickname("  Taro ")).toEqual({ ok: true, nickname: "Taro", nameKey: "taro" });
  });

  test("全角英数と半角英数、大文字と小文字は同じ照合キー", () => {
    const a = parseNickname("ＴＡＲＯ１");
    const b = parseNickname("taro1");
    expect(a.ok && b.ok && a.nameKey === b.nameKey).toBe(true);
  });

  test("半角カナと全角カナは同じ照合キー", () => {
    const a = parseNickname("ﾀﾛｳ");
    const b = parseNickname("タロウ");
    expect(a.ok && b.ok && a.nameKey === b.nameKey).toBe(true);
  });

  test("ギリシャ文字の語末のシグマも大文字小文字を同一視する", () => {
    const a = parseNickname("ΟΣ");
    const b = parseNickname("οσ");
    expect(a.ok && b.ok && a.nameKey === b.nameKey).toBe(true);
  });

  test("ドイツ語の ß と大文字の ẞ、ss は同じ照合キー", () => {
    const keys = ["Straße", "STRA\u1E9EE", "strasse"].map((n) => {
      const r = parseNickname(n);
      return r.ok ? r.nameKey : null;
    });
    expect(new Set(keys).size).toBe(1);
  });

  test("全角スペースと半角スペースは使える", () => {
    expect(parseNickname("たろう　さん").ok).toBe(true);
    expect(parseNickname("taro san").ok).toBe(true);
  });

  test("極端に長い入力は中身を処理する前に長すぎとして不可", () => {
    expect(parseNickname("a".repeat(100_000))).toEqual({ ok: false, reason: "too-long" });
  });

  test("異体字セレクタを混ぜても同じ照合キーになる", () => {
    const a = parseNickname("Taro\uFE0F");
    expect(a.ok && a.nameKey).toBe("taro");
  });

  test.each([
    ["ゼロ幅スペース", "ta\u200Bro"],
    ["結合書記素接合子", "Ta\u034Fro"],
    ["絵文字の間にないゼロ幅接合子", "Ta\u200Dro"],
    ["ゼロ幅非接合子", "Ta\u200Cro"],
    ["モンゴル文字の異体字セレクタ", "Taro\u180B"],
    ["クメール文字の見えない母音", "Taro\u17B4"],
    ["ハングルの埋め字", "Taro\u3164"],
    ["半角ハングルの埋め字", "Ta\uFFA0ro"],
    ["点字の空白", "\u2800"],
    ["旗の絵文字以外に置いたタグ文字", "Taro\u{E0067}"],
    ["前後の改行", "taro\n"],
    ["前後のタブ", "\ttaro"],
    ["途中の改行", "ta\nro"],
    ["途中の行区切り", "ta\u2028ro"],
    ["前後の段落区切り", "\u2029taro"],
    ["ノーブレークスペース", "ta\u00A0ro"],
    ["絵文字として成り立たないゼロ幅接合子のつなぎ", "\u{1F431}\u200D\u{1F436}"],
  ])("%s は不可", (_label, raw) => {
    expect(parseNickname(raw)).toEqual({ ok: false, reason: "invalid-char" });
  });

  test("異体字セレクタだけの名前は空として不可", () => {
    expect(parseNickname("\uFE0F")).toEqual({ ok: false, reason: "empty" });
  });

  test("ゼロ幅接合子でつないだ絵文字、異体字セレクタつきの絵文字、旗の絵文字は使える", () => {
    expect(parseNickname("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}").ok).toBe(true);
    expect(parseNickname("❤\uFE0Fたろう").ok).toBe(true);
    expect(parseNickname("\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}").ok).toBe(true);
  });

  test("異体字セレクタを省いた絵文字の並びも使え、省かない形と同じ照合キーになる", () => {
    const full = parseNickname("\u{1F3F3}\uFE0F\u200D\u{1F308}");
    const short = parseNickname("\u{1F3F3}\u200D\u{1F308}");
    expect(full.ok && short.ok && full.nameKey === short.nameKey).toBe(true);
    expect(parseNickname("\u2764\u200D\u{1F525}").ok).toBe(true);
  });

  test("正式な絵文字の末尾に異体字セレクタが余分に付いていても使え、付かない形と同じ照合キー", () => {
    const extra = parseNickname("\u{1F469}\u200D\u{1F4BB}\uFE0F");
    const plain = parseNickname("\u{1F469}\u200D\u{1F4BB}");
    expect(extra.ok && plain.ok && extra.nameKey === plain.nameKey).toBe(true);
  });

  test("異体字セレクタを省いた絵文字は、表示名を正式な形にそろえる", () => {
    const r = parseNickname("\u{1F3F3}\u200D\u{1F308}");
    expect(r.ok && r.nickname).toBe("\u{1F3F3}\uFE0F\u200D\u{1F308}");
  });

  test("NFC で結合文字が増えて 1 文字 11 コードポイントを超える名前は不可", () => {
    expect(parseNickname("0" + "\u0344".repeat(6))).toEqual({ ok: false, reason: "too-long" });
  });

  test("肌色つきの握手の末尾に異体字セレクタが余分に付いていても使える", () => {
    const r = parseNickname("\u{1FAF1}\u{1F3FF}\u200D\u{1FAF2}\u{1F3FB}\uFE0F");
    expect(r.ok && r.nickname).toBe("\u{1FAF1}\u{1F3FF}\u200D\u{1FAF2}\u{1F3FB}");
  });

  test("文字の形を指定する異体字セレクタ U+FE0E を付けた絵文字の並びは、絵文字の形に書き換えずに不可", () => {
    expect(parseNickname("\u{1F3F3}\uFE0E\u200D\u{1F308}")).toEqual({ ok: false, reason: "invalid-char" });
  });

  test("禁止文字を含まない絵文字の余分な異体字セレクタも、表示名では正式な形にそろえる", () => {
    const r = parseNickname("\u{1F600}\uFE0F");
    expect(r.ok && r.nickname).toBe("\u{1F600}");
  });

  test("前後の空白が多くても、取り除いた表示名が 12 文字以内なら使える", () => {
    expect(parseNickname(" ".repeat(256) + "葵")).toMatchObject({ ok: true, nickname: "葵" });
  });

  test("余分な異体字セレクタが付いたキーキャップの絵文字も、表示名を正式な形にそろえる", () => {
    const r = parseNickname("1\uFE0F\uFE0F\u20E3");
    expect(r.ok && r.nickname).toBe("1\uFE0F\u20E3");
  });

  test("異体字セレクタを省いたキスの絵文字（絵文字 4 個）は使える", () => {
    expect(parseNickname("\u{1F469}\u200D\u2764\u200D\u{1F48B}\u200D\u{1F468}").ok).toBe(true);
  });

  test("絵文字 5 個をゼロ幅接合子でつないだ並びは不可", () => {
    const s = Array(5).fill("\u{1F3F3}").join("\u200D");
    expect(parseNickname(s)).toEqual({ ok: false, reason: "invalid-char" });
  });

  test("見た目 12 文字・1 文字 11 コードポイントの名前は、UTF-16 で 256 を超えても使える", () => {
    const g = "\u{1D158}" + "\u{1D165}".repeat(10);
    expect(Array.from(g)).toHaveLength(11);
    expect(g.repeat(12).length).toBeGreaterThan(256);
    expect(parseNickname(g.repeat(12)).ok).toBe(true);
  });

  test("ゼロ幅接合子でつないだ絵文字と、つながない絵文字は別の名前", () => {
    const joined = parseNickname("\u{1F469}\u200D\u{1F4BB}");
    const separate = parseNickname("\u{1F469}\u{1F4BB}");
    expect(joined.ok && separate.ok && joined.nameKey !== separate.nameKey).toBe(true);
  });

  test("空・空白だけは不可", () => {
    expect(parseNickname("   ")).toEqual({ ok: false, reason: "empty" });
  });

  test("12 文字までは可、13 文字は不可（見た目の 1 文字を 1 文字と数える）", () => {
    expect(parseNickname("あ".repeat(12)).ok).toBe(true);
    expect(parseNickname("あ".repeat(13))).toEqual({ ok: false, reason: "too-long" });
    expect(parseNickname("\u{1F44D}\u{1F3FD}".repeat(12)).ok).toBe(true);
    expect(parseNickname("\u{1F44D}\u{1F3FD}".repeat(13))).toEqual({ ok: false, reason: "too-long" });
  });

  test("家族の絵文字（7 コードポイント）を 12 個まで使える", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
    expect(parseNickname(family.repeat(12)).ok).toBe(true);
  });

  test("結合文字を大量に重ねた 1 文字は長すぎとして不可", () => {
    expect(parseNickname("a" + "\u0301".repeat(20))).toEqual({ ok: false, reason: "too-long" });
  });

  test("文字列以外は不可", () => {
    expect(parseNickname(123)).toEqual({ ok: false, reason: "empty" });
  });
});

describe("decideJoin", () => {
  test("未使用の名前は新規", () => {
    expect(decideJoin(undefined)).toBe("new");
  });
  test("未完走の人の名前は再入場", () => {
    expect(decideJoin({ finished: false })).toBe("rejoin");
  });
  test("完走した人の名前は使用中", () => {
    expect(decideJoin({ finished: true })).toBe("taken");
  });
});
