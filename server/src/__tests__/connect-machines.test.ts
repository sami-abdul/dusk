import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import { planCheckId } from '@dusk/shared/sorting';
import type { EnvironmentView, MachineConnection, QuietHoursConfig, SetupMap, SetupMapMachine } from '@dusk/shared/types';
import { SIGNED_OUT_UNSAVED } from '../access/asker.js';
import { SignIns } from '../access/sign-ins.js';
import type { Asked } from '../access/where-from.js';
import * as t3Links from '../adapters/t3-links.js';
import * as tailscale from '../adapters/tailscale.js';
import type { Store } from '../db.js';
import { createApp } from '../index.js';
import { isTier1PushWorthy } from '../services/push.js';
import { PRESS_BOUNDS } from '../t3-host/connector.js';
import { LinkAsker } from '../t3-host/pair-client.js';
import { ROUTE_BOUNDS, RouteManager, standby } from '../t3-host/route-manager.js';
import { offline, RpcClient } from '../t3-host/rpc-client.js';
import { EnvironmentStore } from '../t3-host/store.js';
import * as transport from '../t3-host/transport.js';
import { HostError, type AuthSession, type Environment, type Route, type RouteKind } from '../t3-host/types.js';
import { clientName } from '../this-computer.js';
import type { InboxCard } from '../types.js';
import { date, installCommand, networks, row, standInT3, WORKING_READER, type Link, type StandIn } from './stand-in-t3.js';
import { COMMAND, ENTRY, REFRESH, THREAD } from './t3-contract.js';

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
const usual = { route: { ...ROUTE_BOUNDS }, press: { ...PRESS_BOUNDS }, command: { ...t3Links.T3_COMMAND_BOUNDS } };
beforeEach(() => {
  Object.assign(ROUTE_BOUNDS, { answerMs: [400, 300] });
  Object.assign(PRESS_BOUNDS, { reachMs: 700 });
});
afterEach(() => {
  Object.assign(ROUTE_BOUNDS, usual.route);
  Object.assign(PRESS_BOUNDS, usual.press);
  Object.assign(t3Links.T3_COMMAND_BOUNDS, usual.command);
});

const TAILSCALE = 'https://studio.example.ts.net';
const CONNECT = 'https://prod-51d10a51d10a51d1.t3coderelay.com';
const LAN = 'https://studio.local:3773';
const PATIENT = { timeout: 8000, interval: 40 };
/** What a disconnect says when only the person can end this app's access in T3, whose entry there has this name. */
const revokeOn = (where: string, name = clientName()) =>
  `To end ${BRAND.name}'s access there too, open Settings, Sharing & access in T3 on ${where} and revoke every entry that says ${name}.`;
/** The same for a connection of an earlier version, which kept no name. */
const revokeOld = (where: string) =>
  `To end ${BRAND.name}'s access there too, open Settings, Sharing & access in T3 on ${where} and revoke ${BRAND.name}. ` +
  'It may stand there as Inbox, or under the name of the link it was connected with, such as t3 pair.';
const OLD_TOO = ` One from an earlier version may say ${BRAND.name}, Inbox, or the name of the link it was connected with, such as t3 pair.`;
/** What the row of a machine says that does not answer, and when only Tailscale leads there. */
const NO_ANSWER = 'Asleep, offline, or T3 is closed there. Check it, then try again.';
const ASLEEP = 'Asleep, offline, or T3 or Tailscale is off there. Check it, then try again.';
/** What a T3 that does not do what it is asked for says. */
const refusal = () => new HostError('T3 refused the request.', 502);
/** A promise that a test settles. */
const held = () => {
  let settle!: () => void;
  const until = new Promise<void>((resolve) => { settle = resolve; });
  return { until, settle };
};
/** Waits until T3 answered every question that a spy saw. */
const answered = ({ mock }: { mock: { calls: unknown[]; settledResults: unknown[] } }) => vi.waitFor(() => {
  expect(mock.calls).not.toHaveLength(0);
  expect(mock.settledResults).toHaveLength(mock.calls.length);
}, PATIENT);
/** Moves the clock on, and stops it there. */
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); };
/** A card as the feed of paired machines carries it. */
type MachineCard = InboxCard & { environmentId?: string };

