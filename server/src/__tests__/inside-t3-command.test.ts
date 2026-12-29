import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { T3_WINDOW } from '@dusk/shared/types';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* What `scripts/inside-t3.sh` does with T3's source and its own folder. The build itself needs T3's real source. */

const REPO = path.resolve(import.meta.dirname, '../../..');
const { urlHere } = await import(path.join(REPO, 'scripts/lib/inside-t3.mjs'));
const { putIn } = await import(path.join(REPO, 'scripts/lib/inside-t3-pieces.mjs'));
const SIDEBAR = 'apps/web/src/components/sidebar/SidebarChrome.tsx';
/** The two places in T3's sidebar that the entry goes after. */
const PLACES = `import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
menu(
          <SidebarUtilityItem
            onClick={handleSettingsClick}
          />
)
`;
const WORDS = { NAME: 'Product', ADDRESS: 'http://127.0.0.1:8471', MARK: 'data:mark' };

let dir = '';
/** How long the command may run in this test. The test itself could not stop it, because it waits for the command. */
let limit = 0;
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

/** What the command gets of this computer. The proxy is a dead end, so that no git and no npm reaches the network. */
const env = () => ({
  HOME: dir, PATH: `${dir}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`, COMMAND_INBOX_PORT: '1',
  http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1',
});
/** Runs the command to its end. One that takes too long is told to stop, as a person stops it, and ends its helpers. */
const start = (args: string[], more: Record<string, string> = {}, timeout = limit) => {
  const ended = spawnSync('sh', [path.join(REPO, 'scripts/inside-t3.sh'), ...args], { encoding: 'utf8', env: { ...env(), ...more }, timeout });
  if (ended.error) throw ended.error;
  return ended;
};
const program = (file: string, script: string) => {
  put(file, `#!/bin/sh\n${script}\n`);
  fs.chmodSync(path.join(dir, file), 0o755);
};

