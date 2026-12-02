# AGENTS.md — AI エージェント向けプロジェクト指示

Claude Code / Codex / Cursor 共通の入口です。運用ルールの詳細は作者のグローバル設定にあり、ここには他ツールでも守れる最小限の要約と、このリポ固有の値だけを置きます。

## 運用ルール（要約）

- main に直接 commit / push しない。`feat|fix|chore/<topic>` ブランチ → PR → squash マージ。
- ブランチは `git fetch origin` の後に `origin/main` 起点で切る。
- push 前にレビューを通す（Claude Code は `/ai-review`）。
- CI が緑になってからマージする。デプロイは main マージ = 本番（手動デプロイしない）。
- テスト先行（TDD）。検証は AI 自身が実行して PASS / FAIL を示す。
- lockfile をコミットし、CI は `npm ci`。`.npmrc` は `ignore-scripts=true`。秘密情報をログ・出力・コミットに出さない。

## このプロジェクト固有の値

| 項目 | 値 |
|---|---|
| 目的 | 2026-12-20 開催「NISA貧乏バー」（10〜20 人）で使う 4 択クイズ |
| 文書 | `docs/01_REQUIREMENTS.md`（要件）、`02_SPECIFICATION.md`（仕様）、`03_STRUCTURE.md`（構成と日程）。問題の正本は `06_QUESTIONS_SELECTED.md`（`04` は旧案） |
| 技術スタック | SolidJS + 素の CSS（`src/client`）、Hono on Cloudflare Workers（`src/worker`）、Durable Object `EventRoom`（SQLite 内蔵ストレージ） |
| デプロイ先 | Cloudflare Workers（`wrangler.jsonc`）。シークレット: `COOKIE_SECRET`, `SHUFFLE_SECRET`, `ADMIN_TOKEN`, `JOIN_CODE`（会場の QR コードの URL に `#c=<コード>` として入れる参加コード。すべて 32 文字以上で、`JOIN_CODE` は 256 文字以内。`ADMIN_TOKEN` は空白を含まない表示 ASCII（`!`〜`~`）だけにする。`openssl rand -hex 24` などで乱数から作る。ローカルは `.dev.vars`、コミットしない。初回デプロイは本番用の値だけを入れたファイルをプロジェクトの外に権限 600 で作り、`npm run build` の後に `npx wrangler deploy --config dist/nisa_binbo_quiz/wrangler.json --secrets-file <そのファイル>` でシークレットごと登録する。登録後はファイルを消し、2 回目以降は通常のデプロイ経路に戻す。`SHUFFLE_SECRET` はイベントの途中で変更しない） |
| デザイン | `nisa-binbo-shindan` に合わせる |
| コマンド | `npm run dev` / `npm test` / `npm run typecheck` / `npm run build` |

## 運営の判断（2026-11-28）

- リポジトリは問題・正解ごと公開する。身内のイベントなので、参加者が事前に正解を読む可能性は受け入れる。
- Cookie が消えた人は、完走前なら画面で「戻る」を選び、名前だけで再入場できる（F-12。API では `rejoin: true` を添える）。名前を知っている他人も入れるが、本人確認は設けない。他人が先に回答して成績を下げられる可能性まで含めて受け入れる。
- 参加コードは転送できる bearer secret であり、会場にいることの証明にはならない。Cookie を捨てた別名参加で参加枠を埋められる可能性、無言の枠埋めでは管理集計から名前を特定できない可能性、景品の有無が未確定であることまで含めて、端末証明や IP 制限を設けずに受け入れる。

## 同期クイズの運用（2026-11-29）

- 練習だけは参加者ごとに進め、本番 10 問は `/api/admin/start` または `/admin` の「同期クイズを開始」で全員同時に始める。開始すると受付は閉じ、新規参加はできない。
- 本番の回答は早押しで正誤を返さず、30 秒の制限と 3 秒の通信猶予が終わってから全員へ同時に表示する。判定は 12 秒、途中ランキングは 15 秒で自動進行する。
- 画面は 1.5 秒ごとの状態取得で進行へ追従し、サーバーはその取得時に予定どおりの段へ進める。
- 旧・個別進行のデータやリハーサルの回答が残る部屋では同期開始を拒否する。同期版をデプロイしたあと、またはリハーサルのあとに本番へ使うときは、管理トークンで `POST /api/admin/reset`（本文 `{ "confirm": "RESET" }`）を実行してから受付を開く。管理画面（`/admin`）にもリセットのボタンがある。
- 全員が完走の段へ移ったあとは、途中で Cookie を失った人は名前だけでは戻れない（再入場の対象は未完走の人だけ）。終了後に結果を見せるときは、結果発表まで進めて本人の端末で確認する運用にする。
- 新しいバージョンをデプロイすると、旧バージョンの画面を開いたままの端末は新しい画面の種類を表示できず空白になることがある。デプロイとリセットのあと、受付を開く前に、リハーサルで開いた端末はすべて再読み込みする。

## 注意

- 正解（`answerIndex`）はサーバーだけが持つ。`src/questions/*.json` をクライアント側のコードから import しない。
- 選択肢の並びは `shuffleOrder(SHUFFLE_SECRET, pid, qid, 4)`（鍵つき HMAC が種）で決まる。クライアントから届く番号は画面上の番号なので、採点前に元の番号へ戻す。

## テストの絞り込み実行（Vitest）

- 作業中の確認は、影響を受けるテストだけに絞ってよい。
  - `npx vitest run --changed`: 未コミットの変更が影響するテスト
  - `npx vitest run --changed origin/HEAD`: 既定ブランチとの差分が影響するテスト
  - Vitest 5.1 以上のみ: `npx vitest run --since-last-run`（前回実行以降の変更と前回の失敗。実験的機能。4.x 以下では `Unknown option` で止まる）
- push 前・CI では絞らず全件を流す。
