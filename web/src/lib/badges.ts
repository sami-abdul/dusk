import { countWaitingOnOperator } from './comms';
import type { DashboardSnapshot, HealthCheck, SubscriptionStatus } from './types';
import { getNearestDueMs } from './urgency';

export type BadgeTone = 'crimson' | 'amber' | 'cobalt';

export interface RailBadge {
  count: number;
  tone: BadgeTone;
}

export interface RailBadges {
  inbox: RailBadge;
  workstreams: RailBadge;
  comms: RailBadge;
  health: RailBadge;
}

export type HealthSeverity = 'urgent' | 'high' | 'ok';

export interface ActionableHealthSummary {
  /** Connectors in `broken` state (critical). */
  faultyConnectors: HealthCheck[];
  /** Connectors in `degraded` state (warning). */
  degradedConnectors: HealthCheck[];
  /** Connectors in `unknown` / unchecked state (warning). */
  unknownConnectors: HealthCheck[];
  /** Combined degraded + unknown connectors. */
  nonOkConnectors: HealthCheck[];
  /** Broken subscription auth health checks (`sub-auth:*` or aggregate `wattson:logins`). */
  reauthChecks: HealthCheck[];
  /** Signed-out subscriptions not already represented by a specific `sub-auth:*` check. */
  signedOutSubscriptions: SubscriptionStatus[];
  /** Severe issue count: broken connectors + re-auth checks + uncovered signed-out accounts. */
  criticalCount: number;
  /** Warning issue count: degraded connectors + unknown connectors. */
  warningCount: number;
  /** Exact total count of issues visible on the Health view banner and Health left-rail badge. */
  count: number;
  /** Severity matching the Health banner: 'urgent' (crimson), 'high' (amber), or 'ok' (hidden). */
  severity: HealthSeverity;
  /** Left-rail badge tone: 'crimson' for urgent, 'amber' for high/ok. */
  tone: BadgeTone;
  /** Labels for critical alerts only (broken connectors + signed-out accounts). */
  criticalLabels: string[];
  /** Labels for every issue counted on the Health view (critical first, then degraded/unknown). */
  labels: string[];
}

export function isActionableHealthCheck(
  check: Pick<HealthCheck, 'id' | 'category' | 'state'>
): boolean {
  if (check.state !== 'broken') return false;
  if (check.category === 'connector') return true;
  if (check.id.startsWith('sub-auth:') || check.id === 'wattson:logins') return true;
  return false;
}

export function isNonOkConnectorCheck(
  check: Pick<HealthCheck, 'category' | 'state'>
): boolean {
  return (
    check.category === 'connector' &&
    (check.state === 'degraded' || check.state === 'unknown')
  );
}

/**
 * Single source of truth shared by the Health view banner and the Health left-rail badge:
 * - Critical (`urgent` / crimson): broken connectors + signed-out accounts (deduplicated against
 *   `sub-auth:*` and aggregate `wattson:logins`).
 * - Warning (`high` / amber): degraded connectors + unknown/unchecked connectors.
 * - Quota-limited subscriptions (`state === 'limited'`) and host/fleet notes never raise Health.
 * - Count is 0 (badge hidden) only when every connector is confirmed `ok` and all accounts signed in.
 */
export function getActionableHealthSummary(
  snapshot: Pick<DashboardSnapshot, 'health' | 'subscriptions'> | null
): ActionableHealthSummary {
  if (!snapshot) {
    return {
      faultyConnectors: [],
      degradedConnectors: [],
      unknownConnectors: [],
      nonOkConnectors: [],
      reauthChecks: [],
      signedOutSubscriptions: [],
      criticalCount: 0,
      warningCount: 0,
      count: 0,
      severity: 'ok',
      tone: 'amber',
      criticalLabels: [],
      labels: [],
    };
  }

  const faultyConnectors: HealthCheck[] = [];
  const degradedConnectors: HealthCheck[] = [];
  const unknownConnectors: HealthCheck[] = [];
  const rawReauthChecks: HealthCheck[] = [];

  for (const h of snapshot.health) {
    if (isActionableHealthCheck(h)) {
      if (h.id.startsWith('sub-auth:') || h.id === 'wattson:logins') {
        rawReauthChecks.push(h);
      } else {
        faultyConnectors.push(h);
      }
      continue;
    }
    if (h.category === 'connector') {
      if (h.state === 'degraded') degradedConnectors.push(h);
      else if (h.state === 'unknown') unknownConnectors.push(h);
    }
  }

  const hasSpecificSubAuth = rawReauthChecks.some((h) => h.id.startsWith('sub-auth:'));
  const reauthChecks = hasSpecificSubAuth
    ? rawReauthChecks.filter((h) => h.id !== 'wattson:logins')
    : rawReauthChecks;
  const identifiedSignedOut = snapshot.subscriptions.filter(
    (s) =>
      s.state === 'signed_out' &&
      !reauthChecks.some((h) => h.id === `sub-auth:${s.name}`)
  );
  // Keep aggregate wattson:logins only when no individual signed-out account can be identified
  const effectiveReauthChecks =
    identifiedSignedOut.length > 0
      ? reauthChecks.filter((h) => h.id !== 'wattson:logins')
      : reauthChecks;
  const signedOutSubscriptions = identifiedSignedOut;

  const nonOkConnectors = [...degradedConnectors, ...unknownConnectors];
  const criticalCount =
    effectiveReauthChecks.length + faultyConnectors.length + signedOutSubscriptions.length;
  const warningCount = nonOkConnectors.length;
  const count = criticalCount + warningCount;
  const severity: HealthSeverity =
    criticalCount > 0 ? 'urgent' : warningCount > 0 ? 'high' : 'ok';
  const tone: BadgeTone = criticalCount > 0 ? 'crimson' : 'amber';

  const criticalLabels = [
    ...effectiveReauthChecks.map((h) => h.name),
    ...faultyConnectors.map((h) => h.name),
    ...signedOutSubscriptions.map((s) => `${s.name} needs sign-in`),
  ];
  const labels = [
    ...criticalLabels,
    ...degradedConnectors.map((h) => `${h.name} (degraded)`),
    ...unknownConnectors.map((h) => `${h.name} (unchecked)`),
  ];

  return {
    faultyConnectors,
    degradedConnectors,
    unknownConnectors,
    nonOkConnectors,
    reauthChecks: effectiveReauthChecks,
    signedOutSubscriptions,
    criticalCount,
    warningCount,
    count,
    severity,
    tone,
    criticalLabels,
    labels,
  };
}

