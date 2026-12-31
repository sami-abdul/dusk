import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

/* What the rig with real T3 servers can get wrong without a T3. */

const rig = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/t3-rig');
const load = (file: string) => import(new URL(`../../../scripts/t3-rig/lib/${file}`, import.meta.url).href);
// The copies of T3 that the rig keeps are not this computer's own.
const state = fs.mkdtempSync(path.join(os.tmpdir(), 't3-rig-'));
vi.stubEnv('T3_RIG_HOME', state);
afterAll(() => fs.rmSync(state, { recursive: true, force: true }));
const { openAlert, subscription } = await load('alerts.mjs');
const { fetchT3 } = await load('fetch.mjs');
const { Rig, ensureImage, keep } = await load('rig.mjs');

it('installs the library the server imports from the chosen build alone', async () => {
  const folder = path.join(state, 'build');
  const library = path.join(folder, 'scripts/lib');
  const installed = path.join(state, 'laptop/dusk/scripts/lib');
  for (const part of ['node_modules', 'packages']) fs.mkdirSync(path.join(folder, part), { recursive: true });
  fs.writeFileSync(path.join(folder, 'package.json'), '{}');
  fs.cpSync(path.join(rig, '../lib'), library, { recursive: true });
  const install = () => Rig.prototype.installDusk.call({ home: () => path.join(state, 'laptop'), save: vi.fn() }, { folder });
  await install();
  expect(fs.readdirSync(installed, { recursive: true }).sort()).toEqual(fs.readdirSync(library, { recursive: true }).sort());
  fs.rmSync(library, { recursive: true });
  await install();
  expect(fs.existsSync(installed)).toBe(false);
});

describe('an alert, as the browser of the rig gets it', () => {
  it('can be read as Dusk sends it', () => {
    const wanted = subscription();
    const said = { title: 'Paint the door', body: 'Say yes or no. ✓' };
    const { body } = webpush.generateRequestDetails(wanted.body, JSON.stringify(said), {
      vapidDetails: { subject: 'mailto:dana@example.test', ...webpush.generateVAPIDKeys() },
    });
    expect(openAlert(body, wanted)).toEqual(said);
  });
});

describe('Connect, as the rig presses it', () => {
  const [button, before] = ['/api/environments/connect', '/api/environments/pair-linked'];
  /** What a Dusk with these routes is asked. It shows the linked machine at the third look, and refuses a press before that. */
  async function presses(...routes: string[]) {
    let looks = 0;
    const pressed: string[] = [];
    await Rig.prototype.connectLinked.call({
      dusk: async (route: string) => {
        if (route.endsWith('/setup-map')) return { machines: ++looks < 3 ? [] : [{ environmentId: 'studio' }] };
        pressed.push(route);
        if (looks < 3 || !routes.includes(route)) throw Object.assign(new Error('Not found'), { status: 404 });
      },
    }, 'studio');
    return pressed;
  }

  it('waits until Dusk shows the machine, and takes the older way only where there is no button', async () => {
    expect(await presses(button, before)).toEqual([button]);
    expect(await presses(before)).toEqual([button, before]);
  });
});

describe('the download of T3', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't3-fetch-'));
  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('finds the newest nightly also behind a page that is full of builds for phones', async () => {
    // It is there already, so nothing is downloaded.
    fs.mkdirSync(path.join(folder, '0.1.18-nightly.20261221.6587', 'client'), { recursive: true });
    fs.writeFileSync(path.join(folder, '0.1.18-nightly.20261221.6587', 't3'), '');
    const list = (tags: string[]) => new Response(tags.map((tag) => `<link href="https://github.com/pingdotgg/t3code/releases/tag/${tag}"/>`).join(''));
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url.slice(url.indexOf('.atom')));
      return url.endsWith('?after=mobile-ios-build%2F2') ? list(['v0.1.18-nightly.20261221.6587', 'v0.1.18-nightly.20261221.6574']) : list(['mobile-ios-build%2F1', 'mobile-ios-build%2F2']);
    });
    expect(await fetchT3('nightly', folder)).toBe('0.1.18-nightly.20261221.6587');
    expect(asked).toEqual(['.atom', '.atom?after=mobile-ios-build%2F2']);
  });

  it('takes a version that came without a page of its own, and downloads it once', async () => {
    const made = path.join(state, 'made');
    fs.mkdirSync(made);
    fs.writeFileSync(path.join(made, 't3'), 'T3');
    const name = `t3-0.1.9-linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`;
    const archive = spawnSync('tar', ['-czf', '-', '-C', made, 't3']).stdout;
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(path.basename(url));
      return new Response(url.endsWith(name) ? archive : `${createHash('sha256').update(archive).digest('hex')}  ${name}\n`);
    });
    for (let times = 0; times < 2; times++) expect(await fetchT3('0.1.9', folder)).toBe('0.1.9');
    expect(asked).toEqual(['SHA256SUMS', name]);
    expect(fs.readdirSync(path.join(folder, '0.1.9')).sort()).toEqual(['client', 't3']);
  });
});

