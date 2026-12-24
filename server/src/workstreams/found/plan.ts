import type { z } from 'zod';
import type { WorkstreamsFinding } from '../../types.js';
import { Answering, answerSchema, type Answered } from './answer.js';
import type { Work, WorkFacts } from './facts.js';
import type { Things } from './kept.js';
import { keeping, layOver, unsentOf, type LastList } from './last.js';
import { nameKey, plainKey } from './names.js';
import { asking, type Asked } from './question.js';
import type { Sorted, SortedWorkstream } from './rules.js';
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
  /** What was in a row before the person put more into it. */
  core?: (row: SortedWorkstream) => Things;
  /** What the person calls the groups that they named, by the key of each. The list has them as they were found. */
  called?: ReadonlyMap<string, string>;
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
 * Where its answer is wrong, the row stands as it was. The facts have to hold all of the work, also what a machine or a
 * tracker that is away said last: what the plan made of work that is not in them is forgotten.
 */
export async function sortByPlan(facts: WorkFacts, work: Work, sorted: Sorted, { last, settled, core, hidden, called = new Map(), ask, signal }: PlanAsked): Promise<PlanSorted> {
  const laid = last ? await inTurns(layOver(facts, work, { sorted, settled, core, hidden, called }, last)) : { sorted, settled, fresh: undefined };
  const { groups } = laid.sorted;
  // The plan reads each group as the person calls it.
  const first = { ...laid, sorted: { ...laid.sorted, groups: groups.map((group) => ({ ...group, name: called.get(group.key) ?? group.name })) } };
  // A group that has the name of a hidden one now is that one to the person, although Dusk found it by itself. One that they named so is not.
  const names = new Set([...first.sorted.groups, ...groups, ...last?.groups ?? []].filter(({ key }) => hidden.has(key)).map(({ name }) => plainKey(name)));
  const away = new Set([...hidden, ...first.sorted.groups.filter(({ key, name }) => !called.has(key) && names.has(plainKey(name))).map(({ key }) => key)]);
  const question = await inTurns(asking(facts, work, { ...first, hidden: away }));
  if (!question.rows.size && !question.things.size) return { sorted: first.sorted, plan: null, why: null, last };
  const answer = await ask(question.text, question.schema, answerSchema, signal);
  if (!answer.ok) return { sorted: first.sorted, plan: null, why: { reason: answer.reason, note: answer.note }, last };
  // Like a row, a group that stood in the last list keeps the name that the person has read until now, and so does one that they named.
  const stood = new Set([...last?.groups.map(({ key }) => key) ?? [], ...called.keys()]);
  const said = { ...answer.data, groups: answer.data.groups.filter(({ id }) => !stood.has(question.groups.get(id) ?? '')) };
  const { sorted: after, from } = await inTurns(new Answering(facts, work, first.sorted, question, said, { groups: [...sorted.groups, ...groups], hidden, given: new Set(called.keys()) }).result());
  return { sorted: after, plan: answer.plan, why: null, last: keeping(asFound({ sorted: after, from }, { ...first, called, groups }), work, unsentOf({ ...first, hidden }, work, question, last)) };
}

/** The new list without the names that the person gave. They can take those back, and then what was found under them stands. */
function asFound({ sorted, from }: Pick<Answered, 'sorted' | 'from'>, { settled, called, groups }: Pick<Asked, 'settled'> & { called: ReadonlyMap<string, string>; groups: Sorted['groups'] }): Sorted {
  const names = new Map(groups.map(({ key, name }) => [key, name]));
  const isGiven = (row: SortedWorkstream) => from.get(row)!.some((one) => settled(one)?.name && nameKey(one.name) === nameKey(row.name));
  return {
    ...sorted,
    groups: sorted.groups.map((group) => ({ ...group, name: (called.has(group.key) ? names.get(group.key) : null) ?? group.name })),
    workstreams: sorted.workstreams.map((row) => (row.others.length && isGiven(row) ? { ...row, name: row.others[0], others: row.others.slice(1) } : row)),
  };
}
