import type { InboxCard, NeedsOperatorItem, PreferenceRule, Priority, TrackerItem } from '../types.js';
import { endOfPersonDay, personToday } from '../person-time.js';
import { evaluateCardWithRules, isHeldByRule } from '../services/preferences.js';

/** What a card says of a task that is due. */
export type DueTask = Pick<TrackerItem, 'id' | 'source' | 'issueKey' | 'title' | 'stateName' | 'dueDate' | 'isOverdue' | 'priority'>;

/** Where due tasks belong together: a tracker, and one group or none. */
export type DueTaskPlace = Pick<TrackerItem, 'source' | 'groupId'>;

/** The IDs of the tasks that a card lists. None when it does not say. */
export const dueTaskIds = ({ metadata }: Pick<InboxCard, 'metadata'>): string[] =>
  Array.isArray(metadata.trackerItemIds) ? metadata.trackerItemIds.map(String) : [];

/** The day that a card of due tasks is for. */
export const dayOfDueCard = ({ askCreatedAt }: Pick<InboxCard, 'askCreatedAt'>): string => personToday(new Date(askCreatedAt));

/** The tracker that a card is from, or one of its tasks that the store may not have any more. */
export const trackerOfDueCard = ({ channel }: Pick<InboxCard, 'channel'>, id = ''): TrackerItem['source'] =>
  (/^(linear|plane):/.exec(id)?.[1] ?? channel?.toLowerCase()) === 'plane' ? 'plane' : 'linear';

/**
 * The tasks of a card in the words it has for them. The store may know them in another state by now, or not at all.
 * One that the card has no words for is left out. A card without a line for each task does not say which line is whose.
 */
export function tasksAsWritten(card: InboxCard): DueTask[] {
  const day = dayOfDueCard(card);
  const ids = dueTaskIds(card);
  if (ids.length !== card.items.length) return [];
  return ids.flatMap((id, at) => {
    const { ask = '', deadlinePkt: dueDate = null } = card.items[at] ?? {};
    const [, issueKey, title, stateName] = /^(\S+): (.*) \((.*)\)$/s.exec(ask) ?? [];
    if (issueKey === undefined) return [];
    const isOverdue = dueDate !== null && dueDate < day;
    return [{ id, source: trackerOfDueCard(card, id), issueKey, title, stateName, dueDate, isOverdue, priority: ids.length === 1 ? card.basePriority : 'normal' }];
  });
}

const trackerName = (source?: TrackerItem['source']) => (source === 'plane' ? 'Plane' : 'Linear');

/** What a card says about its due tasks, in the order given. */
export function trackerTriageContent(list: readonly DueTask[]) {
  const overdueCount = list.filter((x) => x.isOverdue).length;
  const hasUrgent = list.some((x) => x.priority === 'urgent');
  const hasHigh = list.some((x) => x.priority === 'high');
  const priority: Priority = hasUrgent ? 'urgent' : overdueCount > 0 || hasHigh ? 'high' : 'normal';
  const tracker = trackerName(list[0]?.source);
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
 * A card that lists the tasks `keep` names and no others, described by `tasks`, and stands where they do. Nothing it
 * showed of others stays on it, its priority included: that comes from the tasks it keeps and the operator's rules, as
 * a new card's would, unless the operator set it. Whether a rule holds it back goes by where it stands now. One without
 * a task that can be described shows only their count.
 */
export function withDueItems(
  card: InboxCard, { source, groupId = null }: DueTaskPlace, keep: readonly string[], tasks: readonly DueTask[], rules: PreferenceRule[]
): InboxCard {
  const count = `${keep.length} tracker item${keep.length === 1 ? '' : 's'} due`;
  const content = tasks.length > 0 ? trackerTriageContent(tasks) : null;
  const tracker = trackerName(source);
  const shown = { groupId, title: content?.title ?? count, summary: content?.summary ?? count, sender: tracker, channel: tracker };
  const basePriority: Priority = content?.priority ?? 'normal';
  const status = isHeldByRule(card) ? 'open' : card.status;
  const evaluated = evaluateCardWithRules({ ...card, ...shown, basePriority, priority: basePriority, status }, rules);
  // Positions in the old item list mean nothing in the new one.
  const { changedItemIndices: _positions, ...metadata } = card.metadata;
  return {
    ...card,
    ...shown,
    status: evaluated.status,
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
