import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { PageAlert, PageAlertAnswer, PageAlertVerdict } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import type { LivePages } from '../live-pages.js';
import { THIS_COMPUTER } from '../own-devices.js';
import { PushService } from '../services/push.js';
import type { InboxCard, QuietHoursConfig, RuntimeConfig } from '../types.js';

const LAPTOP = 'https://fcm.googleapis.com/fcm/send/laptop';
const PHONE = 'https://web.push.apple.com/phone';
const took = { statusCode: 201, body: '', headers: {} };
const NEVER: QuietHoursConfig = { enabled: false, start: '22:00', end: '08:00', timezone: 'UTC' };
const NIGHT: QuietHoursConfig = { enabled: true, start: '22:00', end: '08:00', timezone: 'UTC' };

/** An open page, and what it says to an alert. One without an answer is on a device that sleeps. */
type OpenPage = Partial<Omit<PageAlertAnswer, 'id'>> & { since?: number; asleep?: boolean; computer?: string | null };

const cardOf = (id: string, over: Partial<InboxCard> = {}): InboxCard => ({
  id, fingerprint: id, kind: 'decision', status: 'open', priority: 'normal', basePriority: 'normal', title: `Ask ${id}`, summary: 'Pick a date',
  body: id, threadId: `thread-${id}`, askMessageId: `message-${id}`, askCreatedAt: new Date().toISOString(), metadata: {}, workspace: 'work',
  score: 50, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: [], threadTitle: null, threadLink: null,
  sourceRef: null, sender: null, channel: null, buriedTurns: 0, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  ...over,
}) as InboxCard;

