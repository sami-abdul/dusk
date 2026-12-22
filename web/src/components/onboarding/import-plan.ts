import {
  normalizeClusterLabel,
  type MaintenanceConsent,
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
    providerInstanceId: candidate.providerInstanceId,
    model: candidate.recommendedModel,
    effort: candidate.recommendedEffort,
  };
}

export function sameChoice(a: MaintenanceModelConfig | null, b: MaintenanceModelConfig | null): boolean {
  if (!a || !b) return a === b;
  return a.providerInstanceId === b.providerInstanceId && a.model === b.model && a.effort === b.effort;
}

export function chosenCandidate(
  choice: MaintenanceModelConfig | null,
  candidates: readonly MaintenanceModelCandidate[]
): MaintenanceModelCandidate | null {
  if (!choice) return null;
  return candidates.find((c) => c.providerInstanceId === choice.providerInstanceId) ?? null;
}

/**
 * The plan the import step shows in its fixed foot, by the Import button, with the sentence on what
 * tidying sends: only from a finished scan, never while it is still reading, and only a plan the scan
 * lists. Leaving the step by its button is consent to exactly this plan under `profile`, the T3
 * profile the scan read it under. Null when nothing is shown there, so nothing is agreed to.
 */
export function planOnScreen(
  scan: ScanState,
  choice: MaintenanceModelConfig | null
): { candidate: MaintenanceModelCandidate; consent: MaintenanceConsent } | null {
  const result = scan.status === 'ready' ? scan.result : null;
  if (!result || result.connecting || !choice) return null;
  const candidate = chosenCandidate(choice, result.maintenance.candidates);
  if (!candidate) return null;
  // A model or effort kept from an earlier pass that this scan no longer offers is not a listed plan.
  const modelListed = candidate.models.length === 0 || candidate.models.some((m) => m.id === choice.model);
  const effortListed = choice.effort === null || candidate.effortChoices.length === 0 ||
    candidate.effortChoices.some((e) => e.value === choice.effort);
  if (!modelListed || !effortListed) return null;
  return { candidate, consent: { plan: choice, profile: result.maintenance.profile } };
}

/** The plan Enter would agree to on step 3, keyed exactly as its consent is, or null with none on offer. */
export function planKey(scan: ScanState, choice: MaintenanceModelConfig | null): string | null {
  const consent = planOnScreen(scan, choice)?.consent;
  return consent ? JSON.stringify(consent) : null;
}

type Box = { top: number; bottom: number; left: number; right: number; height: number; width: number };
type Measured = { getBoundingClientRect(): Box; parentElement: Measured | null };

/** Scroll offsets round to whole device pixels, so a box scrolled flush with an edge can sit a fraction past it. */
const EDGE_SLACK = 1;

/** Fully inside the window and inside every ancestor that clips what it holds. */
function fullyVisible(el: Measured, win: { innerHeight: number; innerWidth: number; getComputedStyle?: (el: never) => { overflowX: string; overflowY: string } }): boolean {
  const box = el.getBoundingClientRect();
  if (box.height <= 0 || box.width <= 0) return false;
  let top = 0, left = 0, bottom = win.innerHeight, right = win.innerWidth;
  for (let up = el.parentElement; up; up = up.parentElement) {
    const style = win.getComputedStyle?.(up as never);
    if (!style || (style.overflowX === 'visible' && style.overflowY === 'visible')) continue;
    const clip = up.getBoundingClientRect();
    top = Math.max(top, clip.top); left = Math.max(left, clip.left);
    bottom = Math.min(bottom, clip.bottom); right = Math.min(right, clip.right);
  }
  return box.top >= top - EDGE_SLACK && box.bottom <= bottom + EDGE_SLACK &&
    box.left >= left - EDGE_SLACK && box.right <= right + EDGE_SLACK;
}

/**
 * Whether the import foot's sentence on what tidying sends and its Import button are both fully on
 * screen, measured now. When they are not, `reveal` scrolls the foot into view, puts focus on Import
 * and says whether both now fit; false means this window can never show them together, and a foot
 * not mounted yet counts as fitting, so the next press measures again. `mounted` is false while the
 * step is still animating in and the sentence is not on the page at all. Null where there is no page
 * to measure.
 */
export function importFootInView(): { mounted: boolean; inView: boolean; reveal: () => boolean } | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  const sends = document.querySelector('[data-onb-tidy-sends]') as unknown as (Measured & { closest?: (s: string) => unknown }) | null;
  const button = document.querySelector('[data-onb-continue]') as unknown as (Measured & { focus?: (o?: object) => void }) | null;
  const measure = () => Boolean(sends && button && fullyVisible(sends, window as never) && fullyVisible(button, window as never));
  return {
    mounted: Boolean(sends && button),
    inView: measure(),
    reveal: () => {
      // Not mounted yet, as while the step animates in, when the button found may be the last step's:
      // touch nothing, and since nothing says it can never fit, the next press measures again.
      if (!sends || !button) return true;
      const foot = (sends.closest?.('.onb-float-foot') ?? button) as { scrollIntoView?: (o?: object) => void } | null;
      foot?.scrollIntoView?.({ block: 'end' });
      button.focus?.({ preventScroll: true });
      return measure();
    },
  };
}

/**
 * The order the picker lists every subscription in: the smart default first, then the server's own
 * order, which is the order tidying would try them.
 */
export function rankCandidates(
  candidates: readonly MaintenanceModelCandidate[],
  smartDefault: MaintenanceModelConfig | null
): MaintenanceModelCandidate[] {
  const preferred = smartDefault?.providerInstanceId;
  const first = candidates.filter((c) => c.providerInstanceId === preferred);
  return [...first, ...candidates.filter((c) => c.providerInstanceId !== preferred)];
}

/** Below this much room a plan still serves, but shows as low. Matches the server's planner. */
export const LOW_ROOM_PCT = 25;

/**
 * The pill beside each subscription: the room left in its tightest window, or, when there are no
 * numbers, the plain reason T3 or the planner gave. A plan with no numbers is never called out of room.
 */
export function quotaBadge(candidate: MaintenanceModelCandidate): { tone: 'ok' | 'high' | 'urgent' | undefined; text: string } {
  const { quota } = candidate;
  if (quota.exhausted) return { tone: 'urgent', text: 'Out of room' };
  if (!quota.healthy) return { tone: 'urgent', text: quota.note ?? 'Cannot tidy now' };
  if (quota.headroomPct === null) return { tone: undefined, text: quota.note ?? 'Room not shown' };
  const pct = `${Math.round(quota.headroomPct)}% left`;
  return quota.headroomPct >= LOW_ROOM_PCT ? { tone: 'ok', text: pct } : { tone: 'high', text: pct };
}

export function withModel(choice: MaintenanceModelConfig, model: string): MaintenanceModelConfig {
  return { ...choice, model };
}

export function withEffort(choice: MaintenanceModelConfig, effort: string | null): MaintenanceModelConfig {
  return { ...choice, effort };
}

/**
 * The workspaces tile's subtitle. The names are listed below the tiles, so the tile says what the
 * groups are rather than squeezing one name in.
 */
export function clusterSummary(clusters: readonly WorkspaceCluster[]): string {
  if (clusters.length === 0) return 'None yet';
  return clusters.length === 1 ? 'Rename it below' : 'Rename or merge below';
}
