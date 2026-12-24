import fs from 'node:fs';
import path from 'node:path';
import type { AboutResponse } from '@dusk/shared';

/** What `scripts/build-stamp.mjs` wrote about the build this server runs from. Empty when it runs from its source. */
function readStamp(): { id?: unknown; commit?: unknown; time?: unknown; changed?: unknown } {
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
export function readVersion({ commit, time, changed } = readStamp()): AboutResponse['version'] {
  if (typeof commit !== 'string' || typeof time !== 'number') return null;
  return { name: `${new Date(time * 1000).toISOString().slice(0, 10)} (${commit.slice(0, 7)})`, changed: changed === true };
}

/** The folder a person knows. An update puts each version in `.versions/<name>` below it, and runs it from there. */
export const folderOf = (code: string) =>
  path.basename(path.dirname(code)) === '.versions' ? path.resolve(code, '..', '..') : code;

/**
 * Whether the update command stops this server now, to start another version in its place. It writes both
 * files in `.versions`: see scripts/lib/versions.mjs. After a power cut only what it wanted to do is left.
 */
export function isBeingUpdated(root: string): boolean {
  const read = (name: string) => fs.readFileSync(path.join(root, '.versions', name), 'utf8');
  try {
    const { pending } = JSON.parse(read('state.json')) as { pending?: { onlyFiles?: boolean } | null };
    // Throws when the command that holds the lock is gone.
    process.kill(Number.parseInt(read('lock'), 10), 0);
    return Boolean(pending) && !pending?.onlyFiles;
  } catch {
    return false;
  }
}

/** A word for a command that is typed in a terminal. */
export const quote = (value: string) => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);
