import crypto from 'node:crypto';
import { dayOfDueCard, tasksAsWritten, trackerOfDueCard, trackerTriageContent, type DueTask, type DueTaskPlace } from './collectors/tracker-triage.js';
import type { DueCard, Store } from './db.js';
import type { NewCard } from './linked-accounts/cards.js';
import { personToday } from './person-time.js';
import { isHeldByRule, PRIORITY_RANK } from './services/preferences.js';
import type { InboxCard, TrackerItem } from './types.js';

/**
 * The cards of the tasks that are due. The open tasks of a day stand on one card for each tracker and each group, or
 * for each tracker when they stand in no group. What the person closed, hid or put off that day stays on its own card.
 *
 * A card is found by its tracker, its group and its day. So a task that goes to another group, a group that goes into
 * another one and a card of an earlier version all need the same step, which is `sortDueCards`.
 */

type Tracker = TrackerItem['source'];
const TRACKERS: readonly Tracker[] = ['linear', 'plane'];

type Tasks = ReadonlyMap<string, TrackerItem>;
const tasksOf = (store: Store): Tasks => new Map(store.listTrackerItems().map((task) => [task.id, task]));

const keyOf = ({ source, groupId }: DueTaskPlace) => `${source} ${groupId ?? ''}`;
const placeOf = (card: DueCard): DueTaskPlace => ({ source: trackerOfDueCard(card), groupId: card.groupId });

/** Closed because nothing on it was due any more, or because another card took its place. The person had no part in it. */
const closedByItself = ({ status, resolutionNote }: DueCard) =>
  status === 'done' && ['all_due_items_cleared', 'recovered_automatically', 'superseded_duplicate'].includes(resolutionNote ?? '');

/** Whether the person put this card away, and that still holds: snoozed until its time, closed or hidden by hand until tomorrow. */
function isPutAway(card: DueCard, today: string, nowMs: number): boolean {
  if (card.status === 'open' || closedByItself(card) || (card.status === 'hidden' && card.resolutionNote === 'suppressed_by_rule')) return false;
  if (card.status === 'snoozed') return !(Date.parse(card.snoozedUntil ?? '') <= nowMs);
  return card.resolvedAt ? personToday(new Date(Date.parse(card.resolvedAt) || 0)) === today : dayOfDueCard(card) === today;
}

/** What a card says of these tasks: as the store has them now, or, once the person is done with it, in the words it had. */
function describe(ids: readonly string[], stored: Tasks, card: InboxCard, other?: InboxCard): DueTask[] {
  const written = new Map([card, ...(other ? [other] : [])].flatMap(tasksAsWritten).map((task) => [task.id, task]));
  const isOver = card.status === 'done' || card.status === 'hidden';
  return ids.flatMap((id) => (isOver ? written.get(id) ?? stored.get(id) : stored.get(id) ?? written.get(id)) ?? []);
}

/** Leaves only these tasks on a card. The others get one of their own with the next look at what is due. */
export function keepTasks(store: Store, id: string, ids: readonly string[]): void {
  const card = store.listDueCards().find((one) => one.id === id);
  if (!card || card.taskIds.every((one) => ids.includes(one))) return;
  store.listDueTasks(id, placeOf(card), ids, describe(ids, tasksOf(store), store.getCardById(id)!));
}

/**
 * Has each card list the tasks of one tracker and one group, and stand in that group. One with tasks of several is dealt
 * out, and each part stays what the card was: open, closed, hidden or put off. The open cards of a day that are then for
 * the same tracker and group become one, on the card that was there already.
 *
 * A task that has left the store counts where its card stands, unless `stoodIn` knows better.
 */
export function sortDueCards(store: Store, stoodIn?: (card: DueCard, taskId: string) => string | null | undefined): void {
  const stored = tasksOf(store);
  const came = new Set<string>();
  for (const card of store.listDueCards()) {
    const here = keyOf(placeOf(card));
    const parts = new Map<string, DueTaskPlace & { ids: string[] }>();
    for (const id of card.taskIds) {
      const known = stoodIn?.(card, id);
      const { source, groupId } = stored.get(id) ?? {
        source: trackerOfDueCard(card, id),
        groupId: known !== undefined ? known : card.groupId,
      };
      const key = keyOf({ source, groupId });
      if (!parts.has(key)) parts.set(key, { source, groupId, ids: [] });
      parts.get(key)!.ids.push(id);
    }
    if (parts.size === 0 || (parts.size === 1 && parts.has(here))) continue;
    const whole = store.getCardById(card.id)!;
    // The part that stands where the card stood keeps the card itself. Make the copies first so none inherits another part's rules.
    const own = parts.get(here) ?? [...parts.values()].find(({ groupId }) => groupId === card.groupId) ?? [...parts.values()][0];
    const targets = [...parts].map(([key, part]) => [key, part, part === own ? card.id : store.copyDueCard(card.id)] as const);
    for (const [key, part, id] of targets) {
      store.listDueTasks(id, part, part.ids, describe(part.ids, stored, whole));
      if (key !== here) came.add(id);
    }
  }

  // Those that only a rule holds back become one as well, or several would come up when the rule goes.
  const first = new Map<string, DueCard>();
  for (const card of store.listDueCards().sort((a, b) => Number(came.has(a.id)) - Number(came.has(b.id)))) {
    if (card.taskIds.length === 0 || (card.status !== 'open' && !isHeldByRule(card))) continue;
    const key = `${card.status} ${dayOfDueCard(card)} ${keyOf(placeOf(card))}`;
    const into = first.get(key);
    if (!into) {
      first.set(key, card);
      continue;
    }
    const kept = store.getCardById(into.id)!;
    const joined = store.getCardById(card.id)!;
    into.taskIds = [...new Set([...into.taskIds, ...card.taskIds])];
    store.listDueTasks(into.id, placeOf(into), into.taskIds, describe(into.taskIds, stored, kept, joined));
    if (joined.manualPriorityOverride && (!kept.manualPriorityOverride || PRIORITY_RANK[joined.priority] > PRIORITY_RANK[kept.priority])) {
      const updated = store.getCardById(into.id)!;
      store.updateCardPriorityAndScore(into.id, joined.priority, joined.score, updated.appliedRuleIds, true);
    }
    store.deleteDueCard(card.id);
  }
}

