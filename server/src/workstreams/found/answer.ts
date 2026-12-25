import { WORK_NAME_MAX } from '@dusk/shared/types';
import { z } from 'zod';
import { mayHold, ownerOf, type Place, type Thread, type Work, type WorkFacts } from './facts.js';
import { foundKey, Groups, withoutGroup, type SortedGroup } from './groups.js';
import { joinPlaces, keysOf } from './kept.js';
import { namedInSettings } from './named.js';
import { alikeKey, areAlike, isPeriod, nameKey, partsOf, plainKey, shown, tidy, unnumbered } from './names.js';
import { Owners, type Things } from './owners.js';
import { areShared, isChanged, isOpen, LATELY, owning, reachOf, singly, type AskedRow, type AskedThing, type Numbered, type Side } from './question.js';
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
/** So often an answer is read anew with what turned out to stay where it was. */
const TURNS = 4;

/** Markup, links, keys, brackets and all that stands in no name. */
const NO_NAME = /[<>{}[\]|\\`*_~^=#@]|:\/\/|www\.|\.\w{2,4}(?:\/|$)|[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]|\p{L}+-\d+|\d{5,}/u;
/** `shop-web` and `notes_api`, and not "E-mail" or "Sign-in". */
const SLUG = /^[\p{Ll}\p{N}]+(?:[-_./][\p{Ll}\p{N}]+)+$/u;

type Asked = AskedRow | AskedThing;
/** What a row is made of. */
type Parts = Pick<SortedWorkstream, 'threads' | 'places'>;
/** One thread or one place by its ID. */
const refOf = ({ threads: [ref], places: [place] }: Parts): string => ref ?? place.id;
const isRow = (one: Asked): one is AskedRow => 'stream' in one;
const groupOf = (one: Asked) => (isRow(one) ? one.stream.group : one.group);
const count = <T>(all: Iterable<T>) => {
  const held = new Map<T, number>();
  for (const one of all) held.set(one, (held.get(one) ?? 0) + 1);
  return held;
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
export const follows = ({ threads, places }: Parts, { own, ref, leader, place }: Thread): string | null =>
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
}

/** What an entry takes out of a row, with all that it speaks of beside that. */
interface Taken extends Things { entry: Entry; threads: readonly string[]; beside: readonly Things[] }

/** A row of the new list while it is made: an entry of the answer, or what is left of a row. */
interface Target {
  making: Making;
  group: string;
  /** Where it goes when its group is a new one that nothing else is in. */
  home: string;
  /** What the answer calls it, when that is a name. */
  said: string | null;
  /** The rows that went into it. */
  rows: AskedRow[];
  /** Where it stands in the list. */
  at: number;
}
/** One that an entry says. */
interface SaidTarget extends Target { entry: Entry }

/**
 * What ties something to a group. `firm`: it is in a group that is kept apart, or the settings file or the person says so.
 * `word`: a title of the person's names the group, also when an answer moved it elsewhere. `owner`: the owner of its
 * repository does. What the settings file says of an owner or a team is no tie, since a company keeps work for its
 * clients there too.
 */
interface Tie { group: string; by: 'firm' | 'word' | 'owner' }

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
  /** What other entries take by its own ID out of each row that an entry has. */
  private readonly takenOut: ReadonlyMap<AskedRow, readonly { thing: AskedThing; entry: Entry }[]>;
  /** What an entry names and does not get. That stays in its row. */
  private refused: ReadonlySet<AskedThing> = new Set();
  /** The threads and places that leave each of these rows with what is taken out of it. They say nothing more of the row. */
  private readonly gone = new Map<AskedRow, ReadonlySet<string>>();
  private readonly ties = new Map<Asked, Tie | null>();
  /** The groups that somebody's word ties something to. Each can be another client. */
  private clients: ReadonlySet<string> = new Set();
  private readonly owners: Owners;
  private readonly was: NonNullable<Before['was']>;
  private readonly apart = new Set<string>();

  constructor(
    private readonly facts: WorkFacts, private readonly work: Work, private readonly sorted: Sorted, private readonly asked: Numbered, private readonly answer: PlanAnswer, { groups = [], stood, hidden = new Set(), given = new Set(), was = (row) => row }: Before = {},
  ) {
    this.owners = new Owners(facts, work);
    this.was = was;
    this.stood = stood;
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
    const holds = new Map(this.answered.flatMap((entry) => entry.rows.map((row) => [row, entry])));
    this.takenOut = Map.groupBy(this.answered.flatMap((entry) => entry.things.flatMap((thing) => (thing.row && (holds.get(thing.row) ?? entry) !== entry ? [{ row: thing.row, thing, entry }] : []))), ({ row }) => row);
    for (const one of [...asked.rows.values(), ...asked.things.values()]) if (!isRow(one) || !this.takenOut.has(one)) this.ties.set(one, this.readTie(one));
    this.takeOut();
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
    const whole = tidy(said);
    if (SLUG.test(whole) || this.repositories.has(whole.toLowerCase())) return null;
    const over = this.groupNames.get(group ?? '') ?? '';
    const name = withoutGroup(whole, over);
    // "Acme 2026" says no more than the group and the year.
    const isTime = nameKey(name.split(' ').slice(0, over.split(' ').length).join(' ')) === nameKey(over) && isPeriod(name.split(' ').slice(over.split(' ').length).join(' '));
    if (!/\p{L}/u.test(name) || name.length > WORK_NAME_MAX || name.split(' ').length > NAME_WORDS || isPeriod(name) || isTime || nameKey(name) === nameKey(over)) return null;
    return shown(name);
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
   * Whether only the person's word can have a row where it is, since a title or a border keeps it in the group where it was
   * found. A plan makes nothing one with that: without their word the two are of two clients.
   */
  private isBound(row: AskedRow): boolean {
    const { settled, stream: { group, foundIn = [] } } = row;
    return settled.group === true && foundIn.some((found) => {
      const tie = this.readTie(row, found);
      return this.work.apart.has(group) || (tie !== null && tie.by !== 'owner' && tie.group !== group);
    });
  }

  /** `found` is said of a group that something is in without the person's word. */
  private readTie(one: Asked, found?: string): Tie | null {
    const { threads, places, apart } = this.work;
    const group = found ?? groupOf(one);
    const row = isRow(one) ? one : one.row;
    const own = (isRow(one) ? this.leftOf(one).threads : one.kind === 'thread' ? [one.ref] : []).flatMap((ref) => threads.get(ref) ?? []).filter((thread) => thread.own);
    // A part of a project can be about something else than the project.
    const at = (isRow(one) ? this.leftOf(one).places.flatMap(({ id, part }) => (part ? [] : id)) : [one.kind === 'place' ? one.ref : own[0]?.place ?? '']).flatMap((id) => places.get(id) ?? []);
    const named = at.filter((place) => this.isNamedThere(place));
    if (!isRow(one) && one.kind === 'place' && named.length) return { group: named[0].setting!, by: 'firm' };
    if (apart.has(group) || (found === undefined && row?.settled.group) || (isRow(one) && named.some(({ setting }) => setting === group))) return { group, by: 'firm' };
    const said = own.flatMap((thread) => [partsOf(thread.title).area, thread.group]).flatMap((text) => this.groupSaid(text));
    if (said.includes(group)) return { group, by: this.fixed.has(group) ? 'firm' : 'word' };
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

  /**
   * What becomes of the rest of a row when entries take these things out of it. While something in it is open, all of it
   * stays, unless no entry has the row and the answer took all the work in it that it could name. Then each place, and each
   * thread that it could not name, goes along with a part of its own owner's or else with the largest that takes it, and a
   * closed thread with its place.
   */
  private restOf(row: AskedRow, taken: ReadonlyMap<string, Entry>, isHeld: boolean): { along: ReadonlyMap<string, Entry>; stays: readonly (string | null)[] } {
    const { threads, places } = row.stream;
    const along = new Map<string, Entry>();
    const open = [...places.flatMap(({ id, part }) => (part ? [id] : [])), ...this.openWith.get(row)!].filter((ref) => !taken.has(ref ?? ''));
    if (open.length && (isHeld || !this.workOf(row).every(({ ref }) => taken.has(ref)))) return { along, stays: open };
    const parts = [...Map.groupBy(taken, ([, entry]) => entry)].sort(([, a], [, b]) => b.length - a.length).map(([entry, its]): Taken => {
      const refs = new Set(its.map(([ref]) => ref));
      return { entry, threads: this.following(row, refs), places: places.filter(({ id }) => refs.has(id)), beside: [...entry.rows.map((other) => this.ownOf(this.leftOf(other))), ...entry.things.map((thing) => this.partsOf(thing))] };
    });
    const left = singly(this.work, this.ownOf(row.stream)).filter((one) => !taken.has(refOf(one)));
    for (const one of left) {
      const can = parts.filter((part) => this.goesAlong(one, part, isHeld));
      const its = can.find((part) => this.owners.areOne(one, part)) ?? can[0];
      if (its) along.set(refOf(one), its.entry);
    }
    const stays = left.map(refOf).filter((ref) => !along.has(ref));
    for (const { ref, own, settled, place } of threads.flatMap((key) => this.work.threads.get(key) ?? [])) {
      const entry = own && settled && place !== null && !taken.has(ref) && (taken.get(place) ?? along.get(place));
      if (entry) along.set(ref, entry);
    }
    return { along, stays };
  }

  /**
   * Whether something goes along with a part that an entry takes out of its row. Never when anything in the entry is
   * another owner's. Otherwise it does when that works in it. What an entry with the row could keep goes only with more of
   * its own owner's. And where nobody knows whose the one is, as with a repository in the person's own account, it goes
   * with what a client has only behind a thread, and not because a project beside it does.
   */
  private goesAlong(one: Parts, part: Taken, isHeld: boolean): boolean {
    if (part.beside.some((its) => this.owners.areOthers(one, its))) return false;
    const threads = part.threads.flatMap((ref) => this.work.threads.get(ref) ?? []);
    if (one.places.some(({ id }) => threads.some((thread) => thread.place === id || reachOf(this.work, thread).includes(id)))) return true;
    if (isHeld) return this.owners.areOne(one, part);
    return threads.some(({ own }) => own) || (this.owners.of(one).size > 0) === (this.owners.of(part).size > 0);
  }

  /** The threads of a row that go along with these. */
  private following({ stream }: AskedRow, refs: ReadonlySet<string>): string[] {
    return stream.threads.flatMap((ref) => this.work.threads.get(ref) ?? []).filter((thread) => refs.has(follows(stream, thread) ?? '')).map(({ ref }) => ref);
  }

  /** Reads each row that an entry has without what others take out of it, and what the rest of it is tied to. */
  private takeOut() {
    const placeOf = (ref: string) => this.work.threads.get(ref)?.place ?? [];
    const direct = [...this.takenOut].map(([row, its]) => [row, new Map(its.flatMap(({ thing, entry }) => (this.refused.has(thing) ? [] : [[thing.ref, entry] as const])))] as const);
    const mark = (row: AskedRow, refs: ReadonlySet<string>) => {
      const { threads, places } = row.stream;
      const go = new Set(this.following(row, refs));
      // Where only these worked, in a place of others, nobody of the row is any more.
      const [were, are] = [new Set([...go].flatMap(placeOf)), new Set(threads.filter((ref) => !go.has(ref)).flatMap(placeOf))];
      const next = new Set([...refs, ...go, ...places.filter((place) => !this.isOwn(place) && were.has(place.id) && !are.has(place.id)).map(({ id }) => id)]);
      const grew = next.size > (this.gone.get(row)?.size ?? 0);
      this.gone.set(row, next);
      return grew;
    };
    // Seed direct removals across every row first, then repeat `along` until nothing else leaves, so `beside` does not depend on visit order.
    for (const [row, taken] of direct) mark(row, new Set(taken.keys()));
    for (let grew = true; grew; ) {
      grew = false;
      for (const [row, taken] of direct) if (mark(row, new Set([...taken.keys(), ...this.restOf(row, taken, true).along.keys()]))) grew = true;
    }
    for (const [row] of direct) this.ties.set(row, this.readTie(row));
    this.clients = new Set([...this.ties.values()].flatMap((tie) => (tie && tie.by !== 'owner' ? tie.group : [])));
  }

  /** What is a row's own, and no place of others where its agents did something too. */
  private ownOf({ threads, places }: Parts): Parts {
    return { threads, places: places.filter(this.isOwn) };
  }

  /** What a row has without what others take out of it, or what it had before. */
  private leftOf(row: AskedRow, { threads, places }: Parts = row.stream): Parts {
    const gone = this.gone.get(row);
    return gone ? { threads: threads.filter((ref) => !gone.has(ref)), places: places.filter(({ id }) => !gone.has(id)) } : { threads, places };
  }

  private readonly weigh = (one: Asked): number => {
    if (!isRow(one)) return 1;
    const { threads, places } = this.leftOf(one);
    return 2 + threads.length + places.length;
  };
  private readonly sumOf = (all: Iterable<Asked>): number => [...all].reduce((sum, one) => sum + this.weigh(one), 0);
  private keysOf(one: Asked): string[] {
    return isRow(one) ? keysOf(this.leftOf(one)) : [one.ref];
  }

  /** The one row that stood like this in the last list, when it is most of what is here. */
  private stillOf(rows: readonly AskedRow[], things: readonly AskedThing[]): AskedRow | undefined {
    const [first, ...more] = rows.filter(({ still }) => still);
    // What comes out of one of these rows is in the weight of that row.
    const all: Asked[] = [...rows, ...things.filter(({ row }) => !row || !rows.includes(row))];
    return first && !more.length && this.weigh(first) * 2 >= this.sumOf(all) ? first : undefined;
  }

  /** Whether something is a piece of work by itself. A place in which nothing is open is none. */
  private isWork({ ref, row }: AskedThing): boolean {
    return !row || this.openWith.get(row)!.has(ref);
  }

  /** The work in a row that an answer can name, or all that it can name where nothing is open. */
  private workOf(row: AskedRow): readonly AskedThing[] {
    const its = this.thingsOf.get(row) ?? [];
    const work = its.filter((thing) => this.isWork(thing));
    return work.length ? work : its;
  }

  /**
   * The entries with what each of them alone names. A thing or a row that two of them name is in neither. An entry that
   * takes all the work of a row has the row itself, so that what the row is called and where it stands counts. It does not
   * when something else has to stay, unless the entry names only things of this row.
   */
  private entries(): Entry[] {
    const { rows, things } = this.asked;
    const read = this.answer.workstreams.map(({ name, group, has, letIn = new Set<string>() }) => ({ name, group, letIn, ids: [...new Set(has.map((id) => id.trim()))] }));
    const often = count(read.flatMap(({ ids }) => ids));
    const raw = new Map<Entry, readonly string[]>();
    const entries = read.map(({ ids, ...entry }) => {
      const its = ids.filter((id) => often.get(id) === 1);
      const made: Entry = { ...entry, rows: its.flatMap((id) => rows.get(id) ?? []), things: its.flatMap((id) => things.get(id) ?? []) };
      raw.set(made, ids.filter((id) => rows.has(id) || things.has(id)));
      return made;
    });
    const [holds, takes] = [new Map(entries.flatMap((entry) => entry.rows.map((row) => [row, entry]))), new Map(entries.flatMap((entry) => entry.things.map((thing) => [thing, entry])))];
    for (const [row, its] of this.thingsOf) {
      if (!row) continue;
      const [taker, ...more] = new Set(this.workOf(row).map((thing) => takes.get(thing)));
      if (!taker || more.length) continue;
      const holder = holds.get(row);
      if (holder !== taker) {
        const others = new Set(its.filter((thing) => ![taker, undefined].includes(takes.get(thing))).map(({ ref }) => ref));
        const taken = new Map(its.filter((thing) => takes.get(thing) === taker).map(({ ref }) => [ref, taker]));
        const own = new Set(its.filter((thing) => takes.get(thing) === taker).map(({ id }) => id));
        const isThis = !holder && raw.get(taker)!.every((id) => own.has(id));
        if (!isThis && this.restOf(row, taken, holder !== undefined).stays.some((ref) => !others.has(ref ?? ''))) continue;
      }
      taker.things = taker.things.filter((thing) => thing.row !== row);
      if (holder === taker) continue;
      if (holder) holder.rows = holder.rows.filter((one) => one !== row);
      taker.rows.push(row);
    }
    return entries.filter((entry) => entry.rows.length || entry.things.length);
  }

  /**
   * Whether something can go into another group. Nothing goes into one that is kept apart, and what the person calls one
   * client's is not another's. Where the last list had it, a title that names that group only since then takes nothing out.
   */
  private isOpenTo(by: Tie['by'] | undefined, group: string): boolean {
    return !this.work.apart.has(group) && by !== 'firm' && !(by === 'word' && !this.stood && this.clients.has(group));
  }

  /** What a row is made of, or what goes along with a thread or a place when it leaves its row. */
  private partsOf(one: Asked): Things {
    if (isRow(one)) return this.ownOf(this.leftOf(one, this.was(one.stream) ?? one.stream));
    const { kind, ref, row } = one;
    const its = row ? this.following(row, new Set([ref])) : [];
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
   * it for the other work of both. What was `letIn` stays, also when the pull request that tied it is merged by now.
   */
  private ofOneOwner(all: readonly Asked[], first: Asked | undefined, letIn: ReadonlySet<string>): ReadonlySet<Asked> {
    if (all.length < 2) return new Set(all);
    const its = new Map(all.map((one) => [one, this.sidesOf(one).map((side) => ({ side, groups: new Set([...this.owners.of(side)].flatMap((name) => this.groupSaid(name))) }))]));
    // A plan or the person can call a group otherwise than the account in it is called.
    const any = (one: Asked, other: Asked, is: (a: Side, b: Side, isOneGroup: boolean) => boolean) => (
      its.get(one)!.some((a) => its.get(other)!.some((b) => is(a.side, b.side, [...a.groups].some((key) => b.groups.has(key))))));
    const areTwo = (one: Asked, other: Asked) => any(one, other, (a, b, isOneGroup) => !isOneGroup && this.owners.areOthers(a, b) && !areShared(this.owners, this.work, a, b));
    const isFirst = (one: Asked) => Number(one === first);
    const sides = linked(all, (one, other) => any(one, other, (a, b, isOneGroup) => isOneGroup || this.owners.areOne(a, b)))
      .sort((a, b) => Math.max(...b.map(isFirst)) - Math.max(...a.map(isFirst)) || this.sumOf(b) - this.sumOf(a));
    const kept = new Set(all.filter((one) => this.keysOf(one).some((key) => letIn.has(key))));
    for (const one of sides.flatMap((side) => side.sort((a, b) => isFirst(b) - isFirst(a) || this.weigh(b) - this.weigh(a)))) if (![...kept].some((other) => other !== one && areTwo(one, other))) kept.add(one);
    return kept;
  }

  /** Decides the group of an entry and drops what cannot be in it. `isOne` is not said when it put two together that the person changed, or two owners' things. */
  private settle({ group: named, rows, things: all, letIn }: Entry, locked?: ReadonlySet<AskedThing>): (Pick<Target, 'group' | 'home'> & { members: Asked[]; isOne: boolean }) | null {
    // Two rows that the person changed are two things to them.
    const [first] = rows.filter(({ settled }) => isChanged(settled)).sort((a, b) => this.weigh(b) - this.weigh(a));
    const isBound = first !== undefined && this.isBound(first);
    const open = locked ? all.filter((thing) => !locked.has(thing)) : all;
    const can = [
      ...rows.filter((row) => row === first || !(isChanged(row.settled) || isBound)),
      // Nor does it get a thread or a place from there, which would go along with it when they take their word back.
      ...(isBound ? open.filter(({ row, group }) => row === first || first.stream.foundIn?.includes(group)) : open),
    ];
    const kept = this.ofOneOwner(can, first, letIn);
    const isMost = this.sumOf(kept) >= MOST * this.sumOf(can);
    for (const one of can) if (!isMost || !kept.has(one)) for (const key of this.keysOf(one)) this.apart.add(key);
    const left = can.filter((one) => kept.has(one));
    const [its, things] = [left.filter(isRow), left.filter((one): one is AskedThing => !isRow(one))];
    const isOne = isMost && can.length === rows.length + all.length;
    const tiesOf = (some: readonly Asked[]) => some.flatMap((one) => { const tie = this.ties.get(one); return tie ? [{ ...tie, weight: this.weigh(one) }] : []; });
    const mostly = (some: readonly Asked[]) => heaviest(some.map((one) => [groupOf(one), this.weigh(one)]));
    // Whose it is, whole rows say before what is taken out of another.
    const leading: readonly Asked[] = its.length ? its : things;
    const tied = tiesOf(leading);
    const by = (['firm', 'word', 'owner'] as const).find((how) => tied.some((tie) => tie.by === how));
    const strong = tied.filter((tie) => tie.by === by);
    const wanted = this.stillOf(its, things)?.stream.group ?? (isMost ? this.groupNamed(named) : undefined);
    const theirs = strong.some(({ group }) => group === wanted) ? wanted : heaviest(strong.map((tie) => [tie.group, tie.weight]));
    const isFree = wanted !== undefined && (wanted === theirs || this.isOpenTo(by, wanted));
    const to = isFree ? wanted : theirs ?? mostly(leading);
    if (to === undefined) return null;
    const fits = (tie: Tie) => tie.group === to || this.isOpenTo(tie.by, to);
    // Two clients share no row.
    const client = theirs ?? heaviest(tiesOf(things).filter(fits).map((tie) => [tie.group, tie.weight]));
    const members = left.filter((one) => { const tie = this.ties.get(one); return tie ? tie.group === client && fits(tie) : !this.work.apart.has(to); });
    const lead = members.filter((one) => leading.includes(one));
    const home = mostly(lead.some((one) => this.ties.get(one)) ? lead.filter((one) => this.ties.get(one)) : lead);
    // A title can speak of a client whose group it is not in any more. Then it stays where it is, unless the answer brings it back.
    return home === undefined ? null : { group: isFree || by === 'firm' ? to : home, home, members, isOne };
  }

  /**
   * Which entry has each row and each thing. What another entry takes out of a row does not count for that row, as long as
   * the entry gets it. So the answer is read again when it does not. Where two of these hang on each other, what was
   * refused once stays so in the end.
   */
  private *read(): Slices<ReturnType<Answering['readOnce']>> {
    for (let turn = 1; ; turn++) {
      this.apart.clear();
      // Once past TURNS, anything already in `refused` stays refused so `stays` and `refused` match exactly on exit.
      const got = this.readOnce(turn > TURNS ? this.refused : undefined);
      const stays = new Set([...this.takenOut.values()].flat().flatMap(({ thing }) => (got.thingTo.has(thing) ? [] : [thing])));
      const isKnown = [...stays].every((thing) => this.refused.has(thing));
      if (isKnown && stays.size === this.refused.size) return got;
      this.refused = turn < TURNS ? stays : new Set([...this.refused, ...stays]);
      this.takeOut();
      yield;
    }
  }

  private readOnce(locked?: ReadonlySet<AskedThing>) {
    const { rows } = this.asked;
    const [rowTo, thingTo] = [new Map<AskedRow, SaidTarget>(), new Map<AskedThing, SaidTarget>()];
    for (const entry of this.answered) {
      const settled = this.settle(entry, locked);
      if (!settled) continue;
      const { group, home, members, isOne } = settled;
      const its = members.filter(isRow);
      if (!this.stood && its.length > Math.max(TOGETHER, rows.size * NEARLY_ALL)) continue;
      const target: SaidTarget = { entry, making: new Making(), group, home, said: isOne ? this.readName(entry.name, group) : null, rows: its, at: Infinity };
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
    // Two groups can each have a "Website".
    const nameIn = (group: string, name: string) => `${group} ${nameKey(name)}`;
    const standing = () => new Set(this.stood ? [] : this.sorted.workstreams.filter((stream) => !isRenamed(this.rowOf.get(stream)))
      .map((stream) => { const row = this.rowOf.get(stream); return nameIn((row && rowTo.get(row)?.group) ?? stream.group, stream.name); }));
    const isEachFree = (targets: ReadonlySet<Target>, names: Set<string>) => {
      const all = [...targets].filter(({ said }) => said !== null);
      for (const target of all) if (names.has(nameIn(target.group, target.said!))) target.said = null; else names.add(nameIn(target.group, target.said!));
      return all.every(({ said }) => said !== null);
    };
    let names = standing();
    while (!isEachFree(new Set(rowTo.values()), names)) names = standing();
    isEachFree(lone, names);
    const work = new Set([...thingTo].filter(([thing]) => this.isWork(thing)).map(([, target]) => target));
    const drop = (isNone: (target: SaidTarget) => boolean) => { for (const [thing, target] of thingTo) if (isNone(target) || (!target.rows.length && !(target.said && work.has(target)))) thingTo.delete(thing); };
    drop((target) => !this.stood && lone.has(target) && lone.size > Math.max(NEW_ROWS, rows.size));
    // A row goes along with its work when others took all of that.
    for (const [row, target] of rowTo) {
      const taken = new Map((this.thingsOf.get(row) ?? []).flatMap((thing) => { const to = thingTo.get(thing); return to && to !== target ? [[thing.ref, to.entry] as const] : []; }));
      if (!taken.size || this.restOf(row, taken, true).stays.length) continue;
      rowTo.delete(row);
      target.rows = target.rows.filter((one) => one !== row);
    }
    drop(() => false);
    return { rowTo, thingTo };
  }

  *result(): Slices<Answered> {
    const { rowTo, thingTo } = yield* this.read();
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
      // Whoever has the row has what stays in it. Without one that stands where it was, and when nothing does, the largest part has what is left.
      const { along, stays } = this.restOf(row, new Map([...taking].flatMap(([ref, target]) => (target === whole ? [] : [[ref, target.entry] as const]))), this.takenOut.has(row));
      const heir: Target = whole ?? (stays.length ? { making: new Making(), group: stream.group, home: stream.group, said: null, rows: [row], at } : mostOf(taking.values())!);
      targets.add(heir);
      heir.at = Math.min(heir.at, at);
      if (!heir.rows.includes(row)) heir.rows.push(row);
      for (const target of taking.values()) target.at = Math.min(target.at, at + 0.5);
      const targetOf = new Map([...taking.values()].map((target) => [target.entry, target]));
      this.divide(stream, new Map<string, Target>([...[...along].map(([ref, entry]) => [ref, targetOf.get(entry)!] as const), ...taking]), heir.making, new Set(taking.keys()));
    }
    yield;
    this.bring(thingTo);
    const thingsIn = Map.groupBy(thingTo.keys(), (thing): Target => thingTo.get(thing)!);

    const { threads } = this.work;
    const made = [...targets].filter(({ making }) => making.threads.size || making.places.length).map((target): Unnamed => {
      const { making, group, home, said, rows: its, at } = target;
      const best = [...its].sort((a, b) => Number(b.settled.name ?? false) - Number(a.settled.name ?? false) || this.leftOf(b).threads.length - this.leftOf(a).threads.length || this.weigh(b) - this.weigh(a));
      const names = [...new Set(best.flatMap(({ stream }) => [stream.name, ...stream.others]))];
      const isSettled = best[0]?.settled.name === true;
      // What the plan called so the last time keeps that name, unless it is part of something larger now.
      const still = this.stillOf(its, thingsIn.get(target) ?? []);
      const isPlans = !isSettled && !still && said !== null;
      const foundIn = [...new Set(its.flatMap(({ stream }) => stream.foundIn ?? []))];
      return {
        stream: { name: '', namedBy: 'rule', others: names, group, ...(foundIn.length ? { foundIn } : {}), threads: [...making.threads].sort((a, b) => Number(threads.get(b)!.own) - Number(threads.get(a)!.own)), places: making.places },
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
  private divide(stream: SortedWorkstream, taking: ReadonlyMap<string, Target>, heir: Making, named: ReadonlySet<string>) {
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
      if (named.has(share.id)) making.live({ ...share, main: true });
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

  /** Gives every row a name of its own in its group, and none that says the group again but one of the person's. */
  private name(all: readonly Unnamed[]) {
    const [taken, plain] = [new Set<string>(), new Set<string>()];
    for (const { stream, names: called, turn, rows, isPlans } of [...all].sort((a, b) => a.turn - b.turn)) {
      const { group } = stream;
      const names = turn === 0 ? called : called.map((name) => withoutGroup(name, this.groupNames.get(group)!));
      const keyOf = (name: string) => `${group} ${alikeKey(name)}`;
      const plainOf = (name: string) => `${group} ${plainKey(name)}`;
      const isIn = (name: string) => taken.has(keyOf(name)) || plain.has(plainOf(name));
      let name = turn === 0 ? names[0] : names.find((one) => !isIn(one));
      const base = unnumbered(names[0]).slice(0, WORK_NAME_MAX - 4);
      for (let i = 2; name === undefined; i++) { const next = `${base} ${i}`; if (!isIn(next)) name = next; }
      taken.add(keyOf(name));
      plain.add(plainOf(name));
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
