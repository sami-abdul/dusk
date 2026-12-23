import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

/** Only a Mac has this number. The tests name a file of their own. */
const SYSCTL = process.platform === 'darwin' ? '/usr/sbin/sysctl' : null;

/**
 * The bytes of memory that programs on this host can still get.
 *
 * A Mac keeps the files it has read in memory until a program asks for the room, and Node.js counts all
 * of that as used, so every Mac looks almost full after a while. macOS has its own number for it, the
 * percentage that `memory_pressure` prints.
 */
export async function availableMemory(sysctl: string | null = SYSCTL): Promise<number> {
  if (sysctl) {
    try {
      const { stdout } = await promisify(execFile)(sysctl, ['-n', 'kern.memorystatus_level'], { timeout: 2000 });
      if (/^\d{1,3}\n?$/.test(stdout)) return os.totalmem() * Math.min(1, Number(stdout) / 100);
    } catch {
      // Without it, the number of Node.js is still the best there is.
    }
  }
  return os.freemem();
}
