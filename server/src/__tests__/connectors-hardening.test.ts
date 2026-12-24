import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { OAUTH_COMPLETE_CHANNEL, OAUTH_COMPLETE_MESSAGE_TYPE } from '@dusk/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import {
  CONNECTOR_CATALOG,
  ConnectorHealthMonitor,
  ConnectorStore,
  createConnectorRuntime,
  createDefaultHealthProbeTransport,
  createDefaultOAuthHttpTransport,
  createPairedT3McpProvider,
  EncryptedTokenStore,
  getConnectorCatalogEntry,
  OAuthPkceManager,
  previewMcpImport,
  sanitizeT3EndpointSummary,
  T3McpReuseService,
  validateRemoteMcpUrl,
  type HealthProbeResponse,
  type OAuthHttpResponse,
  type OAuthHttpTransport,
} from '../connectors/index.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ORIGIN = 'http://127.0.0.1:8470';
const redirectFor = (id: string) => `${ORIGIN}/api/connectors/${id}/oauth/callback`;

function stores() {
  const connectorStore = new ConnectorStore(':memory:');
  const tokenStore = new EncryptedTokenStore({ vaultDir: null, masterKey: crypto.randomBytes(32) });
  return { connectorStore, tokenStore };
}

/** A transport that answers token requests from `answer`, records every call, and can hold one. */
function scriptedTransport(answer: (url: string, form: Record<string, string>) => OAuthHttpResponse) {
  const calls: Array<{ url: string; form: Record<string, string> }> = [];
  let held: ((res: OAuthHttpResponse) => void) | null = null;
  let hold = false;
  const transport: OAuthHttpTransport = {
    postForm(url, form) {
      calls.push({ url, form });
      if (/revoke/.test(url)) return Promise.resolve({ status: 200, body: '' });
      if (hold) {
        hold = false;
        return new Promise((resolve) => {
          held = resolve;
        });
      }
      return Promise.resolve(answer(url, form));
    },
  };
  return {
    transport,
    calls,
    holdNext: () => {
      hold = true;
    },
    release: (res: OAuthHttpResponse) => {
      const next = held;
      held = null;
      next?.(res);
    },
  };
}

