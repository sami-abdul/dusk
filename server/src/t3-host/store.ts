import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { AuthError, authSession, environment, type AuthSession, type Environment, type RouteKind } from './types.js';

function loadKey(file: string): Buffer {
  try {
    writeFileSync(file, randomBytes(32), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size !== 32 || info.nlink !== 1) throw new Error('Invalid environment key file');
    fchmodSync(fd, 0o600);
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

/** Uses only the inbox database. Public rows and secrets never share a query. */
export class EnvironmentStore {
  private key?: Buffer;

  constructor(private readonly db: DatabaseSync, private readonly dbPath: string) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS t3_environments (id TEXT PRIMARY KEY, data TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS t3_route_sessions (environment_id TEXT, kind TEXT, value BLOB NOT NULL,' +
      ' PRIMARY KEY(environment_id, kind), FOREIGN KEY(environment_id) REFERENCES t3_environments(id) ON DELETE CASCADE);' +
      'CREATE TABLE IF NOT EXISTS t3_environment_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);'
    );
  }

  /** The T3 profile this inbox is bound to: the environment ID of this device's first local pairing. */
  profile(): string | null {
    const row = this.db.prepare('SELECT value FROM t3_environment_settings WHERE key = ?').get('profile') as { value?: unknown } | undefined;
    return typeof row?.value === 'string' ? row.value : null;
  }

  /** Binds this inbox to a T3 profile. The first binding stands: only a fresh data folder starts over. */
  bind(id: string) {
    this.db.prepare('INSERT OR IGNORE INTO t3_environment_settings VALUES (?, ?)').run('profile', id);
  }

  /** The operator disconnected this machine, so the server never adds it back on its own. */
  removed(id: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 AS removed FROM t3_environment_settings WHERE key = ?').get('removed:' + id));
  }

  private encryptionKey() {
    return this.key ??= this.dbPath === ':memory:' ? randomBytes(32) : loadKey(this.dbPath + '.t3-key');
  }

  private seal(label: string, value: unknown) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey(), iv);
    cipher.setAAD(Buffer.from(label));
    return Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
  }

  private open(label: string, value: Uint8Array) {
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey(), value.subarray(0, 12));
    decipher.setAAD(Buffer.from(label));
    decipher.setAuthTag(value.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(value.subarray(12, -16)), decipher.final()]).toString());
  }

  list(): Environment[] {
    return this.db.prepare('SELECT data FROM t3_environments ORDER BY rowid').all()
      .map((row) => environment.parse(JSON.parse(String(row.data))));
  }

  save(host: Environment) {
    this.db.prepare('INSERT INTO t3_environments VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(host.id, JSON.stringify(environment.parse(host)));
  }

  /**
   * Stores a machine and the session its routes of these kinds use, all together or not at all.
   * `operator` marks a pairing the operator asked for, which alone takes back a disconnect of the machine.
   */
  pair(host: Environment, kind: RouteKind | readonly RouteKind[], session: AuthSession | null, operator = false) {
    const kinds: readonly RouteKind[] = typeof kind === 'string' ? [kind] : kind;
    const checked = session && authSession.parse(session);
    const sealed = kinds.map((k) => ({ kind: k, value: checked && this.seal(this.label(host, k), checked) }));
    this.db.exec('SAVEPOINT pair_environment');
    try {
      this.save(host);
      for (const { kind: k, value } of sealed) {
        this.db.prepare('DELETE FROM t3_route_sessions WHERE environment_id=? AND kind=?').run(host.id, k);
        if (value) this.db.prepare('INSERT INTO t3_route_sessions VALUES (?,?,?)').run(host.id, k, value);
      }
      // Pairing a machine again is the operator taking back a disconnect of it. The server's own checks never are.
      if (operator) this.db.prepare('DELETE FROM t3_environment_settings WHERE key = ?').run('removed:' + host.id);
      // Pairing this device takes back a disconnect of its placeholder too, which stood for this device.
      if (operator && kinds.includes('local')) this.db.prepare("DELETE FROM t3_environment_settings WHERE key = 'removed:local'").run();
      this.db.exec('RELEASE pair_environment');
    } catch (error) {
      this.db.exec('ROLLBACK TO pair_environment; RELEASE pair_environment');
      throw error;
    }
  }

  private label(host: Environment, kind: RouteKind) {
    return JSON.stringify([host.id, kind, host.routes.find((r) => r.kind === kind)?.origin]);
  }

  session(host: Environment, kind: RouteKind): AuthSession {
    const row = this.db.prepare('SELECT value FROM t3_route_sessions WHERE environment_id=? AND kind=?')
      .get(host.id, kind);
    if (row?.value instanceof Uint8Array) {
      try { return authSession.parse(this.open(this.label(host, kind), row.value)); }
      catch { /* A missing or changed key requires pairing again. */ }
    }
    throw new AuthError();
  }

  /** Deletes a machine and its sessions. `operator` also remembers that the operator removed it, by its ID. */
  forget(id: string, operator = false) {
    this.db.exec('SAVEPOINT forget_environment');
    try {
      this.db.prepare('DELETE FROM t3_route_sessions WHERE environment_id=?').run(id);
      this.db.prepare('DELETE FROM t3_environments WHERE id=?').run(id);
      if (operator) {
        this.db.prepare('INSERT OR REPLACE INTO t3_environment_settings VALUES (?, ?)').run('removed:' + id, new Date().toISOString());
      }
      this.db.exec('RELEASE forget_environment');
    } catch (error) {
      this.db.exec('ROLLBACK TO forget_environment; RELEASE forget_environment');
      throw error;
    }
  }
}
