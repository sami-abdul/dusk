import { isHostAlert } from '@dusk/shared/alerts';
import { withDueItems } from '../collectors/tracker-triage.js';
import { workspaceContextName } from '../config.js';
import type { Store } from '../db.js';
import type {
  ContextVisibilityEntry, ContextVisibilityState, ContextVisibilityUpdate, InboxCard, PreferenceRule, RuntimeConfig,
  TrackerItem, TrackerWorkstream, WorkspaceDefinition,
} from '../types.js';
import type { Filing } from '../workstreams/found/filing.js';
import { Grouping, type GroupOf, type GroupSources } from './grouping.js';
import { ContextStore } from './store.js';

export interface WorkContext {
  id: string;
  label: string;
  description: string | null;
  workspaceIds: string[];
}

/** Groups workspaces by the context they name. A workspace that names none is a context by itself. */
export function listContexts(workspaces: readonly WorkspaceDefinition[]): WorkContext[] {
  const members = new Map<string, WorkspaceDefinition[]>();
  for (const ws of workspaces) {
    const id = workspaceContextName(ws) ?? ws.id;
    members.set(id, [...(members.get(id) ?? []), ws]);
  }
  return Array.from(members, ([id, group]) => ({
    id,
    // A context can be named after another workspace's id. That workspace then lends its label.
    label: group.find((ws) => workspaceContextName(ws) === null)?.label ?? id,
    description: group.length > 1 ? null : (group[0].description ?? null),
    workspaceIds: [...new Set(group.map((ws) => ws.id))],
  }));
}

/** Whether something stands in one of the hidden groups. What stands in no group is always shown. */
export function isHidden({ groupId }: { groupId?: string | null }, hiddenGroups: ReadonlySet<string>): boolean {
  return Boolean(groupId && hiddenGroups.has(groupId));
}

export function outsideHidden<T extends { groupId?: string | null }>(rows: readonly T[], hiddenGroups: ReadonlySet<string>): T[] {
  return rows.filter((row) => !isHidden(row, hiddenGroups));
}

/**
 * Drops hidden groups' cards, except host alerts: a broken connector, an expired sign-in or a machine to pair again.
 * Those are filed under a group only because every card needs a workspace, and the background work of every group
 * depends on them, so they stay in view, in no group.
 */
export function cardsForView(cards: readonly InboxCard[], hiddenGroups: ReadonlySet<string>): InboxCard[] {
  return cards.flatMap((card) => {
    if (!isHidden(card, hiddenGroups)) return [card];
    return isHostAlert(card) ? [{ ...card, groupId: null }] : [];
  });
}

/** The due tasks that a card counts, and those of them that the app shows: the ones of no hidden group. */
function tasksOn({ metadata, taskGroups = {} }: InboxCard, hiddenGroups: ReadonlySet<string>) {
  const all = Array.isArray(metadata.trackerItemIds) ? metadata.trackerItemIds.map(String) : [];
  return { all, shown: all.filter((id) => !isHidden({ groupId: taskGroups[id] }, hiddenGroups)) };
}

/**
 * A card that counts due tasks, as the app shows it: without the tasks of hidden groups, also those that are done by
 * now. Null when each of its tasks is hidden.
 */
export function dueCardForView(
  card: InboxCard, tasks: ReadonlyMap<string, TrackerItem>, hiddenGroups: ReadonlySet<string>, rules: PreferenceRule[]
): InboxCard | null {
  const { all, shown } = tasksOn(card, hiddenGroups);
  if (shown.length === all.length) return card;
  if (shown.length === 0) return null;
  return {
    ...withDueItems(card, shown, shown.flatMap((id) => tasks.get(id) ?? []), rules),
    taskGroups: Object.fromEntries(Object.entries(card.taskGroups ?? {}).filter(([id]) => shown.includes(id))),
  };
}

class UnknownGroupError extends Error {
  readonly statusCode = 400;
  constructor() {
    super('That group is not there any more. Reload the page.');
  }
}

/** The groups of the settings file alone, where nothing says more. */
const settingsOnly = (config: Pick<RuntimeConfig, 'workspaces'>) => (): GroupSources => ({
  list: (): Filing => ({
    version: 0, groups: listContexts(config.workspaces).map(({ id, label }) => ({ id, name: label, hidden: false })), went: {},
    groupOf: () => null, groupOfPlace: () => null,
  }),
  routeOf: () => ({ mode: 'all', workspaceIds: [], updatedAt: null }),
});

/**
 * Knows the groups, which one everything stands in, and what the app shows of them. Collectors, sync passes and
 * automation never ask it what is hidden, which is what keeps a hidden group's background work running.
 */
export class ContextService {
  private readonly saved: ContextStore;
  private readonly grouping: Grouping;
  private settings: { workspaces: readonly WorkspaceDefinition[]; contextOf: ReadonlyMap<string, string> } | null = null;

  constructor(
    private readonly store: Store,
    private readonly config: Pick<RuntimeConfig, 'workspaces' | 't3EnvironmentId'>,
    sources: () => GroupSources | null = settingsOnly(config)
  ) {
    this.saved = new ContextStore(store);
    this.grouping = new Grouping(store, config, sources, (workspace) => this.contextOf(workspace), () => this.alertsBy());
  }

