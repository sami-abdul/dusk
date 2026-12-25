import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { CardsHand, cardOrderFromMeant, type CardOrder } from '../maintenance/cards.js';
import { Marks } from '../maintenance/marks.js';
import { meantBy, type Reading } from '../maintenance/question.js';
import { setPersonTimeZone } from '../person-time.js';
import type { CardMoved, InboxCard, TrackerItem } from '../types.js';
import { CardOrders, ORDER_CHARS, type ReadCardOrder } from './orders.js';

/*
 * Words typed in a card's own box go through the single maintenance reader (`maintenancePrompt` + `meantBy` + `CardsHand`),
 * strictly scoped to that one open card, with 8s fallback and `card_orders` idempotency.
 */

const NOW = Date.parse('2026-12-25T10:00:00.000Z'); // 11:00 in Europe/Berlin

const card = (more: Partial<InboxCard> = {}): InboxCard => ({
  id: 'card-1', fingerprint: 'fp-1', kind: 'tracker_triage', workspace: 'northwind', priority: 'normal', basePriority: 'normal',
  score: 50, status: 'open', title: '2 tracker items due', summary: 'NOR-1 and NOR-2', body: 'NOR-1, NOR-2, and unseen NOR-3',
  recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: null, reversibleDefault: false, items: [],
  threadId: null, threadTitle: null, threadLink: null, sourceRef: 'due:1', sender: 'Linear', channel: 'Linear', buriedTurns: 0,
  askCreatedAt: '2026-12-25T08:00:00.000Z', snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  metadata: { trackerItemIds: ['t-1', 't-2'] }, updatedAt: '2026-12-25T08:00:00.000Z', ...more,
});

const task = (n: number, more: Partial<TrackerItem> = {}): TrackerItem => ({
  id: `t-${n}`, source: 'linear', workspace: 'northwind', issueKey: `NOR-${n}`, title: `Task ${n}`, stateName: 'Todo',
  stateGroup: 'unstarted', priority: 'normal', assigneeName: 'Dana Reyes', ownerBucket: 'me', dueDate: '2026-12-24',
  isOverdue: true, isDueToday: false, url: `https://linear.app/northwind/issue/NOR-${n}`, projectName: null,
  updatedAt: '2026-12-25T08:00:00.000Z', ...more,
});

const blankReading = (more: Partial<Reading> = {}): Reading => ({
  say: '', changes: [], look: [], options: [], agent: '', opens: [], ...more,
});

const makeHand = (shownCard: InboxCard) => new CardsHand({
  cards: () => [shownCard],
  hidden: () => () => false,
  places: () => () => ({ group: 'Northwind', workstream: null }),
  move: () => { throw new Error('unused'); },
  putBack: () => false,
  prioritize: () => {},
  unprioritize: () => false,
  hideAlways: () => { throw new Error('unused'); },
  dropRule: () => {},
  note: () => {},
});

let store: Store;

beforeEach(() => {
  setPersonTimeZone('Europe/Berlin');
  store = new Store(':memory:');
});

afterEach(() => {
  store.close();
  setPersonTimeZone(null);
  vi.useRealTimers();
});

