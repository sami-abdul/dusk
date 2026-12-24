import type { Source } from './environments-api';
import type { InboxCard, TrackerItem } from './types';

/** The tracker issues that a card is about. */
export function issuesOf(card: InboxCard, issues: ReadonlyMap<string, TrackerItem>): TrackerItem[] {
  const ids = Array.isArray(card.metadata?.trackerItemIds) ? card.metadata.trackerItemIds : [];
  return ids.flatMap((id) => issues.get(String(id)) ?? []);
}

/** All that a card is found by, in the list's filter and in Search: what it says, who asks, where, and the issues it is about. */
export function cardText(card: InboxCard, issues: ReadonlyMap<string, TrackerItem>, workspace?: string): string {
  // A card of this computer has the name of the computer on itself.
  const { environmentName } = (card.metadata?.environment ?? card) as Partial<Source>;
  return [
    card.title, card.summary, card.body, card.sender, card.threadTitle, environmentName, workspace,
    ...card.items.map(({ ask }) => ask),
    ...issuesOf(card, issues).map(({ issueKey, title }) => `${issueKey} ${title}`),
  ].filter(Boolean).join(' ').toLowerCase();
}

const NEAREST: Record<InboxCard['status'], number> = { open: 0, snoozed: 1, done: 2, hidden: 2 };

/** The card that stands for a thread: one that waits, else one in Later, else the one closed last. */
export function cardOfThread(cards: readonly InboxCard[], threadId: string): InboxCard | undefined {
  return cards
    .filter((card) => card.threadId === threadId)
    // A closed card can change later on, for example with a new rule, and is no newer for that.
    .sort((a, b) => NEAREST[a.status] - NEAREST[b.status] || (b.resolvedAt ?? b.updatedAt).localeCompare(a.resolvedAt ?? a.updatedAt))[0];
}
