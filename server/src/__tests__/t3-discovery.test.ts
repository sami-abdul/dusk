import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BRAND } from '@dusk/shared/brand';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureT3Thread, dispatchToT3Thread, getT3ThreadMessages, startT3Thread } from '../actions/t3-dispatch.js';
import { T3_FOLDER_ACTION, T3_FOLDER_UNREACHABLE, t3CliBaseArgs } from '../adapters/t3-cli.js';
import { T3_COMMAND_MISSING, T3_NOT_INSTALLED, T3_NOT_OPENED, T3_NOT_RUNNING, t3AppInstalled, t3InstallState, t3NotAnsweringMessage, withoutT3 } from '../adapters/t3-install.js';
import { localHistoryPresent, localHistoryReadable, localHistoryState, recordLocalHistoryCheck, t3HistoryDbArgs } from '../adapters/t3-history.js';
import { checkLocalHistory, runT3Sql } from '../collectors/t3.js';
import { findT3Cli, isExecutableFile, loadConfig, readEnvironmentId, resolveT3Cli, resolveT3DataDir } from '../config.js';
import { detectLocalT3 } from '../onboarding/routes.js';
import { createDefaultT3McpTransport } from '../services/t3-mcp.js';
import { MIN_NODE_MAJOR, nodeVersionProblem } from '../start.js';
import { localCredential, t3BaseDir } from '../t3-host/adapter.js';
import { HostError } from '../t3-host/types.js';
import { clientName } from '../this-computer.js';
import type { RuntimeConfig } from '../types.js';
import { readFixturesAsProcesses } from './fixtures/in-process-reader.js';

// The reader a host has is found and started here as it is outside tests.
beforeEach(() => readFixturesAsProcesses());

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f();
});

