import { ApiError, notifyUnauthorized } from './api';

export type ConnectorCategory = 'code_and_trackers' | 'client_and_team_comms';
export type ConnectorSendPolicy = 'confirm_before_send' | 'read_only';
export type ConnectorConnectionStatus =
  | 'disconnected'
  | 'connected'
  | 'expired'
  | 'error'
  | 'disabled';
export type WorkspaceRouteMode = 'all' | 'selected';
export type RemoteMcpTransport = 'http' | 'sse' | 'stdio';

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

export interface ConnectorNudgeRule {
  mentionLabel: string;
  ctaLabel: string;
  keywords: string[];
  regexSources: string[];
}

export interface ConnectorPrivacyPolicy {
  diskSweepEnabled: false;
  encryptedTokenStore: true;
  storageCipher: 'AES-256-GCM';
  confirmBeforeSendRequired: true;
  zeroUnattendedExternalSends: true;
}

export interface T3McpReuseEntry {
  name: string;
  connectorKey: string;
  transport: 'http' | 'sse' | 'stdio' | 'unknown';
  endpointSummary: string;
  capabilities: string[];
  status: 'available' | 'degraded' | 'unavailable';
  source: 't3_api';
  enabled: boolean;
  routing: WorkspaceRoute;
  updatedAt: string | null;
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
  authMode: 'oauth_pkce' | 'local_demo' | 't3_reuse' | 'remote_oauth' | null;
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

export interface RemoteMcpServerItem {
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

export interface ConnectorsOverviewResponse {
  privacy: ConnectorPrivacyPolicy;
  t3Bridge: {
    available: boolean;
    error?: string;
    servers: T3McpReuseEntry[];
  };
  connectors: ConnectorPublicItem[];
  remoteMcps: RemoteMcpServerItem[];
  dismissedNudges: string[];
  healthAlerts: ConnectorRecoveryAlertCard[];
}

export interface OAuthStartResponse {
  ok: true;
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

export interface ConnectorProbeResponse {
  ok: boolean;
  probe: {
    connectorId: string;
    ok: boolean;
    status: 'connected' | 'disconnected' | 'expired' | 'error';
    latencyMs: number;
    checkedAt: string;
    summary: string;
    needsReconnect: boolean;
    alertCard: ConnectorRecoveryAlertCard | null;
  };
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

export interface McpImportPreviewResponse {
  ok: true;
  servers: McpImportPreviewServer[];
  redactedSecretsCount: number;
  redactedCategories: string[];
  notice: string;
  warnings: string[];
}

export interface ConnectorHealthResponse {
  ok: boolean;
  privacy: ConnectorPrivacyPolicy;
  checkedCount: number;
  expiredConnectorIds: string[];
  alerts: ConnectorRecoveryAlertCard[];
}

async function connectorFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      Accept: 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized();
    let message = `HTTP ${res.status}`;
    if (contentType.includes('application/json')) {
      try {
        const body = (await res.json()) as { error?: string; message?: string };
        if (typeof body.error === 'string' && body.error.trim()) message = body.error;
        else if (typeof body.message === 'string' && body.message.trim()) message = body.message;
      } catch {
        // ignore parse failure
      }
    }
    throw new ApiError(message, res.status, true);
  }
  return (await res.json()) as T;
}

export const connectorsApi = {
  getOverview: () => connectorFetch<ConnectorsOverviewResponse>('/api/connectors'),

  startOAuth: (
    connectorId: string,
    body?: { redirectUri?: string; scopes?: string[] }
  ) =>
    connectorFetch<OAuthStartResponse>(
      `/api/connectors/${encodeURIComponent(connectorId)}/oauth/start`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }
    ),

  completeCallbackJson: (callbackUrl: string) => {
    const url = new URL(callbackUrl, typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8470');
    url.searchParams.set('format', 'json');
    return connectorFetch<{ ok: true; connectorId: string; status: 'connected' }>(
      `${url.pathname}${url.search}`,
      { method: 'GET' }
    );
  },

  revoke: (connectorId: string) =>
    connectorFetch<{ ok: true; connectorId: string; revoked: boolean }>(
      `/api/connectors/${encodeURIComponent(connectorId)}/revoke`,
      { method: 'POST', body: JSON.stringify({}) }
    ),

  probe: (connectorId: string) =>
    connectorFetch<ConnectorProbeResponse>(
      `/api/connectors/${encodeURIComponent(connectorId)}/probe`,
      { method: 'POST', body: JSON.stringify({}) }
    ),

  updateRouting: (
    connectorId: string,
    routing: { mode: WorkspaceRouteMode; workspaceIds: string[] }
  ) =>
    connectorFetch<{ ok: true; connectorId: string; routing: WorkspaceRoute }>(
      `/api/connectors/${encodeURIComponent(connectorId)}/routing`,
      { method: 'PATCH', body: JSON.stringify(routing) }
    ),

  toggleT3Mcp: (
    name: string,
    enabled: boolean,
    routing?: { mode: WorkspaceRouteMode; workspaceIds: string[] }
  ) =>
    connectorFetch<{ ok: true; server: T3McpReuseEntry }>(
      `/api/connectors/t3-mcp/${encodeURIComponent(name)}/toggle`,
      {
        method: 'POST',
        body: JSON.stringify({ enabled, ...(routing ? { routing } : {}) }),
      }
    ),

  addRemoteMcp: (payload: {
    name: string;
    endpoint: string;
    transport?: 'http' | 'sse';
    allowLocalhostDev?: boolean;
    workspaceMode?: WorkspaceRouteMode;
    workspaceIds?: string[];
    oauthIssuer?: string | null;
  }) =>
    connectorFetch<{ ok: true; server: RemoteMcpServerItem }>('/api/connectors/mcp/remote', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteRemoteMcp: (id: string) =>
    connectorFetch<{ ok: true; deleted: boolean; id: string }>(
      `/api/connectors/mcp/remote/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  previewMcpImport: (content: string) =>
    connectorFetch<McpImportPreviewResponse>('/api/connectors/mcp/import-preview', {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  confirmMcpImport: (payload: {
    consentConfirmed: boolean;
    allowLocalhostDev?: boolean;
    workspaceMode?: WorkspaceRouteMode;
    workspaceIds?: string[];
    servers: Array<{
      name: string;
      transport: RemoteMcpTransport;
      endpoint: string;
      redactedSecretsCount?: number;
    }>;
  }) =>
    connectorFetch<{ ok: true; imported: RemoteMcpServerItem[] }>(
      '/api/connectors/mcp/import-confirm',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getHealth: () => connectorFetch<ConnectorHealthResponse>('/api/connectors/health'),

  dismissNudge: (connectorId: string, reason?: string) =>
    connectorFetch<{ ok: true; connectorId: string; dismissedNudges: string[] }>(
      '/api/connectors/nudges/dismiss',
      {
        method: 'POST',
        body: JSON.stringify({ connectorId, ...(reason ? { reason } : {}) }),
      }
    ),
};
