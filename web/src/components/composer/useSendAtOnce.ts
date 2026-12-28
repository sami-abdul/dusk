import { useEffect, useRef, useState } from 'react';
import { readAnswered } from '@/components/decision/logic';
import type { DecisionSelection } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { fileKey } from '@/lib/draft-store';
import { aboutNow, notIn, typedIn } from '@/lib/earlier-words';
import { asOne } from '@/lib/every-window';
import { askOf, change, filesOf, isHeld, outgoing, sendAgain, take } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import type { CardReplyState } from './useCardReply';

/** What a button says of answers that do not go out by themselves. */
export type NotOut = 'Not sent' | 'Not confirmed' | 'Waiting';

/** A message for what the card asks now that is not known to have arrived. */
interface Message {
  id: string;
  /** Missing in one that answers nothing. */
  answers?: DecisionSelection[];
  /** The questions of the card that they are about by now. */
  about: number[];
  /** Carries a typed answer, a note, attached files or a staged lane. */
  hasExtras: boolean;
  /** The note, the files and the lane that go with the answers. */
  note?: string;
  files: number;
  lane?: 'min' | 'max' | null;
  /** What the person typed for it, and for those that it took the place of. */
  typed: (string | undefined)[];
  /** Why it stands still. Missing while it is on its way. */
  stands?: NotOut;
  /** What the conversation says of that. */
  why?: string;
  /** Sends it again under its ID. Missing where the agent could get it twice, or where it carries extra fields. */
  again?: () => void;
  /** Takes it back for a new one. Missing where it may have arrived, or can go out by itself. */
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
      about: [...new Set(sent?.decisions.flatMap((one) => aboutNow(one, card.items)))],
      hasExtras,
      note: sent?.note,
      files: sent?.attachments?.length ?? 0,
      lane: sent?.lane,
      typed: [message.replaced, ...typedIn(sent?.decisions ?? [], card.items)],
      stands,
      why: (stopped ? message : mine.find((one) => one.stopped))?.reason,
      again: failed && !hasExtras ? () => sendAgain(id) : undefined,
      drop: failed || (stands === 'Waiting' && tries === 0) ? () => take(id) : undefined,
    };
  });
}

/** What the agent gets of some answers. */
const said = (answers: DecisionSelection[]) => JSON.stringify(answers.map(({ index, choice, offered, until, overrideText, quoted }) => [index, choice, offered, until, overrideText, quoted]));
/** What their questions were when they were given. The server refuses an answer for good once that is no longer so. */
const given = (answers: DecisionSelection[]) => JSON.stringify(answers.map(
  ({ reading, expectedAsk, expectedContext, expectedQuote, expectedPlace, expectedApart, expectedDefaultAction, expectedPriorAnsweredAt }) =>
    [reading, expectedAsk, expectedContext, expectedQuote, expectedPlace, expectedApart, expectedDefaultAction, expectedPriorAnsweredAt]
));

/** How long a button says that nothing was sent where nothing waits to be sent: as long as the notice that says why. */
const SAYS_SO_MS = 4_000;
/** Long enough to read why, and to press the button. */
const LONG_MS = 12_000;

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
 * take its place. `bringBack` puts such a message into the box beside what stands there.
 */
export function useSendAtOnce(
  card: InboxCard, reply: Pick<CardReplyState, 'submit' | 'dirty' | 'note' | 'files' | 'lane'>, chosen: DecisionSelection[], bringBack: (id: string) => void
): SendAtOnce {
  const { submit, dirty } = reply;
  // A notice outlasts the drawing that it came from.
  const bringsBack = useRef(bringBack);
  bringsBack.current = bringBack;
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
  const warn = (message: Message, whatNow = 'Your earlier message holds more than this one.'): NotOut => {
    const { id, stands, why, drop } = message;
    cardToast.warning('Nothing was sent', {
      ...cardToastRef(card),
      ...(drop ? {
        description: [why, whatNow].filter(Boolean).join(' '),
        duration: LONG_MS,
        action: { label: 'Bring it back', onAction: () => { if (outgoing().some((one) => one.id === id)) bringsBack.current(id); } },
      } : {
        description: stands === 'Not confirmed'
          ? 'An earlier message already answers this, and it may have arrived. Look at that one first.'
          : 'An earlier message already answers this. Press Edit on it to change it or to add to it.',
      }),
    });
    notOut.current = message.id;
    return message.stands ?? 'Not sent';
  };

  /** `go` hands the answers over, and `withBox` says whether all that the reply box holds goes along. */
  const bring = (selections: DecisionSelection[], go: () => boolean, withBox: boolean): NotOut | undefined => {
    const wanted = new Set(selections.map(({ index }) => index));
    const earlier = messagesOf(card).filter(({ about }) => about.some((index) => wanted.has(index)));
    const last = earlier.at(-1);
    const unconfirmed = earlier.findLast(({ stands }) => stands === 'Not confirmed');
    if (unconfirmed) return warn(unconfirmed);
    const onItsWay = earlier.findLast(({ stands }) => !stands);
    // A second press on the same question is no new answer. One on a question that a plan cut out of it since is, and it did not go out.
    const again = (one: DecisionSelection) => onItsWay!.answers!.some((sent) => sent.index === one.index && sent.expectedQuote === one.expectedQuote && sent.expectedPlace === one.expectedPlace);
    if (onItsWay) return withBox || !selections.every(again) ? warn(onItsWay) : undefined;
    if (last && !withBox && dirty) return warn(last, 'Your earlier message and what stands in the box go out together.');

    const same = !withBox && earlier.length === 1 && said(last!.answers!) === said(selections) && given(last!.answers!) === given(selections);
    if (same && !last!.hasExtras) last!.again?.();
    else {
      // They take the place of what stopped, or waits for one that did, when nothing is lost with it: no answer to another
      // question that still waits, no note, no file and no lane. For the same question the newer answer counts.
      const answered = readAnswered(card);
      const box = withBox ? reply : { note: '', files: [], lane: null };
      const holdsMore = earlier.find(({ id, drop, about, note, files, lane }) =>
        !drop || about.some((index) => !wanted.has(index) && answered[index] === undefined && card.items[index]) ||
        notIn([box.note], [note]) || (lane && box.lane !== lane) ||
        (files > 0 && !(filesOf(id).length > 0 && filesOf(id).every((file) => box.files.some((one) => fileKey(one) === fileKey(file))))));
      if (holdsMore) return warn(holdsMore);
      notOut.current = null;
      const older = earlier.flatMap(({ typed }) => typed);
      const before = new Set(outgoing().map(({ id }) => id));
      // As one, so no window sees the new one without those that it is for, and none of them goes out beside it.
      const isOut = asOne(() => {
        if (!go()) return false;
        // A second press before the page is drawn again sends nothing anew.
        const mine = outgoing().find(({ id }) => !before.has(id));
        if (!mine) return true;
        const replaced = notIn([...selections.map(({ overrideText }) => overrideText), box.note], older);
        if (replaced) change(mine.id, (one) => ({ ...one, replaced }));
        // The newest first, so another window never sees one without the stopped one that holds it back.
        for (const { drop } of [...earlier].reverse()) drop!();
        return true;
      });
      if (!isOut) return heldBack();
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
  const standing = new Map(messagesOf(card).flatMap(({ about, stands }) => (stands ? about.map((index) => [index, stands] as const) : [])));
  return { sendAtOnce: async (selections) => bring(selections, () => submit(selections), false), sendBox, gone, standing };
}