function temporary() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 't3-discovery-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A file inside `dir`, with its folders, written with `mode`. */
function put(dir: string, name: string, body = '', mode = 0o644) {
  const file = path.join(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  // The mode given to a write applies only to a new file.
  chmodSync(file, mode);
  return file;
}

const executable = (dir: string, name = 't3') => put(dir, name, '#!/bin/sh\nexit 0\n', 0o755);
/** What lookup finds in the system folders of the machine running the tests, so the cases hold on any machine. */
const systemT3 = () => ['/opt/homebrew/bin/t3', '/usr/local/bin/t3'].find(isExecutableFile);

describe('Finding T3 without searching', () => {
  it('takes T3_DATA_DIR, then the settings file, then T3CODE_HOME, then T3\'s default folder', () => {
    const home = temporary();
    expect(resolveT3DataDir(home, '/from/settings', { T3_DATA_DIR: '~/custom', T3CODE_HOME: '/elsewhere' }, 'linux'))
      .toBe(path.join(home, 'custom'));
    expect(resolveT3DataDir(home, '/from/settings', { T3CODE_HOME: '/elsewhere' }, 'linux')).toBe('/from/settings');
    expect(resolveT3DataDir(home, undefined, { T3CODE_HOME: '~/t3-home' }, 'linux')).toBe(path.join(home, 't3-home', 'userdata'));
    expect(resolveT3DataDir(home, undefined, {}, 'linux')).toBe(path.join(home, '.t3', 'userdata'));
    // The settings file is written by hand: a value that is not text is ignored.
    expect(resolveT3DataDir(home, 42 as unknown as string, {}, 'linux')).toBe(path.join(home, '.t3', 'userdata'));
  });

  it('uses a macOS application folder only when it holds T3\'s own files, and never on other systems', () => {
    const home = temporary();
    const mac = path.join(home, 'Library', 'Application Support', 'T3 Code', 'userdata');
    mkdirSync(mac, { recursive: true });
    // An empty folder is not T3's.
    expect(resolveT3DataDir(home, undefined, {}, 'darwin')).toBe(path.join(home, '.t3', 'userdata'));
    put(mac, 'environment-id', 'mac-env');
    expect(resolveT3DataDir(home, undefined, {}, 'darwin')).toBe(mac);
    expect(resolveT3DataDir(home, undefined, {}, 'linux')).toBe(path.join(home, '.t3', 'userdata'));
    // An old Electron profile of T3 is never taken for its data folder.
    put(path.join(home, 'Library', 'Application Support', 't3code', 'userdata'), 'environment-id', 'old-profile');
    expect(resolveT3DataDir(home, undefined, {}, 'darwin')).toBe(mac);
    // T3's default folder comes first when both hold T3's files.
    put(path.join(home, '.t3', 'userdata'), 'server-runtime.json', '{}');
    expect(resolveT3DataDir(home, undefined, {}, 'darwin')).toBe(path.join(home, '.t3', 'userdata'));
  });

  it('reads this device\'s ID from the folder it resolved, and reads `local` until T3 writes one', () => {
    const home = temporary();
    put(path.join(home, '.t3', 'userdata'), 'environment-id', 'default-folder-env\n');
    const custom = path.join(home, 'elsewhere', 'userdata');
    put(custom, 'environment-id', 'custom-folder-env\n');
    const env = { T3_DATA_DIR: custom, COMMAND_INBOX_CONFIG: path.join(home, 'absent.json'), PATH: '' };
    const config = loadConfig(home, env, 'linux');
    expect(config.t3DataDir).toBe(custom);
    expect(config.t3EnvironmentId).toBe('custom-folder-env');
    expect(config.mediaRoots).toContain(path.join(custom, 'attachments'));
    expect(loadConfig(home, { ...env, T3_DATA_DIR: undefined }, 'linux').t3EnvironmentId).toBe('default-folder-env');
    expect(readEnvironmentId(temporary())).toBe('local');
    put(custom, 'environment-id', '  \n');
    expect(readEnvironmentId(custom)).toBe('local');
  });

  it('finds the t3 command from T3_CLI_BIN, the settings file, PATH or the install folders', () => {
    const home = temporary();
    const data = path.join(home, 'data', 'userdata');
    const none = systemT3();
    const fallback = path.join(home, '.local', 'bin', 't3');
    expect(resolveT3Cli(home, '/from/settings/t3', data, { T3_CLI_BIN: '~/tools/t3' })).toBe(path.join(home, 'tools', 't3'));
    expect(resolveT3Cli(home, '/from/settings/t3', data, {})).toBe('/from/settings/t3');
    expect(resolveT3Cli(home, undefined, data, { PATH: '' })).toBe(none ?? fallback);

    // A file that cannot run and a relative PATH entry are both passed over.
    const plain = path.join(home, 'plain');
    put(plain, 't3', 'not a program');
    const relative = path.relative(process.cwd(), executable(path.join(home, 'relative')));
    const onPath = executable(path.join(home, 'on-path'));
    const PATH = [path.dirname(relative), plain, path.dirname(onPath)].join(path.delimiter);
    expect(resolveT3Cli(home, undefined, data, { PATH })).toBe(onPath);
    expect(resolveT3Cli(home, undefined, data, { PATH: [path.dirname(relative), plain].join(path.delimiter) })).toBe(none ?? fallback);

    // The folders T3's installers use, after PATH.
    const inData = executable(path.join(data, 'bin'));
    expect(resolveT3Cli(home, undefined, data, { PATH: '' })).toBe(none ?? inData);
    const local = executable(path.join(home, '.local', 'bin'));
    expect(resolveT3Cli(home, undefined, data, { PATH: '' })).toBe(local);
    expect(resolveT3Cli(home, undefined, data, { PATH: path.dirname(onPath) })).toBe(onPath);
  });

  it('finds the shim T3 writes to its own bin folder, as T3 on macOS does', () => {
    const home = temporary();
    const data = path.join(home, '.t3', 'userdata');
    const shim = executable(path.join(home, '.t3', 'bin'));
    expect(findT3Cli(home, data, { PATH: '' })).toBe(shim);
    // T3CODE_HOME moves the folder the way T3 does.
    const moved = executable(path.join(home, 't3-home', 'bin'));
    expect(findT3Cli(home, path.join(home, 'elsewhere', 'state'), { PATH: '', T3CODE_HOME: path.join(home, 't3-home') })).toBe(moved);
    // A data folder named userdata brings its own T3 home along.
    const beside = executable(path.join(home, 'other', 'bin'));
    expect(findT3Cli(home, path.join(home, 'other', 'userdata'), { PATH: '' })).toBe(beside);
    // PATH still wins.
    const onPath = executable(path.join(home, 'on-path'));
    expect(findT3Cli(home, data, { PATH: path.dirname(onPath) })).toBe(onPath);
  });

  it('runs a launcher T3 lists in runtime/launchers, and only one named t3 at an absolute path', () => {
    const home = temporary();
    const data = path.join(home, '.t3', 'userdata');
    const launcher = executable(path.join(home, 'tools'), 't3');
    const other = executable(path.join(home, 'tools'), 'evil');
    put(path.join(home, '.t3', 'runtime'), 'launchers', `relative/t3\n${other}\n\n  ${launcher}  \n`);
    expect(findT3Cli(home, data, { PATH: '' })).toBe(systemT3() ?? launcher);
    if (!systemT3()) {
      rmSync(launcher);
      expect(findT3Cli(home, data, { PATH: '' })).toBeNull();
    }
  });

  it('falls back to the binary of the running T3 server, from the version T3 names', () => {
    const home = temporary();
    const data = path.join(home, '.t3', 'userdata');
    put(data, 'server-runtime.json', JSON.stringify({ pid: 1, port: 3773, serverVersion: '0.1.17-nightly.20261217.6373' }));
    const binary = executable(path.join(home, '.t3', 'runtime', 'versions', '0.1.17-nightly.20261217.6373'));
    // A newer version on disk is not the one that runs.
    executable(path.join(home, '.t3', 'runtime', 'versions', '0.1.18-nightly.20261221.6587'));
    expect(findT3Cli(home, data, { PATH: '' })).toBe(systemT3() ?? binary);
    // A version that would leave the versions folder is ignored.
    put(data, 'server-runtime.json', JSON.stringify({ serverVersion: '../../../bin' }));
    executable(path.join(home, 'bin'));
    expect(findT3Cli(home, data, { PATH: '' })).toBe(systemT3() ?? null);
  });

  it('finds a t3 command installed on PATH after the server started, without a restart', () => {
    const home = temporary();
    const bin = path.join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    const config = loadConfig(home, { PATH: bin }, 'linux');
    expect(config.t3CliBin).not.toBe(path.join(bin, 't3'));
    // A stranger installs T3 while setup is open: the next use finds it.
    const installed = executable(bin);
    expect(config.t3CliBin).toBe(installed);
    // A command named outright stays the one named.
    expect(loadConfig(home, { PATH: bin, T3_CLI_BIN: '/opt/t3/t3' }, 'linux').t3CliBin).toBe('/opt/t3/t3');
    config.t3CliBin = '/opt/t3/other';
    expect(config.t3CliBin).toBe('/opt/t3/other');
  });

  it('loads a config on a machine with no T3, no settings file and no tools', () => {
    const home = temporary();
    const config = loadConfig(home, { PATH: '' }, 'linux');
    expect(config.t3DataDir).toBe(path.join(home, '.t3', 'userdata'));
    expect(config.t3EnvironmentId).toBe('local');
    expect(config.t3CliBin).toBe(systemT3() ?? path.join(home, '.local', 'bin', 't3'));
    expect(config.vaultDir).toBe('');
  });

  it('detects T3 from a file T3 writes at runtime or from a t3 command that can run', () => {
    const home = temporary();
    const dir = path.join(home, 'userdata');
    const config = { t3DataDir: dir, t3CliBin: path.join(home, 'bin', 't3') };
    expect(detectLocalT3(config)).toBe(false);
    put(path.join(home, 'bin'), 't3', 'not a program');
    expect(detectLocalT3(config)).toBe(false);
    executable(path.join(home, 'bin'));
    expect(detectLocalT3(config)).toBe(true);
    const other = { t3DataDir: dir, t3CliBin: path.join(home, 'missing') };
    expect(detectLocalT3(other)).toBe(false);
    put(dir, 'server-runtime.json', '{"port":3773}');
    expect(detectLocalT3(other)).toBe(true);
  });
});

describe('How far T3 is set up here', () => {
  it('tells not installed, installed but never opened, and ready apart from fixed paths', () => {
    const home = temporary();
    const data = path.join(home, '.t3', 'userdata');
    const config = { t3DataDir: data, t3CliBin: path.join(home, 'none') };
    expect(t3InstallState(config, {}, home, 'linux')).toBe('not_installed');
    // A T3 Code app in the user's Applications folder counts on macOS only.
    mkdirSync(path.join(home, 'Applications', 'T3 Code (Nightly).app'), { recursive: true });
    expect(t3InstallState(config, {}, home, 'linux')).toBe('not_installed');
    expect(t3InstallState(config, {}, home, 'darwin')).toBe('not_opened');
    const linux = temporary();
    const linuxData = path.join(linux, '.t3', 'userdata');
    executable(path.join(linux, '.t3', 'bin'));
    expect(t3InstallState({ t3DataDir: linuxData, t3CliBin: '' }, {}, linux, 'linux')).toBe('not_opened');
    put(linuxData, 'environment-id', 'env-1');
    expect(t3InstallState({ t3DataDir: linuxData, t3CliBin: '' }, {}, linux, 'linux')).toBe('ready');
  });

  it('tells a computer without T3 from one whose T3 is closed, or is gone again', () => {
    const data = path.join(temporary(), '.t3', 'userdata');
    const config = { t3DataDir: data, t3CliBin: '' };
    expect(withoutT3(config)).toBe(true);
    // Its program alone has no plan yet: that takes a T3 that ran.
    executable(path.join(data, '..', 'bin'));
    expect(withoutT3({ ...config, t3CliBin: path.join(data, '..', 'bin', 't3') })).toBe(true);
    expect(withoutT3({ ...config, t3BoundEnvironmentId: 'env-1' })).toBe(false);
    put(data, 'environment-id', 'env-1');
    expect(withoutT3(config)).toBe(false);
  });

  it('knows T3\'s app on a Mac by its name in a folder for apps', () => {
    const home = temporary();
    mkdirSync(path.join(home, 'Applications', 'T3 Code (Nightly).app'), { recursive: true });
    expect(['darwin', 'linux', 'win32'].map((system) => t3AppInstalled({}, home, system as NodeJS.Platform))).toEqual([true, false, false]);
  });

  it('knows T3\'s app on Linux by the file it writes for links, as long as the app itself is there', () => {
    const home = temporary();
    const app = put(path.join(home, 'apps'), 'T3 Code.AppImage', '', 0o755);
    const data = path.join(home, '.local', 'share');
    const entry = (exec: string, folder = data) =>
      put(path.join(folder, 'applications'), 'com.t3tools.T3Code.desktop', `[Desktop Entry]\nType=Application\nExec=${exec} %U\nMimeType=x-scheme-handler/t3code;\n`);
    const installed = (env = {}) => t3AppInstalled(env, home, 'linux');
    expect(installed()).toBe(false);
    for (const exec of [put(home, 't3code'), `"${app}"`]) {
      entry(exec);
      expect(installed(), exec).toBe(true);
    }
    // The script of an AppImage stays when the person deletes the app.
    entry(put(path.join(data, 'com.t3tools.T3Code'), 'open-url', `#!/bin/sh\napp='${app}'\nexe='/tmp/.mount/t3code'\n`, 0o755));
    expect(installed()).toBe(true);
    rmSync(app);
    expect(installed()).toBe(false);
    entry(path.join(home, 'gone'));
    expect(installed()).toBe(false);
    // A person's own folder for such files is read in place of the usual one.
    const own = path.join(home, 'own');
    entry(put(home, 't3code'), own);
    expect([installed(), installed({ XDG_DATA_HOME: own })]).toEqual([false, true]);
  });

  it('says what to do for each, in words a newcomer can act on', () => {
    expect(t3NotAnsweringMessage('not_installed')).toBe(T3_NOT_INSTALLED);
    expect(t3NotAnsweringMessage('not_opened')).toBe(T3_NOT_OPENED);
    expect(t3NotAnsweringMessage('ready')).toBe(T3_NOT_RUNNING);
    for (const text of [T3_NOT_INSTALLED, T3_NOT_OPENED, T3_NOT_RUNNING, T3_COMMAND_MISSING]) {
      expect(text).toContain('try again');
      expect(text).not.toMatch(/T3_|\u2014/);
    }
  });
});

describe('Pairing this device with its own t3 command', () => {
  const base = (overrides: Partial<RuntimeConfig>) => ({ ...loadConfig(temporary(), { PATH: '' }, 'linux'), ...overrides });

  it('names T3\'s base folder only for a data folder named userdata', () => {
    expect(t3BaseDir('/data/t3/userdata')).toBe('/data/t3');
    expect(t3BaseDir('/data/t3/state')).toBeNull();
    expect(t3BaseDir(undefined)).toBeNull();
  });

  it('explains how to pair when the folder or the command will not do, without running anything', async () => {
    const home = temporary();
    const calls = path.join(home, 'calls');
    const cli = put(path.join(home, 'bin'), 't3', `#!/bin/sh\necho ran >> '${calls}'\n`, 0o755);
    const signal = new AbortController().signal;

    const folder = await localCredential(base({ t3DataDir: path.join(home, 'state'), t3CliBin: cli }), signal).catch((e: unknown) => e);
    expect(folder).toBeInstanceOf(HostError);
    expect((folder as HostError).status).toBe(400);
    expect((folder as HostError).message).toContain('Settings, Sharing & access');

    const command = await localCredential(base({ t3DataDir: path.join(home, 'userdata'), t3CliBin: path.join(home, 'none') }), signal)
      .catch((e: unknown) => e);
    expect(command).toBeInstanceOf(HostError);
    expect((command as HostError).status).toBe(404);
    // A newcomer is told what to do in T3, never which variable to set.
    expect((command as HostError).message).not.toContain('T3_CLI_BIN');
    expect((command as HostError).message).toContain('try again');
    expect(() => readFileSync(calls)).toThrow();

    // T3 has run here, so only its command is missing.
    put(path.join(home, 'userdata'), 'environment-id', 'env-1');
    const missing = await localCredential(base({ t3DataDir: path.join(home, 'userdata'), t3CliBin: path.join(home, 'none') }), signal)
      .catch((e: unknown) => e);
    expect((missing as HostError).message).toBe(T3_COMMAND_MISSING);
    // A command the user named outright is never looked up, so the message names the path to fix.
    const named = await localCredential(base({ t3DataDir: path.join(home, 'userdata'), t3CliBin: '/opt/t3/missing', t3CliConfigured: true }), signal)
      .catch((e: unknown) => e);
    expect((named as HostError).message).toContain('/opt/t3/missing');
    expect((named as HostError).message).toContain('T3_CLI_BIN');
    expect(loadConfig(home, { PATH: '', T3_CLI_BIN: '/opt/t3/t3' }, 'linux').t3CliConfigured).toBe(true);
    expect(loadConfig(home, { PATH: '' }, 'linux').t3CliConfigured).toBe(false);
  });
});

describe('Running the t3 command on the T3 this server reads', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** A `t3` that logs each call's arguments, one JSON line each, and answers like the real command. */
  function loggingCli(dir: string) {
    const log = path.join(dir, 'calls.jsonl');
    const cli = put(dir, 't3', `#!/usr/bin/env node
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const has = (...words) => words.every((w) => args.includes(w));
if (has('thread', 'start')) process.stdout.write(JSON.stringify({ threadId: 'thread-new' }));
else if (has('thread', 'show')) process.stdout.write(JSON.stringify({ messages: [] }));
else if (has('mcp', 'url')) process.stdout.write('http://127.0.0.1:4100/mcp');
else if (has('session', 'issue')) process.stdout.write(JSON.stringify({ token: 'token-1', sessionId: 'session-1' }));
else process.stdout.write('{}');
`, 0o755);
    const calls = () => {
      try {
        return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as string[]);
      } catch {
        return [];
      }
    };
    return { cli, calls };
  }

  /** Each of the seven operations that run the command, with what each answered. */
  async function everyOperation(config: RuntimeConfig) {
    const transport = createDefaultT3McpTransport();
    return {
      send: await dispatchToT3Thread(config, 'thread-1', 'hello'),
      configure: await configureT3Thread(config, 'thread-1', 'codex', 'gpt-5'),
      start: await startT3Thread(config, { projectId: 'project-1', message: 'hello' }),
      show: await getT3ThreadMessages(config, 'thread-1'),
      url: await transport.resolveMcpUrl(config),
      issue: await transport.issueSessionToken!(config),
      revoke: await transport.revokeSession!(config, 'session-1'),
    };
  }

  it('names the folder to the command only when it is a userdata folder, and refuses any other', () => {
    const home = temporary();
    expect(t3CliBaseArgs({ t3DataDir: path.join(home, '.t3', 'userdata') }, {}, home)).toEqual([]);
    expect(t3CliBaseArgs({ t3DataDir: '/srv/t3/userdata' }, {}, home)).toEqual(['--base-dir', '/srv/t3']);
    expect(t3CliBaseArgs({ t3DataDir: undefined }, {}, home)).toEqual([]);
    // T3 keeps its state in userdata under the folder the command takes: no flag reaches custom-state.
    expect(t3CliBaseArgs({ t3DataDir: '/srv/t3/custom-state' }, {}, home)).toBeNull();
    expect(t3CliBaseArgs({ t3DataDir: path.join(home, '.t3', 'custom-state') }, {}, home)).toBeNull();
  });

  it('runs none of the seven operations for a T3 folder the command cannot be pointed at', async () => {
    const home = temporary();
    vi.stubEnv('T3CODE_HOME', path.join(home, 'default-t3'));
    const { cli, calls } = loggingCli(home);
    const config = { ...loadConfig(home, { PATH: '' }, 'linux'), t3DataDir: path.join(home, 'custom-state'), t3CliBin: cli };

    const result = await everyOperation(config);
    expect(calls()).toEqual([]);
    expect(result.send).toEqual({ ok: false, stdout: '', stderr: T3_FOLDER_UNREACHABLE, failedBeforeDelivery: true });
    // A reply can still go over T3's own interface, so its refusal says how. The rest are done in T3.
    expect(result.configure).toEqual({ ok: false, stdout: '', stderr: T3_FOLDER_ACTION });
    expect(result.start).toEqual({ ok: false, threadId: null, stdout: '', stderr: T3_FOLDER_ACTION, failedBeforeDelivery: true });
    expect(result.show).toEqual({ ok: false, data: null, error: T3_FOLDER_ACTION });
    expect(result.url).toBeNull();
    expect(result.issue).toBeNull();
    expect(result.revoke).toBeUndefined();
  });

  it('points all seven operations at a userdata folder away from the default', async () => {
    const home = temporary();
    vi.stubEnv('T3CODE_HOME', path.join(home, 'default-t3'));
    const { cli, calls } = loggingCli(home);
    const base = path.join(home, 'elsewhere');
    const config = { ...loadConfig(home, { PATH: '' }, 'linux'), t3DataDir: path.join(base, 'userdata'), t3CliBin: cli };

    const result = await everyOperation(config);
    expect(result.send.ok).toBe(true);
    expect(result.configure.ok).toBe(true);
    expect(result.start).toMatchObject({ ok: true, threadId: 'thread-new' });
    expect(result.show.ok).toBe(true);
    expect(result.url).toBe('http://127.0.0.1:4100/mcp');
    expect(result.issue).toMatchObject({ token: 'token-1', sessionId: 'session-1' });
    const ran = calls();
    expect(ran.map((args) => args.slice(0, 2).join(' '))).toEqual([
      'thread send', 'thread configure', 'thread start', 'thread show', 'mcp url', 'auth session', 'auth session',
    ]);
    for (const args of ran) {
      const at = args.indexOf('--base-dir');
      expect(at).toBeGreaterThan(0);
      expect(args[at + 1]).toBe(base);
    }
    expect(ran.at(-1)).toContain('revoke');
    // T3 lists the session for its tools under the same name as every other one of this app.
    const issued = ran.at(-2)!;
    expect(issued[issued.indexOf('--label') + 1]).toBe(clientName());
  });
});

