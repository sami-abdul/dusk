import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InsideT3Here } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import type { Look, Said } from '../inside-t3/command.js';
import { BETTER_MS, FRESH_MS, InsideT3 } from '../inside-t3/index.js';

/* "Dusk in T3" in Settings: what it says, who may press, and when a build goes in place. The command itself is made up here. */

const KEY = 'word';
let dir = '';
let now = 0;
let look: Look;
/** What the made-up command was asked, without the looks. */
let asked: string[] = [];
let fail: Said['stop'] | null = null;
/** Builds that GitHub has. */
let offered: { version: string; n: number }[] = [];
let meta: Map<string, string>;
let hold: Promise<void> | null = null;

const run = async (args: readonly string[]): Promise<Said> => {
  if (args[0] === '--look') return { look: structuredClone(look) };
  asked.push(args.join(' '));
  await hold;
  if (fail) return { stop: fail };
  if (args[0] === '--take-away') Object.assign(look, { ours: false, inPlace: null, fetched: [], newest: [] });
  else if (args[0] === '--ahead') {
    look.newest = [...offered];
    look.fetched = offered.filter((one) => args[1].split(',').includes(one.version));
    look.prepared = look.fetched.findLast((one) => one.version !== look.inPlace?.version || one.n > look.inPlace.n!) ?? null;
  } else if (args[0] !== '--address') {
    if (!args.includes('--saved')) look.newest = [...offered];
    const version = args.includes('--version') ? args[args.indexOf('--version') + 1] : look.runs!;
    const one = look.newest.filter((build) => build.version === version).at(-1);
    if (!one) return { stop: { why: 'none', words: 'There is none.' } };
    look.inPlace = { ...one, key: KEY, address: 'http://127.0.0.1:8470' };
  }
  return { done: true };
};
const store = {
  getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value),
  deleteMeta: (key: string) => void meta.delete(key), recordAudit: () => ({}) as never,
};
const make = (hasApp = true) => new InsideT3({ run, hasApp: () => hasApp, t3DataDir: dir, store, timers: false, now: () => now, busyWaitMs: 5, graceMs: 50, home: dir });
const t3Uses = (directory: string | null) => fs.writeFileSync(path.join(dir, 'desktop-settings.json'), JSON.stringify(directory ? { customFrontend: { directory } } : {}));
const says = (more: object = {}) => ({ app: '0.1.18', next: null, interface: '0.1.18', key: KEY, opened: 1_000, ...more });

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inside-')));
  fs.mkdirSync(path.join(dir, '.dusk-inside-t3/interface'), { recursive: true });
  now = Date.parse('2026-12-29T12:00:00Z');
  look = { listing: 'https://example.test/dusk.json', path: path.join(dir, '.dusk-inside-t3/interface'), ours: false, openApps: 1, apps: [], runs: '0.1.18', inPlace: null, fetched: [], prepared: null, newest: [], unfit: [] };
  asked = [];
  fail = null;
  hold = null;
  offered = [{ version: '0.1.18', n: 1 }];
  meta = new Map();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('What Settings says', () => {
  it('takes the build away at once when T3 uses a server address', async () => {
    const inside = make();
    await inside.setUp();
    t3Uses(look.path);
    expect((await inside.state()).phase).toBe('used');
    fs.writeFileSync(path.join(dir, 'desktop-settings.json'), JSON.stringify({ customFrontend: { server: 'https://studio.example.test', publicKey: 'example' } }));
    await inside.leave(true);
    expect(asked.at(-1)).toBe('--take-away');
    expect((await inside.state()).phase).toBe('none');
  });

  it('goes from nothing over the path to in use, and away again', async () => {
    t3Uses(null);
    const inside = make();
    expect(await inside.state()).toMatchObject({ phase: 'none', path: null, t3: '0.1.18' });
    let go = () => {};
    hold = new Promise((resolve) => { go = resolve; });
    const [first, second] = [inside.setUp(), inside.setUp()];
    expect((await inside.state()).phase).toBe('getting');
    go();
    await Promise.all([first, second]);
    expect(asked).toEqual(['']);
    expect(await inside.state()).toMatchObject({ phase: 'ready', path: look.path, version: '0.1.18', problem: null });

    t3Uses(look.path);
    expect((await inside.state()).phase).toBe('used');
    await inside.leave(true);
    expect((await inside.state()).phase).toBe('leaving');
    expect(asked).not.toContain('--take-away');
    t3Uses(null);
    expect(await inside.state()).toMatchObject({ phase: 'none', path: null });
    expect(asked.filter((one) => one === '--take-away')).toHaveLength(1);
    expect(meta.size).toBe(0);
  });

  it('waits for another run of the command, such as one from before Dusk ended without a warning', async () => {
    const inside = make();
    fail = { why: 'busy', words: 'Another run works there.' };
    const press = inside.setUp();
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(2));
    expect(await inside.state()).toMatchObject({ phase: 'getting', problem: null });
    fail = null;
    await press;
    expect(await inside.state()).toMatchObject({ phase: 'ready', problem: null });
  });

  it('knows an app that nothing but its open window shows', async () => {
    expect((await make(false).state()).app).toBe(true);
    look.openApps = 0;
    expect((await make(false).state()).app).toBe(false);
  });

  it('believes the window where T3 does not say which interface it uses, and then waits for a second press', async () => {
    const inside = make();
    await inside.setUp();
    expect(await inside.state()).toMatchObject({ phase: 'ready', tells: false });
    await inside.heard(says());
    expect((await inside.state()).phase).toBe('used');
    await inside.leave(true);
    expect((await inside.state()).phase).toBe('leaving');
    await inside.takeAway();
    expect((await inside.state()).phase).toBe('none');
  });

  it('takes it away at once when T3 never used it, and keeps it when the person changes their mind', async () => {
    t3Uses(null);
    const inside = make();
    await inside.setUp();
    await inside.leave(true);
    expect((await inside.state()).phase).toBe('none');
    await inside.setUp();
    t3Uses(look.path);
    await inside.leave(true);
    await inside.leave(false);
    expect((await inside.state()).phase).toBe('used');
  });

  it('says why it did not work, and tries again on a press', async () => {
    t3Uses(null);
    const inside = make();
    fail = { why: 'offline', words: 'This computer does not reach GitHub.' };
    await inside.setUp();
    expect(await inside.state()).toMatchObject({ phase: 'none', problem: 'This computer does not reach GitHub.' });
    fail = null;
    asked = [];
    await inside.lookAgain();
    expect(asked).toEqual([]);
    await inside.setUp();
    expect(await inside.state()).toMatchObject({ phase: 'ready', problem: null });
  });

  it('waits for a build that is not there yet, also over a restart, and gets it by itself', async () => {
    t3Uses(null);
    offered = [];
    await make().setUp();
    const inside = make();
    expect(await inside.state()).toMatchObject({ phase: 'waiting', problem: null });
    offered = [{ version: '0.1.18', n: 1 }];
    await inside.lookAgain();
    expect((await inside.state()).phase).toBe('ready');
  });

  it('goes on waiting for a build while T3 is closed', async () => {
    t3Uses(null);
    offered = [];
    const inside = make();
    await inside.setUp();
    fail = { why: 'other', words: 'Open T3 Code first.' };
    await inside.lookAgain();
    expect(await inside.state()).toMatchObject({ phase: 'waiting', problem: null });
    fail = null;
    offered = [{ version: '0.1.18', n: 1 }];
    await inside.lookAgain();
    expect((await inside.state()).phase).toBe('ready');
  });

  it('keeps it when the person changes their mind while another run is in the way, and says meanwhile what it does', async () => {
    t3Uses(null);
    const inside = make();
    await inside.setUp();
    fail = { why: 'busy', words: 'Another run works there.' };
    await inside.leave(true);
    expect(await inside.state()).toMatchObject({ phase: 'leaving', busy: true, problem: null });
    await inside.leave(false);
    fail = null;
    await vi.waitFor(async () => expect(await inside.state()).toMatchObject({ phase: 'ready', busy: false }));
    expect(look.inPlace).not.toBeNull();
    expect(meta.size).toBe(1);
  });

  it('goes away at once while nothing is in place, also where T3 says nothing', async () => {
    offered = [];
    const inside = make();
    await inside.setUp();
    expect((await inside.state()).phase).toBe('waiting');
    await inside.leave(true);
    expect((await inside.state()).phase).toBe('none');
    expect([asked.at(-1), meta.size]).toEqual(['--take-away', 0]);
  });

  it('says why a build of the trial stays, and does not wait for a better one by itself', async () => {
    Object.assign(look, { ours: true, inPlace: { version: '0.1.17', n: null, key: null, address: null } });
    t3Uses(look.path);
    offered = [];
    const inside = make();
    await inside.setUp();
    expect(await inside.state()).toMatchObject({ phase: 'none', problem: 'There is none.' });
    offered = [{ version: '0.1.18', n: 1 }];
    asked = [];
    await inside.lookAgain();
    expect(asked).toEqual([]);
  });

  it('offers to take over a build of the trial, which nothing keeps in step', async () => {
    look.ours = true;
    look.inPlace = { version: '0.1.18', n: null, key: null, address: null };
    t3Uses(look.path);
    const inside = make();
    expect((await inside.state()).phase).toBe('none');
    await inside.setUp();
    expect((await inside.state()).phase).toBe('used');
  });
});

