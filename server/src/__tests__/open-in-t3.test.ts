import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t3HealthSchema } from '@dusk/shared/schemas';
import type { OpenInT3 } from '@dusk/shared/types';
import { createApp } from '../index.js';
import { SILENT_MS } from '../t3-host/machine-health.js';
import { EnvironmentStore } from '../t3-host/store.js';
import type { RouteKind } from '../t3-host/types.js';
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

const STUDIO = 'https://studio.example.ts.net';
const PATIENT = { timeout: 8000, interval: 40 };

/** Dusk on "Laptop", with "Studio" in Connections. */
async function dusk({ linked = true, studioKind = 'tailscale' as RouteKind, studioAt = STUDIO } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'open-in-t3-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const [laptop, studio] = [await standInT3('laptop', cleanup), await standInT3('studio', cleanup)];
  await networks(cleanup).lead(studioAt, studio);
  laptop.state.endpoints = [
    { kind: 'lan', httpBaseUrl: 'http://192.168.1.20:3773' }, { kind: 'tailnet', httpBaseUrl: 'http://100.101.102.103:3773/' },
    { kind: 'tailnet', httpBaseUrl: 'https://laptop.example.ts.net' }, { kind: 'tailnet', httpBaseUrl: 'https://laptop.example.net' },
  ];
  studio.state.endpoints = [{ kind: 'lan', httpBaseUrl: 'http://192.168.1.30:3773' }];
  if (linked) laptop.linkTo(studio, [studioAt]);

  const dbPath = path.join(dir, 'inbox.sqlite');
  const db = new DatabaseSync(dbPath);
  const pair = (host: StandIn, name: string, kind: RouteKind, origin: string) => new EnvironmentStore(db, dbPath).pair({
    id: host.id, name, kind: 'desktop', preferredRoute: null, activeRoute: null, enabled: true, localFallback: false, linkOut: 'app',
    addedAt: new Date().toISOString(), t3Version: null, switchedAt: 0,
    routes: [{ kind, origin, latencyMs: null, mode: 'rpc', health: 'unknown', successes: 0, checkedAt: null, lastSuccessAt: null }],
  }, kind, host.auth);
  pair(laptop, 'Laptop', 'local', laptop.origin);
  pair(studio, 'Studio', studioKind, studioAt);
  db.close();
  const none = path.join(dir, 'none');
  const { app } = await createApp({ dbPath, disableTimer: true, onboardingAutoStart: false, configOverride: {
    t3EnvironmentId: 'laptop', t3DataDir: none, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
    vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none,
  } });
  cleanup.push(() => app.close());
  const health = async () => {
    const { t3 } = (await app.inject({ method: 'GET', url: '/api/snapshot' })).json() as DashboardSnapshot;
    expect(t3HealthSchema.parse(t3)).toEqual(t3);
    return t3!;
  };
  const openIn = async () => (await health()).openIn as OpenInT3;
  const patch = (id: string, payload: object) => app.inject({ method: 'PATCH', url: `/api/environments/${id}`, payload });
  await vi.waitFor(async () => {
    const { machines } = await openIn();
    expect([machines.laptop.pages.length > 1, machines.studio.pages.length > 0 || studioKind === 't3_connect', machines.studio.linked]).toEqual([true, true, linked]);
  }, PATIENT);
  return { laptop, studio, health, openIn, patch };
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
  });

  it('knows a machine that T3 here has no link to, and gives no address of T3 Connect, which is for T3\'s programs', async () => {
    const d = await dusk({ linked: false, studioKind: 't3_connect', studioAt: 'https://prod-51d10a51d10a51d1.t3coderelay.com' });
    expect((await d.openIn()).machines.studio).toEqual({ linkOut: 'app', linked: false, pages: [] });
  });

  it('keeps the address of a T3 that starts again, and drops it once that T3 has been away for a minute', async () => {
    const d = await dusk();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    await d.laptop.close();
    await vi.waitFor(async () => expect((await d.health()).machines[0]).toMatchObject({ id: 'laptop', state: 'asleep' }), PATIENT);
    vi.setSystemTime(Date.now() + SILENT_MS - 5_000);
    expect((await d.openIn()).machines.laptop.pages[0]).toEqual({ kind: 'local', origin: d.laptop.origin });
    vi.setSystemTime(Date.now() + 10_000);
    expect((await d.openIn()).machines.laptop).toEqual({ linkOut: 'app', pages: [], linked: false });
  });
});
