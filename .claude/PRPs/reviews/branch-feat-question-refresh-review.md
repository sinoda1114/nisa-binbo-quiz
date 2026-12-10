# コードレビュー: feat/question-refresh（origin/main...HEAD）

**レビュー日**: 2026-12-10
**対象**: origin/main...HEAD のコミット済み差分（21 ファイル、+927 / -35）
**PR**: 未作成（`gh pr list --head feat/question-refresh` が空）
**判定**: APPROVE with comments（CRITICAL / HIGH なし）

## 概要

判定画面に解説の図 6 種を足し、第 8 問をピケティから純金融資産の層の問題へ入れ替える変更です。
「正解に触れる数値はサーバーが判定の応答でだけ返す」という分担が型（`ExplanationFigureData`）と
テストの両方で守られており、クライアントバンドルに正解データの混入がないことを実測で確認しました。
残る指摘はすべて MEDIUM 以下で、データの二重管理・コントラスト・入力検証の穴が中心です。

## 検証したこと（番号付き）

1. `grep -c "79.43\|10.35\|888.8\|125.8\|20.315" dist/client/assets/*.js` → **0 件**。正解データのバンドル混入なし。
2. `validateQuestions` のプロトタイプ経由すり抜けを `npx tsx` で実証（下記 M-1）。
3. 第 4 問の図データの JSON サイズを実測 → **1,394 bytes**。
4. `TSUMITATE_VALUES_MANEN[39]` = 108.7、元本 120 万円 → 90.6%。生成ファイルのヘッダ記載と一致。
5. 折れ線の上限 `vmax` = 960、最大値 936.2 → 描画領域内。テストでも担保済み。

## 指摘

### CRITICAL
なし。

### HIGH
なし。

### MEDIUM

**M-1. `isExplanationFigureId` が `in` 演算子でプロトタイプのキーを通す**
`src/worker/explanation-figure-data.ts:51`

`value in FIGURE_DATA` はプロトタイプチェーンまで見るため、`"toString"` / `"constructor"` /
`"valueOf"` が検証を通ります。実測:

```
isExplanationFigureId("toString") = true
validateQuestions: 通過してしまう
explanationFigureData("toString") = function
```

結果として `explanationFigureData` が関数を返し、`JSON.stringify` でキーごと落ちるため、
クラッシュはしない代わりに図が黙って出なくなります。
`questions.ts:29` のコメントが掲げる「読み込んだ時点で止める（出題中に壊れるより早く気づく）」が
この入力では機能しません。

修正:
```ts
return Object.hasOwn(FIGURE_DATA, value);
```

**M-2. 解説本文の数値と生成データの二重管理（既にずれている）**
`src/questions/questions.json:53` ／ `src/client/ExplanationFigures.tsx:91`

第 4 問の解説本文は「約 889 万円」「約 670 万円」「約 117 円から約 160 円」「元本の約 9 割」を
直書きしていますが、図の数値は `scripts/build-tsumitate-data.mjs` が生成したデータから出ます。
同じ判定画面で**本文「約 670 万円」と凡例「為替なし 671万円」**が並びます（生成値 671.4）。

`ExplanationFigures.tsx:89` の「凡例の数値はデータの終点から出す（解説とずれないように）」という
配慮が、本文側には及んでいません。`npm run build:tsumitate-data` を再実行（END 日付の更新時など）すると
乖離が静かに広がります。本文の数値と生成データの整合をテストで固定するか、本文側の数値を削ることを勧めます。

**M-3. 折れ線「為替なし」のコントラストが WCAG 1.4.11 未達**
`src/client/ExplanationFigures.tsx:98,108` ／ `src/client/index.css:12,704`

`--navy-pale: #8ea6bf` の線を背景 `#fdfaf3` に引いています。コントラスト比は **約 2.4:1** で、
非テキストコンテンツの 3:1 に届きません。「為替なし」の系列はグラフの論旨（為替の寄与）に
不可欠な情報なので、装飾として免除できません。破線パターンで区別しているのは良い配慮です。
線色を 3:1 以上（例: `--navy-light #4a6d94` 系）へ落とすか、線幅を上げることを勧めます。

**M-4. 積立グラフの軸ラベル・注記がハードコード**
`src/client/ExplanationFigures.tsx:95,102-105`

`aria-label` と軸の「2016年12月」「2026年11月」「一時 元本の約9割」が直書きです。
数値はサーバー駆動なのに期間と比率だけ固定なので、データ再生成でラベルだけ古くなります。
`dipIndex` と系列長から導くか、期間の文字列もサーバーのデータへ載せるのが筋です。

**M-5. 判定画面のポーリングで静的データを毎回再送**
`src/worker/views.ts:40` ／ `src/client/ui-logic.ts:17`

