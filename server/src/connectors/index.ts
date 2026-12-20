import type { DatabaseSync } from 'node:sqlite';
import {
  ConnectorHealthMonitor,
  type HealthProbeTransport,
} from './health-monitor.js';
import {
  OAuthPkceManager,
  type OAuthHttpTransport,
} from './oauth-pkce.js';
import { OutboundSendGuard } from './send-guard.js';
import { ConnectorStore } from './store.js';
import {
  createPairedT3McpProvider,
  T3McpReuseService,
  type T3McpProvider,
} from './t3-mcp-reuse.js';
import { EncryptedTokenStore } from './token-store.js';
import type { ConnectorRouteDeps } from './routes.js';

export * from './types.js';
export * from './catalog.js';
export * from './token-store.js';
export * from './store.js';
export * from './oauth-pkce.js';
export * from './send-guard.js';
export * from './health-monitor.js';
export * from './t3-mcp-reuse.js';
export * from './mcp-import.js';
export * from './routes.js';

export interface CreateConnectorRuntimeOptions {
  db: DatabaseSync;
  /** Directory inside Dusk's own user data dir for encrypted vault & key (`null` for in-memory). */
  vaultDir: string | null;
  allowedOrigins: ReadonlySet<string>;
  defaultOrigin: string;
  masterKey?: Buffer;
  t3McpProvider?: T3McpProvider;
  t3ApiBaseUrl?: string | null;
  oauthTransport?: OAuthHttpTransport;
  probeTransport?: HealthProbeTransport;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

/**
 * Wires all Phase 4 consent-first Connector services with ZERO silent disk sweeps on boot.
 */
export function createConnectorRuntime(opts: CreateConnectorRuntimeOptions): ConnectorRouteDeps {
  const connectorStore = new ConnectorStore(opts.db);
  const tokenStore = new EncryptedTokenStore({
    vaultDir: opts.vaultDir,
    masterKey: opts.masterKey,
  });
  const healthMonitor = new ConnectorHealthMonitor({
    connectorStore,
    tokenStore,
    probeTransport: opts.probeTransport,
    now: opts.now,
  });
  const oauthManager = new OAuthPkceManager({
    tokenStore,
    connectorStore,
    allowedOrigins: opts.allowedOrigins,
    transport: opts.oauthTransport,
    env: opts.env,
    now: opts.now,
    onReauthenticated: (connectorId) => {
      healthMonitor.clearRecoveryAlert(connectorId, true);
    },
  });
  const t3Provider =
    opts.t3McpProvider ??
    createPairedT3McpProvider({
      t3ApiBaseUrl: opts.t3ApiBaseUrl ?? opts.env?.DUSK_T3_MCP_LIST_URL ?? null,
    });
  const t3McpReuse = new T3McpReuseService(connectorStore, t3Provider);
  const sendGuard = new OutboundSendGuard({ now: opts.now });

  return {
    connectorStore,
    tokenStore,
    oauthManager,
    t3McpReuse,
    healthMonitor,
    sendGuard,
    defaultOrigin: opts.defaultOrigin,
  };
}
