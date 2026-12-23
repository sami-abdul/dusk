import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import webpush from 'web-push';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  confirmMcpImport,
  ConnectorNotLinkedError,
  ConnectorStore,
  createConnectorRuntime,
  EncryptedTokenStore,
  getConnectorCatalogEntry,
  OAuthPkceManager,
  previewMcpImport,
  sanitizeEndpointUrl,
  sanitizeT3EndpointSummary,
  validateRemoteMcpUrl,
  type HealthProbeTransport,
  type OAuthHttpResponse,
  type OAuthHttpTransport,
} from '../connectors/index.js';
import { Store } from '../db.js';
import { THIS_COMPUTER } from '../own-devices.js';
import { PushService } from '../services/push.js';
import type { InboxCard, RuntimeConfig } from '../types.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const NOW = new Date('2026-12-20T10:00:00.000Z');
const ORIGIN = 'http://127.0.0.1:8470';
const SLACK_ENV = { DUSK_OAUTH_SLACK_CLIENT_ID: 'slack-client', DUSK_OAUTH_SLACK_CLIENT_SECRET: 'slack-secret' };
const SLACK_SCOPES = ['channels:read', 'channels:history', 'im:read', 'im:history', 'users:read'];

/**
 * A token endpoint that answers from `answer` and can hold the next request of a kind until the test
 * releases it: a revoke, a code exchange or a refresh.
 */
function heldTransport(answer: (form: Record<string, string>) => OAuthHttpResponse) {
  type Kind = 'revoke' | 'authorization_code' | 'refresh_token';
  const holding = new Set<Kind>();
  const held = new Map<Kind, (res: OAuthHttpResponse) => void>();
  const calls: Kind[] = [];
  const transport: OAuthHttpTransport = {
    postForm(url, form) {
      const kind: Kind = /revoke/.test(url) ? 'revoke' : (form.grant_type as Kind);
      calls.push(kind);
      const reply = kind === 'revoke' ? { status: 200, body: '{"ok":true}' } : answer(form);
      if (!holding.delete(kind)) return Promise.resolve(reply);
      return new Promise((resolve) => held.set(kind, resolve));
    },
  };
  return {
    transport,
    calls,
    hold: (kind: Kind) => holding.add(kind),
    release: (kind: Kind, res: OAuthHttpResponse) => {
      const next = held.get(kind);
      held.delete(kind);
      next?.(res);
      return Boolean(next);
    },
  };
}

function oauthFor(transport: OAuthHttpTransport) {
  const connectorStore = new ConnectorStore(':memory:');
  const tokenStore = new EncryptedTokenStore({ vaultDir: null, masterKey: crypto.randomBytes(32) });
  const oauth = new OAuthPkceManager({
    tokenStore, connectorStore, allowedOrigins: new Set([ORIGIN]), env: SLACK_ENV, transport,
  });
  const connect = async () => {
    // A read-only consent still refuses chat:write, even though the catalog now offers it.
    const started = oauth.startAuthorization({ connectorId: 'slack', scopes: SLACK_SCOPES, redirectUri: `${ORIGIN}/api/connectors/slack/oauth/callback` });
    return oauth.handleCallback({ connectorId: 'slack', code: 'code-' + crypto.randomUUID(), state: started.state });
  };
  return { oauth, connectorStore, tokenStore, connect };
}

const slackToken = (access: string, extra: Record<string, unknown> = {}): OAuthHttpResponse => ({
  status: 200,
  body: JSON.stringify({ ok: true, access_token: access, refresh_token: access + '-refresh', expires_in: 3600, scope: SLACK_SCOPES.join(','), ...extra }),
});

