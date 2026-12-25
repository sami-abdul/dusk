import type { EnvironmentView, LinkedEnvironment, MachineConnection, SetupMap, SetupMapMachine } from '@dusk/shared/types';
import type { TailnetPeer } from '../adapters/tailscale.js';
import { target, type Target } from './address.js';
import { describe } from './transport.js';
import type { RouteKind } from './types.js';

/*
 * Setup's map of the user's T3 machines, built from what this app can reach without T3's secrets:
 * this device, the machines paired here, the machines their T3 links to, and T3 servers found on the
 * tailnet when the user asks. T3's own environment list stays in the T3 desktop app, encrypted, and
 * is never read.
 */

/** T3's own port. */
export const T3_PORT = 3773;

/** How long a tailnet scan waits for one address to answer. */
export const TAILNET_PROBE_MS = 2500;

/** A T3 server a scan found. */
export interface FoundServer {
  environmentId: string;
  label: string;
  origin: string;
  kind: RouteKind;
}

/** The addresses a tailnet peer's T3 may answer on, best first. T3 without Tailscale Serve answers plain http alone. */
export function tailnetOrigins(peer: TailnetPeer, allowInsecureLan = false): string[] {
  const out: string[] = [];
  if (peer.dnsName) out.push('https://' + peer.dnsName, 'https://' + peer.dnsName + ':' + T3_PORT, 'http://' + peer.dnsName + ':' + T3_PORT);
  if (allowInsecureLan && peer.ip) out.push('http://' + peer.ip + ':' + T3_PORT);
  return out;
}

type Probe = (to: Target, signal: AbortSignal) => Promise<{ environmentId: string; label: string }>;

/**
 * Asks each tailnet peer for T3's public descriptor, which carries no secret, and keeps the first
 * address of each that answers. At most eight peers are asked at once, each for a few seconds.
 */
export async function scanTailnet(
  peers: readonly TailnetPeer[], signal: AbortSignal,
  options: { allowInsecureLan?: boolean; probe?: Probe; timeoutMs?: number } = {},
): Promise<FoundServer[]> {
  const probe: Probe = options.probe ?? (async (to, abort) => {
    const info = await describe(to, abort);
    return { environmentId: info.environmentId, label: info.label };
  });
  const found = new Map<string, FoundServer & { order: number }>();
  const queue = peers.map((peer, order) => ({ peer, order }));
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { peer, order } = next;
      for (const origin of tailnetOrigins(peer, options.allowInsecureLan)) {
        if (signal.aborted) return;
        try {
          const abort = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? TAILNET_PROBE_MS)]);
          const info = await probe(target(origin, 'tailscale', options.allowInsecureLan), abort);
          if (!found.has(info.environmentId)) {
            found.set(info.environmentId, { environmentId: info.environmentId, label: info.label || peer.hostName, origin, kind: 'tailscale', order });
          }
          break;
        } catch {
          // No T3 on this address.
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, worker));
  // In the tailnet's own order, whichever peer answered first.
  return [...found.values()].sort((a, b) => a.order - b.order).map(({ order: _order, ...server }) => server);
}

/**
 * The map: this device first, then the machines its T3 links to in T3's own order, connected or not,
 * so no row moves when one connects. Then the other paired machines, the machines only another
 * machine's T3 links to, and what the last scan found, each once.
 */
export function buildSetupMap(input: {
  /** This device, for as long as it is not paired. */
  here: { environmentId: string; label: string; connection: MachineConnection; disconnected?: boolean; opening?: boolean };
  machines: readonly EnvironmentView[];
  /** Every machine this device's T3 links to, in its order, and those of them that are not paired. */
  linkOrder: readonly string[];
  links: readonly LinkedEnvironment[];
  /** Machines a press was made for that T3 lists no longer. */
  pressed: readonly { environmentId: string; label: string; connection: MachineConnection }[];
  found: readonly FoundServer[];
  /** The state of a machine only a pairing link connects. */
  elsewhere: MachineConnection;
  scannedAt: string | null;
  looking: boolean;
  tailscale: boolean;
  t3: SetupMap['t3'];
}): SetupMap {
  const out = new Map<string, SetupMapMachine>();
  const add = (machine: SetupMapMachine) => { if (!out.has(machine.environmentId)) out.set(machine.environmentId, machine); };
  const local = input.machines.find((m) => m.thisDevice);
  add({
    environmentId: local?.id ?? input.here.environmentId, label: local?.name ?? input.here.label,
    source: 'this_device', paired: Boolean(local), connection: local?.connection ?? input.here.connection,
    routes: [{ kind: 'local', origin: null }],
    ...(!local && input.here.disconnected ? { disconnected: true } : {}),
    ...(!local && input.here.opening ? { opening: true } : {}),
  });
  const paired = new Map(input.machines.filter((m) => !m.thisDevice).map((m) => [m.id, m]));
  const addPaired = (m: EnvironmentView) => add({
    environmentId: m.id, label: m.name, source: 'paired', paired: true, connection: m.connection,
    routes: m.routes.map((r) => ({ kind: r.kind, origin: r.origin })),
  });
  const addLinked = (link: LinkedEnvironment, via?: string) => add({
    environmentId: link.environmentId, label: link.label, source: 'linked', paired: false, connection: link.connection,
    routes: link.routeHints.map(({ kind, origin }) => ({ kind, origin })), ...(via ? { via } : {}),
  });
  for (const id of input.linkOrder) {
    const machine = paired.get(id);
    const link = input.links.find((l) => l.environmentId === id);
    if (machine) addPaired(machine);
    else if (link) addLinked(link);
  }
  for (const m of input.pressed) add({ ...m, source: 'linked', paired: false, routes: [] });
  for (const m of paired.values()) addPaired(m);
  for (const m of input.machines) if (!m.thisDevice) for (const link of m.linkedEnvironments) addLinked(link, m.name);
  // A press on a machine that is listed already uses the addresses T3 gave alone, so what the scan found is no route of it.
  for (const { environmentId, label, kind, origin } of input.found) {
    add({ environmentId, label, source: 'tailnet', paired: false, connection: input.elsewhere, routes: [{ kind, origin }] });
  }
  const { scannedAt, looking, tailscale, t3 } = input;
  return { machines: [...out.values()], scannedAt, looking, tailscale, t3 };
}
