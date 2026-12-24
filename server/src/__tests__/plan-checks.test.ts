import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertInfo } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import { createApp } from '../index.js';
import { pushKey } from '../services/push.js';
import { PlanChecks, type MachinePlans } from '../t3-host/plan-checks.js';
import { EnvironmentStore } from '../t3-host/store.js';
import type { Provider } from '../t3-host/types.js';
import type { DashboardSnapshot, InboxCard, RuntimeConfig, SubscriptionStatus } from '../types.js';
import { catalog, standInT3, type StandIn } from './stand-in-t3.js';
import { SETTINGS } from './t3-contract.js';

const MINUTE = 60_000;
const START = Date.parse('2026-01-05T09:00:00.000Z');
const minute = (n: number) => new Date(START + n * MINUTE).toISOString();

type Auth = 'authenticated' | 'unauthenticated' | 'unknown';
const plan = (instanceId: string, auth: Auth, more: Partial<Provider> = {}): Provider =>
  ({ instanceId, driver: instanceId, enabled: true, installed: true, status: 'ready', auth: { status: auth }, models: [], ...more });
const machine = (environmentId: string, providers: Provider[], more: Partial<MachinePlans> = {}): MachinePlans =>
  ({ environmentId, name: environmentId[0].toUpperCase() + environmentId.slice(1), enabled: true, providers, toldAt: START, ...more });

