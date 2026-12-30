import { describe, expect, it } from 'vitest';
import { t3HealthSchema } from '@dusk/shared/schemas';
import { t3Faults } from '@dusk/shared/sorting';
import type { EnvironmentRoute, HostStatus, MachineConnection, MachineState } from '@dusk/shared/types';
import { alertKind, alertSummary, passesByItself } from '@dusk/shared/alerts';
import { Store } from '../db.js';
import { alertCard } from '../services/alert-cards.js';
import { pushKey } from '../services/push.js';
import { hostRow } from '../collectors/health.js';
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
type Patch = Partial<Omit<MachineInput['view'], 'connection'> & Omit<MachineInput, 'view'>> & { connection?: Partial<MachineConnection> };
function machine(
  id: string, status: HostStatus, { downMs = status === 'online' ? 0 : SILENT_MS, tookNone = false, connection, ...view }: Patch = {}
): MachineInput {
  return { downMs, tookNone, view: {
    id, name: id, kind: 'desktop', thisDevice: false, status, routes: [route(CHECKED)],
    connection: { state: STATES[status], route: status === 'online' ? 'tailscale' : null, reason: null, fix: null, ...connection }, ...view,
  } };
}
const health = (machines: MachineInput[], patch: Partial<T3HealthInput> = {}) =>
  t3Health({ machines, looking: false, readsHistory: false, otherProfile: false, never: false, ...patch });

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

  it('is absent, which is no fault, only on a computer that never had one and with no other machine there', () => {
    const never = health([], { never: true, looking: true });
    expect(never).toEqual({ state: 'absent', otherProfile: false, machines: [] });
    expect(t3HealthSchema.parse(never)).toEqual(never);
    expect(t3Faults(never)).toEqual([]);
    // A history that nobody has looked at yet says nothing here.
    expect(health([], { never: true, readsHistory: true }).state).toBe('absent');
    const studio = (status: HostStatus) => health([machine('Studio', status)], { never: true });
    expect(studio('online').state).toBe('connected');
    expect(studio('degraded').state).toBe('offline');
    expect(t3Faults(studio('sign_in')).map(({ kind }) => kind)).toEqual(['refused']);
  });

  it('is missing only when no machine is there and nothing still looks for one', () => {
    expect(health([]).state).toBe('missing');
    expect(health([], { looking: true }).state).toBe('connecting');
    // A T3 whose history this computer reads is there, whether or not it is in Connections.
    expect(health([], { readsHistory: true }).state).toBe('connected');
    expect(health([machine('Laptop', 'degraded')], { readsHistory: true }).state).toBe('connected');
    // This computer turned off in Connections is not read, whatever the reader could do.
    expect(health([machine('Zebra', 'disabled', { thisDevice: true })], { readsHistory: true }).state).toBe('offline');
    expect(health([machine('Zebra', 'compatibility', { thisDevice: true })]).state).toBe('connected');
  });

  it('keeps the reason Connections gives, unless it only says that the machine sleeps', () => {
    const reason = (text: string) => health([machine('Studio', 'degraded', { connection: { reason: text } })]).machines[0].reason;
    expect([SAY.tailscaleOff, SAY.asleep, SAY.asleepOnTailscale].map(reason)).toEqual([SAY.tailscaleOff, null, null]);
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

  it('says that the threads of this computer show while its history is read, however it was let in and whatever keeps it out', () => {
    const reason = 'Its T3 ended this connection.';
    const here = (status: HostStatus, connection: Partial<MachineConnection> = {}, tookNone = false) => {
      const { state, machines } = health([machine('Zebra', status, { thisDevice: true, connection, tookNone }), machine('Studio', 'degraded')], { readsHistory: true });
      return [state, machines[0].state, machines[0].silent, machines[0].reason, ...(machines[0].refused ? ['refused'] : [])];
    };
    expect(here('degraded')).toEqual(['connected', 'history', true, null]);
    // Why it could not be paired anew says nothing while it is only closed.
    expect(here('degraded', { state: 'refused', reason: SAY.code })).toEqual(['connected', 'history', true, null]);
    // Only the person can let it in again then, so whoever answers a card has to know.
    expect(here('sign_in', { reason })).toEqual(['connected', 'history', true, reason, 'refused']);
    // One that answers each check and takes no connection is tried again and again, and its threads show all along.
    expect(here('degraded', { state: 'connecting' }, true)).toEqual(['connected', 'history', true, null]);
    // One that has just opened is on its way.
    expect(here('degraded', { state: 'connecting' })).toEqual(['connecting', 'connecting', false, null]);
    expect(health([machine('Studio', 'sign_in', { connection: { reason } })], { readsHistory: true }).machines[0]).toMatchObject({ state: 'refused', reason });
  });

  it('says what keeps a T3 out that was never paired, and not that it is closed', () => {
    const here = (reason: string, mode: EnvironmentRoute['mode']) => health([machine('Zebra', 'compatibility', {
      thisDevice: true, routes: [{ ...route(CHECKED, 'local'), mode }], connection: { reason },
    })]).machines[0].reason;
    expect(here(SAY.failed, 'compatibility')).toBe(SAY.failed);
    expect(here(SAY.history, 'compatibility')).toBeNull();
    expect(here(SAY.failed, 'rpc')).toBeNull();
  });

  it('keeps a machine that ended the connection one to connect again after a press that got no answer', () => {
    const connection = { state: 'asleep', reason: SAY.local } as const;
    expect(health([machine('Laptop', 'sign_in', { connection })]).machines[0]).toMatchObject({ state: 'refused', reason: SAY.local });
    expect(health([machine('Zebra', 'sign_in', { thisDevice: true, connection })]).machines[0].state).toBe('asleep');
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

  it('calls a machine that answers again on its way, however long it was away', () => {
    const connection = { state: 'connecting' } as const;
    const back = (thisDevice: boolean) => health([machine('Zebra', 'degraded', { thisDevice, connection, downMs: SILENT_MS * 5 })]);
    for (const thisDevice of [true, false]) {
      expect(back(thisDevice)).toMatchObject({ state: 'connecting', machines: [{ state: 'connecting', silent: false }] });
    }
    // One whose T3 answers each check and takes no connection would come and go with every check.
    const never = health([machine('Zebra', 'degraded', { thisDevice: true, connection, downMs: SILENT_MS * 5, tookNone: true })]);
    expect(never).toMatchObject({ state: 'offline', machines: [{ silent: true }] });
    expect(t3Faults(never)).toMatchObject([{ kind: 'silent' }]);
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

describe('the row about this computer', () => {
  const GB = 1024 ** 3;
  const row = (short: boolean, name = 'studio') => hostRow(name, NOW, { used: 44.3 * GB, short }, 123 * GB);

  it('says in plain words how much memory is in use', () => {
    expect(row(false)).toMatchObject({ name: 'studio', state: 'ok', summary: '44 of 123 GB of memory in use.', repairHint: null, lastCheckedAt: NOW });
    expect(row(false, 'Studio.local').name).toBe('Studio');
  });

  const processors = { busy: 14, total: 32 };
  const free = 1_240e9;
  const memory = { used: 140 * GB, short: false };
  it('keeps the readings together and omits only the ones it could not get', () => {
    const line = (readings: Parameters<typeof hostRow>[4]) => hostRow('Studio', NOW, memory, 512 * GB, readings).summary;
    expect(line({ processors, free })).toBe('14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free.');
    expect(line({ free })).toBe('140 of 512 GB of memory in use. 1,240 GB of disk free.');
    expect(line({ processors })).toBe('14 of 32 processors busy. 140 of 512 GB of memory in use.');
    expect(line({})).toBe('140 of 512 GB of memory in use.');
  });

  it.each([[0, '0.0'], [9.6, '9.6'], [512, '512'], [1240, '1,240'], [10000, '10,000']])(
    'shows %s decimal GB without changing the state', (amount, words) => {
      const host = hostRow('Studio', NOW, memory, 512 * GB, { free: Number(amount) * 1e9 });
      expect(host.summary).toBe(`140 of 512 GB of memory in use. ${words} GB of disk free.`);
      expect(host.state).toBe('ok');
      expect(alertKind(host)).toBeNull();
    },
  );

  it('keeps one memory alert even when the numbers appear or cross a formatting boundary', () => {
    const store = new Store(':memory:');
    try {
      const first = hostRow('studio', CHECKED, { used: 44 * GB, short: true }, 123 * GB);
      const card = alertCard({ workspaces: [] }, first);
      expect(store.upsertCard(card).isNew).toBe(true);
      for (const available of [free, 9.6e9, 0, 401e9, 403e9, 429e9, 1_401e9]) {
        const next = hostRow('studio', NOW, { used: 44 * GB, short: true }, 123 * GB, { processors, free: available });
        expect(next.summary).not.toBe(first.summary);
        expect(next.repairHint).toBe(first.repairHint);
        expect(alertKind(next)).toBe(alertKind(first));
        expect(passesByItself(next)).toBe(false);
        expect(alertSummary(next)).toBe(first.repairHint);
        const again = alertCard({ workspaces: [] }, next);
        expect(again.summary).toBe(card.summary);
        const stored = store.upsertCard(again);
        expect(stored.isNew).toBe(false);
        expect(pushKey(stored.card)).toBe(pushKey(card));
      }
      expect(store.listCards('open')).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('says what to do when memory is short', () => {
    expect(row(true)).toMatchObject({ state: 'degraded', repairHint: 'Memory is short. Close programs you do not need.' });
  });
});
