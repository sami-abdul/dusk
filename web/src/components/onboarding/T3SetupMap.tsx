import { useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Link2, LoaderCircle, Radar } from 'lucide-react';
import type { PairRequest, SetupMap, SetupMapMachine } from '@dusk/shared';
import { environmentsApi } from '@/lib/environments-api';
import { chooseRoute, emptyMapSelection, ROUTE_LABELS, routeFor, toggleEnvironment, type MapSelection, type RouteId } from './environments';
import type { OnboardingEnvironment } from './onboarding-types';

/** Short route names for the buttons on a paired machine. */
const ROUTE_PILLS: Record<RouteId, string> = { local: 'Local', lan: 'LAN', tailscale: 'Tailscale', t3_connect: 'Connect' };

/** What the map needs from the server. Tests pass their own. */
export interface SetupMapApi {
  setupMap: () => Promise<SetupMap>;
  scanTailnet: () => Promise<SetupMap>;
  pairLinked: (environmentId: string) => Promise<{ map: SetupMap }>;
  pair: (input: PairRequest) => Promise<unknown>;
}

/** How often the open screen reads the map again. */
export const MAP_RECHECK_MS = 5_000;

/** Sent on `window` after a pairing here, so the rest of setup reads the machine list again. */
export const MACHINES_CHANGED = 'dusk:environments-changed';

type Status = { tone: 'ok' | 'warn'; text: string } | null;

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** How a machine was found, in a few words. */
export function machineSource(machine: SetupMapMachine): string {
  if (machine.source === 'this_device') return machine.paired ? 'This device' : 'This device, not paired yet';
  if (machine.source === 'paired') return 'Paired';
  if (machine.source === 'linked') return machine.via ? `Linked from ${machine.via}` : 'Linked in your T3';
  return 'Found on your tailnet';
}

function onlineText(online: boolean | null): string {
  return online === null ? 'Not checked' : online ? 'Online' : 'Offline';
}

/** Which route a pairing code is tried on first: Tailscale, then LAN, then T3 Connect, as the server orders them. */
const PAIR_RANK = { tailscale: 0, lan: 1, t3_connect: 2 } as const;

/**
 * The address a pairing code is used on: the best route that is not this device. A tailnet scan's
 * address, which answered as T3, comes ahead of a T3 Connect hint listed before it.
 */
function pairingAddress(machine: SetupMapMachine): string | null {
  let best: { origin: string; rank: number } | null = null;
  for (const route of machine.routes) {
    if (route.kind === 'local' || !route.origin) continue;
    const rank = PAIR_RANK[route.kind];
    if (!best || rank < best.rank) best = { origin: route.origin, rank };
  }
  return best?.origin ?? null;
}

/**
 * Step 2's one list of T3 machines. It starts with the machines the step has, this device and the
 * paired machines or a replay's samples, each paired machine with its route choice and an include
 * toggle. The setup map adds what else Dusk can see: machines T3 links to, and T3 servers on the
 * tailnet once the user asks Dusk to look. A machine this device's T3 links to pairs with one press;
 * any other pairs with a code from its own T3. With `readOnly` it pairs and scans nothing.
 */
