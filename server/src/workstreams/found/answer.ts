import { WORK_NAME_MAX } from '@dusk/shared/types';
import { z } from 'zod';
import { mayHold, ownerOf, type Place, type Thread, type Work, type WorkFacts } from './facts.js';
import { foundKey, Groups, type SortedGroup } from './groups.js';
import { joinPlaces, keysOf } from './kept.js';
import { isNamedIn } from './mentions.js';
import { namedInSettings } from './named.js';
import { after, areAlike, inside, isFolder, isPeriod, nameKey, partsOf, plainKey, shown, tidy } from './names.js';
import { Owners, type Things } from './owners.js';
import { areShared, isChanged, isOpen, LATELY, owning, singly, type AskedRow, type AskedThing, type Numbered, type Side } from './question.js';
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
type Read = z.output<typeof answerSchema>;
/** What a plan said, or the last list as if a plan had just said it. Then `letIn` holds the keys of what was let in over two owners at that time. */
export interface PlanAnswer extends Pick<Read, 'groups'> {
  workstreams: (Read['workstreams'][number] & { letIn?: ReadonlySet<string> })[];
}

/** A row does not fall into more parts than this. An answer that says so did not understand it. */
const PARTS = 4;
/** So many rows can be new in a list, or as many as it had. */
const NEW_ROWS = 8;
/** More rows than this in one, and nearly all that there are, is no list. */
const TOGETHER = 4;
const NEARLY_ALL = 0.75;
/** A group that an answer adds holds more than one workstream. */
const GROUP_HOLDS = 2;
/** What is left of an entry over two owners is still that entry when it is so much of it. */
const MOST = 2 / 3;
const NAME_WORDS = 7;

