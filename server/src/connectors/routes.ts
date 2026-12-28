import crypto from 'node:crypto';
import { BRAND } from '@dusk/shared/brand';
import {
  OAUTH_COMPLETE_CHANNEL,
  OAUTH_COMPLETE_MESSAGE_TYPE,
  type OAuthCompleteMessage,
  type ReplyUndone,
} from '@dusk/shared/types';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isSetupService } from './api-keys.js';
import { CONNECTOR_CATALOG, getConnectorCatalogEntry, isKnownConnectorId } from './catalog.js';
import { savedCounts, TOKENLESS_AUTH_MODES } from './closed.js';
import type { ConnectorHealthMonitor } from './health-monitor.js';
import {
  confirmMcpImport,
  McpImportError,
  previewMcpImport,
  registerRemoteMcpServer,
} from './mcp-import.js';
import { OAuthPkceError, type OAuthPkceManager } from './oauth-pkce.js';
import { accountName, ConnectorSetupError, type ConnectorSetup } from './machine-check.js';
import {
  ConfirmationRequiredError,
  ConnectorNotLinkedError,
  type LinkedAccountState,
  type OutboundSendGuard,
} from './send-guard.js';
import type { SignIn } from './sign-in/index.js';
import type { ConnectorStore } from './store.js';
import { nothingSaved, type EncryptedTokenStore } from './token-store.js';
import type {
  ConnectorHealthResponse,
  ConnectorPrivacyPolicy,
  ConnectorProbeResponse,
  ConnectorPublicItem,
  ConnectorsOverviewResponse,
  ConnectorSetupResponse,
  ConnectResponse,
  DismissNudgeResponse,
  McpImportPreviewResponse,
  OAuthStartResponse,
} from './types.js';
import type { ZohoAccount } from './zoho/account.js';

export const CONNECTOR_PRIVACY_POLICY: ConnectorPrivacyPolicy = {
  diskSweepEnabled: false,
  encryptedTokenStore: true,
  storageCipher: 'AES-256-GCM',
  confirmBeforeSendRequired: true,
  zeroUnattendedExternalSends: true,
};

export interface ConnectorRouteDeps {
  setup: ConnectorSetup;
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  oauthManager: OAuthPkceManager;
  healthMonitor: ConnectorHealthMonitor;
  /** Whether something can go out through a tool right now, and as whom. */
  linkedAccount(connectorId: string, commsId?: string): LinkedAccountState;
  sendGuard: OutboundSendGuard;
  signIn: SignIn;
  zoho: ZohoAccount;
  /** Ends every sign-in to a tool that is under way. */
  endSignIns(): void;
  deliverReply?: ReturnType<typeof import('../linked-accounts/reply.js').createReplyDelivery>['deliver'];
  outgoing?: Pick<ReturnType<typeof import('../linked-accounts/outgoing.js').createOutgoingReplies>, 'take' | 'undo'>;
  onConnected?: (connectorId: string) => void;
  /** Called after the person chose which workspace an account's items go to. */
  onRouted?: (connectorId: string) => void;
  /** Called after the person had an account checked and its service answered. */
  onChecked?: (connectorId: string) => void;
  /** Called after the person started a new file for keys and sign-ins, as every tool in the old one now waits. */
  onNewFile?: () => void;
  /** The workspace that takes what no other one claims. */
  defaultWorkspaceId?: () => string;
  defaultOrigin: string;
}

const routingPatchSchema = z
  .object({
    mode: z.enum(['all', 'selected']).optional(),
    workspaceIds: z.array(z.string().min(1).max(120)).max(64).optional(),
  })
  .strict();

const oauthStartSchema = z
  .object({
    redirectUri: z.string().min(1).max(2048).optional(),
    scopes: z.array(z.string().min(1).max(200)).max(24).optional(),
  })
  .strict();

const remoteMcpCreateSchema = z
  .object({
    name: z.string().min(1).max(80),
    endpoint: z.string().min(1).max(2048),
    transport: z.enum(['http', 'sse']).optional(),
    allowLocalhostDev: z.boolean().optional(),
    workspaceMode: z.enum(['all', 'selected']).optional(),
    workspaceIds: z.array(z.string().min(1).max(120)).max(64).optional(),
    oauthIssuer: z.string().max(2048).nullable().optional(),
    oauthAuthorizationEndpoint: z.string().max(2048).nullable().optional(),
    oauthTokenEndpoint: z.string().max(2048).nullable().optional(),
    oauthScopes: z.array(z.string().min(1).max(120)).max(20).optional(),
  })
  .strict();

