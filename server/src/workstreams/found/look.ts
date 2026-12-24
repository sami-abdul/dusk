import { listContexts } from '../../contexts/service.js';
import type { FoundWorkstream } from '../../types.js';
import { DAY, gathering, type Work, type WorkFacts } from './facts.js';
import { Groups } from './groups.js';
import { isTracker, newId, type KeptWorkstream, type Things } from './kept.js';
import { lay, thingsOf, type Laid, type Overlay } from './lay.js';
import { mentions, type Mentions } from './mentions.js';
import { groupNamed } from './named.js';
import { inside, nameKey } from './names.js';
import { People } from './people.js';
import { sorting, type Sorted, type SortedWorkstream } from './rules.js';
import { shareOut, type PlaceShare, type Share } from './shares.js';
import type { Slices } from './slices.js';
import type { Away } from './source.js';
import { namesIn } from './standing.js';
import { newGroupId, type StoredGroup } from './store.js';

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
export interface Before {
  kept: readonly KeptWorkstream[];
  groups: readonly StoredGroup[];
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

/** Gives each group of a look the ID that it had before. */
class GroupIds {
  readonly of = new Map<string, string>();
  private readonly taken = new Set<string>();
  private readonly stored: readonly StoredGroup[];

  constructor(facts: WorkFacts, private readonly sorted: Sorted, stored: readonly StoredGroup[]) {
    const contexts = new Set(listContexts(facts.workspaces).map(({ id }) => id));
    this.stored = stored.filter(({ id, configured }) => !configured || contexts.has(id));
    for (const { key, configured } of sorted.groups) if (configured) this.of.set(key, configured);
    this.giveAll(({ key }) => this.stored.find((one) => one.key === key && this.isFree(one)));
    // The person can make a group before Dusk finds it, or give its name to one of the settings file.
    this.giveAll(({ name }) => this.stored.find((one) => this.isFree(one) && [one.givenName, one.foundName].some((known) => known !== null && nameKey(known) === nameKey(name))));
  }

  /** One that has another name now is where most of its workstreams were. The others are new. */
  fill(matched: ReadonlyMap<SortedWorkstream, KeptWorkstream>) {
    const rows = [...matched];
    this.giveAll(({ key }) => {
      const were = rows.filter(([row]) => row.group === key).map(([, { group }]) => group);
      const often = (id: string) => were.filter((one) => one === id).length;
      return this.stored.filter((one) => one.key !== null && !one.configured && this.isFree(one) && were.includes(one.id)).sort((a, b) => often(b.id) - often(a.id))[0];
    });
    const size = (key: string) => this.sorted.workstreams.filter(({ group }) => group === key).length;
    for (const { key } of this.sorted.groups.filter(({ key: one }) => !this.of.has(one)).sort((a, b) => size(b.key) - size(a.key))) this.of.set(key, newGroupId());
  }

  private isFree({ id, configured }: StoredGroup) {
    return configured || !this.taken.has(id);
  }

