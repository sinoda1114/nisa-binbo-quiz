import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import type { z } from "zod";
import { ADMIN_TOKEN_MIN_LENGTH, ADMIN_TOKEN_UNTHROTTLED_LENGTH, isAdminTokenFormat, isTrivialToken } from "../shared/admin-token";
import type { ApiErrorCode, StateView } from "../shared/types";
import { hmacSha256Hex, signPid, verifyPid } from "./cookie";
import type { Env } from "./env";
import { EVENT_ID } from "./event-id";
import { parseNickname } from "./name";
import { normalizeRoomState } from "./room-state";
import { matchesSecret } from "./secret-match";
import { soloAnswer, soloQuestion } from "./solo-quiz";
import { adminReview } from "./views";
import { JOIN_CODE_MAX, answerBody, joinBody, nextBody, removeBody, resetBody, startBody, statusBody } from "./schemas";

export { EventRoom } from "./event-room";

/** __Host- を付けると、ほかのサブドメインから同じ名前の Cookie を上書きされない（Secure・Path=/・Domain なしが条件） */
const PID_COOKIE = "__Host-pid";
/** Cookie の有効期限。イベントは 1 日なので、前日のリハーサルから当日まで持てば足りる */
const PID_COOKIE_MAX_AGE_S = 3 * 24 * 60 * 60;
/** 管理セッションの Cookie。PIN そのものではなく、現在の管理トークンに紐づく HMAC 入りの短期証明を入れる */
const ADMIN_COOKIE = "__Host-admin";
const ADMIN_SESSION_MAX_AGE_S = 12 * 60 * 60;
const BODY_LIMIT_BYTES = 4 * 1024;

type AppEnv = { Bindings: Env; Variables: { serverNow: number; adminAuthMethod: "recovery" | "session" | "pin" | "token" } };
type Ctx = Context<AppEnv>;

const app = new Hono<AppEnv>().basePath("/api");

app.use(secureHeaders());
// 参加者ごと・刻々と変わる応答なので、途中のキャッシュに残させない。エラー応答にも付くよう先に置く
app.use(async (c, next) => {
  c.set("serverNow", Date.now());
  await next();
  c.header("Cache-Control", "no-store");
  // 画面が通信遅延を差し引いて締切を計算できるようにする。時刻そのものは秘密ではない
  c.header("X-Server-Now", String(c.get("serverNow")));
});
// 別のサイトからの書き込み（CSRF）を Origin / Sec-Fetch-Site で弾く。SameSite=Lax の Cookie と二重に守る。
// API はエラーを JSON で返す決まりなので、Hono の csrf() のプレーンテキスト応答は使わない
const SAFE_METHOD_RE = /^(GET|HEAD|OPTIONS)$/;
const CSRF_CONTENT_TYPE_RE = /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/(plain|ping))\b/i;
app.use(async (c, next) => {
  if (!SAFE_METHOD_RE.test(c.req.method) && CSRF_CONTENT_TYPE_RE.test(c.req.header("Content-Type") ?? "text/plain")) {
    const secFetchSiteOk = c.req.header("Sec-Fetch-Site") === "same-origin";
    const origin = c.req.header("Origin");
    const originOk = origin !== undefined && origin === new URL(c.req.url).origin;
    if (!secFetchSiteOk && !originOk) return fail(c, 403, "forbidden");
  }
  await next();
});
app.use(bodyLimit({ maxSize: BODY_LIMIT_BYTES, onError: (c) => fail(c, 413, "invalid-request") }));

/** Cookie の参加者 ID。署名が合わなければ null。参加者を見分けるルートでだけ呼ぶ（/health では呼ばない） */
function currentPid(c: Ctx): Promise<string | null> {
  return verifyPid(getCookie(c, PID_COOKIE), c.env.COOKIE_SECRET);
}

function room(c: Ctx) {
  return c.env.EVENT_ROOM.get(c.env.EVENT_ROOM.idFromName(EVENT_ID));
}

/** デプロイ直後の旧 Durable Object は clockNow を返さない。新しい形も古い形も StateView にそろえる */
function stateFromRoom(c: Ctx, value: unknown): StateView {
  const normalized = normalizeRoomState(value, Date.now());
  c.set("serverNow", normalized.clockNow);
  return normalized.state;
}

function fail(c: Context, status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503, error: ApiErrorCode) {
  return c.json({ error }, status);
}

