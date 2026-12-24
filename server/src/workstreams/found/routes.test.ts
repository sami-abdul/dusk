import Fastify from 'fastify';
import { workstreamsAnswerSchema, workstreamsChangedSchema } from '@dusk/shared/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STARTING_WORKSPACES } from '../../config.js';
import { Store } from '../../db.js';
import { createApp } from '../../index.js';
import type { MachineThreadList } from '../../t3-host/aggregator.js';
import type { WorkstreamsFoundEvent } from '../../types.js';
import { registerFoundWorkstreamsRoutes } from './routes.js';
import { FoundWorkstreams } from './service.js';

const machine = (label: string, state: MachineThreadList['state'], arrived = false): MachineThreadList =>
  ({ environmentId: `env-${label.toLowerCase()}`, label, state, arrived, threads: [] });

describe('the calls for found workstreams', () => {
  let machines: MachineThreadList[];
  let told: WorkstreamsFoundEvent[];
  let app: ReturnType<typeof Fastify>;
  let store: Store;
  let found: FoundWorkstreams;

  beforeEach(() => {
    machines = [];
    told = [];
    app = Fastify();
    store = new Store(':memory:');
    found = new FoundWorkstreams({
      store, config: { workspaces: STARTING_WORKSPACES }, machines: () => machines, announce: (event) => told.push(event),
    });
    registerFoundWorkstreamsRoutes(app, found);
  });
  afterEach(() => {
    vi.useRealTimers();
    found.stop();
    return app.close();
  });

  const read = async () => workstreamsAnswerSchema.strict().parse((await app.inject('/api/workstreams')).json());
  const send = async (method: 'POST' | 'PATCH', url: string, payload: object = {}) =>
    app.inject({ method, url: `/api/workstreams${url}`, payload });

  it('says that nothing was looked for yet, with the groups there are and the machines that are missing', async () => {
    machines = [
      machine('Studio', 'offline'), machine('Laptop', 'read'), machine('Attic', 'off'), machine('Desk', 'sending'),
      // Its threads arrived before it went away.
      machine('Porch', 'offline', true),
    ];
    expect(await read()).toEqual({
      groups: [{ id: 'work', name: 'Work', hidden: false }, { id: 'personal', name: 'Personal', hidden: false }],
      workstreams: [],
      finding: { state: 'never', by: null, plan: null, reason: null, note: null, foundAt: null, missing: ['Studio', 'Desk'] },
      unsorted: 0,
    });
    expect((await app.inject('/api/workstreams')).headers['cache-control']).toBe('private, no-store');
  });

  it('tells the open windows once a missing machine sent its threads, and of nothing that changed no list', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const news = async (list: MachineThreadList[]) => {
      machines = list;
      for (let i = 0; i < 20; i++) found.noticed();
      await vi.advanceTimersByTimeAsync(2_000);
    };
    await news([machine('Studio', 'sending')]);
    expect(told).toHaveLength(1);
    await news([machine('Studio', 'read', true)]);
    expect(told).toHaveLength(2);
    await news([machine('Studio', 'offline', true)]);
    expect(told).toHaveLength(2);
  });

  it('adds, renames and hides a group, keeps it over a restart and tells the other windows', async () => {
    const added = workstreamsChangedSchema.strict().parse((await send('POST', '/groups', { name: '  Northwind\t\n shop ' })).json());
    expect(added.groups.at(-1)).toEqual({ id: added.made, name: 'Northwind shop', hidden: false });
    await send('PATCH', `/groups/${added.made}`, { name: 'Northwind', hidden: true });
    await send('PATCH', '/groups/personal', { name: 'Home' });
    expect(told).toHaveLength(3);

    const again = new FoundWorkstreams({ store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [] });
    expect(again.answer().groups).toEqual([
      { id: 'work', name: 'Work', hidden: false },
      { id: 'personal', name: 'Home', hidden: false },
      { id: added.made, name: 'Northwind', hidden: true },
    ]);
    // The settings file no longer has one that the person renamed. It goes, and its name comes back with it.
    const without = new FoundWorkstreams({ store, config: { workspaces: STARTING_WORKSPACES.slice(0, 1) }, machines: () => [] });
    expect(without.answer().groups.map(({ name }) => name)).toEqual(['Work', 'Northwind']);
  });

  it.each([
    ['PATCH', '/gone', { pinned: true }],
    ['POST', '/gone/merge', { into: 'other' }],
    ['PATCH', '/places/gone', { workstreamId: 'other' }],
    ['PATCH', '/groups/gone', { hidden: true }],
    ['POST', '/undo', { undo: 'gone' }],
  ] as const)('answers 404 in words for something that is gone: %s %s', async (method, url, payload) => {
    const response = await send(method, url, payload);
    expect(response.statusCode).toBe(404);
    expect(response.json().message).toMatch(/^This .+\.$/);
    expect(told).toEqual([]);
  });

  it('answers 404 for the detail of one that is gone', async () => {
    expect((await app.inject('/api/workstreams/gone')).statusCode).toBe(404);
  });
});

describe('the found workstreams in the whole app', () => {
  it('refuses a name nobody can read with the reason, and leaves the tracker board alone', async () => {
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true, trackerDeps: { runGh: async () => '[]' } });
    try {
      const refused = async (name: unknown) => {
        const response = await app.inject({ method: 'POST', url: '/api/workstreams/groups', payload: { name } });
        expect(response.statusCode).toBe(400);
        return response.json().error as string;
      };
      expect(await refused('   ')).toContain('Type a name first.');
      expect(await refused('\u200B\u200D')).toContain('Type a name first.');
      const pasted = await app.inject({ method: 'POST', url: '/api/workstreams/groups', payload: { name: 'North\u200Bwind 👩\u200D🔧' } });
      expect(pasted.json().groups.at(-1).name).toBe('Northwind 👩\u200D🔧');
      expect(await refused('North\u0007wind')).toContain('nobody can see');
      expect(await refused('North\u202Ewind')).toContain('nobody can see');
      expect(await refused('x'.repeat(61))).toContain('60');
      expect(await refused(undefined)).toBeTruthy();
      expect((await app.inject('/api/workstreams')).json()).toMatchObject({ workstreams: [], finding: { state: 'never' } });
      expect((await app.inject('/api/workstreams/tracker')).json()).toMatchObject({ configured: [], workstreams: [] });
    } finally {
      await app.close();
    }
  });

  it('hides the same group in Settings, and the other way round', async () => {
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true, trackerDeps: { runGh: async () => '[]' } });
    try {
      const inSettings = async () => (await app.inject('/api/snapshot')).json().contextVisibility.hiddenContextIds;
      const [first] = (await app.inject('/api/workstreams')).json().groups;
      await app.inject({ method: 'PATCH', url: `/api/workstreams/groups/${first.id}`, payload: { hidden: true } });
      expect(await inSettings()).toEqual([first.id]);
      await app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: first.id, hidden: false } });
      expect((await app.inject('/api/workstreams')).json().groups[0]).toEqual(first);
    } finally {
      await app.close();
    }
  });
});