  private giveAll(find: (group: Sorted['groups'][number]) => StoredGroup | undefined) {
    for (const group of this.sorted.groups) {
      const held = this.of.has(group.key) ? undefined : find(group);
      if (!held) continue;
      this.of.set(group.key, held.id);
      this.taken.add(held.id);
    }
  }
}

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

/** What the person wrote, as far as it names a repository, a project or a task that the settings file or their own choice gives nobody else. */
function readWords({ facts, work, sorted }: Sight, kept: readonly KeptWorkstream[], stored: readonly StoredGroup[], ids: ReadonlyMap<string, string>) {
  const calls = new Set([...sorted.groups.map(({ name }) => name), ...stored.flatMap(({ givenName, foundName }) => [givenName ?? '', foundName ?? ''])].filter(Boolean).map(nameKey));
  const read = mentions(work, (name) => calls.has(nameKey(name)));
  const isFree = (place: string, group: string) => (groupNamed(facts, work.places.get(place)!) ?? group) === group;
  const isNear = (group: string) => (place: string) => ids.get(sorted.homes.get(place) ?? '') === group;
  const of = new Map<KeptWorkstream, Mentions>();
  for (const one of kept) {
    if (!one.given?.context || one.given.dismissed) continue;
    const group = one.given.group ?? one.group;
    const { places, tasks } = read(one.given.context, isNear(group));
    of.set(one, { places: places.filter((place) => isFree(place, group)), tasks: tasks.filter(({ place }) => isFree(place, group)) });
  }
  /** The group of each place that the words about one name. */
  const groups = new Map<string, string | null>();
  for (const { id, context } of stored) {
    if (!context) continue;
    for (const place of read(context, isNear(id)).places) if (isFree(place, id)) groups.set(place, groups.has(place) ? null : id);
  }
  return { of, groups };
}

/** Whether nobody else can say that it is theirs: all of a project, and the repository that is called after a workstream. */
const isOwnPlace = (place: PlaceShare) => !place.part && (isTracker(place) || place.main === true);

/** Makes the new list: the rows that were there before keep their ID and their name, and all holds that the person said. */
export function listOf(sight: Sight, { kept, groups: stored, rows: were, away, asked }: Before): FoundList {
  const { facts, work, sorted } = sight;
  const ids = new GroupIds(facts, sorted, stored);
  const words = readWords(sight, kept, stored, ids.of);
  const overlay = lay(work, {
    rows: sorted.workstreams, kept, loose: sorted.groups.flatMap(({ threads }) => threads), groupOf: ({ group }) => ids.of.get(group), mentioned: words.of,
  });
  const { listed, hidden } = overlay;
  ids.fill(new Map([...listed, ...hidden].flatMap(({ one, row }) => (one && row ? [[row, one] as const] : []))));
  const things = new Map([...listed, ...hidden].map((laid) => [laid, thingsOf(laid)]));
  const there = new Set([...listContexts(facts.workspaces).map(({ id }) => id), ...stored.filter(({ configured }) => !configured).map(({ id }) => id), ...ids.of.values()]);
  const groups = new Map([...listed, ...hidden].map((laid) => {
    const { one, row } = laid;
    const said = [one?.given?.dismissed?.group, one?.given?.group].find((id) => id !== undefined && there.has(id))
      ?? things.get(laid)!.places.filter(isOwnPlace).map(({ id }) => words.groups.get(id)).find(Boolean);
    return [laid, said ?? (row ? ids.of.get(row.group)! : one!.group)];
  }));

  const nameOf = (key: string) => sorted.groups.find((group) => group.key === key)!.name;
  const naming = new Map(listed.map((laid): [Laid, Naming] => {
    const { one, row } = laid;
    // As long as anything still calls it so, a workstream keeps the name that the person knows.
    const isKnown = one && (!row || (!asked && (one.given?.own || [row.name, ...row.others].some((name) => nameKey(name) === nameKey(one.name)))));
    return [laid, {
      group: groups.get(laid)!, isFirst: one?.given?.own !== undefined, given: one?.given?.name, known: isKnown ? one.name : undefined, names: row ? [row.name, ...row.others] : [one!.name],
      prefix: row ? nameOf(row.group) : stored.map(({ id, givenName, foundName }) => (id === groups.get(laid) ? givenName ?? foundName : null)).find(Boolean) ?? 'Other',
    }];
  }));
  const names = namesFor([...naming.values()]);

  const homes = new Map([...sorted.homes].flatMap(([place, key]) => (ids.of.has(key) ? [[place, ids.of.get(key)!] as const] : [])));
  for (const [place, group] of words.groups) if (group) homes.set(place, group);
  for (const laid of [...hidden, ...listed]) {
    for (const place of things.get(laid)!.places.filter(isOwnPlace)) {
      // Where the person put a workstream, there is also what comes to its places and that no workstream has.
      if ((laid.one?.given?.group || !homes.has(place.id)) && !groupNamed(facts, work.places.get(place.id)!)) homes.set(place.id, groups.get(laid)!);
    }
  }
  const holders = [...listed, ...hidden].flatMap((laid) => laid.parts.map((part) => ({ ...part, laid })));
  const shares = shareOut(work, holders, homes);
  const byLaid = Map.groupBy(holders, ({ laid }) => laid);
  const shareOf = (laid: Laid): Share => {
    const all = (byLaid.get(laid) ?? []).map((holder) => shares.of.get(holder)!);
    return { threads: [...new Set(all.flatMap(({ threads }) => threads))], tasks: [...new Set(all.flatMap(({ tasks }) => tasks))], pulls: [...new Set(all.flatMap(({ pulls }) => pulls))] };
  };

  const isOwn = (ref: string) => work.threads.get(ref)!.own;
  const today = dayOf(facts.now);
  const rows = listed.map((laid) => {
    const { one, row } = laid;
    const [name, given] = [names.get(naming.get(laid)!)!, givenOf(laid, overlay)];
    const now: KeptWorkstream = {
      id: one?.id ?? newId(), name, namedBy: one && (!row || (name === one.name && name !== row.name)) ? one.namedBy : row!.namedBy, group: row ? ids.of.get(row.group)! : one!.group,
      threads: row ? row.threads.filter(isOwn) : one!.threads, places: row ? row.places : one!.places, seenAt: today, shown: one?.shown ?? null, ...(given ? { given } : {}),
    };
    const { threads, places } = things.get(laid)!;
    return { now, listed: { one: listedOf(now, { group: groups.get(laid)!, threads: threads.filter(isOwn), places }), share: shareOf(laid) } };
  });

  const inList = new Map(rows.map(({ now }) => [now.id, now]));
  const inRows = new Set([...things.values()].flatMap(({ threads }) => threads));
  const heads = new Map(sorted.groups.flatMap(({ key, threads }) => threads.filter((ref) => !inRows.has(ref))
    .map((ref) => [ref, words.groups.get(work.threads.get(ref)!.place ?? '') ?? ids.of.get(key)!] as const)));
  for (const { row, of } of overlay.apart) {
    const group = of.given?.group && there.has(of.given.group) ? of.given.group : ids.of.get(row.group)!;
    for (const ref of row.threads) if (isOwn(ref) && !inRows.has(ref)) heads.set(ref, group);
  }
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
    groups: others.map(({ key, name }) => ({ id: ids.of.get(key)!, key, name })),
    rest: facts.ownWorkspaces ? null : ids.of.get(new Groups(facts).rest(hasOthers)) ?? null,
  };
}

/** What the person said of one, without what is over: they wrote again in one that they had dismissed as out of date. */
function givenOf({ one, row }: Laid, { back }: Overlay): KeptWorkstream['given'] {
  const at = one && back.get(one);
  if (!at) return one?.given;
  const { dismissed: _over, ...given } = one.given!;
  return { ...given, backSince: new Date(at).toISOString(), ...(row ? {} : { stays: true }) };
}

/** One of the list, with the person's words over what was found. */
const listedOf = ({ id, name, namedBy, shown, given }: KeptWorkstream, here: Things & { group: string }): ListedWorkstream => ({
  id, shown, ...here, name: given?.name ?? name, namedBy: given?.name ? 'person' : namedBy, context: given?.context ?? null, pinned: given?.pinned ?? false, backSince: given?.backSince ?? null,
});

/** The list as it was kept, until the first look after a start. */
export const rowsOf = (kept: readonly KeptWorkstream[]): Listed[] => kept.filter(({ shown, given }) => shown && !given?.dismissed)
  .map((one) => ({ one: listedOf(one, { group: one.given?.group ?? one.group, threads: one.threads, places: one.places }), share: null }));
