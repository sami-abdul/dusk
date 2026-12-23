import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultOnboardingPreferences, type AlertSettings } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { alertSettingsInForce, OnboardingAwarePushService } from '../onboarding/apply.js';
import { quietHoursFromPkt, quietHoursToPkt } from '../onboarding/quiet-hours.js';
import { setPersonTimeZone } from '../person-time.js';
import { ALERT_CONTACT, alertRefusal, isTier1PushWorthy } from '../services/push.js';
import type { InboxCard, RuntimeConfig } from '../types.js';

type Server = Awaited<ReturnType<typeof createApp>>;

const LAPTOP = 'https://fcm.googleapis.com/fcm/send/laptop';
const PHONE = 'https://web.push.apple.com/phone';
/** What Apple answers when it does not like who signed the alert. */
const APPLE_SAYS_NO = Object.assign(new Error('Received unexpected response code'), {
  statusCode: 403, body: '{"reason":"BadJwtToken"}',
});
const card = (over: Partial<InboxCard> = {}): InboxCard => ({
  id: 'card-1', fingerprint: 'card-1', kind: 'decision', status: 'open', priority: 'normal', title: 'Pick a date',
  summary: 'Pick a date', threadId: 'thread-1', askMessageId: 'ask-1', askCreatedAt: '2026-01-15T12:00:00.000Z',
  metadata: {}, ...over,
}) as InboxCard;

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
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function start(dbPath = ':memory:'): Promise<Server> {
  server = await createApp({
    disableTimer: true, dbPath, uploadsDir: path.join(dir, 'uploads'), onboardingAutoStart: false,
    configOverride: {
      t3DataDir: dir, t3HistoryBin: path.join(dir, 'missing-reader'), t3CliBin: path.join(dir, 'missing-cli'), vaultDir: dir,
      apiToken: null, workspaces: [], operatorNames: ['Operator'], excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [],
      quietHoursPkt: { start: 22, end: 7 },
    },
  });
  return server;
}
const send = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
  server!.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const pushStatus = async () => (await send('GET', '/api/snapshot')).json().pushStatus;
const signUp = (endpoint: string) => send('POST', '/api/push/subscribe', { endpoint, keys: { p256dh: 'key', auth: 'auth' } });
const took = { statusCode: 201, body: '', headers: {} };

