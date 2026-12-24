import type { InboxCard, NeedsOperatorItem, PreferenceRule, Priority, TrackerItem } from '../types.js';
import { endOfPersonDay } from '../person-time.js';
import { evaluateCardWithRules } from '../services/preferences.js';

/**
 * What a tracker triage card says about a workspace's due items, in the order given. The sync builds
 * each day's card from it, and a card that keeps only some of its items is written again from it.
 */
export function trackerTriageContent(list: readonly TrackerItem[]) {
  const overdueCount = list.filter((x) => x.isOverdue).length;
  const hasUrgent = list.some((x) => x.priority === 'urgent');
  const hasHigh = list.some((x) => x.priority === 'high');
  const priority: Priority = hasUrgent ? 'urgent' : overdueCount > 0 || hasHigh ? 'high' : 'normal';
  const tracker = list[0]?.source === 'plane' ? 'Plane' : 'Linear';
  const items = list.map((x): NeedsOperatorItem => ({
    ask: `${x.issueKey}: ${x.title} (${x.stateName})`,
    defaultAction: '',
    hasDefault: false,
    reversible: false,
    deadlinePkt: x.dueDate,
    deadlineAt: endOfPersonDay(x.dueDate),
  }));
  return {
    priority,
    score: hasUrgent ? 88 : overdueCount > 0 || hasHigh ? 68 : 55,
    title: `${list.length} tracker item${list.length === 1 ? '' : 's'} due (${overdueCount} overdue)`,
    summary: list
      .slice(0, 3)
      .map((x) => `${x.issueKey}: ${x.title}`)
      .join(' · '),
    body: list.map((x) => `- [${x.issueKey}] ${x.title} (${x.stateName}, due ${x.dueDate ?? 'none'})`).join('\n'),
    defaultDeadlinePkt: list[0]?.dueDate ?? null,
    dueAt:
      items
        .map((item) => item.deadlineAt)
        .filter((d): d is string => Boolean(d))
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null,
    items,
    sender: tracker,
    channel: tracker,
    trackerItemIds: list.map((x) => x.id),
  };
}

/**
 * A triage card with only the items `keep` names, described from `rows`, what the store holds of them. Nothing it
 * showed of its other items stays on it, its priority included: that comes from the items it keeps and the
 * operator's rules, as a new card's would, unless the operator set it. An item the store no longer holds cannot be
 * described; a card none of whose items can be shows only their count.
 */
export function withDueItems(
  card: InboxCard, keep: readonly string[], rows: readonly TrackerItem[], rules: PreferenceRule[]
): InboxCard {
  const count = `${keep.length} tracker item${keep.length === 1 ? '' : 's'} due`;
  const content = rows.length > 0 ? trackerTriageContent(rows) : null;
  const shown = {
    title: content?.title ?? count,
    summary: content?.summary ?? count,
    ...(content ? { sender: content.sender, channel: content.channel } : {}),
  };
  const basePriority: Priority = content?.priority ?? 'normal';
  const evaluated = evaluateCardWithRules({ ...card, ...shown, basePriority, priority: basePriority }, rules);
  // Positions in the old item list mean nothing in the new one.
  const { changedItemIndices: _positions, ...metadata } = card.metadata;
  return {
    ...card,
    ...shown,
    body: content?.body ?? '',
    items: content?.items ?? [],
    defaultDeadlinePkt: content?.defaultDeadlinePkt ?? null,
    dueAt: content?.dueAt ?? null,
    basePriority,
    ...(card.manualPriorityOverride ? {} : {
      priority: evaluated.priority, score: evaluated.score, appliedRuleIds: evaluated.appliedRuleIds,
    }),
    metadata: { ...metadata, trackerItemIds: [...keep] },
  };
}
