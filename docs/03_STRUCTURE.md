# ストラクチャ構造

- 文書名: NISA貧乏クイズ ストラクチャ構造
- 対象: 仕様書（`02_SPECIFICATION.md`）を実装できる粒度に分解したもの
- 作成日: 2026-11-28
- バージョン: 0.3（同期クイズと管理画面の実装に合わせる）

## 1. ディレクトリ構成

```
nisa-binbo-quiz/
├─ docs/                      # 要件定義書・仕様書・本書・問題の下書きと選定・司会用メモ・レビュー記録
├─ public/                    # そのまま配信する静的ファイル
│  ├─ _headers                # CSP などの応答ヘッダー
│  └─ favicon.svg / favicon-32.png / apple-touch-icon.png
├─ scripts/
│  └─ build-tsumitate-data.mjs  # 解説グラフ用の積立データを生成する
├─ src/
│  ├─ client/                 # SolidJS
│  │  ├─ main.tsx             # 入口。パスで App / AdminApp / SoloApp / PresenterApp を選ぶ
│  │  ├─ App.tsx              # 参加者画面（/）。phase に応じて画面を切り替える
│  │  ├─ SoloApp.tsx          # 一人用クイズ（/solo）
│  │  ├─ PresenterApp.tsx     # 投影用の進行画面（/presenter）
│  │  ├─ AdminApp.tsx         # 管理ページ（/admin）
│  │  ├─ AdminReview.tsx      # 管理ページの問題の振り返り
│  │  ├─ ResultShare.tsx      # 結果画像の保存と X への投稿
│  │  ├─ ExplanationFigures.tsx  # 解説に添える図（SVG）
│  │  ├─ VisualExplanation.tsx   # 回答後の図解
│  │  ├─ WealthPyramid.tsx    # 純金融資産の 5 層ピラミッド
│  │  ├─ api.ts               # /api/state・join・answer・next の呼び出し
│  │  ├─ answer-retry.ts      # 回答の自動再送
│  │  ├─ pending-answer.ts    # 受付を確かめられていない回答の退避（sessionStorage）
│  │  ├─ result-share.ts      # 投稿文と結果画像の作成
│  │  ├─ ui-logic.ts          # ポーリング間隔・残り時間・表示用の純粋ロジック
│  │  ├─ admin-ui-logic.ts    # 管理画面の表示名と入力検査（純粋ロジック）
│  │  ├─ web-fonts.ts         # 書体の読み込み後の切り替え
│  │  └─ index.css            # 全画面のスタイル
│  ├─ worker/
│  │  ├─ index.ts             # Hono。ルーティング、Cookie 検証、管理認証
│  │  ├─ env.ts               # バインディングとシークレットの型
│  │  ├─ event-id.ts          # Durable Object の名前に使うイベント ID
│  │  ├─ event-room.ts        # Durable Object「EventRoom」。進行・時間切れ・イベント状態・管理認証の試行回数
│  │  ├─ room-store.ts        # EventRoom の SQLite の読み書き
│  │  ├─ room-state.ts        # デプロイ中に混在する状態応答の形をそろえる
│  │  ├─ steps.ts             # 練習・問題・途中ランキング・完走の段の並び
│  │  ├─ views.ts             # 判定・結果・順位・振り返りの応答の組み立て
│  │  ├─ questions.ts         # 問題データの読み込みと検証
│  │  ├─ brief-explanations.ts   # 判定時の短い要点
│  │  ├─ visual-explanations.ts  # 回答後の図解データ
│  │  ├─ explanation-figure-data.ts  # 解説の図の数値データ
│  │  ├─ tsumitate-sim-data.ts   # 積立の推移データ（生成物。手で編集しない）
│  │  ├─ solo-quiz.ts         # 一人用クイズの出題と判定
│  │  ├─ scoring.ts           # 採点（純粋関数）
│  │  ├─ ranking.ts           # 順位（チェックポイント・最終。純粋関数）
│  │  ├─ shuffle.ts           # シード付きシャッフル（純粋関数）
│  │  ├─ hmac-sha256.ts       # 同期の HMAC-SHA256（並びの種専用）
│  │  ├─ name.ts              # ニックネームの正規化と重複判定（純粋関数）
│  │  ├─ cookie.ts            # HMAC 署名 Cookie
│  │  ├─ secret-match.ts      # 秘密の値の定数時間比較
│  │  └─ schemas.ts           # 入力検証
│  ├─ shared/
│  │  ├─ types.ts             # API の型（client / worker 共通）
│  │  ├─ timing.ts            # 同期クイズの時間の定数（client / worker 共通）
│  │  ├─ admin-token.ts       # 管理トークンの形式の検査（client / worker 共通）
│  │  └─ discussion-topics.ts # 問題ごとの話す題
│  └─ questions/
│     ├─ practice.json        # 練習問題 1 問
│     └─ questions.json       # 本番 10 問（正解を含む。クライアントに出さない）
├─ tests/
│  ├─ unit/                   # 純粋ロジック・問題データ・CSP
│  ├─ client/                 # 参加者・一人用・進行・管理画面のロジックと描画
│  ├─ worker/                 # API + Durable Object の結合
│  └─ e2e/                    # Playwright（同期・再入場、20 人の同時参加、一人用、進行画面の復帰、回答の確認）と、テスト専用サーバーの設定
├─ index.html                 # 画面の入口の HTML
├─ wrangler.jsonc             # Worker、Durable Object、Static Assets の設定
├─ vite.config.ts / vitest.config.ts / playwright.config.ts / tsconfig.json
├─ package.json / package-lock.json
├─ .npmrc                     # ignore-scripts=true ほか
├─ AGENTS.md / CLAUDE.md
└─ .github/
   ├─ workflows/ci.yml        # 共通の標準 CI（sinoda1114/ci-standard の node-ci.yml）を呼ぶ
   ├─ workflows/pr-triage.yml # Bot のレビューコメントの仕分け
   ├─ ISSUE_TEMPLATE/task.yml
   └─ dependabot.yml          # 依存更新の自動 PR
```

