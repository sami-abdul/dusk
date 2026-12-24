import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestartStatusResponse } from '@dusk/shared';
import { createRestarter, registerRestartRoutes, type RestartProcess } from '../restart.js';

const SERVER = path.resolve(import.meta.dirname, '../..');

let root: string;
let startFile: string;
const children: ChildProcess[] = [];

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-restart-')));
  startFile = path.join(root, 'server', 'dist', 'start.js');
  fs.mkdirSync(path.dirname(startFile), { recursive: true });
  fs.writeFileSync(startFile, '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL');
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A program started in a terminal, whose replacement is recorded instead of done. */
function fakeProcess(overrides: Partial<RestartProcess> = {}) {
  const execve = vi.fn();
  const process: RestartProcess = {
    platform: 'linux', pid: 4242, ppid: 4000, execPath: globalThis.process.execPath, execArgv: [],
    argv: [startFile], env: { PATH: '' }, cgroup: '', supervised: false, execve: execve as never, ...overrides,
  };
  return { process, execve };
}

const statusOf = (overrides: Partial<RestartProcess> = {}) =>
  createRestarter({ root, close: async () => {}, process: fakeProcess(overrides).process }).status();

/** What a person types, as the page shows it. */
const script = (name: string) => `sh ${root}/scripts/${name}`;
const SYSTEMD = { env: { PATH: '', SYSTEMD_EXEC_PID: '4242' }, cgroup: '0::/user.slice/user-501.slice/user@501.service/app.slice/command-inbox.service\n' } as const;
const launchd = (label: string) => ({ platform: 'darwin', ppid: 1, env: { PATH: '', XPC_SERVICE_NAME: label } }) as const;

/** Writes a service file in a home folder of its own, and gives that folder. */
function serviceFile(name: string, text: string): string {
  const home = path.join(root, 'home');
  const file = path.join(home, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  vi.stubEnv('HOME', home);
  return home;
}

describe('the command that starts it by hand', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['a terminal', {}, 'terminal', () => script('start.sh')],
    ['a systemd service of the whole machine', { ...SYSTEMD, cgroup: '0::/system.slice/dusk.service\n' }, 'service', () => 'sudo systemctl restart dusk'],
    ['a shell that systemd started', {
      env: { PATH: '', SYSTEMD_EXEC_PID: '17' }, cgroup: '0::/system.slice/other.service\n',
    }, 'terminal', () => script('start.sh')],
    ['Terminal on a Mac', { platform: 'darwin', env: { PATH: '', XPC_SERVICE_NAME: '0' } }, 'terminal', () => script('start.sh')],
    ['an app on a Mac that launchd adopted', launchd('application.com.apple.Terminal.1152921500311879701'), 'terminal', () => script('start.sh')],
  ] satisfies [string, Partial<RestartProcess>, string, () => string][])('fits %s', (_, overrides, runs, command) => {
    expect(statusOf(overrides)).toMatchObject({ canRestart: true, problem: null, runs, command: command() });
  });

  it.each([
    ['systemd', SYSTEMD, '.config/systemd/user/command-inbox.service', 'systemctl --user restart command-inbox', ''],
    ['systemd, with a name of its own', { ...SYSTEMD, cgroup: SYSTEMD.cgroup.replace('command-inbox', 'second-copy') },
      '.config/systemd/user/second-copy.service', 'systemctl --user restart second-copy', ' --name second-copy'],
    ['launchd', launchd('command-inbox'), 'Library/LaunchAgents/command-inbox.plist', 'launchctl kickstart -k gui/$(id -u)/command-inbox', ''],
    ['launchd, with a name of its own', launchd('second-copy'), 'Library/LaunchAgents/second-copy.plist',
      'launchctl kickstart -k gui/$(id -u)/second-copy', ' --name second-copy'],
  ] satisfies [string, Partial<RestartProcess>, string, string, string][])('works after a stop for a service of keep-running.sh under %s, and leaves one set up by hand to its manager', (_, overrides, file, managers, name) => {
    serviceFile(file, '# Written by scripts/keep-running.sh. Remove it with: scripts/keep-running.sh uninstall\n');
    expect(statusOf(overrides)).toMatchObject({ canRestart: true, runs: 'service', command: `${script('keep-running.sh')} start${name}` });
    serviceFile(file, 'Set up by hand\n');
    expect(statusOf(overrides)).toMatchObject({ canRestart: true, runs: 'service', command: managers });
  });

  it('finds the service where systemd was told to look', () => {
    const home = serviceFile('settings/systemd/user/command-inbox.service', '# Written by scripts/keep-running.sh.\n');
    const env = { ...SYSTEMD.env, XDG_CONFIG_HOME: path.join(home, 'settings') };
    expect(statusOf({ ...SYSTEMD, env }).command).toBe(`${script('keep-running.sh')} start`);
  });

  it('works from any folder, also for a folder with a space or a quote in its name', () => {
    for (const name of ["Dana's code", 'my inbox', 'inbox']) {
      const folder = path.join(root, name);
      const file = path.join(folder, 'server', 'dist', 'start.js');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '');
      fs.mkdirSync(path.join(folder, 'scripts'));
      fs.writeFileSync(path.join(folder, 'scripts', 'start.sh'), 'cd "$(dirname "$0")/.." && pwd');
      const { command } = createRestarter({ root: folder, close: async () => {}, process: fakeProcess({ argv: [file] }).process }).status();
      expect(execFileSync('bash', ['-c', command], { cwd: '/', encoding: 'utf8' })).toBe(`${folder}\n`);
    }
  });
});

