import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* The ready builds of T3's interface: which ones a run makes, what it publishes, and what it never does. GitHub's answers are made up. */

const REPO = path.resolve(import.meta.dirname, '../../..');
const lib = (name: string) => import(path.join(REPO, 'scripts/t3-builds/lib', name));
const { afterRun, candidates, EMPTY, issueText, leftOver, LINES, listing, nameOf, noMachine, newestFirst, plain, readList, readName, readRun, versionsIn, whatToBuild } = await lib('rules.mjs');
const { naming, pack, PAPERS, problemOf, sha256 } = await lib('archive.mjs');
const { isInOrder, listOf, publish } = await lib('publishing.mjs');
const { addressOf, WORDS } = await lib('names.mjs');

const NOW = '2026-12-29T12:00:00Z';
const COMMIT = 'c'.repeat(40);
const nightly = (n: number) => `0.1.19-nightly.202612${String(10 + Math.floor(n / 4)).padStart(2, '0')}.${6000 + n}`;
const build = (t3: string, more = {}) => ({ t3, n: 1, commit: COMMIT, dusk: COMMIT, parts: 'now', file: nameOf(t3, (more as { n?: number }).n ?? 1), sha256: 'a'.repeat(64), bytes: 5, made: '2026-12-28T12:00:00Z', ...more });
const list = (more = {}) => ({ ...EMPTY, ...more });

let dir = '';
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-builds-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the versions of T3', () => {
  it('come from its tags, each with the commit that a tag leads to', () => {
    const tags = [`${'1'.repeat(40)}\trefs/tags/v0.1.18`, `${'2'.repeat(40)}\trefs/tags/v0.1.18^{}`, `${'3'.repeat(40)}\trefs/tags/v0.1.19-nightly.20261228.6952`,
      `${'4'.repeat(40)}\trefs/tags/android-beta-884`, `${'5'.repeat(40)}\trefs/tags/v0.1.19-beta.1`, ''].join('\n');
    expect([...versionsIn(tags)]).toEqual([['0.1.18', '2'.repeat(40)], ['0.1.19-nightly.20261228.6952', '3'.repeat(40)]]);
  });

  it('are sorted by their numbers, a stable one after its own nightlies', () => {
    expect(['0.1.9', '0.1.18-nightly.20261226.6805', '0.1.18', '0.1.19-nightly.20261226.6820', '0.1.18-nightly.20261226.999', '0.2.0'].sort(newestFirst))
      .toEqual(['0.2.0', '0.1.19-nightly.20261226.6820', '0.1.18', '0.1.18-nightly.20261226.6805', '0.1.18-nightly.20261226.999', '0.1.9']);
    expect(candidates(['0.1.15', '0.1.16', '0.1.17'])).toEqual(['0.1.17', '0.1.16']);
  });
});

describe('what a look starts', () => {
  const nightlies = Array.from({ length: 24 }, (_, i) => nightly(24 - i));
  const released = ['0.1.18', '0.1.17', '0.1.16', ...nightlies];
  const names = (more: object) => whatToBuild({ list: list(), released, parts: 'now', ...more }).builds.map((one: { t3: string }) => one.t3);

  it('is first two stable versions and four nightlies, and the next look goes on', () => {
    expect(names({})).toEqual([...nightlies.slice(0, 4), '0.1.18', '0.1.17']);
    const there = list({ builds: [...nightlies.slice(0, 4), '0.1.18', '0.1.17'].map((t3) => build(t3)) });
    expect(names({ list: there })).toEqual([...nightlies.slice(4, 10)]);
  });

  it('is nothing when each version has its build, and never a nightly beyond the newest 20', () => {
    const all = list({ builds: [...released.slice(0, 3), ...nightlies.slice(0, 20)].map((t3) => build(t3)) });
    expect(names({ list: all })).toEqual([]);
    expect(whatToBuild({ list: all, released, parts: 'now' }).stay).toEqual(nightlies.slice(0, 20));
  });

  it('is all of it again when what we add changed, under the next number', () => {
    const old = list({ builds: [build('0.1.18', { parts: 'before', n: 3 }), build(nightlies[0]!)] });
    const { builds } = whatToBuild({ list: old, released: ['0.1.18', nightlies[0]], parts: 'now' });
    expect(builds).toEqual([{ t3: '0.1.18', n: 4, line: 1 }]);
  });

  it('never has a number that a file in the release has, whoever put it there', () => {
    const files = ['builds.json', nameOf('0.1.18', 6), nameOf('0.1.17', 9)];
    expect(whatToBuild({ list: list({ builds: [build('0.1.18', { parts: 'before', n: 3 })] }), released: ['0.1.18'], parts: 'now', files }).builds).toMatchObject([{ n: 7 }]);
  });

  it('is no version that is under way, not even when a person asks, and no more than six at a time', () => {
    const active = [{ t3: '0.1.18', n: 1, line: 1 }, { t3: nightlies[0], n: 1, line: 2 }];
    expect(names({ active })).toEqual([...nightlies.slice(1, 4), '0.1.17']);
    expect(names({ active, asked: ['0.1.18', '0.1.16'] })).toEqual(['0.1.16']);
    expect(names({ active: nightlies.slice(0, 9).map((t3) => ({ t3, n: 1, line: 1 })) })).toEqual([]);
  });

  it('is spread over four lines, the emptiest first, however many a person asks for', () => {
    const linesOf = (more: object) => whatToBuild({ list: list(), released, parts: 'now', ...more }).builds.map((one: { line: number }) => one.line);
    expect(linesOf({ asked: released.slice(0, 13) })).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4, 1]);
    expect(linesOf({ asked: ['0.1.16', '0.1.17'], active: [{ t3: '0.1.18', n: 1, line: 1 }, { t3: nightlies[0], n: 1, line: 3 }] })).toEqual([2, 4]);
  });

  it('is found again by the name that the workflow gives its run', () => {
    const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/t3-build.yml'), 'utf8');
    const [, form, ...inputs] = /format\('([^']+)', inputs\.(\w+), inputs\.(\w+), inputs\.(\w+)\)/.exec(workflow)!;
    const values: Record<string, string> = { version: nightly(1), number: '12', line: '3' };
    expect(readRun(form!.replace(/\{(\d)\}/g, (_, i) => values[inputs[i]!]!))).toEqual({ t3: nightly(1), n: 12, line: 3 });
    expect(readRun('the lists of the t3 builds')).toBeNull();
    expect(workflow).toContain(`options: [${Array.from({ length: LINES }, (_, i) => `'${i + 1}'`).join(', ')}]`);
  });

  it('leaves out a version that went wrong three times, until what we add changes or a person asks', () => {
    const tried = [{ t3: '0.1.18', parts: 'now', count: 3, why: 'x', since: NOW }, { t3: '0.1.17', parts: 'now', count: 2, why: 'x', since: NOW }];
    const input = { list: list({ tried }), released: ['0.1.18', '0.1.17'] };
    expect(names(input)).toEqual(['0.1.17']);
    expect(names({ ...input, parts: 'next' })).toEqual(['0.1.18', '0.1.17']);
    expect(names({ ...input, asked: ['0.1.18'] })).toEqual(['0.1.18']);
  });
});

