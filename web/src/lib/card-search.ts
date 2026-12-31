import { isHostAlert, LIST_CUT, sortOpenCards, TEXT_GAP } from '@dusk/shared';
import { isFlowCard } from '@dusk/shared/flow';
import { plainWords } from '@dusk/shared/markdown';
import { byClosing, byReturn } from './closed-reason';
import type { Source } from './environments-api';
import type { InboxCard, TrackerItem } from './types';

/** The tracker issues that a card is about. */
export function issuesOf(card: InboxCard, issues: ReadonlyMap<string, TrackerItem>): TrackerItem[] {
  const ids = Array.isArray(card.metadata?.trackerItemIds) ? card.metadata.trackerItemIds : [];
  return ids.flatMap((id) => issues.get(String(id)) ?? []);
}

const cardOwnWords = new WeakMap<InboxCard, string>();
const issueWords = new WeakMap<TrackerItem, string>();

/** Plain words and raw text together, so search finds both words split by marks and link addresses. */
function searchable(text: string | null | undefined): string {
  if (!text) return '';
  const plain = plainWords(text);
  return plain === text ? text : `${plain} ${text}`;
}

function ownWordsOf(card: InboxCard): string {
  let words = cardOwnWords.get(card);
  if (words === undefined) {
    // A card of this computer has the name of the computer on itself.
    const { environmentName } = (card.metadata?.environment ?? card) as Partial<Source>;
    const body = card.body ? card.body.replace(LIST_CUT, '').replace(TEXT_GAP, '\n') : '';
    words = [
      searchable(card.title),
      searchable(card.summary),
      searchable(body),
      searchable(card.sender),
      searchable(card.threadTitle),
      isFlowCard(card) && searchable(card.metadata.flowPlace),
      environmentName,
      ...card.items.map(({ ask }) => searchable(ask)),
    ].filter(Boolean).join(' ').toLowerCase();
    cardOwnWords.set(card, words);
  }
  return words;
}

function issueWordsOf(issue: TrackerItem): string {
  let words = issueWords.get(issue);
  if (words === undefined) {
    words = `${issue.issueKey} ${searchable(issue.title)}`.toLowerCase();
    issueWords.set(issue, words);
  }
  return words;
}

/**
 * All that a card is found by, in the list's filter and in Search: what it says, who asks, where, and the issues it is about.
 * An alert is about what every group runs on, so the name of one does not find it.
 */
export function cardText(card: InboxCard, issues: ReadonlyMap<string, TrackerItem>, group?: string | null): string {
  const linked = issuesOf(card, issues).map(issueWordsOf);
  const here = !isHostAlert(card) && group ? group.toLowerCase() : null;
  return [ownWordsOf(card), here, ...linked].filter(Boolean).join(' ');
}

/** The card that stands for a thread: the first that waits, else the first in Later, else the one closed last, each as its list has them. */
export function cardOfThread(cards: readonly InboxCard[], threadId: string): InboxCard | undefined {
  const own = cards.filter((card) => card.threadId === threadId);
  return sortOpenCards(own.filter(({ status }) => status === 'open'))[0]
    ?? own.filter(({ status }) => status === 'snoozed').sort(byReturn)[0]
    ?? own.sort(byClosing)[0];
}
