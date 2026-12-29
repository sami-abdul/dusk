import { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { BRAND } from '@dusk/shared/brand';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

/* What scripts/mac-check can get wrong without a Mac: the README it follows, its parts and its answer. */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const folder = path.join(root, 'scripts', 'mac-check');
const load = (file: string) => import(new URL(`../../../scripts/mac-check/lib/${file}`, import.meta.url).href);
const { commands, readme } = await load('readme.mjs');
const { BY_ITSELF, PARTS } = await load('machines.mjs');
const { readResults, statusName } = await load('results.mjs');
const { download, insist, installWith, typeLines } = await load('outside.mjs');
const { goToStep, openPage, realFaults, walkSetup } = await load('browsers.mjs');
const { allBack, closes, Report } = await load('report.mjs');
const { lookAtScreen } = await load('screen.mjs');
const { chatsFile, writeChats } = await load('whatsapp-file.mjs');
const { runWatched } = await load('watched.mjs');
const { Terminal } = await load('terminal.mjs');
const { answers, api } = await load('app.mjs');
const plan = (...args: string[]) => execFileSync(process.execPath, [path.join(folder, 'plan.mjs'), ...args], { encoding: 'utf8', env: {} });

describe('the README the Mac check types', () => {
  const text = readme(path.join(root, 'README.md'));
  const more = readme(path.join(root, 'docs', 'running.md'));

  it('has the sections and blocks the check follows', () => {
    const [install] = text.commandsOf('Install');
    expect(install).toHaveLength(4);
    // The check puts the pushed commit there, or the line for those who got a file.
    expect(install[2]).toMatch(/^curl .*refs\/heads\/main/);
    expect(install.at(-1)).toBe('sh ~/dusk/scripts/install.sh');
    expect(readme(path.join(root, 'docs', 'access.md')).commandsOf('An address of your own')).toEqual([['sh ~/dusk/scripts/address.sh https://dusk.example.com']]);
    expect(text.commandsOf('Update')).toEqual([['sh ~/dusk/scripts/update.sh'], ['sh ~/dusk/scripts/update.sh --back']]);
    expect(text.commandsOf(`Stop, start over, move or remove ${BRAND.name}`)).toEqual([
      ['sh ~/dusk/scripts/start-over.sh'], ['sh ~/dusk/scripts/move.sh ~/dusk-moved'], ['sh ~/dusk/scripts/remove.sh'],
    ]);
    expect(more.commandsOf('More about updates')[0]).toEqual([
      'mkdir ~/dusk-new', expect.stringContaining('refs/heads/main'), 'sh ~/dusk-new/scripts/update.sh --folder ~/dusk',
    ]);
  });

  it('names the commands the check looks for in a sentence', () => {
    const says = (page: typeof text, title: string) => page.all.find((section: { title: string }) => section.title === title).text;
    // Safari leaves dusk.tar of dusk.tar.gz, and dusk-2.tar while that one is there. With two of them tar stops.
    expect(text.unpackFile()).toBe('tar -xf ~/Downloads/dusk*.tar* -C ~/dusk');
    expect(says(more, 'More about updates')).toMatch(/`sh ~\/dusk\/scripts\/update\.sh ~[^`]+`/);
    expect(says(more, 'More about updates')).toMatch(/`git pull[^`]+`/);
  });

  it('names what is gone when a section was renamed', () => {
    expect(() => text.commandsOf('On a toaster')).toThrow('0 sections named "On a toaster"');
  });

  it('is typed command by command, and a command that goes on in the next line stays one', () => {
    expect(commands('cd "$HOME" &&\nmkdir new\n\npnpm start')).toEqual(['cd "$HOME" &&\nmkdir new', 'pnpm start']);
  });
});

describe('the answer of the Mac check', () => {
  const ok = { title: 'pnpm install', state: 'ok', saw: '' };
  /** The answer when each file holds what a Mac left: `{ '1/readme': { … } }`. */
  const answer = (left: Record<string, unknown>, expected: string[], more?: { attempt?: string; stopped?: boolean }) => {
    const results = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-'));
    for (const [part, result] of Object.entries(left)) {
      fs.mkdirSync(path.join(results, part), { recursive: true });
      fs.writeFileSync(path.join(results, part, 'result.json'), typeof result === 'string' ? result : JSON.stringify(result));
    }
    const { line, failed, unfinished, state } = readResults(results, expected, more);
    fs.rmSync(results, { recursive: true });
    return { line, state, unfinished, failed: failed.map((point: { part: string; title: string }) => `${point.part}: ${point.title}`) };
  };

  it('counts a part that left nothing as failed, and names every failed point', () => {
    const points = [{ title: 'pnpm build', state: 'failed', saw: 'no' }, { title: 'pnpm start', state: 'not reached', saw: '' }];
    expect(answer({ readme: { finished: true, points } }, ['readme', 'tests'])).toEqual({
      line: '2 of 3 points failed: readme, tests',
      state: 'failure',
      failed: ['readme: pnpm build', 'tests: it left no result'],
      unfinished: ['tests'],
    });
  });

  it('counts a part that was cut off as failed, also when every point so far was ok', () => {
    expect(answer({ readme: { points: [ok] } }, ['readme'])).toEqual({
      line: '1 of 2 points failed: readme',
      state: 'failure',
      failed: ['readme: it broke off after 1 points'],
      unfinished: ['readme'],
    });
    expect(answer({ readme: '{"finished": true, "poi' }, ['readme'])).toMatchObject({ failed: ['readme: it left no result'] });
  });

  it('says how many points could not be tried', () => {
    const points = [ok, { title: 'Install with nvm', state: 'skipped', saw: '' }];
    expect(answer({ readme: { finished: true, points } }, ['readme'])).toMatchObject({ line: '1 points are ok, 1 could not be tried: readme', failed: [] });
    expect(answer({ readme: { finished: true, points: [ok] } }, ['readme'])).toMatchObject({ line: 'All 1 points are ok: readme', failed: [] });
  });

  it('takes the later round of a part that ran twice', () => {
    const left = { '1/readme': { points: [ok] }, '2/readme': { finished: true, points: [ok, ok] }, '1/tests': { finished: true, points: [ok] } };
    expect(answer(left, ['readme', 'tests'])).toEqual({ line: 'All 3 points are ok: readme, tests', state: 'success', failed: [], unfinished: [] });
  });

  it('has none yet for a run that was stopped, and a fault that was seen before stays one', () => {
    const left = { readme: { finished: true, points: [ok, ok] }, tests: { points: [ok] } };
    const parts = ['readme', 'tests', 'voice'];
    expect(answer(left, parts, { stopped: true })).toEqual({
      line: 'Stopped before its end, with 3 points ok and none failed. No answer for 2 of 3 parts', state: 'pending', failed: [], unfinished: ['tests', 'voice'],
    });
    expect(answer({ ...left, tests: { points: [ok, { ...ok, state: 'failed' }] } }, parts, { stopped: true })).toMatchObject({
      line: 'Stopped before its end, with 3 points ok and 1 failed. No answer for 2 of 3 parts', state: 'failure', failed: ['tests: pnpm install'],
    });
    expect(answer({ readme: left.readme }, ['readme'], { stopped: true })).toMatchObject({ line: 'All 2 points are ok: readme', state: 'success' });
  });

  it('says failed when only a job ended, because its time was up', () => {
    const outcome = (env: Record<string, string>) => execFileSync(process.execPath, [path.join(folder, 'outcome.mjs'), '/nowhere', 'readme,tests'], { encoding: 'utf8', env });
    expect(outcome({ MACS: 'cancelled', STOPPED: 'false' })).toContain('2 of 2 points failed: readme, tests');
    expect(outcome({ MACS: 'cancelled', STOPPED: 'true' })).toContain('No answer for 2 of 2 parts');
  });

  it('takes nothing an earlier attempt left when it is told which one counts', () => {
    const left = { readme: { finished: true, attempt: '1', points: [ok] }, tests: { finished: true, attempt: '2', points: [ok] } };
    expect(answer(left, ['readme', 'tests'], { attempt: '2' })).toMatchObject({ failed: ['readme: it left no result'], unfinished: ['readme'] });
    expect(answer(left, ['readme', 'tests'])).toMatchObject({ failed: [] });
  });

  it('speaks for the commit as a whole only after every part', () => {
    const name = `${BRAND.name.toLowerCase()}/mac`;
    expect(statusName(PARTS)).toBe(name);
    expect(statusName(['tests'])).toBe(`${name} (tests)`);
    expect(statusName(BY_ITSELF)).toBe(`${name} (by itself)`);
  });
});

describe('what the Mac check gets from outside', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is asked for again when a site does not answer, and the last answer is named when it never comes', async () => {
    const answers = [null, 503, 200, 404];
    const site = http.createServer((_, response) => {
      const status = answers.shift();
      if (status) response.writeHead(status).end('the file');
      else response.destroy();
    }).listen(0, '127.0.0.1');
    await once(site, 'listening');
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/node.pkg`;
    expect(String(await download(url, { pauseMs: 1 }))).toBe('the file');
    // A site that says there is no such file says so again.
    await expect(download(url, { pauseMs: 1 })).rejects.toThrow(`${url} answered 404`);
    expect(answers).toEqual([]);
    site.close();
    site.closeAllConnections();
    await expect(download(url, { pauseMs: 1 })).rejects.toThrow(`${url}: connect ECONNREFUSED`);
  });

  it('is typed again when curl found no way, although that line ends with 0', async () => {
    const line = 'curl -fsSL https://example.test/install.sh | bash';
    const lost = { status: 0, output: 'curl: (6) Could not resolve host: example.test' };
    const done = { status: 0, output: 'Installed.' };
    const window = (...answers: { status: number | null; output: string }[]) => ({ answers, run: async () => answers.shift() });
    expect(await installWith(window(lost, done), line, { pauseMs: 1 })).toEqual(done);
    await expect(installWith(window(lost, lost, lost, lost), line, { pauseMs: 1 })).rejects.toThrow('Could not resolve host');
    // It still runs, so nothing more is typed.
    const hangs = window({ status: null, output: '' }, done);
    await expect(installWith(hangs, line, { pauseMs: 1 })).rejects.toThrow('ended with null');
    expect(hangs.answers).toEqual([done]);
    // An installer that got around a lost file by itself has done its work.
    const around = { status: 0, output: 'curl: (22) The requested URL returned error: 404\nNow using node v26.15.1' };
    expect(await installWith(window(around), line, { pauseMs: 1 })).toEqual(around);
  });

  it('is asked for again when the line of a guide that downloads it fails, and the other lines are typed once', async () => {
    const typed: string[] = [];
    const type = async (line: string) => {
      typed.push(line);
      if (line === 'sh install.sh' || typed.length === 2) throw new Error(`$ ${line} ended with 1`);
      return `$ ${line}`;
    };
    expect(await typeLines(type, ['mkdir dusk', 'curl -L it | tar -x'], { pauseMs: 1 })).toEqual(['$ mkdir dusk', '$ curl -L it | tar -x']);
    await expect(typeLines(type, ['sh install.sh', 'mkdir dusk'], { pauseMs: 1 })).rejects.toThrow('$ sh install.sh ended with 1');
    expect(typed).toEqual(['mkdir dusk', 'curl -L it | tar -x', 'curl -L it | tar -x', 'sh install.sh']);
  });

  it('is asked for again by a program such as npm, which gives up at once, and the log shows each try', () => {
    const answers = ['', '', 'installed'];
    const npm = () => {
      const answer = answers.shift();
      if (!answer) throw new Error('ENOTFOUND');
      return answer;
    };
    expect(insist(npm, { pauseMs: 1 })).toBe('installed');
    expect(vi.mocked(console.log).mock.calls).toEqual(Array(2).fill(['Trying again in 0.001 seconds: ENOTFOUND']));
    expect(() => insist(npm, { pauseMs: 1 })).toThrow('ENOTFOUND');
  });
});

describe('a question of the Mac check to the app', () => {
  it('has a connection of its own, since macOS drops one that was not used for long', async () => {
    let connections = 0;
    const server = http.createServer((_request, response) => response.end('{}')).on('connection', () => { connections += 1; }).listen(0, '127.0.0.1');
    onTestFinished(() => void server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await api('/api/health', { base });
    await api('/api/health', { method: 'POST', body: {}, base });
    expect(await answers(base)).toBe(true);
    expect(connections).toBe(3);
  });
});

describe('the parts of the Mac check', () => {
  const parts = fs.readdirSync(path.join(folder, 'parts')).map((file) => path.basename(file, '.mjs')).sort();

  it('all have a machine and a row in the guide', () => {
    expect(/^parts=(.*)$/m.exec(plan())![1].split(',').sort()).toEqual(parts);
    const guide = fs.readFileSync(path.join(folder, 'README.md'), 'utf8');
    expect([...guide.matchAll(/^\| `([\w-]+)` \|/gm)].map((match) => match[1]).sort()).toEqual(parts);
  });

  it.each([
    ['breaks off', 'echo "No disk is left." >&2; exit 3', { status: 3, hung: false, running: [], errors: 'No disk is left.' }],
    ['says nothing any more', 'wait', { status: 'SIGKILL', hung: true, running: [expect.stringMatching(/^\d+  [\d:]+  sleep 60$/)], errors: '' }],
  ])('leave nothing running when one %s', async (_when, then, wanted) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-'));
    const started = path.join(folder, 'started');
    expect(await runWatched('/bin/sh', ['-c', `sleep 60 & echo $! > '${started}'; ${then}`], { quietMs: 1500 })).toEqual(wanted);
    const pid = Number(fs.readFileSync(started, 'utf8'));
    fs.rmSync(folder, { recursive: true });
    await expect.poll(() => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    }).toBe(false);
  });

  it('name what still ran when one says nothing any more, and end that too when it has a group of its own', async () => {
    // The one in brackets has lost the program that started it, and is only in the group of the shell.
    const program = `const { spawn } = require('node:child_process');
spawn('/bin/sh', ['-c', '(sleep 61 &); sleep 62; true', '${'x'.repeat(400)}'], { detached: true, stdio: 'ignore' });`;
    const { hung, running } = await runWatched(process.execPath, ['-e', program], { quietMs: 1500 });
    expect(hung).toBe(true);
    const said = running.map((line: string) => /^\d+  [\d:]+  (.*)$/.exec(line)![1]).sort();
    expect(said).toEqual([expect.stringMatching(/^\/bin\/sh -c \(sleep 61 &\); sleep 62; true x+$/), 'sleep 61', 'sleep 62']);
    expect(said[0]).toHaveLength(240);
    const there = (line: string) => {
      try {
        return process.kill(Number.parseInt(line, 10), 0);
      } catch {
        return false;
      }
    };
    await expect.poll(() => running.filter(there)).toEqual([]);
  });

  it('go no further in a Terminal window that gives no prompt, and say so', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-'));
    // No shell opens in a folder that is not there.
    const open = Terminal.open({ log: path.join(folder, 'window.txt'), home: folder, folder: path.join(folder, 'gone'), promptMs: 200 });
    await expect(open).rejects.toThrow('The Terminal window gave no prompt within 0.2 seconds. It showed:\n');
    fs.rmSync(folder, { recursive: true });
  });

  it('keep the points they had when they broke off', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-'));
    expect(Report.goOn(folder)).toMatchObject({ finished: false, points: [] });
    const report = new Report('A part', folder);
    await report.point('The first one', () => 'done');
    expect(Report.goOn(folder)).toMatchObject({ part: 'A part', finished: false, points: [{ title: 'The first one', state: 'ok' }] });
    report.finish();
    expect(Report.goOn(folder).finished).toBe(true);
    fs.rmSync(folder, { recursive: true });
  });

  it('name the point in which an open page met a fault', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-page-'));
    const page = Object.assign(new EventEmitter(), { url: () => 'http://127.0.0.1:8470/' });
    const { faults } = await openPage({ newContext: async () => ({ newPage: async () => page }) });
    await new Report('A part', folder).point('Start over', () => void page.emit('pageerror', new Error('gone')));
    expect(faults).toEqual(['error on the page: gone, in "Start over"']);
    fs.rmSync(folder, { recursive: true });
  });

  it('forgive what a page missed of a machine they had closed, once it reads that machine again', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-page-'));
    const page = Object.assign(new EventEmitter(), { url: () => 'http://127.0.0.1:8470/' });
    const { faults } = await openPage({ newContext: async () => ({ newPage: async () => page }) });
    const answers = (status: number, asked: string) => {
      const url = `http://127.0.0.1:8470${asked}`;
      page.emit('request', { url: () => url });
      page.emit('response', { status: () => status, url: () => url, request: () => ({ method: () => 'GET' }) });
      if (status >= 400) page.emit('console', { type: () => 'error', text: () => `Failed to load resource: ${status}`, location: () => ({ url }) });
    };
    const messages = (machine: string, thread: string) => `/api/threads/%40${machine}%2F${thread}/messages`;
    const report = new Report('A part', folder);

    await report.point('Its T3 is closed', () => {
      closes('studio');
      answers(503, `${messages('studio', 'one')}?limit=16`);
      answers(502, messages('studio', 'two'));
      for (const asked of [messages('laptop', 'one'), '/api/snapshot']) {
        answers(503, asked);
        answers(200, asked);
      }
    });
    const others = [`503 GET ${messages('laptop', 'one')}, in "Its T3 is closed"`, '503 GET /api/snapshot, in "Its T3 is closed"'];
    expect(realFaults(faults)).toEqual([
      `503 GET ${messages('studio', 'one')} while the check had it closed, in "Its T3 is closed"`,
      `502 GET ${messages('studio', 'two')} while the check had it closed, in "Its T3 is closed"`,
      ...others,
    ]);
    answers(200, messages('studio', 'three'));
    expect(realFaults(faults)).toEqual(others);
    expect(faults).toHaveLength(4);

    await report.point('All is back', () => {
      closes();
      allBack();
      answers(503, messages('studio', 'one'));
      answers(200, messages('studio', 'one'));
    });
    expect(realFaults(faults)).toEqual([...others, `503 GET ${messages('studio', 'one')}, in "All is back"`]);
    // Chrome asks for an icon by itself, and only its console tells.
    page.emit('console', { type: () => 'error', text: () => 'Failed to load resource: 404', location: () => ({ url: 'http://127.0.0.1:8470/icon.svg' }) });
    expect(faults.at(-1)).toBe('console: Failed to load resource: 404 at http://127.0.0.1:8470/icon.svg, in "All is back"');
    fs.rmSync(folder, { recursive: true });
  });

  it('look at the screen once more when it gave no picture', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-screen-'));
    onTestFinished(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      fs.rmSync(folder, { recursive: true });
    });
    const program = (name: string, lines: string) => fs.writeFileSync(path.join(folder, name), `#!/bin/sh\n${lines}\n`, { mode: 0o755 });
    // The command of macOS fails the first time, and the program that reads the words is there already.
    program('screencapture', `[ -e '${folder}/tried' ] && echo 'a picture' > "$4" && exit\ntouch '${folder}/tried'\necho 'could not create image from display' >&2\nexit 1`);
    program('screen', `echo '{"codes":0,"words":[{"text":"Allow"},{"text":"downloads?"}]}' > "$2"`);
    vi.stubEnv('PATH', `${folder}:${process.env.PATH}`);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const kept = path.join(folder, 'kept.jpg');
    expect(lookAtScreen(kept, { temp: folder, pauseMs: 1 }).text).toBe('Allow\ndownloads?');
    expect(fs.readFileSync(kept, 'utf8')).toBe('a picture\n');
    expect(log.mock.calls).toEqual([[expect.stringContaining('could not create image from display')]]);
  });

  it('never leave the chats of WhatsApp open for a moment when nobody may read them yet', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-chats-'));
    onTestFinished(() => {
      vi.unstubAllEnvs();
      fs.rmSync(home, { recursive: true });
    });
    // Both programs of macOS take their time. Each notes whether the file is there while it works.
    const note = `[ ! -e '${chatsFile(home)}' ] || touch '${home}/seen'`;
    fs.writeFileSync(path.join(home, 'sqlite3'), `#!/bin/sh\n${note}\necho made-up >> "$1"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(home, 'plutil'), `#!/bin/sh\n${note}\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${home}:${process.env.PATH}`);
    expect(writeChats(home, { locked: true })).toBe(false);
    expect(fs.statSync(chatsFile(home)).mode & 0o777).toBe(0);
    expect(fs.existsSync(path.join(home, 'seen'))).toBe(false);
  });

  it('go on when a program they ask goes away at that moment', () => {
    // Node.js 24 before 24.23 ends with an error then, because on a Mac this throws in the middle of `fetch`.
    // Later ones take it from there themselves, so the script also calls it by hand.
    const script = `
      net.Socket.prototype.setTypeOfService = () => { throw new Error('setTypeOfService EINVAL'); };
      await import(${JSON.stringify(new URL('../../../scripts/mac-check/lib/steady-fetch.mjs', import.meta.url).href)});
      const server = http.createServer((_, response) => response.end('It goes on.')).listen(0, '127.0.0.1');
      await once(server, 'listening');
      new net.Socket().setTypeOfService(0);
      process.stdout.write(await (await fetch('http://127.0.0.1:' + server.address().port)).text());
      server.close();`;
    const imports = "import { once } from 'node:events'; import http from 'node:http'; import net from 'node:net';";
    expect(execFileSync(process.execPath, ['--input-type=module', '-e', imports + script], { encoding: 'utf8' })).toBe('It goes on.');
  });

  it('leave two of the five Macs free when a change on main starts them', () => {
    const planned = execFileSync(process.execPath, [path.join(folder, 'plan.mjs'), '', ''], { encoding: 'utf8', env: { GITHUB_EVENT_NAME: 'push' } });
    expect(JSON.parse(/^machines=(.*)$/m.exec(planned)![1])).toHaveLength(3);
    expect(/^parts=(.*)$/m.exec(planned)![1]).toBe(BY_ITSELF.join(','));
    expect(PARTS.filter((part: string) => !BY_ITSELF.includes(part))).toEqual(['t3', 'linked', 'old-copy', 'tidying']);
  });

  it('run on the kind of Mac that was asked for, and an unknown one is refused by name', () => {
    expect(JSON.parse(/^machines=(.*)$/m.exec(plan('readme', 'macos-26'))![1])).toEqual([{ name: 'readme', mac: 'macos-26', parts: 'readme' }]);
    const wrong = spawnSync(process.execPath, [path.join(folder, 'plan.mjs'), 'toaster'], { encoding: 'utf8', env: {} });
    expect(wrong).toMatchObject({ status: 2, stderr: expect.stringContaining('no part named toaster') });
  });

  it('walks past step 2 without T3 via Go on without T3, and picks a signed-out plan after step 2 moves on by itself', async () => {
    /** Minimal Playwright page stand-in backed by a live screen state. */
    type Screen = {
      onboarding: boolean;
      step: string | null;
      title: string;
      missing?: 'get' | 'open' | 'opening';
      without?: string;
      main: { text: string; disabled?: boolean; busy?: boolean };
      looking?: boolean;
      tidying?: { busy: boolean; picked: boolean; signedOutOnly?: boolean };
      service?: boolean;
      onClick: (which: 'main' | 'without' | 'anyway') => void;
    };
    const makePage = (get: () => Screen) => {
      const fakeDoc = () => {
        const s = get();
        const attrs = (map: Record<string, string | null | undefined>) => ({
          getAttribute: (name: string) => map[name] ?? null,
        });
        const stepEl = s.step ? {
          ...attrs({ 'data-onb-step': s.step }),
          querySelector: (sel: string) => {
            if (sel === '[data-onb-missing]') return s.missing ? attrs({ 'data-onb-missing': s.missing }) : null;
            if (sel === ':is([aria-busy="true"], [data-onb-looking])') {
              return s.main.busy || s.looking || s.tidying?.busy ? {} : null;
            }
            return null;
          },
        } : null;
        return {
          querySelector: (sel: string) => {
            if (sel === '[data-onboarding]') return s.onboarding ? {} : null;
            if (sel === '[data-onb-step]') return stepEl;
            if (sel === '[data-onb-step] :is([data-onb-continue], [data-onb-finish])') {
              return s.step ? {
                innerText: s.main.text,
                disabled: Boolean(s.main.disabled),
                getAttribute: (name: string) => (name === 'aria-disabled' && s.main.disabled ? 'true' : null),
              } : null;
            }
            return null;
          },
        };
      };
      const countOf = (sel: string) => {
        const s = get();
        if (sel === '[data-onboarding]') return s.onboarding ? 1 : 0;
        if (sel === '[data-onb-step]') return s.step ? 1 : 0;
        if (sel === '[data-onb-step] [data-onb-without]') return s.step && s.without ? 1 : 0;
        if (sel === '[data-onb-step] [data-onb-missing]') return s.step && s.missing ? 1 : 0;
        if (sel === '[data-onb-tidying]') return s.tidying ? 1 : 0;
        if (sel === '[data-onb-tidying][aria-busy="false"]') return s.tidying && !s.tidying.busy ? 1 : 0;
        if (sel === '[data-plan][aria-checked="true"]') return s.tidying?.picked ? 1 : 0;
        if (sel === '[data-plan]:not([aria-disabled="true"])') return s.tidying && !s.tidying.signedOutOnly ? 1 : 0;
        if (sel === '[data-plan-anyway]') return s.tidying?.signedOutOnly && !s.tidying.picked ? 1 : 0;
        if (sel === '[data-onb-service]') return s.service ? 1 : 0;
        return 0;
      };
      const loc = (sel: string) => ({
        count: async () => countOf(sel),
        first: () => loc(sel),
        getAttribute: async (attr: string) => (sel === '[data-onb-step]' && attr === 'data-onb-step' ? get().step : null),
        innerText: async () => {
          const s = get();
          if (sel === '[data-onb-step] [data-onb-without]') return s.without ?? '';
          if (sel === '[data-onb-step] :is([data-onb-continue], [data-onb-finish])') return s.main.text;
          if (sel.startsWith('#onb-title-')) return s.title;
          return `${s.title}\n${s.main.text}`;
        },
        waitFor: async () => {
          const deadline = Date.now() + 200;
          while (countOf(sel) === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 2));
          if (countOf(sel) === 0) throw new Error(`timeout waiting for ${sel}`);
        },
        click: async () => {
          const s = get();
          if (sel === '[data-onb-step] [data-onb-without]') return s.onClick('without');
          if (sel === '[data-plan-anyway]') return s.onClick('anyway');
          if (s.main.disabled) throw new Error(`disabled button: ${s.main.text}`);
          s.onClick('main');
        },
      });
      return {
        goto: async () => {},
        locator: loc,
        waitForTimeout: async (ms: number) => { await new Promise((r) => setTimeout(r, ms)); },
        evaluate: async <T,>(fn: () => T) => {
          const prev = (globalThis as { document?: unknown }).document;
          (globalThis as { document?: unknown }).document = fakeDoc();
          try { return fn(); } finally { (globalThis as { document?: unknown }).document = prev; }
        },
        waitForFunction: async <T, A>(fn: (arg: A) => T, arg: A, { timeout = 200 } = {}) => {
          const deadline = Date.now() + Math.min(timeout, 250);
          for (;;) {
            const prev = (globalThis as { document?: unknown }).document;
            (globalThis as { document?: unknown }).document = fakeDoc();
            let value: T;
            try { value = fn(arg); } finally { (globalThis as { document?: unknown }).document = prev; }
            if (value) return { jsonValue: async () => value };
            if (Date.now() >= deadline) throw new Error('waitForFunction timeout');
            await new Promise((r) => setTimeout(r, 2));
          }
        },
      };
    };

    // 1. Without T3 (both `get` and `open` with aria-busy), walkSetup and goToStep use "Go on without T3".
    for (const missing of ['get', 'open'] as const) {
      const clicked: string[] = [];
      let screen: Screen = {
        onboarding: true, step: '2', title: missing === 'get' ? 'Get T3 Code first' : 'Open T3 Code once',
        missing, without: 'Go on without T3',
        main: { text: missing === 'get' ? 'Get T3 Code' : 'Waiting for T3 Code…', disabled: missing === 'open', busy: missing === 'open' },
        onClick(which) {
          clicked.push(which);
          if (which === 'without') {
            screen = {
              onboarding: true, step: '4', title: 'Connect your tools', service: true, main: { text: 'Finish' },
              onClick() { screen = { ...screen, onboarding: false, step: null }; },
            };
          } else {
            screen = { ...screen, main: { text: 'Waiting for T3 Code…', disabled: true, busy: true } };
          }
        },
      };
      const seen = await walkSetup(makePage(() => screen), { shot: async () => {}, settleMs: 1, autoAdvanceMs: 20 });
      expect(clicked).toEqual(['without']);
      expect(seen.map((one: { step: string; button: string }) => [one.step, one.button])).toEqual([['2', 'Go on without T3'], ['4', 'Finish']]);

      // goToStep reaches [data-onb-service] without hanging on Get T3 Code or Waiting for T3 Code.
      let toolsScreen: Screen = {
        onboarding: true, step: '2', title: 'Get T3 Code first', missing, without: 'Go on without T3',
        main: { text: missing === 'get' ? 'Get T3 Code' : 'Waiting for T3 Code…', disabled: missing === 'open', busy: missing === 'open' },
        onClick(which) {
          if (which === 'without') toolsScreen = { onboarding: true, step: '4', title: 'Tools', service: true, main: { text: 'Continue' }, onClick() {} };
        },
      };
      await goToStep(makePage(() => toolsScreen), 'http://127.0.0.1:8470', '[data-onb-service]', { settleMs: 1 });
      expect(toolsScreen.step).toBe('4');
    }

    // 2. Step 2 pairs and changes to "Continue" before auto-advancing to step 3 (signed-out plan with "Pick it anyway").
    const picked: string[] = [];
    let autoScreen: Screen = {
      onboarding: true, step: '2', title: 'Connect your T3', main: { text: 'Connect this device' },
      onClick() {
        // Button updates to Continue while step 2 is still mounted; auto-advance moves to step 3 a moment later.
        autoScreen = { ...autoScreen, main: { text: 'Continue' } };
        setTimeout(() => {
          autoScreen = {
            onboarding: true, step: '3', title: 'Let Dusk tidy up',
            tidying: { busy: false, picked: false, signedOutOnly: true },
            main: { text: 'Pick a plan first', disabled: true },
            onClick(which) {
              if (which === 'anyway') {
                picked.push('anyway');
                autoScreen = {
                  ...autoScreen,
                  tidying: { busy: false, picked: true, signedOutOnly: true },
                  main: { text: 'Tidy with Claude', disabled: false },
                };
              } else {
                picked.push(autoScreen.main.text);
                autoScreen = { ...autoScreen, onboarding: false, step: null };
              }
            },
          };
        }, 15);
      },
    };
    const seen = await walkSetup(makePage(() => autoScreen), { shot: async () => {}, settleMs: 1, autoAdvanceMs: 80 });
    expect(picked).toEqual(['anyway', 'Tidy with Claude']);
    expect(seen.map((one: { step: string; button: string }) => [one.step, one.button])).toEqual([
      ['2', 'Connect this device'],
      ['3', 'Tidy with Claude'],
    ]);
  });

  it('whatsapp-reactions-shape prints schema shapes and counts only, collapses fields >15, and never prints paths on error', async () => {
    const { inspectWhatsAppReactions } = await import(new URL('../../../scripts/mac-check/whatsapp-reactions-shape.mjs', import.meta.url).href);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-wa-reactions-'));
    try {
      const dbPath = path.join(tmp, 'ChatStorage.sqlite');
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZTEXT TEXT, ZMESSAGEINFO INTEGER);
        CREATE TABLE ZWAMESSAGEINFO (Z_PK INTEGER PRIMARY KEY, ZRECEIPTINFO BLOB);
      `);
      const utf8 = new TextEncoder();
      const field = (num: number, bytes: Uint8Array) => Uint8Array.from([(num << 3) | 2, bytes.length, ...bytes]);
      const lid = '123450000000099@lid';
      const phone = '15550001111@s.whatsapp.net';
      // 7.1 (other reaction: 1=key, 2=senderJid, 3=emoji) + 7.2 (own reaction: 1=key, 2=emoji)
      const otherEntry = Uint8Array.from([...field(1, utf8.encode('3EB0A1')), ...field(2, utf8.encode(lid)), ...field(3, utf8.encode('🔥'))]);
      const ownEntry = Uint8Array.from([...field(1, utf8.encode('3EB0A2')), ...field(2, utf8.encode('👍'))]);
      // Extra outer field 20 must collapse to "other:w2" (never spelling out ASCII bytes)
      const varintTag20 = Uint8Array.from([((20 << 3) | 2) & 0x7f | 0x80, (20 << 3) >> 7, 4, 0x30, 0x61, 0x30, 0x62]);
      const blob1 = Uint8Array.from([...field(7, Uint8Array.from([...field(1, otherEntry), ...field(2, ownEntry)])), ...varintTag20]);
      // Field 7.2 holding arbitrary ASCII text "0a0b" must NOT leak decoded inner bytes
      const badOwn = field(7, field(2, Uint8Array.from([...field(2, utf8.encode('0a0b'))])));
      db.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (1, ?)').run(blob1);
      db.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (2, ?)').run(badOwn);
      db.prepare('INSERT INTO ZWAMESSAGE VALUES (1, ?, 1)').run('Secret project note');
      db.prepare('INSERT INTO ZWAMESSAGE VALUES (2, ?, 2)').run(`Dana Reyes ${phone}`);
      db.close();

      const report = inspectWhatsAppReactions(dbPath, 100);
      const serialized = JSON.stringify(report);
      expect(report.ok).toBe(true);
      expect(report.schema.joinMode).toBe('ZWAMESSAGE.ZMESSAGEINFO=ZWAMESSAGEINFO.Z_PK');
      expect(report.counts).toMatchObject({
        messagesScanned: 2,
        nonEmptyBlobs: 2,
        validProtobufBlobs: 2,
        blobsWithField7Bytes: 2,
        field7EntriesTotal: 3,
      });
      expect(report.outerFieldWireTypes['other:w2']).toBe(1);
      expect(report.outerFieldWireTypes['20:w2']).toBeUndefined();
      expect(report.field7EntryKinds).toEqual({ '7.1_other_emoji': 1, '7.2_own_emoji': 1, unexpected: 1 });
      expect(report.field7SenderKinds).toEqual({ lid: 1 });
      expect(serialized).not.toContain('Secret');
      expect(serialized).not.toContain('Dana Reyes');
      expect(serialized).not.toContain('123450000000099');
      expect(serialized).not.toContain('15550001111');
      expect(serialized).not.toContain('🔥');
      expect(serialized).not.toContain('👍');
      expect(serialized).not.toContain('0a0b');
      expect(serialized).not.toContain('6:w0');

      // On a corrupt/unreadable file, returns fixed { ok: false, reason: 'cannot_read' } with zero paths
      const badFile = path.join(tmp, 'DanaPrivateFolder', 'broken.sqlite');
      fs.mkdirSync(path.dirname(badFile), { recursive: true });
      fs.writeFileSync(badFile, 'not a sqlite file');
      const errOut = spawnSync(process.execPath, [path.join(folder, 'whatsapp-reactions-shape.mjs'), badFile], { encoding: 'utf8' });
      expect(errOut.status).toBe(1);
      expect(JSON.parse(errOut.stdout)).toEqual({ ok: false, reason: 'cannot_read' });
      expect(errOut.stdout + errOut.stderr).not.toContain('DanaPrivateFolder');
      expect(errOut.stdout + errOut.stderr).not.toContain(tmp);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
