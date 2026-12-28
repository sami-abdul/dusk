import type { HostCapabilityName } from '@dusk/shared/types';
import type { NoteTalk, VaultCommsResult } from '../collectors/comms.js';

/**
 * Optional integrations with tools that only some hosts have.
 *
 * Every adapter keeps the same promise, so the rest of the server never asks which host it runs on:
 *
 * - **Absent** (never installed or not configured): read methods return `null` or an empty result.
 *   Nothing is started, logged or reported to the operator.
 * - **Present but failing**: read methods throw. The caller reports the fault and keeps the alerts it
 *   already raised.
 *
 * An adapter looks only at its own configured paths. None of them searches the disk.
 *
 * `docs/settings.md` is for dictation and the vault, which anybody can have. Few people have the other
 * tools, so only the comment at each adapter says what it looks for.
 */
export interface HostAdapter {
  readonly capability: HostCapabilityName;
  /** A few file lookups, no process and no exception. Safe to call on every health request. */
  isAvailable(): boolean;
}

// ---- Quota readings and fleet health ----

/** One line of the usage readings. The collector still checks every field, because a tool writes it. */
export interface UsageReading {
  at?: string;
  accounts?: {
    name: string;
    provider: string;
    provider_id: string;
    state: string;
    error?: string | null;
    can_serve: boolean;
    five_hour: number | null;
    seven_day: number | null;
    five_hour_resets: string | null;
    seven_day_resets: string | null;
  }[];
}

export interface UsageRouting {
  order?: string[];
  last_resort?: string[];
}

export interface FleetHealthReading {
  at?: string;
  host?: string;
  checks?: { name: string; state: string; line: string; items?: string[] }[];
}

export interface QuotaAdapter extends HostAdapter {
  readonly capability: 'quota';
  /** The newest usage reading. `null` when there is none yet. */
  readUsage(): UsageReading | null;
  /** The order agents use accounts in. `null` when the host does not set one. */
  readRouting(): UsageRouting | null;
  /** The newest host check, with the time its file was written. `null` when there is none. */
  readFleetHealth(): { reading: FleetHealthReading; writtenAtMs: number } | null;
}

// ---- Watch bridge ----

/** The bridge's own status line, whether it says that the bridge runs, and when it said so. */
export interface WatchStatus {
  line: string;
  running: boolean;
  at: string;
}

export interface WatchAdapter extends HostAdapter {
  readonly capability: 'watch';
  /** A line of a bridge that runs counts for five minutes. `null` when the bridge is not installed. */
  readStatus(): Promise<WatchStatus | null>;
  /** Somebody waits for what is so now, so the next line is a new one. */
  forgetStatus(): void;
}

// ---- Local vault ----

export interface VaultAdapter extends HostAdapter {
  readonly capability: 'vault';
  /** The vault updater's record of its sources. `null` when there is no record. */
  readSourceSyncState(): unknown;
  /** When the newest chat log was written. `null` when the vault has none. */
  newestChatLogMs(): number | null;
  /** Conversations from the vault. Empty, with `scannedOk: false`, when there is no vault. */
  collectComms(): VaultCommsResult;
  /** The conversations in the notes, of any age, one for each file. */
  talks(signal: AbortSignal): Promise<NoteTalk[]>;
}

// ---- Lanes ----

/** Whether an agent can be told a lane. There is nothing to read: the lane goes along in an answer. */
export interface LanesAdapter extends HostAdapter {
  readonly capability: 'lanes';
}

// ---- Local dictation ----

export interface VoiceTranscript {
  text: string;
  durationSeconds: number;
  model: string;
}

export interface VoiceTranscriptionAdapter extends HostAdapter {
  readonly capability: 'voice';
  getStatus(): { available: boolean; model: string; warm: boolean };
  /** Rejects with `VoiceUnavailableError` when the host has no dictation worker. */
  transcribe(audio: Buffer, extension: string): Promise<VoiceTranscript>;
}