describe('In step with T3', () => {
  const inUse = async () => {
    t3Uses(look.path);
    const inside = make();
    await inside.setUp();
    await inside.heard(says());
    asked = [];
    return inside;
  };

  it('fetches the next one ahead and puts it in place right after T3 opened in it', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.19', n: 1 });
    await inside.heard(says({ next: '0.1.19', opened: 3_600_000 }));
    expect(asked).toEqual(['--ahead 0.1.18,0.1.19']);
    expect(look.inPlace!.version).toBe('0.1.18');
    asked = [];
    await inside.heard(says({ app: '0.1.19' }));
    expect(asked[0]).toBe(`--saved --version 0.1.19 --until ${now - 1_000 + FRESH_MS}`);
    expect(look.inPlace!.version).toBe('0.1.19');
    expect(await inside.state()).toMatchObject({ phase: 'used', t3: '0.1.19', better: null });
    // The window that T3 loads again for it says so once more, and nothing happens.
    asked = [];
    await inside.heard(says({ app: '0.1.19', interface: '0.1.19' }));
    expect(asked.filter((one) => one.startsWith('--saved'))).toEqual([]);
  });

  it('knows at the start of T3 what a run in a terminal fetched a moment before', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.18', n: 2 });
    await inside.state();
    await run(['--ahead', '0.1.18']);
    await inside.heard(says());
    expect(look.inPlace!.n).toBe(2);
  });

  it('changes nothing while somebody works in T3, and then only on a press', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.19', n: 1 });
    for (const opened of [FRESH_MS + 1, null]) {
      await inside.heard(says({ app: '0.1.19', opened }));
      expect(look.inPlace!.version).toBe('0.1.18');
    }
    expect(await inside.state()).toMatchObject({ phase: 'used', version: '0.1.18', better: { version: '0.1.19', is: 'here' } });
    await inside.setUp();
    expect(await inside.state()).toMatchObject({ version: '0.1.19', better: null });
  });

  it('does not load T3\'s window again by itself after a press that failed', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.19', n: 1 });
    await inside.heard(says({ app: '0.1.19', opened: null }));
    fail = { why: 'disk', words: 'The disk is full.' };
    await inside.setUp();
    expect(await inside.state()).toMatchObject({ phase: 'used', problem: 'The disk is full.' });
    fail = null;
    now += BETTER_MS;
    await inside.lookAgain();
    await make().lookAgain();
    expect(look.inPlace!.version).toBe('0.1.18');
  });

  it('gives up on a window that has been open for a while when another run ends', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.19', n: 1 });
    await inside.heard(says({ app: '0.1.19', opened: null }));
    asked = [];
    fail = { why: 'busy', words: 'Another run works there.' };
    const heard = inside.heard(says({ app: '0.1.19' }));
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(2));
    now += FRESH_MS;
    fail = null;
    await heard;
    expect(look.inPlace!.version).toBe('0.1.18');
    expect(await inside.state()).toMatchObject({ problem: null, better: { is: 'here' } });
  });

  it('says nothing of a build that came too late for this start, and has one unpacked that was not', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.19', n: 1 });
    await inside.heard(says({ app: '0.1.19', opened: null }));
    fail = { why: 'late', words: 'Next time.' };
    await inside.heard(says({ app: '0.1.19' }));
    expect(await inside.state()).toMatchObject({ problem: null, better: { is: 'here' } });
    fail = null;
    look.prepared = null;
    now += 60_000;
    asked = [];
    await inside.heard(says({ app: '0.1.19', opened: null }));
    expect(asked).toEqual(['--ahead 0.1.19']);
    now += 60_000;
    await inside.heard(says({ app: '0.1.19', opened: null }));
    expect(asked).toHaveLength(1);
  });

  it('takes back what failed by itself once T3 opens and nothing is in the way', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.19', n: 1 });
    await inside.heard(says({ app: '0.1.19', opened: null }));
    fail = { why: 'disk', words: 'The disk is full.' };
    await inside.heard(says({ app: '0.1.19' }));
    expect((await inside.state()).problem).toBe('The disk is full.');
    fail = null;
    await inside.heard(says());
    expect(await inside.state()).toMatchObject({ phase: 'used', problem: null, better: null });
  });

  it('says that a press is at work, also while T3 shows the one before', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.19', n: 1 });
    await inside.heard(says({ app: '0.1.19', opened: null }));
    let go = () => {};
    hold = new Promise((resolve) => { go = resolve; });
    const press = inside.setUp();
    expect(await inside.state()).toMatchObject({ phase: 'used', busy: true });
    go();
    await press;
    expect(await inside.state()).toMatchObject({ version: '0.1.19', busy: false });
  });

  it('goes by the version on this computer once the window stopped telling Dusk', async () => {
    const inside = await inUse();
    look.runs = '0.1.19';
    now += 60_000;
    offered.push({ version: '0.1.19', n: 1 });
    await inside.lookAgain();
    expect((await inside.state()).better).toEqual({ version: '0.1.19', is: 'here', why: null });
  });

  it('fetches the next one also where T3\'s window cannot tell Dusk', async () => {
    t3Uses(look.path);
    const inside = make();
    await inside.setUp();
    look.runs = '0.1.19';
    now += 60_000;
    offered.push({ version: '0.1.19', n: 1 });
    await inside.lookAgain();
    expect(asked.at(-1)).toBe('--ahead 0.1.19');
    expect((await inside.state()).better).toEqual({ version: '0.1.19', is: 'here', why: null });
  });

  it('names its address anew when it starts, only where it was set up', async () => {
    const inside = make();
    await inside.nameAddress();
    expect(asked).toEqual([]);
    await inside.setUp();
    await inside.nameAddress();
    expect(asked.at(-1)).toBe('--address');
    // Another Dusk on this computer, with a database of its own.
    asked = [];
    meta = new Map();
    await inside.nameAddress();
    expect(asked).toEqual([]);
  });

  it('puts a newer build for the same version in at the next start of T3', async () => {
    const inside = await inUse();
    offered = [{ version: '0.1.18', n: 2 }];
    now += BETTER_MS;
    await inside.lookAgain();
    expect(look.inPlace!.n).toBe(1);
    expect((await inside.state()).better).toMatchObject({ is: 'here' });
    await inside.heard(says());
    expect(look.inPlace!.n).toBe(2);
  });

  it('says that the next one is still to come, or why it does not fit, and looks again by itself', async () => {
    const inside = await inUse();
    await inside.heard(says({ app: '0.1.20' }));
    expect((await inside.state()).better).toEqual({ version: '0.1.20', is: 'coming', why: null });
    look.unfit = [{ version: '0.1.20', why: 'The side bar moved.' }];
    now += 60_000;
    expect((await inside.state()).better).toEqual({ version: '0.1.20', is: 'unfit', why: 'The side bar moved.' });
    offered.push({ version: '0.1.20', n: 1 });
    await inside.lookAgain();
    expect((await inside.state()).better).toMatchObject({ is: 'here' });
  });

  it('believes no window that does not know the word, and none while the person wants it gone', async () => {
    const inside = await inUse();
    offered.push({ version: '0.1.19', n: 1 });
    await inside.heard(says({ app: '0.1.19', key: 'another' }));
    await inside.leave(true);
    await inside.heard(says({ app: '0.1.19' }));
    expect(asked).toEqual([]);
  });

  it('asks GitHub nothing where nobody set it up, or where T3 went back to its own', async () => {
    const inside = make();
    await inside.lookAgain();
    await inside.setUp();
    asked = [];
    t3Uses(null);
    now += BETTER_MS;
    await inside.lookAgain();
    expect(asked).toEqual([]);
  });
});

