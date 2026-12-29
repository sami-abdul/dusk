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

/**
 * Who a browser was let in as: what let it in, and which one. What it leaves behind, such as its
 * alerts, keeps this mark, so the same rule can be asked about it again.
 */
export interface LetInAs {
  kind: 'computer' | 'tailscale' | 'token' | 'session';
  /** The ID Tailscale gave the device, the fingerprint of the token, or the ID of the sign-in. Nothing for this computer. */
  value: string;
}
export const THIS_COMPUTER: LetInAs = { kind: 'computer', value: '' };
/** What `computerOf` calls the computer that Dusk runs on. */
export const THIS_COMPUTER_NAME = 'this';

/** The headers a proxy added. With any of them a request came from elsewhere, whatever address it asks for. */
export const proxyHeaders = (headers: IncomingHttpHeaders): string[] => Object.keys(headers).filter((name) => FROM_A_PROXY.test(name));

const NOBODY: TailnetPeople = { self: new Set(), people: new Map(), owner: null };

/** How long ago that was. A time still to come means the clock was set back, so nothing kept from then counts. */
const since = (at: number): number => {
  const passed = Date.now() - at;
  return passed < 0 ? Infinity : passed;
};

export interface Visitor {
  /** Who the request is let in as, on a copy that has no access token. Null for a stranger. */
  as: LetInAs | null;
  /** The Tailscale login the request came with, as Tailscale itself has it. */
  login: string | null;
  /** Tailscale did not answer, so nobody can say now whose device it is. */
  unsure?: true;
}
const STRANGER: Visitor = { as: null, login: null };

export class OwnDevices {
  /** Tailscale's last answer. Null until it was asked. */
  private known: { at: number; tailnet: TailnetPeople } | null = null;
  /** There was no `tailscale` command at the last look. */
  private gone = false;
  private asking: Promise<void> | null = null;
  private askedAt = -Infinity;
  private readonly named: ReadonlySet<string>;

  /** `named` are the Tailscale logins of other people the owner lets in. */
  constructor(named: readonly string[], private readonly ask: () => Promise<TailnetPeople | 'missing' | null> = tailnetPeople) {
    this.named = new Set(named.map((login) => login.trim().toLowerCase()).filter(Boolean));
  }

  /** `toThisComputer` is whether the request asks for a loopback address. */
  async visitor(headers: IncomingHttpHeaders, toThisComputer: boolean): Promise<Visitor> {
    const passedOn = proxyHeaders(headers);
    if (!passedOn.length) return toThisComputer ? { as: THIS_COMPUTER, login: null } : STRANGER;
    // Serve writes this header itself, with the one address the request came from.
    const address = headers['x-forwarded-for'];
    if (typeof address !== 'string' || !isIP(address) || !passedOn.every((name) => FROM_SERVE.test(name))) {
      return STRANGER;
    }
    const found = this.look(address);
    if (found.as && this.age() < FRESH_MS) return found;
    await this.refresh();
    const asked = this.look(address);
    // A request with headers of Tailscale's own came through it. When its command is not there all the
    // same, as while Tailscale is updated, nobody can say now whose device that is.
    const updating = this.gone && passedOn.some((name) => name.startsWith('tailscale-'));
    return asked.as || (this.age() < FRESH_MS && !updating) ? asked : { ...asked, unsure: true };
  }

  /** Whether a device that was let in still is, by Tailscale's last answer. Null until it was asked. */
  still(device: string): boolean | null {
    return this.known && [...this.known.tailnet.people.values()].some((person) => person.device === device && this.lets(person));
  }

  /** Asks Tailscale again, unless its last answer is new. */
  async recheck(): Promise<void> {
    if (this.age() >= FRESH_MS) await this.refresh();
  }

  private lets(person: { id: number; login: string }): boolean {
    return person.id === this.known?.tailnet.owner || this.named.has(person.login.toLowerCase());
  }

  private age(): number {
    return since(this.known?.at ?? -Infinity);
  }

  private look(address: string): Visitor {
    if (this.known?.tailnet.self.has(address)) return { as: THIS_COMPUTER, login: null };
    const person = this.known?.tailnet.people.get(address);
    if (!person) return STRANGER;
    return { as: this.lets(person) ? { kind: 'tailscale', value: person.device } : null, login: person.login || null };
  }

  private refresh(): Promise<void> {
    if (this.asking) return this.asking;
    if (since(this.askedAt) < RETRY_MS) return Promise.resolve();
    this.asking = this.ask().then((tailnet) => {
      this.askedAt = Date.now();
      this.gone = tailnet === 'missing';
      if (tailnet && tailnet !== 'missing') this.known = { at: this.askedAt, tailnet };
      // Without Tailscale on this computer nobody comes through it, and that is an answer. Its silence is none.
      else if (this.age() >= KEEP_MS) this.known = { at: tailnet ? this.askedAt : -Infinity, tailnet: NOBODY };
    }).finally(() => { this.asking = null; });
    return this.asking;
  }
}
