import { randomUUID } from 'node:crypto';
import type { FoundWorkstream } from '../../types.js';
import type { Work } from './facts.js';
import { nameKey } from './names.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import type { PlaceShare } from './shares.js';

/*
 * Every look sorts from the start, and knows nothing of the list before. Here its rows meet the ones that are kept:
 * a row that shares its threads and places with a kept one is that one, with its ID and with all that the person
 * changed. So an address stays good, and nothing on the screen jumps because a look came to other words.
 */

/** What the person changed. It wins at every look. */
export interface Given {
  name?: string;
  /** The ID of a group. */
  group?: string;
  pinned?: boolean;
  hidden?: boolean;
}

/** One workstream as it is stored. */
export interface KeptWorkstream {
  id: string;
  /** As the last look had it. */
  name: string;
  namedBy: SortedWorkstream['namedBy'];
  others: string[];
  /** The ID of the group that it was found in. */
  group: string;
  /** The person's own threads. What agents do for them is placed anew each time. */
  threads: string[];
  places: PlaceShare[];
  given: Given;
  /** The threads and places of other workstreams that the person put into this one. */
  joined: string[];
  /** The places that the person moved here. Nobody else has those any more. */
  moved: PlaceShare[];
  /** When a look last found it. */
  seenAt: string;
  /** As it was last on the screen, for the time until everything is read again after a start. */
  shown: FoundWorkstream | null;
}

/** What tells a place, or a part of it, from others. */
export const placeKey = ({ id, part }: Pick<PlaceShare, 'id' | 'part'>): string => (part ? `${id}#${part.by}${part.text === null ? '' : `:${nameKey(part.text)}`}` : id);

/** How much each thing says that two rows are one piece of work. A repository that several share says little. */
const OWN_THREAD = 4;
const CLOSED_THREAD = 1;
const WHOLE = 4;
const PART = 3;
const SHARED = 1;
const SAME_NAME = 2;
/** So much of a row has to be in a kept one at least. */
const ENOUGH = 2;
/** What the person said themself outweighs all that a look finds, and a row that they changed is not lost to one that they did not. */
const FIXED = 10;
const TOUCHED = 1.5;

export const isTouched = ({ given, joined, moved }: Pick<KeptWorkstream, 'given' | 'joined' | 'moved'>) => Object.values(given).some(Boolean) || joined.length > 0 || moved.length > 0;

type Row = Pick<SortedWorkstream, 'name' | 'group' | 'threads' | 'places'>;

/** The threads and places that say what a row is, and how much each of them does. */
function signsOf(work: Work, { threads, places }: Pick<Row, 'threads' | 'places'>): Map<string, number> {
  const signs = new Map<string, number>();
  for (const ref of threads) {
    const thread = work.threads.get(ref);
    if (thread?.own) signs.set(ref, thread.settled ? CLOSED_THREAD : OWN_THREAD);
  }
  for (const place of places) {
    const isTracker = !['repository', 't3_project'].includes(work.places.get(place.id)?.kind ?? '');
    signs.set(placeKey(place), place.part ? PART : isTracker || place.main ? WHOLE : SHARED);
  }
  return signs;
}

/** Finds for each row the kept one that it is, one to one, the best pairs first. */
export function match<R extends Row, K extends KeptWorkstream>(work: Work, rows: readonly R[], kept: readonly K[], groupOf: (row: R) => string | undefined): Map<R, K> {
  const pairs: { row: R; one: K; score: number }[] = [];
  const having = new Map<string, Map<K, number>>();
  const named = new Map<string, K[]>();
  for (const one of kept) {
    const note = (ref: string, times: number) => having.set(ref, (having.get(ref) ?? new Map<K, number>()).set(one, Math.max(times, having.get(ref)?.get(one) ?? 0)));
    for (const ref of [...one.threads, ...one.places.map(placeKey)]) note(ref, 1);
    for (const ref of [...one.joined, ...one.moved.map(placeKey)]) note(ref, FIXED);
    for (const name of new Set([one.name, one.given.name ?? one.name].map(nameKey))) named.set(name, [...(named.get(name) ?? []), one]);
  }
  for (const row of rows) {
    const scores = new Map<K, number>();
    for (const [ref, weight] of signsOf(work, row)) for (const [one, times] of having.get(ref) ?? []) scores.set(one, (scores.get(one) ?? 0) + weight * times);
    const group = groupOf(row);
    // A name alone finds one again whose thread is gone, but only in its own group.
    for (const one of named.get(nameKey(row.name)) ?? []) if (scores.has(one) || one.group === group) scores.set(one, (scores.get(one) ?? 0) + SAME_NAME);
    for (const [one, score] of scores) if (score >= ENOUGH) pairs.push({ row, one, score: score * (isTouched(one) ? TOUCHED : 1) });
  }
  const found = new Map<R, K>();
  const taken = new Set<K>();
  for (const { row, one } of pairs.sort((a, b) => b.score - a.score)) {
    if (found.has(row) || taken.has(one)) continue;
    found.set(row, one);
    taken.add(one);
  }
  return found;
}