export function isSnapshotStale(
  syncedAt: string | null | undefined,
  nowMs = Date.now(),
  thresholdMs = 5 * 60_000
): boolean {
  if (!syncedAt) return true;
  const ms = Date.parse(syncedAt);
  if (!Number.isFinite(ms) || ms <= 0) return true;
  return nowMs - ms > thresholdMs;
}

/**
 * Pure, single source of truth for the left-rail attention badges and tab title.
 * Every number matches the exact actionable item count in its view for `workspaceFilter`:
 * - inbox: open cards in workspace (crimson if any urgent priority, amber if any due < 24h, else cobalt)
 * - workstreams: streams in workspace with status needs_you or failed (crimson if failed, else amber)
 * - comms: people waiting on a reply, and nothing else: inbound conversations in state needs_reply.
 * - health: exact count of issues visible on the Health banner: broken connectors + signed-out
 *   accounts + degraded connectors + unknown connectors (crimson when any broken/signed-out,
 *   amber when only degraded/unknown, 0 when all confirmed ok & signed in).
 */
export function computeRailBadges(
  snapshot: DashboardSnapshot | null,
  workspaceFilter: string,
  nowMs = Date.now()
): RailBadges {
  if (!snapshot) {
    return {
      inbox: { count: 0, tone: 'cobalt' },
      workstreams: { count: 0, tone: 'amber' },
      comms: { count: 0, tone: 'cobalt' },
      health: { count: 0, tone: 'amber' },
    };
  }

  const inWs = (ws: string) => workspaceFilter === 'all' || ws === workspaceFilter;

  // 1. Needs you
  const openCards = snapshot.cards.filter((c) => c.status === 'open' && inWs(c.workspace));
  const hasUrgent = openCards.some((c) => c.priority === 'urgent');
  const hasDueSoon = openCards.some((c) => {
    const dueMs = getNearestDueMs(c, nowMs);
    return dueMs !== null && dueMs - nowMs <= 24 * 3600 * 1000;
  });
  const inboxTone: BadgeTone = hasUrgent ? 'crimson' : hasDueSoon ? 'amber' : 'cobalt';

  // 2. Workstreams
  const attentionStreams = snapshot.workstreams.filter(
    (w) => inWs(w.workspace) && (w.status === 'needs_you' || w.status === 'failed')
  );
  const wsTone: BadgeTone = attentionStreams.some((w) => w.status === 'failed')
    ? 'crimson'
    : 'amber';

  // 3. Comms (prefer full-table server counts so snapshot row limits never undercount)
  let commsCount = 0;
  if (snapshot.counts.commsActionableByWorkspace) {
    for (const [ws, n] of Object.entries(snapshot.counts.commsActionableByWorkspace)) {
      if (inWs(ws)) commsCount += n;
    }
  } else {
    commsCount = countWaitingOnOperator(snapshot.comms, workspaceFilter);
  }

  // 4. Health (global: exact parity with Health view banner)
  const healthSummary = getActionableHealthSummary(snapshot);

  return {
    inbox: { count: openCards.length, tone: inboxTone },
    workstreams: { count: attentionStreams.length, tone: wsTone },
    comms: { count: commsCount, tone: 'cobalt' },
    health: { count: healthSummary.count, tone: healthSummary.tone },
  };
}

/** Alias kept for callers referencing view badges by name. */
export const computeViewBadges = computeRailBadges;
