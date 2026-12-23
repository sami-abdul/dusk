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
import { alertAllows, alertSwitch, askedAt, type OnboardingStore } from './store.js';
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

/** When each kind of alert was turned off, on, off and so on. */
const SWITCHED_KEY = 'alerts_switched_at';

/** Push delivery that honours what the person saved in setup or Settings: which cards alert, and when none do. */
export class OnboardingAwarePushService extends PushService {
  /** By kind, the oldest time first. An odd number of times means that it is off. */
  private readonly switchedAt: Partial<Record<string, string[]>>;

  constructor(
    private readonly saved: Store,
    private readonly runtimeConfig: RuntimeConfig,
    dataDir: string | null,
    access: AlertAccess,
    private readonly onboarding: Pick<OnboardingStore, 'committedPreferences'>
  ) {
    super(saved, runtimeConfig, dataDir, access);
    const kept = saved.getMeta(SWITCHED_KEY);
    this.switchedAt = kept ? JSON.parse(kept) : {};
    // Nobody knows since when a kind is off that was turned off before this was kept.
    if (!kept) this.choicesChanged(new Date(0));
  }

  /** To call when the person's choices changed, to keep when each kind was turned off or on. */
  choicesChanged(now = new Date()): void {
    for (const [name, on] of Object.entries(this.alertSettings().alerts)) {
      const times = (this.switchedAt[name] ??= []);
      if (on === (times.length % 2 === 1)) times.push(now.toISOString());
    }
    this.saved.setMeta(SWITCHED_KEY, JSON.stringify(this.switchedAt));
  }

  /**
   * What was asked while its kind was off never alerts, also when it shows up after the kind is on
   * again. What was due before still does, such as once the quiet hours end.
   */
  private askedWhileOff(card: InboxCard): boolean {
    const asked = askedAt(card);
    const times = this.switchedAt[alertSwitch(card.kind)] ?? [];
    return asked !== null && times.filter((time) => Date.parse(time) <= asked).length % 2 === 1;
  }

  override alertSettings(): AlertSettings {
    return alertSettingsInForce(this.runtimeConfig, this.onboarding.committedPreferences());
  }

  protected override quietHours(): QuietHoursConfig {
    return quietHoursInForce(this.runtimeConfig, this.onboarding.committedPreferences());
  }

  private allows(card: InboxCard): boolean {
    const committed = this.onboarding.committedPreferences();
    return (!committed || alertAllows(committed.alerts, card.kind)) && !this.askedWhileOff(card);
  }

  override wouldNotify(card: InboxCard, nowDate = new Date()): boolean {
    return this.allows(card) && super.wouldNotify(card, nowDate);
  }

  override async notifyForCard(card: InboxCard, nowDate = new Date()): Promise<boolean> {
    return this.allows(card) && super.notifyForCard(card, nowDate);
  }
}
