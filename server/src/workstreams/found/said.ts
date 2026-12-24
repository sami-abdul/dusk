import { listContexts } from '../../contexts/service.js';
import type { WorkFacts } from './facts.js';
import { isTracker, joinPlaces, type KeptWorkstream, type Things } from './kept.js';
import { endsOf, lay, thingsOf, type Laid, type Overlay, type Part } from './lay.js';
import type { Sight } from './look.js';
import { mentions, type Mentions } from './mentions.js';
import { groupNamed } from './named.js';
import { areAlike, nameKey, plainKey } from './names.js';
import { isChanged, type Settled } from './question.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import { picks, type PlaceShare } from './shares.js';
import { newGroupId, type StoredGroup } from './store.js';

/*
 * What a look sorted, with all that the person said laid over it. The list is made of this. A plan that sorts the work gets
 * the same, so that it goes on from what the person made of their list, and not from what the rules did.
 */

/** What is kept of each workstream and of each group. */
export interface Known {
  kept: readonly KeptWorkstream[];
  groups: readonly StoredGroup[];
}

/** Gives each group of a look the ID that it had before. */
class GroupIds {
  readonly of = new Map<string, string>();
  private readonly taken = new Set<string>();
  private readonly stored: readonly StoredGroup[];
  private readonly contexts: ReadonlyMap<string, string>;

