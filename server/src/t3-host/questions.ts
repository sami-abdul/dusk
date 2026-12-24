import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { answersMark, questionsMark, readQuestions, toldAnswers, type CardQuestion, type T3Answers, type T3Draft, type T3Drafts,
  type T3Question, type ToldAnswer } from '@dusk/shared/t3-asks';
import { hide } from './hide.js';

/**
 * The questions an agent asks with T3's own form. T3 keeps the words in one entry of the thread, and in another record
 * whether they still wait for an answer.
 */

/** A question as its card keeps it. `itemId` names the entry with its words. */
export type KeptQuestion = CardQuestion & { itemId: string };

/** That entry, as T3 has it. */
export interface QuestionItem {
  id: string;
  requestId: string;
  /** Null when a card cannot show every question whole. */
  questions: T3Question[] | null;
  status: string | null;
  /** What was answered, once it was. */
  answers: Record<string, unknown> | null;
}

const name = z.string().min(1).max(512);
const item = z.object({
  id: name, type: z.literal('user_input_request'), requestId: name, questions: z.unknown(), status: z.string().nullish().catch(null),
  questionAnswer: z.object({ answers: z.record(z.string(), z.unknown()) }).nullish().catch(null),
});

/** Reads an entry of a thread. Null for any entry that asks nothing. */
export function readItem(entry: unknown): QuestionItem | null {
  const read = item.safeParse(entry).data;
  return read ? { id: read.id, requestId: read.requestId, questions: readQuestions(read.questions), status: read.status ?? null,
    answers: read.questionAnswer?.answers ?? null } : null;
}

/** The same question with every token in its words hidden, and the mark of what the agent really asked. */
export function kept(requestId: string, itemId: string, questions: readonly T3Question[]): KeptQuestion {
  const maybe = (text: string | null) => (text === null ? null : hide(text));
  return {
    requestId, itemId, mark: questionsMark(requestId, questions),
    questions: questions.map((q) => ({
      ...q, header: hide(q.header), question: hide(q.question), initialAnswer: maybe(q.initialAnswer),
      options: q.options.map((one) => ({ label: hide(one.label), description: hide(one.description), value: maybe(one.value), preview: maybe(one.preview) })),
    })),
  };
}

/** The question of a card, or null when it shows none. */
export function questionOf(card: { metadata: Record<string, unknown> }): KeptQuestion | null {
  const question = card.metadata.t3Question as KeptQuestion | null | undefined;
  return question && typeof question === 'object' && Array.isArray(question.questions) ? question : null;
}
