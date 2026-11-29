import { z } from "zod";
import { CHOICES_COUNT } from "./questions";

/** ニックネームの中身の検査は parseNickname が受け持つ。ここでは型と、極端な長さだけを弾く */
export const joinBody = z.object({ nickname: z.string().max(512) });

export const answerBody = z.object({
  qid: z.string().regex(/^(?:practice\d|q\d{1,2})$/),
  choiceIndex: z.number().int().min(0).max(CHOICES_COUNT - 1),
});

export const nextBody = z.object({ step: z.number().int().min(0).max(100) });

export const statusBody = z.object({ status: z.enum(["open", "closed", "revealed"]) });

/** 取り消せない操作なので、決まった文字列を添えたときだけ受け付ける */
export const resetBody = z.object({ confirm: z.literal("RESET") });
