import { isHostAlert, LIST_CUT, sortOpenCards, TEXT_GAP } from '@dusk/shared';
import type { Source } from './environments-api';
import type { InboxCard, TrackerItem } from './types';

/** The tracker issues that a card is about. */
export function issuesOf(card: InboxCard, issues: ReadonlyMap<string, TrackerItem>): TrackerItem[] {
  const ids = Array.isArray(card.metadata?.trackerItemIds) ? card.metadata.trackerItemIds : [];
  return ids.flatMap((id) => issues.get(String(id)) ?? []);
}

/**
 * All that a card is found by, in the list's filter and in Search: what it says, who asks, where, and the issues it is about.
 * An alert is about what every workspace runs on, so the name of one does not find it.
 */
export function cardText(card: InboxCard, issues: ReadonlyMap<string, TrackerItem>, workspace?: string): string {
  // A card of this computer has the name of the computer on itself.
  const { environmentName } = (card.metadata?.environment ?? card) as Partial<Source>;
  return [
    card.title, card.summary, card.body?.replace(LIST_CUT, '').replace(TEXT_GAP, '\n'),
    card.sender, card.threadTitle, environmentName, !isHostAlert(card) && workspace,
    ...card.items.map(({ ask }) => ask),
    ...issuesOf(card, issues).map(({ issueKey, title }) => `${issueKey} ${title}`),
  ].filter(Boolean).join(' ').toLowerCase();
}

/** Empty for a card that is not closed. A closed one can change later on, for example with a new rule, and is no newer for that. */
const closedAt = ({ status, resolvedAt, updatedAt }: InboxCard) => (status === 'done' || status === 'hidden' ? resolvedAt ?? updatedAt : '');

const NEAREST: Record<InboxCard['status'], number> = { open: 0, snoozed: 1, done: 2, hidden: 2 };

/** The card that stands for a thread: the first that waits, else the first in Later, both as the list has them, else the one closed last. */
export function cardOfThread(cards: readonly InboxCard[], threadId: string): InboxCard | undefined {
  const own = cards.filter((card) => card.threadId === threadId);
  return sortOpenCards(own.filter(({ status }) => status === 'open'))[0]
    ?? own.sort((a, b) => NEAREST[a.status] - NEAREST[b.status] || closedAt(b).localeCompare(closedAt(a)))[0];
}
