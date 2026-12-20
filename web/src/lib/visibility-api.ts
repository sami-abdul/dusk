import { apiFetch, assertMutationResult } from './api';
import type { DashboardSnapshot, VentureVisibilityState, VentureVisibilityUpdate } from './types';

export type VentureVisibilityResult = VentureVisibilityState & {
  ok: boolean;
  backgroundSyncNote: string;
  /** The whole app as it looks after the change. */
  snapshot: DashboardSnapshot;
};

export const visibilityApi = {
  update: (change: VentureVisibilityUpdate) =>
    apiFetch<VentureVisibilityResult>('/api/settings/ventures', {
      method: 'PATCH',
      body: JSON.stringify(change),
    }).then(assertMutationResult),
};

/** Whether the server's state already shows this change. */
export function isVisibilityApplied(
  change: VentureVisibilityUpdate,
  state: VentureVisibilityState | undefined
): boolean {
  if (!state) return false;
  return state.ventures.every(({ ventureId, hidden }) =>
    'ventureId' in change
      ? ventureId !== change.ventureId || hidden === change.hidden
      : hidden === change.hiddenVentureIds.includes(ventureId)
  );
}

export function areAllVenturesHidden({ ventureVisibility }: DashboardSnapshot): boolean {
  return Boolean(ventureVisibility?.ventures.length && ventureVisibility.ventures.every((venture) => venture.hidden));
}
