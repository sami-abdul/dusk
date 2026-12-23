import type { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import { PushService, type AlertAccess } from '../services/push.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import {
  defaultOnboardingPreferences,
  type AlertSettings,
  type MaintenanceModelConfig,
  type OnboardingPreferences,
  type QuietHoursConfig,
} from './types.js';
import { alertAllows, type OnboardingStore } from './store.js';
import { serverTimeZone } from './quiet-hours.js';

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

/** The zone the quiet hours were saved in is also where the person's days start and end. */
export function applyPersonZone(preferences: OnboardingPreferences | null): void {
  setPersonTimeZone(preferences?.quietHours.timezone ?? null);
}

/** A time field knows no `24:00`, which ends the whole day of a settings file. */
const fieldTime = (clock: string) => (clock === '24:00' ? '23:59' : clock);

/**
 * What may alert the person now, and when not: their saved choices, else setup's defaults with the
 * quiet hours this copy started with. The zone is always named, so Settings can say whose clock it shows.
 */
export function alertSettingsInForce(
  config: Pick<RuntimeConfig, 'quietHours'>,
  preferences: OnboardingPreferences | null
): AlertSettings {
  const { enabled, start, end, timezone } = preferences?.quietHours ?? config.quietHours;
  const { humanBlockingAsks, urgentFailures } = (preferences ?? defaultOnboardingPreferences()).alerts;
  return {
    quietHours: { enabled, start: fieldTime(start), end: fieldTime(end), timezone: timezone ?? serverTimeZone() },
    alerts: { humanBlockingAsks, urgentFailures },
  };
}

/** Push delivery that honours what the person saved in setup or Settings: which cards alert, and when none do. */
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

  override alertSettings(): AlertSettings {
    return alertSettingsInForce(this.runtimeConfig, this.onboarding.committedPreferences());
  }

  protected override quietHours(): QuietHoursConfig {
    return this.onboarding.committedPreferences()?.quietHours ?? super.quietHours();
  }

  private allows(card: InboxCard): boolean {
    const committed = this.onboarding.committedPreferences();
    return !committed || alertAllows(committed.alerts, card.kind);
  }

  override wouldNotify(card: InboxCard, nowDate = new Date()): boolean {
    return this.allows(card) && super.wouldNotify(card, nowDate);
  }

  override async notifyForCard(card: InboxCard, nowDate = new Date()): Promise<boolean> {
    return this.allows(card) && super.notifyForCard(card, nowDate);
  }
}