/** Markup, links, keys, brackets and all that stands in no name. */
const NO_NAME = /[<>{}[\]|\\`*_~^=#@]|:\/\/|www\.|\.\w{2,4}(?:\/|$)|[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]|\p{L}+-\d+|\d{5,}/u;
/** `shop-web` and `notes_api`, and not "E-mail" or "Sign-in". */
const SLUG = /^[\p{Ll}\p{N}]+(?:[-_./][\p{Ll}\p{N}]+)+$/u;

type Asked = AskedRow | AskedThing;
const isRow = (one: Asked): one is AskedRow => 'stream' in one;
const groupOf = (one: Asked) => (isRow(one) ? one.stream.group : one.group);
const weigh = (one: Asked) => (isRow(one) ? 2 + one.stream.threads.length + one.stream.places.length : 1);
const sumOf = (all: Iterable<Asked>) => [...all].reduce((sum, one) => sum + weigh(one), 0);
const count = <T>(all: Iterable<T>) => {
  const held = new Map<T, number>();
  for (const one of all) held.set(one, (held.get(one) ?? 0) + 1);
  return held;
};
/** Whether the person changed a row or wrote about it. Two of these are two things to them. */
const isTheirs = ({ settled, context }: AskedRow) => isChanged(settled) || context !== null;
/** The one row that stood like this in the last list, when it is most of what is here and the person wrote nothing new about any. */
const stillOf = (rows: readonly AskedRow[], things: readonly AskedThing[]) => {
  const [first, ...more] = rows.filter(({ still }) => still);
  // What comes out of one of these rows is in the weight of that row.
  const all: Asked[] = [...rows, ...things.filter(({ row }) => !row || !rows.includes(row))];
  return first && !more.length && !rows.some(({ isNews }) => isNews) && weigh(first) * 2 >= sumOf(all) ? first : undefined;
};
/** The one that weighs most when the same ones are added up. */
const heaviest = <T>(all: Iterable<readonly [T, number]>): T | undefined => {
  const sums = new Map<T, number>();
  for (const [one, weight] of all) sums.set(one, (sums.get(one) ?? 0) + weight);
  return [...sums].sort((a, b) => b[1] - a[1])[0]?.[0];
};
const mostOf = <T>(all: Iterable<T>) => heaviest([...all].map((one) => [one, 1] as const));
/** These in parts that hang together, by what links two of them. */
function linked<T>(all: Iterable<T>, isLink: (one: T, other: T) => boolean): T[][] {
  let parts: T[][] = [];
  for (const one of all) {
    const near = parts.filter((part) => part.some((other) => isLink(one, other)));
    parts = [...parts.filter((part) => !near.includes(part)), [...near.flat(), one]];
  }
  return parts;
}

/** What a thread goes along with when its row is divided: one of the person's with itself, and an agent's with the thread it works for, or else with its place. */
export const follows = ({ threads, places }: Pick<SortedWorkstream, 'threads' | 'places'>, { own, ref, leader, place }: Thread): string | null =>
  (own ? ref : leader !== null && threads.includes(leader) ? leader : places.some(({ id }) => id === place) ? place : null);

/** The plan's name in the spelling that the row had, when both have the same words. "PX mobile" is better than "Px mobile". */
function respell(said: string, names: readonly string[]): string {
  const old = names.find((name) => name.toLowerCase() === said.toLowerCase())?.split(' ');
  return old ? said.split(' ').map((word, i) => (/\p{Lu}.*\p{Lu}/u.test(word) ? word : old[i])).join(' ') : said;
}

/** What a row is made of while it is put together. Unlike a row of the rules it can hold several parts of one project, and all of it beside them. */
class Making {
  readonly threads = new Set<string>();
  private readonly held: PlaceShare[] = [];

  get places(): PlaceShare[] {
    return joinPlaces(this.held);
  }

  /** Adds a place or a part of it. A part says more than all of it does: that a title names the row, or that somebody picked these tasks. */
  live(place: PlaceShare) {
    this.held.push(place);
  }
}

/** What one entry of the answer names, and no other one does. */
interface Entry {
  name: string;
  group: string;
  letIn: ReadonlySet<string>;
  rows: AskedRow[];
  things: AskedThing[];
  /** The person's own words made it in an earlier answer, so no title takes it apart. */
  isTold: boolean;
}

/** A row of the new list while it is made: an entry of the answer, or what is left of a row. */
interface Target {
  making: Making;
  group: string;
  /** Where it goes when its group is a new one that nothing else is in. */
  home: string;
  /** What the answer calls it, when that is a name. */
  said: string | null;
  isTold: boolean;
  /** The rows that went into it. */
  rows: AskedRow[];
  /** Where it stands in the list. */
  at: number;
}

/**
 * What ties something to a group, the strongest first. `firm`: it is in a group that is kept apart, or the settings file or
 * the person says so. `title`: a title of the person's names a group of the settings file. `word`: it names another group,
 * also when an answer moved it elsewhere. `owner`: the owner of its repository does. What the settings file says of an
 * owner or a team is no tie, since a company keeps work for its clients there too.
 */
const TIES = ['firm', 'title', 'word', 'owner'] as const;
interface Tie { group: string; by: (typeof TIES)[number] }

export interface Answered {
  sorted: Sorted;
  /** The rows that each row of the new list was made of. */
  from: Map<SortedWorkstream, SortedWorkstream[]>;
  /** The rows of the new list that the answer speaks of. All others stand as they were. */
  said: ReadonlySet<SortedWorkstream>;
  /** The threads and places that the answer made one with things of another owner. They are not. */
  apart: ReadonlySet<string>;
}

/** What an answer does not say of the list that it is about. */
export interface Before {
  /** The groups by the names that they had before. A title can name one by its old name and by its new one. */
  groups?: readonly Pick<SortedGroup, 'key' | 'name'>[];
  /**
   * The groups of the last list by their IDs in the answer, when the answer is that list again. Each step of it was
   * checked when it was made, so none of the limits for one answer holds for all of them together.
   */
  stood?: ReadonlyMap<string, string>;
  /** The entries of that list that the person's own words made. */
  told?: ReadonlySet<PlanAnswer['workstreams'][number]>;
  /** The groups that the person hid. Of the last list each stays the one that it was, also when another has its name now. */
  hidden?: ReadonlySet<string>;
  /** The groups that the person named. A name with another number means none of these: they can have an "Acme 2" beside "Acme". */
  given?: ReadonlySet<string>;
  /** The row that one was before the person's words went over it. What an answer puts to it has to go with that, since they can take their word back. */
  was?: (row: SortedWorkstream) => SortedWorkstream | null | undefined;
}

/** A row that has everything but its name. */
interface Unnamed {
  stream: SortedWorkstream;
  at: number;
  rows: readonly SortedWorkstream[];
  /** Where a row that the answer made goes when it is alone in a new group. Null for one that stands as it was. */
  home: string | null;
  /** Who chooses a name first: the person, then what stands, then the plan. */
  turn: 0 | 1 | 2 | 3;
  /** What it can be called, the best first. */
  names: readonly string[];
  isPlans: boolean;
  /** The answer speaks of it. */
  isSaid: boolean;
}

export class Answering {
  private readonly groups: Groups;
  /** The groups that each one in `groups` stands for, by the names they had. Names that are alike are one there. */
  private readonly named = new Map<string, { key: string; name: string }[]>();
  private readonly stood: ReadonlyMap<string, string> | undefined;
  private readonly told: Before['told'];
  private readonly hidden: ReadonlySet<string>;
  private readonly given: ReadonlySet<string>;
  private readonly rowOf: ReadonlyMap<SortedWorkstream, AskedRow>;
  private readonly isOwn: ReturnType<typeof owning>;
  /** What can be taken out of each row, and with null out of none. */
  private readonly thingsOf: ReadonlyMap<AskedRow | null, readonly AskedThing[]>;
  /** What the open work of each row goes along with when the row is divided: a thread or a place, and null for what stays. */
  private readonly openWith: ReadonlyMap<AskedRow, ReadonlySet<string | null>>;
  /** The key of each group that the answer can name, by its ID there. */
  private readonly groupIds: Map<string, string>;
  /** All groups, those that the answer adds and those that the person hid too. */
  private readonly groupNames: Map<string, string>;
  private readonly oldGroupNames: ReadonlyMap<string, string>;
  private readonly fixed: ReadonlySet<string>;
  private readonly repositories: ReadonlySet<string>;
  private readonly answered: readonly Entry[];
  private readonly ties: ReadonlyMap<Asked, Tie | null>;
  /** The groups that somebody's word ties something to. Each can be another client. */
  private readonly clients: ReadonlySet<string>;
  private readonly owners: Owners;
  private readonly was: NonNullable<Before['was']>;
  private readonly apart = new Set<string>();

  constructor(
    private readonly facts: WorkFacts, private readonly work: Work, private readonly sorted: Sorted, private readonly asked: Numbered, private readonly answer: PlanAnswer, { groups = [], stood, told, hidden = new Set(), given = new Set(), was = (row) => row }: Before = {},
  ) {
    this.owners = new Owners(facts, work);
    this.was = was;
    [this.stood, this.told] = [stood, told];
    this.hidden = hidden;
    this.given = given;
    this.rowOf = new Map([...asked.rows.values()].map((row) => [row.stream, row]));
    this.isOwn = owning(sorted.workstreams);
    this.thingsOf = Map.groupBy(asked.things.values(), ({ row }) => row);
    this.openWith = this.findOpen();
    this.oldGroupNames = new Map(sorted.groups.map(({ key, name }) => [key, name]));
    this.fixed = new Set(sorted.groups.filter(({ configured }) => configured).map(({ key }) => key));
    this.groups = new Groups(facts);
    for (const { key, name } of [...sorted.groups, ...groups]) {
      const its = this.fixed.has(key) ? null : this.groups.add(name);
      if (its && !this.fixed.has(its)) this.named.set(its, [...(this.named.get(its) ?? []), { key, name: nameKey(name) }]);
    }
    this.repositories = new Set([...work.places.values()].filter(({ kind }) => kind === 'repository').flatMap(({ name }) => [name, name.split('/').at(-1)!]).map((name) => name.toLowerCase()).filter((name) => SLUG.test(name)));
    this.groupIds = new Map(asked.groups);
    this.groupNames = new Map(this.oldGroupNames);
    this.readGroups();
    this.answered = this.entries();
    // What a row of the last list had lost by then says no more where the rest of it belongs.
    const lost = stood ? this.answered.flatMap(({ rows, things }) => things.filter(({ row }) => row && !rows.includes(row))) : [];
    this.ties = new Map([...asked.rows.values(), ...asked.things.values()].map((one) => [one, this.readTie(one, new Set(lost.flatMap(({ row, ref }) => (row === one ? ref : []))))]));
    this.clients = new Set([...this.ties.values()].flatMap((tie) => (tie && tie.by !== 'owner' ? tie.group : [])));
  }

  private readGroups() {
    const known = new Set(this.groupIds.values());
    for (const { id, name: said } of this.answer.groups) {
      const name = this.readName(said, null);
      if (!name || !id) continue;
      // One that the person hid is not asked about, and nothing goes into it, also when nothing is in it now. So the plan
      // cannot know of it, and may use its name.
      if (!this.stood && this.hidden.has(foundKey(name))) continue;
      const key = this.groupIds.get(id);
      const same = this.groupCalled(name);
      if (key) {
        // Another group has that name. What is in this one can say so by its ID.
        if (!this.fixed.has(key) && !same) this.groupNames.set(key, name);
        continue;
      }
      const stands = this.stood?.get(id);
      const made = (stands && this.hidden.has(stands) ? stands : same ?? stands) ?? foundKey(name);
      if (this.groupNames.has(made) && !known.has(made)) continue;
      known.add(made);
      this.groupIds.set(id, made);
      if (!this.groupNames.has(made)) this.groupNames.set(made, name);
    }
  }

  private groupCalled(name: string): string | undefined {
    const all = [...this.groupNames];
    return (all.find(([, one]) => plainKey(one) === plainKey(name)) ?? all.find(([key, one]) => (this.given.has(key) ? areAlike(one, name) : nameKey(one) === nameKey(name))))?.[0];
  }

  /** The group that an entry names, by its ID or by its name. */
  private groupNamed(text: string): string | undefined {
    const key = this.groupIds.get(text.trim()) ?? this.groupCalled(text);
    return key && [...this.groupIds.values()].includes(key) ? key : undefined;
  }

  /** A name as it may stand in the list, or null. One of the last list stood there. */
  private readName(said: string, group: string | null): string | null {
    if (this.stood) return said || null;
    if (said.length > 4 * WORK_NAME_MAX || NO_NAME.test(said)) return null;
    let name = tidy(said);
    if (SLUG.test(name) || this.repositories.has(name.toLowerCase())) return null;
    const over = this.groupNames.get(group ?? '') ?? '';
    const [words, its] = [name.split(' '), over.split(' ').length];
    if (over && !isFolder(over) && nameKey(words.slice(0, its).join(' ')) === nameKey(over)) name = tidy(after(words, its).join(' '));
    if (!/\p{L}/u.test(name) || name.length > WORK_NAME_MAX || name.split(' ').length > NAME_WORDS || isPeriod(name) || nameKey(name) === nameKey(over)) return null;
    // Nothing gets the name of what the person took out of this group.
    return this.asked.dismissed.some((one) => one.group === group && nameKey(one.name) === nameKey(name)) ? null : shown(name);
  }

  /** The group that a text names, by any name that it had. Several when their names are alike. */
  private groupSaid(text: string | null): string[] {
    const its = this.groups.named(text ?? '')?.key;
    const all = this.named.get(its ?? '') ?? [];
    const same = all.filter(({ name }) => name === nameKey(text!));
    return all.length ? (same.length ? same : all).map(({ key }) => key) : its ? [its] : [];
  }

  /** Whether the settings file names this very repository or project, or the person picked its group. */
  private isNamedThere({ id, name, scope, picked, setting }: Place): boolean {
    if (picked || !setting) return picked !== null;
    return namedInSettings(this.facts.workspaces, scope ? { scope, entity: { id: id.split(':').slice(2).join(':'), name } } : { repository: name }) !== undefined;
  }

  /**
   * What keeps a row in the group where it was found, so that only the person's move can have it where it is: a border or a
   * title. A plan makes nothing one with that, since without the move the two are of two clients. Null when nothing does.
   */
  private boundBy(row: AskedRow): Tie['by'] | null {
    const { settled, stream: { group, foundIn = [] } } = row;
    if (!settled.group || !foundIn.length) return null;
    if (this.work.apart.has(group)) return 'firm';
    const by = new Set<Tie['by']>(foundIn.flatMap((found) => { const tie = this.readTie(row, new Set(), found); return tie && tie.by !== 'owner' && tie.group !== group ? tie.by : []; }));
    return TIES.find((one) => by.has(one)) ?? null;
  }

  /** `found` is said of a group that something is in without the person's word. */
  private readTie(one: Asked, lost: ReadonlySet<string>, found?: string): Tie | null {
    const { threads, places, apart } = this.work;
    const group = found ?? groupOf(one);
    const row = isRow(one) ? one : one.row;
    const own = (isRow(one) ? one.stream.threads : one.kind === 'thread' ? [one.ref] : []).flatMap((ref) => (lost.has(ref) ? [] : threads.get(ref) ?? [])).filter((thread) => thread.own);
    // A part of a project can be about something else than the project.
    const at = (isRow(one) ? one.stream.places.flatMap(({ id, part }) => (part || lost.has(id) ? [] : id)) : [one.kind === 'place' ? one.ref : own[0]?.place ?? '']).flatMap((id) => places.get(id) ?? []);
    const named = at.filter((place) => this.isNamedThere(place));
    if (!isRow(one) && one.kind === 'place' && named.length) return { group: named[0].setting!, by: 'firm' };
    if (apart.has(group) || (found === undefined && row?.settled.group) || (isRow(one) && named.some(({ setting }) => setting === group))) return { group, by: 'firm' };
    const said = own.flatMap((thread) => [partsOf(thread.title).area, thread.group]).flatMap((text) => this.groupSaid(text));
    if (said.includes(group)) return { group, by: this.fixed.has(group) ? 'title' : 'word' };
    const client = mostOf(said.filter((key) => !this.fixed.has(key)));
    if (client !== undefined) return { group: client, by: 'word' };
    // "Contoso online shop" names it without a colon, and "Contoso HQ" is about all of it.
    if (own.some(({ title }) => this.groupSaid(partsOf(title).name).includes(group))) return { group, by: 'word' };
    // Whose repository it is did not hold the plan either, once it had moved it.
    return !this.stood && at.some((place) => place.kind === 'repository' && this.groupSaid(ownerOf(place, this.facts.me)).includes(group)) ? { group, by: 'owner' } : null;
  }

  private findOpen() {
    const { tasks, pulls, threads, places } = this.work;
    const placed = new Set(this.sorted.workstreams.flatMap((stream) => stream.threads));
    const openAt = new Set([...tasks.values()].flatMap(({ open, place }) => (open ? place : [])));
    for (const pull of pulls.values()) {
      // What it is about says whose it is, then who opened it, and only then its repository.
      const about = [...pull.tasks].flatMap((id) => tasks.get(id)?.place ?? []);
      if (about.length || ![...pull.threads].some((ref) => placed.has(ref))) for (const id of about.length ? about : [pull.place]) openAt.add(id);
    }
    const isOpenNow = (thread: Thread) => thread.pulls.size > 0 || (thread.own ? isOpen(thread) : thread.running || thread.movedAt > this.facts.now - LATELY);
    return new Map([...this.asked.rows.values()].map((row) => {
      const its = row.stream.threads.flatMap((ref) => threads.get(ref) ?? []).filter(isOpenNow).map((thread) => follows(row.stream, thread));
      const at = row.stream.places.filter((share) => openAt.has(share.id) && (this.isOwn(share) || places.get(share.id)?.kind !== 'repository')).map(({ id }) => id);
      return [row, new Set([...its, ...at])];
    }));
  }

  /** Whether anything is open in a row without what was taken out of it. */
  private isLeft(row: AskedRow, taken: { has: (ref: string) => boolean }): boolean {
    return row.stream.places.some(({ id, part }) => part !== null && !taken.has(id)) || [...this.openWith.get(row)!].some((ref) => !taken.has(ref ?? ''));
  }

  /** What people can call a row, a thread or a place. */
  private callsOf(one: Asked): string[] {
    const titleOf = (ref: string) => { const thread = this.work.threads.get(ref); return isOpen(thread) ? [partsOf(thread.title).name] : []; };
    const nameOf = (id: string) => { const place = this.work.places.get(id); return place ? [place.kind === 'repository' ? place.name.split('/').at(-1)! : place.name] : []; };
    if (!isRow(one)) return one.kind === 'thread' ? titleOf(one.ref) : nameOf(one.ref);
    const { name, others, threads, places } = one.stream;
    return [name, ...others, ...threads.flatMap(titleOf), ...places.filter(this.isOwn).flatMap(({ id, part }) => (part ? part.text ?? [] : nameOf(id)))];
  }

  /**
   * Whether the person's own words name something together with the group or a row that it goes to. Then no title and no
   * owner says any more where it belongs.
   */
  private isTold(one: Asked, rows: readonly AskedRow[], group: string | undefined): boolean {
    const [its, others] = [isRow(one) ? one : one.row, rows.filter((row) => row !== one)];
    const over = this.groupNames.get(group ?? '');
    if (its?.context && [...(over ? [over, partsOf(over).name] : []), ...others.flatMap((row) => this.callsOf(row))].some((name) => isNamedIn(its.context!, name))) return true;
    const texts = [this.asked.words.get(group ?? ''), ...others.map(({ context }) => context)].filter((text) => typeof text === 'string');
    return texts.length > 0 && this.callsOf(one).some((name) => texts.some((text) => isNamedIn(text, name)));
  }

  /** Whether something is a piece of work by itself. A place in which nothing is open is none. */
  private isWork({ ref, row }: AskedThing): boolean {
    return !row || this.openWith.get(row)!.has(ref);
  }

  /**
   * The entries with what each of them alone names. A thing or a row that two of them name is in neither. An entry that
   * takes all the work of a row has the row itself, so that what the row is called and where it stands counts.
   */
  private entries(): Entry[] {
    const { rows, things } = this.asked;
    const read = this.answer.workstreams.map((said) => ({ name: said.name, group: said.group, letIn: said.letIn ?? new Set<string>(), isTold: this.told?.has(said) ?? false, ids: [...new Set(said.has.map((id) => id.trim()))] }));
    const often = count(read.flatMap(({ ids }) => ids));
    const entries = read.map(({ ids, ...entry }): Entry => {
      const its = ids.filter((id) => often.get(id) === 1);
      return { ...entry, rows: its.flatMap((id) => rows.get(id) ?? []), things: its.flatMap((id) => things.get(id) ?? []) };
    });
    const [holds, takes] = [new Map(entries.flatMap((entry) => entry.rows.map((row) => [row, entry]))), new Map(entries.flatMap((entry) => entry.things.map((thing) => [thing, entry])))];
    for (const [row, its] of this.thingsOf) {
      const work = its.filter((thing) => this.isWork(thing));
      const [taker, ...more] = new Set((work.length ? work : its).map((thing) => takes.get(thing)));
      if (!row || !taker || more.length) continue;
      const holder = holds.get(row);
      if (holder && holder !== taker && this.isLeft(row, new Set(its.map(({ ref }) => ref)))) continue;
      taker.things = taker.things.filter((thing) => thing.row !== row);
      if (holder === taker) continue;
      if (holder) holder.rows = holder.rows.filter((one) => one !== row);
      taker.rows.push(row);
    }
    return entries.filter((entry) => entry.rows.length || entry.things.length);
  }

  /**
   * Whether something can go into another group. Nothing goes into one that is kept apart, and what a title calls one
   * client's is not another's. Where the last list had it, a title that names that group only since then takes nothing out.
   */
  private isOpenTo(by: Tie['by'] | undefined, group: string): boolean {
    return !this.work.apart.has(group) && by !== 'firm' && by !== 'title' && !(by === 'word' && !this.stood && this.clients.has(group));
  }

  /** What a row is made of, or what goes along with a thread or a place when it leaves its row. */
  private partsOf(one: Asked): Things {
    if (isRow(one)) {
      const { threads, places } = this.was(one.stream) ?? one.stream;
      return { threads, places: places.filter(this.isOwn) };
    }
    const { kind, ref, row } = one;
    const its = row ? row.stream.threads.filter((key) => { const thread = this.work.threads.get(key); return thread && follows(row.stream, thread) === ref; }) : [];
    return { threads: kind === 'thread' ? [...new Set([ref, ...its])] : its, places: kind === 'place' ? [{ id: ref, part: null }] : [] };
  }

  /** The same, by its owners. A row that has things of two owners is several, and what nobody can be named for says nothing then. */
  private sidesOf(one: Asked): Side[] {
    const all = this.partsOf(one);
    // A thread can work for a place and stay where it is when that leaves.
    const by = isRow(one) || !one.row ? all.threads : one.row.stream.threads;
    const known = singly(this.work, { threads: [...all.threads], places: [...all.places] as PlaceShare[] }).filter((single) => this.owners.of(single).size > 0);
    const sides = linked(known, (a, b) => this.owners.areOne(a, b));
    const agents = [...all.threads].filter((ref) => !isOpen(this.work.threads.get(ref)));
    return sides.length < 2 ? [{ ...all, by }] : sides.map((side) => ({ threads: [...side.flatMap(({ threads }) => [...threads]), ...agents], places: side.flatMap(({ places }) => [...places]), by }));
  }

  /**
   * What of these can be one piece of work: what is of one owner with `first`, or else what there is most of, with all that
   * is not known to be somebody else's. Something works for each two of it that are of two owners, so one tie does not open
   * it for the other work of both. What was `letIn` or named by the person's own words stays, also when no pull request ties it.
   */
  private ofOneOwner(all: readonly Asked[], first: Asked | undefined, letIn: ReadonlySet<string>, group: string | undefined): { kept: ReadonlySet<Asked>; byWords: ReadonlySet<Asked> } {
    if (all.length < 2) return { kept: new Set(all), byWords: new Set() };
    const its = new Map(all.map((one) => [one, this.sidesOf(one).map((side) => ({ side, groups: new Set([...this.owners.of(side)].flatMap((name) => this.groupSaid(name))) }))]));
    // A plan or the person can call a group otherwise than the account in it is called.
    const any = (one: Asked, other: Asked, is: (a: Side, b: Side, isOneGroup: boolean) => boolean) => (
      its.get(one)!.some((a) => its.get(other)!.some((b) => is(a.side, b.side, [...a.groups].some((key) => b.groups.has(key))))));
    const areTwo = (one: Asked, other: Asked) => any(one, other, (a, b, isOneGroup) => !isOneGroup && this.owners.areOthers(a, b) && !areShared(this.owners, this.work, a, b));
    const isFirmBorder = (one: Asked) => (
      this.work.apart.has(groupOf(one))
      || (isRow(one) ? (one.settled.group ? this.boundBy(one) === 'firm' : this.ties.get(one)?.by === 'firm') : this.ties.get(one)?.by === 'firm')
    );
    const isToldWith = (one: Asked, other: Asked) => {
      if ((group !== undefined && this.work.apart.has(group)) || isFirmBorder(one) || isFirmBorder(other)) return false;
      const otherRows = isRow(other) ? [other] : other.row ? [other.row] : [];
      if (this.isTold(one, otherRows, group)) return true;
      const ownContext = (isRow(one) ? one : one.row)?.context;
      return Boolean(ownContext && this.callsOf(other).some((name) => isNamedIn(ownContext, name)));
    };
    const isFirst = (one: Asked) => Number(one === first);
    const sides = linked(all, (one, other) => any(one, other, (a, b, isOneGroup) => isOneGroup || this.owners.areOne(a, b)))
      .sort((a, b) => Math.max(...b.map(isFirst)) - Math.max(...a.map(isFirst)) || sumOf(b) - sumOf(a));
    const kept = new Set(all.filter((one) => (isRow(one) ? keysOf(one.stream) : [one.ref]).some((key) => letIn.has(key))));
    const byWords = new Set<Asked>();
    for (const one of sides.flatMap((side) => side.sort((a, b) => isFirst(b) - isFirst(a) || weigh(b) - weigh(a)))) {
      const others = [...kept].filter((other) => other !== one && areTwo(one, other));
      if (others.some((other) => !isToldWith(one, other))) continue;
      if (others.length) byWords.add(one);
      kept.add(one);
    }
    return { kept, byWords };
  }

  /** Decides the group of an entry and drops what cannot be in it. `isOne` is not said when it put two together that are the person's, or two owners' things. */
  private settle({ group: named, rows, things: all, letIn, isTold }: Entry): (Pick<Target, 'group' | 'home' | 'isTold'> & { members: Asked[]; isOne: boolean }) | null {
    // What stood stays in its group, until the person writes something else about that one or the one that it would go to.
    const said = this.groupNamed(named);
    const stoodBefore = stillOf(rows, all)?.stream.group;
    const toldGroup = stoodBefore === undefined || [stoodBefore, said].some((key) => key !== undefined && this.asked.news.has(key)) ? said : stoodBefore;
    const [first] = rows.filter(isTheirs).sort((a, b) => weigh(b) - weigh(a));
    const near = rows.filter((row) => row === first || !isTheirs(row));
    // They can write that it belongs together with what is where it is now. That goes before a title, and before no border.
    const bound = first ? this.boundBy(first) : null;
    const isFreed = bound !== null && bound !== 'firm' && (isTold || this.isTold(first, near, toldGroup));
    const isBound = bound !== null && !isFreed;
    const can: Asked[] = [
      ...(isBound ? [first] : near),
      // Nor does it get a thread or a place from there, which would go along with it when they take their word back.
      ...(isBound ? all.filter(({ row, group }) => row === first || first.stream.foundIn?.includes(group)) : all),
    ];
    const { kept, byWords } = this.ofOneOwner(can, first, letIn, toldGroup);
    const isMost = sumOf(kept) >= MOST * sumOf(can);
    for (const one of can) if (!isMost || !kept.has(one)) for (const key of isRow(one) ? keysOf(one.stream) : [one.ref]) this.apart.add(key);
    const left = can.filter((one) => kept.has(one));
    const [its, things] = [left.filter(isRow), left.filter((one): one is AskedThing => !isRow(one))];
    const isOne = isMost && can.length === rows.length + all.length;
    const stood = stillOf(its, things)?.stream.group;
    const saidGroup = isMost ? said : undefined;
    const wanted = stood === undefined || [stood, saidGroup].some((key) => key !== undefined && this.asked.news.has(key)) ? saidGroup : stood;
    const free = new Set(left.filter((one) => { const tie = this.ties.get(one); return tie && tie.by !== 'firm' && (isTold || this.isTold(one, its, wanted)); }));
    const tieOf = (one: Asked) => (free.has(one) ? null : this.ties.get(one));
    const tiesOf = (some: readonly Asked[]) => some.flatMap((one) => { const tie = tieOf(one); return tie ? [{ ...tie, weight: weigh(one) }] : []; });
    const mostly = (some: readonly Asked[]) => heaviest(some.map((one) => [groupOf(one), weigh(one)]));
    // Whose it is, whole rows say before what is taken out of another.
    const leading: readonly Asked[] = its.length ? its : things;
    const tied = tiesOf(leading);
    const by = TIES.find((how) => tied.some((tie) => tie.by === how));
    const strong = tied.filter((tie) => tie.by === by);
    const theirs = strong.some(({ group }) => group === wanted) ? wanted : heaviest(strong.map((tie) => [tie.group, tie.weight]));
    const isFree = wanted !== undefined && (wanted === theirs || this.isOpenTo(by, wanted));
    const to = isFree ? wanted : theirs ?? mostly(leading);
    if (to === undefined) return null;
    const fits = (tie: Tie) => tie.group === to || this.isOpenTo(tie.by, to);
    // Two clients share no row.
    const client = theirs ?? heaviest(tiesOf(things).filter(fits).map((tie) => [tie.group, tie.weight]));
    const members = left.filter((one) => { const tie = tieOf(one); return tie ? tie.group === client && fits(tie) : !this.work.apart.has(to); });
    const lead = members.filter((one) => leading.includes(one));
    const home = mostly(lead.some(tieOf) ? lead.filter(tieOf) : lead);
    // A title can speak of a client whose group it is not in any more. Then it stays where it is, unless the answer brings it back.
    const isByWords = members.some((one) => free.has(one) || byWords.has(one) || (isFreed && one !== first));
    return home === undefined ? null : { group: isFree || by === 'firm' || by === 'title' ? to : home, home, members, isOne, isTold: isByWords };
  }

  /** Which entry has each row and each thing. */
  private read() {
    const { rows } = this.asked;
    const [rowTo, thingTo] = [new Map<AskedRow, Target>(), new Map<AskedThing, Target>()];
    for (const entry of this.answered) {
      const settled = this.settle(entry);
      if (!settled) continue;
      const { group, home, members, isOne, isTold } = settled;
      const its = members.filter(isRow);
      if (!this.stood && its.length > Math.max(TOGETHER, rows.size * NEARLY_ALL)) continue;
      const target: Target = { making: new Making(), group, home, said: isOne ? this.readName(entry.name, group) : null, isTold, rows: its, at: Infinity };
      for (const one of members) if (isRow(one)) rowTo.set(one, target); else thingTo.set(one, target);
    }
    for (const [row, its] of this.thingsOf) {
      const parts = new Set([...its.map((thing) => thingTo.get(thing)), row ? rowTo.get(row) : undefined].filter(Boolean));
      if (row && !this.stood && parts.size > PARTS) for (const thing of its) thingTo.delete(thing);
    }
    // A name counts once, and first for the row that has it. What has no row of its own has no other name either, so it stays where it was.
    const lone = new Set([...thingTo.values()].filter(({ rows: its }) => !its.length));
    // Several rows that become one can have the name that one of them had, also when that one stood in the last list.
    const isRenamed = (row: AskedRow | undefined) => {
      const said = row && rowTo.get(row)?.said;
      return said && ((!row.settled.name && !row.still) || nameKey(said) === nameKey(row.stream.name));
    };
    const standing = () => new Set(this.stood ? [] : this.sorted.workstreams.filter((stream) => !isRenamed(this.rowOf.get(stream))).map(({ name }) => nameKey(name)));
    const isEachFree = (targets: ReadonlySet<Target>, names: Set<string>) => {
      const all = [...targets].filter(({ said }) => said !== null);
      for (const target of all) if (names.has(nameKey(target.said!))) target.said = null; else names.add(nameKey(target.said!));
      return all.every(({ said }) => said !== null);
    };
    let names = standing();
    while (!isEachFree(new Set(rowTo.values()), names)) names = standing();
    isEachFree(lone, names);
    const work = new Set([...thingTo].filter(([thing]) => this.isWork(thing)).map(([, target]) => target));
    const drop = (isNone: (target: Target) => boolean) => { for (const [thing, target] of thingTo) if (isNone(target) || (!target.rows.length && !(target.said && work.has(target)))) thingTo.delete(thing); };
    drop((target) => !this.stood && lone.has(target) && lone.size > Math.max(NEW_ROWS, rows.size));
    // A row goes along with its work when others took all of that.
    for (const [row, target] of rowTo) {
      const taken = new Set((this.thingsOf.get(row) ?? []).filter((thing) => (thingTo.get(thing) ?? target) !== target).map(({ ref }) => ref));
      if (!taken.size || this.isLeft(row, taken)) continue;
      rowTo.delete(row);
      target.rows = target.rows.filter((one) => one !== row);
    }
    drop(() => false);
    return { rowTo, thingTo };
  }

  *result(): Slices<Answered> {
    const { rowTo, thingTo } = this.read();
    yield;
    const entries = new Set<Target>([...rowTo.values(), ...thingTo.values()]);
    const targets = new Set(entries);
    const kept: { stream: SortedWorkstream; at: number }[] = [];
    for (const [at, stream] of this.sorted.workstreams.entries()) {
      yield;
      const row = this.rowOf.get(stream);
      // A thread that names two rows is in both, with an ID in each.
      const its = row ? this.thingsOf.get(row) ?? [] : [];
      const taking = new Map(its.flatMap((thing) => { const target = thingTo.get(thing); return target ? [[thing.ref, target]] : []; }));
      const whole = row && rowTo.get(row);
      if (!row || (!whole && !taking.size)) {
        kept.push({ stream, at });
        continue;
      }
      // Whoever has the row has what nobody took out of it. Without one the rest stands while something in it is open, or the largest part has it.
      const isRest = !whole && taking.size < its.length && this.isLeft(row, taking);
      const heir: Target = whole ?? (isRest ? { making: new Making(), group: stream.group, home: stream.group, said: null, isTold: false, rows: [row], at } : mostOf(taking.values())!);
      targets.add(heir);
      heir.at = Math.min(heir.at, at);
      if (!heir.rows.includes(row)) heir.rows.push(row);
      for (const target of taking.values()) target.at = Math.min(target.at, at + 0.5);
      this.divide(stream, taking, heir.making);
    }
    yield;
    this.bring(thingTo);
    const thingsIn = Map.groupBy(thingTo.keys(), (thing) => thingTo.get(thing)!);

    const { threads } = this.work;
    const made = [...targets].filter(({ making }) => making.threads.size || making.places.length).map((target): Unnamed => {
      const { making, group, home, said, rows: its, at } = target;
      const best = [...its].sort((a, b) => Number(b.settled.name ?? false) - Number(a.settled.name ?? false) || b.stream.threads.length - a.stream.threads.length || weigh(b) - weigh(a));
      const names = [...new Set(best.flatMap(({ stream }) => [stream.name, ...stream.others]))];
      const isSettled = best[0]?.settled.name === true;
      // What the plan called so the last time keeps that name, unless it is part of something larger now.
      const still = stillOf(its, thingsIn.get(target) ?? []);
      const isPlans = !isSettled && !still && said !== null;
      const foundIn = [...new Set(its.flatMap(({ stream }) => stream.foundIn ?? []))];
      const isTold = target.isTold || its.some(({ stream }) => stream.isTold && stream.group === group);
      return {
        stream: { name: '', namedBy: 'rule', others: names, group, ...(foundIn.length ? { foundIn } : {}), ...(isTold ? { isTold } : {}), threads: [...making.threads].sort((a, b) => Number(threads.get(b)!.own) - Number(threads.get(a)!.own)), places: making.places },
        at, home, rows: its.map(({ stream }) => stream), isPlans, turn: isSettled ? 0 : still || (this.stood ? isPlans : !isPlans && its.length === 1) ? 1 : isPlans ? 2 : 3,
        names: isPlans ? [respell(said, names), ...names] : still && !isSettled ? [still.stream.name, ...names] : names, isSaid: entries.has(target),
      };
    });
    const standing = kept.map(({ stream, at }): Unnamed => ({ stream: { ...stream }, at, home: null, rows: [stream], names: [stream.name, ...stream.others], isPlans: false, isSaid: false, turn: this.rowOf.get(stream)?.settled.name ? 0 : 1 }));
    this.sendBack(made, standing);
    const all = [...made, ...standing];
    return { sorted: this.list(all), from: new Map(all.map(({ stream, rows: its }) => [stream, [...its]])), said: new Set(all.filter(({ isSaid }) => isSaid).map(({ stream }) => stream)), apart: this.apart };
  }

  /**
   * Adds the threads that were in no row, each with the place it is in and the agents that work for it. A place that the
   * settings file names for another group stays there.
   */
  private bring(thingTo: ReadonlyMap<AskedThing, Target>) {
    const loose = (this.thingsOf.get(null) ?? []).flatMap((thing) => { const target = thingTo.get(thing); return target ? [{ ref: thing.ref, target }] : []; });
    if (!loose.length) return;
    const placed = new Set(this.sorted.workstreams.flatMap(({ threads }) => threads));
    const agents = Map.groupBy([...this.work.threads.values()].filter(({ ref, own, leader }) => !own && leader !== null && !placed.has(ref)), ({ leader }) => leader);
    for (const { ref, target: { making, group } } of loose) {
      const place = this.work.places.get(this.work.threads.get(ref)!.place ?? '');
      making.threads.add(ref);
      if (place && mayHold(this.work, group, place.id) && (place.setting === group || !this.isNamedThere(place))) making.live({ id: place.id, part: null });
      for (const agent of agents.get(ref) ?? []) if (mayHold(this.work, group, agent.place)) making.threads.add(agent.ref);
    }
  }

  /** Gives each part of a row what belongs to its threads and places. What is left goes to the heir. */
  private divide(stream: SortedWorkstream, taking: ReadonlyMap<string, Target>, heir: Making) {
    const { threads } = this.work;
    const to = (ref: string | null) => taking.get(ref ?? '')?.making ?? heir;
    const all = stream.threads.flatMap((ref) => threads.get(ref) ?? []);
    const at = new Map<string | null, Set<Making>>();
    for (const thread of all) {
      const making = to(follows(stream, thread));
      making.threads.add(thread.ref);
      at.set(thread.place, (at.get(thread.place) ?? new Set()).add(making));
    }
    for (const share of stream.places) {
      const making = to(share.id);
      const here = share.part ? null : at.get(share.id);
      // The answer says whose it is, whoever else works in it. Where others live too, only who has a thread there does.
      if (taking.has(share.id)) making.live({ ...share, main: true });
      else if (!here || here.has(making) || this.isOwn(share)) making.live(share);
      for (const other of here ?? []) if (other !== making) other.live({ id: share.id, part: null });
      if (share.part?.by !== 'chosen') continue;
      for (const task of share.tasks ?? []) {
        for (const other of new Set(all.filter((thread) => thread.own && thread.tasks.has(task)).map(({ ref }) => to(ref)))) if (other !== making) other.live({ id: share.id, part: share.part, tasks: [task] });
      }
    }
  }

  /** A new group with one workstream is none, so that one goes back where it was. A group of the last list is not new. */
  private sendBack(made: readonly Unnamed[], standing: readonly Unnamed[]) {
    if (this.stood) return;
    const sizes = count([...made, ...standing].map(({ stream }) => stream.group));
    for (const { stream, home } of made) if (home !== null && !this.oldGroupNames.has(stream.group) && sizes.get(stream.group)! < GROUP_HOLDS) stream.group = home;
  }

  /** Gives every row a name of its own. */
  private name(all: readonly Unnamed[]) {
    const taken = new Set<string>();
    for (const { stream, names, turn, rows, isPlans } of [...all].sort((a, b) => a.turn - b.turn)) {
      const free = turn === 0 ? names[0] : names.find((name) => !taken.has(nameKey(name)));
      let name = free ?? `${this.groupNames.get(stream.group)} ${inside(names[0])}`.slice(0, WORK_NAME_MAX).trim();
      for (let i = 2; free === undefined && all.some((one) => one.stream.name.toLowerCase() === name.toLowerCase()); i++) name = `${names[0].slice(0, WORK_NAME_MAX - 4)} ${i}`;
      taken.add(nameKey(name));
      stream.name = name;
      stream.others = names.filter((one) => nameKey(one) !== nameKey(name));
      stream.namedBy = isPlans && name === names[0] ? 'plan' : rows.find((row) => row.name === name)?.namedBy ?? 'rule';
    }
  }

  private list(all: readonly Unnamed[]): Sorted {
    // A repository that only one of them works in is its own.
    const holders = count(all.flatMap(({ stream }) => stream.places.map(({ id }) => id)));
    for (const { stream, home } of all) if (home !== null) for (const share of stream.places) if (holders.get(share.id) === 1 && this.work.places.get(share.id)?.kind === 'repository') share.main = true;
    this.name(all);
    const workstreams = [...all].sort((a, b) => a.at - b.at).map(({ stream }) => stream);
    const { groups, homes } = this.sorted;

    // Where all of a group went to one other, what lies loose in it goes along, but not from one client to another.
    const holds = new Set(workstreams.map(({ group }) => group));
    const goesTo = new Map(groups.filter(({ key }) => !holds.has(key) && !this.fixed.has(key)).flatMap(({ key }) => {
      const to = new Set(all.filter(({ rows }) => rows.some(({ group }) => group === key)).map(({ stream }) => stream.group));
      return to.size === 1 && !(this.clients.has(key) && this.clients.has([...to][0])) ? [[key, [...to][0]]] : [];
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
