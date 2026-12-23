import { Fragment, useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Check, ScanSearch } from 'lucide-react';
import {
  BRAND,
  OAUTH_COMPLETE_CHANNEL,
  type ConnectorSetupResponse,
  type ConnectorSetupService,
  type ConnectRequest,
  type ConnectResponse,
  type OAuthStartResponse,
} from '@dusk/shared';
import { connectorsApi } from '@/lib/connectors-api';
import { ConnectPanel, type ConnectValues } from '../connectors/ConnectPanel';
import { ServiceLogo } from '../connectors/service-logos';
import { WhatsAppSetupRow } from '../whatsapp/WhatsAppSetupRow';
import type { OnboardingMode } from './onboarding-types';
import { StepLayout } from './StepLayout';

/** The services listed after WhatsApp in setup's tools list, as in SETUP_SERVICE_ORDER on the server. */
const WHATSAPP_GOES_BEFORE: ReadonlySet<string> = new Set(['missive', 'outlook-zoho']);

/** The calls this screen makes. Tests pass their own. */
/** Shown when Connect is pressed in a replay of setup. */
export const PREVIEW_TEXT = 'This is a preview, so nothing is saved here. Connect it in Settings, Connectors.';

export interface ConnectorsStepApi {
  getSetup: () => Promise<ConnectorSetupResponse>;
  runMachineCheck: () => Promise<ConnectorSetupResponse>;
  connect: (id: string, request: ConnectRequest) => Promise<ConnectResponse>;
  startOAuth: (id: string) => Promise<OAuthStartResponse>;
}

const DEFAULT_API: ConnectorsStepApi = {
  getSetup: connectorsApi.getSetup,
  runMachineCheck: connectorsApi.runMachineCheck,
  connect: connectorsApi.connect,
  startOAuth: (id) => connectorsApi.startOAuth(id),
};

