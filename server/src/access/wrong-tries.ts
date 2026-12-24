import { isIP } from 'node:net';
import { hash } from './sign-ins.js';
import { isHere, loopback, type Asked } from './where-from.js';

const MINUTE_MS = 60_000;
const FROM_ONE = 10;
const FROM_ALL = 100;

/** Whom a wrong try counts for, and how many a minute each of them has. */
function countsFor(req: Asked): [who: string, most: number][] {
  if (isHere(req)) return [['here', FROM_ONE]];
  // The last address is the one the proxy saw. Those before it are what the visitor wrote.
  const last = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim();
  const named = isIP(last) ? last : null;
  const connected = req.socket.remoteAddress ?? '';
  if (loopback(connected)) return [[named ?? 'a proxy', FROM_ONE]];
  // A proxy on another computer cannot be told from a visitor who writes such a name himself. So the
  // people behind it are told apart, and all the names from one address have a limit together.
  return named ? [[`${named} through ${connected}`, FROM_ONE], [`anybody through ${connected}`, FROM_ALL]] : [[connected, FROM_ONE]];
}

/**
 * Wrong codes and tokens in the minute that runs. Ten from one visitor close the way for them, and a
 * hundred from all of them for everybody but a person at the computer itself, who has a count of
 * their own. So a stranger can use up what strangers have and never keeps the owner out. The same
 * wrong one again is no new guess: a script with an old token keeps none of the others out.
 */
export class WrongTries {
  private minute = 0;
  private readonly tried = new Map<string, Set<string>>();

  /** `forAll` is whether the hundred of all visitors counts too. */
  constructor(private readonly forAll: boolean) {}

  closed(req: Asked): boolean {
    this.turn();
    return this.counts(req).some(([who, most]) => (this.tried.get(who)?.size ?? 0) >= most);
  }

  add(req: Asked, wrong: string): void {
    this.turn();
    for (const [who] of this.counts(req)) this.tried.set(who, (this.tried.get(who) ?? new Set()).add(hash(wrong)));
  }

  private counts(req: Asked): [who: string, most: number][] {
    const own = countsFor(req);
    return this.forAll && !isHere(req) ? [...own, ['all strangers', FROM_ALL]] : own;
  }

  private turn(): void {
    const minute = Math.floor(Date.now() / MINUTE_MS);
    if (minute === this.minute) return;
    this.minute = minute;
    this.tried.clear();
  }
}
