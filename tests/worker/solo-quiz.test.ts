import { expect, test } from "vitest";
import { Player, adminRequest } from "./helpers";
import { PRACTICE, QUESTIONS } from "../../src/worker/questions";

test("一人用クイズの全問を解いても、本番の参加者や進行は変わらない", async () => {
  const before = await (await adminRequest("/api/admin/stats")).json();
  const p = new Player();
  for (const question of [PRACTICE, ...QUESTIONS]) {
    const response = await p.request(`/api/solo/question/${question.id}`);
    expect(response.status).toBe(200);
    const view = await response.json() as Record<string, unknown>;
    expect(view).not.toHaveProperty("answerIndex");
    expect(view).not.toHaveProperty("explanation");
    const answer = await p.post("/api/solo/answer", { qid: question.id, choice: question.choices[question.answerIndex] });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ correct: true, correctText: question.choices[question.answerIndex] });
    expect(answer.headers.get("set-cookie")).toBeNull();
  }
  expect((await p.post("/api/solo/answer", { qid: "q1", choice: "無効な選択肢" })).status).toBe(400);
  const after = await (await adminRequest("/api/admin/stats")).json();
  expect(after).toEqual(before);
});
