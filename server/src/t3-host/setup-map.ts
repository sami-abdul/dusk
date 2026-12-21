import { BlockList, isIPv4 } from 'node:net';
import WebSocket from 'ws';
import { z } from 'zod';
import type { EnvironmentView, SetupMap, SetupMapMachine, SetupMapRoute } from '@dusk/shared/types';
import type { TailnetPeer } from '../adapters/tailscale.js';
import { authorization, describe, requestJson, safeLookup, socketUrl, type Target } from './transport.js';
import { HostError, pairingCredential, type AuthSession, type RouteKind } from './types.js';

/*
 * Setup's map of the user's T3 machines, built from what Dusk can reach without T3's secrets: this
 * device, the machines paired here, the machines their T3 links to, and T3 servers found on the
 * tailnet when the user asks. T3's own environment list stays in the T3 desktop app, encrypted, and
 * is never read.
 */

/** T3's own port. */
export const T3_PORT = 3773;

/** How long a tailnet scan waits for one address to answer. */
export const TAILNET_PROBE_MS = 2500;

const tailnet = new BlockList();
tailnet.addSubnet('100.64.0.0', 10);
const lan = new BlockList();
lan.addSubnet('10.0.0.0', 8);
lan.addSubnet('172.16.0.0', 12);
lan.addSubnet('192.168.0.0', 16);

/**
 * The kind of route an address is, read from its host: a `*.ts.net` host or a 100.64.0.0/10 address
 * is Tailscale, a `*.t3.codes` host is T3 Connect, a private address or a `.local` or bare host name
 * is LAN, and the loopback is this device. Null for anything else.
 */
export function routeKindOf(address: string): RouteKind | null {
  let host: string;
  try {
    host = new URL(address).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === 'localhost' || host === '127.0.0.1') return 'local';
  if (host.endsWith('.ts.net') || (isIPv4(host) && tailnet.check(host))) return 'tailscale';
  if (host.endsWith('.t3.codes')) return 't3_connect';
  if (isIPv4(host)) return lan.check(host) ? 'lan' : null;
  if (host.endsWith('.local') || /^[a-z0-9-]+$/.test(host)) return 'lan';
  return null;
}

/** A T3 server a scan found. */
export interface FoundServer {
  environmentId: string;
  label: string;
  origin: string;
  kind: RouteKind;
}

/** The addresses a tailnet peer's T3 may answer on, best first. */
export function tailnetOrigins(peer: TailnetPeer, allowInsecureLan = false): string[] {
  const out: string[] = [];
  if (peer.dnsName) out.push('https://' + peer.dnsName, 'https://' + peer.dnsName + ':' + T3_PORT);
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
          const info = await probe({ origin, kind: 'tailscale' }, abort);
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

function routesOf(origins: readonly (string | null)[]): SetupMapRoute[] {
  const out: SetupMapRoute[] = [];
  for (const origin of origins) {
    const kind = origin ? routeKindOf(origin) : 'local';
    if (kind && !out.some((r) => r.origin === origin)) out.push({ kind, origin });
  }
  return out;
}

/**
 * The map: this device first, then paired machines, then the machines their T3 links to, then
 * what the last scan found, each environment once. A machine this device's T3 links to can be
 * paired through T3 with no code.
 */
export function buildSetupMap(input: {
  thisDeviceId: string;
  thisDeviceName: string;
  machines: readonly EnvironmentView[];
  found: readonly FoundServer[];
  scannedAt: string | null;
}): SetupMap {
  const out = new Map<string, SetupMapMachine>();
  const local = input.machines.find((m) => m.thisDevice);
  out.set(input.thisDeviceId, {
    environmentId: local?.id ?? input.thisDeviceId,
    label: local?.name ?? input.thisDeviceName,
    source: 'this_device',
    paired: Boolean(local),
    online: local ? local.status === 'online' || local.status === 'compatibility' : null,
    routes: [{ kind: 'local', origin: null }],
  });
  for (const m of input.machines) {
    if (m.thisDevice || out.has(m.id)) continue;
    out.set(m.id, {
      environmentId: m.id, label: m.name, source: 'paired', paired: true,
      online: m.enabled && m.status === 'online',
      routes: m.routes.map((r) => ({ kind: r.kind, origin: r.origin })),
    });
  }
  // This device's links first, so a machine it links to keeps its Pair button even when another
  // paired machine, listed earlier, links to it too.
  const linking = [...input.machines].sort((a, b) => Number(b.thisDevice) - Number(a.thisDevice));
  for (const m of linking) {
    for (const link of m.linkedEnvironments) {
      if (out.has(link.environmentId)) continue;
      out.set(link.environmentId, {
        environmentId: link.environmentId, label: link.label, source: 'linked', paired: false,
        online: link.status === 'reachable' ? true : link.status === 'unknown' ? null : false,
        routes: routesOf(link.routeHints.map((h) => h.origin)),
        via: m.thisDevice ? undefined : m.name,
        pairThroughT3: m.thisDevice || undefined,
      });
    }
  }
  for (const f of input.found) {
    const known = out.get(f.environmentId);
    if (known) {
      if (!known.routes.some((r) => r.origin === f.origin)) known.routes.push({ kind: f.kind, origin: f.origin });
      if (!known.paired) known.online = true;
      continue;
    }
    out.set(f.environmentId, {
      environmentId: f.environmentId, label: f.label, source: 'tailnet', paired: false, online: true,
      routes: [{ kind: f.kind, origin: f.origin }],
    });
  }
  return { machines: [...out.values()], scannedAt: input.scannedAt };
}

const exit = z.object({ _tag: z.string(), requestId: z.string().optional(), exit: z.object({ _tag: z.string(), value: z.unknown() }).optional() });

/**
 * One request over a socket of its own, closed as soon as T3 answers. Used for a session that Dusk
 * does not keep, such as the one that asks T3 to pair a linked machine.
 */
export async function callOnce(
  to: Target, session: AuthSession, environmentId: string, tag: string, payload: object, signal: AbortSignal,
): Promise<unknown> {
  const url = await socketUrl(to, session, signal, environmentId);
  // A T3 that does not know the method answers with a frame that closes the socket, or a defect.
  const unknown = () => new HostError('T3 on this device cannot pair machines this way. Update T3, or pair with a code from that machine instead.', 409);
  return new Promise((resolve, reject) => {
    let opened = false;
    const socket = new WebSocket(url, {
      handshakeTimeout: 6000, maxPayload: 1024 * 1024, perMessageDeflate: false,
      followRedirects: false, lookup: safeLookup(to.kind), family: 4,
    });
    const done = (error: Error | null, value?: unknown) => {
      signal.removeEventListener('abort', onAbort);
      socket.terminate();
      if (error) reject(error);
      else resolve(value);
    };
    const onAbort = () => done(new HostError('T3 did not answer in time.', 504));
    signal.addEventListener('abort', onAbort, { once: true });
    socket.on('error', () => done(new HostError('Could not reach T3 on this device.', 502)));
    socket.on('close', () => done(opened ? unknown() : new HostError('Could not reach T3 on this device.', 502)));
    socket.on('open', () => {
      opened = true;
      socket.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] }));
    });
    socket.on('message', (data) => {
      const frame = exit.safeParse((() => { try { return JSON.parse(data.toString()); } catch { return null; } })());
      if (!frame.success) return;
      if (frame.data._tag === 'Ping') { socket.send(JSON.stringify({ _tag: 'Pong' })); return; }
      if (frame.data._tag === 'Defect') { done(unknown()); return; }
      if (frame.data._tag !== 'Exit' || frame.data.requestId !== '1') return;
      if (frame.data.exit?._tag === 'Success') done(null, frame.data.exit.value);
      else done(null, { refused: true, cause: frame.data.exit?.value });
    });
  });
}

