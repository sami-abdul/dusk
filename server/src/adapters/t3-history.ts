import os from 'node:os';
import path from 'node:path';
import { defaultT3Home } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { isFile } from './files.js';

/** The database file the reader reads inside T3's data folder. */
const READER_DATABASE = 'statev2.sqlite';

/**
 * The kit's `t3-history` reader, which only some hosts have. Without it the server reads T3 through
 * T3's own interface (Phase 2), so its absence is a normal setup, not a fault: callers report
 * nothing. Looks only at the configured path.
 */
export function t3HistoryAvailable(config: Pick<RuntimeConfig, 't3HistoryBin'>): boolean {
  return isFile(config.t3HistoryBin);
}

/** The database the reader reads in the T3 data folder this server uses, or null without a folder. */
function readerDatabase(config: Pick<RuntimeConfig, 't3DataDir'>): string | null {
  return config.t3DataDir ? path.resolve(config.t3DataDir, READER_DATABASE) : null;
}

/** How the last check of each reader and database went: a read that worked, or one that failed. */
const checks = new Map<string, boolean>();
/** The check of each reader and database that is running, which a second caller shares. */
const running = new Map<string, Promise<boolean>>();
const checkKey = (config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>) =>
  `${config.t3HistoryBin}\0${readerDatabase(config) ?? ''}`;

/** Whether the reader is installed and the database it reads is in the configured data folder. */
export function localHistoryPresent(config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>): boolean {
  const database = readerDatabase(config);
  return t3HistoryAvailable(config) && database !== null && isFile(database);
}

/**
 * Runs `read` as the check of this reader and database and records its answer, so only a reader
 * that read counts as working. A check asked for while one runs shares that one's answer. Without
 * the reader or its database there is nothing to check: an earlier answer is dropped, so a reader
 * installed later is unknown until its own first check.
 */
export function recordLocalHistoryCheck(
  config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>,
  read: () => Promise<boolean>
): Promise<boolean> {
  const key = checkKey(config);
  if (!localHistoryPresent(config)) {
    checks.delete(key);
    return Promise.resolve(false);
  }
  const current = running.get(key);
  if (current) return current;
  const check = read().catch(() => false).then((worked) => {
    // A reader or database removed while the check ran leaves no answer behind for a later one.
    if (localHistoryPresent(config)) checks.set(key, worked);
    else checks.delete(key);
    return worked;
  }).finally(() => running.delete(key));
  running.set(key, check);
  return check;
}

/**
 * What is known about reading this device's T3 history without T3's interface. `readable` once a
 * check read through the reader, `unreadable` when the reader or its database is missing or the
 * last check failed, and `unknown` while both are present and no check has finished yet, such as
 * in the first moments after a start.
 */
export type LocalHistoryState = 'readable' | 'unreadable' | 'unknown';
export function localHistoryState(config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>): LocalHistoryState {
  if (!localHistoryPresent(config)) return 'unreadable';
  const last = checks.get(checkKey(config));
  return last === undefined ? 'unknown' : last ? 'readable' : 'unreadable';
}

/**
 * Whether this device's T3 history can be read without T3's interface: the reader and its database
 * are present and the last check read through them. Compatibility mode needs this, and while it
 * holds, the local store owns this device's asks. A reader that fails gives neither.
 */
export function localHistoryReadable(config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>): boolean {
  return localHistoryState(config) === 'readable';
}

/**
 * The arguments that point the reader at the data folder this server uses. Left to itself the
 * reader reads `$T3CODE_HOME`, or `~/.t3`, then `userdata`, while this server may have found T3
 * elsewhere: `T3_DATA_DIR`, the settings file or a macOS folder. The two must agree, or the local
 * store would own asks from a database nobody reads. The flag goes only where the two differ, so
 * an older reader without it keeps working on the usual layout.
 */
export function t3HistoryDbArgs(
  config: Pick<RuntimeConfig, 't3DataDir'>,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): string[] {
  const database = readerDatabase(config);
  if (!database) return [];
  return database === path.resolve(defaultT3Home(env, homeDir), 'userdata', READER_DATABASE) ? [] : ['--db', database];
}
