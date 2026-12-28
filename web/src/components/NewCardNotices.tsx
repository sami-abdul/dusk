import { useEffect, useRef, type ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { isNeededTodayOrOverdue, neededTogether, neededWords, whenCardNeeded } from '@dusk/shared/when-needed';
import { CardGlassToaster } from '@/components/CardGlassToaster';
import { newerInThread } from '@/components/inbox/NewerInThread';
import { lastShown } from '@/components/inbox/queue-place';
import { createToaster, toast } from '@/components/liquid-glass/glass-toast';
import { usePageAlerts } from '@/hooks/usePageAlerts';
import { chosenAlerts } from '@/lib/alert-choice';
import { onSoundAllowed, playSound, soundAllowed } from '@/lib/alert-sound';
import { cardHeadline, cardSource } from '@/lib/card-kinds';
import { agentState, linkedCard } from '@/lib/card-request';
import { cardToastRef } from '@/lib/cardToast';
import { groupNamer } from '@/lib/groups';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { openPlacesOf, rowKey, rowsOfCard, type CardRow } from '@/lib/urgency';
import { cn } from '@/lib/utils';

/** How long a notice stays while the page is looked at and the pointer is not on it. */
const STAYS_MS = 8_000;
/** The state with a card in it can come a moment after the alert that names it. */
const COMES_WITHIN_MS = 5_000;
const NEW_CARDS = 'new-cards';
const NO_SOUND = 'no-sound';
/** The press that allows the sound can be the one on the notice, which plays it. So the notice stays that long. */
const PRESS_MS = 500;

/** On a computer the notices of the page stand in the sidebar, and these have a place and a queue of their own. */
const topRight = createToaster<ReactNode>();

/** What asks on a card: the agent that it went to, or else the card itself. */
const asking = (card: InboxCard) => card.request?.ask ?? card;

const nameOf = (card: InboxCard) => {
  const raw = cardToastRef(card).cardTitle;
  return raw ? plainWords(raw) : cardSource(card);
};

/**
 * What a notice says of the cards: the one card, or how many they are and where they come from. `ofTheDay` says of one
 * that it is not new but its day has come. When that is so for all, they are named. `beside` one that is on the screen
 * and for today as well, they are so many more.
 */
export function newCardWords(
  cards: InboxCard[], groupOf: ReturnType<typeof groupNamer>, ofTheDay: (card: InboxCard) => boolean = () => false, beside = false
): { title: string; from: string } {
  const [card, ...others] = cards;
  if (others.length > 0) {
    const [areNew, areOfTheDay] = [!cards.some(ofTheDay), cards.every(ofTheDay)];
    const parts = [...new Set(cards.map(areOfTheDay ? nameOf : cardSource))];
    const more = parts.length - 3;
    const when = areOfTheDay ? neededTogether(cards.map(asking)) : '';
    return {
      title: `${cards.length} ${beside && when === 'today' ? 'more ' : ''}${areNew ? 'new ' : ''}cards need you${when && ` ${when}`}`,
      from: more > 0 ? `${parts.slice(0, 3).join(', ')} and ${more} more` : parts.join(', '),
    };
  }
  const source = cardSource(card);
  const title = nameOf(card);
  // Where the thread names the card, its headline is only a state, such as "Run failed".
  const from = [
    ofTheDay(card) && neededWords(asking(card)),
    (card.request && agentState(card.request)?.words) ?? (title === source ? plainWords(cardHeadline(card)) : source),
    groupOf(card),
  ];
  return { title, from: from.filter((words) => words && words !== title).join(' · ') };
}

/** For when a card is needed, as a text that changes once the card is moved. */
function dueOf(card: InboxCard): string {
  const { item } = whenCardNeeded(asking(card));
  return `${item?.day.iso} ${item?.atMs}`;
}

/** The row of a card whose day has come, with the questions of that day alone. */
function rowOfDay(card: InboxCard, day: string): CardRow {
  return rowsOfCard(card).find((row) => {
    const { item } = whenCardNeeded(row);
    return item !== null && (item.day.iso === day || (item.atMs !== null && item.atMs === Date.parse(day)));
  }) ?? card;
}

/** Whether the open card shows this one, or this row of it. Another row of the card has only a line that leads to it. */
function isOnScreen(card: CardRow, openCardId: string | null): boolean {
  if (card.id !== openCardId) return false;
  const { row } = lastShown;
  return !card.part || row?.cardId !== card.id || openPlacesOf(card).some((place) => row.questions.includes(place));
}

/**
 * Tells of each card that newly needs the person while the page is in view, or whose day has come, with the way to it.
 * Several are one notice. It goes once they are dealt with, on whatever device, or on the screen.
 */
export function NewCardNotices({ snapshot, phone, covered, openCardId, tallHead, chatOpen, onOpen }: {
  snapshot: DashboardSnapshot | null;
  phone: boolean;
  covered: boolean;
  openCardId: string | null;
  /** The page has a head like the one of a conversation. */
  tallHead: boolean;
  /** The chat with the maintenance agent lies over the right part of the page. */
  chatOpen: boolean;
  /** With the place of a question it opens the row of that one. */
  onOpen: (cardId: string, question?: number) => void;
}) {
  const queue = phone ? toast : topRight;
  /** The cards of the notice, with the time each was named, the day that has come for it, and what it asks for when, once the page has it. */
  const fresh = useRef(new Map<string, { at: number; day?: string; ask?: string; due?: string }>());
  /** What each card asked when the person had seen it. The server names it again as long as no notification of it gets through. */
  const told = useRef(new Map<string, string>());
  /** The page takes its notice away itself. */
  const closing = useRef(false);
  /** What the notice says now, so that it starts anew only when that changes. */
  const said = useRef('');
  /** Whether a sound was missed. The page says so once. */
  const missed = useRef<'no' | 'untold' | 'told'>('no');

  const update = () => {
    const cards: CardRow[] = [];
    const ofTheDay = new Set<InboxCard>();
    const onPage = snapshot?.cards ?? [];
    const open = onPage.find(({ id }) => id === openCardId);
    // A strip in the open card leads to a newer one of its thread.
    const inStrip = open && newerInThread(onPage, open)?.id;
    for (const [id, news] of fresh.current) {
      const whole = linkedCard(onPage, id);
      if (whole?.status === 'open') {
        const card = news.day ? rowOfDay(whole, news.day) : whole;
        const ask = `${asking(card).askCreatedAt} ${news.day ?? ''}`;
        if (isOnScreen(card, openCardId) || card.id === inStrip) told.current.set(id, ask);
        if (told.current.get(id) !== ask && (!news.day || (news.due ??= dueOf(card)) === dueOf(card))) {
          news.ask = ask;
          if (news.day) ofTheDay.add(card);
          if (!cards.some((one) => rowKey(one) === rowKey(card))) cards.push(card);
          continue;
        }
      }
      // What it asks now can be on its way to the page.
      if (news.ask || Date.now() - news.at > COMES_WITHIN_MS) fresh.current.delete(id);
    }
    const words = snapshot && cards.length > 0 && !covered ? newCardWords(cards, groupNamer(snapshot),
      (card) => ofTheDay.has(card), open?.status === 'open' && isNeededTodayOrOverdue(open)) : null;
    const next = words ? JSON.stringify([words, rowKey(cards[0])]) : '';
    if (next !== said.current) {
      said.current = next;
      if (words) {
        queue(<span className="line-clamp-2">{words.title}</span>, {
          id: NEW_CARDS,
          duration: STAYS_MS,
          description: words.from && <span className="line-clamp-2">{words.from}</span>,
          action: { label: 'Open', onAction: () => onOpen(cards[0].id, ...(cards[0].part ? openPlacesOf(cards[0]).slice(0, 1) : [])) },
          onDismiss: () => {
            // Here its cards are dealt with, something covers the page, or the notice goes to its other place.
            if (closing.current) return;
            for (const [id, { ask }] of fresh.current) {
              if (!ask) continue;
              told.current.set(id, ask);
              fresh.current.delete(id);
            }
            said.current = '';
            queueMicrotask(() => latest.current());
          },
        });
      } else {
        closing.current = true;
        queue.dismiss(NEW_CARDS);
        closing.current = false;
      }
    }
    if (missed.current !== 'untold' || words || covered || document.hidden) return;
    missed.current = 'told';
    if (soundAllowed() || chosenAlerts() !== 'sound') return;
    queue(`${BRAND.name} could not ring for a card`, {
      id: NO_SOUND,
      duration: STAYS_MS,
      description: 'Your browser lets it ring once you press something here.',
      action: { label: 'Allow sound', onAction: () => void playSound() },
      onDismiss: () => { if (closing.current) missed.current = 'untold'; },
    });
  };
  const latest = useRef(update);
  latest.current = update;

  usePageAlerts({
    shows: (id, day) => {
      const card = linkedCard(snapshot?.cards ?? [], id);
      return card !== undefined && isOnScreen(day ? rowOfDay(card, day) : card, openCardId);
    },
    covered,
  }, (cardIds, days) => {
    for (const id of cardIds) fresh.current.set(id, { at: Date.now(), day: days[id] });
    latest.current();
  }, () => {
    if (missed.current === 'no') missed.current = 'untold';
    latest.current();
  });

  useEffect(() => latest.current(), [snapshot, openCardId, covered]);
  useEffect(() => {
    const look = () => latest.current();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  useEffect(() => {
    // On a tablet that is turned a notice goes to its other place.
    latest.current();
    const heard = onSoundAllowed(() => setTimeout(() => queue.dismiss(NO_SOUND), PRESS_MS));
    return () => {
      heard();
      closing.current = true;
      queue.dismiss(NEW_CARDS);
      queue.dismiss(NO_SOUND);
      closing.current = false;
      said.current = '';
    };
  }, [queue]);

  if (phone) return null;
  return (
    <CardGlassToaster
      toaster={topRight}
      aria-label="New cards"
      // A notice clears all that stand at another place, and those in the sidebar hold an Undo. So this one names
      // their place, and its classes put it at the top right, under the buttons in the head of the page.
      side="bottom"
      align="start"
      className={cn(
        'top-[calc(var(--away-height,0px)+max(8px,var(--edge-top,env(safe-area-inset-top)))+var(--head))]! bottom-auto! start-auto! end-[calc(env(safe-area-inset-right)+var(--beside,0px)+20px)]!',
        tallHead ? '[--head:166px]' : '[--head:68px]',
        // Next to the chat, where the window has room for both.
        chatOpen && 'min-[1024px]:[--beside:408px]'
      )}
      // The words of the page would be read through it.
      tint={0.9}
      maxVisible={1}
      onJumpToCard={onOpen}
    />
  );
}
