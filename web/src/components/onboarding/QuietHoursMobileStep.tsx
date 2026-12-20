import { useState } from 'react';
import { ArrowLeft, BellOff, Check, CircleAlert, Clock, Mic, Smartphone } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import { MobilePairQr } from './MobilePairQr';
import { clockValue } from './mobile-pair';
import type { OnboardingPreferences, OnboardingPreferencesPatch, QuietHoursConfig } from './onboarding-types';
import { StepLayout } from './StepLayout';

type PushDemo = 'idle' | 'approved' | 'speaking' | 'snoozed';

const PUSH_TITLES: Record<PushDemo, string> = {
  idle: 'Payments API: 2 defaults ready · 13:00',
  approved: 'Approved from the lock screen',
  speaking: 'Listening for your reply',
  snoozed: 'Snoozed until 14:00',
};

const WIDGETS = [
  { count: 2, label: 'Payments', color: '#FF8E9B' },
  { count: 1, label: 'Checkout', color: '#F0A84B' },
  { count: 0, label: 'Design', color: '#6DCB84' },
];

/**
 * Screen 5: what may wake the operator, when to stay quiet, and Dusk Mobile. Routine agent turns
 * are always muted here; only blockers and failures reach the phone. "Open Dusk" saves it all.
 */
export function QuietHoursMobileStep({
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
  const [qrCollapsed, setQrCollapsed] = useState(false);
  const [push, setPush] = useState<PushDemo>('idle');
  const quiet = prefs.quietHours;
  const alerts = prefs.alerts;
  const zone = quiet.timezone ?? timeZone;

  const setQuiet = (patch: Partial<QuietHoursConfig>) =>
    onPrefsChange({ quietHours: { ...patch, ...(timeZone ? { timezone: timeZone } : {}) } });
  const setTime = (field: 'start' | 'end', raw: string) => {
    const value = clockValue(raw);
    if (value && value !== quiet[field]) setQuiet(field === 'start' ? { start: value } : { end: value });
  };

  return (
    <StepLayout
      step={5}
      title="Leave your desk behind"
      copy="Only real blockers reach your phone. Routine agent turns stay silent."
      extra={
        <>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Alerts that reach your phone">
            <button
              type="button"
              className="onb-chip"
              data-onb-alert="humanBlockingAsks"
              aria-pressed={alerts.humanBlockingAsks}
              onClick={() => onPrefsChange({ alerts: { humanBlockingAsks: !alerts.humanBlockingAsks } })}
            >
              <span className="onb-dot" style={{ background: 'var(--u-urgent)' }} aria-hidden="true" />
              Blockers and sign-ins
            </button>
            <button
              type="button"
              className="onb-chip"
              data-onb-alert="urgentFailures"
              aria-pressed={alerts.urgentFailures}
              onClick={() => onPrefsChange({ alerts: { urgentFailures: !alerts.urgentFailures } })}
            >
              <span className="onb-dot" style={{ background: 'var(--u-high)' }} aria-hidden="true" />
              Failures and broken connectors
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
            <Clock className="size-3.5" aria-hidden="true" />
            <span>Quiet from</span>
            <input
              type="time"
              className="onb-time"
              data-onb-quiet-start
              aria-label="Quiet hours start"
              value={quiet.start}
              disabled={!quiet.enabled}
              onChange={(e) => setTime('start', e.target.value)}
            />
            <span>to</span>
            <input
              type="time"
              className="onb-time"
              data-onb-quiet-end
              aria-label="Quiet hours end"
              value={quiet.end}
              disabled={!quiet.enabled}
              onChange={(e) => setTime('end', e.target.value)}
            />
          </div>
          <span className="onb-note" data-onb-zone>
            {quiet.enabled
              ? `${zone ? zone.replace(/_/g, ' ') : 'Pakistan time'}. Urgent blockers still come through.`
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
        <section className="onb-phone" aria-label="Example alert on your phone">
          <div className="onb-notch" aria-hidden="true">
            <i />
          </div>
          <div className="onb-lock">
            <div className="onb-lock-top">
              <span className="inline-flex items-center gap-1.5">
                <DuskLogo size={12} />
                <strong>{BRAND.name}</strong> · Tier-1 alert
              </span>
              <span>now</span>
            </div>
            <div className="onb-lock-title" aria-live="polite" data-onb-push={push}>
              {push === 'approved' && <Check aria-hidden="true" />}
              {push === 'speaking' && (
                <span className="onb-wave" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
              )}
              {PUSH_TITLES[push]}
            </div>
            <div className="onb-lock-actions">
              <button type="button" className="onb-lock-btn" data-primary data-onb-push-approve onClick={() => setPush('approved')}>
                Approve
              </button>
              <button type="button" className="onb-lock-btn" data-onb-push-speak onClick={() => setPush(push === 'speaking' ? 'idle' : 'speaking')}>
                <Mic aria-hidden="true" /> Speak
              </button>
              <button type="button" className="onb-lock-btn" data-onb-push-snooze onClick={() => setPush('snoozed')}>
                Snooze
              </button>
            </div>
          </div>
          <div className="onb-widgets">
            {WIDGETS.map((w) => (
              <div key={w.label} className="onb-widget">
                <strong style={{ color: w.color }}>{w.count}</strong>
                <span>{w.label}</span>
              </div>
            ))}
          </div>
        </section>
        {qrCollapsed ? (
          <div className="onb-qr-dock" data-onb-qr-collapsed>
            <Smartphone className="size-4 shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
            <span className="onb-qr-sub flex-1">Pair later from the sidebar.</span>
            <button type="button" className="onb-link" data-onb-show-code onClick={() => setQrCollapsed(false)}>
              Show code
            </button>
          </div>
        ) : (
          <MobilePairQr onLater={() => setQrCollapsed(true)} />
        )}
      </div>
    </StepLayout>
  );
}
