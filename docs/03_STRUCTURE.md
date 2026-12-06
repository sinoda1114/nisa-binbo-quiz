# ストラクチャ構造

- 文書名: NISA貧乏クイズ ストラクチャ構造
- 対象: 仕様書（`02_SPECIFICATION.md`）を実装できる粒度に分解したもの
- 作成日: 2026-11-28
- バージョン: 0.3（同期クイズと管理画面の実装に合わせる）

## 1. ディレクトリ構成

```
nisa-binbo-quiz/
├─ docs/                      # 要件定義書・仕様書・本書・問題の下書き
├─ src/
│  ├─ client/                 # SolidJS
│  │  ├─ App.tsx              # phase に応じて画面を切り替える
│  │  ├─ api.ts               # /api/* の呼び出し
│  │  ├─ AdminApp.tsx         # 管理ページ（受付・同期開始・結果発表・進捗）
│  │  ├─ admin-ui-logic.ts    # 管理画面の表示名と入力検査（純粋ロジック）
│  │  └─ ui-logic.ts          # 画面遷移と残り時間の純粋ロジック
│  ├─ worker/
│  │  ├─ index.ts             # Hono。ルーティング、Cookie 検証、管理トークン検証
│  │  ├─ event-room.ts        # Durable Object「EventRoom」。進行・時間切れ・イベント状態
│  │  ├─ scoring.ts           # 採点（純粋関数）
│  │  ├─ ranking.ts           # 順位（チェックポイント・暫定・最終。純粋関数）
│  │  ├─ shuffle.ts           # シード付きシャッフル（純粋関数）
│  │  ├─ name.ts              # ニックネームの正規化と重複判定（純粋関数）
│  │  ├─ cookie.ts            # HMAC 署名 Cookie
│  │  └─ schemas.ts           # 入力検証
│  ├─ shared/
│  │  ├─ types.ts             # API の型（client / worker 共通）
│  │  └─ admin-token.ts       # 管理トークンの文字種（client / worker 共通）
│  └─ questions/
│     ├─ practice.json        # 練習問題 1 問
│     └─ questions.json       # 本番 10 問（正解を含む。クライアントに出さない）
├─ tests/
│  ├─ unit/                   # scoring / ranking / shuffle / name / cookie / admin-token
│  ├─ client/                 # 参加者・管理画面のロジックと描画
│  ├─ worker/                 # API + Durable Object の結合
│  └─ e2e/                    # Playwright（2〜6 人の同期・再入場の通し、20 人の同時参加の通し）
├─ wrangler.jsonc             # Worker、Durable Object、Static Assets の設定
├─ vite.config.ts
├─ package.json / package-lock.json
├─ .npmrc                     # ignore-scripts=true ほか
├─ AGENTS.md / CLAUDE.md
└─ .github/workflows/ci.yml   # npm ci / typecheck / lint / test / build / audit
```

## 2. ファイルの責務

| ファイル | 責務 | 対応する仕様 |
|---|---|---|
| `worker/index.ts` | リクエストを検証し、Durable Object へ中継する | §4 API |
| `worker/event-room.ts` | 参加者・進行・時間切れ・イベント状態を保持する唯一の場所 | §1, §2, §3 |
| `worker/scoring.ts` | 1 問 10 点の採点 | §3 |
| `worker/ranking.ts` | チェックポイント別・暫定・最終の順位計算 | §3 |
| `worker/shuffle.ts` | `pid` と問題 ID から選択肢の並びを決める | §2.1 |
| `worker/name.ts` | 名前の正規化と重複判定、再入場の可否 | F-01, F-12 |
| `worker/cookie.ts` | `pid` の署名と検証 | §1 |
| `questions/*.json` | 出題データ（練習 1 問・本番 10 問） | §2.1 |
| `client/App.tsx` | `GET /api/state` の結果に応じて各画面を表示し、同期進行を画面の段に応じた間隔のポーリングで受け取る | F-04, §5 |
| `client/AdminApp.tsx` | 管理ページの表示と操作 | F-09 |

## 3. 実装の優先順位と日程

開催日（2026-12-20）から逆算した目安です。

| 目安 | 内容 |
|---|---|
| 〜12/03 | **土台**: Vite + Solid + Hono + wrangler の雛形、`.npmrc`、CI、`AGENTS.md`。**純粋ロジック（テスト先行）**: `scoring` / `ranking` / `shuffle` / `name` / `cookie` |
| 〜12/08 | **Durable Object と API**: `join` → `state` → `answer` → `ranking` → 管理 API。結合テストで固める（時間切れ・再入場を含む） |
| 〜12/12 | **画面**: 参加 → 練習 → 出題 → 判定 → 完走後 → 最終結果、ランキング、管理ページ |
| 〜12/14 | **再開と E2E**: `localStorage` の退避、離脱後の復元、30 秒超過後の再開 |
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
