import {
  normalizeClusterLabel,
  type ScanPreviewResult,
  type WorkspaceCluster,
  type WorkspaceClusterOverride,
} from './onboarding-types';

/** The import screen's rules: the scan it shows, and workspace renames and merges. */

export interface ScanState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  result: ScanPreviewResult | null;
  error: string | null;
  /** The last read failed, so `result` is what the one before it found, if there was one. */
  stale?: boolean;
}

export const idleScan: ScanState = { status: 'idle', result: null, error: null };

export const CLUSTER_LABEL_MAX = 40;
export const MAX_OVERRIDES = 100;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** A workspace name as the server stores it, or null when nothing usable is left. */
export function cleanClusterLabel(value: string): string | null {
  const label = normalizeClusterLabel(value).slice(0, CLUSTER_LABEL_MAX).trim();
  if (!label || CONTROL_CHARS.test(label)) return null;
  return label;
}

function upsert(
  overrides: readonly WorkspaceClusterOverride[],
  clusterId: string,
  change: (prev: WorkspaceClusterOverride) => WorkspaceClusterOverride
): WorkspaceClusterOverride[] {
  const index = overrides.findIndex((o) => o.clusterId === clusterId);
  const next = change(index >= 0 ? overrides[index] : { clusterId });
  const keep = Boolean(next.label || next.mergeInto);
  const copy = [...overrides];
  if (index < 0) {
    if (keep && copy.length < MAX_OVERRIDES) copy.push(next);
    return copy;
  }
  if (keep) copy[index] = next;
  else copy.splice(index, 1);
  return copy;
}

/** Renames a workspace. A blank name, or the suggested one, drops the rename. */
export function renameCluster(
  overrides: readonly WorkspaceClusterOverride[],
  cluster: Pick<WorkspaceCluster, 'id' | 'suggestedLabel'>,
  value: string
): WorkspaceClusterOverride[] {
  const label = cleanClusterLabel(value);
  return upsert(overrides, cluster.id, (prev) => {
    const next: WorkspaceClusterOverride = { clusterId: cluster.id };
    if (label && label !== cluster.suggestedLabel) next.label = label;
    if (prev.mergeInto) next.mergeInto = prev.mergeInto;
    return next;
  });
}

function mergeTarget(overrides: readonly WorkspaceClusterOverride[], id: string): string | undefined {
  return overrides.find((o) => o.clusterId === id)?.mergeInto;
}

/** Folds one workspace into another. A merge into itself or one that would loop is ignored. */
export function mergeCluster(
  overrides: readonly WorkspaceClusterOverride[],
  sourceId: string,
  targetId: string
): WorkspaceClusterOverride[] {
  if (sourceId === targetId) return [...overrides];
  const seen = new Set<string>();
  for (let cursor: string | undefined = targetId; cursor && !seen.has(cursor); cursor = mergeTarget(overrides, cursor)) {
    if (cursor === sourceId) return [...overrides];
    seen.add(cursor);
  }
  return upsert(overrides, sourceId, (prev) => ({ ...prev, mergeInto: targetId }));
}

/** Undoes every merge that ends in `targetId`, keeping renames. */
export function splitCluster(overrides: readonly WorkspaceClusterOverride[], targetId: string): WorkspaceClusterOverride[] {
  const endsAt = (id: string): string => {
    const seen = new Set<string>([id]);
    let cursor = id;
    for (let next = mergeTarget(overrides, cursor); next && !seen.has(next); next = mergeTarget(overrides, cursor)) {
      seen.add(next);
      cursor = next;
    }
    return cursor;
  };
  return overrides.flatMap((o) => {
    if (!o.mergeInto || endsAt(o.clusterId) !== targetId) return [o];
    return o.label ? [{ clusterId: o.clusterId, label: o.label }] : [];
  });
}

/**
 * The workspaces tile's subtitle. The names are listed below the tiles, so the tile says what the
 * groups are rather than squeezing one name in.
 */
export function clusterSummary(clusters: readonly WorkspaceCluster[]): string {
  if (clusters.length === 0) return 'None yet';
  return clusters.length === 1 ? 'Rename it below' : 'Rename or merge below';
}
