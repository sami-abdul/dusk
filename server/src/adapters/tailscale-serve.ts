import { execFile, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { askTailscale, tailscaleBin } from './tailscale.js';

/**
 * Whether Tailscale on this computer leads an https address to one of its ports, as `tailscale serve`
 * sets it up. Without Tailscale the answer is that it is missing.
 */
export type ServedAt =
  /** `missing`: not on this computer. `offline`: it says that it is stopped or signed out. `silent`: it does not answer. */
  | { state: 'missing' | 'offline' | 'silent' }
  /** Every https address that leads to the port, the best one first. */
  | { state: 'served'; addresses: string[] }
  /** One does, and opens the port to the whole internet. The command ends that. */
  | { state: 'public'; command: string }
  /** No address leads to the port yet. The command sets one up, at an https port that nothing uses. */
  | { state: 'nowhere'; command: string; args: string[]; httpsPort: number };

const web = z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional().catch(undefined) })).nullish() });
const part = z.object({
  TCP: z.record(z.string(), z.object({ HTTPS: z.boolean().optional() })).nullish(),
  Web: z.record(z.string(), web).nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});
/** `Foreground` holds what runs only while a terminal is open. */
const config = part.extend({ Foreground: z.record(z.string(), part).nullish() });
const machine = z.object({
  BackendState: z.literal('Running'),
  Self: z.object({ DNSName: z.string().min(1), TailscaleIPs: z.array(z.string()).catch([]) }),
});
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

/**
 * Reads both answers of the `tailscale` command. `tool` is how a person starts it here, and `used` are
 * ports at which another program answers without Tailscale.
 */
export function parseServed(status: unknown, serve: unknown, port: number, tool = 'tailscale', used: Iterable<number> = []): ServedAt {
  if (notRunning.safeParse(status).success) return { state: 'offline' };
  const here = machine.safeParse(status);
  // Where nothing was ever set up, the answer is empty.
  const read = config.safeParse(serve === null ? {} : serve);
  if (!here.success || !read.success) return { state: 'silent' };
  // Tailscale keeps what was set up for a name the machine had before, and nothing answers there any more.
  const name = here.data.Self.DNSName.replace(/\.$/, '').toLowerCase();
  const parts = [read.data, ...Object.values(read.data.Foreground ?? {})];
  const taken = new Set<number>(used);
  const found: { port: number; open: boolean }[] = [];
  for (const { TCP, Web } of parts) {
    for (const [at, { HTTPS }] of Object.entries(TCP ?? {})) if (!HTTPS) taken.add(Number(at));
    for (const [hostAndPort, { Handlers }] of Object.entries(Web ?? {})) {
      const cut = hostAndPort.lastIndexOf(':');
      const at = Number(hostAndPort.slice(cut + 1));
      if (Object.values(Handlers ?? {}).some(({ Proxy }) => !leadsHere(Proxy, port))) taken.add(at);
      const https = parts.some((one) => one.TCP?.[at]?.HTTPS);
      if (!https || hostAndPort.slice(0, cut).toLowerCase() !== name) continue;
      if (!leadsHere(Handlers?.['/']?.Proxy, port)) {
        // One that leads here at some path only is an address in use too, and may be open to the internet.
        if (Object.keys(Handlers ?? {}).length) taken.add(at);
        continue;
      }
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
  const args = ['serve', '--bg', ...(free === 443 ? [] : [`--https=${free}`]), String(port)];
  const command = [tool, ...args].join(' ');
  return first ? { state: 'public', command } : { state: 'nowhere', command, args, httpsPort: free };
}

/** The command as a terminal finds it. The one inside a Mac app needs its whole path. */
const typed = (bin: string) => (path.basename(bin) === 'tailscale' ? 'tailscale' : /[^\w./-]/.test(bin) ? `'${bin}'` : bin);

/** Dusk looks at no more than this many ports for a free one. Where all of them answer, something takes every connection. */
const MOST_USED = 20;

/** Whether a program answers at this port of the computer's own Tailscale address. Tailscale would take its place there. */
export async function answersAt(httpsPort: number, addresses: readonly string[]): Promise<boolean> {
  const own = new Set(Object.values(os.networkInterfaces()).flatMap((all) => (all ?? []).map(({ address }) => address)));
  const tries = addresses.filter((address) => own.has(address)).map((host) => new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port: httpsPort, timeout: 500 });
    const end = (answers: boolean) => { socket.destroy(); resolve(answers); };
    socket.once('connect', () => end(true)).once('error', () => end(false)).once('timeout', () => end(false));
  }));
  return (await Promise.all(tries)).includes(true);
}

