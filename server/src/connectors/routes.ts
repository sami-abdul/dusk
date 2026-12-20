import { BRAND } from '@dusk/shared/brand';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { CONNECTOR_CATALOG, getConnectorCatalogEntry, isKnownConnectorId } from './catalog.js';
import type { ConnectorHealthMonitor } from './health-monitor.js';
import {
  confirmMcpImport,
  McpImportError,
  previewMcpImport,
  registerRemoteMcpServer,
} from './mcp-import.js';
import { OAuthPkceError, type OAuthPkceManager } from './oauth-pkce.js';
import { ConfirmationRequiredError, type OutboundSendGuard } from './send-guard.js';
import type { ConnectorStore } from './store.js';
import { isValidT3ServerName, type T3McpReuseService } from './t3-mcp-reuse.js';
import type { EncryptedTokenStore } from './token-store.js';
import type {
  ConnectorHealthResponse,
  ConnectorPrivacyPolicy,
  ConnectorProbeResponse,
  ConnectorPublicItem,
  ConnectorsOverviewResponse,
  DismissNudgeResponse,
  McpImportPreviewResponse,
  OAuthStartResponse,
} from './types.js';

export const CONNECTOR_PRIVACY_POLICY: ConnectorPrivacyPolicy = {
  diskSweepEnabled: false,
  encryptedTokenStore: true,
  storageCipher: 'AES-256-GCM',
  confirmBeforeSendRequired: true,
  zeroUnattendedExternalSends: true,
};

