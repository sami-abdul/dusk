import { CONNECTOR_CATALOG, getConnectorCatalogEntry } from './catalog.js';
import type { ConnectorStore } from './store.js';
import type { EncryptedTokenStore } from './token-store.js';
import type { ConnectorHealthEventRow, ConnectorRecoveryAlertCard } from './types.js';

const DEFAULT_PROBE_TIMEOUT_MS = 6_000;

export interface HealthProbeRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

export interface HealthProbeResponse {
  status: number;
  ok: boolean;
}

export interface HealthProbeTransport {
  probe(req: HealthProbeRequest): Promise<HealthProbeResponse>;
}

export function createDefaultHealthProbeTransport(): HealthProbeTransport {
  return {
    async probe(req) {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      return {
        status: res.status,
        ok: res.ok,
      };
    },
  };
}

export interface ConnectorProbeResult {
  connectorId: string;
  ok: boolean;
  status: 'connected' | 'disconnected' | 'expired' | 'error';
  latencyMs: number;
  checkedAt: string;
  summary: string;
  needsReconnect: boolean;
  alertCard: ConnectorRecoveryAlertCard | null;
}

export interface ConnectorHealthMonitorOptions {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  probeTransport?: HealthProbeTransport;
  now?: () => number;
  /** Optional hook so the host Inbox store can reflect the single deduplicated recovery alert card. */
  onRecoveryAlertUpsert?: (card: ConnectorRecoveryAlertCard) => void;
  /** Optional hook so the host Inbox store automatically clears the alert card on re-auth. */
  onRecoveryAlertResolved?: (fingerprint: string, connectorId: string) => void;
}

export function recoveryAlertFingerprint(connectorId: string): string {
  return `connector_auth_recovery:${connectorId}`;
}

export class ConnectorHealthMonitor {
  private readonly connectorStore: ConnectorStore;
  private readonly tokenStore: EncryptedTokenStore;
  private readonly probeTransport: HealthProbeTransport;
  private readonly now: () => number;
  private readonly onRecoveryAlertUpsert?: (card: ConnectorRecoveryAlertCard) => void;
  private readonly onRecoveryAlertResolved?: (fingerprint: string, connectorId: string) => void;

  constructor(opts: ConnectorHealthMonitorOptions) {
    this.connectorStore = opts.connectorStore;
    this.tokenStore = opts.tokenStore;
    this.probeTransport = opts.probeTransport ?? createDefaultHealthProbeTransport();
    this.now = opts.now ?? (() => Date.now());
    this.onRecoveryAlertUpsert = opts.onRecoveryAlertUpsert;
    this.onRecoveryAlertResolved = opts.onRecoveryAlertResolved;
  }

  private toAlertCard(event: ConnectorHealthEventRow): ConnectorRecoveryAlertCard {
    const entry = getConnectorCatalogEntry(event.connectorId);
    const connectorName = entry?.name ?? event.connectorId;
    const reason =
      event.eventType === 'token_revoked' ? 'token_revoked' : 'token_expired';
    return {
      id: event.id,
      fingerprint: event.alertFingerprint ?? recoveryAlertFingerprint(event.connectorId),
      connectorId: event.connectorId,
      connectorName,
      kind: 'connector_alert',
      priority: 'high',
      status: 'open',
      title: `Reconnect ${connectorName}`,
      summary: event.summary,
      reason,
      createdAt: event.createdAt,
      updatedAt: event.createdAt,
      actionLabel: `Reconnect ${connectorName}`,
      actionConnectorId: event.connectorId,
    };
  }

  /**
   * Files or updates a SINGLE deduplicated `Needs you` recovery alert card when a
   * connector's OAuth token expires or is revoked. Repeated calls never spam duplicates.
   */
  fileRecoveryAlert(
    connectorId: string,
    reason: 'token_expired' | 'token_revoked',
    summary?: string
  ): { card: ConnectorRecoveryAlertCard; created: boolean } {
    const entry = getConnectorCatalogEntry(connectorId);
    const connectorName = entry?.name ?? connectorId;
    const fingerprint = recoveryAlertFingerprint(connectorId);
    const nowIso = new Date(this.now()).toISOString();
    const text =
      summary ??
      (reason === 'token_revoked'
        ? `${connectorName} rejected your session token (revoked or permissions changed). Sign in again to restore read-only sync.`
        : `${connectorName} session expired. Sign in again to resume syncing without losing routing or history.`);

    this.connectorStore.upsertConnector({
      id: connectorId,
      tier: 'tier_b',
      status: 'expired',
      lastProbeAt: nowIso,
      lastProbeOk: false,
      lastProbeError: text,
      updatedAt: nowIso,
    });

    const { event, created } = this.connectorStore.upsertActiveRecoveryAlert({
      connectorId,
      eventType: reason,
      summary: text,
      alertFingerprint: fingerprint,
      now: nowIso,
    });

    const card = this.toAlertCard(event);
    this.onRecoveryAlertUpsert?.(card);
    return { card, created };
  }

