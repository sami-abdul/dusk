/** The product itself on this Mac: a built copy, whether it answers, and which process is it. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { insist } from './outside.mjs';
import { sleep } from './terminal.mjs';

export const PORT = 8470;
export const BASE = `http://127.0.0.1:${PORT}`;
/** The address as the start command prints it. */
export const ADDRESS = /http:\/\/127\.0\.0\.1:8470/;

/**
 * Asks Dusk on a connection of its own. Dusk closes one that was not used for 72 seconds, and a minute later macOS
 * drops it for good. A check that stood still in a long install would ask on that one next, and fail.
 */
export const askAnew = (url, { headers, ...more } = {}) => fetch(url, { ...more, headers: { ...headers, connection: 'close' } });

export async function answers(base = BASE) {
  try {
    return (await askAnew(`${base}/api/health`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
}

/** Waits until it answers, or does not. Returns the seconds it took, or null when the time is up. */
export async function waitFor(wanted, { seconds = 30, base = BASE } = {}) {
  const started = Date.now();
  while (Date.now() - started < seconds * 1000) {
    if ((await answers(base)) === wanted) return (Date.now() - started) / 1000;
    await sleep(100);
  }
  return null;
}

/** The process that listens on its port, or null. */
export function listener(port = PORT) {
  const { stdout } = spawnSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
  const pid = Number(stdout.trim().split('\n')[0]);
  return pid > 0 ? pid : null;
}

/** pnpm for the check's own work. The windows a person opens get theirs from what they type. */
export function pnpmFor(temp, env = process.env) {
  const home = path.join(temp, 'pnpm');
  if (!fs.existsSync(path.join(home, 'bin', 'pnpm'))) {
    insist(() => execFileSync('npm', ['install', '-g', '--prefix', home, 'pnpm@10'], { env, stdio: 'pipe' }));
  }
  return { ...env, PATH: `${path.join(home, 'bin')}:${env.PATH}` };
}

/** Unpacks the code as an archive into a new folder and builds it there. An existing build is kept. */
export function buildApp({ repo, folder, temp }) {
  if (fs.existsSync(path.join(folder, 'server', 'dist', 'start.js'))) return folder;
  fs.mkdirSync(folder, { recursive: true });
  const archive = path.join(temp, 'dusk.tar.gz');
  execFileSync('git', ['-C', repo, 'archive', '--format=tar.gz', '-o', archive, 'HEAD']);
  execFileSync('tar', ['-xzf', archive, '-C', folder]);
  const env = pnpmFor(temp);
  for (const args of [['install', '--frozen-lockfile'], ['build']]) {
    const { status, stdout, stderr } = spawnSync('pnpm', args, { cwd: folder, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (status !== 0) throw new Error(`pnpm ${args[0]} ended with ${status}\n${`${stdout}${stderr}`.trim().split('\n').slice(-30).join('\n')}`);
  }
  return folder;
}

/** The login service of `scripts/keep-running.sh`, and what a person types for it in the folder of a copy. */
export const SERVICE = 'command-inbox';
export const INSTALL = 'sh scripts/keep-running.sh install';
export const UNINSTALL = 'sh scripts/keep-running.sh uninstall';

/** What launchd says about a job, or null when it has none by that name. */
export function job(name = SERVICE) {
  const { status, stdout } = spawnSync('launchctl', ['print', `gui/${process.getuid()}/${name}`], { encoding: 'utf8' });
  if (status !== 0) return null;
  const read = (key) => new RegExp(`^\\s*${key} = (.*)$`, 'm').exec(stdout)?.[1] ?? null;
  return { state: read('state'), pid: Number(read('pid')) || null, program: read('program'), path: read('path'), runs: read('runs'), lastExit: read('last exit code') };
}

/** Asks its API, and says what it answered when that is not what was wanted. */
export async function api(route, { method = 'GET', body, seconds = 30, base = BASE } = {}) {
  const response = await askAnew(`${base}${route}`, {
    method,
    signal: AbortSignal.timeout(seconds * 1000),
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${APP} answered ${response.status} to ${method} ${route}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}