/** A person's device: its T3, the `t3` command, the networks around it, and Dusk on it. */
async function desk() {
  const laptop = await standInT3('laptop', cleanup);
  laptop.state.label = 'Laptop';
  const root = mkdtempSync(path.join(os.tmpdir(), 'connect-machines-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'userdata');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'environment-id'), laptop.id);
  /** T3 on this device starts, and writes that down as T3 does. At a port that nothing listens on, it is closed. */
  const runs = (port = laptop.port) =>
    writeFileSync(path.join(dir, 'server-runtime.json'), JSON.stringify({ version: 1, pid: ++starts, port, startedAt: date }));
  let starts = 4_000;
  runs();
  const cli = path.join(root, 't3'), args = path.join(root, 'cli-args'), dbPath = path.join(root, 'inbox.sqlite');
  const reader = path.join(root, 't3-history');
  installCommand(laptop, cli, args);
  const net = networks(cleanup);
  const onTailscale = vi.spyOn(tailscale, 'tailscaleAddresses').mockReturnValue(new Set(['100.64.0.1']));
  const tailscaleCommand = vi.spyOn(tailscale, 'tailscaleBin').mockReturnValue('/usr/bin/tailscale');

  /** Another machine this T3 links to, at these addresses. */
  const link = async (id: string, urls: string[], more: Partial<Link> = {}) => {
    const other = await standInT3(id, cleanup);
    other.state.label = id[0].toUpperCase() + id.slice(1);
    for (const url of urls) if (!url.startsWith('http://127')) await net.lead(url, other);
    laptop.linkTo(other, urls, more);
    return other;
  };

  const open = async () => {
    const { app, store, sync, environments } = await createApp({ dbPath, disableTimer: true, uploadsDir: path.join(root, 'uploads'),
      configOverride: { t3DataDir: dir, t3CliBin: cli, t3HistoryBin: reader, t3EnvironmentId: laptop.id, apiToken: null } });
    let closed = false;
    const close = async () => { if (!closed) { closed = true; await app.close(); } };
    cleanup.push(close);
    /** Every code and session any of these T3s gave out. None may be in an answer to the page. */
    const secrets: string[][] = [laptop.secrets];
    const ask = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
      const res = await app.inject({ method, url, payload });
      for (const secret of secrets.flat()) expect(res.body.includes(secret)).toBe(false);
      expect(res.body).not.toContain('cli-token');
      return { status: res.statusCode, body: res.json() };
    };
    const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => ask(method, '/api/environments' + url, payload);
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
      return ask('POST', `/api/cards/${encodeURIComponent(card.id)}/reply`,
        { message: 'Blue', expectedAskMessageId: card.askMessageId, clientRequestId: randomUUID(), markDone: true });
    };
    return { app, store, sync, environments, close, secrets, call, map, machine, stands, press, until, environment, reply };
  };
  /** How often the command was asked for this, by its first words. */
  const ran = (what: string) => {
    let said = '';
    try { said = readFileSync(args, 'utf8').split('\n').join(' '); } catch { /* It never ran. */ }
    return said.split(what).length - 1;
  };
  /** Installs a history reader that reads, and leaves T3's database in its folder, so history shows while T3 is closed. */
  const readable = () => {
    writeFileSync(reader, WORKING_READER, { mode: 0o755 });
    writeFileSync(path.join(dir, 'statev2.sqlite'), '');
  };
  return { laptop, root, dir, dbPath, cli, args, net, link, open, ran, runs, readable, onTailscale, tailscaleCommand };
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
    expect(await dusk.map()).toEqual({ scannedAt: null, looking: false, tailscale: true, t3: 'ready', machines: [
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
    expect(await dusk.stands('studio')).toEqual({ state: 'asleep', route: null, reason: ASLEEP, fix: 'press' });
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
    later(31_000);
    expect((await dusk.map()).looking).toBe(false);
    expect(lists).toHaveBeenCalledTimes(2);
  });

  it.each([
    // It waits for words that never come, as on a computer where T3 needs longer than the limit.
    ['runs out of time', 'read -r never'],
    ['fails on the way', `printf 'T3 is starting. Try again.' >&2; exit 1`],
  ])('keeps looking when the command of T3 %s, and asks it again', async (_, does) => {
    Object.assign(t3Links.T3_COMMAND_BOUNDS, { listMs: 400 });
    const d = await desk();
    await d.link('studio', [TAILSCALE]);
    const command = readFileSync(d.cli, 'utf8');
    writeFileSync(d.cli, `#!/bin/sh\n${does}\n`);
    const lists = vi.spyOn(t3Links, 'listT3Links');
    const dusk = await d.open();
    expect(await dusk.map()).toMatchObject({ looking: true, machines: [{ environmentId: 'laptop' }] });
    await vi.waitFor(() => expect(lists.mock.settledResults[0].type).toBe('rejected'), PATIENT);
    expect((await dusk.map()).looking).toBe(true);
    expect(lists).toHaveBeenCalledTimes(1);

    Object.assign(t3Links.T3_COMMAND_BOUNDS, usual.command);
    writeFileSync(d.cli, command);
    later(11_000);
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
      looking: false, machines: [{ environmentId: 'laptop' }, { environmentId: 'studio' }],
    }), PATIENT);
    expect(lists).toHaveBeenCalledTimes(2);
  });

  it.each([
    // On Linux the command can be one that only a running T3 names, and T3 itself may be new here.
    ['when its command was not there while T3 was closed', 'refused'],
    ['when its command listed none a moment before the person linked one', 'asleep'],
  ])('waits for the links that T3 names once this device is connected, %s', async (_, closed) => {
    const d = await desk();
    const command = readFileSync(d.cli, 'utf8');
    d.runs(1024);
    if (closed === 'refused') rmSync(d.cli);
    const dusk = await d.open();
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
      looking: false, machines: [{ environmentId: 'laptop', connection: { state: closed } }],
    }), PATIENT);

    // T3 is open now and links to a machine. It asks that machine before it answers, over its interface and its command.
    await d.link('studio', [TAILSCALE]);
    writeFileSync(d.cli, command.replace("'environment list --json')", '$& read -r never;'), { mode: 0o755 });
    const answered = held();
    d.laptop.state.linksGate = answered.until;
    d.runs();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    expect(await dusk.map()).toMatchObject({ looking: true, machines: [{ environmentId: 'laptop' }] });
    answered.settle();
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
      looking: false, machines: [{ environmentId: 'laptop' }, { environmentId: 'studio', connection: { state: 'ready' } }],
    }), PATIENT);
  });

  it('keeps looking while T3 does not answer for its links, until its command lists them anew', async () => {
    const d = await desk();
    const command = readFileSync(d.cli, 'utf8');
    const lists = vi.spyOn(t3Links, 'listT3Links');
    vi.spyOn(RpcClient.prototype, 'peerLinks').mockRejectedValue(offline());
    d.runs(1024);
    const dusk = await d.open();
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({ looking: false, machines: [{ environmentId: 'laptop' }] }), PATIENT);

    // T3 is open now and links to a machine. The command connects this device, and does not get as far as the list.
    await d.link('studio', [TAILSCALE]);
    writeFileSync(d.cli, command.replace("'environment list --json')", '$& exit 1;'), { mode: 0o755 });
    d.runs();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await vi.waitFor(() => expect(lists.mock.settledResults.at(-1)?.type).toBe('rejected'), PATIENT);
    expect(await dusk.map()).toMatchObject({ looking: true, machines: [{ environmentId: 'laptop' }] });

    // After that it is gone. The last look may have started one more run, and the time moves on only after its end.
    rmSync(d.cli);
    await vi.waitFor(() => expect(lists.mock.settledResults).toHaveLength(lists.mock.calls.length), PATIENT);
    later(31_000);
    await vi.waitFor(async () => {
      expect((await dusk.map()).looking).toBe(true);
      expect(lists.mock.settledResults.at(-1)).toMatchObject({ type: 'fulfilled', value: null });
    }, PATIENT);
    expect((await dusk.map()).looking).toBe(true);

    writeFileSync(d.cli, command, { mode: 0o755 });
    vi.setSystemTime(Date.now() + 31_000);
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
      looking: false, machines: [{ environmentId: 'laptop' }, { environmentId: 'studio' }],
    }), PATIENT);
  });

  it('asks T3 again for its links after it was away, and waits for that answer', async () => {
    const d = await desk();
    const dusk = await d.open();
    await dusk.press('laptop');
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
      looking: false, machines: [{ environmentId: 'laptop', connection: { state: 'connected' } }],
    }), PATIENT);
    await d.link('studio', [TAILSCALE]);
    const answered = held();
    d.laptop.state.linksGate = answered.until;
    d.laptop.drop();
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
      looking: true, machines: [{ environmentId: 'laptop', connection: { state: 'connected' } }],
    }), PATIENT);
    answered.settle();
    const both = { looking: false, machines: [{ environmentId: 'laptop' }, { environmentId: 'studio' }] };
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject(both), PATIENT);

    // Once it said so, a later question that it does not answer takes nothing back.
    const asked = vi.spyOn(RpcClient.prototype, 'peerLinks').mockRejectedValue(offline());
    later(11_000);
    await dusk.map();
    await vi.waitFor(() => expect(asked.mock.settledResults.at(-1)?.type).toBe('rejected'), PATIENT);
    expect(await dusk.map()).toMatchObject(both);
  });

  it('takes the list of the command when T3 was away and does not answer for its links since', async () => {
    const d = await desk();
    const dusk = await d.open();
    await dusk.press('laptop');
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
      looking: false, machines: [{ environmentId: 'laptop', connection: { state: 'connected' } }],
    }), PATIENT);
    vi.spyOn(RpcClient.prototype, 'peerLinks').mockRejectedValue(offline());
    const lists = vi.spyOn(t3Links, 'listT3Links');
    const known = { looking: false, machines: ['laptop'] };
    const shown = async () => {
      const { looking, machines } = await dusk.map();
      return { looking, machines: machines.map((m) => m.environmentId) };
    };
    // The second time the command has only just run, and is asked again all the same.
    for (const id of ['studio', 'office']) {
      await d.link(id, [`https://${id}.example.ts.net`]);
      known.machines.push(id);
      d.laptop.drop();
      await vi.waitFor(async () => expect(await shown()).toEqual(known), PATIENT);
    }
    // A later question that the command cannot answer takes nothing back.
    rmSync(d.cli);
    later(31_000);
    await dusk.map();
    await vi.waitFor(() => expect(lists.mock.settledResults.at(-1)).toMatchObject({ type: 'fulfilled', value: null }), PATIENT);
    expect(await shown()).toEqual(known);
  });

  it.each([['a list', []], ['that it cannot list them', null]])('does not take %s from the command when it was asked before this device was connected', async (_, says) => {
    const d = await desk();
    const lists: ((links: [] | null) => void)[] = [];
    vi.spyOn(t3Links, 'listT3Links').mockImplementation(() => new Promise((resolve) => { lists.push(resolve); }));
    vi.spyOn(RpcClient.prototype, 'peerLinks').mockRejectedValue(refusal());
    const dusk = await d.open();
    await dusk.map();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    lists[0](says as [] | null);
    await vi.waitFor(async () => {
      expect((await dusk.map()).looking).toBe(true);
      expect(lists).toHaveLength(2);
    }, PATIENT);
    lists[1](says as [] | null);
    await vi.waitFor(async () => expect((await dusk.map()).looking).toBe(false), PATIENT);
  });

  it('waits for T3 at each new connection, whatever it refused before, when its command cannot list its links', async () => {
    const d = await desk();
    await d.link('studio', [TAILSCALE]);
    const lists = vi.spyOn(t3Links, 'listT3Links').mockResolvedValue(null);
    const refuses = vi.spyOn(RpcClient.prototype, 'peerLinks').mockRejectedValue(refusal());
    const dusk = await d.open();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({ looking: false, machines: [{ environmentId: 'laptop' }] }), PATIENT);

    // T3 was updated, and names them now.
    refuses.mockRestore();
    const answered = held();
    d.laptop.state.linksGate = answered.until;
    lists.mockClear();
    d.laptop.drop();
    await vi.waitFor(async () => {
      expect(await dusk.map()).toMatchObject({ looking: true, machines: [{ environmentId: 'laptop', connection: { state: 'connected' } }] });
      expect(lists).toHaveBeenCalled();
    }, PATIENT);
    expect((await dusk.map()).looking).toBe(true);
    answered.settle();
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
      looking: false, machines: [{ environmentId: 'laptop' }, { environmentId: 'studio' }],
    }), PATIENT);
  });

  describe.each([
    ['refuses to name its links', () => { vi.spyOn(RpcClient.prototype, 'peerLinks').mockRejectedValue(refusal()); }],
    ['does not offer to name its links', (laptop: StandIn) => { laptop.state.capabilities = {}; }],
  ])('with a T3 that %s', (_, make) => {
    it.each(['listed none', 'was not there'])('waits for what its command says once this device is connected, when it %s before', async (before) => {
      const d = await desk();
      make(d.laptop);
      const command = readFileSync(d.cli, 'utf8'), go = path.join(d.root, 'go');
      d.runs(1024);
      if (before === 'was not there') rmSync(d.cli);
      const dusk = await d.open();
      await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({ looking: false, machines: [{ environmentId: 'laptop' }] }), PATIENT);
      await d.link('studio', [TAILSCALE]);
      writeFileSync(d.cli, command.replace("'environment list --json')", `$& while [ ! -e '${go}' ]; do sleep 0.02; done;`), { mode: 0o755 });
      d.runs();
      await dusk.press('laptop');
      await dusk.until('laptop', 'connected');
      expect(await dusk.map()).toMatchObject({ looking: true, machines: [{ environmentId: 'laptop' }] });
      writeFileSync(go, '');
      await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({
        looking: false, machines: [{ environmentId: 'laptop' }, { environmentId: 'studio' }],
      }), PATIENT);
    });

    it('stops looking when its command cannot list them either', async () => {
      const d = await desk();
      make(d.laptop);
      vi.spyOn(t3Links, 'listT3Links').mockResolvedValue(null);
      const dusk = await d.open();
      await dusk.press('laptop');
      await dusk.until('laptop', 'connected');
      await vi.waitFor(async () => expect((await dusk.map()).looking).toBe(false), PATIENT);
    });
  });

  it('stops looking on a T3 from before it linked machines, whose command does not know the words', async () => {
    const d = await desk();
    // As T3 0.1.3 answers: its help, what is wrong, and a failure.
    writeFileSync(d.cli, `#!/bin/sh
printf 'DESCRIPTION\\n  Run the T3 Code server.\\n'
printf '\\nERROR\\n  Unrecognized flag: --json in command t3\\n' >&2
exit 1
`);
    const dusk = await d.open();
    await vi.waitFor(async () => expect(await dusk.map()).toMatchObject({ looking: false, machines: [{ environmentId: 'laptop' }] }), PATIENT);
  });

  it('says whether Tailscale is on here, for a look through it to find more', async () => {
    const d = await desk();
    const dusk = await d.open();
    expect((await dusk.map()).tailscale).toBe(true);
    d.onTailscale.mockReturnValue(new Set());
    expect((await dusk.map()).tailscale).toBe(false);
    d.onTailscale.mockReturnValue(new Set(['100.64.0.1']));
    d.tailscaleCommand.mockReturnValue(null);
    expect((await dusk.map()).tailscale).toBe(false);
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

  it('lists every machine T3 links to, however many, and one press asks for them all, ten at a time', async () => {
    const d = await desk();
    d.laptop.state.links = Array.from({ length: 120 }, (_, i) => (
      { environmentId: 'box-' + i, label: 'Box ' + i, status: 'reachable', access: 'full-access', urls: ['https://box-' + i + '.example.ts.net'] }));
    const dusk = await d.open();
    // T3's command lists them before this device is connected, and its interface after that.
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(121), PATIENT);
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await vi.waitFor(() => expect(d.laptop.state.calls).toContain('peerLinks.list'), PATIENT);
    const machines = (await dusk.map()).machines;
    expect(machines).toHaveLength(121);

    const code = LinkAsker.prototype.code;
    let asking = 0, most = 0;
    vi.spyOn(LinkAsker.prototype, 'code').mockImplementation(function (this: LinkAsker, ...args) {
      most = Math.max(most, ++asking);
      return code.apply(this, args).finally(() => { asking--; });
    });
    const { status, body } = await dusk.press(...machines.map((m) => m.environmentId));
    expect(status).toBe(200);
    expect(new Set((body as SetupMap).machines.map((m) => m.connection.state))).toEqual(new Set(['connected', 'connecting']));
    await vi.waitFor(async () => expect((await dusk.map()).machines.filter((m) => m.connection.state === 'asleep')).toHaveLength(120), PATIENT);
    expect(new Set(d.laptop.state.pairClientAsked).size).toBe(120);
    expect(most).toBe(10);
  }, 15_000);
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
    // Its Tailscale address never answered so far, and is taken once it does.
    expect(await dusk.stands('studio')).toEqual({ state: 'connected', route: 't3_connect', better: 'tailscale', reason: null, fix: null });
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

  it('says that an address leads over Tailscale when that does not run here, and tries it all the same', async () => {
    const d = await desk();
    const studio = await standInT3('studio', cleanup);
    const dusk = await d.open();
    const pair = () => dusk.call('POST', '/pair', { mode: 'direct', link: TAILSCALE + '/pair#token=' + studio.code });
    expect(await pair()).toEqual({ status: 502, body: { error: 'T3 did not answer. Check that the machine is on and T3 is open there, then try again.' } });
    d.onTailscale.mockReturnValue(new Set());
    const off = 'That address is on Tailscale, which does not run on this device. Turn it on or install it, then try again.';
    expect(await pair()).toEqual({ status: 503, body: { repeat: true,
      error: `${off} Or link that machine in T3 here, under Settings, Environments. That works over T3 Connect too.` } });
    // Without a T3 here nothing could link to it.
    rmSync(d.dir, { recursive: true });
    rmSync(d.cli);
    expect((await pair()).body.error).toBe(off);
    // The network leads there another way, and the machine proves itself over https.
    await d.net.lead(TAILSCALE, studio);
    expect((await pair()).status).toBe(200);
  });

  describe('on a home network that is not encrypted', () => {
    const HOME = 'http://192.168.1.20:3773', OTHER = 'http://192.168.1.21:3773';
    const asks = { status: 400, body: { unencrypted: true,
      error: 'Use an https, Tailscale or T3 Connect address. Plain http on a local network would show the code to others on it.' } };
    const linkTo = (origin: string, { code }: StandIn) => `${origin}/pair#token=${code}`;

    it('goes nowhere before the person says yes, and then to that one address, also after a restart', async () => {
      const d = await desk();
      const studio = await standInT3('studio', cleanup);
      for (const origin of [HOME, OTHER]) await d.net.lead(origin, studio);
      const first = await d.open();
      first.secrets.push(studio.secrets);
      const pair = (more: object) => first.call('POST', '/pair', { mode: 'direct', ...more });
      expect(await pair({ link: linkTo(HOME, studio) })).toEqual(asks);
      expect(await pair({ url: HOME, code: studio.code })).toEqual(asks);
      expect(d.net.tried(HOME)).toBe(0);
      expect(studio.state.paths).toEqual([]);

      expect((await pair({ link: linkTo(HOME, studio), unencrypted: true })).status).toBe(200);
      await first.until('studio', 'connected');
      expect((await first.environment('studio'))?.routes).toMatchObject([{ kind: 'lan', origin: HOME, unencrypted: true }]);
      // The next link asks again, for the same machine too.
      expect(await pair({ link: linkTo(OTHER, studio) })).toEqual(asks);
      await first.close();

      const next = await d.open();
      await next.until('studio', 'connected');
      expect((await next.reply('studio')).status).toBe(200);
      expect(d.net.tried(OTHER)).toBe(0);
    });

    it('goes to no other address of that kind which T3 names later, and forgets the yes with the address', async () => {
      const d = await desk();
      const studio = await standInT3('studio', cleanup);
      for (const origin of [HOME, OTHER, LAN]) await d.net.lead(origin, studio);
      const first = await d.open();
      await first.press('laptop');
      await first.until('laptop', 'connected');
      expect((await first.call('POST', '/pair', { mode: 'direct', link: linkTo(HOME, studio), unencrypted: true })).status).toBe(200);
      await first.until('studio', 'connected');
      await first.close();
      // It has another address now, and T3 here links to it.
      await d.net.lead(HOME, { port: 1 });
      d.laptop.linkTo(studio, [OTHER, LAN]);
      const next = await d.open();
      await next.until('studio', 'connected');
      const { routes } = (await next.environment('studio'))!;
      expect(routes).toMatchObject([{ kind: 'lan', origin: LAN }]);
      expect(routes[0]).not.toHaveProperty('unencrypted');
      expect(d.net.tried(OTHER)).toBe(0);
    });
  });

  describe('in a link that works only on the machine it was made on', () => {
    const CLOSED = 1024;
    const elsewhere = 'Link that machine in T3 here, under Settings, Environments, and it shows up by itself, also over T3 Connect.';
    const says = `This link only works on the machine it was made on. ${elsewhere}`;
    /** What the server answers to such a link, for a machine's row or for none. */
    const answer = async (dusk: Awaited<ReturnType<Awaited<ReturnType<typeof desk>>['open']>>, link: string, environmentId?: string) => {
      const { status, body } = await dusk.call('POST', '/pair', { mode: 'direct', link, environmentId });
      return [status, body.error];
    };

    it('goes nowhere: the answer says so and what helps, and T3 on this device never sees the code', async () => {
      const d = await desk();
      const studio = await d.link('studio', [TAILSCALE]);
      const dusk = await d.open();
      dusk.secrets.push(studio.secrets);
      await dusk.until('laptop', 'ready');
      const link = `${d.laptop.origin}/pair#token=${studio.code}`;
      expect(await answer(dusk, link)).toEqual([400, `${says} If it is this device's own, press Connect instead.`]);
      expect(await answer(dusk, link, 'studio')).toEqual([400, says]);

      const trade = held();
      d.laptop.state.tradeGate = trade.until;
      await dusk.press('laptop');
      expect(await answer(dusk, link)).toEqual([400, `${says} If it is this device's own: this device is connecting already, so wait a moment.`]);
      trade.settle();
      await dusk.until('laptop', 'connected');
      expect(await answer(dusk, link)).toEqual([400, says]);
      expect(await answer(dusk, link.replace('127.0.0.1', 'localhost'))).toEqual([400, says]);
      expect((await dusk.call('POST', '/pair', { mode: 'direct', url: d.laptop.origin, code: studio.code })).body)
        .toEqual({ error: `That address only works on the machine itself. ${elsewhere}` });
      // This device used the one code its own command made.
      expect([d.laptop.state.codesTried.length, d.laptop.state.codesTried.includes(link.split('=')[1])]).toEqual([1, false]);
      expect((await dusk.stands('laptop'))?.state).toBe('connected');
      await dusk.call('PATCH', '/laptop', { enabled: false });
      expect(await answer(dusk, link)).toEqual([400, `${says} If it is this device's own: Turned off in Machines.`]);
    });

    it('goes nowhere while one press gives this device what it lacks', async () => {
      const d = await desk();
      stored(d.dbPath, d.laptop, ['orchestration:read'], { local: d.laptop.origin });
      const dusk = await d.open();
      await dusk.until('laptop', 'read_only');
      expect(await answer(dusk, `${d.laptop.origin}/pair#token=WRNG2345CDEF`))
        .toEqual([400, `${says} If it is this device's own, press the button in its row instead.`]);
      expect(d.laptop.state.codesTried).toEqual([]);
    });

    it('goes to T3 on this device while only a link connects it, and a refusal then names both causes', async () => {
      const d = await desk();
      rmSync(d.cli);
      const dusk = await d.open();
      const link = (code: string) => `${d.laptop.origin}/pair#token=${code}`;
      const both = 'That pairing code is wrong, already used or too old, or it was made on another machine. ' +
        'Make a new one in T3 on this device, then try again.';
      expect(await answer(dusk, link('WRNG2345CDEF'))).toEqual([403, both]);
      expect(await answer(dusk, link('WRNG2345CDEF'), 'laptop')).toEqual([403, both]);
      // Another port is not this device's T3.
      expect(await answer(dusk, link('WRNG2345CDEF').replace(/:\d+/, ':3999'))).toEqual([400, says]);
      expect(await answer(dusk, link(d.laptop.code))).toEqual([200, undefined]);
      await dusk.until('laptop', 'connected');
    });

    it('goes to T3 on this device once a press there was refused, because nothing else is left then', async () => {
      const d = await desk();
      writeFileSync(d.cli, readFileSync(d.cli, 'utf8').replace("'auth pairing create')", '$& exit 1;'), { mode: 0o755 });
      const dusk = await d.open();
      await dusk.until('laptop', 'ready');
      const link = `${d.laptop.origin}/pair#token=${d.laptop.code}`;
      expect(await answer(dusk, link)).toEqual([400, `${says} If it is this device's own, press Connect instead.`]);
      await dusk.press('laptop');
      await dusk.until('laptop', 'refused');
      expect(await answer(dusk, link)).toEqual([200, undefined]);
      await dusk.until('laptop', 'connected');
    });

    it('goes nowhere either while T3 on this device is closed, or when there is none', async () => {
      const d = await desk();
      d.runs(CLOSED);
      const dusk = await d.open();
      const link = 'http://127.0.0.1:3773/pair#token=WRNG2345CDEF';
      expect(await answer(dusk, link)).toEqual([400,
        `${says} If it is this device's own: T3 Code is not running on this machine. Open T3 Code, then try again.`]);
      expect(await answer(dusk, link, 'laptop')).toEqual([404, 'T3 Code is not running on this machine. Open T3 Code, then try again.']);
      await dusk.close();

      rmSync(d.dir, { recursive: true });
      rmSync(d.cli);
      expect(await answer(await d.open(), link)).toEqual([400, 'This link only works on the machine it was made on. ' +
        'In T3 there, turn on Tailscale HTTPS under Settings, Sharing & access, and make a new link.']);
    });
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
    ['asleep', { asleep: true }, { state: 'asleep', reason: ASLEEP, fix: 'press' }],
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
      { state: 'refused', reason: `T3 has no address for it that ${BRAND.name} can use. Turn on T3 Connect there and link it again in T3, or turn on Tailscale on both machines and pair it with a link.`, fix: 'link' }],
  ];
  it.each(cases)('one %s', async (_name, { asleep, hereOff, hereOld, ...link }, expected) => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE], link);
    if (asleep) await studio.close();
    if (hereOff) d.laptop.state.linksOff = true;
    if (hereOld) d.laptop.state.capabilities = { peerLinks: true };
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

  describe('one that only Tailscale leads to, while Tailscale does not run here', () => {
    const says = (reason: string) => ({ state: 'asleep', route: null, reason, fix: 'press' });
    const ready = { state: 'ready', route: null, reason: null, fix: 'press' };
    const connecting = { state: 'connecting', route: null, reason: null, fix: null };
    const on = new Set(['100.64.0.1']);
    /** Connects this device without a press, whose end would ask T3 for its links as well. */
    const here = async (dusk: Awaited<ReturnType<Awaited<ReturnType<typeof desk>>['open']>>) => {
      expect((await dusk.call('POST', '/pair', { mode: 'local' })).status).toBe(200);
      await dusk.until('laptop', 'connected');
    };

    it('says to turn it on once, before a press and after it, and no longer than it is off', async () => {
      const d = await desk();
      await d.link('studio', [TAILSCALE], { status: 'unreachable', refuses: 'unreachable' });
      d.onTailscale.mockReturnValue(new Set());
      const asked = vi.spyOn(t3Links, 'listT3Links');
      const dusk = await d.open();
      await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
      const once = says('Turn on Tailscale once to connect Studio. After that, T3 Connect works too, if it is turned on there.');
      expect(await dusk.stands('studio')).toEqual(once);
      await dusk.press('studio');
      await vi.waitFor(async () => expect((await dusk.stands('studio'))?.state).not.toBe('connecting'), PATIENT);
      expect(await dusk.stands('studio')).toEqual(once);
      await answered(asked);
      // It is on now. T3 finds no answer at once, which says nothing yet: Tailscale still looks for its machines.
      d.onTailscale.mockReturnValue(on);
      expect(await dusk.stands('studio')).toEqual(ready);
      await answered(asked);
      expect(await dusk.stands('studio')).toEqual(ready);
      // Off again before that, so there is nothing to wait for.
      d.onTailscale.mockReturnValue(new Set());
      expect(await dusk.stands('studio')).toEqual(once);
      d.onTailscale.mockReturnValue(on);
      expect(await dusk.stands('studio')).toEqual(ready);
      await answered(asked);
      // It sleeps all the same, as T3 finds when it looks again a little later.
      later(20_000);
      await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual(says(ASLEEP)), PATIENT);
    });

    it('says where to get it when it is not on this device', async () => {
      const d = await desk();
      await d.link('studio', [TAILSCALE], { status: 'unreachable' });
      d.onTailscale.mockReturnValue(new Set());
      d.tailscaleCommand.mockReturnValue(null);
      const dusk = await d.open();
      await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
      expect(await dusk.stands('studio')).toEqual(says(
        'To connect Studio, install Tailscale from tailscale.com and sign in with the same account as on Studio. After that, T3 Connect works too, if it is turned on there.'));
    });

    it.each([
      ['/usr/bin/tailscale', 'Tailscale is off on this device. Turn it on to connect again.'],
      [null, 'Tailscale is not on this device. Install it from tailscale.com to connect again.'],
    ])('says the same of one that was connected before, and promises nothing more (%s)', async (command, reason) => {
      const d = await desk();
      const studio = await d.link('studio', [TAILSCALE], { status: 'unreachable' });
      stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate']);
      d.net.shut(TAILSCALE);
      d.onTailscale.mockReturnValue(new Set());
      d.tailscaleCommand.mockReturnValue(command);
      const dusk = await d.open();
      await dusk.until('studio', 'asleep');
      expect(await dusk.stands('studio')).toEqual(says(reason));
    });

    it('can be connected as soon as it is on, whatever T3 found before that', async () => {
      const d = await desk();
      await d.link('studio', [TAILSCALE], { status: 'unreachable' });
      d.onTailscale.mockReturnValue(new Set());
      const asked = vi.spyOn(RpcClient.prototype, 'peerLinks');
      const dusk = await d.open();
      await here(dusk);
      await answered(asked);
      await dusk.until('studio', 'asleep');

      // T3 is asked again at once, and takes its time.
      const looks = held();
      d.laptop.state.linksGate = looks.until;
      d.onTailscale.mockReturnValue(on);
      expect(await dusk.stands('studio')).toEqual(ready);
      await dusk.press('studio');
      await dusk.until('studio', 'connected');
      looks.settle();
    });

    it('is asked for every few seconds until Tailscale has found its machines, and then as seldom as before', async () => {
      const d = await desk();
      await d.link('studio', [TAILSCALE], { status: 'unreachable' });
      d.onTailscale.mockReturnValue(new Set());
      const asked = vi.spyOn(RpcClient.prototype, 'peerLinks');
      const dusk = await d.open();
      await here(dusk);
      await answered(asked);
      d.onTailscale.mockReturnValue(on);
      const times = asked.mock.calls.length;
      for (const [ms, more] of [[0, 1], [4_000, 2], [4_000, 3], [20_000, 4], [4_000, 4], [7_000, 5]]) {
        later(ms);
        await dusk.map();
        expect(asked).toHaveBeenCalledTimes(times + more);
        await answered(asked);
        expect(await dusk.stands('studio')).toEqual(more < 4 ? ready : says(ASLEEP));
      }
    });

    it('is asked for once more when that happens while T3 still answers the last question', async () => {
      const d = await desk();
      await d.link('studio', [TAILSCALE]);
      const asked = vi.spyOn(RpcClient.prototype, 'peerLinks');
      const dusk = await d.open();
      await here(dusk);
      await answered(asked);
      const looks = held();
      d.laptop.state.linksGate = looks.until;
      later(11_000);
      await dusk.map();
      const times = asked.mock.calls.length;
      d.laptop.state.links = d.laptop.state.links.map((link) => ({ ...link, status: 'unreachable' }));
      d.onTailscale.mockReturnValue(new Set());
      for (let twice = 0; twice < 2; twice++) await dusk.map();
      expect(asked).toHaveBeenCalledTimes(times);
      looks.settle();
      await dusk.until('studio', 'asleep');
      expect(asked).toHaveBeenCalledTimes(times + 1);
    });

    describe('and that is pressed while Tailscale still looks for it', () => {
      /** Dusk whose T3 was asked for a code of the machine a few times and has not reached it yet. */
      const pressed = async () => {
        Object.assign(PRESS_BOUNDS, { againMs: 20 });
        const d = await desk();
        const studio = await d.link('studio', [TAILSCALE], { status: 'unreachable', refuses: 'unreachable' });
        await d.link('mini', ['https://mini.example.ts.net']);
        d.onTailscale.mockReturnValue(new Set());
        const dusk = await d.open();
        await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(3), PATIENT);
        // Tailscale comes on while T3 waits for the machine.
        const looks = held();
        d.laptop.state.linksGate = looks.until;
        await dusk.press('studio');
        await vi.waitFor(() => expect(d.laptop.state.calls).toContain('peerLinks.pairClient'), PATIENT);
        d.onTailscale.mockReturnValue(on);
        looks.settle();
        await vi.waitFor(() => expect(d.laptop.state.pairClientAsked.length).toBeGreaterThan(2), PATIENT);
        expect(await dusk.stands('studio')).toEqual(connecting);
        /** Tailscale has found it, and its T3 pairs or says why not. */
        const found = (refuses?: Link['refuses']) => { d.laptop.state.links = d.laptop.state.links.map((link) => ({ ...link, refuses })); };
        return { d, studio, dusk, found };
      };

      it('connects with that press once Tailscale has found it', async () => {
        const { dusk, found } = await pressed();
        found();
        await dusk.until('studio', 'connected');
      });

      it('says at once why it cannot be connected when it answers', async () => {
        const { dusk, found } = await pressed();
        found('version');
        await dusk.until('studio', 'refused');
      });

      it('is handed one code and no other by itself, also when its answer to that is lost', async () => {
        const { d, studio, dusk, found } = await pressed();
        studio.state.tradeGate = held().until;
        found();
        await vi.waitFor(() => expect(studio.state.codesTried).toHaveLength(1), PATIENT);
        const times = d.laptop.state.pairClientAsked.length;
        await studio.close();
        await dusk.until('studio', 'ready');
        expect(d.laptop.state.pairClientAsked).toHaveLength(times);
      });

      it('lets the presses that wait for their turn go first between two tries', async () => {
        Object.assign(PRESS_BOUNDS, { atOnce: 1 });
        const { dusk } = await pressed();
        await dusk.press('mini');
        await dusk.until('mini', 'connected');
        expect(await dusk.stands('studio')).toEqual(connecting);
      });

      it('is asleep when it does not answer in all that time', async () => {
        const { dusk } = await pressed();
        later(21_000);
        await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual(says(ASLEEP)), PATIENT);
      });

      it('is not looked for any longer once Tailscale goes off again', async () => {
        const { d, dusk } = await pressed();
        d.onTailscale.mockReturnValue(new Set());
        await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual(
          says('Turn on Tailscale once to connect Studio. After that, T3 Connect works too, if it is turned on there.')), PATIENT);
      });

      it('is asked for no more when Dusk closes meanwhile', async () => {
        const { d, dusk } = await pressed();
        await dusk.close();
        const times = d.laptop.state.pairClientAsked.length;
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(d.laptop.state.pairClientAsked).toHaveLength(times);
      });
    });

    describe('and that was connected before', () => {
      /** Dusk with a machine that was connected over Tailscale, which has gone off here since. */
      const before = async () => {
        const d = await desk();
        const studio = await d.link('studio', [TAILSCALE], { status: 'unreachable' });
        stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate']);
        d.net.shut(TAILSCALE);
        d.onTailscale.mockReturnValue(new Set());
        const dusk = await d.open();
        await dusk.until('studio', 'asleep');
        expect(await dusk.stands('studio')).toEqual(says('Tailscale is off on this device. Turn it on to connect again.'));
        d.onTailscale.mockReturnValue(on);
        return { d, dusk };
      };

      it('is tried again at once when it comes on, also with no page open', async () => {
        const { d, dusk } = await before();
        d.net.open(TAILSCALE);
        await dusk.environments.watchRoutes();
        await vi.waitFor(async () => expect((await dusk.environment('studio'))?.connection).toMatchObject({ state: 'connected', route: 'tailscale' }), PATIENT);
      });

      it('is not blamed before Tailscale had the time to find it', async () => {
        const { d, dusk } = await before();
        const tried = d.net.tried(TAILSCALE);
        later(0);
        expect(await dusk.stands('studio')).toEqual(connecting);
        await vi.waitFor(() => expect(d.net.tried(TAILSCALE)).toBeGreaterThan(tried), PATIENT);
        later(19_000);
        expect(await dusk.stands('studio')).toEqual(connecting);
        later(1_500);
        expect(await dusk.stands('studio')).toEqual(says(ASLEEP));
      });
    });

    it.each(['command', 'interface'])('is asked for anew at once when Tailscale comes on or goes off, over the %s of T3', async (over) => {
      const d = await desk();
      const asked = over === 'command' ? vi.spyOn(t3Links, 'listT3Links') : vi.spyOn(RpcClient.prototype, 'peerLinks');
      const dusk = await d.open();
      if (over === 'interface') await here(dusk);
      await dusk.map();
      await answered(asked);
      const times = asked.mock.calls.length;
      await dusk.map();
      expect(asked).toHaveBeenCalledTimes(times);
      for (const [turn, addresses] of [new Set<string>(), on].entries()) {
        d.onTailscale.mockReturnValue(addresses);
        await dusk.map();
        await dusk.map();
        expect(asked).toHaveBeenCalledTimes(times + turn + 1);
        await answered(asked);
      }
    });
  });

  it('one that T3 here was asked about when it closed: it can be tried again, and nothing calls T3 too old', async () => {
    const d = await desk();
    await d.link('studio', [TAILSCALE]);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    d.laptop.state.linksGate = new Promise<void>(() => undefined);
    await dusk.press('studio');
    await vi.waitFor(() => expect(d.laptop.state.calls).toContain('peerLinks.pairClient'), PATIENT);
    await d.laptop.close();
    await vi.waitFor(async () => expect((await dusk.stands('studio'))?.state).not.toBe('connecting'), PATIENT);
    expect(await dusk.stands('studio')).toMatchObject({ reason: 'T3 on this device did not answer. Try again.', fix: 'press' });
  });

  it('one that also has a LAN address is asleep, whether or not Tailscale is on here', async () => {
    const d = await desk();
    await d.link('studio', [TAILSCALE, LAN], { status: 'unreachable' });
    d.onTailscale.mockReturnValue(new Set());
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    expect(await dusk.stands('studio')).toMatchObject({ state: 'asleep', reason: NO_ANSWER });
  });

  it('one on the home network alone, whatever Tailscale does here, and a press asks T3 for it once', async () => {
    const d = await desk();
    await d.link('studio', [LAN], { status: 'unreachable', refuses: 'unreachable' });
    d.onTailscale.mockReturnValue(new Set());
    const asked = vi.spyOn(t3Links, 'listT3Links');
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    const asleep = { state: 'asleep', route: null, reason: NO_ANSWER, fix: 'press' };
    expect(await dusk.stands('studio')).toEqual(asleep);
    d.onTailscale.mockReturnValue(new Set(['100.64.0.1']));
    expect(await dusk.stands('studio')).toEqual(asleep);
    await dusk.press('studio');
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual(asleep), PATIENT);
    expect(d.laptop.state.pairClientAsked).toEqual(['studio']);
    await answered(asked);
    expect(await dusk.stands('studio')).toEqual(asleep);
  });

  it.each([[['studio']], [['laptop', 'studio']]])('one that T3 here is too old for, and no longer once T3 here was updated, after one press on %j', async (ids) => {
    const d = await desk();
    await d.link('studio', [TAILSCALE]);
    d.laptop.state.capabilities = { peerLinks: true };
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press(...ids);
    for (const id of ids) await dusk.until(id, id === 'studio' ? 'refused' : 'connected');
    expect((await dusk.stands('studio'))?.reason).toMatch(/^T3 on this device is too old for this\./);
    d.laptop.state.capabilities = { peerLinks: true, linkClientPairing: true };
    d.runs();
    expect(await dusk.stands('studio')).toEqual({ state: 'ready', route: null, reason: null, fix: 'press' });
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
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

  it('one that refused keeps its reason when T3 then finds that it answers, and not when T3 finds it asleep', async () => {
    const d = await desk();
    await d.link('studio', [TAILSCALE], { status: 'unreachable', refuses: 'version' });
    const asked = vi.spyOn(t3Links, 'listT3Links');
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    const reason = 'Its T3 is too old for this. Update T3 on that machine, then try again.';
    const press = async () => {
      await dusk.press('studio');
      await vi.waitFor(async () => expect((await dusk.stands('studio'))?.reason).toBe(reason), PATIENT);
      await answered(asked);
    };
    /** What its row says once T3 looked again and found this. */
    const found = async (status: Link['status']) => {
      d.laptop.state.links = d.laptop.state.links.map((link) => ({ ...link, status }));
      const times = asked.mock.calls.length;
      later(31_000);
      await dusk.map();
      expect(asked).toHaveBeenCalledTimes(times + 1);
      await answered(asked);
      return (await dusk.stands('studio'))?.reason;
    };
    await press();
    expect(await found('reachable')).toBe(reason);
    await press();
    expect(await found('reachable')).toBe(reason);
    expect(await found('unreachable')).toBe(ASLEEP);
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

describe('This device, while only its history can be read', () => {
  const history = { state: 'history', route: null, reason: 'Its threads show, but cannot be answered yet. Open T3, then try again.', fix: 'press' };

  it('is not connected: a press leaves it waiting until T3 is open, and it waits again when T3 closes', async () => {
    const d = await desk();
    d.readable();
    d.runs(1024);
    const dusk = await d.open();
    expect(await dusk.stands('laptop')).toMatchObject({ state: 'asleep', fix: 'press' });
    for (let press = 0; press < 2; press++) {
      await dusk.press('laptop');
      await dusk.until('laptop', 'history');
      expect(await dusk.stands('laptop')).toEqual(history);
    }
    expect((await dusk.environment('laptop'))?.status).toBe('compatibility');

    d.runs();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await d.laptop.close();
    await dusk.until('laptop', 'history');
    expect(await dusk.stands('laptop')).toEqual(history);
  });

  it('goes by the name its person gave it on every screen, without the end that macOS adds', async () => {
    const d = await desk();
    d.readable();
    d.runs(1024);
    vi.spyOn(os, 'hostname').mockReturnValue('Danas-MacBook-Pro.local');
    const dusk = await d.open();
    const ask = async (method: 'GET' | 'POST', url: string) =>
      (await dusk.app.inject({ method, url, ...(method === 'POST' && { payload: { refresh: true } }) })).json();
    expect({
      list: (await dusk.machine('laptop'))?.label,
      threads: (await ask('POST', '/api/onboarding/scan-preview')).preview.machines[0].name,
      setup: (await ask('GET', '/api/onboarding/state')).state.environment.hostLabel,
      inbox: (await ask('GET', '/api/snapshot')).hostName,
    }).toEqual({ list: 'Danas-MacBook-Pro', threads: 'Danas-MacBook-Pro', setup: 'Danas-MacBook-Pro', inbox: 'Danas-MacBook-Pro' });
  });

  it('says what else keeps it from T3, such as a command that is gone', async () => {
    const d = await desk();
    d.readable();
    rmSync(d.cli);
    d.runs(1024);
    const dusk = await d.open();
    await dusk.press('laptop');
    await dusk.until('laptop', 'history');
    const { reason, fix } = (await dusk.stands('laptop'))!;
    expect(reason).not.toBe(history.reason);
    expect([reason, fix]).toEqual([expect.stringMatching(/command/i), 'press']);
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
    expect(await dusk.reply('studio')).toMatchObject({ status: 403,
      body: { error: 'My studio can be read, but not answered. Open Settings, Machines to allow replies.' } });
    expect(studio.state.sent).toEqual([]);

    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    // It is the same machine, under the name the person gave it.
    expect(await dusk.environment('studio')).toMatchObject({ name: 'My studio', linkedEnvironments: [] });
    expect((await dusk.reply('studio')).status).toBe(200);
    expect(studio.state.sent).toHaveLength(1);
  });

  it('says where the person allows replies when T3 gives a press reading alone, and a link made there puts it right', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    studio.state.codesAllow = ['orchestration:read'];
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await dusk.until('studio', 'read_only');
    const stuck = { state: 'read_only', route: 'tailscale', fix: 'link',
      reason: 'It can be read, but not answered. In its T3, create a pairing link with Standard permissions.' };
    expect(await dusk.stands('studio')).toEqual(stuck);
    const pair = () => dusk.call('POST', '/pair', { mode: 'direct', link: TAILSCALE + '/pair#token=' + studio.code });
    // A link with T3's "Read only" permissions changes nothing, and the answer says so.
    expect(await pair()).toMatchObject({ status: 200, body: { canReply: false } });
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toMatchObject({ state: 'read_only' }), PATIENT);
    studio.state.codesAllow = null;
    expect(await pair()).toMatchObject({ status: 200, body: { canReply: true } });
    await dusk.until('studio', 'connected');
    expect((await dusk.reply('studio')).status).toBe(200);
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
    const pressed = Date.now();
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    expect((await dusk.reply('studio')).status).toBe(200);
    // It counts as connected from then on, so what its agents asked in between alerts nobody.
    const { addedAt, firstAddedAt } = (await dusk.environment('studio'))!;
    expect(Date.parse(addedAt)).toBeGreaterThanOrEqual(pressed);
    // Their questions still have a card, so when it was connected first is kept.
    expect(firstAddedAt).toBe(date);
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

  it('is not paired again by a press while its thread list is on its way, which would start the list over', async () => {
    const d = await desk();
    Object.assign(PRESS_BOUNDS, { onlineMs: 200 });
    const dusk = await d.open();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    const { sockets } = d.laptop.state;
    // T3 starts again and needs longer for its list than a press waits.
    d.laptop.state.shellDelayMs = 1_200;
    d.laptop.drop();
    await vi.waitFor(() => expect(d.laptop.state.sockets).toBe(sockets + 1), PATIENT);
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    expect(d.laptop.state.sockets).toBe(sockets + 1);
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
    expect(await dusk.stands('studio')).toMatchObject({ fix: 'link',
      reason: 'It can be read, but not answered. In its T3, create a pairing link with Standard permissions.' });
    expect((await dusk.call('POST', '/pair', { mode: 'direct', link: TAILSCALE + '/pair#token=' + studio.code })).status).toBe(200);
    await dusk.until('studio', 'connected');
    expect((await dusk.reply('studio')).status).toBe(200);
  });

  it("gives this device's T3 back the session that a new one replaces", async () => {
    const d = await desk();
    stored(d.dbPath, d.laptop, ['orchestration:read'], { local: 'http://127.0.0.1:' + d.laptop.port });
    const before = d.laptop.auth;
    const dusk = await d.open();
    await dusk.until('laptop', 'read_only');
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await dusk.environments.pressesEnded();
    expect([d.laptop.knows(before), d.laptop.knows(d.laptop.auth)]).toEqual([false, true]);
    expect((await dusk.reply('laptop')).status).toBe(200);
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
    expect(await dusk.stands('studio')).toMatchObject({ reason: expect.stringMatching(/^It can be read, but not answered\./), fix: 'link' });
  }, 15_000);

  it('says that a machine sleeps, not that a press on it was refused while it was awake', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE], { refuses: 'refused' });
    stored(d.dbPath, studio, ['orchestration:read']);
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    await dusk.press('studio');
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toMatchObject(
      { state: 'read_only', reason: expect.stringMatching(/^Its T3 refused\./) }), PATIENT);
    d.net.shut(TAILSCALE);
    await dusk.call('POST', '/studio/probe');
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual(
      { state: 'asleep', route: null, reason: ASLEEP, fix: 'press' }), PATIENT);
  }, 15_000);

  it('says that a press got no answer from a machine that can be read all the same, until T3 finds that it answers, and does not call it asleep', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE], { status: 'unreachable', refuses: 'unreachable' });
    stored(d.dbPath, studio, ['orchestration:read']);
    const asked = vi.spyOn(t3Links, 'listT3Links');
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    await answered(asked);
    await dusk.press('studio');
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual(
      { state: 'read_only', route: 'tailscale', reason: 'It did not answer. Try again.', fix: 'press' }), PATIENT);
    await answered(asked);
    d.laptop.state.links = d.laptop.state.links.map((link) => ({ ...link, status: 'reachable' }));
    later(31_000);
    await vi.waitFor(async () => expect((await dusk.stands('studio'))?.reason).toBe('It can be read, but not answered.'), PATIENT);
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

