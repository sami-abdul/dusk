import { takesRequest } from '@dusk/shared/card-requests';
import type { Tone } from '@/components/ToneBadge';
import type { Source } from './environments-api';
import type { CardRequest, CardRequestState, InboxCard } from './types';

/*
 * A card that no thread waits behind, such as due tasks, takes words for an agent. From then on it belongs to the thread
 * of that agent, and what the agent asks stands in it.
 */

/** Whether words on this card answer nothing: they start an agent, or go to one that asks nothing now. */
export const asksNothing = (card: InboxCard): boolean => (card.request ? !card.request.ask : takesRequest(card));

/** What an answer on this card is for. It has the ID and group of the card on the page, which keeps the box and its messages. */
export const askedOn = (card: InboxCard): InboxCard =>
  card.request?.ask
    ? { ...card.request.ask, id: card.id, workspace: card.workspace, groupId: card.groupId }
    : asksNothing(card) ? { ...card, items: [] } : card;

/** The IDs that a card waits under: its own, and that of what its agent asks. */
export const waitsAs = ({ id, request }: InboxCard): string[] => (request?.ask ? [id, request.ask.id] : [id]);

/**
 * The card that a link names. A failed run alerts once, maybe before the agent's own report on it arrives. That report
 * then has a card of its own in place of the one the alert names, so the link opens it. What the agent of a card asks
 * stands in that card, so a link to the ask opens it too.
 */
export function linkedCard(cards: readonly InboxCard[], id: string): InboxCard | undefined {
  return cards.find((card) => card.id === id) ?? cards.find(({ request, metadata, threadId }) => {
    const run = (metadata?.environment as Source | undefined)?.runId;
    return request?.ask?.id === id || (run !== undefined && id === `${threadId}/failed:${run}`);
  });
}

const STATES: Record<CardRequestState, { words: string; tone: Tone } | null> = {
  starting: { words: 'An agent starts', tone: 'neutral' },
  working: { words: 'An agent works on it', tone: 'neutral' },
  asks: { words: 'The agent asks you', tone: 'high' },
  answered: { words: 'The agent answered', tone: 'brand' },
  failed: { words: 'The agent stopped with an error', tone: 'urgent' },
  // Nobody knows. The card and its row say of every machine that it is out of reach.
  away: null,
};

/** How the agent of a card stands, as far as that is known. */
export const agentState = ({ state }: CardRequest) => STATES[state];
