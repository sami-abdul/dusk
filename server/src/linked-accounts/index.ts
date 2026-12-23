import { OAuthPkceError } from '../connectors/oauth-pkce.js';
import { CONNECTOR_CATALOG, getConnectorCatalogEntry } from '../connectors/catalog.js';
import type { ConnectorRouteDeps } from '../connectors/routes.js';
import type { LinkedTrackerAccess } from '../collectors/trackers.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import { connectorCredentialSource } from './credentials.js';
import { collectLinkedAccounts, refusedSummary, type LinkedCollectOptions, type LinkedFeedResult } from './feed.js';
import { messageReaders } from './messages.js';
import { CODE_HOST_READERS, linearAuthorization } from './readers.js';
import type { GhApi, LinkedCredentialSource, LinkedHttp, LinkedReader, Renewal } from './types.js';

export * from './types.js';
export * from './cards.js';
export * from './credentials.js';
export * from './feed.js';
export * from './readers.js';

/** What the account reads ask of linked accounts. */
export interface LinkedAccountsProvider {
  /** Every connector that is read as an account, connected or not. Linear and Plane have readers of their own. */
  connectorIds(): readonly string[];
  /**
   * Renews an account's sign-in when it has run out, before the readers take it. False when its service
   * did not answer: the account cannot be read now, and nobody has to sign in again for that.
   */
  refreshExpired(connectorId: string): Promise<boolean>;
  /** Renews a sign-in its service refused during a read. */
  renew(connectorId: string): Promise<Renewal>;
  /** Linear and Plane keys from linked accounts, for the tracker collectors. */
  trackerAccess(): { linear: LinkedTrackerAccess | null; plane: LinkedTrackerAccess | null };
  /** Reads the linked accounts, or one of them, and returns its cards, health and sign-in alerts. */
  collect(config: Pick<RuntimeConfig, 'workspaces'>, opts?: Pick<LinkedCollectOptions, 'only' | 'signal' | 'onRead'>): Promise<LinkedFeedResult>;
  /**
   * Records that a tracker refused a linked account's key, so it waits for a new sign-in. Given the
   * generation the read started on, it files nothing once the account has changed, and returns false.
   */
  reportRefused(connectorId: string, generation?: number): boolean;
  /** The connector's generation now. A read that started on another one belongs to a gone account. */
  generation(connectorId: string): number;
}

export interface LinkedAccountsOptions {
  openMessages?: () => CommsItem[];
  now?: () => number;
  http?: LinkedHttp;
  ghApi?: GhApi;
  /** More readers by connector id, such as chat and mail. They join the code-host readers. */
  readers?: Readonly<Record<string, LinkedReader>>;
  credentials?: LinkedCredentialSource;
  /** The longest one account's read may take. Tests shorten it. */
  limitMs?: number;
}

