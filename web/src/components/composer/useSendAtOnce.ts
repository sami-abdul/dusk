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
  /** Stopped after an error or refusal. */
  stopped: boolean;
  /** Carries a note, attached files, or a staged lane alongside the answers. */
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
    const { id, request, stopped, mayHaveArrived } = message;
    const sent = request.to === 'decide' ? request.options : null;
    const failed = stopped && !mayHaveArrived;
    const hasExtras = Boolean(sent?.note || sent?.attachments?.length || sent?.lane);
    return {
      id,
      answers: sent?.decisions,
      stopped: Boolean(stopped),
      hasExtras,
      stands: stopped ? (mayHaveArrived ? 'Not confirmed' : 'Not sent') : isHeld(message, mine) ? 'Waiting' : undefined,
      again: failed && !hasExtras ? () => sendAgain(id) : undefined,
      drop: failed && !hasExtras ? () => take(id) : undefined,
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
  sendAtOnce: (selections: DecisionSelection[]) => Promise<NotOut | undefined>;
  /** Goes up when a message that a button calls not sent is no longer there, so that it stops saying so. */
  gone: number;
  /**
   * For each question whose answer does not go out by itself, by its place on the card: where that one stands. T3 can refuse
   * one long after its press.
   */
  standing: ReadonlyMap<number, NotOut>;
}

/**
 * Sends answers at one press, for a button that then says "Sent". It ends with the word for where they stand when they
 * do not go out by themselves.
 *
 * The same answers never wait twice: another press sends the message that stopped again, under its ID.
 */
export function useSendAtOnce(card: InboxCard, { submit, dirty }: Pick<CardReplyState, 'submit' | 'dirty'>): SendAtOnce {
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

  const sendAtOnce = async (selections: DecisionSelection[]) => {
    const same = said(selections);
    const wanted = new Set(selections.map(({ index }) => index));
    const current = messagesOf(card);
    const find = () => messagesOf(card).findLast(({ answers }) => answers && said(answers) === same);
    const overlapping = current.filter(({ answers }) => answers?.some(({ index }) => wanted.has(index)));
    const unconfirmed = overlapping.findLast(({ stands }) => stands === 'Not confirmed');
    const warn = (message: Message) => {
      cardToast.warning('Nothing was sent', {
        ...cardToastRef(card),
        description: message.stands === 'Not confirmed'
          ? 'An earlier message already answers this, and it may have arrived. Look at that one first.'
          : 'An earlier message already answers this. Press Edit on it to change it or to add to it.',
      });
      notOut.current = message.id;
      return message.stands ?? 'Not sent';
    };
    if (unconfirmed) return warn(unconfirmed);
    const inFlight = overlapping.findLast(({ stopped }) => !stopped);
    if (inFlight) {
      notOut.current = inFlight.stands ? inFlight.id : null;
      return inFlight.stands;
    }

    const exact = overlapping.length === 1 && said(overlapping[0].answers!) === same ? overlapping[0] : undefined;
    if (exact) {
      const outdated = given(exact.answers!) !== given(selections);
      if (dirty || exact.hasExtras || (outdated && !exact.drop)) return warn(exact);
      notOut.current = null;
      if (!outdated) {
        exact.again?.();
      } else {
        exact.drop?.();
        if (!submit(selections)) return heldBack();
      }
    } else if (overlapping.length > 0) {
      // An earlier multi-question message stopped (e.g. another window answered one of its questions). Drop it when
      // every other question in it is already answered or gone and no note, files, or lane would be lost.
      const answered = readAnswered(card);
      const replaceable =
        !dirty &&
        overlapping.every(
          ({ drop, answers }) =>
            drop && answers!.every(({ index }) => wanted.has(index) || answered[index] !== undefined || !card.items[index])
        );
      if (!replaceable) return warn(overlapping.at(-1)!);
      notOut.current = null;
      for (const message of overlapping) message.drop?.();
      if (!submit(selections)) return heldBack();
    } else {
      notOut.current = null;
      if (!submit(selections)) return heldBack();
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
  // The newest message counts for a question that two of them answer.
  const standing = new Map(messagesOf(card).flatMap(({ answers = [], stands }) => answers.flatMap(({ index }) => (stands ? [[index, stands] as const] : []))));
  return { sendAtOnce, gone, standing };
}
