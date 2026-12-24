import type { PhoneCodeResponse } from '@dusk/shared/types';
import { servedAt, ServeSetUp, type ServedAt } from '../adapters/tailscale-serve.js';
import { askerStillIn } from './asker.js';

/** A visitor who asks for a name nobody knows makes Dusk ask Tailscale no more often than this. */
const RETRY_MS = 5_000;
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;
type ForPhone = { address: string } | { missing: NonNullable<PhoneCodeResponse['missing']> };

/** Names of the computer itself, or of all its addresses at once. A phone can open none of them. */
const nowhere = (host: string) => LOOPBACK.test(host) || host.endsWith('.localhost') || host === '0.0.0.0' || host === '[::]';

/** An address that Tailscale carries. */
const byTailscale = (url: URL) => url.protocol === 'https:' && url.hostname.endsWith('.ts.net');

const bare = (hostname: string) => hostname.toLowerCase().replace(/^\[|\]$/g, '');
const webAddress = (text: string): URL | null => {
  try {
    const url = new URL(text);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
};

/**
 * The addresses this copy answers to, and the one a phone can open. The address that Tailscale leads
 * here is found by asking Tailscale, and never stored: a name the computer had before is forgotten
 * with the next answer.
 */
export class OwnAddress {
  /** Hosts and origins that requests may name. Read by reference, since what Tailscale says can change them. */
  readonly hosts: Set<string>;
  readonly origins: Set<string>;
  /** Those of the settings, which stay. */
  private readonly set: { hosts: ReadonlySet<string>; origins: ReadonlySet<string> };
  private readonly inSettings: URL | null;
  private found: URL[] = [];
  private asking: Promise<ServedAt> | null = null;
  private askedAt = -Infinity;
  private readonly serve = new ServeSetUp();
  /** The last press. The next one waits for it. */
  private pressed: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly port: number,
    configured: string,
    /** Other pages of the person's own, such as the ones of `pnpm dev`. */
    origins: readonly string[] = [],
    private readonly ask: (port: number) => Promise<ServedAt> = servedAt
  ) {
    const url = webAddress(configured);
    this.inSettings = url && !nowhere(url.hostname) ? url : null;
    this.hosts = new Set(['127.0.0.1', 'localhost', '::1', ...(url ? [bare(url.hostname)] : [])]);
    this.origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(url ? [url.origin] : []), ...origins]);
    this.set = { hosts: new Set(this.hosts), origins: new Set(this.origins) };
  }

  /** Whether a request may name this host. */
  answersTo(host: string): Promise<boolean> {
    return this.knows(this.hosts, host, host);
  }

  /** Whether a request may come from a page of this origin. */
  isOwnPage(origin: string): Promise<boolean> {
    return this.knows(this.origins, origin, webAddress(origin)?.hostname ?? '');
  }

  /** Tailscale is asked about a name or a port of its own that is not known yet. */
  private async knows(known: ReadonlySet<string>, asked: string, host: string): Promise<boolean> {
    if (known.has(asked)) return true;
    if (!host.endsWith('.ts.net')) return false;
    const since = Date.now() - this.askedAt;
    if (this.asking || since < 0 || since >= RETRY_MS) await this.look();
    return known.has(asked);
  }

  /** Where a phone opens this copy, or what is missing. Asks Tailscale each time. */
  async forPhone(): Promise<ForPhone> {
    const set = this.inSettings;
    const carried = set !== null && byTailscale(set);
    if (set?.protocol === 'https:' && !carried) return { address: set.origin };
    const served = await this.look();
    if (served.state === 'served') {
      // Somebody did what Tailscale refused before.
      this.serve.refused = null;
      return { address: served.addresses[0] };
    }
    // An answer of Tailscale's counts more than the settings, whose address may be old, off or open to
    // the whole internet. Where it is not on this computer, another one may carry it here.
    const silent = served.state === 'missing' || served.state === 'silent';
    if (set && (!carried || silent)) return { address: set.origin };
    switch (served.state) {
      case 'missing': return { missing: { problem: 'tailscale', command: null } };
      case 'offline':
      case 'silent': return { missing: { problem: 'connection', command: null } };
      case 'nowhere': return { missing: this.forward(served.command) };
      case 'public': return { missing: { problem: 'private', command: served.command } };
    }
  }

  /**
   * What to do while no address leads here. What came of the last press counts until the next one, on
   * every screen: the page where https has to be allowed, or why Tailscale said no.
   */
  private forward(command: string): NonNullable<PhoneCodeResponse['missing']> {
    const { page, refused } = this.serve;
    if (refused === null) return { problem: 'forward', command, ...(page && { allowAt: page }) };
    // Where Tailscale takes such orders only from an administrator, its own words say so.
    return { problem: 'forward', command: `${/\bsudo\b/.test(refused) ? 'sudo ' : ''}${command}`, refused };
  }

  /**
   * Has Tailscale lead an address here with the command the screen shows, when it leads none here yet.
   * Never one that is open to the internet, and never in place of something else. Then the same as
   * `forPhone`, with what Tailscale said when it did not do it.
   */
  setUp(): Promise<ForPhone> {
    // One after the other, or the second would see the port the first just took as used and set up another.
    const own = this.pressed.then(() => this.setUpNow());
    this.pressed = own.catch(() => {});
    return own;
  }

  private async setUpNow(): Promise<ForPhone> {
    // Where the settings name an address without Tailscale, a phone uses that one, and nothing is missing.
    if (this.inSettings && !byTailscale(this.inSettings)) return this.forPhone();
    // A question from before this press may be older than what the last one did.
    await this.asking;
    const before = await this.look();
    const came = before.state === 'nowhere' && askerStillIn() ? await this.serve.start(before.args) : null;
    // A question that somebody asked while the command ran may miss what it did.
    await this.asking;
    const now = await this.forPhone();
    if (!came || !('missing' in now) || now.missing.problem !== 'forward' || now.missing.refused !== undefined) return now;
    if (came.is === 'asks') return { missing: { ...now.missing, allowAt: came.page } };
    // It ended well and led nothing here all the same.
    this.serve.refused = came.words;
    return { missing: this.forward(now.missing.command ?? '') };
  }

  /** Ends a command that still waits for a person. */
  close(): void {
    this.serve.stop();
  }

  private look(): Promise<ServedAt> {
    this.asking ??= this.ask(this.port).then((served) => {
      this.askedAt = Date.now();
      // Without an answer the last one stands: nothing comes through Tailscale while it is away.
      if (served.state !== 'offline' && served.state !== 'silent') this.keep(served.state === 'served' ? served.addresses.map((one) => new URL(one)) : []);
      return served;
    }).finally(() => { this.asking = null; });
    return this.asking;
  }

  /** Answers to these addresses, and no more to the ones Tailscale named before. */
  private keep(next: URL[]): void {
    for (const { hostname, origin } of this.found) {
      if (!this.set.hosts.has(hostname)) this.hosts.delete(hostname);
      if (!this.set.origins.has(origin)) this.origins.delete(origin);
    }
    this.found = next;
    for (const { hostname, origin } of next) {
      this.hosts.add(hostname);
      this.origins.add(origin);
    }
  }
}
