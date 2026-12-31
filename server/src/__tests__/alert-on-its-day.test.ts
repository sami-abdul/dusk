import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NeedsOperatorItem, PageAlert } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { AskReader } from '../asks/reader.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { THIS_COMPUTER } from '../own-devices.js';
import { setPersonTimeZone } from '../person-time.js';
import { hashDecisionItem } from '../services/decisions.js';
import { pushKey, PushService } from '../services/push.js';
import type { InboxCard, QuietHoursConfig, RuntimeConfig } from '../types.js';
import { askPlan, conversation, item } from './fixtures/asks.js';

const LAPTOP = 'https://fcm.googleapis.com/fcm/send/laptop';
const NEVER: QuietHoursConfig = { enabled: false, start: '22:00', end: '08:00', timezone: 'UTC' };
const NIGHT: QuietHoursConfig = { ...NEVER, enabled: true };
type Needed = NonNullable<NeedsOperatorItem['needed']>;

/** That an agent needs the person on this day, until this moment or from it on. */
const on = (day: string, at: string | null = null, is: Needed['is'] = 'by'): Needed =>
  ({ day, at: at && `${day}T${at}:00.000Z`, is, quote: '', messageId: null, saidBy: 'agent' });
const itemOf = (needed: Needed | null, over: Partial<NeedsOperatorItem> = {}) =>
  ({ ask: 'Pick a date', context: null, defaultAction: '', deadlineAt: null, deadlinePkt: null, needed, ...over }) as unknown as NeedsOperatorItem;
const cardOf = (id: string, days: (Needed | null)[], over: Partial<InboxCard> = {}): InboxCard => ({
  id, fingerprint: id, kind: 'decision', status: 'open', priority: 'normal', basePriority: 'normal', title: `Ask ${id}`, summary: 'Pick a date',
  body: id, threadId: `thread-${id}`, askMessageId: `message-${id}`, askCreatedAt: new Date().toISOString(), metadata: {}, workspace: 'work',
  score: 50, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: days.map((day) => itemOf(day)), threadTitle: null,
  threadLink: null, sourceRef: null, sender: null, channel: null, buriedTurns: 0, snoozedUntil: null, resolvedAt: null, resolutionNote: null,
  appliedRuleIds: [], ...over,
}) as InboxCard;

// The 25th is a Friday, and the 29th the Tuesday after it.
const FRIDAY = '2026-12-25T12:00:00Z';
const TUESDAY = '2026-12-29';

