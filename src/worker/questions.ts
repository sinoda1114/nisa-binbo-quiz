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

export const PRACTICE: Question = practiceData[0];
export const QUESTIONS: readonly Question[] = questionData;