`lastResult` は状態取得の応答に毎回入り、第 4 問の判定中は `ACTIVE_POLL_INTERVAL_MS = 1,500ms` で
1.4KB の固定データ（240 要素）を取り直します。直前のコミット（8b21c12「待機中の状態取得を間引く」）の
方針と逆向きです。図のデータだけ別エンドポイントへ分けるか、`qid` 単位でクライアントに保持させる案を検討してください。

### LOW

- **L-1** `chartX`（`ExplanationFigures.tsx:73`）は `count === 1` で 0 除算して NaN になります。
  `values` が空なら `Math.max()` が `-Infinity` を返し `vmax` が NaN、`dipIndex` が範囲外なら
  `values[dipIndex]` が undefined で NaN です。データはサーバー側の定数なので今は起きませんが、防御がありません。
- **L-2** `explanationFigureData` は共有の `FIGURE_DATA` を参照でそのまま返します。
  `ExplanationFigureData` の配列が `readonly` ではないため、呼び出し側の破壊的変更が以降の全応答に波及します
  （不変性の規約に対する例外）。
- **L-3** `src/client/index.css:704` の `background: #fdfaf3` が、この CSS で唯一トークン化されていない生の色です
  （`--paper: #f6f1e6` とも別の値）。
- **L-4** `questions.ts:36` の `figure` 検証は文字列リテラル直書き、`explanationFigure` 側は型ガード関数、と非対称です。
  `QuestionFigureId` が増えたときに片方だけ漏れます。
- **L-5** `ExplanationFigures.tsx:193-194` のコメントは「データが無いときは何も出さない」と書いていますが、
  `data` は必須プロップで、実際のガードは `App.tsx:657` 側です。
- **L-6** `scripts/build-tsumitate-data.mjs:67` の `3 * (mar2020 + 1)` が `MONTHLY_YEN` 由来でないマジックナンバーです。
  `months.length !== 120`（44 行）と生成コメントの「3 万円」も直書きで、START/END/MONTHLY_YEN を変えると齟齬が出ます。
- **L-7** 生成ファイルのヘッダに為替の始点・終点が記録されません。スクリプトは標準出力に出すのに、
  本文の「約 117 円から約 160 円」をリポジトリ内で検証できません。
- **L-8** `scripts/build-tsumitate-data.mjs:23` は Yahoo Finance の応答構造を検証せず添字でたどります
  （開発時のみ実行なので許容範囲ですが、形が変わると分かりにくい例外になります）。
- **L-9** 18 行目のコメント「END の翌月末まで」に対し、実際の `period2` は END の翌月 1 日です。

## 検証結果

| チェック | 結果 |
|---|---|
| 型チェック（`npm run typecheck`） | Pass |
| Lint | Skipped（`lint` スクリプトなし） |
| テスト（`npm test`） | Pass（28 ファイル / 337 件） |
| ビルド（`npm run build`） | Pass（JS 64.41 kB / gzip 21.32 kB） |

## 良かった点

- 「図の見た目はクライアント、数値はサーバー」の分担が型で強制され（`{ [K in ExplanationFigureId]: ... }` の網羅）、
  出題画面に正解が載らないことが Worker 側テストで直接検証されています。
- 折れ線が描画領域を越えないことを、過去のレビュー指摘つきで回帰テストに固定しています
  （`tests/client/explanation-figures.test.tsx:40`）。
- 外部の図版を転載せず自作 SVG にし、出典も `figcaption` で明示しています。
- 第 3 問・第 6 問の選択肢並べ替えに伴う `answerIndex` の付け替えが正しく、既存のシャッフル機構と整合しています。

## レビューしたファイル

| ファイル | 種別 |
|---|---|
| src/client/ExplanationFigures.tsx | 新規 |
| src/client/WealthPyramid.tsx | 新規 |
| src/worker/explanation-figure-data.ts | 新規 |
| src/worker/tsumitate-sim-data.ts | 新規（生成物） |
| scripts/build-tsumitate-data.mjs | 新規 |
| tests/client/explanation-figures.test.tsx | 新規 |
| tests/worker/question-figure.test.ts | 新規 |
| src/shared/types.ts | 変更 |
| src/worker/views.ts | 変更 |
| src/worker/questions.ts | 変更 |
| src/worker/event-room.ts | 変更 |
| src/client/App.tsx | 変更 |
| src/client/ui-logic.ts | 変更 |
| src/client/index.css | 変更 |
| src/questions/questions.json | 変更 |
| src/questions/practice.json | 変更 |
| tests/unit/questions.test.ts | 変更 |
| tests/client/ui-logic.test.ts | 変更 |
| vitest.config.ts | 変更 |
| package.json | 変更 |
| docs/06_QUESTIONS_SELECTED.md | 変更 |