describe('when it cannot restart itself', () => {
  const service = launchd('second-copy');
  afterEach(() => vi.unstubAllEnvs());

  it('says so when the way it was started cannot be repeated', () => {
    const problem = 'Dusk cannot restart itself the way it was started.';
    const command = script('start.sh');
    expect(statusOf({ supervised: true })).toMatchObject({ canRestart: false, problem, command });
    expect(statusOf({ execve: undefined })).toMatchObject({ canRestart: false, problem, command });
    expect(statusOf({ argv: [path.join(SERVER, 'src', 'index.ts')] })).toMatchObject({ canRestart: false, problem, command });
  });

  it('asks for a build when the start file is gone', () => {
    fs.rmSync(startFile);
    const problem = 'The files Dusk starts from are gone.';
    expect(statusOf()).toMatchObject({ canRestart: false, problem, command: `cd ${root} && pnpm build && ${script('start.sh')}` });
    expect(statusOf(service)).toMatchObject({
      canRestart: false, problem, command: `cd ${root} && pnpm build && launchctl kickstart -k gui/$(id -u)/second-copy`,
    });
  });

  it('closes nothing for half a build, and starts from one that never had a stamp', () => {
    const stamp = path.join(path.dirname(startFile), 'build.json');
    fs.writeFileSync(stamp, '{ "id": "one" }');
    const restarter = createRestarter({ root, close: async () => {}, process: fakeProcess().process });
    expect(restarter.status().canRestart).toBe(true);
    fs.writeFileSync(stamp, '{ "unfinished": true }');
    expect(restarter.status()).toMatchObject({
      canRestart: false, problem: 'The newest build of Dusk is not finished.', command: `cd ${root} && pnpm build && ${script('start.sh')}`,
    });
    fs.rmSync(stamp);
    expect(restarter.status().canRestart).toBe(true);
  });

  it('gives a command that looks for another Node.js when its own is gone', () => {
    const gone = { execPath: path.join(root, 'node-24.1', 'node') };
    const problem = 'The Node.js that Dusk runs on is gone.';
    expect(statusOf({ ...gone })).toMatchObject({ canRestart: false, problem, command: script('start.sh') });
    serviceFile('Library/LaunchAgents/second-copy.plist', '<!-- Written by scripts/keep-running.sh. -->');
    expect(statusOf({ ...service, ...gone })).toMatchObject({ canRestart: false, problem, command: `${script('keep-running.sh')} start --name second-copy` });
  });
});

