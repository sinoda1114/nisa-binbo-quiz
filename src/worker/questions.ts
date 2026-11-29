import practiceData from "../questions/practice.json";
import questionData from "../questions/questions.json";

/** 正解を含む問題。サーバーだけが持つ（クライアントへは text と並べ替えた choices だけを渡す） */
export interface Question {
  id: string;
  level: number;
  text: string;
  choices: string[];
  answerIndex: number;
  explanation: string;
}

/** 選択肢の数。入力検証（choiceIndex は 0〜3）もこの前提で書いている */
export const CHOICES_COUNT = 4;

/** 問題 ID の形。回答の入力検証（schemas.ts）もこれを使う */
export const QUESTION_ID_PATTERN = /^(?:practice\d|q\d{1,2})$/;

/** 問題データの形が前提と違えば、読み込んだ時点で止める（出題中に壊れるより早く気づくため） */
export function validateQuestions(qs: readonly Question[]): readonly Question[] {
  for (const q of qs) {
    if (!QUESTION_ID_PATTERN.test(q.id)) throw new Error(`question id ${q.id} does not match ${QUESTION_ID_PATTERN}`);
    if (q.choices.length !== CHOICES_COUNT || !Number.isInteger(q.answerIndex) || !(q.answerIndex >= 0 && q.answerIndex < CHOICES_COUNT)) {
      throw new Error(`question ${q.id} must have ${CHOICES_COUNT} choices and a valid answerIndex`);
    }
  }
  return qs;
}

export const PRACTICE: Question = validateQuestions(practiceData)[0];
export const QUESTIONS: readonly Question[] = validateQuestions(questionData);

if (new Set([PRACTICE.id, ...QUESTIONS.map((q) => q.id)]).size !== QUESTIONS.length + 1) {
  throw new Error("question ids must be unique");
}
