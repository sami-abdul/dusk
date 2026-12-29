import { useEffect } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { AlertChoices } from '@/components/AlertChoices';
import { useBrowserAlerts } from '@/hooks/useBrowserAlerts';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { alertPlace } from '@/lib/alert-words';
import type { DashboardSnapshot } from '@/lib/types';

/** How this browser alerts, as in Settings. A replay changes nothing, so there the row says where that is done. */
export function BrowserAlertsRow({ live, pushStatus, alerts }: {
  live: boolean;
  pushStatus: DashboardSnapshot['pushStatus'];
  alerts?: RenewedAlerts;
}) {
  const { choice, state, text, limit, again, busy, message, soundHeld, check, choose, turnOn, sendTest, play } = useBrowserAlerts(pushStatus, alerts);

  // Escape takes the browser's question away. When the page hears it too, it must not end setup.
  const asked = busy === 'asks';
  useEffect(() => {
    if (!asked || typeof window === 'undefined') return;
    const stay = (event: KeyboardEvent) => {
      if (event.key === 'Escape') event.preventDefault();
    };
    window.addEventListener('keydown', stay, { capture: true });
    return () => window.removeEventListener('keydown', stay, { capture: true });
  }, [asked]);

  const on = choice !== null && choice !== 'off';
  const [label, act] = !live || choice === 'off' ? [] : state === 'on' ? ['Send a test', sendTest] : state === 'unknown' ? ['Check again', check] : [again, turnOn];
  const Icon = on ? Bell : BellOff;
  return (
    <div className="onb-machine onb-alerts" data-onb-alerts={state}>
      <div className="onb-machine-row">
        <Icon aria-hidden="true" />
        <span className="onb-machine-name">
          <strong>Alerts in {alertPlace()}</strong>
          <span className="onb-machine-sub">
            {text}
            {!live && ' You choose it in Settings.'}
          </span>
        </span>
        {label && (
          <button type="button" className="onb-btn" data-onb-alerts-act aria-disabled={busy !== null && !asked} onClick={() => void act?.()}>
            {label}
          </button>
        )}
      </div>
      <AlertChoices choice={choice} disabled={!live} held={soundHeld} onChoose={choose} onPlay={() => void play()} />
      {limit && <span className="onb-machine-sub" data-onb-alerts-limit>{limit}</span>}
      <span className="onb-status" data-tone={message?.tone === 'high' ? 'warn' : undefined} role="status" data-onb-alerts-said>
        {message?.text}
      </span>
    </div>
  );
}
