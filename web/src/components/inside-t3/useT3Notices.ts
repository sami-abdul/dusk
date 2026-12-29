import { useCallback, useEffect, useRef } from 'react';
import { asking, dueOf, newCardWords, rowOfDay } from '@/components/new-card-words';
import { linkedCard } from '@/lib/card-request';
import { groupNamer } from '@/lib/groups';
import { sendNotice, takeNoticeBack } from '@/lib/inside-t3';
import { keepShown, shownInT3, type Asked } from '@/lib/t3-notices';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { openPlacesOf, rowKey, type CardRow } from '@/lib/urgency';

/** The state with a card in it can come a moment after the alert that names it. */
const COMES_WITHIN_MS = 5_000;

const askOf = (card: InboxCard, day?: string) => [asking(card).askCreatedAt, day, day && dueOf(rowOfDay(card, day))].filter(Boolean).join(' ');

/** The card of what was asked, as long as it still asks that. */
function stillAsks(cards: InboxCard[], { card: id, day, ask }: Asked): InboxCard | null {
  const card = linkedCard(cards, id);
  return card?.status === 'open' && askOf(card, day) === ask ? card : null;
}

/**
 * Has T3's window tell of cards while this page is out of sight there. One notice for all that come together, with the words
 * of the page's own notice, and none for what was told already. It goes once its cards are dealt with, on whatever device.
 * `told` holds what the page itself showed of each card, and gets what T3's window shows.
 */
export function useT3Notices(snapshot: DashboardSnapshot | null, told: Map<string, string>): (cardIds: string[], days: Record<string, string>) => void {
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const waiting = useRef<{ at: number; cardIds: string[]; days: Record<string, string> }[]>([]);

  const send = useCallback(() => {
    const now = latest.current;
    if (!now) return;
    waiting.current = waiting.current.filter(({ at, cardIds, days }) => {
      const found = cardIds.map((id) => linkedCard(now.cards, id));
      // One that is not on the page yet comes with the next state.
      if (found.includes(undefined) && Date.now() - at <= COMES_WITHIN_MS) return true;
      const shown = shownInT3();
      const known = Object.values(shown).flat();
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
        asked.push({ card: id, day, ask });
      });
      if (rows.length === 0) return false;
      const { title, from } = newCardWords(rows, groupNamer(now), (card) => ofTheDay.has(card));
      const id = `${asked[0].card} ${asked[0].ask}`;
      keepShown({ ...shown, [id]: asked });
      const [question] = rows[0].part ? openPlacesOf(rows[0]) : [];
      sendNotice({ id, title, text: from, card: rows[0].id, question });
      return false;
    });
  }, [told]);

  useEffect(() => {
    if (!snapshot) return;
    send();
    const shown = Object.entries(shownInT3());
    const over = shown.filter(([, asked]) => !asked.some((one) => stillAsks(snapshot.cards, one)));
    if (over.length === 0) return;
    for (const [id] of over) takeNoticeBack(id);
    keepShown(Object.fromEntries(shown.filter((one) => !over.includes(one))));
  }, [snapshot, send]);

  return useCallback((cardIds, days) => {
    waiting.current.push({ at: Date.now(), cardIds, days });
    send();
  }, [send]);
}

/**
 * The card that a press on a notice leads to. The one it names can be dealt with since, while others that came with it
 * still wait.
 */
export function cardOfNotice(snapshot: DashboardSnapshot, cardId: string): string {
  if (linkedCard(snapshot.cards, cardId)?.status === 'open') return cardId;
  const together = Object.values(shownInT3()).find((asked) => asked.some(({ card }) => card === cardId));
  return together?.map((one) => stillAsks(snapshot.cards, one)).find((card) => card !== null)?.id ?? cardId;
}
