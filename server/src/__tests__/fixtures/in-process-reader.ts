import fs from 'node:fs';
import path from 'node:path';
import * as sqlite from 'node:sqlite';
import { DatabaseSync } from 'node:sqlite';
import { format } from 'node:util';
import { vi } from 'vitest';
import * as history from '../../adapters/t3-history.js';
import type { ReaderRun } from '../../adapters/t3-history.js';

type Read = typeof history.runReader;

// Taken as this file loads, so a test that replaces the clock does not hold up a read.
const nextTurn = globalThis.setImmediate;
const now = performance.now.bind(performance);

/** What no program can be given: an argument of 128 KB on Linux, or one with a NUL byte. */
const cannotBePassed = (argument: string) => argument.includes('\0') || Buffer.byteLength(argument) >= 128 * 1024;

/** What a stand-in reader may use and still run in the test process, written as the tests write it. */
const RUNS_HERE = new RegExp([
  String.raw`\brequire\('node:(?:path|sqlite)'\)`,
  String.raw`\bfs = require\('node:fs'\)`,
  String.raw`\b(?:fs|require\('node:fs'\))\.(?!readSync\b)\w+Sync\b`,
  String.raw`\bprocess\.(?:argv|env|platform|stdout\.write|stderr\.write|exit|exitCode|removeAllListeners)\b`,
].join('|'), 'g');

/**
 * What must not be left in it then. The script asks for another module, for a callback of `fs` or for
 * more of `process`, it waits for a timer, a promise or an event, it blocks, or it reads its stdin in
 * another way than `readFileSync(0)`. Such a script needs a process of its own.
 */
const NEEDS_A_PROCESS = new RegExp([
  String.raw`\b(?:require|module|exports|import|export|fs|process)\b`,
  String.raw`\b(?:await|async|Promise|setTimeout|setInterval|setImmediate|queueMicrotask|Atomics)\b`,
  String.raw`\.(?:then|on|once)\s*\(|/dev/|/proc/`,
].join('|'));

/** A stand-in's `process.exit()`, caught so the script ends without ending the test run. */
class Exit {}

type Script = (...given: unknown[]) => void;

/**
 * The script to run here, or null when only a process will do: no such file, one that may not be
 * run, a program that is not a node script, or a script that needs a process of its own.
 */
