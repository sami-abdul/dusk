import { apiFetch, assertMutationResult } from './api';
import type { ContextVisibilityState, ContextVisibilityUpdate, DashboardSnapshot } from './types';

export type ContextVisibilityResult = ContextVisibilityState & {
  ok: boolean;
  backgroundSyncNote: string;
  /** The whole app as it looks after the change. */
  snapshot: DashboardSnapshot;
};

export const contextsApi = {
  update: (change: ContextVisibilityUpdate) =>
    apiFetch<ContextVisibilityResult>('/api/settings/contexts', {
      method: 'PATCH',
      body: JSON.stringify(change),
    }).then(assertMutationResult),
};

/** Whether the server's state already shows this change. */
export function isVisibilityApplied(
  change: ContextVisibilityUpdate,
  state: ContextVisibilityState | undefined
): boolean {
  if (!state) return false;
  return state.contexts.every(({ contextId, hidden }) =>
    'contextId' in change
      ? contextId !== change.contextId || hidden === change.hidden
      : hidden === change.hiddenContextIds.includes(contextId)
  );
}

export function areAllContextsHidden({ contextVisibility }: DashboardSnapshot): boolean {
  return Boolean(contextVisibility?.contexts.length && contextVisibility.contexts.every((context) => context.hidden));
}

/** What the filter by workspace calls everything that is not hidden. */
export function allWorkspacesLabel(snapshot: DashboardSnapshot | null): string {
  if (!snapshot?.contextVisibility?.hiddenContextIds.length) return 'All';
  return areAllContextsHidden(snapshot) ? 'None visible' : 'All visible';
}
