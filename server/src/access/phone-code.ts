import crypto from 'node:crypto';
import type { PhoneCodeFate, SignIn } from '@dusk/shared/types';

/** A code works this long. */
const LASTS_MS = 10 * 60_000;
/** A screen that opens shows the code there is, unless it has less than this left. */
const ENOUGH_MS = 2 * 60_000;

// No 0/O, 1/I/L: the code is read off a screen and typed on a phone.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const eightLetters = () => Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
/** What somebody typed, without the spaces, the dash and the small letters they may have used. */
const plain = (typed: string) => typed.toUpperCase().replace(/[\s-]/g, '');

export function sameText(a: string, b: string): boolean {
  const [one, other] = [Buffer.from(a), Buffer.from(b)];
  return one.length === other.length && crypto.timingSafeEqual(one, other);
}

export interface Code {
  id: string;
  /** 32 random bytes, for the link. */
  link: string;
  /** Eight letters, to type. */
  letters: string;
  until: number;
  /** The sign-in it made. */
  usedBy: string | null;
}

/**
 * The code a phone signs in with. There is one at a time, and only in memory: a restart ends it, and
 * the screen that shows it says so.
 */
export class PhoneCode {
  private code: Code | null = null;
  /** What signed in with each code, for a screen that still shows an older one. */
  private readonly used = new Map<string, PhoneCodeFate['usedBy']>();

  /** The code for a screen to show: the one there is while it is unused and lasts, or else a new one. */
  show(): Code {
    const now = Date.now();
    if (this.code && !this.code.usedBy && this.code.until - now >= ENOUGH_MS) return this.code;
    this.code = {
      id: crypto.randomUUID(), link: crypto.randomBytes(32).toString('base64url'), letters: eightLetters(),
      until: now + LASTS_MS, usedBy: null,
    };
    return this.code;
  }

  use(code: Code, { id, device, browser }: Pick<SignIn, 'id' | 'device' | 'browser'>): void {
    code.usedBy = id;
    this.used.set(code.id, { device, browser });
  }

  /** Ends a code that nobody used yet, since whoever was just signed out may have seen it. */
  drop(): void {
    if (!this.code?.usedBy) this.code = null;
  }

  fate(id: string): PhoneCodeFate {
    const code = this.newest;
    return { works: code?.id === id && !code.usedBy, usedBy: this.used.get(id) ?? null };
  }

  /** The code somebody gives, used or not. Null when it is not the newest or too old. */
  find(given: { link?: string; typed?: string }): Code | null {
    const code = this.newest;
    if (!code) return null;
    const right = given.link !== undefined ? sameText(given.link, code.link) : sameText(plain(given.typed ?? ''), code.letters);
    return right ? code : null;
  }

  /** The newest code, used or not. Null once it is too old. */
  private get newest(): Code | null {
    return this.code && this.code.until > Date.now() ? this.code : null;
  }
}
