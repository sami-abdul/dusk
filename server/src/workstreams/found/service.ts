import type { Store } from '../../db.js';
import { listContexts } from '../../contexts/service.js';
import type { MachineThreadList } from '../../t3-host/aggregator.js';
import type {
  DismissedWorkstream, FoundWorkstream, FoundWorkstreamDetail, RuntimeConfig, TrackerReading, WorkGroup, WorkGroupChange, WorkGroupDetail,
  WorkPlaceMove, WorkstreamChange, WorkstreamDismiss, WorkstreamsAnswer, WorkstreamsChanged, WorkstreamsFinding, WorkstreamsFoundEvent,
} from '../../types.js';
import { personToday } from '../../person-time.js';
import type { SourceSnapshot } from '../service.js';
import { Filer, type Filing } from './filing.js';
import { Finder } from './finder.js';
import { People } from './people.js';
import type { Sorter } from './planning.js';
import { detailOf, looseOf, showRows } from './shown.js';
import { hasOwnWorkspaces, type WorkSource } from './source.js';
import type { Now } from './standing.js';
import { FoundStore } from './store.js';

export interface FoundDependencies {
  store: Store;
  config: Pick<RuntimeConfig, 'workspaces'>;
  /** Every connected machine with how far its thread list is. */
  machines: () => readonly MachineThreadList[];
  /** The board's own read of GitHub, Linear and Plane, so that nothing is asked twice. */
  tools: {
    /** What the last read brought, without asking again. */
    held: () => SourceSnapshot;
    /** Reads them again unless the last read still counts. */
    read: () => Promise<unknown>;
  };
  /** What the machines, the tools and the Inbox know of the person's work. */
  source: WorkSource;
  /** Waits as long as this at most for machines that are about to send their threads. */
  settled?: (ms: number) => Promise<void>;
  /** The plan that the person picked to sort their work. */
  sorter?: Sorter;
  /** Tells every open window that the list changed. */
  announce?: (event: WorkstreamsFoundEvent) => void;
  /** A group was hidden or shown, which changes what every other screen shows. */
  visibilityChanged?: () => void;
  /** `filing()` answers otherwise from now on. Called once for each new version of it. */
  refiled?: () => void;
  warn?: (err: unknown) => void;
}

/** Something the person asked about that another window, or a later look, took out of the list. */
export class NotListedError extends Error {
  readonly statusCode = 404;
}
const goneWorkstream = () => new NotListedError('This workstream is no longer in the list. Reload to see where it went.');
const gonePlace = () => new NotListedError('This repository or project is no longer in the list. Reload to see where it went.');
const goneGroup = () => new NotListedError('This group is no longer in the list. Reload to see the groups there are.');
const nothingToUndo = () => new NotListedError('This can no longer be taken back.');

class ChangedMeanwhileError extends Error {
  readonly statusCode = 409;
}
/** Refuses a text when another one is stored than the person saw. The same one again is fine, as when its first answer got lost. */
function checkContext(stored: string | null, { context, contextWas }: Pick<WorkGroupChange, 'context' | 'contextWas'>): void {
  if (context === undefined || contextWas === undefined || [contextWas, context].includes(stored)) return;
  throw new ChangedMeanwhileError('Another window changed this text while you wrote. Yours was not saved.');
}

const nobody = new People([]);

/** Knows what the person is working on, and keeps what they changed about it. */
export class FoundWorkstreams {
  private readonly saved: FoundStore;
  private readonly finder: Finder;
  private readonly filer: Filer;
  /** The list as open windows last heard of it, to tell them only of a change. */
  private told = '';

  constructor(private readonly deps: FoundDependencies) {
    this.saved = new FoundStore(deps.store);
    this.finder = new Finder({
      source: deps.source, saved: this.saved, read: () => deps.tools.read(), settled: deps.settled, sorter: deps.sorter, warn: deps.warn,
      changed: () => this.announce(), news: () => this.tell(),
      shown: () => new Map(this.workstreams().map((row) => [row.id, row])), groups: () => this.groups().map(({ id }) => id),
    });
    this.filer = new Filer(() => deps.config, deps.source.placeOf);
    this.file();
  }

  /** Finds the person's work by itself from now on, and goes on with every change of it. */
  start(): void {
    this.finder.start();
  }

  /** The group of each thread, repository and task, for the Inbox and every other place that shows one. */
  filing(): Filing {
    return this.filer.filing;
  }

  answer(): WorkstreamsAnswer {
    return {
      groups: this.groups(), workstreams: this.workstreams(), dismissed: this.dismissed(), finding: this.finding(), tools: this.tools(), unsorted: this.finder.unsorted,
    };
  }

  /** For someone who opens the list: the tools are read again meanwhile, and open windows hear when that is done. */
  look(): WorkstreamsAnswer {
    this.deps.tools.read().catch(() => undefined);
    // While no window was open, nobody said here what the machines sent.
    this.finder.noticed();
    return this.answer();
  }

  detail(id: string): FoundWorkstreamDetail {
    const row = this.require(id);
    return { ...row, ...detailOf(this.finder.rows.find(({ one }) => one.id === id)!.share, this.now()) };
  }

  /** What belongs to a group and to none of its workstreams. */
  groupDetail(id: string): WorkGroupDetail {
    const group = this.groups().find((one) => one.id === id);
    if (!group) throw goneGroup();
    return { ...group, ...detailOf(looseOf(this.finder.list, id), this.now()) };
  }

  /** Looks again. It returns at once, and open windows hear how far it is. */
  find(): WorkstreamsChanged {
    this.finder.find();
    return this.changed();
  }