describe('Which plans are signed out, by what T3 says', () => {
  let kept: Map<string, string>;
  const checks = () => new PlanChecks({
    getMeta: (key) => kept.get(key) ?? null, setMeta: (key, value) => void kept.set(key, value),
  }, { t3EnvironmentId: 'studio' });
  /** The alerts after so many minutes, by the name and the ID each one has. */
  const at = (n: number, machines: MachinePlans[], readings: SubscriptionStatus[] = []) =>
    Object.fromEntries(checks().read(machines, readings, START + n * MINUTE).signedOut.map((check) => [check.id, check.name]));

  beforeEach(() => { kept = new Map(); });

  it('are those that were signed in before, once they have been out for a minute', () => {
    const signedIn = machine('studio', [plan('codex', 'authenticated'), plan('grok', 'unauthenticated')]);
    const signedOut = machine('studio', [plan('codex', 'unauthenticated'), plan('grok', 'unauthenticated')]);
    expect(at(0, [signedIn])).toEqual({});
    expect(at(10, [signedOut])).toEqual({});
    expect(at(10.9, [signedOut])).toEqual({});
    // Nobody ever used the other one, so nobody has to sign in to it.
    expect(at(11, [signedOut])).toEqual({ 'sub-auth:@studio/codex': 'Codex' });
    const [check] = checks().read([{ ...signedOut, toldAt: START + 12 * MINUTE }], [], START + 30 * MINUTE).signedOut;
    expect(check).toMatchObject({ state: 'broken', lastSuccessAt: minute(10), lastCheckedAt: minute(12) });
    // Back for a moment is back, and the minute starts anew.
    expect(at(40, [signedIn])).toEqual({});
    expect(at(41, [signedOut])).toEqual({});
  });

  it('stay as they were while T3 does not know, does not answer or has not looked yet', () => {
    at(0, [machine('studio', [plan('codex', 'authenticated'), plan('claudeAgent', 'authenticated')])]);
    const now = [plan('codex', 'unauthenticated'), plan('claudeAgent', 'authenticated')];
    at(1, [machine('studio', now)]);
    const out = { 'sub-auth:@studio/codex': 'Codex' };
    // A T3 that starts calls every program missing, with a warning, until it has looked.
    const starting = now.map((one) => ({ ...one, installed: false, status: 'warning', auth: { status: 'unknown' } }));
    for (const providers of [starting, [], now]) expect(at(5, [machine('studio', providers)])).toEqual(out);
    expect(at(6, [machine('studio', [plan('codex', 'unknown'), plan('claudeAgent', 'unknown', { auth: undefined })])])).toEqual(out);
  });

  it('are none that are turned off, that have no program any more or that T3 no longer has', () => {
    const start = (n: number) => {
      at(n, [machine('studio', [plan('codex', 'authenticated')])]);
      at(n + 1, [machine('studio', [plan('codex', 'unauthenticated')])]);
      expect(at(n + 3, [machine('studio', [plan('codex', 'unauthenticated')])])).toEqual({ 'sub-auth:@studio/codex': 'Codex' });
    };
    const gone: [string, Provider[]][] = [
      ['off', [plan('codex', 'unauthenticated', { enabled: false })]],
      ['off by its status', [plan('codex', 'unauthenticated', { status: 'disabled' })]],
      ['without a program', [plan('codex', 'unauthenticated', { installed: false, status: 'error' })]],
      ['not there', [plan('grok', 'authenticated')]],
    ];
    gone.forEach(([what, providers], i) => {
      start(i * 100);
      const { signedOut, settled } = checks().read([machine('studio', providers)], [], START + (i * 100 + 4) * MINUTE);
      expect([what, signedOut]).toEqual([what, []]);
      expect([what, settled.has('codex')]).toEqual([what, what !== 'not there']);
      // Turned on again it is a plan nobody has signed in to since.
      expect([what, at(i * 100 + 6, [machine('studio', [plan('codex', 'unauthenticated')])])]).toEqual([what, {}]);
    });
  });

  it('are named so that a person finds them: by machine, and by ID where two have one name', () => {
    const plans = (auth: Auth) => [plan('codex', auth), plan('codex_work', auth, { driver: 'codex' }),
      plan('claudeAgent', auth, { displayName: 'Claude Max' }), plan('my-own', auth)];
    const both = (auth: Auth) => [machine('studio', plans(auth)), machine('laptop', [plan('codex', auth)])];
    at(0, both('authenticated'));
    at(1, both('unauthenticated'));
    expect(at(3, both('unauthenticated'))).toEqual({
      'sub-auth:@studio/codex': 'Codex (codex) on Studio', 'sub-auth:@studio/codex_work': 'Codex (codex_work) on Studio',
      'sub-auth:@studio/claudeAgent': 'Claude Max on Studio', 'sub-auth:@studio/my-own': 'my-own on Studio',
      'sub-auth:@laptop/codex': 'Codex on Laptop',
    });
    // Only this computer needs no name. A machine that is turned off is left out, and is known again later.
    const [studio, laptop] = both('unauthenticated');
    expect(Object.values(at(4, [studio, { ...laptop, enabled: false }]))).toContain('Claude Max');
    expect(at(5, [laptop])).toEqual({ 'sub-auth:@laptop/codex': 'Codex on Laptop' });
  });

  it('are left to the readings of this computer while these say something', () => {
    const reading = (state: SubscriptionStatus['state'], readAt: string): SubscriptionStatus[] => [{
      id: 'work', name: 'work', provider: 'codex', providerId: 'codex', state, canServe: state === 'can_serve', fiveHourPct: 5, sevenDayPct: 5,
      fiveHourResetsAt: null, sevenDayResetsAt: null, updatedAt: readAt,
    } as unknown as SubscriptionStatus];
    const both = (auth: Auth) => ['studio', 'laptop'].map((id) => machine(id, [plan('codex', auth)]));
    at(0, both('authenticated'));
    at(1, both('unauthenticated'));
    const there = { 'sub-auth:@laptop/codex': 'Codex on Laptop' };
    const everywhere = { 'sub-auth:@studio/codex': 'Codex on Studio', ...there };
    // They raise the alert themselves, or have just seen the plan at work.
    expect(at(90, both('unauthenticated'), reading('signed_out', minute(0)))).toEqual(there);
    expect(at(90, both('unauthenticated'), reading('can_serve', minute(80)))).toEqual(there);
    expect(at(90, both('unauthenticated'), reading('can_serve', minute(20)))).toEqual(everywhere);
    expect(at(90, both('unauthenticated'), reading('unknown', minute(89)))).toEqual(everywhere);
  });

  it('go by T3 again where it calls a plan signed in and nothing has read it for an hour', () => {
    const settled = (auth: Auth, readAt: number, id = 'studio') => {
      const readings = [{ providerId: 'codex', state: 'signed_out', updatedAt: minute(readAt) } as SubscriptionStatus];
      return [...checks().read([machine(id, [plan('codex', auth)])], readings, START + 90 * MINUTE).settled];
    };
    expect(settled('authenticated', 20)).toEqual(['codex']);
    // The readings know more than T3, which sees only that there is a sign-in.
    expect(settled('authenticated', 80)).toEqual([]);
    expect(settled('unauthenticated', 20)).toEqual([]);
    expect(settled('unknown', 20)).toEqual([]);
    expect(settled('authenticated', 20, 'laptop')).toEqual([]);
  });
});