const message = (err: unknown) => (err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.');

/** The second line of a row: how it is connected, or what it brings. */
export function serviceSubline(service: ConnectorSetupService): string {
  if (service.status === 'connected') {
    const via =
      service.authMode === 'gh_cli' ? ' through the GitHub CLI' : service.authMode === 'settings_file' ? ` with ${service.id}.env` : '';
    return service.accountLabel && service.authMode !== 'settings_file'
      ? `Connected as ${service.accountLabel}${via}`
      : `Connected${via}`;
  }
  if (service.status === 'expired') return 'Needs you to connect it again';
  if (service.status === 'error') return 'Connected, but the last check failed';
  return service.blurb;
}

/**
 * Screen 5: tools. Every service in the catalog that setup offers, each with its own Connect that
 * finishes on this screen: the GitHub CLI's sign-in, a key in the settings files, a pasted key, or
 * OAuth where this install has a client ID. The machine check runs only when the user presses it,
 * and its plan is shown first.
 */
export function ConnectorsStep({
  mode,
  touch,
  onContinue,
  onBack,
  api = DEFAULT_API,
}: {
  mode: OnboardingMode;
  touch: boolean;
  onContinue: () => void;
  onBack: () => void;
  api?: ConnectorsStepApi;
}) {
  const [setup, setSetup] = useState<ConnectorSetupResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, ConnectValues>>({});

  const load = useCallback(async () => {
    try {
      setSetup(await api.getSetup());
      setLoadError(null);
    } catch (err) {
      setLoadError(message(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  // A sign-in finished in its own window: read the list again.
  useEffect(() => {
    if (typeof BroadcastChannel !== 'function') return;
    const channel = new BroadcastChannel(OAUTH_COMPLETE_CHANNEL);
    channel.onmessage = () => void load();
    return () => channel.close();
  }, [load]);

  const replace = (service: ConnectorSetupService) =>
    setSetup((prev) => (prev ? { ...prev, services: prev.services.map((s) => (s.id === service.id ? service : s)) } : prev));

  const runCheck = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      setSetup(await api.runMachineCheck());
    } catch (err) {
      setCheckError(message(err));
    } finally {
      setChecking(false);
    }
  };

  // A replay of setup saves nothing, so connecting waits for Settings.
  const previewBlocked = (service: ConnectorSetupService) => {
    if (mode !== 'preview') return false;
    setRowError((prev) => ({ ...prev, [service.id]: PREVIEW_TEXT }));
    return true;
  };

  const connect = async (service: ConnectorSetupService, request: ConnectRequest) => {
    if (previewBlocked(service)) return;
    setBusy(service.id);
    setRowError(({ [service.id]: _drop, ...rest }) => rest);
    try {
      const { service: next } = await api.connect(service.id, request);
      replace(next);
      setOpen(null);
      // The key leaves the page once it is stored.
      setValues(({ [service.id]: _done, ...rest }) => rest);
    } catch (err) {
      setRowError((prev) => ({ ...prev, [service.id]: message(err) }));
    } finally {
      setBusy(null);
    }
  };

  const signIn = async (service: ConnectorSetupService) => {
    if (previewBlocked(service)) return;
    setBusy(service.id);
    setRowError(({ [service.id]: _drop, ...rest }) => rest);
    try {
      const started = await api.startOAuth(service.id);
      window.open(started.authorizationUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setRowError((prev) => ({ ...prev, [service.id]: message(err) }));
    } finally {
      setBusy(null);
    }
  };

  const services = setup?.services ?? [];
  const [whatsappConnected, setWhatsappConnected] = useState(false);
  const connected = services.filter((s) => s.status === 'connected').length + (whatsappConnected ? 1 : 0);
  // WhatsApp has no sign-in, so it has its own row. It sits after Slack, as in SETUP_SERVICE_ORDER.
  const whatsappBefore = services.find((s) => WHATSAPP_GOES_BEFORE.has(s.id))?.id ?? null;
  const whatsappRow = setup ? (
    <WhatsAppSetupRow
      key="whatsapp"
      previewText={mode === 'preview' ? PREVIEW_TEXT : null}
      onConnectedChange={setWhatsappConnected}
    />
  ) : null;
  const check = setup?.lastCheck ?? null;

  const checkPanel = (
    <section className="onb-check" data-onb-check aria-labelledby="onb-check-title">
      <div className="onb-check-head">
        <ScanSearch aria-hidden="true" />
        <strong id="onb-check-title">Check this machine</strong>
      </div>
      {check ? (
        <ul className="onb-check-list" data-onb-check-result>
          {check.sources.map((source) => (
            <li key={source.source} data-state={source.state} data-onb-check-source={source.source}>
              <span className="onb-check-label">{source.label}</span>
              <span>{source.summary}</span>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <p className="onb-check-intro">
            {BRAND.name} can look for tools you already signed in to. It reads only these, and only when you press the button:
          </p>
          <ul className="onb-check-list" data-onb-check-plan>
            {(setup?.plan ?? []).map((item) => (
              <li key={item.source} data-onb-plan-source={item.source}>
                <span className="onb-check-label">{item.label}</span>
                <span>{item.detail}</span>
              </li>
            ))}
          </ul>
          {setup && !setup.t3Reachable && (
            <p className="onb-check-note" data-onb-t3-note>
              {BRAND.name} is not paired with T3 yet, so it cannot ask T3 which tools your agents use. Pair on the Connect your
              T3 step, or check the rest now.
            </p>
          )}
        </>
      )}
      {checkError && (
        <p className="onb-status" data-tone="warn" role="alert">
          {checkError}
        </p>
      )}
      <button
        type="button"
        className="onb-btn"
        data-variant="ink"
        data-size="xs"
        data-onb-run-check
        disabled={checking || !setup}
        onClick={() => void runCheck()}
      >
        {checking ? 'Checking…' : check ? 'Check again' : 'Check this machine'}
      </button>
    </section>
  );

  return (
    <StepLayout
      step={5}
      title="Connect your tools"
      copy="Bring in the rest of your work. Pull requests, issues and email that need you show up next to your agents' asks."
      extra={checkPanel}
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div className="onb-float" data-fit data-onb-connectors>
        <div className="onb-float-head">
          <span className="onb-float-title">Your tools</span>
          {connected > 0 && (
            <span className="onb-pill" data-tone="ok" data-onb-connected-count>
              {connected} connected
            </span>
          )}
        </div>

        <div className="onb-float-body">
          {loadError && (
            <p className="onb-status" data-tone="warn" role="alert" data-onb-connectors-error>
              Could not load your tools: {loadError}{' '}
              <button type="button" className="onb-link" onClick={() => void load()}>
                Try again
              </button>
            </p>
          )}
          <ul className="onb-svc-list" aria-label="Tools you can connect">
            {services.map((service) => {
              const isOpen = open === service.id;
              const isConnected = service.status === 'connected';
              const panelId = `onb-svc-panel-${service.id}`;
              return (
                <Fragment key={service.id}>
                {service.id === whatsappBefore && whatsappRow}
                <li className="onb-svc" data-onb-service={service.id} data-status={service.status}>
                  <div className="onb-svc-row">
                    <ServiceLogo id={service.id} name={service.name} />
                    <span className="onb-svc-text">
                      <strong>{service.name}</strong>
                      <span className="onb-svc-sub">{serviceSubline(service)}</span>
                      {service.usedBy.length > 0 && !isConnected && (
                        <span className="onb-svc-hint" data-onb-used-by>
                          Your agents use it in {service.usedBy.join(', ')}
                        </span>
                      )}
                    </span>
                    {isConnected ? (
                      <span className="onb-pill" data-tone="ok">
                        <Check aria-hidden="true" /> Connected
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="onb-btn"
                        data-size="xs"
                        data-onb-connect={service.id}
                        aria-expanded={isOpen}
                        aria-controls={panelId}
                        onClick={() => setOpen(isOpen ? null : service.id)}
                      >
                        {isOpen ? 'Close' : 'Connect'}
                      </button>
                    )}
                  </div>
                  {isOpen && !isConnected && (
                    <ConnectPanel
                      id={panelId}
                      service={service}
                      values={values[service.id] ?? {}}
                      onValues={(next) => setValues((prev) => ({ ...prev, [service.id]: next }))}
                      busy={busy === service.id}
                      error={rowError[service.id] ?? null}
                      onConnect={(request) => void connect(service, request)}
                      onSignIn={() => void signIn(service)}
                    />
                  )}
                </li>
                </Fragment>
              );
            })}
            {whatsappBefore === null && whatsappRow}
          </ul>
        </div>

        <div className="onb-float-foot">
          <span className="onb-foot-note">{connected === 0 ? 'Connect any of these now or later in Settings.' : ''}</span>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            Continue {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
