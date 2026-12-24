import { describe, expect, it } from 'vitest';
import { t3HealthSchema } from '@dusk/shared/schemas';
import type { EnvironmentRoute, HostStatus, MachineConnection, MachineState } from '@dusk/shared/types';
import { SAY } from '../t3-host/connector.js';
import { SILENT_MS, t3Health, type MachineInput, type T3HealthInput } from '../t3-host/machine-health.js';

const CHECKED = '2026-12-20T14:05:00.000Z';
const NOW = '2026-12-20T14:10:00.000Z';

const route = (lastSuccessAt: string | null, kind: EnvironmentRoute['kind'] = 'tailscale'): EnvironmentRoute => ({
  kind, origin: 'https://studio.example.ts.net', latencyMs: null, mode: 'rpc', health: 'offline', successes: 0,
  checkedAt: NOW, lastSuccessAt,
});
/** The state Connections shows for each status, when no button there was pressed. */
const STATES: Record<HostStatus, MachineState> = {
  online: 'connected', connecting: 'connecting', degraded: 'asleep', disabled: 'off', sign_in: 'refused', compatibility: 'history',
};
type Patch = Partial<Omit<MachineInput['view'], 'connection'>> & { downMs?: number; connection?: Partial<MachineConnection> };
function machine(id: string, status: HostStatus, { downMs = status === 'online' ? 0 : SILENT_MS, connection, ...view }: Patch = {}): MachineInput {
  return { downMs, view: {
    id, name: id, kind: 'desktop', thisDevice: false, status, routes: [route(CHECKED)],
    connection: { state: STATES[status], route: status === 'online' ? 'tailscale' : null, reason: null, fix: null, ...connection }, ...view,
  } };
}
const health = (machines: MachineInput[], patch: Partial<T3HealthInput> = {}) =>
  t3Health({ machines, looking: false, history: 'unreadable', otherProfile: false, ...patch });

describe('how T3 stands', () => {
  it('is connected while one machine answers, and names this computer first and the others by name', () => {
    const t3 = health([
      machine('Studio', 'online'), machine('Laptop', 'degraded', { kind: 'server', connection: { reason: SAY.asleep } }),
      machine('Zebra', 'online', { thisDevice: true, connection: { route: 'local' } }),
    ]);
    expect(t3).toEqual({
      state: 'connected', otherProfile: false, machines: [
        { id: 'Zebra', name: 'Zebra', kind: 'desktop', thisDevice: true, state: 'connected', route: 'local', reason: null, silent: false, lastSuccessAt: null },
        { id: 'Laptop', name: 'Laptop', kind: 'server', thisDevice: false, state: 'asleep', route: null, reason: null, silent: true, lastSuccessAt: CHECKED },
        { id: 'Studio', name: 'Studio', kind: 'desktop', thisDevice: false, state: 'connected', route: 'tailscale', reason: null, silent: false, lastSuccessAt: null },
      ],
    });
    // No address of a machine goes into the state that every open page gets.
    expect(JSON.stringify(t3)).not.toContain('example.ts.net');
    expect(t3HealthSchema.parse(t3)).toEqual(t3);
  });

  it('is missing only when no machine is there and nothing still looks for one', () => {
    expect(health([]).state).toBe('missing');
    expect(health([], { looking: true }).state).toBe('connecting');
  });

  it('is connected while T3 on this computer is read through its history, in Connections or not', () => {
    expect(health([machine('Zebra', 'compatibility', { thisDevice: true })]).state).toBe('connected');
    // Another machine that sleeps takes nothing away from that.
    for (const [others, without] of [[[], 'missing'], [[machine('Studio', 'degraded')], 'offline']] as const) {
      const state = (patch: Partial<T3HealthInput>) => health([...others], patch).state;
      expect(state({ history: 'readable', looking: true })).toBe('connected');
      expect(state({ history: 'unreadable' })).toBe(without);
      // A reader that has not answered yet may still fail. Later, one that nothing checks is read through all the same.
      expect(state({ history: 'unknown', looking: true })).toBe('connecting');
      expect(state({ history: 'unknown' })).toBe('connected');
    }
    // One that the person turned off is not read, whatever the reader can do.
    expect(health([machine('Zebra', 'disabled', { thisDevice: true })], { history: 'readable' }).state).toBe('offline');
  });

  it('keeps the reason Connections gives, unless it only says that the machine sleeps', () => {
    const reason = (text: string) => health([machine('Studio', 'degraded', { connection: { reason: text } })]).machines[0].reason;
    expect([reason(SAY.tailscaleOff), reason(SAY.asleep)]).toEqual([SAY.tailscaleOff, null]);
  });

  it('says of T3 on this computer that it does not answer, whatever keeps it from being paired anew', () => {
    const connection = { state: 'refused', reason: SAY.code } as const;
    const here = (status: HostStatus, downMs: number) => {
      const { state, machines } = health([machine('Zebra', status, { thisDevice: true, downMs, connection })]);
      return [state, machines[0].state, machines[0].silent];
    };
    expect(here('degraded', SILENT_MS - 1)).toEqual(['connecting', 'asleep', false]);
    expect(here('degraded', SILENT_MS)).toEqual(['offline', 'asleep', true]);
    // One that ended the connection takes the server back by itself, or needs the person after a minute.
    expect(here('sign_in', SILENT_MS - 1)).toEqual(['connecting', 'refused', false]);
    expect(here('sign_in', SILENT_MS)).toEqual(['offline', 'refused', true]);
    // A machine elsewhere that refused stays one that refused.
    expect(health([machine('Studio', 'degraded', { connection })]).machines[0]).toMatchObject(connection);
  });

  it('knows that T3 is gone also while its history is read, because nothing can be answered then', () => {
    expect(health([machine('Zebra', 'compatibility', { thisDevice: true })]).machines[0]).toMatchObject({ state: 'history', silent: true, lastSuccessAt: null });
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

  it('is offline when every machine is asleep, to be connected again or turned off', () => {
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
