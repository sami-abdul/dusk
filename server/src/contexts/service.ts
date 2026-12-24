import { BRAND } from '@dusk/shared/brand';
import type { EnvironmentSource } from '@dusk/shared/types';
import { workspaceContextName } from '../config.js';
import type { Store } from '../db.js';
import type {
  ContextVisibilityState, ContextVisibilityUpdate, InboxCard, RuntimeConfig, TrackerWorkstream, WorkspaceDefinition,
} from '../types.js';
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
    description:
      group.length > 1 ? group.map((ws) => ws.label).join(', ') : (group[0].description ?? null),
    workspaceIds: [...new Set(group.map((ws) => ws.id))],
  }));
}

export function isWorkspaceHidden(workspaceId: string, hiddenWorkspaceIds: ReadonlySet<string>): boolean {
  return hiddenWorkspaceIds.has(workspaceId);
}

export function filterItemsByVisibleWorkspaces<T extends { workspace: string }>(
  items: T[],
  hiddenWorkspaceIds: ReadonlySet<string>
): T[] {
  return items.filter((item) => !isWorkspaceHidden(item.workspace, hiddenWorkspaceIds));
}

/** A card about the host and not about a context's work: a broken connector, an expired sign-in or a machine to pair again. */
export function isHostAlert(card: InboxCard): boolean {
  return card.source === 'health' || (card.metadata.environment as EnvironmentSource | undefined)?.signIn === true;
}

/**
 * Drops hidden contexts' cards, except host alerts. Those are filed under a workspace only because
 * every card needs one, and the background work of every context depends on them, so they move to a
 * visible workspace. If none is left, Health and Connections list them.
 */
export function filterCardsForView(
  cards: InboxCard[],
  hiddenWorkspaceIds: ReadonlySet<string>,
  visibleWorkspaceId: string | undefined
): InboxCard[] {
  return cards.flatMap((card) => {
    if (!isWorkspaceHidden(card.workspace, hiddenWorkspaceIds)) return [card];
    return isHostAlert(card) && visibleWorkspaceId ? [{ ...card, workspace: visibleWorkspaceId }] : [];
  });
}

class UnknownContextError extends Error {
  readonly statusCode = 400;
  constructor(id: string) {
    super(`${BRAND.name} has no workspace "${id}" any more. Reload the page.`);
  }
}

/**
 * Knows the contexts and decides what the app shows. Collectors, sync passes and automation never ask
 * it anything, which is what keeps a hidden context's background work running.
 */
export class ContextService {
  private readonly saved: ContextStore;

  constructor(
    store: Store,
    private readonly config: Pick<RuntimeConfig, 'workspaces'>
  ) {
    this.saved = new ContextStore(store);
  }

  getState(): ContextVisibilityState {
    const flags = this.saved.read();
    const active = this.saved.countActiveItems();
    const contexts = listContexts(this.config.workspaces).map((context) => ({
      contextId: context.id,
      label: context.label,
      description: context.description,
      workspaceIds: context.workspaceIds,
      hidden: flags.get(context.id)?.hidden ?? false,
      backgroundSyncActive: true as const,
      activeItemCount: context.workspaceIds.reduce((sum, id) => sum + (active.get(id) ?? 0), 0),
      updatedAt: flags.get(context.id)?.updatedAt ?? null,
    }));
    const hidden = contexts.filter((context) => context.hidden);
    return {
      contexts,
      hiddenContextIds: hidden.map((context) => context.contextId),
      hiddenWorkspaceIds: hidden.flatMap((context) => context.workspaceIds),
    };
  }

  /** Saves the change. Rejects the whole request if it names a context that is not configured. */
  update(change: ContextVisibilityUpdate): void {
    const known = this.requireKnown('contextId' in change ? [change.contextId] : change.hiddenContextIds);
    this.saved.write(
      'contextId' in change
        ? new Map([[change.contextId, change.hidden]])
        : new Map(known.map((id) => [id, change.hiddenContextIds.includes(id)]))
    );
  }

  private requireKnown(named: readonly string[]): string[] {
    const known = listContexts(this.config.workspaces).map((context) => context.id);
    const unknown = named.find((id) => !known.includes(id));
    if (unknown !== undefined) throw new UnknownContextError(unknown);
    return known;
  }

  /** Files a workstream under a context. Null goes back to the one its workspace belongs to. */
  assignWorkstream(workstreamId: string, contextId: string | null): void {
    if (contextId !== null) this.requireKnown([contextId]);
    this.saved.writeAssignment(workstreamId, contextId);
  }

  /** Adds each workstream's context: the one picked for it, or else its workspace's. */
  placeWorkstreams<T extends Pick<TrackerWorkstream, 'id' | 'workspaceId' | 'workspaceLabel'>>(rows: readonly T[]) {
    const contexts = listContexts(this.config.workspaces);
    const picked = this.saved.readAssignments();
    return rows.map((row) => {
      // A picked context can leave workspaces.json. Its workstreams wait in their own until it is back.
      const context = contexts.find(({ id }) => id === picked.get(row.id)) ??
        contexts.find(({ workspaceIds }) => workspaceIds.includes(row.workspaceId));
      return { ...row, contextId: context?.id ?? row.workspaceId, contextLabel: context?.label ?? row.workspaceLabel };
    });
  }

  /**
   * Which cards may alert the operator. A hidden context stays quiet, and showing it again does not
   * alert for everything that arrived in the meantime. Host alerts always go out.
   */
  pushFilter(): (card: InboxCard) => boolean {
    const byWorkspace = new Map(
      this.getState().contexts.flatMap((context) => context.workspaceIds.map((id) => [id, context] as const))
    );
    return (card) => {
      const context = byWorkspace.get(card.workspace);
      if (!context?.updatedAt || isHostAlert(card)) return true;
      return !context.hidden && !(Date.parse(card.askCreatedAt) < Date.parse(context.updatedAt));
    };
  }
}
