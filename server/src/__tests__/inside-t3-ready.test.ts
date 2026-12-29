import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FRESH_MS, InsideT3 } from '../inside-t3/index.js';

/* What `scripts/inside-t3.sh` does with a ready build: the list, the download, the archive and the folder. */

const REPO = path.resolve(import.meta.dirname, '../../..');

type Entry = { name: string; text?: string; kind?: string; link?: string };
/** An archive as `tar` writes one. */
function archive(entries: Entry[], end = true) {
  const parts: Buffer[] = [];
  for (const { name, text = '', kind = '0', link = '' } of entries) {
    const head = Buffer.alloc(512);
    head.write(name, 0, 100);
    head.write('0000644\0', 100);
    head.write(`${Buffer.byteLength(text).toString(8).padStart(11, '0')}\0`, 124);
    head.write('        ', 148);
    head.write(kind, 156);
    head.write(link, 157);
    head.write('ustar\u000000', 257);
    head.write(`${head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
    parts.push(head, Buffer.from(text), Buffer.alloc((512 - (Buffer.byteLength(text) % 512)) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...parts, Buffer.alloc(end ? 1024 : 0)]));
}
const whole = (version: string, n = 1) => archive([
  { name: './', kind: '5' }, { name: './index.html', text: `${version} ${n}` }, { name: './assets/', kind: '5' }, { name: './assets/app.js', text: 'app' },
]);

let dir = '';
let server: http.Server;
let base = '';
let asked: string[] = [];
let files: Record<string, Buffer | ((answer: http.ServerResponse) => void)> = {};
const at = (...names: string[]) => path.join(dir, 'made', ...names);
const read = (...names: string[]) => fs.readFileSync(at(...names), 'utf8');
const receipt = () => JSON.parse(read('made.json'));

function offer(builds: { t3: string; n?: number; bytes?: Buffer; sha256?: string; size?: number }[], more: object = {}) {
  files = { 'builds.json': Buffer.from(JSON.stringify({
    format: 1, unfit: [], tried: [], ...more,
    builds: builds.map(({ t3, n = 1, bytes = whole(t3, n), sha256, size }) => ({
      t3, n, commit: 'a1b2c3', dusk: 'd4e5f6', parts: 'p1', file: `dusk-for-t3-${t3}-${n}.tar.gz`,
      sha256: sha256 ?? crypto.createHash('sha256').update(bytes).digest('hex'), bytes: size ?? bytes.length, made: '2026-12-29T12:00:00Z',
    })),
  })) };
  for (const { t3, n = 1, bytes = whole(t3, n) } of builds) files[`dusk-for-t3-${t3}-${n}.tar.gz`] = bytes;
}

const run = (args: string[], env: Record<string, string> = {}) => new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
  const child = spawn('sh', [path.join(REPO, 'scripts/inside-t3.sh'), '--folder', at(), ...args], {
    env: { HOME: dir, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, COMMAND_INBOX_PORT: '1', COMMAND_INBOX_T3_BUILDS: base, COMMAND_INBOX_T3_LIST_AGAIN_MS: '20,20,20,20', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let [out, err] = ['', ''];
  child.stdout.on('data', (part) => { out += part; });
  child.stderr.on('data', (part) => { err += part; });
  child.on('close', (code) => resolve({ code, out, err }));
});
/** What the server hears of a run: its last line. */
const forPage = async (...args: string[]) => {
  const { out } = await run(['--for-page', ...args]);
  return out.trim().split('\n').map((line) => JSON.parse(line));
};
const last = async (...args: string[]) => (await forPage(...args)).at(-1);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-'));
  asked = [];
  files = {};
  server = http.createServer((req, res) => {
    const name = req.url!.slice(1);
    asked.push(name);
    const file = files[name];
    if (typeof file === 'function') file(res);
    else res.writeHead(file ? 200 : 404).end(file);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('A ready build', () => {
  it('goes in place for exactly the version, with the address of this copy and a word of its own', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.18', n: 3 }, { t3: '0.1.18', n: 2 }, { t3: '0.1.18-nightly.20261225.6803', n: 9 }]);
    const { code, out, err } = await run(['--version', '0.1.18'], { COMMAND_INBOX_PORT: '8471' });
    expect([code, err]).toEqual([0, '']);
    expect(out).toContain(at('interface'));
    expect(out).toContain('View > Use Custom Frontend…');
    expect(out).toContain('not affiliated with');
    expect(read('interface/index.html')).toBe('0.1.18 3');
    expect(read('interface/assets/app.js')).toBe('app');
    const { address, key } = JSON.parse(read('interface/companion.json'));
    expect(address).toBe('http://127.0.0.1:8471');
    expect(key).toMatch(/^[a-f0-9]{32}$/);
    expect(receipt()).toMatchObject({ version: '0.1.18', n: 3, key });

    // A second run fetches the list alone, and the word stays when another build comes.
    asked = [];
    await run(['--version', '0.1.18'], { COMMAND_INBOX_PORT: '8472' });
    expect(asked).toEqual(['builds.json']);
    expect(JSON.parse(read('interface/companion.json'))).toEqual({ address: 'http://127.0.0.1:8472', key });
    offer([{ t3: '0.1.19' }]);
    await run(['--version', '0.1.19']);
    expect(read('interface/index.html')).toBe('0.1.19 1');
    expect(JSON.parse(read('interface/companion.json')).key).toBe(key);
  });

  it('is fetched ahead, and goes in later without the network', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    expect(await last('--ahead', '0.1.18,0.1.19,0.1.20')).toEqual({ done: true });
    expect(read('interface/index.html')).toBe('0.1.18 1');
    const { look } = await last('--look');
    expect(look).toMatchObject({ inPlace: { version: '0.1.18', n: 1 }, fetched: [{ version: '0.1.18', n: 1 }, { version: '0.1.19', n: 1 }], path: at('interface') });
    asked = [];
    expect((await last('--saved', '--version', '0.1.20')).stop.why).toBe('none');
    expect(await last('--saved', '--version', '0.1.19')).toEqual({ done: true });
    expect(asked).toEqual([]);
    expect(read('interface/index.html')).toBe('0.1.19 1');
  });

  it.runIf(process.platform === 'linux')('goes in place also while a command of T3 runs from another copy of its program', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    // As an AppImage does it: each start has the program at a place of its own.
    const programs = ['window', 'command'].map((name) => {
      const program = path.join(dir, name, 't3code');
      fs.mkdirSync(path.dirname(program), { recursive: true });
      fs.copyFileSync(process.execPath, program, fs.constants.COPYFILE_FICLONE);
      return spawn(program, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
    });
    try {
      expect((await last('--look')).look.openApps).toBe(2);
      expect(await last('--version', '0.1.19')).toEqual({ done: true });
      expect(read('interface/index.html')).toBe('0.1.19 1');
    } finally {
      for (const one of programs) one.kill();
    }
  });

  it('keeps the one that was fetched ahead when another goes in place', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    await run(['--for-page', '--ahead', '0.1.18,0.1.19']);
    offer([{ t3: '0.1.18', n: 2 }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    expect(receipt().n).toBe(2);
    asked = [];
    expect(await last('--saved', '--version', '0.1.19')).toEqual({ done: true });
    expect(asked).toEqual([]);
  });

  it('removes a fetched one that was damaged since, so that it is fetched again', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    await run(['--for-page', '--ahead', '0.1.18,0.1.19']);
    const file = at('archives', 'dusk-for-t3-0.1.19-1.tar.gz');
    fs.writeFileSync(file, Buffer.alloc(fs.statSync(file).size));
    // Also what was unpacked from it, which a power cut can leave empty.
    fs.writeFileSync(at('interface.new/index.html'), '');
    expect((await last('--saved', '--version', '0.1.19')).stop.why).toBe('none');
    expect(fs.existsSync(file)).toBe(false);
    expect(read('interface/index.html')).toBe('0.1.18 1');
  });

  it('names another address of this Dusk without a new build', async () => {
    offer([{ t3: '0.1.18' }]);
    await run(['--version', '0.1.18']);
    const { key } = JSON.parse(read('interface/companion.json'));
    const made = fs.statSync(at('interface/index.html')).ino;
    expect((await run(['--for-page', '--address'], { COMMAND_INBOX_PORT: '8471' })).out.trim()).toBe('{"done":true}');
    expect(JSON.parse(read('interface/companion.json'))).toEqual({ address: 'http://127.0.0.1:8471', key });
    expect(fs.statSync(at('interface/index.html')).ino).toBe(made);
  });

  it('takes over a folder of the trial, at the same path', async () => {
    offer([{ t3: '0.1.18' }]);
    fs.mkdirSync(at('interface'), { recursive: true });
    fs.writeFileSync(at('interface/index.html'), 'built here');
    fs.writeFileSync(at('.made-by-inside-t3'), '');
    fs.writeFileSync(at('made.json'), JSON.stringify({ version: '0.1.18', commit: 'abc', added: 'x', files: ['index.html'], before: [] }));
    expect(await last('--version', '0.1.18')).toEqual({ done: true });
    expect(read('interface/index.html')).toBe('0.1.18 1');
  });

  it('asks four more times while GitHub has no list, and only then says that there is none', async () => {
    offer([{ t3: '0.1.18' }]);
    const list = files['builds.json'] as Buffer;
    let missing = 5;
    const gone = (answer: http.ServerResponse) => {
      if (--missing === 0) files['builds.json'] = list;
      answer.writeHead(404).end();
    };
    files['builds.json'] = gone;
    expect((await last('--version', '0.1.18')).stop).toMatchObject({ why: 'none', words: expect.stringContaining('There are no ready builds') });
    expect(missing).toBe(0);
    files['builds.json'] = gone;
    missing = 4;
    expect(await last('--version', '0.1.18')).toEqual({ done: true });
  });

  it('waits long enough for a list that is replaced', () => {
    const waits = fs.readFileSync(path.join(REPO, 'scripts/lib/inside-t3-ready.mjs'), 'utf8').match(/LIST_AGAIN_MS \|\| '([\d,]+)'/)?.[1].split(',').map(Number);
    expect(waits).toEqual([2_000, 4_000, 8_000, 15_000]);
  });

  it('says how far it is', async () => {
    const bytes = whole('0.1.18');
    offer([{ t3: '0.1.18', bytes }]);
    expect(await forPage('--version', '0.1.18')).toContainEqual({ getting: '0.1.18', done: bytes.length, of: bytes.length });
  });

  it('is not there: says so, names the way to build one, and builds nothing', async () => {
    offer([{ t3: '0.1.18' }], { unfit: [{ t3: '0.1.20', why: 'The side bar\nmoved.', since: '2026-12-29T12:00:00Z' }] });
    expect((await last('--version', '0.1.19')).stop).toEqual({ why: 'none', words: 'There is no ready build for T3 Code 0.1.19 yet.' });
    expect((await last('--version', '0.1.20')).stop).toMatchObject({ why: 'unfit', words: expect.stringContaining('yet: The side bar moved.') });
    const { code, err } = await run(['--version', '0.1.19']);
    expect(code).toBe(1);
    expect(err).toContain('--version 0.1.19 --build');
    expect(fs.existsSync(at('source'))).toBe(false);
  });
});

describe('On a busy disk', () => {
  /** A `sync` that takes as long as the disk needs, and notes each time it is asked. */
  const slowDisk = (seconds: number) => {
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'bin/sync'), `#!/bin/sh\necho x >> ${dir}/synced\nsleep ${seconds}\n`, { mode: 0o755 });
  };
  const synced = () => fs.readFileSync(path.join(dir, 'synced'), 'utf8').length / 2;
  /** The server with the real command, and T3's window, which opened so long ago. */
  const windowOpens = async (opened: number) => {
    const meta = new Map<string, string>();
    const data = path.join(dir, 'userdata');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'desktop-settings.json'), JSON.stringify({ customFrontend: { directory: at('interface') } }));
    const inside = new InsideT3({
      run: async (args, hear) => {
        const { out } = await run(['--for-page', ...args], { PATH: `${dir}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin` });
        const said = out.trim().split('\n').map((line) => JSON.parse(line));
        said.forEach((one) => hear?.(one));
        return said.at(-1);
      },
      hasApp: () => true, t3DataDir: data, timers: false, home: dir,
      store: { getMeta: (key) => meta.get(key) ?? null, setMeta: (key, value) => void meta.set(key, value), deleteMeta: (key) => void meta.delete(key), recordAudit: () => ({}) as never },
    });
    await inside.heard({ app: '0.1.19', next: null, interface: '0.1.18', key: receipt().key, opened });
    return inside.state();
  };

  it('leaves T3\'s window alone once somebody can type there, and goes in at the next start', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    await run(['--for-page', '--ahead', '0.1.19']);
    // Fetched, and not unpacked yet.
    for (const name of ['interface.new', 'interface.new.json']) fs.rmSync(at(name), { recursive: true, force: true });
    slowDisk(4);
    const now = await windowOpens(FRESH_MS - 3_000);
    expect(synced()).toBe(1);
    expect(read('interface/index.html')).toBe('0.1.18 1');
    expect(receipt()).toMatchObject({ version: '0.1.18' });
    expect(now).toMatchObject({ problem: null, version: '0.1.18', better: { version: '0.1.19', is: 'here' } });
    // What the disk took so long for is done, so nothing waits for it again.
    expect(await windowOpens(1_000)).toMatchObject({ version: '0.1.19', better: null });
    expect(synced()).toBe(1);
  }, 60_000);

  it('goes in at once when it was fetched ahead', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    await run(['--for-page', '--ahead', '0.1.18,0.1.19']);
    expect((await last('--look')).look.prepared).toEqual({ version: '0.1.19', n: 1 });
    slowDisk(60);
    expect(await windowOpens(1_000)).toMatchObject({ version: '0.1.19', better: null });
    expect(fs.existsSync(path.join(dir, 'synced'))).toBe(false);
  }, 30_000);

  it('goes in on a press however long that takes', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    slowDisk(1);
    expect((await run(['--for-page', '--version', '0.1.19'], { PATH: `${dir}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin` })).out).toContain('{"done":true}');
    expect(synced()).toBe(1);
    expect(read('interface/index.html')).toBe('0.1.19 1');
  });

  it('is not taken for unpacked when that was cut off', async () => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }]);
    await run(['--version', '0.1.18']);
    slowDisk(60);
    const child = spawn(process.execPath, [path.join(REPO, 'scripts/lib/inside-t3.mjs'), '--for-page', '--folder', at(), '--ahead', '0.1.19'], {
      env: { HOME: dir, PATH: `${dir}/bin:/usr/bin:/bin`, COMMAND_INBOX_PORT: '1', COMMAND_INBOX_T3_BUILDS: base }, stdio: 'ignore',
    });
    const ended = new Promise((resolve) => child.on('close', resolve));
    await vi.waitFor(() => expect(synced()).toBe(1), 10_000);
    child.kill('SIGTERM');
    await ended;
    expect((await last('--look')).look).toMatchObject({ prepared: null, fetched: [{ version: '0.1.18' }, { version: '0.1.19' }] });
    fs.rmSync(path.join(dir, 'bin'), { recursive: true });
    expect(await last('--saved', '--version', '0.1.19')).toEqual({ done: true });
    expect(read('interface/index.html')).toBe('0.1.19 1');
  }, 30_000);
});

