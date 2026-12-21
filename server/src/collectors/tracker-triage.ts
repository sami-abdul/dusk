import type { NeedsOperatorItem, Priority, TrackerItem } from '../types.js';
import { parseDeadlineToIso } from './t3.js';

/**
 * What a tracker triage card says about a workspace's due items, in the order given. The sync builds
 * each day's card from it, and a card that keeps only some of its items is written again from it.
 */
export function trackerTriageContent(list: readonly TrackerItem[], nowIso: string) {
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
    deadlineAt: parseDeadlineToIso(x.dueDate, nowIso),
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
