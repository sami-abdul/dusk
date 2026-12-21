import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ConnectPoll, ConnectSignIn, EnvironmentList, EnvironmentPatch, PairRequest, T3McpBridge,
} from '@dusk/shared';
import { connectorsApi } from '@/lib/connectors-api';
import { environmentsApi, statusLabel } from '@/lib/environments-api';
import type { ConnectSignInHandler, ConnectSignInSession, DirectPairRequest } from './ConnectT3Step';
import { emptyMapSelection, type MapSelection } from './environments';
import type { LocalMachine, OnboardingEnvironment, OnboardingMode, T3McpSummary } from './onboarding-types';

/*
 * Setup's live sources: the machines from Connections (Phase 2) for the connect screen, and the
 * T3 servers from Connectors (Phase 4) for the tools screen. Nothing here changes a machine until
 * the operator opens the app at the end of a first run; a preview only reads.
 */

/** How long a T3 Connect sign-in may wait for the operator before it gives up. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/**
 * Machines for the map. This device, as the server marks it, is shown on its own, so it is left out
 * here. Another T3 reached over this device's loopback is listed like any other machine.
 */
export function toOnboardingEnvironments(list: Pick<EnvironmentList, 'environments'>): OnboardingEnvironment[] {
  const out: OnboardingEnvironment[] = [];
  for (const machine of list.environments) {
    if (machine.thisDevice) continue;
    const routes = machine.routes.map((route) => route.kind);
    if (routes.length === 0) continue;
    const pick = [machine.activeRoute, machine.preferredRoute].find((kind) => kind !== null && routes.includes(kind));
    out.push({
      id: machine.id,
      label: machine.name,
      detail: statusLabel[machine.status],
      routes,
      activeRoute: pick ?? routes[0],
      online: machine.enabled && machine.status === 'online',
    });
  }
  return out;
}

/** This device as Connections lists it, or null when it is not paired yet. */
export function toLocalMachine(list: Pick<EnvironmentList, 'environments'>): LocalMachine | null {
  const machine = list.environments.find((m) => m.thisDevice);
  return machine ? { name: machine.name, status: machine.status } : null;
}

/** T3 servers offered for reuse. Servers T3 reports as unavailable are not offered. */
export function toT3McpSummaries(bridge: T3McpBridge): T3McpSummary[] {
  if (!bridge.available) return [];
  return bridge.servers
    .filter((server) => server.status !== 'unavailable')
    .map((server) => ({
      id: server.name,
      label: server.name,
      detail: server.enabled
        ? 'Already reused'
        : server.capabilities.length > 0
          ? server.capabilities.join(', ')
          : server.endpointSummary || 'In T3',
    }));
}

/**
 * The changes the map asks for, one patch per machine: a machine left out is turned off, and a
 * route picked over the machine's own becomes its preferred route. Sample machines and this
 * device are never patched.
 */
export function selectionPatches(
  selection: MapSelection,
  machines: readonly OnboardingEnvironment[]
): { id: string; patch: EnvironmentPatch }[] {
  const out: { id: string; patch: EnvironmentPatch }[] = [];
  for (const machine of machines) {
    const patch: EnvironmentPatch = {};
    if (selection.excluded.includes(machine.id)) patch.enabled = false;
    const route = selection.routes[machine.id];
    if (route && route !== machine.activeRoute && machine.routes.includes(route)) patch.preferredRoute = route;
    if (Object.keys(patch).length > 0) out.push({ id: machine.id, patch });
  }
  return out;
}

export function directPairRequest(request: DirectPairRequest): PairRequest {
  return request.kind === 'link'
    ? { mode: 'direct', link: request.value }
    : { mode: 'direct', url: request.url, code: request.value };
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Sign-in cancelled', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Sign-in cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface ConnectSignInApi {
  start: () => Promise<ConnectSignIn>;
  poll: (flowId: string) => Promise<ConnectPoll>;
  pair: (input: PairRequest) => Promise<unknown>;
}

/**
 * T3 Connect's device-code sign-in, then one pairing. The server ends a sign-in after its first
 * pairing, so each sign-in links one machine: the first one this app does not have yet.
 */
export async function runConnectSignIn(
  api: ConnectSignInApi,
  linkedIds: ReadonlySet<string>,
  session: ConnectSignInSession,
  now: () => number = Date.now
): Promise<string> {
  const flow = await api.start();
  session.onPrompt({ userCode: flow.userCode, verificationUrl: flow.verificationUrl });
  const deadline = now() + SIGN_IN_TIMEOUT_MS;
  let delay = flow.retryMs;
  for (;;) {
    await wait(delay, session.signal);
    const result = await api.poll(flow.flowId);
    if (result.machines) {
      const next = result.machines.find((machine) => !linkedIds.has(machine.environmentId));
      if (!next) return 'Signed in. Every machine on this T3 Connect account is already linked.';
      await api.pair({ mode: 'connect', flowId: flow.flowId, environmentId: next.environmentId });
      return `Paired ${next.label}.`;
    }
    if (now() >= deadline) throw new Error('Sign-in timed out. Try again.');
    delay = result.retryMs ?? flow.retryMs;
  }
}

