import { CONNECTOR_CATALOG, getConnectorCatalogEntry } from './catalog.js';
import { savedCounts } from './closed.js';
import type { ConnectorStore } from './store.js';
import { nothingSaved, type EncryptedTokenStore } from './token-store.js';
import type { ConnectorHealthEventRow, ConnectorProbeResult, ConnectorRecoveryAlertCard, ConnectorStateRow } from './types.js';

import { BRAND } from '@dusk/shared/brand';
import { ghSignIn, ghTrouble, type GhSignIn } from '../adapters/gh-cli.js';
import { apiKeyService, apiKeyVerdict, isSetupService, mailboxOwner } from './api-keys.js';

const DEFAULT_PROBE_TIMEOUT_MS = 6_000;
const MAX_PROBE_BODY_BYTES = 64 * 1024;

/** Reads at most `limit` bytes of a response body, so a hostile endpoint cannot exhaust memory. */
async function readBoundedText(res: Response, limit: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value.subarray(0, Math.max(0, limit - size)));
      size += value.length;
      if (size >= limit) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Slack answers `auth.test` with HTTP 200 even for a dead token, and says so in `{ ok: false }`. */
const SLACK_AUTH_ERRORS = new Set([
  'invalid_auth',
  'not_authed',
  'account_inactive',
  'token_revoked',
  'token_expired',
  'org_login_required',
  'ekm_access_denied',
]);
const SLACK_OTHER_ERRORS = new Set([
  'missing_scope',
  'not_allowed_token_type',
  'ratelimited',
  'request_timeout',
  'fatal_error',
  'internal_error',
  'service_unavailable',
  'team_added_to_org',
  'invalid_arguments',
]);

type BodyVerdict = { kind: 'ok' } | { kind: 'auth'; code: string } | { kind: 'error'; code: string };

export function slackProbeVerdict(body: string | undefined): BodyVerdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? '');
  } catch {
    return { kind: 'error', code: 'unreadable_response' };
  }
  if (!parsed || typeof parsed !== 'object') return { kind: 'error', code: 'unreadable_response' };
  const record = parsed as { ok?: unknown; error?: unknown };
  if (record.ok === true) return { kind: 'ok' };
  // Only codes from Slack's documented list are repeated. Anything else is reported as unknown.
  const raw = typeof record.error === 'string' ? record.error : '';
  if (SLACK_AUTH_ERRORS.has(raw)) return { kind: 'auth', code: raw };
  return { kind: 'error', code: SLACK_OTHER_ERRORS.has(raw) ? raw : 'unknown_error' };
}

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
  /** The start of the body, for providers that report a refused token inside a 200 answer. */
  body?: string;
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
        // The probe carries the account's access token, so it never follows a redirect.
        redirect: 'error',
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      return {
        status: res.status,
        ok: res.ok,
        body: await readBoundedText(res, MAX_PROBE_BODY_BYTES),
      };
    },
  };
}

export type { ConnectorProbeResult };

export interface ConnectorHealthMonitorOptions {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  probeTransport?: HealthProbeTransport;
  now?: () => number;
  /** Optional hook so the host Inbox store can reflect the single deduplicated recovery alert card. */
  onRecoveryAlertUpsert?: (card: ConnectorRecoveryAlertCard) => void;
  /** Optional hook so the host Inbox store automatically clears the alert card on re-auth. */
  onRecoveryAlertResolved?: (fingerprint: string, connectorId: string) => void;
  /** The GitHub CLI's sign-in, for GitHub connected through it. */
  ghSignIn?: () => Promise<GhSignIn>;
  /** Whether Dusk's own settings file still holds a key, for a service connected through it. */
  settingsFileHasKey?: (serviceId: 'linear' | 'plane') => boolean;
  /** Whether a tool that was connected another way is read with the key in its settings file now. */
  fileKeyWins?: (connectorId: string) => boolean;
  /** Asks a service whether a browser sign-in still works. */
  checkSignIn?: (connectorId: string, generation: number) => Promise<SignInCheck>;
}

