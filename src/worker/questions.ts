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

/** 問題データの形が前提と違えば、読み込んだ時点で止める（出題中に壊れるより早く気づくため） */
function checked(qs: readonly Question[]): readonly Question[] {
  for (const q of qs) {
    if (q.choices.length !== CHOICES_COUNT || !(q.answerIndex >= 0 && q.answerIndex < CHOICES_COUNT)) {
      throw new Error(`question ${q.id} must have ${CHOICES_COUNT} choices and a valid answerIndex`);
    }
  }
  return qs;
}

export const PRACTICE: Question = checked(practiceData)[0];
export const QUESTIONS: readonly Question[] = checked(questionData);