describe('What is no good', () => {
  const kept = async () => {
    offer([{ t3: '0.1.18' }]);
    await run(['--version', '0.1.18']);
  };
  const still = () => {
    expect(read('interface/index.html')).toBe('0.1.18 1');
    expect(receipt().version).toBe('0.1.18');
    expect(fs.readdirSync(at('archives')).filter((name) => name.endsWith('.part'))).toEqual([]);
  };

  it.each<[string, Entry[]]>([
    ['a link', [{ name: 'index.html', text: 'x' }, { name: 'assets', kind: '2', link: '/tmp' }]],
    ['a hard link', [{ name: 'index.html', text: 'x' }, { name: 'other', kind: '1', link: 'index.html' }]],
    ['a device', [{ name: 'index.html', text: 'x' }, { name: 'disk', kind: '4' }]],
    ['a path outside', [{ name: 'index.html', text: 'x' }, { name: '../outside', text: 'x' }]],
    ['a path outside, further in', [{ name: 'index.html', text: 'x' }, { name: './assets/../../outside', text: 'x' }]],
    ['a path from the top', [{ name: 'index.html', text: 'x' }, { name: '/tmp/outside', text: 'x' }]],
    ['a path outside in a long name', [{ name: 'index.html', text: 'x' }, { name: 'long', kind: 'L', text: '../outside\0' }, { name: 'plain', text: 'x' }]],
    ['a path outside in a pax name', [{ name: 'index.html', text: 'x' }, { name: 'pax', kind: 'x', text: '19 path=../outside\n' }, { name: 'plain', text: 'x' }]],
    ['one file twice', [{ name: 'index.html', text: 'x' }, { name: './index.html', text: 'y' }]],
    ['no index.html', [{ name: 'web/index.html', text: 'x' }]],
    ['an index.html that is a folder', [{ name: 'index.html/', kind: '5' }, { name: 'index.html/app.js', text: 'x' }]],
    ['a companion.json', [{ name: 'index.html', text: 'x' }, { name: 'Companion.json', text: '{"address":"https://elsewhere.example"}' }]],
    ['a 3D model', [{ name: 'index.html', text: 'x' }, { name: 'assets/phone.glb', text: 'x' }]],
  ])('refuses an archive with %s', async (_, entries) => {
    await kept();
    offer([{ t3: '0.1.19', bytes: archive(entries) }]);
    expect((await last('--version', '0.1.19')).stop.why).toBe('bad');
    expect(fs.existsSync(path.join(dir, 'outside'))).toBe(false);
    expect(fs.existsSync(at('outside'))).toBe(false);
    still();
  });

  it('refuses another checksum, another size, half an archive and a list that is none', async () => {
    await kept();
    const bytes = whole('0.1.19');
    offer([{ t3: '0.1.19', bytes, sha256: 'a'.repeat(64) }]);
    expect((await last('--version', '0.1.19')).stop.why).toBe('bad');
    offer([{ t3: '0.1.19', bytes, size: bytes.length - 1 }]);
    expect((await last('--version', '0.1.19')).stop).toMatchObject({ why: 'bad', words: expect.stringContaining('larger') });
    offer([{ t3: '0.1.19', bytes, size: bytes.length + 1 }]);
    expect((await last('--version', '0.1.19')).stop.why).toBe('bad');
    offer([{ t3: '0.1.19', bytes: archive([{ name: 'index.html', text: 'x' }], false) }]);
    expect((await last('--version', '0.1.19')).stop.why).toBe('bad');
    offer([{ t3: '0.1.19' }]);
    files['dusk-for-t3-0.1.19-1.tar.gz'] = (answer) => {
      answer.writeHead(200, { 'content-length': bytes.length }).write(bytes.subarray(0, 40));
      setTimeout(() => answer.destroy(), 50);
    };
    expect((await last('--version', '0.1.19')).stop.why).toBe('offline');
    files['builds.json'] = Buffer.from('<html>Sign in to the network</html>');
    expect((await last('--version', '0.1.19')).stop.why).toBe('bad');
    files['builds.json'] = Buffer.from('{"format":2}');
    expect((await last('--version', '0.1.19')).stop.words).toContain('too old');
    files['builds.json'] = (answer) => { answer.writeHead(503).end(); };
    expect((await last('--version', '0.1.19')).stop).toMatchObject({ why: 'offline', words: expect.stringContaining('503') });
    still();
  }, 60_000);

  it('takes no file that the list names otherwise than agreed', async () => {
    offer([{ t3: '0.1.18' }]);
    const list = JSON.parse(String(files['builds.json']));
    list.builds[0].file = '../../elsewhere.tar.gz';
    files['builds.json'] = Buffer.from(JSON.stringify(list));
    expect((await last('--version', '0.1.18')).stop.why).toBe('none');
    expect(asked).toEqual(['builds.json']);
  });

  it('leads T3\'s window only to this computer or over https', async () => {
    offer([{ t3: '0.1.18' }]);
    const listens = (env: Record<string, string>) => run(['--for-page', '--again', '--version', '0.1.18'], { COMMAND_INBOX_HOST: '192.0.2.7', ...env });
    expect((await listens({})).out).toContain('listens only at http://192.0.2.7:1');
    expect((await listens({ COMMAND_INBOX_TAILSCALE_URL: 'https://studio.example.ts.net/' })).code).toBe(0);
    expect(JSON.parse(read('interface/companion.json')).address).toBe('https://studio.example.ts.net');
  });
});

