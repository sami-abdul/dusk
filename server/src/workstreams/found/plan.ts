import type { z } from 'zod';
import type { WorkstreamsFinding } from '../../types.js';
import { Answering, answerSchema } from './answer.js';
import type { Work, WorkFacts } from './facts.js';
import { keeping, layOver, type LastList } from './last.js';
import { asking, type Asked } from './question.js';
import type { Sorted } from './rules.js';
import { inTurns } from './slices.js';

/** Why no plan sorted the list, and the same in words for the person. */
export interface WhyNot {
  reason: NonNullable<WorkstreamsFinding['reason']>;
  note: string;
}

/** One question to the plan that the person picked, answered with its name on screen, or why it did not answer. */
export type Ask = <T>(
  question: string, schema: Record<string, unknown>, validator: z.ZodType<T, z.ZodTypeDef, unknown>, signal?: AbortSignal
) => Promise<{ ok: true; data: T; plan: string } | ({ ok: false } & WhyNot)>;

export interface PlanAsked extends Pick<Asked, 'settled' | 'hidden'> {
  /** What the last look said to keep, or null at the first one. What did not change keeps its name and its group. */
  last: LastList | null;
  ask: Ask;
  signal?: AbortSignal;
}

export interface PlanSorted {
  /** The new list. When no plan answered, it is the rules' list with what the last answer said of it. */
  sorted: Sorted;
  /** The name of the plan that sorted it. */
  plan: string | null;
  /** Why none did. Null too when there was nothing to ask about. */
  why: WhyNot | null;
  /** The newest list that a plan made, to be kept for the next look. It is an older one when none answered this time. */
  last: LastList | null;
}

/**
 * Lets the picked plan turn the rules' list into the one that the person would write themself. It gets one question.
 * Where its answer is wrong, the row stands as it was.
 */
export async function sortByPlan(facts: WorkFacts, work: Work, sorted: Sorted, { last, settled, hidden, ask, signal }: PlanAsked): Promise<PlanSorted> {
  const first = last ? await inTurns(layOver(facts, work, { sorted, settled }, last)) : { sorted, settled };
  const question = await inTurns(asking(facts, work, { ...first, hidden }));
  if (!question.rows.size && !question.things.size) return { sorted: first.sorted, plan: null, why: null, last };
  const answer = await ask(question.text, question.schema, answerSchema, signal);
  if (!answer.ok) return { sorted: first.sorted, plan: null, why: { reason: answer.reason, note: answer.note }, last };
  const { sorted: after } = await inTurns(new Answering(facts, work, first.sorted, question, answer.data, { groups: sorted.groups }).result());
  return { sorted: after, plan: answer.plan, why: null, last: keeping(after) };
}