describe('Who may press', () => {
  it('only this computer, and never learns the word', async () => {
    t3Uses(null);
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: { apiToken: 'made-up-token', t3DataDir: dir }, insideT3: { run, hasApp: () => true, t3DataDir: dir } });
    try {
      const headers = { host: '127.0.0.1', authorization: 'Bearer made-up-token' };
      const presses = [
        ['POST', '/api/inside-t3', undefined], ['POST', '/api/inside-t3/leaving', { leaving: true }], ['DELETE', '/api/inside-t3', undefined], ['POST', '/api/inside-t3/window', says()],
      ] as const;
      for (const [method, url, payload] of presses) {
        // Through a proxy on this computer, as from a phone.
        const phone = await app.inject({ method, url, payload, headers: { ...headers, 'x-forwarded-for': '100.64.0.9' } });
        expect([phone.statusCode, url]).toEqual([403, url]);
        const lan = await app.inject({ method, url, payload, headers, remoteAddress: '192.0.2.9' });
        expect([lan.statusCode, url]).toEqual([403, url]);
        const other = await app.inject({ method, url, payload, headers: { ...headers, origin: 'https://example.test' } });
        expect([other.statusCode, url]).toEqual([403, url]);
        expect((await app.inject({ method, url, payload, headers: { host: '127.0.0.1' } })).statusCode).toBe(401);
      }
      expect(asked).toEqual([]);
      const far = await app.inject({ url: '/api/inside-t3', headers, remoteAddress: '192.0.2.9' });
      expect(far.json()).toEqual({ here: false, listing: look.listing });

      expect((await app.inject({ method: 'POST', url: '/api/inside-t3', headers })).statusCode).toBe(202);
      await expect.poll(async () => (await app.inject({ url: '/api/inside-t3', headers })).json<InsideT3Here>().phase).toBe('ready');
      expect((await app.inject({ url: '/api/inside-t3', headers })).body).not.toContain(KEY);
      const window = await app.inject({ method: 'POST', url: '/api/inside-t3/window', headers, payload: says({ app: 'x'.repeat(200), opened: 'soon' }) });
      expect([window.statusCode, window.body]).toEqual([204, '']);
    } finally {
      await app.close();
    }
  });
});