  getState(): ContextVisibilityState {
    const groups = this.groups();
    const flags = this.saved.read();
    const active = this.saved.countActiveItems();
    const contexts = groups.map(({ id, name, description, workspaceIds }): ContextVisibilityEntry => ({
      contextId: id,
      label: name,
      description,
      workspaceIds,
      hidden: flags.get(id)?.hidden ?? false,
      backgroundSyncActive: true,
      activeItemCount: active.get(id) ?? 0,
      updatedAt: flags.get(id)?.updatedAt ?? null,
    }));
    const hidden = contexts.filter((context) => context.hidden);
    return {
      contexts,
      hiddenContextIds: hidden.map((context) => context.contextId),
      hiddenWorkspaceIds: hidden.flatMap((context) => context.workspaceIds),
      movedGroups: this.grouping.moved(),
    };
  }

  /** The hidden groups, also one that is not in the list at the moment. */
  hiddenGroups(): ReadonlySet<string> {
    this.grouping.current();
    return new Set([...this.saved.read()].filter(([, flag]) => flag.hidden).map(([id]) => id));
  }

  /** Says in which group something stands that is not stored, by the list as it is now. */
  groupOf(): GroupOf {
    return this.grouping.now();
  }

  /** The person chose other groups for what comes in from an account. */
  rerouted(): void {
    this.grouping.rerouted();
  }

  /** Saves the change. Rejects the whole request if it names a group that is not in the list. */
  update(change: ContextVisibilityUpdate): void {
    const known = this.requireKnown('contextId' in change ? [change.contextId] : change.hiddenContextIds);
    this.saved.write(
      'contextId' in change
        ? new Map([[change.contextId, change.hidden]])
        : new Map(known.map((id) => [id, change.hiddenContextIds.includes(id)]))
    );
  }

  /**
   * Takes the due tasks of hidden groups off a card that the person is done with. They saw none of them on it, and what
   * is not on it comes up once its group is shown. Returns the card as it is then.
   */
  dropHiddenTasks(card: InboxCard): InboxCard {
    const { all, shown } = tasksOn(card, this.hiddenGroups());
    if (shown.length === 0 || shown.length === all.length) return card;
    this.store.keepTrackerItems(card.id, shown);
    return this.store.getCardById(card.id)!;
  }

  /**
   * The group in which the person sees a card. One of due tasks of several groups stands in none, and they see it under
   * the group of each task that is shown, so the first of those counts for it.
   */
  groupSeen(card: InboxCard): string | null {
    const { shown } = tasksOn(card, this.hiddenGroups());
    return card.groupId ?? shown.map((id) => card.taskGroups?.[id]).find(Boolean) ?? null;
  }

  /** The groups in the order of the page, each with the workspaces of the settings file it is made of. */
  private groups() {
    const contexts = new Map(listContexts(this.config.workspaces).map((context) => [context.id, context]));
    const groups = this.grouping.current()?.groups ?? Array.from(contexts.values(), ({ id, label }) => ({ id, name: label }));
    return groups.map(({ id, name }) => {
      const { description = null, workspaceIds = [] } = contexts.get(id) ?? {};
      return { id, name, description, workspaceIds };
    });
  }

  private contextOf(workspace: string): string | null {
    const { workspaces } = this.config;
    if (this.settings?.workspaces !== workspaces) {
      this.settings = { workspaces, contextOf: new Map(listContexts(workspaces).flatMap(({ id, workspaceIds }) => workspaceIds.map((ws) => [ws, id]))) };
    }
    return this.settings.contextOf.get(workspace) ?? null;
  }

  private requireKnown(named: readonly string[]): string[] {
    const known = this.groups().map(({ id }) => id);
    if (named.some((id) => !known.includes(id))) throw new UnknownGroupError();
    return known;
  }

  /** Files a workstream under a context. Null goes back to the one its workspace belongs to. */
  assignWorkstream(workstreamId: string, contextId: string | null): void {
    if (contextId !== null) this.requireKnown([contextId]);
    this.saved.writeAssignment(workstreamId, contextId);
  }

  /** Adds each workstream's context: the one picked for it, or else its workspace's. */
  placeWorkstreams<T extends Pick<TrackerWorkstream, 'id' | 'workspaceId' | 'workspaceLabel'>>(rows: readonly T[]) {
    const groups = this.groups();
    const picked = this.saved.readAssignments();
    return rows.map((row) => {
      // A picked context can leave workspaces.json. Its workstreams wait in their own until it is back.
      const group = groups.find(({ id }) => id === picked.get(row.id)) ??
        groups.find(({ workspaceIds }) => workspaceIds.includes(row.workspaceId));
      return { ...row, contextId: group?.id ?? row.workspaceId, contextLabel: group?.name ?? row.workspaceLabel };
    });
  }

  /**
   * Which cards may alert the operator. A hidden group stays quiet, and showing it again does not
   * alert for everything that arrived in the meantime. Host alerts always go out.
   */
  pushFilter(): (card: InboxCard) => boolean {
    this.grouping.current();
    return this.alertsBy();
  }

  private alertsBy(): (card: InboxCard) => boolean {
    const flags = this.saved.read();
    return (card) => {
      const flag = card.groupId ? flags.get(card.groupId) : undefined;
      if (!flag || isHostAlert(card)) return true;
      return !flag.hidden && !(Date.parse(card.askCreatedAt) < Date.parse(flag.updatedAt));
    };
  }
}
