import crypto from 'node:crypto';
import type { BrowserKind, DeviceKind, SignIn } from '@dusk/shared/types';
import type { Store } from '../db.js';
import { schemeOf, type Asked } from './where-from.js';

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
/**
 * The page in the window of T3's desktop app stands in a frame, and a browser sends no `SameSite=Strict` cookie there. So it
 * gets one with this at the end of its name. `Partitioned` keeps that one inside T3's window: in the browser no page of
 * anybody else can bring it here, whatever it shows or asks for.
 */
const IN_T3 = '_in_t3';
const KEPT_IN_T3 = 'SameSite=None; Secure; Partitioned';

export const hash = (secret: string) => crypto.createHash('sha256').update(secret).digest('hex');
const newSecret = () => crypto.randomBytes(32).toString('base64url');
const iso = (at: number) => new Date(at).toISOString();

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

  /** The ID of the sign-in that a request brings, or null. */
  accepts(req: Asked): string | null {
    return this.read(req)?.id ?? null;
  }

  /** Whether a request brings a sign-in that the person ended. Another access token ends them too, and that is no signing out. */
  wasSignedOut(req: Asked): boolean {
    return this.brought(req).some(({ secret }) =>
      this.db.prepare('SELECT 1 FROM signed_out WHERE secret_hash = ?').get(hash(secret)) !== undefined);
  }

  /** Makes a browser drop the cookies it brings, so that none of them outlives its sign-in. */
  drop(req: Asked): string[] {
    return this.brought(req).map(({ name }) => (name.endsWith(IN_T3)
      ? `${name}=; HttpOnly; ${KEPT_IN_T3}; Path=/; Max-Age=0`
      : `${name}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${name === this.name ? '' : '; Secure'}`));
  }

  /** What the browser is told to keep. It holds the random value and nothing else. `inT3` is for the page in T3's window. */
  cookie(secret: string, req: Asked, inT3 = false): string {
    if (inT3) return `${HOST_ONLY}${this.name}${IN_T3}=${secret}; HttpOnly; ${KEPT_IN_T3}; Path=/; Max-Age=${LASTS_MS / 1000}`;
    const { https, claimsHttps } = schemeOf(req);
    return `${https ? HOST_ONLY : ''}${this.name}=${secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${LASTS_MS / 1000}${claimsHttps ? '; Secure' : ''}`;
  }

  has(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM sign_ins WHERE id = ? AND used_at >= ?').get(id, this.oldest()) !== undefined;
  }

  /**
   * Signs a browser in and gives the value for its cookie. One that is signed in already stays the
   * same sign-in and keeps its value, since its other pages go on with that. A page that asks again
   * with the name of the same try gets the same sign-in with a new value, since its first answer may
   * never have arrived.
   */
  make(req: Asked, { device, browser, tryId, tailscaleDevice }: {
    device: DeviceKind; browser: BrowserKind; tryId?: string;
    /** The one that asks, or null when Tailscale does not name it now. */
    tailscaleDevice: string | null;
  }): { id: string; secret: string; isNew: boolean } {
    const now = iso(Date.now());
    const kept = this.read(req);
    const tried = this.madeBy(tryId);
    const known = kept?.id ?? tried;
    const id = known ?? crypto.randomUUID();
    const secret = kept?.secret ?? newSecret();
    const row = [hash(secret), tryId ? hash(tryId) : null, device, browser, this.madeUnder, tailscaleDevice, now, now, id];
    this.db.prepare(known
      ? `UPDATE sign_ins SET secret_hash = ?, try_hash = ?, device = ?, browser = ?, made_under = ?,
          tailscale_device = COALESCE(?, tailscale_device), signed_in_at = ?, used_at = ? WHERE id = ?`
      : `INSERT INTO sign_ins (secret_hash, try_hash, device, browser, made_under, tailscale_device, signed_in_at, used_at, id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...row);
    if (tried && tried !== id) this.db.prepare('DELETE FROM sign_ins WHERE id = ?').run(tried);
    this.letBack(id);
    return { id, secret, isNew: !tried };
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
  renew(id: string, req: Asked): string[] {
    const kept = this.read(req);
    if (kept?.id !== id) return [];
    this.db.prepare('UPDATE sign_ins SET used_at = ? WHERE id = ?').run(iso(Date.now()), id);
    return [this.cookie(kept.secret, req, kept.name.endsWith(IN_T3))];
  }

  /** Notes the Tailscale device that uses a sign-in, for the day the person signs it out. */
  usedFrom(id: string, tailscaleDevice: string): void {
    const { changes } = this.db.prepare('UPDATE sign_ins SET tailscale_device = ? WHERE id = ? AND tailscale_device IS NOT ?')
      .run(tailscaleDevice, id, tailscaleDevice);
    if (changes) this.letBack(id);
  }

  /** A device that was signed out before and has a newer sign-in now is let in by Tailscale again too. */
  private letBack(id: string): void {
    this.db.prepare(`DELETE FROM signed_out WHERE EXISTS (SELECT 1 FROM sign_ins
      WHERE sign_ins.id = ? AND sign_ins.tailscale_device = signed_out.tailscale_device AND signed_in_at >= signed_out_at)`).run(id);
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
  keepsOut(tailscaleDevice: string, req?: Asked): boolean {
    for (const { secret } of req ? this.brought(req) : []) {
      this.db.prepare('UPDATE signed_out SET tailscale_device = ? WHERE secret_hash = ? AND tailscale_device IS NULL').run(tailscaleDevice, hash(secret));
    }
    return this.db.prepare('SELECT 1 FROM signed_out WHERE tailscale_device = ?').get(tailscaleDevice) !== undefined;
  }

  private read(req: Asked): { id: string; name: string; secret: string } | null {
    for (const { name, secret } of this.brought(req)) {
      const row = this.db.prepare('SELECT id FROM sign_ins WHERE secret_hash = ? AND used_at >= ?').get(hash(secret), this.oldest());
      if (row) return { id: String(row.id), name, secret };
    }
    return null;
  }

  /**
   * What a request brings under this copy's name. Another computer of the network can set the plain
   * name for all of them, so over https that one is not read, and there may be two of it otherwise.
   * The one for T3's window also comes with what another frame in that window asks for, so it counts from Dusk's own page alone.
   */
  private brought(req: Asked): { name: string; secret: string }[] {
    const ownPage = req.headers['sec-fetch-site'] === 'same-origin';
    const names = [HOST_ONLY + this.name, ...(schemeOf(req).https ? [] : [this.name]), ...(ownPage ? [HOST_ONLY + this.name + IN_T3] : [])];
    const pairs = (req.headers.cookie ?? '').split(';').map((pair) => pair.trim().split('='));
    return names.flatMap((name) => pairs.flatMap(([key, secret]) => (key === name && secret ? [{ name, secret }] : [])));
  }

  private oldest(): string {
    return iso(Date.now() - LASTS_MS);
  }
}
