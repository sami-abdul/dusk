import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t3HealthSchema } from '@dusk/shared/schemas';
import type { EnvironmentView, OpenInT3 } from '@dusk/shared/types';
import { createApp } from '../index.js';
import { SILENT_MS } from '../t3-host/machine-health.js';
import { EnvironmentStore } from '../t3-host/store.js';
import { LOCAL_SCOPES, type RouteKind } from '../t3-host/types.js';
import type { DashboardSnapshot } from '../types.js';
import { networks, standInT3, type StandIn } from './stand-in-t3.js';

/* Where the threads of each machine open in a browser, as the page hears it from the server. */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const f of cleanup.splice(0).reverse()) await f();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Address = [kind: RouteKind, origin: string];
const STUDIO = 'https://studio.example.ts.net';
const [ON_LAN, ON_CONNECT] = ['https://192.168.1.30:3773', 'https://prod-51d10a51d10a51d1.t3coderelay.com'];
const PATIENT = { timeout: 8000, interval: 40 };

/**
 * Dusk on "Laptop", with "Studio" in Connections. Without `paired` it has no connection to the T3 on Laptop, and no way
 * to one. It is `disconnected` when the person took that one out of Connections.
 */
async function dusk({ linked = true, studioAt = [['tailscale', STUDIO]] as Address[], paired = true, disconnected = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'open-in-t3-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const [laptop, studio] = [await standInT3('laptop', cleanup), await standInT3('studio', cleanup)];
  const network = networks(cleanup);
  for (const [, origin] of studioAt) await network.lead(origin, studio);
  laptop.state.endpoints = [
    { kind: 'lan', httpBaseUrl: 'http://192.168.1.20:3773' }, { kind: 'tailnet', httpBaseUrl: 'http://100.101.102.103:3773/' },
    { kind: 'tailnet', httpBaseUrl: 'https://laptop.example.ts.net' }, { kind: 'tailnet', httpBaseUrl: 'https://laptop.example.net' },
  ];
  studio.state.endpoints = [{ kind: 'lan', httpBaseUrl: 'http://192.168.1.30:3773' }];
  if (linked) laptop.linkTo(studio, studioAt.map(([, origin]) => origin));

  const dbPath = path.join(dir, 'inbox.sqlite');
  const db = new DatabaseSync(dbPath);
  // It has run before, so it may look for the T3 on this computer by itself.
  db.exec("CREATE TABLE kv_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO kv_meta VALUES ('last_synced_at', '2026-01-01T00:00:00.000Z')");
  const store = new EnvironmentStore(db, dbPath);
  const pair = (host: StandIn, name: string, at: Address[], auth = host.auth) => store.pair({
    id: host.id, name, kind: 'desktop', preferredRoute: null, activeRoute: null, enabled: true, localFallback: false, linkOut: 'app',
    addedAt: new Date().toISOString(), t3Version: null, switchedAt: 0,
    routes: at.map(([kind, origin]) => ({ kind, origin, latencyMs: null, mode: 'rpc', health: 'unknown', successes: 0, checkedAt: null, lastSuccessAt: null })),
  }, at.map(([kind]) => kind), auth);
  // The session on this computer may also ask T3 how its links stand.
  if (paired) pair(laptop, 'Laptop', [['local', laptop.origin]], laptop.signIn([...LOCAL_SCOPES]));
  if (disconnected) store.forget(laptop.id, true);
  pair(studio, 'Studio', studioAt);
  db.close();
  const [t3, none] = [path.join(dir, 'userdata'), path.join(dir, 'none')];
  mkdirSync(t3);
  writeFileSync(path.join(t3, 'environment-id'), laptop.id);
  const runs = ({ port }: StandIn) => writeFileSync(path.join(t3, 'server-runtime.json'), JSON.stringify({ port }));
  runs(laptop);
  const { app, environments } = await createApp({ dbPath, disableTimer: true, onboardingAutoStart: false, configOverride: {
    t3EnvironmentId: 'laptop', t3DataDir: t3, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
    vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none,
  } });
  cleanup.push(() => app.close());
  const health = async () => {
    const { t3 } = (await app.inject({ method: 'GET', url: '/api/snapshot' })).json() as DashboardSnapshot;
    expect(t3HealthSchema.parse(t3)).toEqual(t3);
    return t3!;
  };
  const openIn = async () => (await health()).openIn as OpenInT3;
  const machine = async (id: string) =>
    ((await app.inject({ method: 'GET', url: '/api/environments' })).json().environments as EnvironmentView[]).find((one) => one.id === id)!;
  /** What setup shows. T3 is asked for its links again for that. */
  const setupMap = () => app.inject({ method: 'GET', url: '/api/environments/setup-map' });
  const patch = (id: string, payload: object) => app.inject({ method: 'PATCH', url: `/api/environments/${id}`, payload });
  const disconnect = (id: string) => app.inject({ method: 'DELETE', url: `/api/environments/${id}` });
  /** The look at every address of a machine that a person asks for. `check` is the server's own, which no timer runs here. */
  const probe = (id: string) => app.inject({ method: 'POST', url: `/api/environments/${id}/probe` });
  await vi.waitFor(async () => {
    const { machines } = await openIn();
    expect([machines.laptop.pages.length, machines.studio.pages.length, machines.studio.linked])
      .toEqual([paired ? 4 : 1, studioAt.filter(([kind]) => kind !== 't3_connect').length, paired && linked]);
  }, PATIENT);
  return { laptop, studio, network, runs, health, openIn, machine, setupMap, patch, disconnect, probe, check: environments.checkLocal };
}

describe('Where threads open in a browser', () => {
  it('is said for this computer with every address its T3 gives, the one in use first', async () => {
    const d = await dusk();
    const { here, machines } = await d.openIn();
    expect(here).toBe('laptop');
    // https comes before plain http, and an address on no network that this app knows is left out.
    expect(machines.laptop).toEqual({ linkOut: 'app', linked: false, pages: [
      { kind: 'local', origin: d.laptop.origin }, { kind: 'tailscale', origin: 'https://laptop.example.ts.net' },
      { kind: 'lan', origin: 'http://192.168.1.20:3773' }, { kind: 'tailscale', origin: 'http://100.101.102.103:3773' },
    ] });
  });

  it('says that T3\'s app is on this computer, on a Mac and on Linux', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'has-t3-app-'));
    cleanup.push(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(path.join(home, 'Applications', 'T3 Code.app'), { recursive: true });
    mkdirSync(path.join(home, 'applications'), { recursive: true });
    writeFileSync(path.join(home, 'applications', 'com.t3tools.T3Code.desktop'), `[Desktop Entry]\nExec=${process.execPath} %U\n`);
    vi.stubEnv('HOME', home);
    vi.stubEnv('XDG_DATA_HOME', home);
    expect(await (await dusk()).openIn()).toMatchObject({ here: 'laptop', app: true });
  });

  it('is said for another machine only with the addresses at which it was reached from here', async () => {
    const d = await dusk();
    expect((await d.openIn()).machines.studio).toEqual({ linkOut: 'app', linked: true, pages: [{ kind: 'tailscale', origin: STUDIO }] });
    await d.patch('studio', { linkOut: 'web' });
    expect((await d.openIn()).machines.studio.linkOut).toBe('web');
    await d.patch('studio', { enabled: false });
    expect(Object.keys((await d.openIn()).machines)).toEqual(['laptop']);
    // Its closed cards stay, and T3 here still shows their threads.
    await d.disconnect('studio');
    expect((await d.openIn()).machines.studio).toEqual({ linkOut: 'app', linked: true, pages: [] });
  });

  it('knows a machine that T3 here has no link to, and gives no address of T3 Connect, which is for T3\'s programs', async () => {
    const d = await dusk({ linked: false, studioAt: [['t3_connect', ON_CONNECT]] });
    expect((await d.openIn()).machines.studio).toEqual({ linkOut: 'app', linked: false, pages: [] });
  });

  it('leaves the threads of a machine that T3 here did not reach just now to that machine\'s own page', async () => {
    const d = await dusk();
    d.laptop.state.links = d.laptop.state.links.map((link) => ({ ...link, status: 'unreachable' }));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + SILENT_MS });
    await d.setupMap();
    await vi.waitFor(async () => expect((await d.openIn()).machines.studio).toEqual({ linkOut: 'app', linked: false, pages: [{ kind: 'tailscale', origin: STUDIO }] }), PATIENT);
    // T3 was not asked again, and a machine that slept then may be awake.
    vi.setSystemTime(Date.now() + 5 * SILENT_MS);
    expect((await d.openIn()).machines.studio.linked).toBe(true);
  });

  it('gives an address that stopped answering no longer, while another one of that machine still answers', async () => {
    const d = await dusk({ studioAt: [['tailscale', STUDIO], ['lan', ON_LAN], ['t3_connect', ON_CONNECT]] });
    const origins = async () => (await d.openIn()).machines.studio.pages.map(({ origin }) => origin).sort();
    const comesTo = (status: EnvironmentView['status']) => vi.waitFor(async () => expect((await d.machine('studio')).status).toBe(status), PATIENT);
    await comesTo('online');
    d.studio.endSessions();
    await comesTo('sign_in');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + SILENT_MS });
    expect(await origins()).toEqual([ON_LAN, STUDIO]);
    // T3 Connect answers to the end, for T3's own programs alone.
    for (const [gone, left] of [[STUDIO, [ON_LAN]], [ON_LAN, []]] as const) {
      await d.network.lead(gone, { port: 1 });
      await d.probe('studio');
      expect(await origins(), gone).toEqual(left);
    }
  });

  it('keeps the address of a T3 that answers and lets this app in no longer, because a browser signs in there itself', async () => {
    const d = await dusk();
    const before = await d.openIn();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    for (const t3 of [d.laptop, d.studio]) t3.endSessions();
    for (const id of ['laptop', 'studio']) await vi.waitFor(async () => expect((await d.machine(id)).status).toBe('sign_in'), PATIENT);
    vi.setSystemTime(Date.now() + 2 * SILENT_MS);
    expect((await d.openIn()).machines.laptop.pages).toEqual(before.machines.laptop.pages);
    expect((await d.openIn()).machines.studio.pages).toEqual(before.machines.studio.pages);
  });

  it('finds the T3 on this computer also while this app cannot be paired with it, and after the person disconnected it', async () => {
    for (const disconnected of [false, true]) {
      const d = await dusk({ paired: false, disconnected });
      expect((await d.openIn()).machines.laptop).toEqual({ linkOut: 'app', linked: false, pages: [{ kind: 'local', origin: d.laptop.origin }] });
    }
  });

  it('keeps that address too for a minute after that T3 last answered', async () => {
    const d = await dusk({ paired: false });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    await d.laptop.close();
    for (const [later, left] of [[SILENT_MS - 5_000, 1], [10_000, 0]]) {
      vi.setSystemTime(Date.now() + later);
      await d.check();
      expect((await d.openIn()).machines.laptop.pages, `${later} ms later`).toHaveLength(left);
    }
  });

  it('gives the new address at once when the T3 on this computer comes back on another port', async () => {
    const d = await dusk();
    await d.laptop.close();
    await vi.waitFor(async () => expect((await d.machine('laptop')).status).not.toBe('online'), PATIENT);
    const again = await standInT3('laptop', cleanup);
    d.runs(again);
    await d.check();
    const origins = (await d.openIn()).machines.laptop.pages.map(({ origin }) => origin);
    expect(origins[0]).toBe(again.origin);
    expect(origins).not.toContain(d.laptop.origin);
  });

  it('keeps the address of a T3 that starts again, and drops it once that T3 has been away for a minute', async () => {
    const d = await dusk();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    await d.laptop.close();
    await vi.waitFor(async () => expect((await d.health()).machines[0]).toMatchObject({ id: 'laptop', state: 'asleep' }), PATIENT);
    vi.setSystemTime(Date.now() + SILENT_MS - 5_000);
    expect((await d.openIn()).machines.laptop.pages[0]).toEqual({ kind: 'local', origin: d.laptop.origin });
    vi.setSystemTime(Date.now() + 10_000);
    await d.check();
    expect((await d.openIn()).machines.laptop).toEqual({ linkOut: 'app', pages: [], linked: false });
  });
});
