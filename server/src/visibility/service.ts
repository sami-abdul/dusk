import type { EnvironmentSource } from '@dusk/shared/types';
import { workspaceVentureName } from '../config.js';
import type { Store } from '../db.js';
import type {
  InboxCard, RuntimeConfig, VentureVisibilityState, VentureVisibilityUpdate, WorkspaceDefinition,
} from '../types.js';
import { VentureVisibilityStore } from './store.js';

export interface Venture {
  id: string;
  label: string;
  description: string | null;
  workspaceIds: string[];
}

/** Groups workspaces by the venture they name. A workspace that names none is a venture by itself. */
export function listVentures(workspaces: readonly WorkspaceDefinition[]): Venture[] {
  const members = new Map<string, WorkspaceDefinition[]>();
  for (const ws of workspaces) {
    const id = workspaceVentureName(ws) ?? ws.id;
    members.set(id, [...(members.get(id) ?? []), ws]);
  }
  return Array.from(members, ([id, group]) => ({
    id,
    // A venture can be named after another workspace's id. That workspace then lends its label.
    label: group.find((ws) => workspaceVentureName(ws) === null)?.label ?? id,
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

/** A card about the host and not about a venture's work: a broken connector, an expired sign-in or a machine to pair again. */
export function isHostAlert(card: InboxCard): boolean {
  return card.source === 'health' || (card.metadata.environment as EnvironmentSource | undefined)?.signIn === true;
}

/**
 * Drops hidden ventures' cards, except host alerts. Those are filed under a workspace only because
 * every card needs one, and the background work of every venture depends on them, so they move to a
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

export class UnknownVentureError extends Error {}

/**
 * Decides what the app shows. Collectors, sync passes and automation never ask it anything, which
 * is what keeps a hidden venture's background work running.
 */
export class VentureVisibilityService {
  private readonly flags: VentureVisibilityStore;

  constructor(
    store: Store,
    private readonly config: Pick<RuntimeConfig, 'workspaces'>
  ) {
    this.flags = new VentureVisibilityStore(store);
  }

  getState(): VentureVisibilityState {
    const flags = this.flags.read();
    const active = this.flags.countActiveItems();
    const ventures = listVentures(this.config.workspaces).map((venture) => ({
      ventureId: venture.id,
      label: venture.label,
      description: venture.description,
      workspaceIds: venture.workspaceIds,
      hidden: flags.get(venture.id)?.hidden ?? false,
      backgroundSyncActive: true as const,
      activeItemCount: venture.workspaceIds.reduce((sum, id) => sum + (active.get(id) ?? 0), 0),
      updatedAt: flags.get(venture.id)?.updatedAt ?? null,
    }));
    const hidden = ventures.filter((venture) => venture.hidden);
    return {
      ventures,
      hiddenVentureIds: hidden.map((venture) => venture.ventureId),
      hiddenWorkspaceIds: hidden.flatMap((venture) => venture.workspaceIds),
    };
  }

  /** Saves the change. Rejects the whole request if it names a venture that is not configured. */
  update(change: VentureVisibilityUpdate): void {
    const known = listVentures(this.config.workspaces).map((venture) => venture.id);
    const named = 'ventureId' in change ? [change.ventureId] : change.hiddenVentureIds;
    const unknown = named.find((id) => !known.includes(id));
    if (unknown !== undefined) throw new UnknownVentureError(`Unknown venture: ${unknown}`);
    this.flags.write(
      'ventureId' in change
        ? new Map([[change.ventureId, change.hidden]])
        : new Map(known.map((id) => [id, change.hiddenVentureIds.includes(id)]))
    );
  }

  /**
   * Which cards may alert the operator. A hidden venture stays quiet, and showing it again does not
   * alert for everything that arrived in the meantime. Host alerts always go out.
   */
  pushFilter(): (card: InboxCard) => boolean {
    const byWorkspace = new Map(
      this.getState().ventures.flatMap((venture) => venture.workspaceIds.map((id) => [id, venture] as const))
    );
    return (card) => {
      const venture = byWorkspace.get(card.workspace);
      if (!venture?.updatedAt || isHostAlert(card)) return true;
      return !venture.hidden && !(Date.parse(card.askCreatedAt) < Date.parse(venture.updatedAt));
    };
  }
}
