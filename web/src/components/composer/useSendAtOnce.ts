import { useEffect, useRef, useState } from 'react';
import type { DecisionSelection } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { askOf, isHeld, outgoing, sendAgain, take } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import type { CardReplyState } from './useCardReply';

/** What a button says of answers that do not go out by themselves. */
export type NotOut = 'Not sent' | 'Not confirmed' | 'Waiting';

/** A message for what the card asks now that is not known to have arrived. */
interface Message {
  id: string;
  /** Missing in one that answers nothing. */
  answers?: DecisionSelection[];
  /** Why it stands still. Missing while it is on its way. */
  stands?: NotOut;
  /** Sends it again under its ID. Missing where the agent could get it twice, or where another one goes first. */
  again?: () => void;
  /** Takes it back for a new one. Missing where the person would lose words or files with it. */
  drop?: () => void;
}

function messagesOf(card: InboxCard): Message[] {
  const ask = askOf(card);
  const mine = outgoing().filter((message) => message.cardId === card.id && message.ask === ask);
  return mine.map((message) => {
    const { id, request, stopped, mayHaveArrived } = message;
    const sent = request.to === 'decide' ? request.options : null;
    const failed = stopped && !mayHaveArrived;
    return {
      id,
      answers: sent?.decisions,
      stands: stopped ? (mayHaveArrived ? 'Not confirmed' : 'Not sent') : isHeld(message, mine) ? 'Waiting' : undefined,
      again: failed ? () => sendAgain(id) : undefined,
      drop: failed && !sent?.note && !sent?.attachments?.length ? () => take(id) : undefined,
    };
  });
}

/** What the agent gets of some answers. */
const said = (answers: DecisionSelection[]) => JSON.stringify(answers.map(({ index, choice, overrideText }) => [index, choice, overrideText]));
/** What their questions were when they were given. The server refuses an answer for good once that is no longer so. */
const given = (answers: DecisionSelection[]) => JSON.stringify(answers.map(
  ({ expectedAsk, expectedContext, expectedDefaultAction, expectedPriorAnsweredAt }) => [expectedAsk, expectedContext, expectedDefaultAction, expectedPriorAnsweredAt]
));

/**
 * Sends answers at one press, for a button that then says "Sent". It ends with the word for where they stand when they
 * do not go out by themselves.
 *
 * The same answers never wait twice: another press sends the message that stopped again, under its ID. `gone` goes up
 * when one that a button calls not sent is no longer there, so that it stops saying so.
 */
export function useSendAtOnce(
  card: InboxCard,
  { submit, dirty }: Pick<CardReplyState, 'submit' | 'dirty'>
): { sendAtOnce: (selections: DecisionSelection[]) => Promise<NotOut | undefined>; gone: number } {
  const [gone, setGone] = useState(0);
  const notOut = useRef<string | null>(null);
  // The card is drawn again with every change of its messages.
  useEffect(() => {
    if (!notOut.current || messagesOf(card).some(({ id }) => id === notOut.current)) return;
    notOut.current = null;
    setGone((count) => count + 1);
  });

  const sendAtOnce = async (selections: DecisionSelection[]) => {
    const same = said(selections);
    const find = () => messagesOf(card).findLast(({ answers }) => answers && said(answers) === same);
    const before = find();
    const outdated = Boolean(before && given(before.answers!) !== given(selections));
    if (before && (dirty || (outdated && !before.drop))) {
      cardToast.warning('Nothing was sent', {
        ...cardToastRef(card),
        description: before.stands === 'Not confirmed'
          ? 'An earlier message already answers this, and it may have arrived. Look at that one first.'
          : 'An earlier message already answers this. Press Edit on it to change it or to add to it.',
      });
      notOut.current = before.id;
      return before.stands ?? 'Not sent';
    }
    notOut.current = null;
    if (before && !outdated) before.again?.();
    else {
      before?.drop?.();
      if (!submit(selections)) return 'Not sent';
    }
    const mine = find();
    if (mine?.stands === 'Waiting') {
      cardToast.warning('Waiting for an earlier message', {
        ...cardToastRef(card),
        description: 'That one was not sent. Send it again or remove it, and this one goes out too.',
      });
    }
    notOut.current = mine?.stands ? mine.id : null;
    return mine?.stands;
  };
  return { sendAtOnce, gone };
}
