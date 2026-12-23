import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { format } from 'node:util';
import { vi } from 'vitest';
import * as history from '../../adapters/t3-history.js';
import type { ReaderRun } from '../../adapters/t3-history.js';

/** A fixture's `process.exit()`, caught so the script ends without ending the test run. */
class Exit {
  constructor(readonly code: number) {}
}

/**
 * Runs a fixture reader script, a `#!/usr/bin/env node` CommonJS file, in this process with the
 * arguments a spawned run would get. It sees its own `__dirname`, `require` and `process.argv`, and
 * its writes to stdout and stderr, through `process` or `console`, `process.exitCode` and `process.exit()` make the run's answer, as
 * they would for a child process.
 */
export function runFixtureScript(bin: string, args: readonly string[]): ReaderRun {
  const source = fs.readFileSync(bin, 'utf8').replace(/^#!.*\n/, '');
  let stdout = '';
  let stderr = '';
  let code = 0;
  const child = {
    argv: [process.execPath, bin, ...args],
    env: process.env,
    platform: process.platform,
    stdout: { write: (chunk: string) => { stdout += chunk; return true; } },
    stderr: { write: (chunk: string) => { stderr += chunk; return true; } },
    exit: (exitCode = code) => { throw new Exit(exitCode); },
    get exitCode() { return code; },
    set exitCode(value: number) { code = value; },
  };
  const toOut = (...parts: unknown[]) => { stdout += format(...parts) + '\n'; };
  const toErr = (...parts: unknown[]) => { stderr += format(...parts) + '\n'; };
  const output = { log: toOut, info: toOut, debug: toOut, error: toErr, warn: toErr };
  try {
    new Function('require', '__dirname', '__filename', 'process', 'console', source)(
      createRequire(bin), path.dirname(bin), bin, child, output);
  } catch (error) {
    if (error instanceof Exit) code = error.code;
    else {
      stderr += error instanceof Error ? error.stack ?? error.message : String(error);
      code = 1;
    }
  }
  return { code, stdout, stderr, failure: null };
}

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
  return lastAnswered === 0 ? Infinity : performance.now() - lastAnswered;
}

/**
 * Answers every history read with the fixture reader run in this process, instead of starting a node
 * process per read, which cost 40 to 80 ms each and dozens per sync. A server that closed still gets
 * no answer, as `runReader` gives it. Each answer waits one turn of the event loop, so reads stay
 * asynchronous. Call it in `beforeEach`: `vi.restoreAllMocks()` removes it.
 */
export function readFixturesInProcess() {
  // Installed twice without a restore, the second spy would capture the first as the real reader
  // and call itself.
  if (vi.isMockFunction(history.runReader)) vi.mocked(history.runReader).mockRestore();
  if (vi.isMockFunction(history.stopReaders)) vi.mocked(history.stopReaders).mockRestore();
  const stopped = new WeakSet<object>();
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
      lastAnswered = performance.now();
    }
  });
  async function answer(...[config, args, ms]: Parameters<typeof history.runReader>): Promise<ReaderRun> {
    await new Promise((resolve) => setImmediate(resolve));
    if (stopped.has(config)) return { code: null, stdout: '', stderr: '', failure: 'stopped' };
    if (!fs.existsSync(config.t3HistoryBin)) return { code: null, stdout: '', stderr: '', failure: 'spawn' };
    // Only a node script runs here. Any other reader starts as a process, as it would outside tests.
    if (!/^#!.*\bnode\b/.test(fs.readFileSync(config.t3HistoryBin, 'utf8').split('\n', 1)[0])) return real(config, args, ms);
    return runFixtureScript(config.t3HistoryBin, args);
  }
}
