import { useCallback, useEffect, useMemo, useReducer, useRef, type DOMAttributes } from 'react';
import type { InboxCard } from '@/lib/types';
import { openPlacesOf, rowsOfCard, type CardRow } from '@/lib/urgency';

/** A pointer or a focus that nobody moved for this long was left there, such as over night. */
const HAND_RESTS_MS = 2 * 60_000;
/** Once a finger has lifted, its press still has to land. A pointer that only crossed an edge is back within this time. */
const LEFT_MS = 500;

export interface SteadyPlaces {
  /** The clock of the list. */
  nowMs: number;
  /** The rows of a card, as `rowsOfCard` made them when they got their places, with all else as it is now. */
  rowsOf: (card: InboxCard) => readonly CardRow[];
  /** A card or a row as it was when it got its place. */
  asPlaced: (row: CardRow) => CardRow;
  /** The same one as it is now. */
  asItIs: (row: CardRow) => CardRow;
  /** The list calls it with the moment of each sign of a hand, and with null once there is none. */
  onHand: (handAt: number | null) => void;
}

/** The same card with the questions of this row. */
const withPart = (card: InboxCard, { part }: CardRow): CardRow => (part ? { ...card, part } : card);

/** Whether the questions of a card stand where they stood. Another ask, or a question that is open again, has no place yet. */
function holds(was: InboxCard, now: InboxCard): boolean {
  if (was === now || (was.items.length < 2 && now.items.length < 2)) return true;
  const open = openPlacesOf(was);
  return was.status === now.status && was.askMessageId === now.askMessageId && was.items.length === now.items.length &&
    openPlacesOf(now).every((place) => open.includes(place));
}

/**
 * For a list whose rows must not change places under a hand. Its clock stands still while somebody is at work in the list, and a
 * card that gets another day meanwhile, as from the person's own words, keeps its place. All that goes on once they leave the
 * list, or have not moved for two minutes. `cards` are all that the list may show.
 */
export function useSteadyPlaces(cards: readonly InboxCard[], nowMs: number): SteadyPlaces {
  const hand = useRef<number | null>(null);
  const leaves = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [, lookAgain] = useReducer((count: number) => count + 1, 0);
  const now = useMemo(() => ({ nowMs, cards, byId: new Map(cards.map((card) => [card.id, card])) }), [nowMs, cards]);
  const stood = useRef(now);
  if (hand.current === null || nowMs - hand.current >= HAND_RESTS_MS) stood.current = now;
  const before = stood.current;

  const onHand = useCallback((handAt: number | null) => {
    clearTimeout(leaves.current);
    if (handAt !== null) hand.current = handAt;
    else if (hand.current !== null) {
      leaves.current = setTimeout(() => {
        hand.current = null;
        lookAgain();
      }, LEFT_MS);
    }
  }, []);
  useEffect(() => () => clearTimeout(leaves.current), []);
  const places = useMemo(() => {
    const placed = new Map<string, InboxCard>();
    const rows = new Map<string, readonly CardRow[]>();
    const cardOf = ({ id }: CardRow) => now.byId.get(id);
    const placeOf = (card: InboxCard) => {
      const was = before.byId.get(card.id);
      const place = placed.get(card.id) ?? (was && holds(was, card) ? was : card);
      placed.set(card.id, place);
      return place;
    };
    const rowsNow = (card: InboxCard) => {
      const all = rowsOfCard(placeOf(card), before.nowMs).map((row) => withPart(card, row));
      // What was answered under a hand goes at once.
      const open = all.length > 1 ? all.filter((row) => openPlacesOf(row).length > 0) : all;
      return open.length > 0 ? open : [card];
    };
    return {
      rowsOf: (card: InboxCard) => {
        if (!rows.has(card.id)) rows.set(card.id, rowsNow(card));
        return rows.get(card.id)!;
      },
      asPlaced: (row: CardRow) => withPart(placeOf(cardOf(row) ?? row), row),
      asItIs: (row: CardRow) => withPart(cardOf(row) ?? row, row),
    };
  }, [now, before]);
  return { nowMs: before.nowMs, ...places, onHand };
}

/** What a list listens to, so that `onHand` hears of each sign that somebody is at work in it, and of null once nobody is. */
export function useHandIn(onHand: ((handAt: number | null) => void) | undefined): DOMAttributes<HTMLElement> {
  const hand = useRef({ pointer: false, touch: false, focus: false });
  useEffect(() => () => onHand?.(null), [onHand]);
  return useMemo(() => {
    const is = (part: Partial<typeof hand.current>) => () => {
      const { pointer, touch, focus } = Object.assign(hand.current, part);
      onHand?.(pointer || touch || focus ? Date.now() : null);
    };
    const [over, off] = [is({ pointer: true }), is({ pointer: false })];
    const [touches, lifts] = [is({ touch: true }), is({ touch: false })];
    const [focused, left] = [is({ focus: true }), is({ focus: false })];
    return {
      onPointerMove: ({ pointerType }) => { if (pointerType !== 'touch') over(); },
      onPointerLeave: off,
      onWheel: over,
      onTouchStart: touches,
      onTouchEnd: lifts,
      onTouchCancel: lifts,
      onKeyDown: focused,
      onFocus: focused,
      onBlur: ({ currentTarget, relatedTarget }) => { if (!currentTarget.contains(relatedTarget as Node | null)) left(); },
    };
  }, [onHand]);
}
