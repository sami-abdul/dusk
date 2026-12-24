import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RuntimeConfig } from '../types.js';
import { isFile } from './files.js';
import type { WatchAdapter } from './types.js';

const execFileAsync = promisify(execFile);
const STATUS_TIMEOUT_MS = 5000;
/** Each line takes a program of its own, and the bridge makes its checks by its own clock. */
const STATUS_KEPT_MS = 5 * 60_000;

/**
 * Asks the `t3-watch` bridge for its status line, when the bridge is installed. The setting
 * `t3WatchEntry` names its script, by default `~/Projects/t3-watch/bin/t3-watch.js`.
 */
export function createWatchAdapter(config: Pick<RuntimeConfig, 't3WatchEntry'>): WatchAdapter {
  let kept: { entry: string; since: number; line: string; at: string } | null = null;
  return {
    capability: 'watch',
    isAvailable: () => isFile(config.t3WatchEntry),
    async readStatus() {
      const entry = config.t3WatchEntry;
      if (!isFile(entry)) return null;
      if (kept?.entry !== entry || performance.now() - kept.since >= STATUS_KEPT_MS) {
        // A bridge that does not answer is asked again by the next sync.
        kept = null;
        const { stdout } = await execFileAsync(process.execPath, [entry, 'status'], { timeout: STATUS_TIMEOUT_MS });
        kept = { entry, since: performance.now(), line: stdout.trim(), at: new Date().toISOString() };
      }
      return { line: kept.line, at: kept.at };
    },
    forgetStatus() { kept = null; },
  };
}
