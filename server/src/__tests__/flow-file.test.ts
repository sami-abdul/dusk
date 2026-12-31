import fs from 'node:fs';
import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { alertKind } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import { isActionableHealthCheck } from '@dusk/shared/sorting';
import { FlowFile } from '../adapters/flow.js';
import { loadConfig } from '../config.js';

const made = '2027-03-02T09:00:00.401-08:00';
const file = (from = 'Northwind', when = made) => JSON.stringify({ version: 1, made: when, from });
let dir: string;
let name: string;
let flow: FlowFile;
const changed = vi.fn();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-'));
  name = path.join(dir, 'flow.json');
  changed.mockClear();
  flow = new FlowFile(name, changed);
});

afterEach(() => {
  flow.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('expands only the configured path and has no default even beside a list', () => {
  fs.writeFileSync(name, file());
  const env = { COMMAND_INBOX_CONFIG: path.join(dir, 'settings.json') };
  for (const flowFile of [undefined, null, '', '  ', 1, '~/flow.json', name]) {
    fs.writeFileSync(env.COMMAND_INBOX_CONFIG, JSON.stringify({ flowFile }));
    expect(loadConfig(dir, env).flowFile).toBe(flowFile === name || flowFile === '~/flow.json' ? name : undefined);
  }
});

it('keeps the good list through a partial file, removal, folder, refusal and oversized file, then follows a link', async () => {
  const warn = vi.spyOn(console, 'warn');
  const error = vi.spyOn(console, 'error');
  fs.writeFileSync(name, file());
  await flow.start(false);
  expect(flow.health?.summary).toContain('Mar 2027');
  expect(alertKind({ ...flow.health!, state: 'degraded', summary: made })).toBeNull();
  const kept = flow.body;
  expect(kept).toContain('Northwind');
  async function fails(reason: RegExp) {
    await flow.start(false);
    expect(await flow.latest()).toMatch(reason);
    expect(flow.health?.summary).toMatch(reason);
    expect(flow.health?.summary).toContain('still shows');
    expect(flow.body).toBe(kept);
    expect(alertKind(flow.health!)).toBeNull();
    expect(isActionableHealthCheck(flow.health!)).toBe(false);
  }
  fs.writeFileSync(name, '{"secret words":');
  await fails(/JSON/);
  fs.unlinkSync(name);
  await fails(/no file/);
  fs.mkdirSync(name);
  await fails(/folder/);
  fs.rmdirSync(name);
  fs.writeFileSync(name, file());
  fs.chmodSync(name, 0);
  if (process.getuid?.() !== 0) await fails(/permission/);
  fs.chmodSync(name, 0o600);
  fs.truncateSync(name, 21 * 1024 * 1024);
  await fails(/20 MB/);
  fs.unlinkSync(name);
  fs.writeFileSync(name + '.new', file('Shop'));
  fs.symlinkSync(name + '.new', name);
  await flow.start(false);
  expect(flow.list?.from).toBe('Shop');
  expect(flow.health?.state).toBe('ok');
  expect(warn).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});

it('reads a new file number with identical size and time, and accepts older dates and made alone', async () => {
  function replace(from: string, when = made) {
    fs.writeFileSync(name + '.new', file(from, when));
    fs.utimesSync(name + '.new', 1000, 1000);
    fs.renameSync(name + '.new', name);
    return flow.start(false);
  }
  await replace('Shop');
  const first = flow.state!;
  await replace('Cart');
  expect(flow.list?.from).toBe('Cart');
  expect(flow.state?.rev).not.toBe(first.rev);
  const body = flow.body;
  const rev = flow.state?.rev;
  const older = '2026-03-02T09:00:00-08:00';
  await replace('Cart', older);
  expect(flow.state).toEqual({ rev, made: older, answers: [] });
  expect(flow.body).toBe(body);
  await flow.start(false);
  expect(changed).toHaveBeenCalledTimes(3);
});

it('shares one open and stat for simultaneous answers without rereading an unchanged file', async () => {
  fs.writeFileSync(name, file());
  const lookup = vi.fn(() => open(name));
  flow = new FlowFile(name, changed, lookup);
  await flow.start(false);
  const handle = await open(name);
  const stat = vi.spyOn(handle, 'stat');
  const read = vi.spyOn(handle, 'read');
  lookup.mockResolvedValueOnce(handle);
  expect(await Promise.all([flow.latest(), flow.latest()])).toEqual([undefined, undefined]);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(stat).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
});

it('waits for an earlier open, then checks the replacement at the same path', async () => {
  fs.writeFileSync(name, file());
  const old = await open(name);
  const pending = Promise.withResolvers<typeof old>();
  const lookup = vi.fn(() => open(name)).mockReturnValueOnce(pending.promise);
  flow = new FlowFile(name, changed, lookup);
  const earlier = flow.start(false);
  fs.writeFileSync(name + '.new', file('Shop'));
  fs.renameSync(name + '.new', name);
  const fresh = flow.latest();
  expect(lookup).toHaveBeenCalledTimes(1);
  pending.resolve(old);
  await earlier;
  expect(await fresh).toBeUndefined();
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(flow.list?.from).toBe('Shop');
});

it('checks once in 30 seconds despite a write every second and skips unchanged contents', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const read = vi.fn();
  const closed = Promise.withResolvers<void>();
  const lookup = vi.fn(async () => {
    const handle = await open(name);
    const close = handle.close.bind(handle);
    vi.spyOn(handle, 'close').mockImplementation(async () => {
      await close();
      if (lookup.mock.calls.length === 2) closed.resolve();
    });
    const original = handle.read.bind(handle);
    vi.spyOn(handle, 'read').mockImplementation((...args: unknown[]) => {
      read();
      return Reflect.apply(original, handle, args);
    });
    return handle;
  });
  flow = new FlowFile(name, changed, lookup);
  fs.writeFileSync(name, file());
  await flow.start();
  read.mockClear();
  await vi.advanceTimersByTimeAsync(30_000);
  await closed.promise;
  await new Promise(resolve => setImmediate(resolve));
  expect(read).not.toHaveBeenCalled();
  for (let i = 1; i < 30; i++) {
    fs.writeFileSync(name, file(String(i)));
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(lookup).toHaveBeenCalledTimes(2);
  const done = Promise.withResolvers<void>();
  changed.mockImplementationOnce(() => done.resolve());
  await vi.advanceTimersByTimeAsync(1000);
  await done.promise;
  expect(flow.list?.from).toBe('29');
  expect(lookup).toHaveBeenCalledTimes(3);
});

const noPermission = 'Flow does not have permission to read this file.';
it.each<[NodeJS.Platform, string, string]>([
  ['darwin', 'EPERM', `macOS did not let ${BRAND.name} read this folder.`],
  ['darwin', 'EACCES', noPermission],
  ['linux', 'EPERM', noPermission],
  ['linux', 'EACCES', noPermission],
])('explains a refusal on %s with %s', async (platform, code, summary) => {
  flow = new FlowFile(name, changed, () => Promise.reject({ code }), platform);
  await flow.start(false);
  expect(flow.health).toMatchObject({ state: 'degraded', summary });
});

it('shares a held open across checks and reports a late Mac refusal', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<never>();
  const lookup = vi.fn(() => pending.promise);
  flow = new FlowFile(name, changed, lookup, 'darwin');
  const first = flow.start();
  await vi.advanceTimersByTimeAsync(1600);
  await first;
  expect(flow.health?.summary).toContain('macOS is asking');
  await vi.advanceTimersByTimeAsync(61_000);
  expect(lookup).toHaveBeenCalledTimes(1);
  pending.reject({ code: 'EPERM' });
  await vi.advanceTimersByTimeAsync(1);
  expect(flow.health?.summary).toContain('macOS did not let');
  expect(flow.state).toBeUndefined();
});

it('keeps the good reading through a stalled replacement and takes it when the read finishes', async () => {
  fs.writeFileSync(name, file());
  const lookup = vi.fn(() => open(name));
  flow = new FlowFile(name, changed, lookup);
  await flow.start(false);
  fs.writeFileSync(name, file('Harbour Lane'));
  const handle = await open(name);
  const began = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const stat = handle.stat.bind(handle);
  vi.spyOn(handle, 'stat').mockImplementation(async () => {
    began.resolve();
    await proceed.promise;
    return stat({ bigint: true });
  });
  lookup.mockResolvedValueOnce(handle);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const pending = flow.start(false);
  await began.promise;
  const fresh = flow.latest();
  await vi.advanceTimersByTimeAsync(2000);
  expect(await fresh).toContain('not answering');
  expect(await flow.latest()).toContain('not answering');
  expect(lookup).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(8001);
  expect(flow.health?.summary).toContain('still shows');
  expect(flow.list?.from).toBe('Northwind');
  proceed.resolve();
  await pending;
  await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(3));
  await vi.waitFor(async () => expect(await flow.latest()).toBeUndefined());
  expect(flow.list?.from).toBe('Harbour Lane');
  expect(flow.health?.state).toBe('ok');
});

