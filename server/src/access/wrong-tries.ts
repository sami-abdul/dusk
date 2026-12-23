import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { proxyHeaders } from '../own-devices.js';

const MINUTE_MS = 60_000;
const FROM_ONE = 10;
const FROM_ALL = 100;

/** Somebody at the computer itself: a direct connection from it, not one that a proxy on it passes on. */
const HERE = 'here';
const loopback = (address: string) => /^(?:::ffff:)?127(?:\.\d{1,3}){3}$|^::1$/.test(address);

/** Where a request came from, as far as this computer can know: what connected, or whom a proxy on this computer names. */
export function cameFrom(req: Pick<FastifyRequest, 'headers' | 'socket'>): string {
  const connected = req.socket.remoteAddress ?? '';
  if (!loopback(connected)) return connected;
  if (!proxyHeaders(req.headers).length) return HERE;
  // The last address is the one the proxy saw. Those before it are what the visitor wrote.
  const named = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim();
  return isIP(named) ? named : 'a proxy';
}

/** Whether somebody at the computer itself asks. */
export const isHere = (req: Pick<FastifyRequest, 'headers' | 'socket'>): boolean => cameFrom(req) === HERE;

/** Whether the browser came over https. This server speaks http, so only the proxy in front of it can say. */
export function schemeOf(req: Pick<FastifyRequest, 'headers' | 'socket'>): { https: boolean; claimsHttps: boolean } {
  const claimsHttps = req.headers['x-forwarded-proto'] === 'https';
  return { claimsHttps, https: claimsHttps && loopback(req.socket.remoteAddress ?? '') };
}

/**
 * Wrong codes and tokens in the minute that runs. Ten from one visitor close the way for them, and a
 * hundred from all of them for everybody but a person at the computer itself, who has a count of
 * their own. So a stranger can use up what strangers have and never keeps the owner out.
 */
export class WrongTries {
  private minute = 0;
  private readonly from = new Map<string, number>();
  private strangers = 0;

  /** `forAll` is whether the hundred of all visitors counts too. */
  constructor(private readonly forAll: boolean) {}

  closed(who: string): boolean {
    this.turn();
    return (this.from.get(who) ?? 0) >= FROM_ONE || (this.forAll && who !== HERE && this.strangers >= FROM_ALL);
  }

  add(who: string): void {
    this.turn();
    this.from.set(who, (this.from.get(who) ?? 0) + 1);
    if (who !== HERE) this.strangers += 1;
  }

  private turn(): void {
    const minute = Math.floor(Date.now() / MINUTE_MS);
    if (minute === this.minute) return;
    this.minute = minute;
    this.from.clear();
    this.strangers = 0;
  }
}
