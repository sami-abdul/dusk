import { useEffect, useRef, useState, type RefObject } from 'react';
import { ASK_READ_WAIT_MS } from '@dusk/shared';
import type { InboxCard } from '@/lib/types';
import { readAnswered, readRevisions } from './logic';

/** When this page first saw that a plan reads an ask. The server's clock can be another one than the viewer's. */
const seen = new Map<string, number>();
/** How far the two clocks may be apart. A reading that began longer ago has failed, or nobody ended it. */
const CLOCKS_APART_MS = 120_000;
/** How often the page looks whether the person has left the questions. */
export const LOOK_AGAIN_MS = 400;

/** Draws a part of the page again after so long, for as long as there is something to look at. */
export function useLookAgain(after: number | null) {
  const [, lookAgain] = useState(0);
  useEffect(() => {
    if (after === null) return;
    const timer = setTimeout(() => lookAgain((count) => count + 1), after);
    return () => clearTimeout(timer);
  });
}

/** How long the buttons still wait for what the plan reads, or 0. */
function readsFor({ id, status, askReadSince, askReading }: InboxCard): number {
  if (status !== 'open' || !askReadSince || askReading) return 0;
  const now = Date.now();
  if (now - Date.parse(askReadSince) > ASK_READ_WAIT_MS + CLOCKS_APART_MS) return 0;
  const key = `${id}|${askReadSince}`;
  if (!seen.has(key)) seen.set(key, now);
  return Math.max(0, seen.get(key)! + ASK_READ_WAIT_MS - now);
}

/** Whether a card asks the same as before, so only what was read of it, or answered, can be new. */
const isSameAsk = (shown: InboxCard, card: InboxCard): boolean =>
  shown.id === card.id && shown.status === card.status && shown.askMessageId === card.askMessageId;

/** What was pressed on a card so far, here or in another window, by its times. What words settled waits as well, see `useWaitingRows`. */
function pressesOn(card: InboxCard): string {
  const answers = readAnswered(card);
  return Object.entries(readRevisions(card)).filter(([index]) => answers[Number(index)]?.by !== 'words').map(([, at]) => at).sort().join();
}

/**
 * The card as its questions show it. While a plan reads the ask, for a few seconds, the place of the buttons waits
 * (`reads`), but not for somebody who is at the buttons already. A reading that comes later than that shows once the person
 * has left the questions, or with the next press on the card: no button changes under a pointer, a finger or the focus.
 * `isBusy` says whether they are there, and where the place of the buttons `waits`, whether they answer already and so have
 * them. The server refuses an answer to the older reading, so until then nothing goes out that nobody saw.
 */
export function useSteadyAsk(card: InboxCard, isBusy: RefObject<(waits: boolean) => boolean>): { ask: InboxCard; reads: boolean } {
  const shown = useRef(card);
  const waits = useRef(false);
  /** The start of a reading that found somebody at the buttons. These stay then. */
  const keeps = useRef<string | null>(null);
  const waited = waits.current;
  const left = readsFor(card);
  const isSame = isSameAsk(shown.current, card);
  if (left > 0 && !waited && isSame && isBusy.current(false)) keeps.current = card.askReadSince!;
  waits.current = left > 0 && keeps.current !== card.askReadSince;
  const isLate = isSame && shown.current.askReading?.id !== card.askReading?.id && pressesOn(shown.current) === pressesOn(card);
  const holds = isLate && isBusy.current(waited);
  if (!holds) shown.current = card;
  useLookAgain(holds ? LOOK_AGAIN_MS : left || null);
  return { ask: shown.current, reads: waits.current };
}