  /**
   * Automatically clears any active recovery alert card once a connector re-authenticates
   * or is explicitly disconnected by the user.
   */
  clearRecoveryAlert(connectorId: string, logReauthEvent = true): number {
    const fingerprint = recoveryAlertFingerprint(connectorId);
    const nowIso = new Date(this.now()).toISOString();
    const resolvedCount = this.connectorStore.resolveAlertsByFingerprint(fingerprint, nowIso);
    if (resolvedCount > 0 && logReauthEvent) {
      const entry = getConnectorCatalogEntry(connectorId);
      this.connectorStore.recordHealthEvent({
        connectorId,
        eventType: 'reauthenticated',
        status: 'ok',
        summary: `${entry?.name ?? connectorId} re-authenticated; sign-in recovery alert cleared.`,
        createdAt: nowIso,
      });
    }
    if (resolvedCount > 0) {
      this.onRecoveryAlertResolved?.(fingerprint, connectorId);
    }
    return resolvedCount;
  }

  /**
   * Out-of-band check against stored encrypted token expiration metadata.
   * Performs zero disk sweeps outside Dusk's own encrypted token store.
   */
  checkTokenExpiration(connectorId: string): {
    status: 'connected' | 'disconnected' | 'expired';
    alertCard: ConnectorRecoveryAlertCard | null;
  } {
    const state = this.connectorStore.getConnector(connectorId);
    const meta = this.tokenStore.getTokenMetadata(connectorId, this.now());

    if (!meta.hasToken) {
      if (state && (state.status === 'connected' || state.status === 'expired')) {
        const { card } = this.fileRecoveryAlert(
          connectorId,
          'token_revoked',
          `${getConnectorCatalogEntry(connectorId)?.name ?? connectorId} token is no longer present in the local vault. Sign in again to restore.`
        );
        return { status: 'expired', alertCard: card };
      }
      return { status: 'disconnected', alertCard: null };
    }

    if (meta.isExpired) {
      const { card } = this.fileRecoveryAlert(connectorId, 'token_expired');
      return { status: 'expired', alertCard: card };
    }

    return { status: 'connected', alertCard: null };
  }

  scanAllConnectors(): {
    checkedCount: number;
    expiredConnectorIds: string[];
    alerts: ConnectorRecoveryAlertCard[];
  } {
    let checkedCount = 0;
    const expiredConnectorIds: string[] = [];

    for (const entry of CONNECTOR_CATALOG) {
      const state = this.connectorStore.getConnector(entry.id);
      const hasToken = this.tokenStore.hasToken(entry.id);
      if (!hasToken && (!state || state.status === 'disconnected' || state.status === 'disabled')) {
        continue;
      }
      checkedCount++;
      const res = this.checkTokenExpiration(entry.id);
      if (res.status === 'expired') {
        expiredConnectorIds.push(entry.id);
      }
    }

    return {
      checkedCount,
      expiredConnectorIds,
      alerts: this.listRecoveryAlertCards(),
    };
  }