it('retries a listener after a database lock without reporting a file error or needing another write', async () => {
  const db = path.join(dir, 'threads.sqlite');
  const holder = new DatabaseSync(db);
  const writer = new DatabaseSync(db);
  try {
    holder.exec('CREATE TABLE seen (id TEXT); BEGIN IMMEDIATE');
    writer.exec('PRAGMA busy_timeout = 1');
    flow = new FlowFile(name, () => {
      writer.prepare('INSERT INTO seen VALUES (?)').run(flow.list!.threads[0].id);
    });
    fs.writeFileSync(name, JSON.stringify({ version: 1, made, threads: { lead: 'cart' } }));
    await flow.start(false);
    expect(flow.health?.state).toBe('ok');
    expect(writer.prepare('SELECT id FROM seen').all()).toEqual([]);
    holder.exec('COMMIT');
    await flow.start(false);
    await flow.start(false);
    expect(writer.prepare('SELECT id FROM seen').all()).toEqual([{ id: 'cart' }]);
  } finally {
    writer.close();
    holder.close();
  }
});

it('retries a listener that rejects after the read', async () => {
  fs.writeFileSync(name, file());
  changed.mockRejectedValueOnce(new Error('Busy'));
  await flow.start(false);
  await flow.start(false);
  await flow.start(false);
  expect(flow.health?.state).toBe('ok');
  expect(changed).toHaveBeenCalledTimes(2);
});
