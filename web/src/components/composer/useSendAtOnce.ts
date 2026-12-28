import { useEffect, useRef, useState } from 'react';
import { readAnswered } from '@/components/decision/logic';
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
  /** Carries a typed answer, a note, attached files or a staged lane. */
  hasExtras: boolean;
  /** Why it stands still. Missing while it is on its way. */
  stands?: NotOut;
  /** Sends it again under its ID. Missing where the agent could get it twice, or where it carries extra fields. */
  again?: () => void;
  /** Takes it back for a new one. Missing where the person would lose words, files, or a lane with it. */
  drop?: () => void;
}

function messagesOf(card: InboxCard): Message[] {
  const ask = askOf(card);
  const mine = outgoing().filter((message) => message.cardId === card.id && message.ask === ask);
  return mine.map((message) => {
    const { id, request, stopped, mayHaveArrived, tries } = message;
    const sent = request.to === 'decide' ? request.options : null;
    const failed = stopped && !mayHaveArrived;
    const stands = stopped ? (mayHaveArrived ? 'Not confirmed' : 'Not sent') : isHeld(message, mine) ? 'Waiting' : undefined;
    const hasExtras = Boolean(sent?.note || sent?.attachments?.length || sent?.lane || sent?.decisions.some(({ overrideText, quoted }) => overrideText && !quoted));
    return {
      id,
      answers: sent?.decisions,
      hasExtras,
      stands,
      again: failed && !hasExtras ? () => sendAgain(id) : undefined,
      drop: (failed || (stands === 'Waiting' && tries === 0)) && !hasExtras ? () => take(id) : undefined,
    };
  });
}

/** What the agent gets of some answers. */
const said = (answers: DecisionSelection[]) => JSON.stringify(answers.map(({ index, choice, offered, until, overrideText }) => [index, choice, offered, until, overrideText]));
/** What their questions were when they were given. The server refuses an answer for good once that is no longer so. */
const given = (answers: DecisionSelection[]) => JSON.stringify(answers.map(
  ({ reading, expectedAsk, expectedContext, expectedDefaultAction, expectedPriorAnsweredAt }) =>
    [reading, expectedAsk, expectedContext, expectedDefaultAction, expectedPriorAnsweredAt]
));

/** How long a button says that nothing was sent where nothing waits to be sent: as long as the notice that says why. */
const SAYS_SO_MS = 4_000;

export interface SendAtOnce {
  /** Sends answers at one press. The reply box holds nothing then. */
  sendAtOnce: (selections: DecisionSelection[]) => Promise<NotOut | undefined>;
  /** Send, for all that the reply box holds and the answers that were chosen. Returns whether it went out. */
  sendBox: () => boolean;
  /** Goes up when a message that a button calls not sent is no longer there, so that it stops saying so. */
  gone: number;
  /**
   * For each question whose answer does not go out by itself, by its place on the card: where that one stands. T3 can refuse
   * one long after its press.
   */
  standing: ReadonlyMap<number, NotOut>;
}

/**
 * Sends the answers of a card, at one press for a button that then says "Sent", or with Send. It ends with the word for where
 * they stand when they do not go out by themselves.
 *
 * No question has two answers that wait: the same ones go out again under the ID of the message that stopped, and others
 * take its place.
 */
export function useSendAtOnce(
  card: InboxCard, { submit, dirty }: Pick<CardReplyState, 'submit' | 'dirty'>, chosen: DecisionSelection[]
): SendAtOnce {
  const [gone, setGone] = useState(0);
  const notOut = useRef<string | null>(null);
  // The card is drawn again with every change of its messages.
  useEffect(() => {
    if (!notOut.current || messagesOf(card).some(({ id }) => id === notOut.current)) return;
    notOut.current = null;
    setGone((count) => count + 1);
  });

  /** The reply box took nothing, such as right after the ask changed, so nothing lies anywhere that a button could tell of later. */
  const heldBack = (): NotOut => {
    setTimeout(() => setGone((count) => count + 1), SAYS_SO_MS);
    return 'Not sent';
  };
  const warn = (message: Message): NotOut => {
    cardToast.warning('Nothing was sent', {
      ...cardToastRef(card),
      description: message.stands === 'Not confirmed'
        ? 'An earlier message already answers this, and it may have arrived. Look at that one first.'
        : 'An earlier message already answers this. Press Edit on it to change it or to add to it.',
    });
    notOut.current = message.id;
    return message.stands ?? 'Not sent';
  };

  /** `go` hands the answers over, and `withBox` says whether all that the reply box holds goes along. */
  const bring = (selections: DecisionSelection[], go: () => boolean, withBox: boolean): NotOut | undefined => {
    const wanted = new Set(selections.map(({ index }) => index));
    const earlier = messagesOf(card).filter(({ answers }) => answers?.some(({ index }) => wanted.has(index)));
    const last = earlier.at(-1);
    const unconfirmed = earlier.findLast(({ stands }) => stands === 'Not confirmed');
    if (unconfirmed) return warn(unconfirmed);
    const onItsWay = earlier.findLast(({ stands }) => !stands);
    if (onItsWay) return withBox ? warn(onItsWay) : undefined;
    if (last && !withBox && dirty) return warn(last);

    const same = !withBox && earlier.length === 1 && said(last!.answers!) === said(selections) && given(last!.answers!) === given(selections);
    if (same && !last!.hasExtras) last!.again?.();
    else {
      // They take the place of what stopped, or waits for one that did, when nothing is lost with it: no word of the person,
      // and no answer to another question that still waits.
      const answered = readAnswered(card);
      const isWhole = earlier.every(({ drop, answers }) =>
        drop && answers!.every(({ index }) => wanted.has(index) || answered[index] !== undefined || !card.items[index]));
      if (!isWhole) return warn(last!);
      notOut.current = null;
      if (!go()) return heldBack();
      for (const { drop } of earlier) drop!();
    }
    const mine = messagesOf(card).findLast(({ answers }) => answers && said(answers) === said(selections));
    if (mine?.stands === 'Waiting') {
      cardToast.warning('Waiting for an earlier message', {
        ...cardToastRef(card),
        description: 'That one was not sent. Send it again or remove it, and this one goes out too.',
      });
    }
    notOut.current = mine?.stands ? mine.id : null;
    return mine?.stands;
  };

  const sendBox = (): boolean => {
    if (chosen.length === 0) return submit();
    let isOut = false;
    bring(chosen, () => (isOut = submit()), true);
    return isOut;
  };
  // The newest message counts for a question that two of them answer.
  const standing = new Map(messagesOf(card).flatMap(({ answers = [], stands }) => answers.flatMap(({ index }) => (stands ? [[index, stands] as const] : []))));
  return { sendAtOnce: async (selections) => bring(selections, () => submit(selections), false), sendBox, gone, standing };
}