describe('Push alerts claim an ask before they send', () => {
  const config = { t3EnvironmentId: 'this-device', quietHours: { enabled: false, start: '22:00', end: '08:00', timezone: null }, tailscaleUrl: 'https://inbox.example.test' } as RuntimeConfig;
  const card = (overrides: Partial<InboxCard>): InboxCard => ({
    id: 'local-card', fingerprint: 'local-card', kind: 'decision', status: 'open', priority: 'urgent', title: 'Pick a colour',
    summary: 'Pick a colour', threadId: 'same-thread', askMessageId: 'ask-id', askCreatedAt: NOW.toISOString(), metadata: {},
    ...overrides,
  } as InboxCard);
  const local = card({});
  // The same ask, as this device's paired stream files it.
  const paired = card({
    id: '@this-device/same-thread/ask-id', fingerprint: '@this-device/same-thread/ask-id', threadId: '@this-device/same-thread',
    metadata: { environment: { environmentId: 'this-device', threadId: 'same-thread', askId: 'ask-id' } },
  });

  /** A browser that was signed up before the ask came. */
  const signUp = (store: Store) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW.getTime() - 60_000) });
    store.savePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/device-1', p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER });
    vi.useRealTimers();
  };

  it('sends one alert when this device\'s store and its paired stream push the same ask at once', async () => {
    const store = new Store(':memory:');
    const push = new PushService(store, config, null, { still: () => true, recheck: async () => {} });
    signUp(store);
    const waiting: Array<() => void> = [];
    const sent = vi.spyOn(webpush, 'sendNotification').mockImplementation(
      () => new Promise((resolve) => waiting.push(() => resolve({ statusCode: 201, body: '', headers: {} })))
    );
    const first = push.notifyForCard(local, NOW);
    const second = push.notifyForCard(paired, NOW);
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThanOrEqual(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const release of waiting) release();
    expect(await Promise.all([first, second])).toEqual([true, false]);
    expect(sent).toHaveBeenCalledTimes(1);
    store.close();
  });

  it('gives the claim back when no device took the alert, so a later pass can send it', async () => {
    const store = new Store(':memory:');
    const push = new PushService(store, config, null, { still: () => true, recheck: async () => {} });
    signUp(store);
    const sent = vi.spyOn(webpush, 'sendNotification').mockRejectedValueOnce(Object.assign(new Error('offline'), { statusCode: 500 }));
    expect(await push.notifyForCard(local, NOW)).toBe(false);
    sent.mockResolvedValueOnce({ statusCode: 201, body: '', headers: {} });
    expect(await push.notifyForCard(paired, NOW)).toBe(true);
    expect(await push.notifyForCard(local, NOW)).toBe(false);
    expect(sent).toHaveBeenCalledTimes(2);
    store.close();
  });
});

describe('The send guard asks whether the provider still accepts the account', () => {
  it('refuses a confirmation token once Slack answers invalid_auth, while the token itself has not expired', async () => {
    let probeBody = '{"ok":true}';
    const probeTransport: HealthProbeTransport = { probe: async () => ({ status: 200, ok: true, body: probeBody }) };
    const runtime = createConnectorRuntime({
      db: new DatabaseSync(':memory:'), vaultDir: null, allowedOrigins: new Set([ORIGIN]), defaultOrigin: ORIGIN,
      masterKey: crypto.randomBytes(32), env: SLACK_ENV, probeTransport,
      oauthTransport: heldTransport(() => slackToken('xoxp-live')).transport,
    });
    const started = runtime.oauthManager.startAuthorization({ connectorId: 'slack', redirectUri: `${ORIGIN}/api/connectors/slack/oauth/callback` });
    await runtime.oauthManager.handleCallback({ connectorId: 'slack', code: 'code-1', state: started.state });
    const payload = { connectorId: 'slack', recipient: '#general', body: 'Shipping today' };
    expect(runtime.sendGuard.issueConfirmationToken(payload).confirmationToken).toMatch(/^hconf_/);

    probeBody = '{"ok":false,"error":"invalid_auth"}';
    await runtime.healthMonitor.probeConnector('slack');
    expect(runtime.connectorStore.getConnector('slack')?.status).toBe('expired');
    expect(runtime.tokenStore.getTokenMetadata('slack', Date.now())).toMatchObject({ hasToken: true, isExpired: false });
    expect(() => runtime.sendGuard.issueConfirmationToken(payload)).toThrow(ConnectorNotLinkedError);
    expect(() => runtime.sendGuard.issueConfirmationToken(payload)).toThrow(/Sign in again/);

    // A failed health check stops it too, until a check passes.
    runtime.connectorStore.upsertConnector({ id: 'slack', tier: 'tier_b', status: 'error', updatedAt: NOW.toISOString() });
    expect(() => runtime.sendGuard.issueConfirmationToken(payload)).toThrow(/health check/);
    runtime.connectorStore.upsertConnector({ id: 'slack', tier: 'tier_b', status: 'connected', updatedAt: NOW.toISOString() });
    expect(runtime.sendGuard.issueConfirmationToken(payload).confirmationToken).toMatch(/^hconf_/);
  });
});

