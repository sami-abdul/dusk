import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND } from '@dusk/shared/brand';
import { defaultOnboardingPreferences, type AlertSettings } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import webpush from 'web-push';
import { closingCard, readClosingAsk } from '../collectors/closing-card.js';
import { inferCardKindAndPriority, parseClosingBlock } from '../collectors/t3.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { alertSettingsInForce, OnboardingAwarePushService } from '../onboarding/apply.js';
import { isQuietAt, quietHoursFromFile } from '../onboarding/quiet-hours.js';
import { THIS_COMPUTER } from '../own-devices.js';
import { personToday, setPersonTimeZone } from '../person-time.js';
import { ALERT_CONTACT, alertRefusal, PushService } from '../services/push.js';
import type { CardKind, InboxCard, QuietHoursConfig, RuntimeConfig } from '../types.js';

type Server = Awaited<ReturnType<typeof createApp>>;

const LAPTOP = 'https://fcm.googleapis.com/fcm/send/laptop';
const PHONE = 'https://web.push.apple.com/phone';
/** What Debian's Chromium names, with a made-up end. */
const CHROMIUM = 'https://jmt17.google.com/fcm/send/chromium';
/** What Apple answers when it does not like who signed the alert. */
const APPLE_SAYS_NO = Object.assign(new Error('Received unexpected response code'), {
  statusCode: 403, body: '{"reason":"BadJwtToken"}',
});
const card = (over: Partial<InboxCard> = {}): InboxCard => ({
  id: 'card-1', fingerprint: 'card-1', kind: 'decision', status: 'open', priority: 'normal', title: 'Pick a date',
  summary: 'Pick a date', threadId: 'thread-1', askMessageId: 'ask-1', askCreatedAt: '2026-01-15T12:00:00.000Z',
  items: [], metadata: {}, ...over,
}) as InboxCard;

/** A card of an agent on a linked computer, by the ID of that computer. Every one of them is called Studio. */
const from = (environmentId: string, id: string, over: Partial<InboxCard> = {}) => card({
  id, fingerprint: id, askMessageId: id, askCreatedAt: new Date().toISOString(),
  metadata: { environment: { environmentId, environmentName: 'Studio', threadId: id, askId: id } }, ...over,
});

const NEVER_QUIET: QuietHoursConfig = { enabled: false, start: '22:00', end: '08:00', timezone: null };
/** The rule in front of the API, where everybody would still be let in. */
const ANYBODY = { still: () => true, recheck: async () => {} };
const signUpIn = (store: Store, endpoint: string, at?: string) => {
  if (at) vi.setSystemTime(new Date(at));
  store.savePushSubscription({ endpoint, p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER });
};