/** What is known of the trackers today. */
export interface TrackersToday {
  today: string;
  nowIso: string;
  /** Whether a tracker answered or failed today. Until then, what is stored of it may be a night old. */
  heard: (tracker: Tracker) => boolean;
  /** Whether it answered, so that what is stored is what it says. */
  answered: (tracker: Tracker) => boolean;
  /** A task that the person just changed. Nothing waits to hear about that one. */
  changed?: string;
}

/**
 * Brings the cards in line with the tasks that are late or due today and are the person's. Returns the open cards as
 * they are to be, for the rules to look at.
 *
 * A task that the person closed, hid or put off today stays so, and what falls due later comes up without it. What a
 * card has of a tracker that could not be read waits there, and joins no card of a new day before that tracker is asked.
 */
export function alignDueCards(store: Store, { today, nowIso, heard, answered, changed }: TrackersToday): NewCard[] {
  const nowMs = Date.parse(nowIso);
  for (const card of store.listDueCards()) {
    if (card.status === 'snoozed' && dayOfDueCard(card) === today && Date.parse(card.snoozedUntil ?? '') <= nowMs) {
      store.updateCardStatus(card.id, 'open');
    }
  }
  sortDueCards(store);
  const stored = tasksOf(store);
  const due = [...stored.values()].filter((task) => task.ownerBucket === 'me' && (task.isOverdue || task.isDueToday));
  const cards = store.listDueCards();
  const ofToday = new Set(cards.filter((card) => dayOfDueCard(card) === today));
  const isAway = (card: DueCard) => isPutAway(card, today, nowMs);
  const onOpen = new Set([...ofToday].filter(({ status }) => status === 'open').flatMap(({ taskIds }) => taskIds));
  // A task the person moved to today counts for today again when it was only put off, not when they closed it.
  const keptBy = (card: DueCard) =>
    card.taskIds.filter((id) => !onOpen.has(id) && !(id === changed && card.status === 'snoozed'));
  const putAway = new Set(cards.filter(isAway).flatMap(keptBy));

  const lists = new Map<string, { tasks: TrackerItem[]; card?: DueCard }>();
  for (const task of due) {
    if (putAway.has(task.id) || !(heard(task.source) || onOpen.has(task.id) || task.id === changed)) continue;
    const key = keyOf(task);
    if (!lists.has(key)) {
      const here = [...ofToday].filter((card) => keyOf(placeOf(card)) === key);
      lists.set(key, { tasks: [], card: here.find(({ status }) => status === 'open') ?? here.find(isHeldByRule) ?? here.findLast(closedByItself) });
    }
    lists.get(key)!.tasks.push(task);
  }
  const current = new Set([...lists.values()].map(({ card }) => card));
  const listed = new Set([...lists.values()].flatMap(({ tasks }) => tasks.map(({ id }) => id)));

  for (const card of cards) {
    if (current.has(card)) continue;
    const { id, status, taskIds } = card;
    // A card that is put off (over days too), or held by a rule today, keeps only what is still due on it.
    const stays = (status === 'snoozed' && isAway(card)) || (ofToday.has(card) && isHeldByRule(card));
    const kept = stays ? new Set(keptBy(card).filter((task) => !listed.has(task))) : null;
    const left = kept ? due.filter((task) => kept.has(task.id)) : [];
    if (left.length > 0) {
      store.listDueTasks(id, placeOf(card), left.map((task) => task.id), left);
      continue;
    }
    if (status !== 'open' && status !== 'snoozed' && !(ofToday.has(card) && isHeldByRule(card))) continue;
    const waiting = taskIds.filter((task) => task !== changed && !listed.has(task) && (ofToday.has(card) || !putAway.has(task)));
    // One that does not say its tasks waits for every tracker.
    const isWaiting = taskIds.length === 0 ? !TRACKERS.every(answered) : waiting.length > 0 && !answered(trackerOfDueCard(card));
    if (!isWaiting) store.updateCardStatus(id, 'done', { resolutionNote: 'all_due_items_cleared' });
    else {
      if (waiting.length < taskIds.length) store.listDueTasks(id, placeOf(card), waiting, describe(waiting, stored, store.getCardById(id)!));
      if (status === 'snoozed' && !isAway(card)) store.updateCardStatus(id, 'open');
    }
  }

  return [...lists.values()].map(({ tasks, card }) => {
    const { trackerItemIds, ...content } = trackerTriageContent(tasks);
    const { workspace } = tasks.find((task) => task.workspace === card?.workspace) ?? tasks[0];
    return {
      ...content,
      fingerprint: card?.fingerprint ?? `due_${crypto.randomUUID()}`,
      kind: 'tracker_triage',
      workspace,
      groupId: tasks[0].groupId,
      basePriority: content.priority,
      status: 'open',
      recommendedDefault: null,
      askMessageId: null,
      reversibleDefault: false,
      threadId: null,
      threadTitle: null,
      threadLink: null,
      sourceRef: `tracker:${workspace}`,
      buriedTurns: 0,
      askCreatedAt: nowIso,
      snoozedUntil: null,
      resolvedAt: null,
      resolutionNote: null,
      appliedRuleIds: [],
      metadata: { trackerItemIds },
    };
  });
}