describe('OAuth grants stay inside the consented scopes', () => {
  it('asks GitHub for its identity only, and no read-only connector asks for a scope that can write', () => {
    const github = getConnectorCatalogEntry('github')!;
    expect(github.scopes).toEqual(['read:user']);
    expect(github.oauth.defaultScopes).toEqual(['read:user']);

    // GitHub's `repo:status` writes commit statuses and `notifications` changes subscriptions.
    const writeCapable = /^(repo|repo:status|public_repo|notifications|write.*|admin.*|api|.*:write)$/i;
    for (const entry of CONNECTOR_CATALOG.filter((c) => c.sendPolicy === 'read_only')) {
      for (const scope of entry.scopes) expect(scope, `${entry.id} asks for ${scope}`).not.toMatch(writeCapable);
      for (const detail of entry.scopeDetails) expect(detail.access).toBe('read');
    }

    // Gmail's compose permission can send. The consent text says so instead of calling it draft-only.
    const gmail = getConnectorCatalogEntry('gmail')!;
    const compose = gmail.scopeDetails.find((d) => d.scope.endsWith('gmail.compose'))!;
    expect(compose.label).toMatch(/send/i);
    expect(compose.label).not.toMatch(/drafts only/i);
    expect(gmail.description).toMatch(/can also send/i);
    const outlook = getConnectorCatalogEntry('outlook-zoho')!;
    expect(outlook.scopeDetails.find((d) => d.scope === 'Mail.ReadWrite')!.label).toMatch(/delete/i);
  });

  it('rejects a GitHub grant of read:user,repo for a read:user request and stores no token', async () => {
    const { connectorStore, tokenStore } = stores();
    const { transport } = scriptedTransport(() => ({
      status: 200,
      body: 'access_token=gho_ESCALATED_TOKEN&scope=read%3Auser%2Crepo&token_type=bearer',
    }));
    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore,
      allowedOrigins: new Set([ORIGIN]),
      env: { DUSK_OAUTH_GITHUB_CLIENT_ID: 'gh-client' },
      transport,
    });
    const started = oauth.startAuthorization({ connectorId: 'github', redirectUri: redirectFor('github') });
    expect(new URL(started.authorizationUrl).searchParams.get('scope')).toBe('read:user');

    const failure = await oauth
      .handleCallback({ connectorId: 'github', code: 'code-1', state: started.state })
      .then(() => null, (err: unknown) => err);
    expect(failure).toMatchObject({
      statusCode: 403,
      code: 'SCOPE_ESCALATION',
      details: { requestedScopes: ['read:user'], extraScopes: ['repo'] },
    });
    expect(tokenStore.hasToken('github')).toBe(false);
    expect(tokenStore.getToken('github')).toBeNull();
    expect(connectorStore.getConnector('github')).toBeNull();
    expect(JSON.stringify(failure)).not.toContain('gho_ESCALATED_TOKEN');
  });

  it('revokes an over-scoped token where the provider can, and answers the route with a structured error', async () => {
    const oauthTransport = scriptedTransport(() => ({
      status: 200,
      body: JSON.stringify({ access_token: 'lin_TOO_WIDE', scope: 'read,write' }),
    }));
    const { app } = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      connectors: { env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'lin-client' }, oauthTransport: oauthTransport.transport },
    });
    try {
      const started = (await app.inject({ method: 'POST', url: '/api/connectors/linear/oauth/start', payload: {} })).json() as {
        state: string;
      };
      const res = await app.inject({
        method: 'GET',
        url: `/api/connectors/linear/oauth/callback?code=c&state=${encodeURIComponent(started.state)}&format=json`,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'SCOPE_ESCALATION', details: { extraScopes: ['write'] } });
      expect(res.body).not.toContain('lin_TOO_WIDE');
      expect(oauthTransport.calls.some((c) => /revoke/.test(c.url) && c.form.token === 'lin_TOO_WIDE')).toBe(true);
      const overview = (await app.inject({ method: 'GET', url: '/api/connectors' })).json() as {
        connectors: Array<{ id: string; status: string }>;
      };
      expect(overview.connectors.find((c) => c.id === 'linear')?.status).toBe('disconnected');
    } finally {
      await app.close();
    }
  });

  it('accepts a narrower grant and identity-only extras, and normalizes Microsoft Graph scope names', async () => {
    const { connectorStore, tokenStore } = stores();
    const answers: Record<string, string> = {
      gmail: 'https://www.googleapis.com/auth/gmail.readonly openid https://www.googleapis.com/auth/userinfo.email',
      'outlook-zoho':
        'https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/Mail.ReadWrite openid profile email',
    };
    let current = 'gmail';
    const { transport } = scriptedTransport(() => ({
      status: 200,
      body: JSON.stringify({ access_token: `tok_${current}`, scope: answers[current] }),
    }));
    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore,
      allowedOrigins: new Set([ORIGIN]),
      env: { DUSK_OAUTH_GMAIL_CLIENT_ID: 'g', DUSK_OAUTH_OUTLOOK_ZOHO_CLIENT_ID: 'o' },
      transport,
    });
    for (const id of ['gmail', 'outlook-zoho']) {
      current = id;
      const started = oauth.startAuthorization({ connectorId: id, redirectUri: redirectFor(id) });
      await oauth.handleCallback({ connectorId: id, code: 'c', state: started.state });
    }
    expect(tokenStore.getToken('gmail')?.scopes).toEqual([
      'https://www.googleapis.com/auth/gmail.readonly',
      'openid',
      'https://www.googleapis.com/auth/userinfo.email',
    ]);
    expect(tokenStore.getToken('outlook-zoho')?.scopes).toEqual(['Mail.Read', 'Mail.ReadWrite', 'openid', 'profile', 'email']);
  });

  it('refuses a refresh that widens the grant and keeps the consented token', async () => {
    const { connectorStore, tokenStore } = stores();
    let refreshScope = 'read';
    const { transport } = scriptedTransport((_url, form) =>
      form.grant_type === 'refresh_token'
        ? { status: 200, body: JSON.stringify({ access_token: 'lin_refreshed', scope: refreshScope }) }
        : { status: 200, body: JSON.stringify({ access_token: 'lin_first', refresh_token: 'lin_ref', scope: 'read' }) }
    );
    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore,
      allowedOrigins: new Set([ORIGIN]),
      env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'lin' },
      transport,
    });
    const started = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
    await oauth.handleCallback({ connectorId: 'linear', code: 'c', state: started.state });

    refreshScope = 'read write admin';
    await expect(oauth.refreshToken('linear')).rejects.toMatchObject({
      code: 'SCOPE_ESCALATION',
      details: { extraScopes: ['write', 'admin'] },
    });
    expect(tokenStore.getToken('linear')?.accessToken).toBe('lin_first');

    refreshScope = 'read';
    await oauth.refreshToken('linear');
    expect(tokenStore.getToken('linear')?.accessToken).toBe('lin_refreshed');
  });

  it("never repeats a provider's own error text, only allowlisted codes and local messages", async () => {
    const { connectorStore, tokenStore } = stores();
    const { transport } = scriptedTransport(() => ({
      status: 400,
      body: JSON.stringify({ error: 'weird<b>provider</b>', error_description: 'attacker text' }),
    }));
    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore,
      allowedOrigins: new Set([ORIGIN]),
      env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'lin' },
      transport,
    });
    const denied = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
    const err1 = await oauth
      .handleCallback({
        connectorId: 'linear',
        state: denied.state,
        error: 'access_denied',
        errorDescription: '<script>alert(1)</script> attacker text',
      })
      .then(() => new Error('no error'), (e: unknown) => e as Error & { details?: unknown });
    expect(err1).toMatchObject({ code: 'PROVIDER_AUTH_ERROR', details: { providerError: 'access_denied' } });
    expect(err1.message).not.toMatch(/attacker|script/);

    const odd = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
    const err2 = await oauth
      .handleCallback({ connectorId: 'linear', state: odd.state, error: 'evil_code<b>', errorDescription: 'x' })
      .then(() => new Error('no error'), (e: unknown) => e as Error);
    expect(err2).toMatchObject({ details: { providerError: 'other' } });
    expect(err2.message).not.toContain('evil');

    const exchange = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
    const err3 = await oauth
      .handleCallback({ connectorId: 'linear', state: exchange.state, code: 'c' })
      .then(() => new Error('no error'), (e: unknown) => e as Error);
    expect(err3).toMatchObject({ code: 'TOKEN_EXCHANGE_FAILED', details: { providerError: 'other' } });
    expect(err3.message).not.toMatch(/weird|attacker/);
  });

  it('a session whose end lies beyond every calendar is kept as one with no known end, and can be renewed', async () => {
    const { connectorStore, tokenStore } = stores();
    let given = 'lin_first';
    const { transport } = scriptedTransport(() => ({
      status: 200, body: JSON.stringify({ access_token: given, refresh_token: 'lin_ref', scope: 'read', expires_in: 1e300 }),
    }));
    const oauth = new OAuthPkceManager({
      tokenStore, connectorStore, allowedOrigins: new Set([ORIGIN]), env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'lin' }, transport,
    });
    const { state } = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
    await oauth.handleCallback({ connectorId: 'linear', code: 'c', state });
    expect(tokenStore.getToken('linear')).toMatchObject({ accessToken: 'lin_first', expiresAt: null });
    given = 'lin_second';
    await oauth.refreshToken('linear');
    expect(tokenStore.getToken('linear')).toMatchObject({ accessToken: 'lin_second', expiresAt: null });
  });
});

