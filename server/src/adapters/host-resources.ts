import { statfs } from 'node:fs/promises';
import os from 'node:os';

export interface Processors {
  busy: number;
  total: number;
}

function worked(before: os.CpuInfo[], after: os.CpuInfo[], linuxIntervalMs?: number): Processors | undefined {
  if (before.length !== after.length) return;
  let busy = 0;
  let idle = 0;
  for (const [i, cpu] of after.entries()) {
    for (const key of ['user', 'nice', 'sys', 'irq', 'idle'] as const) {
      const elapsed = cpu.times[key] - before[i].times[key];
      if (elapsed < 0) return; // A counter reset. Start again with the new reading.
      if (key === 'idle') idle += elapsed;
      else busy += elapsed;
    }
  }
  const total = after.length;
  // Linux omits disk waits from both counters. On a Mac the counters exclude time asleep.
  const capacity = linuxIntervalMs === undefined ? busy + idle : total * linuxIntervalMs;
  if (capacity > 0) return { busy: Math.min(total, Math.round(total * busy / capacity)), total };
}

/** Count a whole interval, so a burst of work during a Health read cannot stand for the rest of it. */
export function processorReader(read = os.cpus, platform = process.platform) {
  let previous: os.CpuInfo[] | undefined;
  let at = -Infinity;
  let latest: Processors | undefined;

  function sample(): Processors | undefined {
    const now = performance.now();
    const interval = now - at;
    if (interval < 1000) return latest;
    at = now;
    try {
      const current = read();
      latest = previous && worked(previous, current, platform === 'linux' ? interval : undefined);
      if (!previous && current.length) {
        // Node can wake a fraction of a millisecond early.
        setTimeout(function finish() {
          if (previous !== current) return;
          const left = 1000 - (performance.now() - at);
          if (left > 0) setTimeout(finish, Math.ceil(left)).unref();
          else sample();
        }, 1000).unref();
      }
      previous = current.length ? current : undefined;
      return latest;
    } catch {
      previous = undefined;
      latest = undefined;
    }
  }
  return sample;
}

type Disk = { blocks: number; bavail: number; bsize: number; frsize?: number };

// A timeout cannot cancel statfs. Never fill the file system worker pool with reads of one stalled disk.
const pending = new Set<string>();

export async function diskFree(folder: string, read: (path: string) => Promise<Disk> = statfs): Promise<number | undefined> {
  if (pending.has(folder)) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    const reading = read(folder);
    pending.add(folder);
    const disk = await Promise.race([
      reading.finally(() => pending.delete(folder)),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 2000); }),
    ]);
    if (!disk || disk.blocks <= 0 || disk.bavail < 0) return;
    // Available blocks count fragments. Older Node versions only expose the preferred I/O size.
    const bytes = disk.frsize || disk.bsize;
    if (bytes > 0) return disk.bavail * bytes;
  } catch {
    // An unavailable disk says nothing about memory.
  } finally {
    clearTimeout(timer);
  }
}
