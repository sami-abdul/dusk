import { type RefObject, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ClosedByWords } from '@dusk/shared';
import { hasDraft } from '@/components/decision/useDecisionDraft';
import { sayAnswered, type Answered } from './card-moves';
import type { DashboardSnapshot, InboxCard } from './types';

/**
 * What the person's own words do to a card. The plan that tidies for them reads the words some seconds after they
 * were sent, and the last item that they settle closes the card. By then the person may be writing more to it, or
 * have a finger on it. Then it stays open in this window until they are done, and leaves the list after that.
 */

/** The server says it for ten seconds. A window that hears no more of it stops saying it, too. */
const READING_MS = 15_000;
/** Nobody has finished this soon after the last letter, also when they took back all that they wrote. */
const TYPED_MS = 1_500;
/** A window that was asleep tells nobody of what closed long ago. */
const NEWS_MS = 60_000;

/** Whether the plan is reading what the person wrote to this card. */
export function useReading({ status, reading }: Pick<InboxCard, 'status' | 'reading'>): boolean {
  const since = (status === 'open' && reading?.since) || null;
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    if (!since) return;
    const timer = setTimeout(() => setOver(since), READING_MS);
    return () => clearTimeout(timer);
  }, [since]);
  return since !== null && since !== over;
}

type AtIt = () => boolean;
/** What is on the page of each card, and says whether somebody is at it. */
const parts = new Map<string, Set<AtIt>>();
const readers = new Set<() => void>();
const isAtIt = (cardId: string) => [...(parts.get(cardId) ?? [])].some((atIt) => atIt());

/** Call it when somebody may be done with a card. */
export function mayGo(): void {
  for (const reader of [...readers]) reader();
}

/** `atIt` says for a part of a card whether somebody is at it right now. Returns how to stop asking it. */
export function watchCard(cardId: string, atIt: AtIt): () => void {
  const all = (parts.get(cardId) ?? new Set<AtIt>()).add(atIt);
  parts.set(cardId, all);
  return () => {
    all.delete(atIt);
    if (all.size === 0) parts.delete(cardId);
    mayGo();
  };
}

/** The cards that words closed and this window still shows open. */
let kept: ReadonlySet<string> = new Set();
export const isKept = (cardId: string): boolean => kept.has(cardId);
/** Whether one of them has nobody at it any more. */
const isOver = () => ![...kept].every(isAtIt);

/** The person is done with a card that is kept, whatever they still have in it. */
export function letGo(cardId: string): void {
  parts.delete(cardId);
  mayGo();
}

/** Does this with a card. One that words closed already, and that only stayed for what the person has in it, goes instead. */
export const unlessKept = <T>(cardId: string, act: () => T): T | void => (isKept(cardId) ? letGo(cardId) : act());

/** Keeps a card here while the person speaks to it, until what they said had the time to reach its field. */
export function useStaysWhile(cardId: string, speaking: boolean): void {
  useEffect(() => {
    if (!speaking) return;
    const stop = watchCard(cardId, () => true);
    return () => void setTimeout(stop, TYPED_MS);
  }, [cardId, speaking]);
}

/** Keeps the open card here while `busy` says that somebody has something unfinished in it, and while they type. */
export function useStaysFor(cardId: string, busy: boolean, detail: RefObject<HTMLElement | null>): void {
  const now = useRef(busy);
  useLayoutEffect(() => {
    now.current = busy;
    if (!busy) mayGo();
  }, [busy]);
  useEffect(() => {
    const node = detail.current;
    let typing: ReturnType<typeof setTimeout> | undefined;
    const onInput = () => {
      clearTimeout(typing);
      typing = setTimeout(() => {
        typing = undefined;
        mayGo();
      }, TYPED_MS);
    };
    node?.addEventListener('input', onInput);
    const stop = watchCard(cardId, () => now.current || typing !== undefined);
    return () => {
      node?.removeEventListener('input', onInput);
      clearTimeout(typing);
      stop();
    };
  }, [cardId, detail]);
}

const closedBy = ({ status, metadata }: InboxCard) => (status === 'done' ? (metadata.closedByWords as ClosedByWords | undefined) : undefined);

/** Whether a card is done because a plan read what was written, and nobody pressed anything on it. */
const closedByRead = (card: InboxCard) => closedBy(card) !== undefined || (card.status === 'done' && card.metadata.closedByReading !== undefined);

/** The state as this window shows it. A card that words closed is still open there while somebody is at it. */
export function withOpenOnes(before: DashboardSnapshot | null, now: DashboardSnapshot, atIt = isAtIt): DashboardSnapshot {
  const stays = (card: InboxCard) =>
    closedByRead(card) && atIt(card.id) && before?.cards.some(({ id, status }) => id === card.id && status === 'open');
  if (!now.cards.some(stays)) return now;
  return { ...now, cards: now.cards.map((card) => (stays(card) ? { ...card, status: 'open', resolvedAt: null, resolutionNote: null } : card)) };
}

/**
 * The cards that words closed since the state before, and the questions that stood in the card of their agent. `held` are
 * those that were already closed then and only stayed for somebody.
 */
export function answeredSince(before: DashboardSnapshot, now: DashboardSnapshot, held: ReadonlySet<string>): Answered[] {
  return now.cards.flatMap((one) => {
    const closed = closedBy(one);
    const seen = closed && before.cards.find(({ id, status, request }) => status === 'open' && (id === one.id || request?.ask?.id === one.id));
    if (!seen || !(held.has(one.id) || Date.parse(now.syncedAt) - Date.parse(closed.at) < NEWS_MS)) return [];
    return [seen.id === one.id ? { card: seen, now: one, words: closed.words } : { card: seen.request!.ask!, now: one, words: closed.words, inside: seen }];
  });
}

/** What the page shows of the server's state, and a notice with Undo for each card that the person's words closed. */
export function useStillOpen(snapshot: DashboardSnapshot | null, show: (snapshot: DashboardSnapshot) => void): DashboardSnapshot | null {
  const before = useRef<DashboardSnapshot | null>(null);
  const [looks, lookAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const reader = () => {
      if (isOver()) lookAgain();
    };
    readers.add(reader);
    return () => void readers.delete(reader);
  }, []);
  const shown = useMemo(() => snapshot && withOpenOnes(before.current, snapshot), [snapshot, looks]);
  useLayoutEffect(() => {
    const was = before.current;
    const stayed = kept;
    before.current = shown;
    kept = new Set(shown === snapshot ? [] : shown?.cards.filter((card, index) => card !== snapshot?.cards[index]).map(({ id }) => id));
    // The open card was drawn with this state first, and what it stayed for may have ended with it.
    if (isOver()) lookAgain();
    if (!was || !shown) return;
    const closed = answeredSince(was, shown, stayed);
    if (closed.length > 0) sayAnswered(closed, show, closed.some(({ card, inside }) => hasDraft(inside ?? card)));
  }, [snapshot, shown, show]);
  return shown;
}