describe('Endpoint addresses lose credentials hidden in path parameters', () => {
  const matrix = 'https://mcp.example.test/v1/mcp;access_token=test-marker-11';
  const keyed = 'https://mcp.example.test/v1/token=test-marker-12/sse';

  it('strips `;name=value` parameters and `name=value` segments, and counts the credentials among them', () => {
    expect(sanitizeEndpointUrl(matrix)).toMatchObject({ url: 'https://mcp.example.test/v1/mcp', redactedCount: 1 });
    expect(sanitizeEndpointUrl('https://mcp.example.test/v1/mcp%3Baccess_token=test-marker-11/sse'))
      .toMatchObject({ url: 'https://mcp.example.test/v1/mcp/sse', redactedCount: 1 });
    expect(sanitizeEndpointUrl(keyed)).toMatchObject({ url: 'https://mcp.example.test/v1', redactedCount: 1 });
    // A harmless parameter goes too, without being counted.
    expect(sanitizeEndpointUrl('https://mcp.example.test/v1;version=2/mcp')).toMatchObject({
      url: 'https://mcp.example.test/v1/mcp', redactedCount: 0,
    });
  });

  it('keeps them out of the import preview, the paired T3 list, the confirmation and the stored row', () => {
    const preview = previewMcpImport(JSON.stringify({ mcpServers: { matrix: { url: matrix }, keyed: { url: keyed } } }));
    const byName = Object.fromEntries(preview.servers.map((s) => [s.name, s]));
    expect(byName.matrix).toMatchObject({ endpoint: 'https://mcp.example.test/v1/mcp', redactedSecretsCount: 1 });
    expect(byName.keyed).toMatchObject({ endpoint: 'https://mcp.example.test/v1', redactedSecretsCount: 1 });
    expect(preview.redactedSecretsCount).toBe(2);

    expect(sanitizeT3EndpointSummary(matrix, 'http')).toBe('https://mcp.example.test/v1/mcp');
    expect(sanitizeT3EndpointSummary(keyed, 'sse')).toBe('https://mcp.example.test/v1');

    const store = new ConnectorStore(':memory:');
    const saved = confirmMcpImport(store, {
      consentConfirmed: true,
      servers: [
        { name: 'matrix', transport: 'http', endpoint: matrix },
        { name: 'keyed', transport: 'sse', endpoint: keyed },
      ],
    });
    expect(saved.map((s) => [s.name, s.endpoint, s.redactedSecretsCount])).toEqual([
      ['matrix', 'https://mcp.example.test/v1/mcp', 1],
      ['keyed', 'https://mcp.example.test/v1', 1],
    ]);
    const dump = JSON.stringify([preview, saved, store.db.prepare('SELECT * FROM remote_mcp_servers').all()]);
    expect(dump).not.toContain('test-marker-11');
    expect(dump).not.toContain('test-marker-12');

    // An address added by hand with a credential in a path parameter is refused outright.
    expect(() => validateRemoteMcpUrl(matrix)).toThrow(expect.objectContaining({ code: 'URL_SECRET_PATH_FORBIDDEN' }));
    expect(() => validateRemoteMcpUrl(keyed)).toThrow(expect.objectContaining({ code: 'URL_SECRET_PATH_FORBIDDEN' }));
  });
});

