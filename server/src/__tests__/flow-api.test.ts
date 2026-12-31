import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { computeRailBadges } from '@dusk/shared/badges';
import { dashboardSnapshotSchema, flowReadingSchema } from '@dusk/shared/schemas';
import { accountsBench, type AccountsBench } from './fakes/bench.js';

const servers: AccountsBench[] = [];
const headers = { authorization: 'Bearer test-only-token' };
const made = '2027-02-01T10:00:00Z';
const list = { version: 1, made, from: 'Shop', products: [{ id: 1 }],
  points: [{ id: 1, title: 'Postage'.repeat(300), product: 1, state: 'proven' }] };
let dir: string;

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-api-')); });
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

function firstRead(server: AccountsBench) {
  if (server.sync.flow?.health) return;
  return new Promise<void>(resolve => {
    const off = server.sync.subscribe(() => {
      if (server.sync.flow?.health) { off(); resolve(); }
    });
  });
}

async function start(flowFile?: string) {
  const server = await accountsBench({ configOverride: { flowFile, apiToken: 'test-only-token' } });
  servers.push(server);
  await server.app.ready();
  if (flowFile) await firstRead(server);
  return server;
}

it('does nothing without a setting and does not share a configured server’s list or Health row', async () => {
  const file = path.join(dir, 'flow.json');
  fs.writeFileSync(file, JSON.stringify(list));
  const one = await start(file);
  const two = await start();
  expect(two.sync.flow).toBeUndefined();
  expect((await two.app.inject({ url: '/api/flow', headers })).statusCode).toBe(404);
  expect((await two.app.inject({ url: '/api/snapshot', headers })).body).not.toContain('"flow"');
  expect((await one.app.inject('/api/flow')).statusCode).toBe(401);
  expect((await one.app.inject('/api/health')).body.toLowerCase()).not.toContain('flow');
  const res = await one.app.inject({ url: '/api/flow', headers });
  expect(res.statusCode).toBe(200);
  expect(res.headers['cache-control']).toContain('no-store');
  expect(res.headers['content-type']).toContain('application/json');
  const reading = flowReadingSchema.parse(res.json());
  expect(reading.list.from).toBe('Shop');
  const packed = await one.app.inject({ url: '/api/flow', headers: { ...headers, 'accept-encoding': 'gzip' },
    remoteAddress: '192.0.2.1' });
  expect(packed.headers['content-encoding']).toBe('gzip');
  expect(gunzipSync(packed.rawPayload).toString()).toBe(res.body);
  const snapshot = (await one.app.inject({ url: '/api/snapshot', headers })).json();
  expect(dashboardSnapshotSchema.parse(snapshot).flow).toEqual({ made, rev: reading.rev, answers: [] });
  expect(JSON.stringify(snapshot)).not.toContain('Postage');
  expect(snapshot.health).toContainEqual(expect.objectContaining({ name: 'Flow', state: 'ok' }));
  await one.restart();
  await one.app.ready();
  await firstRead(one);
  expect((await one.app.inject({ url: '/api/flow', headers })).json().rev).toBe(reading.rev);
});

it('reports a missing file quietly, then announces a reading, a new date and a new revision', async () => {
  const file = path.join(dir, 'flow.json');
  const server = await start(file);
  const missing = server.sync.buildSnapshot();
  expect(missing.health).toContainEqual(expect.objectContaining({ id: 'flow', summary: expect.stringContaining('no file') }));
  expect(missing.flow).toBeUndefined();
  expect((await server.app.inject({ url: '/api/flow', headers })).statusCode).toBe(404);
  const without = { ...missing, health: missing.health.filter(row => row.id !== 'flow') };
  expect(computeRailBadges(missing, 'all').health).toEqual(computeRailBadges(without, 'all').health);
  expect(missing.counts.healthIssues).toBe(0);
  expect(server.health('flow')).toBeUndefined();
  expect(server.openCards()).toEqual([]);
  expect(server.pushed).toEqual([]);

  const seen: unknown[] = [];
  server.sync.subscribe(() => { seen.push(server.sync.buildSnapshot().flow); });
  const later = '2027-02-02T10:00:00Z';
  for (const value of [list, { ...list, made: later }, { ...list, made: later, from: 'Cart' }]) {
    fs.writeFileSync(file + '.new', JSON.stringify(value));
    fs.renameSync(file + '.new', file);
    await server.sync.flow!.start(false);
  }
  const rev = server.sync.buildSnapshot().flow!.rev;
  expect(seen).toEqual([
    { made, rev: expect.not.stringMatching(rev), answers: [] },
    { made: later, rev: (seen[0] as { rev: string }).rev, answers: [] },
    { made: later, rev, answers: [] },
  ]);
});

it('starts and answers while the first read never returns', async () => {
  const file = path.join(dir, 'flow.json');
  fs.writeFileSync(file, JSON.stringify(list));
  const handle = await fs.promises.open(file);
  const began = Promise.withResolvers<void>();
  vi.spyOn(handle, 'read').mockImplementation(() => { began.resolve(); return new Promise(() => {}); });
  const server = await accountsBench({ configOverride: { flowFile: file }, flowOpen: async () => handle });
  servers.push(server);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await server.app.ready();
    await began.promise;
    await vi.advanceTimersByTimeAsync(10_001);
    expect((await server.app.inject('/api/flow')).statusCode).toBe(404);
    expect((await server.app.inject('/api/snapshot')).json().health).toContainEqual(
      expect.objectContaining({ id: 'flow', summary: expect.stringContaining('not answering') }));
  } finally {
    vi.useRealTimers();
    await handle.close();
  }
});
