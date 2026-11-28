import { DurableObject } from "cloudflare:workers";
import type { EventStatus } from "../shared/types";
import type { Env } from "./env";

/** 1 イベント = 1 インスタンス。参加者・進行・時間切れ・イベント状態を持つ唯一の場所。 */
export class EventRoom extends DurableObject<Env> {
  async getStatus(): Promise<EventStatus> {
    return (await this.ctx.storage.get<EventStatus>("status")) ?? "waiting";
  }
}
