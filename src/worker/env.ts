import type { EventRoom } from "./event-room";

export interface Env {
  EVENT_ROOM: DurableObjectNamespace<EventRoom>;
  COOKIE_SECRET: string;
  SHUFFLE_SECRET: string;
  ADMIN_TOKEN: string;
  /** 参加コード。会場の QR コードの URL（?c=<コード>）にだけ入れ、参加の要求に必ず添えてもらう */
  JOIN_CODE: string;
}
