import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getActionableHealthSummary } from '@dusk/shared/sorting';
import type { SetupMap } from '@dusk/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import { AutomationService } from '../services/automation.js';
import { Connector, SAY } from '../t3-host/connector.js';
import { SILENT_MS } from '../t3-host/machine-health.js';
import type { DashboardSnapshot } from '../types.js';
import { date, installCommand, standInT3 } from './stand-in-t3.js';
import { SETTINGS } from './t3-contract.js';

/*
 * T3 comes to a computer where this app runs already: first its command, and its folder once it was opened. The server
 * finds each without a restart, and says nothing against a T3 that is not there.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const done of cleanup.splice(0).reverse()) await done();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const PATIENT = { timeout: 8_000 };

/** A plan as T3 names it, that is signed in and has room. */
const codex = {
  instanceId: 'codex', driver: 'codex', displayName: 'Codex', enabled: true, installed: true, version: '0.161.0', status: 'ready',
  auth: { status: 'authenticated', type: 'chatgpt', label: 'ChatGPT Plus Subscription' }, models: [{ slug: 'gpt-5.6-mini', name: 'GPT-5.6 Mini', isCustom: false }],
  skills: [], slashCommands: [], checkedAt: date,
};

/** A computer with this app and no T3, and what installing and opening T3 leaves there. */
async function withoutT3(configOverride: Record<string, unknown> = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'without-t3-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, '.t3'), data = path.join(home, 'userdata'), bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  vi.stubEnv('T3CODE_HOME', home);
  // A `t3` of the computer that runs this test is none of this one.
  vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
  const laptop = await standInT3('laptop', cleanup);
  laptop.state.label = 'Laptop';
  laptop.state.plans = [codex] as unknown as typeof laptop.state.plans;
  const { app, store, environments, sync } = await createApp({ dbPath: path.join(root, 'inbox.sqlite'), disableTimer: true,
    uploadsDir: path.join(root, 'uploads'), configOverride: {
      apiToken: null, t3HistoryBin: path.join(root, 'no-reader'), linearEnvFile: path.join(root, 'linear.env'), planeEnvFile: path.join(root, 'plane.env'),
      ...configOverride,
    },
    connectors: { probeTransport: { probe: async () => ({ status: 200, ok: true, body: '{"data":{"viewer":{"email":"dana@example.test"}}}' }) } },
    whatsapp: {
      platform: 'darwin', macos: { fullDiskAccess: async () => ({ program: 'Terminal', known: true }) } as never,
      paths: { dbPath: path.join(root, 'chats.sqlite'), settingsPath: path.join(root, 'settings.plist'), appPaths: [root] },
    } });
  cleanup.push(() => app.close());
  const get = async <T,>(url: string) => (await app.inject({ method: 'GET', url })).json() as T;
  const map = () => get<SetupMap>('/api/environments/setup-map');
  const snapshot = () => get<DashboardSnapshot>('/api/snapshot');
  const post = (url: string, payload: Record<string, unknown> = {}) => app.inject({ method: 'POST', url, payload });
  const del = (url: string) => app.inject({ method: 'DELETE', url, payload: {} });
  const press = (id: string, automatic?: boolean) =>
    post('/api/environments/connect', automatic ? { environmentIds: [id], automatic: true } : { environmentIds: [id] });
  /** The person changes how tidying runs, in Settings. */
  const tidying = (payload: Record<string, unknown>) => app.inject({ method: 'PATCH', url: '/api/automation/settings', payload });
  /** The person leaves setup: at its end, or with Skip. */
  const leave = async (how: { skipped?: true } = {}) => {
    const { state } = await get<{ state: { version: number } }>('/api/onboarding/state');
    expect((await post('/api/onboarding/complete', { expectedVersion: state.version, ...how })).statusCode).toBe(200);
  };
  const command = path.join(home, 'bin', 't3'), args = path.join(root, 'cli-args');
  const install = () => {
    mkdirSync(path.join(home, 'bin'), { recursive: true });
    installCommand(laptop, command, args);
  };
  /** Every word that T3's command was called with. A call made now comes after those that this app has begun. */
  const said = () => {
    try { execFileSync(command, ['now'], { stdio: 'ignore' }); } catch { /* It knows no such word. */ }
    return existsSync(args) ? readFileSync(args, 'utf8').trim().split('\n') : [];
  };
  let runs = 4_000;
  const open = (port = laptop.port) => {
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'environment-id'), laptop.id);
    writeFileSync(path.join(data, 'server-runtime.json'), JSON.stringify({ version: 1, pid: ++runs, port, startedAt: date }));
  };
  const t3 = async () => (await snapshot()).t3!;
  const asked = () => store.listCards('open').filter((card) => card.source === 'health').map((card) => card.title);
  return { root, laptop, get, map, post, del, press, tidying, install, said, open, leave, snapshot, t3, asked, check: environments.checkLocal, plans: environments.localLimitsSent, sync };
}

