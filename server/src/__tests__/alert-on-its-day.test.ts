import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NeedsOperatorItem, PageAlert } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { THIS_COMPUTER } from '../own-devices.js';
import { setPersonTimeZone } from '../person-time.js';
import { hashDecisionItem } from '../services/decisions.js';
import { pushKey, PushService } from '../services/push.js';
import type { InboxCard, QuietHoursConfig, RuntimeConfig } from '../types.js';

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
    ['an early deadline one hour before it', on(TUESDAY, '08:30'), '07:30', 'Needed today, 08:30'],
    ['a deadline right after midnight when its day begins', on(TUESDAY, '00:20'), '00:00', 'Needed today, 00:20'],
  ])('alerts for %s, once, and not before', async (_what, day, at, words) => {
    ask('a', [day]);
    const time = Date.parse(`${TUESDAY}T${at}:00Z`);
    expect([await look(), await look('2026-12-28T12:00:00Z'), await look(new Date(time - 1).toISOString())]).toEqual([[], [], []]);
    expect(await look(new Date(time).toISOString())).toEqual([`Ask a: ${words}. Pick a date`]);
    startAgain();
    expect([await look(), await look(`${TUESDAY}T23:00:00Z`), await look('2026-12-30T10:00:00Z')]).toEqual([[], [], []]);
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

  it('alerts when it comes where the quiet hours would hold it until its deadline is near', async () => {
    vi.setSystemTime(new Date('2026-12-28T15:00:00Z'));
    quietHours = NIGHT;
    for (const at of ['08:00', '08:30', '09:30']) ask(at, [on(TUESDAY, at)]);
    // They do not hold back what is urgent.
    ask('urgent', [on(TUESDAY, '08:00')], { priority: 'urgent', basePriority: 'urgent' });
    expect((await look()).sort()).toEqual(['Ask 08:00: Pick a date', 'Ask 08:30: Pick a date']);
    expect(await look(`${TUESDAY}T07:00:00Z`)).toEqual(['[Urgent] Ask urgent: Needed today, 08:00. Pick a date']);
    expect([await look(`${TUESDAY}T08:00:00Z`), await look(`${TUESDAY}T08:30:00Z`)]).toEqual([[], ['Ask 09:30: Needed today, 09:30. Pick a date']]);
    // An hour before this one is still the day before, on which nothing alerts for it.
    quietHours = { ...NIGHT, start: '00:00' };
    ask('midnight', [on('2026-12-30', '00:20')]);
    expect(await look()).toEqual(['Ask midnight: Pick a date']);
    // The same for one that waited already when the person chose these hours, and then once.
    quietHours = NEVER;
    ask('chosen', [on('2026-12-30', '08:00')]);
    expect(await look()).toEqual([]);
    quietHours = NIGHT;
    expect([await look(), await look('2026-12-30T08:00:00Z')]).toEqual([['Ask chosen: Pick a date'], []]);
    // Without quiet hours nothing holds them back.
    quietHours = NEVER;
    vi.setSystemTime(new Date('2026-12-30T15:00:00Z'));
    ask('later', [on('2026-12-31', '08:00')]);
    expect([await look(), await look('2026-12-31T07:00:00Z')]).toEqual([[], ['Ask later: Needed today, 08:00. Pick a date']]);
  });

  it('alerts once the server runs again when it was off as the day came', async () => {
    ask('a', [on(TUESDAY)]);
    await look();
    startAgain();
    expect(await look('2026-12-30T11:00:00Z')).toEqual(['Ask a: Needed since Tue 29 Dec. Pick a date']);
    startAgain();
    expect(await look()).toEqual([]);
  });

  it('alerts when it comes where it comes on its day or asks for something now as well', async () => {
    ask('today', [on('2026-12-25', '18:00')]);
    ask('both', [on(TUESDAY), null]);
    expect((await look()).sort()).toEqual(['Ask both: Pick a date', 'Ask today: Pick a date']);
    expect([await look(), await look('2026-12-25T18:00:00Z'), await look(`${TUESDAY}T09:00:00Z`)]).toEqual([[], [], []]);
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