describe('the lists after a run', () => {
  const after = (before: object, more: object) => afterRun(before, { made: [], failed: [], stay: [], parts: 'now', now: NOW, ...more });

  it('keep every build of another run, and an older one never takes the place of a newer', () => {
    const before = list({ builds: [build('0.1.18', { n: 2 }), build('0.1.17')] });
    const { builds } = after(before, { made: [build('0.1.18', { n: 2, made: NOW }), build('0.1.16')] });
    expect(builds.map((one: { t3: string; made: string }) => [one.t3, one.made === NOW])).toEqual([['0.1.18', false], ['0.1.17', false], ['0.1.16', false]]);
  });

  it('call a version unfit at once when the entry has no place, and else after the third time', () => {
    const misfit = after(list(), { failed: [{ t3: '0.1.18', why: 'The entry has no place.', misfit: true }] });
    expect(misfit.unfit).toEqual([{ t3: '0.1.18', why: 'The entry has no place.', since: NOW }]);
    let now = list();
    const counts = [1, 2, 3].map(() => (now = after(now, { failed: [{ t3: '0.1.18', why: 'It broke.' }] })).unfit.length);
    expect(counts).toEqual([0, 0, 1]);
    expect(after(now, { made: [build('0.1.18')] })).toMatchObject({ unfit: [], tried: [], builds: [{ t3: '0.1.18' }] });
  });

  it('try a version once a day after the third time, and one without a place only when what we add changes', () => {
    let now = list();
    for (let i = 0; i < 3; i++) now = after(now, { failed: [{ t3: '0.1.18', why: 'The machine gave no answer.' }] });
    expect(now.unfit).toHaveLength(1);
    const names = (at: string) => whatToBuild({ list: now, released: ['0.1.18'], parts: 'now', now: at }).builds.length;
    expect([names('2026-12-30T11:59:00Z'), names('2026-12-30T12:00:00Z')]).toEqual([0, 1]);
    now = after(now, { failed: [{ t3: '0.1.18', why: 'The entry has no place.', misfit: true }] });
    expect(names('2027-12-30T12:00:00Z')).toBe(0);
  });

  it('say nothing of a version with a current build when another one, which a person asked for, goes wrong', () => {
    const now = after(list({ builds: [build('0.1.18')] }), { failed: [{ t3: '0.1.18', why: 'It broke.', misfit: true }] });
    expect(now).toMatchObject({ unfit: [], tried: [], builds: [{ t3: '0.1.18' }] });
  });

  it('do not call a version unfit that still has the build before', () => {
    const failed = [{ t3: '0.1.18', why: 'It broke.', misfit: true }];
    const now = after(list({ builds: [build('0.1.18', { parts: 'before' })] }), { failed });
    expect(now).toMatchObject({ unfit: [], builds: [{ t3: '0.1.18' }], tried: [{ count: 3 }] });
    expect(issueText(now)).toContain('the build before stays');
  });

  it('drop nightlies that are no longer among the newest, also those that failed', () => {
    const [stays, goes] = [nightly(9), nightly(1)];
    const before = list({ builds: [build(stays), build(goes), build('0.1.16')], tried: [{ t3: goes, parts: 'now', count: 3, why: 'x', since: NOW }] });
    const now = after(before, { stay: [stays] });
    expect(now.builds.map((one: { t3: string }) => one.t3)).toEqual([stays, '0.1.16']);
    expect(now.tried).toEqual([]);
  });

  it('keep a nightly that came out and was published while this run was on its way', () => {
    const [late, newest] = [nightly(9), nightly(8)];
    const now = after(list({ builds: [build(late), build(newest)] }), { stay: [newest], made: [build(nightly(7))] });
    expect(now.builds.map((one: { t3: string }) => one.t3)).toEqual([late, newest]);
  });

  it('take away only archives of this workflow that were replaced over an hour ago, and nightlies beyond the newest', () => {
    const bot = { login: 'github-actions[bot]' };
    const names = [nameOf('0.1.17', 1), nameOf('0.1.17', 2), nameOf('0.1.17', 3), nameOf('0.1.16', 1), nameOf(nightly(5), 1), nameOf(nightly(6), 1), 'notes.txt', 'builds.json'];
    const files = [...names.map((name) => ({ name, uploader: bot })), { name: nameOf('0.1.17', 0), uploader: { login: 'someone' } }];
    const goes = (made: string, stay: string[]) => leftOver(files, list({ builds: [build('0.1.17', { n: 2, made })] }), stay, NOW).map((one: { name: string }) => one.name);
    expect(goes('2026-12-29T10:59:59Z', [nightly(7), nightly(6)])).toEqual([nameOf('0.1.17', 1), nameOf(nightly(5), 1)]);
    expect(goes('2026-12-29T11:00:00Z', [nightly(5)])).toEqual([]);
    // Nobody knows T3's versions.
    expect(goes(NOW, [])).toEqual([]);
  });

  it('come from what is true in the list before, and from nothing else in it', () => {
    const good = build('0.1.18', { dusk: COMMIT });
    const held = { name: good.file, state: 'uploaded', size: 5, digest: `sha256:${good.sha256}` };
    const read = (one: unknown, file: object = held) => readList(JSON.stringify({ format: 1, builds: [one, good.t3 === '0.1.18' ? {} : null] }), [file]).builds;
    expect(read(good)).toEqual([good]);
    for (const [field, value] of Object.entries({ t3: '0.1', n: '1', commit: 'main', dusk: null, parts: '', file: nameOf('0.1.18', 2), sha256: 'b'.repeat(64), bytes: 6, made: 'today' })) {
      expect([field, read({ ...good, [field]: value })]).toEqual([field, []]);
      expect([field, read({ ...good, [field]: undefined })]).toEqual([field, []]);
    }
    for (const other of [{ name: 'x' }, { size: 6 }, { digest: `sha256:${'b'.repeat(64)}` }, { state: 'starter' }]) expect(read(good, { ...held, ...other })).toEqual([]);
    const once = { t3: '0.1.17', parts: 'now', count: 1, why: 'x', since: NOW };
    const all = { format: 1, builds: null, unfit: {}, tried: [null, once, { ...once, count: 'many' }, { ...once, why: '`x` @someone' }, { ...once, again: 5 }] };
    expect(readList(JSON.stringify(all), [])).toEqual({ ...EMPTY, tried: [once] });
    for (const text of [null, '', '<html>', 'null', '[]', '5', '{"format":2,"builds":[]}', '{"format":1}']) expect(readList(text, [])).toEqual(EMPTY);
    expect(readName('dusk-for-t3-0.1.18-2.tar.gz')).toEqual({ t3: '0.1.18', n: 2 });
    expect(readName('dusk-for-t3-../x-2.tar.gz')).toBeNull();
  });

  it('put no name to call, link or markup of a stranger into the issue', () => {
    expect(plain('Error: `x` <img> @someone [a](https://evil.example/x)\n#12')).toBe('Error: x img someone a(an address 12');
    expect(plain('see www.evil.example/x and GH-12')).toBe('see an address and GH 12');
    for (const address of ['ftp://evil.example/x', 'mailto:a@b.example', 'xmpp:a@b.example/x', 'ht@tps://evil.example', 'HTTPS://evil.example', 'x+y://evil.example']) expect(plain(`see ${address} now`)).toBe('see an address now');
    expect(plain('TypeError: x is no function at src/a.ts:12:3')).toBe('TypeError: x is no function at src/a.ts:12:3');
    // And GitHub makes nothing of what stands there as code.
    const tried = [{ t3: '0.1.18', parts: 'now', count: 3, why: plain('`_x_ **b** evil.example/x closes #1`'), since: NOW }];
    expect(issueText(list({ tried }))).toMatch(/^- \*\*0\.1\.18\*\*, since 2026-12-29, no build: `[^`\n]+`$/m);
    expect(plain('')).toBe('It ended without a word.');
    expect(plain('y'.repeat(900)).length).toBe(200);
  });
});

describe('the listing for the public directory', () => {
  const about = (builds: object[]) => listing(list({ builds }), { words: { ...WORDS, screenshots: [] }, repository: 'https://github.com/a/b', owner: 'a', addressOf });

  it('has the newest stable version as its default and at most 32 builds, each with its own checksum', () => {
    const builds = [...Array.from({ length: 40 }, (_, i) => build(nightly(40 - i))), build('0.1.18', { sha256: 'b'.repeat(64) }), build('0.1.17')];
    const { install, t3Versions } = about(builds);
    expect(install.url).toBe(addressOf(nameOf('0.1.18', 1)));
    expect(install.sha256).toBe('b'.repeat(64));
    expect(Object.keys(install.builds)).toHaveLength(32);
    expect(t3Versions.slice(0, 3)).toEqual(['0.1.18', '0.1.17', nightly(40)]);
    expect(about([])).toBeNull();
  });

  it('says first that it is unofficial and what it needs, in the lengths that the directory takes', () => {
    const { tagline, description, tags, highlights, name, author } = about([build('0.1.18')]);
    expect(tagline).toMatch(/unofficial.*needs/i);
    expect(description).toMatch(/^\w+ is unofficial\. It is not affiliated with, endorsed by or maintained by T3 Tools, Inc\./);
    expect([tagline.length <= 140, description.length <= 2000, tags.length <= 8, highlights.length <= 6]).toEqual([true, true, true, true]);
    expect(highlights.every((one: string) => one.length <= 140)).toBe(true);
    expect(name).toMatch(/^[a-z0-9][a-z0-9.-]{0,63}$/);
    expect(author).toEqual({ name: 'a', handle: '@a', url: 'https://github.com/a' });
  });
});

/** A folder as T3's build leaves it, packed. */
function archive(more: Record<string, string> = {}, links: Record<string, string> = {}) {
  const folder = fs.mkdtempSync(path.join(dir, 'made-'));
  for (const [name, text] of Object.entries({ 'index.html': '<title>x</title>', 'assets/app-1.js': 'app', ...Object.fromEntries(PAPERS.map((one: string) => [one, one])), ...more })) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
  for (const [name, to] of Object.entries(links)) fs.symlinkSync(to, path.join(folder, name));
  const file = path.join(dir, `${path.basename(folder)}.tar.gz`);
  pack(folder, file, 1_700_000_000);
  return fs.readFileSync(file);
}

// `tar` of macOS has none of the options that make an archive the same each time. The workflow packs on Linux.
describe.skipIf(process.platform !== 'linux')('an archive', () => {
  it('is the same for the same files, and passes', () => {
    const [one, two] = [archive(), archive()];
    expect(sha256(one)).toBe(sha256(two));
    expect(problemOf(one)).toBeNull();
  });

  it('is refused with a link, a source map, private settings, a missing license or no start page', () => {
    expect(problemOf(archive({}, { 'assets/out': '/etc/passwd' }))).toContain('neither a file nor a folder');
    expect(problemOf(archive({ 'assets/app-1.js.map': '{}' }))).toContain('has no place in it');
    expect(problemOf(archive({ '.env.local': 'x' }))).toContain('has no place in it');
    // Models that nobody may hand on, and the address of a person's own computer, which would lead everybody there.
    for (const name of ['assets/iphone-duo-1.glb', 'assets/a.USDZ', 'assets/a.gltf', 'companion.json']) expect(problemOf(archive({ [name]: '{}' }))).toBe(`${name} has no place in it`);
    const without = (name: string) => {
      const folder = fs.mkdtempSync(path.join(dir, 'less-'));
      for (const one of ['index.html', ...PAPERS]) if (one !== name) fs.writeFileSync(path.join(folder, one), 'x');
      pack(folder, path.join(dir, 'less.tar.gz'), 0);
      return problemOf(fs.readFileSync(path.join(dir, 'less.tar.gz')));
    };
    expect(without('LICENSE-T3-CODE.txt')).toBe('LICENSE-T3-CODE.txt is missing');
    expect(without('LICENSE-GNU-3.0.txt')).toBe('LICENSE-GNU-3.0.txt is missing');
    expect(without('index.html')).toBe('index.html is missing');
    expect(problemOf(Buffer.from('no archive'))).toBe('it cannot be unpacked');
  });

  it('is refused when a name in it leads out of the folder', () => {
    fs.mkdirSync(path.join(dir, 'in'));
    fs.writeFileSync(path.join(dir, 'outside.txt'), 'x');
    execFileSync('tar', ['--format=ustar', '-P', '-czf', path.join(dir, 'out.tar.gz'), '-C', path.join(dir, 'in'), '../outside.txt']);
    expect(problemOf(fs.readFileSync(path.join(dir, 'out.tar.gz')))).toContain('is no name for a file');
  });

  it('hides nothing behind what a reader would skip', () => {
    const tar = zlib.gunzipSync(archive());
    /** One header, with its sum, and nothing in the file. */
    const head = (name: string, kind: string, prefix = '') => {
      const block = Buffer.alloc(512);
      block.write(name, 0);
      block.write('0000644\0', 100);
      block.write('00000000000\0', 124);
      block.write('        ', 148);
      block.write(kind, 156);
      block.write('ustar\x0000', 257, 'latin1');
      block.write(prefix, 345);
      block.write(`${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
      return block;
    };
    const end = tar.length - 512 * [...Array(tar.length / 512).keys()].findIndex((i) => tar.subarray(tar.length - 512 * (i + 1), tar.length - 512 * i).some(Boolean));
    const withMore = (...more: Buffer[]) => problemOf(zlib.gzipSync(Buffer.concat([tar.subarray(0, end), ...more, Buffer.alloc(1024)])));
    expect(withMore()).toBeNull();
    expect(withMore(head('more.js', '0'))).toBeNull();
    expect(withMore(head('', '0', 'evil'), head('link', '2'))).toBe('it is no archive of the form we make');
    expect(withMore(Buffer.alloc(1024), head('link', '2'))).toBe('it does not end as an archive does');
    const wrongSum = head('x', '0');
    wrongSum[0] = 121;
    expect(withMore(wrongSum)).toBe('it is no archive of the form we make');
    expect(problemOf(zlib.gzipSync(tar.subarray(0, end)))).toBe('it does not end as an archive does');
  });

  it('is searched for the folders of the machine that made it', () => {
    const folder = path.join(dir, 'told');
    fs.mkdirSync(path.join(folder, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'assets/a.js'), 'x="/tmp/t3-build-1/source"');
    expect(naming(folder, ['/tmp/t3-build-1'])).toEqual(['assets/a.js']);
    expect(naming(folder, ['/tmp/t3-build-2'])).toEqual([]);
  });
});

