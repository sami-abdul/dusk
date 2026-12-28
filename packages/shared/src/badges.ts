import { countCommsPeople, groupCommsPeople } from './comms-people.js';
import { inGroup } from './groups.js';
import { getActionableHealthSummary, priorityOf, type BadgeTone } from './sorting.js';
import type { DashboardSnapshot } from './types.js';
import { rowsOfCard, whenCardNeeded } from './when-needed.js';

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
 * Every number matches the exact actionable item count in its view for `groupFilter`, a group or `all`:
 * - inbox: rows of open cards in the group that are Overdue or Today in `timeZone` (crimson if any is urgent,
 *   amber if any is overdue or dated for today, else cobalt). Future-day and No date rows do not count.
 * - workstreams: streams in the group with status needs_you or failed (crimson if failed, else amber)
 * - comms: people waiting on a reply, over all their channels, as the "Waiting on you" tab counts them.
 * - health: exact count of issues visible on the Health banner: broken connectors + signed-out
 *   accounts + degraded connectors + unknown connectors (crimson when any broken/signed-out,
 *   amber when only degraded/unknown, 0 when all confirmed ok & signed in).
 */
export function computeRailBadges(
  snapshot: DashboardSnapshot | null,
  groupFilter: string,
  nowMs = Date.now(),
  timeZone?: string
): RailBadges {
  if (!snapshot) {
    return {
      inbox: { count: 0, tone: 'cobalt' },
      workstreams: { count: 0, tone: 'amber' },
      comms: { count: 0, tone: 'cobalt' },
      health: { count: 0, tone: 'amber' },
    };
  }

  // 1. Needs you: Overdue and Today only. What is for a later day counts when its day arrives.
  const openCards = snapshot.cards.filter((c) => c.status === 'open' && inGroup(c, groupFilter));
  const dueNow = openCards
    .flatMap((card) => rowsOfCard(card, nowMs, timeZone))
    .map((card) => ({ card, when: whenCardNeeded(card, nowMs, timeZone) }))
    .filter(({ when }) => when.countsToday);
  const hasUrgent = dueNow.some(({ card }) => priorityOf(card) === 'urgent');
  const hasDueSoon = dueNow.some(({ when }) => when.bucket === 'overdue' || when.item !== null);
  const inboxTone: BadgeTone = hasUrgent ? 'crimson' : hasDueSoon ? 'amber' : 'cobalt';

  // 2. Workstreams
  const attentionStreams = snapshot.workstreams.filter(
    (w) => inGroup(w, groupFilter) && (w.status === 'needs_you' || w.status === 'failed')
  );
  const wsTone: BadgeTone = attentionStreams.some((w) => w.status === 'failed')
    ? 'crimson'
    : 'amber';

  // 3. Comms: everyone who waits is in the snapshot, whatever its row limits. An older server sends no people.
  const people = snapshot.people ?? groupCommsPeople(snapshot.comms);

  // 4. Health (global: exact parity with Health view banner)
  const healthSummary = getActionableHealthSummary(snapshot);

  return {
    inbox: { count: dueNow.length, tone: inboxTone },
    workstreams: { count: attentionStreams.length, tone: wsTone },
    comms: { count: countCommsPeople(people, groupFilter).waiting, tone: 'cobalt' },
    health: { count: healthSummary.count, tone: healthSummary.tone },
  };
}

/** Alias kept for callers referencing view badges by name. */
export const computeViewBadges = computeRailBadges;
