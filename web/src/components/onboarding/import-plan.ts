import type { ScanMachine, ScanMachineState } from '@dusk/shared';
import {
  normalizeClusterLabel,
  type ScanPreviewResult,
  type WorkspaceCluster,
  type WorkspaceClusterOverride,
} from './onboarding-types';

/** The import screen's rules: the scan it shows, its machines, and workspace renames and merges. */

export interface ScanState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  result: ScanPreviewResult | null;
  error: string | null;
  /** The last read failed, so `result` is what the one before it found, if there was one. */
  stale?: boolean;
  /** Setup read again for a minute and threads are still missing. Only the person scans again now. */
  waited?: boolean;
}

export const idleScan: ScanState = { status: 'idle', result: null, error: null };

/**
 * Whether threads may come any moment, so the open screen reads T3 again by itself: a machine is sending
 * them, or it is offline, where the connection is tried again and again. With `ownOnly` another machine
 * does not count while there are threads to show.
 */
export function waitsForThreads({ status, result, waited }: ScanState, ownOnly = false): boolean {
  if (status !== 'ready' || waited || !result) return false;
  return Boolean(result.connecting) || result.machines.some(({ state, thisDevice }) => (state === 'sending' || state === 'offline') && (!ownOnly || thisDevice));
}

/** One machine that was read needs no list: every thread on the screen is its own. */
export function showsMachines(machines: readonly ScanMachine[]): boolean {
  return machines.length > 1 || machines.some((machine) => machine.state !== 'read');
}

/**
 * What stands beside a machine's name: how many threads came from it, and why there are none or may be
 * more. Once setup no longer waits for its threads (`waited`), it does not say that they are coming.
 */
export function machineText({ state, threads }: ScanMachine, waited = false): string {
  const none: Record<ScanMachineState, string> = {
    read: 'No threads yet', sending: waited ? 'Threads not here yet' : 'Still sending its threads', offline: 'Offline',
    signed_out: 'Needs connecting again', off: 'Turned off',
  };
  if (threads === 0) return none[state];
  const some: Record<ScanMachineState, string> = {
    read: '', sending: waited ? ', not all here yet' : ' so far', offline: ', offline now', signed_out: ', needs connecting again', off: ', turned off now',
  };
  return `${threads} ${threads === 1 ? 'thread' : 'threads'}${some[state]}`;
}

/**
 * What brings in the threads of the machines that sent none, one line for each reason. Once setup no
 * longer waits, a machine that sent only a part has its line too.
 */
export function machineHints(machines: readonly ScanMachine[], waited = false): string[] {
  const hint = (state: ScanMachineState, words: (names: string, one: boolean) => string): string[] => {
    const names = machines.filter((machine) => machine.state === state && (state === 'sending' || machine.threads === 0)).map((machine) => machine.name);
    if (!names.length) return [];
    return [words(names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`, names.length === 1)];
  };
  return [
    ...(waited ? hint('sending', (names) => `You can go on. The threads of ${names} come in by themselves.`) : []),
    ...hint('offline', (names, one) => `The threads of ${names} come in once ${one ? 'it is' : 'they are'} back online.`),
    ...hint('signed_out', (names, one) => `Connect ${names} again in Settings, Connections, to bring in ${one ? 'its' : 'their'} threads.`),
    ...hint('off', (names, one) => `Turn on ${names} in Settings, Connections, to bring in ${one ? 'its' : 'their'} threads.`),
  ];
}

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
