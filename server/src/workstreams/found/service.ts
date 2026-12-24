import type { Store } from '../../db.js';
import { listContexts } from '../../contexts/service.js';
import type { MachineThreadList } from '../../t3-host/aggregator.js';
import type {
  FoundWorkstream, FoundWorkstreamDetail, RuntimeConfig, WorkGroup, WorkGroupChange, WorkPlaceMove, WorkstreamChange,
  WorkstreamsAnswer, WorkstreamsChanged, WorkstreamsFinding, WorkstreamsFoundEvent,
} from '../../types.js';
import { FoundStore } from './store.js';

export interface FoundDependencies {
  store: Store;
  config: Pick<RuntimeConfig, 'workspaces'>;
  /** Every connected machine with how far its thread list is. */
  machines: () => readonly MachineThreadList[];
  /** Tells every open window that the list changed. */
  announce?: (event: WorkstreamsFoundEvent) => void;
}

/** Something the person asked about that another window, or a later look, took out of the list. */
export class NotListedError extends Error {
  readonly statusCode = 404;
}
const goneWorkstream = () => new NotListedError('This workstream is no longer in the list. Reload to see where it went.');
const gonePlace = () => new NotListedError('This repository or project is no longer in the list. Reload to see where it went.');
const goneGroup = () => new NotListedError('This group is no longer in the list. Reload to see the groups there are.');
const nothingToUndo = () => new NotListedError('This can no longer be taken back.');

/** Knows what the person is working on, and keeps what they changed about it. */
export class FoundWorkstreams {
  private readonly saved: FoundStore;

  constructor(private readonly deps: FoundDependencies) {
    this.saved = new FoundStore(deps.store);
  }

  answer(): WorkstreamsAnswer {
    return { groups: this.groups(), workstreams: this.workstreams(), finding: this.finding(), unsorted: 0 };
  }

  detail(id: string): FoundWorkstreamDetail {
    return { ...this.require(id), tasks: [], pullRequests: [] };
  }

  /** Looks again. It returns at once, and open windows hear how far it is. */
  find(): WorkstreamsChanged {
    return this.answer();
  }

  change(id: string, _change: WorkstreamChange): WorkstreamsChanged {
    this.require(id);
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

  changeGroup(id: string, { name, hidden }: WorkGroupChange): WorkstreamsChanged {
    if (!this.groups().some((group) => group.id === id)) throw goneGroup();
    this.deps.store.transaction(() => {
      if (name !== undefined) this.saved.nameGroup(id, name);
      if (hidden !== undefined) this.saved.hideGroup(id, hidden);
    });
    return this.changed();
  }

  /** The groups of the settings file first, in its order, then those that were found or made. */
  private groups(): WorkGroup[] {
    const stored = this.saved.groups();
    const hidden = this.saved.hiddenGroups();
    const given = new Map(stored.map((group) => [group.id, group.givenName]));
    const configured = listContexts(this.deps.config.workspaces).map(({ id, label }) => ({ id, name: given.get(id) ?? label }));
    const known = new Set(configured.map(({ id }) => id));
    const own = stored.flatMap(({ id, foundName, givenName }) => {
      const name = givenName ?? foundName;
      return known.has(id) || !name ? [] : [{ id, name }];
    });
    return [...configured, ...own].map((group) => ({ ...group, hidden: hidden.has(group.id) }));
  }

  private workstreams(): FoundWorkstream[] {
    return [];
  }

  private finding(): WorkstreamsFinding {
    const missing = this.deps.machines().filter(({ state }) => state !== 'read' && state !== 'off').map(({ label }) => label);
    return { state: 'never', by: null, plan: null, reason: null, note: null, foundAt: null, missing };
  }

  private require(id: string): FoundWorkstream {
    const row = this.workstreams().find((one) => one.id === id);
    if (!row) throw goneWorkstream();
    return row;
  }

  private changed(): WorkstreamsChanged {
    const answer = this.answer();
    this.deps.announce?.({ state: answer.finding.state });
    return answer;
  }
}
