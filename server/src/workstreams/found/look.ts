import { isDeepStrictEqual } from 'node:util';
import type { FoundWorkstream } from '../../types.js';
import { DAY, gathering, type Work, type WorkFacts } from './facts.js';
import { Groups } from './groups.js';
import { newId, type KeptWorkstream, type Things } from './kept.js';
import { endsOf, type Laid, type Overlay } from './lay.js';
import { inside, nameKey, plainKey } from './names.js';
import { People } from './people.js';
import { sorting, type Sorted } from './rules.js';
import { placing, type Known } from './said.js';
import { shareOut, type Share } from './shares.js';
import type { Slices } from './slices.js';
import type { Away } from './source.js';
import { namesIn } from './standing.js';

/*
 * One look at the person's work, in two steps. Sorting takes a while with thousands of threads, and knows nothing of
 * the list before. Making the new list of it, with the IDs and the names that the person knows and with all that they
 * said, is quick. So a change of theirs makes the list again, and needs no new look.
 */

/** What the machines and the tools said at one moment, and how the rules sort it. */
export interface Sight {
  facts: WorkFacts;
  work: Work;
  sorted: Sorted;
}

export function* looking(facts: WorkFacts): Slices<Sight> {
  const work = yield* gathering(facts);
  yield;
  return { facts, work, sorted: yield* sorting(facts, work) };
}

/** What is known from before the look. */
export interface Before extends Known {
  /** The list until now. */
  rows: readonly Listed[];
  away: Away;
  /** The person asked for this look, so a better name may take the place of the one that they know. */
  asked: boolean;
}

/** A workstream of the list: what was found of it, with the person's words over that. */
export interface ListedWorkstream extends Things {
  id: string;
  name: string;
  namedBy: FoundWorkstream['namedBy'];
  /** The ID of its group. */
  group: string;
  context: string | null;
  pinned: boolean;
  backSince: string | null;
  /** As it was last on the screen. */
  shown: FoundWorkstream | null;
}

export interface Listed {
  one: ListedWorkstream;
  /** What is in it. Null until the first look after a start. */
  share: Share | null;
}

/** The list that a look came to. Nothing in it changes any more. */
export interface FoundList extends Pick<Sight, 'facts' | 'work'> {
  people: People;
  rows: readonly Listed[];
  /** All that are kept, also those that are not in the list. */
  kept: readonly KeptWorkstream[];
  /** The ID of each group that the sorting names. */
  ids: ReadonlyMap<string, string>;
  /** The found groups that are not in the settings file. */
  groups: readonly { id: string; key: string; name: string }[];
  /** For each group, what belongs to it and to none of its workstreams. */
  loose: ReadonlyMap<string, Share>;
  /** The group of each repository and project. */
  homes: ReadonlyMap<string, string>;
  /** The group of each open thread of the person's that is in no workstream. */
  heads: ReadonlyMap<string, string>;
  /** The group of each of their threads in a workstream that they dismissed. It stays that one, whatever a title says. */
  dismissed: ReadonlyMap<string, string>;
  /** What sent nothing since the start, when Dusk looked. All of it is in the list as it was last known. */
  away: Away;
  /** On a fresh copy, the group of all that nothing places. The settings file says it otherwise. */
  rest: string | null;
  /** Where the workstreams of each group from before are now. */
  moved: ReadonlyMap<string, ReadonlySet<string>>;
}

/** One that no look found for so long does not come back. */
const FORGOTTEN_DAYS = 90;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Who needs a name: the one that the person gave, or the one that they know, or else the best of what the look found. */
interface Naming {
  group: string;
  given?: string;
  known?: string;
  /** The person brought it back, so nobody else gets its name meanwhile. */
  isFirst: boolean;
  names: readonly string[];
  prefix: string;
}

