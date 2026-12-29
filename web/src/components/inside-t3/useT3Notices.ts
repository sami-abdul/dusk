import { useCallback, useEffect, useRef } from 'react';
import { asking, dueOf, newCardWords, rowOfDay } from '@/components/new-card-words';
import { chosenAlerts } from '@/lib/alert-choice';
import { linkedCard } from '@/lib/card-request';
import { groupNamer } from '@/lib/groups';
import { isInsideT3, onNoticeBack, sendNotice } from '@/lib/inside-t3';
import { askedIn, noteShown, recallShown, shownInT3, takeBackWhere, type Asked } from '@/lib/t3-notices';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { openPlacesOf, rowKey, type CardRow } from '@/lib/urgency';

/** The state with a card in it can come a moment after the alert that names it. */
const COMES_WITHIN_MS = 5_000;
/** One that is not there after this long is dealt with, or was never for this page. */
const COMES_AT_ALL_MS = 60_000;

const askOf = (card: InboxCard, day?: string) => [asking(card).askCreatedAt, day, day && dueOf(rowOfDay(card, day))].filter(Boolean).join(' ');

type Tell = (cardIds: string[], days: Record<string, string>) => void;

/** The card of what was asked, as long as it still asks that. */
function stillAsks(cards: InboxCard[], { card: id, day, ask }: Asked): InboxCard | null {
  const card = linkedCard(cards, id);
  return card?.status === 'open' && askOf(card, day) === ask ? card : null;
}

/**
 * Has T3's window tell of cards. One notice for all that come together, with the words of the page's own notice, and none for
 * what was told already. It goes once its cards are dealt with, on whatever device. `told` holds what the page itself showed of
 * each card, and gets what T3's window hears. `show` is the page's own notice, for one that T3 gives back since the person has
 * this page in front of them.
 */
export function useT3Notices(snapshot: DashboardSnapshot | null, told: Map<string, string>, show: Tell): Tell {
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const waiting = useRef<{ at: number; cardIds: string[]; days: Record<string, string> }[]>([]);

  const late = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!isInsideT3()) return;
    recallShown();
    const stop = onNoticeBack((id) => {
      const asked = askedIn(id);
      for (const { card } of asked) told.delete(card);
      if (asked.length > 0) show(asked.map(({ card }) => card), Object.fromEntries(asked.flatMap(({ card, day }) => (day ? [[card, day]] : []))));
    });
    return () => {
      stop();
      clearTimeout(late.current);
    };
  }, [told, show]);

  const send = useCallback(() => {
    const now = latest.current;
    if (!now) return;
    if (chosenAlerts() === 'off') waiting.current = [];
    waiting.current = waiting.current.flatMap((alert) => {
      const { at, cardIds, days } = alert;
      const found = cardIds.map((id) => linkedCard(now.cards, id));
      // One that is not on the page yet comes with the next state.
      if (found.includes(undefined) && Date.now() - at <= COMES_WITHIN_MS) return [alert];
      // What did not come in that time is told of by itself, if it still comes.
      const missing = Date.now() - at <= COMES_AT_ALL_MS ? cardIds.filter((_, index) => found[index] === undefined) : [];
      const rest = missing.length > 0 ? [{ ...alert, cardIds: missing }] : [];
      const known = Object.values(shownInT3()).flat();
      const rows: CardRow[] = [];
      const ofTheDay = new Set<InboxCard>();
      const asked: Asked[] = [];
      cardIds.forEach((id, index) => {
        const card = found[index];
        if (card?.status !== 'open') return;
        const day = days[id];
        const ask = askOf(card, day);
        const onPage = `${asking(card).askCreatedAt} ${day ?? ''}`;
        if (told.get(id) === onPage || known.some((one) => one.card === id && one.ask === ask)) return;
        told.set(id, onPage);
        const row = day ? rowOfDay(card, day) : card;
        if (day) ofTheDay.add(row);
        if (!rows.some((one) => rowKey(one) === rowKey(row))) rows.push(row);
        asked.push({ card: id, on: card.id, day, ask });
      });
      if (rows.length === 0) return rest;
      const { title, from } = newCardWords(rows, groupNamer(now), (card) => ofTheDay.has(card));
      const id = `${asked[0].card} ${asked[0].ask}`;
      noteShown(id, asked);
      const [question] = rows[0].part ? openPlacesOf(rows[0]) : [];
      sendNotice({ id, title, text: from, card: rows[0].id, question });
      return rest;
    });
  }, [told]);

  useEffect(() => {
    if (!snapshot) return;
    send();
    takeBackWhere((asked) => !asked.some((one) => stillAsks(snapshot.cards, one)));
  }, [snapshot, send]);

  return useCallback((cardIds, days) => {
    waiting.current.push({ at: Date.now(), cardIds, days });
    send();
    // One of them may never come, and no new state either. The others do not wait for that.
    if (waiting.current.length === 0) return;
    clearTimeout(late.current);
    late.current = setTimeout(send, COMES_WITHIN_MS + 50);
  }, [send]);
}

/**
 * The card that a press on a notice leads to. The one it names can be dealt with since, while others that came with it
 * still wait.
 */
export function cardOfNotice(snapshot: DashboardSnapshot, cardId: string): string {
  if (linkedCard(snapshot.cards, cardId)?.status === 'open') return cardId;
  const together = Object.values(shownInT3()).find((asked) => asked.some(({ card, on }) => card === cardId || on === cardId));
  return together?.map((one) => stillAsks(snapshot.cards, one)).find((card) => card !== null)?.id ?? cardId;
}
