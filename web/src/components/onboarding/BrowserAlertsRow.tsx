import { useEffect } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { useBrowserAlerts } from '@/hooks/useBrowserAlerts';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import type { DashboardSnapshot } from '@/lib/types';

/**
 * Whether this browser gets alerts, and the one press that turns them on, as in Settings. A replay
 * changes nothing, so there the row says where that is done.
 */
export function BrowserAlertsRow({ live, pushStatus, alerts }: {
  live: boolean;
  pushStatus: DashboardSnapshot['pushStatus'];
  alerts?: RenewedAlerts;
}) {
  const { state, text, busy, message, check, turnOn, sendTest } = useBrowserAlerts(pushStatus, alerts);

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

  const action = { off: ['Turn on alerts', turnOn], on: ['Send a test', sendTest], unknown: ['Check again', check] } as const;
  const [label, act] = (live && action[state as keyof typeof action]) || [];
  const Icon = state === 'on' ? Bell : BellOff;
  return (
    <div className="onb-machine onb-alerts" data-onb-alerts={state}>
      <div className="onb-machine-row">
        <Icon aria-hidden="true" />
        <span className="onb-machine-name">
          <strong>Alerts in this browser</strong>
          <span className="onb-machine-sub">
            {text}
            {!live && state === 'off' && ' You turn them on in Settings.'}
          </span>
        </span>
        {label && (
          <button
            type="button"
            className="onb-btn"
            data-variant={state === 'off' ? 'glow' : undefined}
            data-onb-alerts-act
            aria-disabled={busy !== null && !asked}
            onClick={() => void act?.()}
          >
            {label}
          </button>
        )}
      </div>
      <span className="onb-status" data-tone={message?.tone === 'high' ? 'warn' : undefined} role="status" data-onb-alerts-said>
        {message?.text}
      </span>
    </div>
  );
}
