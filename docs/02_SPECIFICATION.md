# 仕様書

- 文書名: NISA貧乏クイズ 仕様書
- 対象: 要件定義書（`01_REQUIREMENTS.md`）の F-01〜F-16 を実現する構成
- 作成日: 2026-11-28
- バージョン: 0.3（API の実装に合わせて「次へ」とリセットを追加）

## 1. アーキテクチャ

```
スマホ（SolidJS SPA）／運営者の管理ページ
   │  HTTPS: /api/*
   ▼
Cloudflare Worker（Hono）  ── 静的ファイルも同じ Worker から配信（Static Assets）
   │  stub.fetch()
   ▼
Durable Object「EventRoom」（1 イベント = 1 インスタンス）
   └─ 内蔵ストレージ（SQLite）に参加者・回答・得点・イベント状態を保存
```

- 外部 DB は使わない。共有状態（ランキング）は Durable Object が 1 か所で持ち、書き込みを直列に処理する。名前の重複判定もここで行うので、同時に同じ名前で登録されても片方だけが通る。
- 問題データ（正解を含む）は Worker にバンドルした JSON。クライアントへは正解を含めずに送る。
- 参加者の識別は署名付き Cookie（`pid`）。進捗の本体は Durable Object 側にあり、Cookie は参加者 ID の入れ物にすぎない。

### 要件との対応

| 要件 | 仕様上の担保 |
|---|---|
| F-04, F-12 再開・再入場 | Cookie の `pid` から進捗を引く。Cookie がなければ、画面で「戻る」を選んで `rejoin: true` を添え、同名かつ未完走の参加者に限り、その人の `pid` の Cookie を発行し直す（`pid` は変えないので、選択肢の並びも変わらない） |
| F-06, F-07, F-08 ランキング | 全参加者の回答が同じ Durable Object にあり、順位を即時に計算できる |
| F-10 不正防止 | 正解判定と採点はサーバーのみ。進行は「次に答える問題の番号」をサーバーが管理する |
| F-13 制限時間 | 出題時刻（`deliveredAt`）をサーバーが記録し、締切はサーバーの時計で判定する |

## 2. データ構造

### 2.1 問題（`questions.json` と `practice.json`、サーバー側のみ）

```json
{
  "id": "q10",
  "level": 10,
  "text": "NISA口座以外で株の売却益や配当を受け取ったとき、通常かかる税率は？",
  "choices": ["20.153%", "20.315%", "20.513%", "20.135%"],
  "answerIndex": 1,
  "explanation": "所得税15% + 復興特別所得税0.315% + 住民税5% = 20.315%です。"
}
```

- 選択肢の並びは、`pid` と問題 ID をシードにしてシャッフルする（再開しても並びが変わらない）。解説は「B です」のような記号でなく、答えの文面で示す。
- クライアントへは `text` と、シャッフル後の `choices` だけを渡す。

### 2.2 参加者（Durable Object のストレージ）

| 項目 | 型 | 内容 |
|---|---|---|
| `pid` | string | 参加者 ID（ランダム UUID） |
| `nickname` | string | 表示名。1〜12 文字 |
| `nameKey` | string | 重複判定用。大文字小文字・全半角・前後の空白を正規化した値 |
| `joinedAt` | number | 参加時刻 |
| `cursor` | number | いまいる段の番号（0〜13）。段は「練習 → 1〜5 問 → 5 問目の順位 → 6〜9 問 → 9 問目の順位 → 10 問 → 完走」の 14 段 |
| `deliveredAt` | number / null | 現在の問題を最初に配信した時刻。次の段へ進むと空に戻る |
| `answers` | 別の表 | 1 人 1 問 1 行。`{ qid, choiceIndex, correct, elapsedMs, timedOut, answeredAt }`（時間切れは `choiceIndex: null`、`elapsedMs: 30000`）。練習問題も同じ表に入れ、集計からは外す |
| `finishedAt` | number / null | 10 問目を終えた時刻 |
| `rejoinedAt` | number / null | 名前での再入場があった時刻。この印がある行は、打ち間違いの直しによる改名を許可しない |

得点は `answers` から計算する（正解 1 問につき 10 点）。保存せず、都度計算して不整合を避ける。

### 2.3 イベント設定

| 項目 | 内容 |
|---|---|
| `status` | `waiting`（受付前）/ `open`（受付中）/ `closed`（受付終了）/ `revealed`（結果発表済み） |
| `checkpoints` | 順位を見せる問題番号の配列。初期値は `[5, 9]`（最後の 1 問の前） |

## 3. 採点と順位

