import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultT3Home, t3ProfileProblem } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { isFile } from './files.js';

/** The database file the reader reads inside T3's data folder. */
const READER_DATABASE = 'statev2.sqlite';
/** The most a reader may print before its run fails. */
export const MAX_OUTPUT = 32 * 1024 * 1024;

/**
 * The fixed bounds on the history reader, in milliseconds. A reader that runs past its bound is
 * killed with everything it started, and its run or check fails for that cycle. Tests shorten them.
 */
export const READER_BOUNDS = {
  /** One read of T3's history, such as a sync's query or setup's preview. */
  runMs: 15_000,
  /** The check that the reader reads T3's own tables. It stays below the 15 seconds a pairing may take. */
  checkMs: 5_000,
  /**
   * How long an ask this device's paired stream reports waits for the reader to file it. Past this
   * the stream's copy shows and alerts, whatever the reader does.
   */
  askWaitMs: 15_000,
  /**
   * How long the reader has to fail before the paired link keeps the cards the reader filed, so a
   * person can answer them. One check that fails is often only a busy moment.
   */
  handOverMs: 10_000,
};

/**
 * The kit's `t3-history` reader, which only some hosts have. Without it the server reads T3 through
 * T3's own interface (Phase 2), so its absence is a normal setup, not a fault: callers report
 * nothing. Looks only at the path in the setting `t3HistoryBin`, by default
 * `~/.config/wattson-t3/global/bin/t3-history`. It counts as absent while the T3 on this computer is
 * another profile than this inbox's, or one whose profile cannot be read: that history is not read.
 */
export function t3HistoryAvailable(config: ReaderConfig): boolean {
  return isFile(config.t3HistoryBin) && !t3ProfileProblem(config);
}

/** The reader's settings, and the profile this inbox is bound to, whose history alone it reads. */
type ReaderConfig = Pick<RuntimeConfig, 't3HistoryBin'> & Partial<Pick<RuntimeConfig, 't3DataDir' | 't3BoundEnvironmentId'>>;

/**
 * The database the reader reads in the T3 data folder this server uses, or null without a folder or
 * while that folder is another profile than this inbox's, or one whose profile cannot be read.
 */
function readerDatabase(config: Partial<Pick<RuntimeConfig, 't3DataDir' | 't3BoundEnvironmentId'>>): string | null {
  return config.t3DataDir && !t3ProfileProblem(config) ? path.resolve(config.t3DataDir, READER_DATABASE) : null;
}

/** A file as it is on disk now. A file replaced or rewritten is another file. */
function fileIdentity(file: string, content: boolean): string | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    return `${file}\0${stat.dev}:${stat.ino}` + (content ? `:${stat.size}:${stat.mtimeMs}` : '');
  } catch {
    return null;
  }
}

/**
 * The reader and database a check answers for, or null when either is missing. The reader counts
 * as it is on disk, so a reader replaced or changed while a check runs is a new reader with no
 * answer yet. The database counts by the file alone, since T3 writes to it all the time.
 */
function checkKey(config: ReaderConfig): string | null {
  const reader = config.t3HistoryBin ? fileIdentity(config.t3HistoryBin, true) : null;
  const database = readerDatabase(config);
  const db = database ? fileIdentity(database, false) : null;
  return reader && db ? `${reader}\0${db}` : null;
}

/**
 * The reader, database file and T3 profile a read of history answers for, or null when the reader
 * or its database is missing. A reader or database file replaced, or another bound profile, is
 * another key, so nothing read under the old one is reused.
 */
export function readerProfileKey(config: ReaderConfig): string | null {
  const key = checkKey(config);
  return key ? `${key}\0${config.t3BoundEnvironmentId ?? ''}` : null;
}

/** How the last check of each reader and database went: a read that worked, or one that failed. */
const checks = new Map<string, boolean>();
/** The check of each reader and database that is running, which a second caller shares. */
const running = new Map<string, Promise<boolean>>();

/** When each server last read T3's own tables, and through which reader and database. */
const lastRead = new WeakMap<object, { key: string; at: number }>();

/** Notes how a read of T3's own tables went. One that works says as much as the check below does. */
export function noteHistoryRead(config: ReaderConfig, worked: boolean): void {
  const key = worked ? checkKey(config) : null;
  if (key) lastRead.set(config, { key, at: performance.now() });
  else lastRead.delete(config);
}

