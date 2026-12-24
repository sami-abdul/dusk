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
export function readVersion({ commit, time, changes = '' } = readStamp()): AboutResponse['version'] {
  if (typeof commit !== 'string' || typeof time !== 'number') return null;
  return { name: `${new Date(time * 1000).toISOString().slice(0, 10)} (${commit.slice(0, 7)})`, changes };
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
