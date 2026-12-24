import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Hand, watchHand } from '@/lib/hand';
import { mayGo, watchCard } from '@/lib/still-open';
import { settledByWords, type RowModel } from './logic';

const FOLD: KeyframeAnimationOptions = { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
/** Whether the keyboard is at a row. A tap leaves the focus there as well, but nobody sees that or waits for anything there. */
const isPicked = (row: Element | null) =>
  document.hasFocus() && row !== null && (row.matches(':focus-visible') || row.querySelector(':focus-visible') !== null);

type Folded = ReadonlyMap<number, RowModel>;

export interface WaitingRows {
  /** The rows that the person's words settled, and that still stand open. */
  settled: ReadonlySet<number>;
  /** The rows that later words of the person opened again, as they still stand there, folded. */
  opened: Folded;
  /** Opens one of these now, because the person pressed it. */
  open: (index: number) => void;
}

/**
 * The rows that the person's own words settled or opened again, but that still stand as before because somebody is at
 * them. The words are read some seconds after they were sent, and by then a finger, the pointer or the focus may be on
 * the panel. Nothing changes its place below them. Such a row folds or opens, and the card leaves, as soon as they are
 * elsewhere.
 */
export function useWaitingRows(cardId: string, rows: RowModel[], panel: RefObject<HTMLElement | null>): WaitingRows {
  // What was settled when the card opened is folded from the start.
  const [folded, setFolded] = useState<Folded>(() => new Map(rows.filter(settledByWords).map((row) => [row.index, row])));
  /** Whether a row stands folded because of the words. A newer ask can have another item in its place. */
  const isFolded = ({ index, ask }: RowModel) => folded.get(index)?.ask === ask;
  const settled = rows.filter((row) => settledByWords(row) && !isFolded(row));
  const opened = rows.filter((row) => row.answered === null && isFolded(row));
  const waiting = [...settled, ...opened];
  // A button answered them since, or they are gone with an older ask.
  const over = rows.filter((row) => folded.has(row.index) && (!isFolded(row) || (row.answered && !settledByWords(row))));
  const hand = useRef<Hand | null>(null);
  const heights = useRef(new Map<number, number>());
  const rowOf = (index: number) => panel.current?.querySelector<HTMLElement>(`[data-decision-row][data-index="${index}"]`) ?? null;

  const fold = () => {
    const free = hand.current?.here() ? [] : waiting.filter(({ index }) => !isPicked(rowOf(index)));
    if (free.length + over.length === 0) return;
    for (const { index } of free) heights.current.set(index, rowOf(index)?.offsetHeight ?? 0);
    setFolded((before) => {
      const next = new Map(before);
      for (const { index } of [...over, ...free]) next.delete(index);
      for (const row of free) if (settledByWords(row)) next.set(row.index, row);
      return next;
    });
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

  return {
    settled: new Set(settled.map(({ index }) => index)),
    opened: new Map(opened.map(({ index }) => [index, folded.get(index)!])),
    open: (index) => setFolded((before) => new Map([...before].filter(([one]) => one !== index))),
  };
}
