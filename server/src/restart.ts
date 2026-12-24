import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BRAND } from '@dusk/shared/brand';
import type { RestartStatusResponse } from '@dusk/shared/restart';
import type { FastifyInstance } from 'fastify';
import { commandOf, folderOf, typed } from './build-info.js';
import { isExecutableFile } from './config.js';

/**
 * Starts the program again from its own page.
 *
 * The server closes in order and then replaces itself with a new copy of the command it was started
 * with. The process ID, the terminal and the environment stay, so this works the same from
 * a terminal, under launchd and under systemd, and a service manager never sees it end.
 */

/** How long an orderly close may take. Then the new copy starts anyway, or the program ends when that was asked for. */
export const CLOSE_LIMIT_MS = 10_000;

/** What stops the program: Ctrl+C, a service manager, and a terminal that closes. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** The name `scripts/keep-running.sh` gives the service when no `--name` is passed. */
const DEFAULT_SERVICE = 'command-inbox';
/** What that script writes into each service file of its own. */
const SCRIPT_MARK = 'Written by scripts/keep-running.sh';

/** The running process. Tests replace parts of it. */
export interface RestartProcess {
  platform: NodeJS.Platform;
  pid: number;
  ppid: number;
  /** The Node.js program, with every symbolic link resolved. */
  execPath: string;
  execArgv: readonly string[];
  /** The start file, then its arguments. */
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  /** What Linux says about the systemd unit this process belongs to. Empty elsewhere. */
  cgroup: string;
  /** A parent talks to this process over a channel, as `tsx watch` and a test runner do. */
  supervised: boolean;
  execve?: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => never;
}

export interface RestarterOptions {
  /** Closes the server in order. */
  close: () => Promise<void>;
  /** The folder the program runs from. */
  root: string;
  process?: Partial<RestartProcess>;
  closeLimitMs?: number;
}

export interface Restarter {
  status(): RestartStatusResponse;
  /** Closes the server and starts the program again. It returns only when a stop came in between. */
  restart(): Promise<void>;
}

function currentProcess(): RestartProcess {
  let cgroup = '';
  try {
    cgroup = fs.readFileSync('/proc/self/cgroup', 'utf8');
  } catch {
    // Not Linux.
  }
  return {
    platform: process.platform,
    pid: process.pid,
    ppid: process.ppid,
    execPath: process.execPath,
    execArgv: process.execArgv,
    argv: process.argv.slice(1),
    env: process.env,
    cgroup,
    supervised: typeof process.send === 'function',
    execve: process.execve?.bind(process),
  };
}

function realPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** Whether another Node.js is of the same major version as this one, or newer. */
function asNewAsThis(file: string): boolean {
  try {
    const said = execFileSync(file, ['--version'], { encoding: 'utf8', timeout: 3_000, stdio: ['ignore', 'pipe', 'ignore'] });
    return Number.parseInt(said.replace(/^v/, ''), 10) >= Number.parseInt(process.versions.node, 10);
  } catch {
    return false;
  }
}

/** Whether a build is going on there or was cut off. Its first step says so in the stamp, and its last one replaces that. */
function isHalfBuilt(startFile: string): boolean {
  try {
    // The start file that an update puts there runs a version of its own, whatever a build by hand left.
    if (fs.readFileSync(startFile, 'utf8').startsWith('// launcher:')) return false;
    return (JSON.parse(fs.readFileSync(path.join(path.dirname(startFile), 'build.json'), 'utf8')) as { unfinished?: boolean }).unfinished === true;
  } catch {
    // An old build has no stamp.
    return false;
  }
}

interface Service {
  name: string;
  /** What its manager restarts it with. That works only while the service is there. */
  restart: string;
  /** Where `scripts/keep-running.sh` writes one of this name, for this kind of service. */
  file: string | null;
}

