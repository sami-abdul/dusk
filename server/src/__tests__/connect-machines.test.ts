import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentView, MachineConnection, SetupMap, SetupMapMachine } from '@dusk/shared/types';
import * as t3Links from '../adapters/t3-links.js';
import * as tailscale from '../adapters/tailscale.js';
import { createApp } from '../index.js';
import { Connector, PRESS_BOUNDS } from '../t3-host/connector.js';
import { ROUTE_BOUNDS, RouteManager } from '../t3-host/route-manager.js';
import { EnvironmentStore } from '../t3-host/store.js';
import type { AuthSession, Environment, Route, RouteKind } from '../t3-host/types.js';
import type { InboxCard } from '../types.js';
import { date, installCommand, networks, row, standInT3, type Link, type StandIn } from './stand-in-t3.js';

/*
 * One press connects a machine this device's T3 links to, over whichever route works. The stand-ins
 * answer as real T3 servers were seen to, and the addresses between them can be cut one by one.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const f of cleanup.splice(0).reverse()) await f();
  vi.restoreAllMocks();
});

// Waits that are long for a person's network are short here. The usual ones are checked with a clock of the test's own.
const usual = { route: { ...ROUTE_BOUNDS }, press: { ...PRESS_BOUNDS } };
beforeEach(() => {
  Object.assign(ROUTE_BOUNDS, { answerMs: [400, 300] });
  Object.assign(PRESS_BOUNDS, { reachMs: 700 });
});
afterEach(() => {
  Object.assign(ROUTE_BOUNDS, usual.route);
  Object.assign(PRESS_BOUNDS, usual.press);
});

const TAILSCALE = 'https://studio.example.ts.net';
const CONNECT = 'https://prod-51d10a51d10a51d1.t3coderelay.com';
const LAN = 'https://studio.local:3773';
const PATIENT = { timeout: 8000, interval: 40 };
/** A card as the feed of paired machines carries it. */
type MachineCard = InboxCard & { environmentId?: string };

/** A person's device: its T3, the `t3` command, the networks around it, and Dusk on it. */
async function desk() {
  const laptop = await standInT3('laptop', cleanup);
  Object.assign(laptop.state, { label: 'Laptop', capabilities: { peerLinks: true } });
  const root = mkdtempSync(path.join(os.tmpdir(), 'connect-machines-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'userdata');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'environment-id'), laptop.id);
  const runs = (port = laptop.port) => writeFileSync(path.join(dir, 'server-runtime.json'), JSON.stringify({ port }));
  runs();
  const cli = path.join(root, 't3'), args = path.join(root, 'cli-args'), dbPath = path.join(root, 'inbox.sqlite');
  installCommand(laptop, cli, args);
  const net = networks(cleanup);
  const onTailscale = vi.spyOn(tailscale, 'tailscaleAddresses').mockReturnValue(new Set(['100.64.0.1']));

  /** Another machine this T3 links to, at these addresses. */
  const link = async (id: string, urls: string[], more: Partial<Link> = {}) => {
    const other = await standInT3(id, cleanup);
    other.state.label = id[0].toUpperCase() + id.slice(1);
    for (const url of urls) if (!url.startsWith('http://127')) await net.lead(url, other);
    laptop.linkTo(other, urls, more);
    return other;
  };

  const open = async () => {
    const { app, store, environments } = await createApp({ dbPath, disableTimer: true, uploadsDir: path.join(root, 'uploads'),
      configOverride: { t3DataDir: dir, t3CliBin: cli, t3HistoryBin: path.join(root, 'no-reader'), t3EnvironmentId: laptop.id, apiToken: null } });
    let closed = false;
    const close = async () => { if (!closed) { closed = true; await app.close(); } };
    cleanup.push(close);
    /** Every code and session any of these T3s gave out. None may be in an answer to the page. */
    const secrets: string[][] = [laptop.secrets];
    const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
      const res = await app.inject({ method, url: '/api/environments' + url, payload });
      for (const secret of secrets.flat()) expect(res.body.includes(secret)).toBe(false);
      expect(res.body).not.toContain('cli-token');
      return { status: res.statusCode, body: res.json() };
    };
    const map = async () => (await call('GET', '/setup-map')).body as SetupMap;
    const machine = async (id: string): Promise<SetupMapMachine | undefined> => (await map()).machines.find((m) => m.environmentId === id);
    const stands = async (id: string) => (await machine(id))?.connection;
    const press = async (...environmentIds: string[]) => call('POST', '/connect', { environmentIds });
    const until = (id: string, state: MachineConnection['state']) =>
      vi.waitFor(async () => expect((await stands(id))?.state).toBe(state), PATIENT);
    const environment = async (id: string) =>
      ((await call('GET', '')).body.environments as EnvironmentView[]).find((e) => e.id === id);
    /** Answers the ask of a machine's thread as the page does. */
    const reply = async (id: string) => {
      await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards.map((c: MachineCard) => c.environmentId)).toContain(id), PATIENT);
      const card = (await call('GET', '/feed')).body.cards.find((c: MachineCard) => c.environmentId === id);
      return call('POST', '/' + id + '/reply', { environmentId: id, cardId: card.id, threadId: row.id, requestId: randomUUID(), text: 'Blue', confirmed: true });
    };
    return { app, store, environments, close, secrets, call, map, machine, stands, press, until, environment, reply };
  };
  /** How often the command was asked for this, by its first words. */
  const ran = (what: string) => {
    let said = '';
    try { said = readFileSync(args, 'utf8').split('\n').join(' '); } catch { /* It never ran. */ }
    return said.split(what).length - 1;
  };
  return { laptop, root, dir, dbPath, args, net, link, open, ran, runs, onTailscale };
}