export interface OnboardingSources {
  /** Other machines, or undefined while loading or when a preview should show its samples. */
  environments?: OnboardingEnvironment[];
  /** T3 servers, or undefined while loading or when a preview should show its samples. */
  t3Mcps?: T3McpSummary[];
  /**
   * The map's choices. They live here, not on the connect screen, so leaving the screen and coming
   * back shows the choices that will be applied. A preview keeps them too and applies none.
   */
  selection: MapSelection;
  onEnvironmentsChange: (selection: MapSelection) => void;
  onSignInT3Connect?: ConnectSignInHandler;
  onDirectPair?: (request: DirectPairRequest) => Promise<string>;
  /** False when this server has no T3 Connect client ID. Undefined while loading. */
  connectAvailable?: boolean;
  /** This device in Connections, null when it is not paired, undefined while loading. */
  thisDevice?: LocalMachine | null;
  /** The server's word that the T3 on this computer is another profile than this inbox's. */
  profileMessage?: string | null;
  /** Pairs this device with its own T3. Only a first run has it. */
  onConnectLocal?: () => Promise<string>;
  /** Applies the map's choices after a first run is committed. Resolves with a problem, or null. */
  applyChoices: () => Promise<string | null>;
}

/** How soon setup reads the machine list again while a machine is still connecting. */
export const LIST_RECHECK_MS = 2_000;

/** Loads the live sources while setup is open, and keeps the map's choices until setup ends. */
export function useOnboardingSources(mode: OnboardingMode | null): OnboardingSources {
  const [list, setList] = useState<EnvironmentList | null>(null);
  const [bridge, setBridge] = useState<T3McpBridge | null>(null);
  const [selection, setSelection] = useState<MapSelection>(emptyMapSelection);
  // The latest choices for applyChoices, which runs before the next render.
  const selectionRef = useRef<MapSelection>(emptyMapSelection);
  // Whether the setup that was opened last may change machines. Only a first run may.
  const appliesRef = useRef(false);
  const machinesRef = useRef<OnboardingEnvironment[]>([]);
  const listRef = useRef<EnvironmentList | null>(null);
  listRef.current = list;

  const refresh = useCallback(async () => {
    try {
      const next = await environmentsApi.list();
      setList(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!mode) return;
    let cancelled = false;
    selectionRef.current = emptyMapSelection;
    setSelection(emptyMapSelection);
    appliesRef.current = mode === 'first-run';
    environmentsApi.list().then((next) => !cancelled && setList(next), () => undefined);
    connectorsApi.getOverview().then((next) => !cancelled && setBridge(next.t3Bridge), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [mode]);

  // A machine still connecting changes on its own: read the list again until none is, so the map
  // and this device's state keep up with the import screen.
  const connecting = Boolean(mode && list?.environments.some((machine) => machine.enabled && machine.status === 'connecting'));
  useEffect(() => {
    if (!connecting) return;
    const timer = setInterval(() => void refresh(), LIST_RECHECK_MS);
    return () => clearInterval(timer);
  }, [connecting, refresh]);

  const machines = useMemo(() => (list ? toOnboardingEnvironments(list) : null), [list]);
  machinesRef.current = machines ?? [];
  const servers = useMemo(() => (bridge ? toT3McpSummaries(bridge) : null), [bridge]);
  const firstRun = mode === 'first-run';

  const onEnvironmentsChange = useCallback((next: MapSelection) => {
    selectionRef.current = next;
    setSelection(next);
  }, []);

  const onSignInT3Connect = useCallback<ConnectSignInHandler>(
    async (session) => {
      const current = listRef.current ?? (await refresh());
      if (current && !current.connectAvailable) {
        throw new Error('T3 Connect is not set up on this server. Pair a machine directly instead.');
      }
      const linked = new Set(current?.environments.map((machine) => machine.id) ?? []);
      try {
        return await runConnectSignIn(environmentsApi, linked, session);
      } finally {
        if (!session.signal.aborted) await refresh();
      }
    },
    [refresh]
  );

  const onDirectPair = useCallback(
    async (request: DirectPairRequest) => {
      const { environment } = await environmentsApi.pair(directPairRequest(request));
      await refresh();
      return `Paired ${environment.name}.`;
    },
    [refresh]
  );

  const onConnectLocal = useCallback(async () => {
    // The list may not have loaded when the step is left, and each pairing adds a client in T3:
    // a device the server already lists is not paired again.
    const latest = await refresh();
    const listed = latest ? toLocalMachine(latest) : null;
    if (listed) return `Connected ${listed.name}.`;
    const { environment } = await environmentsApi.pair({ mode: 'local' });
    await refresh();
    return `Connected ${environment.name}.`;
  }, [refresh]);

  const applyChoices = useCallback(async () => {
    const patches = appliesRef.current ? selectionPatches(selectionRef.current, machinesRef.current) : [];
    selectionRef.current = emptyMapSelection;
    setSelection(emptyMapSelection);
    const failed: string[] = [];
    for (const { id, patch } of patches) {
      try {
        await environmentsApi.patch(id, patch);
      } catch {
        failed.push(machinesRef.current.find((machine) => machine.id === id)?.label ?? id);
      }
    }
    return failed.length > 0 ? `Could not update ${failed.join(', ')}. Change it in Settings, Connections.` : null;
  }, []);

  // A preview with nothing real to show keeps its samples, so it still shows several machines.
  function showLive<T>(items: T[] | null): T[] | undefined {
    return items && (firstRun || items.length > 0) ? items : undefined;
  }
  return {
    environments: showLive(machines),
    t3Mcps: showLive(servers),
    selection,
    onEnvironmentsChange,
    onSignInT3Connect: firstRun ? onSignInT3Connect : undefined,
    onDirectPair: firstRun ? onDirectPair : undefined,
    connectAvailable: list?.connectAvailable,
    thisDevice: list ? toLocalMachine(list) : undefined,
    profileMessage: list?.profile?.message ?? null,
    onConnectLocal: firstRun ? onConnectLocal : undefined,
    applyChoices,
  };
}