const pairClientAnswer = z.discriminatedUnion('type', [
  z.object({ type: z.literal('credential'), environmentId: z.string(), urls: z.array(z.string()).max(32), credential: pairingCredential }),
  z.object({ type: z.literal('unsupported'), reason: z.string().max(40) }),
]);

/** Why T3 could not pair a client with a linked machine, in words a newcomer can act on. */
const UNSUPPORTED: Record<string, string> = {
  link_access: 'T3 links to this machine with access too narrow to pair it from here.',
  version: 'That machine runs a T3 too old to pair this way.',
  refused: 'That machine refused to pair through T3.',
  unreachable: 'T3 cannot reach that machine right now.',
};
const PAIR_WITH_CODE = ' Pair it with a code from its T3 instead: Settings, Sharing & access.';

/**
 * What T3 answered to `peerLinks.pairClient`: a pairing code and the addresses to use it on, or a
 * plain reason it cannot.
 */
export function readPairClient(raw: unknown, environmentId: string): { credential: string; urls: string[] } {
  if (raw && typeof raw === 'object' && 'refused' in raw) {
    throw new HostError('T3 could not pair that machine.' + PAIR_WITH_CODE, 409);
  }
  const answer = pairClientAnswer.safeParse(raw);
  if (!answer.success) throw new HostError('T3 gave an answer this app does not understand.' + PAIR_WITH_CODE, 502);
  if (answer.data.type === 'unsupported') {
    throw new HostError((UNSUPPORTED[answer.data.reason] ?? 'T3 could not pair that machine.') + PAIR_WITH_CODE, 409);
  }
  if (answer.data.environmentId !== environmentId) throw new HostError('Check the selected machine.', 409);
  return { credential: answer.data.credential, urls: answer.data.urls };
}

/**
 * The order a linked machine's addresses are tried in: Tailscale and LAN before T3 Connect. Plain
 * http is left out unless insecure LAN is allowed, since pairing refuses it anyway.
 */
export function pairingOrigins(urls: readonly string[], allowInsecureLan = false): string[] {
  const rank: Record<RouteKind, number> = { local: 9, tailscale: 0, lan: 1, t3_connect: 2 };
  const seen = new Set<string>();
  return urls.flatMap((url) => {
    try {
      const parsed = new URL(url);
      const origin = parsed.origin;
      const kind = routeKindOf(origin);
      if (!kind || kind === 'local' || seen.has(origin)) return [];
      if (parsed.protocol === 'http:' && !allowInsecureLan) return [];
      seen.add(origin);
      return [{ origin, rank: rank[kind] }];
    } catch {
      return [];
    }
  }).sort((a, b) => a.rank - b.rank).map((x) => x.origin);
}

/**
 * Ends a session Dusk does not keep, so it leaves no client that may manage access in T3's Sharing &
 * access list. Best effort: a T3 that refuses or lacks the endpoint keeps it until it expires.
 */
export async function revokeSession(to: Target, session: AuthSession, signal: AbortSignal): Promise<boolean> {
  try {
    const path = '/api/auth/session';
    const status = await requestJson(to, path, signal, { headers: authorization(session, 'GET', to.origin + path) });
    const parsed = z.object({ sessionId: z.string().min(1).max(512) }).safeParse(status.data);
    if (status.status !== 200 || !parsed.success) return false;
    const revoke = '/api/auth/clients/revoke';
    const result = await requestJson(to, revoke, signal, {
      method: 'POST', headers: authorization(session, 'POST', to.origin + revoke), body: { sessionId: parsed.data.sessionId },
    });
    return result.status === 200;
  } catch {
    return false;
  }
}