/** GitHub's release and issues, as far as a run sees them. Every change is written down in `did`. */
function madeUpGitHub() {
  type File = { id: number; name: string; bytes: Buffer; state: string; size: number; digest: string; uploader: { login: string } };
  let next = 1;
  const state = { release: null as null | { id: number }, files: [] as File[], issues: [] as { number: number; state: string; body: string }[], did: [] as string[], stopAt: '', cutAfter: Infinity };
  const note = (what: string) => {
    if ((state.stopAt && what.startsWith(state.stopAt)) || state.did.length === state.cutAfter) throw new Error('cut off');
    state.did.push(what);
  };
  const about = (bytes: Buffer) => ({ bytes, size: bytes.length, digest: `sha256:${sha256(bytes)}`, state: 'uploaded' });
  const gh = {
    release: async () => state.release,
    makeRelease: async () => { note('release'); return (state.release = { id: 1 }); },
    files: async () => [...state.files],
    read: async ({ id }: File) => state.files.find((one) => one.id === id)!.bytes.toString(),
    upload: async (_: object, name: string, bytes: Buffer) => {
      note(`upload ${name}`);
      if (state.files.some((one) => one.name === name)) throw new Error('GitHub answered 422');
      const file = { id: next++, name, ...about(Buffer.from(bytes)), uploader: { login: 'github-actions[bot]' } };
      state.files.push(file);
      return { id: file.id, size: file.size, digest: file.digest };
    },
    rename: async ({ id }: File, name: string) => { note(`name ${name}`); state.files.find((one) => one.id === id)!.name = name; },
    remove: async ({ id }: File) => { note(`remove ${state.files.find((one) => one.id === id)!.name}`); state.files = state.files.filter((one) => one.id !== id); },
    issues: async () => state.issues,
    openIssue: async (_: string, body: string) => { state.issues.push({ number: 7, state: 'open', body }); },
    changeIssue: async ({ number }: { number: number }, change: object) => { Object.assign(state.issues.find((one) => one.number === number)!, change); },
  };
  const held = () => state.files.map((one) => one.name).sort();
  const builds = () => JSON.parse(state.files.find((one) => one.name === 'builds.json')!.bytes.toString());
  return { state, gh, held, builds, about };
}

