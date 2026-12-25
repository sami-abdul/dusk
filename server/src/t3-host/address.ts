import { lookup } from 'node:dns';
import { BlockList, connect, isIPv4, type LookupFunction, type Socket } from 'node:net';
import { BRAND } from '@dusk/shared/brand';
import { T3_ON_THE_WEB } from '@dusk/shared/types';
import { tailscaleAddresses } from '../adapters/tailscale.js';
import { HostError, pairingCredential, Unencrypted, type PairRequest, type RouteKind } from './types.js';

/*
 * Which addresses are routes to a T3, and how a connection to one is opened. Every address comes
 * from T3 or from a link the user pasted, and is checked here before anything is sent to it.
 */

export type Target = {
  origin: string;
  kind: RouteKind;
  /** Plain http the user allowed on any network, so its connection is not held to Tailscale. */
  insecure?: true;
  /** Plain http on a home network, because the person said yes to this one address. */
  unencrypted?: true;
};
const lan = new BlockList();
lan.addSubnet('10.0.0.0', 8);
lan.addSubnet('172.16.0.0', 12);
lan.addSubnet('192.168.0.0', 16);
const tailscale = new BlockList();
tailscale.addSubnet('100.64.0.0', 10);
const reserved = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) reserved.addSubnet(ip, bits);
reserved.addAddress('168.63.129.16');
reserved.addAddress('100.100.100.100');

function allowed(kind: RouteKind, ip: string) {
  if (!isIPv4(ip)) return false;
  if (kind === 'local') return ip === '127.0.0.1';
  if (reserved.check(ip)) return false;
  if (kind === 'lan') return lan.check(ip);
  if (kind === 'tailscale') return tailscale.check(ip);
  return !lan.check(ip) && !tailscale.check(ip);
}

const invalid = () => new HostError(
  `That is not a T3 address ${BRAND.name} can use. Copy the address, or a new pairing link, from T3 on that machine.`);
const notALink = () => new HostError(
  'That is not a T3 pairing link. In T3 on that machine, open Settings, Sharing & access, create a pairing link and paste all of it.');
export const badCode = () => new HostError('That pairing code is not complete. Copy it again from T3 on that machine.');
const plaintext = () => new Unencrypted(
  'Use an https, Tailscale or T3 Connect address. Plain http on a local network would show the code to others on it.');

/**
 * T3 Connect's address of one machine: `prod-`, hexadecimal digits and T3's relay domain, matched
 * whole, so a look-alike such as `prod-0a1b.t3coderelay.com.example.net` is never one. T3's own
 * services, under `t3.codes`, are not machines.
 */
const CONNECT_HOST = /^prod-[0-9a-f]{1,58}\.t3coderelay\.com$/;

/**
 * The route an address is, read from its whole host name: a `*.ts.net` name or a 100.64.0.0/10
 * address is Tailscale, a private address or a bare or `.local` name is LAN, and the loopback is
 * this device. Null for any other, which this app never connects to.
 */
export function routeKindOf(address: string): RouteKind | null {
  let host: string;
  try {
    host = new URL(address).hostname;
  } catch {
    return null;
  }
  if (host === 'localhost' || host === '127.0.0.1') return 'local';
  if (isIPv4(host)) return tailscale.check(host) ? 'tailscale' : lan.check(host) ? 'lan' : null;
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || host.includes('..')) return null;
  if (host.endsWith('.ts.net')) return 'tailscale';
  if (CONNECT_HOST.test(host)) return 't3_connect';
  return host.endsWith('.local') || !host.includes('.') ? 'lan' : null;
}

/**
 * Checks an address for a route. A pairing code, a session and the socket never cross a network in
 * the clear: T3 Connect and LAN addresses must be https, and plain http on Tailscale is used only
 * over this device's own Tailscale, which `socketOptions` checks on each connection.
 * `allowInsecureLan` allows plain http on either network, and `unencrypted`, the person's yes to this
 * one address, on a LAN alone.
 */