describe('CardOrders with the single maintenance reader', () => {
  it('scopes the prompt to one open card, seen tasks only, and the four card-box actions', async () => {
    const c = card();
    const prompts: string[] = [];
    const orders = new CardOrders({
      store,
      cards: makeHand(c),
      read: async (prompt) => {
        prompts.push(prompt);
        return blankReading({
          changes: [{ do: 'put_off', ids: ['c1'], to: '', text: '', at: '2026-12-28T09:00', because: 'defer until Monday' }],
        });
      },
      move: () => ({ back: null, priority: null }),
    });

    const kept = await orders.read('press-1', 'defer until Monday', {
      card: c, tasks: [task(1), task(2)], groupId: 'northwind', writtenAt: NOW,
    });
    expect(kept).toEqual({
      press: 'press-1',
      order: { to: 'snoozed', until: '2026-12-28T08:00:00.000Z', priority: null, needsAgent: false },
      moved: null,
    });
    expect(prompts).toHaveLength(1);
    const prompt = prompts[0];
    expect(prompt).toContain('Leave "look" empty.');
    expect(prompt).toContain('"put_off":');
    expect(prompt).toContain('"close":');
    expect(prompt).toContain('"hide":');
    expect(prompt).toContain('"priority":');
    expect(prompt).not.toContain('"always_hide":');
    expect(prompt).not.toContain('"open_again":');
    const payload = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
    expect(payload.open).toBe('c1');
    expect(payload.open_card).toHaveLength(1);
    expect(payload.open_card[0].tasks.map((t: { key: string }) => t.key)).toEqual(['NOR-1', 'NOR-2']);
    // Unseen task in card.body is not shown to the reader.
    expect(JSON.stringify(payload.open_card)).not.toContain('NOR-3');
  });

  it('extracts close, hide, priority, and combined agent orders without leaking plan-invented text', () => {
    const c = card({ kind: 'linked_item', title: 'Review PR #7' });
    const hand = makeHand(c);
    const can = hand.cardBoxCan(c);
    const marks = new Marks();
    hand.oneShown(marks.mark, c);

    const both = meantBy(blankReading({
      changes: [
        { do: 'priority', ids: ['c1'], to: '', text: 'high', at: '', because: 'high priority' },
        { do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'hide this' },
      ],
      agent: 'Plan-invented instructions that must never reach T3',
    }), { can, marks, words: 'Approve it, high priority, then hide this', nowMs: NOW, offsetAt: () => 60 * 60_000 });
    expect(cardOrderFromMeant(c, both)).toEqual({
      to: 'hidden', until: null, priority: 'high', needsAgent: true,
    });

    // Agent-only returns null so words go straight to T3.
    const agentOnly = meantBy(blankReading({ agent: 'Mark both done' }), {
      can, marks, words: 'mark both as done', nowMs: NOW, offsetAt: () => 60 * 60_000,
    });
    expect(cardOrderFromMeant(c, agentOnly)).toBeNull();
  });

  it('refuses prompt injection, unknown IDs, disallowed actions, past times, and cards that only close by themselves', () => {
    const c = card();
    const hand = makeHand(c);
    const can = hand.cardBoxCan(c);
    const marks = new Marks();
    hand.oneShown(marks.mark, c);
    const ctx = { can, marks, words: 'what is this about?', nowMs: NOW, offsetAt: () => 60 * 60_000 };

    // Prompt injection: "hide this card" stands only in a task title, not in the person's words.
    const injected = meantBy(blankReading({
      changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'hide this card' }],
    }), ctx);
    expect(cardOrderFromMeant(c, injected)).toBeNull();

    // Unknown card / workstream ID cannot be mutated.
    const wrongTarget = meantBy(blankReading({
      changes: [{ do: 'hide', ids: ['c2', 'w1'], to: '', text: '', at: '', because: 'hide' }],
    }), { ...ctx, words: 'hide everything' });
    expect(cardOrderFromMeant(c, wrongTarget)).toBeNull();

    // Disallowed action outside cardBoxCan is refused.
    const disallowed = meantBy(blankReading({
      changes: [{ do: 'always_hide', ids: ['c1'], to: '', text: '', at: '', because: 'always hide' }],
    }), { ...ctx, words: 'always hide this' });
    expect(cardOrderFromMeant(c, disallowed)).toBeNull();

    // Past time is refused.
    const past = meantBy(blankReading({
      changes: [{ do: 'put_off', ids: ['c1'], to: '', text: '', at: '2026-12-24T09:00', because: 'yesterday' }],
    }), { ...ctx, words: 'defer until yesterday' });
    expect(cardOrderFromMeant(c, past)).toBeNull();

    // Alert card that only closes by itself refuses close/hide, while allowing put_off.
    const alert = card({ kind: 'auth_grant', source: 'health', metadata: { checkId: 'sub-auth:claude' } });
    expect(Object.keys(hand.cardBoxCan(alert)).sort()).toEqual(['priority', 'put_off']);
    const alertClose = meantBy(blankReading({
      changes: [{ do: 'close', ids: ['c1'], to: '', text: '', at: '', because: 'close' }],
    }), { ...ctx, can: hand.cardBoxCan(c), words: 'close this' });
    expect(cardOrderFromMeant(alert, alertClose)).toBeNull();
  });

  it('skips words longer than ORDER_CHARS and falls back cleanly on timeout or reader failure', async () => {
    const c = card();
    const read = vi.fn<ReadCardOrder>();
    const orders = new CardOrders({
      store, cards: makeHand(c), read, move: () => ({ back: null, priority: null }), waitMs: 25,
    });

    expect(await orders.read('p-long', 'a'.repeat(ORDER_CHARS + 1), { card: c, tasks: [], groupId: null, writtenAt: NOW })).toBeNull();
    expect(await orders.read('p-empty', '   ', { card: c, tasks: [], groupId: null, writtenAt: NOW })).toBeNull();
    expect(read).not.toHaveBeenCalled();

    // Timeout aborts signal and returns null.
    let aborted = false;
    read.mockImplementationOnce((_p, _a, signal) => new Promise<Reading | null>(() => {
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    }));
    expect(await orders.read('p-slow', 'hide this', { card: c, tasks: [], groupId: null, writtenAt: NOW })).toBeNull();
    expect(aborted).toBe(true);

    // Reader error falls back cleanly.
    read.mockRejectedValueOnce(new Error('plan offline'));
    expect(await orders.read('p-err', 'hide this', { card: c, tasks: [], groupId: null, writtenAt: NOW })).toBeNull();
  });

  it('keeps each press once and never runs move twice on retry after Undo', async () => {
    const c = card();
    const moved: CardMoved = {
      back: { id: c.id, status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null, expectedStatus: 'hidden', expectedSnoozedUntil: null, expectedResolutionNote: 'hidden_by_operator' },
      priority: null,
    };
    const move = vi.fn<(_cardId: string, _order: CardOrder) => CardMoved>().mockReturnValue(moved);
    const orders = new CardOrders({
      store,
      cards: makeHand(c),
      read: async () => blankReading({ changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'not mine' }] }),
      move,
    });

    const first = (await orders.read('press-same', 'not mine', { card: c, tasks: [], groupId: null, writtenAt: NOW }))!;
    expect(orders.carryOut(first, c.id, 'not mine')).toEqual(moved);
    expect(move).toHaveBeenCalledTimes(1);

    // A retry after a lost answer (and even after Undo) finds the stored moved result and never calls move again.
    const again = orders.of('press-same', 'not mine')!;
    expect(again.moved).toEqual(moved);
    expect(orders.carryOut(again, c.id, 'not mine')).toEqual(moved);
    expect(move).toHaveBeenCalledTimes(1);
  });
});