describe('One press connects a machine', () => {
  it('lists this device and every linked machine before anything is connected, and connects them all, to read and to answer', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    const mini = await d.link('mini', ['https://mini.example.ts.net']);
    const dusk = await d.open();
    dusk.secrets.push(studio.secrets, mini.secrets);
    // T3's own command names the machines while this device is not connected yet. Until it did, the map says so.
    const first = await dusk.map();
    expect(first.looking).toBe(first.machines.length < 3);
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(3), PATIENT);
    const ready = { state: 'ready', route: null, reason: null, fix: 'press' };
    expect(await dusk.map()).toEqual({ scannedAt: null, looking: false, machines: [
      { environmentId: 'laptop', label: 'Laptop', source: 'this_device', paired: false, routes: [{ kind: 'local', origin: null }], connection: ready },
      { environmentId: 'studio', label: 'Studio', source: 'linked', paired: false, routes: [{ kind: 'tailscale', origin: TAILSCALE }], connection: ready },
      { environmentId: 'mini', label: 'Mini', source: 'linked', paired: false,
        routes: [{ kind: 'tailscale', origin: 'https://mini.example.ts.net' }], connection: ready },
    ] });
    expect([studio.state.paths, mini.state.paths]).toEqual([[], []]);

    // The answer comes at once, and each machine connects on its own.
    const { status, body } = await dusk.press('laptop', 'studio', 'mini');
    expect(status).toBe(200);
    expect((body as SetupMap).machines.map((m) => m.connection.state)).toEqual(['connecting', 'connecting', 'connecting']);
    await vi.waitFor(async () => expect((await dusk.map()).machines.map((m) => [m.environmentId, m.paired, m.connection])).toEqual([
      ['laptop', true, { state: 'connected', route: 'local', reason: null, fix: null }],
      ['studio', true, { state: 'connected', route: 'tailscale', reason: null, fix: null }],
      ['mini', true, { state: 'connected', route: 'tailscale', reason: null, fix: null }],
    ]), PATIENT);

    for (const other of [studio, mini]) {
      expect((await dusk.reply(other.id)).status).toBe(200);
      expect(other.state.sent).toMatchObject([{ type: 'message.dispatch', threadId: row.id, text: 'Blue' }]);
    }
  });

  it('asks T3 on a session that can pass on replies, shares it between presses, and leaves none behind', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    await d.link('mini', ['https://mini.example.ts.net']);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(3), PATIENT);
    await dusk.press('studio', 'mini');
    await dusk.until('studio', 'connected');
    await dusk.until('mini', 'connected');
    await dusk.environments.pressesEnded();
    expect([d.ran('auth session issue'), d.ran('auth session revoke cli-')]).toEqual([1, 1]);
    expect(readFileSync(d.args, 'utf8').split('\n').join(' '))
      .toContain('auth session issue --scope orchestration:read --scope orchestration:operate --scope relay:read --scope access:write --ttl 2m');
    expect(d.laptop.openSessions()).toEqual([]);
    // The machine itself gives this app no right to manage who may connect.
    expect(studio.auth.scopes).toEqual(['orchestration:read', 'orchestration:operate', 'relay:read']);
    // One code for each machine, tried once.
    expect(d.laptop.state.pairClientAsked.sort()).toEqual(['mini', 'studio']);
    expect(studio.state.codesTried).toHaveLength(1);
  });

  it('works the same later: a machine that slept through setup is connected from the map, and setup then shows its threads', async () => {
    const d = await desk();
    const studio = await standInT3('studio', cleanup);
    await d.net.lead(TAILSCALE, studio);
    // T3 waits for a machine that does not answer.
    d.laptop.state.links = [{ environmentId: 'studio', label: 'Studio', status: 'reachable', access: 'full-access', urls: [TAILSCALE] }];
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('laptop', 'studio');
    await dusk.until('laptop', 'connected');
    await dusk.until('studio', 'asleep');
    expect(await dusk.stands('studio')).toEqual({ state: 'asleep', route: null, reason: 'Asleep or offline. Wake it, then try again.', fix: 'press' });
    const threads = async () => {
      const res = await dusk.app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: { refresh: true } });
      return res.json().preview.totals.userThreads;
    };
    expect(await threads()).toBe(1);

    d.laptop.state.links = [];
    d.laptop.linkTo(studio, [TAILSCALE], { label: 'Studio' });
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    expect(await threads()).toBe(2);
  });

  it('joins a press that runs, and does nothing for a machine that is connected', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await Promise.all([dusk.press('studio'), dusk.press('studio')]);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    expect(d.laptop.state.pairClientAsked).toEqual(['studio']);
    expect(studio.state.codesTried).toHaveLength(1);
  });

  it('waits once for the links of T3, and not again when its command cannot list them', async () => {
    const d = await desk();
    let answer!: (links: null) => void;
    const lists = vi.spyOn(t3Links, 'listT3Links').mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const dusk = await d.open();
    expect(await dusk.map()).toMatchObject({ looking: true, machines: [{ environmentId: 'laptop' }] });
    answer(null);
    await vi.waitFor(async () => expect((await dusk.map()).looking).toBe(false), PATIENT);
    // The command runs again half a minute later. Setup's button stays as it is meanwhile.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 });
    expect((await dusk.map()).looking).toBe(false);
    expect(lists).toHaveBeenCalledTimes(2);
  });

  it('takes only machines it was told of', async () => {
    const d = await desk();
    const dusk = await d.open();
    expect((await dusk.press('somebody-else')).status).toBe(404);
    for (const body of [{ environmentIds: [] }, { environmentIds: ['../x'] }, { environmentIds: 'studio' }, { environmentIds: ['laptop'], code: 'x' }]) {
      expect((await dusk.call('POST', '/connect', body)).status).toBe(400);
    }
    expect(d.ran('auth')).toBe(0);
  });

  it('takes this device and as many linked machines as it lists in one press', async () => {
    const d = await desk();
    d.laptop.state.links = Array.from({ length: 50 }, (_, i) => (
      { environmentId: 'box-' + i, label: 'Box ' + i, status: 'expired' as const, access: 'full-access', urls: [] }));
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(51), PATIENT);
    // Stands for the main button, which names every machine that is ready.
    vi.spyOn(Connector.prototype, 'connect').mockResolvedValue();
    expect((await dusk.press(...(await dusk.map()).machines.map((m) => m.environmentId))).status).toBe(200);
  });
});

