import { randomUUID } from 'node:crypto';
import type { FoundWorkstream } from '../../types.js';
import type { Work } from './facts.js';
import { nameKey } from './names.js';
import type { SortedWorkstream } from './rules.js';
import type { PlaceShare } from './shares.js';
import type { Away } from './source.js';

/*
 * Every look sorts from the start, and knows nothing of the list before. Here its rows meet the ones that are kept:
 * a row that shares its threads and places with a kept one is that one, and has its ID. So an address stays good, and
 * nothing on the screen jumps because a look came to other words.
 */

/** One workstream as it is stored. */
export interface KeptWorkstream {
  id: string;
  name: string;
  namedBy: SortedWorkstream['namedBy'];
  /** The ID of its group. */
  group: string;
  /** The person's own threads. What agents do for them is placed anew each time. */
  threads: string[];
  places: PlaceShare[];
  /** The day when a look last found it. */
  seenAt: string;
  /** As it was last on the screen. Null for one that is not in the list any more, and has its ID again when it comes back. */
  shown: FoundWorkstream | null;
}

export const newId = () => `work_${randomUUID().slice(0, 12)}`;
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

type Row = Pick<SortedWorkstream, 'name' | 'threads' | 'places'>;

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
export function match<R extends Row>(work: Work, rows: readonly R[], kept: readonly KeptWorkstream[], groupOf: (row: R) => string | undefined): Map<R, KeptWorkstream> {
  const having = Map.groupBy(kept.flatMap((one) => [...one.threads, ...one.places.map(placeKey)].map((ref) => ({ ref, one }))), ({ ref }) => ref);
  const named = Map.groupBy(kept, ({ name }) => nameKey(name));
  const pairs = rows.flatMap((row) => {
    const scores = new Map<KeptWorkstream, number>();
    for (const [ref, weight] of signsOf(work, row)) for (const { one } of having.get(ref) ?? []) scores.set(one, (scores.get(one) ?? 0) + weight);
    const group = groupOf(row);
    // A name alone finds one again whose thread is gone, but only in its own group.
    for (const one of named.get(nameKey(row.name)) ?? []) if (scores.has(one) || one.group === group) scores.set(one, (scores.get(one) ?? 0) + SAME_NAME);
    return [...scores].map(([one, score]) => ({ row, one, score }));
  }).filter(({ score }) => score >= ENOUGH);
  const found = new Map<R, KeptWorkstream>();
  const taken = new Set<KeptWorkstream>();
  // One that is in the list goes before one that left it.
  for (const { row, one } of pairs.sort((a, b) => b.score - a.score || Number(b.one.shown !== null) - Number(a.one.shown !== null))) {
    if (found.has(row) || taken.has(one)) continue;
    found.set(row, one);
    taken.add(one);
  }
  return found;
}

/** The same place once. All of it wins over a part. */
export function joinPlaces(...all: readonly (readonly PlaceShare[])[]): PlaceShare[] {
  const union = (a: readonly string[] = [], b: readonly string[] = []) => [...new Set([...a, ...b])];
  const kept = new Map<string, PlaceShare>();
  for (const place of all.flat()) {
    const known = kept.get(placeKey(place));
    const [tasks, starts, main] = [union(known?.tasks, place.tasks), union(known?.starts, place.starts), known?.main ?? place.main];
    kept.set(placeKey(place), { id: place.id, part: place.part, ...(tasks.length ? { tasks } : {}), ...(main ? { main } : {}), ...(starts.length ? { starts } : {}) });
  }
  const whole = new Set([...kept.values()].filter(({ part }) => !part).map(({ id }) => id));
  return [...kept.values()].filter(({ id, part }) => !part || !whole.has(id));
}

/** What a kept one has on machines and in tools that sent nothing since the start. Nobody knows how that is now. */
export function awayOf({ places: known }: Pick<Work, 'places'>, { threads, places }: Pick<KeptWorkstream, 'threads' | 'places'>, { machines, tools }: Away): Pick<KeptWorkstream, 'threads' | 'places'> {
  const isOn = (text: string, before = '') => [...machines].some((id) => text.startsWith(`${before}${id}:`));
  return {
    threads: threads.filter((ref) => isOn(ref)),
    places: places.filter(({ id }) => {
      if (known.has(id)) return false;
      const [kind] = id.split(':');
      // The machines name a repository, and GitHub does.
      return kind === 'repository' ? machines.size > 0 || tools.has('github') : kind === 't3_project' ? isOn(id, 't3_project:') : tools.has(kind);
    }),
  };
}
