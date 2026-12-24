import { execFile } from 'node:child_process';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { isFile } from './files.js';

/**
 * Tailscale, which only some hosts have. Dusk reads `tailscale status --json` to find the user's
 * other machines, when the user asks it to look, and to learn whose device a request came from, when
 * one came over the tailnet. Without the command it finds nothing and says nothing. Whether Tailscale
 * is on here is read from the network interfaces, with no command.
 */

/** The addresses Tailscale gives a device: one of each kind. Nothing else uses the IPv6 ones. */
const tailscales = new BlockList();
tailscales.addSubnet('100.64.0.0', 10);
tailscales.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

/**
 * This device's own addresses in Tailscale, none while Tailscale is off. Linux and Windows name the
 * interface after Tailscale, and keep it with an address of its own while Tailscale is off. A Mac calls
 * every tunnel `utunN`, so there it is the tunnel that holds one of Tailscale's own IPv6 addresses. A
 * network card never counts: anyone on the local network can hand it such an address.
 */
export function tailscaleAddresses(interfaces = os.networkInterfaces()): Set<string> {
  const out = new Set<string>();
  for (const [name, addresses = []] of Object.entries(interfaces)) {
    const own = addresses.filter(({ address }) => tailscales.check(address, isIPv4(address) ? 'ipv4' : 'ipv6'));
    const tunnel = /^utun\d+$/.test(name) || addresses.every((a) => a.mac === '00:00:00:00:00:00');
    if (/^tailscale/i.test(name) || (tunnel && own.some(({ address }) => !isIPv4(address)))) {
      for (const { address } of own) out.add(address);
    }
  }
  return out;
}

/** Where the command lives on the usual installs. `TAILSCALE_BIN` names another, such as in tests. */
const KNOWN = ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];

export function tailscaleBin(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.TAILSCALE_BIN !== undefined) return isFile(env.TAILSCALE_BIN) ? env.TAILSCALE_BIN : null;
  for (const dir of (env.PATH ?? '').split(':')) {
    // A folder without its full path would be one in the folder the server runs in.
    if (isAbsolute(dir) && isFile(dir + '/tailscale')) return dir + '/tailscale';
  }
  return KNOWN.find((bin) => isFile(bin)) ?? null;
}

/** An online machine on the user's tailnet, cut to what a T3 scan needs. */
export interface TailnetPeer {
  /** The machine's MagicDNS name, such as `box.example.ts.net`, without the trailing dot. */
  dnsName: string | null;
  /** Its first Tailscale IPv4 address. */
  ip: string | null;
  hostName: string;
}

const peer = z.object({
  HostName: z.string().max(200).catch(''),
  DNSName: z.string().max(300).catch(''),
  TailscaleIPs: z.array(z.string()).max(8).catch([]),
  Online: z.boolean().catch(false),
});
const status = z.object({ Peer: z.record(z.string(), z.unknown()).nullish() });

/** The online peers in a `tailscale status --json` answer. Anything else in it is not read. */
export function parseTailnetPeers(raw: unknown): TailnetPeer[] {
  const parsed = status.safeParse(raw);
  if (!parsed.success) return [];
  const out: TailnetPeer[] = [];
  for (const entry of Object.values(parsed.data.Peer ?? {})) {
    const p = peer.safeParse(entry);
    if (!p.success || !p.data.Online) continue;
    const name = p.data.DNSName.replace(/\.$/, '').toLowerCase();
    // Mullvad exit nodes show as hundreds of online peers and run no T3: they would fill the cap below.
    if (name.endsWith('.mullvad.ts.net')) continue;
    const dnsName = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(name) ? name : null;
    const ip = p.data.TailscaleIPs.find((value) => isIPv4(value)) ?? null;
    if (!dnsName && !ip) continue;
    out.push({ dnsName, ip, hostName: p.data.HostName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80) });
    if (out.length === 64) break;
  }
  return out;
}

/** The JSON a `tailscale` command answers with. Undefined when Tailscale is missing, stopped or slow. */
export async function askTailscale(args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<unknown> {
  const bin = tailscaleBin(env);
  if (!bin) return undefined;
  try {
    const { stdout } = await promisify(execFile)(bin, args, {
      timeout: 5000, maxBuffer: 32 * 1024 * 1024, signal,
      // On a Mac the command can be the app itself, which opens its window unless a terminal starts it.
      env: { ...env, TAILSCALE_BE_CLI: '1' },
    });
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

/** The tailnet's online peers, or none when Tailscale is missing, stopped or slow. */
export async function tailnetPeers(signal: AbortSignal, env: NodeJS.ProcessEnv = process.env): Promise<TailnetPeer[]> {
  return parseTailnetPeers(await askTailscale(['status', '--json'], env, signal));
}

/** Who is behind each address of the tailnet, as this machine's own Tailscale has it. */
export interface TailnetPeople {
  /** This machine's own addresses. */
  self: ReadonlySet<string>;
  /**
   * The person behind each address, and Tailscale's own ID of the device, which no other device ever
   * gets. A tagged device belongs to nobody and is left out.
   */
  people: ReadonlyMap<string, { id: number; login: string; device: string }>;
  /** The person this machine belongs to, or null when that is not one person. */
  owner: number | null;
}

const device = z.object({
  ID: z.string().min(1),
  UserID: z.number().int().positive(),
  TailscaleIPs: z.array(z.string()).max(8),
  Tags: z.array(z.string()).nullish(),
  /** Set for a guest: somebody outside the tailnet with whom this machine was shared. */
  ShareeNode: z.boolean().nullish(),
});
const everybody = z.object({
  Self: device,
  Peer: z.record(z.string(), z.unknown()).nullish(),
  User: z.record(z.string(), z.object({ LoginName: z.string().max(320) }).catch({ LoginName: '' })).nullish(),
  CurrentTailnet: z.object({ Name: z.string() }).nullish().catch(null),
});

/** The people in a `tailscale status --json` answer, or null when it does not name this machine. */
export function parseTailnetPeople(raw: unknown): TailnetPeople | null {
  const parsed = everybody.safeParse(raw);
  if (!parsed.success) return null;
  const { Self, Peer, User, CurrentTailnet } = parsed.data;
  const loginOf = (id: number) => User?.[id]?.LoginName ?? '';
  const people = new Map<string, { id: number; login: string; device: string }>();
  const ids = new Set<number>();
  for (const entry of Object.values(Peer ?? {})) {
    const peer = device.safeParse(entry);
    if (!peer.success || peer.data.Tags?.length) continue;
    const id = peer.data.UserID;
    if (!peer.data.ShareeNode) ids.add(id);
    for (const ip of peer.data.TailscaleIPs) people.set(ip, { id, login: loginOf(id), device: peer.data.ID });
  }
  // A tagged machine belongs to nobody. It counts as the one person's here, guests aside, only when the
  // tailnet is named after them, because Tailscale lists just the devices that this machine may see.
  const [one, another] = ids;
  const name = CurrentTailnet?.Name.toLowerCase();
  const theirs = one && !another && name && loginOf(one).toLowerCase() === name;
  const owner = Self.Tags?.length ? (theirs ? one : null) : Self.UserID;
  return { self: new Set(Self.TailscaleIPs), people, owner };
}

/** Whose devices are on the tailnet, or null when Tailscale is stopped or slow. */
export async function tailnetPeople(env: NodeJS.ProcessEnv = process.env): Promise<TailnetPeople | 'missing' | null> {
  return tailscaleBin(env) ? parseTailnetPeople(await askTailscale(['status', '--json'], env)) : 'missing';
}