  change(id: string, _change: WorkstreamChange): WorkstreamsChanged {
    this.require(id);
    return this.changed();
  }

  /** One that another window took out a moment ago is gone, as the person wanted. */
  dismiss(id: string, dismissal: WorkstreamDismiss): WorkstreamsChanged {
    if (!this.workstreams().some((one) => one.id === id)) return this.answer();
    if (dismissal.why === 'duplicate') this.require(dismissal.of);
    return this.changed();
  }

  restore(id: string): WorkstreamsChanged {
    if (!this.dismissed().some((one) => one.id === id)) this.require(id);
    return this.changed();
  }

  merge(id: string, into: string): WorkstreamsChanged {
    this.require(id);
    this.require(into);
    return this.changed();
  }

  move(_placeId: string, _to: WorkPlaceMove): WorkstreamsChanged {
    throw gonePlace();
  }

  undo(_token: string): WorkstreamsChanged {
    throw nothingToUndo();
  }

  makeGroup(name: string): WorkstreamsChanged {
    const made = this.saved.makeGroup(name);
    return { ...this.changed(), made };
  }

  changeGroup(id: string, change: WorkGroupChange): WorkstreamsChanged {
    const group = this.groups().find((one) => one.id === id);
    if (!group) throw goneGroup();
    checkContext(group.context, change);
    const { name, hidden, context } = change;
    const isConfigured = this.configured().some((one) => one.id === id);
    this.deps.store.transaction(() => {
      if (name !== undefined) this.saved.nameGroup(id, name, isConfigured);
      if (context !== undefined) this.saved.describeGroup(id, context, isConfigured);
      if (hidden !== undefined) this.saved.hideGroup(id, hidden);
    });
    if (hidden !== undefined) this.deps.visibilityChanged?.();
    // What nothing places never stands in a hidden group.
    if (hidden !== undefined) this.finder.noticed();
    return this.changed();
  }

  /** Tells the open windows that something outside changed the list, such as a group hidden in Settings. */
  announce(): void {
    this.file(this.deps.refiled);
    this.tell(true);
  }

  /** To call when another plan may sort than before, or none any more. */
  sorterChanged(): void {
    this.finder.sorterChanged();
  }

  /** To call on any news from the machines, the Inbox or the tools. Open windows hear of it when it changed the list. */
  noticed(): void {
    this.finder.noticed();
  }

  /** To call before the store closes. A read of the tools may still end after it. */
  stop(): void {
    this.finder.stop();
  }

  private tell(always = false): void {
    const answer = this.answer();
    const said = JSON.stringify(answer);
    if (said === this.told && !always) return;
    this.told = said;
    this.deps.announce?.({ state: answer.finding.state });
  }

  private file(done?: () => void): void {
    const { rows, list, went } = this.finder;
    if (this.filer.file({ rows, list, went, groups: this.groups() })) done?.();
  }

  private now(): Now {
    const { list } = this.finder;
    return { me: list?.facts.me ?? { names: [], logins: [] }, people: list?.people ?? nobody, now: Date.now(), today: personToday() };
  }

  private configured() {
    return listContexts(this.deps.config.workspaces);
  }

  /**
   * The groups of the settings file first, in its order, then those that were found or made. What the person named, hid or wrote
   * about stays, and a found one that nothing is in goes. "Work" and "Personal" of a fresh copy give way to the first found ones.
   */
  private groups(): WorkGroup[] {
    const { loose } = this.finder;
    const stored = this.saved.groups();
    const hidden = this.saved.hiddenGroups();
    const known = new Map(stored.map((group) => [group.id, group]));
    const isTouched = (id: string) => hidden.has(id) || known.get(id)?.givenName != null || known.get(id)?.context != null;
    const found = stored.filter(({ id, configured }) => !configured && (loose.has(id) || isTouched(id)))
      .map(({ id, givenName, foundName }) => ({ id, name: givenName ?? foundName ?? '' }));
    const gives = !hasOwnWorkspaces(this.deps.config) && found.some(({ id }) => loose.has(id));
    const configured = this.configured().filter(({ id }) => !gives || loose.has(id) || isTouched(id)).map(({ id, label }) => ({ id, name: known.get(id)?.givenName ?? label }));
    return (gives ? [...found, ...configured] : [...configured, ...found]).map(({ id, name }) => ({
      id, name, hidden: hidden.has(id), context: known.get(id)?.context ?? null, loose: loose.get(id) ?? { tasks: 0, pullRequests: 0 },
    }));
  }

  private tools(): TrackerReading {
    const { workstreams: _rows, ...reading } = this.deps.tools.held();
    return reading;
  }

  private workstreams(): FoundWorkstream[] {
    const { rows, list } = this.finder;
    const groups = this.groups();
    const there = new Set(groups.map(({ id }) => id));
    // Until the first look after a start, the settings file can lack a group that the list from before has.
    return showRows(rows, list, this.deps.source.asks(), this.now()).map((row) => (there.has(row.groupId) ? row : { ...row, groupId: groups[0]?.id ?? row.groupId }));
  }

  private dismissed(): DismissedWorkstream[] {
    return [];
  }

  private finding(): WorkstreamsFinding {
    // One that went away after it sent its threads still says how they are.
    const missing = this.deps.machines()
      .filter(({ state, arrived }) => state !== 'read' && state !== 'off' && !arrived).map(({ label }) => label);
    return { ...this.finder.finding, missing };
  }

  private require(id: string): FoundWorkstream {
    const row = this.workstreams().find((one) => one.id === id);
    if (!row) throw goneWorkstream();
    return row;
  }

  private changed(): WorkstreamsChanged {
    this.announce();
    return this.answer();
  }
}