## 2. ファイルの責務

| ファイル | 責務 | 対応する仕様 |
|---|---|---|
| `worker/index.ts` | リクエストの検証と管理認証を行い、Durable Object へ中継する。一人用と振り返りは部屋を介さず返す | §4 API |
| `worker/env.ts` | Worker と EventRoom が使うバインディング（Durable Object、シークレット、結合テスト専用の値）の型 | — |
| `worker/event-id.ts` | Durable Object の名前に使うイベント ID の定数 | — |
| `worker/schemas.ts` | API の要求本文の形を検証するスキーマと、参加コードの長さの上限 | §4 |
| `worker/event-room.ts` | 参加者・進行・時間切れ・イベント状態・管理認証の試行回数を持つ唯一の場所 | §1, §2, §3 |
| `worker/room-store.ts` | EventRoom の SQLite の形と読み書き | §2.2, §2.3 |
| `worker/room-state.ts` | 新旧の状態応答を `StateView` にそろえる | — |
| `worker/steps.ts` | 段の並びと途中ランキングの位置 | §3, F-06, F-07 |
| `worker/views.ts` | 判定・結果・順位・振り返りの応答を組み立てる | §3, §4 |
| `worker/questions.ts` | 問題データを読み込み、形を検証する | §2.1 |
| `worker/brief-explanations.ts`, `visual-explanations.ts`, `explanation-figure-data.ts`, `tsumitate-sim-data.ts` | 回答後にだけ返す要点・図解・数値 | §5, F-10 |
| `worker/solo-quiz.ts` | 一人用の出題と判定。部屋の参加者や進行を変えない | — |
| `worker/scoring.ts` | 1 問 10 点の採点と時間切れの判定 | §3 |
| `worker/ranking.ts` | チェックポイント別・最終の順位計算 | §3 |
| `worker/shuffle.ts`, `hmac-sha256.ts` | `pid` と問題 ID から選択肢の並びを決める | §2.1 |
| `worker/name.ts` | 名前の正規化と重複判定、再入場の可否 | F-01, F-12 |
| `worker/cookie.ts` | `pid` の署名と検証 | §1 |
| `worker/secret-match.ts` | 管理トークンと参加コードの照合 | §4 |
| `questions/*.json` | 出題データ（練習 1 問・本番 10 問） | §2.1 |
| `shared/types.ts`, `timing.ts` | API の型と同期クイズの時間の定数 | §3, §4 |
| `shared/admin-token.ts` | 管理トークンの文字種・長さ・単純な値の検査 | F-09 |
| `shared/discussion-topics.ts` | 参加者の結果画面と管理の振り返りで出す話す題 | — |
| `client/main.tsx` | パスに応じて画面を選んで描画する | §5 |
| `client/App.tsx` | `GET /api/state` に応じて参加者の各画面を表示し、段に応じた間隔のポーリングで同期進行を受け取る。問題・判定・順位の部品は一人用と進行画面でも使う | F-04, §5 |
| `client/SoloApp.tsx` | `/api/solo/*` を使い、時間と得点を端末側で管理して一人で通す | — |
| `client/PresenterApp.tsx` | 管理認証のうえ `GET /api/admin/presenter` を取得して投影する。進行の操作はしない | — |
| `client/AdminApp.tsx`, `AdminReview.tsx` | 管理ページの表示と操作、問題の振り返り | F-09 |
| `client/api.ts`, `answer-retry.ts`, `pending-answer.ts` | 参加者の API 呼び出し、回答の再送と再読み込み後の復元 | F-03, F-04 |
| `client/ui-logic.ts` | 参加コードの取り出し、ポーリング間隔、状態応答の採否、残り時間と締切の計算、解説の行分け、表示文言（純粋ロジック） | F-04, §5 |
| `client/admin-ui-logic.ts` | 管理画面の段の表示名と、管理トークンの入力エラー文言（純粋ロジック） | F-09 |
| `client/ResultShare.tsx`, `result-share.ts` | 結果画像の保存と X への投稿 | F-08 |
| `client/ExplanationFigures.tsx`, `VisualExplanation.tsx`, `WealthPyramid.tsx` | サーバーから届いたデータで図を描く | §5 |
| `client/web-fonts.ts` | 印刷用として読み込んだ書体のスタイルシートを、読み込み後に画面へ適用する | — |
| `client/index.css` | 全画面のスタイル | §5 |

