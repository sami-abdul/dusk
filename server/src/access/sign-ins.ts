import crypto from 'node:crypto';
import type { BrowserKind, DeviceKind, SignIn } from '@dusk/shared/types';
import type { Store } from '../db.js';

/** A sign-in ends when it was not used for this long. */
const LASTS_MS = 90 * 24 * 60 * 60_000;
/** One that is in use moves its end, and that of its cookie, this often. */
const RENEW_MS = 60 * 60_000;

/**
 * A cookie goes to every port of a host, so each copy has a name of its own for it. Two copies on one
 * computer would sign each other out otherwise.
 */
const NAME_KEY = 'sign_in_cookie_name';
/** With this in front, a browser takes a cookie only over https and only from the exact host. */
const HOST_ONLY = '__Host-';

export const hash = (secret: string) => crypto.createHash('sha256').update(secret).digest('hex');
const newSecret = () => crypto.randomBytes(32).toString('base64url');
const iso = (at: number) => new Date(at).toISOString();

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = val;
  }
  return out;
}

/** How a browser reaches this copy, as far as the cookie minds. */
export interface Scheme {
  /** A proxy on this computer says the browser came over https. */
  https: boolean;
  /** Some proxy says so. One on another computer cannot be told from a visitor who wrote the header. */
  claimsHttps: boolean;
}

interface Row {
  id: string;
  device: DeviceKind;
  browser: BrowserKind;
  signed_in_at: string;
  used_at: string;
}

/**
 * The phones and browsers that are signed in. The browser holds a random value and this table its
 * hash, so a copy of the database opens nothing.
 */
export class SignIns {
  private readonly db: Store['db'];
  private readonly name: string;

  /** `madeUnder` is the fingerprint of the access token, or nothing without one. Sign-ins made under another have ended. */
  constructor(store: Pick<Store, 'db' | 'getMeta' | 'setMeta'>, private readonly madeUnder: string) {
    this.db = store.db;
    this.name = store.getMeta(NAME_KEY) ?? `command_inbox_sign_in_${crypto.randomBytes(4).toString('hex')}`;
    store.setMeta(NAME_KEY, this.name);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sign_ins (
        id TEXT PRIMARY KEY,
        secret_hash TEXT NOT NULL UNIQUE,
        try_hash TEXT,
        device TEXT NOT NULL,
        browser TEXT NOT NULL,
        made_under TEXT NOT NULL,
        tailscale_device TEXT,
        signed_in_at TEXT NOT NULL,
        used_at TEXT NOT NULL
      );

      -- Phones that the person signed out. Tailscale alone does not let them in any more.
      CREATE TABLE IF NOT EXISTS signed_out (
        secret_hash TEXT PRIMARY KEY,
        tailscale_device TEXT,
        signed_out_at TEXT NOT NULL
      );
    `);
    this.db.prepare('DELETE FROM sign_ins WHERE made_under <> ? OR used_at < ?').run(madeUnder, this.oldest());
  }

  /** The ID of the sign-in that a request's cookies hold, or null. */
  accepts(cookieHeader: string | undefined): string | null {
    return this.read(cookieHeader)?.id ?? null;
  }

  /** Whether the cookies hold something that once was a sign-in here. When `accepts` finds none, it has ended. */
  brought(cookieHeader: string | undefined): boolean {
    return this.secrets(cookieHeader).length > 0;
  }

  /** Makes a browser drop the cookies it brings, so that none of them outlives its sign-in. */
  drop(cookieHeader: string | undefined): string[] {
    const cookies = parseCookieHeader(cookieHeader);
    return [`${HOST_ONLY}${this.name}`, this.name].filter((name) => cookies[name]).map((name) =>
      `${name}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${name === this.name ? '' : '; Secure'}`);
  }

  /** What the browser is told to keep. It holds the random value and nothing else. */
  cookie(secret: string, { https, claimsHttps }: Scheme): string {
    return `${https ? HOST_ONLY : ''}${this.name}=${secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${LASTS_MS / 1000}${https || claimsHttps ? '; Secure' : ''}`;
  }

  has(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM sign_ins WHERE id = ? AND used_at >= ?').get(id, this.oldest()) !== undefined;
  }

  /**
   * Signs a browser in and gives the value for its cookie. A page that asks again with the name of the
   * same try gets the same sign-in, with a new value, since its first answer may never have arrived.
   */
  make({ device, browser, tryId, instead }: {
    device: DeviceKind; browser: BrowserKind; tryId?: string;
    /** The sign-in this browser had until now. */
    instead: string | null;
  }): { id: string; secret: string; isNew: boolean } {
    const secret = newSecret();
    const now = iso(Date.now());
    const before = this.madeBy(tryId);
    if (before) this.db.prepare('UPDATE sign_ins SET secret_hash = ?, used_at = ? WHERE id = ?').run(hash(secret), now, before);
    const id = before ?? crypto.randomUUID();
    if (!before) {
      this.db.prepare(`INSERT INTO sign_ins (id, secret_hash, try_hash, device, browser, made_under, signed_in_at, used_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, hash(secret), tryId ? hash(tryId) : null, device, browser, this.madeUnder, now, now);
    }
    if (instead && instead !== id) this.db.prepare('DELETE FROM sign_ins WHERE id = ?').run(instead);
    return { id, secret, isNew: !before };
  }

