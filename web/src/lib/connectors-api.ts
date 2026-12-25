import { ApiError, notifyUnauthorized } from './api';
import { reach } from './reach';

import type {
  ConnectorProbeResponse, ConnectorsOverviewResponse, ConnectorSetupResponse, ConnectRequest, ConnectResponse,
  DismissNudgeResponse, OAuthStartResponse, ReplyUndone, SignInStartResponse, SignInStatus, WorkspaceRoute, WorkspaceRouteMode,
} from '@dusk/shared';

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
    if (res.status === 401) notifyUnauthorized(res);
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
  reviewReply: (id: string, payload: ReplyPayload, signal?: AbortSignal) =>
    connectorFetch<{ confirmationToken: string }>(`/api/connectors/${encodeURIComponent(id)}/send/confirm-token`, {
      method: 'POST', body: JSON.stringify(payload), signal,
    }),

  /**
   * With a `replyId` the server takes the reply and sends it a moment later. Outlook saves it as a draft at once.
   * `replaces`: the reply that came back and that this one takes the place of.
   */
  confirmReply: (
    id: string, payload: ReplyPayload, confirmationToken: string,
    { signal, ...more }: { replyId?: string; byAgent?: boolean; replaces?: string; signal?: AbortSignal } = {}
  ) =>
    connectorFetch<{ taken?: boolean; draftSaved?: boolean }>(`/api/connectors/${encodeURIComponent(id)}/send`, {
      method: 'POST', body: JSON.stringify({ ...payload, ...more, confirmationToken, initiator: 'human', humanConfirmed: true }), signal,
    }),

  undoReply: (id: string, request: { commsId: string; replyId: string; didNotArrive?: boolean }, signal?: AbortSignal) =>
    connectorFetch<ReplyUndone>(`/api/connectors/${encodeURIComponent(id)}/send/undo`, { method: 'POST', body: JSON.stringify(request), signal }),

  getOverview: () => connectorFetch<ConnectorsOverviewResponse>('/api/connectors'),
  /** The list of tools, each in its state, with the last scan of the computer Dusk runs on. */
  getSetup: () => connectorFetch<ConnectorSetupResponse>('/api/connectors/setup'),
  /** Scans the computer Dusk runs on for tools. `yes` is the person's press on the button that starts it. */
  runMachineCheck: (yes: boolean) =>
    connectorFetch<ConnectorSetupResponse>('/api/connectors/machine-check', {
      method: 'POST',
      body: JSON.stringify(yes ? { consent: true } : {}),
    }),
  /** Starts a new file when the saved keys and sign-ins cannot be opened. The old one is kept. */
  startNewFile: () =>
    connectorFetch<ConnectorSetupResponse>('/api/connectors/new-file', { method: 'POST', body: JSON.stringify({}) }),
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

  deleteRemoteMcp: (id: string) =>
    connectorFetch<{ ok: true; deleted: boolean; id: string }>(
      `/api/connectors/mcp/remote/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  dismissNudge: (connectorId: string, reason?: string) =>
    connectorFetch<DismissNudgeResponse>(
      '/api/connectors/nudges/dismiss',
      {
        method: 'POST',
        body: JSON.stringify({ connectorId, ...(reason ? { reason } : {}) }),
      }
    ),
};
