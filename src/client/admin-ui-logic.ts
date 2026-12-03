import { ADMIN_TOKEN_MIN_LENGTH, isAdminTokenFormat } from "../shared/admin-token";

const STEP_LABELS: Record<string, string> = {
  practice: "練習",
  "waiting-start": "開始待ち",
  done: "完走",
  result: "結果発表",
};

/** 管理画面で入力されたトークンを、その場で直せる文言のエラーにする */
export function adminTokenErrorMessage(token: string): string | null {
  if (isAdminTokenFormat(token)) return null;
  if (typeof token === "string" && token.length < ADMIN_TOKEN_MIN_LENGTH) return `管理トークンは${ADMIN_TOKEN_MIN_LENGTH}文字以上で入力してください`;
  return "管理トークンに使えない文字が入っています。貼り付けを確かめてください";
}

/** 管理集計の段キーを運営向けの表示名にする */
export function adminStepLabel(step: string): string {
  if (STEP_LABELS[step]) return STEP_LABELS[step];
  if (/^q\d+$/.test(step)) return `第 ${step.slice(1)} 問`;
  if (/^r\d+$/.test(step)) return `${step.slice(1)} 問目の順位`;
  return step;
}
