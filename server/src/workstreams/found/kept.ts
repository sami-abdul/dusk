import { randomUUID } from 'node:crypto';
import type { DismissedWorkstream, FoundWorkstream } from '../../types.js';
import type { Work } from './facts.js';
import { nameKey } from './names.js';
import type { SortedWorkstream } from './rules.js';
import type { PlaceShare } from './shares.js';

/*
 * Every look sorts from the start, and knows nothing of the list before. Here its rows meet the ones that are kept:
 * a row that shares its threads and places with a kept one is that one, and has its ID. So an address stays good, and
 * nothing on the screen jumps because a look came to other words.
 */

/** The person's own threads, and where they work. What agents do for them is placed anew each time. */
export interface Things {
  threads: string[];
  places: PlaceShare[];
}

/** What the person said of a workstream. It wins at every look. */
export interface Given {
  name?: string;
  /** The ID of a group. */
  group?: string;
  pinned?: true;
  context?: string;
  /** The places that they moved here, with the IDs of those that had them. Nobody else has those places any more. */
  brought?: (PlaceShare & { from?: string[] })[];
  /** The threads that they moved here, with the IDs of those that had them. Nobody else has those threads any more. */
  broughtThreads?: { ref: string; from?: string[] }[];
  /** What nobody else had when they took it out of the list. A look gives none of it to another one since then, also once it is back, but the tasks that only its threads named. */
  own?: Things;
  /** They made it or brought it back, so it is in the list also when a look finds nothing of it. */
  stays?: true;
  /** `group` is the one that it was in, and nothing that the person did in it was later than `until`. */
  dismissed?: Pick<DismissedWorkstream, 'why' | 'of' | 'at'> & { group: string; until: number };
  /** When they wrote there again after they dismissed it as out of date. */
  backSince?: string;
}

/** One workstream as it is stored: what the last look found, and what the person said. */
export interface KeptWorkstream extends Things {
  id: string;
  name: string;
  namedBy: SortedWorkstream['namedBy'];
  /** The ID of the group that it was found in. */
  group: string;
  /** The day when a look last found it. */
  seenAt: string;
  /** As it was last on the screen. Null for one that is not in the list any more, and has its ID again when it comes back. */
  shown: FoundWorkstream | null;
  /** What was in it there, when that is something else than what the look found, by the person's word. */
  had?: Things;
  given?: Given;
}

export const newId = () => `work_${randomUUID().slice(0, 12)}`;
/** What tells a place, or a part of it, from others. */
export const placeKey = ({ id, part }: Pick<PlaceShare, 'id' | 'part'>): string => (part ? `${id}#${part.by}${part.text === null ? '' : `:${nameKey(part.text)}`}` : id);
/** The same for what two can have in common. Tasks that were picked one by one count by themselves, so two such parts of a project share only the tasks that both have. */
const keysAt = (place: PlaceShare): readonly string[] => (place.part?.by === 'chosen' ? place.tasks ?? [] : [placeKey(place)]);
export const keysOf = ({ threads, places }: Things): string[] => [...threads, ...places.flatMap(keysAt)];
export const isTracker = ({ id }: Pick<PlaceShare, 'id'>) => !/^(?:repository|t3_project):/.test(id);
/** All of these but what has one of the keys. */
export const without = ({ threads, places }: Things, gone: ReadonlySet<string>): Things => ({
  threads: threads.filter((ref) => !gone.has(ref)),
  places: places.flatMap((place) => {
    const left = keysAt(place).filter((key) => !gone.has(key));
    return left.length ? [place.part?.by === 'chosen' ? { ...place, tasks: left } : place] : [];
  }),
});

const union = <T>(...all: (readonly T[] | undefined)[]) => [...new Set(all.flatMap((one) => one ?? []))];
/** Each place once, and each part of one. */
export function joinPlaces(places: readonly PlaceShare[]): PlaceShare[] {
  const kept = new Map<string, PlaceShare>();
  for (const { id, part, ...more } of places) {
    const known = kept.get(placeKey({ id, part }));
    const [tasks, starts] = [union(known?.tasks, more.tasks), union(known?.starts, more.starts)];
    kept.set(placeKey({ id, part }), {
      id, part, ...(tasks.length ? { tasks } : {}), ...(known?.main || more.main ? { main: true } : {}), ...(starts.length ? { starts } : {}), ...(known?.given || more.given ? { given: true } : {}),
    });
  }
  return [...kept.values()];
}

/** How much each thing says that two rows are one piece of work. A repository that several share says little. */
const OWN_THREAD = 4;
const CLOSED_THREAD = 1;
const WHOLE = 4;
const PART = 3;
const SHARED = 1;
const SAME_NAME = 2;
/** So much of a row has to be in a kept one at least. */
const ENOUGH = 2;
/** One that the person changed does not easily lose its row to one that they did not. */
const CHANGED = 1.5;

type Row = Pick<SortedWorkstream, 'name' | 'threads' | 'places'>;

