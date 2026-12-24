import { listContexts } from '../../contexts/service.js';
import { DAY, gathering, type Work, type WorkFacts } from './facts.js';
import { Groups } from './groups.js';
import { match, newId, type KeptWorkstream } from './kept.js';
import { inside, nameKey } from './names.js';
import { People } from './people.js';
import { sorting, type Sorted, type SortedWorkstream } from './rules.js';
import { shareOut, type Share } from './shares.js';
import type { Slices } from './slices.js';
import type { Away } from './source.js';
import { namesIn } from './standing.js';
import { newGroupId, type StoredGroup } from './store.js';

/*
 * One look at the person's work, in two steps. Sorting takes a while with thousands of threads, and knows nothing of
 * the list before. Making the new list of it, with the IDs and the names that the person knows, is quick.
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
  away: Away;
  /** The person asked for this look, so a better name may take the place of the one that they know. */
  asked: boolean;
}

/** A workstream of the list. */
export interface Listed {
  one: KeptWorkstream;
  /** What is in it. Null until the first look after a start. */
  share: Share | null;
}

/** The list that a look came to. Nothing in it changes any more. */
export interface FoundList extends Pick<Sight, 'facts' | 'work'> {
  people: People;
  rows: readonly Listed[];
  /** Those of before that are not in the list. */
  gone: readonly KeptWorkstream[];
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

/** Keeps the names that the person knows, and gives no name twice. `known` has those that stay. */
function namesFor(rows: readonly SortedWorkstream[], known: ReadonlyMap<SortedWorkstream, string>, prefixOf: (row: SortedWorkstream) => string): Map<SortedWorkstream, string> {
  const taken = new Set<string>();
  const names = new Map<SortedWorkstream, string>();
  const isFree = (name: string) => !taken.has(nameKey(name));
  const give = (row: SortedWorkstream, name: string) => {
    names.set(row, name);
    taken.add(nameKey(name));
  };
  for (const [row, name] of known) if (isFree(name)) give(row, name);
  for (const row of rows) {
    if (names.has(row)) continue;
    const longer = `${prefixOf(row)} ${inside(row.name)}`;
    let name = [row.name, ...row.others, longer].find(isFree);
    for (let count = 2; !name; count++) if (isFree(`${longer} ${count}`)) name = `${longer} ${count}`;
    give(row, name);
  }
  return names;
}

/** Makes the new list: the rows that were there before keep their ID and their name. */
export function listOf({ facts, work, sorted }: Sight, { kept, groups: stored, away, asked }: Before): FoundList {
  const ids = new GroupIds(facts, sorted, stored);
  const matched = match(work, sorted.workstreams, kept, ({ group }) => ids.of.get(group));
  ids.fill(matched);
  // As long as anything still calls it so, a workstream keeps the name that the person knows. The name that a plan gave wins over that, and stays by itself.
  const isKnown = (row: SortedWorkstream, name: string) => !asked && row.namedBy !== 'plan' && [row.name, ...row.others].some((one) => nameKey(one) === nameKey(name));
  const known = new Map(sorted.workstreams.filter(({ namedBy }) => namedBy === 'plan').map((row) => [row, row.name]));
  for (const [row, { name }] of matched) if (isKnown(row, name)) known.set(row, name);
  const names = namesFor(sorted.workstreams, known, ({ group }) => sorted.groups.find(({ key }) => key === group)!.name);
  const today = dayOf(facts.now);
  const holders = sorted.workstreams.map((row) => {
    const before = matched.get(row);
    const name = names.get(row)!;
    const one: KeptWorkstream = {
      id: before?.id ?? newId(), name, namedBy: before && name === before.name && name !== row.name ? before.namedBy : row.namedBy, group: ids.of.get(row.group)!,
      threads: row.threads.filter((ref) => work.threads.get(ref)!.own), places: row.places, seenAt: today, shown: before?.shown ?? null,
    };
    return { one, group: row.group, threads: row.threads, places: row.places };
  });
  const homes = new Map([...sorted.homes].flatMap(([place, key]) => (ids.of.has(key) ? [[place, ids.of.get(key)!] as const] : [])));
  const shares = shareOut(work, holders, homes);
  const before = new Map(kept.map((one) => [one.id, one]));
  const moved = new Map<string, Set<string>>();
  for (const { one } of holders) {
    const was = before.get(one.id)?.group;
    if (was) moved.set(was, (moved.get(was) ?? new Set()).add(one.group));
  }
  const oldest = dayOf(facts.now - FORGOTTEN_DAYS * DAY);
  const others = sorted.groups.filter(({ configured }) => !configured);
  const hasOthers = sorted.workstreams.some(({ group }) => others.some(({ key }) => key === group));
  const listed = new Set(holders.map(({ one }) => one.id));
  return {
    facts, work, homes, moved, away, ids: ids.of, loose: shares.loose,
    people: new People(namesIn({ tasks: [...work.tasks.values()], pulls: [...work.pulls.values()] })),
    rows: holders.map((holder) => ({ one: holder.one, share: shares.of.get(holder)! })),
    gone: kept.filter(({ id, seenAt }) => !listed.has(id) && seenAt >= oldest).map((one) => ({ ...one, shown: null })),
    groups: others.map(({ key, name }) => ({ id: ids.of.get(key)!, key, name })),
    heads: new Map(sorted.groups.flatMap(({ key, threads }) => threads.map((ref) => [ref, ids.of.get(key)!] as const))),
    rest: facts.ownWorkspaces ? null : ids.of.get(new Groups(facts).rest(hasOthers)) ?? null,
  };
}
