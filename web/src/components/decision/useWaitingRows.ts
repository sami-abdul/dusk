import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Hand, hasOpenMenu, watchHand } from '@/lib/hand';
import { mayGo, watchCard } from '@/lib/still-open';
import type { InboxCard } from '@/lib/types';
import { settledByWords, type RowModel } from './logic';

const FOLD: KeyframeAnimationOptions = { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
/** Whether the keyboard is at a row, or at any part. A tap leaves the focus there as well, but nobody sees that or waits for anything there. */
const isPicked = (part: Element | null) =>
  part !== null && document.hasFocus() && (part.matches(':focus-visible') || part.querySelector(':focus-visible') !== null);

/** Whether somebody types in one of the rows. A change in any row would push the field away from the caret. */
const isTyping = (panel: Element | null) => document.hasFocus() && panel?.querySelector('textarea:focus') != null;

type Folded = ReadonlyMap<number, RowModel>;

/** Which move of the person gave a row its day, if one did. */
const moveOf = ({ moved }: RowModel) => moved && `${moved.day} ${moved.messageId}`;
const dayOf = (row: RowModel) => JSON.stringify([row.ask, row.deadline, moveOf(row)]);

export interface WaitingRows {
  /** The rows that the person's words settled, and that still stand open. */
  settled: ReadonlySet<number>;
  /** The rows that later words of the person opened again, as they still stand there, folded. */
  opened: Folded;
  /** Opens one of these now, because the person pressed it. */
  open: (index: number) => void;
  /** The rows that got another day from the person's words, or their old one back, and that still show the one before. */
  moves: ReadonlySet<number>;
  /** A row with the day that it shows. */
  shown: (row: RowModel) => RowModel;
  /** The words that keep the card open, as the line above the rows shows them. */
  kept: InboxCard['keptBy'];
  /** The next day of this row shows at once, because the person pressed Undo there. Null is for the words that keep the card open. Returns a callback to cancel if the server refuses. */
  movesNow: (index: number | null) => () => void;
  /** Whether somebody is at the questions right now: with the pointer, a finger or the keyboard, or in the menu of one. */
  isThere: () => boolean;
}

/**
 * The rows that the person's own words settled, opened again or moved to another day, but that still stand as before because
 * somebody is at them. The words are read some seconds after they were sent, and by then a finger, the pointer or the focus
 * may be on the panel. Nothing changes its place below them. Such a row folds, opens or shows its new day, and the card
 * leaves, as soon as they are elsewhere.
 */
export function useWaitingRows(cardId: string, rows: RowModel[], panel: RefObject<HTMLElement | null>, keptBy?: InboxCard['keptBy']): WaitingRows {
  // What was settled when the card opened is folded from the start.
  const [folded, setFolded] = useState<Folded>(() => new Map(rows.filter(settledByWords).map((row) => [row.index, row])));
  /** Whether a row stands folded because of the words. A newer ask can have another item in its place. */
  const isFolded = ({ index, ask }: RowModel) => folded.get(index)?.ask === ask;
  const settled = rows.filter((row) => settledByWords(row) && !isFolded(row));
  const opened = rows.filter((row) => row.answered === null && isFolded(row));
  const waiting = [...settled, ...opened];
  // A button answered them since, or they are gone with an older ask.
  const over = rows.filter((row) => folded.has(row.index) && (!isFolded(row) || (row.answered && !settledByWords(row))));
  /** The rows as they were when their day last came through. */
  const [days, setDays] = useState<ReadonlyMap<number, RowModel>>(() => new Map(rows.map((row) => [row.index, row])));
  const isMove = (row: RowModel) => {
    const before = days.get(row.index);
    // A day from "Not now" comes with the press on it, like any answer from a button.
    return before?.ask === row.ask && moveOf(before) !== moveOf(row) && row.moved?.messageId !== null;
  };
  // A line that comes or goes above the rows would move them.
  const [kept, setKept] = useState(keptBy);
  /** Pending Undo presses, each stamped so a refused one only cancels itself and only lets its own state change through. */
  const undone = useRef(new Map<number | null, { marks: Set<number>; was: string }>());
  const marks = useRef(0);
  const hand = useRef<Hand | null>(null);
  const heights = useRef(new Map<number, number>());
  /** The box of a default that this row shares with others. It goes when they fold. */
  const sharedBy = (index: number) => panel.current?.querySelector(`[data-shared-default][data-for~="${index}"]`) ?? null;
  const rowOf = (index: number) => panel.current?.querySelector<HTMLElement>(`[data-decision-row][data-index="${index}"]`) ?? null;

  const isHeld = () => hand.current !== null && (hand.current.here() || isTyping(panel.current) || hasOpenMenu(panel.current));
  const fold = () => {
    const held = isHeld();
    // One that opens again can join the questions of such a default, which then moves below it and loses the keyboard.
    const atShared = isPicked(panel.current?.querySelector('[data-shared-default]:focus-within') ?? null);
    const isFree = (row: RowModel) => !held && !isPicked(rowOf(row.index)) && !isPicked(sharedBy(row.index)) && !(atShared && opened.includes(row));
    const due = rows.filter((row) => {
      const before = days.get(row.index);
      const rowUndo = undone.current.get(row.index);
      const canUndo = before !== undefined && rowUndo !== undefined && rowUndo.was === moveOf(before);
      return (!before || dayOf(before) !== dayOf(row)) && (!isMove(row) || canUndo || isFree(row));
    });
    if (due.length > 0) {
      for (const row of due) undone.current.delete(row.index);
      setDays((before) => new Map([...before, ...due.map((row) => [row.index, row] as const)]));
    }
    const keptUndo = undone.current.get(null);
    if (kept?.messageId !== keptBy?.messageId && (!held || (kept !== undefined && keptUndo?.was === kept.messageId))) {
      if (keptUndo) undone.current.delete(null);
      setKept(keptBy);
    }
    const free = waiting.filter(isFree);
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
    const stop = watchCard(cardId, () => watched.here() || hasOpenMenu(node) || isPicked(node.querySelector(':is([data-decision-row][data-state="pending"], [data-shared-default]):focus-within')));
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

  useEffect(() => () => {
    undone.current.clear();
  }, [cardId]);

  return {
    settled: new Set(settled.map(({ index }) => index)),
    opened: new Map(opened.map(({ index }) => [index, folded.get(index)!])),
    open: (index) => setFolded((before) => new Map([...before].filter(([one]) => one !== index))),
    moves: new Set(rows.filter(isMove).map(({ index }) => index)),
    shown: (row) => (isMove(row) ? { ...row, deadline: days.get(row.index)!.deadline, moved: days.get(row.index)!.moved } : row),
    kept,
    movesNow: (index) => {
      const row = index === null ? undefined : (days.get(index) ?? rows.find((one) => one.index === index));
      const was = index === null ? kept?.messageId : (row ? moveOf(row) ?? undefined : undefined);
      if (was === undefined) return () => undefined;
      const mark = ++marks.current;
      const heldNow = undone.current.get(index);
      const entry = heldNow?.was === was ? heldNow : { marks: new Set<number>(), was };
      entry.marks.add(mark);
      undone.current.set(index, entry);
      return () => {
        const current = undone.current.get(index);
        if (!current) return;
        current.marks.delete(mark);
        if (current.marks.size === 0) undone.current.delete(index);
      };
    },
    isThere: () => isHeld() || isPicked(panel.current),
  };
}