it('never closes it for a Node.js that is older than the one it runs on', () => {
  fs.writeFileSync(path.join(root, 'node'), '#!/bin/sh\necho v18.20.8\n', { mode: 0o755 });
  expect(statusOf({ execPath: path.join(root, 'node-24.1', 'node'), env: { PATH: root } }))
    .toMatchObject({ canRestart: false, problem: 'The Node.js that Dusk runs on is gone.' });
});

describe('the restart', () => {
  it('closes the server, then runs the same command with the same settings', async () => {
    const steps: string[] = [];
    const { process, execve } = fakeProcess({ execArgv: ['--import', 'tsx'], argv: [startFile, '--quiet'] });
    execve.mockImplementation(() => { steps.push('start'); });
    const restarter = createRestarter({ root, process, close: async () => { steps.push('close'); } });
    await Promise.all([restarter.restart(), restarter.restart()]);
    expect(steps).toEqual(['close', 'start']);
    expect(execve).toHaveBeenCalledWith(process.execPath, [process.execPath, '--import', 'tsx', startFile, '--quiet'], process.env);
  });

  it('does not pass on the launchd job of the program it was started from', async () => {
    const mac = { platform: 'darwin', ppid: 4000, env: { PATH: '', XPC_SERVICE_NAME: 'com.example.agent' } } as const;
    const { process, execve } = fakeProcess(mac);
    await createRestarter({ root, process, close: async () => {} }).restart();
    const env = execve.mock.calls[0]![2] as NodeJS.ProcessEnv;
    expect(statusOf({ ...mac, ppid: 1, env })).toMatchObject({ runs: 'terminal', command: script('start.sh') });

    const job = fakeProcess({ ...mac, ppid: 1 });
    await createRestarter({ root, process: job.process, close: async () => {} }).restart();
    expect(job.execve.mock.calls[0]![2]).toEqual(mac.env);
  });

  it('starts again when the close fails or never ends', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const close of [() => Promise.reject(new Error('busy')), () => new Promise<void>(() => {})]) {
      const { process, execve } = fakeProcess();
      await createRestarter({ root, process, close, closeLimitMs: 20 }).restart();
      expect(execve).toHaveBeenCalledOnce();
    }
  });

  it('waits for a child process that is still ending', async () => {
    const child = spawn('sleep', ['0.3']);
    children.push(child);
    await createRestarter({ root, process: fakeProcess().process, close: async () => {} }).restart();
    expect(child.exitCode).toBe(0);
  });

  it('uses the Node.js on PATH when an update removed the one it runs on', async () => {
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.symlinkSync(globalThis.process.execPath, path.join(bin, 'node'));
    const { process, execve } = fakeProcess({ execPath: path.join(root, 'node-24.1', 'node'), env: { PATH: `relative:${bin}` } });
    const restarter = createRestarter({ root, process, close: async () => {} });
    expect(restarter.status().canRestart).toBe(true);
    await restarter.restart();
    expect(execve.mock.calls[0]![0]).toBe(path.join(bin, 'node'));
  });

  it('works from a start file behind a symbolic link, and keeps that path', async () => {
    const link = path.join(root, 'current');
    fs.symlinkSync(root, link);
    const { process, execve } = fakeProcess({ argv: [path.join(link, 'server', 'dist', 'start.js')] });
    await createRestarter({ root, process, close: async () => {} }).restart();
    expect(execve.mock.calls[0]![1]).toEqual([process.execPath, path.join(link, 'server', 'dist', 'start.js')]);
  });

  it('starts the version in place after an update, not its own', async () => {
    const own = path.join(root, '.versions', 'one');
    const { process, execve } = fakeProcess({ argv: [path.join(own, 'server', 'dist', 'start.js')] });
    const restarter = createRestarter({ root: own, process, close: async () => {} });
    expect(restarter.status()).toMatchObject({ canRestart: true, command: script('start.sh') });
    await restarter.restart();
    expect(execve.mock.calls[0]![1]).toEqual([process.execPath, startFile]);

    fs.rmSync(startFile);
    expect(restarter.status()).toMatchObject({ canRestart: false, command: script('install.sh') });
  });

  it('can be asked again after a restart that could not go ahead', async () => {
    const { process, execve } = fakeProcess();
    const restarter = createRestarter({ root, process, close: async () => {} });
    fs.rmSync(startFile);
    await restarter.restart();
    expect(execve).not.toHaveBeenCalled();
    fs.writeFileSync(startFile, '');
    await restarter.restart();
    expect(execve).toHaveBeenCalledOnce();
  });

  it.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)('stays stopped when %s came while it closed', async (signal) => {
    const { process, execve } = fakeProcess();
    await createRestarter({ root, process, close: async () => { globalThis.process.emit(signal); } }).restart();
    expect(execve).not.toHaveBeenCalled();
  });
});

