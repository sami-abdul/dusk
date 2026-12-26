import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AboutResponse } from '@dusk/shared';

/** What `scripts/build-stamp.mjs` wrote about the build this server runs from. Empty when it runs from its source. */
function readStamp(): { id?: unknown; commit?: unknown; time?: unknown; changes?: string } {
  try {
    return JSON.parse(fs.readFileSync(new URL('./build.json', import.meta.url), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

/** The id of this build, new for every one, so an answer can be told from one of another build. */
export function readBuildId(): string | null {
  const { id } = readStamp();
  return typeof id === 'string' ? id : null;
}

/** The version this build was made from, in the words of the update command. */
export function readVersion({ commit, time, changes = '' } = readStamp(), code?: string): AboutResponse['version'] {
  if (typeof commit !== 'string' || typeof time !== 'number') return null;
  const version = { name: `${new Date(time * 1000).toISOString().slice(0, 10)} (${commit.slice(0, 7)})`, changes, versionAt: time * 1000 };
  // pointTo replaces the link when a version takes over. A restart leaves it alone.
  if (code && path.basename(path.dirname(code)) === '.versions') {
    const current = path.join(path.dirname(code), 'current');
    try {
      if (fs.readlinkSync(current) === path.basename(code)) return { ...version, installedAt: fs.lstatSync(current).mtimeMs };
    } catch {
      // A build without a current link still has the time of the version.
    }
  }
  return version;
}

/** The folder a person knows. An update puts each version in `.versions/<name>` below it, and runs it from there. */
export const folderOf = (code: string) =>
  path.basename(path.dirname(code)) === '.versions' ? path.resolve(code, '..', '..') : code;

/** A path as a person can type it in a terminal, with ~ for the home folder. The same as `typed` in scripts/lib/product.mjs. */
export function typed(file: string): string {
  const home = `${os.homedir()}/`;
  const inHome = file.startsWith(home) ? file.slice(home.length) : '';
  if (!/^[\w./:=-]+$/.test(inHome || file)) {
    // In double quotes a terminal still takes ! for an earlier command.
    return file.includes('!') ? `'${file.replaceAll("'", "'\\''")}'` : `"${file.replace(/[\\"$`]/g, '\\$&')}"`;
  }
  return inHome ? `~/${inHome}` : file;
}

/** One of the commands of the copy in `root`, as a person can type it in any folder and in a new terminal. */
export const commandOf = (root: string, name: string) => `sh ${typed(path.join(root, 'scripts', name))}`;

/**
 * Whether the update command stops this server now, to start another version in its place. It writes both
 * files in `.versions`: see scripts/lib/versions.mjs. After a power cut both can be left, and the number
 * in the lock can belong to any other program.
 */
export function isBeingUpdated(root: string): boolean {
  const read = (...at: string[]) => fs.readFileSync(path.join(...at), 'utf8');
  try {
    const { pending } = JSON.parse(read(root, '.versions', 'state.json')) as { pending?: { onlyFiles?: boolean } | null };
    if (!pending || pending.onlyFiles) return false;
    const owner = String(Number.parseInt(read(root, '.versions', 'lock'), 10));
    const command = fs.existsSync('/proc/self/cmdline') ? read('/proc', owner, 'cmdline')
      : execFileSync('ps', ['-o', 'command=', '-p', owner], { encoding: 'utf8', timeout: 2_000 });
    return command.includes('/update.mjs');
  } catch {
    return false;
  }
}
