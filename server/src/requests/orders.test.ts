import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { CardsHand, cardOrderFromMeant, type CardOrder } from '../maintenance/cards.js';
import { Marks } from '../maintenance/marks.js';
import { meantBy, type Reading } from '../maintenance/question.js';
import { setPersonTimeZone } from '../person-time.js';
import type { CardMoved, InboxCard, TrackerItem } from '../types.js';
import { CardOrders, ORDER_CHARS, READ_MS, type ReadCardOrder } from './orders.js';

/*
 * Words typed in a card's own box go through the single maintenance reader (`maintenancePrompt` + `meantBy` + `CardsHand`),
 * strictly scoped to that one open card, with 15s fallback and `card_orders` idempotency.
 */

const NOW = Date.parse('2026-12-25T10:00:00.000Z'); // 11:00 in Europe/Berlin

const card = (more: Partial<InboxCard> = {}): InboxCard => ({
  id: 'card-1', fingerprint: 'fp-1', kind: 'tracker_triage', workspace: 'northwind', priority: 'normal', basePriority: 'normal',
  score: 50, status: 'open', title: '2 tracker items due', summary: 'NOR-1 and NOR-2', body: 'NOR-1, NOR-2, and unseen NOR-3',
  recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: null, reversibleDefault: false,
  items: [
    { ask: 'NOR-1: Task 1 (Todo)', context: null, defaultAction: '', deadlinePkt: null, reversible: false },
    { ask: 'NOR-3: Secret unseen task (Todo)', context: null, defaultAction: '', deadlinePkt: null, reversible: false },
  ],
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
  places: () => (_card: InboxCard, seen?: readonly TrackerItem[]) => ({
    group: 'Northwind',
    workstream: seen ? (seen.some((t) => t.issueKey === 'NOR-1') ? 'Visible Workstream' : null) : 'Hidden Unseen Workstream',
  }),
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

    const readResult = await orders.read('press-1', 'defer until Monday', {
      card: c, tasks: [task(1), task(2)], groupId: 'northwind', writtenAt: NOW,
    });
    expect(readResult).toEqual({
      status: 'order',
      kept: {
        press: 'press-1',
        order: { to: 'snoozed', until: '2026-12-28T08:00:00.000Z', priority: null, needsAgent: false },
        moved: null,
      },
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
    // Finding 1: card-box prompt tells the model to put non-card parts in "agent" and never forbids approvals/messages/deletions.
    expect(prompt).not.toContain('No agent does any of this for them either.');
    expect(prompt).toContain('Leave "opens" and "options" empty.');
    const payload = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
    expect(payload.open).toBe('c1');
    expect(payload.open_card).toHaveLength(1);
    expect(payload.open_card[0].tasks.map((t: { key: string }) => t.key)).toEqual(['NOR-1', 'NOR-2']);
    // Finding 2: unseen tasks in card.body AND card.items (`asks`) and unseen workstreams are never sent to the reader.
    expect(payload.open_card[0].asks).toBeUndefined();
    expect(payload.open_card[0].workstream).toBe('Visible Workstream');
    expect(JSON.stringify(payload.open_card)).not.toContain('NOR-3');
    expect(JSON.stringify(payload.open_card)).not.toContain('Secret unseen task');
    expect(JSON.stringify(payload.open_card)).not.toContain('Hidden Unseen Workstream');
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

    // Finding 1: do not execute a card-only move when opens or options are returned, or when any sibling step is refused.
    const withOpens = meantBy(blankReading({
      changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'hide this' }],
      opens: [{ id: 'c1', label: 'Open review' }],
    }), { ...ctx, words: 'approve it, then hide this' });
    expect(cardOrderFromMeant(c, withOpens)).toBeNull();

    const withOptions = meantBy(blankReading({
      changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'hide' }],
      options: [{ label: 'Hide card', hint: '' }, { label: 'Keep open', hint: '' }],
    }), { ...ctx, words: 'hide this?' });
    expect(cardOrderFromMeant(c, withOptions)).toBeNull();

    const partialRefusedTime = meantBy(blankReading({
      changes: [
        { do: 'priority', ids: ['c1'], to: '', text: 'urgent', at: '', because: 'urgent' },
        { do: 'put_off', ids: ['c1'], to: '', text: '', at: '2026-12-24T14:00', because: 'snooze until 14:00' },
      ],
    }), { ...ctx, words: 'make this urgent and snooze until 14:00' });
    expect(cardOrderFromMeant(c, partialRefusedTime)).toBeNull();

    const partialRefusedAction = meantBy(blankReading({
      changes: [
        { do: 'priority', ids: ['c1'], to: '', text: 'urgent', at: '', because: 'urgent' },
        { do: 'always_hide', ids: ['c1'], to: '', text: '', at: '', because: 'always hide' },
      ],
    }), { ...ctx, words: 'make this urgent and always hide these' });
    expect(cardOrderFromMeant(c, partialRefusedAction)).toBeNull();
  });

  it('skips words longer than ORDER_CHARS and distinguishes clean none from reader unavailability (Finding 8)', async () => {
    const c = card();
    const read = vi.fn<ReadCardOrder>();
    const orders = new CardOrders({
      store, cards: makeHand(c), read, move: () => ({ back: null, priority: null }), waitMs: 25,
    });

    expect(await orders.read('p-long', 'a'.repeat(ORDER_CHARS + 1), { card: c, tasks: [], groupId: null, writtenAt: NOW })).toEqual({ status: 'none' });
    expect(await orders.read('p-empty', '   ', { card: c, tasks: [], groupId: null, writtenAt: NOW })).toEqual({ status: 'none' });
    expect(read).not.toHaveBeenCalled();

    // Clean non-card reading returns { status: 'none' }.
    read.mockResolvedValueOnce(blankReading({ agent: 'Close the tasks' }));
    expect(await orders.read('p-agent', 'close the tasks', { card: c, tasks: [], groupId: null, writtenAt: NOW })).toEqual({ status: 'none' });

    // Timeout aborts signal and returns { status: 'unavailable' }.
    let aborted = false;
    read.mockImplementationOnce((_p, _a, signal) => new Promise<Reading | null>(() => {
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    }));
    expect(await orders.read('p-slow', 'hide this', { card: c, tasks: [], groupId: null, writtenAt: NOW })).toEqual({ status: 'unavailable' });
    expect(aborted).toBe(true);

    // Reader returning null (NotAsked) or throwing returns { status: 'unavailable' }.
    read.mockResolvedValueOnce(null);
    expect(await orders.read('p-null', 'hide this', { card: c, tasks: [], groupId: null, writtenAt: NOW })).toEqual({ status: 'unavailable' });
    read.mockRejectedValueOnce(new Error('plan offline'));
    expect(await orders.read('p-err', 'hide this', { card: c, tasks: [], groupId: null, writtenAt: NOW })).toEqual({ status: 'unavailable' });
  });

  it('waits up to 15 seconds by default before timing out a busy plan', async () => {
    expect(READ_MS).toBe(15_000);
    vi.useFakeTimers();
    const c = card();
    let aborted = false;
    const orders = new CardOrders({
      store,
      cards: makeHand(c),
      read: (_prompt, _about, signal) => new Promise<Reading | null>(() => {
        signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      }),
      move: () => ({ back: null, priority: null }),
    });

    const pending = orders.read('p-15s', 'defer until Monday', { card: c, tasks: [], groupId: null, writtenAt: NOW });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ status: 'unavailable' });
    expect(aborted).toBe(true);
  });

  it('keeps each press once per card, isolates cards, and never overwrites moved rows (Finding 4)', async () => {
    const c = card({ id: 'card-A' });
    const other = card({ id: 'card-B' });
    const movedA: CardMoved = {
      back: { id: 'card-A', status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null, expectedStatus: 'hidden', expectedSnoozedUntil: null, expectedResolutionNote: 'hidden_by_operator' },
      priority: null,
    };
    const movedB: CardMoved = {
      back: { id: 'card-B', status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null, expectedStatus: 'hidden', expectedSnoozedUntil: null, expectedResolutionNote: 'hidden_by_operator' },
      priority: null,
    };
    const move = vi.fn<(_cardId: string, _order: CardOrder) => CardMoved>((id) => (id === 'card-A' ? movedA : movedB));
    const orders = new CardOrders({
      store,
      cards: makeHand(c),
      read: async () => blankReading({ changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'not mine' }] }),
      move,
    });

    const first = await orders.read('press-same', 'not mine', { card: c, tasks: [], groupId: null, writtenAt: NOW });
    expect(first.status).toBe('order');
    if (first.status !== 'order') throw new Error('expected order');
    expect(orders.carryOut(first.kept, c.id, 'not mine')).toEqual(movedA);
    expect(move).toHaveBeenCalledTimes(1);

    // Retry for card-A finds the stored moved result and never calls move again.
    const again = orders.of(c.id, 'press-same', 'not mine')!;
    expect(again.moved).toEqual(movedA);
    expect(orders.carryOut(again, c.id, 'not mine')).toEqual(movedA);
    expect(move).toHaveBeenCalledTimes(1);

    // Same press on card-B does not match card-A and does not overwrite card-A's moved_json.
    expect(orders.of(other.id, 'press-same', 'not mine')).toBeNull();
    const forB = await orders.read('press-same', 'not mine', { card: other, tasks: [], groupId: null, writtenAt: NOW });
    expect(forB.status).toBe('order');
    if (forB.status !== 'order') throw new Error('expected order');
    expect(orders.carryOut(forB.kept, other.id, 'not mine')).toEqual(movedB);
    expect(move).toHaveBeenCalledTimes(2);
    expect(orders.of(c.id, 'press-same', 'not mine')?.moved).toEqual(movedA);

    // Re-reading card-A with the same press and different words never erases moved_json.
    const overwriteAttempt = await orders.read('press-same', 'not mine again', { card: c, tasks: [], groupId: null, writtenAt: NOW });
    expect(overwriteAttempt).toEqual({ status: 'order', kept: expect.objectContaining({ moved: movedA }) });
    expect(orders.of(c.id, 'press-same', 'not mine')?.moved).toEqual(movedA);
  });
});
