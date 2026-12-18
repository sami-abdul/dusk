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

export interface ActionableHealthSummary {
  faultyConnectors: HealthCheck[];
  reauthChecks: HealthCheck[];
  signedOutSubscriptions: SubscriptionStatus[];
  count: number;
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

export function getActionableHealthSummary(
  snapshot: Pick<DashboardSnapshot, 'health' | 'subscriptions'> | null
): ActionableHealthSummary {
  if (!snapshot) {
    return {
      faultyConnectors: [],
      reauthChecks: [],
      signedOutSubscriptions: [],
      count: 0,
      labels: [],
    };
  }
  const faultyConnectors: HealthCheck[] = [];
  const rawReauthChecks: HealthCheck[] = [];
  for (const h of snapshot.health) {
    if (!isActionableHealthCheck(h)) continue;
    if (h.id.startsWith('sub-auth:') || h.id === 'wattson:logins') {
      rawReauthChecks.push(h);
    } else {
      faultyConnectors.push(h);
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
  const labels = [
    ...effectiveReauthChecks.map((h) => h.name),
    ...faultyConnectors.map((h) => h.name),
    ...signedOutSubscriptions.map((s) => `${s.name} needs sign-in`),
  ];
  return {
    faultyConnectors,
    reauthChecks: effectiveReauthChecks,
    signedOutSubscriptions,
    count: effectiveReauthChecks.length + faultyConnectors.length + signedOutSubscriptions.length,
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
 * - comms: full-table unarchived needs_reply + pending_review drafts without an open outbound_draft card
 * - health: global faulty connectors + signed-out subscriptions only (never quota low/exhausted)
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
      health: { count: 0, tone: 'crimson' },
    };
  }

  const inWs = (ws: string) => workspaceFilter === 'all' || ws === workspaceFilter;

  // 1. Needs you
  const openCards = snapshot.cards.filter((c) => c.status === 'open' && inWs(c.workspace));
  const hasUrgent = openCards.some((c) => c.priority === 'urgent');
  const hasDueSoon = openCards.some((c) => {
    const dueMs = getNearestDueMs(c);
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
    const openDraftThreads = new Set(
      snapshot.cards
        .filter((c) => c.status === 'open' && c.kind === 'outbound_draft' && c.threadId)
        .map((c) => c.threadId!)
    );
    commsCount = snapshot.comms.filter((c) => {
      if (!inWs(c.workspace)) return false;
      if (c.state === 'needs_reply') return true;
      if (c.state === 'pending_review') {
        return !c.threadId || !openDraftThreads.has(c.threadId);
      }
      return false;
    }).length;
  }

  // 4. Health (global: faulty connectors + re-auth-needed subscriptions ONLY)
  const healthSummary = getActionableHealthSummary(snapshot);

  return {
    inbox: { count: openCards.length, tone: inboxTone },
    workstreams: { count: attentionStreams.length, tone: wsTone },
    comms: { count: commsCount, tone: 'cobalt' },
    health: { count: healthSummary.count, tone: 'crimson' },
  };
}
