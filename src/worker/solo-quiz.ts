import { PRACTICE, QUESTIONS } from "./questions";
import { qIndexOfId, resultView } from "./views";

export function soloQuestion(qid: string) {
  const question = [PRACTICE, ...QUESTIONS].find((q) => q.id === qid);
  if (!question) return null;
  const choices = [...question.choices];
  const random = new Uint32Array(1);
  for (let i = choices.length - 1; i > 0; i--) {
    const range = i + 1;
    const limit = Math.floor(2 ** 32 / range) * range;
    do { crypto.getRandomValues(random); } while (random[0] >= limit);
    const j = random[0] % range;
    [choices[i], choices[j]] = [choices[j], choices[i]];
  }
  return { qid: question.id, text: question.text, choices, figure: question.figure };
}

export function soloAnswer(qid: string, choice: string | null) {
  const question = [PRACTICE, ...QUESTIONS].find((q) => q.id === qid);
  const index = qIndexOfId(qid);
  if (!question || index === null) return null;
  const choiceIndex = choice === null ? null : question.choices.indexOf(choice);
  if (choiceIndex !== null && choiceIndex < 0) return null;
  return resultView(index, { qid, choiceIndex, correct: choiceIndex !== null && choiceIndex === question.answerIndex, elapsedMs: 0, timedOut: choiceIndex === null });
}
