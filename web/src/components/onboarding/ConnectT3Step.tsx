import { useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ArrowLeft, Check, CircleAlert, Link2, Plus, Sparkles } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import {
  chooseRoute,
  emptyMapSelection,
  liveCount,
  localEnvironment,
  mapEnvironments,
  mapLines,
  ROUTE_COLORS,
  ROUTE_LABELS,
  routeFor,
  toggleEnvironment,
  type MapSelection,
  type RouteId,
} from './environments';
import type { OnboardingEnvironment, OnboardingMode } from './onboarding-types';
import { StepLayout } from './StepLayout';

const ROUTE_PILLS: Record<RouteId, string> = { local: 'Local', lan: 'LAN', tailscale: 'Tailscale', t3_connect: 'Connect' };

export interface DirectPairRequest {
  kind: 'link' | 'code';
  value: string;
}

type Status = { tone: 'ok' | 'warn'; text: string } | null;

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * Screen 2: where T3 runs. This device is found on its own; T3 Connect sign-in, direct pairing
 * and other machines come from the environments work through the optional props, and say so
 * plainly when this build does not have them yet.
 */
export function ConnectT3Step({
  mode,
  environment,
  environments,
  onSignInT3Connect,
  onDirectPair,
  onEnvironmentsChange,
  touch,
  onContinue,
  onBack,
}: {
  mode: OnboardingMode;
  environment: { localT3Detected: boolean; hostLabel: string };
  environments?: readonly OnboardingEnvironment[];
  onSignInT3Connect?: () => Promise<void> | void;
  onDirectPair?: (request: DirectPairRequest) => Promise<void> | void;
  onEnvironmentsChange?: (selection: MapSelection) => void;
  touch: boolean;
  onContinue: () => void;
  onBack: () => void;
}) {
  const [selection, setSelection] = useState<MapSelection>(emptyMapSelection);
  const [pairOpen, setPairOpen] = useState(false);
  const [pairKind, setPairKind] = useState<DirectPairRequest['kind']>('link');
  const [pairValue, setPairValue] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const envs = mapEnvironments(localEnvironment(environment), environments, mode);
  const lines = mapLines(envs.length);
  const live = liveCount(envs, selection);

  const update = (next: MapSelection) => {
    if (next === selection) return;
    setSelection(next);
    onEnvironmentsChange?.(next);
  };

  const signIn = async () => {
    if (!onSignInT3Connect) {
      setStatus({ tone: 'warn', text: 'T3 Connect sign-in is not in this build yet. Your local T3 works now.' });
      return;
    }
    setBusy(true);
    try {
      await onSignInT3Connect();
      setStatus({ tone: 'ok', text: 'Signed in to T3 Connect.' });
    } catch (err) {
      setStatus({ tone: 'warn', text: errorText(err, 'Sign-in did not finish. Try again.') });
    } finally {
      setBusy(false);
    }
  };

  const pair = async () => {
    const value = pairValue.trim();
    if (!value) {
      setStatus({ tone: 'warn', text: pairKind === 'link' ? 'Paste a pairing link first.' : 'Enter a pairing code first.' });
      return;
    }
    if (!onDirectPair) {
      setStatus({ tone: 'warn', text: 'Direct pairing is not in this build yet.' });
      return;
    }
    setBusy(true);
    try {
      await onDirectPair({ kind: pairKind, value });
      setPairValue('');
      setStatus({ tone: 'ok', text: 'Machine paired.' });
    } catch (err) {
      setStatus({ tone: 'warn', text: errorText(err, 'Pairing did not finish. Check the code and try again.') });
    } finally {
      setBusy(false);
    }
  };

  const onPairKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void pair();
    } else if (event.key === 'Escape') {
      // Close the panel, not the whole setup.
      event.preventDefault();
      event.stopPropagation();
      setPairOpen(false);
    }
  };

  return (
    <StepLayout
      step={2}
      title="Connect your T3"
      copy="Local, LAN, Tailscale and T3 Connect, failing over across every machine."
      extra={
        <>
          <button type="button" className="onb-btn" data-variant="ink" data-onb-signin disabled={busy} onClick={() => void signIn()}>
            <Sparkles aria-hidden="true" /> Sign in with T3 Connect
          </button>
          <button
            type="button"
            className="onb-link"
            data-onb-pair-toggle
            aria-expanded={pairOpen}
            aria-controls="onb-direct-pair"
            onClick={() => setPairOpen((open) => !open)}
          >
            <Plus className="size-3" aria-hidden="true" /> Pair a machine directly
          </button>
          {pairOpen && (
            <div className="onb-pair-panel" id="onb-direct-pair">
              <div className="onb-segment" role="radiogroup" aria-label="Pair with">
                {(['link', 'code'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="radio"
                    aria-checked={pairKind === kind}
                    data-onb-pair-kind={kind}
                    onClick={() => setPairKind(kind)}
                  >
                    {kind === 'link' ? 'Link' : 'Code'}
                  </button>
                ))}
              </div>
              <div className="onb-pair-row">
                <input
                  className="onb-input"
                  data-onb-pair-input
                  aria-label={pairKind === 'link' ? 'Pairing link' : 'Pairing code'}
                  placeholder={pairKind === 'link' ? 'Paste a pairing link' : 'Code shown on the machine'}
                  value={pairValue}
                  maxLength={512}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setPairValue(e.target.value)}
                  onKeyDown={onPairKey}
                />
                <button type="button" className="onb-btn" data-size="xs" data-onb-pair-submit disabled={busy} onClick={() => void pair()}>
                  <Link2 aria-hidden="true" /> Pair
                </button>
              </div>
            </div>
          )}
          {status && (
            <p className="onb-status" data-tone={status.tone} role="status" data-onb-connect-status>
              {status.tone === 'ok' ? <Check aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
              {status.text}
            </p>
          )}
        </>
      }
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div className="onb-float" data-onb-map>
        <div className="onb-float-head">
          <span className="onb-float-title">Environments</span>
          <span className="onb-pill" data-tone={live > 0 ? 'ok' : undefined}>
            {live} live
          </span>
        </div>
        <div className="onb-map">
          <svg className="onb-map-lines" viewBox={`0 0 340 ${lines.height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
            {lines.paths.map((d, i) => {
              const env = envs[i];
              const off = !env.online || selection.excluded.includes(env.id);
              return (
                <path
                  key={env.id}
                  d={d}
                  fill="none"
                  stroke={ROUTE_COLORS[routeFor(selection, env)]}
                  strokeWidth={2}
                  opacity={off ? 0.25 : 0.9}
                  className={off ? undefined : 'onb-flow'}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>
          <div className="onb-map-grid">
            <div className="onb-hub">
              <strong>
                <DuskLogo size={12} /> {BRAND.name}
              </strong>
              <span>This app</span>
            </div>
            <div className="onb-routes">
              {envs.map((env, i) => (
                <div
                  key={env.id}
                  className="onb-route-set"
                  role="group"
                  aria-label={`Route to ${env.label}`}
                  style={{ '--i': i } as CSSProperties}
                >
                  {env.routes.map((route) => (
                    <button
                      key={route}
                      type="button"
                      className="onb-route"
                      data-onb-route={`${env.id}:${route}`}
                      aria-pressed={routeFor(selection, env) === route}
                      aria-label={`${env.label} over ${ROUTE_LABELS[route]}`}
                      onClick={() => update(chooseRoute(selection, env, route))}
                    >
                      {ROUTE_PILLS[route]}
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <div className="onb-envs">
              {envs.map((env, i) => {
                const included = !selection.excluded.includes(env.id);
                const order = { '--i': i } as CSSProperties;
                const body = (
                  <>
                    <span className="min-w-0">
                      <strong>
                        <span className="onb-live-dot" data-off={!env.online || undefined} aria-hidden="true" />
                        <span className="truncate">{env.label}</span>
                      </strong>
                      <span className="onb-env-sub">{env.detail}</span>
                    </span>
                    {included && env.online && <Check aria-hidden="true" />}
                  </>
                );
                return env.id === 'local' ? (
                  <div key={env.id} className="onb-env" data-onb-env={env.id} style={order}>
                    {body}
                  </div>
                ) : (
                  <button
                    key={env.id}
                    type="button"
                    className="onb-env"
                    data-onb-env={env.id}
                    style={order}
                    aria-pressed={included}
                    aria-label={`${env.label}, ${included ? 'included' : 'left out'}`}
                    onClick={() => update(toggleEnvironment(selection, env.id))}
                  >
                    {body}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        {!environment.localT3Detected && (
          <p className="onb-status mt-1" data-tone="warn" data-onb-no-local>
            <CircleAlert aria-hidden="true" /> No T3 server answered on this device. The next screen shows a sample.
          </p>
        )}
        <div className="onb-float-foot">
          <span className="onb-note">{touch ? 'Tap a route or a machine' : 'Pick a route for each machine'}</span>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue onClick={onContinue}>
            Scan T3 {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
