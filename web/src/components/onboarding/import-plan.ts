import {
  normalizeClusterLabel,
  type MaintenanceModelCandidate,
  type MaintenanceModelConfig,
  type ScanPreviewResult,
  type WorkspaceCluster,
  type WorkspaceClusterOverride,
} from './onboarding-types';

/** Screen 3's rules: workspace renames and merges, and the maintenance model choice. */

export interface ScanState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  result: ScanPreviewResult | null;
  error: string | null;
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

export function candidateChoice(candidate: MaintenanceModelCandidate): MaintenanceModelConfig {
  return {
    rulesOnly: false,
    providerInstanceId: candidate.providerInstanceId,
    model: candidate.recommendedModel,
    effort: candidate.recommendedEffort,
  };
}

export function sameChoice(a: MaintenanceModelConfig | null, b: MaintenanceModelConfig | null): boolean {
  if (!a || !b) return a === b;
  if (a.rulesOnly || b.rulesOnly) return a.rulesOnly === b.rulesOnly;
  return a.providerInstanceId === b.providerInstanceId && a.model === b.model && a.effort === b.effort;
}

export function chosenCandidate(
  choice: MaintenanceModelConfig | null,
  candidates: readonly MaintenanceModelCandidate[]
): MaintenanceModelCandidate | null {
  if (!choice || choice.rulesOnly) return null;
  return candidates.find((c) => c.providerInstanceId === choice.providerInstanceId) ?? null;
}

/** Subscriptions the picker shows before "more plans". */
export const MODEL_ROWS = 3;

/**
 * The order the picker lists subscriptions in: the smart default first, then healthy ones by
 * quota left, then the rest by quota left. Ties keep T3's own order.
 */
export function rankCandidates(
  candidates: readonly MaintenanceModelCandidate[],
  smartDefault: MaintenanceModelConfig
): MaintenanceModelCandidate[] {
  const preferred = smartDefault.rulesOnly ? null : smartDefault.providerInstanceId;
  const score = (c: MaintenanceModelCandidate) =>
    (c.providerInstanceId === preferred ? 2_000 : 0) + (c.quota.healthy ? 1_000 : 0) + (c.quota.headroomPct ?? -1);
  return candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => score(b.candidate) - score(a.candidate) || a.index - b.index)
    .map(({ candidate }) => candidate);
}

/** The rows on show: the first few, plus the chosen one when it sits further down. */
export function visibleCandidates(
  ranked: readonly MaintenanceModelCandidate[],
  chosen: MaintenanceModelCandidate | null,
  showAll: boolean
): MaintenanceModelCandidate[] {
  if (showAll) return [...ranked];
  return ranked.filter((c, i) => i < MODEL_ROWS || c === chosen);
}

/** The pill beside each subscription: headroom left in its tightest quota window. */
export function quotaBadge(candidate: MaintenanceModelCandidate): { tone: 'ok' | 'high' | 'urgent' | undefined; text: string } {
  const { quota } = candidate;
  if (quota.exhausted) return { tone: 'urgent', text: 'Out of quota' };
  if (quota.headroomPct === null) return { tone: quota.healthy ? 'ok' : undefined, text: quota.healthy ? 'Healthy' : 'Quota unknown' };
  const pct = `${Math.round(quota.headroomPct)}%`;
  return quota.healthy ? { tone: 'ok', text: `Healthy · ${pct}` } : { tone: 'high', text: `Low · ${pct}` };
}

/**
 * Turning rules-only off goes back to the last model picked here, then the smart default, then
 * the healthiest subscription. With no subscription able to run it, rules-only stays on.
 */
export function leaveRulesOnly(
  remembered: MaintenanceModelConfig | null,
  smartDefault: MaintenanceModelConfig,
  candidates: readonly MaintenanceModelCandidate[]
): MaintenanceModelConfig {
  for (const option of [remembered, smartDefault]) {
    if (option && !option.rulesOnly && chosenCandidate(option, candidates)) return option;
  }
  const pick = candidates.find((c) => c.quota.healthy) ?? candidates[0];
  return pick ? candidateChoice(pick) : { rulesOnly: true };
}

export function withModel(choice: MaintenanceModelConfig, model: string): MaintenanceModelConfig {
  return choice.rulesOnly ? choice : { ...choice, model };
}

export function withEffort(choice: MaintenanceModelConfig, effort: string | null): MaintenanceModelConfig {
  return choice.rulesOnly ? choice : { ...choice, effort };
}

/** "Payments API +2" for the workspaces tile, which has room for one name. */
export function clusterSummary(clusters: readonly WorkspaceCluster[]): string {
  if (clusters.length === 0) return 'None yet';
  const more = clusters.length - 1;
  return more > 0 ? `${clusters[0].label} +${more}` : clusters[0].label;
}
