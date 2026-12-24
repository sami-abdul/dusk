import Fastify from 'fastify';
import { workGroupDetailSchema, workstreamsAnswerSchema, workstreamsChangedSchema } from '@dusk/shared/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { source } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { Store } from '../../db.js';
import { createApp } from '../../index.js';
import type { MachineThreadList } from '../../t3-host/aggregator.js';
import type { WorkstreamsFoundEvent } from '../../types.js';
import type { SourceSnapshot } from '../service.js';
import { registerFoundWorkstreamsRoutes } from './routes.js';
import { FoundWorkstreams } from './service.js';

const machine = (label: string, state: MachineThreadList['state'], arrived = false): MachineThreadList =>
  ({ environmentId: `env-${label.toLowerCase()}`, label, state, arrived, threads: [] });
/** What a group has besides its name when nobody changed it and nothing is in it. */
const plain = { hidden: false, context: null, loose: { tasks: 0, pullRequests: 0 }, askCards: [], nextNeeded: null, thenNeeded: null };
const noTools: SourceSnapshot = { configured: [], unavailable: [], workstreams: [], syncedAt: null };
const without = { held: () => noTools, read: async () => noTools };

describe('the calls for found workstreams', () => {
  let machines: MachineThreadList[];
  let held: SourceSnapshot;
  const read = vi.fn(async () => held);
  let told: WorkstreamsFoundEvent[];
  let app: ReturnType<typeof Fastify>;
  let store: Store;
  let found: FoundWorkstreams;

  beforeEach(() => {
    machines = [];
    held = noTools;
    read.mockClear();
    told = [];
    app = Fastify();
    store = new Store(':memory:');
    found = new FoundWorkstreams({
      store, config: { workspaces: STARTING_WORKSPACES }, machines: () => machines, tools: { held: () => held, read }, source: source(),
      announce: (event) => told.push(event),
    });
    registerFoundWorkstreamsRoutes(app, found);
  });
  afterEach(() => {
    vi.useRealTimers();
    found.stop();
    return app.close();
  });

  const open = async () => workstreamsAnswerSchema.strict().parse((await app.inject('/api/workstreams')).json());
  const send = async (method: 'POST' | 'PATCH', url: string, payload: object = {}) =>
    app.inject({ method, url: `/api/workstreams${url}`, payload });

  it('says that nothing was looked for yet, with the groups there are and the machines that are missing', async () => {
    machines = [
      machine('Studio', 'offline'), machine('Laptop', 'read'), machine('Attic', 'off'), machine('Desk', 'sending'),
      // Its threads arrived before it went away.
      machine('Porch', 'offline', true),
    ];
    expect(await open()).toEqual({
      groups: [{ id: 'work', name: 'Work', ...plain }, { id: 'personal', name: 'Personal', ...plain }],
      workstreams: [],
      dismissed: [],
      finding: { state: 'never', by: null, plan: null, reason: null, note: null, foundAt: null, unread: true, missing: ['Studio', 'Desk'] },
      tools: { configured: [], unavailable: [], syncedAt: null },
      unsorted: 0,
    });
    expect((await app.inject('/api/workstreams')).headers['cache-control']).toBe('private, no-store');
  });

  it('answers at once with what the tools last said, and has them read again meanwhile', async () => {
    held = {
      configured: ['github', 'linear', 'plane'], unavailable: ['github', 'plane'], signedOut: ['github'], unreadable: { linear: 2 },
      syncedAt: '2026-08-01T12:00:00.000Z', workstreams: [],
    };
    read.mockReturnValueOnce(new Promise(() => {}));
    const { workstreams: _rows, ...said } = held;
    expect((await open()).tools).toEqual(said);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRejectedValueOnce(new Error('Private detail'));
    expect((await open()).tools).toEqual(said);
    // Looking at the list in between asks nobody.
    found.answer();
    expect(read).toHaveBeenCalledTimes(2);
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
    // A read of the tools can end after the store closed.
    found.stop();
    await news([]);
    expect(told).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('adds, renames and hides a group, keeps it over a restart and tells the other windows', async () => {
    const added = workstreamsChangedSchema.strict().parse((await send('POST', '/groups', { name: '  Northwind\t\n shop ' })).json());
    expect(added.groups.at(-1)).toEqual({ id: added.made, name: 'Northwind shop', ...plain });
    await send('PATCH', `/groups/${added.made}`, { name: 'Northwind', hidden: true });
    await send('PATCH', '/groups/personal', { name: 'Home' });
    expect(told).toHaveLength(3);

    const again = new FoundWorkstreams({ store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [], tools: without, source: source() });
    expect(again.answer().groups).toEqual([
      { id: 'work', name: 'Work', ...plain },
      { id: 'personal', name: 'Home', ...plain },
      { id: added.made, name: 'Northwind', ...plain, hidden: true },
    ]);
    // The settings file no longer has one that the person renamed. It goes, and its name comes back with it.
    const shorter = new FoundWorkstreams({
      store, config: { workspaces: STARTING_WORKSPACES.slice(0, 1) }, machines: () => [], tools: without, source: source(),
    });
    expect(shorter.answer().groups.map(({ name }) => name)).toEqual(['Work', 'Northwind']);
  });

  it('keeps what the person writes about a group, and never lets one window write over another', async () => {
    const write = async (payload: object) => {
      const response = await send('PATCH', '/groups/work', payload);
      return response.statusCode === 200 ? response.json().groups[0].context : [response.statusCode, response.json().message];
    };
    expect(await write({ context: ' All for\r\nNorthwind.\u200B ', contextWas: '' })).toBe('All for\nNorthwind.');
    // The answer got lost, and the page sends it again.
    expect(await write({ context: 'All for\nNorthwind.', contextWas: null })).toBe('All for\nNorthwind.');
    const refused = [409, expect.stringMatching(/^Another window .+\.$/)];
    expect(await write({ context: 'Mine', contextWas: null, name: 'Shop' })).toEqual(refused);
    // Without a new text there is nothing to write over.
    expect(await write({ contextWas: null, hidden: false })).toBe('All for\nNorthwind.');
    const again = new FoundWorkstreams({ store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [], tools: without, source: source() });
    expect(again.answer().groups[0]).toEqual({ id: 'work', name: 'Work', ...plain, context: 'All for\nNorthwind.' });
    expect(await write({ context: 'Mine', contextWas: 'All for\nNorthwind.' })).toBe('Mine');
    expect(await write({ context: '  ', contextWas: 'Mine' })).toBeNull();
  });

  it('answers with the list when another window dismissed the same one a moment ago', async () => {
    const response = await send('POST', '/gone/dismiss', { why: 'wrong' });
    expect(response.statusCode).toBe(200);
    expect(workstreamsChangedSchema.strict().parse(response.json())).toMatchObject({ workstreams: [], dismissed: [] });
    expect(told).toEqual([]);
  });

  it.each([
    ['PATCH', '/gone', { pinned: true }],
    ['POST', '/gone/restore', {}],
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

  it('answers 404 for the detail of one that is gone, and of a group', async () => {
    expect((await app.inject('/api/workstreams/gone')).statusCode).toBe(404);
    expect((await app.inject('/api/workstreams/groups/gone')).statusCode).toBe(404);
    const detail = workGroupDetailSchema.strict().parse((await app.inject('/api/workstreams/groups/work')).json());
    expect(detail).toEqual({ id: 'work', name: 'Work', ...plain, waits: [], tasks: [], pullRequests: [] });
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
      const both = await app.inject({ method: 'PATCH', url: '/api/workstreams/any', payload: { groupId: 'work', newGroup: 'Northwind' } });
      expect([both.statusCode, both.json().error]).toEqual([400, expect.stringContaining('not both')]);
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