describe('A T3 that comes after this app', () => {
  it('is seen with the next answer, as it is installed and as it is opened', async () => {
    const d = await withoutT3();
    const absent = (reason: string) => ({ source: 'this_device', paired: false, connection: { state: 'absent', route: null, reason, fix: null } });
    expect(await d.map()).toMatchObject({ t3: 'not_installed', machines: [absent(SAY.absent)] });
    d.install();
    expect(await d.map()).toMatchObject({ t3: 'not_opened', machines: [absent(SAY.unopened)] });
    d.open();
    expect((await d.map()).t3).toBe('ready');
  });

  it('connects with one press, under the name the row had before T3 wrote its own', async () => {
    const d = await withoutT3();
    const [before] = (await d.map()).machines;
    d.install();
    d.open();
    await vi.waitFor(async () => expect((await d.map()).machines[0].connection).toMatchObject({ state: 'ready', fix: 'press' }), PATIENT);
    expect((await d.press(before.environmentId)).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await d.map()).machines[0]).toMatchObject({
      environmentId: 'laptop', label: 'Laptop', paired: true, connection: { state: 'connected', route: 'local' },
    }), PATIENT);
    expect((await d.map()).machines).toHaveLength(1);
  });

  it('is connected once for two windows that ask for it, also when the second one still has the name from before', async () => {
    const d = await withoutT3();
    const [{ environmentId: before }] = (await d.map()).machines;
    d.install();
    d.open();
    expect((await d.press(before)).statusCode).toBe(200);
    const here = { environmentId: 'laptop', connection: { state: 'connected' } };
    await vi.waitFor(async () => expect((await d.map()).machines).toMatchObject([here]), PATIENT);
    expect(before).not.toBe('laptop');
    const second = await d.press(before);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ machines: [here] });
    expect(d.said().filter((word) => word === 'pairing')).toHaveLength(1);
  });

  it('is not ready again after it refused until it runs anew, so that no page presses by itself time after time', async () => {
    const d = await withoutT3();
    const [{ environmentId: id }] = (await d.map()).machines;
    const state = async () => (await d.map()).machines[0].connection.state;
    // Its command is not there yet.
    d.open();
    expect((await d.press(id)).statusCode).toBe(200);
    await vi.waitFor(async () => expect(await state()).toBe('refused'), PATIENT);
    d.install();
    vi.useFakeTimers({ now: Date.now() + 3_600_000, toFake: ['Date'] });
    expect(await state()).toBe('refused');
    d.open();
    expect(await state()).toBe('ready');
  });

  it('is not run by any page until somebody has opened it, and none goes on looking for its machines', async () => {
    const d = await withoutT3();
    const pages = async () => {
      const { looking } = await d.map();
      const plans = await d.get('/api/plans?fresh=1');
      const { providers } = await d.get<{ providers: unknown[] }>('/api/providers/catalog');
      return { looking, plans, providers };
    };
    const none = { looking: false, plans: { plans: [], live: false }, providers: [] };
    expect(await pages()).toEqual(none);
    d.install();
    expect(await pages()).toEqual(none);
    await d.leave();
    await d.check();
    expect(await pages()).toEqual(none);
    expect(d.said()).toEqual(['now']);

    d.open();
    await pages();
    await vi.waitFor(() => expect(d.said()).toEqual(expect.arrayContaining(['environment', 'mcp'])), PATIENT);
  });

  it('waits for a press until setup is over, and never for one after that', async () => {
    const d = await withoutT3();
    d.install();
    d.open();
    await d.check();
    expect((await d.map()).machines[0].paired).toBe(false);
    await d.leave();
    await vi.waitFor(async () => expect((await d.map()).machines[0]).toMatchObject({ paired: true, connection: { state: 'connected' } }), PATIENT);
  });

  it('is missed by nobody before it comes, and asks for the plan that setup left out as soon as it is connected', async () => {
    const d = await withoutT3();
    await d.leave();
    const quiet = async () => {
      const now = await d.snapshot();
      expect(now.t3).toMatchObject({ state: 'absent', machines: [] });
      expect(getActionableHealthSummary({ ...now, health: [] })).toMatchObject({ t3Faults: [], count: 0 });
      expect(d.asked()).toEqual([]);
    };
    await quiet();
    d.install();
    await d.check();
    await quiet();

    d.open();
    // It has turned up, and the next look connects it.
    expect((await d.t3()).state).toBe('connecting');
    await d.check();
    await vi.waitFor(async () => expect(await d.t3()).toMatchObject({ state: 'connected', machines: [{ name: 'Laptop', thisDevice: true }] }), PATIENT);
    await vi.waitFor(() => expect(d.asked()).toEqual(['Pick a plan for tidying']), PATIENT);
  });

  it('has its plans asked for as it names them, since somebody who just got T3 signs in there later', async () => {
    const d = await withoutT3();
    const looks = vi.spyOn(AutomationService.prototype, 'choosePlan');
    /** What the Inbox asks for once the plans were gone through again. */
    const looked = async () => {
      await vi.waitFor(() => expect(looks).toHaveBeenCalled(), PATIENT);
      await Promise.all(looks.mock.results.map(({ value }) => value));
      looks.mockClear();
      return d.asked();
    };
    const names = async (plan: object) => {
      const before = d.plans();
      d.laptop.update(SETTINGS, { type: 'providerStatuses', payload: { providers: [plan] } });
      await vi.waitFor(() => expect(d.plans()).not.toBe(before), PATIENT);
    };
    // What T3 says of each plan until it has looked at it.
    const unread = { ...codex, installed: false, status: 'warning', auth: { status: 'unknown' }, models: [] };
    d.laptop.state.plans = [unread] as unknown as typeof d.laptop.state.plans;
    await d.leave();
    expect(await looked()).toEqual([]);
    d.install();
    d.open();
    await d.check();
    await vi.waitFor(() => expect(d.plans()).not.toBeNull(), PATIENT);
    await names({ ...unread, version: '0.162.0' });
    expect(looks).not.toHaveBeenCalled();

    await names({ ...codex, auth: { status: 'unauthenticated' } });
    expect(await looked()).toEqual(['Give tidying a plan']);
    await names(codex);
    expect(await looked()).toEqual(['Pick a plan for tidying']);
    // Its last word counts, until there is a pick.
    await names({ ...codex, auth: { status: 'unauthenticated' } });
    expect(await looked()).toEqual(['Give tidying a plan']);
  });

  it('asks for no plan while setup is open, which has a step for it, and does at its end', async () => {
    const d = await withoutT3();
    const looks = vi.spyOn(AutomationService.prototype, 'choosePlan');
    const [{ environmentId: id }] = (await d.map()).machines;
    d.install();
    d.open();
    expect((await d.press(id)).statusCode).toBe(200);
    await vi.waitFor(() => expect(d.plans()).not.toBeNull(), PATIENT);
    expect(looks).not.toHaveBeenCalled();
    await d.leave();
    await vi.waitFor(() => expect(d.asked()).toEqual(['Pick a plan for tidying']), PATIENT);
  });

  it.each([['turned tidying off', { enabled: false }], ['runs it by hand alone', { intervalMinutes: 0 }]])('asks for no plan of somebody who %s', async (_, how) => {
    const d = await withoutT3();
    const looks = vi.spyOn(AutomationService.prototype, 'choosePlan');
    // The end of setup looks for a plan once.
    await d.leave();
    await vi.waitFor(() => expect(looks).toHaveBeenCalledOnce(), PATIENT);
    looks.mockClear();
    expect((await d.tidying(how)).statusCode).toBe(200);
    d.install();
    d.open();
    await d.check();
    await vi.waitFor(() => expect(d.plans()).not.toBeNull(), PATIENT);
    expect(looks).not.toHaveBeenCalled();
    expect(d.asked()).toEqual([]);
  });

  it('leaves the Inbox with nothing to come in until a tool is connected, and every open page hears of each change at once', async () => {
    const d = await withoutT3();
    await d.leave();
    const unconnected = async () => (await d.snapshot()).unconnected;
    expect(await unconnected()).toBe('not_installed');
    d.install();
    expect(await unconnected()).toBe('not_opened');

    /** What an open page, which looks only when it is told to, shows once the press is answered. */
    const after = async (url: string, payload?: Record<string, unknown>) => {
      const seen: string[] = [];
      const stop = d.sync.subscribe(() => seen.push(d.sync.buildSnapshot().unconnected ?? 'something'));
      expect((await d.post(url, payload)).statusCode).toBe(200);
      stop();
      return seen.at(-1);
    };
    expect(await after('/api/connectors/linear/connect', { method: 'api_key', values: { apiKey: 'made-up' } })).toBe('something');
    expect(await after('/api/connectors/linear/revoke')).toBe('not_opened');
    expect(await after('/api/whatsapp/connect')).toBe('something');
    expect(await after('/api/whatsapp/disconnect')).toBe('not_opened');

    d.open();
    expect(await unconnected()).toBeUndefined();
  });

  it('is missed once it has not let this app in for a minute, and at once by somebody who left setup early', async () => {
    const d = await withoutT3();
    await d.leave();
    await d.check();
    // Its folder is there, and its command is not, so it cannot let this app in.
    d.open();
    await d.check();
    expect((await d.t3()).state).toBe('connecting');
    vi.useFakeTimers({ now: Date.now() + SILENT_MS, toFake: ['Date'] });
    expect((await d.t3()).state).toBe('missing');
    vi.useRealTimers();

    const early = await withoutT3();
    await early.leave({ skipped: true });
    expect((await early.t3()).state).toBe('absent');
    early.install();
    early.open();
    await early.check();
    expect((await early.map()).machines[0]).toMatchObject({ paired: false, connection: { fix: 'press' } });
    expect((await early.t3()).state).toBe('missing');
  });

  it('marks a disconnected device on the setup map and lets no automatic connect take back that disconnect', async () => {
    const d = await withoutT3();
    const [{ environmentId: before }] = (await d.map()).machines;
    d.install();
    d.open();
    await vi.waitFor(async () => expect((await d.map()).machines[0].connection.state).toBe('ready'), PATIENT);
    expect((await d.press(before, true)).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await d.map()).machines[0]).toMatchObject({
      environmentId: 'laptop', paired: true, connection: { state: 'connected' },
    }), PATIENT);
    expect(d.said().filter((word) => word === 'pairing')).toHaveLength(1);

    expect((await d.del('/api/environments/laptop')).statusCode).toBe(200);
    const afterDisconnect = (await d.map()).machines[0];
    expect(afterDisconnect).toMatchObject({ environmentId: 'laptop', paired: false, disconnected: true, connection: { state: 'ready', fix: 'press' } });
    expect(afterDisconnect.opening).toBeUndefined();

    // Automatic connects using either the stale placeholder or the real ID are skipped and leave the disconnect intact.
    for (const id of [before, 'laptop']) {
      const auto = await d.press(id, true);
      expect(auto.statusCode).toBe(200);
      expect((auto.json() as SetupMap).machines[0]).toMatchObject({
        environmentId: 'laptop', paired: false, disconnected: true, connection: { state: 'ready', fix: 'press' },
      });
    }
    await d.leave();
    await d.check();
    expect((await d.map()).machines[0]).toMatchObject({ environmentId: 'laptop', paired: false, disconnected: true });
    expect(d.said().filter((word) => word === 'pairing')).toHaveLength(1);

    // A manual press connects this device again and clears the disconnect flag.
    expect((await d.press('laptop')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await d.map()).machines[0]).toMatchObject({
      environmentId: 'laptop', paired: true, connection: { state: 'connected' },
    }), PATIENT);
    expect((await d.map()).machines[0].disconnected).toBeUndefined();
  });

  it('marks this device as opening only while T3 is starting or its unconfigured command is missing', async () => {
    // 1. T3 data folder exists and unconfigured `t3` command is missing -> opening: true until a pairing attempt fails.
    const d = await withoutT3();
    const [{ environmentId: id }] = (await d.map()).machines;
    d.open();
    expect((await d.map()).machines[0]).toMatchObject({ connection: { state: 'refused', fix: 'press' }, opening: true });
    expect((await d.press(id)).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await d.map()).machines[0].connection.state).toBe('refused'), PATIENT);
    expect((await d.map()).machines[0].opening).toBeUndefined();

    // 2. T3 data folder exists with command installed, server not answering yet -> asleep with opening: true.
    const asleep = await withoutT3();
    asleep.install();
    asleep.open(1);
    expect((await asleep.map()).machines[0]).toMatchObject({ connection: { state: 'asleep', fix: 'press' }, opening: true });

    // 3. Configured T3_CLI_BIN pointing to a missing file -> refused without opening.
    const missingBin = path.join(os.tmpdir(), 'no-such-configured-t3-cli');
    const configured = await withoutT3({ t3CliBin: missingBin, t3CliConfigured: true });
    configured.open();
    const row = (await configured.map()).machines[0];
    expect(row.connection).toMatchObject({ state: 'refused', fix: 'press' });
    expect(row.connection.reason).toContain(missingBin);
    expect(row.opening).toBeUndefined();
  });

  it('lets a manual press supersede an in-flight automatic connect so operator rights apply', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    let releaseAuto!: () => void;
    const autoDone = new Promise<void>((resolve) => { releaseAuto = resolve; });
    const connector = new Connector({
      config: { t3EnvironmentId: 'local' } as never,
      closing: new AbortController().signal,
      machine: () => undefined,
      link: () => undefined,
      connectHere: async (signal) => {
        signals.push(signal);
        if (signal) {
          await new Promise<void>((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            void autoDone.then(resolve);
          });
        }
      },
      store: () => { throw new Error('unused'); },
      changed: () => {},
      settling: () => false,
    });

    const automatic = connector.connect('local', 'Laptop', true);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0]?.aborted).toBe(false);

    const manual = connector.connect('local', 'Laptop', false);
    await manual;
    releaseAuto();
    await automatic;

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]).toBeUndefined();
  });

  it('still notifies changed(id, true) when forget() cuts off a running press', async () => {
    const events: Array<[string, boolean]> = [];
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const connector = new Connector({
      config: { t3EnvironmentId: 'local' } as never,
      closing: new AbortController().signal,
      machine: () => undefined,
      link: () => undefined,
      connectHere: async (signal) => {
        started();
        await new Promise<void>((_, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
      store: () => { throw new Error('unused'); },
      changed: (id, linksToo) => { events.push([id, linksToo]); },
      settling: () => false,
    });

    const press = connector.connect('local', 'Laptop', true);
    await ready;
    connector.forget('local');
    await press;

    expect(events).toEqual([['local', false], ['local', true]]);
  });
});