describe('Disconnecting a connector', () => {
  it('voids every pending sign-in and persists a new generation', async () => {
    const { connectorStore, tokenStore } = stores();
    const { transport } = scriptedTransport(() => ({ status: 200, body: JSON.stringify({ access_token: 'x' }) }));
    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore,
      allowedOrigins: new Set([ORIGIN]),
      env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'lin' },
      transport,
    });
    const a = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
    const b = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
    const other = oauth.startAuthorization({ connectorId: 'gmail', redirectUri: redirectFor('gmail') });
    expect(connectorStore.getGeneration('linear')).toBe(0);

    await oauth.revoke('linear');
    for (const started of [a, b]) {
      await expect(
        oauth.handleCallback({ connectorId: 'linear', code: 'c', state: started.state })
      ).rejects.toMatchObject({ code: 'INVALID_OR_REPLAYED_STATE' });
    }
    // Other connectors keep their sign-ins.
    expect(oauth.matchesCorrelation('gmail', other.state, 'wrong')).toBe(false);
    expect(oauth.pendingCount()).toBe(1);
    expect(tokenStore.hasToken('linear')).toBe(false);

    // The generation lives in SQLite, so a restarted server still knows it.
    expect(new ConnectorStore(connectorStore.db).getGeneration('linear')).toBe(1);
  });

  it('discards a token exchange that finishes after the disconnect', async () => {
    const { connectorStore, tokenStore } = stores();
    const script = scriptedTransport(() => ({ status: 200, body: JSON.stringify({ access_token: 'unused' }) }));
    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore,
      allowedOrigins: new Set([ORIGIN]),
      env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'lin' },
      transport: script.transport,
    });
    const started = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
    script.holdNext();
    const exchange = oauth.handleCallback({ connectorId: 'linear', code: 'c', state: started.state });
    await oauth.revoke('linear');
    script.release({ status: 200, body: JSON.stringify({ access_token: 'lin_LATE_TOKEN', scope: 'read' }) });

    await expect(exchange).rejects.toMatchObject({ statusCode: 409, code: 'AUTHORIZATION_SUPERSEDED' });
    expect(tokenStore.hasToken('linear')).toBe(false);
    expect(connectorStore.getConnector('linear')?.status).toBe('disconnected');
    expect(script.calls.some((c) => /revoke/.test(c.url) && c.form.token === 'lin_LATE_TOKEN')).toBe(true);
  });

  it('discards a refresh and ignores a health probe that finish after the disconnect', async () => {
    const { connectorStore, tokenStore } = stores();
    const script = scriptedTransport(() => ({
      status: 200,
      body: JSON.stringify({ access_token: 'lin_live', refresh_token: 'lin_ref', scope: 'read', expires_in: 3600 }),
    }));
    let releaseProbe: ((res: HealthProbeResponse) => void) | null = null;
    const monitor = new ConnectorHealthMonitor({
      connectorStore,
      tokenStore,
      probeTransport: {
        probe: () =>
          new Promise((resolve) => {
            releaseProbe = resolve;
          }),
      },
    });
    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore,
      allowedOrigins: new Set([ORIGIN]),
      env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'lin' },
      transport: script.transport,
    });
    const link = async () => {
      const started = oauth.startAuthorization({ connectorId: 'linear', redirectUri: redirectFor('linear') });
      await oauth.handleCallback({ connectorId: 'linear', code: 'c', state: started.state });
    };

    await link();
    script.holdNext();
    const refresh = oauth.refreshToken('linear');
    await oauth.revoke('linear');
    script.release({ status: 200, body: JSON.stringify({ access_token: 'lin_REFRESHED_LATE' }) });
    await expect(refresh).rejects.toMatchObject({ code: 'AUTHORIZATION_SUPERSEDED' });
    expect(tokenStore.hasToken('linear')).toBe(false);

    await link();
    const probe = monitor.probeConnector('linear');
    await Promise.resolve();
    await oauth.revoke('linear');
    releaseProbe!({ status: 200, ok: true });
    const result = await probe;
    expect(result).toMatchObject({ ok: false, status: 'disconnected' });
    expect(connectorStore.getConnector('linear')).toMatchObject({ status: 'disconnected', lastProbeOk: null });
    expect(connectorStore.listHealthEvents('linear').some((e) => e.eventType === 'probe_ok')).toBe(false);
  });
});

