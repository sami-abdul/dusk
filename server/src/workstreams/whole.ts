import { isDeepStrictEqual } from 'node:util';
import type { Tracker } from '../types.js';
import { isOpen, type SourceIssue } from './sources.js';

/*
 * Knows every task of the projects that are in a workstream, however it ended, so that somebody can count how far each is.
 * The board cannot say that: after a browser sign-in it has open tasks only, and an archived one is never on it. A project
 * is read whole once, and after that only what changed in the account. One that did not come whole is not known here at
 * all, so that nobody counts a part.
 */

/** A task with the places it is in. A place goes by the ID that the found list has for it, such as `linear:linearProjects:<id>`. */
export interface PlacedTask {
  task: SourceIssue;
  places: readonly string[];
  /** The place that it is read with. A Plane module comes with its project. */
  section: string;
  archived: boolean;
}

/** What changed in a tracker account since a moment. */
export interface Changes {
  tasks: readonly PlacedTask[];
  /** The IDs of those that are gone. */
  gone: readonly string[];
  /** The sections of those that came without something a count needs. Null for one that does not say where it is. */
  odd: readonly (string | null)[];
  /** The newest change of all, by the tracker's own clock. */
  newest: string | null;
  /** How many tasks a section has that are not archived, where the tracker says so. */
  counts?: (section: string) => number | undefined;
  /** The IDs of all open tasks of the account, when the board has every one. */
  open?: ReadonlySet<string>;
}

/** Reads the tasks of one tracker account. It asks for nothing any more once another account is connected. */
export interface TaskReader {
  /** What has to be read to know this place. Null when the account does not have it. */
  sectionOf(place: string): string | null;
  /**
   * Every task of a section. Null when they are too many, or when one came without something a count needs. A failure
   * that is about this section alone is a `SectionRefusedError`.
   */
  all(section: string): Promise<readonly PlacedTask[] | null>;
  /** Without a moment it only has to say what is newest. Null when more changed than one by one is worth. */
  changes(since: string | null): Promise<Changes | null>;
}

/** One project did not come. The tracker may well give the next one. */
export class SectionRefusedError extends Error {}
/** Another account is connected by now. */
export class AccountGoneError extends Error {}

export interface WholeTasksDeps {
  now: () => number;
  /** Whether somebody looks. Nothing is asked while nobody does. */
  isWatched: () => boolean;
  /** More is known, or something else than before. */
  changed: () => void;
  /** How long a tracker asks to be left alone after this error, or 0. */
  restFor: (err: unknown) => number;
  failed: (tracker: Tracker, err: unknown) => void;
}

/** A change can show in a tracker's list a little after a later one. */
const OVERLAP_MS = 3 * 60_000;
/** A project is read whole again after this, for what no list of changes says, such as a task that was deleted. */
export const AGAIN_MS = 6 * 3_600_000;
/** How long a project that could not be had whole is left alone, and a tracker that failed. It doubles each time. */
const PROJECT_REST_MS = 10 * 60_000;
export const TRACKER_REST_MS = 60_000;
const MOST_TRACKER_REST_MS = 3_600_000;
/**
 * A project is read whole again so long after a task came that is new there and does not say its module, as in Plane's
 * list of changes. Many a task is put in a module only some minutes after it was made.
 */
export const MODULE_MS = 10 * 60_000;
/** So many projects in a row that do not come say something of the tracker, so the others wait a little. */
const MOST_REFUSED = 3;
/** A project that nobody asked about for this long is not read again. */
const WISH_MS = 24 * 3_600_000;
/** While many projects are read, news goes out at most this often. */
const TELL_MS = 5_000;

const doubled = (ms: number, times: number, most: number) => Math.min(ms * 2 ** (times - 1), most);

/** What is known of one tracker account. */
class Account {
  private readonly tasks = new Map<string, PlacedTask>();
  /** When each section that is known was read whole. */
  private readonly readAt = new Map<string, number>();
  /** Those of them that something is wrong with by now. They stand until they are read again. */
  private readonly stale = new Set<string>();
  /** Those with a task whose module nobody knows, and when they are read again for that. */
  private readonly unsorted = new Map<string, number>();
  /** By how much the tracker's own count of a section differs from what came of it. */
  private readonly offsets = new Map<string, number>();
  private readonly failed = new Map<string, { times: number; until: number }>();
  /** Open tasks that the board did not have once. One look at their project tells, and a second one would say the same. */
  private readonly doubted = new Set<string>();
  /** When somebody last asked about each place. */
  private readonly wishes = new Map<string, number>();
  /** The section of each place, as a read last said it. */
  private readonly sections = new Map<string, string>();
  /** The tasks of a place, until one of them changes. */
  private readonly lists = new Map<string, readonly SourceIssue[]>();
  private counts: Changes['counts'];
  /** The newest change that is in here. */
  private newest: string | null = null;
  /** The newest change when a task last came that does not say where it is. It comes again each time until something else changes. */
  private placelessAt: string | null | undefined;
  private isRunning = false;
  /** Nothing is asked for it any more. */
  isOver = false;
  private failures = 0;
  private restsUntil = 0;
  private hasNews = false;
  private toldAt = 0;