export async function servedAt(port: number, env: NodeJS.ProcessEnv = process.env, answers = answersAt): Promise<ServedAt> {
  const bin = tailscaleBin(env);
  if (!bin) return { state: 'missing' };
  const [status, serve] = await Promise.all([
    askTailscale(['status', '--json', '--peers=false'], env), askTailscale(['serve', 'status', '--json'], env),
  ]);
  const here = machine.safeParse(status);
  // Tailscale itself answers at a port it serves, also for a name the computer had before.
  const its = config.safeParse(serve).data?.TCP;
  const used = new Set<number>();
  for (;;) {
    const served = parseServed(status, serve, port, typed(bin), used);
    if (served.state !== 'nowhere' || !here.success || used.size === MOST_USED) return served;
    if (its?.[served.httpsPort]) return served;
    if (!(await answers(served.httpsPort, here.data.Self.TailscaleIPs))) return served;
    used.add(served.httpsPort);
  }
}

/** What came of a press on the button that sets an address up. */
export type SetUp =
  /** It ended well. The words are empty when it said that the address is there. */
  | { is: 'done'; words: string }
  /** Somebody has to allow https at this page of Tailscale's first. */
  | { is: 'asks'; page: string }
  /** It said no in these words of its own, or nothing at all. */
  | { is: 'refused'; words: string };

/** Tailscale takes no longer than this, unless somebody has to allow something. */
const ANSWERS_WITHIN_MS = 15_000;
/** The command waits this long for a person who has to allow https, and goes on by itself when they did. */
const WAITS_MS = 10 * 60_000;

/** A page to open, other than one of Tailscale's manual. */
const PAGE = /^\s*(https:\/\/(?!(?:www\.)?tailscale\.com\/)\S+)\s*\n/m;

/**
 * Runs the command that leads an address of Tailscale's to a port. One runs at a time, and a press
 * while one waits for a person gets the same answer.
 */
export class ServeSetUp {
  private running: { child: ChildProcess; answer: Promise<SetUp> } | null = null;
  private stopped = false;
  /** The page where somebody has to allow https, as long as the command waits for that. */
  page: string | null = null;

  start(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<SetUp> {
    if (this.running) return this.running.answer;
    const bin = tailscaleBin(env);
    if (!bin || this.stopped) return Promise.resolve({ is: 'refused', words: '' });
    let tell!: (answer: SetUp) => void;
    const answer = new Promise<SetUp>((resolve) => { tell = resolve; });
    let said = '';
    const child = execFile(bin, args, { env: { ...env, TAILSCALE_BE_CLI: '1' } }, (failed) => {
      clearTimeout(limit);
      this.running = null;
      this.page = null;
      // It can also end well with nothing done, and say what is missing.
      tell(failed ? { is: 'refused', words: plainWords(said) } : { is: 'done', words: /^available /im.test(said) ? '' : plainWords(said) });
    });
    let limit = setTimeout(() => child.kill(), ANSWERS_WITHIN_MS);
    const hear = (part: string) => {
      said = (said + part).slice(0, 8_000);
      // The page stands on a line of its own. So does the address, once it is set up.
      const page = this.page ? null : PAGE.exec(said)?.[1];
      if (!page || /^available /im.test(said)) return;
      this.page = page;
      clearTimeout(limit);
      limit = setTimeout(() => child.kill(), WAITS_MS);
      tell({ is: 'asks', page });
    };
    // Without a file handle left on the computer there is nothing to hear from it.
    child.stdout?.on('data', hear);
    child.stderr?.on('data', hear);
    // Nobody is there to answer a question of its own.
    child.stdin?.end();
    this.running = { child, answer };
    return answer;
  }

  /** Ends the command that runs, and starts none any more. */
  stop(): void {
    this.stopped = true;
    this.running?.child.kill();
  }
}

/** What a command said, as sentences on one line and without what steers a terminal. */
const plainWords = (said: string) => said
  .replace(/\u001b\[[\d;]*m/g, '')
  .split(/[\u0000-\u001f\u007f]+/)
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => (/[.:;!?]$/.test(line) ? line : `${line}.`))
  .join(' ')
  .replace(/^error:\s*/i, '')
  .slice(0, 400);