describe('Where a code goes', () => {
  it('goes over T3 Connect when Tailscale is off, at the address T3 holds', async () => {
    const d = await desk();
    const studio = await d.link('studio', [CONNECT]);
    d.laptop.state.links = d.laptop.state.links.map((l) => ({ ...l, urls: ['http://studio.example.ts.net:3773', CONNECT] }));
    d.onTailscale.mockReturnValue(new Set());
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.machine('studio'))?.routes).toEqual([
      { kind: 'tailscale', origin: 'http://studio.example.ts.net:3773' }, { kind: 't3_connect', origin: CONNECT }]), PATIENT);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    expect(await dusk.stands('studio')).toMatchObject({ route: 't3_connect' });
    expect((await dusk.reply('studio')).status).toBe(200);
    expect(studio.state.sent).toHaveLength(1);
  });

  it('never goes to an address where another machine answers, nor to one that only looks like T3 Connect', async () => {
    const d = await desk();
    const stranger = await standInT3('stranger', cleanup);
    const lookAlike = CONNECT + '.example.net';
    const studio = await d.link('studio', [CONNECT]);
    await d.net.lead(TAILSCALE, stranger);
    await d.net.lead(lookAlike, stranger);
    d.laptop.state.links = d.laptop.state.links.map((l) => ({ ...l, urls: [TAILSCALE, lookAlike, CONNECT] }));
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    expect((await dusk.environment('studio'))?.routes.map((r) => r.origin)).toEqual([CONNECT]);
    expect(studio.state.codesTried).toHaveLength(1);
    // The stranger was asked who it is, and nothing else.
    expect(new Set(stranger.state.paths)).toEqual(new Set(['/.well-known/t3/environment']));
    expect(d.net.tried(lookAlike)).toBe(0);
  });

  it('takes a pairing link from T3 with a T3 Connect address, and says in plain words when the code works no more', async () => {
    const d = await desk();
    const studio = await standInT3('studio', cleanup);
    await d.net.lead(CONNECT, studio);
    const dusk = await d.open();
    const link = 'https://app.t3.codes/pair?host=' + encodeURIComponent(CONNECT) + '#token=' + studio.code;
    const paired = await dusk.call('POST', '/pair', { mode: 'direct', link });
    expect([paired.status, paired.body.environment?.id]).toEqual([200, 'studio']);
    await dusk.until('studio', 'connected');
    for (const again of [link, link.replace(/token=.*/, 'token=WRNG2345CDEF')]) {
      expect(await dusk.call('POST', '/pair', { mode: 'direct', link: again }))
        .toEqual({ status: 403, body: { error: 'That pairing code is wrong, already used or too old. Make a new one in T3, then try again.' } });
    }
    const slip = await dusk.call('POST', '/pair', { mode: 'direct', url: CONNECT, code: 'ABCD 2345' });
    expect(slip).toEqual({ status: 400, body: { error: 'That pairing code is not complete. Copy it again from T3 on that machine.' } });
    // The pairing that works is left as it was.
    expect(await dusk.stands('studio')).toMatchObject({ state: 'connected', route: 't3_connect' });
  });

  it('has no T3 Connect sign-in of its own', async () => {
    const d = await desk();
    const dusk = await d.open();
    expect((await dusk.app.inject({ method: 'POST', url: '/api/environments/connect/start' })).statusCode).toBe(404);
    expect((await dusk.app.inject({ method: 'POST', url: '/api/environments/connect/poll', payload: { flowId: randomUUID() } })).statusCode).toBe(404);
    expect((await dusk.call('POST', '/pair', { mode: 'connect', flowId: randomUUID(), environmentId: 'studio' })).status).toBe(400);
    expect((await dusk.call('GET', '')).body).not.toHaveProperty('connectAvailable');
  });
});

