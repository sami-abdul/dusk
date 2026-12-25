import { groupOf, type Grouped } from '@dusk/shared/groups';
import type { ContextVisibilityEntry, ContextVisibilityState, DashboardSnapshot } from './types';

/**
 * The groups of the Workstreams page, as the filter, the lists and Settings show them. The server says which there are
 * and in which one everything stands. Nothing here decides that again.
 */

type Snapshot = Pick<DashboardSnapshot, 'contextVisibility' | 'workspaces'>;
export type Groups = Pick<ContextVisibilityState, 'contexts' | 'movedGroups'>;

/** Every group in the order of the page, hidden ones too. A server that sends none has its workspaces. */
export function readGroups({ contextVisibility, workspaces }: Snapshot): Groups {
  return contextVisibility ?? {
    contexts: workspaces.map(({ id, label, description = null }) => ({
      contextId: id, label, description, workspaceIds: [id], hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null,
    })),
  };
}

export const shownGroups = (snapshot: Snapshot): ContextVisibilityEntry[] => readGroups(snapshot).contexts.filter(({ hidden }) => !hidden);

/**
 * The group that a stored ID stands for by now: itself, the one its work went to, or the one a workspace is in. A
 * workspace is what was stored before there were groups.
 */
export function groupByNow({ contexts, movedGroups = {} }: Groups, id: string): ContextVisibilityEntry | undefined {
  const named = (group: string | undefined) => contexts.find(({ contextId }) => contextId === group);
  return named(id) ?? named(movedGroups[id]) ?? contexts.find(({ workspaceIds }) => workspaceIds.includes(id));
}

/** What the filter shows by now of what was chosen: one group, or `all` when it is gone, hidden or the only one there is. */
export function resolveFilter(chosen: string, snapshot: Snapshot | null): string {
  if (chosen === 'all' || !snapshot) return chosen;
  const group = groupByNow(readGroups(snapshot), chosen);
  return group && !group.hidden && shownGroups(snapshot).length > 1 ? group.contextId : 'all';
}

/** Says where rows of a list that mixes groups stand. Null for what stands in none, and while there is only one group. */
export function groupNamer(snapshot: Snapshot): (...rows: Grouped[]) => string | null {
  const groups = shownGroups(snapshot);
  if (groups.length < 2) return () => null;
  const names = new Map(groups.map(({ contextId, label }) => [contextId, label]));
  return (...rows) => [...new Set(rows.map(groupOf))].flatMap((id) => (id && names.get(id)) || []).join(', ') || null;
}