- 正解 1 問につき 10 点。時間切れ・誤答は 0 点。
- 1 問の制限時間は 30 秒。締切は `deliveredAt + 30 秒`。通信の遅れに備え、受信が締切の 3 秒後までなら有効とする。
- 回答時間（`elapsedMs`）は、サーバーが「配信した時刻」と「回答を受けた時刻」の差で測る。上限は 30 秒（時間切れも 30 秒）。
- 時間切れは、`GET /api/state`・`GET /api/ranking`・`GET /api/admin/stats`・参加や結果発表への切り替えの時点で確定する（その時点で `deliveredAt` から 33 秒を過ぎていれば自動で記録する）。
- **途中ランキング（チェックポイント k）**: 先頭 k 問を終えた人だけを対象に、先頭 k 問の得点で順位を付ける。同点は先頭 k 問の回答時間の合計が短い方を上位とする。画面は上位 5 人と自分の順位。
- **完走後の順位**: 完走した人どうしで、全 10 問の得点と回答時間の合計で順位を付ける（暫定）。
- **結果発表後の最終順位**: 結果発表に切り替える時点で、出題済みで締切を過ぎた問題を全員ぶん時間切れとして確定する。そのうえで、本番を 1 問以上答えた（時間切れを含む）全参加者を対象に、全問の得点と回答時間で順位を付ける。未回答の問題は 0 点・30 秒として数える。
- 得点も回答時間も同じ場合は、同順位とする。

## 4. API

すべて JSON（本文は `Content-Type: application/json` だけを受け付ける）。`pid` は Cookie `__Host-pid`（HttpOnly, Secure, SameSite=Lax, HMAC 署名）で受け渡す。

| メソッド・パス | 役割 | 対応要件 |
|---|---|---|
| `POST /api/join` | `{ nickname, code, rejoin? }` でニックネームで参加。`code` は会場の QR コードの URL のフラグメント（`#c=<参加コード>`）から画面が自動で添える。フラグメントはサーバーへ送られず、アクセスログや Referer に残らない。違えば `403`（`bad-code`）。Cookie を発行する。名前が使用中で、持ち主が未完走なら `409`（`name-taken`）。Cookie を失った本人が戻るときは `rejoin: true` を添え、再入場としてその人の `pid` の Cookie を発行し直す。`rejoin: true` で該当する名前がなければ、新規参加せず `409`（`not-found`）。完走者の名前なら `409`。参加者が 100 人に達したら `409`（`full`）。1 つの端末（Cookie）で参加できるのは 1 人で、本番を 1 問でも答えた端末から別の名前で参加すると `409`（`already-joined`）。本番に入る前（練習の段）なら、同じ行の名前を直す（打ち間違いの直し。pid は変わらない）。本番に入った後や、再入場に使われた行では `409`（`already-joined`）。時間切れが未確定でも、締切を過ぎた問題は参加の判定の前に確定する | F-01, F-12 |
| `GET /api/state` | 現在の状態を返す。再開時に最初に呼ぶ。時間切れの確定もここで行う | F-04, F-13 |
| `POST /api/answer` | `{ qid, choiceIndex }` を送る。応答は `{ result, state }`（`result` は送った問題の判定、`state` は今の進行状態）。練習問題も同じ API で、`qid` が練習用の ID の場合は集計に含めない | F-03, F-05, F-11 |
| `POST /api/next` | `{ step }` を送り、判定やランキングを読み終えて次の段へ進む。`step` が今の段と違えば何もしない（二重送信で 2 段進まない）。次の問題の 30 秒は、この後の配信から数える | F-03, F-13 |
| `GET /api/ranking` | 上位 5 人と自分の順位。チェックポイント到達後、または完走後のみ | F-06, F-07, F-08 |
| `GET /api/admin/stats` | 参加者数と、問題ごとの在席人数（管理トークン必須） | F-09 |
| `POST /api/admin/status` | `open` / `closed` / `revealed` への切り替え（管理トークン必須）。受付前から結果発表へは飛べず、結果発表の後は戻せない | F-09 |
| `POST /api/admin/remove` | `{ nickname }` の参加者を 1 人、回答ごと消す（荒らしの参加者の片づけ。管理トークン必須）。結果発表後は最終順位を確定させるため `409`（`not-available`）で消せない。終了後の消去は reset を使う | F-09 |
| `POST /api/admin/reset` | `{ "confirm": "RESET" }` を添えたときだけ、参加者・回答・イベント状態をすべて消す（リハーサルの後とイベント終了後。管理トークン必須） | §7 |

### `GET /api/state` の応答

```json
{
  "phase": "question",
  "eventStatus": "open",
  "nickname": "たろう",
  "step": 4,
  "questionNumber": 4,
  "totalQuestions": 10,
  "question": { "qid": "q4", "text": "...", "choices": ["...", "...", "...", "..."], "remainingMs": 27400 },
  "lastResult": null,
  "ranking": null,
  "summary": null
}
```