  constructor(facts: WorkFacts, private readonly sorted: Sorted, stored: readonly StoredGroup[]) {
    this.contexts = new Map(listContexts(facts.workspaces).map(({ id, label }) => [id, label]));
    // What one of the settings file, or one that the person named, took in stays there when it gets another name.
    const rank = ({ configured, givenName }: StoredGroup) => (configured ? 2 : Number(givenName !== null));
    this.stored = stored.filter(({ id, configured }) => !configured || this.contexts.has(id)).sort((a, b) => rank(b) - rank(a));
    for (const { key, configured } of sorted.groups) if (configured) this.of.set(key, configured);
    // One that the person made can be there by its ID and by what a look finds of it, and only one of them is kept.
    const isKeyOf = ({ id, key: known }: StoredGroup, key: string) => known === key || id === key;
    // While one was not in the list, the person can have given its name to another one. "Acme 2" beside "Acme" is not that name.
    this.giveAll(({ key, name }) => {
      const its = this.stored.find((one) => isKeyOf(one, key) && !one.configured);
      const call = plainKey(its?.givenName ?? its?.foundName ?? name);
      return this.stored.find((one) => one.givenName !== null && plainKey(one.givenName) === call);
    });
    this.giveAll(({ key }) => this.stored.find((one) => isKeyOf(one, key)));
    // The person can make a group before Dusk finds it, or give its name to one of the settings file.
    for (const isIts of [(known: string, name: string) => plainKey(known) === plainKey(name), areAlike]) {
      this.giveAll(({ name }) => this.stored.find((one) => this.isFree(one) && [one.givenName, one.foundName].some((known) => known !== null && isIts(known, name))));
    }
    // What titles put under the name that they gave, or still under the one from before, is in that group too, also while others have the other one.
    this.giveAll(({ name }) => this.stored.find(({ givenName, foundName }) => givenName !== null && [givenName, foundName].some((known) => known !== null && areAlike(known, name))));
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

  /**
   * The groups that this look found, each by what is best known of it. One that the person named can be there by both names.
   * Then it keeps the key that it had, whichever the look found first, or its old name would be another group at the next one.
   */
  get found(): { id: string; key: string; name: string }[] {
    const groups = this.sorted.groups.filter(({ configured }) => !configured);
    const best = new Map<string, string>();
    for (const [key, id] of this.of) {
      if (!groups.some((one) => one.key === key)) continue;
      if (!best.has(id) || this.stored.some((one) => one.id === id && one.key === key)) best.set(id, key);
    }
    return groups.flatMap(({ key, name }) => { const id = this.of.get(key)!; return best.get(id) === key ? [{ id, key, name }] : []; });
  }

  /** Whether there is a group with this ID, in this look or by the person's word. */
  isThere(id: string): boolean {
    return this.contexts.has(id) || this.stored.some((one) => one.id === id && !one.configured) || [...this.of.values()].includes(id);
  }

  /**
   * The groups by their IDs, as a look would name them: also one that this look has nothing in, and with the name that the
   * person gave. One that they made has its ID for a key, also once a look finds it: that would find "Acme 2" by the key of
   * "Acme", and an answer from before knows it by its ID.
   */
  sayings(): Map<string, { key: string; name: string; configured: string | null }> {
    const [given, keys] = [new Map(this.stored.map(({ id, givenName }) => [id, givenName])), new Set(this.sorted.groups.map(({ key }) => key))];
    const made = new Set(this.stored.filter(({ id, key, configured }) => !configured && (key === null || key === id)).map(({ id }) => id));
    const all = new Map(this.stored.flatMap(({ id, key, givenName, foundName, configured }) => {
      const name = givenName ?? foundName;
      return configured || name === null ? [] : [[id, { key: made.has(id) || keys.has(key!) ? id : key!, name, configured: null as string | null }] as const];
    }));
    for (const { id, key, name } of this.found) all.set(id, { key: made.has(id) ? id : key, name: given.get(id) ?? name, configured: null });
    for (const [id, label] of this.contexts) all.set(id, { key: id, name: given.get(id) ?? label, configured: id });
    return all;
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

/** What the person wrote, as far as it names a repository, a project or a task that the settings file or their own choice gives nobody else. */
function readWords({ facts, work, sorted }: Sight, { kept, groups: stored }: Known, ids: GroupIds) {
  const calls = new Set([...sorted.groups.map(({ name }) => name), ...stored.flatMap(({ givenName, foundName }) => [givenName ?? '', foundName ?? ''])].filter(Boolean).map(nameKey));
  const read = mentions(work, (name) => calls.has(nameKey(name)));
  const isFree = (place: string, group: string) => (groupNamed(facts, work.places.get(place)!) ?? group) === group;
  const isNear = (group: string) => (place: string) => ids.of.get(sorted.homes.get(place) ?? '') === group;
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
    // The settings file can lack a group by now that the person wrote about.
    if (!context || !ids.isThere(id)) continue;
    for (const place of read(context, isNear(id)).places) if (isFree(place, id)) groups.set(place, groups.has(place) ? null : id);
  }
  return { of, groups };
}

/** Whether nobody else can say that it is theirs: all of a project, and the repository that is called after a workstream. */
const isOwnPlace = (place: PlaceShare) => !place.part && (isTracker(place) || place.main === true);

/** Where everything is, by the look and by the person's word over that. Groups are said by their IDs. */
export interface Placed {
  ids: GroupIds;
  overlay: Overlay;
  /** All that is in each one, those that the person dismissed as out of date included. */
  things: ReadonlyMap<Laid, Things>;
  groups: ReadonlyMap<Laid, string>;
  homes: ReadonlyMap<string, string>;
  /** The group of each thread of the person's that is in no workstream. */
  heads: ReadonlyMap<string, string>;
}

export function placing(sight: Sight, known: Known): Placed {
  const { facts, work, sorted } = sight;
  const ids = new GroupIds(facts, sorted, known.groups);
  const words = readWords(sight, known, ids);
  const overlay = lay(work, { sorted, kept: known.kept, groupOf: ({ group }) => ids.of.get(group), mentioned: words.of });
  const all = [...overlay.hidden, ...overlay.listed];
  ids.fill(new Map(all.flatMap(({ one, row }) => (one && row ? [[row, one] as const] : []))));
  const things = new Map(all.map((laid) => [laid, thingsOf(laid)]));
  const groups = new Map(all.map((laid) => {
    const { one, row } = laid;
    const said = [one?.given?.dismissed?.group, one?.given?.group].find((id) => id !== undefined && ids.isThere(id))
      ?? things.get(laid)!.places.filter(isOwnPlace).map(({ id }) => words.groups.get(id)).find(Boolean);
    return [laid, said ?? (row ? ids.of.get(row.group)! : one!.group)];
  }));

  const homes = new Map([...sorted.homes].flatMap(([place, key]) => (ids.of.has(key) ? [[place, ids.of.get(key)!] as const] : [])));
  for (const [place, group] of words.groups) if (group) homes.set(place, group);
  for (const laid of all) {
    for (const place of things.get(laid)!.places.filter(isOwnPlace)) {
      // Where the person put a workstream, there is also what comes to its places and that no workstream has.
      if ((laid.one?.given?.group || !homes.has(place.id)) && !groupNamed(facts, work.places.get(place.id)!)) homes.set(place.id, groups.get(laid)!);
    }
  }

  const inRows = new Set([...things.values()].flatMap(({ threads }) => threads));
  const heads = new Map(sorted.groups.flatMap(({ key, threads }) => threads.filter((ref) => !inRows.has(ref))
    .map((ref) => [ref, words.groups.get(work.threads.get(ref)!.place ?? '') ?? ids.of.get(key)!] as const)));
  for (const { one, parts } of overlay.apart) {
    const { group } = one!.given!;
    for (const part of parts) for (const ref of part.threads) if (work.threads.get(ref)!.own && !inRows.has(ref)) heads.set(ref, group && ids.isThere(group) ? group : ids.of.get(part.group!)!);
  }
  return { ids, overlay, things, groups, homes, heads };
}

/** What the person calls the groups that they named, by the key that each has in a look. */
export function callsOf({ facts, sorted }: Pick<Sight, 'facts' | 'sorted'>, { groups }: Pick<Known, 'groups'>): Map<string, string> {
  const sayings = new GroupIds(facts, sorted, groups).sayings();
  return new Map(groups.flatMap(({ id, givenName }) => {
    const key = sayings.get(id)?.key;
    return key === undefined || givenName === null ? [] : [[key, givenName] as const];
  }));
}

/** One that the person took out of the list, for a plan that must not build it again. */
export interface DismissedRow extends Things {
  name: string;
  why: 'out_of_date' | 'wrong';
  /** The key of its group. */
  group: string;
}

/** The list as the person has it, in the shape that the rules give theirs. */
export interface Said {
  sorted: Sorted;
  /** What of a row the person changed. Two rows whose parts they chose are two things to them. */
  settled: (row: SortedWorkstream) => Settled | undefined;
  /** The row of the look that it stands for. None for one that only their word holds together. */
  was: (row: SortedWorkstream) => SortedWorkstream | null;
  /** What they wrote about a row, and about a group by its key. */
  context: (row: SortedWorkstream) => string | null;
  groupContext: (key: string) => string | null;
  /** Whether no plan has read that yet, or they deleted it since one did. */
  isNews: (of: SortedWorkstream | string) => boolean;
  /** The newest first. What is out of date is not in `sorted` any more, and what was wrong is loose there. */
  dismissed: readonly DismissedRow[];
  /** What is there of those that are out of date. No other row has their tasks and pull requests. */
  over: readonly SortedWorkstream[];
}

/** `unread` has the IDs of the workstreams and groups whose texts no plan has read. */
export function asSaid(sight: Sight, known: Known, unread: ReadonlySet<string> = new Set()): Said {
  const { ids, overlay: { listed, hidden, back }, things, groups, homes, heads } = placing(sight, known);
  const { work, sorted } = sight;
  const sayings = ids.sayings();
  const byKey = new Map([...sayings.values()].map((group) => [group.key, group]));
  // The settings file can lack a group by now that one was in.
  const keyOf = (id: string) => sayings.get(id)?.key ?? sorted.groups[0].key;
  const isOwn = (ref: string) => Number(work.threads.get(ref)!.own);
  /** The groups that a part is of. What the person put into one is of those that the settings file or they say, and so is a pull request that comes with it. */
  const groupsOf = ({ group, foundIn = [], threads, places }: Part) => {
    if (group !== null) return [group, ...foundIn];
    const refs = new Set(threads);
    const isTheirs = (id: string) => { const task = work.tasks.get(id)!; return places.some((place) => place.id === task.place && picks(place, task)); };
    const pulls = [...work.pulls.values()].filter((pull) => [...pull.threads].some((ref) => refs.has(ref)) || [...pull.tasks].some(isTheirs));
    return [...places.map(({ id }) => id), ...threads.map((ref) => work.threads.get(ref)!.place ?? ''), ...pulls.map(({ place }) => place)].flatMap((id) => work.places.get(id)?.setting ?? []);
  };
  const rowOf = (laid: Laid): SortedWorkstream => {
    const { one, row } = laid;
    const names = [one?.given?.name, row?.name ?? one!.name, ...row?.others ?? []].filter((name) => name !== undefined);
    const [name, ...others] = names.filter((name, i) => names.findIndex((other) => nameKey(other) === nameKey(name)) === i);
    const { threads } = things.get(laid)!;
    // A title that names it speaks for it also where it has all of the project by now.
    const places = joinPlaces(laid.parts.flatMap((part) => part.places));
    const group = keyOf(groups.get(laid)!);
    // One that the look has no row for was found somewhere too. A group that the person named can be there by two keys, and is one.
    const last = row ? undefined : sayings.get(one!.group)?.key;
    const foundIn = [...new Set([...laid.parts.flatMap(groupsOf), ...(last === undefined ? [] : [last])])].filter((other) => other !== group && ids.of.get(other) !== groups.get(laid));
    return { name, namedBy: row?.namedBy ?? one!.namedBy, others, group, ...(foundIn.length ? { foundIn } : {}), ...(row?.isTold ? { isTold: true } : {}), threads: [...threads].sort((a, b) => isOwn(b) - isOwn(a)), places };
  };
  const isBare = ({ threads, places }: Things) => threads.length + places.length === 0;
  // One without anything in it says nothing, unless the person wrote about it.
  const laidOf = new Map(listed.filter((laid) => !isBare(things.get(laid)!) || laid.one?.given?.context).map((laid) => [rowOf(laid), laid]));
  const rows = new Map([...laidOf].map(([row, { one }]) => [row, one]));

  const loose = Map.groupBy([...heads].filter(([ref]) => !work.threads.get(ref)!.settled), ([, id]) => keyOf(id));
  const homesNow = new Map([...homes].map(([place, id]) => [place, keyOf(id)]));
  const used = new Set([...sorted.groups.map(({ key }) => keyOf(ids.of.get(key)!)), ...[...rows.keys()].map(({ group }) => group), ...homesNow.values(), ...loose.keys()]);

  const saidOf = (key: string) => known.groups.find(({ id }) => sayings.get(id)?.key === key);
  const endOf = endsOf(known.kept);
  const byId = new Map(known.kept.map((one) => [one.id, one]));
  /** Those that the person put together, or took something out of. */
  const made = new Set(known.kept.flatMap((one) => [
    ...(endOf(one) !== one || one.given?.own || one.given?.brought ? [endOf(one)] : []),
    ...(one.given?.brought ?? []).flatMap(({ from = [] }) => from.flatMap((id) => byId.get(id) ?? []).map(endOf)),
  ]));
  return {
    sorted: { groups: [...used].map((key) => ({ ...byKey.get(key)!, threads: loose.get(key)?.map(([ref]) => ref) ?? [] })), workstreams: [...rows.keys()], homes: homesNow },
    settled(row) {
      const one = rows.get(row);
      // One of these that nothing is in yet is only what the person said of it.
      const all = one && { name: one.given?.name !== undefined || isBare(row), group: one.given?.group !== undefined || isBare(row), parts: made.has(one) };
      return all && isChanged(all) ? all : undefined;
    },
    was: (row) => laidOf.get(row)!.row,
    context: (row) => rows.get(row)?.given?.context ?? null,
    groupContext: (key) => saidOf(key)?.context ?? null,
    isNews: (of) => unread.has((typeof of === 'string' ? saidOf(of) : rows.get(of))?.id ?? ''),
    dismissed: known.kept.flatMap((one) => {
      const { why, group, at } = one.given?.dismissed ?? {};
      if (!why || why === 'duplicate' || back.has(one)) return [];
      const its = known.kept.filter((other) => endOf(other) === one).flatMap((other) => [other, ...(other.given?.own ? [other.given.own] : [])]);
      return [{ at: at!, name: one.given!.name ?? one.name, why, group: keyOf(group!), threads: [...new Set(its.flatMap(({ threads }) => threads))], places: joinPlaces(its.flatMap(({ places }) => places)) }];
    }).sort((a, b) => b.at.localeCompare(a.at)).map(({ at: _at, ...one }) => one),
    over: hidden.map(rowOf),
  };
}
