import type { EventRoom } from "./event-room";

export interface Env {
  EVENT_ROOM: DurableObjectNamespace<EventRoom>;
  COOKIE_SECRET: string;
  SHUFFLE_SECRET: string;
  ADMIN_TOKEN: string;
}