/** How a browser sign-in stands at its service, with a sentence for the person. */
export interface SignInCheck {
  state: 'ok' | 'signed_out' | 'failed';
  words: string;
}

export function recoveryAlertFingerprint(connectorId: string): string {
  return `connector_auth_recovery:${connectorId}`;
}

/** Said of a tool whose key or sign-in is not in Dusk's file any more. */
function goneWords(connectorId: string): string {
  const name = getConnectorCatalogEntry(connectorId)?.name ?? connectorId;
  return `${BRAND.name} no longer has your ${name} key or sign-in. Connect ${name} again.`;
}

/** Whether a tool waits only because its key or sign-in was gone from the file, so it goes on once that is back. */
export const waitsForFile = (state: Pick<ConnectorStateRow, 'id' | 'status' | 'lastProbeError'> | null): boolean =>
  state?.status === 'expired' && state.lastProbeError === goneWords(state.id);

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
    this.ghSignIn = opts.ghSignIn ?? (() => ghSignIn());
    this.settingsFileHasKey = opts.settingsFileHasKey ?? (() => false);
    this.fileKeyWins = opts.fileKeyWins ?? (() => false);
    this.checkSignIn = opts.checkSignIn;
  }

  private readonly ghSignIn: () => Promise<GhSignIn>;
  private readonly settingsFileHasKey: (serviceId: 'linear' | 'plane') => boolean;
  private readonly fileKeyWins: (connectorId: string) => boolean;
  private readonly checkSignIn: ConnectorHealthMonitorOptions['checkSignIn'];

  /** A connection that keeps no token: through the GitHub CLI, or a key in Dusk's own settings file. */
  private tokenlessMode(connectorId: string): 'gh_cli' | 'settings_file' | null {
    const mode = this.connectorStore.getConnector(connectorId)?.authMode;
    return mode === 'gh_cli' || mode === 'settings_file' ? mode : null;
  }

  private settingsKeyPresent(connectorId: string) {
    try {
      return (connectorId === 'linear' || connectorId === 'plane') && this.settingsFileHasKey(connectorId);
    } catch {
      return false;
    }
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
   * Files the recovery alert only while the connector is still on `generation`. A refusal that
   * reaches here after the user disconnected and linked another account belongs to the old one, and
   * must not mark the new one expired. Returns whether it filed.
   */
  fileRecoveryAlertIfCurrent(
    connectorId: string,
    generation: number,
    reason: 'token_expired' | 'token_revoked',
    summary?: string
  ): boolean {
    if (this.connectorStore.getGeneration(connectorId) !== generation) return false;
    this.fileRecoveryAlert(connectorId, reason, summary);
    return true;
  }

  /** The account answered a read, which is as good as a check: one that failed before is over. */
  clearFailedCheck(connectorId: string, generation: number): void {
    if (this.connectorStore.getConnector(connectorId)?.status !== 'error') return;
    if (this.connectorStore.getGeneration(connectorId) !== generation) return;
    const nowIso = new Date(this.now()).toISOString();
    this.connectorStore.upsertConnector({
      id: connectorId, tier: 'tier_b', status: 'connected',
      lastProbeAt: nowIso, lastProbeOk: true, lastProbeLatencyMs: null, lastProbeError: null, updatedAt: nowIso,
    });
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
    const tokenless = this.tokenlessMode(connectorId);
    // A connection that keeps no token is checked also while the saved ones cannot be opened.
    const meta = savedCounts(state) ? this.tokenStore.getTokenMetadata(connectorId, this.now()) : nothingSaved();

    if (!meta.hasToken && tokenless) {
      if (state?.status === 'disconnected' || state?.status === 'disabled') return { status: 'disconnected', alertCard: null };
      // The GitHub CLI is asked in the live check. A settings file is read here: a key that went
      // missing raises the sign-in alert.
      if (tokenless === 'settings_file' && !this.settingsKeyPresent(connectorId)) {
        const { card } = this.fileRecoveryAlert(
          connectorId,
          'token_revoked',
          `The ${getConnectorCatalogEntry(connectorId)?.name ?? connectorId} key is no longer in ${connectorId}.env. Add it again, or connect with a key.`
        );
        return { status: 'expired', alertCard: card };
      }
      return { status: state?.status === 'expired' ? 'expired' : 'connected', alertCard: null };
    }

    if (!meta.hasToken) {
      // Also for one whose last check failed: without the alert its cards would close.
      if (state && state.status !== 'disconnected' && state.status !== 'disabled') {
        const { card } = this.fileRecoveryAlert(connectorId, 'token_revoked', goneWords(connectorId));
        return { status: 'expired', alertCard: card };
      }
      return { status: 'disconnected', alertCard: null };
    }

    if (meta.isExpired) {
      const { card } = this.fileRecoveryAlert(connectorId, 'token_expired');
      return { status: 'expired', alertCard: card };
    }

    if (waitsForFile(state)) {
      this.connectorStore.upsertConnector({
        id: connectorId, tier: 'tier_b', status: 'connected', lastProbeOk: null, lastProbeError: null, updatedAt: new Date(this.now()).toISOString(),
      });
      this.clearRecoveryAlert(connectorId, false);
    }
    return { status: 'connected', alertCard: null };
  }

  /**
   * Checks one connector's stored sign-in, as `scanAllConnectors` does for each. Null when it has none,
   * none that is read, or one that nobody can look at now, which says nothing about it.
   */
  scanConnector(connectorId: string): 'connected' | 'disconnected' | 'expired' | null {
    // Nobody has to sign in again to a tool Dusk does not read. An older version may have asked for it.
    if (!isSetupService(connectorId)) {
      this.clearRecoveryAlert(connectorId, false);
      return null;
    }
    const state = this.connectorStore.getConnector(connectorId);
    const saved = savedCounts(state) ? this.tokenStore.lookUp(connectorId, this.now()) : nothingSaved();
    if (!saved) return null;
    if (!saved.hasToken && (!state || state.status === 'disconnected' || state.status === 'disabled')) return null;
    return this.checkTokenExpiration(connectorId).status;
  }

  scanAllConnectors(): {
    checkedCount: number;
    expiredConnectorIds: string[];
    alerts: ConnectorRecoveryAlertCard[];
  } {
    let checkedCount = 0;
    const expiredConnectorIds: string[] = [];

    for (const entry of CONNECTOR_CATALOG) {
      const status = this.scanConnector(entry.id);
      if (!status) continue;
      checkedCount++;
      if (status === 'expired') expiredConnectorIds.push(entry.id);
    }

    return {
      checkedCount,
      expiredConnectorIds,
      alerts: this.listRecoveryAlertCards(),
    };
  }

  /** Checks a connection that keeps no token: the GitHub CLI's sign-in, or the settings file's key. */
  private async probeTokenless(
    connectorId: string,
    mode: 'gh_cli' | 'settings_file',
    startMs: number,
    checkedAt: string,
    generation: number
  ): Promise<ConnectorProbeResult> {
    const entry = getConnectorCatalogEntry(connectorId)!;
    let ok: boolean;
    let account: string | null = null;
    let trouble = `The ${entry.name} key is no longer in ${connectorId}.env. Add it again, or connect with a key.`;
    if (mode === 'gh_cli') {
      const gh = await this.ghSignIn().catch((): GhSignIn => ({ installed: true, login: null, unknown: true }));
      // Without the gh command, or without a clear answer from it, nothing is concluded: no alert.
      if (!gh.installed || gh.unknown) {
        const current = this.connectorStore.getConnector(connectorId)?.status;
        const status = current && current !== 'disabled' ? current : 'connected';
        return {
          connectorId, ok: false, status, latencyMs: Math.max(0, this.now() - startMs), checkedAt,
          summary: 'The GitHub CLI could not be checked right now.', needsReconnect: false, alertCard: null,
        };
      }
      ok = Boolean(gh.login);
      account = gh.login;
      // The environment is read once, as the service starts.
      const next = gh.refused?.fromOutside ? `Put in a new one and start ${BRAND.name} again` : 'Run gh auth login';
      trouble = `${ghTrouble(gh)} ${next}, or connect ${entry.name} with a token.`;
    } else {
      ok = this.settingsKeyPresent(connectorId);
    }
    const latencyMs = Math.max(0, this.now() - startMs);
    if (this.connectorStore.getGeneration(connectorId) !== generation || this.tokenlessMode(connectorId) !== mode) {
      return {
        connectorId, ok: false, status: 'disconnected', latencyMs, checkedAt,
        summary: `${entry.name} was disconnected while it was being checked.`, needsReconnect: false, alertCard: null,
      };
    }
    if (!ok) {
      const { card } = this.fileRecoveryAlert(connectorId, 'token_revoked', trouble);
      return { connectorId, ok: false, status: 'expired', latencyMs, checkedAt, summary: card.summary, needsReconnect: true, alertCard: card };
    }
    this.connectorStore.upsertConnector({
      id: connectorId,
      tier: 'tier_b',
      status: 'connected',
      ...(account ? { accountLabel: account } : {}),
      lastProbeAt: checkedAt,
      lastProbeOk: true,
      lastProbeLatencyMs: latencyMs,
      lastProbeError: null,
      updatedAt: checkedAt,
    });
    this.clearRecoveryAlert(connectorId, false);
    const summary = mode === 'gh_cli' ? `GitHub CLI signed in as ${account}.` : `Key found in ${connectorId}.env.`;
    return { connectorId, ok: true, status: 'connected', latencyMs, checkedAt, summary, needsReconnect: false, alertCard: null };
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
    const token = savedCounts(this.connectorStore.getConnector(entry.id)) ? this.tokenStore.getToken(connectorId) : null;
    const generation = this.connectorStore.getGeneration(entry.id);
    // A disconnect while the request was in flight wins: the answer must not mark it connected.
    const disconnectedMeanwhile = (latencyMs: number): ConnectorProbeResult | null =>
      this.connectorStore.getGeneration(entry.id) !== generation || !this.tokenStore.hasToken(entry.id)
        ? {
            connectorId: entry.id,
            ok: false,
            status: 'disconnected',
            latencyMs,
            checkedAt,
            summary: `${entry.name} was disconnected while it was being checked.`,
            needsReconnect: false,
            alertCard: null,
          }
        : null;

    const tokenless = token ? null : this.tokenlessMode(entry.id);
    if (tokenless) return this.probeTokenless(entry.id, tokenless, startMs, checkedAt, generation);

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

    if (token.authMode === 'remote_oauth') {
      // The session goes only to the address it was made for, which this monitor does not know.
      const answer = await this.checkSignIn?.(entry.id, generation).catch((): SignInCheck => ({ state: 'failed', words: `${entry.name} could not be checked.` }))
        ?? { state: 'failed' as const, words: `${entry.name} could not be checked.` };
      const latencyMs = Math.max(0, this.now() - startMs);
      const stale = disconnectedMeanwhile(latencyMs);
      if (stale) return stale;
      if (answer.state === 'signed_out') {
        const { card } = this.fileRecoveryAlert(entry.id, 'token_revoked', answer.words);
        return { connectorId: entry.id, ok: false, status: 'expired', latencyMs, checkedAt, summary: card.summary, needsReconnect: true, alertCard: card };
      }
      const ok = answer.state === 'ok';
      const status = ok ? 'connected' : 'error';
      this.connectorStore.upsertConnector({
        id: entry.id, tier: 'tier_b', status, lastProbeAt: checkedAt, lastProbeOk: ok, lastProbeLatencyMs: latencyMs,
        lastProbeError: ok ? null : answer.words, updatedAt: checkedAt,
      });
      this.connectorStore.recordHealthEvent({
        connectorId: entry.id, eventType: ok ? 'probe_ok' : 'probe_failed', status: ok ? 'ok' : 'degraded', summary: answer.words, latencyMs, createdAt: checkedAt,
      });
      if (ok) this.clearRecoveryAlert(entry.id, false);
      return { connectorId: entry.id, ok, status, latencyMs, checkedAt, summary: answer.words, needsReconnect: false, alertCard: null };
    }

    try {
      const keyService = token.authMode === 'api_key' ? apiKeyService(entry.id) : undefined;
      const keyRequest = keyService?.request(token.accessToken, token.settings ?? {});
      const headers: Record<string, string> = keyRequest?.headers ?? {
        ...(entry.healthProbe.headers ?? {}),
        Authorization: `${token.tokenType} ${token.accessToken}`,
      };
      const body = keyRequest
        ? keyRequest.body
        : entry.id === 'linear'
          ? JSON.stringify({ query: '{ viewer { id } }' })
          : undefined;
      const response = await this.probeTransport.probe({
        url: keyRequest?.url ?? entry.healthProbe.url,
        method: keyRequest?.method ?? entry.healthProbe.method,
        headers,
        body,
        timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
      });
      const latencyMs = Math.max(0, this.now() - startMs);
      const stale = disconnectedMeanwhile(latencyMs);
      if (stale) return stale;

      const keyVerdict = keyService ? apiKeyVerdict(entry.id, response, token.settings ?? {}) : null;
      const verdict =
        keyVerdict
          ? keyVerdict.ok
            ? ({ kind: 'ok' } as const)
            : keyVerdict.refused
              ? ({ kind: 'auth', code: 'key_refused' } as const)
              : ({ kind: 'error', code: `http_${response.status}` } as const)
          : entry.healthProbe.bodyCheck === 'slack_ok' && entry.healthProbe.expectedStatuses.includes(response.status)
            ? slackProbeVerdict(response.body)
            : ({ kind: 'ok' } as const);

      if (verdict.kind === 'auth') {
        const { card } = this.fileRecoveryAlert(
          entry.id,
          verdict.code === 'token_expired' ? 'token_expired' : 'token_revoked',
          keyVerdict
            ? `${entry.name} no longer accepts the key. Connect it again with a new key.`
            : `${entry.name} refused the session (${verdict.code}). Sign in again to resume sync.`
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

      if (!keyVerdict && (response.status === 401 || response.status === 403)) {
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

      const ok = (keyVerdict ? keyVerdict.ok : entry.healthProbe.expectedStatuses.includes(response.status)) && verdict.kind === 'ok';
      if (ok) {
        const me = keyVerdict?.ok ? keyVerdict.me : entry.id === 'outlook-zoho' ? mailboxOwner(response.body) : null;
        this.connectorStore.upsertConnector({
          id: entry.id,
          tier: 'tier_b',
          status: 'connected',
          lastProbeAt: checkedAt,
          lastProbeOk: true,
          lastProbeLatencyMs: latencyMs,
          lastProbeError: null,
          ...(me ? { metadata: { ...this.connectorStore.getConnector(entry.id)?.metadata, me } } : {}),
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

      const errSummary =
        verdict.kind === 'error'
          ? `${entry.healthProbe.label} reported ${verdict.code}.`
          : `${entry.healthProbe.label} returned unexpected HTTP ${response.status}.`;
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
      const stale = disconnectedMeanwhile(latencyMs);
      if (stale) return stale;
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

  /** The tools that need a new sign-in. Not one that goes on with the key in its settings file. */
  listRecoveryAlertCards(): ConnectorRecoveryAlertCard[] {
    const open = this.connectorStore.listOpenAlerts().filter((event) => !this.fileKeyWins(event.connectorId));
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
