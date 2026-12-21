import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ArrowLeft, Check, CircleAlert, ExternalLink, Link2, LoaderCircle, Plus, RefreshCw, Sparkles } from 'lucide-react';
import { BRAND, T3_SETUP_GUIDANCE, type T3InstallState } from '@dusk/shared';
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
import type { LocalConnectState, LocalMachine, OnboardingEnvironment, OnboardingMode } from './onboarding-types';
import { StepLayout } from './StepLayout';
import { T3SetupMap } from './T3SetupMap';

const ROUTE_PILLS: Record<RouteId, string> = { local: 'Local', lan: 'LAN', tailscale: 'Tailscale', t3_connect: 'Connect' };

/** A pairing link holds the address; a pairing code needs the machine's address beside it. */
export type DirectPairRequest = { kind: 'link'; value: string } | { kind: 'code'; value: string; url: string };

/** What T3 Connect asks the operator to do in another tab. */
export interface ConnectPrompt {
  userCode: string;
  verificationUrl: string;
}

export interface ConnectSignInSession {
  /** Shows the sign-in code and link while the sign-in waits. */
  onPrompt: (prompt: ConnectPrompt) => void;
  /** Aborted when the operator cancels or leaves the screen. */
  signal: AbortSignal;
}

/** The handler resolves with what happened, such as the machine it paired. */
export type ConnectSignInHandler = (session: ConnectSignInSession) => Promise<string | void> | string | void;

const PREVIEW_TEXT = 'This is a preview, so nothing is paired here. Add machines in Settings, Connections.';

