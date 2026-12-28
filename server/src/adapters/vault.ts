import fs from 'node:fs';
import path from 'node:path';
import { collectVaultComms, isNoteFile, talkInNote, type NoteTalk } from '../collectors/comms.js';
import type { RuntimeConfig } from '../types.js';
import { isDirectory, readJsonFile } from './files.js';
import type { VaultAdapter } from './types.js';

/** A note as it was read, for as long as its file stays the same. */
interface KeptNote { mtimeMs: number; size: number; talk: NoteTalk | null }
const KEPT_MS = 60 * 60_000;
/** A look reads so many letters of one message, or of a call with its transcript. What is longer says that its end is missing. */
const MOST_OF_A_MESSAGE = 400_000;

/**
 * Reads the local vault named by `vaultDir`. An empty `vaultDir` means this host has none: see
 * `resolveVaultDir` in `config.ts`, which decides whether the default folder counts as one.
 */
export function createVaultAdapter(config: RuntimeConfig): VaultAdapter {
  const inVault = (...parts: string[]) => (config.vaultDir ? path.join(config.vaultDir, ...parts) : '');
  let notes = new Map<string, KeptNote>();
  let forget: NodeJS.Timeout | undefined;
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
    async talks(signal) {
      const folder = inVault('meetings');
      const found: NoteTalk[] = [];
      const now = new Map<string, KeptNote>();
      for (const file of isDirectory(folder) ? (await fs.promises.readdir(folder)).filter(isNoteFile) : []) {
        signal.throwIfAborted();
        try {
          const { mtimeMs, size } = await fs.promises.stat(path.join(folder, file));
          let known = notes.get(file);
          if (known?.mtimeMs !== mtimeMs || known.size !== size) known = { mtimeMs, size, talk: talkInNote(file, await fs.promises.readFile(path.join(folder, file), 'utf8'), config, MOST_OF_A_MESSAGE) };
          now.set(file, known);
          if (known.talk) found.push(known.talk);
        } catch {
          // A sync of the notes took the file away meanwhile.
        }
      }
      notes = now;
      clearTimeout(forget);
      forget = setTimeout(() => { notes = new Map(); }, KEPT_MS);
      forget.unref();
      return found;
    },
  };
}
