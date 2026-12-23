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
import { alertAllows, alertSwitch, type OnboardingStore } from './store.js';
import { quietHoursChosen, serverTimeZone } from './quiet-hours.js';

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

/** The quiet hours that count: the person's own, else the ones this copy started with. */
const quietHoursInForce = (config: Pick<RuntimeConfig, 'quietHours'>, preferences: OnboardingPreferences | null) =>
  preferences && quietHoursChosen(preferences.quietHours) ? preferences.quietHours : config.quietHours;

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
  const { enabled, start, end, timezone } = quietHoursInForce(config, preferences);
  const { humanBlockingAsks, urgentFailures } = (preferences ?? defaultOnboardingPreferences()).alerts;
  return {
    quietHours: { enabled, start: fieldTime(start), end: fieldTime(end), timezone: timezone ?? serverTimeZone() },
    alerts: { humanBlockingAsks, urgentFailures },
  };
}

/** Since when each kind of alert that is off has been off. */
const OFF_SINCE_KEY = 'alerts_off_since';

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
    // Nobody knows since when a kind is off that was turned off before this was kept.
    if (store.getMeta(OFF_SINCE_KEY) === null) this.choicesChanged([], new Date(0));
  }

  /**
   * To call when the person's choices changed, with the cards in the inbox. What came while its kind
   * was off never alerts. What was due before that still does, such as once the quiet hours end.
   */
  choicesChanged(cards: readonly InboxCard[], now = new Date()): void {
    const { alerts } = this.alertSettings();
    const offSince = JSON.parse(this.store.getMeta(OFF_SINCE_KEY) ?? '{}') as Record<string, string | undefined>;
    this.skip(cards.filter(({ kind, askCreatedAt }) => {
      const since = offSince[alertSwitch(kind)];
      return since !== undefined && alertAllows(alerts, kind) && Date.parse(askCreatedAt) >= Date.parse(since);
    }));
    const off = Object.entries(alerts).filter(([, on]) => !on).map(([name]) => [name, offSince[name] ?? now.toISOString()]);
    this.store.setMeta(OFF_SINCE_KEY, JSON.stringify(Object.fromEntries(off)));
  }

  override alertSettings(): AlertSettings {
    return alertSettingsInForce(this.runtimeConfig, this.onboarding.committedPreferences());
  }

  protected override quietHours(): QuietHoursConfig {
    return quietHoursInForce(this.runtimeConfig, this.onboarding.committedPreferences());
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