describe('A machine that the person disconnects', () => {
  /** Long enough for a pairing that was not cut off to finish. */
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 300); });

  it.each(['open', 'closed'])('is let go by T3 on this device too, while that T3 is %s', async (now) => {
    const d = await desk();
    const dusk = await d.open();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    const given = d.laptop.auth;
    expect(d.laptop.knows(given)).toBe(true);
    if (now === 'closed') {
      await d.laptop.close();
      await dusk.until('laptop', 'asleep');
    }
    expect(await dusk.call('DELETE', '/laptop')).toEqual({ status: 200, body: { disconnected: true, note: null } });
    expect(d.laptop.knows(given)).toBe(false);
  });

  it('says where to end the access when T3 on this device could not be told', async () => {
    const d = await desk();
    const dusk = await d.open();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    writeFileSync(d.cli, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect((await dusk.call('DELETE', '/laptop')).body).toEqual({ disconnected: true, note: revokeOn('this device') });
    expect(await dusk.environment('laptop')).toBeUndefined();
  });

  it('says where to end the access on another machine, awake or not, and nothing once its T3 ended it', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    const mini = await d.link('mini', ['https://mini.example.ts.net']);
    const server = await d.link('server', ['https://server.example.ts.net']);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(4), PATIENT);
    await dusk.press('studio', 'mini', 'server');
    for (const id of ['studio', 'mini', 'server']) await dusk.until(id, 'connected');
    await mini.close();
    await dusk.until('mini', 'asleep');
    server.endSessions();
    await dusk.call('POST', '/server/probe');
    await dusk.until('server', 'refused');
    expect((await dusk.call('DELETE', '/studio')).body).toEqual({ disconnected: true, note: revokeOn('Studio') });
    expect((await dusk.call('DELETE', '/mini')).body).toEqual({ disconnected: true, note: revokeOn('Mini') });
    expect((await dusk.call('DELETE', '/server')).body).toEqual({ disconnected: true, note: null });
    // Its T3 was asked nothing it would refuse.
    expect(studio.state.paths.filter((asked) => asked.startsWith('/api/auth/clients'))).toEqual([]);
  }, 15_000);

  it("stands in T3's list under this app's name and this computer's, however it was connected, and that is what a disconnect says to look for", async () => {
    vi.spyOn(os, 'hostname').mockReturnValue('Danas-MacBook-Pro.local');
    const name = `${BRAND.name} on Danas-MacBook-Pro`;
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    // T3 here links to neither of these. One link was made on T3's page, without a label, the other with a command that gives it one.
    const [mini, server] = [await standInT3('mini', cleanup), await standInT3('server', cleanup)];
    const pasted = { mini: { host: mini, code: mini.code }, server: { host: server, code: server.makeCode(undefined, 't3 pair') } };
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('laptop', 'studio');
    for (const id of ['laptop', 'studio']) await dusk.until(id, 'connected');
    for (const [id, { host, code }] of Object.entries(pasted)) {
      host.state.label = id;
      await d.net.lead(`https://${id}.example.ts.net`, host);
      expect((await dusk.call('POST', '/pair', { mode: 'direct', link: `https://${id}.example.ts.net/pair#token=${code}` })).status).toBe(200);
    }
    // A name of the link wins over the one this app brings. Below it T3 shows what this app says it runs on.
    expect([d.laptop, studio, mini, server].map(({ auth }) => [auth.client.label, auth.client.os])).toEqual([
      [name, undefined], [`${name} · via Laptop`, undefined], [name, name], ['t3 pair', name],
    ]);

    // The computer got another name since. The entries keep the one they were made with.
    vi.mocked(os.hostname).mockReturnValue('Workshop');
    for (const [id, label] of [['studio', 'Studio'], ['mini', 'mini'], ['server', 'server']]) {
      expect((await dusk.call('DELETE', '/' + id)).body).toEqual({ disconnected: true, note: revokeOn(label, name) });
    }
    writeFileSync(d.cli, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect((await dusk.call('DELETE', '/laptop')).body).toEqual({ disconnected: true, note: revokeOn('this device', name) });
  });

  it('names both entries when a press ran on it after this computer got another name', async () => {
    vi.spyOn(os, 'hostname').mockReturnValue('Danas-MacBook-Pro');
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    studio.state.codesAllow = ['orchestration:read'];
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await dusk.until('studio', 'read_only');
    vi.mocked(os.hostname).mockReturnValue('Workshop');
    const { until, settle: answer } = held();
    studio.state.tradeGate = until;
    await dusk.press('studio');
    await vi.waitFor(() => expect(studio.state.codesTried).toHaveLength(2), PATIENT);
    expect((await dusk.call('DELETE', '/studio')).body.note)
      .toBe(revokeOn('Studio', `${BRAND.name} on Danas-MacBook-Pro or ${BRAND.name} on Workshop`));
    answer();
    await settle();
  });

  it('names an entry that a press just made by the name it was made with, while the press still looks whether it works', async () => {
    vi.spyOn(os, 'hostname').mockReturnValue('Laptop');
    const d = await desk();
    await d.link('studio', [TAILSCALE]);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await vi.waitFor(async () => expect(await dusk.environment('studio')).toBeDefined(), { ...PATIENT, interval: 5 });
    vi.mocked(os.hostname).mockReturnValue('Workshop');
    expect((await dusk.call('DELETE', '/studio')).body.note).toBe(revokeOn('Studio', `${BRAND.name} on Laptop`));
  });

  it('says which names an entry from an earlier version can have', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate']);
    const dusk = await d.open();
    await dusk.until('studio', 'connected');
    expect((await dusk.call('DELETE', '/studio')).body.note).toBe(revokeOld('My studio'));
  });

  it.each([
    ['both', revokeOn('My studio') + OLD_TOO],
    ['the older one once the person revoked the newer', revokeOld('My studio')],
    ['the newer one once the older is over', revokeOn('My studio')],
  ])('names what is left there of a connection that was put right with a press: %s', async (left, note) => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    studio.auth.expiresAt = Date.now() + 3600_000;
    stored(d.dbPath, studio, ['orchestration:read']);
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    if (left.startsWith('the older')) {
      studio.endSessions(studio.auth);
      await dusk.call('POST', '/studio/probe');
      await dusk.until('studio', 'refused');
    }
    if (left.startsWith('the newer')) later(2 * 3600_000);
    expect((await dusk.call('DELETE', '/studio')).body.note).toBe(note);
  });

  it.each(['', ', and it alone once the person revoked the one in use'])('names the entry of a link that gave less than it had, although it is not used%s', async (revoked) => {
    vi.spyOn(os, 'hostname').mockReturnValue('Laptop');
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    const used = studio.auth;
    vi.mocked(os.hostname).mockReturnValue('Workshop');
    const link = `${TAILSCALE}/pair#token=${studio.makeCode(['orchestration:read'])}`;
    expect((await dusk.call('POST', '/pair', { mode: 'direct', link })).body.canReply).toBe(true);
    if (revoked) {
      studio.endSessions(used);
      await dusk.call('POST', '/studio/probe');
      await dusk.until('studio', 'refused');
    }
    expect((await dusk.call('DELETE', '/studio')).body.note)
      .toBe(revokeOn('Studio', `${revoked ? '' : `${BRAND.name} on Laptop or `}${BRAND.name} on Workshop`));
  });

  it.each(['another route\'s session', 'a new address'])('names every entry also once the route that kept their names took %s', async (took) => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE, LAN]);
    const name = `${BRAND.name} on Laptop`, scopes = ['orchestration:read', 'orchestration:operate'];
    if (took === 'a new address') {
      const lan = { ...studio.auth, earlier: { [name]: Date.now() + 3600_000 } };
      stored(d.dbPath, studio, scopes, { tailscale: TAILSCALE, lan: 'https://earlier-name.local:3773' }, { lan });
    } else {
      stored(d.dbPath, studio, scopes, { tailscale: TAILSCALE, lan: LAN }, { tailscale: { ...studio.signIn(['orchestration:read']), name } });
    }
    const dusk = await d.open();
    const kept = new EnvironmentStore(dusk.store.db, d.dbPath);
    await vi.waitFor(async () => {
      // Setup looks at the machines, so T3's command says where they are.
      await dusk.map();
      await dusk.environments.checkLocal();
      const host = kept.list().find((h) => h.id === 'studio')!;
      expect(host.routes.map((r) => [r.origin, kept.session(host, r.kind).token])).toEqual([[TAILSCALE, studio.auth.token], [LAN, studio.auth.token]]);
    }, PATIENT);
    expect((await dusk.call('DELETE', '/studio')).body.note).toBe(revokeOn('My studio', name) + OLD_TOO);
  });

  it('names no entry the person revoked, also when it was to be used on an address that does not answer', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate'], { tailscale: TAILSCALE, lan: LAN });
    const dusk = await d.open();
    await dusk.until('studio', 'connected');
    studio.endSessions();
    await dusk.call('POST', '/studio/probe');
    await vi.waitFor(async () => expect((await dusk.environment('studio'))?.routes.map((r) => r.health)).toEqual(['unauthorized', 'offline']), PATIENT);
    expect((await dusk.call('DELETE', '/studio')).body.note).toBeNull();
  });

  it('gets no code when a press on it was still asking for one', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read']);
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    const { until, settle: answer } = held();
    d.laptop.state.linksGate = until;
    await dusk.press('studio');
    await vi.waitFor(() => expect(d.laptop.state.calls).toContain('peerLinks.pairClient'), PATIENT);
    expect((await dusk.call('DELETE', '/studio')).status).toBe(200);
    answer();
    await dusk.environments.pressesEnded();
    await settle();
    expect(studio.state.codesTried).toEqual([]);
    expect(await dusk.environment('studio')).toBeUndefined();
    // The session the press asked with is gone too, and the machine can be connected again at any time.
    expect(d.laptop.openSessions()).toEqual([]);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
  });

  it('stays disconnected when a press had handed in its code, and is told where that access ends', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    stored(d.dbPath, studio, ['orchestration:read', 'orchestration:operate']);
    const dusk = await d.open();
    await dusk.until('studio', 'connected');
    studio.endSessions();
    await dusk.call('POST', '/studio/probe');
    await dusk.until('studio', 'refused');
    const { until, settle: answer } = held();
    studio.state.tradeGate = until;
    await dusk.press('studio');
    await vi.waitFor(() => expect(studio.state.codesTried).toHaveLength(1), PATIENT);
    // The session it had is over. The one its T3 is making is not.
    expect((await dusk.call('DELETE', '/studio')).body.note).toBe(revokeOn('My studio'));
    answer();
    await settle();
    expect(await dusk.environment('studio')).toBeUndefined();
  });

  it.each(['T3 makes the session', 'the session is checked'])('leaves no session on this device when a press on it runs, while %s', async (when) => {
    const d = await desk();
    stored(d.dbPath, d.laptop, ['orchestration:read'], { local: 'http://127.0.0.1:' + d.laptop.port });
    const before = d.laptop.auth;
    const dusk = await d.open();
    await dusk.until('laptop', 'read_only');
    const { until, settle: answer } = held();
    if (when === 'T3 makes the session') d.laptop.state.tradeGate = until;
    else d.laptop.state.sessionDelayMs = 400;
    await dusk.press('laptop');
    await vi.waitFor(() => expect(d.laptop.auth).not.toBe(before), PATIENT);
    expect((await dusk.call('DELETE', '/laptop')).body).toEqual({ disconnected: true, note: null });
    answer();
    await vi.waitFor(() => expect(d.laptop.knows(d.laptop.auth)).toBe(false), PATIENT);
    expect(d.laptop.knows(before)).toBe(false);
    expect(await dusk.environment('laptop')).toBeUndefined();
  });

  it('is not paired again when a press was still looking at it', async () => {
    const d = await desk();
    stored(d.dbPath, d.laptop, ['orchestration:read'], { local: 'http://127.0.0.1:' + d.laptop.port });
    d.laptop.state.sessionDelayMs = 300;
    const dusk = await d.open();
    await dusk.press('laptop');
    expect((await dusk.call('DELETE', '/laptop')).status).toBe(200);
    await new Promise((resolve) => { setTimeout(resolve, 900); });
    expect([await dusk.environment('laptop'), d.laptop.state.codesTried, d.ran('auth pairing create')]).toEqual([undefined, [], 0]);
  });

  it("leaves no session on this device when the server's own check runs", async () => {
    const d = await desk();
    stored(d.dbPath, d.laptop, ['orchestration:read'], { local: 'http://127.0.0.1:' + d.laptop.port });
    // An install that synced before renews its own connection at the start.
    const db = new DatabaseSync(d.dbPath);
    db.exec("CREATE TABLE kv_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO kv_meta VALUES ('last_synced_at', '" + date + "')");
    db.close();
    d.laptop.endSessions();
    const before = d.laptop.auth;
    const { until, settle: answer } = held();
    d.laptop.state.tradeGate = until;
    const dusk = await d.open();
    await vi.waitFor(() => expect(d.laptop.auth).not.toBe(before), PATIENT);
    expect((await dusk.call('DELETE', '/laptop')).status).toBe(200);
    answer();
    await vi.waitFor(() => expect(d.laptop.knows(d.laptop.auth)).toBe(false), PATIENT);
    expect(await dusk.environment('laptop')).toBeUndefined();
  });

  it.each(['before its code is handed in', 'after it'])('stays disconnected when a pairing link was on its way to it, %s', async (when) => {
    const d = await desk();
    const studio = await standInT3('studio', cleanup);
    studio.state.label = 'Studio';
    await d.net.lead(TAILSCALE, studio);
    stored(d.dbPath, studio, ['orchestration:read']);
    const dusk = await d.open();
    await dusk.until('studio', 'read_only');
    const { until, settle: answer } = held();
    const early = when === 'before its code is handed in';
    if (early) d.net.shut(TAILSCALE);
    else studio.state.tradeGate = until;
    const tried = d.net.tried(TAILSCALE);
    const pairing = dusk.call('POST', '/pair', { mode: 'direct', link: TAILSCALE + '/pair#token=' + studio.code });
    await vi.waitFor(() => (early ? expect(d.net.tried(TAILSCALE)).toBeGreaterThan(tried) : expect(studio.state.codesTried).toHaveLength(1)), PATIENT);
    expect((await dusk.call('DELETE', '/studio')).status).toBe(200);
    if (early) d.net.open(TAILSCALE);
    answer();
    expect(await pairing).toEqual({ status: 409, body: { error: 'That machine was disconnected.' + (early ? '' : ' ' + revokeOn('Studio')) } });
    expect(studio.state.codesTried).toHaveLength(early ? 0 : 1);
    expect(await dusk.environment('studio')).toBeUndefined();
  });

  it.each(['before its code is handed in', 'after it'])('is not stored for a phone that is signed out while its pairing link is on the way, %s', async (when) => {
    const d = await desk();
    const studio = await standInT3('studio', cleanup);
    studio.state.label = 'Studio';
    await d.net.lead(TAILSCALE, studio);
    const dusk = await d.open();
    const signIns = new SignIns(dusk.store, '');
    const asked = { headers: {}, socket: {} } as Asked;
    const phone = signIns.make(asked, { device: 'iphone', browser: 'safari', tailscaleDevice: null });
    const { until, settle: answer } = held();
    const early = when === 'before its code is handed in';
    if (early) d.net.shut(TAILSCALE);
    else studio.state.tradeGate = until;
    const tried = d.net.tried(TAILSCALE);
    const pairing = dusk.app.inject({
      method: 'POST', url: '/api/environments/pair', payload: { mode: 'direct', link: TAILSCALE + '/pair#token=' + studio.code },
      headers: { cookie: signIns.cookie(phone.secret, asked) },
    }).then((res) => ({ status: res.statusCode, body: res.json() }));
    await vi.waitFor(() => (early ? expect(d.net.tried(TAILSCALE)).toBeGreaterThan(tried) : expect(studio.state.codesTried).toHaveLength(1)), PATIENT);
    signIns.end(phone.id);
    if (early) d.net.open(TAILSCALE);
    answer();
    expect(await pairing).toEqual({ status: 409, body: { error: SIGNED_OUT_UNSAVED + (early ? '' : ' ' + revokeOn('Studio')) } });
    expect(studio.state.codesTried).toHaveLength(early ? 0 : 1);
    expect(await dusk.environment('studio')).toBeUndefined();
  });
});

