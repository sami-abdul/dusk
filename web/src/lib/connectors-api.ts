import { ApiError, notifyUnauthorized } from './api';
import { reach } from './reach';

import type {
  ConnectorHealthResponse, ConnectorProbeResponse, ConnectorsOverviewResponse, ConnectorSetupResponse,
  ConnectRequest, ConnectResponse, DismissNudgeResponse,
  McpImportPreviewResponse, OAuthStartResponse, RemoteMcpServer, RemoteMcpTransport, SignInStartResponse,
  SignInStatus, T3McpReuseEntry, WorkspaceRoute, WorkspaceRouteMode,
} from '@dusk/shared';

// The records are shared contracts. These names stay so the connector views keep reading as before.
export type {
  ConnectorCategory, ConnectorConnectionStatus, ConnectorHealthResponse, ConnectorNudgeRule, ConnectorPrivacyPolicy,
  ConnectorProbeResponse, ConnectorPublicItem, ConnectorRecoveryAlertCard, ConnectorScopeDetail, ConnectorSendPolicy,
  ConnectorsOverviewResponse, McpImportPreviewResponse, McpImportPreviewServer, OAuthStartResponse,
  RemoteMcpTransport, T3McpReuseEntry, WorkspaceRoute, WorkspaceRouteMode,
} from '@dusk/shared';
export type RemoteMcpServerItem = RemoteMcpServer;

async function connectorFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await reach(url, {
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

interface ReplyPayload {
  commsId: string;
  recipient: string;
  subject: string;
  body: string;
}

export const connectorsApi = {
  reviewReply: (id: string, payload: ReplyPayload) =>
    connectorFetch<{ confirmationToken: string }>(`/api/connectors/${encodeURIComponent(id)}/send/confirm-token`, {
      method: 'POST', body: JSON.stringify(payload),
    }),

  confirmReply: (id: string, payload: ReplyPayload, confirmationToken: string) =>
    connectorFetch<{ sent: boolean; draftSaved: boolean }>(`/api/connectors/${encodeURIComponent(id)}/send`, {
      method: 'POST', body: JSON.stringify({ ...payload, confirmationToken, initiator: 'human', humanConfirmed: true }),
    }),

  getOverview: () => connectorFetch<ConnectorsOverviewResponse>('/api/connectors'),
  /** The list of tools, each in its state, with the last scan of the computer Dusk runs on. */
  getSetup: () => connectorFetch<ConnectorSetupResponse>('/api/connectors/setup'),
  /** Scans the computer Dusk runs on for tools. `yes` is the person's press on the button that starts it. */
  runMachineCheck: (yes: boolean) =>
    connectorFetch<ConnectorSetupResponse>('/api/connectors/machine-check', {
      method: 'POST',
      body: JSON.stringify(yes ? { consent: true } : {}),
    }),
  connect: (connectorId: string, request: ConnectRequest) =>
    connectorFetch<ConnectResponse>(`/api/connectors/${encodeURIComponent(connectorId)}/connect`, {
      method: 'POST',
      body: JSON.stringify(request),
    }),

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

  /** A link that signs in to a tool on the company's own page, for the address this page is open at. */
  startSignIn: (connectorId: string) =>
    connectorFetch<SignInStartResponse>(`/api/connectors/${encodeURIComponent(connectorId)}/sign-in`, {
      method: 'POST', body: JSON.stringify({ origin: window.location.origin }),
    }),

  signInStatus: (connectorId: string, attempt: string) =>
    connectorFetch<SignInStatus>(`/api/connectors/${encodeURIComponent(connectorId)}/sign-in/${encodeURIComponent(attempt)}`),

  /** Finishes a sign-in with the address of a last page that did not open on this device. */
  pasteSignIn: (connectorId: string, attempt: string, address: string) =>
    connectorFetch<SignInStatus>(`/api/connectors/${encodeURIComponent(connectorId)}/sign-in/${encodeURIComponent(attempt)}/return`, {
      method: 'POST', body: JSON.stringify({ address }),
    }),

  completeCallbackJson: (callbackUrl: string) => {
    const url = new URL(callbackUrl, typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8470');
    url.searchParams.set('format', 'json');
    return connectorFetch<{ ok: true; connectorId: string; status: 'connected' }>(
      `${url.pathname}${url.search}`,
      { method: 'GET' }
    );
  },

  revoke: (connectorId: string) =>
    connectorFetch<{ ok: true; connectorId: string; revoked: boolean; note?: string | null }>(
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
    connectorFetch<{ ok: true; server: RemoteMcpServer }>('/api/connectors/mcp/remote', {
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
    connectorFetch<{ ok: true; imported: RemoteMcpServer[] }>(
      '/api/connectors/mcp/import-confirm',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getHealth: () => connectorFetch<ConnectorHealthResponse>('/api/connectors/health'),

  dismissNudge: (connectorId: string, reason?: string) =>
    connectorFetch<DismissNudgeResponse>(
      '/api/connectors/nudges/dismiss',
      {
        method: 'POST',
        body: JSON.stringify({ connectorId, ...(reason ? { reason } : {}) }),
      }
    ),
};
