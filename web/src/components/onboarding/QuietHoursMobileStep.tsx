import { ArrowLeft, BellOff, CircleAlert, Clock } from 'lucide-react';
import { BRAND, isPhone } from '@dusk/shared';
import { OnThisPhone } from '@/components/access/HomeScreenSteps';
import { PhoneCode } from '@/components/access/PhoneCode';
import { DuskLogo } from '@/components/DuskLogo';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { useAlertChoice } from '@/lib/alert-choice';
import { thisDevice } from '@/lib/this-device';
import type { DashboardSnapshot } from '@/lib/types';
import { BrowserAlertsRow } from './BrowserAlertsRow';
import { clockValue } from './clock-value';
import type { OnboardingPreferences, OnboardingPreferencesPatch, QuietHoursConfig } from './onboarding-types';
import { StepLayout } from './StepLayout';

/**
 * The last screen: alerts in this browser, what may wake the operator, when to stay quiet, and Dusk on a
 * phone. Routine agent turns are always muted here; only blockers and failures reach the phone. "Open
 * Dusk" saves the picks. Alerts themselves are on once the person chose them in a browser.
 */
export function QuietHoursMobileStep({
  live,
  pushStatus,
  alerts: renewed,
  prefs,
  timeZone,
  onPrefsChange,
  touch,
  finishing,
  finishError,
  finishLabel = `Open ${BRAND.name}`,
  onFinish,
  onBack,
}: {
  /** False in a replay, which changes nothing. */
  live: boolean;
  pushStatus: DashboardSnapshot['pushStatus'];
  alerts?: RenewedAlerts;
  prefs: OnboardingPreferences;
  /** The browser's zone, written with the times so the server reads them as the operator meant. */
  timeZone: string | null;
  onPrefsChange: (patch: OnboardingPreferencesPatch) => void;
  touch: boolean;
  finishing: boolean;
  finishError: string | null;
  finishLabel?: string;
  onFinish: () => void;
  onBack: () => void;
}) {
  const quiet = prefs.quietHours;
  const alerts = prefs.alerts;
  const zone = quiet.timezone ?? timeZone;
  const chosen = useAlertChoice() ?? 'off';
  // While the app is open, new cards show without a sign-up.
  const isOff = pushStatus.subscriptionCount === 0 && chosen === 'off';

  const setQuiet = (patch: Partial<QuietHoursConfig>) =>
    onPrefsChange({ quietHours: { ...patch, ...(timeZone ? { timezone: timeZone } : {}) } });
  const setTime = (field: 'start' | 'end', raw: string) => {
    const value = clockValue(raw);
    if (value && value !== quiet[field]) setQuiet(field === 'start' ? { start: value } : { end: value });
  };

  return (
    <StepLayout
      step={6}
      title="Leave your desk behind"
      copy="Only real blockers reach your phone. Routine agent turns stay silent."
      extra={
        <>
          <BrowserAlertsRow live={live} pushStatus={pushStatus} alerts={renewed} />
          {isOff && (
            <span className="onb-note" data-onb-alerts-wait>
              These choices count once alerts are on.
            </span>
          )}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Kinds of alert">
            <button
              type="button"
              className="onb-chip"
              data-onb-alert="humanBlockingAsks"
              aria-pressed={alerts.humanBlockingAsks}
              onClick={() => onPrefsChange({ alerts: { humanBlockingAsks: !alerts.humanBlockingAsks } })}
            >
              <span className="onb-dot" style={{ background: 'var(--u-urgent)' }} aria-hidden="true" />
              Questions, approvals and sign-ins
            </button>
            <button
              type="button"
              className="onb-chip"
              data-onb-alert="urgentFailures"
              aria-pressed={alerts.urgentFailures}
              onClick={() => onPrefsChange({ alerts: { urgentFailures: !alerts.urgentFailures } })}
            >
              <span className="onb-dot" style={{ background: 'var(--u-high)' }} aria-hidden="true" />
              Failed runs and broken connections
            </button>
            <span className="onb-chip" data-static data-onb-routine-muted>
              <BellOff aria-hidden="true" />
              Routine agent turns · Muted
            </span>
          </div>
          <div className="onb-quiet" data-onb-quiet>
            <button
              type="button"
              role="switch"
              className="onb-switch"
              data-onb-quiet-toggle
              aria-checked={quiet.enabled}
              aria-label="Quiet hours"
              onClick={() => setQuiet({ enabled: !quiet.enabled })}
            />
            {/* Each word stays beside its time when the line is too short for both. */}
            <span className="onb-quiet-part">
              <Clock className="size-3.5" aria-hidden="true" />
              Quiet from
              <input
                type="time"
                className="onb-time"
                data-onb-quiet-start
                aria-label="Quiet hours start"
                value={quiet.start}
                disabled={!quiet.enabled}
                onChange={(e) => setTime('start', e.target.value)}
              />
            </span>
            <span className="onb-quiet-part">
              to
              <input
                type="time"
                className="onb-time"
                data-onb-quiet-end
                aria-label="Quiet hours end"
                value={quiet.end}
                disabled={!quiet.enabled}
                onChange={(e) => setTime('end', e.target.value)}
              />
            </span>
          </div>
          <span className="onb-note" data-onb-zone>
            {quiet.enabled
              ? `${zone ? zone.replace(/_/g, ' ') : 'Server time'}. Urgent blockers still come through, without a sound.`
              : 'Alerts can arrive at any hour.'}
          </span>
        </>
      }
      foot={
        <>
          <button type="button" className="onb-link" onClick={onBack}>
            <ArrowLeft className="size-3" aria-hidden="true" /> Back
          </button>
          <span className="flex flex-col items-end gap-1">
            {finishError && (
              <span className="onb-status" data-tone="warn" role="alert" data-onb-finish-error>
                <CircleAlert aria-hidden="true" /> {finishError}
              </span>
            )}
            <button
              type="button"
              className="onb-btn"
              data-variant="ink"
              data-onb-finish
              aria-keyshortcuts="Enter"
              disabled={finishing}
              onClick={onFinish}
            >
              {finishing ? 'Saving' : finishLabel} {!touch && !finishing && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
            </button>
          </span>
        </>
      }
    >
      <div className="onb-phone-stack">
        <div className="onb-phone" role="img" aria-label="An alert on a phone: Pick the retry limit for payments">
          <div className="onb-notch">
            <i />
          </div>
          <div className="onb-lock">
            <div className="onb-lock-top">
              <span className="inline-flex items-center gap-1.5">
                <DuskLogo size={12} />
                <strong>{BRAND.name}</strong>
              </span>
              <span>now</span>
            </div>
            <div className="onb-lock-title">Pick the retry limit for payments</div>
            <div className="onb-lock-text">Keeps three retries at 13:00 unless you say otherwise.</div>
          </div>
        </div>
        <section className="onb-phone-panel" aria-labelledby="onb-phone-heading">
          <h2 id="onb-phone-heading">{BRAND.name} on your phone</h2>
          <div className="onb-phone-how">{isPhone(thisDevice().device) ? <OnThisPhone /> : <PhoneCode />}</div>
        </section>
      </div>
    </StepLayout>
  );
}