describe('A machine that cannot be connected says why', () => {
  const cases: [string, Partial<Link> & { asleep?: true; hereOff?: true; hereOld?: true }, Partial<MachineConnection>][] = [
    ['asleep', { asleep: true }, { state: 'asleep', reason: 'Asleep or offline. Wake it, then try again.', fix: 'press' }],
    ['with a T3 that is too old', { refuses: 'version' },
      { state: 'refused', reason: 'Its T3 is too old for this. Update T3 on that machine, then try again.', fix: 'press' }],
    ['with a T3 that says no', { refuses: 'refused' },
      { state: 'refused', reason: 'Its T3 refused. On that machine, check Settings, Sharing & access in T3, then try again.', fix: 'press' }],
    ['linked with limited access', { access: 'approval-required' },
      { state: 'refused', reason: 'T3 links to it with limited access. In T3, link it again with full access, or pair it with a link.', fix: 'link' }],
    ['while linking machines is turned off in T3 here', { hereOff: true },
      { state: 'refused', reason: 'Linking machines is turned off in T3 on this device. Turn it on there, or pair with a link.', fix: 'link' }],
    ['while T3 here is too old', { hereOld: true },
      { state: 'refused', reason: 'T3 on this device is too old for this. Update T3 here, or pair it with a link.', fix: 'link' }],
    ['whose link has ended', { status: 'expired' },
      { state: 'refused', reason: 'The link to it in T3 has ended. Link it again there, or pair it with a link.', fix: 'link' }],
    ['with no address that can be used', { urls: ['http://192.168.1.20:3773'] },
      { state: 'refused', reason: 'T3 has no address for it that works here. Turn on Tailscale or T3 Connect on that machine.', fix: 'link' }],
  ];
  it.each(cases)('one %s', async (_name, { asleep, hereOff, hereOld, ...link }, expected) => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE], link);
    if (asleep) await studio.close();
    if (hereOff) d.laptop.state.linksOff = true;
    if (hereOld) d.laptop.state.capabilities = null;
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await vi.waitFor(async () => expect((await dusk.stands('studio'))?.state).not.toBe('connecting'), PATIENT);
    expect(await dusk.stands('studio')).toEqual({ route: null, ...expected });
    // It stays on screen, for a page that loads later too, and nothing about the machine was stored.
    expect(await dusk.stands('studio')).toEqual({ route: null, ...expected });
    expect(await dusk.environment('studio')).toBeUndefined();
    await dusk.environments.pressesEnded();
    expect(d.laptop.openSessions()).toEqual([]);
  });

  it('one that only Tailscale leads to, while Tailscale is off here', async () => {
    const d = await desk();
    await d.link('studio', [TAILSCALE], { status: 'unreachable' });
    d.onTailscale.mockReturnValue(new Set());
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    expect(await dusk.stands('studio')).toEqual({ state: 'asleep', route: null, fix: 'press',
      reason: 'Tailscale is off on this device. Turn it on, or turn on T3 Connect on that machine.' });
  });

  it('one that also has a LAN address is asleep, whether or not Tailscale is on here', async () => {
    const d = await desk();
    await d.link('studio', [TAILSCALE, LAN], { status: 'unreachable' });
    d.onTailscale.mockReturnValue(new Set());
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    expect(await dusk.stands('studio')).toMatchObject({ state: 'asleep', reason: 'Asleep or offline. Wake it, then try again.' });
  });

  it('one that T3 no longer links to: its row stays with the reason, and nothing waits for it', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    // Removed in T3 while the row was on screen.
    d.laptop.state.links = [];
    await dusk.press('studio');
    await vi.waitFor(async () => expect(await dusk.machine('studio')).toEqual({ environmentId: 'studio', label: 'Studio', source: 'linked', paired: false,
      routes: [], connection: { state: 'refused', route: null, reason: 'T3 on this device no longer links to it. Link it again in T3 to connect it.', fix: null } }), PATIENT);
    // Linked again, the old reason is gone and one press connects it.
    d.laptop.linkTo(studio, [TAILSCALE]);
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await dusk.until('studio', 'ready');
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
  });

  it('one that sleeps connects at the next press once it is awake, and the reason goes', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    d.net.shut(TAILSCALE);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await vi.waitFor(async () => expect((await dusk.stands('studio'))?.state).toBe('asleep'), PATIENT);
    // The code T3 gave was sent nowhere.
    expect(studio.state.codesTried).toEqual([]);
    d.net.open(TAILSCALE);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
  });

  it('this device, while its T3 is closed, and every machine that waits for it, and they connect once T3 is open', async () => {
    const d = await desk();
    await d.link('studio', [TAILSCALE]);
    await d.link('mini', ['https://mini.example.ts.net']);
    d.runs(1024);
    vi.spyOn(os, 'hostname').mockReturnValue('Danas-MacBook-Pro.local');
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(3), PATIENT);
    // Until T3 says its name, this device has the one the person gave it. The end of it is from macOS.
    expect((await dusk.machine('laptop'))?.label).toBe('Danas-MacBook-Pro');
    const closed = await dusk.stands('laptop');
    expect(closed).toMatchObject({ state: 'asleep', route: null, fix: 'press' });
    const waits = { state: 'asleep', route: null, reason: 'Needs T3 open on this device.', fix: 'press' };
    expect(await dusk.stands('studio')).toEqual(waits);
    await dusk.press('laptop', 'studio');
    await dusk.until('laptop', 'asleep');
    await dusk.until('studio', 'asleep');
    expect(await dusk.stands('laptop')).toEqual(closed);
    expect(await dusk.stands('studio')).toEqual(waits);
    expect(d.ran('auth')).toBe(0);
    // Once T3 is open, none of them says it waits, pressed before or not.
    d.runs();
    for (const id of ['laptop', 'studio', 'mini']) await dusk.until(id, 'ready');
    await dusk.press('laptop', 'studio');
    await dusk.until('laptop', 'connected');
    await dusk.until('studio', 'connected');

    // T3 is closed again. The machine that is connected stays so, and the other one waits.
    await d.laptop.close();
    await dusk.until('laptop', 'asleep');
    expect(await dusk.stands('mini')).toEqual(waits);
    expect(await dusk.stands('studio')).toMatchObject({ state: 'connected', route: 'tailscale' });
  });
});

