import fs from 'node:fs';
import path from 'node:path';
import { collectVaultComms } from '../collectors/comms.js';
import type { RuntimeConfig } from '../types.js';
import { isDirectory, readJsonFile } from './files.js';
import type { VaultAdapter } from './types.js';

/**
 * Reads the local vault named by `vaultDir`. An empty `vaultDir` means this host has none: see
 * `resolveVaultDir` in `config.ts`, which decides whether the default folder counts as one.
 */
export function createVaultAdapter(config: RuntimeConfig): VaultAdapter {
  const inVault = (...parts: string[]) => (config.vaultDir ? path.join(config.vaultDir, ...parts) : '');
  return {
    capability: 'vault',
    isAvailable: () => isDirectory(config.vaultDir),
    readSourceSyncState: () => readJsonFile(inVault('_index', 'source-sync-state.json')),
    newestChatLogMs() {
      const meetings = inVault('meetings');
      if (!meetings || !fs.existsSync(meetings)) return null;
      let newest: number | null = null;
      for (const name of fs.readdirSync(meetings)) {
        if (!name.endsWith('-whatsapp.md')) continue;
        try {
          const stat = fs.statSync(path.join(meetings, name));
          if (stat.isFile() && (newest === null || stat.mtimeMs > newest)) newest = stat.mtimeMs;
        } catch {
          // The file went away between the listing and the check.
        }
      }
      return newest;
    },
    collectComms: () =>
      config.vaultDir ? collectVaultComms(config) : { items: [], scannedOk: false, supersededFiles: [] },
  };
}