## 3. 実装の優先順位と日程

開催日（2026-12-20）から逆算した目安です。

| 目安 | 内容 |
|---|---|
| 〜12/03 | **土台**: Vite + Solid + Hono + wrangler の雛形、`.npmrc`、CI、`AGENTS.md`。**純粋ロジック（テスト先行）**: `scoring` / `ranking` / `shuffle` / `name` / `cookie` |
| 〜12/08 | **Durable Object と API**: `join` → `state` → `answer` → `ranking` → 管理 API。結合テストで固める（時間切れ・再入場を含む） |
| 〜12/12 | **画面**: 参加 → 練習 → 出題 → 判定 → 完走後 → 最終結果、ランキング、管理ページ |
| 〜12/14 | **再開と E2E**: `localStorage` の退避、離脱後の復元、20 秒超過後の再開 |
| 〜12/15 | **問題の確定**: 仮確定の問題（練習 1 問 + 本番 10 問。`06_QUESTIONS_SELECTED.md`）をあなたが確認し、未確認の事実を原典で確かめる |
| 〜12/17 | **デプロイと実機確認**: Cloudflare への初回デプロイ、iPhone / Android での通し確認、疑似参加（20 人分） |
| 12/18〜19 | **予備日**: 本番と同じ手順でのリハーサル（数人で）、運営の操作手順の確認 |

## 4. 3 文書の対応チェック

| 要件 | 仕様 | 構造 |
|---|---|---|
| F-01 参加 | `POST /api/join`, §2.2 `nameKey` | `index.ts`, `event-room.ts`, `name.ts`, `App.tsx` |
| F-02 出題・シャッフル | §2.1, `GET /api/state` | `questions.json`, `shuffle.ts`, `App.tsx` |
| F-03 回答 | `POST /api/answer` | `event-room.ts`, `App.tsx` |
| F-04 再開 | §1, `GET /api/state` | `cookie.ts`, `App.tsx`, `ui-logic.ts` |
| F-05 採点 | §3 | `scoring.ts` |
| F-06, F-07 途中ランキング | §3, `GET /api/ranking`, `checkpoints` | `ranking.ts`, `App.tsx` |
| F-08 完走後・最終結果 | §3, `phase` の `waiting-reveal` / `result` | `ranking.ts`, `App.tsx` |
| F-09 管理 | `GET /api/admin/stats`, `POST /api/admin/status` | `index.ts`, `event-room.ts`, `AdminApp.tsx` |
| F-10 不正防止 | §1, §4 | `event-room.ts`（判定をサーバーに集約） |
| F-11 練習問題 | `POST /api/answer`（練習 ID）, `phase: practice` | `practice.json`, `App.tsx` |
| F-12 再入場 | `POST /api/join` | `name.ts`, `event-room.ts` |
| F-13, N-08 制限時間 | §3 | `event-room.ts`, `scoring.ts` |
| F-14 順位の規則 | §3 | `ranking.ts` |
| F-15, F-16 表記・案内 | §5 画面 | `App.tsx` |

## 5. 未確定事項（実装の中で決める）

要件定義書 §8 の 3 点（未完走者の扱い、非表示機能、表彰）。いずれも着手の妨げにはならない。