/** Keeps the names that the person knows, and gives no name twice. One that they gave can be another thing in another group. */
function namesFor(all: readonly Naming[]): Map<Naming, string> {
  const given = new Set(all.flatMap((one) => (one.given ? [`${one.group} ${nameKey(one.given)}`] : [])));
  const taken = new Set<string>();
  const names = new Map<Naming, string>();
  const isFree = (name: string, { group }: Naming) => !taken.has(nameKey(name)) && !given.has(`${group} ${nameKey(name)}`);
  const give = (one: Naming, name: string) => {
    names.set(one, name);
    taken.add(nameKey(name));
  };
  // Nobody sees the found name of one that the person named, until they take theirs back.
  for (const one of all) if (one.given) names.set(one, one.known ?? one.names[0]);
  for (const one of [...all].sort((a, b) => Number(b.isFirst) - Number(a.isFirst))) if (!one.given && one.known && isFree(one.known, one)) give(one, one.known);
  for (const one of all) {
    if (names.has(one)) continue;
    const longer = `${one.prefix} ${inside(one.names[0])}`;
    let name = [...one.names, longer].find((other) => isFree(other, one));
    for (let count = 2; !name; count++) if (isFree(`${longer} ${count}`, one)) name = `${longer} ${count}`;
    give(one, name);
  }
  return names;
}

/** Makes the new list: the rows that were there before keep their ID and their name, and all holds that the person said. */
export function listOf(sight: Sight, { kept, groups: stored, rows: were, away, asked }: Before): FoundList {
  const { facts, work, sorted } = sight;
  const { ids, overlay, things, groups, homes, heads } = placing(sight, { kept, groups: stored });
  const { listed, hidden } = overlay;

  const callOf = (laid: Laid) => laid.one?.given?.name && `${groups.get(laid)} ${plainKey(laid.one.given.name)}`;
  const calls = new Set(listed.filter(({ one }) => one?.shown).map(callOf));
  // The person can have called another one like it before one comes back, and several can come back at once.
  const given = new Map(listed.map((laid) => {
    const [call, isBack] = [callOf(laid), !laid.one?.shown];
    const isTaken = isBack && calls.has(call);
    calls.add(call);
    return [laid, givenOf(laid, overlay, isTaken)];
  }));

  const nameOf = (key: string) => sorted.groups.find((group) => group.key === key)!.name;
  const naming = new Map(listed.map((laid): [Laid, Naming] => {
    const { one, row } = laid;
    // A plan got the names that the person gave, and none of those was found.
    const own = nameKey(one?.given?.name ?? '');
    const found = row ? [row.name, ...row.others].filter((name) => nameKey(name) !== own) : [];
    // As long as anything still calls it so, a workstream keeps the name that the person knows. One that a plan gave wins over that, and stays by itself.
    const isKnown = one && (!row || (!asked && (one.given?.own || [row.name, ...row.others].some((name) => nameKey(name) === nameKey(one.name)))));
    const known = row?.namedBy === 'plan' && found.length ? found[0] : isKnown ? one.name : undefined;
    return [laid, {
      group: groups.get(laid)!, isFirst: one?.given?.own !== undefined, given: given.get(laid)?.name, known, names: found.length ? found : [one?.name ?? row!.name],
      prefix: row ? nameOf(row.group) : stored.map(({ id, givenName, foundName }) => (id === groups.get(laid) ? givenName ?? foundName : null)).find(Boolean) ?? 'Other',
    }];
  }));
  const names = namesFor([...naming.values()]);

  const holders = [...listed, ...hidden].flatMap((laid) => laid.parts.map((part) => ({ ...part, laid })));
  const shares = shareOut(work, holders, homes);
  const byLaid = Map.groupBy(holders, ({ laid }) => laid);
  const shareOf = (laid: Laid): Share => {
    const all = (byLaid.get(laid) ?? []).map((holder) => shares.of.get(holder)!);
    const once = <T>(its: (share: Share) => readonly T[]) => [...new Set(all.flatMap(its))];
    return { threads: once(({ threads }) => threads), tasks: once(({ tasks }) => tasks), pulls: once(({ pulls }) => pulls), landed: once(({ landed }) => landed) };
  };

  const isOwn = (ref: string) => work.threads.get(ref)!.own;
  const today = dayOf(facts.now);
  const rows = listed.map((laid) => {
    const { one, row } = laid;
    const [name, said, all] = [names.get(naming.get(laid)!)!, given.get(laid), things.get(laid)!];
    const [found, had]: Things[] = [row ? { threads: row.threads.filter(isOwn), places: row.places } : { threads: one!.threads, places: one!.places }, { ...all, threads: all.threads.filter(isOwn) }];
    const now: KeptWorkstream = {
      id: one?.id ?? newId(), name, namedBy: one && (!row || (name === one.name && name !== row.name)) ? one.namedBy : row!.namedBy, group: row ? ids.of.get(row.group)! : one!.group,
      ...found, seenAt: today, shown: one?.shown ?? null, ...(isDeepStrictEqual(found, had) ? {} : { had }), ...(said ? { given: said } : {}),
    };
    return { now, listed: { one: listedOf(now, { ...had, group: groups.get(laid)! }), share: shareOf(laid) } };
  });

  const inList = new Map(rows.map(({ now }) => [now.id, now]));
  const dismissed = new Map(hidden.flatMap((laid) => things.get(laid)!.threads.filter(isOwn).map((ref) => [ref, groups.get(laid)!] as const)));

  const moved = new Map<string, Set<string>>();
  for (const { one } of were) {
    const now = rows.find(({ listed: { one: other } }) => other.id === one.id)?.listed.one.group;
    if (now) moved.set(one.group, (moved.get(one.group) ?? new Set()).add(now));
  }
  const oldest = dayOf(facts.now - FORGOTTEN_DAYS * DAY);
  const into = new Set(kept.map(({ given }) => given?.dismissed?.of));
  const others = sorted.groups.filter(({ configured }) => !configured);
  const hasOthers = sorted.workstreams.some(({ group }) => others.some(({ key }) => key === group));
  return {
    facts, work, homes, moved, away, heads, dismissed, ids: ids.of, loose: shares.loose, rows: rows.map((row) => row.listed),
    people: new People(namesIn({ tasks: [...work.tasks.values()], pulls: [...work.pulls.values()] })),
    // What the person said something of is kept for good.
    kept: [...inList.values(), ...kept.filter(({ id, given, seenAt }) => !inList.has(id) && (given || into.has(id) || seenAt >= oldest)).map((one) => ({ ...one, shown: null }))],
    groups: ids.found,
    rest: facts.ownWorkspaces ? null : ids.of.get(new Groups(facts).rest(hasOthers)) ?? null,
  };
}