  /** The sign-in that this very try of a page made. */
  madeBy(tryId: string | undefined): string | null {
    if (!tryId) return null;
    const row = this.db.prepare('SELECT id FROM sign_ins WHERE try_hash = ? AND used_at >= ?').get(hash(tryId), this.oldest());
    return row ? String(row.id) : null;
  }

  /** Whether a sign-in was not used for an hour, so that its end should move. */
  isDue(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM sign_ins WHERE id = ? AND used_at < ?').get(id, iso(Date.now() - RENEW_MS)) !== undefined;
  }

  /** Moves the end of a sign-in and gives the cookie that makes the browser keep it as long. */
  renew(id: string, cookieHeader: string | undefined, scheme: Scheme): string[] {
    const kept = this.read(cookieHeader);
    if (kept?.id !== id) return [];
    this.db.prepare('UPDATE sign_ins SET used_at = ? WHERE id = ?').run(iso(Date.now()), id);
    return [this.cookie(kept.secret, scheme)];
  }

  /** Notes the Tailscale device that uses a sign-in, for the day the person signs it out. */
  usedFrom(id: string, tailscaleDevice: string): void {
    const { changes } = this.db.prepare('UPDATE sign_ins SET tailscale_device = ? WHERE id = ? AND tailscale_device IS NOT ?')
      .run(tailscaleDevice, id, tailscaleDevice);
    // One that was signed out before and has a newer sign-in now is let in by Tailscale again too.
    if (changes) {
      this.db.prepare('DELETE FROM signed_out WHERE tailscale_device = ? AND signed_out_at <= (SELECT signed_in_at FROM sign_ins WHERE id = ?)')
        .run(tailscaleDevice, id);
    }
  }

  /** `current` is the one that asks. It comes first, then the one used last. */
  list(current: string | null): SignIn[] {
    const rows = this.db.prepare('SELECT id, device, browser, signed_in_at, used_at FROM sign_ins WHERE used_at >= ? ORDER BY used_at DESC, id')
      .all(this.oldest()) as unknown as Row[];
    return rows
      .map((row) => ({
        id: row.id, device: row.device, browser: row.browser, signedInAt: row.signed_in_at, usedAt: row.used_at, current: row.id === current,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  }

  /** Signs one out for good, and keeps its phone out until it signs in with a new code. */
  end(id: string): Pick<SignIn, 'device' | 'browser'> | null {
    const row = this.db.prepare('SELECT device, browser FROM sign_ins WHERE id = ?').get(id) as unknown as Row | undefined;
    if (!row) return null;
    this.db.prepare('INSERT OR REPLACE INTO signed_out SELECT secret_hash, tailscale_device, ? FROM sign_ins WHERE id = ?')
      .run(iso(Date.now()), id);
    this.db.prepare('DELETE FROM sign_ins WHERE id = ?').run(id);
    return { device: row.device, browser: row.browser };
  }

  /**
   * Whether the person signed out this device, which Tailscale alone would let in. The cookie it still
   * brings gives it away too, when Tailscale did not say until then whose device it was.
   */
  keepsOut(tailscaleDevice: string, cookieHeader?: string): boolean {
    for (const secret of this.secrets(cookieHeader)) {
      this.db.prepare('UPDATE signed_out SET tailscale_device = ? WHERE secret_hash = ?').run(tailscaleDevice, hash(secret));
    }
    return this.db.prepare('SELECT 1 FROM signed_out WHERE tailscale_device = ?').get(tailscaleDevice) !== undefined;
  }

  private read(cookieHeader: string | undefined): { id: string; secret: string } | null {
    for (const secret of this.secrets(cookieHeader)) {
      const row = this.db.prepare('SELECT id FROM sign_ins WHERE secret_hash = ? AND used_at >= ?').get(hash(secret), this.oldest());
      if (row) return { id: String(row.id), secret };
    }
    return null;
  }

  private secrets(cookieHeader: string | undefined): string[] {
    const cookies = parseCookieHeader(cookieHeader);
    return [cookies[HOST_ONLY + this.name], cookies[this.name]].filter((secret): secret is string => Boolean(secret));
  }

  private oldest(): string {
    return iso(Date.now() - LASTS_MS);
  }
}
