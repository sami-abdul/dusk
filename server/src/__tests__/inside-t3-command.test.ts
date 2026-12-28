import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { T3_WINDOW } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* What `scripts/inside-t3.sh` does with T3's source and its own folder. The build itself needs T3's real source. */

const REPO = path.resolve(import.meta.dirname, '../../..');
const { putIn, replace, urlHere } = await import(path.join(REPO, 'scripts/lib/inside-t3.mjs'));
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
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

beforeEach(() => {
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

describe('The folder that T3 is given', () => {
  it('gets a whole new build under the same name, and keeps the old one when there is none', () => {
    const ready = path.join(dir, 'interface');
    put('interface/index.html', 'old');
    expect(() => replace(path.join(dir, 'none'), ready)).toThrow();
    expect(read('interface/index.html')).toBe('old');
    put('made/index.html', 'new');
    replace(path.join(dir, 'made'), ready);
    expect(read('interface/index.html')).toBe('new');
    expect(fs.readdirSync(dir)).toEqual(['interface']);
  });
});

describe('The command', () => {
  /** Runs it with a git that answers as `script` says. */
  const run = (script: string, ...args: string[]) => {
    put('bin/git', `#!/bin/sh\n${script}\n`);
    fs.chmodSync(path.join(dir, 'bin/git'), 0o755);
    return spawnSync('sh', [path.join(REPO, 'scripts/inside-t3.sh'), ...args], {
      encoding: 'utf8', env: { HOME: dir, PATH: `${dir}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`, COMMAND_INBOX_PORT: '1' },
    });
  };

  it('leaves the old build when a version cannot be fetched or built', () => {
    put('kept/interface/index.html', 'old');
    put('kept/made.json', JSON.stringify({ version: '0.1.17', commit: 'abc', added: 'x' }));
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
