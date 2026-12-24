import { isDeepStrictEqual } from 'node:util';
import type { Store } from '../../db.js';
import { listContexts } from '../../contexts/service.js';
import type { MachineThreadList } from '../../t3-host/aggregator.js';
import type {
  DismissedWorkstream, FoundWorkstream, FoundWorkstreamDetail, RuntimeConfig, TrackerReading, WorkGroup, WorkGroupChange, WorkGroupDetail,
  WorkPlaceMove, WorkstreamChange, WorkstreamDismiss, WorkstreamsAnswer, WorkstreamsChanged, WorkstreamsFinding, WorkstreamsFoundEvent,
} from '../../types.js';
import type { SourceSnapshot } from '../service.js';
import type { Filing } from './filing.js';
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
  /** Tells every open window that the list changed. */
  announce?: (event: WorkstreamsFoundEvent) => void;
  /** `filing` gives another list, so that everything else can stand in another group. */
  refiled?: () => void;
  /** A group was hidden or shown, which changes what every other screen shows. */
  visibilityChanged?: () => void;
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

/** News comes in bursts, such as a machine's first list. The list is looked at once for each. */
const LOOK_AGAIN_MS = 1_000;

/** Knows what the person is working on, and keeps what they changed about it. */
export class FoundWorkstreams {
  private readonly saved: FoundStore;
  /** The list as open windows last heard of it, to tell them only of a change. */
  private told = '';
  private filed: Filing = { version: 0, groups: [], went: {}, groupOf: () => null, groupOfPlace: () => null };
  private looking?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly deps: FoundDependencies) {
    this.saved = new FoundStore(deps.store);
  }

  answer(): WorkstreamsAnswer {
    return {
      groups: this.groups(), workstreams: this.workstreams(), dismissed: this.dismissed(), finding: this.finding(), tools: this.tools(), unsorted: 0,
    };
  }

  /** For someone who opens the list: the tools are read again meanwhile, and open windows hear when that is done. */
  look(): WorkstreamsAnswer {
    this.deps.tools.read().catch(() => undefined);
    return this.answer();
  }

  detail(id: string): FoundWorkstreamDetail {
    return { ...this.require(id), waits: [], tasks: [], pullRequests: [] };
  }

  /** What belongs to a group and to none of its workstreams. */
  groupDetail(id: string): WorkGroupDetail {
    const group = this.groups().find((one) => one.id === id);
    if (!group) throw goneGroup();
    return { ...group, waits: [], tasks: [], pullRequests: [] };
  }

  /** Looks again. It returns at once, and open windows hear how far it is. */
  find(): WorkstreamsChanged {
    return this.answer();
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
    return this.changed();
  }

  /** The list, for whatever has a thread and has to know its group. */
  filing(): Filing {
    const groups = this.groups().map(({ id, name, hidden }) => ({ id, name, hidden }));
    if (!isDeepStrictEqual(groups, this.filed.groups)) this.filed = { ...this.filed, version: this.filed.version + 1, groups };
    return this.filed;
  }

  /** Tells the open windows that something outside changed the list, such as a group hidden in Settings. */
  announce(): void {
    const answer = this.answer();
    this.told = JSON.stringify(answer);
    const { version } = this.filed;
    if (this.filing().version !== version) this.deps.refiled?.();
    this.deps.announce?.({ state: answer.finding.state });
  }

  /** To call on any news from the machines, the Inbox or the tools. Open windows hear of it when it changed the list. */
  noticed(): void {
    if (this.stopped) return;
    this.looking ??= setTimeout(() => {
      this.looking = undefined;
      if (JSON.stringify(this.answer()) !== this.told) this.announce();
    }, LOOK_AGAIN_MS).unref();
  }

  /** To call before the store closes. A read of the tools may still end after it. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.looking);
  }

  private configured() {
    return listContexts(this.deps.config.workspaces);
  }

  /** The groups of the settings file first, in its order, then those that were found or made. */
  private groups(): WorkGroup[] {
    const stored = this.saved.groups();
    const hidden = this.saved.hiddenGroups();
    const given = new Map(stored.map((group) => [group.id, group]));
    const configured = this.configured().map(({ id, label }) => ({ id, name: given.get(id)?.givenName ?? label, context: given.get(id)?.context ?? null }));
    const own = stored.flatMap(({ id, configured: named, foundName, givenName, context }) => {
      const name = givenName ?? foundName;
      return named || !name ? [] : [{ id, name, context }];
    });
    return [...configured, ...own].map((group) => ({
      ...group, hidden: hidden.has(group.id), loose: { tasks: 0, pullRequests: 0 },
    }));
  }

  private tools(): TrackerReading {
    const { workstreams: _rows, ...reading } = this.deps.tools.held();
    return reading;
  }

  private workstreams(): FoundWorkstream[] {
    return [];
  }

  private dismissed(): DismissedWorkstream[] {
    return [];
  }

  private finding(): WorkstreamsFinding {
    // One that went away after it sent its threads still has them in the list.
    const missing = this.deps.machines()
      .filter(({ state, arrived }) => state !== 'read' && state !== 'off' && !arrived).map(({ label }) => label);
    return { state: 'never', by: null, plan: null, reason: null, note: null, foundAt: null, missing };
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
