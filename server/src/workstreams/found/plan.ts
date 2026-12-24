import type { z } from 'zod';
import type { WorkstreamsFinding } from '../../types.js';
import { Answering, answerSchema, type Answered } from './answer.js';
import type { Work, WorkFacts } from './facts.js';
import { joinPlaces, keysOf, placeKey, without } from './kept.js';
import { keeping, layOver, unsentOf, type LastList } from './last.js';
import { nameKey, plainKey } from './names.js';
import { asking, type Asked } from './question.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import type { Said } from './said.js';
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

/** The list as the person has it, and what they wrote about it and took out of it. */
export type Theirs = Pick<Said, 'sorted' | 'settled' | 'was'> & Pick<Asked, 'context' | 'groupContext' | 'isNews' | 'dismissed' | 'over'>;

export interface PlanAsked extends Pick<Asked, 'hidden'> {
  /** Lays what the person said over a list that has nothing of it. Without this they said nothing. */
  saying?: (sorted: Sorted) => Theirs;
  /** What the person calls the groups that they named, by the key of each. */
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
export async function sortByPlan(
  facts: WorkFacts, work: Work, sorted: Sorted, { last, saying = (all) => ({ sorted: all, settled: () => undefined, was: (row) => row }), hidden, called = new Map(), ask, signal }: PlanAsked,
): Promise<PlanSorted> {
  const laid = last ? await inTurns(layOver(facts, work, { sorted, hidden, called }, last)) : { sorted, still: null, fresh: undefined };
  const { sorted: { groups } } = laid;
  const theirs = saying(laid.sorted);
  const { was, isNews } = theirs;
  // The plan reads each group as the person calls it.
  const first = { ...theirs, fresh: laid.fresh, sorted: { ...theirs.sorted, groups: theirs.sorted.groups.map((group) => ({ ...group, name: called.get(group.key) ?? group.name })) } };
  // Where they wrote something else, the plan looks at it anew.
  const still = new Set(first.sorted.workstreams.filter((row) => laid.still?.has(was(row)!) && !isNews?.(row)));
  // A group that has the name of a hidden one now is that one to the person, although Dusk found it by itself. One that they named so is not.
  const names = new Set([...first.sorted.groups, ...groups, ...last?.groups ?? []].filter(({ key }) => hidden.has(key)).map(({ name }) => plainKey(name)));
  const away = new Set([...hidden, ...first.sorted.groups.filter(({ key, name }) => !called.has(key) && names.has(plainKey(name))).map(({ key }) => key)]);
  const question = await inTurns(asking(facts, work, { ...first, still, hidden: away }));
  if (!question.rows.size && !question.things.size) return { sorted: first.sorted, plan: null, why: null, last };
  const answer = await ask(question.text, question.schema, answerSchema, signal);
  if (!answer.ok) return { sorted: first.sorted, plan: null, why: { reason: answer.reason, note: answer.note }, last };
  // Like a row, a group that stood in the last list keeps the name that the person has read until now, and so does one that they named.
  const stood = new Set([...last?.groups.map(({ key }) => key) ?? [], ...called.keys()]);
  const said = { ...answer.data, groups: answer.data.groups.filter(({ id }) => !stood.has(question.groups.get(id) ?? '')) };
  const after = await inTurns(new Answering(facts, work, first.sorted, question, said, { groups: [...sorted.groups, ...groups], hidden, given: new Set(called.keys()), was }).result());
  return { sorted: after.sorted, plan: answer.plan, why: null, last: keeping(facts, work, asFound(after, laid.sorted, theirs), unsentOf({ ...first, hidden, before: laid.sorted.workstreams }, work, question, last)) };
}

/**
 * The new list as if the person had said nothing. Their words go on top at every look, so they can take each of them back,
 * and nothing of it may be left then: what they moved is where it was found, and what they put together or took out of the
 * list is there by itself. Only where the plan put something to what their word alone holds together, that stays so.
 */
function asFound({ sorted, from }: Pick<Answered, 'sorted' | 'from'>, before: Sorted, { sorted: asked, settled, was }: Theirs): Sorted {
  /** The new row that each one from before went into, and the threads that the plan put into another one. */
  const wentTo = new Map<SortedWorkstream, SortedWorkstream>();
  const put = new Set<string>();
  /** The places that one of them shared with others before, and has alone by the person's word. */
  const given = new Set<string>();
  /** The groups that each thread and each place was in before. */
  const stoodIn = Map.groupBy([
    ...before.groups.flatMap(({ key: group, threads }) => threads.map((key) => ({ key, group }))), ...before.workstreams.flatMap((one) => keysOf(one).map((key) => ({ key, group: one.group }))),
  ], ({ key }) => key);
  const rows = sorted.workstreams.flatMap((row): SortedWorkstream[] => {
    const its = from.get(row)!;
    const bases = its.flatMap((one) => was(one) ?? []);
    const found = new Set(bases.flatMap(keysOf));
    const held = new Set(its.flatMap(keysOf));
    const isAlone = its.length === 1 && keysOf(row).every((key) => held.has(key));
    const theirs = its.filter((one) => was(one) || isAlone).flatMap(keysOf).filter((key) => !found.has(key));
    const left = without(row, new Set(theirs));
    if (!keysOf(left).length) return [];
    // A repository that it shared, and that they gave to it alone, is as it was found again. So whose it was has it again too.
    const had = new Map(joinPlaces(bases.flatMap(({ places }) => places)).map((place) => [placeKey(place), place]));
    left.places = left.places.map((place) => {
      const old = place.given && place.part?.by !== 'chosen' ? had.get(placeKey(place)) : undefined;
      if (old) given.add(placeKey(place));
      return old ?? place;
    });
    // What they moved is where it was found, unless the plan made one of it and something from another group, such as the one
    // where it is now. What they wrote about a group brings a row there too, and that is no change of the row.
    const [home, ...more] = new Set(bases.map(({ group }) => group));
    const brought = [...left.threads, ...keysOf({ threads: [], places: left.places.filter(({ main }) => main) })].filter((key) => !found.has(key));
    const isMoved = !more.length && its.some((one) => was(one) && one.group === row.group) && brought.every((key) => stoodIn.get(key)?.some(({ group }) => group === home) ?? true);
    const named = its.find((one) => settled(one)?.name && nameKey(one.name) === nameKey(row.name));
    // They can have given it the name that it had, in another spelling, and then that is not among the others.
    const name = named && (was(named)?.name ?? row.others[0]);
    const now = { ...row, ...left, group: isMoved ? home : row.group, ...(name ? { name, others: row.others.filter((one) => nameKey(one) !== nameKey(name)) } : {}) };
    for (const one of bases) if (!wentTo.has(one)) wentTo.set(one, now);
    for (const ref of now.threads) if (!found.has(ref)) put.add(ref);
    return [now];
  });
  const placed = new Set(rows.flatMap(keysOf).filter((key) => !given.has(key)));
  const gone = before.workstreams.flatMap((one): SortedWorkstream[] => {
    const row = wentTo.get(one);
    if (!row) return [{ ...one, threads: one.threads.filter((ref) => !put.has(ref)) }];
    const { threads, places } = without(one, placed);
    row.threads.push(...threads);
    row.places = joinPlaces([...row.places, ...places]);
    return [];
  });
  const workstreams = [...rows, ...gone];
  const [names, calls] = [before, asked].map(({ groups: all }) => new Map(all.map(({ key, name }) => [key, name])));
  const there = new Set(sorted.groups.map(({ key }) => key));
  // One that is called otherwise in the list as they have it has its name from them. A look can know it by another key than this list does.
  const groups = sorted.groups.map((group) => ({ ...group, name: (calls.get(group.key) === names.get(group.key) ? null : names.get(group.key)) ?? group.name }));
  return { ...sorted, workstreams, groups: [...groups, ...before.groups.filter(({ key }) => !there.has(key) && workstreams.some(({ group }) => group === key)).map((group) => ({ ...group, threads: [] }))] };
}
