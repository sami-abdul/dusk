import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, RefreshCw, Send } from 'lucide-react';
import { BRAND, mergeAlertSettings, type AlertSettings, type AlertSettingsPatch } from '@dusk/shared';
import { ToggleSwitch } from '@/components/settings/ToggleSwitch';
import { ToneBadge } from '@/components/ToneBadge';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { refusalText, useBrowserAlerts, type BrowserAlertState } from '@/hooks/useBrowserAlerts';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { alertsApi, holdsAlertPatch } from '@/lib/alerts-api';
import { api, ApiError, failureText } from '@/lib/api';
import type { DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** How long after the last key press a typed time is saved, when the field keeps the focus. */
const TYPED_TIME_MS = 1200;

const STATE_TEXT: Record<BrowserAlertState, string> = {
  checking: 'Checking this browser…',
  on: 'On. An alert appears when a card needs you, also when this page is closed.',
  off: 'Off. Nothing appears in this browser.',
  blocked: `Your browser blocks notifications from ${BRAND.name}. Allow them in the browser's settings for this page, then come back here.`,
  insecure: `Browsers allow alerts on a secure address only. Open ${BRAND.name} on the computer it runs on, or at an address that starts with https.`,
  'home-screen': `On an iPhone or iPad, add ${BRAND.name} to the Home Screen first and open it from there. Then turn alerts on here.`,
  unsupported: 'This browser cannot show alerts. Chrome, Edge, Firefox and Safari can.',
  unknown: 'Could not check whether alerts are on in this browser.',
};

function zoneClock(zone: string, at: Date): string | null {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }).format(at);
  } catch {
    return null;
  }
}

/** Cities that browsers still name as they were called when the list of zones was made. */
const CITIES_NOW: Record<string, string> = {
  Calcutta: 'Kolkata', Katmandu: 'Kathmandu', Kiev: 'Kyiv', Rangoon: 'Yangon', Saigon: 'Ho Chi Minh City',
};

/** The city a zone is named after, such as `Buenos Aires`. */
function zoneCity(zone: string): string {
  const city = zone.split('/').pop()!.replace(/_/g, ' ');
  return CITIES_NOW[city] ?? city;
}

/** The browser's own zone, or null when it names none. */
function browserZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