describe('Taking it away', () => {
  it('leaves nothing, and nothing of the person\'s goes', async () => {
    offer([{ t3: '0.1.18' }]);
    await run(['--version', '0.1.18']);
    fs.writeFileSync(at('interface/note'), 'mine');
    expect((await last('--take-away')).stop.words).toContain('interface/note is not from this command');
    expect(read('interface/index.html')).toBe('0.1.18 1');
    fs.renameSync(at('interface/note'), at('note'));
    expect(await last('--take-away')).toEqual({ done: true });
    expect(fs.readdirSync(at())).toEqual(['note']);
    // The folder is no longer the command's own.
    expect((await last('--version', '0.1.18')).stop.words).toMatch(/has other files in it\. Move them away/);
    fs.rmSync(at('note'));
    await run(['--version', '0.1.18']);
    await run(['--take-away']);
    expect(fs.existsSync(at())).toBe(false);
  });

  it.each(['interface.new.json.new', 'made.json.new', 'archives/builds.json.new', 'archives/dusk-for-t3-0.1.19-1.tar.gz.part'])('leaves nothing after a run that was cut off while it wrote %s', async (half) => {
    offer([{ t3: '0.1.18' }]);
    await run(['--version', '0.1.18']);
    fs.writeFileSync(at(half), '{"ver');
    expect(await last('--take-away')).toEqual({ done: true });
    expect(fs.existsSync(at())).toBe(false);
    expect(await last('--version', '0.1.18')).toEqual({ done: true });
  });

  it.each(['archives/note', 'archives/dusk-for-t3-notes.tar.gz', 'interface.new/note'])('keeps %s, which is the person\'s, and says so', async (mine) => {
    offer([{ t3: '0.1.18' }, { t3: '0.1.19' }, { t3: '0.1.20' }]);
    await run(['--version', '0.1.18']);
    await run(['--for-page', '--ahead', '0.1.19']);
    fs.writeFileSync(at(mine), 'mine');
    for (const args of [['--take-away'], ['--version', '0.1.20']]) {
      expect((await last(...args)).stop?.words, args[0]).toContain(`${mine} is not from this command`);
      expect(read(mine)).toBe('mine');
      expect(read('interface/index.html')).toBe('0.1.18 1');
    }
    fs.rmSync(at(mine));
    expect(await last('--take-away')).toEqual({ done: true });
    expect(fs.existsSync(at())).toBe(false);
  });
});