/** Whether a check found that this reader works, and it read this database less than `ms` ago with no failure since. */
export function historyReadWithin(config: ReaderConfig, ms: number): boolean {
  const last = lastRead.get(config);
  return last !== undefined && performance.now() - last.at < ms && last.key === checkKey(config) && checks.get(last.key) === true;
}

/** Whether the reader is installed and the database it reads is in the configured data folder. */
export function localHistoryPresent(config: ReaderConfig): boolean {
  return checkKey(config) !== null;
}

/**
 * Runs `read` as the check of this reader and database and records its answer, so only a reader
 * that read counts as working. A check asked for while one runs on the same reader shares that one's
 * answer. Without the reader or its database there is nothing to check. The answer is kept for the
 * reader the check ran, so a reader replaced meanwhile is unknown until its own first check.
 */
export function recordLocalHistoryCheck(
  config: ReaderConfig,
  read: () => Promise<boolean>
): Promise<boolean> {
  const key = checkKey(config);
  if (!key) return Promise.resolve(false);
  const current = running.get(key);
  if (current) return current;
  const check = read().catch(() => false).then((worked) => {
    noteHistoryRead(config, worked);
    checks.delete(key);
    checks.set(key, worked);
    // Readers replaced long ago keep no answer.
    while (checks.size > 32) checks.delete(checks.keys().next().value!);
    return worked;
  }).finally(() => running.delete(key));
  running.set(key, check);
  return check;
}

/**
 * What is known about reading this device's T3 history without T3's interface. `readable` once a
 * check read through the reader, `unreadable` when the reader or its database is missing or the
 * last check failed, and `unknown` while both are present and no check of this reader has finished,
 * which lasts one check's bound at most.
 */
export type LocalHistoryState = 'readable' | 'unreadable' | 'unknown';
export function localHistoryState(config: ReaderConfig): LocalHistoryState {
  const key = checkKey(config);
  if (!key) return 'unreadable';
  const last = checks.get(key);
  return last === undefined ? 'unknown' : last ? 'readable' : 'unreadable';
}

/**
 * Whether this device's T3 history can be read without T3's interface: the reader and its database
 * are present and the last check of this reader read through them. Compatibility mode needs this. A
 * reader that fails gives neither.
 */
export function localHistoryReadable(config: ReaderConfig): boolean {
  return localHistoryState(config) === 'readable';
}

/** One run of the reader. `failure` names a run that gave no answer: past its bound, not started, stopped or too long. */
export interface ReaderRun {
  code: number | null;
  stdout: string;
  stderr: string;
  failure: 'timeout' | 'spawn' | 'stopped' | 'output' | null;
}

/** The runs each server started, so a server that closes stops its own and no other's. */
const live = new WeakMap<object, Set<() => void>>();
/** Servers that closed: they start no reader again. */
const stopped = new WeakSet<object>();

/**
 * Runs the reader once, never past `ms`. At the bound the reader and every process it started are
 * killed, whatever they do with SIGTERM, and the run fails at once: nothing waits for them to exit.
 */
export function runReader(config: Pick<RuntimeConfig, 't3HistoryBin'>, args: readonly string[], ms: number): Promise<ReaderRun> {
  return new Promise((resolve) => {
    if (stopped.has(config)) {
      resolve({ code: null, stdout: '', stderr: '', failure: 'stopped' });
      return;
    }
    let child: ChildProcess;
    try {
      // Its own process group, so the group can be killed with everything the reader started.
      child = spawn(config.t3HistoryBin, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      resolve({ code: null, stdout: '', stderr: '', failure: 'spawn' });
      return;
    }
    const runs = live.get(config) ?? new Set<() => void>();
    live.set(config, runs);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (code: number | null, failure: ReaderRun['failure']) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      runs.delete(stop);
      if (failure) {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // The group has gone.
        }
        child.kill('SIGKILL');
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), failure });
    };
    const stop = () => finish(null, 'stopped');
    runs.add(stop);
    const timer = setTimeout(() => finish(null, 'timeout'), ms);
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) finish(null, 'output');
      else into.push(chunk);
    };
    child.stdout?.on('data', take(out));
    child.stderr?.on('data', take(err));
    child.on('error', () => finish(null, 'spawn'));
    child.on('close', (code) => finish(code, null));
  });
}

/** Kills every reader a server started, fails their runs and starts no other. A server that closes calls it. */
export function stopReaders(config: object): void {
  stopped.add(config);
  for (const stop of [...(live.get(config) ?? [])]) stop();
}

/** Whether a server closed, so a run that failed says nothing about the reader. */
export function readersStopped(config: object): boolean {
  return stopped.has(config);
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