let sent: { title: string; body: string; cardId: string }[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(FRIDAY));
  setPersonTimeZone('UTC');
  sent = [];
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async (_to, payload) => {
    const { title, body, cardId } = JSON.parse(String(payload));
    sent.push({ title, body, cardId });
    return { statusCode: 201, body: '', headers: {} };
  });
});
afterEach(() => {
  setPersonTimeZone(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('an ask for a later day', () => {
  let store: Store;
  let push: PushService;
  let quietHours: QuietHoursConfig;
  const startAgain = () => {
    const config = { get quietHours() { return quietHours; }, t3EnvironmentId: 'here' } as RuntimeConfig;
    push = new PushService(store, config, null, { still: () => true, recheck: async () => {} });
  };
  beforeEach(() => {
    quietHours = NEVER;
    store = new Store(':memory:');
    startAgain();
    store.savePushSubscription({ endpoint: LAPTOP, p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER });
  });
  afterEach(() => store.close());

  const ask = (id: string, days: (Needed | null)[], over: Partial<InboxCard> = {}) => store.upsertCard(cardOf(id, days, over));
  /** What alerts in one look at all open cards, as the server has one every half minute. */
  const look = async (time?: string) => {
    if (time) vi.setSystemTime(new Date(time));
    const { alone, together, ofTheDay } = push.sortOut(store.listCards('open'));
    await Promise.all([...alone.map((card) => push.notifyForCard(card)), ...together.map((cards) => push.notifyTogether(cards)), push.notifyOfDay(ofTheDay)]);
    return sent.splice(0).map(({ title, body }) => `${title}: ${body}`);
  };

  it.each<[string, Needed, string, string]>([
    ['a day alone at 09:00', on(TUESDAY), '09:00', 'Needed today'],
    ['a time from which on the person is needed at that time', on(TUESDAY, '14:00', 'from'), '14:00', 'Needed today, 14:00'],
    ['such a time in the early morning too', on(TUESDAY, '06:00', 'from'), '06:00', 'Needed today, 06:00'],
    ['a deadline at 09:00', on(TUESDAY, '17:00'), '09:00', 'Needed today, 17:00'],
    ['a deadline at 10:00 at 09:00 too', on(TUESDAY, '10:00'), '09:00', 'Needed today, 10:00'],
  ])('alerts for %s, once, and not before', async (_what, day, at, words) => {
    ask('a', [day]);
    const time = Date.parse(`${TUESDAY}T${at}:00Z`);
    expect([await look(), await look('2026-12-28T12:00:00Z'), await look(new Date(time - 1).toISOString())]).toEqual([[], [], []]);
    expect(await look(new Date(time).toISOString())).toEqual([`Ask a: ${words}. Pick a date`]);
    startAgain();
    expect([await look(), await look(`${TUESDAY}T23:00:00Z`), await look('2026-12-30T10:00:00Z')]).toEqual([[], [], []]);
  });

  it.each([
    [on('2026-12-23'), on(TUESDAY), TUESDAY + 'T09:00:00Z'],
    [null, on(TUESDAY, '08:00'), '2026-12-28T18:00:00Z'],
  ] as const)('keeps the later alert on a card first seen in Flow with %j', async (early, later, due) => {
    store.setMeta('alerts_on_its_day_since', '2026-12-20T12:00:00Z');
    startAgain();
    ask('a', [early, later], { askCreatedAt: '2026-12-21T12:00:00Z', metadata: { flowQuietUntil: Date.parse(FRIDAY) } });
    expect(await look()).toEqual([]);
    expect(await look(new Date(Date.parse(due) - 1).toISOString())).toEqual([]);
    expect(await look(due)).toHaveLength(1);
    expect(await look(TUESDAY + 'T12:00:00Z')).toEqual([]);
  });

  it('still tells of a default time after a snooze and a new question on the same card', async () => {
    const metadata = { flowQuietUntil: Date.parse(FRIDAY), runId: 'run-1' };
    const at = TUESDAY + 'T14:00:00.000Z';
    ask('a', [], { metadata, dueAt: at, defaultDeadlinePkt: 'Tuesday', items: [itemOf(null, { deadlineAt: at })] });
    expect(await look()).toEqual([]);
    store.updateCardStatus('a', 'snoozed', { snoozedUntil: '2026-12-28T10:00:00Z' });
    vi.setSystemTime(new Date('2026-12-28T10:01:00Z'));
    store.wakeSnoozedCards();
    expect(await look()).toEqual([]);
    expect(await look(TUESDAY + 'T09:00:00Z')).toHaveLength(1);
    ask('a', [null], { metadata: { ...metadata, runId: 'run-2' }, askMessageId: 'message-2' });
    expect(await look()).toHaveLength(1);
    expect(await look()).toEqual([]);
  });

  it('keeps the reminder a person set for a question in the first list', async () => {
    const item = itemOf(null);
    const movedAt = '2026-12-26T09:00:00Z';
    ask('a', [], { items: [item], metadata: { flowQuietUntil: Date.parse(FRIDAY) } });
    expect(await look()).toEqual([]);
    store.updateCardMetadata('a', { flowQuietUntil: Date.parse(FRIDAY), answeredDecisions: {
      askMessageId: 'message-a', items: {}, revisions: { 0: movedAt },
      moved: { 0: { ...on(TUESDAY), saidBy: 'person', movedAt, itemHash: hashDecisionItem(item) } },
    } });
    expect(await look(movedAt)).toEqual([]);
    expect(await look(TUESDAY + 'T09:00:00Z')).toHaveLength(1);
  });

  describe('from an agent that goes on or is done', () => {
    const [LIST, COLOUR, SIGN_IN] = ['Approve the price list', 'Pick a colour', 'Sign in to the Copper account'];
    const NOON = `${TUESDAY}T12:00:00Z`;
    const DUE = [`New site: ${LIST}: Needed today. ${LIST}`];
    const asks = (closingState: string, items: [string, Needed | null][], over: Partial<InboxCard> = {}) => ask('a', [], {
      threadTitle: 'New site', title: `New site: ${items[0][0]}`, summary: items[0][0], items: items.map(([words, needed]) => itemOf(needed, { ask: words })),
      ...(closingState === 'DONE' ? { priority: 'low', basePriority: 'low' } : {}), metadata: { closingState }, ...over,
    });

    it.each(['RUNNING', 'DONE'])('is silent as it comes and alerts on its day, once, under %s', async (state) => {
      asks(state, [[LIST, on(TUESDAY)]]);
      expect([await look(), await look('2026-12-28T12:00:00Z')]).toEqual([[], []]);
      expect(await look(NOON)).toEqual(DUE);
      startAgain();
      expect([await look(), await look(`${TUESDAY}T20:00:00Z`), await look('2026-12-30T12:00:00Z')]).toEqual([[], [], []]);
    });

    it.each(['RUNNING', 'DONE'])('names what has come to its day under %s, each on its own, and not what has none beside it', async (state) => {
      asks(state, [[COLOUR, null], ['Print the list', on('2026-12-30')], [LIST, on(TUESDAY)]]);
      expect([await look(), await look(NOON), await look('2026-12-30T12:00:00Z')]).toEqual(
        [[], DUE, ['New site: Print the list: Needed today. Print the list']]);
    });

    it('is silent when it comes on its day', async () => {
      vi.setSystemTime(new Date(NOON));
      asks('RUNNING', [[LIST, on(TUESDAY)]]);
      expect([await look(), await look(`${TUESDAY}T20:00:00Z`)]).toEqual([[], []]);
    });

    it.each<[string, string, QuietHoursConfig]>([
      ['was due an hour before it came', '19:00', NEVER],
      ['was due then, and the quiet hours hold this one until the morning', '23:00', NIGHT],
      ['would be held by the quiet hours until it is too late', '15:00', { ...NIGHT, start: '17:00' }],
    ])('alerts once for tomorrow at 08:00 when the alert for that %s', async (_what, at, hours) => {
      quietHours = hours;
      vi.setSystemTime(new Date(`2026-12-28T${at}:00Z`));
      asks('RUNNING', [[COLOUR, null], [LIST, on(TUESDAY, '08:00')]]);
      const told = (when: string) => [`New site: ${LIST}: Needed ${when} 08:00. ${LIST}`];
      expect([await look(), await look(`${TUESDAY}T08:00:00Z`)]).toEqual(at === '23:00' ? [[], told('today,')] : [told('tomorrow by'), []]);
      startAgain();
      expect([await look(), await look(`${TUESDAY}T12:00:00Z`)]).toEqual([[], []]);
    });

    it.each<[string, string[], string[]]>([['RUNNING', [`New site: ${SIGN_IN}: ${SIGN_IN}`], DUE], ['DONE', [], DUE]])(
      'alerts for a sign-in beside it under %s as any card does that asks for now and for later', async (state, first, then) => {
        asks(state, [[LIST, on(TUESDAY)], [SIGN_IN, null]], { kind: 'auth_grant' });
        expect([await look(), await look(NOON)]).toEqual([first, then]);
      });

    it('says nothing of what has its answer', async () => {
      const [asked, answeredAt] = [itemOf(on(TUESDAY), { ask: LIST }), new Date().toISOString()];
      asks('RUNNING', [[LIST, on(TUESDAY)], [COLOUR, null]], { metadata: { closingState: 'RUNNING', answeredDecisions: { askMessageId: 'message-a', revisions: { 0: answeredAt },
        items: { 0: { choice: 'override', text: 'yes', answeredAt, itemHash: hashDecisionItem(asked), itemNumber: 1 } } } } });
      expect([await look(), await look(NOON)]).toEqual([[], []]);
    });

    it('says nothing of a day that was over when an update found it, and alerts for a later one', async () => {
      const [askCreatedAt, updatedAt] = [new Date(FRIDAY).toISOString(), `${TUESDAY}T10:00:00.000Z`];
      store.setMeta('before_more_finds', JSON.stringify({ lookedAt: updatedAt, untold: [] }));
      vi.setSystemTime(new Date(updatedAt));
      startAgain();
      for (const [id, day] of [['a', TUESDAY], ['b', '2026-12-30']]) {
        store.upsertCard(cardOf(id, [on(day)], { askCreatedAt, threadTitle: 'New site', metadata: { closingState: 'RUNNING' } }));
      }
      expect([await look(), await look(NOON), await look('2026-12-30T12:00:00Z')]).toEqual([[], [], ['New site: Pick a date: Needed today. Pick a date']]);
    });

    it.each<[string, string[], boolean]>([['the person', [], true], ['a rule', ['rule-1'], false]])(
      'stays silent on its day when %s gave it a low priority', async (_who, rules, isByHand) => {
        asks('DONE', [[LIST, on(TUESDAY)]]);
        store.updateCardPriorityAndScore('a', 'low', 10, rules, isByHand);
        expect([await look(), await look(NOON)]).toEqual([[], []]);
      });
  });

  it.each(['done', 'hidden', 'snoozed'] as const)('says nothing on its day once it is %s', async (status) => {
    ask('a', [on(TUESDAY)]);
    await look();
    store.updateCardStatus('a', status, { snoozedUntil: status === 'snoozed' ? '2026-12-31T12:00:00Z' : null });
    expect(await look(`${TUESDAY}T09:00:00Z`)).toEqual([]);
  });

  it('that a linked machine has just brought waits for its day as well', async () => {
    const card = cardOf('a', [on(TUESDAY)], { metadata: { environment: { environmentId: 'studio', environmentName: 'Studio', threadId: 'thread-a', askId: 'message-a' } } });
    store.upsertCard(card);
    push.bringTogether([card]);
    expect([push.wouldNotify(card), await push.notifyForCard(card), await push.notifyTogether([card]), push.untold('studio')]).toEqual([false, false, false, []]);
    await look();
    vi.setSystemTime(new Date(`${TUESDAY}T09:00:00Z`));
    // Its day has come, and one alert tells of all of that morning. So it goes with that one only.
    expect([push.wouldNotify(card), await push.notifyForCard(card), await push.notifyTogether([card])]).toEqual([true, false, false]);
    expect(await look()).toEqual(['Ask a: Needed today. Pick a date']);
  });

  it('that was moved alerts on its new day only, also when it told of itself as it came', async () => {
    const { askCreatedAt } = cardOf('a', []);
    ask('a', [null]);
    expect(await look()).toEqual(['Ask a: Pick a date']);
    ask('a', [on(TUESDAY)], { askCreatedAt });
    expect([await look(), await look('2026-12-28T10:00:00Z')]).toEqual([[], []]);
    ask('a', [on('2026-12-31')], { askCreatedAt });
    expect([await look(), await look(`${TUESDAY}T09:00:00Z`), await look('2026-12-30T09:00:00Z')]).toEqual([[], [], []]);
    expect(await look('2026-12-31T09:00:00Z')).toEqual(['Ask a: Needed today. Pick a date']);
    // And once more, on the day it is moved to then.
    ask('a', [on('2027-01-04')], { askCreatedAt });
    expect([await look(), await look('2027-01-04T09:00:00Z'), await look('2027-01-04T10:00:00Z')]).toEqual([[], ['Ask a: Needed today. Pick a date'], []]);
  });

  describe('that the person moved with the words of their answer', () => {
    beforeEach(() => { for (const id of ['a', 'b']) ask(id, [null], { threadTitle: `Ask ${id}` }); });
    /** As the server stores it: the agent's own item stays as it is, and the day stands beside it. */
    const move = (id: string, day: string, at: string | null = null, index = 0) => {
      const { askMessageId, metadata } = store.getCardById(id)!;
      const moved = { ...on(day, at, 'from'), saidBy: 'person', movedAt: new Date().toISOString(), itemHash: hashDecisionItem(itemOf(null)) };
      store.updateCardMetadata(id, { ...metadata, answeredDecisions: { askMessageId, items: {}, moved: { [index]: moved } } });
    };

    it('alerts once when that day has come, in one alert with the others of that day', async () => {
      expect(await look()).toHaveLength(2);
      for (const id of ['a', 'b']) move(id, TUESDAY);
      expect([await look(), await look('2026-12-28T10:00:00Z'), await look(`${TUESDAY}T08:59:59Z`)]).toEqual([[], [], []]);
      expect(await look(`${TUESDAY}T09:00:00Z`)).toEqual([expect.stringMatching(/^2 cards need you today: Ask [ab]: Pick a date\nAsk [ab]: Pick a date$/)]);
      startAgain();
      expect(await look(`${TUESDAY}T18:00:00Z`)).toEqual([]);
    });

    it('alerts on that day also when the computer slept from the move on', async () => {
      await look();
      move('a', TUESDAY, '14:00');
      move('b', TUESDAY);
      startAgain();
      expect([await look(`${TUESDAY}T10:00:00Z`), await look(`${TUESDAY}T16:00:00Z`), await look(`${TUESDAY}T17:00:00Z`)])
        .toEqual([['Ask b: Pick a date: Needed today. Pick a date'], ['Ask a: Pick a date: Needed today, 14:00. Pick a date'], []]);
    });

    it('is no news when they moved it to today, but a later question on the card is', async () => {
      vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
      for (const id of ['a', 'b']) move(id, '2026-12-26');
      expect([await look(), await look('2026-12-26T18:00:00Z')]).toEqual([[], []]);
      vi.setSystemTime(new Date('2026-12-26T18:30:00Z'));
      ask('a', [null], { threadTitle: 'Ask a', askMessageId: 'message-2' });
      expect(await look('2026-12-26T18:31:00Z')).toEqual([expect.stringMatching(/^Ask a: /)]);
    });

    it('is no news when they moved it back to the day that it had waited for, at an hour when that alert was due already', async () => {
      await look();
      move('a', TUESDAY);
      await look();
      vi.setSystemTime(new Date('2026-12-28T10:00:00Z'));
      move('a', '2026-12-30');
      await look();
      vi.setSystemTime(new Date(`${TUESDAY}T10:00:00Z`));
      move('a', TUESDAY);
      expect([await look(), await look('2026-12-30T09:00:00Z')]).toEqual([[], []]);
    });

    it('says nothing after an update for a day that was over before it', async () => {
      // This version started for the first time on Friday, and the phone had alerts before.
      vi.setSystemTime(new Date('2026-12-22T10:00:00Z'));
      store.savePushSubscription({ endpoint: `${LAPTOP}-phone`, p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER });
      const { askCreatedAt } = cardOf('old', []);
      ask('old', [null], { askCreatedAt, threadTitle: 'Ask old' });
      store.markPushSent(pushKey(store.getCardById('old')!), 'old');
      move('old', '2026-12-23');
      vi.setSystemTime(new Date(FRIDAY));
      const told = await look();
      expect(['Ask a: ', 'Ask old: '].map((start) => told.some((words) => words.startsWith(start)))).toEqual([true, false]);
    });

    it('does not have the card alert again for its other ask, which is for today', async () => {
      await look();
      vi.setSystemTime(new Date('2026-12-26T08:00:00Z'));
      ask('two', [on('2026-12-26'), null], { threadTitle: 'Ask two' });
      expect(await look()).toHaveLength(1);
      move('two', TUESDAY, null, 1);
      expect([await look('2026-12-26T09:00:00Z'), await look('2026-12-26T12:00:00Z')]).toEqual([[], []]);
    });

    it('says nothing for one that was answered or moved on meanwhile', async () => {
      await look();
      for (const id of ['a', 'b']) move(id, TUESDAY);
      await look();
      store.updateCardStatus('a', 'done');
      move('b', '2026-12-31');
      expect([await look(`${TUESDAY}T09:00:00Z`), await look('2026-12-31T09:00:00Z')]).toEqual([[], ['Ask b: Pick a date: Needed today. Pick a date']]);
    });
  });

  it('goes by the day that the picked plan read in the words of the agent', async () => {
    ask('a', [null]);
    const { askMessageId, metadata } = store.getCardById('a')!;
    const needed = { 0: { ...on(TUESDAY), itemHash: hashDecisionItem(itemOf(null)), deadlinePkt: null, deadlineAt: null } };
    store.updateCardMetadata('a', { ...metadata, askRead: { askMessageId, at: FRIDAY, by: 'Plan', needsYou: true, needed } });
    expect([await look(), await look(`${TUESDAY}T09:00:00Z`)]).toEqual([[], ['Ask a: Needed today. Pick a date']]);
  });

  it('alerts on the day on which an agent that goes on acts by itself, though the plan missed that line', async () => {
    const body = 'RUNNING\nNeeds operator: May I pay back the 240 EUR?\nDefault: I pay it back on Monday.';
    const { items } = parseClosingBlock(body, FRIDAY)!;
    const filed = { threadId: 'shop', threadTitle: 'The shop', sourceRef: 't3:shop', askMessageId: 'message-0', body, items, summary: items[0].ask, metadata: { closingState: 'RUNNING' }, dueAt: items[0].deadlineAt, defaultDeadlinePkt: items[0].deadlinePkt };
    const { card } = ask('a', [], filed);
    const plan = askPlan();
    const reader = new AskReader({
      store, canRead: () => true, mayRead: () => () => true, read: plan.readAsk, conversation: async () => ({ messages: conversation(body), isRunning: false, at: FRIDAY }), activity: () => new Map([['shop', { isRunning: false, at: FRIDAY }]]),
      isBusy: () => false, isForOther: () => false, answers: { hasRead: () => false, isPutOff: () => false, keptBy: () => undefined, readFor: () => [], tookBack: () => false }, changed: () => {}, lookMs: 0,
    });
    reader.noticed();
    await vi.waitFor(() => expect(plan.asked).toHaveLength(1));
    plan.says((at) => [item(at('May I pay'), { guesses: [1], ask: 'Pay the 240 EUR back?' })]);
    await vi.waitFor(() => expect(store.getCardById(card.id)!.metadata.askReading).toBeDefined());
    reader.close();
    expect(store.getCardById(card.id)).toMatchObject({ dueAt: '2026-12-28T18:00:00.000Z', defaultDeadlinePkt: 'Monday' });
    expect([await look(), await look('2026-12-28T09:00:00Z')]).toEqual([[], ['The shop: May I pay back the 240 EUR?: Needed today. May I pay back the 240 EUR?']]);
  });

  describe('that a plan took apart', () => {
    /** The item of the rules stands for its first part, and only the plan has the second one. */
    const takeApart = (first: Needed | null, second: Needed | null, more: Record<string, unknown> = {}) => {
      ask('a', [null]);
      const { askMessageId, metadata } = store.getCardById('a')!;
      const read = { askMessageId, at: FRIDAY, by: 'Plan' };
      const grant = { ...itemOf(null, { ask: 'File the grant' }), mark: 'grant', after: 0, reading: { quote: 'File the grant' } };
      const needed = Object.fromEntries([first, second].flatMap((day, index) =>
        (day ? [[index, { ...day, itemHash: index ? grant.mark : hashDecisionItem(itemOf(null)), deadlinePkt: null, deadlineAt: null }]] : [])));
      store.updateCardMetadata('a', { ...metadata, ...more, askRead: { ...read, needsYou: true, needed }, askReading: { ...read, id: 'one', title: '', items: {}, more: [{ item: grant, words: {} }] } });
    };

    it('alerts on the day of the part that comes first, and on that of the other one once only that is left', async () => {
      takeApart(on('2026-12-31'), on(TUESDAY));
      expect([await look(), await look(`${TUESDAY}T09:00:00Z`)]).toEqual([[], ['File the grant: Needed today. File the grant']]);
      const { askMessageId, metadata } = store.getCardById('a')!;
      const answered = { choice: 'override', text: 'Filed', answeredAt: `${TUESDAY}T10:00:00.000Z`, itemHash: 'grant' };
      store.updateCardMetadata('a', { ...metadata, answeredDecisions: { askMessageId, items: { 1: answered } } });
      expect([await look('2026-12-30T09:00:00Z'), await look('2026-12-31T09:00:00Z')]).toEqual([[], ['Pick a date: Needed today. Pick a date']]);
    });

    it('alerts as it comes while one part waits now', async () => {
      takeApart(on(TUESDAY), null);
      expect(await look()).toEqual(['Ask a: Pick a date']);
    });

    it('alerts as it comes for the part that waits now, and on its day for the one that only the plan has', async () => {
      takeApart(null, on(TUESDAY));
      expect([await look(), await look(`${TUESDAY}T09:00:00Z`)]).toEqual([['Ask a: Pick a date'], ['File the grant: Needed today. File the grant']]);
    });

    it('alerts on the day to which the person moved what is left of it', async () => {
      const at = new Date(FRIDAY).toISOString();
      const answered = { choice: 'override', text: 'Friday', answeredAt: at, itemHash: hashDecisionItem(itemOf(null)) };
      const moved = { ...on(TUESDAY, null, 'from'), saidBy: 'person', movedAt: at, itemHash: 'grant' };
      takeApart(null, null, { answeredDecisions: { askMessageId: 'message-a', items: { 0: answered }, moved: { 1: moved } } });
      expect([await look(), await look(`${TUESDAY}T09:00:00Z`)]).toEqual([[], ['File the grant: Needed today. File the grant']]);
    });
  });

  it('is one alert with the others of its morning, which names them, and the one for a time of its own comes then', async () => {
    for (const id of ['a', 'b']) ask(id, [on(TUESDAY)]);
    ask('first', [on(TUESDAY, '12:00')]);
    ask('from', [on(TUESDAY, '14:00', 'from')]);
    await look();
    expect(await look(`${TUESDAY}T09:00:00Z`)).toEqual([expect.stringMatching(/^3 cards need you today: Ask first\nAsk [ab]\nAsk [ab]$/)]);
    expect(await look(`${TUESDAY}T14:00:00Z`)).toEqual(['Ask from: Needed today, 14:00. Pick a date']);
  });

  it('names four cards and counts the rest, and opens the urgent one', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) ask(id, [on(TUESDAY)]);
    ask('urgent', [on(TUESDAY)], { priority: 'urgent', basePriority: 'urgent' });
    await look();
    vi.setSystemTime(new Date(`${TUESDAY}T09:00:00Z`));
    await push.notifyOfDay(push.sortOut(store.listCards('open')).ofTheDay);
    expect(sent).toEqual([{ cardId: 'urgent', title: '[Urgent] 6 cards need you today', body: expect.stringMatching(/^Ask urgent\n(Ask [a-e]\n){3}and 2 more$/) }]);
  });

  it('names no day for one of today beside one from a day before, which came while the server was off', async () => {
    for (const day of ['2026-12-28', TUESDAY]) ask(day, [on(day)]);
    await look();
    vi.setSystemTime(new Date(`${TUESDAY}T09:00:00Z`));
    await push.notifyOfDay(push.sortOut(store.listCards('open')).ofTheDay);
    expect(sent.map(({ title }) => title)).toEqual(['2 cards need you']);
  });

  it('goes by the clock of the person, over the change to summer time too', async () => {
    setPersonTimeZone('Asia/Karachi');
    ask('east', [on(TUESDAY)]);
    await look();
    expect([await look(`${TUESDAY}T03:59:59Z`), await look(`${TUESDAY}T04:00:00Z`)]).toEqual([[], ['Ask east: Needed today. Pick a date']]);
    setPersonTimeZone('America/New_York');
    ask('west', [on('2027-03-14')]);
    await look('2027-03-12T12:00:00Z');
    expect([await look('2027-03-14T12:59:59Z'), await look('2027-03-14T13:00:00Z')]).toEqual([[], ['Ask west: Needed today. Pick a date']]);
  });

  it('waits for the end of the quiet hours on its day', async () => {
    quietHours = NIGHT;
    ask('a', [on(TUESDAY, '06:00', 'from')]);
    await look();
    expect([await look(`${TUESDAY}T06:00:00Z`), await look(`${TUESDAY}T08:00:00Z`), await look(`${TUESDAY}T08:01:00Z`)])
      .toEqual([[], ['Ask a: Needed today, 06:00. Pick a date'], []]);
  });

  // The server stands in Karachi, as the agent does, and the person is in Istanbul, two hours behind them.
  describe('while the server has another clock than the person', () => {
    const MONDAY_18 = '2026-12-28T15:00:00Z';
    beforeEach(() => {
      vi.stubEnv('TZ', 'Asia/Karachi');
      setPersonTimeZone('Europe/Istanbul');
      quietHours = { ...NIGHT, timezone: 'Europe/Istanbul' };
    });
    afterEach(() => { vi.unstubAllEnvs(); });

    it('alerts for what is needed by an early hour on the evening before, once, and together with the others of that kind', async () => {
      // 09:05 on Tuesday for the agent and the server is 07:05 for the person, and 09:30 is the last of that kind.
      expect(new Date(`${TUESDAY}T04:05:00Z`).getHours()).toBe(9);
      ask('file', [on(TUESDAY, '04:05')]);
      ask('call', [on(TUESDAY, '06:30')]);
      ask('ten', [on(TUESDAY, '07:00')]);
      expect([await look(), await look('2026-12-28T14:59:59Z')]).toEqual([[], []]);
      expect(await look(MONDAY_18)).toEqual(['2 cards need you by tomorrow morning: Ask file\nAsk call']);
      startAgain();
      expect([await look('2026-12-28T18:00:00Z'), await look(`${TUESDAY}T05:00:00Z`)]).toEqual([[], []]);
      expect(await look(`${TUESDAY}T06:00:00Z`)).toEqual(['Ask ten: Needed today, 10:00. Pick a date']);
    });

    it('says by when on the evening before, beside an alert for what is needed that same evening', async () => {
      ask('file', [on(TUESDAY, '04:05')]);
      ask('tonight', [on('2026-12-28', '15:00', 'from')]);
      await look();
      expect((await look(MONDAY_18)).sort()).toEqual(['Ask file: Needed tomorrow by 07:05. Pick a date', 'Ask tonight: Needed today, 18:00. Pick a date']);
    });

    it('alerts for it at once when it comes after that hour', async () => {
      vi.setSystemTime(new Date('2026-12-28T15:01:00Z'));
      ask('file', [on(TUESDAY, '04:05')]);
      expect([await look(), await look(`${TUESDAY}T03:05:00Z`), await look(`${TUESDAY}T05:00:00Z`)]).toEqual([['Ask file: Pick a date'], [], []]);
    });

    it('alerts for what is needed from that hour on when it has come, or once the quiet hours end', async () => {
      ask('held', [on(TUESDAY, '04:05', 'from')]);
      expect([await look(), await look(MONDAY_18), await look(`${TUESDAY}T04:05:00Z`)]).toEqual([[], [], []]);
      expect(await look(`${TUESDAY}T05:00:00Z`)).toEqual(['Ask held: Needed today, 07:05. Pick a date']);
      quietHours = NEVER;
      ask('free', [on('2026-12-30', '04:05', 'from')]);
      expect([await look(), await look('2026-12-30T04:04:59Z'), await look('2026-12-30T04:05:00Z')]).toEqual([[], [], ['Ask free: Needed today, 07:05. Pick a date']]);
    });
  });

  it('alerts on the evening before as well where the quiet hours would hold it until its deadline is near', async () => {
    quietHours = { ...NIGHT, end: '11:00' };
    ask('late', [on(TUESDAY, '11:30')]);
    // They do not hold back what is urgent.
    ask('urgent', [on(TUESDAY, '11:30')], { priority: 'urgent', basePriority: 'urgent' });
    expect([await look(), await look('2026-12-28T18:00:00Z')]).toEqual([[], ['Ask late: Needed tomorrow by 11:30. Pick a date']]);
    expect([await look(`${TUESDAY}T09:00:00Z`), await look(`${TUESDAY}T11:00:00Z`)]).toEqual([['[Urgent] Ask urgent: Needed today, 11:30. Pick a date'], []]);
    // Where they hold that evening too, it alerts when it comes. So does one that waited already when the person chose these hours.
    quietHours = NEVER;
    ask('chosen', [on('2026-12-31', '08:00')]);
    expect(await look()).toEqual([]);
    quietHours = { ...NIGHT, start: '17:00' };
    ask('early', [on('2026-12-31', '08:00')]);
    expect((await look('2026-12-30T15:00:00Z')).sort()).toEqual(['Ask chosen: Pick a date', 'Ask early: Pick a date']);
    expect([await look('2026-12-30T18:00:00Z'), await look('2026-12-31T08:00:00Z')]).toEqual([[], []]);
  });

  it('alerts once the server runs again when it was off as the day came', async () => {
    ask('a', [on(TUESDAY)]);
    await look();
    startAgain();
    expect(await look('2026-12-30T11:00:00Z')).toEqual(['Ask a: Needed since Tue 29 Dec. Pick a date']);
    startAgain();
    expect(await look()).toEqual([]);
  });

  it('alerts when it comes where it comes on its day or asks for something now as well, and on the day of what is for later', async () => {
    ask('today', [on('2026-12-25', '18:00')]);
    ask('both', [on(TUESDAY), null]);
    // Beside something from 18:00 on, they ask for something now, or until some time today.
    ask('evening', [on('2026-12-25', '18:00', 'from'), null]);
    ask('until', [on('2026-12-25', '18:00', 'from'), on('2026-12-25', '20:00')]);
    expect((await look()).sort()).toEqual(['both', 'evening', 'today', 'until'].map((id) => `Ask ${id}: Pick a date`));
    expect([await look(), await look('2026-12-25T18:00:00Z'), await look(`${TUESDAY}T09:00:00Z`)]).toEqual(
      [[], [], ['Pick a date: Needed today. Pick a date']]);
    // Nor when the person has just answered the other ask of that card.
    ask('both', [on(TUESDAY)], { askCreatedAt: store.getCardById('both')!.askCreatedAt });
    expect(await look()).toEqual([]);
  });

  it('alerts once for each day of a card, also while an earlier question is still open, and not for one that was answered', async () => {
    const DAYS = [['Approve the price list', '2026-12-28'], ['Print the list', TUESDAY], ['Book the van', '2026-12-30']];
    const items = DAYS.map(([ask, day]) => itemOf(on(day), { ask }));
    ask('a', [], { items, threadTitle: 'New site' });
    expect([await look(), await look('2026-12-28T09:00:00Z')]).toEqual([[], ['Ask a: Needed today. Pick a date']]);
    expect(await look(`${TUESDAY}T08:59:00Z`)).toEqual([]);
    expect(await look(`${TUESDAY}T09:00:00Z`)).toEqual(['New site: Print the list: Needed today. Print the list']);
    startAgain();
    expect(await look(`${TUESDAY}T15:00:00Z`)).toEqual([]);
    const card = store.getCardById('a')!;
    const answeredAt = new Date().toISOString();
    store.updateCardMetadata('a', { ...card.metadata, answeredDecisions: { askMessageId: card.askMessageId, revisions: { 2: answeredAt },
      items: { 2: { choice: 'override', text: 'yes', answeredAt, itemHash: hashDecisionItem(items[2]), itemNumber: 3 } } } });
    expect(await look('2026-12-30T12:00:00Z')).toEqual([]);
  });

  it('alerts for a question on its day also when the person gave another one of the card a new day after that hour', async () => {
    const items = [itemOf(null, { ask: 'Pick a colour' }), itemOf(on(TUESDAY), { ask: 'Print the list' })];
    ask('a', [], { items, threadTitle: 'New site' });
    expect(await look()).toHaveLength(1);
    const card = store.getCardById('a')!;
    const movedAt = `${TUESDAY}T09:00:20.000Z`;
    store.updateCardMetadata('a', { ...card.metadata, answeredDecisions: { askMessageId: card.askMessageId, items: {}, revisions: { 0: movedAt },
      moved: { 0: { day: '2026-12-31', at: null, is: 'from', quote: '', messageId: null, saidBy: 'person', movedAt, itemHash: hashDecisionItem(items[0]) } } } });
    expect(await look(`${TUESDAY}T09:01:00Z`)).toEqual(['New site: Print the list: Needed today. Print the list']);
  });

  it('names the early deadline on the evening before it, and not the question beside it that waits now', async () => {
    const at = `${TUESDAY}T07:00:00.000Z`;
    ask('a', [], { threadTitle: 'New site', dueAt: at, items: [itemOf(null, { ask: 'Pick a colour' }), itemOf(on(TUESDAY, '07:00'), { ask: 'Pay the printer', deadlineAt: at })] });
    expect(await look()).toHaveLength(1);
    expect(await look('2026-12-28T18:00:00Z')).toEqual(['New site: Pay the printer: Needed tomorrow by 07:00. Pay the printer']);
    expect(await look(`${TUESDAY}T07:00:00Z`)).toEqual([]);
  });

  it('alerts on the evening before an early deadline also while another question of the card waits for later that evening', async () => {
    ask('a', [], { threadTitle: 'New site', items: [itemOf(on('2026-12-28', '22:00', 'from'), { ask: 'Watch the launch' }), itemOf(on(TUESDAY, '07:00'), { ask: 'Pay the printer' })] });
    expect(await look()).toEqual([]);
    expect(await look('2026-12-28T18:00:00Z')).toEqual(['New site: Pay the printer: Needed tomorrow by 07:00. Pay the printer']);
    expect(push.mayRing('a')).toBe(true);
    ask('offer', [], { items: [itemOf(on('2026-12-30')), itemOf(null, { reading: { kind: 'offer' } as NeedsOperatorItem['reading'] })] });
    expect(push.mayRing('offer')).toBe(false);
    expect(await look('2026-12-28T22:00:00Z')).toEqual(['Ask a: Needed today, 22:00. Pick a date']);
    expect(await look(`${TUESDAY}T07:00:00Z`)).toEqual([]);
  });

  it('waits for the morning of its day also when the server was off since before it came', async () => {
    ask('a', [on(TUESDAY)], { askCreatedAt: '2026-12-27T10:00:00.000Z' });
    ask('b', [on('2026-12-28')], { askCreatedAt: '2026-12-27T10:00:00.000Z' });
    // One that came that night is as new as any other.
    ask('night', [on(TUESDAY)], { askCreatedAt: `${TUESDAY}T00:10:00.000Z` });
    expect((await look(`${TUESDAY}T00:30:00Z`)).sort()).toEqual(['Ask b: Needed since Mon 28 Dec. Pick a date', 'Ask night: Pick a date']);
    expect([await look(`${TUESDAY}T08:59:59Z`), await look(`${TUESDAY}T09:00:00Z`), await look(`${TUESDAY}T10:00:00Z`)]).toEqual([[], ['Ask a: Needed today. Pick a date'], []]);
  });

  it('that an agent asks anew for the same day alerts once, on that day', async () => {
    ask('a', [on(TUESDAY)]);
    await look();
    vi.setSystemTime(new Date('2026-12-28T10:00:00Z'));
    ask('a', [on(TUESDAY)], { askMessageId: 'message-2' });
    expect([await look(), await look(`${TUESDAY}T09:00:00Z`), await look()]).toEqual([[], ['Ask a: Needed today. Pick a date'], []]);
  });

  it('says nothing more once its day is taken off again after that alert', async () => {
    const { askCreatedAt } = cardOf('a', []);
    ask('a', [on(TUESDAY)]);
    await look();
    expect(await look(`${TUESDAY}T09:00:00Z`)).toHaveLength(1);
    ask('a', [null], { askCreatedAt });
    expect(await look()).toEqual([]);
  });

  it('is no news to somebody who opened it again on that day', async () => {
    ask('a', [on(TUESDAY)]);
    await look();
    store.updateCardStatus('a', 'done');
    vi.setSystemTime(new Date(`${TUESDAY}T09:30:00Z`));
    store.updateCardStatus('a', 'open');
    store.movedByHand(['a']);
    expect(await look()).toEqual([]);
  });

  it('does not alert again after an update when an earlier version told of it, before its day', async () => {
    const cards = [cardOf('overdue', [on('2026-12-23')]), cardOf('today', [on('2026-12-25')]), cardOf('later', [on(TUESDAY)])];
    for (const one of cards) {
      store.upsertCard(one);
      store.markPushSent(pushKey(one), one.id);
    }
    expect([await look(), await look('2026-12-28T09:00:00Z')]).toEqual([[], []]);
    expect(await look(`${TUESDAY}T09:00:00Z`)).toEqual(['Ask later: Needed today. Pick a date']);
  });

  it('may not ring on a computer that slept once it was moved to a later day', () => {
    ask('a', [on('2026-12-25')]);
    ask('b', [on(TUESDAY)]);
    expect(['a', 'b'].map((id) => push.mayRing(id))).toEqual([true, false]);
  });

  describe('with three questions, for now and for two days', () => {
    const three = () => [itemOf(null, { ask: 'Pick a colour' }), itemOf(on(TUESDAY), { ask: 'Print the list' }), itemOf(on('2026-12-30'), { ask: 'Book the van' })];
    const VAN = ['New site: Book the van: Needed today. Book the van'];
    /** The question at this place gets an answer, or is closed on its row. */
    const settle = (items: NeedsOperatorItem[], place: number, how: object) => {
      const { askMessageId, metadata } = store.getCardById('a')!;
      const answeredAt = new Date().toISOString();
      const one = { text: 'yes', answeredAt, itemHash: hashDecisionItem(items[place]), itemNumber: place + 1, ...how };
      store.updateCardMetadata('a', { ...metadata, answeredDecisions: { askMessageId, revisions: { [place]: answeredAt }, items: { [place]: one } } });
    };
    const CLOSED = { choice: 'done', text: 'Closed without an answer', closed: {} };

    it('says nothing for one that was closed before its day, and names the next one on its own', async () => {
      const items = three();
      ask('a', [], { items, threadTitle: 'New site' });
      expect(await look()).toHaveLength(1);
      settle(items, 1, CLOSED);
      expect(await look(`${TUESDAY}T09:00:00Z`)).toEqual([]);
      expect(await look('2026-12-30T09:00:00Z')).toEqual(VAN);
      expect([await look('2026-12-30T15:00:00Z'), await look('2026-12-31T09:00:00Z')]).toEqual([[], []]);
    });

    it('names the last one on its day once the one between was answered', async () => {
      const items = three();
      ask('a', [], { items, threadTitle: 'New site' });
      await look();
      await look(`${TUESDAY}T09:00:00Z`);
      settle(items, 1, { choice: 'override' });
      expect(await look('2026-12-30T09:00:00Z')).toEqual(VAN);
    });

    it('says nothing on the first day when its question is closed, and names the next one', async () => {
      const items = three().slice(1);
      ask('a', [], { items, threadTitle: 'New site' });
      await look();
      settle(items, 0, CLOSED);
      expect([await look(`${TUESDAY}T09:00:00Z`), await look('2026-12-30T09:00:00Z')]).toEqual([[], VAN]);
    });

    it.each([0, 1, 2])('names the question of each day where they stand in another order, with the one at place %i closed', async (place) => {
      const items = [itemOf(on('2026-12-31'), { ask: 'Pick ink' }), itemOf(on(TUESDAY), { ask: 'Pick paper' }), itemOf(on('2026-12-30'), { ask: 'Pick size' })];
      ask('a', [], { items, threadTitle: 'Poster' });
      expect(await look()).toEqual([]);
      settle(items, place, CLOSED);
      startAgain();
      for (const at of [1, 2, 0]) {
        const { ask: words, needed } = items[at];
        expect(await look(`${needed!.day}T09:00:00Z`)).toEqual(at === place ? [] : [`Poster: ${words}: Needed today. ${words}`]);
        expect(await look(`${needed!.day}T09:15:00Z`)).toEqual([]);
      }
    });

    it('alerts once when a plan takes the day away and gives it back', async () => {
      const items = three();
      const { askCreatedAt } = cardOf('a', []);
      ask('a', [], { items, askCreatedAt });
      await look();
      expect(await look(`${TUESDAY}T09:00:00Z`)).toHaveLength(1);
      ask('a', [], { items: [items[0], itemOf(null, { ask: 'Print the list' }), items[2]], askCreatedAt });
      expect(await look(`${TUESDAY}T10:00:00Z`)).toEqual([]);
      ask('a', [], { items, askCreatedAt });
      expect(await look(`${TUESDAY}T11:00:00Z`)).toEqual([]);
    });

    it('waits for the morning when a plan gives one the new day in the night', async () => {
      quietHours = NIGHT;
      const items = three();
      const { askCreatedAt } = cardOf('a', []);
      ask('a', [], { items, askCreatedAt });
      await look();
      await look(`${TUESDAY}T23:30:00Z`);
      ask('a', [], { items: [items[0], itemOf(on('2026-12-30'), { ask: 'Print the list' }), items[2]], askCreatedAt });
      expect([await look('2026-12-30T00:30:00Z'), await look('2026-12-30T03:00:00Z')]).toEqual([[], []]);
      expect(await look('2026-12-30T09:00:00Z')).toHaveLength(1);
      expect(await look('2026-12-30T09:30:00Z')).toEqual([]);
    });

    it('is no news after the update when the card told of itself before it', async () => {
      vi.setSystemTime(new Date(`${TUESDAY}T12:00:00Z`));
      for (let n = 0; n < 12; n++) {
        ask(`old-${n}`, [], { items: three(), askCreatedAt: new Date(FRIDAY).toISOString() });
        store.markPushSent(pushKey(store.getCardById(`old-${n}`)!), `old-${n}`);
      }
      startAgain();
      expect([await look(), await look(`${TUESDAY}T20:00:00Z`), await look('2026-12-30T08:59:00Z')]).toEqual([[], [], []]);
      expect(await look('2026-12-30T09:00:00Z')).toHaveLength(1);
    });
  });

  it('is told to the open pages with its day, and to nobody when it is moved on while they answer', async () => {
    const heard: PageAlert[] = [];
    let moves = true;
    push.openPages.follow({
      size: 1, openSince: () => true,
      send: (_event, payload) => {
        const alert = payload as PageAlert;
        heard.push(alert);
        if (moves) ask('moved', [on('2026-12-31')]);
        void push.openPages.answer({ id: alert.id, browser: 'window', inUse: false, sound: 'off' });
      },
    });
    for (const id of ['a', 'moved']) ask(id, [on(TUESDAY)]);
    await look();
    expect(heard).toEqual([]);
    expect(await look(`${TUESDAY}T09:00:00Z`)).toEqual([expect.stringMatching(/^Ask a: Needed today/)]);
    expect(heard.map(({ cardIds, days }) => [[...cardIds].sort(), days])).toEqual([[['a', 'moved'], { a: TUESDAY, moved: TUESDAY }]]);
    moves = false;
    ask('new', [null]);
    await look();
    expect(heard.slice(1).map(({ cardIds, days }) => [cardIds, days])).toEqual([[['new'], undefined]]);
  });
});

describe('a running copy', () => {
  let dir: string;
  let server: Awaited<ReturnType<typeof createApp>>;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-on-its-day-'));
    server = await createApp({
      disableTimer: true, dbPath: ':memory:', uploadsDir: path.join(dir, 'uploads'), onboardingAutoStart: false,
      configOverride: {
        t3DataDir: dir, t3HistoryBin: path.join(dir, 'missing-reader'), t3CliBin: path.join(dir, 'missing-cli'), vaultDir: dir,
        apiToken: null, workspaces: [], operatorNames: ['Operator'], excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [], quietHours: NEVER,
      },
    });
    setPersonTimeZone('UTC');
    await server.app.inject({ method: 'POST', url: '/api/push/subscribe', payload: { endpoint: LAPTOP, keys: { p256dh: 'key', auth: 'auth' } } });
    for (const id of ['a', 'b']) server.store.upsertCard(cardOf(id, [on(TUESDAY)], { threadId: null, askMessageId: null }));
  });
  afterEach(async () => {
    await server.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const titles = () => sent.map(({ title }) => title);

  it('alerts with its next look once for all whose day has come', async () => {
    server.store.upsertCard(cardOf('now', [null], { threadId: null, askMessageId: null }));
    await server.sync.syncNow();
    await vi.waitFor(() => expect(titles()).toEqual(['Ask now']));
    vi.setSystemTime(new Date(`${TUESDAY}T09:00:10Z`));
    await server.sync.syncNow();
    await vi.waitFor(() => expect(titles().slice(1)).toEqual(['2 cards need you today']));
    await server.sync.syncNow();
    expect(sent).toHaveLength(2);
  });

  it('waits up to a minute for a machine that has yet to say how its cards stand', async () => {
    await server.sync.syncNow();
    vi.setSystemTime(new Date(`${TUESDAY}T09:00:10Z`));
    server.sync.environmentAwaits = ({ id }) => id === 'a';
    await server.sync.syncNow();
    await server.sync.syncNow();
    expect(sent).toEqual([]);
    const now = performance.now();
    vi.spyOn(performance, 'now').mockReturnValue(now + 61_000);
    await server.sync.syncNow();
    await vi.waitFor(() => expect(titles()).toEqual(['2 cards need you today']));
  });
});