let dir: string;
let server: Server | null = null;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-settings-'));
});
afterEach(async () => {
  await server?.app.close();
  server = null;
  setPersonTimeZone(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const FILE_HOURS: QuietHoursConfig = { enabled: true, start: '22:00', end: '07:00', timezone: 'Asia/Karachi' };
async function start(dbPath = ':memory:', quietHours = FILE_HOURS): Promise<Server> {
  server = await createApp({
    disableTimer: true, dbPath, uploadsDir: path.join(dir, 'uploads'), onboardingAutoStart: false,
    configOverride: {
      t3DataDir: dir, t3HistoryBin: path.join(dir, 'missing-reader'), t3CliBin: path.join(dir, 'missing-cli'), vaultDir: dir,
      apiToken: null, workspaces: [], operatorNames: ['Operator'], excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [],
      quietHours,
    },
  });
  return server;
}
const send = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
  server!.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const pushStatus = async () => (await send('GET', '/api/snapshot')).json().pushStatus;
const signUp = (endpoint: string) => send('POST', '/api/push/subscribe', { endpoint, keys: { p256dh: 'key', auth: 'auth' } });
const took = { statusCode: 201, body: '', headers: {} };
/** A push service that does not know the browser, or not any more. */
const GONE = Object.assign(new Error('gone'), { statusCode: 410, body: 'push subscription has unsubscribed or expired.' });
/** A card in the inbox of the running copy, asked for now unless it says when. */
const add = (id: string, kind: CardKind, askCreatedAt = new Date().toISOString()) =>
  file(server!.store, card({ id, kind, fingerprint: id, threadId: null, askMessageId: null, askCreatedAt }));
const file = (store: Store, one: InboxCard) => store.upsertCard({
  ...one,
  workspace: 'work', basePriority: 'normal', score: 50, body: one.id, recommendedDefault: null, defaultDeadlinePkt: null,
  reversibleDefault: false, items: [], threadTitle: null, threadLink: null, sourceRef: null, sender: null, channel: null,
  buriedTurns: 0, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
});
/** The cards that alerted so far, once there are this many. */
const alertedAfterSync = async (sent: { mock: { calls: unknown[][] } }, count: number) => {
  await server!.sync.syncNow();
  await vi.waitFor(() => expect(sent.mock.calls).toHaveLength(count));
  return sent.mock.calls.map(([, body]) => JSON.parse(String(body)).cardId).sort();
};

/** The minutes of a night at which `quiet` begins and ends, each as the last minute before and the first one after. */
const edges = (quiet: QuietHoursConfig, begins: string, ends: string) => [begins, ends].flatMap((at) =>
  [Date.parse(at) - 1_000, Date.parse(at)].map((time) => isQuietAt(quiet, new Date(time))));
const NIGHT = [false, true, true, false];

describe('quiet hours on the clock of whoever set them', () => {
  const night = (timezone: string | null): QuietHoursConfig => ({ enabled: true, start: '22:00', end: '07:00', timezone });

  it.each([
    ['New York in winter', 'America/New_York', '2026-01-15T03:00Z', '2026-01-15T12:00Z'],
    ['New York in summer', 'America/New_York', '2026-07-15T02:00Z', '2026-07-15T11:00Z'],
    ['New York, the night its clock goes forward', 'America/New_York', '2026-03-08T03:00Z', '2026-03-08T11:00Z'],
    ['New York, the night its clock goes back', 'America/New_York', '2026-11-01T02:00Z', '2026-11-01T12:00Z'],
    ['Kolkata in winter', 'Asia/Kolkata', '2026-01-15T16:30Z', '2026-01-16T01:30Z'],
    ['Kolkata in summer', 'Asia/Kolkata', '2026-07-15T16:30Z', '2026-07-16T01:30Z'],
  ])('are 22:00 to 07:00 in %s', (_where, zone, begins, ends) => {
    expect(edges(night(zone), begins, ends)).toEqual(NIGHT);
  });

  it('follow this server while nobody has named a zone, also over the change to summer time', () => {
    vi.stubEnv('TZ', 'America/New_York');
    expect(edges(night(null), '2026-03-08T03:00Z', '2026-03-08T11:00Z')).toEqual(NIGHT);
    // A name this runtime does not know counts as none.
    expect(edges(night('Not/AZone'), '2026-07-15T02:00Z', '2026-07-15T11:00Z')).toEqual(NIGHT);
  });

  it('can lie within one day, be off, and never come when both times are the same', () => {
    const noon = { enabled: true, start: '12:15', end: '13:45', timezone: 'Asia/Kolkata' };
    expect(edges(noon, '2026-01-15T06:45Z', '2026-01-15T08:15Z')).toEqual(NIGHT);
    const at = new Date('2026-01-15T07:00Z');
    expect([noon, { ...noon, enabled: false }, { ...noon, end: '12:15' }].map((quiet) => isQuietAt(quiet, at))).toEqual([true, false, false]);
  });

  it('read a settings file in Pakistan time, as earlier versions did', () => {
    const file = (start: unknown, end: unknown) => quietHoursFromFile({ start, end } as { start: number; end: number });
    expect(file(22.5, 7)).toEqual({ enabled: true, start: '22:30', end: '07:00', timezone: 'Asia/Karachi' });
    expect(edges(file(22, 7), '2026-07-15T17:00Z', '2026-07-16T02:00Z')).toEqual(NIGHT);
    // `0` to `24` is every minute of the day. A time field cannot show that, so Settings shows its last minute.
    const always = file(0, 24);
    expect(edges(always, '2026-01-15T19:00Z', '2026-01-15T07:00Z')).toEqual([true, true, true, true]);
    expect(alertSettingsInForce({ quietHours: always }, null).quietHours).toEqual({ enabled: true, start: '00:00', end: '23:59', timezone: 'Asia/Karachi' });
    // Equal hours, and what is no hour, mean never.
    for (const [start, end] of [[0, 0], [22, undefined], [22, 31]]) {
      expect(file(start, end)).toEqual({ enabled: false, start: '22:00', end: '08:00', timezone: 'Asia/Karachi' });
    }
  });
});

describe('which cards alert', () => {
  const HOUR = 3_600_000;
  /** A copy that began at noon with one browser signed up, and alerts at any hour. */
  function copy(store = new Store(':memory:')) {
    vi.setSystemTime(new Date('2026-01-15T12:00:00Z'));
    onTestFinished(() => store.close());
    const push = new PushService(store, { quietHours: NEVER_QUIET, t3EnvironmentId: 'here' } as RuntimeConfig, null, ANYBODY);
    signUpIn(store, LAPTOP);
    vi.setSystemTime(Date.now() + HOUR);
    const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
    return {
      push, alerted: () => sent.mock.calls.map(([, body]) => JSON.parse(String(body)).cardId),
      sizes: () => sent.mock.calls.map(([, body]) => Buffer.byteLength(String(body))),
      browsers: () => sent.mock.calls.map(([sub]) => sub.endpoint),
    };
  }

  it('every ask does, and what is only listed does not', async () => {
    // Typed, so that a new kind of card has to say here whether it alerts.
    const kinds: Record<CardKind, boolean> = {
      decision: true, outbound_draft: true, auth_grant: true, pr_review: true, failed_run: true, connector_alert: true,
      linked_item: false, tracker_triage: false,
    };
    const { push, alerted } = copy();
    for (const kind of Object.keys(kinds) as CardKind[]) {
      await push.notifyForCard(card({ id: kind, kind, fingerprint: kind, askMessageId: kind, askCreatedAt: new Date().toISOString() }));
    }
    expect(alerted()).toEqual(Object.keys(kinds).filter((kind) => kinds[kind as CardKind]));
  });

  it.each([
    'Merge the new checkout?', 'Look at the pull request for the menu', 'Approve the staging copy', 'Deploy the price list tonight?',
  ])('an agent waiting with "%s" alerts, here and on a linked computer, once each', async (words) => {
    const { push, alerted } = copy();
    const asked = { ...inferCardKindAndPriority('NEEDS YOU', words, false), title: words, askCreatedAt: new Date().toISOString() };
    const linked = (environmentId: string, askId: string) => card({
      ...asked, id: `@${environmentId}/${askId}`, fingerprint: `@${environmentId}/${askId}`, threadId: `@${environmentId}/thread-1`, askMessageId: null,
      metadata: { environment: { environmentId, threadId: 'thread-1', askId } },
    });
    await push.notifyForCard(card(asked));
    // This computer is linked with itself too, so the same ask comes twice.
    await push.notifyForCard(linked('here', 'ask-1'));
    await push.notifyForCard(linked('studio', 'ask-2'));
    expect(alerted()).toEqual(['card-1', '@studio/ask-2']);
  });

  it('an agent that goes on alerts for a sign-in or a grant alone, whatever a rule says, and one that is done never', async () => {
    const { push, alerted } = copy();
    for (const closingState of ['RUNNING', 'DONE', 'NEEDS YOU']) for (const kind of ['decision', 'outbound_draft', 'pr_review', 'auth_grant'] as const) {
      const id = `${closingState} ${kind}`;
      await push.notifyForCard(card({ id, kind, fingerprint: id, askMessageId: id, priority: 'urgent', askCreatedAt: new Date().toISOString(), metadata: { closingState } }));
    }
    expect(new Set(alerted())).toEqual(new Set(['RUNNING auth_grant', 'NEEDS YOU decision', 'NEEDS YOU outbound_draft', 'NEEDS YOU pr_review', 'NEEDS YOU auth_grant']));
  });

  it.each([
    ['RUNNING', 'Sign in to the Copper account'],
    ['NEEDS YOU', 'Pick the launch day'],
  ])('an agent that writes %s and asks for a day and a sign-in alerts with what it waits for first', async (word, first) => {
    const { push } = copy();
    const body = `Ten pages are in.\n\n${word}\nNeeds operator: Pick the launch day\nDefault: Monday\nNeeds operator: Sign in to the Copper account\nDefault: none`;
    const said = readClosingAsk('thread-1', 'New site', body, parseClosingBlock(body)!);
    const asked = closingCard(said, { threadId: 'thread-1', threadTitle: 'New site', threadLink: null, workspace: 'other', text: body, messageId: 'ask-1',
      createdAt: new Date().toISOString(), buriedTurns: 0 });
    expect(await push.notifyForCard(card({ ...asked, metadata: { closingState: said.state } }))).toBe(true);
    const [[, sent]] = vi.mocked(webpush.sendNotification).mock.calls;
    expect(JSON.parse(String(sent))).toMatchObject({ title: `[Urgent] New site: ${first}`, body: first });
  });

  it('a question of any length does, and no browser gets more than its service delivers', async () => {
    const { push, sizes } = copy();
    const long = '\u{1F4C5} \u0002 "ни дня" '.repeat(10_000);
    await push.notifyForCard(card({ title: long, summary: long, askCreatedAt: new Date().toISOString() }));
    expect(sizes()).toHaveLength(1);
    // Apple, Google and Mozilla take 4,096 bytes with the encryption around them.
    expect(sizes()[0]).toBeLessThan(3_900);
  });

  it('says its question in plain words, since a locked phone draws no mark', async () => {
    const { push } = copy();
    await push.notifyForCard(card({ title: '**Shop**: Approve **the new pri…', summary: 'Approve **the new prices** in `prices.csv`, see [the plan](https://plan.northwind.example)', askCreatedAt: new Date().toISOString() }));
    expect(JSON.parse(String(vi.mocked(webpush.sendNotification).mock.lastCall![1]))).toMatchObject({ title: 'Shop: Approve the new pri…', body: 'Approve the new prices in prices.csv, see the plan' });
  });

  it('those that a computer brings at once make one alert, for the most urgent or the newest of them', async () => {
    const { push, alerted } = copy();
    const words = () => vi.mocked(webpush.sendNotification).mock.calls.map(([, body]) => JSON.parse(String(body)).title);
    const ask = (n: number, over: Partial<InboxCard> = {}) =>
      from('studio', `ask-${n}`, { title: `Ask ${n}`, askCreatedAt: new Date(Date.now() + n * 1000).toISOString(), ...over });
    const quiet = ask(9, { priority: 'low' });
    expect(await push.notifyTogether([ask(1), ask(3), quiet, ask(2)])).toBe(true);
    await push.notifyTogether([ask(4), ask(5, { priority: 'urgent' }), ask(6)]);
    expect(words()).toEqual(['Studio: 3 cards need you', '[Urgent] Studio: 3 cards need you']);
    expect(alerted()).toEqual(['ask-3', 'ask-5']);
    // Each of them counts as told. A quiet card among them is none, and one that is left alerts with its own words.
    for (const n of [1, 2, 3, 4, 5, 6]) await push.notifyForCard(ask(n));
    expect(await push.notifyTogether([ask(1), quiet])).toBe(false);
    await push.notifyTogether([ask(7), ask(1), quiet]);
    expect(words().slice(2)).toEqual(['Ask 7']);
    // Nothing reached the browser, so all of them are told of by the next try.
    vi.mocked(webpush.sendNotification).mockRejectedValueOnce({ statusCode: 503, body: '' });
    expect([await push.notifyTogether([ask(8), ask(10)]), await push.notifyTogether([ask(8), ask(10)])]).toEqual([false, true]);
    expect(words().slice(3)).toEqual(['Studio: 2 cards need you', 'Studio: 2 cards need you']);
  });

  it('also when two of them have one name, and in a browser that was signed up for only some of these cards', async () => {
    const store = new Store(':memory:');
    const { push, browsers } = copy(store);
    const urgent = from('studio', 'ask-1', { priority: 'urgent' });
    const tablet = 'https://fcm.googleapis.com/fcm/send/tablet';
    signUpIn(store, tablet, '2026-01-15T14:00:00Z');
    vi.setSystemTime(Date.now() + HOUR);
    const cards = [urgent, from('studio', 'ask-2'), from('studio-2', 'ask-3'), from('studio-2', 'ask-4')];
    const alone = from('studio', 'ask-5');
    push.bringTogether(cards);
    expect(push.sortOut([...cards, alone])).toEqual({ alone: [alone], together: [cards.slice(0, 2), cards.slice(2)], ofTheDay: [] });
    await push.notifyTogether(cards.slice(0, 2));
    expect(browsers()).toEqual([LAPTOP, tablet]);
    // What was there before it signed up is no news to it.
    await push.notifyTogether([from('studio', 'ask-6', { askCreatedAt: urgent.askCreatedAt }), from('studio', 'ask-7', { askCreatedAt: urgent.askCreatedAt })]);
    expect(browsers().slice(2)).toEqual([LAPTOP]);
  });

  it('also when one of them is put away for a while, but not once somebody dealt with it', async () => {
    const store = new Store(':memory:');
    const { push } = copy(store);
    const cards = [1, 2, 3, 4, 5].map((n) => from('studio', `ask-${n}`, { threadId: `@studio/thread-${n}` }));
    for (const one of cards) file(store, one);
    push.bringTogether(cards.slice(0, 4));
    // T3 asks for an approval in the thread of the second, the third is snoozed and the fourth is done.
    store.updateCardStatus('ask-2', 'done', { resolutionNote: 'behind_another_ask' });
    store.updateCardStatus('ask-3', 'snoozed', { snoozedUntil: new Date(Date.now() + HOUR).toISOString() });
    store.updateCardStatus('ask-4', 'done');
    push.bringTogether(cards.slice(4));
    for (const { id } of cards.slice(1, 4)) store.updateCardStatus(id, 'open');
    const ids = (some: InboxCard[]) => some.map(({ id }) => id);
    expect(ids(push.untold('studio'))).toEqual(['ask-1', 'ask-2', 'ask-3', 'ask-5']);
    expect(push.untold('studio-2')).toEqual([]);
    const { alone, together } = push.sortOut(cards);
    expect([ids(alone), together.map(ids)]).toEqual([['ask-4'], [['ask-1', 'ask-2', 'ask-3', 'ask-5']]]);
    // One that is left alerts with its own words.
    expect(push.sortOut(cards.slice(0, 1))).toEqual({ alone: cards.slice(0, 1), together: [], ofTheDay: [] });
    await push.notifyTogether(cards.slice(0, 2));
    expect(ids(push.untold('studio'))).toEqual(['ask-3', 'ask-5']);
  });

  it('the ones that never alerted in an earlier version stay quiet after the update', async () => {
    const waiting = card({ kind: 'pr_review', askCreatedAt: '2026-01-10T12:00:00.000Z' });
    const store = new Store(':memory:');
    signUpIn(store, PHONE, '2026-01-01T12:00:00Z');
    const { push, alerted } = copy(store);
    expect(push.wouldNotify(waiting)).toBe(false);
    await push.notifyForCard(waiting);
    await push.notifyForCard({ ...waiting, askCreatedAt: new Date().toISOString() });
    // One new ask, in both browsers.
    expect(alerted()).toEqual(['card-1', 'card-1']);
  });

  it('what only the new version finds in older closing lines stays quiet, and a card that was still to alert does not', async () => {
    const store = new Store(':memory:');
    signUpIn(store, LAPTOP, '2026-01-01T12:00:00Z');
    const [NIGHT, LAST_LOOK, WHILE_IT_UPDATED] = ['2026-01-15T04:00:00.000Z', '2026-01-15T11:50:00.000Z', '2026-01-15T11:55:00.000Z'];
    store.setMeta('last_synced_at', LAST_LOOK);
    const ask = (id: string, askCreatedAt = NIGHT, over: Partial<InboxCard> = {}) =>
      card({ id, fingerprint: id, askMessageId: id, askCreatedAt, metadata: { closingState: 'NEEDS YOU' }, ...over });
    file(store, ask('waited for the end of the night'));
    const { push, alerted } = copy(store);
    // The machine of these was away until the update.
    const linked = (id: string, closingState: string, over: Partial<InboxCard> = {}) => ask(id, NIGHT, {
      metadata: { closingState, environment: { environmentId: 'studio', environmentName: 'Studio', threadId: id, askId: id } }, ...over,
    });
    const asked = [ask('waited for the end of the night'), ask('found now'), ask('came during the update', WHILE_IT_UPDATED), ask('T3 waits for an approval', NIGHT, { askMessageId: null }),
      ask('a sign-in of an agent that goes on', NIGHT, { kind: 'auth_grant', metadata: { closingState: 'RUNNING' } }),
      linked('asked while its machine was away', 'NEEDS YOU', { body: 'NEEDS YOU\nNeeds operator: Approve the new price?\nDefault: none' }),
      linked('a sign-in of an agent there that goes on', 'RUNNING', { kind: 'auth_grant' }),
      linked('a list there below an empty line', 'NEEDS YOU', { body: 'NEEDS YOU\n**Needs operator:**\n1. Approve the new price?\nDefault: none' })];
    const rings = [asked[0], asked[2], asked[3], asked[5]].map(({ id }) => id);
    expect(asked.filter((one) => push.wouldNotify(one)).map(({ id }) => id)).toEqual(rings);
    // After a restart it is still so, also for a card that is there by then.
    file(store, ask('found now'));
    const again = new PushService(store, { quietHours: NEVER_QUIET, t3EnvironmentId: 'here' } as RuntimeConfig, null, ANYBODY);
    for (const one of asked) await again.notifyForCard(one);
    expect(alerted()).toEqual(rings);
  });

  it('an iPhone that never got one hears only of what comes after the update', async () => {
    const store = new Store(':memory:');
    signUpIn(store, PHONE, '2026-01-01T12:00:00Z');
    signUpIn(store, LAPTOP);
    // It waits since the quiet hours of the night before the update.
    const waiting = card({ askCreatedAt: '2026-01-15T04:00:00.000Z' });
    const { push, browsers } = copy(store);
    await push.notifyForCard(waiting);
    expect(browsers()).toEqual([LAPTOP]);
    await push.notifyForCard({ ...waiting, askMessageId: 'ask-2', askCreatedAt: new Date().toISOString() });
    expect(browsers().slice(1)).toEqual([PHONE, LAPTOP]);
  });
});

describe('changing alerts in Settings', () => {
  it('counts at once, shows what is in force, and stays after a restart', async () => {
    const dbPath = path.join(dir, 'inbox.sqlite');
    await start(dbPath);
    const res = await send('PATCH', '/api/alerts', { quietHours: { start: '23:15', end: '06:45', timezone: 'Europe/Berlin' } });
    expect(res.statusCode).toBe(200);
    const settings: AlertSettings = {
      quietHours: { enabled: true, start: '23:15', end: '06:45', timezone: 'Europe/Berlin' },
      alerts: { humanBlockingAsks: true, urgentFailures: true },
    };
    expect(res.json().snapshot.pushStatus.settings).toEqual(settings);
    await server!.app.close();
    await start(dbPath);
    expect((await pushStatus()).settings).toEqual(settings);
  });

  it('keeps alerts back through the new hours, in the zone they came with', async () => {
    await start();
    vi.setSystemTime(new Date('2026-07-15T00:00:00Z'));
    await signUp(LAPTOP);
    const alertsAt = async (iso: string) => {
      vi.setSystemTime(new Date(iso));
      return server!.push.wouldNotify(card({ askCreatedAt: new Date().toISOString() }));
    };
    // 23:00 in New York in July is 03:00 in UTC. Before the change it is 08:00 in Karachi, no quiet hour.
    expect(await alertsAt('2026-07-16T03:30:00Z')).toBe(true);
    await send('PATCH', '/api/alerts', { quietHours: { start: '23:00', end: '06:30', timezone: 'America/New_York' } });
    expect([await alertsAt('2026-07-16T02:59:59Z'), await alertsAt('2026-07-16T03:00:00Z')]).toEqual([true, false]);
    expect([await alertsAt('2026-07-16T10:29:59Z'), await alertsAt('2026-07-16T10:30:00Z')]).toEqual([false, true]);
    // An hour later in UTC once summer time is over.
    expect([await alertsAt('2026-12-16T03:59:59Z'), await alertsAt('2026-12-16T04:00:00Z')]).toEqual([true, false]);
  });

  it('counts for cards that a computer brings at once, of which one alerts when the quiet hours end', async () => {
    await start();
    vi.setSystemTime(new Date('2026-07-15T00:00:00Z'));
    await signUp(LAPTOP);
    const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
    await send('PATCH', '/api/alerts', { quietHours: { start: '23:00', end: '06:30', timezone: 'UTC' }, alerts: { urgentFailures: false } });
    vi.setSystemTime(new Date('2026-07-16T03:00:00Z'));
    const cards = [from('studio', 'ask-1'), from('studio', 'ask-2'), from('studio', 'failed', { kind: 'failed_run' })];
    expect(await server!.push.notifyTogether(cards)).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-07-16T06:31:00Z'));
    expect(await server!.push.notifyTogether(cards)).toBe(true);
    expect(sent.mock.calls.map(([, body]) => JSON.parse(String(body)).title)).toEqual(['Studio: 2 cards need you']);
  });

  it('works for someone who skipped setup, and changes nothing else', async () => {
    await start();
    await send('POST', '/api/onboarding/complete', { skipped: true, preferences: { alerts: { humanBlockingAsks: false } } });
    const before = alertSettingsInForce(server!.config, null);
    expect((await pushStatus()).settings).toEqual(before);
    expect(before.quietHours).toMatchObject({ enabled: true });

    const { settings } = (await send('PATCH', '/api/alerts', { alerts: { urgentFailures: false } })).json().snapshot.pushStatus;
    expect(settings).toEqual({ quietHours: before.quietHours, alerts: { humanBlockingAsks: true, urgentFailures: false } });
    const { state } = (await send('GET', '/api/onboarding/state')).json();
    expect(state.status).toBe('skipped');
    // Setup opened again shows what is in force, and takes the zone of its browser.
    expect(state.preferences).toMatchObject({ alerts: settings.alerts, quietHours: { timezone: null } });
  });

  it('leaves quiet hours that nobody chose as they are, until the person changes them', async () => {
    vi.stubEnv('TZ', 'UTC');
    await start(':memory:', quietHoursFromFile({ start: 0, end: 24 }));
    vi.setSystemTime(new Date('2026-01-15T00:00:00Z'));
    await signUp(LAPTOP);
    await send('PATCH', '/api/alerts', { alerts: { urgentFailures: false } });
    // The last minute of the day in Karachi, which is quiet too, though a time field cannot say so.
    vi.setSystemTime(new Date('2026-01-15T18:59:30Z'));
    expect(server!.push.wouldNotify(card({ askCreatedAt: new Date().toISOString() }))).toBe(false);
    // Their days still start by the clock of this server. In Karachi it is the 16th already.
    expect(personToday(new Date('2026-01-15T19:30:00Z'))).toBe('2026-01-15');
    const { settings } = (await send('PATCH', '/api/alerts', { quietHours: { end: '20:00', timezone: 'Europe/Berlin' } })).json().snapshot.pushStatus;
    expect(settings.quietHours).toEqual({ enabled: true, start: '00:00', end: '20:00', timezone: 'Europe/Berlin' });
  });

  it('keeps every other choice of setup', async () => {
    await start();
    const plan = { providerInstanceId: 'slot', model: 'small-model', effort: 'low' };
    await send('POST', '/api/onboarding/complete', {
      preferences: {
        maintenanceModel: plan, maintenanceConsent: { plan, profile: 'local' }, alerts: { routineAgentTurnsMuted: true },
        // Setup names the zone of its browser.
        quietHours: { timezone: 'Europe/Berlin' },
      },
    });
    const before = (await send('GET', '/api/onboarding/state')).json().state.committedPreferences;
    await send('PATCH', '/api/alerts', { quietHours: { enabled: false } });
    const after = (await send('GET', '/api/onboarding/state')).json().state.committedPreferences;
    expect(after).toEqual({ ...before, quietHours: { ...before.quietHours, enabled: false } });
  });

  it('alerts only for what comes next when a kind is turned on again', async () => {
    await start();
    await signUp(LAPTOP);
    const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
    const quiet = { quietHours: { enabled: false } };
    await send('PATCH', '/api/alerts', { ...quiet, alerts: { urgentFailures: false } });
    add('failed-while-off', 'failed_run');
    add('question', 'decision');
    await send('PATCH', '/api/alerts', { alerts: { urgentFailures: true } });
    add('failed-later', 'failed_run');
    expect(await alertedAfterSync(sent, 2)).toEqual(['failed-later', 'question']);
  });

  it.each([
    ['in Settings', (on: boolean) => send('PATCH', '/api/alerts', { alerts: { humanBlockingAsks: on } })],
    ['in setup', async (on: boolean) => send('POST', '/api/onboarding/complete', {
      expectedVersion: (await send('GET', '/api/onboarding/state')).json().state.version, preferences: { alerts: { humanBlockingAsks: on } },
    })],
  ])('still alerts for what waited for the end of the quiet hours when a kind is turned off and on %s', async (_where, turn) => {
    await start();
    const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
    const at = (iso: string) => vi.setSystemTime(new Date(iso));
    // Half past ten in the evening in Karachi.
    at('2026-01-15T17:30:00Z');
    await signUp(LAPTOP);
    add('waited', 'decision');
    at('2026-01-15T18:00:00Z');
    expect((await turn(false)).statusCode).toBe(200);
    at('2026-01-15T18:10:00Z');
    add('while-off', 'decision');
    at('2026-01-15T18:20:00Z');
    expect((await turn(true)).statusCode).toBe(200);
    at('2026-01-15T18:30:00Z');
    add('later', 'decision');
    // Its thread slept in T3, or its computer was away, so it shows up only now.
    add('while-off-too', 'decision', '2026-01-15T18:15:00.000Z');
    // Seven in the morning.
    at('2026-01-16T02:00:00Z');
    expect(await alertedAfterSync(sent, 2)).toEqual(['later', 'waited']);
  });

  it('leaves out all that waits when an earlier version turned the kind off', () => {
    const store = new Store(':memory:');
    const chosen = defaultOnboardingPreferences();
    chosen.alerts.urgentFailures = false;
    signUpIn(store, LAPTOP, '2026-01-15T12:00:00Z');
    const config = { quietHours: NEVER_QUIET, t3EnvironmentId: 'here' } as RuntimeConfig;
    const push = new OnboardingAwarePushService(store, config, null, ANYBODY, { committedPreferences: () => chosen });
    const failed = card({ kind: 'failed_run', askCreatedAt: '2026-01-15T13:00:00.000Z' });
    const next = { ...failed, askMessageId: 'ask-2', askCreatedAt: '2026-01-15T14:00:00.000Z' };
    chosen.alerts.urgentFailures = true;
    vi.setSystemTime(new Date('2026-01-15T13:30:00Z'));
    push.choicesChanged();
    expect([failed, next].map((one) => push.wouldNotify(one))).toEqual([false, true]);
    store.close();
  });

  it('refuses what it does not know', async () => {
    await start();
    const before = (await pushStatus()).settings;
    for (const patch of [
      { quietHours: { start: '7pm' } }, { quietHours: { end: '24:00' } }, { quietHours: { timezone: 'Not/AZone' } },
      { alerts: { everything: true } }, { alerts: { humanBlockingAsks: 'yes' } }, { sound: true },
    ]) {
      expect((await send('PATCH', '/api/alerts', patch)).statusCode, JSON.stringify(patch)).toBe(400);
    }
    expect((await pushStatus()).settings).toEqual(before);
  });
});

describe('alerts of one browser', () => {
  it('signs alerts with a contact Apple accepts', async () => {
    const details = vi.spyOn(webpush, 'setVapidDetails');
    await start();
    expect(details).toHaveBeenCalledWith(ALERT_CONTACT, expect.any(String), expect.any(String));
    const contact = new URL(ALERT_CONTACT);
    expect(['https:', 'mailto:']).toContain(contact.protocol);
    // Apple refuses a contact on a name that is no public domain.
    expect(contact.protocol === 'mailto:' ? contact.pathname.split('@')[1] : contact.hostname).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
  });

  it('turns off in one browser and stays on in the other', async () => {
    await start();
    await signUp(LAPTOP);
    await signUp(PHONE);
    const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
    expect((await send('POST', '/api/push/status', { endpoint: LAPTOP })).json()).toEqual({ known: true, refusal: null });

    expect((await send('POST', '/api/push/unsubscribe', { endpoint: LAPTOP })).json()).toEqual({ ok: true });
    expect((await pushStatus()).subscriptionCount).toBe(1);
    expect((await send('POST', '/api/push/status', { endpoint: LAPTOP })).json()).toEqual({ known: false, refusal: null });
    await send('POST', '/api/push/test', {});
    expect(sent.mock.calls.map(([sub]) => sub.endpoint)).toEqual([PHONE]);
  });

  it('tests the browser that asks and says who refused the alert and why', async () => {
    await start();
    await signUp(LAPTOP);
    await signUp(PHONE);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sent = vi.spyOn(webpush, 'sendNotification').mockImplementation(async ({ endpoint }) => {
      if (endpoint === PHONE) throw APPLE_SAYS_NO;
      return took;
    });
    expect((await send('POST', '/api/push/test', { endpoint: LAPTOP })).json()).toEqual({ sent: 1, failed: 0, refusal: null });
    expect(sent).toHaveBeenCalledTimes(1);

    const refusal = { service: 'Apple', answer: '403 BadJwtToken', at: expect.any(String) };
    expect((await send('POST', '/api/push/test', { endpoint: PHONE })).json()).toEqual({ sent: 0, failed: 1, refusal });
    // Every window shows it, and the browser it concerns can tell that it is the one.
    expect((await pushStatus()).refusal).toEqual(refusal);
    expect((await send('POST', '/api/push/status', { endpoint: PHONE })).json()).toEqual({ known: true, refusal });
    expect((await send('POST', '/api/push/status', { endpoint: LAPTOP })).json()).toEqual({ known: true, refusal: null });
    expect(JSON.stringify(await pushStatus())).not.toContain('push.apple.com');

    // One that gets through clears it.
    sent.mockResolvedValue(took);
    await send('POST', '/api/push/test', { endpoint: PHONE });
    expect((await pushStatus()).refusal).toBeNull();
  });

  it('alerts a browser for what comes after it signed up, not for what already waits', async () => {
    const store = new Store(':memory:');
    signUpIn(store, LAPTOP, '2026-01-15T12:00:00Z');
    const config = { quietHours: NEVER_QUIET, t3EnvironmentId: 'here' } as RuntimeConfig;
    const push = new OnboardingAwarePushService(store, config, null, ANYBODY, { committedPreferences: () => null });
    const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
    signUpIn(store, PHONE, '2026-01-16T12:00:00Z');

    const asked = (at: string) => card({ id: at, fingerprint: at, askMessageId: at, askCreatedAt: `${at}:00.000Z` });
    expect(push.wouldNotify(asked('2026-01-15T11:59'))).toBe(false);
    for (const at of ['2026-01-15T11:59', '2026-01-15T12:01', '2026-01-16T12:01']) await push.notifyForCard(asked(at));
    expect(sent.mock.calls.map(([sub, body]) => [JSON.parse(String(body)).cardId, sub.endpoint])).toEqual([
      ['2026-01-15T12:01', LAPTOP],
      ['2026-01-16T12:01', LAPTOP], ['2026-01-16T12:01', PHONE],
    ]);
    store.close();
  });

  it.each([
    ['forty seconds ago', -40_000],
    ['before the clock was set back an hour', 3_600_000],
  ])('forgets a browser that signed up %s and is gone', async (_when, ms) => {
    await start();
    vi.setSystemTime(Date.now() + ms);
    await signUp(LAPTOP);
    vi.useRealTimers();
    const sent = vi.spyOn(webpush, 'sendNotification').mockRejectedValue(GONE);
    expect((await send('POST', '/api/push/test', { endpoint: LAPTOP })).json()).toEqual({ sent: 0, failed: 1, refusal: null });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(await pushStatus()).toMatchObject({ subscriptionCount: 0, refusal: null });
  });

  describe('that signed up moments ago', () => {
    let store: Store;
    let push: PushService;
    beforeEach(() => {
      vi.useFakeTimers();
      store = new Store(':memory:');
      push = new PushService(store, { quietHours: NEVER_QUIET, t3EnvironmentId: 'here' } as RuntimeConfig, null, ANYBODY);
      signUpIn(store, LAPTOP);
    });
    afterEach(() => store.close());

    it('gets its test as soon as the push service knows it', async () => {
      // As Google answered a new Chrome: twice "unsubscribed or expired", and two seconds later it took the test.
      const sent = vi.spyOn(webpush, 'sendNotification').mockRejectedValueOnce(GONE).mockRejectedValueOnce(GONE).mockResolvedValue(took);
      const test = push.sendTest(LAPTOP);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await test).toEqual({ sent: 1, failed: 0, refusal: null });
      expect(sent).toHaveBeenCalledTimes(3);
      expect(push.browserStatus(LAPTOP)).toEqual({ known: true, refusal: null });
    });

    it('gets a card and a test at once, also while it saves power', async () => {
      const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
      await push.notifyForCard(card({ askCreatedAt: new Date().toISOString() }));
      await push.sendTest();
      expect(sent.mock.calls.map(([, , options]) => options?.urgency)).toEqual(['high', 'high']);
    });

    it('is forgotten when the push service still says after half a minute that it is gone', async () => {
      const sent = vi.spyOn(webpush, 'sendNotification').mockRejectedValue(GONE);
      const test = push.sendTest(LAPTOP);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(push.browserStatus(LAPTOP).known).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await test).toEqual({ sent: 0, failed: 1, refusal: null });
      expect(push.browserStatus(LAPTOP).known).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sent).toHaveBeenCalledTimes(31);
    });

    it('stays when a card comes too early for it, and the card alerts it with a later sync', async () => {
      const sent = vi.spyOn(webpush, 'sendNotification').mockRejectedValueOnce(GONE).mockResolvedValue(took);
      const ask = card({ askCreatedAt: new Date().toISOString() });
      expect(await push.notifyForCard(ask)).toBe(false);
      expect([push.browserStatus(LAPTOP).known, push.wouldNotify(ask)]).toEqual([true, true]);
      expect(await push.notifyForCard(ask)).toBe(true);
      expect(sent).toHaveBeenCalledTimes(2);
    });
  });

  it('takes Chromium, and says in plain words that it does not know another service', async () => {
    await start();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await signUp(CHROMIUM)).statusCode).toBe(200);
    const refused = await signUp('https://push.example.org/secret-of-this-browser');
    expect([refused.statusCode, refused.json()]).toEqual([400, { error: `${BRAND.name} does not know the service that brings alerts to this browser.` }]);
    // The name helps whoever looks into it. The rest of the address is enough to alert that browser.
    expect(warned.mock.calls.flat().join()).toMatch(/push\.example\.org(?!.*secret)/);
    expect((await pushStatus()).subscriptionCount).toBe(1);
  });

  it('keeps a refused alert for a later try, and opens the card at the address of the browser', async () => {
    const store = new Store(':memory:');
    const config = { quietHours: NEVER_QUIET, t3EnvironmentId: 'here', tailscaleUrl: 'https://box.example.ts.net' } as RuntimeConfig;
    const push = new OnboardingAwarePushService(store, config, null, ANYBODY, { committedPreferences: () => null });
    signUpIn(store, PHONE);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sent = vi.spyOn(webpush, 'sendNotification').mockRejectedValue(APPLE_SAYS_NO);
    const ask = card({ askCreatedAt: new Date().toISOString() });
    expect(await push.notifyForCard(ask)).toBe(false);
    expect(await push.notifyForCard(ask)).toBe(false);
    expect(push.lastRefusal()).toMatchObject({ service: 'Apple', answer: '403 BadJwtToken' });
    // The log names a reason once, not once for every card.
    expect(warned.mock.calls.flat().filter((line) => String(line).includes('Apple'))).toHaveLength(1);
    sent.mockResolvedValue(took);
    expect(await push.notifyForCard(ask)).toBe(true);
    expect(push.lastRefusal()).toBeNull();
    expect(JSON.parse(String(sent.mock.lastCall![1])).url).toBe('/?card=card-1');
    store.close();
  });

  it('names the service and a short reason, and never the address of the browser', () => {
    const at = new Date('2026-01-15T12:00:00Z');
    const answer = (statusCode: number | undefined, body: unknown, endpoint = LAPTOP) => alertRefusal(endpoint, { statusCode, body }, at);
    expect(answer(403, 'permission denied: sender is not authorized')).toEqual({
      service: 'Google', answer: '403 permission denied: sender is not authorized', at: at.toISOString(),
    });
    expect(answer(500, '<html><body>Oops</body></html>').answer).toBe('500');
    expect(answer(400, `no such sign-up ${LAPTOP}`).answer).toBe('400');
    expect(answer(401, '{"message":"Unauthorized"}', 'https://updates.push.services.mozilla.com/wpush/v2/x')).toMatchObject({ service: 'Mozilla', answer: '401 Unauthorized' });
    expect(alertRefusal('https://push.example.org/x', new Error('socket hang up'), at)).toEqual({ service: 'push.example.org', answer: null, at: at.toISOString() });
  });
});