export function createLinkedAccountsProvider(
  runtime: Pick<ConnectorRouteDeps, 'connectorStore' | 'tokenStore' | 'healthMonitor' | 'oauthManager'>,
  opts: LinkedAccountsOptions = {}
): LinkedAccountsProvider {
  const credentials =
    opts.credentials ?? connectorCredentialSource({ connectorStore: runtime.connectorStore, tokenStore: runtime.tokenStore, now: opts.now });
  const readers: Record<string, LinkedReader> = {
    ...CODE_HOST_READERS,
    ...messageReaders(id => runtime.connectorStore.getGeneration(id), opts.openMessages),
    ...opts.readers,
  };
  /** Sign-ins whose service said they are over. One is not sent again until it is a new one, or has a new end. */
  const over = new Map<string, string>();
  const renew = async (id: string): Promise<Renewal> => {
    const state = runtime.connectorStore.getConnector(id);
    const token = runtime.tokenStore.getToken(id);
    if (!getConnectorCatalogEntry(id)?.oauth?.supportsRefresh || state?.authMode !== 'oauth_pkce' || !token?.refreshToken ||
        (state.status !== 'connected' && state.status !== 'expired')) return 'refused';
    const grant = `${runtime.connectorStore.getGeneration(id)}:${token.expiresAt}`;
    if (over.get(id) === grant) return 'refused';
    try {
      await runtime.oauthManager.refreshToken(id);
      return 'new';
    } catch (err) {
      const said = err instanceof OAuthPkceError ? String(err.details?.providerError ?? err.code) : null;
      if (said === null || /^(?:HTTP (?:408|429|5\d\d)|server_error|temporarily_unavailable)$/.test(said)) return 'later';
      if (said === 'invalid_grant' || said === 'SCOPE_ESCALATION') over.set(id, grant);
      return 'refused';
    }
  };
  return {
    connectorIds: () => Object.keys(readers),
    async refreshExpired(id) {
      const token = runtime.tokenStore.getToken(id);
      if (!token?.refreshToken || !token.expiresAt || Date.parse(token.expiresAt) > (opts.now ?? Date.now)()) return true;
      // One that already waits for a new sign-in goes on waiting for it.
      return (await renew(id)) !== 'later' || runtime.connectorStore.getConnector(id)?.status === 'expired';
    },
    renew,
    trackerAccess() {
      const all = credentials.list();
      const linear = all.find((c) => c.connectorId === 'linear');
      const plane = all.find((c) => c.connectorId === 'plane');
      const linearAuth = linearAuthorization(linear);
      return {
        linear: linearAuth ? { authorization: linearAuth, generation: linear?.generation } : null,
        plane: plane?.token
          ? {
              generation: plane.generation,
              headers: (plane.via === 'oauth'
                ? { Authorization: `Bearer ${plane.token}` }
                : { 'X-API-Key': plane.token }) as Record<string, string>,
              baseUrl: plane.settings.baseUrl,
              workspace: plane.settings.workspace,
            }
          : null,
      };
    },
    reportRefused(connectorId, generation) {
      const summary = refusedSummary(connectorId);
      if (generation === undefined) {
        runtime.healthMonitor.fileRecoveryAlert(connectorId, 'token_revoked', summary);
        return true;
      }
      return runtime.healthMonitor.fileRecoveryAlertIfCurrent(connectorId, generation, 'token_revoked', summary);
    },
    generation(connectorId) {
      return runtime.connectorStore.getGeneration(connectorId);
    },
    // Async, so a throw here, such as an unreadable token vault, rejects instead of ending the caller.
    async collect(config, { only, signal, onRead } = {}) {
      // An account connected again since its alert, such as with a new key, no longer waits.
      for (const alert of runtime.healthMonitor.listRecoveryAlertCards()) {
        if (only !== undefined && alert.connectorId !== only) continue;
        const state = runtime.connectorStore.getConnector(alert.connectorId);
        const connectedMs = state?.connectedAt ? Date.parse(state.connectedAt) : NaN;
        if (state?.status === 'connected' && connectedMs > Date.parse(alert.createdAt)) {
          runtime.healthMonitor.clearRecoveryAlert(alert.connectorId, true);
        }
      }
      // Marks tokens that ran out, so their sign-in alerts are current before the read.
      if (only === undefined) runtime.healthMonitor.scanAllConnectors();
      else runtime.healthMonitor.scanConnector(only);
      return collectLinkedAccounts(config, {
        credentials,
        readers,
        knownConnectorIds: CONNECTOR_CATALOG.map((e) => e.id),
        signInAlerts: () =>
          runtime.healthMonitor.listRecoveryAlertCards().map((a) => ({ connectorId: a.connectorId, summary: a.summary })),
        onAuthFailed: (id, summary, generation) => {
          if (generation === undefined) {
            runtime.healthMonitor.fileRecoveryAlert(id, 'token_revoked', summary);
            return true;
          }
          return runtime.healthMonitor.fileRecoveryAlertIfCurrent(id, generation, 'token_revoked', summary);
        },
        renew,
        generation: (id) => runtime.connectorStore.getGeneration(id),
        route: (id) => runtime.connectorStore.getWorkspaceRoute(id),
        http: opts.http,
        ghApi: opts.ghApi,
      }, undefined, { only, signal, onRead, limitMs: opts.limitMs });
    },
  };
}
