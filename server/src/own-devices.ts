import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';
import { tailnetPeople, type TailnetPeople } from './adapters/tailscale.js';

/**
 * Who may use a copy that has no access token. Such a copy listens on its own computer only, but
 * another program there, such as Tailscale Serve, can publish it to a whole tailnet or to the internet.
 */

/** Headers that a proxy adds to what it passes on. With one of them, a request did not start here. */
const FROM_A_PROXY = /^(?:x-forwarded(?:-.+)?|x-real-ip|x-client-ip|true-client-ip|x-original-.+|forwarded|via|cdn-loop|cf-.+|tailscale-.+)$/;
/** The ones Tailscale Serve sends for a device of the tailnet. Any other means one more proxy, or Funnel. */
const FROM_SERVE = /^(?:x-forwarded-(?:for|host|proto)|tailscale-(?:user-.+|headers-info|app-capabilities))$/;

/** An answer from Tailscale is used this long before it is asked again. */
const FRESH_MS = 60_000;
/** When Tailscale cannot be asked, its last answer counts this long. */
const KEEP_MS = 60 * 60_000;
/** A stranger's requests make Dusk ask no more often than this. */
const RETRY_MS = 5_000;

/** How long ago that was. A time still to come means the clock was set back, so nothing kept from then counts. */
const since = (at: number): number => {
  const passed = Date.now() - at;
  return passed < 0 ? Infinity : passed;
};

export interface Visitor {
  /** Whether the request may use a copy that has no access token. */
  own: boolean;
  /** The Tailscale login the request came with, as Tailscale itself has it. */
  login: string | null;
}

export class OwnDevices {
  private known: { at: number; tailnet: TailnetPeople } | null = null;
  private asking: Promise<void> | null = null;
  private askedAt = -Infinity;
  private readonly named: ReadonlySet<string>;

  /** `named` are the Tailscale logins of other people the owner lets in. */
  constructor(named: readonly string[], private readonly ask: () => Promise<TailnetPeople | null> = tailnetPeople) {
    this.named = new Set(named.map((login) => login.trim().toLowerCase()).filter(Boolean));
  }

  /** `toThisComputer` is whether the request asks for a loopback address. */
  async visitor(headers: IncomingHttpHeaders, toThisComputer: boolean): Promise<Visitor> {
    const passedOn = Object.keys(headers).filter((name) => FROM_A_PROXY.test(name));
    if (!passedOn.length) return { own: toThisComputer, login: null };
    // Serve writes this header itself, with the one address the request came from.
    const address = headers['x-forwarded-for'];
    if (typeof address !== 'string' || !isIP(address) || !passedOn.every((name) => FROM_SERVE.test(name))) {
      return { own: false, login: null };
    }
    const found = this.look(address);
    if (found.own && this.age() < FRESH_MS) return found;
    await this.refresh();
    return this.look(address);
  }

  private age(): number {
    return since(this.known?.at ?? -Infinity);
  }

  private look(address: string): Visitor {
    if (!this.known || this.age() >= KEEP_MS) return { own: false, login: null };
    const { self, people, owner } = this.known.tailnet;
    if (self.has(address)) return { own: true, login: null };
    const person = people.get(address);
    if (!person) return { own: false, login: null };
    return { own: person.id === owner || this.named.has(person.login.toLowerCase()), login: person.login || null };
  }

  private refresh(): Promise<void> {
    if (this.asking) return this.asking;
    if (since(this.askedAt) < RETRY_MS) return Promise.resolve();
    this.asking = this.ask().then((tailnet) => {
      this.askedAt = Date.now();
      if (tailnet) this.known = { at: this.askedAt, tailnet };
    }).finally(() => { this.asking = null; });
    return this.asking;
  }
}
