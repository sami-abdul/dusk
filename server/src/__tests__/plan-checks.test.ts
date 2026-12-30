import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertInfo } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import { getActionableHealthSummary } from '@dusk/shared/sorting';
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
  ({ environmentId, name: environmentId[0].toUpperCase() + environmentId.slice(1), enabled: true, connected: true, providers, toldAt: START, ...more });
type Reading = Pick<SubscriptionStatus, 'providerId' | 'state' | 'updatedAt'>;
/** What the kit read of the plan `codex`, so many minutes after the start. */
const reading = (state: Reading['state'], readAt: number, name = 'work') =>
  ({ id: name, name, provider: 'codex', providerId: 'codex', state, canServe: state === 'can_serve', updatedAt: minute(readAt) }) as SubscriptionStatus;

describe('Which plans are signed out, by what T3 says', () => {
  let kept: Map<string, string>;
  const checks = () => new PlanChecks({
    getMeta: (key) => kept.get(key) ?? null, setMeta: (key, value) => void kept.set(key, value),
  }, { t3EnvironmentId: 'studio' });
  /** The alerts after so many minutes, by the name and the ID each one has. */
  const at = (n: number, machines: MachinePlans[], readings: SubscriptionStatus[] = []) =>
    Object.fromEntries(checks().read(machines, readings, START + n * MINUTE).signedOut.map((check) => [check.id, check.name]));

  /** What T3 on this computer says of the plan `codex`. */
  const says = (auth: Auth, more: Partial<Provider> = {}, link: Partial<MachinePlans> = {}) => [machine('studio', [plan('codex', auth, more)], link)];
  const CODEX_OUT = { 'sub-auth:@studio/codex': 'Codex' };
  /** Codex was signed in, and is signed out from this minute on. The alert is there two minutes later. */
  const signOut = (n: number) => {
    at(n - 1, says('authenticated'));
    at(n, says('unauthenticated'));
    expect(at(n + 2, says('unauthenticated'))).toEqual(CODEX_OUT);
  };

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
    for (const n of [1, 3]) at(n, [machine('studio', now)]);
    const out = { 'sub-auth:@studio/codex': 'Codex' };
    // A T3 that starts calls every program missing, with a warning, until it has looked.
    const starting = now.map((one) => ({ ...one, installed: false, status: 'warning', auth: { status: 'unknown' } }));
    for (const providers of [starting, [], now]) expect(at(5, [machine('studio', providers)])).toEqual(out);
    expect(at(6, [machine('studio', [plan('codex', 'unknown'), plan('claudeAgent', 'unknown', { auth: undefined })])])).toEqual(out);
  });

  it.each([['switched off', { enabled: false }], ['off by its status', { status: 'disabled' }]])('are none that are turned off: %s', (_how, off) => {
    signOut(1);
    const { signedOut, overrules } = checks().read(says('unauthenticated', off), [], START + 4 * MINUTE);
    expect(signedOut).toEqual([]);
    // Off there, no reading of this computer calls it signed out either.
    expect(overrules(reading('signed_out', 4))).toBe(true);
    // Turned on again, nobody has signed in to it since, and the readings count again, also while T3 cannot tell.
    for (const [n, auth] of [[6, 'unknown'], [9, 'unauthenticated'], [12, 'unauthenticated']] as const) {
      const report = checks().read(says(auth), [], START + n * MINUTE);
      expect([n, report.signedOut, report.overrules(reading('signed_out', n))]).toEqual([n, [], false]);
    }
    signOut(20);
    // What T3 said counts no more against the kit once this computer is turned off in Connections, where Dusk hears nothing new of it.
    const last = says('unauthenticated', off);
    const overruled = (n: number, machines: MachinePlans[]) => checks().read(machines, [], START + n * MINUTE).overrules(reading('signed_out', n));
    expect([overruled(30, last), overruled(40, last), overruled(50, [{ ...last[0], connected: false }])]).toEqual([true, true, true]);
    expect(overruled(60, [{ ...last[0], enabled: false, connected: false }])).toBe(false);
  });

  it.each([
    ['its program is missing', [plan('codex', 'unauthenticated', { installed: false, status: 'error' })]],
    ['T3 leaves it out', [plan('grok', 'authenticated')]],
  ])('stay when %s for a moment, as in an update, and are gone after a quarter of an hour', (_why, providers) => {
    signOut(1);
    const gone = [machine('studio', providers)];
    const old = reading('signed_out', 18);
    const read = (n: number) => { const { signedOut, overrules } = checks().read(gone, [], START + n * MINUTE); return [signedOut.length, overrules(old)]; };
    expect([read(4), read(18), read(19)]).toEqual([[1, false], [1, false], [0, true]]);
    // It is not forgotten. Back again, it is still signed out.
    expect(at(60, says('unauthenticated'))).toEqual(CODEX_OUT);
    // A computer that went to sleep meanwhile has not said it for so long.
    const asleep = [machine('studio', providers, { connected: false })];
    expect([at(61, gone), at(63, asleep), at(600, asleep), at(601, gone), at(616, gone)]).toEqual([...Array(4).fill(CODEX_OUT), {}]);
    expect(at(700, asleep)).toEqual({});
  });

  it('are none until T3 says it again after the minute, however long it was not there or did not know', () => {
    const notThere = says('unauthenticated', {}, { connected: false });
    at(0, says('authenticated'));
    at(1, says('unauthenticated'));
    // The person signs in anew, and T3 starts again meanwhile.
    expect([at(4, says('unknown')), at(5, notThere), at(6, says('authenticated'))]).toEqual([{}, {}, {}]);
    at(10, says('unauthenticated'));
    expect([at(14, says('unknown')), at(15, says('unauthenticated'))]).toEqual([{}, CODEX_OUT]);
    // One that was raised stays while nobody knows better.
    expect(at(16, notThere)).toEqual(CODEX_OUT);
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
    const both = (auth: Auth) => ['studio', 'laptop'].map((id) => machine(id, [plan('codex', auth)]));
    at(0, both('authenticated'));
    at(1, both('unauthenticated'));
    const there = { 'sub-auth:@laptop/codex': 'Codex on Laptop' };
    const everywhere = { 'sub-auth:@studio/codex': 'Codex on Studio', ...there };
    // They raise the alert themselves, or have just seen the plan at work.
    expect(at(90, both('unauthenticated'), [reading('signed_out', 0)])).toEqual(there);
    expect(at(90, both('unauthenticated'), [reading('can_serve', 80)])).toEqual(there);
    expect(at(90, both('unauthenticated'), [reading('can_serve', 20)])).toEqual(everywhere);
    expect(at(90, both('unauthenticated'), [reading('unknown', 89)])).toEqual(everywhere);
  });

  it('go by T3 again where it calls a plan signed in and nothing has read it for an hour', () => {
    const overruled = (auth: Auth, readAt: number, id = 'studio') => {
      kept.clear();
      const one = reading('signed_out', readAt);
      return checks().read([machine(id, [plan('codex', auth)])], [one], START + 90 * MINUTE).overrules(one);
    };
    expect(overruled('authenticated', 20)).toBe(true);
    // The readings know more than T3, which sees only that there is a sign-in.
    expect(overruled('authenticated', 80)).toBe(false);
    expect(overruled('unauthenticated', 20)).toBe(false);
    expect(overruled('unknown', 20)).toBe(false);
    expect(overruled('authenticated', 20, 'laptop')).toBe(false);
  });

  it('leave a reading behind that T3 overruled, for good, and no newer one', () => {
    const [old, newer] = [reading('signed_out', 0), reading('signed_out', 85, 'renamed')];
    const read = (n: number, machines: MachinePlans[], readings = [old]) => checks().read(machines, readings, START + n * MINUTE);
    expect(read(30, says('authenticated')).overrules(old)).toBe(false);
    // An account that got another name in the kit has a reading under both.
    const { overrules } = read(90, says('authenticated'), [old, newer]);
    expect([overrules(old), overrules(newer)]).toEqual([true, false]);
    // Also right after a restart, before T3 has sent its list or while it is not there.
    expect(read(91, [machine('studio', [], { connected: false })]).overrules(old)).toBe(true);
    // Signed out once more is news, and T3 tells it, because the reading knows nothing of that.
    expect(at(120, says('unauthenticated'), [old])).toEqual({});
    expect(at(122, says('unauthenticated'), [old])).toEqual(CODEX_OUT);
    expect(at(123, says('unauthenticated'), [old, reading('signed_out', 122)])).toEqual({});
    // Somebody signed in, which no reading from before that knows, however new it is.
    const after = read(125, says('authenticated'), [reading('signed_out', 124)]);
    expect([after.overrules(reading('signed_out', 124)), after.overrules(reading('signed_out', 126))]).toEqual([true, false]);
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
    /** Codex is signed out there, for longer than the minute it takes until that counts. */
    async signsOut(...others: object[]) {
      await this.tells({ ...CODEX, ...SIGNED_OUT }, ...others);
      await tick();
      await this.later(2);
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
  it('is one alert that says what to do', async () => {
    const d = await dusk(await t3('studio', 'Studio', CODEX, CLAUDE));
    expect(await d.open()).toEqual([]);
    await d.tells({ ...CODEX, ...SIGNED_OUT }, CLAUDE);
    await d.tick();
    expect(await d.open()).toEqual([]);
    const since = new Date().toISOString();
    for (let round = 0; round < 2; round++) await d.later(2);
    expect(await d.open()).toEqual(['Sign in to Codex again']);
    const alert = card('Sign in to Codex again', await d.alerts());
    expect(alert).toMatchObject({ kind: 'auth_grant', sender: 'Codex', metadata: { alert: { since, fix: null } } });
    expect(alert.body).toContain('In T3, open Settings, then Providers. If you no longer use this plan, turn it off there, and this card closes.');
    expect(d.pushed()).toEqual(['Sign in to Codex again']);
  });

  it('closes when the person has signed in again', async () => {
    const d = await dusk(await t3('studio', 'Studio', CODEX, CLAUDE));
    await d.signsOut(CLAUDE);
    const { id } = card('Sign in to Codex again', await d.alerts());
    await d.tells(CODEX, CLAUDE);
    await d.tick();
    expect(d.store.getCardById(id)).toMatchObject({ status: 'done', resolutionNote: 'recovered_automatically' });
    // The next time is news again.
    await d.signsOut(CLAUDE);
    expect(d.pushed()).toEqual(['Sign in to Codex again', 'Sign in to Codex again']);
  });

  it('is looked at again on request: T3 asks the plan itself, and says when it is not connected', async () => {
    const laptop = await t3('laptop', 'Laptop', CODEX, CLAUDE);
    const d = await dusk(laptop);
    await d.signsOut(CLAUDE);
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
    await d.signsOut(CLAUDE);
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
    await d.signsOut();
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
      await d.signsOut(CLAUDE);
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
    // Signed out once more, the old reading knows nothing of it, so T3 tells, and the phone rings again.
    await d.signsOut();
    expect([await d.open(), d.pushed()]).toEqual([['Sign in to Codex again'], ['Sign in to Work again', 'Sign in to Codex again']]);
  });

  it('has T3 look at the plan on Check again, once its own reading says the same as before', async () => {
    read('signed_out');
    const host = await t3('studio', 'Studio', { ...CODEX, ...SIGNED_OUT });
    const d = await dusk(host, { wattsonDir: kit });
    const asked = () => host.state.calls.filter((tag) => tag === 'server.refreshProviders').length;
    await d.later(120);
    const alert = card('Sign in to Work again', await d.alerts());
    expect(await checkAgain(d, alert)).toMatchObject({ status: 200, body: { state: 'same' } });
    // The person signed in, and T3 has not looked since.
    host.state.program = { status: 'ready', auth: { status: 'authenticated' } };
    expect(await checkAgain(d, alert)).toMatchObject({ status: 200, body: { state: 'works' } });
    expect([await d.open(), asked()]).toEqual([[], 2]);
    read('signed_out');
    await d.tick();
    expect(await d.open()).toEqual(['Sign in to Work again']);
    vi.setSystemTime(Date.now() + MINUTE);
    read('ok');
    expect(await checkAgain(d, alert)).toMatchObject({ status: 200, body: { state: 'works' } });
    expect(asked()).toBe(2);
  });

  describe('that say only that some plan is signed out', () => {
    const VAGUE = 'A plan needs a new sign-in';
    const file = () => path.join(kit, 'health', 'latest.json');
    const sayLogins = () => {
      mkdirSync(path.dirname(file()), { recursive: true });
      writeFileSync(file(), JSON.stringify({ at: new Date().toISOString(), checks: [{ name: 'logins', state: 'broken', line: 'a sign-in ran out' }] }));
    };
    /** Dusk with that alert, and what the Inbox and the number on Health say of alerts. */
    const start = async (id: 'studio' | 'laptop') => {
      sayLogins();
      const d = await dusk(await t3(id, id === 'studio' ? 'Studio' : 'Laptop', CODEX), { wattsonDir: kit });
      const shown = async () => ({
        inbox: (await d.open()).sort(), health: getActionableHealthSummary((await d.call('GET', '/snapshot')).body as DashboardSnapshot).count,
      });
      expect(await shown()).toEqual({ inbox: [VAGUE], health: 1 });
      return { ...d, shown };
    };

    it('leave it to T3 once it knows which one, until they say it anew after that plan works again', async () => {
      const d = await start('studio');
      await d.signsOut();
      expect(await d.shown()).toEqual({ inbox: ['Sign in to Codex again'], health: 1 });
      await d.tells(CODEX);
      for (let round = 0; round < 2; round++) await d.later(1);
      expect(await d.shown()).toEqual({ inbox: [], health: 0 });
      sayLogins();
      await d.tick();
      expect(await d.shown()).toEqual({ inbox: [VAGUE], health: 1 });
    });

    it('are over with the plan that the person turned off, also when nothing can read them any more', async () => {
      const d = await start('studio');
      rmSync(file());
      await d.signsOut();
      expect(await d.shown()).toEqual({ inbox: ['Sign in to Codex again'], health: 1 });
      await d.tells({ ...CODEX, ...SIGNED_OUT, enabled: false, status: 'disabled' });
      await d.later(1);
      expect(await d.shown()).toEqual({ inbox: [], health: 0 });
      // Said anew, it can be about another plan. The person can press Close if it is not.
      sayLogins();
      await d.tick();
      const { id } = card(VAGUE, await d.alerts());
      expect((await d.call('POST', `/cards/${encodeURIComponent(id)}/status`, { status: 'done' })).status).toBe(200);
      for (let round = 0; round < 2; round++) { sayLogins(); await d.later(1); }
      expect((await d.shown()).inbox).toEqual([]);
    });

    it('stay beside a plan on another machine, which is another matter', async () => {
      const d = await start('laptop');
      await d.signsOut();
      expect(await d.shown()).toEqual({ inbox: [VAGUE, 'Sign in to Codex on Laptop again'], health: 2 });
    });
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