/** JSON の本文を schema で検証する。壊れた JSON も形の違いも、同じ invalid-request にする */
async function readBody<T extends z.ZodType>(c: Ctx, schema: T): Promise<z.infer<T> | null> {
  // JSON 以外の形式は読まない（フォーム送信など、事前確認なしに別のサイトから送れる形式を通さない）
  const mediaType = c.req.header("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") return null;
  const raw = await c.req.json().catch(() => undefined);
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

async function issueCookie(c: Ctx, pid: string) {
  setCookie(c, PID_COOKIE, await signPid(pid, c.env.COOKIE_SECRET), {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: PID_COOKIE_MAX_AGE_S,
  });
}

async function adminSessionValue(c: Ctx, expiresAt: number): Promise<string> {
  // 管理トークンに紐づける。トークンを入れ替えたら、発行済みの管理セッションも無効になる。
  // proof は署名の中にだけ入れて値には載せない。載せると、Cookie を写し取られたときに
  // 管理トークンの候補を手元で照合する材料を渡すことになる。検証はサーバー側で同じ値を組み立て直して行う
  const proof = await hmacSha256Hex(`admin-token:${c.env.ADMIN_TOKEN}`, c.env.COOKIE_SECRET);
  const payload = `admin.${expiresAt}.${proof}`;
  const signature = await hmacSha256Hex(`admin-session:${payload}`, c.env.COOKIE_SECRET);
  return `${expiresAt}.${signature}`;
}

async function issueAdminSession(c: Ctx): Promise<void> {
  const expiresAt = Date.now() + ADMIN_SESSION_MAX_AGE_S * 1000;
  setCookie(c, ADMIN_COOKIE, await adminSessionValue(c, expiresAt), {
    httpOnly: true,
    secure: true,
    // 管理 API を呼ぶのは同一オリジンの fetch だけなので Strict で動作は変わらず、
    // 別サイトからの遷移に乗る送信を止められる
    sameSite: "Strict",
    path: "/",
    // Max-Age は付けずブラウザーを閉じると消えるセッション Cookie にする。共有端末で閉じれば終わる方が安全で、
    // 期限はサーバー側で 12 時間に限っている（「前回のタブを復元」で残っても期限切れなら使えない）
  });
}

async function hasAdminSession(c: Ctx): Promise<boolean> {
  const value = getCookie(c, ADMIN_COOKIE);
  if (!value) return false;
  const expiresAt = Number(value.split(".", 1)[0]);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  return matchesSecret(value, await adminSessionValue(c, expiresAt), "ADMIN_SESSION");
}

const ROOM_ERROR_STATUS = { "no-participant": 401, "not-current": 409 } as const;

/** 必須シークレットの欠落をデプロイ後すぐに見つけられるようにする。退路の非常用トークンと秘密の質問の回答も常に必須にする */
function missingConfigSecret(env: Env): string | null {
  for (const name of ["COOKIE_SECRET", "SHUFFLE_SECRET", "JOIN_CODE", "ADMIN_TOKEN", "ADMIN_RESET_ANSWER"] as const) {
    // 空白だけの値は設定がないのと同じ欠落として扱う
    if (typeof env[name] !== "string" || env[name].trim().length === 0) return name;
  }
  // 長さの不足もここで止める。ヘルスチェックは通るのに参加 API だけが動かない状態を避ける。
  // 照合や署名には前後の空白を含めた生の値を使うので、長さも生の値で測る（空白だけの値は前段で欠落として止まる）
  if (env.COOKIE_SECRET.length < 32) return "COOKIE_SECRET";
  if (env.SHUFFLE_SECRET.length < 32) return "SHUFFLE_SECRET";
  if (env.JOIN_CODE.length < 32 || env.JOIN_CODE.length > 256) return "JOIN_CODE";
  // 形式の不備もここで止める。短い PIN を許す設計なので、桁の足りない PIN を入れる誤りを
  // ヘルスチェックで検知できるようにする。値そのものはログに出さない
  if (!isAdminTokenFormat(env.ADMIN_TOKEN) || isTrivialToken(env.ADMIN_TOKEN)) return "ADMIN_TOKEN";
  const recovery = env.ADMIN_RECOVERY_TOKEN;
  if (typeof recovery !== "string" || !isAdminTokenFormat(recovery) || recovery.length < ADMIN_TOKEN_UNTHROTTLED_LENGTH || isTrivialToken(recovery)) {
    return "ADMIN_RECOVERY_TOKEN";
  }
  // 長すぎる回答はリセット要求の本文（4KB 上限）に乗らず、正解でも必ずはじかれる設定ミスになる。
  // JSON のエスケープと他の項目の分を見て、UTF-8 で 1024 バイトまでに抑える。
  // 制御文字は JSON で \uXXXX に膨らむうえ、端末からの入力が難しいので設定自体を拒否する
  // 参加コードは会場で配る値なので、管理の資格情報と同じ値は設定ミスとして拒否する。
  // 同じ値だと配布したコードがそのまま管理権限（非常用トークンは無制限の認証）になる
  // COOKIE_SECRET と同じ値だと、配った参加コードが管理セッションの署名鍵になり、
  // 短い PIN をセッション認証の経由で試行回数の制限なく照合できてしまう
  if (env.JOIN_CODE === env.ADMIN_TOKEN || env.JOIN_CODE === recovery || env.JOIN_CODE === env.COOKIE_SECRET) return "JOIN_CODE";
  // 通常と非常用が同じ値だと、控えとして保管した非常用トークンが日常の管理認証に使えてしまい、
  // 長い管理トークンの運用で非常用を受け付けないという分離が成り立たない
  if (recovery && env.ADMIN_TOKEN === recovery) return "ADMIN_RECOVERY_TOKEN";
  // 秘密の質問の回答も他の資格情報と使い回さない。参加コードと同じなら会場の QR で回答まで配ることになり、
  // 管理系トークンと同じならそのトークンが漏れた時点で回答の確認が独立した防御にならない。
  // 照合時と同じく前後の空白を落として NFC に正規化してから比べる
  const normalizedAnswer = (env.ADMIN_RESET_ANSWER as string).trim().normalize("NFC");
  const credentials = [env.JOIN_CODE, env.ADMIN_TOKEN, recovery].filter((v): v is string => typeof v === "string");
  if (credentials.some((v) => v.trim().normalize("NFC") === normalizedAnswer)) return "ADMIN_RESET_ANSWER";
  // 前段のループで空でない文字列であることは確かめ済み
  const resetAnswer = env.ADMIN_RESET_ANSWER as string;
  if (new TextEncoder().encode(resetAnswer).length > 1024) return "ADMIN_RESET_ANSWER";
  if (/[\u0000-\u001f\u007f]/.test(resetAnswer)) return "ADMIN_RESET_ANSWER";
  return null;
}

// ログアウトは自分の Cookie を消すだけなので認証は要らない。長いトークンや非常用トークンで開いたときも必ず終了できる。
// 必須シークレットの検査より前に置く。設定が欠けている間も、共有端末の Cookie だけは消せるようにするため
// CSRF はグローバルの Origin / Sec-Fetch-Site 検査と SameSite=Strict で防ぐ。消えたあとの再ログインには PIN が要る
app.post("/admin/logout", async (c) => {
  setCookie(c, ADMIN_COOKIE, "", {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: "/",
    maxAge: 0,
  });
  return c.json({ ok: true });
});

app.use("*", async (c, next) => {
  const missing = missingConfigSecret(c.env);
  // 欠けたシークレットの名前は運営のログにだけ出す。認証のない応答に内部の構成を返さない
  if (missing) {
    console.error(`required secret is missing or blank: ${missing}`);
    return c.json({ error: "server-misconfigured" }, 500);
  }
  await next();
});

app.get("/solo/question/:qid", (c) => {
  const question = soloQuestion(c.req.param("qid"));
  return question ? c.json(question) : fail(c, 404, "not-found");
});

app.post("/solo/answer", async (c) => {
  if (c.req.header("Content-Type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") return fail(c, 400, "invalid-request");
  const body: unknown = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || !("qid" in body) || !("choice" in body) || typeof body.qid !== "string" || (body.choice !== null && typeof body.choice !== "string")) return fail(c, 400, "invalid-request");
  const result = soloAnswer(body.qid, body.choice);
  return result ? c.json(result) : fail(c, 400, "invalid-request");
});

app.get("/health", async (c) => c.json({ ok: true, eventStatus: await room(c).getStatus() }));

app.post("/join", async (c) => {
  const body = await readBody(c, joinBody);
  if (!body) return fail(c, 400, "invalid-request");
  // 会場の QR コードを読んだ人だけが参加できる（URL を知っただけの外部の人に、参加者の枠を使い切らせない）
  if (c.env.JOIN_CODE.length > JOIN_CODE_MAX) throw new Error(`JOIN_CODE must be at most ${JOIN_CODE_MAX} characters`);
  if (!(await matchesSecret(body.code, c.env.JOIN_CODE, "JOIN_CODE"))) return fail(c, 403, "bad-code");
  const name = parseNickname(body.nickname);
  if (!name.ok) return c.json({ error: "invalid-name", reason: name.reason }, 400);
  const result = await room(c).join(name.nickname, name.nameKey, await currentPid(c), body.rejoin === true);
  if (!result.ok) return fail(c, 409, result.error);
  await issueCookie(c, result.pid);
  const state = stateFromRoom(c, await room(c).getState(result.pid));
  return c.json({ rejoined: result.rejoined, state });
});

app.get("/state", async (c) => c.json(stateFromRoom(c, await room(c).getState(await currentPid(c)))));

app.post("/answer", async (c) => {
  const pid = await currentPid(c);
  if (!pid) return fail(c, 401, "no-participant");
  const body = await readBody(c, answerBody);
  if (!body) return fail(c, 400, "invalid-request");
  const result = await room(c).answer(pid, body.qid, body.choiceIndex);
  if (!result.ok) return fail(c, ROOM_ERROR_STATUS[result.error], result.error);
  const value = result.value as typeof result.value & { clockNow?: unknown };
  const { clockNow, ...response } = value;
  c.set("serverNow", typeof clockNow === "number" ? clockNow : Date.now());
  return c.json(response);
});

app.post("/next", async (c) => {
  const pid = await currentPid(c);
  if (!pid) return fail(c, 401, "no-participant");
  const body = await readBody(c, nextBody);
  if (!body) return fail(c, 400, "invalid-request");
  const result = await room(c).next(pid, body.step);
  if (!result.ok) return fail(c, ROOM_ERROR_STATUS[result.error], result.error);
  return c.json(stateFromRoom(c, result.value));
});

app.get("/ranking", async (c) => {
  const pid = await currentPid(c);
  if (!pid) return fail(c, 401, "no-participant");
  const result = await room(c).ranking(pid);
  if (!result.ok) return fail(c, ROOM_ERROR_STATUS[result.error], result.error);
  return result.value ? c.json(result.value) : fail(c, 409, "not-available");
});

const admin = new Hono<AppEnv>();

/** IPv6 アドレスを /64 の接頭辞へ丸める。1 台がホスト部を変えて送信元ごとの上限を回れないようにする。
    圧縮（::）をいったん 8 桁へ展開してから先頭 4 桁を取る。IPv4 や読めない値はそのまま返す */
function roundIpv6To64(source: string): string {
  if (!source.includes(":")) return source;
  const lower = source.toLowerCase();
  const halves = lower.split("::");
  if (halves.length > 2) return lower;
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];
  if (left.length + right.length > 8) return lower;
  // ゼロ除去（4 桁のゼロはフィルタで消えないようそのまま残し、桁数だけで埋める）
  const hextets = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  if (hextets.length !== 8 || hextets.some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return lower;
  // 先頭のゼロを落とした正規形に揃える。"0db8" と "db8" が別の区画にならないようにする
  return hextets.slice(0, 4).map((h) => parseInt(h, 16).toString(16)).join(":");
}

async function adminAttemptKey(c: Ctx): Promise<string> {
  // IP アドレスそのものを部屋のストレージに残さない。送信元ごとの失敗回数だけを数えられればよい
  // Pseudo IPv4（Overwrite Headers）のゾーンでは CF-Connecting-IP が擬似 IPv4（240.0.0.0/4）に置き換わり、
  // 元の IPv6 は CF-Connecting-IPv6 に入る。そのときだけ補助ヘッダーを使う。
  // 無条件に優先すると、上書きの効かない経路で利用者が補助ヘッダーを付けて送信元を偽れる
  const connectingIp = c.req.header("CF-Connecting-IP") ?? "unknown";
  // アドレス全体がドット区切りの IPv4 であることを確かめる。先頭だけ読むと 240e:: のような IPv6 を擬似 IPv4 と誤る
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(connectingIp);
  const firstOctet = ipv4Match ? Number.parseInt(ipv4Match[1] ?? "", 10) : NaN;
  const pseudoV4 = firstOctet >= 240 && firstOctet <= 255;
  const source = roundIpv6To64((pseudoV4 ? c.req.header("CF-Connecting-IPv6") : undefined) ?? connectingIp);
  return hmacSha256Hex(`admin-auth:${source}`, c.env.COOKIE_SECRET);
}

// 管理 API は Authorization: Bearer <ADMIN_TOKEN> を要求する。
// 短い PIN も使える代わりに、送信元ごとの上限と全体の上限で総当たりを止める
admin.use(async (c, next) => {
  const authorization = c.req.header("Authorization");
  const bearerMatch = authorization?.match(/^Bearer[ \t]+(\S+)$/i);
  const token = bearerMatch?.[1];
  // Authorization が壊れているときは Cookie へ逃がさない。小文字の bearer もスキームどおり受け取る
  if (authorization !== undefined && token === undefined) return fail(c, 403, "forbidden");
  // 32 文字以上の乱数ならオンライン総当たりは現実的でないためロックしない。
  // 短い PIN のときだけ、送信元ごとの上限に加えて全体の上限もかけ、IP を変えた総当たりを抑える
  const usePinThrottle = c.env.ADMIN_TOKEN.length < ADMIN_TOKEN_UNTHROTTLED_LENGTH;

  // 必須の非常用トークンは PIN のロック対象外にする。紛失時や妨害時の退路なので、長い乱数だけを許可する
  // 形式と長さは前段の設定検査が保証している
  if (usePinThrottle && c.env.ADMIN_RECOVERY_TOKEN !== undefined && token && (await matchesSecret(token, c.env.ADMIN_RECOVERY_TOKEN, "ADMIN_RECOVERY_TOKEN"))) {
    c.set("adminAuthMethod", "recovery");
    await next();
    return;
  }

  // セッションは短い PIN の運用だけで使う。再開できるのは Authorization を付けない要求だけにし、
  // 明示した PIN は通常どおり上限つきで照合する（誤入力を成功に見せず、総当たりも止める）
  if (usePinThrottle && authorization === undefined && (await hasAdminSession(c))) {
    c.set("adminAuthMethod", "session");
    await next();
    return;
  }
  if (!token) return fail(c, 403, "forbidden");

  let matched = false;
  let finishValid = false;
  if (usePinThrottle) {
    const attemptKeys = [await adminAttemptKey(c), "global"];
    // 累計の上限は時間窓で戻らない永久カウントにする。時間窓だけだと総当たりの総量が止まらない。
    // キーは管理トークンの値から決める。漏えいや妨害でロックされたときは、運営者がトークンを入れ替えれば数え直しになる
    // キーは非常用トークンを鍵にした HMAC にする。鍵なしだとストレージを読める人が手元で PIN の候補を照合できる。
    // 非常用トークンの入れ替えで累計は数え直しになるが、入れ替えは紛失時だけの稀な操作とする
    // 前段の設定検査が非常用トークンの形式を保証している（無ければ全経路が 500 で止まる）
    const cumulativeKey = await hmacSha256Hex(`pin-cumulative:${c.env.ADMIN_TOKEN}`, c.env.ADMIN_RECOVERY_TOKEN as string);
    const attemptId = crypto.randomUUID();
    const retryAfterMs = await room(c).beginAdminAuth(attemptKeys, attemptId, cumulativeKey);
    if (retryAfterMs < 0) {
      // 永久停止は運営者が打つまで気づけない。入れ替えの判断材料にするため値は出さずに一行残す
      console.warn("admin PIN retired: cumulative failure cap reached");
      return fail(c, 403, "pin-retired");
    }
    if (retryAfterMs > 0) {
      c.header("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
      return fail(c, 429, "rate-limited");
    }
    try {
      matched = await matchesSecret(token, c.env.ADMIN_TOKEN, "ADMIN_TOKEN", ADMIN_TOKEN_MIN_LENGTH);
    } finally {
      finishValid = await room(c).finishAdminAuth(attemptKeys, attemptId, matched, cumulativeKey);
    }
  } else {
    matched = await matchesSecret(token, c.env.ADMIN_TOKEN, "ADMIN_TOKEN", ADMIN_TOKEN_MIN_LENGTH);
  }
  // 確定が期限切れで無効だったときは正誤を返さず操作も実行しない。数えられない試行で正誤を区別できないようにし、
  // 画面が諦めたあとの古い要求でやり直した操作や新しい状態を上書きしないため。利用者はもう一度送ればよい
  if (usePinThrottle && !finishValid) return fail(c, 503, "auth-expired");
  if (!matched) return fail(c, 403, "forbidden");
  c.set("adminAuthMethod", usePinThrottle ? "pin" : "token");
  await next();
  // 後続の処理が成功した応答にだけセッションを発行する。エラー応答に乗ると、
  // 入力へ戻った利用者の端末に Cookie だけが残り、共有端末で次の人が再読み込みで入れてしまう
  if (usePinThrottle && c.res.status < 400) await issueAdminSession(c);
  return;
});

admin.get("/stats", async (c) => c.json(await room(c).adminStats()));

// 問題の振り返りは静止データなので部屋を介さず返す。正解を含むが、ここまで来るには管理の認証が要る
admin.get("/review", (c) => c.json(adminReview()));
admin.get("/presenter", async (c) => c.json(await room(c).presenterView()));

admin.post("/status", async (c) => {
  const body = await readBody(c, statusBody);
  if (!body) return fail(c, 400, "invalid-request");
  const result = await room(c).setStatus(body.status);
  return result.ok ? c.json({ eventStatus: result.status }) : fail(c, 409, "invalid-transition");
});

admin.post("/start", async (c) => {
  const body = await readBody(c, startBody);
  if (!body) return fail(c, 400, "invalid-request");
  const result = await room(c).start();
  return result.ok ? c.json({ ok: true, eventStatus: result.status }) : c.json({ error: "invalid-transition", reason: result.reason }, 409);
});

admin.post("/remove", async (c) => {
  const body = await readBody(c, removeBody);
  if (!body) return fail(c, 400, "invalid-request");
  const name = parseNickname(body.nickname);
  if (!name.ok) return fail(c, 400, "invalid-name");
  const result = await room(c).removeParticipant(name.nameKey);
  if (result === "removed") return c.json({ ok: true });
  return result === "not-found" ? fail(c, 404, "not-found") : fail(c, 409, "not-available");
});


admin.post("/reset", async (c) => {
  const body = await readBody(c, resetBody);
  if (!body) return fail(c, 400, "invalid-request");
  // 全データ消去だけは、管理トークンを抜かれても止められるよう秘密の質問で二重に止める。
  // 質問の内容は画面にも出さず、答えを知る運営者だけが消せる
  // 回答は管理トークンを抜かれたときの最後の止めなので、認証の方法に関係なく上限をかける。
  // PIN 認証の回数とは別の系統で数える。正しい PIN で入るたびに失敗が消える系統だと、回答の総当たりを止められないため。
  // 会場の送信元が PIN でロックされてもこの系統は影響されないので、非常用トークンでも上限を外さない
  // 確認した時点の世代を必須にする。省略して処理時点の世代を採用すると、認証の待ちで遅れた要求が
  // 受付の再開後の参加者まで消してしまう。curl などでは先に stats の世代を確かめてから送る
  const generation = body.generation;
  // 全データ消去は、日常の PIN やブラウザーのセッションでは受け付けず、
  // 運営者だけが保管する非常用トークン（長い管理トークンの運用では管理トークン）を要求する。
  // PIN を抜かれただけでは、回答の総当たりを試すことすらできない
  const method = c.get("adminAuthMethod");
  if (method !== "recovery" && method !== "token") return fail(c, 403, "reset-requires-recovery");
  // 回答は非常用トークンまで抜かれたときの最後の止め。3 回外すと完全にロックし、
  // 総当たりの試行を根本から絞る。回答の値ごとに数えるため、
  // 運営者がシークレットの回答を更新すればロックは解ける（攻撃者には更新できない）。
  // 照合は Durable Object が自分のシークレットで行い、ここでは生の回答を渡すだけにする。
  // 照合済みの結果を引数で渡す作りだと、別の経路やデプロイ切り替え中の版から確認を飛ばせてしまう
  // 照合は Durable Object が自分のシークレットで行う。こちらの設定の指紋を渡し、
  // シークレット更新直後のずれがある間は、誤答の計上も消去もしないようにする
  const answerFingerprint = await hmacSha256Hex(`reset-fp:${(c.env.ADMIN_RESET_ANSWER as string).trim().normalize("NFC")}`, "reset-answer-fingerprint-fixed-key-000000");
  const outcome = await room(c).tryResetWithAnswer(body.answer, generation, answerFingerprint);
  if (outcome === "skew") return fail(c, 409, "config-skew");
  if (outcome === "locked") return fail(c, 403, "reset-locked");
  if (outcome === "wrong") return fail(c, 403, "bad-reset-answer");
  if (outcome === "stale") return fail(c, 409, "stale-generation");
  return c.json({ ok: true });
});


app.route("/admin", admin);

// API はエラーを JSON で返す。Hono 既定のプレーンテキストにすると、画面側の res.json() が二次的に落ちる
app.onError((err, c) => {
  console.error(err);
  return fail(c, 500, "internal");
});
app.notFound((c) => fail(c, 404, "not-found"));

export default app;