describe('Granted scopes are read in every shape and checked against consent', () => {
  it('checks an array of scopes on the code exchange, and refuses one it cannot read', async () => {
    for (const [scope, code] of [
      [['channels:read', 'channels:history', 'chat:write'], 'SCOPE_ESCALATION'],
      [['channels:read', 7], 'MALFORMED_SCOPE'],
      [{ read: true }, 'MALFORMED_SCOPE'],
      [42, 'MALFORMED_SCOPE'],
    ] as const) {
      const { transport, calls } = heldTransport(() => slackToken('xoxp-new', { scope }));
      const { connect, tokenStore } = oauthFor(transport);
      await expect(connect()).rejects.toMatchObject({ code });
      expect(tokenStore.hasToken('slack')).toBe(false);
      // The token the provider issued is revoked again, never kept.
      expect(calls).toContain('revoke');
    }
    const { transport } = heldTransport(() => slackToken('xoxp-new', { scope: SLACK_SCOPES }));
    const { connect, tokenStore } = oauthFor(transport);
    await connect();
    expect(tokenStore.getToken('slack')?.scopes).toEqual(SLACK_SCOPES);
  });

  it('checks an array of scopes on refresh, and keeps the stored token when the grant widens or cannot be read', async () => {
    let refreshScope: unknown = SLACK_SCOPES.join(',');
    const { transport } = heldTransport((form) => form.grant_type === 'refresh_token'
      ? slackToken('xoxp-refreshed', { scope: refreshScope }) : slackToken('xoxp-first'));
    const { connect, oauth, tokenStore } = oauthFor(transport);
    await connect();
    for (const [scope, code] of [
      [['channels:read', 'chat:write'], 'SCOPE_ESCALATION'],
      [['channels:read', null], 'MALFORMED_SCOPE'],
      [7, 'MALFORMED_SCOPE'],
    ] as const) {
      refreshScope = scope;
      await expect(oauth.refreshToken('slack')).rejects.toMatchObject({ code });
      expect(tokenStore.getToken('slack')?.accessToken).toBe('xoxp-first');
    }
    refreshScope = ['channels:read', 'im:history'];
    await oauth.refreshToken('slack');
    expect(tokenStore.getToken('slack')).toMatchObject({ accessToken: 'xoxp-refreshed', scopes: ['channels:read', 'im:history'] });
  });
});

describe('A disconnect and the next account always win over a refresh in flight', () => {
  it('wipes the token before the provider is asked to revoke it, so a refresh during that call finds nothing', async () => {
    const tokens = ['xoxp-first', 'xoxp-second'];
    const net = heldTransport((form) => form.grant_type === 'refresh_token' ? slackToken('xoxp-refreshed-first') : slackToken(tokens.shift()!));
    const { connect, oauth, tokenStore, connectorStore } = oauthFor(net.transport);
    await connect();
    // The revoke call is held. The local token is gone already, and the connector says so.
    net.hold('revoke');
    const revoking = oauth.revoke('slack');
    expect(tokenStore.hasToken('slack')).toBe(false);
    expect(connectorStore.getConnector('slack')?.status).toBe('disconnected');
    // A refresh started now has nothing to refresh.
    net.hold('refresh_token');
    const refreshing = oauth.refreshToken('slack').then(() => 'refreshed', (err: { code?: string }) => err.code);
    // The disconnect finishes and a second account is linked.
    net.release('revoke', { status: 200, body: '{"ok":true}' });
    await revoking;
    await connect();
    expect(tokenStore.getToken('slack')?.accessToken).toBe('xoxp-second');
    // Releasing whatever refresh was sent changes nothing for the second account.
    net.release('refresh_token', slackToken('xoxp-refreshed-first'));
    expect(await refreshing).toBe('NO_REFRESH_TOKEN');
    expect(tokenStore.getToken('slack')?.accessToken).toBe('xoxp-second');
    expect(net.calls.filter((kind) => kind === 'refresh_token')).toEqual([]);
  });

  it('starts a new generation when a new account links, so an older refresh is thrown away', async () => {
    const tokens = ['xoxp-first', 'xoxp-second'];
    const net = heldTransport((form) => form.grant_type === 'refresh_token' ? slackToken('xoxp-refreshed-first') : slackToken(tokens.shift()!));
    const { connect, oauth, tokenStore } = oauthFor(net.transport);
    await connect();
    net.hold('refresh_token');
    const refreshing = oauth.refreshToken('slack').then(() => 'refreshed', (err: { code?: string }) => err.code);
    await vi.waitFor(() => expect(net.calls).toContain('refresh_token'));
    // The operator links another account over the first, without disconnecting.
    await connect();
    expect(tokenStore.getToken('slack')?.accessToken).toBe('xoxp-second');
    expect(net.release('refresh_token', slackToken('xoxp-refreshed-first'))).toBe(true);
    expect(await refreshing).toBe('AUTHORIZATION_SUPERSEDED');
    expect(tokenStore.getToken('slack')?.accessToken).toBe('xoxp-second');
  });
});

describe('Slack consent says how much history it reads', () => {
  it('names full channel and direct message history', () => {
    const slack = getConnectorCatalogEntry('slack')!;
    const label = (scope: string) => slack.scopeDetails.find((d) => d.scope === scope)!.label;
    expect(label('channels:history')).toMatch(/full message history/i);
    expect(label('im:history')).toMatch(/full history of direct messages with/i);
    expect(slack.description).toMatch(/full message history/i);
  });
});
