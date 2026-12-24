import { isHostAlert } from './alerts.js';
import type { InboxCard } from './types.js';

/*
 * Cards that no thread of T3 waits behind, such as due tasks or a review. Words typed on one start an agent with them,
 * and the card then belongs to that agent's thread.
 */

type Card = Pick<InboxCard, 'kind' | 'metadata'>;

/** Somebody's message at a tool, such as Slack. What the person writes there goes to that person, in Comms, and never to an agent. */
export const isMessageCard = ({ kind, metadata }: Card): boolean => kind === 'linked_item' && typeof metadata.commsId === 'string';

/** Whether words are the answer of a card. A sign-in and a draft for somebody else have a confirmation of their own. */
export const isAnsweredInWords = ({ kind }: Pick<Card, 'kind'>): boolean => kind !== 'auth_grant' && kind !== 'outbound_draft';

/** Whether an agent takes words for this card, although no thread waits for them. One that proposes an answer is answered itself. */
export const takesRequest = (card: Card & Pick<InboxCard, 'source' | 'threadId' | 'items'>): boolean =>
  !card.threadId && !isHostAlert(card) && !isMessageCard(card) && isAnsweredInWords(card) && !card.items.some(({ hasDefault }) => hasDefault);

/** What an agent gets with the person's words begins like this, below a line. */
const WITH_WORDS = 'The words above the line ';
const LINE = '\n\n---\n\n';

/**
 * The person's words in a message that went from a card to an agent, and what the agent got with them. Null for any other
 * message. The last such line counts: the words may hold one too, and the data below them never does.
 */
export function requestParts(text: string): { words: string; rest: string } | null {
  const at = text.lastIndexOf(LINE + WITH_WORDS);
  return at < 0 ? null : { words: text.slice(0, at), rest: text.slice(at + LINE.length) };
}
