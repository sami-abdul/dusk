import { CONNECTOR_CATALOG } from '../connectors/catalog.js';
import type { ConnectorRouteDeps } from '../connectors/routes.js';
import type { LinkedTrackerAccess } from '../collectors/trackers.js';
import type { RuntimeConfig } from '../types.js';
import { connectorCredentialSource } from './credentials.js';
import { collectLinkedAccounts, refusedSummary, type LinkedFeedResult } from './feed.js';
import { messageReaders } from './messages.js';
import { CODE_HOST_READERS, linearAuthorization } from './readers.js';
import type { GhApi, LinkedCredentialSource, LinkedHttp, LinkedReader } from './types.js';

export * from './types.js';
export * from './cards.js';
export * from './credentials.js';
export * from './feed.js';
export * from './readers.js';

/** What the sync pass asks of linked accounts. */
export interface LinkedAccountsProvider {
  /** Linear and Plane keys from linked accounts, for the tracker collectors. */
  trackerAccess(): { linear: LinkedTrackerAccess | null; plane: LinkedTrackerAccess | null };
  /** Reads every other linked account and returns its cards, health and sign-in alerts. */
  collect(config: Pick<RuntimeConfig, 'workspaces'>): Promise<LinkedFeedResult>;
  /** Records that a tracker refused a linked account's key, so it waits for a new sign-in. */
  reportRefused(connectorId: string): void;
}

export interface LinkedAccountsOptions {
  http?: LinkedHttp;
  ghApi?: GhApi;
  /** More readers by connector id, such as chat and mail. They join the code-host readers. */
  readers?: Readonly<Record<string, LinkedReader>>;
  credentials?: LinkedCredentialSource;
}

export function createLinkedAccountsProvider(
  runtime: Pick<ConnectorRouteDeps, 'connectorStore' | 'tokenStore' | 'healthMonitor'>,
  opts: LinkedAccountsOptions = {}
): LinkedAccountsProvider {
  const credentials =
    opts.credentials ?? connectorCredentialSource({ connectorStore: runtime.connectorStore, tokenStore: runtime.tokenStore });
  const readers = { ...CODE_HOST_READERS, ...messageReaders(id => runtime.connectorStore.getGeneration(id)), ...opts.readers };
  return {
    trackerAccess() {
      const all = credentials.list();
      const linear = all.find((c) => c.connectorId === 'linear');
      const plane = all.find((c) => c.connectorId === 'plane');
      const linearAuth = linearAuthorization(linear);
      return {
        linear: linearAuth ? { authorization: linearAuth } : null,
        plane: plane?.token
          ? {
              headers: (plane.via === 'oauth'
                ? { Authorization: `Bearer ${plane.token}` }
                : { 'X-API-Key': plane.token }) as Record<string, string>,
              baseUrl: plane.settings.baseUrl,
              workspace: plane.settings.workspace,
            }
          : null,
      };
    },
    reportRefused(connectorId) {
      runtime.healthMonitor.fileRecoveryAlert(connectorId, 'token_revoked', refusedSummary(connectorId));
    },
    // Async, so a throw here, such as an unreadable token vault, rejects instead of ending the sync.
    async collect(config) {
      // An account connected again since its alert, such as with a new key, no longer waits.
      for (const alert of runtime.healthMonitor.listRecoveryAlertCards()) {
        const state = runtime.connectorStore.getConnector(alert.connectorId);
        const connectedMs = state?.connectedAt ? Date.parse(state.connectedAt) : NaN;
        if (state?.status === 'connected' && connectedMs > Date.parse(alert.createdAt)) {
          runtime.healthMonitor.clearRecoveryAlert(alert.connectorId, true);
        }
      }
      // Marks tokens that ran out, so their sign-in alerts are current before the read.
      runtime.healthMonitor.scanAllConnectors();
      return collectLinkedAccounts(config, {
        credentials,
        readers,
        knownConnectorIds: CONNECTOR_CATALOG.map((e) => e.id),
        signInAlerts: () =>
          runtime.healthMonitor.listRecoveryAlertCards().map((a) => ({ connectorId: a.connectorId, summary: a.summary })),
        onAuthFailed: (id, summary) => {
          runtime.healthMonitor.fileRecoveryAlert(id, 'token_revoked', summary);
        },
        route: (id) => runtime.connectorStore.getWorkspaceRoute(id),
        http: opts.http,
        ghApi: opts.ghApi,
      });
    },
  };
}
