/** Dusk itself on this Mac: a built copy, whether it answers, and which process is it. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from './terminal.mjs';

export const PORT = 8470;
export const BASE = `http://127.0.0.1:${PORT}`;

export async function answers(base = BASE) {
  try {
    return (await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
}

/** Waits until Dusk answers, or does not. Returns the seconds it took, or null when the time is up. */
export async function waitFor(wanted, { seconds = 30, base = BASE } = {}) {
  const started = Date.now();
  while (Date.now() - started < seconds * 1000) {
    if ((await answers(base)) === wanted) return (Date.now() - started) / 1000;
    await sleep(100);
  }
  return null;
}

/** The process that listens on Dusk's port, or null. */
export function listener(port = PORT) {
  const { stdout } = spawnSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
  const pid = Number(stdout.trim().split('\n')[0]);
  return pid > 0 ? pid : null;
}

/** pnpm for the check's own work. The windows a person opens get theirs from the README. */
export function pnpmFor(temp) {
  const home = path.join(temp, 'pnpm');
  if (!fs.existsSync(path.join(home, 'bin', 'pnpm'))) {
    execFileSync('npm', ['install', '-g', '--prefix', home, 'pnpm@10'], { stdio: 'pipe' });
  }
  return { ...process.env, PATH: `${path.join(home, 'bin')}:${process.env.PATH}` };
}

/** Unpacks the code as an archive into a new folder and builds it there. An existing build is kept. */
export function buildDusk({ repo, folder, temp }) {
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
