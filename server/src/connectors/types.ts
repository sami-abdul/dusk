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
  DismissNudgeResponse, McpImportPreviewResponse, McpImportPreviewResult,
  McpImportPreviewServer, OAuthStartResponse, OAuthStartResult, RemoteMcpTransport, WorkspaceRoute, WorkspaceRouteMode,
} from '@dusk/shared/types';
export type RemoteMcpServerRow = RemoteMcpServer;
export type ConnectorHealthEventRow = ConnectorHealthEvent;

/** An older version also wrote T3's own tools here, as `tier_a`. Nothing reads those rows. */
export type ConnectorTier = 'tier_b' | 'tier_c';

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
  /** The sign-in page of a client ID that this install brings. A tool without one is connected another way. */
  oauth?: ConnectorOAuthConfig;
  healthProbe: ConnectorHealthProbeConfig;
  nudge: ConnectorNudgeRule;
}

/** How an app that registered itself names itself when it asks a service for a session. */
export type ClientMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

/** This install's registration with a service that lets an app register itself. Stored encrypted. */
export interface StoredAppRegistration {
  issuer: string;
  clientId: string;
  clientSecret: string | null;
  clientMethod: ClientMethod;
  /** The return addresses the service accepted. */
  redirectUris: string[];
  /** When the registration stops working, or null when it does not. */
  endsAt: string | null;
  registeredAt: string;
}

/** What a browser sign-in needs to be read with, renewed and ended. Stored encrypted beside its tokens. */
export interface StoredSignIn {
  /** The one address the session may be sent to. */
  resource: string;
  issuer: string;
  tokenUrl: string;
  revokeUrl: string | null;
  clientId: string;
  clientSecret: string | null;
  clientMethod: ClientMethod;
  /** When the access token ends. The record's own `expiresAt` stays empty while Dusk can renew it. */
  accessEndsAt: string | null;
  /** Who signed in, by the service's own ID. */
  accountId: string | null;
  /** What reading needs to know about the account, such as Plane's workspace. Never secret. */
  facts: Record<string, string>;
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
  authMode: StoredAuthMode;
  /** For `api_key`: settings stored beside the key, such as Plane's workspace. Never secret. */
  settings?: Record<string, string>;
  /** For `remote_oauth`, a sign-in through the browser as an app that registered itself. */
  signIn?: StoredSignIn;
}

/** The ways in that keep a secret in Dusk's encrypted store. */
export type StoredAuthMode = 'oauth_pkce' | 'api_key' | 'remote_oauth';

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
  authMode: StoredAuthMode | null;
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
