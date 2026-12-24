import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RuntimeConfig } from '../types.js';
import { isFile } from './files.js';
import type { WatchAdapter } from './types.js';

const execFileAsync = promisify(execFile);
const STATUS_TIMEOUT_MS = 5000;

/**
 * Asks the `t3-watch` bridge for its status line, when the bridge is installed. The setting
 * `t3WatchEntry` names its script, by default `~/Projects/t3-watch/bin/t3-watch.js`.
 */
export function createWatchAdapter(config: Pick<RuntimeConfig, 't3WatchEntry'>): WatchAdapter {
  return {
    capability: 'watch',
    isAvailable: () => isFile(config.t3WatchEntry),
    async readStatus() {
      if (!isFile(config.t3WatchEntry)) return null;
      const { stdout } = await execFileAsync(process.execPath, [config.t3WatchEntry, 'status'], {
        timeout: STATUS_TIMEOUT_MS,
      });
      return stdout.trim();
    },
  };
}
