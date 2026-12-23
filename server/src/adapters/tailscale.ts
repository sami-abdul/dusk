import { execFile } from 'node:child_process';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { isFile } from './files.js';

/**
 * Tailscale, which only some hosts have. Dusk reads `tailscale status --json` to find the user's
 * other machines, and only when the user asks it to look. Without the command it finds nothing and
 * says nothing. Whether Tailscale is on here is read from the network interfaces, with no command.
 */

/** The addresses Tailscale gives every device beside its `100.x` one. Nothing else uses them. */
const tailscaleV6 = new BlockList();
tailscaleV6.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

/**
 * This device's own addresses on its Tailscale interface, none while Tailscale is off. Linux and
 * Windows name the interface after Tailscale. A Mac calls every tunnel `utunN`, so there it is the
 * tunnel that holds one of Tailscale's own IPv6 addresses. A network card never counts: anyone on
 * the local network can hand it such an address.
 */
export function tailscaleAddresses(interfaces = os.networkInterfaces()): Set<string> {
  const out = new Set<string>();
  for (const [name, addresses = []] of Object.entries(interfaces)) {
    const tunnel = /^utun\d+$/.test(name) || addresses.every((a) => a.mac === '00:00:00:00:00:00');
    if (/^tailscale/i.test(name)
        || (tunnel && addresses.some((a) => a.family === 'IPv6' && tailscaleV6.check(a.address, 'ipv6')))) {
      for (const { address } of addresses) out.add(address);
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

/** The tailnet's online peers, or none when Tailscale is missing, stopped or slow. */
export async function tailnetPeers(signal: AbortSignal, env: NodeJS.ProcessEnv = process.env): Promise<TailnetPeer[]> {
  const bin = tailscaleBin(env);
  if (!bin) return [];
  try {
    const { stdout } = await promisify(execFile)(bin, ['status', '--json'], {
      timeout: 5000, maxBuffer: 4 * 1024 * 1024, signal,
      // On a Mac the command can be the app itself, which opens its window unless a terminal starts it.
      env: { ...env, TAILSCALE_BE_CLI: '1' },
    });
    return parseTailnetPeers(JSON.parse(stdout));
  } catch {
    return [];
  }
}