describe('the routes', () => {
  async function serve(overrides: Partial<RestartProcess> = {}) {
    const { process, execve } = fakeProcess(overrides);
    const app = Fastify();
    const restarter = createRestarter({ root, process, close: () => app.close() });
    registerRestartRoutes(app, restarter);
    return { app, execve, url: await app.listen({ port: 0, host: '127.0.0.1' }) };
  }

  it('answers first and restarts after', async () => {
    const { url, execve } = await serve();
    const before = await (await fetch(`${url}/api/restart`)).json() as RestartStatusResponse;
    const answer = await fetch(`${url}/api/restart`, { method: 'POST' });
    expect(answer.status).toBe(202);
    expect(await answer.json()).toEqual(before);
    await vi.waitFor(() => expect(execve).toHaveBeenCalledOnce());
  });

  it('closes in order while a browser keeps the connection of a request that was still running', async () => {
    const { process, execve } = fakeProcess();
    const app = Fastify();
    const steps: string[] = [];
    execve.mockImplementation(() => { steps.push('start'); });
    app.addHook('onClose', async () => { steps.push('closed'); });
    app.get('/slow', async () => { await new Promise((resolve) => setTimeout(resolve, 300)); return {}; });
    registerRestartRoutes(app, createRestarter({ root, process, close: () => app.close(), closeLimitMs: 3_000 }));
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const slow = fetch(`${url}/slow`).then((res) => res.json());
    await new Promise((resolve) => setTimeout(resolve, 50));
    await (await fetch(`${url}/api/restart`, { method: 'POST' })).json();
    expect(await slow).toEqual({});
    await vi.waitFor(() => expect(steps).toEqual(['closed', 'start']), { timeout: 4_000 });
  });

  it('stays stopped when a stop came before its answer was out', async () => {
    const { process, execve } = fakeProcess();
    const app = Fastify();
    let closed: Promise<void> | undefined;
    app.addHook('onSend', async () => {
      closed = app.close();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    registerRestartRoutes(app, createRestarter({ root, process, close: () => app.close() }));
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    expect((await fetch(`${url}/api/restart`, { method: 'POST' })).status).toBe(202);
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(execve).not.toHaveBeenCalled();
  });

  it('closes nothing when it cannot start again', async () => {
    fs.rmSync(startFile);
    const { app, url, execve } = await serve();
    const answer = await fetch(`${url}/api/restart`, { method: 'POST' });
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({ error: 'The files Dusk starts from are gone.', command: `cd ${root} && pnpm build && ${script('start.sh')}` });
    expect((await fetch(`${url}/api/restart`)).status).toBe(200);
    expect(execve).not.toHaveBeenCalled();
    await app.close();
  });
});

/* A real process of its own. `mkfifo` stands for a file that macOS holds while its question is on the screen. */
describe.skipIf(process.platform === 'win32' || !process.execve)('a real process', () => {
  const module = (file: string) => JSON.stringify(pathToFileURL(path.join(SERVER, 'src', file)).href);

  function run(file: string, code: string, env: NodeJS.ProcessEnv = {}) {
    fs.writeFileSync(file, code);
    const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(SERVER, 'node_modules/tsx/dist/loader.mjs')).href, file], {
      cwd: SERVER, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env },
    });
    children.push(child);
    const lines: string[] = [];
    let stderr = '';
    child.stdout!.on('data', (chunk) => lines.push(...String(chunk).split('\n').filter(Boolean)));
    child.stderr!.on('data', (chunk) => { stderr += chunk; });
    const ended = new Promise<number | NodeJS.Signals | null>((resolve) => child.once('exit', (code, signal) => resolve(signal ?? code)));
    return { child, lines, ended, stderr: () => stderr };
  }

  const held = () => {
    const file = path.join(root, 'held');
    execFileSync('mkfifo', [file]);
    return file;
  };

  it('comes back as the same process while a file open is held, and a stop still ends it', async () => {
    const program = run(path.join(root, 'server', 'dist', 'start.mts'), `
      import fs from 'node:fs';
      import Fastify from ${JSON.stringify(createRequire(import.meta.url).resolve('fastify'))};
      import { createRestarter, registerRestartRoutes } from ${module('restart.ts')};
      const app = Fastify();
      registerRestartRoutes(app, createRestarter({ close: () => app.close(), root: ${JSON.stringify(root)} }));
      app.get('/hold', async () => { void fs.promises.open(process.env.HELD); return {}; });
      console.log(await app.listen({ port: 0, host: '127.0.0.1' }), process.pid);
    `, { HELD: held() });
    const start = async (count: number) => {
      const started = () => program.lines.filter((line) => line.startsWith('http://'));
      await vi.waitFor(() => expect(started(), program.stderr()).toHaveLength(count), { timeout: 10_000 });
      const [url, pid] = started()[count - 1]!.split(' ');
      return { url: url!, pid, status: await (await fetch(`${url}/api/restart`)).json() as RestartStatusResponse };
    };
    const first = await start(1);
    await fetch(`${first.url}/hold`);
    expect((await fetch(`${first.url}/api/restart`, { method: 'POST' })).status).toBe(202);
    const second = await start(2);
    expect(second.pid).toBe(first.pid);
    expect(second.status.bootId).not.toBe(first.status.bootId);
    program.child.kill('SIGTERM');
    expect(await program.ended).toBe('SIGTERM');
  }, 25_000);

  it('ends after a stop while a file open is held', async () => {
    const program = run(path.join(root, 'stop.mts'), `
      import fs from 'node:fs';
      import { installShutdownHandlers } from ${module('index.ts')};
      void fs.promises.open(process.env.HELD);
      installShutdownHandlers({ close: async () => console.log('closed') });
      console.log('ready');
    `, { HELD: held() });
    await vi.waitFor(() => expect(program.lines, program.stderr()).toContain('ready'), { timeout: 10_000 });
    program.child.kill('SIGINT');
    const outcome = await Promise.race([program.ended, new Promise((resolve) => setTimeout(resolve, 8_000, 'still running'))]);
    expect(program.lines).toContain('closed');
    expect(outcome).toBe('SIGKILL');
  }, 25_000);

  it('ends after a stop that never finishes closing, and says so', async () => {
    const program = run(path.join(root, 'stuck.mts'), `
      import { installShutdownHandlers } from ${module('index.ts')};
      setInterval(() => {}, 1_000);
      installShutdownHandlers({ close: () => new Promise(() => {}) }, 200);
      console.log('ready');
    `);
    await vi.waitFor(() => expect(program.lines, program.stderr()).toContain('ready'), { timeout: 10_000 });
    program.child.kill('SIGINT');
    expect(await program.ended).toBe('SIGKILL');
    expect(program.stderr()).toContain(' took too long to close, so it was ended.');
  }, 25_000);
});
