import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND } from '@dusk/shared/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localHistoryPresent, localHistoryReadable, t3HistoryDbArgs } from '../adapters/t3-history.js';
import { checkLocalHistory, runT3Sql } from '../collectors/t3.js';
import { isExecutableFile, loadConfig, readEnvironmentId, resolveT3Cli, resolveT3DataDir } from '../config.js';
import { detectLocalT3 } from '../onboarding/routes.js';
import { MIN_NODE_MAJOR, nodeVersionProblem } from '../start.js';
import { localCredential, t3BaseDir } from '../t3-host/adapter.js';
import { HostError } from '../t3-host/types.js';
import type { RuntimeConfig } from '../types.js';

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
    expect((command as HostError).message).toContain('T3_CLI_BIN');
    expect(() => readFileSync(calls)).toThrow();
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
      "#!/usr/bin/env node\nrequire('node:fs').writeFileSync(require('node:path').join(__dirname, 'args.json'), JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write('[]');\n",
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