/* ---------- Over the link ---------- */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
});

const CODEX = { ...catalog, instanceId: 'codex', driver: 'codex' };
const CLAUDE = { ...catalog, instanceId: 'claudeAgent', driver: 'claudeAgent' };
const SIGNED_OUT = { status: 'error', auth: { status: 'unauthenticated' } };

/** Dusk on the computer `studio`, connected to a T3 whose plans it knows, with a clock that a test sets forward. */
async function dusk(t3: StandIn, config: Partial<RuntimeConfig> = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'plan-checks-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  const dbPath = path.join(dir, 'inbox.sqlite');
  const db = new DatabaseSync(dbPath);
  new EnvironmentStore(db, dbPath).pair({
    id: t3.id, name: t3.state.label, kind: 'desktop', preferredRoute: null, activeRoute: null, enabled: true, localFallback: false,
    linkOut: 'app', addedAt: new Date().toISOString(), t3Version: null, switchedAt: 0, routes: [{ kind: 'local', origin: t3.origin,
      latencyMs: null, mode: 'rpc', health: 'unknown', successes: 0, checkedAt: null, lastSuccessAt: null }],
  }, 'local', t3.auth);
  db.close();
  const none = path.join(dir, 'none');
  const { app, store, sync } = await createApp({ dbPath, disableTimer: true, onboardingAutoStart: false, configOverride: {
    t3EnvironmentId: 'studio', t3DataDir: none, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
    vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none, ...config,
  } });
  cleanup.push(() => app.close());
  /** The alerts a phone gets. The real service sends one for each key. */
  const sent = new Map<string, string>();
  vi.spyOn((sync as unknown as { push: { notifyForCard(card: InboxCard): Promise<boolean> } }).push, 'notifyForCard')
    .mockImplementation(async (card) => { if (card.source === 'health') sent.set(pushKey(card), card.title); return true; });
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url: '/api' + url, payload });
    return { status: res.statusCode, body: res.json() };
  };
  /** The alerts a page shows. */
  const alerts = async () => ((await call('GET', '/snapshot')).body as DashboardSnapshot).cards.filter((card) => card.source === 'health');
  const open = async () => (await alerts()).filter((card) => card.status === 'open').map((card) => card.title);
  /** What the 30-second timer does. */
  const tick = () => sync.syncNow(true, { cached: true });
  type Told = { environmentId: string; instanceId: string; enabled: boolean; auth: object };
  const plans = async () => ((await call('GET', '/environments/feed')).body.providers as Told[]).filter((one) => one.environmentId === t3.id);
  await vi.waitFor(async () => expect(await plans()).toHaveLength(t3.state.plans.length));
  await tick();
  return {
    app, store, call, alerts, open, tick, pushed: () => [...sent.values()],
    /** Goes so many minutes on, with a pass at the end. */
    async later(minutes: number) { vi.setSystemTime(Date.now() + minutes * MINUTE); await tick(); },
    /** T3 tells of its plans, and they have arrived. */
    async tells(...providers: object[]) {
      t3.state.plans = providers as typeof t3.state.plans;
      t3.update(SETTINGS, { type: 'providerStatuses', payload: { providers } });
      const says = (one: Told) => [one.instanceId, one.enabled, one.auth];
      await vi.waitFor(async () => expect((await plans()).map(says)).toEqual((providers as Told[]).map(says)));
    },
  };
}
async function t3(id: string, label: string, ...plans: object[]) {
  const host = await standInT3(id, cleanup);
  Object.assign(host.state, { label, plans });
  return host;
}
const card = (title: string, cards: InboxCard[]) => cards.find((one) => one.title === title)!;
const checkAgain = (d: Awaited<ReturnType<typeof dusk>>, { id }: InboxCard) => d.call('POST', `/cards/${encodeURIComponent(id)}/check`);