describe('open pages', () => {
  let store: Store;
  let push: PushService;
  let open: OpenPage[];
  /** What went to the pages, and what each of them was told to do. */
  let told: { alert: PageAlert; verdicts: PageAlertVerdict[] }[];
  let sent: { to: string; cardId: string; title: string; silent: boolean; shown?: string }[];
  let quietHours: QuietHoursConfig;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    vi.setSystemTime(new Date('2026-01-15T12:00:00Z'));
    [open, told, sent, quietHours] = [[], [], [], NEVER];
    store = new Store(':memory:');
    const config = { get quietHours() { return quietHours; }, t3EnvironmentId: 'here' } as RuntimeConfig;
    push = new PushService(store, config, null, { still: () => true, recheck: async () => {} });
    const pages: Pick<LivePages, 'size' | 'openSince' | 'send'> = {
      get size() { return open.length; },
      openSince: (time) => open.some(({ since = 0 }) => since <= time),
      send: (_event, payload) => {
        const round = { alert: payload as PageAlert, verdicts: [] as PageAlertVerdict[] };
        told.push(round);
        open.forEach(({ since: _since, asleep, computer = null, ...says }, index) => {
          if (asleep) return;
          void push.openPages.answer({ id: round.alert.id, browser: `window-${index}`, inUse: false, sound: 'off', ...says }, computer)
            .then((verdict) => { round.verdicts[index] = verdict; });
        });
      },
    };
    push.openPages.follow(pages);
    vi.spyOn(webpush, 'sendNotification').mockImplementation(async ({ endpoint }, payload) => {
      const { cardId, title, silent, shown } = JSON.parse(String(payload));
      sent.push({ to: endpoint, cardId, title, silent, ...(shown && { shown }) });
      return took;
    });
  });
  afterEach(() => {
    store.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const signUp = (endpoint: string, sound?: boolean, p256dh = 'key') =>
    store.savePushSubscription({ endpoint, p256dh, auth: 'auth', letInAs: THIS_COMPUTER, sound });
  /** Files cards and alerts for them in one go, `ms` after what was before. */
  const alertFor = async (...cards: InboxCard[]) => {
    for (const one of cards) store.upsertCard(one);
    const done = Promise.all(cards.map((one) => push.notifyForCard(one)));
    await vi.advanceTimersByTimeAsync(2_500);
    return done;
  };
  const later = (ms: number) => vi.advanceTimersByTime(ms);
  const sounds = (round = told.length - 1) => told[round].verdicts.map(({ sound }) => sound);

  it('show a card themselves where the person works, and the phone gets its notification', async () => {
    signUp(LAPTOP);
    signUp(PHONE);
    open = [{ browser: LAPTOP, inUse: true }];
    expect(await alertFor(cardOf('a'))).toEqual([true]);
    expect(told.map(({ alert }) => alert.cardIds)).toEqual([['a']]);
    expect(told[0].verdicts).toEqual([{ due: ['a'], sound: null, notified: true }]);
    expect(sent.map(({ to }) => to)).toEqual([PHONE]);
  });

  it('leave it to the notification while they are out of view, or do not answer within two seconds', async () => {
    signUp(LAPTOP);
    signUp(PHONE);
    open = [{ browser: LAPTOP, inUse: false }, { browser: PHONE, inUse: true, asleep: true }];
    const card = cardOf('a');
    store.upsertCard(card);
    const done = push.notifyForCard(card);
    await vi.advanceTimersByTimeAsync(1_900);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(await done).toBe(true);
    expect(sent.map(({ to }) => to).sort()).toEqual([LAPTOP, PHONE]);
  });

  it('do nothing with a card when the server stops before all of them have answered, and the next start alerts for it', async () => {
    signUp(PHONE);
    open = [{ browser: LAPTOP, inUse: true, sound: 'ready' }, { asleep: true }];
    const card = cardOf('a');
    store.upsertCard(card);
    const done = push.notifyForCard(card);
    await vi.advanceTimersByTimeAsync(1_000);
    push.stop();
    await vi.advanceTimersByTimeAsync(1_500);
    expect([await done, told[0].verdicts, sent]).toEqual([false, [{ due: [], sound: null, notified: false }], []]);
    expect(push.wouldNotify(card)).toBe(true);
  });

  it('hear whether a notification comes in their browser: none of a card from before it was signed up, nor where the last one was refused', async () => {
    const before = cardOf('before');
    signUp(PHONE);
    later(60_000);
    signUp(LAPTOP);
    open = [{ browser: LAPTOP }, { browser: PHONE }];
    vi.mocked(webpush.sendNotification).mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { statusCode: 403 }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await alertFor(before);
    await alertFor(cardOf('now'));
    expect(told.map(({ verdicts }) => verdicts.map(({ notified }) => notified))).toEqual([[false, true], [true, false]]);
  });

  it('hear that no notification comes for one of the cards that alert at the same moment', async () => {
    const before = cardOf('before');
    signUp(PHONE);
    later(60_000);
    signUp(LAPTOP);
    open = [{ browser: LAPTOP }, { browser: PHONE }];
    await alertFor(before, cardOf('now'));
    expect(told.map(({ alert, verdicts }) => [alert.cardIds, verdicts.map(({ notified }) => notified)])).toEqual([[['before', 'now'], [false, true]]]);
    expect(sent.filter(({ to }) => to === LAPTOP).map(({ cardId }) => cardId)).toEqual(['now']);
  });

  it('hear once of an ask that this device and its link bring at the same moment', async () => {
    signUp(PHONE);
    open = [{}];
    const thread = { threadId: 'thread-1', askMessageId: 'message-1' };
    const environment = { environmentId: 'here', threadId: 'thread-1', askId: 'message-1' };
    expect(await alertFor(cardOf('read-here', thread), cardOf('linked', { ...thread, metadata: { environment } }))).toEqual([true, false]);
    expect([told.map(({ alert }) => alert.cardIds), sent.map(({ cardId }) => cardId)]).toEqual([[['read-here']], ['read-here']]);
  });

  it('are waited for only until the last of them has answered, and an answer to an earlier alert counts for nothing', async () => {
    signUp(PHONE);
    open = [{ inUse: true }, {}];
    const alert = (id: string) => {
      const card = cardOf(id);
      store.upsertCard(card);
      return push.notifyForCard(card);
    };
    const first = alert('a');
    await vi.advanceTimersByTimeAsync(100);
    expect(await first).toBe(true);
    open = [{ inUse: true, asleep: true }];
    const second = alert('b');
    await vi.advanceTimersByTimeAsync(100);
    const [earlier, now] = told.map(({ alert: { id } }) => id);
    const says = (id: string) => push.openPages.answer({ id, browser: LAPTOP, inUse: true, sound: 'off' });
    expect(await says(earlier)).toEqual({ due: [], sound: null, notified: false });
    expect(await Promise.all([says(now), second])).toEqual([{ due: ['b'], sound: null, notified: false }, true]);
  });

  it('hear of a burst as one alert, also of what comes while they answer', async () => {
    open = [{ inUse: true }, { asleep: true }];
    const first = alertFor(cardOf('a'), cardOf('b'), cardOf('c'));
    await vi.advanceTimersByTimeAsync(1_000);
    const second = alertFor(cardOf('d'), cardOf('e'));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await Promise.all([first, second])).toEqual([[true, true, true], [true, true]]);
    expect(told.map(({ alert }) => alert.cardIds)).toEqual([['a', 'b', 'c'], ['d', 'e']]);
  });

  it('hear nothing of a card that is answered while they answer, and neither does anybody else', async () => {
    signUp(PHONE);
    open = [{ inUse: true, sound: 'ready' }, { asleep: true }];
    const cards = [cardOf('a'), cardOf('b')];
    for (const one of cards) store.upsertCard(one);
    const done = Promise.all(cards.map((one) => push.notifyForCard(one)));
    await vi.advanceTimersByTimeAsync(1_000);
    store.updateCardStatus('a', 'done');
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await done).toEqual([false, true]);
    expect(told[0].verdicts[0]).toEqual({ due: ['b'], sound: 'play', notified: false });
    expect(sent.map(({ cardId }) => cardId)).toEqual(['b']);
  });

  it('hear of a card without any browser signed up, once, and only when it was asked while they were open', async () => {
    const before = cardOf('before');
    later(60_000);
    open = [{ since: Date.now() }];
    store.upsertCard(before);
    expect(push.wouldNotify(before)).toBe(false);
    expect(await alertFor(before)).toEqual([false]);
    const card = cardOf('a');
    expect(push.wouldNotify(card)).toBe(true);
    expect(await alertFor(card)).toEqual([true]);
    expect(await alertFor(card)).toEqual([false]);
    expect(told.map(({ alert }) => alert.cardIds)).toEqual([['a']]);
    // None answered, so the next try asks again.
    open = [{ since: 0, asleep: true }];
    expect([await alertFor(cardOf('b')), await alertFor(cardOf('b'))]).toEqual([[false], [false]]);
    expect(told).toHaveLength(3);
  });

  describe('and the sound', () => {
    it('is silent unless the person chose it in that browser', async () => {
      signUp(LAPTOP);
      signUp(PHONE, true);
      await alertFor(cardOf('a'));
      expect(sent.map(({ to, silent }) => [to, silent])).toEqual([[LAPTOP, true], [PHONE, false]]);
      // A page that renews its sign-up without a word about the sound leaves it as it is.
      signUp(PHONE, undefined, 'newer key');
      later(60_000);
      await alertFor(cardOf('b'));
      signUp(PHONE, false);
      later(60_000);
      await alertFor(cardOf('c'));
      expect(sent.filter(({ to }) => to === PHONE).map(({ silent }) => silent)).toEqual([false, false, true]);
    });

    it('comes from one window of a browser, the one the person works in before any other', async () => {
      signUp(LAPTOP, true);
      open = [
        { browser: LAPTOP, sound: 'ready' }, { browser: LAPTOP, sound: 'ready' }, { browser: 'other', sound: 'ready' },
      ];
      await alertFor(cardOf('a'));
      expect(sounds()).toEqual(['play', null, 'play']);
      // The page rang, so its notification does not.
      expect(sent).toEqual([expect.objectContaining({ to: LAPTOP, silent: true })]);
      later(60_000);
      open[1].inUse = true;
      await alertFor(cardOf('b'));
      expect(sounds()).toEqual([null, 'play', 'play']);
      expect(sent).toHaveLength(1);
    });

    it('comes from no window while the person has the card before their eyes', async () => {
      open = [{ browser: LAPTOP, sound: 'ready' }, { browser: LAPTOP, inUse: true, sound: 'off' }];
      await alertFor(cardOf('a'));
      expect(sounds()).toEqual([null, null]);
    });

    it('comes from the notification where no page may play it yet, and the pages hear that they missed it', async () => {
      signUp(LAPTOP, true);
      open = [{ browser: LAPTOP, sound: 'blocked' }, { browser: 'private', inUse: true, sound: 'blocked' }, { browser: 'plain', sound: 'off' }];
      await alertFor(cardOf('a'));
      expect(sounds()).toEqual(['missed', 'missed', null]);
      expect(sent.map(({ silent }) => silent)).toEqual([false]);
      later(60_000);
      open[2] = { browser: LAPTOP, sound: 'ready' };
      await alertFor(cardOf('b'));
      expect(sounds()).toEqual([null, 'missed', 'play']);
    });

    it('comes once for what follows within ten seconds, in a page and in a notification', async () => {
      signUp(PHONE, true);
      open = [{ browser: LAPTOP, sound: 'ready' }];
      await alertFor(cardOf('a'), cardOf('b'));
      await alertFor(cardOf('c'));
      later(10_000);
      await alertFor(cardOf('d'));
      expect(told.map(({ verdicts }) => verdicts[0].sound)).toEqual(['play', null, 'play']);
      expect(sent.map(({ cardId, silent }) => [cardId, silent])).toEqual([['a', false], ['b', true], ['c', true], ['d', false]]);
    });

    it('never comes in the quiet hours, also not for an urgent card', async () => {
      quietHours = NIGHT;
      signUp(PHONE, true);
      open = [{ sound: 'ready' }];
      vi.setSystemTime(new Date('2026-01-15T23:00:00Z'));
      expect(await alertFor(cardOf('a'), cardOf('b', { priority: 'urgent' }))).toEqual([false, true]);
      expect(sounds()).toEqual([null]);
      expect(sent).toEqual([expect.objectContaining({ cardId: 'b', silent: true })]);
    });

    it('is not played again by a page when a notification is tried again', async () => {
      signUp(PHONE, true);
      open = [{ browser: LAPTOP, sound: 'ready' }];
      vi.mocked(webpush.sendNotification).mockRejectedValueOnce({ statusCode: 503, body: '' });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const card = cardOf('a');
      expect(await alertFor(card)).toEqual([false]);
      later(60_000);
      expect(await alertFor(card)).toEqual([true]);
      expect(told.map(({ verdicts }) => verdicts[0].sound)).toEqual(['play', null]);
      // Nothing rang on the phone the first time, so it does now.
      expect(sent.map(({ silent }) => silent)).toEqual([false]);
    });
  });

  describe('and the window of T3 on the same computer', () => {
    /** The browser is signed up on the computer that Dusk runs on, the phone on another. */
    beforeEach(() => {
      signUp(LAPTOP);
      store.savePushSubscription({ endpoint: PHONE, p256dh: 'key', auth: 'auth', letInAs: { kind: 'session', value: 'one' }, computer: '100.64.0.9' });
    });
    const inT3 = (over: OpenPage = {}): OpenPage => ({ browser: 'in-t3', inT3: true, computer: 'this', ...over });

    it('is told that a browser there gets the notification, and tells itself where none does', async () => {
      open = [inT3()];
      await alertFor(cardOf('a'));
      expect(told[0].verdicts).toEqual([{ due: ['a'], sound: null, notified: true, unsure: true }]);
      expect(sent.map(({ to }) => to).sort()).toEqual([LAPTOP, PHONE]);

      // The phone is another device, also when nobody can say which computer the window is on.
      for (const computer of ['192.168.1.20', null]) {
        open = [inT3({ computer })];
        await alertFor(cardOf(`b-${computer}`));
        expect(told.at(-1)!.verdicts, String(computer)).toEqual([{ due: [`b-${computer}`], sound: null, notified: false }]);
      }
      open = [inT3({ computer: '100.64.0.9' })];
      await alertFor(cardOf('c'));
      expect(told.at(-1)!.verdicts[0].notified).toBe(true);
    });

    describe('hears what the browser there showed', () => {
      const wordOf = (to: string) => sent.findLast((one) => one.to === to)!.shown!;
      const ask = (round = told.length - 1, browser = 'in-t3') => {
        const heard = { due: undefined as string[] | null | undefined };
        void push.openPages.unshown(told[round].alert.id, browser).then((due) => { heard.due = due; });
        return heard;
      };

      it('at once when it says so, before or after the page asks', async () => {
        open = [inT3()];
        await alertFor(cardOf('a'));
        const early = ask();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(early.due).toBeUndefined();
        push.openPages.shown(wordOf(LAPTOP));
        await vi.advanceTimersByTimeAsync(0);
        expect(early.due).toEqual([]);

        await alertFor(cardOf('b'));
        push.openPages.shown(wordOf(LAPTOP));
        const late = ask();
        await vi.advanceTimersByTimeAsync(0);
        expect(late.due).toEqual([]);
      });

      it('and gets the cards back after four seconds when it is closed, whatever others say', async () => {
        open = [inT3()];
        await alertFor(cardOf('a'));
        const heard = ask();
        // Nobody waits for the phone, so it is not asked for a word.
        expect(sent.map(({ to, shown }) => [to, shown !== undefined]).sort()).toEqual([[LAPTOP, true], [PHONE, false]]);
        push.openPages.shown('a-word-that-nobody-gave');
        await vi.advanceTimersByTimeAsync(3_900);
        expect(heard.due).toBeUndefined();
        await vi.advanceTimersByTimeAsync(200);
        expect(heard.due).toEqual(['a']);
      });

      it('for each of two notifications by itself, and nothing of an alert that is long over', async () => {
        open = [inT3()];
        await alertFor(cardOf('a'), cardOf('b'));
        expect(told).toHaveLength(1);
        const heard = ask();
        push.openPages.shown(sent.find(({ to, cardId }) => to === LAPTOP && cardId === 'a')!.shown!);
        await vi.advanceTimersByTimeAsync(4_100);
        expect(heard.due).toEqual(['b']);
        const other = ask(0, 'another');
        await vi.advanceTimersByTimeAsync(20_000);
        const over = ask();
        await vi.advanceTimersByTimeAsync(0);
        expect([other.due, over.due]).toEqual([null, null]);
      });
    });

    it('keeps the notification from the browser there while the person works in it, and from no other device', async () => {
      open = [inT3({ inUse: true })];
      await alertFor(cardOf('a'));
      expect(sent.map(({ to }) => to)).toEqual([PHONE]);
      // A page in a browser speaks for its own browser alone.
      open = [{ browser: 'another', inUse: true, computer: 'this' }];
      await alertFor(cardOf('b'));
      expect(sent.slice(1).map(({ to }) => to).sort()).toEqual([LAPTOP, PHONE]);
    });

    it('stays quiet while the person works in a second window of T3', async () => {
      store.db.exec('DELETE FROM push_subscriptions');
      for (const computer of ['this', null]) {
        open = [inT3({ inUse: true, computer }), inT3({ computer }), inT3({ browser: 'elsewhere', computer: '100.64.0.9' })];
        await alertFor(cardOf(`a-${computer}`));
        expect(told.at(-1)!.verdicts.map(({ notified }) => notified), String(computer)).toEqual([false, true, false]);
      }
    });

    it('stays quiet while the person works in a browser there that is not signed up', async () => {
      store.db.exec('DELETE FROM push_subscriptions');
      open = [inT3(), { browser: 'another', inUse: true, computer: 'this' }];
      await alertFor(cardOf('a'));
      expect(told[0].verdicts.map(({ notified }) => notified)).toEqual([true, false]);
      open = [inT3(), { browser: 'another', inUse: true, computer: '100.64.0.9' }];
      await alertFor(cardOf('b'));
      expect(told[1].verdicts.map(({ notified }) => notified)).toEqual([false, false]);
    });

    it('rings as one with the browser there', async () => {
      open = [inT3({ sound: 'ready' }), { browser: LAPTOP, sound: 'ready', computer: 'this' }, { browser: PHONE, sound: 'ready', computer: '100.64.0.9' }];
      await alertFor(cardOf('a'));
      expect(sounds()).toEqual(['play', null, 'play']);
    });

    it('takes a browser that this computer let in before that was kept for one on it', () => {
      store.db.exec('UPDATE push_subscriptions SET computer = NULL');
      expect(store.listPushSubscriptions().map(({ endpoint, computer }) => [endpoint, computer])).toEqual([[LAPTOP, 'this'], [PHONE, null]]);
    });
  });

  it('do not hear of what the person opened again themself, but of the next ask', async () => {
    signUp(PHONE);
    const now = () => store.getCardById('a')!;
    store.upsertCard(cardOf('a'));
    store.updateCardStatus('a', 'done');
    store.updateCardStatus('a', 'open');
    store.movedByHand(['a']);
    expect(push.wouldNotify(now())).toBe(false);
    expect(await alertFor(now())).toEqual([false]);
    store.updateCardStatus('a', 'done');
    later(60_000);
    store.upsertCard(cardOf('a', { askMessageId: 'message-2' }));
    expect(await alertFor(now())).toEqual([true]);
  });
});

