import type { EventRoom } from "./event-room";

export interface Env {
  EVENT_ROOM: DurableObjectNamespace<EventRoom>;
  COOKIE_SECRET: string;
  SHUFFLE_SECRET: string;
  ADMIN_TOKEN: string;
  /** 短い管理 PIN がロックされたときだけ使う非常用の長いトークン。未設定なら全経路が server-misconfigured になる */
  ADMIN_RECOVERY_TOKEN?: string;
  /** 参加コード。会場の QR コードの URL（#c=<コード>）にだけ入れ、参加の要求に必ず添えてもらう */
  JOIN_CODE: string;
  /** テスト用バインディング。これがある環境（結合テストだけ）で testOnlyClearAdminAuth が動く。本番には置かない */
  NISA_TEST_AUTH_CLEAR?: string;
}