describe('A plan that is signed out in T3, on a computer without other readings', () => {
  it('is one alert that says what to do, and closes when the person has signed in again', async () => {
    const d = await dusk(await t3('studio', 'Studio', CODEX, CLAUDE));
    expect(await d.open()).toEqual([]);
    await d.tells({ ...CODEX, ...SIGNED_OUT }, CLAUDE);
    await d.tick();
    expect(await d.open()).toEqual([]);
    const since = new Date().toISOString();
    for (let round = 0; round < 3; round++) await d.later(2);
    expect(await d.open()).toEqual(['Sign in to Codex again']);
    const alert = card('Sign in to Codex again', await d.alerts());
    expect(alert).toMatchObject({ kind: 'auth_grant', sender: 'Codex', metadata: { alert: { since, fix: null } } });
    expect(alert.body).toContain('In T3, open Settings, then Providers. If you no longer use this plan, turn it off there, and this card closes.');
    expect(d.pushed()).toEqual(['Sign in to Codex again']);

    await d.tells(CODEX, CLAUDE);
    await d.tick();
    expect(d.store.getCardById(alert.id)).toMatchObject({ status: 'done', resolutionNote: 'recovered_automatically' });
    // The next time is news again.
    await d.tells({ ...CODEX, ...SIGNED_OUT }, CLAUDE);
    await d.tick();
    await d.later(2);
    expect(d.pushed()).toEqual(['Sign in to Codex again', 'Sign in to Codex again']);
  });

  it('is looked at again on request: T3 asks the plan itself, and says when it is not connected', async () => {
    const laptop = await t3('laptop', 'Laptop', CODEX, CLAUDE);
    const d = await dusk(laptop);
    await d.tells({ ...CODEX, ...SIGNED_OUT }, CLAUDE);
    await d.tick();
    await d.later(2);
    const alert = card('Sign in to Codex on Laptop again', await d.alerts());
    const asked = () => laptop.state.calls.filter((tag) => tag === 'server.refreshProviders').length;
    vi.setSystemTime(Date.now() + MINUTE);
    expect(await checkAgain(d, alert)).toMatchObject({ status: 200, body: { state: 'same', checkedAt: new Date().toISOString() } });
    expect(asked()).toBe(1);
    // The person signed in, and T3 has not looked since.
    laptop.state.program = { status: 'ready', auth: { status: 'authenticated' } };
    expect(await checkAgain(d, alert)).toMatchObject({ status: 200, body: { state: 'works' } });
    expect(asked()).toBe(2);
    expect(d.store.getCardById(alert.id)!.status).toBe('done');

    laptop.state.program = {};
    await d.tells({ ...CODEX, ...SIGNED_OUT }, CLAUDE);
    await d.tick();
    await d.later(2);
    expect(await d.open()).toEqual(['Sign in to Codex on Laptop again']);
    await laptop.close();
    await vi.waitFor(async () => expect((await d.call('GET', '/environments')).body.environments[0].status).not.toBe('online'));
    expect(await checkAgain(d, alert)).toEqual({ status: 503, body: { error: `Laptop is not connected, so ${BRAND.name} cannot check now.` } });
    // The card stays while nobody knows better.
    await d.later(30);
    expect(await d.open()).toEqual(['Sign in to Codex on Laptop again']);
  });

  it('leads to its page in T3 only while the threads of that machine open on the web', async () => {
    const d = await dusk(await t3('laptop', 'Laptop', CODEX));
    await d.tells({ ...CODEX, ...SIGNED_OUT });
    await d.tick();
    await d.later(2);
    const fix = async () => ((await d.alerts())[0].metadata.alert as AlertInfo).fix;
    expect(await fix()).toBeNull();
    const link = (linkOut: 'web' | 'app') => d.call('PATCH', '/environments/laptop', { linkOut });
    expect((await link('web')).status).toBe(200);
    expect(await fix()).toEqual({ text: 'Open Providers in T3', to: 't3-plans', machine: 'laptop' });
    await link('app');
    expect(await fix()).toBeNull();
  });

  it('is over when the plan is turned off, and when its machine is turned off or taken out of Connections', async () => {
    const laptop = await t3('laptop', 'Laptop', CODEX, CLAUDE);
    const d = await dusk(laptop);
    const signOut = async () => {
      await d.tells({ ...CODEX, ...SIGNED_OUT }, CLAUDE);
      await d.tick();
      await d.later(2);
      expect(await d.open()).toEqual(['Sign in to Codex on Laptop again']);
    };
    await signOut();
    await d.tells({ ...CODEX, ...SIGNED_OUT, enabled: false, status: 'disabled' }, CLAUDE);
    await d.tick();
    expect(await d.open()).toEqual([]);

    await d.tells(CODEX, CLAUDE);
    await d.tick();
    await signOut();
    const turn = (enabled: boolean) => d.call('PATCH', '/environments/laptop', { enabled });
    expect((await turn(false)).status).toBe(200);
    await d.tick();
    expect(await d.open()).toEqual([]);
    // On again, it is still signed out there.
    await turn(true);
    await d.tick();
    expect(await d.open()).toEqual(['Sign in to Codex on Laptop again']);
    expect((await d.call('DELETE', '/environments/laptop')).status).toBe(200);
    await d.tick();
    expect(await d.open()).toEqual([]);
    expect(d.store.listHealthChecks().filter((check) => check.id.startsWith('sub-auth:'))).toEqual([]);
  });
});