export interface ConnectorRouteDeps {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  oauthManager: OAuthPkceManager;
  t3McpReuse: T3McpReuseService;
  healthMonitor: ConnectorHealthMonitor;
  sendGuard: OutboundSendGuard;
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

const t3ToggleSchema = z
  .object({
    enabled: z.boolean(),
    routing: routingPatchSchema.optional(),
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

const dismissNudgeSchema = z
  .object({
    connectorId: z.string().min(1).max(80),
    reason: z.string().max(200).optional(),
  })
  .strict();

const confirmSendTokenSchema = z
  .object({
    recipient: z.string().min(1).max(320),
    subject: z.string().max(300).optional(),
    body: z.string().min(1).max(50_000),
  })
  .strict();

const guardedSendSchema = z
  .object({
    recipient: z.string().min(1).max(320),
    subject: z.string().max(300).optional(),
    body: z.string().min(1).max(50_000),
    humanConfirmed: z.boolean().optional(),
    confirmationToken: z.string().max(256).optional(),
    automated: z.boolean().optional(),
    background: z.boolean().optional(),
    initiator: z.string().max(64).optional(),
  })
  .strict();

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sendConnectorError(reply: FastifyReply, err: unknown) {
  if (err instanceof OAuthPkceError) {
    return reply.code(err.statusCode).send({ error: err.message, code: err.code });
  }
  if (err instanceof McpImportError) {
    return reply.code(err.statusCode).send({ error: err.message, code: err.code });
  }
  if (err instanceof ConfirmationRequiredError) {
    return reply.code(403).send(err.toResponseBody());
  }
  throw err;
}

function buildPublicConnectorItems(deps: ConnectorRouteDeps): ConnectorPublicItem[] {
  return CONNECTOR_CATALOG.map((entry) => {
    const state = deps.connectorStore.getConnector(entry.id);
    const tokenMeta = deps.tokenStore.getTokenMetadata(entry.id);
    const routing = deps.connectorStore.getWorkspaceRoute(entry.id);

    let status = state?.status ?? 'disconnected';
    if (tokenMeta.hasToken && tokenMeta.isExpired) {
      status = 'expired';
    } else if (!tokenMeta.hasToken && status === 'connected') {
      status = 'expired';
    }

    return {
      id: entry.id,
      name: entry.name,
      category: entry.category,
      description: entry.description,
      scopes: [...entry.scopes],
      scopeDetails: entry.scopeDetails.map((s) => ({ ...s })),
      sendPolicy: entry.sendPolicy,
      oauthConfigured: deps.oauthManager.isOAuthConfigured(entry.id),
      clientIdEnvVar: entry.oauth.clientIdEnvVar,
      status,
      accountLabel: tokenMeta.accountLabel ?? state?.accountLabel ?? null,
      grantedScopes:
        tokenMeta.scopes.length > 0 ? tokenMeta.scopes : [...(state?.grantedScopes ?? [])],
      tokenExpiresAt: tokenMeta.expiresAt ?? state?.tokenExpiresAt ?? null,
      connectedAt: state?.connectedAt ?? tokenMeta.obtainedAt ?? null,
      authMode: tokenMeta.authMode ?? state?.authMode ?? null,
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
  // GET /api/connectors — full catalog + connection status + live probe badges + Tier A + Tier C + privacy policy
  app.get('/api/connectors', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    deps.healthMonitor.scanAllConnectors();
    const t3Bridge = await deps.t3McpReuse.listServers();
    const overview: ConnectorsOverviewResponse = {
      privacy: CONNECTOR_PRIVACY_POLICY,
      t3Bridge,
      connectors: buildPublicConnectorItems(deps),
      remoteMcps: deps.connectorStore.listRemoteMcpServers(),
      dismissedNudges: deps.connectorStore.listDismissedNudges(),
      healthAlerts: deps.healthMonitor.listRecoveryAlertCards(),
    };
    return overview;
  });

  // POST /api/connectors/:id/oauth/start — starts RFC 7636 PKCE OAuth flow
  app.post('/api/connectors/:id/oauth/start', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const body = oauthStartSchema.parse(req.body ?? {});
    const defaultRedirectUri = `${deps.defaultOrigin.replace(/\/$/, '')}/api/connectors/${encodeURIComponent(id)}/oauth/callback`;
    try {
      const started = deps.oauthManager.startAuthorization({
        connectorId: id,
        redirectUri: body.redirectUri ?? defaultRedirectUri,
        scopes: body.scopes,
      });
      return { ok: true, ...started } satisfies OAuthStartResponse;
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // GET /api/connectors/:id/oauth/callback — validates PKCE state, encrypts tokens at rest, clears recovery alerts
  app.get('/api/connectors/:id/oauth/callback', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const query = (req.query ?? {}) as Record<string, string | undefined>;
    try {
      const result = await deps.oauthManager.handleCallback({
        connectorId: id,
        code: query.code,
        state: query.state,
        error: query.error,
        errorDescription: query.error_description,
      });

      const accept = String(req.headers.accept ?? '').toLowerCase();
      const wantsHtml =
        query.format !== 'json' && accept.includes('text/html') && !accept.includes('application/json');

      if (wantsHtml) {
        const entry = getConnectorCatalogEntry(id);
        const safeName = escapeHtml(entry?.name ?? id);
        const safeId = escapeHtml(id);
        const safeBrand = escapeHtml(BRAND.name);
        reply.header('Content-Type', 'text/html; charset=utf-8');
        reply.header('X-Content-Type-Options', 'nosniff');
        return reply.send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${safeName} connected · ${safeBrand}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:440px;margin:64px auto;padding:0 16px;color:#12182A">
  <h1 style="font-size:18px;margin-bottom:8px">${safeName} connected</h1>
  <p style="font-size:13px;color:#4A5266;line-height:1.5">Your OAuth session was stored in ${safeBrand}&apos;s encrypted local vault. You can close this window and return to Settings &rarr; Connectors.</p>
  <script>
    if (window.opener && typeof window.opener.postMessage === 'function') {
      try { window.opener.postMessage({ type: 'dusk:oauth-complete', connectorId: ${JSON.stringify(safeId)}, status: 'connected' }, window.location.origin); } catch {}
    }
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
      const result = await deps.oauthManager.revoke(id);
      deps.healthMonitor.clearRecoveryAlert(id, false);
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
    return { ok: probe.ok, probe } satisfies ConnectorProbeResponse;
  });

  // PATCH /api/connectors/:id/routing — assigns connector (Tier A/B/C) to specific workspaces or `all`
  app.patch('/api/connectors/:id/routing', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const body = routingPatchSchema.parse(req.body ?? {});

    let connectorKey: string;
    if (isKnownConnectorId(id)) {
      connectorKey = id;
    } else if (id.startsWith('t3:')) {
      const serverName = id.slice(3);
      if (!isValidT3ServerName(serverName)) {
        return reply.code(400).send({ error: 'Invalid T3 MCP server key' });
      }
      connectorKey = `t3:${serverName}`;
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
    return { ok: true, connectorId: id, connectorKey, routing };
  });

  // POST /api/connectors/t3-mcp/:name/toggle — 1-tap Tier A paired-T3 MCP reuse toggle
  app.post('/api/connectors/t3-mcp/:name/toggle', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { name } = req.params as { name: string };
    const body = t3ToggleSchema.parse(req.body ?? {});
    if (!isValidT3ServerName(name)) {
      return reply.code(400).send({ error: 'Invalid T3 MCP server name' });
    }
    const server = await deps.t3McpReuse.toggleServer(name, body.enabled, body.routing);
    return { ok: true, server };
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
        recipient: body.recipient,
        subject: body.subject,
        body: body.body,
      });
      return { ok: true, connectorId: id, ...issued };
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });

  // POST /api/connectors/:id/send — hard-guarded outbound send endpoint (rejects unattended sends with 403)
  app.post('/api/connectors/:id/send', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const body = guardedSendSchema.parse(req.body ?? {});
    try {
      const verified = deps.sendGuard.assertHumanConfirmedSend({
        connectorId: id,
        recipient: body.recipient,
        subject: body.subject,
        body: body.body,
        humanConfirmed: body.humanConfirmed,
        confirmationToken: body.confirmationToken,
        automated: body.automated,
        background: body.background,
        initiator: body.initiator,
      });
      return {
        ...verified,
        policy: 'confirm_before_send',
        queuedForConfirmedDispatch: true,
      };
    } catch (err) {
      return sendConnectorError(reply, err);
    }
  });
}
