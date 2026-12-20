export type ConnectorTier = 'tier_a' | 'tier_b' | 'tier_c';

export type ConnectorCategory = 'code_and_trackers' | 'client_and_team_comms';

export type ConnectorSendPolicy = 'confirm_before_send' | 'read_only';

export type ConnectorConnectionStatus =
  | 'disconnected'
  | 'connected'
  | 'expired'
  | 'error'
  | 'disabled';

export type ConnectorAuthMode = 'oauth_pkce' | 'local_demo' | 't3_reuse' | 'remote_oauth';

export type WorkspaceRouteMode = 'all' | 'selected';

export interface WorkspaceRoute {
  mode: WorkspaceRouteMode;
  workspaceIds: string[];
  updatedAt: string | null;
}

export interface ConnectorScopeDetail {
  scope: string;
  label: string;
  access: 'read' | 'draft';
}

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
}

export interface ConnectorNudgeRule {
  mentionLabel: string;
  ctaLabel: string;
  keywords: string[];
  regexSources: string[];
}

export interface ConnectorCatalogEntry {
  id: string;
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
  authMode: 'oauth_pkce' | 'local_demo';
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
  authMode: 'oauth_pkce' | 'local_demo' | null;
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

export interface ConnectorHealthEventRow {
  id: string;
  connectorId: string;
  eventType:
    | 'probe_ok'
    | 'probe_failed'
    | 'token_expired'
    | 'token_revoked'
    | 'reauthenticated';
  status: 'ok' | 'degraded' | 'expired' | 'broken';
  summary: string;
  latencyMs: number | null;
  alertFingerprint: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface ConnectorRecoveryAlertCard {
  id: string;
  fingerprint: string;
  connectorId: string;
  connectorName: string;
  kind: 'connector_alert';
  priority: 'high';
  status: 'open';
  title: string;
  summary: string;
  reason: 'token_expired' | 'token_revoked' | 'probe_auth_failed';
  createdAt: string;
  updatedAt: string;
  actionLabel: string;
  actionConnectorId: string;
}

export interface DiscoveredT3McpServer {
  name: string;
  transport: 'http' | 'sse' | 'stdio' | 'unknown';
  endpointSummary: string;
  capabilities: string[];
  status: 'available' | 'degraded' | 'unavailable';
  source: 't3_api';
}

export interface T3McpReuseEntry extends DiscoveredT3McpServer {
  connectorKey: string;
  enabled: boolean;
  routing: WorkspaceRoute;
  updatedAt: string | null;
}

export type RemoteMcpTransport = 'http' | 'sse' | 'stdio';

export interface RemoteMcpServerRow {
  id: string;
  name: string;
  transport: RemoteMcpTransport;
  endpoint: string;
  source: 'remote_oauth' | 'imported_mcp';
  oauthIssuer: string | null;
  oauthAuthorizationEndpoint: string | null;
  oauthTokenEndpoint: string | null;
  oauthScopes: string[];
  requiresAuth: boolean;
  status: 'needs_auth' | 'connected' | 'error' | 'disabled';
  redactedSecretsCount: number;
  enabled: boolean;
  routing: WorkspaceRoute;
  createdAt: string;
  updatedAt: string;
}

export interface McpImportPreviewServer {
  name: string;
  transport: RemoteMcpTransport;
  endpoint: string;
  redactedSecretsCount: number;
  redactedCategories: string[];
  requiresAuth: true;
  authGuidance: string;
}

export interface McpImportPreviewResult {
  servers: McpImportPreviewServer[];
  redactedSecretsCount: number;
  redactedCategories: string[];
  notice: string;
  warnings: string[];
}

export interface ConnectorPrivacyPolicy {
  diskSweepEnabled: false;
  encryptedTokenStore: true;
  storageCipher: 'AES-256-GCM';
  confirmBeforeSendRequired: true;
  zeroUnattendedExternalSends: true;
}

export interface ConnectorPublicItem {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  scopes: string[];
  scopeDetails: ConnectorScopeDetail[];
  sendPolicy: ConnectorSendPolicy;
  oauthConfigured: boolean;
  clientIdEnvVar: string;
  status: ConnectorConnectionStatus;
  accountLabel: string | null;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  connectedAt: string | null;
  authMode: ConnectorAuthMode | null;
  probe: {
    ok: boolean | null;
    checkedAt: string | null;
    latencyMs: number | null;
    error: string | null;
    label: string;
  };
  routing: WorkspaceRoute;
  nudge: ConnectorNudgeRule;
}

export interface ConnectorsOverviewResponse {
  privacy: ConnectorPrivacyPolicy;
  t3Bridge: {
    available: boolean;
    error?: string;
    servers: T3McpReuseEntry[];
  };
  connectors: ConnectorPublicItem[];
  remoteMcps: RemoteMcpServerRow[];
  dismissedNudges: string[];
  healthAlerts: ConnectorRecoveryAlertCard[];
}