const union = <T>(...all: readonly (readonly T[])[]) => [...new Set(all.flat())];
/** The same place once. All of it wins over a part. */
export function joinPlaces(...all: readonly (readonly PlaceShare[])[]): PlaceShare[] {
  const kept = new Map<string, PlaceShare>();
  for (const place of all.flat()) {
    const key = placeKey(place);
    const known = kept.get(key);
    const tasks = union(known?.tasks ?? [], place.tasks ?? []);
    const starts = union(known?.starts ?? [], place.starts ?? []);
    const main = known?.main ?? place.main;
    kept.set(key, { id: place.id, part: place.part, ...(tasks.length ? { tasks } : {}), ...(main ? { main } : {}), ...(starts.length ? { starts } : {}) });
  }
  const whole = new Set([...kept.values()].filter(({ part }) => !part).map(({ id }) => id));
  return [...kept.values()].filter(({ id, part }) => !part || !whole.has(id));
}

export interface Laid {
  sorted: Sorted;
  /** The kept workstream that each row is. The others are new. */
  of: Map<SortedWorkstream, KeptWorkstream>;
  /** The name that each row had before the person's. */
  found: Map<SortedWorkstream, Pick<SortedWorkstream, 'name' | 'namedBy' | 'others'>>;
}

/** Whether a share is what the person moved: that very part, or a repository, which goes as a whole. */
const isMoved = (place: PlaceShare, moved: PlaceShare) => placeKey(place) === placeKey(moved);

/**
 * Lays what the person changed over the rows of a look: what they put together stays together, what they moved is
 * where they moved it, and their names and groups hold.
 */
export function layChanges(work: Work, sorted: Sorted, kept: readonly KeptWorkstream[], { keyOf, idOf }: { keyOf: (group: string) => string | undefined; idOf: (key: string) => string | undefined }): Laid {
  const rows = sorted.workstreams.map((row) => ({ ...row, threads: [...row.threads], places: [...row.places] }));
  const of = new Map<KeptWorkstream, typeof rows>();
  const give = (one: KeptWorkstream, row: (typeof rows)[number]) => void of.set(one, [...(of.get(one) ?? []), row]);
  const left = new Set(rows);
  // Places that the person moved, with what the agents do there. A row that has nothing else goes with them.
  for (const one of kept) {
    for (const moved of one.moved) {
      if (!work.places.has(moved.id)) continue;
      const taken = { ...rows[0], name: one.name, namedBy: one.namedBy, others: [], group: one.group, threads: [] as string[], places: [moved] };
      for (const row of [...left]) {
        const its = row.places.filter((place) => isMoved(place, moved));
        if (!its.length) continue;
        row.places = row.places.filter((place) => !its.includes(place));
        const own = row.threads.filter((ref) => work.threads.get(ref)!.own);
        const isEmpty = !row.places.length && own.every((ref) => work.threads.get(ref)!.place === moved.id);
        const goes = (ref: string) => {
          const { own: theirs, place, leader } = work.threads.get(ref)!;
          return isEmpty || (!theirs && place === moved.id && !(leader && row.threads.includes(leader)));
        };
        taken.places = joinPlaces(taken.places, its.map((place) => ({ ...place, main: moved.main ?? place.main })));
        taken.threads.push(...row.threads.filter(goes));
        row.threads = row.threads.filter((ref) => !goes(ref));
        if (isEmpty) left.delete(row);
      }
      give(one, taken);
    }
  }
  // Rows that are for the most part made of what the person put into another one.
  const joined = kept.filter((one) => one.joined.length).map((one) => ({ one, refs: new Set(one.joined) }));
  for (const row of [...left]) {
    const signs = [...signsOf(work, row)];
    const all = signs.reduce((sum, [, weight]) => sum + weight, 0);
    const best = joined.map(({ one, refs }) => ({ one, sum: signs.reduce((sum, [ref, weight]) => sum + (refs.has(ref) ? weight : 0), 0) })).sort((a, b) => b.sum - a.sum)[0];
    if (!best || best.sum * 2 <= all) continue;
    give(best.one, row);
    left.delete(row);
  }
  const matched = match(work, [...left], kept, ({ group }) => idOf(group));
  for (const [row, one] of matched) of.set(one, [row, ...(of.get(one) ?? [])]);
  const laid: Laid = { sorted, of: new Map(), found: new Map() };
  const workstreams: SortedWorkstream[] = [];
  const add = (row: SortedWorkstream, one?: KeptWorkstream) => {
    workstreams.push(row);
    if (one) laid.of.set(row, one);
  };
  for (const row of left) if (!matched.has(row)) add(row);
  for (const [one, its] of of) {
    const [first] = its;
    const row: SortedWorkstream = {
      name: one.given.name ?? first.name, namedBy: first.namedBy, group: keyOf(one.given.group ?? '') ?? first.group,
      others: union([...(one.given.name ? [first.name] : []), ...its.flatMap(({ name, others }) => (name === first.name ? others : [name, ...others]))]).filter((name) => nameKey(name) !== nameKey(one.given.name ?? first.name)),
      threads: union(...its.map(({ threads }) => threads)), places: joinPlaces(...its.map(({ places }) => places)),
    };
    add(row, one);
    // One that the person made has their name and no other.
    laid.found.set(row, matched.get(first) === one || !one.shown ? { name: first.name, namedBy: first.namedBy, others: first.others } : { name: one.name, namedBy: one.namedBy, others: one.others });
  }
  laid.sorted = { ...sorted, workstreams };
  return laid;
}

export const newId = () => `work_${randomUUID().slice(0, 12)}`;