  constructor(readonly tracker: Tracker, readonly name: string, public reader: TaskReader, private readonly deps: WholeTasksDeps) {}

  /** Every task of a place, or nothing while that is not known. Asking is what makes it known. */
  list(place: string): readonly SourceIssue[] | undefined {
    this.wishes.set(place, this.deps.now());
    const section = this.sectionOf(place);
    if (section === undefined || !this.readAt.has(section)) return undefined;
    let list = this.lists.get(place);
    if (!list) {
      list = [...this.tasks.values()].filter(({ places }) => places.includes(place)).map(({ task }) => task);
      this.lists.set(place, list);
    }
    return list;
  }

  end(): void {
    this.isOver = true;
  }

  /** A read that failed in part may not say it any more. */
  private sectionOf(place: string): string | undefined {
    const section = this.reader.sectionOf(place);
    if (section !== null) this.sections.set(place, section);
    return this.sections.get(place);
  }

  /** Whether a place that somebody asked about was never read and can be read now. */
  get isMissing(): boolean {
    return this.wanted().some((section) => !this.readAt.has(section));
  }

  /** Brings in what changed, and then the sections that are not known yet, one after the other. */
  async run(): Promise<void> {
    const { reader, deps } = this;
    if (this.isRunning || this.isOver || deps.now() < this.restsUntil || !deps.isWatched() || !this.wanted().length) return;
    this.isRunning = true;
    try {
      await this.takeChanges(reader);
      let isOldDone = false;
      let refused = 0;
      while (!this.isOver && refused < MOST_REFUSED && deps.isWatched()) {
        const wanted = this.wanted();
        const next = wanted.find((section) => !this.readAt.has(section))
          ?? wanted.find((section) => this.stale.has(section) || (this.unsorted.get(section) ?? Infinity) <= deps.now());
        // One old section in each run, so that they do not all come at once.
        const old: string | undefined = next || isOldDone ? undefined : wanted.sort((a, b) => this.readAt.get(a)! - this.readAt.get(b)!).find((section) => deps.now() - this.readAt.get(section)! >= AGAIN_MS);
        isOldDone ||= old !== undefined;
        const section = next ?? old;
        if (section === undefined) break;
        refused = (await this.takeAll(reader, section)) ? 0 : refused + 1;
        this.tell(TELL_MS);
      }
      this.failures = 0;
      if (refused === MOST_REFUSED) this.restsUntil = deps.now() + TRACKER_REST_MS;
    } catch (err) {
      if (err instanceof AccountGoneError) this.isOver = true;
      if (this.isOver) return;
      this.failures++;
      this.restsUntil = deps.now() + Math.max(Math.min(deps.restFor(err), MOST_TRACKER_REST_MS), doubled(TRACKER_REST_MS, this.failures, MOST_TRACKER_REST_MS));
      deps.failed(this.tracker, err);
    } finally {
      this.isRunning = false;
      this.tell();
    }
  }

  /** The sections of the places that somebody asks about, without those that are left alone for now. */
  private wanted(): string[] {
    const now = this.deps.now();
    const sections = new Set<string>();
    for (const [place, at] of this.wishes) {
      const section = now - at < WISH_MS ? this.sectionOf(place) : undefined;
      if (section !== undefined && (this.failed.get(section)?.until ?? 0) <= now) sections.add(section);
    }
    return [...sections];
  }

  private async takeChanges(reader: TaskReader): Promise<void> {
    const since = this.readAt.size && this.newest ? new Date(Date.parse(this.newest) - OVERLAP_MS).toISOString() : null;
    const recent = await reader.changes(since);
    // Too much to go through one by one, or no moment to go on from.
    if (!recent || !since) for (const section of this.readAt.keys()) this.stale.add(section);
    const changes = recent ?? await reader.changes(null);
    if (this.isOver || !changes) return;
    const { tasks, gone, odd, counts, open } = changes;
    const came = new Set(tasks.map(({ task }) => task.id));
    for (const one of tasks) {
      // One that went to a project that nobody asks about leaves the one it was in.
      if (this.readAt.has(one.section)) this.put(one);
      else this.drop(one.task.id);
    }
    for (const id of gone) this.drop(id);
    for (const section of odd) if (section !== null) this.stale.add(section);
    if (odd.includes(null)) {
      if (this.placelessAt !== changes.newest) for (const section of this.readAt.keys()) this.stale.add(section);
      this.placelessAt = changes.newest;
    }
    for (const one of open ? this.tasks.values() : []) {
      const { id } = one.task;
      if (!isOpen(one.task.stateGroup) || came.has(id) || open!.has(id) || this.doubted.has(id)) continue;
      // Nothing says what became of it. Most likely it was deleted.
      this.doubted.add(id);
      this.stale.add(one.section);
    }
    this.counts = counts;
    if (counts) {
      for (const section of this.readAt.keys()) {
        const offset = this.offsetOf(section);
        if (offset === undefined) continue;
        if (!this.offsets.has(section)) this.offsets.set(section, offset);
        else if (this.offsets.get(section) !== offset) this.stale.add(section);
      }
    }
    // Where there is no task yet, every one that comes is new.
    this.newest = changes.newest ?? this.newest ?? new Date(0).toISOString();
  }