- `phase` は `lobby` / `practice` / `question` / `feedback` / `ranking` / `waiting-reveal`（完走後、結果発表待ち）/ `result` / `closed` のいずれか。
- 回答済みで次へ進む前の状態は `feedback` とし、直前の判定（正誤・解説・正解の文面）を `lastResult` に入れる。
- 残り時間は、端末の時計のずれに左右されないよう、締切の時刻ではなく `remainingMs`（残りのミリ秒）で渡す。
- `ranking` は途中ランキング・完走後・結果発表後に、`summary`（得点と全問の結果）は完走後と結果発表後に入る。`summary.answers` は本番の全問ぶん並び、各問の `outcome` は `correct` / `wrong` / `timeout` / `unanswered`（結果発表の時点で未回答。配信済みも含む）のどれか。

### エラー方針

- 受付外の新規参加は `409`、Cookie 不正は `401`、管理トークン不正は `403`。管理トークンは `Authorization: Bearer <トークン>` で送る。存在しない API は `404 {error:"not-found"}`、未処理の例外は `500 {error:"internal"}` とし、API のエラーはすべて JSON で返す。
- 同じ問題への再回答は、記録を変えず、その問題の判定を `result` に入れて返す（冪等。先へ進んだ後の再送でも同じ）。今の段の状態は `state` に別に入る。
- 締切と回答時間は、Durable Object が回答を受け付けた時刻で決める。
- 入力は schema で検証し、ニックネームは 1〜12 文字、制御文字を禁止する。

## 5. 画面

| 画面 | 内容 |
|---|---|
| 参加 | ニックネーム入力、開始ボタン、「標準のブラウザで開いてください」の案内 |
| 受付前・受付外 | 受付前または受付終了後の案内 |
| 練習 | 「練習です」の大きな表示、問題、30 秒のカウント |
| 出題 | 問題文、4 択ボタン、残り時間、進捗（3 / 10） |
| 判定 | 正誤（記号と文言）、答えの文面、解説、次へ進むボタン |
| ランキング | 上位 5 人と自分の順位。5 問目後・9 問目後に差し込む |
| 完走後 | 得点、暫定順位、全問の正誤一覧、「結果発表をお待ちください」 |
| 最終結果 | 結果発表後の最終順位。免責と基準日（2026 年 12 月時点）を表記 |
| 管理（`/admin?t=<トークン>`） | 受付の開始・終了、結果発表、参加者数と問題ごとの在席人数 |

- 縦画面のみを想定。ボタンは親指で押せる大きさにする。正誤は色に加えて記号と文言でも示す。
- 配色と文言のトーンは、既存の NISA 貧乏診断に合わせる。

## 6. 検証仕様

| 区分 | 内容 |
|---|---|
| 単体 | 採点、順位（同点・時間・チェックポイント）、シード付きシャッフル、名前の正規化、Cookie 署名 |
| 結合 | Worker と Durable Object を使った API の一連（参加→練習→全問回答→順位→結果発表）。`@cloudflare/vitest-plugin` を使う。時間切れは、保存した配信時刻を過去にずらして再現する |
| E2E | Playwright で、途中離脱→再開、30 秒超過後の再開、同名での再入場、二重回答、受付終了後の参加拒否を確認する |
| 負荷 | 20 人分の疑似参加で、回答 API の応答時間を測る |
| 実機 | 本番前に、iPhone と Android の標準ブラウザで通しで回答する |

## 7. 配置・運用

- Workers にデプロイ。`main` マージで本番、feature ブランチは Preview。初回だけ、Worker にシークレットがないため、本番用の値だけを入れたファイルをプロジェクトの外（例: `~/.config/nisa-binbo-quiz/prod.vars`、権限は 600）に作り、`npm run build` の後に `npx wrangler deploy --config dist/nisa_binbo_quiz/wrangler.json --secrets-file ~/.config/nisa-binbo-quiz/prod.vars` でシークレットごと登録する。登録が済んだらこの平文ファイルは消し、2 回目以降は通常のデプロイ経路に戻す。Preview では本番のシークレットを引き継がないため、本番とは別の値を `npx wrangler preview base-config secret put COOKIE_SECRET`（`SHUFFLE_SECRET`・`ADMIN_TOKEN`・`JOIN_CODE` も同様）で Previews Base に登録する。
- 管理トークン・Cookie の署名鍵・並べ替えの鍵・参加コードは、Cloudflare のシークレットに置く。参加コードは会場の QR コードの URL のフラグメントにだけ載せる。`SHUFFLE_SECRET` は配信済みの問題の並びも決めるため、イベントの途中で変更しない。変えるときは参加者・回答を全消去してからにする。
- イベント終了後に、問題ごとの正答率だけを控え（`GET /api/admin/stats` の `questions`）、ニックネーム・回答・得点を含む Durable Object のストレージを削除する。
- 問題の正解と解説は、金融庁・国税庁などの公開情報で裏取りし、`docs/06_QUESTIONS_SELECTED.md` に出典を残す。
- npm 運用は標準に従う（`package-lock.json` をコミット、CI は `npm ci`、`.npmrc` に `ignore-scripts=true`）。