const importPreviewSchema = z
  .object({
    content: z.string().min(1).max(512 * 1024),
  })
  .strict();

const importConfirmSchema = z
  .object({
    consentConfirmed: z.boolean(),
    allowLocalhostDev: z.boolean().optional(),
    workspaceMode: z.enum(['all', 'selected']).optional(),
    workspaceIds: z.array(z.string().min(1).max(120)).max(64).optional(),
    servers: z
      .array(
        z
          .object({
            name: z.string().min(1).max(80),
            transport: z.enum(['http', 'sse', 'stdio']),
            endpoint: z.string().min(1).max(2048),
            redactedSecretsCount: z.number().int().min(0).max(10_000).optional(),
          })
          .strict()
      )
      .min(1)
      .max(64),
  })
  .strict();

/** `consent` is the person's press on the button that starts the scan. A page that scans again by itself leaves it out. */
const machineCheckSchema = z.object({ consent: z.literal(true).optional() }).strict();

const apiKeyValue = z.string().max(2048).optional();
const connectSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('gh_cli') }).strict(),
  z.object({ method: z.literal('settings_file') }).strict(),
  z.object({
    method: z.literal('api_key'),
    values: z.object({
      apiKey: apiKeyValue, baseUrl: apiKeyValue, workspace: apiKeyValue, site: apiKeyValue, email: apiKeyValue,
      region: apiKeyValue, clientId: apiKeyValue, clientSecret: apiKeyValue, code: apiKeyValue,
    }).strict(),
  }).strict(),
]);

const dismissNudgeSchema = z
  .object({
    connectorId: z.string().min(1).max(80),
    reason: z.string().max(200).optional(),
  })
  .strict();

const confirmSendTokenSchema = z
  .object({
    commsId: z.string().min(1).max(160).optional(),
    recipient: z.string().min(1).max(320),
    subject: z.string().max(300).optional(),
    body: z.string().min(1).max(50_000),
  })
  .strict();

const replyId = z.string().min(8).max(80);
const guardedSendSchema = z
  .object({
    commsId: z.string().min(1).max(160).optional(),
    recipient: z.string().min(1).max(320),
    subject: z.string().max(300).optional(),
    body: z.string().min(1).max(50_000),
    humanConfirmed: z.boolean().optional(),
    confirmationToken: z.string().max(256).optional(),
    automated: z.boolean().optional(),
    background: z.boolean().optional(),
    initiator: z.string().max(64).optional(),
    /** Made with the press. The reply then waits a moment, in which it can be taken back. */
    replyId: replyId.optional(),
    byAgent: z.boolean().optional(),
    /** The reply that came back and that this one takes the place of. */
    replaces: replyId.optional(),
  })
  .strict();

const undoReplySchema = z.object({ commsId: z.string().min(1).max(160), replyId, didNotArrive: z.boolean().optional() }).strict();

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * The cookie that ties an OAuth callback to the browser that started it. It is set by the
 * authenticated start route and sent back on the provider's cross-site redirect, which a
 * `SameSite=Strict` session cookie is not. Its value is single-use and lives as long as the state.
 */
export function oauthCorrelationCookieName(connectorId: string): string {
  return `command_inbox_oauth_${connectorId}`;
}

const OAUTH_COOKIE_PATH = '/api/connectors';
const OAUTH_COOKIE_MAX_AGE_SEC = 10 * 60;

function isHttps(req: FastifyRequest): boolean {
  return req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';
}

function oauthCookie(req: FastifyRequest, connectorId: string, value: string, maxAgeSec: number): string {
  const secure = isHttps(req) ? '; Secure' : '';
  return `${oauthCorrelationCookieName(connectorId)}=${value}; HttpOnly; SameSite=Lax; Path=${OAUTH_COOKIE_PATH}; Max-Age=${maxAgeSec}${secure}`;
}

