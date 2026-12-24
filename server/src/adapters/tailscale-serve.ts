import { spawn } from 'node:child_process';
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
  /** One does, at least at some path, and is open to the whole internet. The command ends that. */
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

/** As a terminal takes it. */
const quoted = (text: string) => (/[^\w./-]/.test(text) ? `'${text.replaceAll("'", `'\\''`)}'` : text);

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
  const found: { port: number; at: string; open: boolean }[] = [];
  for (const { TCP, Web } of parts) {
    for (const [at, { HTTPS }] of Object.entries(TCP ?? {})) if (!HTTPS) taken.add(Number(at));
    for (const [hostAndPort, { Handlers }] of Object.entries(Web ?? {})) {
      const cut = hostAndPort.lastIndexOf(':');
      const httpsPort = Number(hostAndPort.slice(cut + 1));
      const all = Object.entries(Handlers ?? {});
      const own = all.filter(([, { Proxy }]) => leadsHere(Proxy, port)).map(([at]) => at);
      if (own.length < all.length) taken.add(httpsPort);
      const https = parts.some((one) => one.TCP?.[httpsPort]?.HTTPS);
      if (!own.length || !https || hostAndPort.slice(0, cut).toLowerCase() !== name) continue;
      const open = parts.some((one) => one.AllowFunnel?.[hostAndPort]);
      const at = own.includes('/') ? '/' : own[0];
      // No phone can use one that leads here at some path only, but it is an address in use.
      if (at !== '/') taken.add(httpsPort);
      if (at === '/' || open) found.push({ port: httpsPort, at, open });
    }
  }
  found.sort((a, b) => a.port - b.port);
  const lead = (httpsPort: number) => ['serve', '--bg', ...(httpsPort === 443 ? [] : [`--https=${httpsPort}`]), String(port)];
  // One on the internet comes first, also beside a private one. Both have the same name, and a copy that
  // answers to it does so at every port.
  const open = found.find((one) => one.open);
  if (open) {
    // Something else may be open to the internet at the same port, and stays so. Only this copy's place on it goes.
    const end = taken.has(open.port) ? ['funnel', `--https=${open.port}`, `--set-path=${quoted(open.at)}`, 'off'] : lead(open.port);
    return { state: 'public', command: [tool, ...end].join(' ') };
  }
  if (found.length) return { state: 'served', addresses: found.map((one) => `https://${name}${one.port === 443 ? '' : `:${one.port}`}`) };
  // Never a port where something else answers, because the command would take its place or close it.
  let free = 443;
  while (taken.has(free)) free = Math.max(8443, free + 1);
  const args = lead(free);
  return { state: 'nowhere', command: [tool, ...args].join(' '), args, httpsPort: free };
}

/** The command as a terminal finds it. The one inside a Mac app needs its whole path. */
const typed = (bin: string) => (path.basename(bin) === 'tailscale' ? 'tailscale' : quoted(bin));

/** Dusk looks at no more than this many ports for a free one. Where all of them answer, something takes every connection. */
const MOST_USED = 20;

/** Whether a program answers at this port of the computer's own Tailscale address. Tailscale would take its place there. */
export async function answersAt(httpsPort: number, addresses: readonly string[]): Promise<boolean> {
  const own = new Set(Object.values(os.networkInterfaces()).flatMap((all) => (all ?? []).map(({ address }) => address)));
  const here = addresses.filter((address) => own.has(address));
  // Tailscale can run without a network interface. It then leads its address to the ports of 127.0.0.1.
  const tries = (here.length ? here : ['127.0.0.1']).map((host) => new Promise<boolean>((resolve) => {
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
  private running: { end: () => void; answer: Promise<SetUp> } | null = null;
  private stopped = false;
  /** The page where somebody has to allow https, as long as the command waits for that. */
  page: string | null = null;
  /** Why the last press led nothing here, in Tailscale's own words. They can come long after the press was answered. */
  refused: string | null = null;

  start(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<SetUp> {
    if (this.running) return this.running.answer;
    const bin = tailscaleBin(env);
    if (!bin || this.stopped) return Promise.resolve({ is: 'refused', words: '' });
    this.refused = null;
    let tell!: (answer: SetUp) => void;
    const answer = new Promise<SetUp>((resolve) => { tell = resolve; });
    let said = '';
    // Its own process group, and nobody there to answer a question of its own.
    const child = spawn(bin, args, { env: { ...env, TAILSCALE_BE_CLI: '1' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const finish = (well: boolean) => {
      if (this.running !== run) return;
      clearTimeout(limit);
      const { page } = this;
      this.running = this.page = null;
      // What it said up to the page is no refusal. That somebody has to allow https is told already.
      const words = plainWords(page ? said.slice(said.indexOf(page) + page.length) : said);
      if (!well && (words || !page)) this.refused = words;
      // It can also end well with nothing done, and say what is missing.
      tell(well ? { is: 'done', words: /^available /im.test(said) ? '' : words } : { is: 'refused', words });
    };
    const end = () => {
      // The command can be a script that started the real program, which would go on and hold the pipes open.
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group has gone.
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(false);
    };
    let limit = setTimeout(end, ANSWERS_WITHIN_MS);
    const hear = (part: string) => {
      said = (said + part).slice(0, 8_000);
      // The page stands on a line of its own. So does the address, once it is set up.
      const page = this.page ? null : PAGE.exec(said)?.[1];
      if (!page || /^available /im.test(said)) return;
      this.page = page;
      clearTimeout(limit);
      limit = setTimeout(end, WAITS_MS);
      tell({ is: 'asks', page });
    };
    // Without a file handle left on the computer there is nothing to hear from it.
    for (const pipe of [child.stdout, child.stderr]) pipe?.setEncoding('utf8').on('data', hear);
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
    const run = { end, answer };
    this.running = run;
    return answer;
  }

  /** Ends the command that runs, with everything it started, and starts none any more. */
  stop(): void {
    this.stopped = true;
    this.running?.end();
  }
}

/** What a command said, as sentences on one line and without what steers a terminal. */
const plainWords = (said: string) => said
  .replace(/\u001b\[[\d;]*m/g, '')
  .split(/[\u0000-\u001f\u007f]+/)
  .map((line) => line.trim())
  // It says that once https is allowed, and goes on.
  .filter((line) => line && line !== 'Success.')
  .map((line) => (/[.:;!?]$/.test(line) ? line : `${line}.`))
  .join(' ')
  .replace(/^error:\s*/i, '')
  .slice(0, 400);
