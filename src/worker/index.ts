import { Hono } from "hono";
import type { Env } from "./env";

export { EventRoom } from "./event-room";

/** このアプリが扱うイベントは 1 つだけ（2026-12-20 の NISA貧乏バー） */
const EVENT_ID = "nisa-binbo-bar-2026-12-20";

const app = new Hono<{ Bindings: Env }>().basePath("/api");

app.get("/health", async (c) => {
  const room = c.env.EVENT_ROOM.get(c.env.EVENT_ROOM.idFromName(EVENT_ID));
  return c.json({ ok: true, eventStatus: await room.getStatus() });
});

export default app;