/** A machine an earlier build stored: its routes, on one session unless a route has its own. */
function stored(dbPath: string, studio: StandIn, scopes: string[], kinds: Partial<Record<RouteKind, string>> = { tailscale: TAILSCALE },
  own: Partial<Record<RouteKind, AuthSession>> = {}) {
  studio.auth.scopes = scopes;
  const route = ([kind, origin]: [string, string]): Route =>
    ({ kind: kind as RouteKind, origin, latencyMs: null, mode: 'rpc', health: 'healthy', successes: 3, checkedAt: null, lastSuccessAt: null });
  const host: Environment = { id: studio.id, name: 'My studio', kind: 'desktop', routes: Object.entries(kinds).map(route), preferredRoute: null,
    activeRoute: null, enabled: true, localFallback: false, linkOut: 'app', addedAt: date, t3Version: null, switchedAt: 0 };
  const db = new DatabaseSync(dbPath);
  const store = new EnvironmentStore(db, dbPath);
  for (const kind of Object.keys(kinds) as RouteKind[]) store.pair(host, kind, own[kind] ?? studio.auth);
  db.close();
}

describe('A machine that was paired before', () => {
  it('says when it can only be read, refuses a reply in plain words, and one press puts it right', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read']);
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    expect(await dusk.stands('studio')).toEqual({ state: 'read_only', route: 'tailscale', reason: 'It can be read, but not answered.', fix: 'press' });
    expect(await dusk.reply('studio')).toEqual({ status: 403,
      body: { error: 'This machine can be read, but not answered. Open Settings, Connections and press Allow replies.' } });
    expect(studio.state.sent).toEqual([]);

    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    // It is the same machine, under the name the person gave it.
    expect(await dusk.environment('studio')).toMatchObject({ name: 'My studio', linkedEnvironments: [] });
    expect((await dusk.reply('studio')).status).toBe(200);
    expect(studio.state.sent).toHaveLength(1);
  });

  it('says when T3 ended its session, and one press connects it again', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate']);
    const dusk = await d.open();
    await dusk.until('studio', 'connected');
    studio.endSessions();
    await dusk.call('POST', '/probe-all');
    await dusk.until('studio', 'refused');
    expect(await dusk.stands('studio')).toEqual({ state: 'refused', route: null, reason: 'Its T3 ended this connection.', fix: 'press' });
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    expect((await dusk.reply('studio')).status).toBe(200);
  });

  it('still takes a pairing link when T3 dropped its link and a press finds that out', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate']);
    const dusk = await d.open();
    await dusk.until('studio', 'connected');
    studio.endSessions();
    await dusk.call('POST', '/probe-all');
    await dusk.until('studio', 'refused');
    d.laptop.state.links = [];
    await dusk.press('studio');
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual({ state: 'refused', route: null, fix: 'link',
      reason: 'T3 on this device no longer links to it. Link it again in T3 to connect it.' }), PATIENT);
  }, 15_000);

  it('is found again at a new address that T3 holds for it, with the session it has', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate'], { tailscale: 'https://earlier-name.example.ts.net' });
    const dusk = await d.open();
    await vi.waitFor(async () => {
      await dusk.environments.checkLocal();
      expect((await dusk.stands('studio'))?.state).toBe('connected');
    }, PATIENT);
    expect((await dusk.environment('studio'))?.routes.map((r) => r.origin)).toEqual([TAILSCALE]);
    expect([d.laptop.state.pairClientAsked, studio.state.codesTried]).toEqual([[], []]);
  });

  it('is checked at its new address before the answer to Check now goes out', async () => {
    const d = await desk();
    const studio = await standInT3('studio', cleanup);
    d.laptop.linkTo(studio, [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate'], { tailscale: 'https://earlier-name.example.ts.net' });
    const dusk = await d.open();
    // The earlier address is gone, and nothing answers yet at the one T3 names now.
    await vi.waitFor(async () => {
      expect((await dusk.map()).looking).toBe(false);
      expect((await dusk.environment('studio'))?.routes.map((r) => r.health)).toEqual(['offline']);
    }, PATIENT);
    await d.net.lead(TAILSCALE, studio);
    studio.state.sessionDelayMs = 150;
    const route = await vi.waitFor(async () => {
      const { environment } = (await dusk.call('POST', '/studio/probe')).body as { environment: EnvironmentView };
      expect(environment.routes.map((r) => r.origin)).toEqual([TAILSCALE]);
      return environment.routes[0];
    }, PATIENT);
    expect(route.health).toBe('healthy');
  });

  it('keeps the address whose thread list is on its way, although T3 names another one that answers', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate']);
    const dusk = await d.open();
    await dusk.until('studio', 'connected');
    const sockets = studio.state.sockets;
    // The connection drops. T3 takes the next one, says its new address at once, and is slow with its list.
    await d.net.lead('https://new-name.example.ts.net', studio);
    studio.state.endpoints = [{ kind: 'tailnet', httpBaseUrl: 'https://new-name.example.ts.net' }];
    studio.state.shellDelayMs = 800;
    studio.drop();
    await vi.waitFor(() => expect(studio.state.sockets).toBeGreaterThan(sockets), PATIENT);
    await dusk.until('studio', 'connected');
    expect((await dusk.environment('studio'))?.routes.map((r) => r.origin)).toEqual([TAILSCALE]);
    expect(studio.state.sockets).toBe(sockets + 1);
  });

  it('is not signed out while T3 has taken its pairing on one address, whatever it said on another', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE, CONNECT]);
    const ended = { token: 'ended-in-t3', scopes: ['orchestration:read'], expiresAt: Date.now() + 60_000 };
    stored(d.dbPath, studio, ['orchestration:read'], { tailscale: TAILSCALE, t3_connect: CONNECT }, { t3_connect: ended });
    const dusk = await d.open();
    await vi.waitFor(async () => expect(await dusk.environment('studio')).toMatchObject({ status: 'online',
      routes: [{ kind: 'tailscale', health: 'healthy' }, { kind: 't3_connect', health: 'unauthorized' }] }), PATIENT);
    const sockets = studio.state.sockets;
    studio.state.shellDelayMs = 800;
    studio.drop();
    await vi.waitFor(() => expect(studio.state.sockets).toBeGreaterThan(sockets), PATIENT);
    await vi.waitFor(async () => expect((await dusk.environment('studio'))?.status).toBe('degraded'), PATIENT);
    await vi.waitFor(async () => expect((await dusk.environment('studio'))?.status).toBe('online'), PATIENT);
  });

  it('takes a pairing link when this device\'s T3 does not link to it', async () => {
    const d = await desk();
    const studio = await standInT3('studio', cleanup);
    await d.net.lead(TAILSCALE, studio);
    stored(d.dbPath, studio, ['orchestration:read']);
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    expect(await dusk.stands('studio')).toMatchObject({ fix: 'link' });
    expect((await dusk.call('POST', '/pair', { mode: 'direct', link: TAILSCALE + '/pair#token=' + studio.code })).status).toBe(200);
    await dusk.until('studio', 'connected');
    expect((await dusk.reply('studio')).status).toBe(200);
  });

  it('stays disconnected when the person disconnects it while a press runs', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read']);
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    let answer!: () => void;
    d.laptop.state.linksGate = new Promise<void>((resolve) => { answer = resolve; });
    await dusk.press('studio');
    await vi.waitFor(() => expect(d.laptop.state.calls).toContain('peerLinks.pairClient'), PATIENT);
    expect((await dusk.call('DELETE', '/studio')).status).toBe(200);
    answer();
    await dusk.environments.pressesEnded();
    await vi.waitFor(() => expect(d.laptop.openSessions()).toEqual([]), PATIENT);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await dusk.environment('studio')).toBeUndefined();
    // It can be connected again at any time.
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
  });

  it('leaves this device disconnected too, when the person disconnects it while a press on it runs', async () => {
    const d = await desk();
    stored(d.dbPath, d.laptop, ['orchestration:read'], { local: 'http://127.0.0.1:' + d.laptop.port });
    const dusk = await d.open();
    await dusk.until('laptop', 'read_only');
    d.laptop.state.sessionDelayMs = 400;
    await dusk.press('laptop');
    await vi.waitFor(() => expect(d.laptop.state.codesTried).toHaveLength(1), PATIENT);
    expect((await dusk.call('DELETE', '/laptop')).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(await dusk.environment('laptop')).toBeUndefined();
  });

  it('forgets that a press found it asleep once it answers again', async () => {
    const d = await desk();
    const studio = await standInT3('studio', cleanup);
    await d.net.lead(TAILSCALE, studio);
    stored(d.dbPath, studio, ['orchestration:read']);
    d.net.shut(TAILSCALE);
    const dusk = await d.open();
    await dusk.until('studio', 'asleep');
    await dusk.press('studio');
    await dusk.until('studio', 'asleep');
    d.net.open(TAILSCALE);
    await dusk.call('POST', '/studio/probe');
    await dusk.until('studio', 'read_only');
    expect(await dusk.stands('studio')).toMatchObject({ reason: 'It can be read, but not answered.', fix: 'link' });
  }, 15_000);

  it('says that a press got no answer from a machine that can be read all the same, and does not call it asleep', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE], { refuses: 'unreachable' });
    stored(d.dbPath, studio, ['orchestration:read']);
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    await dusk.press('studio');
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual(
      { state: 'read_only', route: 'tailscale', reason: 'It did not answer. Try again.', fix: 'press' }), PATIENT);
  });

  it('leaves no session in T3 when Dusk closes while a press runs', async () => {
    const d = await desk();
    await d.link('studio', [TAILSCALE]);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    d.laptop.state.linksGate = new Promise<void>(() => undefined);
    await dusk.press('studio');
    await vi.waitFor(() => expect(d.laptop.state.calls).toContain('peerLinks.pairClient'), PATIENT);
    expect(d.laptop.openSessions()).toHaveLength(1);
    await dusk.close();
    expect(d.laptop.openSessions()).toEqual([]);
  });
});