  /**
   * Runs a live health probe against the connector's configured probe endpoint.
   * Never leaks access tokens in logs, errors, or probe summaries.
   */
  async probeConnector(connectorId: string): Promise<ConnectorProbeResult> {
    const entry = getConnectorCatalogEntry(connectorId);
    if (!entry) {
      throw new Error(`Unknown connector: ${connectorId}`);
    }

    const startMs = this.now();
    const checkedAt = new Date(startMs).toISOString();
    const token = this.tokenStore.getToken(connectorId);

    if (!token) {
      return {
        connectorId: entry.id,
        ok: false,
        status: 'disconnected',
        latencyMs: 0,
        checkedAt,
        summary: `${entry.name} is not connected.`,
        needsReconnect: false,
        alertCard: null,
      };
    }

    const expiresMs = token.expiresAt ? Date.parse(token.expiresAt) : NaN;
    if (Number.isFinite(expiresMs) && expiresMs <= startMs) {
      const { card } = this.fileRecoveryAlert(entry.id, 'token_expired');
      return {
        connectorId: entry.id,
        ok: false,
        status: 'expired',
        latencyMs: 0,
        checkedAt,
        summary: card.summary,
        needsReconnect: true,
        alertCard: card,
      };
    }

    if (token.authMode === 'local_demo') {
      const latencyMs = Math.max(1, this.now() - startMs);
      this.connectorStore.upsertConnector({
        id: entry.id,
        tier: 'tier_b',
        status: 'connected',
        lastProbeAt: checkedAt,
        lastProbeOk: true,
        lastProbeLatencyMs: latencyMs,
        lastProbeError: null,
        updatedAt: checkedAt,
      });
      this.connectorStore.recordHealthEvent({
        connectorId: entry.id,
        eventType: 'probe_ok',
        status: 'ok',
        summary: `${entry.name} local demo session verified (encrypted vault healthy).`,
        latencyMs,
        createdAt: checkedAt,
      });
      this.clearRecoveryAlert(entry.id, false);
      return {
        connectorId: entry.id,
        ok: true,
        status: 'connected',
        latencyMs,
        checkedAt,
        summary: `${entry.name} local demo session healthy.`,
        needsReconnect: false,
        alertCard: null,
      };
    }

    try {
      const headers: Record<string, string> = {
        ...(entry.healthProbe.headers ?? {}),
        Authorization: `${token.tokenType} ${token.accessToken}`,
      };
      const body =
        entry.id === 'linear'
          ? JSON.stringify({ query: '{ viewer { id } }' })
          : undefined;
      const response = await this.probeTransport.probe({
        url: entry.healthProbe.url,
        method: entry.healthProbe.method,
        headers,
        body,
        timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
      });
      const latencyMs = Math.max(0, this.now() - startMs);

      if (response.status === 401 || response.status === 403) {
        const { card } = this.fileRecoveryAlert(
          entry.id,
          'token_revoked',
          `${entry.name} probe returned HTTP ${response.status} (token expired or revoked). Re-authenticate to resume sync.`
        );
        return {
          connectorId: entry.id,
          ok: false,
          status: 'expired',
          latencyMs,
          checkedAt,
          summary: card.summary,
          needsReconnect: true,
          alertCard: card,
        };
      }

      const ok = entry.healthProbe.expectedStatuses.includes(response.status);
      if (ok) {
        this.connectorStore.upsertConnector({
          id: entry.id,
          tier: 'tier_b',
          status: 'connected',
          lastProbeAt: checkedAt,
          lastProbeOk: true,
          lastProbeLatencyMs: latencyMs,
          lastProbeError: null,
          updatedAt: checkedAt,
        });
        this.connectorStore.recordHealthEvent({
          connectorId: entry.id,
          eventType: 'probe_ok',
          status: 'ok',
          summary: `${entry.healthProbe.label} responded HTTP ${response.status}.`,
          latencyMs,
          createdAt: checkedAt,
        });
        this.clearRecoveryAlert(entry.id, false);
        return {
          connectorId: entry.id,
          ok: true,
          status: 'connected',
          latencyMs,
          checkedAt,
          summary: `${entry.healthProbe.label} healthy (${latencyMs}ms).`,
          needsReconnect: false,
          alertCard: null,
        };
      }

      const errSummary = `${entry.healthProbe.label} returned unexpected HTTP ${response.status}.`;
      this.connectorStore.upsertConnector({
        id: entry.id,
        tier: 'tier_b',
        status: 'error',
        lastProbeAt: checkedAt,
        lastProbeOk: false,
        lastProbeLatencyMs: latencyMs,
        lastProbeError: errSummary,
        updatedAt: checkedAt,
      });
      this.connectorStore.recordHealthEvent({
        connectorId: entry.id,
        eventType: 'probe_failed',
        status: 'degraded',
        summary: errSummary,
        latencyMs,
        createdAt: checkedAt,
      });
      return {
        connectorId: entry.id,
        ok: false,
        status: 'error',
        latencyMs,
        checkedAt,
        summary: errSummary,
        needsReconnect: false,
        alertCard: null,
      };
    } catch (err) {
      const latencyMs = Math.max(0, this.now() - startMs);
      // Never echo raw error messages that might inadvertently contain headers/tokens.
      const rawMessage = err instanceof Error ? err.message : 'Probe request failed';
      const sanitizedError = rawMessage.includes(token.accessToken)
        ? 'Health probe request failed'
        : `${entry.healthProbe.label} unreachable: ${rawMessage.slice(0, 140)}`;
      this.connectorStore.upsertConnector({
        id: entry.id,
        tier: 'tier_b',
        status: 'error',
        lastProbeAt: checkedAt,
        lastProbeOk: false,
        lastProbeLatencyMs: latencyMs,
        lastProbeError: sanitizedError,
        updatedAt: checkedAt,
      });
      this.connectorStore.recordHealthEvent({
        connectorId: entry.id,
        eventType: 'probe_failed',
        status: 'broken',
        summary: sanitizedError,
        latencyMs,
        createdAt: checkedAt,
      });
      return {
        connectorId: entry.id,
        ok: false,
        status: 'error',
        latencyMs,
        checkedAt,
        summary: sanitizedError,
        needsReconnect: false,
        alertCard: null,
      };
    }
  }

  listRecoveryAlertCards(): ConnectorRecoveryAlertCard[] {
    const open = this.connectorStore.listOpenAlerts();
    const seenFingerprints = new Set<string>();
    const cards: ConnectorRecoveryAlertCard[] = [];
    for (const event of open) {
      const fp = event.alertFingerprint ?? recoveryAlertFingerprint(event.connectorId);
      if (seenFingerprints.has(fp)) continue;
      seenFingerprints.add(fp);
      cards.push(this.toAlertCard(event));
    }
    return cards;
  }
}
