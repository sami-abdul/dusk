import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Apple, FlaskConical, RefreshCw, Smartphone } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { onboardingApi } from './onboarding-api';
import type { MobilePairSession } from './onboarding-types';
import { formatCountdown, qrPath, QR_QUIET_ZONE } from './mobile-pair';

type Phase = 'loading' | 'ready' | 'expired' | 'error';

function InstallBadge({ href, icon, label }: { href: string | null; icon: ReactNode; label: string }) {
  if (!href) {
    return (
      <span className="onb-badge" aria-disabled="true" title="Not published yet">
        {icon}
        {label}
      </span>
    );
  }
  return (
    <a className="onb-badge" href={href} target="_blank" rel="noopener noreferrer">
      {icon}
      {label}
    </a>
  );
}

/**
 * A scannable pairing code for Dusk Mobile. Each code is single-use and short-lived; the server
 * keeps only its hash. The QR is drawn inline from the server's module rows, never fetched as an
 * image, so it stays crisp at any size.
 */
export function MobilePairQr({
  variant = 'dock',
  onLater,
}: {
  variant?: 'dock' | 'modal';
  /** Shows "I'll do this later" when given. */
  onLater?: () => void;
}) {
  const [session, setSession] = useState<MobilePairSession | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    setPhase('loading');
    setError(null);
    try {
      const next = await onboardingApi.mobilePairCode();
      if (!mounted.current || id !== latest.current) return;
      setSession(next);
      setNow(Date.now());
      setPhase(Date.parse(next.expiresAt) > Date.now() ? 'ready' : 'expired');
    } catch (err) {
      if (!mounted.current || id !== latest.current) return;
      setError(err instanceof Error && err.message ? err.message : 'Could not make a pairing code.');
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  useEffect(() => {
    if (phase !== 'ready' || !session) return;
    const expires = Date.parse(session.expiresAt);
    const tick = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= expires) setPhase('expired');
    }, 1000);
    return () => clearInterval(tick);
  }, [phase, session]);

  const size = session ? session.qr.size + QR_QUIET_ZONE * 2 : 0;
  const sub =
    phase === 'ready' && session
      ? `Scan to pair · ${formatCountdown(Date.parse(session.expiresAt) - now)}`
      : phase === 'loading'
        ? 'Making a pairing code'
        : phase === 'expired'
          ? 'Code expired. Make a new one.'
          : error;

  return (
    <div className="onb-qr-dock" data-variant={variant} data-onb-qr={phase}>
      <div className="onb-qr-box">
        {phase === 'ready' && session ? (
          <svg
            viewBox={`0 0 ${size} ${size}`}
            role="img"
            aria-label={`Pairing code for ${BRAND.name} Mobile`}
            shapeRendering="crispEdges"
            data-onb-qr-svg
          >
            <rect width={size} height={size} fill="#FFFFFF" />
            <path d={qrPath(session.qr.modules)} fill="#12182A" />
          </svg>
        ) : phase === 'loading' ? (
          <span className="onb-skeleton block h-full w-full" aria-hidden="true" />
        ) : (
          <button type="button" className="onb-qr-retry" data-onb-qr-retry onClick={() => void load()}>
            <RefreshCw aria-hidden="true" />
            New code
          </button>
        )}
      </div>
      <div className="onb-qr-meta">
        <span className="onb-qr-title">Get {BRAND.name} Mobile</span>
        <span className="onb-qr-sub" aria-live="polite" data-onb-qr-sub>
          {sub}
        </span>
        {phase === 'ready' && session && (
          <span className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
            Or enter <span className="onb-code" data-onb-short-code>{session.shortCode}</span>
            <button type="button" className="onb-icon-btn" aria-label="Make a new pairing code" data-onb-qr-new onClick={() => void load()}>
              <RefreshCw aria-hidden="true" />
            </button>
          </span>
        )}
        {session && (
          <div className="onb-badges">
            <InstallBadge href={session.install.appStore} icon={<Apple aria-hidden="true" />} label="App Store" />
            <InstallBadge href={session.install.testFlight} icon={<FlaskConical aria-hidden="true" />} label="TestFlight" />
            <InstallBadge href={session.install.android} icon={<Smartphone aria-hidden="true" />} label="Android" />
          </div>
        )}
        {onLater && (
          <button type="button" className="onb-link self-start" data-onb-later onClick={onLater}>
            I&apos;ll do this later
          </button>
        )}
      </div>
    </div>
  );
}
