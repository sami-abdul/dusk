import { useEffect, useRef, useState, type RefObject } from 'react';
import { ASK_READ_WAIT_MS } from '@dusk/shared';
import { hasOpenMenu } from '@/lib/hand';
import type { InboxCard } from '@/lib/types';

/** When this page first saw that a plan reads an ask. The server's clock can be another one than the viewer's. */
const seen = new Map<string, number>();
/** How far the two clocks may be apart. A reading that began longer ago has failed, or nobody ended it. */
const CLOCKS_APART_MS = 120_000;
/** How often the page looks whether the person has left the questions. */
const LOOK_AGAIN_MS = 400;

/** How long the buttons still wait for what the plan reads, or 0. */
function readsFor({ id, status, askReadSince, askReading }: InboxCard): number {
  if (status !== 'open' || !askReadSince || askReading) return 0;
  const now = Date.now();
  if (now - Date.parse(askReadSince) > ASK_READ_WAIT_MS + CLOCKS_APART_MS) return 0;
  const key = `${id}|${askReadSince}`;
  if (!seen.has(key)) seen.set(key, now);
  return Math.max(0, seen.get(key)! + ASK_READ_WAIT_MS - now);
}

/** Whether only the reading of an ask is another one. */
const isLateReading = (shown: InboxCard, card: InboxCard): boolean =>
  shown.id === card.id && shown.status === card.status && shown.askMessageId === card.askMessageId && shown.askReading?.id !== card.askReading?.id;

/** Whether the person is at the questions of a card: with the pointer of a mouse, with the focus, or in the menu of one. */
export function atQuestions(detail: HTMLElement | null): boolean {
  const panel = detail?.querySelector('[data-decision-panel]');
  return Boolean(panel && (panel.contains(document.activeElement) || panel.matches(':hover') || hasOpenMenu(panel)));
}

/**
 * The card as its questions show it. While a plan reads the ask, for a few seconds, the place of the buttons waits
 * (`reads`). A reading that comes later than that shows once the person has left the questions: no button changes
 * under a pointer, a finger or the focus. `isBusy` says whether they are there. The server refuses an answer to the
 * older reading, so until then nothing goes out that nobody saw.
 */
export function useSteadyAsk(card: InboxCard, isBusy: RefObject<() => boolean>): { ask: InboxCard; reads: boolean } {
  const [, lookAgain] = useState(0);
  const shown = useRef(card);
  const waited = useRef(false);
  const left = readsFor(card);
  const holds = !waited.current && isLateReading(shown.current, card) && isBusy.current();
  waited.current = left > 0;
  if (!holds) shown.current = card;
  useEffect(() => {
    if (left === 0 && !holds) return;
    const timer = setTimeout(() => lookAgain((count) => count + 1), holds ? LOOK_AGAIN_MS : left);
    return () => clearTimeout(timer);
  });
  return { ask: shown.current, reads: left > 0 };
}