export function target(raw: string, kind?: RouteKind, allowInsecureLan = false, unencrypted?: true): Target {
  if (!/^https?:\/\/[^/?#\\\s@]+\/?$/i.test(raw)) throw invalid();
  const url = new URL(raw);
  const route = routeKindOf(raw);
  if (!route || (kind && kind !== route)) throw invalid();
  if (url.port && Number(url.port) < 1024) throw invalid();
  if (isIPv4(url.hostname) && !allowed(route, url.hostname)) throw invalid();
  const plain = url.protocol === 'http:' && route !== 'local';
  if (route === 't3_connect' && (plain || url.port)) throw invalid();
  const agreed = plain && route === 'lan' && unencrypted;
  if (plain && route === 'lan' && !allowInsecureLan && !agreed) throw plaintext();
  return { origin: url.origin, kind: route, ...(plain && allowInsecureLan ? { insecure: true as const } : {}), ...(agreed ? { unencrypted } : {}) };
}

/** The addresses T3 gave that this app can use, each once, in their given order. The loopback of another machine is none. */
export function usableTargets(addresses: readonly string[], allowInsecureLan = false): Target[] {
  const out: Target[] = [];
  for (const address of addresses.slice(0, 32)) {
    try {
      const to = target(new URL(address).origin, undefined, allowInsecureLan);
      if (to.kind !== 'local' && !out.some((o) => o.origin === to.origin)) out.push(to);
    } catch {
      // Not an address this app can use.
    }
  }
  return out;
}

// Validate DNS answers inside connect(), on every attempt, without a second DNS resolution.
export function safeLookup(kind: RouteKind): LookupFunction {
  return (hostname, _opts, done) => {
    lookup(hostname, { family: 4 }, (error, ip) => {
      if (error || !allowed(kind, ip)) return done(error ?? invalid(), '', 4);
      done(null, ip, 4);
    });
  };
}

/** Tailscale does not run on this device, and the address is on it. */
export const TAILSCALE_OFF = 'That address is on Tailscale, which does not run on this device. Turn it on or install it, then try again.';

/**
 * A plain http connection to a Tailscale address. It is private only inside Tailscale: with
 * Tailscale off, the same address could be any computer's on the local network. So once it is open,
 * and before anything is sent, its own address must be one of this device's Tailscale interface.
 * Node holds what is written to a socket until every earlier `connect` listener has run.
 */
function overTailscale(to: Target): Socket {
  const { hostname, port } = new URL(to.origin);
  const socket = connect({ host: hostname, port: Number(port || 80), family: 4, lookup: safeLookup('tailscale') });
  socket.once('connect', () => {
    if (!tailscaleAddresses().has(socket.localAddress ?? '')) socket.destroy(new HostError(TAILSCALE_OFF, 503));
  });
  return socket;
}

/** How a request or a WebSocket connects to an address, with the checks its route needs. */
export function socketOptions(to: Target): { family: 4; lookup: LookupFunction; createConnection?: () => Socket } {
  const guarded = to.kind === 'tailscale' && !to.insecure && to.origin.startsWith('http:');
  return { family: 4, lookup: safeLookup(to.kind), ...(guarded ? { createConnection: () => overTailscale(to) } : {}) };
}

/** Where T3's hosted pairing page runs, for released and nightly builds. Its links name the machine in `host`. */
const HOSTED_PAGES = [T3_ON_THE_WEB, 'https://nightly.app.t3.codes'];

/** The machine's address and the code in a pairing link T3 made, as T3's own pages read one. */
function readLink(raw: string): { url: string; code: string } {
  if (/[\s\\]/.test(raw)) throw notALink();
  let link: URL;
  try {
    link = new URL(raw);
    if (/^t3code(?:-[a-z]+)?:$/.test(link.protocol) && link.host === 'pair' && !link.pathname) {
      link = new URL(link.searchParams.get('pairingUrl') ?? '');
    }
  } catch {
    throw notALink();
  }
  const tokens = [...new URLSearchParams(link.hash.slice(1)).getAll('token'), ...link.searchParams.getAll('token')];
  if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password ||
      !['/pair', '/pair/', '/'].includes(link.pathname) || tokens.length !== 1 || !pairingCredential.safeParse(tokens[0]).success) {
    throw notALink();
  }
  return { url: HOSTED_PAGES.includes(link.origin) ? link.searchParams.get('host') ?? '' : link.origin, code: tokens[0] };
}

export function directTarget(input: Extract<PairRequest, { mode: 'direct' }>, allowInsecureLan = false) {
  if (input.link && (input.code || input.url)) throw invalid();
  const { url, code } = input.link ? readLink(input.link) : input;
  if (!url || !code) throw invalid();
  const credential = pairingCredential.safeParse(code);
  if (!credential.success) throw badCode();
  return { target: target(url, input.route, allowInsecureLan, input.unencrypted), credential: credential.data };
}
