import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, RefreshCw, Send } from 'lucide-react';
import { BRAND, combinePatches, mergeAlertSettings, type AlertSettings, type AlertSettingsPatch } from '@dusk/shared';
import { browserTimeZone } from '@/components/onboarding/onboarding-types';
import { ToggleSwitch } from '@/components/settings/ToggleSwitch';
import { ToneBadge } from '@/components/ToneBadge';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button, type ButtonProps } from '@/components/ui/button';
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

/** What a clock in this zone shows now and in each quarter of the year ahead, because summer time moves some clocks. */
function zoneClocks(zone: string, now: number): string | null {
  try {
    const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' });
    return [0, 91, 182, 273].map((days) => clock.format(now + days * 86_400_000)).join();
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

/** A button in a row, tall enough for a finger on a touch screen. */
function RowButton(props: ButtonProps) {
  return <Button type="button" size="compact" variant="secondary" className="pointer-coarse:h-11" {...props} />;
}

function Row({ title, text, control, failure, onRetry, children }: {
  title: string;
  text: ReactNode;
  control: ReactNode;
  /** Why the last change here was not saved. It stands in the row, so it is in view where the change was made. */
  failure?: string;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="px-5 py-3.5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-[13.5px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 560' }}>
            {title}
          </h3>
          <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{text}</p>
        </div>
        {control}
      </div>
      {children}
      {failure && (
        <div role="alert" data-alerts-error className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] leading-[18px] text-[var(--u-high-ink)]">
          <span className="min-w-0">{failure}</span>
          <RowButton leadingIcon={RefreshCw} onClick={onRetry}>
            Try again
          </RowButton>
        </div>
      )}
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

/** The rows whose choices the server holds. */
type SavedRow = 'humanBlockingAsks' | 'urgentFailures' | 'quietHours';

/** What the server holds for a row, in a form to compare. */
const heldIn = (settings: AlertSettings | undefined, row: SavedRow) =>
  JSON.stringify(row === 'quietHours' ? settings?.quietHours : settings?.alerts[row]);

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
  const [pending, setPending] = useState<{ id: number; row: SavedRow; patch: AlertSettingsPatch }[]>([]);
  const [failures, setFailures] = useState<Partial<Record<SavedRow, string>>>({});
  /** What could not be saved in a row. It goes along with the next change there, so no choice gets lost. */
  const unsaved = useRef<Partial<Record<SavedRow, { patch: AlertSettingsPatch; held: string }>>>({});
  const holds = useRef(pushStatus.settings);
  const lastId = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    holds.current = pushStatus.settings;
    // The row holds something else since: the change was saved after all, or the person made another
    // one in a different window. What failed before is not to be tried again.
    for (const [row, { held }] of Object.entries(unsaved.current) as [SavedRow, { held: string }][]) {
      if (held === heldIn(pushStatus.settings, row)) continue;
      delete unsaved.current[row];
      setFailures((shown) => ({ ...shown, [row]: undefined }));
    }
  }, [pushStatus.settings]);

  const save = (row: SavedRow, change: AlertSettingsPatch = {}) => {
    const id = ++lastId.current;
    const wanted = () => combinePatches(unsaved.current[row]?.patch ?? {}, change);
    setPending((list) => [...list, { id, row, patch: wanted() }]);
    // One after the other, so an earlier choice never lands on top of a later one.
    queue.current = queue.current.then(async () => {
      const patch = wanted();
      delete unsaved.current[row];
      let failure: string | undefined;
      try {
        onSnapshot((await alertsApi.update(patch)).snapshot);
      } catch (err) {
        // An answer can get lost after the change was saved, so ask the server before reporting a failure.
        const refused = err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408;
        const latest = refused ? null : await api.getSnapshot().catch(() => null);
        if (latest) onSnapshot(latest);
        if (!holdsAlertPatch(latest?.pushStatus.settings, patch)) {
          failure = `Could not save. ${failureText(err)}`;
          unsaved.current[row] = { patch, held: heldIn(latest ? latest.pushStatus.settings : holds.current, row) };
        }
      }
      setPending((list) => list.filter((one) => one.id !== id));
      setFailures((shown) => ({ ...shown, [row]: failure }));
      if (!failure) setConfirmation('saved', 'Saved');
      else if (!mounted.current) toast.error(failure);
    });
  };
  /** What a row shows when its last change was not saved, and none is on its way. */
  const outcome = (row: SavedRow) => ({
    failure: pending.some((change) => change.row === row) ? undefined : failures[row],
    onRetry: () => save(row),
  });

  const settings: AlertSettings | null = pushStatus.settings
    ? pending.reduce((shown, change) => mergeAlertSettings(shown, change.patch), pushStatus.settings)
    : null;
  const saved = getConfirmation('saved');
  const on = browser.state === 'on';
  // In these states the server may still count this browser, so nobody can say how many others there are.
  const uncounted = browser.stopped || ['checking', 'unknown', 'blocked'].includes(browser.state);
  const others = uncounted ? 0 : Math.max(0, pushStatus.subscriptionCount - (on ? 1 : 0));
  const refused = browser.refusal && {
    tone: 'high' as const,
    text: `The last alert did not get through. ${refusalText(browser.refusal)}`,
  };
  // Nothing about the last alert while a change or a test is on its way, and no old good news after a refusal.
  const message = browser.busy ? null : browser.message?.tone === 'high' ? browser.message : refused ?? browser.message;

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
          {saved && (
            <ToneBadge tone="ok" icon={<Check className="size-2.5" strokeWidth={2.5} aria-hidden />}>
              {saved.label}
            </ToneBadge>
          )}
        </span>
      </div>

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
              <RowButton leadingIcon={RefreshCw} onClick={() => void browser.check()}>
                Check again
              </RowButton>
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
                <RowButton
                  leadingIcon={Send}
                  data-send-test-alert
                  loading={browser.busy === 'test'}
                  onClick={() => void browser.sendTest()}
                >
                  Send a test
                </RowButton>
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
                  onChange={(next) => save('humanBlockingAsks', { alerts: { humanBlockingAsks: next } })}
                />
              }
              {...outcome('humanBlockingAsks')}
            />
            <Row
              title="Failed runs and broken connections"
              text={`An agent stopped with an error, or ${BRAND.name} can no longer read one of your tools.`}
              control={
                <ToggleSwitch
                  checked={settings.alerts.urgentFailures}
                  label="Alerts for failed runs and broken connections"
                  dataAttr="alert-failures"
                  onChange={(next) => save('urgentFailures', { alerts: { urgentFailures: next } })}
                />
              }
              {...outcome('urgentFailures')}
            />
            <QuietHours settings={settings} onSave={(quietHours) => save('quietHours', { quietHours })} {...outcome('quietHours')} />
          </>
        )}
      </div>
    </section>
  );
}

