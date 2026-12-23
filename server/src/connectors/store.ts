import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  ConnectorAuthMode,
  ConnectorConnectionStatus,
  ConnectorHealthEventRow,
  ConnectorStateRow,
  ConnectorTier,
  RemoteMcpServerRow,
  RemoteMcpTransport,
  WorkspaceRoute,
  WorkspaceRouteMode,
} from './types.js';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class ConnectorStore {
  readonly db: DatabaseSync;
  private readonly ownsDb: boolean;

  constructor(dbOrPath: DatabaseSync | string) {
    if (typeof dbOrPath === 'string') {
      this.db = new DatabaseSync(dbOrPath);
      this.db.exec('PRAGMA busy_timeout = 1000;');
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.ownsDb = true;
    } else {
      this.db = dbOrPath;
      this.ownsDb = false;
    }
    this.migrate();
  }

  close(): void {
    if (this.ownsDb) {
      this.db.close();
    }
  }

  private savepoints = 0;

  /**
   * Runs `fn` so its writes land together or not at all. A savepoint works whether or not the
   * shared database already has a transaction open.
   */
  transaction<T>(fn: () => T): T {
    const name = `connectors_${++this.savepoints}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (err) {
      try {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${name}; RELEASE SAVEPOINT ${name}`);
      } catch {
        // The original error matters more than a failed rollback.
      }
      throw err;
    }
  }

  private migrate(): void {
    // Read before the schema below creates it: a database from a build before the Disconnect table.
    const hadFileKeyTable = Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_file_key_ignored'").get()
    );
    const hadConnectors = Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connectors'").get()
    );
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS connectors (
        id TEXT PRIMARY KEY,
        tier TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'disconnected',
        account_label TEXT,
        granted_scopes_json TEXT NOT NULL DEFAULT '[]',
        token_expires_at TEXT,
        connected_at TEXT,
        last_probe_at TEXT,
        last_probe_ok INTEGER,
        last_probe_latency_ms INTEGER,
        last_probe_error TEXT,
        auth_mode TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connector_workspace_routes (
        connector_key TEXT PRIMARY KEY,
        mode TEXT NOT NULL DEFAULT 'all',
        workspace_ids_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connector_health_events (
        id TEXT PRIMARY KEY,
        connector_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT NOT NULL,
        latency_ms INTEGER,
        alert_fingerprint TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_connector_health_connector
        ON connector_health_events(connector_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_connector_health_fingerprint
        ON connector_health_events(alert_fingerprint, resolved_at);

      CREATE TABLE IF NOT EXISTS connector_nudges_dismissed (
        connector_id TEXT PRIMARY KEY,
        dismissed_at TEXT NOT NULL,
        reason TEXT
      );

      -- How many times the person pressed Disconnect on each connector. A task that reads with a
      -- settings-file key stops when this moves, even if the same file is connected again.
      CREATE TABLE IF NOT EXISTS connector_disconnect_counts (
        connector_id TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0
      );

      -- One row once the person said yes to the scan of this computer for tools.
      CREATE TABLE IF NOT EXISTS connector_scan_allowed (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        since TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connector_generations (
        connector_id TEXT PRIMARY KEY,
        generation INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS remote_mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        source TEXT NOT NULL,
        oauth_issuer TEXT,
        oauth_authorization_endpoint TEXT,
        oauth_token_endpoint TEXT,
        oauth_scopes_json TEXT NOT NULL DEFAULT '[]',
        requires_auth INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'needs_auth',
        redacted_secrets_count INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    // Outlook was once called "Outlook / Zoho Mail", and what its connection stored still says so.
    this.db.exec(`
      UPDATE connectors SET
        account_label = REPLACE(account_label, 'Outlook / Zoho Mail', 'Outlook'),
        last_probe_error = REPLACE(last_probe_error, 'Outlook / Zoho Mail', 'Outlook')
      WHERE id = 'outlook-zoho';
      UPDATE connector_health_events SET summary = REPLACE(summary, 'Outlook / Zoho Mail', 'Outlook')
      WHERE connector_id = 'outlook-zoho';
    `);
    // The Disconnect table is created and, on an upgrade, filled in one step: if the fill fails, the
    // table is not left behind empty, so the next start fills it again.
    if (!hadFileKeyTable) {
      this.transaction(() => {
        this.db.exec(`
          -- A tracker the person disconnected: its settings-file key is ignored until it is connected again.
          CREATE TABLE IF NOT EXISTS connector_file_key_ignored (
            connector_id TEXT PRIMARY KEY,
            since TEXT NOT NULL
          );
        `);
        if (hadConnectors) this.fillFileKeyIgnoredFromOldBuild();
      });
    }
  }

  // ---- connectors table ----

  private mapConnectorRow(row: Record<string, unknown>): ConnectorStateRow {
    return {
      id: String(row.id),
      tier: row.tier as ConnectorTier,
      status: row.status as ConnectorConnectionStatus,
      accountLabel: row.account_label == null ? null : String(row.account_label),
      grantedScopes: safeJsonParse<string[]>(row.granted_scopes_json as string, []),
      tokenExpiresAt: row.token_expires_at == null ? null : String(row.token_expires_at),
      connectedAt: row.connected_at == null ? null : String(row.connected_at),
      lastProbeAt: row.last_probe_at == null ? null : String(row.last_probe_at),
      lastProbeOk: row.last_probe_ok == null ? null : Number(row.last_probe_ok) === 1,
      lastProbeLatencyMs:
        row.last_probe_latency_ms == null ? null : Number(row.last_probe_latency_ms),
      lastProbeError: row.last_probe_error == null ? null : String(row.last_probe_error),
      authMode: row.auth_mode == null ? null : (String(row.auth_mode) as ConnectorAuthMode),
      metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json as string, {}),
      updatedAt: String(row.updated_at),
    };
  }

  getConnector(id: string): ConnectorStateRow | null {
    const row = this.db
      .prepare('SELECT * FROM connectors WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapConnectorRow(row) : null;
  }

  listConnectors(tier?: ConnectorTier): ConnectorStateRow[] {
    const rows = tier
      ? (this.db
          .prepare('SELECT * FROM connectors WHERE tier = ? ORDER BY id ASC')
          .all(tier) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM connectors ORDER BY id ASC')
          .all() as Record<string, unknown>[]);
    return rows.map((r) => this.mapConnectorRow(r));
  }

  upsertConnector(input: {
    id: string;
    tier: ConnectorTier;
    status: ConnectorConnectionStatus;
    accountLabel?: string | null;
    grantedScopes?: string[];
    tokenExpiresAt?: string | null;
    connectedAt?: string | null;
    lastProbeAt?: string | null;
    lastProbeOk?: boolean | null;
    lastProbeLatencyMs?: number | null;
    lastProbeError?: string | null;
    authMode?: ConnectorAuthMode | null;
    metadata?: Record<string, unknown>;
    updatedAt?: string;
  }): ConnectorStateRow {
    const existing = this.getConnector(input.id);
    const now = input.updatedAt ?? new Date().toISOString();
    // Only connecting with the settings file again lifts a Disconnect's hold on that file's key. A
    // key or sign-in connected instead is used on its own, so the old file key cannot win over it.
    if (input.status === 'connected' && input.authMode === 'settings_file') this.clearFileKeyIgnored(input.id);
    const next: ConnectorStateRow = {
      id: input.id,
      tier: input.tier,
      status: input.status,
      accountLabel:
        input.accountLabel !== undefined ? input.accountLabel : (existing?.accountLabel ?? null),
      grantedScopes:
        input.grantedScopes !== undefined ? input.grantedScopes : (existing?.grantedScopes ?? []),
      tokenExpiresAt:
        input.tokenExpiresAt !== undefined
          ? input.tokenExpiresAt
          : (existing?.tokenExpiresAt ?? null),
      connectedAt:
        input.connectedAt !== undefined ? input.connectedAt : (existing?.connectedAt ?? null),
      lastProbeAt:
        input.lastProbeAt !== undefined ? input.lastProbeAt : (existing?.lastProbeAt ?? null),
      lastProbeOk:
        input.lastProbeOk !== undefined ? input.lastProbeOk : (existing?.lastProbeOk ?? null),
      lastProbeLatencyMs:
        input.lastProbeLatencyMs !== undefined
          ? input.lastProbeLatencyMs
          : (existing?.lastProbeLatencyMs ?? null),
      lastProbeError:
        input.lastProbeError !== undefined
          ? input.lastProbeError
          : (existing?.lastProbeError ?? null),
      authMode: input.authMode !== undefined ? input.authMode : (existing?.authMode ?? null),
      metadata: input.metadata !== undefined ? input.metadata : (existing?.metadata ?? {}),
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO connectors (
          id, tier, status, account_label, granted_scopes_json, token_expires_at,
          connected_at, last_probe_at, last_probe_ok, last_probe_latency_ms,
          last_probe_error, auth_mode, metadata_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          tier = excluded.tier,
          status = excluded.status,
          account_label = excluded.account_label,
          granted_scopes_json = excluded.granted_scopes_json,
          token_expires_at = excluded.token_expires_at,
          connected_at = excluded.connected_at,
          last_probe_at = excluded.last_probe_at,
          last_probe_ok = excluded.last_probe_ok,
          last_probe_latency_ms = excluded.last_probe_latency_ms,
          last_probe_error = excluded.last_probe_error,
          auth_mode = excluded.auth_mode,
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at`
      )
      .run(
        next.id,
        next.tier,
        next.status,
        next.accountLabel,
        JSON.stringify(next.grantedScopes),
        next.tokenExpiresAt,
        next.connectedAt,
        next.lastProbeAt,
        next.lastProbeOk === null ? null : next.lastProbeOk ? 1 : 0,
        next.lastProbeLatencyMs,
        next.lastProbeError,
        next.authMode,
        JSON.stringify(next.metadata),
        next.updatedAt
      );

    return next;
  }

  /** The tool has no account any more. Its workspace and its place among the suggestions stay. */
  forgetAccount(id: string, now = new Date().toISOString()): void {
    this.upsertConnector({
      id,
      tier: 'tier_b',
      status: 'disconnected',
      accountLabel: null,
      grantedScopes: [],
      tokenExpiresAt: null,
      connectedAt: null,
      lastProbeAt: null,
      lastProbeOk: null,
      lastProbeLatencyMs: null,
      lastProbeError: null,
      authMode: null,
      updatedAt: now,
    });
  }

  // ---- connector_disconnect_counts table ----

  /** How many times the person disconnected this connector. Only Disconnect moves it. */
  getDisconnectCount(connectorId: string): number {
    const row = this.db.prepare('SELECT count FROM connector_disconnect_counts WHERE connector_id = ?').get(connectorId) as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  /** Counts one Disconnect of this connector. */
  recordDisconnect(connectorId: string): void {
    this.db
      .prepare('INSERT INTO connector_disconnect_counts (connector_id, count) VALUES (?, 1) ON CONFLICT(connector_id) DO UPDATE SET count = count + 1')
      .run(connectorId);
  }

  // ---- connector_file_key_ignored table ----

  /**
   * Whether the person pressed Disconnect on this connector and has not connected it since. While it
   * holds, Dusk reads no key from the connector's settings file, which it never edits. An install
   * that never pressed Disconnect has no row and keeps reading the file.
   */
  isFileKeyIgnored(connectorId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM connector_file_key_ignored WHERE connector_id = ?').get(connectorId));
  }

  /**
   * Once, when a database from an older build gains the Disconnect table: a connector the person
   * disconnected there is held as disconnected here too. The old build left two marks of a
   * Disconnect: the connector's `disconnected` status and a `token_revoked` health event with status
   * `ok` and no alert, which only Disconnect writes. That event must also be the connector's latest
   * sign of life, so one connected again afterwards, and later marked disconnected by a check, is
   * not held back. A connector never disconnected has no such event and keeps its settings file.
   */
  private fillFileKeyIgnoredFromOldBuild(): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO connector_file_key_ignored (connector_id, since)
         SELECT c.id, e.created_at
         FROM connectors c
         JOIN connector_health_events e ON e.connector_id = c.id
         WHERE c.status = 'disconnected'
           AND e.event_type = 'token_revoked' AND e.status = 'ok' AND e.alert_fingerprint IS NULL
           AND e.created_at = (
             SELECT MAX(x.created_at) FROM connector_health_events x
             WHERE x.connector_id = c.id
               AND ((x.event_type = 'token_revoked' AND x.status = 'ok' AND x.alert_fingerprint IS NULL)
                    OR x.event_type IN ('reauthenticated', 'probe_ok'))
           )`
      )
      .run();
  }

  setFileKeyIgnored(connectorId: string, since = new Date().toISOString()): void {
    this.db
      .prepare('INSERT INTO connector_file_key_ignored (connector_id, since) VALUES (?, ?) ON CONFLICT(connector_id) DO UPDATE SET since = excluded.since')
      .run(connectorId, since);
  }

  clearFileKeyIgnored(connectorId: string): void {
    this.db.prepare('DELETE FROM connector_file_key_ignored WHERE connector_id = ?').run(connectorId);
  }

  // ---- connector_scan_allowed table ----

  isScanAllowed(): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM connector_scan_allowed').get());
  }

  /** Keeps the person's yes to the scan, with the time of the first one. */
  allowScan(since = new Date().toISOString()): void {
    this.db.prepare('INSERT INTO connector_scan_allowed (id, since) VALUES (1, ?) ON CONFLICT(id) DO NOTHING').run(since);
  }

  // ---- connector_generations table ----

  /**
   * Each disconnect starts a new generation. Work that began under an older one, such as a token
   * exchange, a refresh or a health check still in flight, must not write its result.
   */
  getGeneration(connectorId: string): number {
    const row = this.db
      .prepare('SELECT generation FROM connector_generations WHERE connector_id = ?')
      .get(connectorId) as { generation: number } | undefined;
    return Number(row?.generation ?? 0);
  }

  bumpGeneration(connectorId: string, now = new Date().toISOString()): number {
    this.db
      .prepare(
        `INSERT INTO connector_generations (connector_id, generation, updated_at) VALUES (?, 1, ?)
         ON CONFLICT(connector_id) DO UPDATE SET
           generation = generation + 1,
           updated_at = excluded.updated_at`
      )
      .run(connectorId, now);
    return this.getGeneration(connectorId);
  }

  // ---- connector_workspace_routes table ----

  getWorkspaceRoute(connectorKey: string): WorkspaceRoute {
    const row = this.db
      .prepare('SELECT * FROM connector_workspace_routes WHERE connector_key = ?')
      .get(connectorKey) as Record<string, unknown> | undefined;
    if (!row) {
      return { mode: 'all', workspaceIds: [], updatedAt: null };
    }
    return {
      mode: row.mode === 'selected' ? 'selected' : 'all',
      workspaceIds: safeJsonParse<string[]>(row.workspace_ids_json as string, []),
      updatedAt: String(row.updated_at),
    };
  }

  setWorkspaceRoute(
    connectorKey: string,
    mode: WorkspaceRouteMode,
    workspaceIds: string[]
  ): WorkspaceRoute {
    const normalizedIds =
      mode === 'all'
        ? []
        : Array.from(new Set(workspaceIds.map((id) => id.trim()).filter(Boolean)));
    const effectiveMode: WorkspaceRouteMode =
      mode === 'selected' && normalizedIds.length > 0 ? 'selected' : 'all';
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO connector_workspace_routes (connector_key, mode, workspace_ids_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(connector_key) DO UPDATE SET
           mode = excluded.mode,
           workspace_ids_json = excluded.workspace_ids_json,
           updated_at = excluded.updated_at`
      )
      .run(connectorKey, effectiveMode, JSON.stringify(normalizedIds), now);

    return { mode: effectiveMode, workspaceIds: normalizedIds, updatedAt: now };
  }

  deleteWorkspaceRoute(connectorKey: string): void {
    this.db
      .prepare('DELETE FROM connector_workspace_routes WHERE connector_key = ?')
      .run(connectorKey);
  }

  // ---- connector_health_events table ----

  private mapHealthEventRow(row: Record<string, unknown>): ConnectorHealthEventRow {
    return {
      id: String(row.id),
      connectorId: String(row.connector_id),
      eventType: row.event_type as ConnectorHealthEventRow['eventType'],
      status: row.status as ConnectorHealthEventRow['status'],
      summary: String(row.summary),
      latencyMs: row.latency_ms == null ? null : Number(row.latency_ms),
      alertFingerprint: row.alert_fingerprint == null ? null : String(row.alert_fingerprint),
      resolvedAt: row.resolved_at == null ? null : String(row.resolved_at),
      createdAt: String(row.created_at),
    };
  }

  recordHealthEvent(input: {
    connectorId: string;
    eventType: ConnectorHealthEventRow['eventType'];
    status: ConnectorHealthEventRow['status'];
    summary: string;
    latencyMs?: number | null;
    alertFingerprint?: string | null;
    createdAt?: string;
  }): ConnectorHealthEventRow {
    const now = input.createdAt ?? new Date().toISOString();
    const id = `chev_${crypto.randomBytes(8).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO connector_health_events (
          id, connector_id, event_type, status, summary, latency_ms, alert_fingerprint, resolved_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(
        id,
        input.connectorId,
        input.eventType,
        input.status,
        input.summary,
        input.latencyMs ?? null,
        input.alertFingerprint ?? null,
        now
      );
    return {
      id,
      connectorId: input.connectorId,
      eventType: input.eventType,
      status: input.status,
      summary: input.summary,
      latencyMs: input.latencyMs ?? null,
      alertFingerprint: input.alertFingerprint ?? null,
      resolvedAt: null,
      createdAt: now,
    };
  }

  getActiveAlertByFingerprint(fingerprint: string): ConnectorHealthEventRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM connector_health_events
         WHERE alert_fingerprint = ? AND resolved_at IS NULL
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(fingerprint) as Record<string, unknown> | undefined;
    return row ? this.mapHealthEventRow(row) : null;
  }

  /**
   * Inserts or updates a single open recovery alert row keyed by `alertFingerprint`.
   * Guarantees repeated expiry detections NEVER create duplicate active alert records.
   */
  upsertActiveRecoveryAlert(input: {
    connectorId: string;
    eventType: 'token_expired' | 'token_revoked';
    summary: string;
    alertFingerprint: string;
    now?: string;
  }): { event: ConnectorHealthEventRow; created: boolean } {
    const now = input.now ?? new Date().toISOString();
    const existing = this.getActiveAlertByFingerprint(input.alertFingerprint);
    if (existing) {
      this.db
        .prepare(
          `UPDATE connector_health_events
           SET event_type = ?, status = 'expired', summary = ?
           WHERE id = ?`
        )
        .run(input.eventType, input.summary, existing.id);
      return {
        event: {
          ...existing,
          eventType: input.eventType,
          status: 'expired',
          summary: input.summary,
        },
        created: false,
      };
    }
    const created = this.recordHealthEvent({
      connectorId: input.connectorId,
      eventType: input.eventType,
      status: 'expired',
      summary: input.summary,
      alertFingerprint: input.alertFingerprint,
      createdAt: now,
    });
    return { event: created, created: true };
  }

  resolveAlertsByFingerprint(fingerprint: string, resolvedAt = new Date().toISOString()): number {
    const res = this.db
      .prepare(
        `UPDATE connector_health_events
         SET resolved_at = ?
         WHERE alert_fingerprint = ? AND resolved_at IS NULL`
      )
      .run(resolvedAt, fingerprint);
    return Number(res.changes ?? 0);
  }

  listOpenAlerts(): ConnectorHealthEventRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM connector_health_events
         WHERE alert_fingerprint IS NOT NULL AND resolved_at IS NULL
         ORDER BY created_at DESC`
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapHealthEventRow(r));
  }

  listHealthEvents(connectorId?: string, limit = 50): ConnectorHealthEventRow[] {
    const rows = connectorId
      ? (this.db
          .prepare(
            `SELECT * FROM connector_health_events
             WHERE connector_id = ?
             ORDER BY created_at DESC LIMIT ?`
          )
          .all(connectorId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare(
            `SELECT * FROM connector_health_events
             ORDER BY created_at DESC LIMIT ?`
          )
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => this.mapHealthEventRow(r));
  }

  // ---- connector_nudges_dismissed table ----

  dismissNudge(connectorId: string, reason?: string): { connectorId: string; dismissedAt: string } {
    const dismissedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO connector_nudges_dismissed (connector_id, dismissed_at, reason)
         VALUES (?, ?, ?)
         ON CONFLICT(connector_id) DO UPDATE SET
           dismissed_at = excluded.dismissed_at,
           reason = excluded.reason`
      )
      .run(connectorId, dismissedAt, reason ?? null);
    return { connectorId, dismissedAt };
  }

  listDismissedNudges(): string[] {
    const rows = this.db
      .prepare('SELECT connector_id FROM connector_nudges_dismissed ORDER BY connector_id ASC')
      .all() as { connector_id: string }[];
    return rows.map((r) => r.connector_id);
  }

  // ---- remote_mcp_servers table ----

  private mapRemoteMcpRow(row: Record<string, unknown>): RemoteMcpServerRow {
    const id = String(row.id);
    return {
      id,
      name: String(row.name),
      transport: row.transport as RemoteMcpTransport,
      endpoint: String(row.endpoint),
      source: row.source === 'imported_mcp' ? 'imported_mcp' : 'remote_oauth',
      oauthIssuer: row.oauth_issuer == null ? null : String(row.oauth_issuer),
      oauthAuthorizationEndpoint:
        row.oauth_authorization_endpoint == null
          ? null
          : String(row.oauth_authorization_endpoint),
      oauthTokenEndpoint:
        row.oauth_token_endpoint == null ? null : String(row.oauth_token_endpoint),
      oauthScopes: safeJsonParse<string[]>(row.oauth_scopes_json as string, []),
      requiresAuth: Number(row.requires_auth) === 1,
      status: row.status as RemoteMcpServerRow['status'],
      redactedSecretsCount: Number(row.redacted_secrets_count ?? 0),
      enabled: Number(row.enabled) === 1,
      routing: this.getWorkspaceRoute(`remote:${id}`),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  createRemoteMcpServer(input: {
    id?: string;
    name: string;
    transport: RemoteMcpTransport;
    endpoint: string;
    source: 'remote_oauth' | 'imported_mcp';
    oauthIssuer?: string | null;
    oauthAuthorizationEndpoint?: string | null;
    oauthTokenEndpoint?: string | null;
    oauthScopes?: string[];
    requiresAuth?: boolean;
    status?: RemoteMcpServerRow['status'];
    redactedSecretsCount?: number;
    enabled?: boolean;
    workspaceMode?: WorkspaceRouteMode;
    workspaceIds?: string[];
  }): RemoteMcpServerRow {
    const id = input.id ?? `rmcp_${crypto.randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO remote_mcp_servers (
          id, name, transport, endpoint, source,
          oauth_issuer, oauth_authorization_endpoint, oauth_token_endpoint, oauth_scopes_json,
          requires_auth, status, redacted_secrets_count, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.transport,
        input.endpoint,
        input.source,
        input.oauthIssuer ?? null,
        input.oauthAuthorizationEndpoint ?? null,
        input.oauthTokenEndpoint ?? null,
        JSON.stringify(input.oauthScopes ?? []),
        input.requiresAuth === false ? 0 : 1,
        input.status ?? 'needs_auth',
        input.redactedSecretsCount ?? 0,
        input.enabled === false ? 0 : 1,
        now,
        now
      );

    if (input.workspaceMode || (input.workspaceIds && input.workspaceIds.length > 0)) {
      this.setWorkspaceRoute(
        `remote:${id}`,
        input.workspaceMode ?? (input.workspaceIds && input.workspaceIds.length > 0 ? 'selected' : 'all'),
        input.workspaceIds ?? []
      );
    }

    return this.getRemoteMcpServer(id)!;
  }

  getRemoteMcpServer(id: string): RemoteMcpServerRow | null {
    const row = this.db
      .prepare('SELECT * FROM remote_mcp_servers WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapRemoteMcpRow(row) : null;
  }

  listRemoteMcpServers(): RemoteMcpServerRow[] {
    const rows = this.db
      .prepare('SELECT * FROM remote_mcp_servers ORDER BY created_at DESC, name ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapRemoteMcpRow(r));
  }

  deleteRemoteMcpServer(id: string): boolean {
    const res = this.db.prepare('DELETE FROM remote_mcp_servers WHERE id = ?').run(id);
    this.deleteWorkspaceRoute(`remote:${id}`);
    return Number(res.changes ?? 0) > 0;
  }
}
