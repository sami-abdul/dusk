import type { Store } from '../db.js';
import { PushService } from '../services/push.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import type { MaintenanceModelConfig, OnboardingPreferences, QuietHoursConfig } from './types.js';
import { alertAllows, type OnboardingStore } from './store.js';

const PKT_OFFSET_MINUTES = 5 * 60;
const DAY_MINUTES = 24 * 60;

const mod = (value: number, base: number) => ((value % base) + base) % base;

/** Minutes the zone is ahead of UTC at `at`. */
export function timeZoneOffsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  const wholeSeconds = at.getTime() - at.getUTCMilliseconds();
  return Math.round((asUtc - wholeSeconds) / 60_000);
}

/** The zone this server runs in, or null when the runtime cannot name one. */
export function serverTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Minutes ahead of UTC in the first zone the runtime knows, else in the process's own zone. An
 * unknown zone name falls through instead of throwing, so a bad saved zone never stops startup.
 */
function firstZoneOffsetMinutes(zones: Array<string | null>, at: Date): number {
  for (const zone of zones) {
    if (!zone) continue;
    try {
      return timeZoneOffsetMinutes(zone, at);
    } catch {
      // Not a zone this runtime knows: try the next one.
    }
  }
  return -at.getTimezoneOffset();
}

/**
 * Converts quiet hours in the operator's zone to the whole PKT hours the push gate reads. Quiet
 * hours saved without a zone read in `fallbackZone`, the server's own zone unless a caller names
 * one. The window only grows when rounding: the start rounds down and the end rounds up. Disabled
 * quiet hours, or a start equal to the end, map to `{0, 0}`, which the gate reads as never quiet.
 * A window that rounding grows to the whole day maps to `{0, 24}`, which the gate reads as always
 * quiet, since equal hours would read as never quiet.
 */
export function quietHoursToPkt(
  quiet: QuietHoursConfig,
  at = new Date(),
  fallbackZone: string | null = serverTimeZone()
): { start: number; end: number } {
  if (!quiet.enabled || quiet.start === quiet.end) return { start: 0, end: 0 };
  const offset = firstZoneOffsetMinutes([quiet.timezone, fallbackZone], at);
  const toPktMinutes = (clock: string) => {
    const [hours, minutes] = clock.split(':').map(Number);
    return mod(hours * 60 + minutes - offset + PKT_OFFSET_MINUTES, DAY_MINUTES);
  };
  const start = Math.floor(toPktMinutes(quiet.start) / 60);
  const end = Math.ceil(toPktMinutes(quiet.end) / 60) % 24;
  if (start === end) return { start: 0, end: 24 };
  return { start, end };
}

/**
 * The automation settings patch for a maintenance model choice. Rules-only clears the provider
 * and model, which keeps every maintenance task deterministic and spends no tokens.
 */
export function maintenanceToAutomationPatch(
  choice: MaintenanceModelConfig | null
): { provider: string; model: string; effort: string | null } | null {
  if (!choice) return null;
  if (choice.rulesOnly) return { provider: '', model: '', effort: null };
  return { provider: choice.providerInstanceId, model: choice.model, effort: choice.effort };
}

/**
 * Applies committed quiet hours to the live runtime config. The push gate and the snapshot both
 * read this object, so the change takes effect without a restart.
 */
export function applyQuietHours(config: RuntimeConfig, preferences: OnboardingPreferences | null, at = new Date()): void {
  if (!preferences) return;
  config.quietHoursPkt = quietHoursToPkt(preferences.quietHours, at);
}

/**
 * Push delivery that honours what the operator committed in onboarding: the Tier-1 alert toggles,
 * and quiet hours recomputed for each alert so a daylight-saving change needs no restart.
 */
export class OnboardingAwarePushService extends PushService {
  constructor(
    store: Store,
    private readonly runtimeConfig: RuntimeConfig,
    dataDir: string | null,
    private readonly onboarding: Pick<OnboardingStore, 'committedPreferences'>
  ) {
    super(store, runtimeConfig, dataDir);
  }

  override async notifyForCard(card: InboxCard, nowDate = new Date()): Promise<boolean> {
    const committed = this.onboarding.committedPreferences();
    if (committed) {
      if (!alertAllows(committed.alerts, card.kind)) return false;
      applyQuietHours(this.runtimeConfig, committed, nowDate);
    }
    return super.notifyForCard(card, nowDate);
  }
}