/** JSON for an inline script: `<` is escaped so no value can close the script element. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

function sendConnectorError(reply: FastifyReply, err: unknown) {
  if (err instanceof OAuthPkceError) {
    return reply
      .code(err.statusCode)
      .send({ error: err.message, code: err.code, ...(err.details ? { details: err.details } : {}) });
  }
  if (err instanceof ConnectorNotLinkedError) {
    return reply.code(err.statusCode).send(err.toResponseBody());
  }
  if (err instanceof McpImportError) {
    return reply.code(err.statusCode).send({ error: err.message, code: err.code });
  }
  if (err instanceof ConnectorSetupError) {
    return reply.code(err.statusCode).send({ error: err.message });
  }
  if (err instanceof ConfirmationRequiredError) {
    return reply.code(403).send(err.toResponseBody());
  }
  throw err;
}

function buildPublicConnectorItems(deps: ConnectorRouteDeps): ConnectorPublicItem[] {
  return CONNECTOR_CATALOG.map((entry) => {
    const state = deps.connectorStore.getConnector(entry.id);
    // Null while nobody can look at what is saved. The tool then stays as it was.
    const saved = savedCounts(state) ? deps.tokenStore.lookUp(entry.id) : nothingSaved();
    const tokenMeta = saved ?? nothingSaved();
    const routing = deps.connectorStore.getWorkspaceRoute(entry.id);

    let status = state?.status ?? 'disconnected';
    const tokenless = !tokenMeta.hasToken && state?.authMode != null && TOKENLESS_AUTH_MODES.has(state.authMode);
    if (tokenMeta.hasToken && tokenMeta.isExpired) {
      status = 'expired';
    } else if (saved && !tokenMeta.hasToken && !tokenless && (status === 'connected' || status === 'error')) {
      status = 'expired';
    }

    const authMode = tokenMeta.authMode ?? state?.authMode ?? null;
    return {
      id: entry.id,
      name: entry.name,
      category: entry.category,
      description: entry.description,
      scopes: [...entry.scopes],
      scopeDetails: entry.scopeDetails.map((s) => ({ ...s })),
      sendPolicy: entry.sendPolicy,
      oauthConfigured: deps.oauthManager.isOAuthConfigured(entry.id),
      connectable: deps.setup.methods(entry.id).length > 0,
      readable: isSetupService(entry.id),
      clientIdEnvVar: entry.oauth?.clientIdEnvVar ?? null,
      status,
      accountLabel: accountName(tokenMeta.accountLabel ?? state?.accountLabel ?? null, authMode),
      grantedScopes:
        tokenMeta.scopes.length > 0 ? tokenMeta.scopes : [...(state?.grantedScopes ?? [])],
      tokenExpiresAt: tokenMeta.expiresAt ?? state?.tokenExpiresAt ?? null,
      connectedAt: state?.connectedAt ?? tokenMeta.obtainedAt ?? null,
      authMode,
      probe: {
        ok: state?.lastProbeOk ?? null,
        checkedAt: state?.lastProbeAt ?? null,
        latencyMs: state?.lastProbeLatencyMs ?? null,
        error: state?.lastProbeError ?? null,
        label: entry.healthProbe.label,
      },
      routing,
      nudge: {
        mentionLabel: entry.nudge.mentionLabel,
        ctaLabel: entry.nudge.ctaLabel,
        keywords: [...entry.nudge.keywords],
        regexSources: [...entry.nudge.regexSources],
      },
    };
  });
}

export function registerConnectorRoutes(app: FastifyInstance, deps: ConnectorRouteDeps): void {
  // GET /api/connectors: every tool with its account and the workspaces chosen for it, and servers from older versions
  app.get('/api/connectors', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    deps.healthMonitor.scanAllConnectors();
    const overview: ConnectorsOverviewResponse = {
      privacy: CONNECTOR_PRIVACY_POLICY,
      connectors: buildPublicConnectorItems(deps),
      remoteMcps: deps.connectorStore.listRemoteMcpServers(),
      dismissedNudges: deps.connectorStore.listDismissedNudges(),
      healthAlerts: deps.healthMonitor.listRecoveryAlertCards(),
      defaultWorkspaceId: deps.defaultWorkspaceId?.() ?? null,
    };
    return overview;
  });

  // GET /api/connectors/setup: the list of tools, each in its state, and the last scan of this computer
  app.get('/api/connectors/setup', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return deps.setup.overview() satisfies ConnectorSetupResponse;
  });

  // POST /api/connectors/machine-check: looks for tools on this computer. Refused, with nothing
  // read, until the person said yes once.
  app.post('/api/connectors/machine-check', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const parsed = machineCheckSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Open the list of tools to scan this computer.' });
    try {
      await deps.setup.scan(parsed.data.consent);
      return deps.setup.overview() satisfies ConnectorSetupResponse;
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // POST /api/connectors/new-file: starts a new file when the saved keys and sign-ins cannot be
  // opened. The old one is kept beside it, and every tool in it asks to be connected again.
  app.post('/api/connectors/new-file', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    try {
      deps.setup.startNewFile();
      deps.healthMonitor.scanAllConnectors();
      deps.onNewFile?.();
      return deps.setup.overview() satisfies ConnectorSetupResponse;
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // POST /api/connectors/:id/connect — connects through the GitHub CLI, a settings file or a pasted key
  app.post('/api/connectors/:id/connect', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const parsed = connectSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Choose how to connect.' });
    try {
      await deps.setup.connect(id, parsed.data);
      deps.healthMonitor.clearRecoveryAlert(id, false);
      deps.onConnected?.(id);
      // A sign-in this replaces is ended at its service, and the row says so when that did not work.
      await deps.signIn.sessions.settled(id);
      return { ok: true, service: deps.setup.service(id) } satisfies ConnectResponse;
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // POST /api/connectors/:id/oauth/start — starts RFC 7636 PKCE OAuth flow
  app.post('/api/connectors/:id/oauth/start', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const body = oauthStartSchema.parse(req.body ?? {});
    const defaultRedirectUri = `${deps.defaultOrigin.replace(/\/$/, '')}/api/connectors/${encodeURIComponent(id)}/oauth/callback`;
    try {
      const { result, correlation } = deps.oauthManager.startAuthorizationWithCorrelation({
        connectorId: id,
        redirectUri: body.redirectUri ?? defaultRedirectUri,
        scopes: body.scopes,
      });
      reply.header('Set-Cookie', oauthCookie(req, result.connectorId, correlation, OAUTH_COOKIE_MAX_AGE_SEC));
      return { ok: true, ...result } satisfies OAuthStartResponse;
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // GET /api/connectors/:id/oauth/callback — validates PKCE state, encrypts tokens at rest, clears recovery alerts
  app.get('/api/connectors/:id/oauth/callback', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const query = (req.query ?? {}) as Record<string, string | undefined>;
    // The correlation cookie is single-use like the state, so it is cleared whatever the outcome.
    if (isKnownConnectorId(id)) reply.header('Set-Cookie', oauthCookie(req, id, '', 0));
    try {
      const result = await deps.oauthManager.handleCallback({
        connectorId: id,
        code: query.code,
        state: query.state,
        error: query.error,
        errorDescription: query.error_description,
      });
      deps.setup.holdFileKey(result.connectorId);
      deps.onConnected?.(result.connectorId);

      const accept = String(req.headers.accept ?? '').toLowerCase();
      const wantsHtml =
        query.format !== 'json' && accept.includes('text/html') && !accept.includes('application/json');

      if (wantsHtml) {
        const entry = getConnectorCatalogEntry(result.connectorId);
        const safeName = escapeHtml(entry?.name ?? result.connectorId);
        const safeBrand = escapeHtml(BRAND.name);
        const message: OAuthCompleteMessage = {
          type: OAUTH_COMPLETE_MESSAGE_TYPE,
          connectorId: result.connectorId,
          status: 'connected',
          nonce: crypto.randomBytes(12).toString('base64url'),
        };
        reply.header('Content-Type', 'text/html; charset=utf-8');
        reply.header('X-Content-Type-Options', 'nosniff');
        // The sign-in window is opened with `noopener`, so it has no opener to post to. A
        // same-origin BroadcastChannel reaches the Connectors view anyway; `window.opener` is kept
        // for a window that has one, and both only ever target this page's own origin.
        return reply.send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${safeName} connected · ${safeBrand}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:440px;margin:64px auto;padding:0 16px;color:#12182A">
  <h1 style="font-size:18px;margin-bottom:8px">${safeName} connected</h1>
  <p style="font-size:13px;color:#4A5266;line-height:1.5">Your OAuth session was stored in ${safeBrand}&apos;s encrypted local vault. You can close this window and return to Settings &rarr; Tools.</p>
  <script>
    (function () {
      var message = ${scriptJson(message)};
      try {
        if (typeof BroadcastChannel === 'function') {
          var channel = new BroadcastChannel(${scriptJson(OAUTH_COMPLETE_CHANNEL)});
          channel.postMessage(message);
          channel.close();
        }
      } catch (e) {}
      try {
        if (window.opener && typeof window.opener.postMessage === 'function') {
          window.opener.postMessage(message, window.location.origin);
        }
      } catch (e) {}
      setTimeout(function () { try { window.close(); } catch (e) {} }, 600);
    })();
  </script>
</body>
</html>`);
      }

      return { ok: true, ...result };
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // POST /api/connectors/:id/revoke — revokes and wipes encrypted token from vault
  app.post('/api/connectors/:id/revoke', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    try {
      // The disconnected account's sign-in alert is cleared inside `revoke`, before the provider is
      // asked. Clearing it here, after that call, could take a newer account's alert.
      const result = await deps.oauthManager.revoke(id);
      return { ok: true, ...result };
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // POST /api/connectors/:id/probe — runs live health probe & returns latency/status
  app.post('/api/connectors/:id/probe', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    if (!isKnownConnectorId(id)) {
      return reply.code(404).send({ error: `Unknown connector: ${id}`, code: 'UNKNOWN_CONNECTOR' });
    }
    const probe = await deps.healthMonitor.probeConnector(id);
    if (probe.status !== 'error') deps.onChecked?.(id);
    return { ok: probe.ok, probe } satisfies ConnectorProbeResponse;
  });

  // PATCH /api/connectors/:id/routing: which workspaces an account's items go to, or `all`
  app.patch('/api/connectors/:id/routing', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const body = routingPatchSchema.parse(req.body ?? {});

    let connectorKey: string;
    if (isKnownConnectorId(id)) {
      connectorKey = id;
    } else if (id.startsWith('remote:')) {
      const remoteId = id.slice(7);
      if (!deps.connectorStore.getRemoteMcpServer(remoteId)) {
        return reply.code(404).send({ error: `Unknown remote MCP server: ${remoteId}` });
      }
      connectorKey = `remote:${remoteId}`;
    } else if (deps.connectorStore.getRemoteMcpServer(id)) {
      connectorKey = `remote:${id}`;
    } else {
      return reply.code(404).send({ error: `Unknown connector: ${id}`, code: 'UNKNOWN_CONNECTOR' });
    }

    const mode = body.mode ?? (body.workspaceIds && body.workspaceIds.length > 0 ? 'selected' : 'all');
    const routing = deps.connectorStore.setWorkspaceRoute(
      connectorKey,
      mode,
      body.workspaceIds ?? []
    );
    if (isKnownConnectorId(id)) deps.onRouted?.(id);
    return { ok: true, connectorId: id, connectorKey, routing };
  });

  // POST /api/connectors/mcp/remote — Tier C Remote OAuth MCP registration
  app.post('/api/connectors/mcp/remote', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const body = remoteMcpCreateSchema.parse(req.body ?? {});
    try {
      const server = registerRemoteMcpServer(deps.connectorStore, body);
      return reply.code(201).send({ ok: true, server });
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // DELETE /api/connectors/mcp/remote/:id — removes a registered or imported Tier C MCP server
  app.delete('/api/connectors/mcp/remote/:id', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const deleted = deps.connectorStore.deleteRemoteMcpServer(id);
    if (!deleted) {
      return reply.code(404).send({ error: `Remote MCP server not found: ${id}` });
    }
    return { ok: true, deleted: true, id };
  });

  // POST /api/connectors/mcp/import-preview — Tier C explicit opt-in MCP JSON preview (strips all secrets)
  app.post('/api/connectors/mcp/import-preview', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const body = importPreviewSchema.parse(req.body ?? {});
    try {
      const preview = previewMcpImport(body.content);
      return { ok: true, ...preview } satisfies McpImportPreviewResponse;
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // POST /api/connectors/mcp/import-confirm — Tier C explicit consent import confirmation
  app.post('/api/connectors/mcp/import-confirm', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const body = importConfirmSchema.parse(req.body ?? {});
    try {
      const imported = confirmMcpImport(deps.connectorStore, body);
      return reply.code(201).send({ ok: true, imported });
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // GET /api/connectors/health — health summaries + deduplicated Needs you expired-token alert cards
  app.get('/api/connectors/health', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const scan = deps.healthMonitor.scanAllConnectors();
    const connectors = buildPublicConnectorItems(deps).map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      status: c.status,
      sendPolicy: c.sendPolicy,
      tokenExpiresAt: c.tokenExpiresAt,
      probe: c.probe,
    }));
    return {
      ok: scan.alerts.length === 0,
      privacy: CONNECTOR_PRIVACY_POLICY,
      checkedCount: scan.checkedCount,
      expiredConnectorIds: scan.expiredConnectorIds,
      connectors,
      alerts: scan.alerts,
      recentEvents: deps.connectorStore.listHealthEvents(undefined, 30),
    } satisfies ConnectorHealthResponse;
  });

  // POST /api/connectors/nudges/dismiss — persists dismissal of a contextual in-card nudge
  app.post('/api/connectors/nudges/dismiss', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const body = dismissNudgeSchema.parse(req.body ?? {});
    if (!isKnownConnectorId(body.connectorId)) {
      return reply
        .code(404)
        .send({ error: `Unknown connector: ${body.connectorId}`, code: 'UNKNOWN_CONNECTOR' });
    }
    const saved = deps.connectorStore.dismissNudge(body.connectorId, body.reason);
    return {
      ok: true,
      ...saved,
      dismissedNudges: deps.connectorStore.listDismissedNudges(),
    } satisfies DismissNudgeResponse;
  });

  // POST /api/connectors/:id/send/confirm-token — issues single-use human confirmation token bound to payload
  app.post('/api/connectors/:id/send/confirm-token', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const body = confirmSendTokenSchema.parse(req.body ?? {});
    try {
      const issued = deps.sendGuard.issueConfirmationToken({
        connectorId: id,
        commsId: body.commsId,
        recipient: body.recipient,
        subject: body.subject,
        body: body.body,
      });
      return { ok: true, connectorId: id, ...issued };
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // POST /api/connectors/:id/send/undo: takes back a reply that has not gone out yet, or says that it has
  app.post('/api/connectors/:id/send/undo', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const body = undoReplySchema.parse(req.body ?? {});
    return deps.outgoing?.undo(body) ?? ({ fate: 'undone' } satisfies ReplyUndone);
  });

  // POST /api/connectors/:id/send — hard-guarded outbound send endpoint (rejects unattended sends with 403)
  app.post('/api/connectors/:id/send', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const body = guardedSendSchema.parse(req.body ?? {});
    try {
      const verified = deps.sendGuard.assertHumanConfirmedSend({
        connectorId: id,
        commsId: body.commsId,
        recipient: body.recipient,
        subject: body.subject,
        body: body.body,
        humanConfirmed: body.humanConfirmed,
        confirmationToken: body.confirmationToken,
        automated: body.automated,
        background: body.background,
        initiator: body.initiator,
      });
      // What Outlook only saves can be dropped there, so it does not wait
      if (body.commsId && body.replyId && deps.outgoing && id !== 'outlook-zoho') {
        const taken = deps.outgoing.take({ ...body, connectorId: id, commsId: body.commsId, replyId: body.replyId });
        if ('error' in taken) return reply.code(taken.status).send({ error: taken.error });
        return { ...verified, ...taken };
      }
      if (body.commsId && deps.deliverReply) {
        const result = await deps.deliverReply({ ...body, connectorId: id, commsId: body.commsId });
        if ('error' in result) return reply.code(result.status).send({ error: result.error });
        return { ...verified, ...result };
      }
      // This endpoint never sends to an arbitrary destination.
      return reply.code(501).send({
        error: 'Sending through a linked account is not available yet. Nothing was sent.',
        code: 'DELIVERY_NOT_AVAILABLE',
        connectorId: verified.connectorId,
        payloadHash: verified.payloadHash,
        confirmedAt: verified.confirmedAt,
        policy: 'confirm_before_send',
        sent: false,
      });
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });
}
