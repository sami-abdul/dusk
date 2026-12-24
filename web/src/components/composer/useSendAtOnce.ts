import { useEffect, useRef } from 'react';
import type { DecisionSelection } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { askOf, isHeld, outgoing, sendAgain } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import type { CardReplyState } from './useCardReply';
import { getCardEditingItemId, getCardOutboxItems, isCardOutboxPaused, type MessageQueueState } from './useMessageQueue';

/** What a button says of answers that are not out. */
export type NotOut = 'Not sent' | 'Not confirmed' | 'Waiting';

/** A message of a card that is not known to be out. */
interface Message {
  id: string;
  /** Missing in one that answers nothing, or another ask. */
  answers?: DecisionSelection[];
  /** Why it stands still. Missing while it is on its way. */
  stands?: NotOut;
  /** It is with the server right now. */
  leaves?: boolean;
  /** Sends it again under its ID. Missing where the agent could get it twice, or where another one goes first. */
  again?: () => void;
}

/** The messages to the T3 of this computer. Not the one that the person is changing: the next message takes its place. */
function ownMessages({ id: cardId, askMessageId }: InboxCard, retry: MessageQueueState['retryItem']): Message[] {
  const changing = getCardEditingItemId(cardId);
  let held = isCardOutboxPaused(cardId);
  return getCardOutboxItems(cardId).filter(({ delivery }) => delivery !== 'sent').flatMap((item, place) => {
    const { id, delivery, payload, timedOut } = item;
    const failed = delivery === 'failed';
    const stands = failed ? (timedOut ? 'Not confirmed' : 'Not sent') : delivery === 'queued' && held ? 'Waiting' : undefined;
    // What the server refused because the card changed comes back to the card by itself.
    const repeats = stands && place === 0 && !timedOut && !item.nonRetryable && item.errorStatus !== 409;
    held ||= failed || id === changing;
    return id === changing ? [] : [{
      id, stands, leaves: delivery === 'sending',
      answers: payload.expectedAskMessageId === (askMessageId ?? null) ? payload.decisions : undefined,
      again: repeats ? () => retry(id) : undefined,
    }];
  });
}

/** The messages to a paired machine that answer what the card asks now. */
function linkedMessages(card: InboxCard): Message[] {
  const ask = askOf(card);
  const mine = outgoing().filter((message) => message.cardId === card.id && message.ask === ask);
  return mine.map((message) => {
    const { id, request, stopped, mayHaveArrived } = message;
    return {
      id,
      answers: request.to === 'decide' ? request.options.decisions : undefined,
      stands: stopped ? (mayHaveArrived ? 'Not confirmed' : 'Not sent') : isHeld(message, mine) ? 'Waiting' : undefined,
      again: stopped && !mayHaveArrived ? () => sendAgain(id) : undefined,
    };
  });
}

/** What the agent gets of some answers. */
const said = (answers: DecisionSelection[]) => JSON.stringify(answers.map(({ index, choice, overrideText }) => [index, choice, overrideText]));

/**
 * Sends answers at one press, for a button that then says "Sent". It ends once they are out, or with the word for
 * where they stand. `submit` alone ends as soon as they are in the queue, also when they never leave it.
 *
 * The same answers are never in the queue twice: another press sends the message that failed again, under its ID.
 */
export function useSendAtOnce(
  card: InboxCard,
  retry: MessageQueueState['retryItem'],
  { submit, dirty }: Pick<CardReplyState, 'submit' | 'dirty'>
): (selections: DecisionSelection[]) => Promise<NotOut | undefined> {
  const linked = Boolean(card.metadata.environment);
  const messages = () => (linked ? linkedMessages(card) : ownMessages(card, retry));
  const waits = useRef<{ id: string; left?: boolean; ends: (stands?: NotOut) => void } | null>(null);
  const look = () => {
    const { current } = waits;
    if (!current) return;
    const mine = messages().find(({ id }) => id === current.id);
    if (mine && !mine.stands) {
      current.left = mine.leaves;
      return;
    }
    waits.current = null;
    // One that is gone is out, unless it was taken back before it left.
    current.ends(mine ? mine.stands : current.left ? undefined : 'Not sent');
  };
  // The card is drawn again with every change of its queue.
  useEffect(look);

  return async (selections) => {
    const same = said(selections);
    const find = () => messages().findLast(({ answers }) => answers && said(answers) === same);
    const before = find();
    if (before && dirty) {
      cardToast.warning('Nothing was sent', {
        ...cardToastRef(card),
        description: 'An earlier message already answers this. Press Edit on it to send what you added with it.',
      });
      return 'Not sent';
    }
    if (before) before.again?.();
    else if (!(await submit(selections))) return 'Not sent';
    const mine = find();
    // An answer to a paired machine can be on its way for hours, and its row says so.
    const stands = !mine || linked ? mine?.stands : await new Promise<NotOut | undefined>((ends) => {
      waits.current = { id: mine.id, ends };
      look();
    });
    if (stands === 'Waiting') {
      cardToast.warning('Waiting for an earlier message', {
        ...cardToastRef(card),
        description: 'That one was not sent. Send it again or remove it, and this one goes out too.',
      });
    }
    return stands;
  };
}