beforeEach(({ task }) => {
  limit = task.timeout * 0.8;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inside-t3-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('The entry in T3\'s sidebar', () => {
  it('adds lines to one file of T3 and two files of its own', () => {
    put(SIDEBAR, PLACES);
    put('apps/web/src/routes/_chat.tsx', '');
    expect(putIn(dir, WORDS)).toBeNull();
    const [before, now] = [PLACES.split('\n'), read(SIDEBAR).split('\n')];
    expect(now.filter((line) => line.includes('navigate({ to: "/companion" })'))).toHaveLength(1);
    // T3's own lines are all there, in their order.
    let at = 0;
    for (const line of now) if (line === before[at]) at++;
    expect(at).toBe(before.length);
    const page = read('apps/web/src/components/companion.tsx');
    expect(page).toContain('const ADDRESS = "http://127.0.0.1:8471"');
    expect(page).toContain('COMPANION = "Product"');
    expect(page).not.toMatch(/@[A-Z]+@/);
    expect(read('apps/web/src/routes/_chat.companion.tsx')).toContain('/_chat/companion');
  });

  it('says so and changes nothing when T3 has moved the place', () => {
    for (const text of [PLACES.replace('handleSettingsClick', 'openSettings'), PLACES + PLACES, '']) {
      put(SIDEBAR, text);
      expect(putIn(dir, WORDS)).toContain('no longer has the place');
      expect(read(SIDEBAR)).toBe(text);
      expect(fs.existsSync(path.join(dir, 'apps/web/src/components/companion.tsx'))).toBe(false);
    }
    fs.rmSync(path.join(dir, SIDEBAR));
    expect(putIn(dir, WORDS)).toContain('is gone');
  });
});

describe('The command', () => {
  /** Runs it with a git that answers as `script` says. */
  const run = (script: string, ...args: string[]) => {
    program('bin/git', script);
    return start(args);
  };

  it('uses the git of the person, also when another one lies beside Node.js', () => {
    program('bin/git', `echo "$*" >> ${dir}/asked; exit 1`);
    program('node/git', `echo "$*" >> ${dir}/asked-beside; exit 1`);
    // Node.js from its installer lies in /usr/local/bin, among other programs. A copy of it would weigh 100 MB.
    fs.symlinkSync(process.execPath, path.join(dir, 'node/node'));
    put('beside.cjs', `process.execPath = '${dir}/node/node';`);
    start(['--version', '0.1.18', '--folder', path.join(dir, 'made')], { NODE_OPTIONS: `--require=${dir}/beside.cjs` });
    expect(fs.existsSync(path.join(dir, 'asked-beside'))).toBe(false);
    expect(read('asked')).toContain('init');
  });

  it('takes its helpers along when it is stopped', async () => {
    program('bin/git', `echo $$ > ${dir}/helper; sleep 60`);
    expect(() => start(['--version', '0.1.18', '--folder', path.join(dir, 'made')], {}, 5000)).toThrow('ETIMEDOUT');
    const helper = Number(read('helper'));
    await expect.poll(() => {
      try {
        return process.kill(-helper, 0);
      } catch {
        return false;
      }
    }).toBe(false);
  }, 20_000);

  it('leaves the old build when a version cannot be fetched or built', () => {
    put('kept/interface/index.html', 'old');
    put('kept/.made-by-inside-t3', '');
    put('kept/made.json', JSON.stringify({ version: '0.1.17', commit: 'abc', added: 'x', files: ['index.html'] }));
    const kept = path.join(dir, 'kept');
    const none = run('case "$*" in *fetch*) echo "fatal: couldn\'t find remote ref refs/tags/v9.9.9" >&2; exit 128;; esac', '--version', '9.9.9', '--folder', kept);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('has published no source for v9.9.9');
    const broken = run('case "$*" in *fetch*) echo "fatal: unable to access" >&2; exit 128;; esac', '--version', '0.1.18', '--folder', kept);
    expect(broken.stderr).toContain('Your build for 0.1.17 is as it was.');
    expect(broken.stderr).toContain('unable to access');
    expect(read('kept/interface/index.html')).toBe('old');
  });

  it('asks T3\'s public repository for exactly the tag of the version', () => {
    const { stderr } = run(`echo "$*" >> ${dir}/asked; [ "$1" != fetch ] || exit 1`, '--version', 'v0.1.18', '--folder', path.join(dir, 'made'));
    expect(stderr).toContain('could not be built');
    const asked = read('asked');
    expect(asked).toContain('remote add origin https://github.com/pingdotgg/t3code.git');
    expect(asked).toMatch(/^fetch .*origin \+refs\/tags\/v0\.1\.18:refs\/tags\/v0\.1\.18$/m);
  });

  it('touches no folder with files of someone else in it', () => {
    put('mine/interface/notes.txt', 'mine');
    const { status, stderr } = run(`echo "$*" >> ${dir}/asked`, '--version', '0.1.18', '--folder', path.join(dir, 'mine'));
    expect(status).toBe(1);
    expect(stderr).toContain('has other files in it');
    expect(read('mine/interface/notes.txt')).toBe('mine');
    expect(fs.existsSync(path.join(dir, 'asked'))).toBe(false);
  });

  it('takes a folder that has only the file of Finder in it', () => {
    put('empty/.DS_Store', '');
    expect(run('exit 1', '--version', '0.1.18', '--folder', path.join(dir, 'empty')).stderr).toContain('could not be built');
  });

  it('says in one line that a folder cannot be made', () => {
    put('file', '');
    const { status, stderr } = run('exit 1', '--version', '0.1.18', '--folder', path.join(dir, 'file/made'));
    expect(status).toBe(1);
    expect(stderr).toMatch(/^.*file\/made cannot be made: .*\n$/);
  });

  it('leads to the address that the server listens on, as a browser writes it', () => {
    for (const [host, port, url] of [
      ['127.0.0.1', 8470, 'http://127.0.0.1:8470'], ['0.0.0.0', 8470, 'http://127.0.0.1:8470'], ['100.101.102.103', 8470, 'http://100.101.102.103:8470'],
      ['[::1]', 8470, 'http://[::1]:8470'], ['127.0.0.1', 80, 'http://127.0.0.1'],
    ] as const) expect(urlHere({ host, port }), host).toBe(url);
  });

  it('refuses words that are no version, before it does anything', () => {
    for (const version of ['main', '0.1', '0.1.18;ls', '../x']) {
      expect(run('exit 1', '--version', version, '--folder', path.join(dir, 'made')).stderr, version).toContain('is no version of T3 Code');
    }
    expect(fs.existsSync(path.join(dir, 'made'))).toBe(false);
  });

  it('knows T3\'s window by the same address as the server', () => {
    expect(fs.readFileSync(path.join(REPO, 'scripts/lib/inside-t3.mjs'), 'utf8')).toContain(`const T3_WINDOW = '${T3_WINDOW}';`);
  });
});

describe('The folder of the command', () => {
  /** A made-up T3 with two versions, and an npm that brings a program which "builds" the version it stands in. */
  const setUp = () => {
    const git = (...args: string[]) => {
      const { status, stderr } = spawnSync('git', ['-c', 'user.name=Sample', '-c', 'user.email=sample@example.test', ...args], { cwd: path.join(dir, 't3'), encoding: 'utf8' });
      if (status !== 0) throw new Error(stderr);
    };
    put(`t3/${SIDEBAR}`, PLACES);
    for (const file of ['apps/web/src/routes/_chat.tsx', 'apps/desktop/src/app/DesktopCustomFrontend.ts']) put(`t3/${file}`, '');
    put('t3/package.json', '{"packageManager":"pnpm@10.0.0"}');
    put('t3/.gitignore', 'node_modules\n');
    git('init', '--quiet');
    for (const version of ['0.1.18', '0.1.19']) {
      put('t3/apps/web/version', version);
      git('add', '.');
      git('commit', '--quiet', '-m', version);
      git('tag', `v${version}`);
    }
    put('.gitconfig', `[url "file://${dir}/t3"]\n\tinsteadOf = https://github.com/pingdotgg/t3code.git\n`);
    put('bin/npm', `#!/bin/sh
mkdir -p node_modules/vite-plus/bin
cat > node_modules/vite-plus/bin/vp <<'JS'
const fs = require('node:fs');
fs.writeFileSync('${dir}/names', Object.keys(process.env).join(' '));
fs.mkdirSync('dist');
fs.copyFileSync('version', 'dist/index.html');
JS
if [ -e ${dir}/hold ]; then touch ${dir}/held; while [ -e ${dir}/hold ]; do sleep 0.05; done; fi
`);
    fs.chmodSync(path.join(dir, 'bin/npm'), 0o755);
  };
  const wanted = (version: string) => ['--version', version, '--folder', path.join(dir, 'made'), '--again'];
  const build = (version: string, more: Record<string, string> = {}) => start(wanted(version), more);
  const built = () => [read('made/interface/index.html'), JSON.parse(read('made/made.json')).version];

  it('keeps every file and every link that the command did not make', () => {
    setUp();
    expect(build('0.1.18').stderr).toBe('');
    for (const file of ['source/note', 'source/apps/web/note', 'source/package.json', 'interface/note', 'interface.old/note']) {
      const before = fs.existsSync(path.join(dir, 'made', file)) ? read(`made/${file}`) : null;
      put(`made/${file}`, 'mine');
      const { status, stderr } = build('0.1.19');
      expect([status, stderr], file).toEqual([1, expect.stringContaining(`made/${file} is not from this command`)]);
      expect(read(`made/${file}`)).toBe('mine');
      if (before === null) fs.rmSync(path.join(dir, 'made', file));
      else put(`made/${file}`, before);
    }
    fs.rmSync(path.join(dir, 'made/interface.old'), { recursive: true });
    for (const name of ['source', 'interface', 'interface.old', 'packages', 'made.json', 'last-build.log']) {
      const [file, aside] = [path.join(dir, 'made', name), path.join(dir, 'aside')];
      const had = fs.existsSync(file);
      if (had) fs.renameSync(file, aside);
      put('mine/note', 'mine');
      fs.symlinkSync(path.join(dir, 'mine'), file);
      expect(build('0.1.19').stderr, name).toContain(`made/${name} is a link`);
      expect(fs.readdirSync(path.join(dir, 'mine'))).toEqual(['note']);
      fs.unlinkSync(file);
      if (had) fs.renameSync(aside, file);
    }
    expect(built()).toEqual(['0.1.18', '0.1.18']);
    expect(build('0.1.19').stderr).toBe('');
    expect(built()).toEqual(['0.1.19', '0.1.19']);
  }, 60_000);

  it('takes no folder for its own because of a made.json', () => {
    put('made/made.json', '{"added":"x"}');
    put('made/source/note', 'mine');
    expect(build('0.1.18').stderr).toContain('has other files in it');
    expect(read('made/source/note')).toBe('mine');
  });

  it('builds once at a time, and says so to a second run', async () => {
    setUp();
    put('hold', '');
    const first = spawn('sh', [path.join(REPO, 'scripts/inside-t3.sh'), ...wanted('0.1.18')], { env: env(), stdio: 'ignore', timeout: limit });
    const ended = new Promise((resolve) => first.on('close', resolve));
    await vi.waitFor(() => expect(fs.existsSync(path.join(dir, 'held'))).toBe(true), 10_000);
    expect(build('0.1.19').stderr).toContain('Another run of this command builds in');
    fs.rmSync(path.join(dir, 'hold'));
    expect(await ended).toBe(0);
    expect(built()).toEqual(['0.1.18', '0.1.18']);
  }, 30_000);

  it('has a whole build after a run that was cut off anywhere, and after a full disk', () => {
    setUp();
    put('fault.cjs', `const fs = require('node:fs');
const { renameSync, writeFileSync } = fs;
fs.renameSync = (from, to) => { renameSync(from, to); if (to.endsWith(process.env.CUT)) process.kill(process.pid, 'SIGKILL'); };
fs.writeFileSync = (file, ...more) => { if (process.env.CUT === 'full' && String(file).endsWith('.new')) throw new Error('ENOSPC'); return writeFileSync(file, ...more); };
`);
    const cut = (at: string) => build('0.1.19', { CUT: at, NODE_OPTIONS: `--require=${dir}/fault.cjs` });
    // The first build of all has none before it.
    cut('/interface');
    build('9.9.9');
    expect(built()).toEqual(['0.1.19', '0.1.19']);
    for (const [at, then] of [['/interface.old', '0.1.18'], ['/interface', '0.1.19'], ['/made.json', '0.1.19'], ['full', '0.1.18']] as const) {
      expect(build('0.1.18').stderr, at).toBe('');
      const { stderr } = cut(at);
      if (at === 'full') expect(stderr).toContain('Your build for 0.1.18 is as it was.');
      expect(build('9.9.9').stderr, at).toContain('has published no source');
      expect(built(), at).toEqual([then, then]);
    }
  }, 60_000);

  it('goes on after a git that was cut off between two versions', () => {
    setUp();
    build('0.1.18');
    put('made/source/.git/changing', 'refs/tags/v0.1.18');
    put('made/source/.git/index.lock', '');
    put('made/source/apps/web/version', 'half');
    expect(build('0.1.19').stderr).toBe('');
    expect(built()).toEqual(['0.1.19', '0.1.19']);
  }, 30_000);

  it('gives the build only the names on its list', () => {
    setUp();
    build('0.1.18', { VERCEL_URL: 'x', EXPO_PUBLIC_KEY: 'x', VITE_KEY: 'x', SECRET: 'x', https_proxy: 'http://127.0.0.1:1', no_proxy: '*', LC_ALL: 'C' });
    const names = read('names').split(' ');
    expect(names).toEqual(expect.arrayContaining(['HOME', 'PATH', 'https_proxy', 'no_proxy', 'LC_ALL', 'APP_VERSION']));
    expect(names.filter((name) => /VERCEL|EXPO|VITE|SECRET|COMMAND_INBOX|GIT|SSH/.test(name))).toEqual([]);
  });

  it('asks for another folder where it cannot write, and never for another owner', () => {
    fs.mkdirSync(path.join(dir, 'made'), { mode: 0o555 });
    const { stderr } = build('0.1.18');
    expect(stderr).toContain('Name an empty or a new folder with --folder.');
    expect(stderr).not.toContain('chown');
  });
});

describe('The page in T3\'s window', () => {
  it('opens threads only for a page that said it is there since the last load', () => {
    const text = fs.readFileSync(path.join(REPO, 'scripts/inside-t3/companion.tsx'), 'utf8');
    const logic = ts.transpile(text.slice(text.indexOf('let state:'), text.indexOf('export function CompanionPage')), { target: ts.ScriptTarget.ESNext });
    const listeners: Record<string, () => void> = {};
    const frame = { contentWindow: { postMessage: () => {} }, addEventListener: (name: string, listener: () => void) => { listeners[name] = listener; }, allow: '' };
    const place = { append: () => {}, moveBefore: () => {} };
    const page = { createElement: (name: string) => (name === 'iframe' ? frame : place), body: { appendChild: () => place } };
    const opened: string[] = [];
    const { theFrame, hear, load } = new Function('window', 'document', 'ADDRESS', 'COMPANION', 'opened', `${logic}; openThread = (machine, thread) => opened.push(thread); return { theFrame, hear, load };`)(
      { setTimeout: () => 1, clearTimeout: () => {}, addEventListener: () => {} }, page, 'http://127.0.0.1:1', 'Product', opened);
    const say = (type: string, thread?: string) => hear({ source: frame.contentWindow, origin: 'http://127.0.0.1:1', data: { type: `command-inbox:${type}`, machine: 'laptop', thread } });
    theFrame();
    expect(frame.allow).toBe('microphone; clipboard-write; fullscreen');
    say('thread', 'before it spoke');
    say('here');
    say('thread', 'one');
    listeners.load!();
    say('thread', 'from the next page');
    say('here');
    say('thread', 'two');
    load();
    say('thread', 'after another load');
    expect(opened).toEqual(['one', 'two']);
  });
});