/** The threads and places that say what a row is, and how much each of them does. */
export function signsOf(work: Work, { threads, places }: Things): Map<string, number> {
  const signs = new Map<string, number>();
  for (const ref of threads) {
    const thread = work.threads.get(ref);
    if (thread?.own) signs.set(ref, thread.settled ? CLOSED_THREAD : OWN_THREAD);
  }
  for (const place of places) {
    const keys = keysAt(place);
    for (const key of keys) signs.set(key, (place.part ? PART : isTracker(place) || place.main ? WHOLE : SHARED) / keys.length);
  }
  return signs;
}
export const sumOf = (signs: ReadonlyMap<string, number>, isCounted: (key: string) => boolean = () => true) => [...signs].reduce((sum, [key, weight]) => sum + (isCounted(key) ? weight : 0), 0);

/** Those in the list that the person's words hang on: what they changed, and what they put something else into. */
export function changedOf(kept: readonly KeptWorkstream[]): ReadonlySet<KeptWorkstream> {
  const into = new Set(kept.map(({ given }) => given?.dismissed?.of));
  return new Set(kept.filter(({ id, given }) => !given?.dismissed && (given || into.has(id))));
}

interface Matching<R> {
  /** The ID of the group that a row was found in. */
  groupOf: (row: R) => string | undefined;
  /** Whether a row can be that one at all. */
  may?: (row: R, one: KeptWorkstream) => boolean;
}

/**
 * Finds for each row the kept one that it is, one to one. A row that is mostly somebody's own by the person's word is that
 * one. Then come those that the person changed, for a row that has most of them, also when more of it is another one's.
 * After that the best pairs go first.
 */
export function match<R extends Row>(work: Work, rows: readonly R[], kept: readonly KeptWorkstream[], { groupOf, may = () => true }: Matching<R>): Map<R, KeptWorkstream> {
  const having = Map.groupBy(kept.flatMap((one) => {
    const own = new Set(one.given?.own ? keysOf(one.given.own) : []);
    return [...new Set([...keysOf(one), ...own])].map((key) => ({ key, one, isOwn: own.has(key) }));
  }), ({ key }) => key);
  const changed = new Map([...changedOf(kept)].map((one) => [one, signsOf(work, one)] as const));
  /** Whether a row has most of one that the person changed. */
  const isThatOne = (one: KeptWorkstream, signs: ReadonlyMap<string, number>): boolean => {
    const its = changed.get(one);
    return its !== undefined && sumOf(its, (key) => signs.has(key)) > Math.max(sumOf(its) / 2, ENOUGH);
  };
  /** Whether a row in another group than the one that the person moved it to is more of something else. It takes no larger one along from there. */
  const isMoreOfAnother = (row: R, one: KeptWorkstream, all: number, had: ReadonlyMap<KeptWorkstream, number>): boolean => {
    const [group, to, its] = [groupOf(row), one.given?.group, had.get(one) ?? 0];
    if (!changed.has(one) || to === undefined || to === group || (one.group === group && nameKey(one.name) === nameKey(row.name))) return false;
    // Another one in the list that had more of the row keeps it, also once its threads are closed and weigh less.
    return its * 2 < all || [...had].some(([other, sum]) => sum > its && other.shown !== null && !other.given?.dismissed && other.given?.group !== to);
  };
  const named = Map.groupBy(kept.flatMap((one) => union([nameKey(one.name)], one.given?.name ? [nameKey(one.given.name)] : []).map((key) => ({ key, one }))), ({ key }) => key);
  const pairs = rows.flatMap((row) => {
    const signs = signsOf(work, row);
    const scores = new Map<KeptWorkstream, { sum: number; own: number }>();
    const add = (one: KeptWorkstream, sum: number, own = 0) => {
      const held = scores.get(one) ?? { sum: 0, own: 0 };
      scores.set(one, { sum: held.sum + sum, own: held.own + own });
    };
    // What a dismissed one shared with others says little: work of today there is not that one again.
    for (const [key, weight] of signs) for (const { one, isOwn } of having.get(key) ?? []) add(one, isOwn || !one.given?.dismissed ? weight : Math.min(weight, SHARED), isOwn ? weight : 0);
    const had = new Map([...scores].map(([one, { sum }]) => [one, sum] as const));
    const group = groupOf(row);
    // A name alone finds one again whose thread is gone, but only in its own group.
    for (const { one } of named.get(nameKey(row.name)) ?? []) if (scores.has(one) || one.group === group || one.given?.group === group) add(one, SAME_NAME);
    const all = sumOf(signs);
    return [...scores].filter(([one, { sum }]) => sum >= ENOUGH && may(row, one)).map(([one, { sum, own }]) => {
      const isOthers = isMoreOfAnother(row, one, all, had);
      return { row, one, rank: own > 0 && own * 2 >= all ? 2 : Number(!isOthers && isThatOne(one, signs)), score: sum * (one.given && !isOthers ? CHANGED : 1), part: sum / all };
    });
  });
  const found = new Map<R, KeptWorkstream>();
  const taken = new Set<KeptWorkstream>();
  // One that is in the list goes before one that left it, and a row that has nothing else before one that has.
  for (const { row, one } of pairs.sort((a, b) => b.rank - a.rank || b.score - a.score || Number(b.one.shown !== null) - Number(a.one.shown !== null) || b.part - a.part)) {
    if (found.has(row) || taken.has(one)) continue;
    found.set(row, one);
    taken.add(one);
  }
  return found;
}
