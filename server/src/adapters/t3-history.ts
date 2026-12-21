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
const checkKey = (config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>) =>
  `${config.t3HistoryBin}\0${readerDatabase(config) ?? ''}`;

/** Whether the reader is installed and the database it reads is in the configured data folder. */
export function localHistoryPresent(config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>): boolean {
  const database = readerDatabase(config);
  return t3HistoryAvailable(config) && database !== null && isFile(database);
}

/** Records how a check of local history went, so only a reader that read counts as working. */
export function noteLocalHistoryCheck(config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>, worked: boolean): void {
  checks.set(checkKey(config), worked);
}

/**
 * Whether this device's T3 history can be read without T3's interface: the reader and its database
 * are present and the last check read through them. Compatibility mode needs this, and while it
 * holds, the local store owns this device's asks. A reader that fails gives neither.
 */
export function localHistoryReadable(config: Pick<RuntimeConfig, 't3HistoryBin' | 't3DataDir'>): boolean {
  return localHistoryPresent(config) && checks.get(checkKey(config)) === true;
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