describe('quiet hours on the clock where they were saved', () => {
  const zones = ['Asia/Karachi', 'Asia/Kolkata', 'Asia/Kathmandu', 'UTC', 'Europe/Berlin', 'America/New_York', 'Pacific/Auckland'];

  it('gives back the same times in every zone', () => {
    for (const zone of zones) {
      for (const at of [new Date('2026-01-15T12:00:00Z'), new Date('2026-07-15T12:00:00Z')]) {
        for (const [start, end] of [['22:00', '08:00'], ['22:30', '07:15'], ['00:00', '23:59'], ['13:07', '13:06']]) {
          const saved = { enabled: true, start, end, timezone: zone };
          expect(quietHoursFromPkt(quietHoursToPkt(saved, at), at, zone)).toEqual(saved);
        }
      }
    }
  });

  it('reads the hours of a settings file, also a whole day and none', () => {
    const at = new Date('2026-01-15T12:00:00Z');
    expect(quietHoursFromPkt({ start: 22, end: 8 }, at, 'Asia/Karachi')).toEqual({ enabled: true, start: '22:00', end: '08:00', timezone: 'Asia/Karachi' });
    expect(quietHoursFromPkt({ start: 0, end: 24 }, at, 'Asia/Karachi')).toEqual({ enabled: true, start: '00:00', end: '23:59', timezone: 'Asia/Karachi' });
    expect(quietHoursFromPkt({ start: 0, end: 0 }, at, 'Asia/Karachi')).toEqual({ enabled: false, start: '22:00', end: '08:00', timezone: 'Asia/Karachi' });
  });

  it('keeps them on that clock after it changes for summer time', () => {
    const store = new Store(':memory:');
    const config = { quietHoursPkt: { start: 22, end: 7 }, t3EnvironmentId: 'here' } as RuntimeConfig;
    const committed = { ...defaultOnboardingPreferences(), quietHours: { enabled: true, start: '22:30', end: '07:15', timezone: 'America/New_York' } };
    const push = new OnboardingAwarePushService(store, config, null, { committedPreferences: () => committed });
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-01T12:00:00Z') });
    store.savePushSubscription({ endpoint: LAPTOP, p256dh: 'key', auth: 'auth' });
    const alertsAt = (iso: string) => push.wouldNotify(card({ askCreatedAt: iso }), new Date(iso));
    // Five hours behind UTC on 7 March 2026, four from the next morning on.
    expect([alertsAt('2026-03-07T03:29:00Z'), alertsAt('2026-03-07T03:30:00Z')]).toEqual([true, false]);
    expect([alertsAt('2026-03-07T12:14:00Z'), alertsAt('2026-03-07T12:15:00Z')]).toEqual([false, true]);
    expect([alertsAt('2026-03-08T11:14:00Z'), alertsAt('2026-03-08T11:15:00Z')]).toEqual([false, true]);
    expect([alertsAt('2026-03-09T02:29:00Z'), alertsAt('2026-03-09T02:30:00Z')]).toEqual([true, false]);
    store.close();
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
    const alertsAt = (time: string) =>
      isTier1PushWorthy(card({ askCreatedAt: `${time}Z` }), new Date(`${time}Z`), server!.config.quietHoursPkt).shouldSend;
    // Berlin is an hour ahead of UTC in January and two in July.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T12:00:00Z') });
    await send('PATCH', '/api/alerts', {});
    expect([alertsAt('2026-01-15T22:14:00'), alertsAt('2026-01-15T22:15:00'), alertsAt('2026-01-16T05:44:00'), alertsAt('2026-01-16T05:45:00')])
      .toEqual([true, false, false, true]);
    vi.useRealTimers();

    await server!.app.close();
    await start(dbPath);
    expect((await pushStatus()).settings).toEqual(settings);
    expect(server!.config.quietHoursPkt).toEqual(quietHoursToPkt(settings.quietHours, new Date()));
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
    // Setup opened again shows what is in force.
    expect(state.preferences).toMatchObject(settings);
  });

  it('keeps every other choice of setup', async () => {
    await start();
    const plan = { providerInstanceId: 'slot', model: 'small-model', effort: 'low' };
    await send('POST', '/api/onboarding/complete', {
      preferences: { maintenanceModel: plan, maintenanceConsent: { plan, profile: 'local' }, alerts: { routineAgentTurnsMuted: true } },
    });
    const before = (await send('GET', '/api/onboarding/state')).json().state.committedPreferences;
    await send('PATCH', '/api/alerts', { quietHours: { enabled: false } });
    const after = (await send('GET', '/api/onboarding/state')).json().state.committedPreferences;
    expect(after).toEqual({ ...before, quietHours: { ...before.quietHours, enabled: false, timezone: after.quietHours.timezone } });
    expect(server!.config.quietHoursPkt).toEqual({ start: 0, end: 0 });
  });

  it('alerts only for what comes next when a kind is turned on again', async () => {
    await start();
    await signUp(LAPTOP);
    const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
    const add = (id: string, kind: InboxCard['kind']) => server!.store.upsertCard({
      ...card({ id, kind, fingerprint: id, threadId: null, askMessageId: null, askCreatedAt: new Date().toISOString() }),
      workspace: 'work', basePriority: 'normal', score: 50, body: id, recommendedDefault: null, defaultDeadlinePkt: null,
      reversibleDefault: false, items: [], threadTitle: null, threadLink: null, sourceRef: null, sender: null, channel: null,
      buriedTurns: 0, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
    });
    const quiet = { quietHours: { enabled: false } };
    await send('PATCH', '/api/alerts', { ...quiet, alerts: { urgentFailures: false } });
    add('failed-while-off', 'failed_run');
    add('question', 'decision');
    await send('PATCH', '/api/alerts', { alerts: { urgentFailures: true } });
    add('failed-later', 'failed_run');
    await server!.sync.syncNow();
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(sent.mock.calls.map(([, body]) => JSON.parse(String(body)).cardId).sort()).toEqual(['failed-later', 'question']);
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

    const off = await send('POST', '/api/push/unsubscribe', { endpoint: LAPTOP });
    expect(off.json().snapshot.pushStatus.subscriptionCount).toBe(1);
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
    const config = { quietHoursPkt: { start: 0, end: 0 }, t3EnvironmentId: 'here' } as RuntimeConfig;
    const push = new OnboardingAwarePushService(store, config, null, { committedPreferences: () => null });
    const sent = vi.spyOn(webpush, 'sendNotification').mockResolvedValue(took);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T12:00:00Z') });
    store.savePushSubscription({ endpoint: LAPTOP, p256dh: 'key', auth: 'auth' });
    vi.setSystemTime(new Date('2026-01-16T12:00:00Z'));
    store.savePushSubscription({ endpoint: PHONE, p256dh: 'key', auth: 'auth' });

    const asked = (at: string, over: Partial<InboxCard> = {}) => card({ id: at, fingerprint: at, askMessageId: at, askCreatedAt: `${at}:00.000Z`, ...over });
    expect(push.wouldNotify(asked('2026-01-15T11:59'))).toBe(false);
    for (const at of ['2026-01-15T11:59', '2026-01-15T12:01', '2026-01-16T12:01']) await push.notifyForCard(asked(at));
    // A machine's sign-in card names the day the machine was added.
    await push.notifyForCard(asked('2025-12-01T09:00', { kind: 'auth_grant', metadata: { environment: { signIn: true } } }));
    expect(sent.mock.calls.map(([sub, body]) => [JSON.parse(String(body)).cardId, sub.endpoint])).toEqual([
      ['2026-01-15T12:01', LAPTOP],
      ['2026-01-16T12:01', LAPTOP], ['2026-01-16T12:01', PHONE],
      ['2025-12-01T09:00', LAPTOP], ['2025-12-01T09:00', PHONE],
    ]);
    store.close();
  });

  it('forgets a browser whose sign-up is gone', async () => {
    await start();
    await signUp(LAPTOP);
    vi.spyOn(webpush, 'sendNotification').mockRejectedValue(Object.assign(new Error('gone'), { statusCode: 410, body: 'expired' }));
    expect((await send('POST', '/api/push/test', { endpoint: LAPTOP })).json()).toEqual({ sent: 0, failed: 1, refusal: null });
    expect(await pushStatus()).toMatchObject({ subscriptionCount: 0, refusal: null });
  });

  it('keeps a refused alert for a later try, and opens the card at the address of the browser', async () => {
    const store = new Store(':memory:');
    const config = { quietHoursPkt: { start: 0, end: 0 }, t3EnvironmentId: 'here', tailscaleUrl: 'https://box.example.ts.net' } as RuntimeConfig;
    const push = new OnboardingAwarePushService(store, config, null, { committedPreferences: () => null });
    store.savePushSubscription({ endpoint: PHONE, p256dh: 'key', auth: 'auth' });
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
