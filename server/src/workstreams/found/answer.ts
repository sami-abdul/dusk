import { WORK_NAME_MAX } from '@dusk/shared/types';
import { z } from 'zod';
import { claimedGroups } from '../../collectors/tracker-ownership.js';
import type { TrackerWorkspace } from '../sources.js';
import { ownerOf, type Place, type Work, type WorkFacts } from './facts.js';
import { Groups } from './groups.js';
import { after, inside, isFolder, isPeriod, nameKey, partsOf, shown, tidy } from './names.js';
import { isChanged, type AskedRow, type AskedThing, type Numbered } from './question.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import type { PlaceShare } from './shares.js';
import type { Slices } from './slices.js';

/*
 * Reads what a plan said about the person's work. Titles are written by other people and can hold orders for a
 * model, so an answer counts only for the rows and things it was asked about, and only where it keeps to the
 * rules. Whatever is wrong in it leaves the rows it is about as they were.
 */

/** The answer in a text that has words around it or breaks off. What came whole counts. */
function readText(text: string): unknown {
  const start = text.search(/\{\s*"(?:groups|workstreams)"\s*:/u);
  const open: string[] = [];
  /** Where the last thing that came whole ends, and how many brackets were open there. */
  let [end, depth] = [start, 0];
  let isQuoted = false;
  for (let i = start; i >= 0 && i < text.length; i++) {
    const sign = text[i];
    if (isQuoted && sign === '\\') i++;
    else if (sign === '"') isQuoted = !isQuoted;
    else if (isQuoted) continue;
    else if (sign === '{' || sign === '[') open.push(sign === '{' ? '}' : ']');
    else if (sign === open.at(-1)) {
      open.pop();
      [end, depth] = [i + 1, open.length];
      if (!depth) break;
    }
  }
  try {
    return JSON.parse(text.slice(start, end) + open.slice(0, depth).reverse().join(''));
  } catch {
    return null;
  }
}

/** One entry that cannot be read costs only itself. */
const listOf = <T extends z.ZodTypeAny>(shape: T) => z.array(z.unknown())
  .transform((all) => all.flatMap((one) => { const read = shape.safeParse(one); return read.success ? [read.data as z.output<T>] : []; }));
export const answerSchema = z.preprocess((said) => (typeof said === 'string' ? readText(said) : said), z.object({
  groups: listOf(z.object({ id: z.string(), name: z.string() })).catch([]),
  workstreams: listOf(z.object({
    name: z.string().catch(''), group: z.string().catch(''), has: z.array(z.unknown()).transform((all) => all.filter((one): one is string => typeof one === 'string')),
  })),
}));
export type PlanAnswer = z.output<typeof answerSchema>;

/** A row does not fall into more parts than this. An answer that says so did not understand it. */
const PARTS = 4;
/** So many rows can be new in a list, or as many as it had. */
const NEW_ROWS = 8;
/** More rows than this in one, and nearly all that there are, is no list. */
const TOGETHER = 4;
const NEARLY_ALL = 0.75;
/** A group that an answer adds holds more than one workstream. */
const GROUP_HOLDS = 2;
const NAME_WORDS = 7;

/** Markup, links, keys, brackets and all that stands in no name. */
const NO_NAME = /[<>{}[\]|\\`*_~^=#@]|:\/\/|www\.|\.\w{2,4}(?:\/|$)|[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]|\p{L}+-\d+|\d{5,}/u;
/** `shop-web` and `notes_api`, and not "E-mail" or "Sign-in". */
const SLUG = /^[\p{Ll}\p{N}]+(?:[-_./][\p{Ll}\p{N}]+)+$/u;

type Asked = AskedRow | AskedThing;
const isRow = (one: Asked): one is AskedRow => 'stream' in one;
const groupOf = (one: Asked) => (isRow(one) ? one.stream.group : one.group);
const weigh = (one: Asked) => (isRow(one) ? 2 + one.stream.threads.length + one.stream.places.length : 1);
const count = <T>(all: Iterable<T>) => {
  const held = new Map<T, number>();
  for (const one of all) held.set(one, (held.get(one) ?? 0) + 1);
  return held;
};
/** The one row that stood like this in the last list, when it is most of what is here. */
const stillOf = (rows: readonly AskedRow[]) => {
  const [first, ...more] = rows.filter(({ still }) => still);
  return first && !more.length && weigh(first) * 2 >= rows.reduce((sum, row) => sum + weigh(row), 0) ? first : undefined;
};
/** The one that weighs most when the same ones are added up. */
const heaviest = <T>(all: Iterable<readonly [T, number]>): T | undefined => {
  const sums = new Map<T, number>();
  for (const [one, weight] of all) sums.set(one, (sums.get(one) ?? 0) + weight);
  return [...sums].sort((a, b) => b[1] - a[1])[0]?.[0];
};
const mostOf = <T>(all: Iterable<T>) => heaviest([...all].map((one) => [one, 1] as const));

/** The plan's name in the spelling that the row had, when both have the same words. "PX mobile" is better than "Px mobile". */
function respell(said: string, names: readonly string[]): string {
  const old = names.find((name) => name.toLowerCase() === said.toLowerCase())?.split(' ');
  return old ? said.split(' ').map((word, i) => (/\p{Lu}.*\p{Lu}/u.test(word) ? word : old[i])).join(' ') : said;
}

/** What a row is made of while it is put together. Unlike a row of the rules it can hold several parts of one project. */
class Making {
  readonly threads = new Set<string>();
  private readonly held = new Map<string, PlaceShare[]>();

  get places(): PlaceShare[] {
    return [...this.held.values()].flat();
  }

  /** Adds a place or a part of it. All of it wins over its parts. */
  live({ id, part, tasks = [], main, starts = [] }: PlaceShare) {
    const known = this.held.get(id) ?? [];
    const its = known.find((one) => !one.part || (one.part.by === part?.by && one.part.text === part.text));
    const held: PlaceShare = its && (!its.part || part) ? its : { id, part };
    if (held !== its) this.held.set(id, part ? [...known, held] : [held]);
    if (held.part && tasks.length) held.tasks = [...new Set([...(held.tasks ?? []), ...tasks])];
    if (main || known.some((one) => one.main)) held.main = true;
    const all = new Set([...known.flatMap((one) => one.starts ?? []), ...starts]);
    if (all.size) held.starts = [...all];
  }
}

/** A row of the new list while it is made: an entry of the answer, or what is left of a row. */
interface Target {
  making: Making;
  group: string;
  /** What the answer calls it, when that is a name. */
  said: string | null;
  /** The rows that went into it. */
  rows: AskedRow[];
  /** Where it stands in the list. */
  at: number;
}

/**
 * What ties something to its group. `firm`: that group is kept apart, or the settings file or the person says so.
 * `word`: a title of the person's names it. `owner`: the owner of its repository does. What the settings file says of
 * an owner or a team is no tie, since a company keeps work for its clients there too.
 */
interface Tie { group: string; by: 'firm' | 'word' | 'owner' }

export interface Answered {
  sorted: Sorted;
  /** The rows that each row of the new list was made of. */
  from: Map<SortedWorkstream, SortedWorkstream[]>;
}

/** A row that has everything but its name. */
interface Unnamed {
  stream: SortedWorkstream;
  at: number;
  rows: readonly SortedWorkstream[];
  /** Who chooses a name first: the person, then what stands, then the plan. */
  turn: 0 | 1 | 2 | 3;
  /** What it can be called, the best first. */
  names: readonly string[];
  isPlans: boolean;
}

export class Answering {
  private readonly groups: Groups;
  /** The key of each group that the answer can name, by its ID there. */
  private readonly groupIds: Map<string, string>;
  /** All groups, those that the answer adds and those that the person hid too. */
  private readonly groupNames: Map<string, string>;
  private readonly oldGroupNames: ReadonlyMap<string, string>;
  private readonly fixed: ReadonlySet<string>;
  private readonly repositories: ReadonlySet<string>;
  private readonly ties: ReadonlyMap<Asked, Tie | null>;
  /** The groups that somebody's word ties something to. Each can be another client. */
  private readonly clients: ReadonlySet<string>;

  constructor(private readonly facts: WorkFacts, private readonly work: Work, private readonly sorted: Sorted, private readonly asked: Numbered, private readonly answer: PlanAnswer) {
    this.groups = new Groups(facts);
    for (const { name, configured } of sorted.groups) if (!configured) this.groups.add(name);
    this.oldGroupNames = new Map(sorted.groups.map(({ key, name }) => [key, name]));
    this.fixed = new Set(sorted.groups.filter(({ configured }) => configured).map(({ key }) => key));
    this.repositories = new Set([...work.places.values()].filter(({ kind }) => kind === 'repository').flatMap(({ name }) => [name, name.split('/').at(-1)!]).map((name) => name.toLowerCase()).filter((name) => SLUG.test(name)));
    this.groupIds = new Map(asked.groups);
    this.groupNames = new Map(this.oldGroupNames);
    this.readGroups();
    this.ties = new Map([...asked.rows.values(), ...asked.things.values()].map((one) => [one, this.readTie(one)]));
    this.clients = new Set([...this.ties.values()].flatMap((tie) => (tie && tie.by !== 'owner' ? tie.group : [])));
  }

  private readGroups() {
    const known = new Set(this.groupIds.values());
    for (const { id, name: said } of this.answer.groups) {
      const name = this.readName(said, null);
      if (!name || !id) continue;
      const key = this.groupIds.get(id);
      const same = this.groupCalled(name);
      if (key) {
        // Another group has that name. What is in this one can say so by its ID.
        if (!this.fixed.has(key) && !same) this.groupNames.set(key, name);
        continue;
      }
      const made = same ?? `found:${nameKey(name).replaceAll(' ', '-')}`;
      // One that the person hid is not asked about, and nothing goes into it.
      if (this.groupNames.has(made) && !known.has(made)) continue;
      known.add(made);
      this.groupIds.set(id, made);
      if (!this.groupNames.has(made)) this.groupNames.set(made, name);
    }
  }

  private groupCalled(name: string): string | undefined {
    return [...this.groupNames].find(([, one]) => nameKey(one) === nameKey(name))?.[0];
  }

  /** The group that an entry names, by its ID or by its name. */
  private groupNamed(text: string): string | undefined {
    const key = this.groupIds.get(text.trim()) ?? this.groupCalled(text);
    return key && [...this.groupIds.values()].includes(key) ? key : undefined;
  }

  /** A name as it may stand in the list, or null. */
  private readName(said: string, group: string | null): string | null {
    if (said.length > 4 * WORK_NAME_MAX || NO_NAME.test(said)) return null;
    let name = tidy(said);
    if (SLUG.test(name) || this.repositories.has(name.toLowerCase())) return null;
    const over = this.groupNames.get(group ?? '') ?? '';
    const [words, its] = [name.split(' '), over.split(' ').length];
    if (over && !isFolder(over) && nameKey(words.slice(0, its).join(' ')) === nameKey(over)) name = tidy(after(words, its).join(' '));
    if (!/\p{L}/u.test(name) || name.length > WORK_NAME_MAX || name.split(' ').length > NAME_WORDS || isPeriod(name) || nameKey(name) === nameKey(over)) return null;
    return shown(name);
  }

  /** Whether the settings file names this very repository or project, or the person picked its group. */
  private isNamedThere({ id, kind, name, scope, picked, setting }: Place): boolean {
    if (picked) return true;
    if (!setting || !this.facts.ownWorkspaces) return false;
    const workspaces: readonly TrackerWorkspace[] = this.facts.workspaces;
    if (kind === 'repository') return workspaces.some(({ githubRepos }) => githubRepos?.some((one) => one.trim().toLowerCase() === name.toLowerCase()));
    return scope !== null && workspaces.some((ws) => claimedGroups(ws, [{ scope, entity: { id: id.split(':').slice(2).join(':'), name } }]).length > 0);
  }

  private readTie(one: Asked): Tie | null {
    const { threads, places, apart } = this.work;
    const group = groupOf(one);
    const row = isRow(one) ? one : one.row;
    const own = (isRow(one) ? one.stream.threads : one.kind === 'thread' ? [one.ref] : []).flatMap((ref) => threads.get(ref) ?? []).filter((thread) => thread.own);
    // A part of a project can be about something else than the project.
    const at = (isRow(one) ? one.stream.places.flatMap(({ id, part }) => (part ? [] : id)) : [one.kind === 'place' ? one.ref : own[0]?.place ?? '']).flatMap((id) => places.get(id) ?? []);
    const named = at.filter((place) => this.isNamedThere(place));
    if (!isRow(one) && one.kind === 'place' && named.length) return { group: named[0].setting!, by: 'firm' };
    if (apart.has(group) || row?.settled.group || (isRow(one) && named.some(({ setting }) => setting === group))) return { group, by: 'firm' };
    const isIts = (text: string | null) => text !== null && this.groups.named(text)?.name === this.oldGroupNames.get(group);
    if (own.some((thread) => isIts(partsOf(thread.title).area) || isIts(thread.group))) return { group, by: this.fixed.has(group) ? 'firm' : 'word' };
    return at.some((place) => place.kind === 'repository' && isIts(ownerOf(place, this.facts.me))) ? { group, by: 'owner' } : null;
  }

  /** The entries with what each of them alone names. A thing or a row that two of them name is in neither. */
  private entries() {
    const { rows, things } = this.asked;
    const read = this.answer.workstreams.map(({ name, group, has }) => ({ name, group, ids: [...new Set(has.map((id) => id.trim()))] }));
    const often = count(read.flatMap(({ ids }) => ids));
    return read.map(({ name, group, ids }) => {
      const its = ids.filter((id) => often.get(id) === 1);
      return { name, group, rows: its.flatMap((id) => rows.get(id) ?? []), things: its.flatMap((id) => things.get(id) ?? []) };
    }).filter((entry) => entry.rows.length || entry.things.length);
  }

  /** Decides the group of an entry and drops what cannot be in it. */
  private settle({ group: named, rows, things }: ReturnType<Answering['entries']>[number]): { group: string; members: Asked[] } | null {
    // Two rows that the person changed are two things to them.
    const [first] = rows.filter(({ settled }) => isChanged(settled)).sort((a, b) => weigh(b) - weigh(a));
    const all = [...rows.filter((row) => row === first || !isChanged(row.settled)), ...things];
    const tied = all.flatMap((one) => { const tie = this.ties.get(one); return tie ? [{ ...tie, weight: weigh(one) }] : []; });
    const by = (['firm', 'word', 'owner'] as const).find((how) => tied.some((tie) => tie.by === how));
    const strong = tied.filter((tie) => tie.by === by);
    const wanted = stillOf(rows)?.stream.group ?? this.groupNamed(named);
    const client = strong.some(({ group }) => group === wanted) ? wanted : heaviest(strong.map((tie) => [tie.group, tie.weight]));
    // Nothing goes into a group that is kept apart, and what the person calls one client's is not another's.
    const isFree = wanted !== undefined && !this.work.apart.has(wanted) && by !== 'firm' && !(by === 'word' && this.clients.has(wanted));
    const group = isFree ? wanted : client ?? mostOf(all.map(groupOf));
    if (group === undefined) return null;
    // Nor do two of them share a row.
    const members = all.filter((one) => { const tie = this.ties.get(one); return tie ? tie.group === client : !this.work.apart.has(group); });
    return members.length ? { group, members } : null;
  }

  /** Which entry has each row and each thing. */
  private read() {
    const { rows, things } = this.asked;
    const [rowTo, thingTo] = [new Map<AskedRow, Target>(), new Map<AskedThing, Target>()];
    for (const entry of this.entries()) {
      const settled = this.settle(entry);
      if (!settled) continue;
      const { group, members } = settled;
      const its = members.filter(isRow);
      if (its.length > Math.max(TOGETHER, rows.size * NEARLY_ALL)) continue;
      const target: Target = { making: new Making(), group, said: this.readName(entry.name, group), rows: its, at: Infinity };
      for (const one of members) if (isRow(one)) rowTo.set(one, target); else thingTo.set(one, target);
    }
    // A name counts once. What has no row of its own has no other name either, so it stays where it was.
    const taken = new Set<string>();
    const lone = new Set([...thingTo.values()].filter(({ rows: its }) => !its.length));
    for (const target of [...new Set(rowTo.values()), ...lone]) {
      if (target.said && taken.has(nameKey(target.said))) target.said = null;
      if (target.said) taken.add(nameKey(target.said));
    }
    const isMany = lone.size > Math.max(NEW_ROWS, rows.size);
    for (const [thing, target] of thingTo) if (lone.has(target) && (isMany || !target.said)) thingTo.delete(thing);
    for (const [row, its] of Map.groupBy(things.values(), (thing) => thing.row)) {
      const parts = new Set([...its.map((thing) => thingTo.get(thing)), row ? rowTo.get(row) : undefined].filter(Boolean));
      if (row && parts.size > PARTS) for (const thing of its) thingTo.delete(thing);
    }
    return { rowTo, thingTo };
  }

  *result(): Slices<Answered> {
    const { rows, things } = this.asked;
    const { rowTo, thingTo } = this.read();
    yield;
    const targets = new Set<Target>([...rowTo.values(), ...thingTo.values()]);
    // A thread that names two rows is in both, with an ID in each.
    const thingsOf = Map.groupBy(things.values(), ({ row }) => row);
    const rowOf = new Map([...rows.values()].map((row) => [row.stream, row]));
    const kept: { stream: SortedWorkstream; at: number }[] = [];
    for (const [at, stream] of this.sorted.workstreams.entries()) {
      yield;
      const row = rowOf.get(stream);
      const its = row ? thingsOf.get(row) ?? [] : [];
      const taking = new Map(its.flatMap((thing) => { const target = thingTo.get(thing); return target ? [[thing.ref, target]] : []; }));
      const whole = row && rowTo.get(row);
      if (!row || (!whole && !taking.size)) {
        kept.push({ stream, at });
        continue;
      }
      // Whoever has the row has what nobody took out of it. Without one the rest stands, or the largest part has it.
      const heir = whole ?? (taking.size < its.length ? { making: new Making(), group: stream.group, said: null, rows: [row], at } : mostOf(taking.values())!);
      targets.add(heir);
      heir.at = Math.min(heir.at, at);
      if (!heir.rows.includes(row)) heir.rows.push(row);
      for (const target of taking.values()) target.at = Math.min(target.at, at + 0.5);
      this.divide(stream, (ref) => (taking.get(ref) ?? heir).making, heir.making);
    }
    for (const thing of thingsOf.get(null) ?? []) thingTo.get(thing)?.making.threads.add(thing.ref);

    const { threads } = this.work;
    const made = [...targets].filter(({ making }) => making.threads.size || making.places.length).map(({ making, group, said, rows: its, at }): Unnamed => {
      const best = [...its].sort((a, b) => Number(b.settled.name ?? false) - Number(a.settled.name ?? false) || b.stream.threads.length - a.stream.threads.length || weigh(b) - weigh(a));
      const names = [...new Set(best.flatMap(({ stream }) => [stream.name, ...stream.others]))];
      const isSettled = best[0]?.settled.name === true;
      // What the plan called so the last time keeps that name, unless it is part of something larger now.
      const still = stillOf(its);
      const isPlans = !isSettled && !still && said !== null;
      return {
        stream: { name: '', namedBy: 'rule', others: names, group, threads: [...making.threads].sort((a, b) => Number(threads.get(b)!.own) - Number(threads.get(a)!.own)), places: making.places },
        at, rows: its.map(({ stream }) => stream), isPlans, turn: isSettled ? 0 : isPlans || still ? 2 : 3,
        names: isPlans ? [respell(said, names), ...names] : still && !isSettled ? [still.stream.name, ...names] : names,
      };
    });
    const standing = kept.map(({ stream, at }): Unnamed => ({ stream: { ...stream }, at, rows: [stream], names: [stream.name, ...stream.others], isPlans: false, turn: rowOf.get(stream)?.settled.name ? 0 : 1 }));
    this.sendBack(made, standing);
    return { sorted: this.list([...made, ...standing]), from: new Map([...made, ...standing].map(({ stream, rows: its }) => [stream, [...its]])) };
  }

  /** Gives each part of a row what belongs to its threads and places. What is left goes to the heir. */
  private divide(stream: SortedWorkstream, to: (ref: string) => Making, heir: Making) {
    const { threads } = this.work;
    const all = stream.threads.flatMap((ref) => threads.get(ref) ?? []);
    const at = new Map<string | null, Set<Making>>();
    for (const thread of all) {
      const isIn = (ref: string | null) => ref !== null && stream.places.some(({ id }) => id === ref);
      const making = thread.own ? to(thread.ref) : thread.leader && stream.threads.includes(thread.leader) ? to(thread.leader) : isIn(thread.place) ? to(thread.place!) : heir;
      making.threads.add(thread.ref);
      at.set(thread.place, (at.get(thread.place) ?? new Set()).add(making));
    }
    for (const share of stream.places) {
      const making = to(share.id);
      making.live(share);
      if (share.main) continue;
      if (!share.part) for (const other of at.get(share.id) ?? []) if (other !== making) other.live({ id: share.id, part: null });
      if (share.part?.by !== 'chosen') continue;
      for (const task of share.tasks ?? []) {
        for (const other of new Set(all.filter((thread) => thread.own && thread.tasks.has(task)).map(({ ref }) => to(ref)))) if (other !== making) other.live({ id: share.id, part: share.part, tasks: [task] });
      }
    }
  }

  /** A new group with one workstream is none. That one goes back where it was. */
  private sendBack(made: readonly Unnamed[], standing: readonly Unnamed[]) {
    const sizes = count([...made, ...standing].map(({ stream }) => stream.group));
    for (const { stream, rows } of made) {
      if (this.oldGroupNames.has(stream.group) || sizes.get(stream.group)! >= GROUP_HOLDS) continue;
      const groups = rows.length ? rows.map(({ group }) => group) : [...this.asked.things.values()].filter(({ ref }) => stream.threads.includes(ref) || stream.places.some(({ id }) => id === ref)).map(({ group }) => group);
      stream.group = mostOf(groups) ?? this.sorted.groups[0].key;
    }
  }

  /** Gives every row a name of its own. */
  private name(all: readonly Unnamed[]) {
    const taken = new Set<string>();
    for (const { stream, names, turn, rows, isPlans } of [...all].sort((a, b) => a.turn - b.turn)) {
      const free = turn === 0 ? names[0] : names.find((name) => !taken.has(nameKey(name)));
      let name = free ?? `${this.groupNames.get(stream.group)} ${inside(names[0])}`.slice(0, WORK_NAME_MAX).trim();
      for (let i = 2; free === undefined && all.some((one) => one.stream.name === name); i++) name = `${names[0].slice(0, WORK_NAME_MAX - 4)} ${i}`;
      taken.add(nameKey(name));
      stream.name = name;
      stream.others = names.filter((one) => nameKey(one) !== nameKey(name));
      stream.namedBy = isPlans && name === names[0] ? 'plan' : rows.find((row) => row.name === name)?.namedBy ?? 'rule';
    }
  }

  private list(all: readonly Unnamed[]): Sorted {
    // A repository that only one of them works in is its own.
    const holders = count(all.flatMap(({ stream }) => stream.places.map(({ id }) => id)));
    for (const { stream, turn } of all) if (turn !== 1) for (const share of stream.places) if (holders.get(share.id) === 1 && this.work.places.get(share.id)?.kind === 'repository') share.main = true;
    this.name(all);
    const workstreams = [...all].sort((a, b) => a.at - b.at).map(({ stream }) => stream);
    const { groups, homes } = this.sorted;

    // Where all of a group went to one other, what lies loose in it goes along.
    const holds = new Set(workstreams.map(({ group }) => group));
    const goesTo = new Map(groups.filter(({ key }) => !holds.has(key) && !this.fixed.has(key)).flatMap(({ key }) => {
      const to = new Set(all.filter(({ rows }) => rows.some(({ group }) => group === key)).map(({ stream }) => stream.group));
      return to.size === 1 ? [[key, [...to][0]]] : [];
    }));
    const at = new Map<string, string[]>();
    for (const { places, group } of workstreams) for (const { id } of places) at.set(id, [...(at.get(id) ?? []), group]);
    const homesNow = new Map([...homes].map(([id, group]) => [id, this.work.places.get(id)?.setting ?? mostOf(at.get(id) ?? []) ?? goesTo.get(group) ?? group]));
    const placed = new Set(workstreams.flatMap(({ threads }) => threads));
    const loose = (key: string) => groups.filter((group) => (goesTo.get(group.key) ?? group.key) === key).flatMap(({ threads }) => threads).filter((ref) => !placed.has(ref));
    const used = new Set([...holds, ...homesNow.values()]);
    const old = groups.map((group) => ({ ...group, name: this.groupNames.get(group.key)!, threads: loose(group.key) }));
    const added = [...used].filter((key) => !this.oldGroupNames.has(key)).map((key) => ({ key, name: this.groupNames.get(key)!, configured: null, threads: loose(key) }));
    return { groups: [...old.filter(({ key, configured, threads }) => configured || used.has(key) || threads.length > 0), ...added], workstreams, homes: homesNow };
  }
}
