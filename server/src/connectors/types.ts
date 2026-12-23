import type {
  ConnectorAuthMode, ConnectorCategory, ConnectorConnectionStatus, ConnectorHealthEvent, ConnectorNudgeRule,
  ConnectorScopeDetail, ConnectorSendPolicy, RemoteMcpServer, ToolId,
} from '@dusk/shared/types';

// What the browser sees is a shared contract (`@dusk/shared`). This file adds the records that
// never leave the server: catalog settings, stored tokens and database rows.
export type {
  ConnectorAuthMode, ConnectorCategory, ConnectorConnectionStatus, ConnectorHealthResponse, ConnectorNudgeRule,
  ConnectorPrivacyPolicy, ConnectorProbeResponse, ConnectorProbeResult, ConnectorPublicItem,
  ConnectorRecoveryAlertCard, ConnectorScopeDetail, ConnectorSendPolicy, ConnectorsOverviewResponse,
  ConnectorSetupResponse, ConnectResponse,
  DiscoveredT3McpServer, DismissNudgeResponse, McpImportPreviewResponse, McpImportPreviewResult,
  McpImportPreviewServer, OAuthStartResponse, OAuthStartResult, RemoteMcpTransport, T3McpBridge, T3McpReuseEntry,
  WorkspaceRoute, WorkspaceRouteMode,
} from '@dusk/shared/types';
export type RemoteMcpServerRow = RemoteMcpServer;
export type ConnectorHealthEventRow = ConnectorHealthEvent;

export type ConnectorTier = 'tier_a' | 'tier_b' | 'tier_c';

export interface ConnectorOAuthConfig {
  authorizationUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  pkceRequired: true;
  challengeMethod: 'S256';
  clientIdEnvVar: string;
  clientSecretEnvVar?: string;
  supportsRefresh: boolean;
  defaultScopes: string[];
  extraAuthParams?: Record<string, string>;
}

export interface ConnectorHealthProbeConfig {
  url: string;
  method: 'GET' | 'POST';
  expectedStatuses: number[];
  label: string;
  headers?: Record<string, string>;
  /** Slack reports a refused token as `{ ok: false }` inside a 200 answer, so its body is read too. */
  bodyCheck?: 'slack_ok';
}

export interface ConnectorCatalogEntry {
  id: ToolId;
  name: string;
  category: ConnectorCategory;
  description: string;
  scopes: string[];
  scopeDetails: ConnectorScopeDetail[];
  sendPolicy: ConnectorSendPolicy;
  oauth: ConnectorOAuthConfig;
  healthProbe: ConnectorHealthProbeConfig;
  nudge: ConnectorNudgeRule;
}

/**
 * Internal server-only token payload stored encrypted at rest via AES-256-GCM.
 * NEVER serialize or return this object over HTTP routes or logs.
 */
export interface StoredOAuthToken {
  connectorId: string;
  accessToken: string;
  refreshToken?: string | null;
  tokenType: string;
  scope: string;
  scopes: string[];
  expiresAt: string | null;
  obtainedAt: string;
  accountLabel: string | null;
  authMode: 'oauth_pkce' | 'local_demo' | 'api_key';
  /** For `api_key`: settings stored beside the key, such as Plane's workspace. Never secret. */
  settings?: Record<string, string>;
}

/**
 * Safe non-secret summary derived from a stored token.
 */
export interface TokenMetadataSummary {
  hasToken: boolean;
  tokenType: string | null;
  scopes: string[];
  expiresAt: string | null;
  obtainedAt: string | null;
  accountLabel: string | null;
  authMode: 'oauth_pkce' | 'local_demo' | 'api_key' | null;
  isExpired: boolean;
}

export interface ConnectorStateRow {
  id: string;
  tier: ConnectorTier;
  status: ConnectorConnectionStatus;
  accountLabel: string | null;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  connectedAt: string | null;
  lastProbeAt: string | null;
  lastProbeOk: boolean | null;
  lastProbeLatencyMs: number | null;
  lastProbeError: string | null;
  authMode: ConnectorAuthMode | null;
  metadata: Record<string, unknown>;
  updatedAt: string;
}