describe('The OAuth callback on a host with an access token', () => {
  const TOKEN = 'host-access-token-for-tests';
  const navigate = { accept: 'text/html', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' };

  it('passes the cross-site redirect only with the correlation cookie its authenticated start set', async () => {
    const script = scriptedTransport(() => ({
      status: 200,
      body: JSON.stringify({ access_token: 'jira_access', scope: 'read:jira-work read:jira-user offline_access' }),
    }));
    const { app } = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      configOverride: { apiToken: TOKEN },
      connectors: { env: { DUSK_OAUTH_JIRA_CLIENT_ID: 'jira-client' }, oauthTransport: script.transport },
    });
    try {
      const anonymous = await app.inject({ method: 'POST', url: '/api/connectors/jira/oauth/start', payload: {} });
      expect(anonymous.statusCode).toBe(401);

      const start = async () => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/connectors/jira/oauth/start',
          headers: { authorization: `Bearer ${TOKEN}` },
          payload: {},
        });
        expect(res.statusCode).toBe(200);
        const setCookie = String(res.headers['set-cookie']);
        expect(setCookie).toMatch(
          /^command_inbox_oauth_jira=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Lax; Path=\/api\/connectors; Max-Age=600$/
        );
        const cookie = setCookie.split(';')[0];
        // The value rides only in the HttpOnly cookie, never in the JSON a script can read.
        expect(res.body).not.toContain(cookie.split('=')[1]);
        return { state: (res.json() as { state: string }).state, cookie };
      };
      const callback = (state: string, headers: Record<string, string>) =>
        app.inject({
          method: 'GET',
          url: `/api/connectors/jira/oauth/callback?code=c&state=${encodeURIComponent(state)}`,
          headers: { ...navigate, ...headers },
        });

      const { state, cookie } = await start();
      expect((await callback(state, {})).statusCode).toBe(401);
      expect((await callback(state, { cookie: 'command_inbox_oauth_jira=forged' })).statusCode).toBe(401);
      expect((await callback(state, { cookie: cookie.replace('_jira=', '_linear=') })).statusCode).toBe(401);
      expect((await callback('not-the-state', { cookie })).statusCode).toBe(401);
      // A cross-site script cannot use the cookie: only a top-level navigation is let through.
      const corsFetch = await app.inject({
        method: 'GET',
        url: `/api/connectors/jira/oauth/callback?code=c&state=${encodeURIComponent(state)}`,
        headers: { cookie, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' },
      });
      expect(corsFetch.statusCode).toBe(403);

      const ok = await callback(state, { cookie });
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['content-type']).toContain('text/html');
      expect(ok.body).toContain('Jira connected');
      expect(String(ok.headers['set-cookie'])).toMatch(/^command_inbox_oauth_jira=; HttpOnly; SameSite=Lax; Path=\/api\/connectors; Max-Age=0/);

      // The state and its cookie work once.
      expect((await callback(state, { cookie })).statusCode).toBe(401);

      // An authenticated session still completes a callback without the cookie, for example the
      // demo flow the Connectors view finishes with a same-origin fetch.
      const second = await start();
      const withSession = await app.inject({
        method: 'GET',
        url: `/api/connectors/jira/oauth/callback?code=c&state=${encodeURIComponent(second.state)}&format=json`,
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(withSession.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('The OAuth callback page', () => {
  it('announces completion on the shared BroadcastChannel, since the popup has no opener', async () => {
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true });
    try {
      const started = (await app.inject({
        method: 'POST',
        url: '/api/connectors/slack/oauth/start',
        payload: { redirectUri: `${ORIGIN}/api/connectors/slack/oauth/callback` },
      })).json() as { authorizationUrl: string; redirectUri: string };
      expect(started.redirectUri).toBe(`${ORIGIN}/api/connectors/slack/oauth/callback`);
      const url = new URL(started.authorizationUrl);
      const page = await app.inject({
        method: 'GET',
        url: `${url.pathname}${url.search}`,
        headers: { accept: 'text/html', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' },
      });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain(`new BroadcastChannel(${JSON.stringify(OAUTH_COMPLETE_CHANNEL)})`);
      expect(page.body).toContain(`"type":${JSON.stringify(OAUTH_COMPLETE_MESSAGE_TYPE)}`);
      expect(page.body).toContain('"connectorId":"slack"');
      expect(page.body).toMatch(/"nonce":"[A-Za-z0-9_-]{16}"/);
      expect(page.body).toContain('window.opener.postMessage(message, window.location.origin)');

      // A redirect to another origin is still refused.
      const foreign = await app.inject({
        method: 'POST',
        url: '/api/connectors/slack/oauth/start',
        payload: { redirectUri: 'https://evil.example/api/connectors/slack/oauth/callback' },
      });
      expect(foreign.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe('Requests that carry a credential never follow a redirect', () => {
  it('sets redirect: error on token exchange, health probes and the paired T3 bridge', async () => {
    const fetchSpy = vi.fn(async (..._args: unknown[]) =>
      new Response(JSON.stringify({ servers: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    vi.stubGlobal('fetch', fetchSpy);
    await createDefaultOAuthHttpTransport().postForm('https://provider.example/token', { grant_type: 'x' });
    await createDefaultHealthProbeTransport().probe({
      url: 'https://provider.example/me',
      method: 'GET',
      headers: { Authorization: 'Bearer t' },
      timeoutMs: 1000,
    });
    await createPairedT3McpProvider({ t3ApiBaseUrl: 'http://127.0.0.1:3773', authHeader: 'Bearer b' }).listRegisteredServers();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    for (const call of fetchSpy.mock.calls) expect(call[1]).toMatchObject({ redirect: 'error' });
  });
});

describe('Imported and listed MCP addresses keep no credential', () => {
  const SECRETS = [
    'sk-ak-SECRETPATHKEY1234567890',
    'plainvalue',
    '0f8fad5b-d9cb-469f-a165-70867728950e',
    'FRAGMENT_SECRET',
    'SESSION0123456789abcdefXYZ',
  ];
  const config = JSON.stringify({
    mcpServers: {
      zap: { url: 'https://actions.provider.example/mcp/sk-ak-SECRETPATHKEY1234567890/sse?region=eu' },
      keyed: { url: 'https://mcp.example.org/v1/token/plainvalue/stream' },
      uuid: { url: 'https://mcp.example.org/servers/0f8fad5b-d9cb-469f-a165-70867728950e/mcp' },
      frag: { url: 'https://mcp.example.org/mcp#access_token=FRAGMENT_SECRET' },
      session: { url: 'https://mcp.example.org/mcp?s=SESSION0123456789abcdefXYZ&lang=en' },
      clean: { url: 'https://mcp.example.org/v1/sse?region=eu' },
    },
  });

  it('keeps scheme, host, port and the path before the first secret, and counts each one', () => {
    const preview = previewMcpImport(config);
    const byName = Object.fromEntries(preview.servers.map((s) => [s.name, s]));
    expect(byName.zap).toMatchObject({ endpoint: 'https://actions.provider.example/mcp', redactedSecretsCount: 1 });
    expect(byName.keyed).toMatchObject({ endpoint: 'https://mcp.example.org/v1', redactedSecretsCount: 1 });
    expect(byName.uuid).toMatchObject({ endpoint: 'https://mcp.example.org/servers', redactedSecretsCount: 1 });
    expect(byName.frag).toMatchObject({ endpoint: 'https://mcp.example.org/mcp', redactedSecretsCount: 1 });
    expect(byName.session).toMatchObject({ endpoint: 'https://mcp.example.org/mcp', redactedSecretsCount: 1 });
    expect(byName.clean).toMatchObject({ endpoint: 'https://mcp.example.org/v1/sse', redactedSecretsCount: 0 });
    expect(preview.redactedSecretsCount).toBe(5);
    const text = JSON.stringify(preview);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it('strips the same secrets from addresses sent back at confirmation, and saves all or nothing', async () => {
    const { app, store } = await createApp({ dbPath: ':memory:', disableTimer: true });
    try {
      const confirmed = await app.inject({
        method: 'POST',
        url: '/api/connectors/mcp/import-confirm',
        payload: {
          consentConfirmed: true,
          servers: [
            { name: 'zap', transport: 'sse', endpoint: 'https://actions.provider.example/mcp/sk-ak-SECRETPATHKEY1234567890/sse' },
            { name: 'session', transport: 'http', endpoint: 'https://mcp.example.org/mcp?s=SESSION0123456789abcdefXYZ' },
          ],
        },
      });
      expect(confirmed.statusCode).toBe(201);
      const rows = store.db.prepare('SELECT * FROM remote_mcp_servers ORDER BY name').all() as Array<{
        endpoint: string;
        redacted_secrets_count: number;
      }>;
      expect(rows.map((r) => r.endpoint)).toEqual(['https://mcp.example.org/mcp', 'https://actions.provider.example/mcp']);
      expect(rows.every((r) => r.redacted_secrets_count === 1)).toBe(true);
      const dump = JSON.stringify(rows) + confirmed.body;
      for (const secret of SECRETS) expect(dump).not.toContain(secret);

      // One bad server refuses the whole batch before anything is written.
      const before = (store.db.prepare('SELECT COUNT(*) AS n FROM remote_mcp_servers').get() as { n: number }).n;
      const mixed = await app.inject({
        method: 'POST',
        url: '/api/connectors/mcp/import-confirm',
        payload: {
          consentConfirmed: true,
          servers: [
            { name: 'good', transport: 'http', endpoint: 'https://mcp.good.example/v1' },
            { name: 'private', transport: 'http', endpoint: 'https://10.0.0.5/mcp' },
          ],
        },
      });
      expect(mixed.statusCode).toBe(400);
      expect(mixed.json()).toMatchObject({ code: 'SSRF_BLOCKED' });
      expect((store.db.prepare('SELECT COUNT(*) AS n FROM remote_mcp_servers').get() as { n: number }).n).toBe(before);
    } finally {
      await app.close();
    }
  });

  it('rolls back the rows already written when a later write fails', async () => {
    const { confirmMcpImport } = await import('../connectors/index.js');
    const store = new ConnectorStore(':memory:');
    const original = store.createRemoteMcpServer.bind(store);
    let calls = 0;
    vi.spyOn(store, 'createRemoteMcpServer').mockImplementation((input) => {
      if (++calls === 2) throw new Error('disk full');
      return original(input);
    });
    expect(() =>
      confirmMcpImport(store, {
        consentConfirmed: true,
        servers: [
          { name: 'one', transport: 'http', endpoint: 'https://mcp.one.example/v1' },
          { name: 'two', transport: 'http', endpoint: 'https://mcp.two.example/v1' },
        ],
      })
    ).toThrow('disk full');
    expect(store.listRemoteMcpServers()).toEqual([]);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM connector_workspace_routes WHERE connector_key LIKE 'remote:%'").get()).toEqual({ n: 0 });
  });

  it('refuses a secret in the path or query of an address added by hand', () => {
    expect(() => validateRemoteMcpUrl('https://mcp.example.org/mcp/sk-ak-SECRETPATHKEY1234567890/sse')).toThrow(
      expect.objectContaining({ code: 'URL_SECRET_PATH_FORBIDDEN' })
    );
    expect(() => validateRemoteMcpUrl('https://mcp.example.org/v1/key/plainvalue')).toThrow(
      expect.objectContaining({ code: 'URL_SECRET_PATH_FORBIDDEN' })
    );
    expect(() => validateRemoteMcpUrl('https://mcp.example.org/mcp?s=SESSION0123456789abcdefXYZ')).toThrow(
      expect.objectContaining({ code: 'URL_SECRET_QUERY_FORBIDDEN' })
    );
    expect(validateRemoteMcpUrl('https://mcp.example.org/v1/sse?region=eu')).toBe('https://mcp.example.org/v1/sse?region=eu');
  });

  it('summarizes paired T3 endpoints the same way', () => {
    expect(sanitizeT3EndpointSummary('https://u:p@mcp.example.org/mcp/sk-ak-SECRETPATHKEY1234567890/sse?k=v', 'http')).toBe(
      'https://mcp.example.org/mcp'
    );
    expect(sanitizeT3EndpointSummary('https://mcp.example.org/v1/token/plainvalue', 'sse')).toBe('https://mcp.example.org/v1');
    expect(sanitizeT3EndpointSummary('/opt/tools/ghp_SECRETTOKEN1234567890abcdef --flag', 'stdio')).toBe('stdio');
    expect(sanitizeT3EndpointSummary('mcp.example.org/sse?token=plainvalue', 'unknown')).toBe('sse');
    expect(sanitizeT3EndpointSummary('/usr/local/bin/npx -y server', 'stdio')).toBe('npx');
  });
});

describe('Health probes read a refused token inside a 200 answer', () => {
  function slackSetup(answer: () => HealthProbeResponse) {
    const { connectorStore, tokenStore } = stores();
    tokenStore.setToken({
      connectorId: 'slack',
      accessToken: 'xoxp-test-token',
      tokenType: 'Bearer',
      scope: 'channels:read',
      scopes: ['channels:read'],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      obtainedAt: new Date().toISOString(),
      accountLabel: 'team',
      authMode: 'oauth_pkce',
    });
    connectorStore.upsertConnector({ id: 'slack', tier: 'tier_b', status: 'connected' });
    const monitor = new ConnectorHealthMonitor({
      connectorStore,
      tokenStore,
      probeTransport: { probe: async () => answer() },
    });
    return { monitor, connectorStore };
  }

  it('turns Slack ok:false invalid_auth into one sign-in alert', async () => {
    let body = JSON.stringify({ ok: false, error: 'invalid_auth' });
    const { monitor, connectorStore } = slackSetup(() => ({ status: 200, ok: true, body }));
    const first = await monitor.probeConnector('slack');
    expect(first).toMatchObject({ ok: false, status: 'expired', needsReconnect: true });
    expect(first.alertCard?.connectorId).toBe('slack');
    await monitor.probeConnector('slack');
    expect(monitor.listRecoveryAlertCards().filter((c) => c.connectorId === 'slack')).toHaveLength(1);
    expect(connectorStore.getConnector('slack')?.status).toBe('expired');

    body = JSON.stringify({ ok: true, team: 'T1' });
    const healthy = await monitor.probeConnector('slack');
    expect(healthy).toMatchObject({ ok: true, status: 'connected' });
    expect(monitor.listRecoveryAlertCards().filter((c) => c.connectorId === 'slack')).toHaveLength(0);
  });

  it('reports other Slack errors by allowlisted code only', async () => {
    const { monitor } = slackSetup(() => ({
      status: 200,
      ok: true,
      body: JSON.stringify({ ok: false, error: '<img src=x> made up' }),
    }));
    const result = await monitor.probeConnector('slack');
    expect(result).toMatchObject({ ok: false, status: 'error', needsReconnect: false });
    expect(result.summary).toContain('unknown_error');
    expect(result.summary).not.toContain('img');
  });
});

describe('The outbound send guard', () => {
  it('needs an explicit human initiator, a linked account, and the exact message', async () => {
    const script = scriptedTransport(() => ({ status: 200, body: JSON.stringify({ access_token: 'missive_tok' }) }));
    const { app } = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      connectors: { env: { DUSK_OAUTH_MISSIVE_CLIENT_ID: 'missive-client' }, oauthTransport: script.transport },
    });
    const message = { recipient: 'Partner@example.test', subject: 'Follow-up', body: 'Exactly this text.' };
    const link = async (id: string) => {
      const started = (await app.inject({ method: 'POST', url: `/api/connectors/${id}/oauth/start`, payload: {} })).json() as {
        state: string;
      };
      const res = await app.inject({
        method: 'GET',
        url: `/api/connectors/${id}/oauth/callback?code=c&state=${encodeURIComponent(started.state)}&format=json`,
      });
      expect(res.statusCode).toBe(200);
    };
    const confirmToken = async () => {
      const res = await app.inject({ method: 'POST', url: '/api/connectors/missive/send/confirm-token', payload: message });
      expect(res.statusCode).toBe(200);
      return (res.json() as { confirmationToken: string }).confirmationToken;
    };
    const send = (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/connectors/missive/send', payload: { ...message, ...payload } });
    try {
      // Not linked yet: nothing to confirm through.
      const unlinked = await app.inject({ method: 'POST', url: '/api/connectors/missive/send/confirm-token', payload: message });
      expect(unlinked.statusCode).toBe(409);
      expect(unlinked.json()).toMatchObject({ code: 'CONNECTOR_NOT_LINKED' });

      // A local demo connection is not a linked account either.
      await link('slack');
      const demo = await app.inject({
        method: 'POST',
        url: '/api/connectors/slack/send/confirm-token',
        payload: message,
      });
      expect(demo.statusCode).toBe(409);
      expect(String((demo.json() as { error: string }).error)).toMatch(/demo/i);

      await link('missive');
      const token = await confirmToken();
      // No initiator is not a human initiator. The token is checked only after that, so it survives.
      const noInitiator = await send({ humanConfirmed: true, confirmationToken: token });
      expect(noInitiator.statusCode).toBe(403);
      // A recipient written differently is a different message.
      const variant = await send({
        recipient: 'partner@example.test',
        humanConfirmed: true,
        confirmationToken: token,
        initiator: 'human',
      });
      expect(variant.statusCode).toBe(403);

      const exact = await confirmToken();
      const accepted = await send({ humanConfirmed: true, confirmationToken: exact, initiator: 'human' });
      // The guard passes, but nothing can deliver yet, and the answer says so instead of "queued".
      expect(accepted.statusCode).toBe(501);
      expect(accepted.json()).toMatchObject({ code: 'DELIVERY_NOT_AVAILABLE', sent: false, policy: 'confirm_before_send' });
      expect(accepted.body).not.toContain('queuedForConfirmedDispatch');
      const replay = await send({ humanConfirmed: true, confirmationToken: exact, initiator: 'human' });
      expect(replay.statusCode).toBe(403);

      // A confirmation is for one linked session: after a reconnect it no longer applies.
      const beforeReconnect = await confirmToken();
      await app.inject({ method: 'POST', url: '/api/connectors/missive/revoke', payload: {} });
      await link('missive');
      const stale = await send({ humanConfirmed: true, confirmationToken: beforeReconnect, initiator: 'human' });
      expect(stale.statusCode).toBe(403);
      expect(stale.json()).toMatchObject({ code: 'CONFIRMATION_REQUIRED' });

      // Disconnected between confirming and sending: refused as not linked.
      const orphan = await confirmToken();
      await app.inject({ method: 'POST', url: '/api/connectors/missive/revoke', payload: {} });
      const gone = await send({ humanConfirmed: true, confirmationToken: orphan, initiator: 'human' });
      expect(gone.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });
});

describe('Paired T3 MCP reuse', () => {
  it('reports every pick as failed while the bridge is unreachable', async () => {
    const store = new ConnectorStore(':memory:');
    const service = new T3McpReuseService(store, {
      listRegisteredServers: async () => ({ available: false, servers: [], error: 'offline' }),
    });
    expect(await service.reuseServers(['linear', 'plane', 'linear'])).toEqual(['linear', 'plane']);
  });

  it('reads the bridge address and token from the service environment at startup', async () => {
    const fetchSpy = vi.fn(async (..._args: unknown[]) =>
      new Response(JSON.stringify({ servers: [{ name: 'linear', type: 'http', url: 'https://mcp.linear.app/sse' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchSpy);
    const runtime = createConnectorRuntime({
      db: new DatabaseSync(':memory:'),
      vaultDir: null,
      allowedOrigins: new Set([ORIGIN]),
      defaultOrigin: ORIGIN,
      env: { T3_MCP_BRIDGE_URL: 'http://127.0.0.1:3773', T3_MCP_BRIDGE_TOKEN: 'bridge-secret' },
    });
    const bridge = await runtime.t3McpReuse.listServers();
    expect(bridge.available).toBe(true);
    expect(bridge.servers.map((s) => s.name)).toEqual(['linear']);
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:3773/api/mcp/servers',
      expect.objectContaining({ redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer bridge-secret' }) })
    );

    fetchSpy.mockClear();
    const unset = createConnectorRuntime({
      db: new DatabaseSync(':memory:'),
      vaultDir: null,
      allowedOrigins: new Set([ORIGIN]),
      defaultOrigin: ORIGIN,
      env: {},
    });
    expect((await unset.t3McpReuse.listServers()).available).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
