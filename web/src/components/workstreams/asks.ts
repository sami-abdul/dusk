import { inGroup, isHostAlert } from '@dusk/shared';
import { compareWhenPoints } from '@dusk/shared/when-needed';
import { waitsAs } from '@/lib/card-request';
import { doneLabel } from '@/lib/closed-reason';
import { isKept } from '@/lib/still-open';
import type { InboxCard, WorkGroup, WorkstreamNeed, WorkstreamsAnswer } from '@/lib/types';
import { sortOpenCards } from '@/lib/urgency';

/**
 * The cards of these IDs that still wait, from those the page holds. What is answered here or in Needs you is gone at
 * once, before the server has said how the workstream stands now.
 */
export function waitingOf(ids: readonly string[], cards: readonly InboxCard[]): InboxCard[] {
  if (ids.length === 0) return [];
  const own = new Set(ids);
  return cards.filter((card) => card.status === 'open' && waitsAs(card).some((id) => own.has(id)));
}

/**
 * What waits in a group: the asks of its workstreams, and those that belong to none of them. The server says where each of
 * them stands, and one that came in since stands in its own group until then. An alert is about what every group runs on,
 * and the tasks on a card of due tasks have lines of their own there, unless its agent asks something.
 */
export function waitingIn({ id }: Pick<WorkGroup, 'id'>, { groups, workstreams }: Pick<WorkstreamsAnswer, 'groups' | 'workstreams'>, cards: readonly InboxCard[]): InboxCard[] {
  const of = (group: string, askCards: readonly string[] = []) => askCards.map((card) => [card, group] as const);
  const placed = new Map([...groups.flatMap((one) => of(one.id, one.askCards)), ...workstreams.flatMap((one) => of(one.groupId, one.askCards))]);
  return cards.filter((card) => card.status === 'open' &&
    (waitsAs(card).map((one) => placed.get(one)).find(Boolean) ?? (inGroup(card, id) && card.kind !== 'tracker_triage' && !isHostAlert(card) ? id : null)) === id);
}

/**
 * With those that the person's words closed while they were at them here. By then the server's list of the workstream has
 * them no more, and they stay for as long as the person is at them.
 */
export function withKept(waiting: InboxCard[], before: ReadonlySet<string>, cards: readonly InboxCard[], stays = isKept): InboxCard[] {
  const now = new Set(waiting.map(({ id }) => id));
  const kept = cards.filter(({ id, status }) => status === 'open' && !now.has(id) && before.has(id) && stays(id));
  return kept.length > 0 ? [...waiting, ...kept] : waiting;
}

/**
 * What the person is needed for there next and none of the questions `shown` says: a review, a task, a day that an agent
 * named, or a question that they put off. One that they dealt with just now is gone at once.
 */
export function needBeside(need: WorkstreamNeed | null, shown: readonly InboxCard[], cards: readonly InboxCard[]): WorkstreamNeed | null {
  if (!need?.card) return need;
  const asked = need.card;
  if (shown.some((card) => waitsAs(card).includes(asked))) return null;
  const card = cards.find((one) => waitsAs(one).includes(asked));
  return !card || card.status === 'snoozed' ? need : null;
}

/**
 * What a row or a group needs them for first, the first thing at a later time than that, and the questions that they put off,
 * as far as none of the questions `shown` says so. A card has one line, however many questions stand on it.
 */
export function needsBeside({ nextNeeded, thenNeeded }: Pick<WorkGroup, 'nextNeeded' | 'thenNeeded'>, shown: readonly InboxCard[], cards: readonly InboxCard[]): WorkstreamNeed[] {
  const later = thenNeeded?.find((need) => compareWhenPoints(nextNeeded, need) !== 0);
  const all = [nextNeeded, ...(thenNeeded ?? []).filter((need) => need === later || need.card)].flatMap((need) => needBeside(need, shown, cards) ?? []);
  return all.filter(({ card }, at) => !card || all.findIndex((one) => one.card === card) === at);
}

/** A question that the person had put off when they asked for it, and until when. */
export interface PutOff {
  id: string;
  until: string | null;
  /** It was open since, and so a question like any other: put off anew it goes, also until the hour that it had before. */
  reopened?: boolean;
}

/** That question, as long as it is still to be answered. Put off anew it is out of the way again. */
export const putOffIn = (cards: readonly InboxCard[], { id, until, reopened = false }: PutOff): InboxCard | undefined =>
  cards.find((card) => card.id === id && (card.status === 'open' || (!reopened && card.status === 'snoozed' && card.snoozedUntil === until)));

/**
 * In the order of Needs you, and after them one that the person put off. Where a thread has asked more than once, the newest
 * question comes first and the older ones right after it.
 */
export function asksInOrder(cards: readonly InboxCard[], nowMs: number): InboxCard[] {
  const order = sortOpenCards([...cards], nowMs).sort((a, b) => Number(a.status === 'snoozed') - Number(b.status === 'snoozed'));
  const placed = new Set<string>();
  return order.flatMap((card) => {
    if (!card.threadId) return card;
    if (placed.has(card.threadId)) return [];
    placed.add(card.threadId);
    return order.filter(({ threadId }) => threadId === card.threadId).sort((a, b) => b.askCreatedAt.localeCompare(a.askCreatedAt));
  });
}

/** Whether the person is through with a card. One whose agent went on without them, or that only moved, does not count. */
const isDealtWith = (card: InboxCard | undefined): boolean => !card || (card.status === 'done' ? doneLabel(card.resolutionNote) === 'Done' : card.status !== 'open');

/** "2 of 5": which of those that waited here this one is. Null while it is the only one. */
export function countWords(open: InboxCard, asks: readonly InboxCard[], seen: ReadonlySet<string>, cards: readonly InboxCard[]): string | null {
  const left = new Set(asks.map(({ id }) => id));
  const known = new Map(cards.map((card) => [card.id, card]));
  const dealt = [...seen].filter((id) => !left.has(id) && isDealtWith(known.get(id))).length;
  const all = dealt + asks.length;
  return all > 1 ? `${dealt + asks.findIndex(({ id }) => id === open.id) + 1} of ${all}` : null;
}
