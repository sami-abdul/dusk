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

type TrackerKeyConfig = Pick<RuntimeConfig, 'linearEnvFile' | 'linearEnvVar' | 'planeEnvFile' | 'trackerFileKeyIgnored' | 'trackerAccessGeneration' | 'trackerDisconnects'>;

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

/**
 * Whether the person disconnected this tracker, so a read with no key is a Disconnect, not a setup
 * gap. An account connected in place of the file that now waits for a new sign-in is neither.
 */
export function trackerDisconnected(
  config: Pick<RuntimeConfig, 'trackerFileKeyIgnored' | 'trackerAccountLinked'>,
  tracker: 'linear' | 'plane'
): boolean {
  return Boolean(config.trackerFileKeyIgnored?.(tracker)) && !config.trackerAccountLinked?.(tracker);
}

/** Thrown when a tracker's account was disconnected or replaced between two requests of one task. */
export class TrackerAccessChangedError extends Error {
  constructor(tracker: 'linear' | 'plane') {
    const name = tracker === 'linear' ? 'Linear' : 'Plane';
    super(`${name} was disconnected or connected to another account while this was running, so nothing more was sent.`);
    this.name = 'TrackerAccessChangedError';
  }
}

export interface TrackerAccessGuard {
  /** Throws TrackerAccessChangedError when the account is no longer the one this task started with. */
  check(): void;
  /** `fetch`, after `check()`. Every request of a task that sends more than one goes through this. */
  fetch: typeof fetch;
}

/**
 * Pins a task to the tracker account it started with. Before each request, a key from the settings
 * file must still be that file's key and not ignored; a linked key's connector must still be in the
 * same generation (no Disconnect, no new sign-in or key since), with no settings-file key taking over.
 */
export function trackerAccessGuard(
  config: TrackerKeyConfig,
  tracker: 'linear' | 'plane',
  keyInUse: { fromFile: boolean; key: string | null; generation?: number },
  read: typeof readEnvValue = readEnvValue,
  send: typeof fetch = (...args) => fetch(...args)
): TrackerAccessGuard {
  // A linked key brings the generation it was taken in, so a gap before this call cannot hide a
  // Disconnect. Without a generation source there is nothing to pin.
  const current = config.trackerAccessGeneration;
  const pinned = current ? (keyInUse.generation ?? current(tracker)) : null;
  // Captured once, like the generation source, so wiring it later cannot look like a Disconnect.
  const countDisconnects = config.trackerDisconnects;
  const disconnects = countDisconnects?.(tracker) ?? 0;
  const check = () => {
    // A settings-file key is the account while it is that file's key, not ignored, and not
    // disconnected since, even if the same file was connected again. A sign-in or key linked
    // meanwhile does not replace it, so the generation does not decide.
    if (keyInUse.fromFile) {
      if ((countDisconnects?.(tracker) ?? 0) !== disconnects) throw new TrackerAccessChangedError(tracker);
      if (readTrackerFileKey(config, tracker, read) !== keyInUse.key) throw new TrackerAccessChangedError(tracker);
      return;
    }
    // A linked key is the account while its generation holds and no settings-file key took over.
    if (current && current(tracker) !== pinned) throw new TrackerAccessChangedError(tracker);
    if (readTrackerFileKey(config, tracker, read)) throw new TrackerAccessChangedError(tracker);
  };
  return {
    check,
    fetch: ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      check();
      return send(input, init);
    }) as typeof fetch,
  };
}