export function T3SetupMap({
  api = environmentsApi,
  readOnly = false,
  refreshKey = '',
  discover = true,
  envs = [],
  selection = emptyMapSelection,
  onSelect,
  live = null,
}: {
  api?: SetupMapApi;
  readOnly?: boolean;
  /** Changes when the machine list changes, such as when this device finishes pairing, so the map reads again. */
  refreshKey?: string;
  /** False to show only the step's machines, such as while T3 is missing on this device. */
  discover?: boolean;
  /** The step's machines, this device first. */
  envs?: readonly OnboardingEnvironment[];
  selection?: MapSelection;
  onSelect?: (next: MapSelection) => void;
  /** The head's live count, such as "2 live". */
  live?: { text: string; ok: boolean } | null;
}) {
  const [map, setMap] = useState<SetupMap | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [codeFor, setCodeFor] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  // Read when the screen opens and when the machine list changes. A caller that passes a new `api`
  // on each render reads no more.
  const apiRef = useRef(api);
  apiRef.current = api;
  useEffect(() => {
    if (!discover) return;
    const read = () => apiRef.current.setupMap().then((next) => alive.current && setMap(next), () => {
      // The map is a guide. Without it, setup still pairs this device and moves on.
    });
    void read();
    // Links and online states change on their own, such as T3's links arriving after this device
    // connects, so the map is read again every few seconds while the screen is open.
    const timer = setInterval(() => void read(), MAP_RECHECK_MS);
    return () => clearInterval(timer);
  }, [refreshKey, discover]);

  const paired = (next: SetupMap | null, label: string) => {
    if (!alive.current) return;
    if (next) setMap(next);
    setStatus({ tone: 'ok', text: `Paired ${label}.` });
    setCodeFor(null);
    setCode('');
    if (typeof window !== 'undefined') window.dispatchEvent?.(new Event(MACHINES_CHANGED));
  };

  const scan = async () => {
    setScanning(true);
    setStatus(null);
    try {
      const next = await api.scanTailnet();
      if (!alive.current) return;
      setMap(next);
      if (!next.machines.some((m) => m.source === 'tailnet')) setStatus({ tone: 'warn', text: 'No other T3 found on your tailnet.' });
    } catch (err) {
      if (alive.current) setStatus({ tone: 'warn', text: errorText(err, 'Could not look on your tailnet. Try again.') });
    } finally {
      if (alive.current) setScanning(false);
    }
  };

  const pairLinked = async (machine: SetupMapMachine) => {
    setBusy(machine.environmentId);
    setStatus(null);
    try {
      paired((await api.pairLinked(machine.environmentId)).map, machine.label);
    } catch (err) {
      if (alive.current) setStatus({ tone: 'warn', text: errorText(err, 'Pairing did not finish. Try again.') });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const pairWithCode = async (machine: SetupMapMachine) => {
    const value = code.trim();
    const url = pairingAddress(machine);
    if (!value) {
      setStatus({ tone: 'warn', text: 'Enter a pairing code first.' });
      return;
    }
    if (!url) return;
    setBusy(machine.environmentId);
    setStatus(null);
    try {
      await api.pair({ mode: 'direct', url, code: value, environmentId: machine.environmentId });
      paired(await api.setupMap().catch(() => null), machine.label);
    } catch (err) {
      if (alive.current) setStatus({ tone: 'warn', text: errorText(err, 'Pairing did not finish. Check the code and try again.') });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  // Machines the setup map adds below the step's own: anything not already a row, and never this device twice.
  // A map read before `discover` turned off is stale, so it shows nothing then.
  const shown = discover ? map : null;
  const known = new Set(envs.map((env) => env.id));
  const thisDevice = shown?.machines.find((m) => m.source === 'this_device');
  const extras = (shown?.machines ?? []).filter((m) => !known.has(m.environmentId) && !(m.source === 'this_device' && known.has('local')));
  if (envs.length === 0 && !shown) return null;
  return (
    <div className="onb-machines" data-onb-machines>
      <div className="onb-machines-head">
        <span className="onb-float-title">Your T3 machines</span>
        <span className="onb-machines-tools">
          {live && (
            <span className="onb-pill" data-tone={live.ok ? 'ok' : undefined} data-onb-live>
              {live.text}
            </span>
          )}
          {!readOnly && discover && (
            <button type="button" className="onb-btn" data-size="xs" data-onb-scan-tailnet disabled={scanning} onClick={() => void scan()}>
              {scanning ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Radar aria-hidden="true" />}
              {scanning ? 'Looking…' : 'Look on my tailnet'}
            </button>
          )}
        </span>
      </div>
      {envs.map((env) => {
        const included = !selection.excluded.includes(env.id);
        const body = (
          <>
            <span className="min-w-0">
              <strong>
                <span className="onb-live-dot" data-off={!env.online || undefined} aria-hidden="true" />
                <span className="truncate">{env.label}</span>
              </strong>
              <span className="onb-machine-sub">{env.detail}</span>
            </span>
            {included && env.online && <Check aria-hidden="true" />}
          </>
        );
        const id = env.id === 'local' ? thisDevice?.environmentId ?? env.id : env.id;
        return (
          <div key={env.id} className="onb-machine" data-onb-machine={id}>
            {env.id === 'local' ? (
              <div className="onb-machine-row" data-onb-env={env.id}>
                {body}
              </div>
            ) : (
              <button
                type="button"
                className="onb-machine-row onb-machine-toggle"
                data-onb-env={env.id}
                aria-pressed={included}
                aria-label={`${env.label}, ${included ? 'included' : 'left out'}`}
                onClick={() => onSelect?.(toggleEnvironment(selection, env.id))}
              >
                {body}
              </button>
            )}
            {env.routes.length > 0 && (
              <span className="onb-machine-routes" role="group" aria-label={`Route to ${env.label}`}>
                {env.routes.map((route) => (
                  <button
                    key={route}
                    type="button"
                    className="onb-route"
                    data-onb-route={`${env.id}:${route}`}
                    aria-pressed={routeFor(selection, env) === route}
                    aria-label={`${env.label} over ${ROUTE_LABELS[route]}`}
                    onClick={() => onSelect?.(chooseRoute(selection, env, route))}
                  >
                    {ROUTE_PILLS[route]}
                  </button>
                ))}
              </span>
            )}
          </div>
        );
      })}
      {extras.map((machine) => {
        const address = pairingAddress(machine);
        const canPair = !readOnly && !machine.paired && machine.source !== 'this_device';
        return (
          <div key={machine.environmentId} className="onb-machine" data-onb-machine={machine.environmentId}>
            <div className="onb-machine-row">
              <span className="min-w-0">
                <strong>
                  <span className="onb-live-dot" data-off={machine.online !== true || undefined} aria-hidden="true" />
                  <span className="truncate">{machine.label}</span>
                </strong>
                <span className="onb-machine-sub">
                  {machineSource(machine)} · {onlineText(machine.online)}
                </span>
              </span>
              {machine.paired && <Check aria-label="Paired" />}
              {canPair && machine.pairThroughT3 && (
                <button type="button" className="onb-btn" data-size="xs" data-onb-pair-linked={machine.environmentId}
                  disabled={busy !== null} onClick={() => void pairLinked(machine)}>
                  <Link2 aria-hidden="true" /> Pair
                </button>
              )}
              {canPair && !machine.pairThroughT3 && address && codeFor !== machine.environmentId && (
                <button type="button" className="onb-link" data-onb-pair-code={machine.environmentId}
                  onClick={() => { setCodeFor(machine.environmentId); setCode(''); setStatus(null); }}>
                  Pair with code
                </button>
              )}
            </div>
            {machine.routes.length > 0 && (
              <span className="onb-machine-routes" aria-label={`Routes to ${machine.label}`}>
                {machine.routes.map((route) => (
                  <span key={route.kind + (route.origin ?? '')} className="onb-pill" data-onb-machine-route={route.kind}>
                    {ROUTE_LABELS[route.kind]}
                  </span>
                ))}
              </span>
            )}
            {codeFor === machine.environmentId && address && (
              <>
                <div className="onb-pair-row">
                  <input
                    className="onb-input"
                    data-onb-machine-code
                    aria-label={`Pairing code for ${machine.label}`}
                    placeholder="Pairing code from its T3"
                    value={code}
                    maxLength={512}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => setCode(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void pairWithCode(machine);
                      }
                    }}
                  />
                  <button type="button" className="onb-btn" data-size="xs" data-onb-machine-code-submit
                    disabled={busy !== null} onClick={() => void pairWithCode(machine)}>
                    <Link2 aria-hidden="true" /> Pair
                  </button>
                </div>
                <span className="onb-note">In that machine's T3, open Settings, Sharing & access, and create a pairing code.</span>
              </>
            )}
          </div>
        );
      })}
      {status && (
        <p className="onb-status" data-tone={status.tone} role="status" data-onb-machines-status>
          {status.tone === 'ok' ? <Check aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
          {status.text}
        </p>
      )}
    </div>
  );
}
