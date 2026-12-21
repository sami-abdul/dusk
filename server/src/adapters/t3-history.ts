import { getT3DbChangeSignature } from '../collectors/t3.js';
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

/**
 * Whether this device's T3 history can be read without T3's interface: the reader is installed and
 * T3's database files are in the configured data folder. Compatibility mode needs both, and while
 * both hold, the local store owns this device's asks.
 */
export function localHistoryReadable(config: RuntimeConfig): boolean {
  return t3HistoryAvailable(config) && getT3DbChangeSignature(config) !== null;
}