describe('a running copy', () => {
  type Server = Awaited<ReturnType<typeof createApp>>;
  let dir: string;
  let server: Server;
  let sent: { mock: { calls: unknown[][] } };
  const start = (dbPath: string) => createApp({
    disableTimer: true, dbPath, uploadsDir: path.join(dir, 'uploads'), onboardingAutoStart: false,
    configOverride: {
      t3DataDir: dir, t3HistoryBin: path.join(dir, 'missing-reader'), t3CliBin: path.join(dir, 'missing-cli'), vaultDir: dir,
      apiToken: null, workspaces: [], operatorNames: ['Operator'], excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [], quietHours: NEVER,
    },
  });
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-alerts-'));
    server = await start(':memory:');
    sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
  });
  afterEach(async () => {
    await server.app.close();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const send = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => server.app.inject({ method, url, payload });
  const signUp = (endpoint: string, sound?: boolean) =>
    send('POST', '/api/push/subscribe', { endpoint, keys: { p256dh: 'key', auth: 'auth' }, ...(sound === undefined ? {} : { sound }) });
  const file = (id: string, over: Partial<InboxCard> = {}) => server.store.upsertCard(cardOf(id, { threadId: null, askMessageId: null, ...over }));
  const alerted = () => sent.mock.calls.map(([, body]) => JSON.parse(String(body)).cardId).sort();

  /** Opens a page's stream, once the server has sent the state. `alert` waits for the first alert on it. */
  async function openPage(knows = '') {
    if (!server.app.server.listening) await server.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = server.app.server.address() as { port: number };
    let heard = '';
    const stream = http.get({ port, path: `/api/events?changes=1${knows}`, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      res.setEncoding('utf8').on('data', (part: string) => { heard += part; });
    });
    await vi.waitFor(() => expect(heard).toContain('event: snapshot'));
    const alert = () => vi.waitFor(() => {
      const [, data] = /event: alert\ndata: (.*)\n/.exec(heard)!;
      return JSON.parse(data) as PageAlert;
    });
    return { stream, alert };
  }

  it('takes a page that connects again for as old as it is, so it misses no card that came meanwhile', async () => {
    file('meanwhile', { askCreatedAt: new Date(Date.now() - 30_000).toISOString() });
    file('before', { askCreatedAt: new Date(Date.now() - 90_000).toISOString() });
    const { stream, alert } = await openPage('&open=60000');
    await server.sync.syncNow();
    expect((await alert()).cardIds).toEqual(['meanwhile']);
    stream.destroy();
  });

  it('asks a page over its stream, and does what the page says', async () => {
    await signUp(LAPTOP, true);
    const page = await openPage();
    file('a');
    await server.sync.syncNow();
    const alert = await page.alert();
    expect(alert.cardIds).toEqual(['a']);
    const verdict = await send('POST', '/api/alerts/page', { id: alert.id, browser: LAPTOP, inUse: true, sound: 'ready' });
    expect(verdict.json()).toEqual({ due: ['a'], sound: 'play', notified: true });
    expect(sent.mock.calls).toEqual([]);
    // The round is over.
    expect((await send('POST', '/api/alerts/page', { id: alert.id, browser: LAPTOP, inUse: true, sound: 'ready' })).json()).toEqual({ due: [], sound: null, notified: false });
    expect((await send('POST', '/api/alerts/page', { id: alert.id, browser: '', inUse: true, sound: 'ready' })).statusCode).toBe(400);
    page.stream.destroy();
  });

  it('takes the word of a browser that it showed a notification, and tells a page in T3\'s window', async () => {
    await signUp(LAPTOP);
    const page = await openPage();
    file('a');
    const synced = server.sync.syncNow();
    const { id } = await page.alert();
    const verdict = await send('POST', '/api/alerts/page', { id, browser: 'in-t3', inUse: false, sound: 'off', inT3: true });
    expect(verdict.json()).toEqual({ due: ['a'], sound: null, notified: true, unsure: true });
    await synced;
    await vi.waitFor(() => expect(sent).toHaveBeenCalled());
    const asked = send('POST', '/api/alerts/page/unshown', { id, browser: 'in-t3' });
    expect((await send('POST', '/api/push/shown', { word: JSON.parse(String(sent.mock.calls[0][1])).shown })).json()).toEqual({ ok: true });
    expect((await asked).json()).toEqual({ due: [] });
    expect((await send('POST', '/api/alerts/page/unshown', { id: 'another', browser: 'in-t3' })).statusCode).toBe(404);
    expect((await send('POST', '/api/push/shown', {})).statusCode).toBe(400);
    page.stream.destroy();
  });

  it('loses no alert when it stops before an open page or a push service has answered, and sends none for what somebody dealt with', async () => {
    const startAgain = async () => {
      await server.app.close();
      server = await start(path.join(dir, 'inbox.sqlite'));
    };
    await startAgain();
    await signUp(LAPTOP);
    const page = await openPage();
    for (const id of ['a', 'dealt-with']) file(id);
    await server.sync.syncNow();
    await page.alert();
    server.store.updateCardStatus('dealt-with', 'done');
    await startAgain();
    page.stream.destroy();
    vi.mocked(webpush.sendNotification).mockImplementationOnce(() => new Promise(() => {}));
    await server.sync.syncNow();
    await vi.waitFor(() => expect(alerted()).toEqual(['a']));
    await startAgain();
    await server.sync.syncNow();
    await vi.waitFor(() => expect(alerted()).toEqual(['a', 'a']));
    // This time it arrived.
    await startAgain();
    expect(server.push.wouldNotify(server.store.getCardById('a')!)).toBe(false);
  });

  it('notes what the first browser hears of while it stops, so the next start sends no second alert', async () => {
    const startAgain = async () => {
      await server.app.close();
      server = await start(path.join(dir, 'inbox.sqlite'));
    };
    await startAgain();
    for (const browser of [LAPTOP, PHONE]) await signUp(browser);
    file('a');
    // One push service takes a moment, and the other never answers.
    vi.mocked(webpush.sendNotification).mockImplementationOnce(() => new Promise((done) => setTimeout(done, 200, took)))
      .mockImplementationOnce(() => new Promise(() => {}));
    await server.sync.syncNow();
    await vi.waitFor(() => expect(alerted()).toEqual(['a', 'a']));
    await startAgain();
    await server.sync.syncNow();
    expect(server.push.wouldNotify(server.store.getCardById('a')!)).toBe(false);
    expect(alerted()).toHaveLength(2);
  });

  it('starts no alert once it stops', async () => {
    await signUp(LAPTOP);
    file('a');
    server.push.stop();
    await server.sync.syncNow();
    await new Promise((done) => setTimeout(done, 100));
    expect(alerted()).toEqual([]);
  });

  it('does not alert for what the person raised or brought back themself', async () => {
    await signUp(LAPTOP);
    for (const id of ['raised', 'by-rule']) file(id, { priority: 'low', basePriority: 'low', sender: id });
    file('hidden', { sender: 'Northwind' });
    file('new');
    const rule = { ruleType: 'suppress', matchField: 'sender', matchValue: 'Northwind', reason: 'Not now' };
    await send('POST', '/api/rules', rule);
    expect((await send('POST', '/api/cards/raised/priority', { priority: 'high', remember: false })).statusCode).toBe(200);
    expect((await send('POST', '/api/cards/by-rule/priority', { priority: 'urgent', remember: true })).statusCode).toBe(200);
    for (const { id } of server.store.listRules().filter(({ ruleType }) => ruleType === 'suppress')) await send('DELETE', `/api/rules/${id}`);
    expect(['raised', 'by-rule', 'hidden'].map((id) => { const { status, priority } = server.store.getCardById(id)!; return [status, priority]; }))
      .toEqual([['open', 'high'], ['open', 'urgent'], ['open', 'normal']]);
    await server.sync.syncNow();
    await vi.waitFor(() => expect(alerted()).toEqual(['new']));
    await server.sync.syncNow();
    expect(alerted()).toEqual(['new']);
  });

  /** Quiet hours around now, or none. */
  const quiet = (enabled: boolean) => {
    const at = (hours: number) => `${String((new Date().getUTCHours() + hours) % 24).padStart(2, '0')}:00`;
    return send('PATCH', '/api/alerts', { quietHours: { enabled, start: at(23), end: at(2), timezone: 'UTC' } });
  };

  it('still alerts for a card that waited for the end of the quiet hours when a rule for another one raises it', async () => {
    await signUp(LAPTOP);
    await quiet(true);
    for (const id of ['raised', 'waits']) file(id, { sender: 'Northwind' });
    await send('POST', '/api/cards/raised/priority', { priority: 'high', remember: true });
    expect(server.store.getCardById('waits')!.priority).toBe('high');
    await quiet(false);
    await server.sync.syncNow();
    await vi.waitFor(() => expect(alerted()).toEqual(['waits']));
  });

  it('says whether an alert that comes late may still ring', async () => {
    const ring = async (card: string) => (await send('GET', `/api/push/may-ring?card=${card}`)).json().ring;
    file('a');
    file('b');
    server.store.updateCardStatus('b', 'done');
    // One that is made anew for each page is not kept, so nobody can say.
    expect([await ring('a'), await ring('b'), await ring('elsewhere')]).toEqual([true, false, true]);
    await quiet(true);
    expect(await ring('a')).toBe(false);
  });
});
