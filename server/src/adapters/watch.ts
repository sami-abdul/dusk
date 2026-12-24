import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RuntimeConfig } from '../types.js';
import { isFile } from './files.js';
import type { WatchAdapter, WatchStatus } from './types.js';

const execFileAsync = promisify(execFile);
const STATUS_TIMEOUT_MS = 5000;
/** Each line takes a program of its own, and the bridge makes its checks by its own clock. */
const STATUS_KEPT_MS = 5 * 60_000;

/**
 * Asks the `t3-watch` bridge for its status line, when the bridge is installed. The setting
 * `t3WatchEntry` names its script, by default `~/Projects/t3-watch/bin/t3-watch.js`.
 */
export function createWatchAdapter(config: Pick<RuntimeConfig, 't3WatchEntry'>): WatchAdapter {
  let last: { entry: string; asked: number; status: Promise<WatchStatus> } | null = null;
  const ask = async (entry: string): Promise<WatchStatus> => {
    const { stdout } = await execFileAsync(process.execPath, [entry, 'status'], { timeout: STATUS_TIMEOUT_MS });
    const line = stdout.trim();
    return { line, running: /^running/i.test(line), at: new Date().toISOString() };
  };
  return {
    capability: 'watch',
    isAvailable: () => isFile(config.t3WatchEntry),
    async readStatus() {
      const entry = config.t3WatchEntry;
      if (!isFile(entry)) return null;
      // By the time of day, which goes on while the computer sleeps, and may be set back.
      const age = Date.now() - (last?.asked ?? Infinity);
      if (last?.entry === entry && age >= 0 && age < STATUS_KEPT_MS) return last.status;
      const asked = last = { entry, asked: Date.now(), status: ask(entry) };
      // A bridge that does not run, or does not answer, is asked again by the next sync.
      const forget = () => { if (last === asked) last = null; };
      asked.status.then(({ running }) => { if (!running) forget(); }, forget);
      return asked.status;
    },
    forgetStatus() { last = null; },
  };
}