describe('the image of the rig', () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't3-docker-'));
  const builds = path.join(bin, 'builds');
  const { PATH } = process.env;
  // As Docker words both, without the page that Docker Hub sends along.
  const hub = 'ERROR: failed to build: failed to solve: failed to fetch oauth token: unexpected status from POST request to https://auth.docker.io/token: 403 Forbidden';
  const ours = '#3 [auth] library/node:pull token for registry-1.docker.io\nERROR: failed to build: failed to solve: process "/bin/sh -c npm install" did not complete successfully: exit code: 1';
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.stubEnv('PATH', PATH!);
  });
  afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

  /** With a Docker whose first `times` builds fail with these words: the builds and the waits it came to, and whether there is an image. */
  async function build(words: string, times: number) {
    fs.writeFileSync(builds, '');
    fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
[ "$1" = build ] || exit 0
echo >> '${builds}'
[ "$(wc -l < '${builds}')" -gt ${times} ] && exit 0
printf '%s\\n' '${words}' >&2
exit 1
`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${PATH}`);
    const waits: number[] = [];
    vi.stubGlobal('setTimeout', (done: () => void, ms: number) => { waits.push(ms); setImmediate(done); });
    const image = await ensureImage().then(() => true, () => false);
    return { image, builds: fs.readFileSync(builds, 'utf8').length, waits };
  }

  it('is asked for up to three times when Docker Hub refuses, and once when the fault is ours', async () => {
    expect(await build(hub, 2)).toEqual({ image: true, builds: 3, waits: [10_000, 10_000] });
    expect(await build(hub, 3)).toEqual({ image: false, builds: 3, waits: [10_000, 10_000] });
    expect(await build(ours, 1)).toEqual({ image: false, builds: 1, waits: [] });
  });
});

describe('the copy of T3 that the rig keeps', () => {
  it('brings the page along when a person built T3 again, and leaves the one before to a rig that runs on it', () => {
    const own = path.join(state, 'built');
    /** Both builds have the same size, and the second one is newer than the copy. */
    const build = (words: string, at = Date.now()) => {
      fs.mkdirSync(path.join(own, 'client'), { recursive: true });
      for (const file of ['t3', 'client/index.html']) fs.writeFileSync(path.join(own, file), words);
      fs.utimesSync(path.join(own, 't3'), at / 1000, at / 1000);
    };
    const kept = () => {
      const { file } = keep({ version: '0.1.18', file: path.join(own, 't3') });
      return [file, path.join(path.dirname(file), 'client/index.html')].map((one) => fs.readFileSync(one, 'utf8'));
    };
    build('one');
    expect(kept()).toEqual(['one', 'one']);
    build('two', Date.now() + 60_000);
    expect(kept()).toEqual(['two', 'two']);
    const copies = path.join(state, 'programs', '0.1.18');
    const before = fs.readdirSync(copies).filter((name) => name.startsWith('client.before-'));
    expect(before.map((name) => fs.readFileSync(path.join(copies, name, 'index.html'), 'utf8'))).toEqual(['one']);
  });
});

describe('the small history reader of the rig', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't3-history-'));
  const db = path.join(folder, 'state.sqlite');
  const made = new DatabaseSync(db);
  made.exec("CREATE TABLE threads (title TEXT); INSERT INTO threads VALUES ('One'), ('Two'), ('Three')");
  made.close();
  const read = (query: string, ...more: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(rig, 'machine/t3-history.mjs'),
      'sql', '--json', '--db', db, ...more, query], { encoding: 'utf8' });
    return { status, stdout: stdout.trim(), stderr: stderr.trim() };
  };

  it("answers as the kit's does: rows, no rows, an error", () => {
    expect(read('SELECT title FROM threads', '--max-rows', '2')).toEqual({ status: 0, stdout: '[{"title":"One"},{"title":"Two"}]', stderr: '' });
    expect(read("SELECT title FROM threads WHERE title = 'Four'")).toEqual({ status: 1, stdout: '[]', stderr: '' });
    expect(read('SELECT colour FROM threads')).toMatchObject({ status: 2, stdout: '', stderr: 't3-history: no such column: colour' });
    expect(read('DELETE FROM threads')).toMatchObject({ status: 2, stderr: expect.stringContaining('readonly') });
    fs.rmSync(folder, { recursive: true });
  });
});