function Row({ title, id, text, control, children }: {
  title: string;
  id?: string;
  text?: ReactNode;
  control: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="px-5 py-3.5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h3 id={id} className="text-[13.5px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 560' }}>
            {title}
          </h3>
          {text && <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{text}</p>}
        </div>
        {control}
      </div>
      {children}
    </div>
  );
}

/** A time that is saved when the person leaves the field, presses Enter or stops typing. */
export function TimeField({ label, value, onSave, dataAttr }: {
  label: string;
  value: string;
  onSave: (next: string) => void;
  dataAttr: string;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const save = (next: string | null) => {
    clearTimeout(timer.current);
    setTyped(null);
    if (next !== null && CLOCK_TIME.test(next) && next !== value) onSave(next);
  };
  return (
    <input
      type="time"
      aria-label={label}
      data-alert-time={dataAttr}
      value={typed ?? value}
      onChange={(event) => {
        const next = event.target.value.slice(0, 5);
        setTyped(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => save(next), TYPED_TIME_MS);
      }}
      onBlur={() => save(typed)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') save(typed);
      }}
      className="h-8 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-2 text-[13px] text-[var(--ink)] tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] pointer-coarse:h-11"
    />
  );
}

/**
 * When Dusk may alert the person: in this browser or not, about what, and not at which hours. The
 * server holds it all, so a change counts for the next alert and shows in every open window.
 */
export function AlertsSection({
  pushStatus,
  alerts,
  onSnapshot,
}: {
  pushStatus: DashboardSnapshot['pushStatus'];
  alerts?: RenewedAlerts;
  onSnapshot: (snap: DashboardSnapshot) => void;
}) {
  const browser = useBrowserAlerts(pushStatus, alerts);
  const { getConfirmation, setConfirmation } = useActionFeedback({ confirmTtlMs: 2500 });
  /** Changes on their way to the server. They show at once and give way to the server's answer. */
  const [pending, setPending] = useState<{ id: number; patch: AlertSettingsPatch }[]>([]);
  const [failure, setFailure] = useState<{ patch: AlertSettingsPatch; message: string } | null>(null);
  const lastId = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = async (patch: AlertSettingsPatch) => {
    const id = ++lastId.current;
    setFailure(null);
    setPending((list) => [...list, { id, patch }]);
    // One after the other, so an earlier choice never lands on top of a later one.
    const saved = queue.current.then(() => alertsApi.update(patch));
    queue.current = saved.catch(() => undefined);
    try {
      onSnapshot((await saved).snapshot);
      setConfirmation('saved', 'Saved');
    } catch (err) {
      // An answer can get lost after the change was saved, so ask the server before reporting a failure.
      const refused = err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408;
      const latest = refused ? null : await api.getSnapshot().catch(() => null);
      if (latest) onSnapshot(latest);
      if (holdsAlertPatch(latest?.pushStatus.settings, patch)) {
        setConfirmation('saved', 'Saved');
      } else {
        const message = `Could not save. ${failureText(err)}`;
        if (mounted.current) setFailure({ patch, message });
        else toast.error(message);
      }
    } finally {
      setPending((list) => list.filter((change) => change.id !== id));
    }
  };

  const settings: AlertSettings | null = pushStatus.settings
    ? pending.reduce((shown, change) => mergeAlertSettings(shown, change.patch), pushStatus.settings)
    : null;
  const saved = getConfirmation('saved');
  const on = browser.state === 'on';
  const others = Math.max(0, pushStatus.subscriptionCount - (on ? 1 : 0));
  // Nothing about the last alert while a change or a test is on its way.
  const message = browser.busy
    ? null
    : browser.message ??
      (browser.refusal ? { tone: 'high' as const, text: `The last alert did not get through. ${refusalText(browser.refusal)}` } : null);

  return (
    <section
      aria-labelledby="alerts-title"
      data-settings-alerts
      className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]"
    >
      <div className="flex items-start justify-between gap-4 px-5 py-4">
        <div className="min-w-0">
          <h2 id="alerts-title" className="text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
            Alerts
          </h2>
          <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
            Choose where, about what and when {BRAND.name} may alert you.
          </p>
        </div>
        <span role="status" className="shrink-0">
          {saved && !failure && (
            <ToneBadge tone="ok" icon={<Check className="size-2.5" strokeWidth={2.5} aria-hidden />}>
              {saved.label}
            </ToneBadge>
          )}
        </span>
      </div>

      {failure && (
        <div
          role="alert"
          data-alerts-error
          className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-5 py-3 text-[12.5px] leading-[18px] text-[var(--u-urgent-ink)]"
        >
          <span className="min-w-0">{failure.message}</span>
          <Button type="button" size="compact" variant="secondary" leadingIcon={RefreshCw} onClick={() => void save(failure.patch)}>
            Try again
          </Button>
        </div>
      )}

      <div className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
        <Row
          title="In this browser"
          text={
            <span data-alert-state={browser.state}>
              {browser.stopped ? 'Alerts stopped coming to this browser. Turn them on again.' : STATE_TEXT[browser.state]}
              {others > 0 && ` ${others === 1 ? 'One other browser gets' : `${others} other browsers get`} alerts${on ? ' too' : ''}.`}
            </span>
          }
          control={
            browser.state === 'unknown' ? (
              <Button type="button" size="compact" variant="secondary" leadingIcon={RefreshCw} onClick={() => void browser.check()}>
                Check again
              </Button>
            ) : (
              <ToggleSwitch
                checked={browser.busy === 'on' || (on && browser.busy !== 'off')}
                busy={browser.busy === 'on' || browser.busy === 'off'}
                disabled={!on && browser.state !== 'off'}
                label="Alerts in this browser"
                dataAttr="browser-alerts"
                onChange={(next) => void (next ? browser.turnOn() : browser.turnOff())}
              />
            )
          }
        >
          {(on || message) && (
            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
              {on && (
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  leadingIcon={Send}
                  data-send-test-alert
                  loading={browser.busy === 'test'}
                  onClick={() => void browser.sendTest()}
                >
                  Send a test
                </Button>
              )}
              <p
                role="status"
                data-alert-message={message?.tone}
                className={cn(
                  'min-w-0 flex-[1_1_16rem] text-[12.5px] leading-[18px]',
                  message?.tone === 'high' ? 'text-[var(--u-high-ink)]' : 'text-[var(--ink-secondary)]'
                )}
              >
                {message?.text}
              </p>
            </div>
          )}
        </Row>

        {settings && (
          <>
            <Row
              title="Questions, approvals and sign-ins"
              text="An agent waits for your answer, a message is ready for you to send, or you need to sign in again."
              control={
                <ToggleSwitch
                  checked={settings.alerts.humanBlockingAsks}
                  label="Alerts for questions, approvals and sign-ins"
                  dataAttr="alert-asks"
                  onChange={(next) => void save({ alerts: { humanBlockingAsks: next } })}
                />
              }
            />
            <Row
              title="Failed runs and broken connections"
              text={`An agent stopped with an error, or ${BRAND.name} can no longer read one of your tools.`}
              control={
                <ToggleSwitch
                  checked={settings.alerts.urgentFailures}
                  label="Alerts for failed runs and broken connections"
                  dataAttr="alert-failures"
                  onChange={(next) => void save({ alerts: { urgentFailures: next } })}
                />
              }
            />
            <QuietHours settings={settings} onSave={(quietHours) => void save({ quietHours })} />
          </>
        )}
      </div>
    </section>
  );
}

