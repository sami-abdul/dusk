import { describe, expect, it } from 'vitest';
import { t3HealthSchema } from '@dusk/shared/schemas';
import type { EnvironmentRoute, HostStatus } from '@dusk/shared/types';
import { hostRow } from '../collectors/health.js';
import { SILENT_MS, t3Health, type MachineInput, type T3HealthInput } from '../t3-host/machine-health.js';

const CHECKED = '2026-12-20T14:05:00.000Z';
const NOW = '2026-12-20T14:10:00.000Z';

const route = (lastSuccessAt: string | null, kind: EnvironmentRoute['kind'] = 'tailscale'): EnvironmentRoute => ({
  kind, origin: 'https://studio.example.ts.net', latencyMs: null, mode: 'rpc', health: 'offline', successes: 0,
  checkedAt: NOW, lastSuccessAt,
});
function machine(id: string, status: HostStatus, patch: Partial<MachineInput['view']> & { downMs?: number } = {}): MachineInput {
  const { downMs = status === 'online' ? 0 : SILENT_MS, ...view } = patch;
  return { downMs, view: { id, name: id, kind: 'desktop', thisDevice: false, status, activeRoute: 'tailscale', routes: [route(CHECKED)], ...view } };
}
const health = (machines: MachineInput[], patch: Partial<T3HealthInput> = {}) =>
  t3Health({ machines, looking: false, readsHistory: false, otherProfile: false, ...patch });

describe('how T3 stands', () => {
  it('is connected while one machine answers, and names this computer first and the others by name', () => {
    const t3 = health([
      machine('Studio', 'online'), machine('Laptop', 'degraded', { kind: 'server' }), machine('Zebra', 'online', { thisDevice: true, activeRoute: 'local' }),
    ]);
    expect(t3).toEqual({
      state: 'connected', otherProfile: false, machines: [
        { id: 'Zebra', name: 'Zebra', kind: 'desktop', thisDevice: true, status: 'online', route: 'local', silent: false, lastSuccessAt: null },
        { id: 'Laptop', name: 'Laptop', kind: 'server', thisDevice: false, status: 'degraded', route: null, silent: true, lastSuccessAt: CHECKED },
        { id: 'Studio', name: 'Studio', kind: 'desktop', thisDevice: false, status: 'online', route: 'tailscale', silent: false, lastSuccessAt: null },
      ],
    });
    // No address of a machine goes into the state that every open page gets.
    expect(JSON.stringify(t3)).not.toContain('example.ts.net');
    expect(t3HealthSchema.parse(t3)).toEqual(t3);
  });

  it('is missing only when no machine is there and nothing still looks for one', () => {
    expect(health([]).state).toBe('missing');
    expect(health([], { looking: true }).state).toBe('connecting');
    // A T3 whose history this computer reads is there, whether or not it is in Connections.
    expect(health([], { readsHistory: true }).state).toBe('connected');
    expect(health([machine('Zebra', 'compatibility', { thisDevice: true })]).state).toBe('connected');
  });

  it('calls a machine silent after a minute, so a short break stays a machine on its way back', () => {
    const short = health([machine('Studio', 'degraded', { thisDevice: true, downMs: SILENT_MS - 1 })]);
    expect([short.state, short.machines[0].silent]).toEqual(['connecting', false]);
    const long = health([machine('Studio', 'degraded', { thisDevice: true, downMs: SILENT_MS })]);
    expect([long.state, long.machines[0].silent]).toEqual(['offline', true]);
    expect(health([machine('Studio', 'connecting', { downMs: SILENT_MS * 5 })])).toMatchObject({
      state: 'connecting', machines: [{ silent: false, lastSuccessAt: null }],
    });
  });

  it('is offline when every machine is asleep, to be paired again or turned off', () => {
    for (const status of ['degraded', 'sign_in', 'disabled'] as const) {
      expect(health([machine('Studio', status)]).state, status).toBe('offline');
    }
    expect(health([machine('Studio', 'disabled')]).machines[0]).toMatchObject({ silent: false, lastSuccessAt: null });
  });

  it('says when a machine last answered on any of its routes, and nothing when it never did', () => {
    const at = (routes: EnvironmentRoute[]) => health([machine('Studio', 'degraded', { routes })]).machines[0].lastSuccessAt;
    expect(at([route('2026-12-20T09:00:00.000Z', 'local'), route(CHECKED), route(null, 't3_connect')])).toBe(CHECKED);
    expect(at([route(null)])).toBeNull();
    expect(at([])).toBeNull();
  });
});

describe('the row about this computer', () => {
  const GB = 1024 ** 3;
  const row = (patch: Parameters<typeof hostRow>[2]) =>
    hostRow('studio', NOW, { platform: 'linux', total: 123 * GB, free: 79 * GB, uptime: 28 * 3600, ...patch });

  it('says in plain words how much memory is in use and how long the computer has been running', () => {
    expect(row({})).toMatchObject({
      name: 'studio', state: 'ok', summary: '44 of 123 GB of memory in use. Running for 28 hours.', lastCheckedAt: NOW,
    });
    expect(row({ free: 3 * GB }).state).toBe('degraded');
  });

  it('gives no memory on a Mac, whose free memory looks used up on a good day', () => {
    expect(row({ platform: 'darwin', free: 1 * GB })).toMatchObject({ state: 'ok', summary: 'Running for 28 hours.' });
  });

  it('counts whole hours, and days from the third one on', () => {
    const uptime = (hours: number) => row({ platform: 'darwin', uptime: hours * 3600 }).summary;
    expect(uptime(0.5)).toBe('Running for less than an hour.');
    expect(uptime(1)).toBe('Running for 1 hour.');
    expect(uptime(47.9)).toBe('Running for 47 hours.');
    expect(uptime(48)).toBe('Running for 2 days.');
  });
});