function QuietHours({ settings, onSave, failure, onRetry }: {
  settings: AlertSettings;
  onSave: (patch: NonNullable<AlertSettingsPatch['quietHours']>) => void;
  failure?: string;
  onRetry: () => void;
}) {
  const { enabled, start, end, timezone } = settings.quietHours;
  const here = browserTimeZone();
  /** Whoever sets these hours means the clock on their own wall, so its zone is saved with every change. */
  const save = (patch: NonNullable<AlertSettingsPatch['quietHours']>) => onSave(here ? { ...patch, timezone: here } : patch);
  const now = Date.now();
  const elsewhere = timezone && here && zoneClocks(timezone, now) !== zoneClocks(here, now) ? timezone : null;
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
      failure={failure}
      onRetry={onRetry}
    >
      {enabled && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[13px] text-[var(--ink-secondary)]">
          <span className="flex items-center gap-2">
            <span aria-hidden className="max-sm:w-8">From</span>
            <TimeField label="Quiet hours start" value={start} dataAttr="start" onSave={(next) => save({ start: next })} />
          </span>
          <span className="flex items-center gap-2">
            <span aria-hidden className="max-sm:w-8 max-sm:first-letter:uppercase">to</span>
            <TimeField label="Quiet hours end" value={end} dataAttr="end" onSave={(next) => save({ end: next })} />
          </span>
          {elsewhere && (
            <span data-quiet-zone className="flex flex-wrap items-center gap-2">
              {zoneCity(elsewhere)} time
              <RowButton variant="tertiary" onClick={() => save({})}>
                Use {zoneCity(here!)} time
              </RowButton>
            </span>
          )}
        </div>
      )}
    </Row>
  );
}
