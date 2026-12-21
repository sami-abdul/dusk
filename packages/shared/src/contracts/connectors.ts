/**
 * Outside accounts as the server shows them to the browser. Phase 4 owns this file.
 *
 * None of these records has a field for a credential. Tokens stay encrypted in the server's own
 * store, and the server builds each record field by field, so nothing it holds privately rides
 * along. Types that only the server uses, such as the stored token and the catalog's OAuth
 * settings, stay in `server/src/connectors/types.ts`.
 */

export const CONNECTOR_CATEGORIES = ['code_and_trackers', 'client_and_team_comms'] as const;
export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number];

/**
 * A connector only reads, or prepares drafts that a person confirms one by one. There is no
 * policy for sending without a confirmation.
 */
export const CONNECTOR_SEND_POLICIES = ['confirm_before_send', 'read_only'] as const;
export type ConnectorSendPolicy = (typeof CONNECTOR_SEND_POLICIES)[number];

export const CONNECTOR_STATUSES = ['disconnected', 'connected', 'expired', 'error', 'disabled'] as const;
export type ConnectorConnectionStatus = (typeof CONNECTOR_STATUSES)[number];

export const CONNECTOR_AUTH_MODES = ['oauth_pkce', 'local_demo', 't3_reuse', 'remote_oauth'] as const;
export type ConnectorAuthMode = (typeof CONNECTOR_AUTH_MODES)[number];

/** Which workspaces a connector feeds: every one, or the listed ones. */
export const WORKSPACE_ROUTE_MODES = ['all', 'selected'] as const;
export type WorkspaceRouteMode = (typeof WORKSPACE_ROUTE_MODES)[number];

export interface WorkspaceRoute {
  mode: WorkspaceRouteMode;
  workspaceIds: string[];
  updatedAt: string | null;
}

/** One permission the operator agrees to, in words, before a connector is used. */
export interface ConnectorScopeDetail {
  scope: string;
  label: string;
  access: 'read' | 'draft';
}

/** When a card mentions a connector that is not connected, the inbox may offer it once. */
export interface ConnectorNudgeRule {
  mentionLabel: string;
  ctaLabel: string;
  keywords: string[];
  regexSources: string[];
}

/** The promises the connectors platform makes, sent with every overview so the interface can show them. */
export interface ConnectorPrivacyPolicy {
  diskSweepEnabled: false;
  encryptedTokenStore: true;
  storageCipher: 'AES-256-GCM';
  confirmBeforeSendRequired: true;
  zeroUnattendedExternalSends: true;
}

// ---- Tier A: tools the paired T3 server already has ----

/**
 * A T3 MCP server's name as both the tools screen in setup and Settings accept it. Names may hold
 * a scope such as `@team/server`.
 */
export const T3_MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9._:@/-]{1,80}$/;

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

export interface T3McpBridge {
  available: boolean;
  error?: string;
  servers: T3McpReuseEntry[];
}

// ---- Tier C: remote and imported MCP servers ----

export const REMOTE_MCP_TRANSPORTS = ['http', 'sse', 'stdio'] as const;
export type RemoteMcpTransport = (typeof REMOTE_MCP_TRANSPORTS)[number];

/** A remote or imported MCP server. Secrets found in an imported file are removed and only counted. */
export interface RemoteMcpServer {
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

export type McpImportPreviewResponse = { ok: true } & McpImportPreviewResult;

// ---- Tier B: accounts connected with OAuth ----

/** A card in the inbox that asks the operator to sign in again. */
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

export interface ConnectorProbeSummary {
  ok: boolean | null;
  checkedAt: string | null;
  latencyMs: number | null;
  error: string | null;
  label: string;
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
  /** The name of the setting that holds the OAuth client id, never its value. */
  clientIdEnvVar: string;
  status: ConnectorConnectionStatus;
  accountLabel: string | null;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  connectedAt: string | null;
  authMode: ConnectorAuthMode | null;
  probe: ConnectorProbeSummary;
  routing: WorkspaceRoute;
  nudge: ConnectorNudgeRule;
}

/** `GET /api/connectors`. */
export interface ConnectorsOverviewResponse {
  privacy: ConnectorPrivacyPolicy;
  t3Bridge: T3McpBridge;
  connectors: ConnectorPublicItem[];
  remoteMcps: RemoteMcpServer[];
  dismissedNudges: string[];
  healthAlerts: ConnectorRecoveryAlertCard[];
}

export interface OAuthStartResult {
  connectorId: string;
  authorizationUrl: string;
  state: string;
  codeChallengeMethod: 'S256';
  redirectUri: string;
  scopes: string[];
  expiresAt: string;
  oauthConfigured: boolean;
  demoMode: boolean;
  warning: string | null;
}

export type OAuthStartResponse = { ok: true } & OAuthStartResult;

/**
 * The OAuth callback page announces a finished sign-in on this same-origin `BroadcastChannel`, and
 * also posts it to the page that opened the popup, when the popup kept that link. The Connectors
 * view listens on both, and takes a posted message only from its own origin.
 */
export const OAUTH_COMPLETE_CHANNEL = 'command-inbox:oauth-complete';
export const OAUTH_COMPLETE_MESSAGE_TYPE = 'command-inbox:oauth-complete';

export interface OAuthCompleteMessage {
  type: typeof OAUTH_COMPLETE_MESSAGE_TYPE;
  connectorId: string;
  status: 'connected';
  /** Differs per callback page, so a view that hears both announcements reacts once. */
  nonce: string;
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

export interface ConnectorProbeResponse {
  ok: boolean;
  probe: ConnectorProbeResult;
}

export interface ConnectorHealthEvent {
  id: string;
  connectorId: string;
  eventType: 'probe_ok' | 'probe_failed' | 'token_expired' | 'token_revoked' | 'reauthenticated';
  status: 'ok' | 'degraded' | 'expired' | 'broken';
  summary: string;
  latencyMs: number | null;
  alertFingerprint: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export type ConnectorHealthSummary = Pick<
  ConnectorPublicItem,
  'id' | 'name' | 'category' | 'status' | 'sendPolicy' | 'tokenExpiresAt' | 'probe'
>;

/** `GET /api/connectors/health`. */
export interface ConnectorHealthResponse {
  ok: boolean;
  privacy: ConnectorPrivacyPolicy;
  checkedCount: number;
  expiredConnectorIds: string[];
  connectors: ConnectorHealthSummary[];
  alerts: ConnectorRecoveryAlertCard[];
  recentEvents: ConnectorHealthEvent[];
}

/** `POST /api/connectors/nudges/dismiss`. */
export interface DismissNudgeResponse {
  ok: true;
  connectorId: string;
  dismissedAt: string;
  dismissedNudges: string[];
}