type Status = { tone: 'ok' | 'warn'; text: string } | null;

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Only an https link is offered as a link; anything else shows as text. */
function safeLink(url: string): string | null {
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** The line under the title: what pairing does, in the operator's own words. */
export const CONNECT_COPY =
  `${BRAND.name} pairs with the T3 on this machine so it can read your threads and send your replies. Machines your T3 links to show up here too.`;

/**
 * Screen 2: where T3 runs. This device is found on its own; other machines, T3 Connect sign-in
 * and direct pairing come from Connections through the optional props. A preview pairs nothing,
 * and says so. In a first run, continuing pairs this device; `localConnect` says how that went.
 */
export function ConnectT3Step({
  mode,
  environment,
  environments,
  onSignInT3Connect,
  onDirectPair,
  selection: keptSelection,
  onEnvironmentsChange,
  connectAvailable,
  thisDevice,
  profileMessage,
  localConnect = { status: 'idle' },
  touch,
  onContinue,
  onRetryConnect,
  onBack,
}: {
  mode: OnboardingMode;
  environment: { localT3Detected: boolean; hostLabel: string; t3?: T3InstallState };
  environments?: readonly OnboardingEnvironment[];
  onSignInT3Connect?: ConnectSignInHandler;
  onDirectPair?: (request: DirectPairRequest) => Promise<string | void> | string | void;
  /**
   * The map's choices, kept by the caller so they last when the operator leaves this screen and
   * comes back. Without it the screen keeps them only while it is shown.
   */
  selection?: MapSelection;
  onEnvironmentsChange?: (selection: MapSelection) => void;
  /** False when this server has no T3 Connect client ID: sign-in is not offered, direct pairing is. */
  connectAvailable?: boolean;
  /** This device in Connections, null when it is not paired yet. */
  thisDevice?: LocalMachine | null;
  /** The server's word that the T3 on this computer is another profile than this inbox's, shown as it is. */
  profileMessage?: string | null;
  localConnect?: LocalConnectState;
  touch: boolean;
  onContinue: () => void;
  /**
   * Checks T3 again and pairs this device, after a pairing failed or T3 was not ready, such as once
   * T3 was installed, opened or started.
   */
  onRetryConnect?: () => void;
  onBack: () => void;
}) {
  const [ownSelection, setOwnSelection] = useState<MapSelection>(emptyMapSelection);
  const selection = keptSelection ?? ownSelection;
  const [pairOpen, setPairOpen] = useState(false);
  const [pairKind, setPairKind] = useState<DirectPairRequest['kind']>('link');
  const [pairValue, setPairValue] = useState('');
  const [pairUrl, setPairUrl] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<ConnectPrompt | null>(null);
  const signInRef = useRef<AbortController | null>(null);

  // Leaving the screen stops a sign-in that is still waiting.
  useEffect(() => () => signInRef.current?.abort(), []);

  const envs = mapEnvironments(localEnvironment(environment, thisDevice), environments, mode);
  const connecting = localConnect.status === 'connecting';
  const connectOff = connectAvailable === false;
  const lines = mapLines(envs.length);
  const live = liveCount(envs, selection);
  // In a first run this device is paired from here. Until then the card says so, and when T3 is not
  // ready or pairing failed, the main button says it goes on without pairing, because that is what
  // it does.
  const unpaired = mode === 'first-run' && !thisDevice;
  const t3State: T3InstallState = environment.t3 ?? (environment.localT3Detected ? 'ready' : 'not_installed');
  const t3Missing = unpaired && t3State !== 'ready' && localConnect.status !== 'failed';
  const skip = unpaired && (t3State !== 'ready' || localConnect.status === 'failed');

  const update = (next: MapSelection) => {
    if (next === selection) return;
    if (!keptSelection) setOwnSelection(next);
    onEnvironmentsChange?.(next);
  };

  const signIn = async () => {
    if (mode === 'preview') {
      setStatus({ tone: 'warn', text: PREVIEW_TEXT });
      return;
    }
    if (!onSignInT3Connect) {
      setStatus({ tone: 'warn', text: 'T3 Connect sign-in is not in this build yet. Your local T3 works now.' });
      return;
    }
    signInRef.current?.abort();
    const controller = new AbortController();
    signInRef.current = controller;
    setBusy(true);
    setStatus(null);
    setPrompt(null);
    try {
      const done = await onSignInT3Connect({
        onPrompt: (next) => {
          if (!controller.signal.aborted) setPrompt(next);
        },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setStatus({ tone: 'ok', text: done || 'Signed in to T3 Connect.' });
    } catch (err) {
      if (!controller.signal.aborted) setStatus({ tone: 'warn', text: errorText(err, 'Sign-in did not finish. Try again.') });
    } finally {
      if (signInRef.current === controller) signInRef.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        setPrompt(null);
      }
    }
  };

  const cancelSignIn = () => {
    signInRef.current?.abort();
    signInRef.current = null;
    setBusy(false);
    setPrompt(null);
    setStatus({ tone: 'warn', text: 'Sign-in cancelled.' });
  };

  const pair = async () => {
    const value = pairValue.trim();
    const url = pairUrl.trim();
    if (!value) {
      setStatus({ tone: 'warn', text: pairKind === 'link' ? 'Paste a pairing link first.' : 'Enter a pairing code first.' });
      return;
    }
    if (pairKind === 'code' && !url) {
      setStatus({ tone: 'warn', text: "Enter the machine's address first." });
      return;
    }
    if (mode === 'preview') {
      setStatus({ tone: 'warn', text: PREVIEW_TEXT });
      return;
    }
    if (!onDirectPair) {
      setStatus({ tone: 'warn', text: 'Direct pairing is not in this build yet.' });
      return;
    }
    setBusy(true);
    try {
      const done = await onDirectPair(pairKind === 'link' ? { kind: 'link', value } : { kind: 'code', value, url });
      setPairValue('');
      setStatus({ tone: 'ok', text: done || 'Machine paired.' });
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
      copy={CONNECT_COPY}
      extra={
        <>
          {/* Without a client ID there is no sign-in to offer, and nothing to say about it: the
              operator's own T3 may have T3 Connect on, and direct pairing works the same way. */}
          {!connectOff && (
            <button type="button" className="onb-btn" data-variant="ink" data-onb-signin disabled={busy} onClick={() => void signIn()}>
              <Sparkles aria-hidden="true" /> Sign in with T3 Connect
            </button>
          )}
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
              {pairKind === 'code' && (
                <input
                  className="onb-input"
                  data-onb-pair-url
                  aria-label="Machine address"
                  placeholder="Machine address, such as https://192.168.1.20:3773"
                  value={pairUrl}
                  maxLength={2048}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setPairUrl(e.target.value)}
                  onKeyDown={onPairKey}
                />
              )}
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
          {prompt && (
            <p className="onb-status" data-tone="ok" role="status" data-onb-connect-prompt>
              <Sparkles aria-hidden="true" />
              <span>
                Enter <strong className="font-mono" data-onb-connect-code>{prompt.userCode}</strong> at{' '}
                {safeLink(prompt.verificationUrl) ? (
                  <a href={prompt.verificationUrl} target="_blank" rel="noreferrer" className="underline">
                    T3 Connect <ExternalLink className="inline size-3" aria-hidden="true" />
                  </a>
                ) : (
                  <span>{prompt.verificationUrl}</span>
                )}
                .{' '}
                <button type="button" className="onb-link" data-onb-signin-cancel onClick={cancelSignIn}>
                  Cancel
                </button>
              </span>
            </p>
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
          <span className="onb-pill" data-tone={live > 0 ? 'ok' : undefined} data-onb-live>
            {unpaired && live === 0 ? 'Not paired yet' : `${live} live`}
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
        {!t3Missing && (
          <T3SetupMap
            readOnly={mode === 'preview'}
            refreshKey={[thisDevice?.status ?? 'none', ...(environments ?? []).map((env) => `${env.id}:${env.online}`)].join('|')}
          />
        )}
        {profileMessage && (
          <p className="onb-status mt-1" data-tone="warn" role="alert" data-onb-profile-mismatch>
            <CircleAlert aria-hidden="true" />
            <span>{profileMessage}</span>
          </p>
        )}
        {t3Missing && !connecting && (
          <div className="mt-1 flex flex-col items-start gap-2" data-onb-no-local={t3State}>
            <p className="onb-status" data-tone="warn" role="status">
              <CircleAlert aria-hidden="true" />
              <span>{T3_SETUP_GUIDANCE[t3State as Exclude<T3InstallState, 'ready'>]}</span>
            </p>
            {onRetryConnect && (
              <button type="button" className="onb-btn" data-size="xs" data-onb-local-retry onClick={onRetryConnect}>
                <RefreshCw aria-hidden="true" /> Try again
              </button>
            )}
          </div>
        )}
        {!unpaired && !environment.localT3Detected && !thisDevice && (
          <p className="onb-status mt-1" data-tone="warn" data-onb-no-local>
            <CircleAlert aria-hidden="true" /> No T3 server answered on this device. The next screen shows a sample.
          </p>
        )}
        {connecting && (
          <p className="onb-status mt-1" role="status" data-onb-local-connect="connecting">
            <LoaderCircle className="animate-spin" aria-hidden="true" /> Connecting this device to its T3…
          </p>
        )}
        {localConnect.status === 'failed' && (
          // The reason on its own line, then what to do: the status row lays its children side by side.
          <div className="mt-1 flex flex-col items-start gap-2" data-onb-local-connect="failed">
            <p className="onb-status" data-tone="warn" role="status">
              <CircleAlert aria-hidden="true" />
              <span>{localConnect.message}</span>
            </p>
            {onRetryConnect && (
              <button type="button" className="onb-btn" data-size="xs" data-onb-local-retry onClick={onRetryConnect}>
                <RefreshCw aria-hidden="true" /> Try again
              </button>
            )}
          </div>
        )}
        <div className="onb-float-foot">
          <span className="onb-note" data-onb-hint>
            {skip
              ? 'You can pair this machine later in Settings, Connections.'
              : unpaired
                ? `${touch ? 'Tap' : 'Press'} Scan T3 to pair this machine`
                : touch
                  ? 'Tap a route or a machine'
                  : 'Pick a route for each machine'}
          </span>
          <button
            type="button"
            className="onb-btn"
            data-variant="glow"
            data-onb-continue
            data-onb-continue-kind={skip ? 'skip' : 'scan'}
            disabled={connecting}
            aria-busy={connecting || undefined}
            onClick={onContinue}
          >
            {skip ? 'Continue without pairing' : 'Scan T3'} {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
