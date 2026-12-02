import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import type { z } from "zod";
import { isAdminTokenFormat } from "../shared/admin-token";
import type { ApiErrorCode, StateView } from "../shared/types";
import { signPid, verifyPid } from "./cookie";
import type { Env } from "./env";
import { EVENT_ID } from "./event-id";
import { parseNickname } from "./name";
import { normalizeRoomState } from "./room-state";
import { matchesSecret } from "./secret-match";
import { JOIN_CODE_MAX, answerBody, joinBody, nextBody, removeBody, resetBody, startBody, statusBody } from "./schemas";

export { EventRoom } from "./event-room";

/** __Host- を付けると、ほかのサブドメインから同じ名前の Cookie を上書きされない（Secure・Path=/・Domain なしが条件） */
const PID_COOKIE = "__Host-pid";
/** Cookie の有効期限。イベントは 1 日なので、前日のリハーサルから当日まで持てば足りる */
const PID_COOKIE_MAX_AGE_S = 3 * 24 * 60 * 60;
const BODY_LIMIT_BYTES = 4 * 1024;

type AppEnv = { Bindings: Env; Variables: { serverNow: number } };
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

/** Cookie の参加者 ID。署名が合わなければ null。参加者を見分けるルートでだけ呼ぶ（/health は鍵の設定に左右させない） */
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

function fail(c: Context, status: 400 | 401 | 403 | 404 | 409 | 413 | 500, error: ApiErrorCode) {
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

const ROOM_ERROR_STATUS = { "no-participant": 401, "not-current": 409 } as const;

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

// 管理 API は Authorization: Bearer <ADMIN_TOKEN> を要求する
admin.use(async (c, next) => {
  if (!isAdminTokenFormat(c.env.ADMIN_TOKEN)) throw new Error("ADMIN_TOKEN must contain only visible ASCII characters (no whitespace)");
  const header = c.req.header("Authorization");
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
  if (!(await matchesSecret(token, c.env.ADMIN_TOKEN, "ADMIN_TOKEN"))) return fail(c, 403, "forbidden");
  await next();
});

admin.get("/stats", async (c) => c.json(await room(c).adminStats()));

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
  await room(c).reset();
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
