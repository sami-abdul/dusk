import type { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import { PushService, type AlertAccess } from '../services/push.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import type { MaintenanceModelConfig, OnboardingPreferences } from './types.js';
import { alertAllows, type OnboardingStore } from './store.js';
import { quietHoursToPkt } from './quiet-hours.js';

export { quietHoursToPkt, serverTimeZone, timeZoneOffsetMinutes } from './quiet-hours.js';

/**
 * The automation settings patch for a maintenance choice. No choice leaves the settings alone, and
 * the planner picks a subscription on the next run.
 */
export function maintenanceToAutomationPatch(
  choice: MaintenanceModelConfig | null
): { provider: string; model: string; effort: string | null } | null {
  if (!choice) return null;
  return { provider: choice.providerInstanceId, model: choice.model, effort: choice.effort };
}

/**
 * Applies committed quiet hours to the live runtime config. The push gate and the snapshot both
 * read this object, so the change takes effect without a restart. The zone they were saved in is
 * also where the person's days start and end.
 */
export function applyQuietHours(config: RuntimeConfig, preferences: OnboardingPreferences | null, at = new Date()): void {
  setPersonTimeZone(preferences?.quietHours.timezone ?? null);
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
    access: AlertAccess,
    private readonly onboarding: Pick<OnboardingStore, 'committedPreferences'>
  ) {
    super(store, runtimeConfig, dataDir, access);
  }

  override wouldNotify(card: InboxCard, nowDate = new Date()): boolean {
    const committed = this.onboarding.committedPreferences();
    if (committed) {
      if (!alertAllows(committed.alerts, card.kind)) return false;
      applyQuietHours(this.runtimeConfig, committed, nowDate);
    }
    return super.wouldNotify(card, nowDate);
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