function scriptAt(bin: string): Script | null {
  try {
    fs.accessSync(bin, fs.constants.X_OK);
    if (!fs.statSync(bin).isFile()) return null;
    const source = fs.readFileSync(bin, 'utf8');
    if (!/^#!.*\bnode\b/.test(source.split('\n', 1)[0])) return null;
    const body = source.replace(/^#!.*\n/, '');
    if (NEEDS_A_PROCESS.test(body.replace(RUNS_HERE, ''))) return null;
    return new Function('require', '__dirname', '__filename', 'process', 'console', body) as Script;
  } catch {
    return null;
  }
}

/**
 * Runs a stand-in reader in this process with the arguments a process would get. What it writes to
 * stdout and stderr, through `process` or `console`, and its `process.exitCode` or `process.exit()`
 * make the run's answer. Two things differ: a script that catches its own `process.exit()` goes on,
 * though nothing it writes then counts, and one that asks for the time gets the clock of the test.
 */
function runScript(bin: string, script: Script, args: readonly string[]): ReaderRun {
  let stdout = '';
  let stderr = '';
  let code = 0;
  let exited = false;
  const child = {
    argv: [process.execPath, bin, ...args],
    env: { ...process.env },
    platform: process.platform,
    stdout: { write: (chunk: string) => { if (!exited) stdout += chunk; return true; } },
    stderr: { write: (chunk: string) => { if (!exited) stderr += chunk; return true; } },
    // The first exit is the one that counts, also when the script catches what it throws.
    exit: (exitCode = code) => { if (!exited) code = exitCode; exited = true; throw new Exit(); },
    get exitCode() { return code; },
    set exitCode(value: number) { if (!exited) code = value; },
    removeAllListeners: () => child,
  };
  const toOut = (...parts: unknown[]) => child.stdout.write(format(...parts) + '\n');
  const toErr = (...parts: unknown[]) => child.stderr.write(format(...parts) + '\n');
  const output = { log: toOut, info: toOut, debug: toOut, error: toErr, warn: toErr };
  const databases: DatabaseSync[] = [];
  class Database extends DatabaseSync {
    constructor(...given: ConstructorParameters<typeof DatabaseSync>) {
      super(...given);
      databases.push(this);
    }
  }
  // A reader gets nothing on stdin.
  const readFileSync = (file: number | string, encoding?: BufferEncoding) =>
    file === 0 ? (encoding ? '' : Buffer.alloc(0)) : fs.readFileSync(file, encoding);
  const modules: Record<string, unknown> = {
    'node:fs': { ...fs, readFileSync },
    'node:path': path,
    'node:sqlite': { ...sqlite, DatabaseSync: Database },
  };
  try {
    script((name: string) => modules[name], path.dirname(bin), bin, child, output);
  } catch (error) {
    if (!exited) {
      stderr += error instanceof Error ? error.stack ?? error.message : String(error);
      code = 1;
    }
  } finally {
    // The end of a process closes what it left open.
    for (const database of databases) if (database.isOpen) database.close();
  }
  return { code, stdout, stderr, failure: null };
}

/** Servers that closed: they get no answer again, also in a later test. */
const stopped = new WeakSet<object>();
let inFlight = 0;
let lastAnswered = 0;
/** The spy put in below, to tell it from one a test file put there itself. */
let ours: unknown = null;

/** How many history reads have started and not yet answered, in this process or as a process. */
export function readsInFlight(): number {
  return inFlight;
}

/**
 * Milliseconds since the last history read answered. A sync yields to the event loop between its
 * reads, so a moment with no read in flight does not mean the sync is done.
 */
export function msSinceLastRead(): number {
  return lastAnswered === 0 ? Infinity : now() - lastAnswered;
}

/**
 * Answers every history read with the fixture reader run in this process, instead of starting a node
 * process per read, which cost 40 to 80 ms each and dozens per sync. A server that closed still gets
 * no answer, as `runReader` gives it. Each answer waits one turn of the event loop, so reads stay
 * asynchronous. Anything but a plain node script is started as a process, as it is outside tests.
 *
 * Every test file gets this before each test, from `test/in-process-history.ts`, unless it answers
 * the reads itself with a spy of its own. Call it again after a `vi.restoreAllMocks()` inside a test,
 * which removes it. A test about the reader's process calls `readFixturesAsProcesses()`.
 */
export function readFixturesInProcess() {
  if (vi.isMockFunction(history.runReader) && history.runReader !== ours) return;
  // Installed twice without a restore, the second spy would capture the first as the real reader
  // and call itself.
  readFixturesAsProcesses();
  const stop = history.stopReaders;
  const real = history.runReader;
  vi.spyOn(history, 'stopReaders').mockImplementation((config) => {
    stopped.add(config);
    stop(config);
  });
  ours = vi.spyOn(history, 'runReader').mockImplementation(async (config, args, ms) => {
    inFlight += 1;
    try {
      return await answer(config, args, ms);
    } finally {
      inFlight -= 1;
      lastAnswered = now();
    }
  });
  async function answer(...[config, args, ms]: Parameters<Read>): Promise<ReaderRun> {
    await new Promise<void>((resolve) => { nextTurn(resolve); });
    if (stopped.has(config)) return { code: null, stdout: '', stderr: '', failure: 'stopped' };
    const script = args.some(cannotBePassed) ? null : scriptAt(config.t3HistoryBin);
    if (!script) return real(config, args, ms);
    const began = now();
    const run = runScript(config.t3HistoryBin, script, args);
    if (now() - began > ms) return { ...run, code: null, failure: 'timeout' };
    if (Buffer.byteLength(run.stdout) + Buffer.byteLength(run.stderr) > history.MAX_OUTPUT) return { ...run, code: null, failure: 'output' };
    return run;
  }
}

/** Starts a process for every history read again, for a test about that process: its exit codes, its time limit or its end. */
export function readFixturesAsProcesses() {
  if (vi.isMockFunction(history.runReader)) vi.mocked(history.runReader).mockRestore();
  if (vi.isMockFunction(history.stopReaders)) vi.mocked(history.stopReaders).mockRestore();
}
