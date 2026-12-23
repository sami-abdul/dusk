import { countCommsPeople, groupCommsPeople } from './comms-people.js';
import { getActionableHealthSummary, getNearestDueMs, type BadgeTone } from './sorting.js';
import type { DashboardSnapshot } from './types.js';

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

/**
 * Pure, single source of truth for the left-rail attention badges and tab title.
 * Every number matches the exact actionable item count in its view for `workspaceFilter`:
 * - inbox: open cards in workspace (crimson if any urgent priority, amber if any due < 24h, else cobalt)
 * - workstreams: streams in workspace with status needs_you or failed (crimson if failed, else amber)
 * - comms: people waiting on a reply, over all their channels, as the "Waiting on you" tab counts them.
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

  // 3. Comms: everyone who waits is in the snapshot, whatever its row limits. An older server sends no people.
  const people = (snapshot.people ?? groupCommsPeople(snapshot.comms)).filter((person) => inWs(person.workspace));

  // 4. Health (global: exact parity with Health view banner)
  const healthSummary = getActionableHealthSummary(snapshot);

  return {
    inbox: { count: openCards.length, tone: inboxTone },
    workstreams: { count: attentionStreams.length, tone: wsTone },
    comms: { count: countCommsPeople(people).waiting, tone: 'cobalt' },
    health: { count: healthSummary.count, tone: healthSummary.tone },
  };
}

/** Alias kept for callers referencing view badges by name. */
export const computeViewBadges = computeRailBadges;