describe('Beside the readings of this computer', () => {
  let kit: string;
  beforeEach(() => {
    kit = mkdtempSync(path.join(os.tmpdir(), 'plan-readings-'));
    cleanup.push(() => rmSync(kit, { recursive: true, force: true }));
  });
  const read = (state: 'ok' | 'signed_out') => {
    mkdirSync(path.join(kit, 'usage'), { recursive: true });
    writeFileSync(path.join(kit, 'usage', 'readings.jsonl'), JSON.stringify({ at: new Date().toISOString(), accounts: [{
      name: 'work', provider: 'codex', provider_id: 'codex', state, can_serve: state === 'ok', five_hour: 10, seven_day: 20,
      five_hour_resets: null, seven_day_resets: null,
    }] }) + '\n');
  };

  it('closes the alert of a plan that T3 calls signed in, once nothing reads it any more', async () => {
    read('signed_out');
    const d = await dusk(await t3('studio', 'Studio', CODEX), { wattsonDir: kit });
    expect(await d.open()).toEqual(['Sign in to Work again']);
    await d.later(50);
    expect(await d.open()).toEqual(['Sign in to Work again']);
    for (let round = 0; round < 2; round++) await d.later(10);
    expect(await d.open()).toEqual([]);
    await d.later(10);
    expect([await d.open(), d.pushed()]).toEqual([[], ['Sign in to Work again']]);
  });

  it('has one alert for a plan both know, which is over once the plan is turned off in T3', async () => {
    read('ok');
    const d = await dusk(await t3('studio', 'Studio', CODEX), { wattsonDir: kit });
    await d.tells({ ...CODEX, ...SIGNED_OUT });
    read('signed_out');
    await d.tick();
    await d.later(5);
    expect(await d.open()).toEqual(['Sign in to Work again']);
    expect(d.pushed()).toEqual(['Sign in to Work again']);
    await d.tells({ ...CODEX, ...SIGNED_OUT, enabled: false, status: 'disabled' });
    read('signed_out');
    await d.tick();
    expect(await d.open()).toEqual([]);
    // It is no plan here any more, for Health and Settings neither.
    expect(d.store.listSubscriptions()).toEqual([]);
    expect(d.store.listHealthChecks().some((check) => check.id.startsWith('sub-auth:'))).toBe(false);
    for (let round = 0; round < 2; round++) await d.later(5);
    expect(await d.open()).toEqual([]);
  });
});
