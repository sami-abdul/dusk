import type { RuntimeConfig } from '../types.js';
import { isDirectory } from './files.js';
import type { LanesAdapter } from './types.js';

/**
 * Lanes are a word of the `wattson-t3` kit: its hooks read "max lane" from a message. No other agent knows
 * it, so this looks for the kit's folder, which the setting `wattsonDir` names, by default
 * `~/.config/wattson-t3`.
 */
export function createLanesAdapter(config: Pick<RuntimeConfig, 'wattsonDir'>): LanesAdapter {
  return { capability: 'lanes', isAvailable: () => isDirectory(config.wattsonDir) };
}
