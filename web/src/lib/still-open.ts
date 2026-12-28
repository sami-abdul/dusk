import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import type { ClosedByWords } from '@dusk/shared';
import { hasDraft } from '@/components/decision/useDecisionDraft';
import { sayAnswered, type Answered } from './card-moves';
import { askedOn, waitsAs } from './card-request';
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

const listen = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};
/** Whether somebody is at this card. It is drawn again once they may be done with it. */
export function useIsAtIt(cardId: string): boolean {
  const read = useCallback(() => isAtIt(cardId), [cardId]);
  return useSyncExternalStore(listen, read, read);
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

/** The cards that this window shows as they were before words closed them, or closed what they show of their agent. */
let kept: ReadonlySet<string> = new Set();
/** Those of them that are closed. */
let closedOnes: ReadonlySet<string> = new Set();
export const isKept = (cardId: string): boolean => kept.has(cardId);
/** Whether one of them has nobody at it any more. */
const isOver = () => ![...kept].every(isAtIt);

/** The person is done with a card that is kept, whatever they still have in it. */
export function letGo(cardId: string): void {
  parts.delete(cardId);
  mayGo();
}

/** Does this with a card. One that words closed already, and that only stayed for what the person has in it, goes instead. */
export const unlessKept = <T>(cardId: string, act: () => T): T | void => (closedOnes.has(cardId) ? letGo(cardId) : act());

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

/** Why a card closed without a press: the person's own words, or a reading that nothing on it waits. */
const closedInfo = ({ status, metadata }: InboxCard): { at: string; words: string | null } | undefined => {
  if (status !== 'done') return undefined;
  const byWords = metadata.closedByWords as ClosedByWords | undefined;
  if (byWords) return { at: byWords.at, words: byWords.words };
  const byRead = metadata.closedByReading as { at: string } | undefined;
  return byRead ? { at: byRead.at, words: null } : undefined;
};

/** Whether a card is done because a plan read what was written, and nobody pressed anything on it. */
const closedByRead = (card: InboxCard) => closedInfo(card) !== undefined;

/** The confirmed closed card behind one that this window still shows open, in case it falls out of the 60 closed cards. */
const confirmed = new WeakMap<InboxCard, InboxCard>();

const asOpen = (card: InboxCard): InboxCard => {
  const shown: InboxCard = { ...card, status: 'open', resolvedAt: null, resolutionNote: null };
  confirmed.set(shown, card);
  return shown;
};

/** Finds a closed card in `now`, including a closed ask kept on a card's request outside the 60-card cap or a hidden group. */
const closedIn = (now: DashboardSnapshot, id: string, host?: InboxCard): InboxCard | undefined =>
  now.cards.find((one) => one.id === id)
  ?? (host?.request?.closedAsk?.id === id ? host.request.closedAsk : undefined)
  ?? now.cards.find(({ request }) => request?.closedAsk?.id === id)?.request?.closedAsk;

const showing = ({ cards }: DashboardSnapshot, id: string) =>
  cards.find((card) => card.status === 'open' && waitsAs(card).includes(id));

/**
 * The state as this window shows it. A card that a plan closed is still open there while somebody is at it. So is what the agent
 * of a card asked in it, unless that agent asks something newer. An older open question that the server folded into that card
 * stays visible in Open under its own ID while the held one stays.
 */
export function withOpenOnes(before: DashboardSnapshot | null, now: DashboardSnapshot, atIt = isAtIt): DashboardSnapshot {
  const displaced: InboxCard[] = [];
  const topIds = new Set(now.cards.map(({ id }) => id));
  const beforeTopIds = new Set(before?.cards.filter(({ status }) => status === 'open').map(({ id }) => id) ?? []);
  const keep = (card: InboxCard): InboxCard => {
    const { request } = card;
    const was = atIt(card.id) && before?.cards.find(({ id, status }) => id === card.id && status === 'open');
    if (!was) return card;
    if (closedByRead(card)) return asOpen(card);
    const wasAsk = was.request?.ask;
    if (!wasAsk || card.status !== 'open' || !request || request.ask?.id === wasAsk.id) return card;
    const found = closedIn(now, wasAsk.id, card);
    const ask = found ?? (!showing(now, wasAsk.id) ? confirmed.get(wasAsk) : undefined);
    if (!ask || !closedByRead(ask) || (request.ask && request.ask.askCreatedAt > ask.askCreatedAt)) return card;
    // Keep a displaced older question as a row of its own only if the state before already showed it as one (never surface hidden-group asks).
    if (request.ask && request.ask.status === 'open' && !topIds.has(request.ask.id) && beforeTopIds.has(request.ask.id)) {
      displaced.push(request.ask);
      topIds.add(request.ask.id);
    }
    return { ...card, request: { ...request, state: 'asks', ask: asOpen(ask) } };
  };
  const cards = now.cards.map(keep);
  if (before) {
    for (const was of before.cards) {
      if (was.status !== 'open' || !atIt(was.id) || topIds.has(was.id)) continue;
      const closed = confirmed.get(was);
      if (closed && closedByRead(closed) && !showing(now, was.id)) {
        displaced.push(asOpen(closed));
        topIds.add(was.id);
      }
    }
  }
  const changed = displaced.length > 0 || cards.some((card, at) => card !== now.cards[at]);
  return changed ? { ...now, cards: displaced.length > 0 ? [...cards, ...displaced] : cards } : now;
}

/**
 * The cards that a plan closed since the state before, as the page showed them. `held` are those that were already closed then
 * and only stayed for somebody.
 */
export function answeredSince(before: DashboardSnapshot, now: DashboardSnapshot, held: ReadonlySet<string>): Answered[] {
  const seen = new Set<string>();
  const candidates: InboxCard[] = [];
  const add = (card: InboxCard | undefined) => {
    if (!card || seen.has(card.id)) return;
    seen.add(card.id);
    candidates.push(card);
  };
  for (const card of now.cards) {
    add(card);
    add(card.request?.closedAsk);
  }
  for (const was of before.cards) {
    if (was.status !== 'open') continue;
    add(confirmed.get(was));
    if (was.request?.ask) add(confirmed.get(was.request.ask));
  }
  return candidates.flatMap((one) => {
    const closed = closedInfo(one);
    // Closures without the person's own words only notify (and add a Z Undo step) when the card was actually held.
    const isNews = closed !== undefined && closed.words !== null && Date.parse(now.syncedAt) - Date.parse(closed.at) < NEWS_MS;
    // Most cards that a plan closed did so long ago, and nobody looks for those.
    if (!closed || !(isNews || held.size) || showing(now, one.id)) return [];
    const card = showing(before, one.id);
    if (!card || !(isNews || held.has(card.id))) return [];
    return [{ card: card.id === one.id ? card : askedOn(card), now: one, words: closed.words }];
  });
}

/** What the page shows of the server's state, and a notice with Undo for each card that a plan closed. */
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
    const keptStandalone = shown?.cards.filter((card) => confirmed.has(card)) ?? [];
    const keptEmbedded = shown?.cards.filter((card) => Boolean(card.request?.ask && confirmed.has(card.request.ask))) ?? [];
    kept = new Set([...keptStandalone, ...keptEmbedded].map(({ id }) => id));
    closedOnes = new Set(keptStandalone.map(({ id }) => id));
    // The open card was drawn with this state first, and what it stayed for may have ended with it.
    if (isOver()) lookAgain();
    if (!was || !shown) return;
    const closed = answeredSince(was, shown, stayed);
    if (closed.length > 0) sayAnswered(closed, show, closed.some(({ card }) => hasDraft(card)));
  }, [snapshot, shown, show]);
  return shown;
}
