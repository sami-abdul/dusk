import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeConfig } from '../types.js';
import { isFile, readJsonFile } from './files.js';
import type { FleetHealthReading, QuotaAdapter, UsageReading, UsageRouting } from './types.js';

/** The last non-empty line, read from the end so that a long log stays cheap. */
function readLastLine(filePath: string, maxBytes = 65536): string | null {
  let fd: number | null = null;
  try {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    if (!stat.isFile() || stat.size === 0) return null;
    const readSize = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
    const lines = buf
      .toString('utf8')
      .trim()
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    return lines.length > 0 ? lines[lines.length - 1] : null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Reads what the `wattson-t3` kit writes in its folder: how much of each plan is used in
 * `usage/readings.jsonl`, the order agents use the plans in from `usage/routing.json`, and its checks of
 * this computer in `health/latest.json`. The setting `wattsonDir` names the folder, by default
 * `~/.config/wattson-t3`.
 */
export function createQuotaAdapter(config: Pick<RuntimeConfig, 'wattsonDir'>): QuotaAdapter {
  // An empty setting means the host has no kit. Joining it would point at the working directory.
  const inKit = (...parts: string[]) => (config.wattsonDir ? path.join(config.wattsonDir, ...parts) : '');
  return {
    capability: 'quota',
    isAvailable: () => isFile(inKit('usage', 'readings.jsonl')),
    readUsage() {
      const readings = inKit('usage', 'readings.jsonl');
      const line = readings ? readLastLine(readings) : null;
      return line === null ? null : (JSON.parse(line) as UsageReading);
    },
    readRouting: () => readJsonFile(inKit('usage', 'routing.json')) as UsageRouting | null,
    readFleetHealth() {
      const latest = inKit('health', 'latest.json');
      if (!latest || !fs.existsSync(latest)) return null;
      const { mtimeMs } = fs.statSync(latest);
      return { reading: JSON.parse(fs.readFileSync(latest, 'utf8')) as FleetHealthReading, writtenAtMs: mtimeMs };
    },
  };
}
