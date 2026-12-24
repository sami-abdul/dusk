import path from 'node:path';
import { z } from 'zod';
import { askTailscale, tailscaleBin } from './tailscale.js';

/**
 * Whether Tailscale on this computer leads an https address to one of its ports, as `tailscale serve`
 * sets it up. Dusk only reads this here. Without Tailscale the answer is that it is missing.
 */
export type ServedAt =
  /** `missing`: not on this computer. `offline`: it says that it is stopped or signed out. `silent`: it does not answer. */
  | { state: 'missing' | 'offline' | 'silent' }
  /** Every https address that leads to the port, the best one first. */
  | { state: 'served'; addresses: string[] }
  /** `nowhere`: no address leads to the port yet. `public`: one does, and opens it to the whole internet. */
  | { state: 'nowhere' | 'public'; command: string };

const web = z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional().catch(undefined) })).nullish() });
const part = z.object({
  TCP: z.record(z.string(), z.object({ HTTPS: z.boolean().optional() })).nullish(),
  Web: z.record(z.string(), web).nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});
/** `Foreground` holds what runs only while a terminal is open. */
const config = part.extend({ Foreground: z.record(z.string(), part).nullish() });
const machine = z.object({ BackendState: z.literal('Running'), Self: z.object({ DNSName: z.string().min(1) }) });
const notRunning = z.object({ BackendState: z.string().refine((state) => state !== 'Running') });

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;
function leadsHere(proxy: string | undefined, port: number): boolean {
  if (!proxy) return false;
  try {
    const url = new URL(proxy);
    return url.protocol === 'http:' && LOOPBACK.test(url.hostname) && Number(url.port || 80) === port && url.pathname === '/';
  } catch {
    return false;
  }
}

/** Reads both answers of the `tailscale` command. `tool` is how a person starts it here. */
export function parseServed(status: unknown, serve: unknown, port: number, tool = 'tailscale'): ServedAt {
  if (notRunning.safeParse(status).success) return { state: 'offline' };
  const here = machine.safeParse(status);
  // Where nothing was ever set up, the answer is empty.
  const read = config.safeParse(serve === null ? {} : serve);
  if (!here.success || !read.success) return { state: 'silent' };
  // Tailscale keeps what was set up for a name the machine had before, and nothing answers there any more.
  const name = here.data.Self.DNSName.replace(/\.$/, '').toLowerCase();
  const parts = [read.data, ...Object.values(read.data.Foreground ?? {})];
  const taken = new Set<number>();
  const found: { port: number; open: boolean }[] = [];
  for (const { TCP, Web } of parts) {
    for (const [at, { HTTPS }] of Object.entries(TCP ?? {})) if (!HTTPS) taken.add(Number(at));
    for (const [hostAndPort, { Handlers }] of Object.entries(Web ?? {})) {
      const cut = hostAndPort.lastIndexOf(':');
      const at = Number(hostAndPort.slice(cut + 1));
      if (Object.values(Handlers ?? {}).some(({ Proxy }) => !leadsHere(Proxy, port))) taken.add(at);
      const https = parts.some((one) => one.TCP?.[at]?.HTTPS);
      if (!https || hostAndPort.slice(0, cut).toLowerCase() !== name || !leadsHere(Handlers?.['/']?.Proxy, port)) continue;
      found.push({ port: at, open: parts.some((one) => one.AllowFunnel?.[hostAndPort]) });
    }
  }
  found.sort((a, b) => a.port - b.port);
  const own = found.filter(({ open }) => !open);
  if (own.length) return { state: 'served', addresses: own.map((one) => `https://${name}${one.port === 443 ? '' : `:${one.port}`}`) };
  const [first] = found;
  // Something else is open to the internet at the same port and stays so. Only this copy's place on it goes.
  if (first && taken.has(first.port)) return { state: 'public', command: `${tool} funnel --https=${first.port} --set-path=/ off` };
  // Never a port where something else answers, because the command would take its place or close it.
  let free = first?.port ?? 443;
  while (taken.has(free)) free = Math.max(8443, free + 1);
  const command = `${tool} serve --bg ${free === 443 ? '' : `--https=${free} `}${port}`;
  return { state: found.length ? 'public' : 'nowhere', command };
}

/** The command as a terminal finds it. The one inside a Mac app needs its whole path. */
const typed = (bin: string) => (path.basename(bin) === 'tailscale' ? 'tailscale' : /[^\w./-]/.test(bin) ? `'${bin}'` : bin);

export async function servedAt(port: number, env: NodeJS.ProcessEnv = process.env): Promise<ServedAt> {
  const bin = tailscaleBin(env);
  if (!bin) return { state: 'missing' };
  const [status, serve] = await Promise.all([
    askTailscale(['status', '--json', '--peers=false'], env), askTailscale(['serve', 'status', '--json'], env),
  ]);
  return parseServed(status, serve, port, typed(bin));
}
