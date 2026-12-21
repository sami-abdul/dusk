import fs from 'node:fs';
import type { RuntimeConfig } from '../types.js';

export function readEnvValue(filePath: string, keyNames: string[]): string | null {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m) continue;
      if (keyNames.includes(m[1])) {
        return m[2].trim().replace(/^["']|["']$/g, '');
      }
    }
  } catch {
    // ignore
  }
  return null;
}

type TrackerKeyConfig = Pick<RuntimeConfig, 'linearEnvFile' | 'linearEnvVar' | 'planeEnvFile' | 'trackerFileKeyIgnored'>;

/**
 * The key in a tracker's settings file, unless the person disconnected that tracker in Connectors.
 * Every reader and writer of Linear and Plane goes through this, so a Disconnect holds everywhere.
 */
export function readTrackerFileKey(
  config: TrackerKeyConfig,
  tracker: 'linear' | 'plane',
  read: typeof readEnvValue = readEnvValue
): string | null {
  if (config.trackerFileKeyIgnored?.(tracker)) return null;
  return tracker === 'linear'
    ? read(config.linearEnvFile, [config.linearEnvVar, 'LINEAR_API_KEY'])
    : read(config.planeEnvFile, ['PLANE_API_KEY']);
}

/** Whether the person disconnected this tracker, so a read with no key is a Disconnect, not a setup gap. */
export function trackerDisconnected(config: Pick<RuntimeConfig, 'trackerFileKeyIgnored'>, tracker: 'linear' | 'plane'): boolean {
  return Boolean(config.trackerFileKeyIgnored?.(tracker));
}
