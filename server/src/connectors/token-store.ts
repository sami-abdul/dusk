import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import type { StoredOAuthToken, TokenMetadataSummary } from './types.js';

const VAULT_VERSION = 1;
const VAULT_ALG = 'aes-256-gcm';
const VAULT_AAD = Buffer.from('dusk-connectors-vault:v1', 'utf8');
const KEY_BYTES = 32;
const IV_BYTES = 12;

interface EncryptedVaultEnvelope {
  v: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface EncryptedTokenStoreOptions {
  /**
   * Directory where `connectors.vault.enc` and `connectors.key` are stored (mode 0o700 dir, 0o600 files).
   * Pass `null` for an in-memory encrypted vault (e.g., `:memory:` DB tests).
   */
  vaultDir: string | null;
  /**
   * Optional injected 32-byte master key (primarily for deterministic tests or KMS wrapping).
   * When omitted and `vaultDir` is set, a dedicated 32-byte key is persisted in `<vaultDir>/connectors.key` with 0o600 perms.
   */
  masterKey?: Buffer;
  /** Optional custom filenames within `vaultDir`. */
  vaultFileName?: string;
  keyFileName?: string;
}

function enforceMode600(filePath: string): void {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms that do not support POSIX chmod
  }
}

/** Only ENOENT says a path is not there. Any other failure leaves it unknown, and nothing is made. */
function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/** Reads a file; null only when it is not there. Any other failure, such as EACCES, throws. */
function readIfPresent(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/**
 * Makes the folder when it is not there. An existing folder is never given access it lacks: only
 * group and other bits are taken away, so a folder that cannot be entered stays that way and the
 * write after this fails instead of landing on files it could not see.
 */
function ensurePrivateDir(dirPath: string): void {
  let mode: number;
  try {
    mode = fs.statSync(dirPath).mode;
  } catch (err) {
    if (!isMissing(err)) throw err;
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    return;
  }
  if (mode & 0o077) {
    try {
      fs.chmodSync(dirPath, mode & 0o700);
    } catch {
      // Ignore on platforms that do not support POSIX chmod
    }
  }
}

/**
 * Writes a file only if none is there: a temporary file is linked into place, which fails with
 * EEXIST instead of replacing one. Returns false when a file was already there.
 */
function exclusiveWritePrivateFile(filePath: string, content: string | Buffer): boolean {
  ensurePrivateDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp.${crypto.randomBytes(8).toString('hex')}`;
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.linkSync(tmpPath, filePath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

function atomicWritePrivateFile(filePath: string, content: string | Buffer): void {
  ensurePrivateDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp.${crypto.randomBytes(8).toString('hex')}`;
  try {
    const fd = fs.openSync(tmpPath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    enforceMode600(tmpPath);
    fs.renameSync(tmpPath, filePath);
    enforceMode600(filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

/**
 * Redacts any sensitive token fields before logging or serialization.
 */
export function redactTokenSecrets<T>(value: T): T {
  const secretKeys = new Set([
    'accessToken',
    'access_token',
    'refreshToken',
    'refresh_token',
    'clientSecret',
    'client_secret',
    'authorization',
    'Authorization',
    'apiKey',
    'api_key',
    'token',
    'masterKey',
    'codeVerifier',
    'code_verifier',
  ]);

  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (secretKeys.has(k)) {
          out[k] = '[REDACTED]';
        } else {
          out[k] = walk(v);
        }
      }
      return out;
    }
    return node;
  };
  return walk(value) as T;
}

/**
 * Local AES-256-GCM encrypted token vault for Dusk Tier B OAuth PKCE connectors.
 *
 * Security invariants:
 * - Zero silent disk sweeps: reads/writes ONLY within its explicitly configured `vaultDir`.
 * - Every write generates a fresh random 12-byte IV and authenticates ciphertext with GCM tag + AAD.
 * - Master key and vault files are written atomically with `0o600` permissions.
 * - `toJSON()` and `util.inspect` never reveal plaintext tokens or key material.
 */
export class EncryptedTokenStore {
  readonly vaultDir: string | null;
  readonly vaultPath: string | null;
  readonly keyPath: string | null;
  private injectedMasterKey: Buffer | null;
  private cachedMasterKey: Buffer | null = null;
  private memoryEnvelope: EncryptedVaultEnvelope | null = null;

  constructor(opts: EncryptedTokenStoreOptions) {
    this.vaultDir = opts.vaultDir ? path.resolve(opts.vaultDir) : null;
    this.vaultPath = this.vaultDir
      ? path.join(this.vaultDir, opts.vaultFileName ?? 'connectors.vault.enc')
      : null;
    this.keyPath = this.vaultDir
      ? path.join(this.vaultDir, opts.keyFileName ?? 'connectors.key')
      : null;

    if (opts.masterKey) {
      if (opts.masterKey.length !== KEY_BYTES) {
        throw new Error(`EncryptedTokenStore masterKey must be exactly ${KEY_BYTES} bytes`);
      }
      this.injectedMasterKey = Buffer.from(opts.masterKey);
    } else {
      this.injectedMasterKey = null;
    }
  }

  toJSON(): Record<string, unknown> {
    return {
      encrypted: true,
      cipher: VAULT_ALG,
      storage: this.vaultPath ? 'file' : 'memory',
    };
  }

  [inspect.custom](): string {
    return `[EncryptedTokenStore cipher=${VAULT_ALG} storage=${this.vaultPath ? 'file' : 'memory'}]`;
  }

  /**
   * A key for hashing values this install stores outside the vault, such as which tracker account
   * read an item. It is derived from the master key, which never leaves its file and is created
   * there if this install has none yet, so the key holds across restarts. While a vault exists
   * without its key, none is made, so the vault keeps reporting its missing key; this returns null.
   * A key or vault that cannot be read, rather than not there, throws, and nothing is made.
   */
  derivedHashKey(label: string): Buffer | null {
    const master = this.resolveMasterKey(!this.vaultPath || !this.vaultPresent());
    return master ? Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), label, KEY_BYTES)) : null;
  }

  private resolveMasterKey(createIfMissing: boolean): Buffer | null {
    if (this.injectedMasterKey) return this.injectedMasterKey;
    if (this.cachedMasterKey) return this.cachedMasterKey;

    if (!this.keyPath) {
      if (!createIfMissing) return null;
      this.cachedMasterKey = crypto.randomBytes(KEY_BYTES);
      return this.cachedMasterKey;
    }

    const existing = this.readKeyFile();
    if (existing) return existing;

    if (!createIfMissing) return null;

    // The key is only ever added, never written over: a key another start wrote first is used.
    const freshKey = crypto.randomBytes(KEY_BYTES);
    if (!exclusiveWritePrivateFile(this.keyPath, freshKey.toString('base64') + '\n')) {
      const theirs = this.readKeyFile();
      if (!theirs) throw new Error('Connector vault master key vanished while it was created');
      return theirs;
    }
    this.cachedMasterKey = freshKey;
    return freshKey;
  }

  /** The key in its file, or null when the file is not there. Unreadable or corrupt throws. */
  private readKeyFile(): Buffer | null {
    const raw = readIfPresent(this.keyPath!);
    if (raw === null) return null;
    const key = Buffer.from(raw.trim(), 'base64');
    if (key.length !== KEY_BYTES) {
      throw new Error('Corrupted connector vault master key length');
    }
    enforceMode600(this.keyPath!);
    this.cachedMasterKey = key;
    return key;
  }

  /** Whether the vault file is there. A vault that cannot be looked at throws. */
  private vaultPresent(): boolean {
    try {
      fs.statSync(this.vaultPath!);
      return true;
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  }

  private encryptMap(records: Record<string, StoredOAuthToken>, key: Buffer): EncryptedVaultEnvelope {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(VAULT_ALG, key, iv);
    cipher.setAAD(VAULT_AAD);
    const plaintext = Buffer.from(JSON.stringify(records), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      v: VAULT_VERSION,
      alg: VAULT_ALG,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
  }

  private decryptEnvelope(envelope: EncryptedVaultEnvelope, key: Buffer): Record<string, StoredOAuthToken> {
    if (envelope.v !== VAULT_VERSION || envelope.alg !== VAULT_ALG) {
      throw new Error('Unsupported connector token vault format');
    }
    const iv = Buffer.from(envelope.iv, 'base64');
    const tag = Buffer.from(envelope.tag, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
    if (iv.length !== IV_BYTES || tag.length !== 16) {
      throw new Error('Invalid connector token vault IV or auth tag');
    }
    const decipher = crypto.createDecipheriv(VAULT_ALG, key, iv);
    decipher.setAAD(VAULT_AAD);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plaintext) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid connector token vault payload');
    }
    return parsed as Record<string, StoredOAuthToken>;
  }

  private loadAll(): Record<string, StoredOAuthToken> {
    if (!this.vaultPath) {
      if (!this.memoryEnvelope) return {};
      const key = this.resolveMasterKey(false);
      if (!key) return {};
      return this.decryptEnvelope(this.memoryEnvelope, key);
    }

    // Only a vault that is not there is empty; one that cannot be read throws, so a save after this
    // never writes a vault with fewer sign-ins over it.
    const raw = readIfPresent(this.vaultPath);
    if (raw === null) return {};

    const key = this.resolveMasterKey(false);
    if (!key) {
      throw new Error('Connector token vault exists but master key is missing');
    }
    const envelope = JSON.parse(raw) as EncryptedVaultEnvelope;
    return this.decryptEnvelope(envelope, key);
  }

  private saveAll(records: Record<string, StoredOAuthToken>): void {
    const key = this.resolveMasterKey(true)!;
    const envelope = this.encryptMap(records, key);
    if (!this.vaultPath) {
      this.memoryEnvelope = envelope;
      return;
    }
    atomicWritePrivateFile(this.vaultPath, JSON.stringify(envelope, null, 2) + '\n');
  }

  setToken(token: StoredOAuthToken): void {
    if (!token.connectorId || !token.accessToken) {
      throw new Error('Token record requires connectorId and accessToken');
    }
    // The key is settled before the vault is read, so a start that made the key first has its
    // sign-in in what is read here, and the save keeps it.
    this.resolveMasterKey(!this.vaultPath || !this.vaultPresent());
    const all = this.loadAll();
    all[token.connectorId] = { ...token };
    this.saveAll(all);
  }

  /**
   * Internal server-only access to the decrypted OAuth token (used for live probes, refresh, or revoke).
   * Never pass this return value into HTTP responses or logs.
   */
  getToken(connectorId: string): StoredOAuthToken | null {
    const all = this.loadAll();
    const record = all[connectorId];
    return record ? { ...record } : null;
  }

  hasToken(connectorId: string): boolean {
    const all = this.loadAll();
    return Boolean(all[connectorId]?.accessToken);
  }

  deleteToken(connectorId: string): boolean {
    const all = this.loadAll();
    if (!(connectorId in all)) return false;
    delete all[connectorId];
    this.saveAll(all);
    return true;
  }

  listConnectorIds(): string[] {
    return Object.keys(this.loadAll());
  }

  /**
   * Returns strictly non-secret token metadata suitable for API responses and UI status badges.
   */
  getTokenMetadata(connectorId: string, nowMs = Date.now()): TokenMetadataSummary {
    const record = this.getToken(connectorId);
    if (!record) {
      return {
        hasToken: false,
        tokenType: null,
        scopes: [],
        expiresAt: null,
        obtainedAt: null,
        accountLabel: null,
        authMode: null,
        isExpired: false,
      };
    }
    const expiresMs = record.expiresAt ? Date.parse(record.expiresAt) : NaN;
    const isExpired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
    return {
      hasToken: true,
      tokenType: record.tokenType,
      scopes: [...record.scopes],
      expiresAt: record.expiresAt,
      obtainedAt: record.obtainedAt,
      accountLabel: record.accountLabel,
      authMode: record.authMode,
      isExpired,
    };
  }
}
