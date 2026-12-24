import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

/** Only a Mac has these programs. The tests name files of their own. */
const MAC = process.platform === 'darwin' ? { vmStat: '/usr/bin/vm_stat', sysctl: '/usr/sbin/sysctl' } : null;

export interface HostMemory {
  /** The bytes that programs and the system hold. */
  used: number;
  /** Whether programs have to wait for memory. */
  short: boolean;
}

/**
 * The memory of this host.
 *
 * A Mac keeps the files it has read in memory until a program asks for the room, and Node.js counts all
 * of that as used, so every Mac looks almost full after a while. Used is what Activity Monitor calls Memory
 * Used. That never comes near the whole, since a Mac compresses and swaps before, so the Mac itself says
 * whether it is short of memory.
 */
export async function hostMemory(mac = MAC): Promise<HostMemory> {
  if (mac) {
    try {
      const run = promisify(execFile);
      const [stat, pressure] = await Promise.all([
        run(mac.vmStat, [], { timeout: 2000 }),
        run(mac.sysctl, ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 }),
      ]);
      const pages = (name: string) => Number(new RegExp(`^${name}: +(\\d+)\\.$`, 'm').exec(stat.stdout)![1]);
      const used = pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor');
      return {
        used: used * Number(/page size of (\d+) bytes/.exec(stat.stdout)![1]),
        // 1 is normal, 2 a warning and 4 critical, the red of Activity Monitor.
        short: Number(pressure.stdout) === 4,
      };
    } catch {
      // Without them, the number of Node.js is still the best there is.
    }
  }
  const used = os.totalmem() - os.freemem();
  return { used, short: used / os.totalmem() > 0.92 };
}