/** What the person said of one, without what is over: a name that another one has by now, and that it is out of date when they wrote in it again. */
function givenOf({ one, row }: Laid, { back }: Overlay, isTaken: boolean): KeptWorkstream['given'] {
  if (!one?.given) return undefined;
  const { dismissed: _over, ...given } = one.given;
  if (isTaken) delete given.name;
  const at = back.get(one);
  return at ? { ...given, backSince: new Date(at).toISOString(), ...(row ? {} : { stays: true }) } : given;
}

/** One of the list, with the person's words over what was found. */
const listedOf = ({ id, name, namedBy, shown, given }: KeptWorkstream, here: Things & { group: string }): ListedWorkstream => ({
  id, shown, ...here, name: given?.name ?? name, namedBy: given?.name ? 'person' : namedBy, context: given?.context ?? null, pinned: given?.pinned ?? false, backSince: given?.backSince ?? null,
});

/** The group of each thread in one that they dismissed, as it was kept. */
export function dismissedOf(kept: readonly KeptWorkstream[]): Map<string, string> {
  const endOf = endsOf(kept);
  return new Map(kept.flatMap((one) => {
    const { dismissed } = endOf(one).given ?? {};
    return dismissed ? [...one.threads, ...one.given?.own?.threads ?? []].map((ref) => [ref, dismissed.group] as const) : [];
  }));
}

/** The list as it was kept, until the first look after a start. One that the person makes or brings back before that look was never on the screen. */
export const rowsOf = (kept: readonly KeptWorkstream[]): Listed[] => kept.filter(({ shown, given }) => (shown || given?.stays) && !given?.dismissed)
  .map((one) => ({ one: listedOf(one, { ...(one.had ?? { threads: one.threads, places: one.places }), group: one.given?.group ?? one.group }), share: null }));
