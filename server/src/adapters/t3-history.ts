import type { RuntimeConfig } from '../types.js';
import { isFile } from './files.js';

/**
 * The kit's `t3-history` reader, which only some hosts have. Without it the server reads T3 through
 * T3's own interface (Phase 2), so its absence is a normal setup, not a fault: callers report
 * nothing. Looks only at the configured path.
 */
export function t3HistoryAvailable(config: Pick<RuntimeConfig, 't3HistoryBin'>): boolean {
  return isFile(config.t3HistoryBin);
}
