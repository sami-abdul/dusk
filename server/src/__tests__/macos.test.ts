import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createMacOs, type MacOsOptions } from '../adapters/macos.js';

/** Every answer of a macOS command here is written by hand, in the shape the command prints. */

const PID = 5000;
const NODE = '/usr/local/bin/node';
type Row = [pid: number, parent: number, file: string];

const ps = (...rows: Row[]) =>
  [[1, 0, '/sbin/launchd'] as Row, [310, 1, '/usr/libexec/UserEventAgent'] as Row, ...rows]
    .map(([pid, parent, file]) => `${String(pid).padStart(5)} ${String(parent).padStart(5)} ${file}`)
    .join('\n');

/** Dusk as `pnpm start` runs it, somewhere below the process launchd started. */
const below = (top: string) =>
  ps([400, 1, top], [401, 400, 'login'], [402, 401, '-zsh'], [403, 402, NODE], [PID, 403, NODE]);

function mac({ processes = ps([PID, 1, NODE]), version = '26.4\n', ...options }: MacOsOptions & {
  processes?: string | Error;
  version?: string | Error;
} = {}) {
  const run = vi.fn(async (file: string) => {
    const answer = file === '/bin/ps' ? processes : version;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { run, macos: createMacOs({ run, env: {}, pid: PID, execPath: NODE, exists: () => true, ...options }) };
}

const help = (options?: Parameters<typeof mac>[0]) => mac(options).macos.fullDiskAccess();

describe('The program macOS asks about', () => {
  it('is the app whose window Dusk was started in', async () => {
    const terminal = '/System/Applications/Utilities/Terminal.app';
    expect(await help({ processes: below(`${terminal}/Contents/MacOS/Terminal`) }))
      .toMatchObject({ name: 'Terminal', path: terminal, kind: 'app' });
    // A window inside another app counts as that app, not as its helper.
    expect(await help({
      processes: below('/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)'),
    })).toMatchObject({ name: 'Visual Studio Code', path: '/Applications/Visual Studio Code.app', kind: 'app' });
    expect(await help({ processes: below('/Applications/Some Terminal (Beta).app/Contents/MacOS/some') }))
      .toMatchObject({ name: 'Some Terminal (Beta)', kind: 'app' });
  });

  it('is node, by the file behind its link, when launchd runs Dusk', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'macos-'));
    try {
      const real = path.join(fs.realpathSync(dir), 'Cellar', 'node', '24.1.0', 'bin', 'node');
      fs.mkdirSync(path.dirname(real), { recursive: true });
      fs.writeFileSync(real, '');
      const link = path.join(dir, 'node');
      fs.symlinkSync(real, link);
      expect(await help({ processes: ps([PID, 1, link]), execPath: link }))
        .toMatchObject({ name: 'node', path: real, kind: 'program' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is the terminal around tmux or iTerm, which keep a process of their own', async () => {
    const tmux = below('/usr/local/bin/tmux');
    expect(await help({ processes: tmux, env: { TERM_PROGRAM: 'tmux', __CFBundleIdentifier: 'com.apple.Terminal' } }))
      .toMatchObject({ name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', kind: 'app' });
    expect(await help({ processes: below('/Users/dana/Library/Application Support/iTerm2/iTermServer-3.6.2'), env: { TERM_PROGRAM: 'iTerm.app' } }))
      .toMatchObject({ name: 'iTerm', path: '/Applications/iTerm.app', kind: 'app' });
    // With no terminal known, it is the program launchd started.
    expect(await help({ processes: tmux })).toMatchObject({ name: 'tmux', path: '/usr/local/bin/tmux', kind: 'program' });
  });

  it('finds a terminal kept in the Applications folder of the user', async () => {
    const own = '/Users/dana/Applications/Ghostty.app';
    expect(await help({
      processes: below('/usr/local/bin/tmux'), env: { TERM_PROGRAM: 'ghostty', HOME: '/Users/dana' }, exists: (file) => file === own,
    })).toMatchObject({ name: 'Ghostty', path: own });
  });

  it('is the one program macOS lists for everything started over SSH', async () => {
    for (const top of ['/usr/libexec/sshd-session', 'sshd: dana [priv]']) {
      expect(await help({ processes: below(top), env: { TERM_PROGRAM: 'ghostty' } }))
        .toMatchObject({ name: 'sshd-keygen-wrapper', path: '/usr/libexec/sshd-keygen-wrapper', kind: 'program' });
    }
  });

  it('falls back to what the environment says, then to node, when the processes cannot be read', async () => {
    const failed = new Error('timed out');
    expect(await help({ processes: failed, env: { TERM_PROGRAM: 'Apple_Terminal' } })).toMatchObject({ name: 'Terminal', kind: 'app' });
    expect(await help({ processes: failed })).toMatchObject({ name: 'node', path: NODE, kind: 'program' });
    expect(await help({ processes: '' })).toMatchObject({ name: 'node', kind: 'program' });
    // A loop of parents, which a half-read list could show, ends too.
    expect(await help({ processes: ps([PID, 403, NODE], [403, PID, NODE]) })).toMatchObject({ name: 'node' });
  });
});

describe('What the version of macOS asks for', () => {
  it.each([
    ['15.7.2', false], ['26.4', false], ['27.0', false], ['27.2.1', false], ['27.3', true], ['27.10', true], ['28', true],
  ])('on macOS %s, confirms each part: %s', async (version, confirms) => {
    expect((await help({ version: `${version}\n` })).confirms).toBe(confirms);
  });

  it('expects the longer way when macOS does not say its version', async () => {
    expect((await help({ version: new Error('no sw_vers') })).confirms).toBe(true);
    expect((await help({ version: 'something else' })).confirms).toBe(true);
  });

  it('knows the versions that leave a bare program out of the list', async () => {
    const listed = async (version: string, processes?: string) => (await help({ version, processes })).unlisted;
    expect([await listed('26.0'), await listed('26.1'), await listed('26.2.1'), await listed('26.3')]).toEqual([false, true, true, false]);
    expect(await listed('26.2', below('/Applications/iTerm.app/Contents/MacOS/iTerm2'))).toBe(false);
  });

  it('gives the settings address of macOS 13 and later', async () => {
    expect((await help()).settingsUrl)
      .toBe('x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles');
  });
});

it('asks macOS once, and again only for an answer that failed', async () => {
  let fails = true;
  const run = vi.fn(async (file: string) => {
    if (file === '/bin/ps') return ps([PID, 1, NODE]);
    if (fails) throw new Error('busy');
    return '27.3';
  });
  const macos = createMacOs({ run, env: {}, pid: PID, execPath: NODE });
  await macos.fullDiskAccess();
  fails = false;
  await macos.fullDiskAccess();
  expect(await macos.fullDiskAccess()).toMatchObject({ name: 'node', confirms: true });
  expect(run.mock.calls.map(([file]) => file)).toEqual(['/usr/bin/sw_vers', '/bin/ps', '/usr/bin/sw_vers']);
});