function QuietHours({ settings, onSave }: {
  settings: AlertSettings;
  onSave: (patch: NonNullable<AlertSettingsPatch['quietHours']>) => void;
}) {
  const { enabled, start, end, timezone } = settings.quietHours;
  const here = browserZone();
  /** Whoever sets these hours means the clock on their own wall, so its zone is saved with every change. */
  const save = (patch: NonNullable<AlertSettingsPatch['quietHours']>) => onSave(here ? { ...patch, timezone: here } : patch);
  const now = new Date();
  const elsewhere = timezone && here && zoneClock(timezone, now) !== zoneClock(here, now) ? timezone : null;
  return (
    <Row
      title="Quiet hours"
      text={
        !enabled
          ? 'Off. Alerts can come at any hour.'
          : start === end
            ? 'Both times are the same, so there are no quiet hours.'
            : 'Only urgent cards alert you then. The others wait until the quiet hours end.'
      }
      control={
        <ToggleSwitch
          checked={enabled}
          label="Quiet hours"
          dataAttr="quiet-hours"
          onChange={(next) => save({ enabled: next })}
        />
      }
    >
      {enabled && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-2 text-[13px] text-[var(--ink-secondary)]">
          <span aria-hidden>From</span>
          <TimeField label="Quiet hours start" value={start} dataAttr="start" onSave={(next) => save({ start: next })} />
          <span aria-hidden>to</span>
          <TimeField label="Quiet hours end" value={end} dataAttr="end" onSave={(next) => save({ end: next })} />
          {elsewhere && (
            <span data-quiet-zone className="flex flex-wrap items-center gap-2">
              {zoneCity(elsewhere)} time
              <Button type="button" size="compact" variant="tertiary" onClick={() => save({})}>
                Use {zoneCity(here!)} time
              </Button>
            </span>
          )}
        </div>
      )}
    </Row>
  );
}
