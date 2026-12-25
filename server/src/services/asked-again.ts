import { ASKED_AGAIN, cardCount } from '../activity.js';
import { asksInPassing } from '../collectors/reports.js';
import { saysNothingOfAsk, type Store } from '../db.js';
import type { CardStatus, InboxCard } from '../types.js';
import { pushKey } from './push.js';

/** A card that closed, and how it stood until then when it was not open. */
export type Replaced = { id: string; before?: { status: CardStatus; snoozedUntil: string | null } };

const askedAt = (card: InboxCard) => Date.parse(card.askCreatedAt);
/** The card of a run that failed, and whose report asks nothing. */
const isFailureOnly = ({ metadata, items }: InboxCard) => metadata.closingState === 'FAILED' && !items.length;
/** What an agent asks in passing takes the place of nothing that it stopped for, and such a run only that of another one. */
const takesPlaceOf = (newer: InboxCard, older: InboxCard) => isFailureOnly(newer) === isFailureOnly(older) &&
  (asksInPassing(older) || !asksInPassing(newer));

/**
 * Says in Recent activity which cards closed because their agent asked something newer: one line for each
 * conversation, however many of its cards went, and "Undo" opens all of them again.
 */
export function noteAskedAgain(store: Store, replaced: Iterable<Replaced>): void {
  const ofThread = new Map<string, { card: InboxCard; before: Replaced['before'] }[]>();
  for (const { id, before } of replaced) {
    const card = store.getCardById(id);
    if (card?.status !== 'done' || card.resolutionNote !== ASKED_AGAIN || !card.threadId) continue;
    ofThread.set(card.threadId, [...(ofThread.get(card.threadId) ?? []), { card, before }]);
  }
  for (const cards of ofThread.values()) {
    const [{ card }] = cards.sort((a, b) => askedAt(b.card) - askedAt(a.card));
    const isOne = cards.length === 1;
    store.recordAudit({
      action: isOne ? 'asked_again' : 'batch_asked_again', targetType: 'card', targetId: card.id,
      summary: `Asked again later: ${isOne ? card.title : `${cardCount(cards.length)} of ${card.threadTitle}`}`,
      detail: `A newer question took ${isOne ? 'its' : 'their'} place.`,
      closed: cards.map(({ card: { id }, before }) => ({
        id, status: before?.status ?? 'open', snoozedUntil: before?.snoozedUntil ?? null, resolvedAt: null, resolutionNote: null,
        expectedStatus: 'done', expectedResolutionNote: ASKED_AGAIN,
      })),
    });
  }
}

/** The reason that earlier versions gave to what they put away. */
const PUT_AWAY = 'capped_by_per_thread_limit';

/**
 * Earlier versions showed ten questions of a thread, the oldest first, and put the others away, so the newest one was not
 * seen. It opens here when its thread has asked nothing since. The others count as asked again. The next read of T3 weighs
 * what opened like any other question, so one that was answered in T3 closes with that. No alert tells of it.
 */
export function showNewestPutAway(store: Store): void {
  const threads = store.db.prepare(
    `SELECT DISTINCT thread_id AS id FROM cards WHERE status = 'done' AND resolution_note = '${PUT_AWAY}'`
  ).all() as { id: string }[];
  store.transaction(() => {
    for (const { id: threadId } of threads) {
      const asked = store.listThreadCards(threadId).filter((card) => !card.metadata.t3RuntimeRequest);
      for (const card of asked.filter(({ resolutionNote }) => resolutionNote === PUT_AWAY)) {
        const since = asked.filter((other) => askedAt(other) > askedAt(card) && takesPlaceOf(other, card) && !saysNothingOfAsk(other));
        if (since.length) store.countAsAskedAgain(card.id, since.reduce((a, b) => (askedAt(b) < askedAt(a) ? b : a)).askCreatedAt);
        else {
          store.updateCardStatus(card.id, 'open');
          store.markPushSent(pushKey(card), card.id);
        }
      }
    }
  });
}
