import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Hand, watchHand } from '@/lib/hand';
import { mayGo, watchCard } from '@/lib/still-open';
import { settledByWords, type RowModel } from './logic';

const FOLD: KeyframeAnimationOptions = { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
const keyOf = ({ index, answered }: RowModel) => `${index}|${answered?.answeredAt}`;
/** Whether the keyboard is at a row. A tap leaves the focus there as well, but nobody sees that or waits for anything there. */
const isPicked = (row: Element | null) =>
  document.hasFocus() && row !== null && (row.matches(':focus-visible') || row.querySelector(':focus-visible') !== null);

/**
 * The rows that the person's own words settled, but that still stand open because somebody is at them. The words
 * are read some seconds after they were sent, and by then a finger, the pointer or the focus may be on the panel.
 * Nothing changes its place below them. Such a row folds, and the card leaves, as soon as they are elsewhere.
 */
export function useWaitingRows(cardId: string, rows: RowModel[], panel: RefObject<HTMLElement | null>): ReadonlySet<number> {
  const settled = rows.filter(settledByWords);
  // What was settled when the card opened is folded from the start.
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set(settled.map(keyOf)));
  const waiting = settled.filter((row) => !folded.has(keyOf(row)));
  const hand = useRef<Hand | null>(null);
  const heights = useRef(new Map<number, number>());
  const rowOf = (index: number) => panel.current?.querySelector<HTMLElement>(`[data-decision-row][data-index="${index}"]`) ?? null;

  const fold = () => {
    if (waiting.length === 0 || hand.current?.here()) return;
    const free = waiting.filter(({ index }) => !isPicked(rowOf(index)));
    if (free.length === 0) return;
    for (const { index } of free) heights.current.set(index, rowOf(index)?.offsetHeight ?? 0);
    setFolded((before) => new Set([...before, ...free.map(keyOf)]));
  };
  const latest = useRef(fold);
  useLayoutEffect(() => {
    latest.current = fold;
    fold();
  });

  // The rows below, and on a phone the conversation, glide to their new place.
  useLayoutEffect(() => {
    if (heights.current.size === 0) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const [index, before] of heights.current) {
      const row = rowOf(index);
      if (!still && row && row.offsetHeight < before) row.animate([{ height: `${before}px` }, { height: `${row.offsetHeight}px` }], FOLD);
    }
    heights.current.clear();
  }, [folded]);

  const shown = rows.length > 0;
  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    const look = () => {
      latest.current();
      mayGo();
    };
    const watched = watchHand(node, look);
    hand.current = watched;
    const stop = watchCard(cardId, () => watched.here() || isPicked(node.querySelector('[data-decision-row][data-state="pending"]:focus-within')));
    // What gets the focus next has it only after this.
    const onLeave = () => void setTimeout(look);
    node.addEventListener('focusout', onLeave);
    return () => {
      node.removeEventListener('focusout', onLeave);
      watched.stop();
      hand.current = null;
      stop();
    };
  }, [cardId, panel, shown]);

  return new Set(waiting.map(({ index }) => index));
}