describe('The routes of one machine', () => {
  /** Runs the look at the route in use as often as the server does, until the machine uses this route. */
  const moves = async (dusk: Awaited<ReturnType<Awaited<ReturnType<typeof desk>>['open']>>, to: RouteKind) => {
    const timer = setInterval(() => void dusk.environments.watchRoutes(), 100);
    try {
      await vi.waitFor(async () => expect(await dusk.stands('studio')).toMatchObject({ state: 'connected', route: to }), PATIENT);
    } finally { clearInterval(timer); }
  };

  it('are the addresses T3 has for it, all on one session, and the best one that answers is used', async () => {
    const d = await desk();
    const studio = await d.link('studio', [CONNECT, LAN, TAILSCALE]);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    await vi.waitFor(async () => expect((await dusk.environment('studio'))?.routes.map((r) => [r.kind, r.origin, r.health])).toEqual([
      ['tailscale', TAILSCALE, 'healthy'], ['lan', LAN, 'healthy'], ['t3_connect', CONNECT, 'healthy']]), PATIENT);
    expect((await dusk.environment('studio'))?.activeRoute).toBe('tailscale');
    const sessions = new EnvironmentStore(dusk.store.db, d.dbPath);
    const [host] = sessions.list().filter((h) => h.id === 'studio');
    expect(new Set(host.routes.map((r) => sessions.session(host, r.kind).token))).toEqual(new Set([studio.auth.token]));
    expect(studio.state.codesTried).toHaveLength(1);
  });

  it('take over from each other one by one, and the best comes back', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE, LAN, CONNECT]);
    studio.state.sessionSeconds = 3600;
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('laptop', 'studio');
    await dusk.until('studio', 'connected');
    await vi.waitFor(async () => expect((await dusk.environment('studio'))?.routes.map((r) => r.health)).toEqual(['healthy', 'healthy', 'healthy']), PATIENT);
    const cards = async () => (await dusk.call('GET', '/feed')).body.cards.filter((c: MachineCard) => c.environmentId === 'studio').length;
    await vi.waitFor(async () => expect(await cards()).toBe(1), PATIENT);

    d.net.shut(TAILSCALE);
    await moves(dusk, 'lan');
    d.net.shut(LAN);
    await moves(dusk, 't3_connect');
    // The machine's thread stays, once, and takes a reply over the route in use.
    expect(await cards()).toBe(1);
    expect((await dusk.reply('studio')).status).toBe(200);
    expect(studio.state.sent).toHaveLength(1);

    d.net.open(TAILSCALE);
    d.net.open(LAN);
    // The server checks every route each fifteen seconds. Three good answers in a row bring the best one back.
    const now = Date.now.bind(Date);
    const passes = vi.spyOn(Date, 'now');
    for (let pass = 1; pass < 6 && (await dusk.environment('studio'))?.activeRoute !== 'tailscale'; pass++) {
      passes.mockImplementation(() => now() + pass * 15_000);
      await dusk.environments.checkLocal();
    }
    expect((await dusk.environment('studio'))?.activeRoute).toBe('tailscale');
    await dusk.until('studio', 'connected');
  }, 15_000);

  it('take the session that may reply, when an earlier build paired them one by one', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE, LAN]);
    // Pair gave Tailscale a session that only reads, and a pasted link gave the LAN one that may reply.
    const reads = studio.signIn(['orchestration:read']);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate'], { tailscale: TAILSCALE, lan: LAN }, { tailscale: reads });
    const dusk = await d.open();
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toMatchObject({ state: 'connected', route: 'tailscale' }), PATIENT);
    expect((await dusk.reply('studio')).status).toBe(200);
    expect([d.laptop.state.pairClientAsked, studio.state.codesTried]).toEqual([[], []]);
  });

  it('gain T3 Connect once the machine says its own address, and the account is kept nowhere', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    await d.net.lead(CONNECT, studio);
    studio.state.connect = { linked: true, cloudUserId: 'user_private', relayUrl: 'https://relay.example.net', tunnelHostname: new URL(CONNECT).hostname };
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await vi.waitFor(async () => expect((await dusk.environment('studio'))?.routes.map((r) => [r.kind, r.health])).toEqual([
      ['tailscale', 'healthy'], ['t3_connect', 'healthy']]), PATIENT);
    d.net.shut(TAILSCALE);
    await moves(dusk, 't3_connect');
    const kept = JSON.stringify([(await dusk.call('GET', '')).body, dusk.store.db.prepare('SELECT data FROM t3_environments').all()]);
    expect(kept).not.toMatch(/user_private|relay\.example/);
  });

  it('never include an address that only looks like T3 Connect, whoever names it', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    const lookAlike = CONNECT + '.example.net';
    await d.net.lead(lookAlike, studio);
    studio.state.connect = { linked: true, tunnelHostname: new URL(lookAlike).hostname };
    studio.state.endpoints = [{ kind: 'lan', httpBaseUrl: 'http://192.168.1.20:3773' }, { kind: 'tailnet', httpBaseUrl: lookAlike }];
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    await vi.waitFor(() => expect(studio.state.paths).toContain('/api/connect/link-state'), PATIENT);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await dusk.environment('studio'))?.routes.map((r) => r.kind)).toEqual(['tailscale']);
    expect([d.net.tried(lookAlike), d.net.tried('http://192.168.1.20:3773')]).toEqual([0, 0]);
  });
});