describe('Without the history reader', () => {
  it('answers with an error and starts nothing, so a sync keeps every stored card', async () => {
    const home = temporary();
    const config = loadConfig(home, { PATH: '' }, 'linux');
    expect(await runT3Sql({ ...config, t3HistoryBin: path.join(home, 'missing') }, 'SELECT 1')).toEqual({
      rows: [], error: 't3-history is not installed',
    });
    // A folder at the reader's path is not a program either.
    mkdirSync(path.join(home, 'folder'));
    expect((await runT3Sql({ ...config, t3HistoryBin: path.join(home, 'folder') }, 'SELECT 1')).error).toBe('t3-history is not installed');
  });
});

describe('The history reader reads the folder this server found', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('names the database only when the reader would look elsewhere on its own', () => {
    const home = temporary();
    expect(t3HistoryDbArgs({ t3DataDir: path.join(home, '.t3', 'userdata') }, {}, home)).toEqual([]);
    expect(t3HistoryDbArgs({ t3DataDir: path.join(home, 't3-home', 'userdata') }, { T3CODE_HOME: '~/t3-home' }, home)).toEqual([]);
    expect(t3HistoryDbArgs({ t3DataDir: '/srv/t3/userdata' }, { T3CODE_HOME: ' /srv/t3 ' }, home)).toEqual([]);
    // T3_DATA_DIR, the settings file or a macOS folder: the reader would read ~/.t3 without the flag.
    const mac = path.join(home, 'Library', 'Application Support', 'T3 Code', 'userdata');
    expect(t3HistoryDbArgs({ t3DataDir: mac }, {}, home)).toEqual(['--db', path.join(mac, 'statev2.sqlite')]);
    expect(t3HistoryDbArgs({ t3DataDir: path.join(home, '.t3', 'userdata') }, { T3CODE_HOME: '/srv/t3' }, home))
      .toEqual(['--db', path.join(home, '.t3', 'userdata', 'statev2.sqlite')]);
    expect(t3HistoryDbArgs({ t3DataDir: undefined }, {}, home)).toEqual([]);
  });

  it('passes that database on every query, and counts history readable only once a query through it worked', async () => {
    const home = temporary();
    vi.stubEnv('T3CODE_HOME', path.join(home, 't3-home'));
    const tools = temporary();
    const reader = put(
      tools,
      't3-history',
      "#!/usr/bin/env node\nrequire('node:fs').writeFileSync(require('node:path').join(__dirname, 'args.json'), JSON.stringify(process.argv.slice(2)));\n" +
        "process.stdout.write(process.argv.at(-1).includes(\"'ok' AS reader\") ? '[{\"reader\":\"ok\",\"threads\":1,\"messages\":1,\"runs\":0,\"json\":1}]' : '[]');\n",
      0o755
    );
    const args = () => JSON.parse(readFileSync(path.join(tools, 'args.json'), 'utf8')) as string[];
    const config = { ...loadConfig(home, { PATH: '' }, 'linux'), t3HistoryBin: reader };

    const usual = path.join(home, 't3-home', 'userdata');
    expect(await runT3Sql({ ...config, t3DataDir: usual }, 'SELECT 1')).toEqual({ rows: [], error: null });
    expect(args()).not.toContain('--db');
    expect(args().at(-1)).toBe('SELECT 1');

    const elsewhere = path.join(home, 'custom-t3');
    await runT3Sql({ ...config, t3DataDir: elsewhere }, 'SELECT 2');
    expect(args().slice(0, 4)).toEqual(['sql', '--json', '--db', path.join(elsewhere, 'statev2.sqlite')]);
    expect(args().at(-1)).toBe('SELECT 2');

    // Only the database the reader opens counts: an older T3's files do not.
    const at = { ...config, t3DataDir: elsewhere };
    put(elsewhere, 'state.sqlite');
    expect(localHistoryPresent(at)).toBe(false);
    expect(await checkLocalHistory(at)).toBe(false);
    put(elsewhere, 'statev2.sqlite');
    expect(localHistoryPresent(at)).toBe(true);
    // A database is not history until a query through the reader has worked.
    expect(localHistoryReadable(at)).toBe(false);
    expect(await checkLocalHistory(at)).toBe(true);
    expect(args().slice(0, 4)).toEqual(['sql', '--json', '--db', path.join(elsewhere, 'statev2.sqlite')]);
    expect(localHistoryReadable(at)).toBe(true);
    expect(localHistoryReadable({ ...at, t3HistoryBin: path.join(tools, 'missing') })).toBe(false);

    // A reader that cannot read takes the history away again at the next check.
    const broken = { ...at, t3HistoryBin: reader };
    put(tools, 't3-history', '#!/bin/sh\necho "database is locked" >&2\nexit 2\n', 0o755);
    expect(await checkLocalHistory(broken)).toBe(false);
    expect(localHistoryReadable(broken)).toBe(false);
  });
});