describe.skipIf(process.platform !== 'linux')('publishing', () => {
  const planned = (t3: string, n = 1) => ({ t3, n, commit: COMMIT });
  const planOf = (...builds: object[]) => ({ parts: 'now', dusk: COMMIT, stay: [nightly(2), nightly(1)], builds });
  let folder = '';
  const leave = (name: string, result: object, files: Record<string, Buffer> = {}) => {
    fs.mkdirSync(path.join(folder, name), { recursive: true });
    fs.writeFileSync(path.join(folder, name, 'result.json'), JSON.stringify(result));
    for (const [file, bytes] of Object.entries(files)) fs.writeFileSync(path.join(folder, name, file), bytes);
  };
  const tried = (t3: string, bytes: Buffer, on = 'linux') => leave(`tried-${t3}-${on}`, { ok: true, sha256: sha256(bytes) });
  const passed = (t3: string, n = 1, bytes = archive(), on = t3.includes('-') ? ['linux'] : ['linux', 'mac']) => {
    leave(`built-${t3}`, { ok: true, commit: COMMIT }, { [nameOf(t3, n)]: bytes });
    for (const one of on) tried(t3, bytes, one);
  };
  beforeEach(() => { folder = fs.mkdtempSync(path.join(dir, 'results-')); });

  it('uploads the archives before the lists that name them, and each list is whole before the old one goes', async () => {
    const { gh, state, held, builds } = madeUpGitHub();
    passed('0.1.18');
    await publish(gh, folder, planOf(planned('0.1.18')), NOW);
    const file = nameOf('0.1.18', 1);
    expect(state.did).toEqual(['release', `upload ${file}`, 'upload builds.json.new', 'name builds.json', 'upload dusk.json.new', 'name dusk.json']);
    expect(held()).toEqual(['builds.json', file, 'dusk.json'].sort());
    const [one] = builds().builds;
    const { bytes } = state.files.find(({ name }) => name === file)!;
    expect(one).toEqual({ t3: '0.1.18', n: 1, commit: COMMIT, dusk: COMMIT, parts: 'now', file, sha256: sha256(bytes), bytes: bytes.length, made: NOW });
  });

  it('publishes nothing that was not tried, that failed, or that lies about itself', async () => {
    const { gh, state, held, builds } = madeUpGitHub();
    passed('0.1.18', 1, archive(), ['linux']);
    passed(nightly(1));
    fs.rmSync(path.join(folder, `tried-${nightly(1)}-linux`), { recursive: true });
    passed('0.1.16', 1, Buffer.from('no archive'));
    passed(nightly(2));
    leave(`built-${nightly(2)}`, { ok: true, commit: 'd'.repeat(40) });
    passed('0.2.0');
    tried('0.2.0', archive({ 'another.js': '' }), 'mac');
    // Nobody asked for this one.
    passed('9.9.9');
    leave('built-0.1.17', { ok: false, misfit: true, why: 'The entry has no place: x.' });
    const { failed } = await publish(gh, folder, planOf(planned('0.1.18'), planned(nightly(1)), planned('0.1.16'), planned('0.1.17'), planned(nightly(2)), planned('0.2.0')), NOW);
    expect(failed.map((one: { t3: string; why: string }) => [one.t3, one.why])).toEqual([
      ['0.1.18', 'The machine gave no answer.'], [nightly(1), 'The machine gave no answer.'],
      ['0.1.16', 'The archive is not right: it cannot be unpacked.'], ['0.1.17', 'The entry has no place: x.'],
      [nightly(2), "It was built from another commit than the one that T3's tag names now."],
      ['0.2.0', 'The archive is not right: it is not the one that was tried.'],
    ]);
    expect(held()).toEqual(['builds.json']);
    expect(builds().builds).toEqual([]);
    expect(state.issues).toMatchObject([{ state: 'open', body: expect.stringContaining('**0.1.17**') }]);
    // T3 took the tag away, and the build names no commit either.
    leave('built-9.9.9', { ok: true });
    expect((await publish(gh, folder, planOf({ t3: '9.9.9', n: 1 }), NOW)).failed).toMatchObject([{ t3: '9.9.9', why: expect.stringContaining('another commit') }]);
  });

  it('counts three tries before anything was ever published, half an hour apart however many looks come, and says it in the issue', async () => {
    const { gh, state, builds } = madeUpGitHub();
    leave('built-0.1.18', { ok: false, why: 'It broke.' });
    const after = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
    const starts = (minutes: number, asked: string[] | null = null) => whatToBuild({ list: builds(), released: ['0.1.18'], parts: 'now', now: after(minutes), asked }).builds.length;
    const left = [];
    for (const minutes of [0, 30, 60]) {
      await publish(gh, folder, planOf(planned('0.1.18')), after(minutes));
      left.push([starts(minutes + 1), starts(minutes + 29), starts(minutes + 30), starts(minutes + 24 * 60), state.issues.length]);
    }
    expect(left).toEqual([[0, 0, 1, 1, 0], [0, 0, 1, 1, 0], [0, 0, 0, 1, 1]]);
    // A person need not wait.
    expect(starts(61, ['0.1.18'])).toBe(1);
  });

  /** What the next looks do, each with the runs that it starts, until one finds nothing to do. Nobody helps. */
  async function heal({ gh, state, held }: ReturnType<typeof madeUpGitHub>, released: string[], parts = 'now') {
    const good = held().filter((name) => readName(name));
    const since = new Map<string, number>();
    for (let hour = 14; ; hour += 0.5) {
      const now = new Date(Date.parse('2026-12-29T00:00:00Z') + hour * 3_600_000).toISOString();
      const list = await listOf(gh, state.release);
      const { builds: due } = whatToBuild({ list, released, parts, now, files: held() });
      if (!due.length && await isInOrder(gh, state.release, { ...planOf(), parts })) break;
      expect(hour).toBeLessThan(17);
      for (const { t3, n } of due) {
        expect(held().some((name) => readName(name)?.t3 === t3 && readName(name)!.n >= n)).toBe(false);
        passed(t3, n);
        await publish(gh, folder, { ...planOf(planned(t3, n)), parts }, now);
        since.set(t3, hour);
      }
      if (!due.length) await publish(gh, folder, { ...planOf(), parts }, now);
      for (const name of good) if (!held().includes(name)) expect(hour - (since.get(readName(name)!.t3) ?? hour)).toBeGreaterThan(1);
    }
    const builds = JSON.parse(state.files.find((one) => one.name === 'builds.json')!.bytes.toString()).builds as { t3: string; parts: string; file: string; sha256: string }[];
    expect(builds.map((one) => [one.t3, one.parts])).toEqual(released.map((t3) => [t3, parts]));
    for (const { file, sha256: sum } of builds) expect(state.files.find((one) => one.name === file)?.digest).toBe(`sha256:${sum}`);
    expect(Object.keys(JSON.parse(state.files.find((one) => one.name === 'dusk.json')!.bytes.toString()).install.builds)).toEqual(released);
    expect(good.filter((name) => !held().includes(name))).toEqual([]);
    expect(state.issues).toEqual([]);
  }

  const STABLE = ['0.1.18', '0.1.17', '0.1.16'];
  type Hub = ReturnType<typeof madeUpGitHub>;
  const rewrite = (change: (list: { builds: Record<string, unknown>[] }) => unknown) => ({ state, about }: Hub) => {
    const file = state.files.find((one) => one.name === 'builds.json')!;
    Object.assign(file, about(Buffer.from(JSON.stringify(change(JSON.parse(file.bytes.toString()))))));
  };
  it.each<[string, (hub: Hub) => void]>([
    ['is gone', ({ state }) => { state.files = state.files.filter((one) => one.name !== 'builds.json'); }],
    ['is cut in half', ({ state, about }) => { Object.assign(state.files.find((one) => one.name === 'builds.json')!, about(Buffer.from('{"format":1,"bui'))); }],
    ['is empty', rewrite((list) => ({ ...list, builds: [] }))],
    ['lacks one build', rewrite((list) => ({ ...list, builds: list.builds.slice(1) }))],
    ['has an entry without a file', rewrite((list) => ({ ...list, builds: list.builds.map(({ file, ...one }) => one) }))],
    ['has entries that are nothing', rewrite((list) => ({ ...list, builds: [{}, null, ...list.builds.slice(1)], tried: null, unfit: {} }))],
    ['names an archive that somebody deleted', ({ state }) => { state.files = state.files.filter((one) => one.name !== nameOf('0.1.17', 1)); }],
    ['names an archive that somebody changed', ({ state, about }) => { Object.assign(state.files.find((one) => one.name === nameOf('0.1.17', 1))!, about(archive({ 'more.js': '' }))); }],
  ])('heals by itself when the list %s, and no archive goes before its replacement was there for an hour', async (_what, spoil) => {
    const hub = madeUpGitHub();
    for (const t3 of STABLE) {
      passed(t3);
      await publish(hub.gh, folder, planOf(planned(t3)), NOW);
    }
    spoil(hub);
    await heal(hub, STABLE);
  });

  it('heals by itself when somebody puts an older list back', async () => {
    const hub = madeUpGitHub();
    for (const [parts, n, now] of [['before', 1, NOW], ['now', 2, '2026-12-29T13:55:00Z']] as const) {
      for (const t3 of STABLE) {
        passed(t3, n);
        await publish(hub.gh, folder, { ...planOf(planned(t3, n)), parts }, now);
      }
      const file = hub.state.files.find((one) => one.name === 'builds.json')!;
      if (n === 1) hub.state.stopAt = file.bytes.toString();
    }
    const older = hub.state.stopAt;
    hub.state.stopAt = '';
    rewrite(() => JSON.parse(older))(hub);
    await heal(hub, STABLE);
  });

  it.each([['build', []], ['linux', ['built']]] as const)('counts nothing when GitHub has no machine for the step %s, however often, and the next look starts the version again', async (job, done) => {
    const { gh, state, builds, held } = madeUpGitHub();
    passed('0.1.17');
    await publish(gh, folder, planOf(planned('0.1.17')), NOW);
    const bytes = archive();
    if (done.length) leave('built-0.1.18', { ok: true, commit: COMMIT }, { [nameOf('0.1.18', 1)]: bytes });
    // Without a build the machines after it say that there is none.
    if (!done.length) for (const on of ['linux', 'mac']) leave(`tried-0.1.18-${on}`, { ok: false, why: 'There is no build to try.' });
    // What GitHub says of a run where a machine never came.
    const jobs = ['build', 'linux', 'mac'].map((name) => (name === job ? { name, status: 'completed', conclusion: 'cancelled', runner_name: '', steps: [] } : { name, status: 'completed', conclusion: 'success', runner_name: 'GitHub Actions 5', steps: [{ name: 'Set up job' }] }));
    const idle = noMachine([...jobs, { name: 'publish', status: 'in_progress', runner_name: '', steps: [] }]);
    expect(idle).toEqual([job]);
    for (let i = 0; i < 5; i++) {
      const { missed } = await publish(gh, folder, { ...planOf(planned('0.1.18')), idle }, NOW);
      expect(missed).toEqual([{ t3: '0.1.18', job }]);
      expect([builds().builds.map((one: { t3: string }) => one.t3), builds().tried, builds().unfit, state.issues]).toEqual([['0.1.17'], [], [], []]);
      expect(whatToBuild({ list: await listOf(gh, state.release), released: ['0.1.18', '0.1.17'], parts: 'now', now: NOW, files: held() }).builds).toEqual([{ t3: '0.1.18', n: 1, line: 1 }]);
    }
    // One that began and gave no answer counts as before.
    await publish(gh, folder, planOf(planned('0.1.18')), NOW);
    expect(builds().tried).toMatchObject([{ t3: '0.1.18', count: 1 }]);
  });

  it('publishes a stable version that worked on Linux when GitHub has no Mac, and none that failed on a Mac', async () => {
    const { gh, state, builds, held } = madeUpGitHub();
    passed('0.1.18', 1, archive(), ['linux']);
    const { added, missed } = await publish(gh, folder, { ...planOf(planned('0.1.18')), idle: ['mac'] }, NOW);
    expect([added.map((one: { file: string }) => one.file), missed, held()]).toEqual([[nameOf('0.1.18', 1)], [], expect.arrayContaining([nameOf('0.1.18', 1)])]);
    expect([await listOf(gh, state.release), state.issues]).toEqual([{ ...EMPTY, builds: added }, []]);

    // The Mac came and failed, came and gave no answer, or it was Linux that failed.
    passed('0.1.17');
    leave('tried-0.1.17-mac', { ok: false, why: 'The entry is not there.' });
    passed('0.1.16', 1, archive(), ['linux']);
    await publish(gh, folder, planOf(planned('0.1.17'), planned('0.1.16')), NOW);
    passed('0.1.19', 1, archive(), []);
    leave('tried-0.1.19-linux', { ok: false, why: 'T3 opened no window.' });
    await publish(gh, folder, { ...planOf(planned('0.1.19')), idle: ['mac'] }, NOW);
    expect(builds().builds.map((one: { t3: string }) => one.t3)).toEqual(['0.1.18']);
    expect(builds().tried.map((one: { t3: string; why: string }) => [one.t3, one.why])).toEqual([['0.1.19', 'T3 opened no window.'], ['0.1.17', 'The entry is not there.'], ['0.1.16', 'The machine gave no answer.']]);

    // What failed on a Mac waits for one, also after a failure on Linux, until what we add changes.
    const again = async (idle: string[], parts = 'now') => (await publish(gh, folder, { ...planOf(planned('0.1.17')), idle, parts }, NOW));
    passed('0.1.17', 1, archive(), ['linux']);
    fs.rmSync(path.join(folder, 'tried-0.1.17-mac'), { recursive: true });
    expect(await again(['mac'])).toMatchObject({ added: [], failed: [], missed: [{ t3: '0.1.17', job: 'mac' }] });
    leave('tried-0.1.17-linux', { ok: false, why: 'T3 opened no window.' });
    await again(['mac']);
    passed('0.1.17', 1, archive(), ['linux']);
    expect((await again(['mac'])).missed).toHaveLength(1);
    expect((await again(['mac'], 'later')).added).toMatchObject([{ t3: '0.1.17' }]);
  });

  it('makes no release for a version that got no machine, and takes no skipped job for one', async () => {
    const { gh, state } = madeUpGitHub();
    const { missed } = await publish(gh, folder, { ...planOf(planned('0.1.18')), idle: ['build'] }, NOW);
    expect([missed, state.release, state.did]).toEqual([[{ t3: '0.1.18', job: 'build' }], null, []]);
    expect(noMachine([{ name: 'mac', status: 'completed', conclusion: 'skipped', runner_name: null, steps: [] }])).toEqual([]);
  });

  it('changes nothing and opens no issue while GitHub does not answer', async () => {
    const { gh, state } = madeUpGitHub();
    passed('0.1.18');
    await publish(gh, folder, planOf(planned('0.1.18')), NOW);
    const before = [...state.files];
    state.did.length = 0;
    passed('0.1.17');
    const refuse = async () => { throw Object.assign(new Error('GitHub answered 403'), { final: true }); };
    for (const broken of [{ ...gh, read: refuse }, { ...gh, files: refuse }, { ...gh, release: refuse }]) {
      await expect(publish(broken, folder, planOf(planned('0.1.17')), NOW)).rejects.toThrow('403');
      await expect(listOf(broken, state.release).then(() => broken.release())).rejects.toThrow('403');
    }
    expect([state.did, state.files, state.issues]).toEqual([[], before, []]);
  }, 40_000);

  it('counts a build that gives no text as its reason, and names it in the issue after three times', async () => {
    const { gh, state, builds } = madeUpGitHub();
    for (const why of [{ toString: 1 }, ['x'], 5, null, true]) {
      leave('built-0.1.18', { ok: false, why });
      await publish(gh, folder, planOf(planned('0.1.18')), NOW);
    }
    expect(builds().tried).toMatchObject([{ t3: '0.1.18', count: 5, why: 'It ended without a word.' }]);
    expect(state.issues).toMatchObject([{ state: 'open', body: expect.stringContaining('`It ended without a word.`') }]);
  });

  it('never deletes a file that a person put there', async () => {
    const { gh, state, held, about } = madeUpGitHub();
    passed('0.1.18');
    await publish(gh, folder, planOf(planned('0.1.18')), NOW);
    // Somebody put the list back by hand, and a file with the name of the next archive.
    const person = { login: 'someone' };
    state.files.find((one) => one.name === 'builds.json')!.uploader = person;
    for (const [id, name] of [[900, nameOf('0.1.17', 1)], [901, 'dusk.json.new'], [902, nameOf('0.1.16', 1)]] as const) state.files.push({ id, name, ...about(Buffer.from('theirs')), uploader: person });
    passed('0.1.17');
    const { added } = await publish(gh, folder, planOf(planned('0.1.17')), NOW);
    // The archive takes the next number.
    expect(added).toMatchObject([{ t3: '0.1.17', n: 2, file: nameOf('0.1.17', 2) }]);
    expect(state.files.filter((one) => one.uploader === person)).toHaveLength(4);
    expect(held().filter((name) => name.includes('.kept-'))).toEqual([expect.stringMatching(/^builds\.json\.kept-\d+$/), 'dusk.json.new.kept-901']);
    expect(await isInOrder(gh, state.release, planOf())).toBe(true);
  });

  it('keeps the build of another run that ended while this one was at work', async () => {
    const { gh, builds, held } = madeUpGitHub();
    passed('0.1.18');
    await publish(gh, folder, planOf(planned('0.1.18')), NOW);
    fs.rmSync(folder, { recursive: true });
    passed(nightly(1));
    await publish(gh, folder, planOf(planned(nightly(1))), '2026-12-29T13:00:00Z');
    expect(builds().builds.map((one: { t3: string }) => one.t3)).toEqual([nightly(1), '0.1.18']);
    expect(held()).toHaveLength(4);
  });

  it.each(['upload dusk.json.new', 'name dusk.json', 'remove builds.json', 'name builds.json'])('goes on after a run that was cut off at "%s", and no list ever names a file that is not there', async (stopAt) => {
    const { gh, state, builds } = madeUpGitHub();
    passed('0.1.18');
    await publish(gh, folder, planOf(planned('0.1.18')), NOW);
    passed('0.1.17');
    state.stopAt = stopAt;
    await expect(publish(gh, folder, planOf(planned('0.1.17')), '2026-12-29T13:00:00Z')).rejects.toThrow('cut off');
    const described = state.files.find((one) => one.name === 'dusk.json');
    for (const { url } of Object.values(JSON.parse(described?.bytes.toString() ?? '{"install":{"builds":{}}}').install.builds) as { url: string }[]) expect(state.files.map((one) => one.name)).toContain(path.basename(url));
    state.stopAt = '';
    // What the next look finds: with the list in force there is nothing to build, and yet something to do.
    expect(await isInOrder(gh, state.release, planOf())).toBe(false);
    const isInForce = state.files.some((one) => one.name === 'builds.json') && builds().builds.length === 2;
    await publish(gh, folder, isInForce ? planOf() : planOf(planned('0.1.17')), '2026-12-29T14:00:00Z');
    expect(await isInOrder(gh, state.release, planOf())).toBe(true);
    expect(JSON.parse(state.files.find((one) => one.name === 'dusk.json')!.bytes.toString()).t3Versions).toEqual(['0.1.18', '0.1.17']);
    expect(builds().builds.map((one: { t3: string }) => one.t3)).toEqual(['0.1.18', '0.1.17']);
    expect(state.files.filter((one) => one.name.endsWith('.new'))).toEqual([]);
    for (const { file } of builds().builds) expect(state.files.some((one) => one.name === file)).toBe(true);
  });

  it('goes on after the very first run was cut off, wherever that was', async () => {
    passed('0.1.18');
    const whole = madeUpGitHub();
    await publish(whole.gh, folder, planOf(planned('0.1.18')), NOW);
    for (const [at] of whole.state.did.entries()) {
      const { gh, state, held } = madeUpGitHub();
      state.cutAfter = at;
      await expect(publish(gh, folder, planOf(planned('0.1.18')), NOW)).rejects.toThrow('cut off');
      state.cutAfter = Infinity;
      await publish(gh, folder, planOf(planned('0.1.18')), '2026-12-29T13:00:00Z');
      expect(held()).toEqual(whole.held());
      expect(await isInOrder(gh, state.release, planOf())).toBe(true);
    }
  });

  it('goes on after an upload that broke off and left an empty file', async () => {
    const { gh, state, held, about } = madeUpGitHub();
    state.release = { id: 1 };
    state.files.push({ id: 99, name: 'builds.json.new', ...about(Buffer.alloc(0)), state: 'starter', uploader: { login: 'github-actions[bot]' } });
    passed('0.1.18');
    await publish(gh, folder, planOf(planned('0.1.18')), NOW);
    expect(held()).toEqual(['builds.json', nameOf('0.1.18', 1), 'dusk.json'].sort());
  });

  it('leaves a replaced archive for an hour, for whoever read the list a moment ago, and takes a nightly beyond the newest at once', async () => {
    const { gh, held } = madeUpGitHub();
    for (const n of [1, 2, 3]) {
      passed('0.1.18', n);
      await publish(gh, folder, planOf(planned('0.1.18', n)), `2026-12-29T1${n}:00:00Z`);
    }
    expect(held().filter((name) => readName(name))).toHaveLength(3);
    // Other versions are published minutes later, each by a run of its own.
    passed('0.1.17');
    await publish(gh, folder, planOf(planned('0.1.17')), '2026-12-29T13:05:00Z');
    expect(held()).toContain(nameOf('0.1.18', 2));
    passed('0.1.16');
    await publish(gh, folder, planOf(planned('0.1.16')), '2026-12-29T14:05:00Z');
    expect(held().filter((name) => readName(name)?.t3 === '0.1.18')).toEqual([nameOf('0.1.18', 3)]);
    passed(nightly(1));
    await publish(gh, folder, planOf(planned(nightly(1))), '2026-12-29T14:10:00Z');
    expect(held()).toContain(nameOf(nightly(1), 1));
    await publish(gh, folder, { ...planOf(), stay: [nightly(3), nightly(2)] }, '2026-12-29T14:11:00Z');
    expect(held()).not.toContain(nameOf(nightly(1), 1));
  });

  it('writes one issue, opens the same one again, and closes it when all is well', async () => {
    const { gh, state } = madeUpGitHub();
    const fails = () => leave('built-0.1.17', { ok: false, misfit: true, why: 'The entry has no place: x.' });
    passed('0.1.18');
    fails();
    await publish(gh, folder, planOf(planned('0.1.18'), planned('0.1.17')), NOW);
    expect(state.issues).toMatchObject([{ state: 'open' }]);
    passed('0.1.17');
    await publish(gh, folder, planOf(planned('0.1.17')), NOW);
    expect(state.issues).toMatchObject([{ state: 'closed' }]);
    fails();
    await publish(gh, folder, { ...planOf(planned('0.1.17', 2)), parts: 'next' }, NOW);
    expect(state.issues).toMatchObject([{ state: 'open' }]);
  });
});

describe('the part of the repository that the look downloads', () => {
  it('has all that our pieces are made of', () => {
    const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/t3-builds.yml'), 'utf8');
    const folders = /sparse-checkout: \|\n((?: {12}\S+\n)+)/.exec(workflow)![1].trim().split(/\s+/);
    for (const name of ['package.json', ...folders]) fs.cpSync(path.join(REPO, name), path.join(dir, name), { recursive: true, filter: (from) => !from.includes('node_modules') });
    const said = execFileSync(process.execPath, ['--input-type=module', '-e', "const { fingerprint } = await import(process.argv[1]); process.stdout.write(fingerprint())", path.join(dir, 'scripts/lib/inside-t3-pieces.mjs')], { encoding: 'utf8' });
    expect(said).toMatch(/^[0-9a-f]{64}$/);
  });
});
