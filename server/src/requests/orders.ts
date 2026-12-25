import type { Store } from '../db.js';
import { cardOrderFromMeant, type CardOrder, type CardsHand } from '../maintenance/cards.js';
import { Marks } from '../maintenance/marks.js';
import { maintenancePrompt, meantBy, ROUNDS, type Reading } from '../maintenance/question.js';
import { personOffsetMs } from '../person-time.js';
import type { CardMoved, InboxCard, TrackerItem } from '../types.js';

/** Longer words are work for an agent, and no plan has to tell that. */
export const ORDER_CHARS = 1_000;
/** The person waits for this. Without an answer by then the words go to an agent. */
export const READ_MS = 15_000;
/** No page tries a press again that is older. */
const KEPT_MS = 30 * 86_400_000;

/** What the words of one press want done with their card, and what the app did with it, once it did. */
export interface KeptOrder {
  press: string;
  order: CardOrder;
  moved: CardMoved | null;
}

/** Whether the maintenance reader found a card order, found none, or could not answer in time. */
export type CardOrderRead =
  | { status: 'order'; kept: KeptOrder }
  | { status: 'none' }
  | { status: 'unavailable' };

export type ReadCardOrder = (
  prompt: string,
  about: { key: string; workspace: string; groupId: string | null },
  signal: AbortSignal,
) => Promise<Reading | null>;

export interface CardOrderDeps {
  store: Store;
  cards: Pick<CardsHand, 'cardBoxCan' | 'oneShown'>;
  read: ReadCardOrder;
  /** Does it as a press on the card's buttons does. `words` are the person's own, and `seen` the tasks they saw on it. */
  move: (cardId: string, order: CardOrder, words: string, seen?: readonly string[]) => CardMoved;
  /** Tests make it short. */
  waitMs?: number;
}

/**
 * Words on a card that want something done with the card itself, such as to put it off. They go through the same
 * maintenance reader as the chat, scoped to this one open card alone. What the plan read is kept before anything is
 * done, and what was done together with it. So a press counts once per card, also when a page that got no answer sends
 * it again, or when the person took it back since.
 */
export class CardOrders {
  constructor(private readonly deps: CardOrderDeps) {
    const { db } = deps.store;
    db.exec(`
      CREATE TABLE IF NOT EXISTS card_orders (
        card_id TEXT NOT NULL,
        press TEXT NOT NULL,
        words TEXT NOT NULL,
        order_json TEXT NOT NULL,
        moved_json TEXT,
        read_at TEXT NOT NULL,
        PRIMARY KEY (card_id, press)
      )
    `);
    db.prepare('DELETE FROM card_orders WHERE read_at < ?').run(new Date(Date.now() - KEPT_MS).toISOString());
  }

  /** What a press on this card came to before. */
  of(cardId: string, press: string, words: string): KeptOrder | null {
    const row = this.deps.store.db.prepare('SELECT order_json, moved_json FROM card_orders WHERE card_id = ? AND press = ? AND words = ?').get(cardId, press, words) as
      { order_json: string; moved_json: string | null } | undefined;
    return row ? { press, order: JSON.parse(row.order_json) as CardOrder, moved: row.moved_json ? JSON.parse(row.moved_json) as CardMoved : null } : null;
  }

  /**
   * Asks the maintenance reader what the words want done with this one card. Distinguishes a clean non-card reading
   * (`none`) from reader unavailability (`unavailable` on timeout, no room, or error). `writtenAt` is when the person
   * sent them, which can be long ago.
   */
  async read(press: string, words: string, { card, tasks, groupId, writtenAt }: {
    card: InboxCard; tasks: readonly TrackerItem[]; groupId: string | null; writtenAt: number;
  }): Promise<CardOrderRead> {
    if (!words.trim() || words.length > ORDER_CHARS) return { status: 'none' };
    const can = this.deps.cards.cardBoxCan(card);
    const marks = new Marks();
    const { open, shown } = this.deps.cards.oneShown(marks.mark, card, tasks);
    const prompt = maintenancePrompt({
      can, offsetAt: personOffsetMs, nowMs: writtenAt, open, shown, more: {}, before: [], words, round: ROUNDS, cardBox: true,
    });
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const tooLate = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(null);
        }, this.deps.waitMs ?? READ_MS);
        timer.unref?.();
      });
      const reading = await Promise.race([
        Promise.resolve()
          .then(() => this.deps.read(prompt, { key: `card-words:${press}`, workspace: card.workspace, groupId }, controller.signal))
          .catch(() => null),
        tooLate,
      ]);
      if (!reading) return { status: 'unavailable' };
      const meant = meantBy(reading, { can, marks, words, nowMs: writtenAt, offsetAt: personOffsetMs });
      const order = cardOrderFromMeant(card, meant);
      if (!order) return { status: 'none' };
      const res = this.deps.store.db.prepare(`
        INSERT INTO card_orders (card_id, press, words, order_json, read_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(card_id, press) DO UPDATE SET
          words = excluded.words,
          order_json = excluded.order_json,
          read_at = excluded.read_at
        WHERE moved_json IS NULL
      `).run(card.id, press, words, JSON.stringify(order), new Date().toISOString());
      if (res.changes === 0) {
        const existing = this.deps.store.db.prepare('SELECT order_json, moved_json FROM card_orders WHERE card_id = ? AND press = ?').get(card.id, press) as
          { order_json: string; moved_json: string | null } | undefined;
        if (existing?.moved_json) {
          return { status: 'order', kept: { press, order: JSON.parse(existing.order_json) as CardOrder, moved: JSON.parse(existing.moved_json) as CardMoved } };
        }
      }
      return { status: 'order', kept: { press, order, moved: null } };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Does what the words want, once per `(card_id, press)`. */
  carryOut({ press, order, moved }: KeptOrder, cardId: string, words: string, seen?: readonly string[]): CardMoved {
    return moved ?? this.deps.store.transaction(() => {
      const existing = this.deps.store.db.prepare('SELECT moved_json FROM card_orders WHERE card_id = ? AND press = ?').get(cardId, press) as
        { moved_json: string | null } | undefined;
      if (existing?.moved_json) return JSON.parse(existing.moved_json) as CardMoved;
      const done = this.deps.move(cardId, order, words, seen);
      this.deps.store.db.prepare('UPDATE card_orders SET moved_json = ? WHERE card_id = ? AND press = ? AND moved_json IS NULL').run(JSON.stringify(done), cardId, press);
      return done;
    });
  }
}