describe('The connection to another machine in its last days', () => {
  const DAY = 24 * 3600;
  const REPLIES = ['orchestration:read', 'orchestration:operate'];
  /**
   * This device and Studio on Dusk, with this many days left of the session that Studio's T3 gave. It gives the next one a
   * month. With `scopes` an earlier version paired Studio over Tailscale, for these rights. Else a press did. T3 here has
   * it at `urls`.
   */
  async function lastDays(days = 3, scopes?: string[], urls = [TAILSCALE], first?: (d: Awaited<ReturnType<typeof desk>>) => void) {
    const d = await desk();
    first?.(d);
    const studio = await d.link('studio', urls);
    await d.net.lead(TAILSCALE, studio);
    studio.state.sessionSeconds = days * DAY;
    if (scopes) {
      studio.auth.expiresAt = Date.now() + days * DAY * 1000;
      stored(d.dbPath, studio, scopes);
    }
    const dusk = await d.open();
    dusk.secrets.push(studio.secrets);
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('laptop', ...scopes ? [] : ['studio']);
    await dusk.until('laptop', 'connected');
    await dusk.until('studio', scopes?.length === 1 ? 'read_only' : 'connected');
    await dusk.environments.pressesEnded();
    // A press looks ten times a second whether its machine is connected. Until it saw that, the machine is left to it.
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    studio.state.sessionSeconds = 30 * DAY;
    const tried = studio.state.codesTried.length, sockets = studio.state.sockets;
    return {
      d, dusk, studio, first: studio.auth,
      /** What the server does every few seconds on its own. */
      pass: () => dusk.environments.checkLocal(),
      /** Nothing came of it: Studio's connection never broke, its row says the same, and a reply still goes out. */
      async goesOn() {
        expect(studio.state.sockets).toBe(sockets);
        expect(await dusk.stands('studio')).toEqual({ state: 'connected', route: 'tailscale', reason: null, fix: null });
        expect((await dusk.reply('studio')).status).toBe(200);
      },
      /** The codes that Studio's T3 was handed since. */
      codes: () => studio.state.codesTried.length - tried,
    };
  }
  type LastDays = Awaited<ReturnType<typeof lastDays>>;
  /** Does something once T3 here gave its next code, before that is used. */
  function onCode(then: () => unknown) {
    const code = LinkAsker.prototype.code;
    return vi.spyOn(LinkAsker.prototype, 'code').mockImplementationOnce(async function (this: LinkAsker, ...args) {
      const given = await code.apply(this, args);
      await then();
      return given;
    });
  }
  /** T3 there takes the next code and makes a session, and the connection breaks before its answer is here. */
  function loseAnswer() {
    const { exchange } = transport;
    vi.spyOn(transport, 'exchange').mockImplementationOnce(async (...args) => {
      await exchange(...args);
      throw new Error('socket hang up');
    });
  }

  it('gets a month more without a press or a word', async () => {
    const { dusk, studio, first, pass } = await lastDays();
    /** What the page shows of it, without the times. */
    const shows = async () => {
      const { cards } = (await dusk.call('GET', '/feed')).body;
      expect(cards).toHaveLength(2);
      return JSON.stringify([await dusk.stands('studio'), await dusk.environment('studio'), cards], (key, value) =>
        (['checkedAt', 'lastSuccessAt', 'latencyMs', 'successes', 'lastSyncedAt', 'switchedAt'].includes(key) ? undefined : value));
    };
    const before = await vi.waitFor(shows, PATIENT);
    await pass();
    expect(studio.auth.token).not.toBe(first.token);
    expect(studio.auth).toMatchObject({ scopes: first.scopes, client: first.client });
    await vi.waitFor(async () => expect(await shows()).toBe(before), PATIENT);
    expect((await dusk.reply('studio')).status).toBe(200);
  });

  it('needs the one before no more, asks for nothing else, and holds after a restart', async () => {
    const { d, dusk, studio, first, pass, codes } = await lastDays();
    await pass();
    await dusk.until('studio', 'connected');
    const { sockets } = studio.state;
    studio.endSessions(first);
    await pass();
    expect(await dusk.stands('studio')).toMatchObject({ state: 'connected' });
    expect([studio.state.sockets, codes()]).toEqual([sockets, 1]);
    await dusk.environments.pressesEnded();
    expect(d.laptop.openSessions()).toEqual([]);
    await dusk.close();
    await (await d.open()).until('studio', 'connected');
  });

  it.each([[8, 0], [6, 1]])('with %i days left asks for %i codes', async (days, asked) => {
    const { pass, codes } = await lastDays(days);
    await pass();
    expect(codes()).toBe(asked);
  });

  it.each([
    ['reading alone', REPLIES.slice(0, 1), 'read_only'],
    ['reading and replies, without the address of T3 Connect', REPLIES, 'connected'],
  ] as const)('may do afterwards what it could before: %s', async (_, scopes, state) => {
    const { dusk, studio, first, pass } = await lastDays(3, [...scopes]);
    const before = await dusk.stands('studio');
    await pass();
    expect(studio.auth.token).not.toBe(first.token);
    expect(studio.auth.scopes).toEqual(scopes);
    await dusk.until('studio', state);
    expect(await dusk.stands('studio')).toEqual(before);
  });

  it('is left as it is by a T3 that gives more than it was asked for', async () => {
    const { dusk, studio, first, pass, codes } = await lastDays(3, REPLIES.slice(0, 1));
    const { exchange } = transport;
    vi.spyOn(transport, 'exchange').mockImplementation((to, code, signal) => exchange(to, code, signal, REPLIES));
    await pass();
    expect([codes(), studio.auth.scopes]).toEqual([1, REPLIES]);
    studio.endSessions(studio.auth);
    await dusk.call('POST', '/studio/probe');
    expect(await dusk.stands('studio')).toMatchObject({ state: 'read_only' });
    expect(studio.knows(first)).toBe(true);
  });

  it('is left as it is by a T3 that gives a shorter one', async () => {
    const { studio, pass, codes, goesOn } = await lastDays();
    studio.state.sessionSeconds = 2 * DAY;
    await pass();
    expect(codes()).toBe(1);
    await goesOn();
  });

  const reply = async ({ dusk }: LastDays) => (await dusk.reply('studio')).status;
  // T3 there knows nothing of what this card asks, and says so once it is asked.
  const asking = { threadId: `@studio/${row.id}`, metadata: { environment: { environmentId: 'studio', environmentName: 'Studio', threadId: row.id, askId: 'ask' } } } as unknown as InboxCard;
  const took = (sent: Promise<unknown>) => sent.then(() => 200, (error: HostError) => error.status);
  it.each<[string, string, (all: LastDays) => Promise<number>, number]>([
    ['a reply whose thread is read first', THREAD, reply, 200],
    ['a reply that T3 there has', COMMAND, reply, 200],
    ['an answer to a question of T3', THREAD, ({ dusk }) => took(dusk.environments.answerQuestion(asking, { requestId: 'request', itemId: 'item', mark: 'mark', questions: [] }, {})), 409],
    ['an answer to a sign-in', ENTRY, ({ dusk }) => took(dusk.environments.answerSignIn(asking, { signInId: 'item', mark: 'mark', answer: { type: 'decline' } })), 409],
    ['a new thread', 'server.getConfig', async ({ dusk }) => (await dusk.app.inject({ method: 'POST', url: '/api/threads/start',
      payload: { environmentId: 'studio', projectId: 'project-1', message: 'Build the winter sale page.', clientRequestId: randomUUID() } })).statusCode, 200],
    ['a look at a plan', REFRESH, ({ dusk }) => dusk.sync.checkAgain(planCheckId('studio', 'provider')).then(() => 200), 200],
  ])('lets %s get its answer first', async (_, request, send, status) => {
    const all = await lastDays();
    const { dusk, studio, first, pass, codes } = all;
    const { until, settle } = held(), { sockets } = studio.state;
    const asked = () => studio.state.calls.filter((tag) => tag === request).length, before = asked();
    studio.state.gates = { [request]: until };
    const sent = send(all);
    await vi.waitFor(() => expect(asked()).toBeGreaterThan(before), PATIENT);
    const passed = pass();
    await vi.waitFor(() => expect(codes()).toBe(1), PATIENT);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    expect(studio.state.sockets).toBe(sockets);
    settle();
    expect(await sent).toBe(status);
    await passed;
    await dusk.until('studio', 'connected');
    expect(studio.state.sockets).toBe(sockets + 1);
    studio.endSessions(first);
    expect(await dusk.stands('studio')).toMatchObject({ state: 'connected' });
  });

  it('is not used when the person ends the one before while a reply is still on its way', async () => {
    const { dusk, studio, first, pass, codes } = await lastDays();
    studio.state.gates = { [COMMAND]: new Promise(() => undefined) };
    const reply = dusk.reply('studio');
    await vi.waitFor(() => expect(studio.state.sent).toHaveLength(1), PATIENT);
    const { verifySession } = transport;
    let waits = false;
    vi.spyOn(transport, 'verifySession').mockImplementation(async (to, session, signal) => {
      const scopes = await verifySession(to, session, signal);
      waits ||= codes() === 1 && session.token === first.token;
      return scopes;
    });
    const passed = pass();
    await vi.waitFor(() => expect(waits).toBe(true), PATIENT);
    studio.endSessions(first);
    await passed;
    expect((await reply).status).not.toBe(200);
    await dusk.until('studio', 'refused');
    expect((await dusk.call('DELETE', '/studio')).body.note).toBe(revokeOn('Studio'));
  });

  it.each<[string, (all: LastDays) => void]>([
    ['its answer never arrived', loseAnswer],
    ['it may do less', ({ studio }) => { studio.state.withheld = ['orchestration:operate']; }],
  ])('is named by a disconnect when nobody uses it, because %s', async (_, does) => {
    vi.spyOn(os, 'hostname').mockReturnValue('Laptop');
    const all = await lastDays();
    // The next one has the name this computer goes by now.
    vi.mocked(os.hostname).mockReturnValue('Workshop');
    does(all);
    await all.pass();
    expect(all.codes()).toBe(1);
    expect((await all.dusk.call('DELETE', '/studio')).body.note).toBe(revokeOn('Studio', `${BRAND.name} on Laptop or ${BRAND.name} on Workshop`));
  });

  it('counts at once at an address that refused the one before', async () => {
    vi.spyOn(os, 'hostname').mockReturnValue('Workshop');
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE, LAN]);
    // Tailscale and the LAN were paired one by one for reading alone, and T3 there ended the one on the LAN.
    const { token } = studio.signIn(['orchestration:read']);
    studio.endSessions({ token });
    studio.auth.expiresAt = Date.now() + 3 * DAY * 1000;
    stored(d.dbPath, studio, REPLIES.slice(0, 1), { tailscale: TAILSCALE, lan: LAN }, { lan: { ...studio.auth, token } });
    const dusk = await d.open();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await dusk.until('studio', 'read_only');
    const health = async () => Object.fromEntries((await dusk.environment('studio'))!.routes.map((route) => [route.kind, route.health]));
    await vi.waitFor(async () => expect(await health()).toEqual({ tailscale: 'healthy', lan: 'unauthorized' }), PATIENT);
    await dusk.environments.checkLocal();
    expect(studio.state.codesTried).toHaveLength(1);
    expect((await health()).lan).not.toBe('unauthorized');
    expect((await dusk.call('DELETE', '/studio')).body.note).toContain(`${BRAND.name} on Workshop`);
  });

  it('is named by a disconnect also when the person ended the one before while T3 there made it', async () => {
    const { dusk, studio, first, pass, codes } = await lastDays();
    const { until, settle } = held();
    studio.state.tradeGate = until;
    void vi.waitFor(() => expect(codes()).toBe(1), { ...PATIENT, interval: 5 }).then(() => { studio.endSessions(first); settle(); });
    await pass();
    await dusk.until('studio', 'refused');
    expect((await dusk.call('DELETE', '/studio')).body.note).toBe(revokeOn('Studio'));
  });

  it.each<[string, (studio: StandIn) => void]>([
    ['may do less', ({ state }) => { state.withheld = ['orchestration:operate']; }],
    ['is refused', (studio) => {
      const { until, settle } = held(), { auth } = studio;
      studio.state.tradeGate = until;
      void vi.waitFor(() => expect(studio.auth).not.toBe(auth), { ...PATIENT, interval: 5 }).then(() => { studio.endSessions(studio.auth); settle(); });
    }],
    ['never arrives', loseAnswer],
  ])('goes on as it was when the next one %s', async (_, does) => {
    const { studio, pass, codes, goesOn } = await lastDays();
    does(studio);
    await pass();
    expect(codes()).toBe(1);
    await goesOn();
  });

  it.each(['version', 'refused', 'unreachable', 'disabled'] as const)('goes on as it was when T3 here gives no code: %s', async (reason) => {
    const { d, pass, codes, goesOn } = await lastDays();
    if (reason === 'disabled') d.laptop.state.linksOff = true;
    else d.laptop.state.links[0].refuses = reason;
    await pass();
    expect(d.laptop.state.pairClientAsked).toHaveLength(2);
    expect(codes()).toBe(0);
    await goesOn();
    await d.laptop.state.linksGate;
    expect(d.laptop.openSessions()).toEqual([]);
  });

  it.each(['refused', 'unreachable'] as const)('is tried again an hour later when no code was handed over: %s', async (reason) => {
    const { d, dusk, studio, first, pass, codes } = await lastDays();
    d.laptop.state.links[0].refuses = reason;
    await pass();
    delete d.laptop.state.links[0].refuses;
    later(58 * 60_000);
    await pass();
    expect([d.laptop.state.pairClientAsked.length, codes()]).toEqual([2, 0]);
    later(3 * 60_000);
    await pass();
    expect([d.laptop.state.pairClientAsked.length, codes()]).toEqual([3, 1]);
    expect(studio.auth.token).not.toBe(first.token);
    await dusk.until('studio', 'connected');
  });

  it.each<[string, (all: LastDays) => unknown]>([
    ['code', ({ d }) => { d.laptop.state.links[0].refuses = 'refused'; }],
    ['check', ({ d }) => onCode(() => d.net.shut(TAILSCALE))],
    ['trade', loseAnswer],
    ['check', ({ studio }) => { studio.state.withheld = ['orchestration:operate']; }],
  ])('says in the log how far one came that failed, and not which machine it is: %s', async (step, does) => {
    const warned = vi.spyOn(console, 'warn').mockReturnValue();
    const all = await lastDays();
    does(all);
    await all.pass();
    expect(warned.mock.calls).toEqual([[`[machines] a connection was not renewed. It stopped at: ${step}`]]);
  });

  it('says nothing in the log when it worked, or when the person came in between', async () => {
    const warned = vi.spyOn(console, 'warn').mockReturnValue();
    const renewed = await lastDays();
    await renewed.pass();
    const cut = await lastDays();
    onCode(() => cut.dusk.call('DELETE', '/studio'));
    await cut.pass();
    expect([renewed.codes(), cut.codes(), warned.mock.calls]).toEqual([1, 0, []]);
  });

  it('is tried once a day after that machine took a code, because T3 there lists the session of each', async () => {
    const { pass, codes } = await lastDays();
    loseAnswer();
    await pass();
    later(23 * 3600_000);
    await pass();
    expect(codes()).toBe(1);
    later(2 * 3600_000);
    await pass();
    expect(codes()).toBe(2);
  });

  it('is asked for once while the server looks again and again', async () => {
    const { d, dusk, pass, codes } = await lastDays();
    const { until, settle } = held();
    onCode(() => until);
    const passed = pass();
    await vi.waitFor(() => expect(d.laptop.state.pairClientAsked).toHaveLength(2), PATIENT);
    await pass();
    expect(d.laptop.state.pairClientAsked).toHaveLength(2);
    settle();
    await passed;
    expect(codes()).toBe(1);
    await dusk.until('studio', 'connected');
  });

  it.each<[string, StandIn['state']['endpoints']]>([
    ['nobody names', []],
    ['only that machine itself names', [{ kind: 'lan', httpBaseUrl: LAN }]],
  ])('hands no code to an address that %s', async (_, endpoints) => {
    const d = await desk();
    const studio = await d.link('studio', ['https://sleeps.example.ts.net']);
    d.net.shut('https://sleeps.example.ts.net');
    await d.net.lead(LAN, studio);
    studio.state.endpoints = endpoints;
    studio.state.sessionSeconds = 3 * DAY;
    const dusk = await d.open();
    dusk.secrets.push(studio.secrets);
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    expect((await dusk.call('POST', '/pair', { mode: 'direct', link: LAN + '/pair#token=' + studio.code })).status).toBe(200);
    await dusk.until('studio', 'connected');
    await dusk.environments.checkLocal();
    expect([d.laptop.state.pairClientAsked, studio.state.codesTried.length]).toEqual([['studio'], 1]);
  });

  it.each([
    ['the address in use, also when T3 here has a better one', [TAILSCALE, LAN], 'lan'],
    ['one that T3 here has, when it does not have the one in use', [LAN], 'tailscale'],
  ] as const)('hands the code to %s', async (_, urls, route) => {
    const { dusk, studio, first, pass } = await lastDays(3, REPLIES, [...urls]);
    const uses = () => vi.waitFor(async () => expect(await dusk.stands('studio')).toMatchObject({ state: 'connected', route }), PATIENT);
    await vi.waitFor(async () => expect((await dusk.call('PATCH', '/studio', { preferredRoute: route })).status).toBe(200), PATIENT);
    await uses();
    const trade = vi.spyOn(transport, 'exchange');
    await pass();
    expect(trade.mock.calls.map(([to]) => to.origin)).toEqual([LAN]);
    studio.endSessions(first);
    await uses();
  });

  it('hands no code to anybody for a server that only says it is that machine', async () => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE]);
    const other = await standInT3('studio', cleanup);
    await d.net.lead(LAN, other);
    other.auth.expiresAt = Date.now() + 3 * DAY * 1000;
    stored(d.dbPath, other, REPLIES, { lan: LAN });
    const dusk = await d.open();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await dusk.until('studio', 'connected');
    await dusk.environments.checkLocal();
    expect([d.laptop.state.pairClientAsked, studio.state.codesTried, other.state.codesTried]).toEqual([['studio'], [], []]);
    expect(await dusk.stands('studio')).toMatchObject({ state: 'connected', route: 'lan' });
  });

  it.each<[string, (all: LastDays) => unknown, (d: LastDays['d']) => void]>([
    ['did not reach it when it last looked', async ({ d, dusk }) => {
      d.laptop.state.links[0].status = 'unreachable';
      await dusk.call('POST', '/probe-all');
    }, () => undefined],
    ['says no more than its name', () => undefined, (d) => {
      d.laptop.state.withheld = ['access:read'];
      writeFileSync(d.cli, readFileSync(d.cli, 'utf8').replace("'environment list --json')", '$& exit 1;'), { mode: 0o755 });
    }],
  ])('is asked for also when the list of T3 here %s', async (_, does, first) => {
    const all = await lastDays(3, REPLIES, [TAILSCALE], first);
    await does(all);
    await all.pass();
    expect(all.codes()).toBe(1);
    all.studio.endSessions(all.first);
    await all.dusk.until('studio', 'connected');
  });

  it('takes the place of the one before on every address', async () => {
    const { d, dusk, studio, first, pass } = await lastDays(3, undefined, [TAILSCALE, LAN]);
    const sessions = new EnvironmentStore(dusk.store.db, d.dbPath);
    const tokens = () => sessions.list().filter((host) => host.id === 'studio')
      .flatMap((host) => host.routes.map((route) => sessions.session(host, route.kind).token));
    await vi.waitFor(() => expect(tokens()).toEqual([first.token, first.token]), PATIENT);
    await pass();
    expect(studio.auth.token).not.toBe(first.token);
    expect(tokens()).toEqual([studio.auth.token, studio.auth.token]);
  });

  it.each([
    ['leaves an address the one it was paired with by itself, which allows more', 30, 'connected', 200],
    ['takes the place of one that allowed more and is over', -1, 'read_only', 403],
  ] as const)('%s', async (_, days, state, status) => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE, LAN]);
    const lan = { ...studio.signIn(REPLIES), expiresAt: Date.now() + days * DAY * 1000 };
    studio.auth.expiresAt = Date.now() + 3 * DAY * 1000;
    stored(d.dbPath, studio, REPLIES.slice(0, 1), { tailscale: TAILSCALE, lan: LAN }, { lan });
    d.net.shut(LAN);
    const dusk = await d.open();
    await dusk.press('laptop');
    await dusk.until('laptop', 'connected');
    await dusk.until('studio', 'read_only');
    await dusk.environments.checkLocal();
    expect(studio.state.codesTried).toHaveLength(1);
    d.net.open(LAN);
    await dusk.call('POST', '/studio/probe');
    await vi.waitFor(async () => expect((await dusk.environment('studio'))!.routes.map((route) => route.health)).toEqual(['healthy', 'healthy']), PATIENT);
    await dusk.until('studio', state);
    expect((await dusk.reply('studio')).status).toBe(status);
  });

  it('is used where the one before was, whatever T3 there first says that it may do', async () => {
    const { dusk, studio, first, pass } = await lastDays();
    const { exchange } = transport;
    vi.spyOn(transport, 'exchange').mockImplementationOnce(async (...args) => ({ ...await exchange(...args), scopes: REPLIES.slice(0, 1) }));
    await pass();
    studio.endSessions(first);
    await dusk.until('studio', 'connected');
  });

  it('lets the first list of its threads arrive, which would start over', async () => {
    const { dusk, studio, pass, codes } = await lastDays();
    const { until, settle } = held(), { sockets } = studio.state;
    studio.state.shellGate = until;
    studio.drop();
    await vi.waitFor(() => expect(studio.state.sockets).toBe(sockets + 1), PATIENT);
    await pass();
    expect([(await dusk.stands('studio'))?.state, codes()]).toEqual(['connecting', 0]);
    settle();
    await dusk.until('studio', 'connected');
    await pass();
    expect(codes()).toBe(1);
  });

  it('waits for a machine that sleeps, and gets it once that is awake', async () => {
    const { d, dusk, studio, pass, codes } = await lastDays();
    // Nothing listens there, as while the machine sleeps, and the connection breaks.
    await d.net.lead(TAILSCALE, { port: 1 });
    studio.drop();
    await dusk.until('studio', 'asleep');
    await pass();
    expect([d.laptop.state.pairClientAsked.length, codes()]).toEqual([1, 0]);
    await d.net.lead(TAILSCALE, studio);
    await dusk.call('POST', '/studio/probe');
    await dusk.until('studio', 'connected');
    await pass();
    expect(codes()).toBe(1);
    await dusk.until('studio', 'connected');
  });

  it('keeps the one it has when the machine falls asleep on the way', async () => {
    const { d, dusk, studio, first, pass, codes } = await lastDays();
    onCode(() => d.net.shut(TAILSCALE));
    await pass();
    d.net.open(TAILSCALE);
    await dusk.call('POST', '/studio/probe');
    await dusk.until('studio', 'connected');
    expect([codes(), studio.auth.token]).toEqual([0, first.token]);
  });

  it('hands neither a code nor the session to another machine that took over the address meanwhile', async () => {
    const { d, studio, first, pass, codes } = await lastDays();
    const stranger = await standInT3('stranger', cleanup);
    onCode(() => d.net.lead(TAILSCALE, stranger));
    await pass();
    expect(new Set(stranger.state.paths)).toEqual(new Set(['/.well-known/t3/environment']));
    expect([codes(), stranger.state.codesTried, studio.auth.token]).toEqual([0, [], first.token]);
  });

  it.each<[string, (all: LastDays) => Promise<void>]>([
    ['this device was disconnected', async ({ dusk }) => { await dusk.call('DELETE', '/laptop'); }],
    ['this device is turned off', async ({ dusk }) => { await dusk.call('PATCH', '/laptop', { enabled: false }); }],
    ['T3 is closed on this device', async ({ d, dusk }) => { d.runs(1024); await d.laptop.close(); await dusk.until('laptop', 'asleep'); }],
    ['T3 here links to it no more', async ({ d, dusk }) => { d.laptop.state.links = []; await dusk.call('POST', '/probe-all'); }],
    ['the link in T3 may do little', async ({ d, dusk }) => { d.laptop.state.links[0].access = 'read-only'; await dusk.call('POST', '/probe-all'); }],
    ['the link in T3 has ended', async ({ d, dusk }) => { d.laptop.state.links[0].status = 'expired'; await dusk.call('POST', '/probe-all'); }],
  ])('asks T3 for nothing while %s', async (_, does) => {
    const all = await lastDays();
    await does(all);
    await all.pass();
    expect([all.d.laptop.state.pairClientAsked.length, all.codes()]).toEqual([1, 0]);
    await all.goesOn();
  });

  it('that ran out comes back with a press alone', async () => {
    const { d, dusk, pass, codes } = await lastDays();
    d.net.shut(TAILSCALE);
    later(4 * DAY * 1000);
    d.net.open(TAILSCALE);
    await dusk.call('POST', '/studio/probe');
    await dusk.until('studio', 'refused');
    await pass();
    expect([d.laptop.state.pairClientAsked.length, codes()]).toEqual([1, 0]);
    expect(await dusk.stands('studio')).toEqual({ state: 'refused', route: null, reason: 'Its T3 ended this connection.', fix: 'press' });
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
  });

  it.each([
    ['before that', 0],
    ['before T3 there was handed the code', 0],
    ['while T3 there made the next one', 1],
  ])('that the person ended in T3 comes back with a press alone: %s', async (when, codesTried) => {
    const { d, dusk, studio, first, pass, codes } = await lastDays();
    const refused = { state: 'refused', route: null, reason: 'Its T3 ended this connection.', fix: 'press' };
    if (when === 'before that') {
      studio.endSessions(first);
      await dusk.until('studio', 'refused');
    } else if (codesTried) {
      const { until, settle } = held();
      studio.state.tradeGate = until;
      void vi.waitFor(() => expect(codes()).toBe(1), { ...PATIENT, interval: 5 }).then(() => { studio.endSessions(first); settle(); });
    } else onCode(() => studio.endSessions(first));
    await pass();
    await vi.waitFor(async () => expect(await dusk.stands('studio')).toEqual(refused), PATIENT);
    // Not half a day later either, and not after a restart.
    later(13 * 3600_000);
    await pass();
    await dusk.close();
    const again = await d.open();
    await again.until('laptop', 'connected');
    await again.environments.checkLocal();
    await again.until('studio', 'refused');
    expect(codes()).toBe(codesTried);
    studio.state.tradeGate = null;
    await again.press('studio');
    await again.until('studio', 'connected');
  });

  it.each([
    ['T3 here is asked', 0],
    ['T3 there makes the next one', 1],
    ['T3 there says once more that it takes this one', 1],
  ])('stays disconnected when the person disconnects it while %s', async (when, handedIn) => {
    vi.spyOn(os, 'hostname').mockReturnValue('Laptop');
    const { d, dusk, studio, pass, codes } = await lastDays();
    // The next one has the name this computer goes by now.
    vi.mocked(os.hostname).mockReturnValue('Workshop');
    const notes: string[] = [];
    const disconnect = async () => { notes.push((await dusk.call('DELETE', '/studio')).body.note); };
    if (!handedIn) onCode(disconnect);
    else if (when.endsWith('the next one')) {
      const { until, settle } = held();
      studio.state.tradeGate = until;
      void vi.waitFor(() => expect(codes()).toBe(1), { ...PATIENT, interval: 5 }).then(disconnect).finally(settle);
    } else {
      const { verifySession } = transport;
      vi.spyOn(transport, 'verifySession').mockImplementation(async (to, session, signal) => {
        const scopes = await verifySession(to, session, signal);
        if (codes() && session.token !== studio.auth.token && !notes.length) await disconnect();
        return scopes;
      });
    }
    await pass();
    const laptop = `${BRAND.name} on Laptop`;
    expect(notes).toEqual([revokeOn('Studio', handedIn ? `${laptop} or ${BRAND.name} on Workshop` : laptop)]);
    expect(codes()).toBe(handedIn);
    await pass();
    expect(await dusk.environment('studio')).toBeUndefined();
    await dusk.close();
    expect(await (await d.open()).environment('studio')).toBeUndefined();
  });

  it('stays turned off when the person turns the machine off meanwhile', async () => {
    const { dusk, studio, pass } = await lastDays();
    onCode(() => dusk.call('PATCH', '/studio', { enabled: false }));
    const { sockets } = studio.state;
    await pass();
    expect(await dusk.stands('studio')).toMatchObject({ state: 'off' });
    expect(studio.state.sockets).toBe(sockets);
    await dusk.call('PATCH', '/studio', { enabled: true });
    await dusk.until('studio', 'connected');
  });

  it('gives way to a press that allows replies', async () => {
    const { d, dusk, studio, pass, codes } = await lastDays(3, REPLIES.slice(0, 1));
    const { until, settle: go } = held();
    onCode(() => until);
    const passed = pass();
    await vi.waitFor(() => expect(d.laptop.state.pairClientAsked).toHaveLength(1), PATIENT);
    await dusk.press('studio');
    await dusk.until('studio', 'connected');
    go();
    await passed;
    expect([codes(), studio.auth.scopes]).toEqual([1, [...REPLIES, 'relay:read']]);
    await dusk.until('studio', 'connected');
  });

  it('is left to a press that runs', async () => {
    const { d, dusk, pass, codes } = await lastDays(3, REPLIES.slice(0, 1));
    const { until, settle } = held();
    onCode(() => until);
    await dusk.press('studio');
    await vi.waitFor(() => expect(d.laptop.state.pairClientAsked).toHaveLength(1), PATIENT);
    await pass();
    expect([d.laptop.state.pairClientAsked.length, codes()]).toEqual([1, 0]);
    settle();
    await dusk.until('studio', 'connected');
    expect(codes()).toBe(1);
  });

  it('is listed twice by T3 there until the one before is over, and a disconnect names both', async () => {
    vi.spyOn(os, 'hostname').mockReturnValue('Laptop');
    const { dusk, pass } = await lastDays();
    vi.mocked(os.hostname).mockReturnValue('Workshop');
    await pass();
    await dusk.until('studio', 'connected');
    expect((await dusk.call('DELETE', '/studio')).body.note).toBe(revokeOn('Studio', `${BRAND.name} on Workshop or ${BRAND.name} on Laptop`));
  });

  it('is named by a disconnect no longer than T3 there lists it', async () => {
    const { dusk, studio, pass } = await lastDays();
    await pass();
    await dusk.until('studio', 'connected');
    // The one before is over by itself, and the person ends this one.
    later(4 * DAY * 1000);
    studio.endSessions();
    await dusk.until('studio', 'refused');
    expect((await dusk.call('DELETE', '/studio')).body.note).toBeNull();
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
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press('laptop', 'studio');
    await dusk.until('studio', 'connected');
    await vi.waitFor(async () => expect((await dusk.environment('studio'))?.routes.map((r) => r.health)).toEqual(['healthy', 'healthy', 'healthy']), PATIENT);
    const cards = async () => (await dusk.call('GET', '/feed')).body.cards.filter((c: MachineCard) => c.environmentId === 'studio').length;
    await vi.waitFor(async () => expect(await cards()).toBe(1), PATIENT);
    /** What its row says: the route in use, those that would take over, and the one it switches to. */
    const shows = (route: RouteKind, more: Pick<MachineConnection, 'reserve' | 'better'>) => vi.waitFor(async () =>
      expect(await dusk.stands('studio')).toEqual({ state: 'connected', route, ...more, reason: null, fix: null }), PATIENT);
    await shows('tailscale', { reserve: ['lan', 't3_connect'] });

    d.net.shut(TAILSCALE);
    await moves(dusk, 'lan');
    await shows('lan', { reserve: ['t3_connect'], better: 'tailscale' });
    d.net.shut(LAN);
    await moves(dusk, 't3_connect');
    await shows('t3_connect', { better: 'tailscale' });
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
    await shows('tailscale', { reserve: ['lan', 't3_connect'] });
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

  it('names what takes over and which better route it switches to, one that answers first, in the order the person wants', () => {
    const all = ['tailscale', 'lan', 't3_connect'] as const;
    const host = machine([...all], 'tailscale');
    const stands = (known: readonly RouteKind[] = all) => standby(host, new Set(known));
    expect(stands()).toEqual({ reserve: ['lan', 't3_connect'] });
    // The one it switches to in a moment is also the first to take over until then.
    host.preferredRoute = 't3_connect';
    expect(stands()).toEqual({ reserve: ['t3_connect', 'lan'], better: 't3_connect' });
    host.preferredRoute = null;
    host.activeRoute = 't3_connect';
    host.routes[0].health = 'offline';
    expect(stands()).toEqual({ reserve: ['lan'], better: 'lan' });
    host.activeRoute = 'lan';
    expect(stands()).toEqual({ reserve: ['t3_connect'], better: 'tailscale' });
    host.routes[2].health = 'offline';
    expect(stands()).toEqual({ better: 'tailscale' });
    // T3 takes the pairing no more there, so it switches to nothing.
    host.routes[0].health = 'unauthorized';
    expect(stands()).toEqual({});
    // An address that never answered is no route yet. It is the better one all the same, and nothing in reserve.
    host.routes = host.routes.slice(1, 2);
    expect(stands()).toEqual({ better: 'tailscale' });
    expect(stands(['lan', 't3_connect'])).toEqual({});
    host.activeRoute = null;
    expect(stands()).toEqual({});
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

describe('A machine that T3 links to and that was left out', () => {
  /** This device is connected and setup is over, with these links in T3. */
  const settled = async (status: string, connected = ['laptop']) => {
    const d = await desk();
    const studio = await d.link('studio', [TAILSCALE], { status });
    const dusk = await d.open();
    await vi.waitFor(async () => expect((await dusk.map()).machines).toHaveLength(2), PATIENT);
    await dusk.press(...connected);
    for (const id of connected) await dusk.until(id, 'connected');
    const finish = async (how: { skipped?: true } = {}) => {
      const { state } = (await dusk.app.inject({ method: 'GET', url: '/api/onboarding/state' })).json();
      const res = await dusk.app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: state.version, ...how } });
      expect(res.statusCode).toBe(200);
    };
    return { d, studio, dusk, finish };
  };
  /** The next look at T3's links, once T3 says this of the machine. */
  const look = async (d: Awaited<ReturnType<typeof desk>>, dusk: Awaited<ReturnType<typeof d.open>>, status?: string) => {
    if (status) d.laptop.state.links = d.laptop.state.links.map((link) => ({ ...link, status }));
    const asked = vi.spyOn(RpcClient.prototype, 'peerLinks');
    await dusk.call('POST', '/probe-all');
    await answered(asked);
    asked.mockRestore();
    await dusk.environments.checkLocal();
  };
  const offers = ({ store }: { store: Store }) => store.listCards().filter((card) => card.metadata.checkId === 'connect-machine')
    .map(({ status, resolutionNote }) => [status, resolutionNote]);
  /** What a person does with the open card. */
  const put = async (dusk: Awaited<ReturnType<Awaited<ReturnType<typeof desk>>['open']>>, payload: object) => {
    const { id } = dusk.store.listCards('open').find((card) => card.metadata.checkId === 'connect-machine')!;
    expect((await dusk.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(id)}/status`, payload })).statusCode).toBe(200);
  };
  const done = { status: 'done', note: 'marked_done_in_inbox' };

  it('is named in the inbox once it can be reached, quietly and with the press that connects it, and the card then closes', async () => {
    const { d, studio, dusk, finish } = await settled('unreachable');
    await finish();
    await look(d, dusk);
    expect(offers(dusk)).toEqual([]);
    // Tailscale came on a moment ago, so nobody knows yet whether it answers.
    for (const addresses of [[], ['100.64.0.1']]) {
      d.onTailscale.mockReturnValue(new Set(addresses));
      expect((await dusk.stands('studio'))?.state).toBe(addresses.length ? 'ready' : 'asleep');
    }
    await dusk.environments.checkLocal();
    expect(offers(dusk)).toEqual([]);

    await look(d, dusk, 'reachable');
    const [card, ...more] = dusk.store.listCards('open').filter((one) => one.source === 'health');
    expect(more).toEqual([]);
    expect(card).toMatchObject({ title: 'Studio can be connected', sender: 'Studio', priority: 'low',
      metadata: { alert: { fix: { text: 'Connect', to: 'connect', machine: 'studio' } } } });
    expect(card.body).toBe('Your T3 links to it, but its threads are not in this inbox yet. Connect it to see what waits for you there.' +
      `\n\nIf you do not want it here, press Close. ${BRAND.name} does not ask again.`);
    expect(isTier1PushWorthy(card, new Date(), { enabled: false } as QuietHoursConfig).shouldSend).toBe(false);
    // It sleeps again, and the card stays with its press.
    await look(d, dusk, 'unreachable');
    expect(offers(dusk)).toEqual([['open', null]]);

    // The press gave reading alone, so the card stays and holds what helps.
    await look(d, dusk, 'reachable');
    studio.state.codesAllow = ['orchestration:read'];
    await dusk.press('studio');
    await dusk.until('studio', 'read_only');
    await dusk.environments.pressesEnded();
    expect(offers(dusk)).toEqual([['open', null]]);
    studio.state.codesAllow = null;

    // Connected from Connections instead, while the card was put off.
    await put(dusk, { status: 'snoozed', snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() });
    await dusk.press('studio');
    await vi.waitFor(() => expect(offers(dusk)).toEqual([['done', 'machine_connected']]), PATIENT);
    expect((await dusk.stands('studio'))?.state).toBe('connected');
  });

  it('is named also when the person left setup with Skip', async () => {
    const { d, dusk, finish } = await settled('reachable');
    await look(d, dusk);
    expect(offers(dusk)).toEqual([]);
    await finish({ skipped: true });
    await look(d, dusk);
    expect(offers(dusk)).toEqual([['open', null]]);
  });

  it('is not named again once the person is done with it, also after a restart and when the card is long deleted', async () => {
    const { d, dusk, finish } = await settled('reachable');
    await finish();
    await look(d, dusk);
    await put(dusk, done);
    await look(d, dusk, 'unreachable');
    await look(d, dusk, 'reachable');
    expect(offers(dusk)).toEqual([['done', 'marked_done_in_inbox']]);
    dusk.store.db.prepare('DELETE FROM cards').run();
    await dusk.close();

    const again = await d.open();
    await again.until('laptop', 'connected');
    await look(d, again);
    expect(offers(again)).toEqual([]);
  });

  it('is named by its card alone after setup, and not at all when the person took it out or only a link connects it', async () => {
    const { d, dusk, finish } = await settled('reachable', ['laptop', 'studio']);
    await d.link('mini', ['https://mini.example.ts.net'], { access: 'approval-required' });
    expect((await dusk.call('DELETE', '/studio')).status).toBe(200);
    await d.link('attic', ['https://attic.example.ts.net']);
    await look(d, dusk);
    expect((await dusk.map()).machines.map((m) => [m.environmentId, m.connection.state])).toEqual(
      [['laptop', 'connected'], ['studio', 'ready'], ['mini', 'refused'], ['attic', 'ready']]);
    expect(offers(dusk)).toEqual([]);

    await finish();
    await vi.waitFor(() => expect(offers(dusk)).toEqual([['open', null]]), PATIENT);
    expect(dusk.store.listCards('open').find((card) => card.metadata.checkId === 'connect-machine')?.sender).toBe('Attic');
    // Connected all the same after a no: the card keeps what the person did.
    await put(dusk, done);
    await dusk.press('attic');
    await dusk.until('attic', 'connected');
    await dusk.environments.checkLocal();
    expect(offers(dusk)).toEqual([['done', 'marked_done_in_inbox']]);
  });

  it('is named no more once the person takes it out, although T3 still links to it', async () => {
    const { d, studio, dusk, finish } = await settled('reachable');
    await finish();
    await look(d, dusk);
    studio.state.codesAllow = ['orchestration:read'];
    await dusk.press('studio');
    await dusk.until('studio', 'read_only');
    await dusk.environments.pressesEnded();
    expect(offers(dusk)).toEqual([['open', null]]);
    expect((await dusk.call('DELETE', '/studio')).status).toBe(200);
    expect(offers(dusk)).toEqual([['done', 'machine_removed']]);
    await look(d, dusk);
    expect((await dusk.stands('studio'))?.state).toBe('ready');
    expect(offers(dusk)).toEqual([['done', 'machine_removed']]);
  });

  it('keeps its card while this device is connected anew, when only a list from before it was linked is there', async () => {
    const { d, dusk, finish } = await settled('reachable', ['laptop', 'studio']);
    await finish();
    await d.link('attic', ['https://attic.example.ts.net']);
    await look(d, dusk);
    expect(offers(dusk)).toEqual([['open', null]]);
    // T3 ended this device's session, so the server pairs it once more, and T3's interface takes its time to list the machines.
    const listed = held();
    d.laptop.state.linksGate = listed.until;
    d.laptop.endSessions();
    await dusk.until('laptop', 'refused');
    await dusk.environments.registerLocal();
    await dusk.until('laptop', 'connected');
    await dusk.environments.checkLocal();
    expect(offers(dusk)).toEqual([['open', null]]);
    listed.settle();
    await look(d, dusk);
    expect(offers(dusk)).toEqual([['open', null]]);
  });

  it('is named no more once T3 links to it no longer, and not before T3 said so', async () => {
    const { d, dusk, finish } = await settled('reachable');
    await finish();
    await look(d, dusk);
    expect(offers(dusk)).toEqual([['open', null]]);
    await dusk.close();
    d.laptop.state.links = [];
    // T3 is closed when Dusk starts, and names no machine. Dusk tries it at the port it had as well.
    d.runs(1024);
    d.laptop.state.hangsUp = true;
    const again = await d.open();
    const pressed = async () => { const { status, body } = await again.press('studio'); return [status, body.error]; };
    expect(await pressed()).toEqual([404, 'T3 has not listed its machines yet. Open it if it is closed, then try again.']);
    await again.call('PATCH', '/laptop', { enabled: false });
    expect(await pressed()).toEqual([404, 'This device is turned off in Machines. Turn it on there, then try again.']);
    await again.call('PATCH', '/laptop', { enabled: true });
    await again.environments.checkLocal();
    expect(offers(again)).toEqual([['open', null]]);

    d.laptop.state.hangsUp = false;
    d.runs();
    await again.call('POST', '/probe-all');
    await again.until('laptop', 'connected');
    await vi.waitFor(() => expect(offers(again)).toEqual([['done', 'no_longer_linked']]), PATIENT);
  });
});