describe('The reader check reads T3\'s own tables', () => {
  /** A history reader that runs each query on the database it is given, read-only, as the real one does. */
  const SQL_READER = `#!/usr/bin/env node
process.removeAllListeners('warning');
const args = process.argv.slice(2);
try {
  const { DatabaseSync } = require('node:sqlite');
  const rows = new DatabaseSync(args[args.indexOf('--db') + 1], { readOnly: true }).prepare(args[args.length - 1]).all();
  process.stdout.write(JSON.stringify(rows));
  process.exitCode = rows.length ? 0 : 1;
} catch (error) {
  process.stderr.write('t3-history: SQLite: ' + error.message + '\\n');
  process.exitCode = 2;
}
`;

  it('counts history readable only when the tables and columns the sync reads answer, not any SQLite file', async () => {
    const home = temporary();
    const data = path.join(home, 'custom-state');
    const reader = put(home, 'bin/t3-history', SQL_READER, 0o755);
    const config = { ...loadConfig(home, { PATH: '' }, 'linux'), t3HistoryBin: reader, t3DataDir: data };
    mkdirSync(data, { recursive: true });
    const db = new DatabaseSync(path.join(data, 'statev2.sqlite'));
    cleanup.push(() => db.close());
    db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)');
    // Any SQLite file answers a bare query, so that proves nothing about T3's history.
    expect(await runT3Sql(config, 'SELECT 1 AS ok')).toEqual({ rows: [{ ok: 1 }], error: null });
    expect(await checkLocalHistory(config)).toBe(false);
    expect(localHistoryReadable(config)).toBe(false);

    // T3's tables, short of a column the thread query reads.
    db.exec(`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, title TEXT, default_provider TEXT,
        updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, role TEXT, created_at TEXT, message_id TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, completed_at TEXT, status TEXT)`);
    expect(await checkLocalHistory(config)).toBe(false);

    db.exec('ALTER TABLE orchestration_v2_projection_threads ADD COLUMN provider_instance_id TEXT');
    expect(await checkLocalHistory(config)).toBe(true);
    expect(localHistoryReadable(config)).toBe(true);
    // Empty tables still read: the check's own row answers, not the history's.
    expect((await runT3Sql(config, 'SELECT thread_id FROM orchestration_v2_projection_threads')).rows).toEqual([]);
  });

  it('fails a reader that answers with no rows, whatever it is asked', async () => {
    const home = temporary();
    const data = path.join(home, 'custom-state');
    put(data, 'statev2.sqlite');
    const reader = put(home, 'bin/t3-history', "#!/bin/sh\nprintf '[]'\nexit 1\n", 0o755);
    const config = { ...loadConfig(home, { PATH: '' }, 'linux'), t3HistoryBin: reader, t3DataDir: data };
    expect(await checkLocalHistory(config)).toBe(false);
    // An exit 0 with a row that is not the check's own fails too.
    put(home, 'bin/t3-history', "#!/bin/sh\nprintf '[{\"ok\":1}]'\n", 0o755);
    expect(await checkLocalHistory(config)).toBe(false);
  });

  it('keeps no answer from a check whose reader was removed while it ran, and shares one check between callers', async () => {
    const home = temporary();
    const data = path.join(home, 'userdata');
    put(data, 'statev2.sqlite');
    const reader = executable(home, 'bin/t3-history');
    const config = { t3HistoryBin: reader, t3DataDir: data };
    let finish!: (worked: boolean) => void;
    const read = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const first = recordLocalHistoryCheck(config, read);
    const second = recordLocalHistoryCheck(config, read);
    expect(read).toHaveBeenCalledTimes(1);
    expect(localHistoryState(config)).toBe('unknown');
    // The reader goes away, then the check that began before answers that it read.
    rmSync(reader);
    finish(true);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(localHistoryState(config)).toBe('unreadable');
    // A reader installed again is unknown until its own check answers, not readable on the old answer.
    executable(home, 'bin/t3-history');
    expect(localHistoryState(config)).toBe('unknown');
  });
});

describe('Starting on an older Node.js', () => {
  it('names the version it needs and the one it found, and keeps package.json in step', () => {
    expect(nodeVersionProblem(`${MIN_NODE_MAJOR}.0.0`)).toBeNull();
    expect(nodeVersionProblem(`v${MIN_NODE_MAJOR + 1}.2.3`)).toBeNull();
    const problem = nodeVersionProblem('22.12.0');
    expect(problem).toContain(BRAND.name);
    expect(problem).toContain(`Node.js ${MIN_NODE_MAJOR} or newer`);
    expect(problem).toContain('22.12.0');
    expect(nodeVersionProblem('not a version')).not.toBeNull();
    const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {
      engines?: { node?: string };
    };
    expect(manifest.engines?.node).toBe(`>=${MIN_NODE_MAJOR}.0.0`);
  });
});
