import fs from 'node:fs';
import { createRequire } from 'node:module';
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

/** The longest argument Linux passes to a program. A longer query fails to start, so it is not run here. */
const MAX_ARGUMENT = 128 * 1024;

/**
 * Words of a script that needs a process of its own. It waits for a timer, a promise, an event or a
 * callback, or it asks for something the stand-in `process` below does not have.
 */
const NEEDS_A_PROCESS = [
  /\b(?:await|async|Promise|setTimeout|setInterval|setImmediate|queueMicrotask)\b|\.(?:then|on|once)\s*\(/,
  /\b(?:execFile|spawn|fork)\s*\(|\bfs\.(?!\w+Sync\b)\w+\s*\(/,
  /\bprocess\.(?!(?:argv|env|platform|stdout\.write|stderr\.write|exit|exitCode|removeAllListeners)\b)/,
  /\b(?:module|exports)\.|^\s*(?:import|export)\b/m,
];

/** A fixture's `process.exit()`, caught so the script ends without ending the test run. */
class Exit {}

/**
 * Runs a fixture reader script, a `#!/usr/bin/env node` CommonJS file, in this process with the
 * arguments a spawned run would get. It sees its own `__dirname`, `require` and `process.argv`. What
 * it writes to stdout and stderr, through `process` or `console`, and its `process.exitCode` or
 * `process.exit()` make the run's answer, as they would for a child process. One thing differs: a
 * script that catches its own `process.exit()` goes on, though nothing it writes then counts.
 */
export function runFixtureScript(bin: string, args: readonly string[]): ReaderRun {
  return runScript(bin, compile(fs.readFileSync(bin, 'utf8')), args);
}

type Script = (...given: unknown[]) => void;
const compile = (source: string) =>
  new Function('require', '__dirname', '__filename', 'process', 'console', source.replace(/^#!.*\n/, '')) as Script;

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
  const files = filesOfOneRun(bin);
  try {
    script(files.require, path.dirname(bin), bin, child, output);
  } catch (error) {
    if (!exited) {
      stderr += error instanceof Error ? error.stack ?? error.message : String(error);
      code = 1;
    }
  } finally {
    files.close();
  }
  return { code, stdout, stderr, failure: null };
}

/**
 * The `require` of one run. The end of a process forgets the files it required and closes the
 * databases it left open, so `close` does both. A reader gets nothing on stdin.
 */
function filesOfOneRun(bin: string) {
  const require = createRequire(bin);
  const loaded = new Set(Object.keys(require.cache));
  const open: DatabaseSync[] = [];
  class Database extends DatabaseSync {
    constructor(...given: ConstructorParameters<typeof DatabaseSync>) {
      super(...given);
      open.push(this);
    }
  }
  const readFileSync = (file: number | string, encoding?: BufferEncoding) =>
    file === 0 ? (encoding ? '' : Buffer.alloc(0)) : fs.readFileSync(file, encoding);
  const own: Record<string, unknown> = {
    fs: { ...fs, readFileSync },
    sqlite: { ...sqlite, DatabaseSync: Database },
  };
  return {
    require: (id: string) => own[id.replace(/^node:/, '')] ?? require(id),
    close() {
      for (const file of Object.keys(require.cache)) if (!loaded.has(file)) delete require.cache[file];
      for (const database of open) {
        try {
          database.close();
        } catch {
          // The script closed it.
        }
      }
    },
  };
}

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
    if (NEEDS_A_PROCESS.some((words) => words.test(source))) return null;
    return compile(source);
  } catch {
    return null;
  }
}

/** Servers that closed: they get no answer again, also in a later test. */
const stopped = new WeakSet<object>();
let inFlight = 0;
let lastAnswered = 0;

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
 * Every test file gets this before each test, from `test/in-process-history.ts`. Call it again after
 * a `vi.restoreAllMocks()` inside a test, which removes it. A test about the reader's process calls
 * `readFixturesAsProcesses()`.
 */
export function readFixturesInProcess() {
  // Installed twice without a restore, the second spy would capture the first as the real reader
  // and call itself.
  readFixturesAsProcesses();
  const stop = history.stopReaders;
  const real = history.runReader;
  vi.spyOn(history, 'stopReaders').mockImplementation((config) => {
    stopped.add(config);
    stop(config);
  });
  vi.spyOn(history, 'runReader').mockImplementation(async (config, args, ms) => {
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
    const tooLong = args.some((arg) => Buffer.byteLength(arg) >= MAX_ARGUMENT);
    const script = tooLong ? null : scriptAt(config.t3HistoryBin);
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