  private offsetOf(section: string): number | undefined {
    const count = this.counts?.(section);
    if (count === undefined) return undefined;
    let held = 0;
    for (const one of this.tasks.values()) if (one.section === section && !one.archived) held++;
    return count - held;
  }

  /** Reads a section whole. False when it did not come. */
  private async takeAll(reader: TaskReader, section: string): Promise<boolean> {
    let all: readonly PlacedTask[] | null;
    try {
      all = await reader.all(section);
    } catch (err) {
      if (!(err instanceof SectionRefusedError)) throw err;
      // What was known of it stays.
      this.leaveAlone(section);
      return false;
    }
    if (this.isOver) return true;
    this.stale.delete(section);
    this.unsorted.delete(section);
    this.offsets.delete(section);
    const came = new Set(all?.map(({ task }) => task.id));
    for (const one of [...this.tasks.values()]) if (one.section === section && !came.has(one.task.id)) this.drop(one.task.id);
    if (!all) {
      if (this.readAt.delete(section)) this.hasNews = true;
      this.leaveAlone(section);
      return true;
    }
    for (const one of all) this.put(one);
    this.hasNews ||= !this.readAt.has(section);
    this.readAt.set(section, this.deps.now());
    this.failed.delete(section);
    const offset = this.offsetOf(section);
    if (offset !== undefined) this.offsets.set(section, offset);
    return true;
  }

  private leaveAlone(section: string): void {
    const times = (this.failed.get(section)?.times ?? 0) + 1;
    this.failed.set(section, { times, until: this.deps.now() + doubled(PROJECT_REST_MS, times, AGAIN_MS) });
  }

  private put(one: PlacedTask): void {
    const { id } = one.task;
    const before = this.tasks.get(id);
    // Plane's list of changes does not say the module. One that went to another project has left the module it was in.
    const known = before?.section === one.section ? before.task.milestone : undefined;
    const { milestone = known ?? null } = one.task;
    if (one.task.milestone === undefined && known === undefined && !this.unsorted.has(one.section)) {
      this.unsorted.set(one.section, this.deps.now() + MODULE_MS);
    }
    const now = { ...one, task: { ...one.task, milestone } };
    if (isDeepStrictEqual(before, now)) return;
    this.tasks.set(id, now);
    this.touch(before);
    this.touch(now);
  }

  private drop(id: string): void {
    const before = this.tasks.get(id);
    if (!before) return;
    this.tasks.delete(id);
    this.touch(before);
  }

  private touch(one: PlacedTask | undefined): void {
    for (const place of one?.places ?? []) this.lists.delete(place);
    this.hasNews = true;
  }

  private tell(atMostEvery = 0): void {
    const now = this.deps.now();
    if (!this.hasNews || this.isOver || now - this.toldAt < atMostEvery) return;
    this.hasNews = false;
    this.toldAt = now;
    this.deps.changed();
  }
}

export interface WholeTasks {
  /** To call after each good read of the board, with what reads the tasks of the same account. */
  follow(tracker: Tracker, account: string, reader: TaskReader): void;
  /** Forgets what was read with another account than these, and asks nothing more with it. */
  keep(accounts: ReadonlyMap<string, string>): void;
  /**
   * Every task of each of these places that is known whole: the open, the done, the cancelled and the archived ones. The
   * others are left out, and read as soon as that can be. A list stays the same one as long as nothing in it changes.
   */
  whole(places: Iterable<string>): ReadonlyMap<string, readonly SourceIssue[]>;
  stop(): void;
}

export function createWholeTasks(deps: WholeTasksDeps): WholeTasks {
  const accounts = new Map<Tracker, Account>();
  let isStopped = false;
  const start = (account: Account) => void account.run().catch((err: unknown) => deps.failed(account.tracker, err));
  const forget = (tracker: Tracker) => {
    accounts.get(tracker)?.end();
    accounts.delete(tracker);
  };
  return {
    follow(tracker, name, reader) {
      if (isStopped) return;
      let account = accounts.get(tracker);
      // The same account can be connected again after a reader found it gone.
      if (!account || account.name !== name || account.isOver) {
        forget(tracker);
        account = new Account(tracker, name, reader, deps);
        accounts.set(tracker, account);
      }
      account.reader = reader;
      start(account);
    },
    keep(names) {
      for (const [tracker, { name }] of [...accounts]) if (names.get(tracker) !== name) forget(tracker);
    },
    whole(places) {
      const known = new Map<string, readonly SourceIssue[]>();
      for (const place of places) {
        const list = accounts.get(place.slice(0, place.indexOf(':')) as Tracker)?.list(place);
        if (list) known.set(place, list);
      }
      for (const account of accounts.values()) if (account.isMissing) start(account);
      return known;
    },
    stop() {
      isStopped = true;
      for (const tracker of [...accounts.keys()]) forget(tracker);
    },
  };
}