/** The service that keeps this process running, or `null` when it ends with its terminal. */
function serviceOf(p: RestartProcess): Service | null {
  if (p.env.SYSTEMD_EXEC_PID === String(p.pid)) {
    const name = /([^/\n]+)\.service$/m.exec(p.cgroup)?.[1];
    if (name && !p.cgroup.includes('/user@')) return { name, restart: `sudo systemctl restart ${typed(name)}`, file: null };
    if (name) {
      const settings = p.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
      return { name, restart: `systemctl --user restart ${typed(name)}`, file: path.join(settings, 'systemd', 'user', `${name}.service`) };
    }
  }
  // launchd names the job. A program started from an app gets `0` or `application.<bundle ID>...`.
  const label = p.env.XPC_SERVICE_NAME;
  if (p.platform === 'darwin' && p.ppid === 1 && label && label !== '0' && !label.startsWith('application.')) {
    return {
      name: label, restart: `launchctl kickstart -k gui/$(id -u)/${typed(label)}`,
      file: path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`),
    };
  }
  return null;
}

/** Whether `scripts/keep-running.sh` wrote this service. It refuses one that somebody set up by hand. */
function isFromScript({ file }: Service): boolean {
  try {
    return file !== null && fs.readFileSync(file, 'utf8').includes(SCRIPT_MARK);
  } catch {
    return false;
  }
}

export function createRestarter(options: RestarterOptions): Restarter {
  const p: RestartProcess = { ...currentProcess(), ...options.process };
  const { root: code, closeLimitMs = CLOSE_LIMIT_MS } = options;
  const bootId = crypto.randomUUID();
  const service = serviceOf(p);
  const startedFrom = path.resolve(p.argv[0] ?? '');
  // The start file in the folder a person knows runs the version in place, which can be a newer one than this.
  const root = folderOf(code);
  const isVersion = root !== code;
  const startFile = isVersion ? path.join(root, path.relative(code, startedFrom)) : startedFrom;
  // Only a start file of this copy. A script that embeds the server must not be run again.
  const ours = realPath(startFile).startsWith(path.join(realPath(root), 'server') + path.sep);
  const isBuilt = () => fs.existsSync(startFile) && !isHalfBuilt(startFile);
  let running: Promise<void> | null = null;

  /** The Node.js that runs this copy, or one on PATH that can when an update removed it. */
  function program(): string | null {
    if (isExecutableFile(p.execPath)) return p.execPath;
    return (p.env.PATH ?? '').split(path.delimiter)
      .filter((dir) => path.isAbsolute(dir))
      .map((dir) => path.join(dir, path.basename(p.execPath)))
      .find((file) => isExecutableFile(file) && asNewAsThis(file)) ?? null;
  }

  function problem(node: string | null): string | null {
    if (!p.execve || p.supervised || !ours) return `${BRAND.name} cannot restart itself the way it was started.`;
    if (!fs.existsSync(startFile)) return `The files ${BRAND.name} starts from are gone.`;
    if (!isBuilt()) return `The newest build of ${BRAND.name} is not finished.`;
    if (!node) return `The Node.js that ${BRAND.name} runs on is gone.`;
    return null;
  }

  /** Starts it whether it runs, was stopped, was taken out of the login or was never put in. */
  function command(): string {
    if (isVersion && !isBuilt()) return commandOf(root, 'install.sh');
    const name = !service || service.name === DEFAULT_SERVICE ? '' : ` --name ${service.name}`;
    const start = !service ? commandOf(root, 'start.sh')
      : isFromScript(service) ? `${commandOf(root, 'keep-running.sh')} start${name}` : service.restart;
    return isBuilt() || !ours ? start : `cd ${typed(root)} && pnpm build && ${start}`;
  }

  async function run(): Promise<void> {
    const node = program();
    if (problem(node) || !node) return;
    let stopped = false;
    const stop = () => { stopped = true; };
    for (const signal of STOP_SIGNALS) process.once(signal, stop);
    console.log(`${BRAND.name} is restarting.`);
    const deadline = Date.now() + closeLimitMs;
    const limit = new AbortController();
    await Promise.race([
      options.close().catch(() => console.error(`${BRAND.name} did not close cleanly before its restart`)),
      delay(closeLimitMs, undefined, { signal: limit.signal }).catch(() => {}),
    ]);
    limit.abort();
    // The process ID stays, so the new copy would inherit a child that is still ending and never
    // clear it away.
    while (process.getActiveResourcesInfo().includes('ProcessWrap') && Date.now() < deadline) await delay(50);
    for (const signal of STOP_SIGNALS) process.off(signal, stop);
    // Someone stopped the program while it closed. The shutdown handler ends it.
    if (stopped) return;
    // A job's name is inherited by all it starts. Once launchd has adopted this process, the new copy
    // would take that job for itself, so it gets the name of a program started from a terminal.
    const env = p.platform === 'darwin' && !service ? { ...p.env, XPC_SERVICE_NAME: '0' } : p.env;
    p.execve!(node, [node, ...p.execArgv, startFile, ...p.argv.slice(1)], env);
  }

  return {
    status() {
      const node = program();
      const why = problem(node);
      return { bootId, canRestart: why === null, problem: why, runs: service ? 'service' : 'terminal', command: command() };
    },
    // Cleared when it returns, so a restart that could not go ahead can be asked for again.
    restart: () => (running ??= run().finally(() => { running = null; })),
  };
}

/** Behind the server's sign-in and origin checks, like the rest of `/api`. */
export function registerRestartRoutes(app: FastifyInstance, restarter: Restarter): void {
  app.get('/api/restart', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return restarter.status();
  });

  let closing = false;
  let dropIdle: NodeJS.Timeout | undefined;
  app.addHook('preClose', async () => {
    closing = true;
    // The server drops idle connections only once, as it starts to close. A browser keeps the one of a
    // request that was still running, and that would hold the close for over a minute.
    dropIdle = setInterval(() => app.server.closeIdleConnections(), 100).unref();
  });
  app.addHook('onClose', async () => { clearInterval(dropIdle); });

  app.post('/api/restart', async (_req, reply) => {
    const status = restarter.status();
    if (!status.canRestart) return reply.code(409).send({ error: status.problem, ...status });
    // `close` comes once the page has this answer, or has gone away. A stop that came first wins.
    reply.raw.once('close', () => { if (!closing) void restarter.restart(); });
    return reply.code(202).send(status);
  });
}