describe('Watching the route in use', () => {
  beforeEach(() => { Object.assign(ROUTE_BOUNDS, usual.route); });

  const machine = (kinds: RouteKind[], active: RouteKind): Environment => ({
    id: 'studio', name: 'Studio', kind: 'desktop', preferredRoute: null, activeRoute: active, enabled: true, localFallback: false, linkOut: 'app',
    addedAt: date, t3Version: null, switchedAt: 0, routes: kinds.map((kind) => ({ kind, origin: 'https://' + kind, latencyMs: null, mode: 'rpc',
      health: 'healthy', successes: 3, checkedAt: new Date().toISOString(), lastSuccessAt: null })) });
  const set = (host: Environment, silent: Set<RouteKind>) => {
    const asked: RouteKind[] = [];
    const answer = async (route: Route) => {
      asked.push(route.kind);
      if (silent.has(route.kind)) await new Promise(() => undefined);
    };
    return { asked, manager: new RouteManager(host, answer, () => undefined, 1000) };
  };

  it('asks a route that is slow once more, then moves within four seconds, and only to one that answers now', async () => {
    vi.useFakeTimers();
    const silent = new Set<RouteKind>(['tailscale']);
    const host = machine(['tailscale', 't3_connect'], 'tailscale');
    const { asked, manager } = set(host, silent);
    const watched = manager.watch();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(asked).toEqual(['tailscale', 'tailscale']);
    expect(host.activeRoute).toBe('tailscale');
    await vi.advanceTimersByTimeAsync(1_500);
    await watched;
    expect(host.activeRoute).toBe('t3_connect');

    // With nothing else that answers, the route in use stays: a busy T3 is slow everywhere.
    const alone = machine(['tailscale', 't3_connect'], 'tailscale');
    const second = set(alone, new Set(['tailscale', 't3_connect']));
    const again = second.manager.watch();
    await vi.advanceTimersByTimeAsync(6_000);
    await again;
    expect(alone.activeRoute).toBe('tailscale');
    expect(alone.routes.map((r) => r.health)).toEqual(['healthy', 'offline']);
  });

  it('leaves T3 Connect in reserve alone for a minute at a time, and asks nothing of a machine with one route', async () => {
    const host = machine(['tailscale', 't3_connect'], 'tailscale');
    const { asked, manager } = set(host, new Set());
    await manager.refresh();
    await manager.refresh();
    expect(asked).toEqual(['tailscale', 'tailscale']);
    host.routes[1].checkedAt = new Date(Date.now() - 61_000).toISOString();
    await manager.refresh();
    expect(asked.filter((kind) => kind === 't3_connect')).toHaveLength(1);

    const single = set(machine(['tailscale'], 'tailscale'), new Set());
    await single.manager.watch();
    expect(single.asked).toEqual([]);
  });

  it('does not spin between two routes that answer and whose connections both end at once', async () => {
    vi.useFakeTimers();
    const host = machine(['tailscale', 'lan'], 'tailscale');
    let asked = 0;
    const manager: RouteManager = new RouteManager(host, async () => { asked++; }, () => {
      // As a T3 does that says it is well and refuses every socket.
      const route = host.routes.find((r) => r.kind === host.activeRoute);
      if (route) setTimeout(() => { if (host.activeRoute === route.kind) manager.drop(route); }, 10);
    });
    manager.drop(host.routes[0]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(asked).toBeLessThanOrEqual(4);
    // They are checked again all the same, without the server's own pass.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked).toBeGreaterThan(2);
    manager.stop();
  });

  it('gives a better route a moment to answer before the first one that did is used', async () => {
    const host = machine(['tailscale', 't3_connect'], 'tailscale');
    host.activeRoute = null;
    for (const route of host.routes) { route.health = 'unknown'; route.successes = 0; }
    const manager = new RouteManager(host, (route) => new Promise((resolve) => { setTimeout(resolve, route.kind === 'tailscale' ? 120 : 5); }), () => undefined);
    await manager.refresh();
    expect(host.activeRoute).toBe('tailscale');
  });
});
