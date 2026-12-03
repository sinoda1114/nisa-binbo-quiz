import { z } from "zod";
import { CHOICES_COUNT, QUESTION_ID_PATTERN } from "./questions";

/** ニックネームの中身の検査は parseNickname が受け持つ。ここでは型と、極端な長さだけを弾く */
/** 参加コードの長さの上限。JOIN_CODE はこれ以内（32〜256 文字）で設定する */
export const JOIN_CODE_MAX = 256;

export const joinBody = z.object({ nickname: z.string().max(512), code: z.string().max(JOIN_CODE_MAX), rejoin: z.boolean().optional() });

export const answerBody = z.object({
  qid: z.string().regex(QUESTION_ID_PATTERN),
  choiceIndex: z.number().int().min(0).max(CHOICES_COUNT - 1),
});

export const nextBody = z.object({ step: z.number().int().min(0).max(100) });

export const removeBody = z.object({ nickname: z.string().max(512) });

export const statusBody = z.object({ status: z.enum(["open", "closed", "revealed"]) });

/** 取り消せない操作なので、決まった文字列を添えたときだけ受け付ける */
export const resetBody = z.object({ confirm: z.literal("RESET"), answer: z.string().trim().min(1), generation: z.number().int() });

/** 同期クイズの開始も受付を閉じる操作なので、決まった文字列を添えたときだけ受け付ける */
export const startBody = z.object({ confirm: z.literal("START") });
