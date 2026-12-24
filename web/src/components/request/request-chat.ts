import { requestParts } from '@dusk/shared/card-requests';
import type { ChatMessage } from '@/components/chat/grouping';
import { cardSource } from '@/lib/card-kinds';
import type { InboxCard } from '@/lib/types';

/** A message that went from a card to an agent, with the person's words alone as its text. */
export function withOwnWords(message: ChatMessage): ChatMessage {
  const parts = message.side === 'out' ? requestParts(message.text) : null;
  return parts ? { ...message, text: parts.words, truncated: false, along: { text: parts.rest, cut: message.truncated ?? false } } : message;
}

/**
 * The conversation of a card that no thread waited behind: the card itself, then what the person asked for and what came
 * since. `talk` is what the page has of the thread, from its beginning when `whole`.
 */
export function withCard(card: InboxCard, talk: ChatMessage[], whole: boolean): ChatMessage[] {
  const id = `card:${card.id}`;
  const { request } = card;
  const rest = !request ? talk : talk.some((message) => message.id === request.messageId)
    // The server cuts a long message short, and the card has these words in full.
    ? talk.map((message) => (message.id === request.messageId && !message.along ? {
      ...message, side: 'out' as const, sender: 'You', text: request.words, truncated: false, along: { text: '', cut: message.truncated ?? false },
    } : message))
    // T3 has it, or gets it at this moment, and the conversation does not show it yet.
    : whole ? [{ id: request.messageId, side: 'out', sender: 'You', sentAt: request.askedAt, text: request.words } satisfies ChatMessage, ...talk]
    : talk;
  const first = rest.find(({ sentAt }) => sentAt)?.sentAt;
  return [{
    id, bubble: id, side: 'in', variant: 'card', sender: cardSource(card), text: card.body?.trim() ? card.body : card.summary,
    // The next day's card takes over a request that is under way, and the conversation then began before it.
    sentAt: first && Date.parse(first) < Date.parse(card.askCreatedAt) ? null : card.askCreatedAt,
  }, ...rest];
}
