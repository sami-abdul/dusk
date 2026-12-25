import { isTracker, keysOf, placeKey, without, type Given, type KeptWorkstream, type Things } from './kept.js';
import type { Listed } from './look.js';
import type { PlaceShare } from './shares.js';

/*
 * What each press of the person's makes of what is kept. Nothing here looks at the work: the list is made again after it,
 * and lays all of this over the rows that were found.
 */

type Kept = readonly KeptWorkstream[];

/** One with more of the person's words. What is undefined or empty is taken back. */
export function say(one: KeptWorkstream, more: { [K in keyof Given]?: Given[K] | null }): KeptWorkstream {
  const { given, ...found } = one;
  const said = Object.fromEntries(Object.entries({ ...given, ...more }).filter(([, value]) => value));
  return Object.keys(said).length ? { ...found, given: said } : found;
}
export const sayOf = (kept: Kept, id: string, more: Parameters<typeof say>[1]): Kept => kept.map((one) => (one.id === id ? say(one, more) : one));

/** What nobody else in the list has: its threads, all of a project or its part of one, and the repositories where only this one works. */
function ownOf({ one }: Listed, rows: readonly Listed[], kept: Kept): Things {
  // "Reports & Exports" is a thread of both.
  const others = rows.filter((other) => other.one !== one).map((other) => other.one);
  // What came to it with another one stays that one's, so that it can go back there.
  const theirs = kept.filter(({ id, given }) => id !== one.id && given?.dismissed?.why !== 'wrong')
    .flatMap(({ given }) => [...(given?.own ? [given.own] : []), { threads: given?.broughtThreads?.map(({ ref }) => ref) ?? [], places: given?.brought ?? [] }]);
  const { threads, places } = without(one, new Set([...others, ...theirs].flatMap(keysOf)));
  return { threads, places: places.filter((place) => isTracker(place) || place.main) };
}

/** Takes one out of the list. `of` is what it is a duplicate of. */
export function dismissed(kept: Kept, rows: readonly Listed[], id: string, { why, of, group }: Pick<NonNullable<Given['dismissed']>, 'why' | 'of' | 'group'>): Kept {
  const row = rows.find(({ one }) => one.id === id)!;
  const now = Date.now();
  // The clocks of the person's machines differ.
  const until = (row.share?.threads ?? []).reduce((latest, { wroteAt, madeAt }) => Math.max(latest, wroteAt, madeAt), now);
  return sayOf(kept, id, { pinned: null, stays: null, backSince: null, own: ownOf(row, rows, kept), dismissed: { why, of, group, until, at: new Date(now).toISOString() } });
}

/** Brings one back with what it had. Nobody who got some of it meanwhile keeps that, but `isTaken` says that another one has its name. */
export function restored(kept: Kept, id: string, isTaken = false): Kept {
  const its = new Set(kept.flatMap((one) => (one.id === id && one.given?.own ? keysOf(one.given.own) : [])));
  return kept.map((one) => {
    if (one.id === id) return say(one, { dismissed: null, stays: true, ...(isTaken ? { name: null } : {}) });
    return one.given?.own && one.given.dismissed?.of !== id ? say(one, { own: without(one.given.own, its) }) : one;
  });
}

/** Gives a place to one alone. `from` has all that have it now. */
export function brought(kept: Kept, id: string, { id: at, part, tasks }: PlaceShare, from: readonly string[]): Kept {
  const place: PlaceShare = { id: at, part, ...(tasks ? { tasks } : {}), ...(part || isTracker({ id: at }) ? {} : { main: true }) };
  const [key, picked] = [placeKey(place), new Set(part?.by === 'chosen' ? tasks : [])];
  // Moved on from there, it is still none of the first one's.
  const before = kept.flatMap(({ given }) => given?.brought ?? []).filter((one) => placeKey(one) === key && (!picked.size || one.tasks?.some((task) => picked.has(task))));
  const others = [...new Set([...from, ...before.flatMap((one) => one.from ?? [])])].filter((one) => one !== id);
  const left = (all: readonly PlaceShare[] = []) => all.flatMap((one): PlaceShare[] => {
    if (placeKey(one) !== key) return [one];
    const others = part?.by === 'chosen' ? one.tasks?.filter((task) => !picked.has(task)) ?? [] : [];
    return others.length ? [{ ...one, tasks: others }] : [];
  });
  return kept.map((one) => {
    if (one.id === id) return say(one, { brought: [...left(one.given?.brought), { ...place, from: others }] });
    const { given } = one;
    if (!given?.brought && !given?.own) return one;
    const rest = left(given.brought);
    return say(one, { brought: rest.length ? rest : null, own: given.own && { ...given.own, places: left(given.own.places) } });
  });
}

/** Gives a thread to one alone. `from` has all that have it now. */
export function broughtThread(kept: Kept, id: string, ref: string, from: readonly string[]): Kept {
  const before = kept.flatMap(({ given }) => given?.broughtThreads ?? []).filter((one) => one.ref === ref);
  const others = [...new Set([...from, ...before.flatMap((one) => one.from ?? [])])].filter((one) => one !== id);
  const left = (all: readonly { ref: string; from?: string[] }[] = []) => all.filter((one) => one.ref !== ref);
  return kept.map((one) => {
    if (one.id === id) return say(one, { broughtThreads: [...left(one.given?.broughtThreads), { ref, from: others }] });
    const { given } = one;
    if (!given?.broughtThreads && !given?.own) return one;
    const rest = left(given.broughtThreads);
    return say(one, { broughtThreads: rest.length ? rest : null, own: given.own && { ...given.own, threads: given.own.threads.filter((key) => key !== ref) } });
  });
}
