import type { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import { PushService } from '../services/push.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import { defaultOnboardingPreferences, type AlertSettings, type MaintenanceModelConfig, type OnboardingPreferences } from './types.js';
import { alertAllows, type OnboardingStore } from './store.js';
import { quietHoursFromPkt, quietHoursToPkt, serverTimeZone } from './quiet-hours.js';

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
 * What may alert the person now, and when not: their saved choices, else setup's defaults with the
 * quiet hours the gate reads. The zone is always named, so Settings can say whose clock it shows.
 */
export function alertSettingsInForce(
  config: Pick<RuntimeConfig, 'quietHoursPkt'>,
  preferences: OnboardingPreferences | null
): AlertSettings {
  const quietHours = preferences?.quietHours ?? quietHoursFromPkt(config.quietHoursPkt);
  const { humanBlockingAsks, urgentFailures } = (preferences ?? defaultOnboardingPreferences()).alerts;
  return {
    quietHours: { ...quietHours, timezone: quietHours.timezone ?? serverTimeZone() },
    alerts: { humanBlockingAsks, urgentFailures },
  };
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

  override alertSettings(): AlertSettings {
    return alertSettingsInForce(this.runtimeConfig, this.onboarding.committedPreferences());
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
