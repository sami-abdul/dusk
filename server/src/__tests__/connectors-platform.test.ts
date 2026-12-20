import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import {
  CONNECTOR_CATALOG,
  ConnectorHealthMonitor,
  ConnectorStore,
  ConfirmationRequiredError,
  createConnectorRuntime,
  createPairedT3McpProvider,
  deriveCodeChallenge,
  EncryptedTokenStore,
  generateCodeVerifier,
  McpImportError,
  OAuthPkceError,
  OAuthPkceManager,
  OutboundSendGuard,
  previewMcpImport,
  redactTokenSecrets,
  recoveryAlertFingerprint,
  registerRemoteMcpServer,
  T3McpReuseService,
  validateRedirectUri,
  validateRemoteMcpUrl,
  type HealthProbeTransport,
  type OAuthHttpTransport,
  type T3McpProvider,
} from '../connectors/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dusk-connectors-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

describe('Phase 4 Connectors Platform — Security & Privacy Guarantees', () => {
  it('performs ZERO silent disk sweeps on initialization, overview, health, and T3 reuse listing', async () => {
    const dir = makeTempDir();
    const vaultDir = path.join(dir, 'vault');
    const forbiddenSegments = [
      `${path.sep}.config${path.sep}gh`,
      `${path.sep}.aws`,
      `${path.sep}.ssh`,
      `${path.sep}.claude`,
      `${path.sep}.codex`,
      'Keychains',
      'Chrome',
      'Firefox',
      'Safari',
    ];

    const accessedPaths: string[] = [];
    const origExists = fs.existsSync;
    const origReadFile = fs.readFileSync;
    const origReaddir = fs.readdirSync;
    const origStat = fs.statSync;

    vi.spyOn(fs, 'existsSync').mockImplementation((p) => {
      accessedPaths.push(String(p));
      return origExists(p);
    });
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (typeof p === 'string' || p instanceof URL || Buffer.isBuffer(p)) {
        accessedPaths.push(String(p));
      }
      return (origReadFile as (...args: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readFileSync);
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      accessedPaths.push(String(p));
      return (origReaddir as (...args: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readdirSync);
    vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      accessedPaths.push(String(p));
      return (origStat as (...args: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.statSync);

    const store = new ConnectorStore(':memory:');
    const runtime = createConnectorRuntime({
      db: store.db,
      vaultDir,
      allowedOrigins: new Set(['http://127.0.0.1:8470']),
      defaultOrigin: 'http://127.0.0.1:8470',
      env: {},
    });

    const t3List = await runtime.t3McpReuse.listServers();
    expect(t3List).toEqual({ available: false, servers: [] });

    const scan = runtime.healthMonitor.scanAllConnectors();
    expect(scan.checkedCount).toBe(0);
    expect(scan.alerts).toEqual([]);

    for (const accessed of accessedPaths) {
      for (const forbidden of forbiddenSegments) {
        expect(accessed, `Unexpected disk sweep of forbidden path: ${accessed}`).not.toContain(
          forbidden
        );
      }
    }

    // Also verify vault directory wasn't even created lazily until a token is explicitly saved
    expect(origExists(vaultDir)).toBe(false);
    store.close();
  });

  it('encrypts tokens at rest with AES-256-GCM, 0o600 permissions, fresh IVs, tamper detection, and zero plaintext leakage', async () => {
    const dir = makeTempDir();
    const vaultDir = path.join(dir, 'connectors-vault');
    const tokenStore = new EncryptedTokenStore({ vaultDir });

    const secretAccessToken = 'oauth_access_SUPER_SECRET_TOKEN_987654321';
    const secretRefreshToken = 'oauth_refresh_TOP_SECRET_REFRESH_123456789';

    tokenStore.setToken({
      connectorId: 'github',
      accessToken: secretAccessToken,
      refreshToken: secretRefreshToken,
      tokenType: 'Bearer',
      scope: 'read:user notifications',
      scopes: ['read:user', 'notifications'],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      obtainedAt: new Date().toISOString(),
      accountLabel: 'octocat@example.test',
      authMode: 'oauth_pkce',
    });

    const vaultPath = tokenStore.vaultPath!;
    const keyPath = tokenStore.keyPath!;

    expect(fs.existsSync(vaultPath)).toBe(true);
    expect(fs.existsSync(keyPath)).toBe(true);

    // Verify strict POSIX file permissions (0o600 for vault & key, 0o700 for directory)
    if (process.platform !== 'win32') {
      expect(fs.statSync(vaultDir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(vaultPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    }

    // Verify ciphertext envelope on disk has zero plaintext secrets
    const rawVaultText = fs.readFileSync(vaultPath, 'utf8');
    expect(rawVaultText).not.toContain(secretAccessToken);
    expect(rawVaultText).not.toContain(secretRefreshToken);
    expect(rawVaultText).not.toContain('octocat@example.test');
    const envelope1 = JSON.parse(rawVaultText) as {
      v: number;
      alg: string;
      iv: string;
      tag: string;
      ciphertext: string;
    };
    expect(envelope1.v).toBe(1);
    expect(envelope1.alg).toBe('aes-256-gcm');
    expect(Buffer.from(envelope1.iv, 'base64').length).toBe(12);
    expect(Buffer.from(envelope1.tag, 'base64').length).toBe(16);

    // Verify serialization / inspect redaction
    expect(JSON.stringify(tokenStore)).not.toContain(secretAccessToken);
    expect(inspect(tokenStore)).not.toContain(secretAccessToken);
    expect(JSON.stringify(tokenStore.getTokenMetadata('github'))).not.toContain(secretAccessToken);
    expect(JSON.stringify(tokenStore.getTokenMetadata('github'))).not.toContain(secretRefreshToken);
    expect(
      redactTokenSecrets({ accessToken: secretAccessToken, nested: { refresh_token: secretRefreshToken } })
    ).toEqual({ accessToken: '[REDACTED]', nested: { refresh_token: '[REDACTED]' } });

    // Verify fresh random IV on subsequent write
    tokenStore.setToken({
      connectorId: 'linear',
      accessToken: 'lin_tok_SECOND_SECRET',
      refreshToken: null,
      tokenType: 'Bearer',
      scope: 'read',
      scopes: ['read'],
      expiresAt: null,
      obtainedAt: new Date().toISOString(),
      accountLabel: 'linear@example.test',
      authMode: 'oauth_pkce',
    });
    const envelope2 = JSON.parse(fs.readFileSync(vaultPath, 'utf8')) as { iv: string; ciphertext: string };
    expect(envelope2.iv).not.toBe(envelope1.iv);

    // Reloading from disk with fresh instance decrypts cleanly
    const reloaded = new EncryptedTokenStore({ vaultDir });
    expect(reloaded.getToken('github')?.accessToken).toBe(secretAccessToken);
    expect(reloaded.getToken('linear')?.accessToken).toBe('lin_tok_SECOND_SECRET');

    // Tampering with ciphertext fails GCM authentication
    const tampered = JSON.parse(fs.readFileSync(vaultPath, 'utf8')) as {
      v: number;
      alg: string;
      iv: string;
      tag: string;
      ciphertext: string;
    };
    const ctBuf = Buffer.from(tampered.ciphertext, 'base64');
    ctBuf[0] ^= 0xff;
    tampered.ciphertext = ctBuf.toString('base64');
    fs.writeFileSync(vaultPath, JSON.stringify(tampered));

    const tamperedReader = new EncryptedTokenStore({ vaultDir });
    expect(() => tamperedReader.getToken('github')).toThrow();
  });

  it('never leaks plaintext tokens through any HTTP API endpoint', async () => {
    const secretAccess = 'gho_PLAINTEXT_MUST_NEVER_LEAK_11111';
    const secretRefresh = 'ghr_REFRESH_MUST_NEVER_LEAK_22222';
    let capturedVerifier = '';

    const mockOAuthTransport: OAuthHttpTransport = {
      async postForm(_url, form) {
        capturedVerifier = form.code_verifier ?? '';
        return {
          status: 200,
          body: JSON.stringify({
            access_token: secretAccess,
            refresh_token: secretRefresh,
            token_type: 'Bearer',
            scope: 'read:user notifications',
            expires_in: 3600,
          }),
        };
      },
    };
    const mockProbeTransport: HealthProbeTransport = {
      async probe(req) {
        expect(req.headers.Authorization).toBe(`Bearer ${secretAccess}`);
        return { status: 200, ok: true };
      },
    };

    const { app } = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      connectors: {
        vaultDir: null,
        masterKey: crypto.randomBytes(32),
        env: { DUSK_OAUTH_GITHUB_CLIENT_ID: 'test-gh-client' },
        oauthTransport: mockOAuthTransport,
        probeTransport: mockProbeTransport,
      },
    });

    try {
      const startRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/github/oauth/start',
        payload: {},
      });
      expect(startRes.statusCode).toBe(200);
      const started = startRes.json() as {
        authorizationUrl: string;
        state: string;
        codeChallengeMethod: string;
      };
      expect(started.codeChallengeMethod).toBe('S256');
      const authUrl = new URL(started.authorizationUrl);
      const challengeFromUrl = authUrl.searchParams.get('code_challenge')!;
      expect(challengeFromUrl).toBeTruthy();

      const cbRes = await app.inject({
        method: 'GET',
        url: `/api/connectors/github/oauth/callback?code=auth_code_123&state=${encodeURIComponent(started.state)}&format=json`,
      });
      expect(cbRes.statusCode).toBe(200);
      expect(cbRes.body).not.toContain(secretAccess);
      expect(cbRes.body).not.toContain(secretRefresh);
      expect(deriveCodeChallenge(capturedVerifier)).toBe(challengeFromUrl);

      const overviewRes = await app.inject({ method: 'GET', url: '/api/connectors' });
      expect(overviewRes.statusCode).toBe(200);
      expect(overviewRes.body).not.toContain(secretAccess);
      expect(overviewRes.body).not.toContain(secretRefresh);
      const overview = overviewRes.json() as { privacy: { diskSweepEnabled: boolean } };
      expect(overview.privacy.diskSweepEnabled).toBe(false);

      const probeRes = await app.inject({ method: 'POST', url: '/api/connectors/github/probe', payload: {} });
      expect(probeRes.statusCode).toBe(200);
      expect(probeRes.body).not.toContain(secretAccess);
      expect(probeRes.body).not.toContain(secretRefresh);

      const healthRes = await app.inject({ method: 'GET', url: '/api/connectors/health' });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.body).not.toContain(secretAccess);
      expect(healthRes.body).not.toContain(secretRefresh);
    } finally {
      await app.close();
    }
  });
});

describe('Phase 4 — RFC 7636 OAuth PKCE Security', () => {
  it('enforces valid S256 PKCE, strict redirect URI validation, scope ceiling, replay rejection, and state TTL', async () => {
    let nowMs = 1_700_000_000_000;
    const store = new ConnectorStore(':memory:');
    const tokenStore = new EncryptedTokenStore({ vaultDir: null, masterKey: crypto.randomBytes(32) });
    const allowedOrigins = new Set(['http://127.0.0.1:8470', 'https://dusk.example.test']);
    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore: store,
      allowedOrigins,
      env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'lin-client-1' },
      stateTtlMs: 60_000,
      now: () => nowMs,
      transport: {
        async postForm(_url, form) {
          if (form.grant_type === 'refresh_token') {
            return {
              status: 200,
              body: JSON.stringify({ access_token: 'lin_refreshed', expires_in: 7200 }),
            };
          }
          return {
            status: 200,
            body: JSON.stringify({
              access_token: 'lin_initial',
              refresh_token: 'lin_ref_1',
              expires_in: 3600,
              scope: 'read',
            }),
          };
        },
      },
    });

    // RFC 7636 verifier & challenge format
    const verifier = generateCodeVerifier();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    expect(deriveCodeChallenge(verifier)).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Reject malicious / invalid redirect URIs
    const badRedirects = [
      'https://evil.attacker.example/api/connectors/linear/oauth/callback',
      'javascript:alert(1)',
      'http://dusk.example.test/api/connectors/linear/oauth/callback',
      'http://user:pass@127.0.0.1:8470/api/connectors/linear/oauth/callback',
      'http://127.0.0.1:8470/api/connectors/linear/oauth/callback#frag',
      'http://127.0.0.1:8470/api/connectors/linear/oauth/callback?extra=1',
      'http://127.0.0.1:8470/api/connectors/github/oauth/callback',
      'http://127.0.0.1:8470/api/connectors/../admin/callback',
    ];
    for (const bad of badRedirects) {
      expect(() => validateRedirectUri(bad, allowedOrigins, 'linear')).toThrow(OAuthPkceError);
    }

    // Reject scope escalation beyond minimal read-only/draft-only catalog scopes
    expect(() =>
      oauth.startAuthorization({
        connectorId: 'linear',
        redirectUri: 'http://127.0.0.1:8470/api/connectors/linear/oauth/callback',
        scopes: ['read', 'write', 'admin'],
      })
    ).toThrow(/not permitted/i);

    // Valid start + cross-connector rejection consumes state safely
    const started1 = oauth.startAuthorization({
      connectorId: 'linear',
      redirectUri: 'http://127.0.0.1:8470/api/connectors/linear/oauth/callback',
    });
    await expect(
      oauth.handleCallback({ connectorId: 'github', code: 'abc', state: started1.state })
    ).rejects.toMatchObject({ code: 'CONNECTOR_MISMATCH' });

    // Replaying consumed state fails
    await expect(
      oauth.handleCallback({ connectorId: 'linear', code: 'abc', state: started1.state })
    ).rejects.toMatchObject({ code: 'INVALID_OR_REPLAYED_STATE' });

    // Valid completion succeeds once, then replay is strictly rejected
    const started2 = oauth.startAuthorization({
      connectorId: 'linear',
      redirectUri: 'https://dusk.example.test/api/connectors/linear/oauth/callback',
    });
    const completed = await oauth.handleCallback({
      connectorId: 'linear',
      code: 'valid_code',
      state: started2.state,
    });
    expect(completed.status).toBe('connected');
    expect(completed.authMode).toBe('oauth_pkce');
    await expect(
      oauth.handleCallback({ connectorId: 'linear', code: 'valid_code', state: started2.state })
    ).rejects.toMatchObject({ code: 'INVALID_OR_REPLAYED_STATE' });

    // Refresh works and updates encrypted token
    const refreshed = await oauth.refreshToken('linear');
    expect(refreshed.hasToken).toBe(true);
    expect(tokenStore.getToken('linear')?.accessToken).toBe('lin_refreshed');

    // Expired state fails cleanly
    const started3 = oauth.startAuthorization({
      connectorId: 'linear',
      redirectUri: 'http://127.0.0.1:8470/api/connectors/linear/oauth/callback',
    });
    nowMs += 61_000;
    await expect(
      oauth.handleCallback({ connectorId: 'linear', code: 'late', state: started3.state })
    ).rejects.toMatchObject({ code: 'EXPIRED_STATE' });

    // Revoke wipes token from encrypted vault
    const revoked = await oauth.revoke('linear');
    expect(revoked.revoked).toBe(true);
    expect(tokenStore.hasToken('linear')).toBe(false);
    expect(store.getConnector('linear')?.status).toBe('disconnected');

    store.close();
  });
});

describe('Phase 4 — Mandatory confirm_before_send Policy Guard', () => {
  it('blocks every unattended, background, unconfirmed, read-only, tampered, or replayed external send with 403', async () => {
    const guard = new OutboundSendGuard();

    // Every Client & Team Comms connector must enforce confirm_before_send
    const commsConnectors = CONNECTOR_CATALOG.filter((c) => c.category === 'client_and_team_comms');
    expect(commsConnectors.map((c) => c.id).sort()).toEqual([
      'gmail',
      'missive',
      'outlook-zoho',
      'slack',
      'whatsapp-bridge',
    ]);
    for (const c of commsConnectors) {
      expect(c.sendPolicy).toBe('confirm_before_send');
    }

    // Reject read-only connectors unconditionally
    expect(() =>
      guard.assertHumanConfirmedSend({
        connectorId: 'github',
        recipient: 'alice@example.test',
        body: 'hello',
        humanConfirmed: true,
        confirmationToken: 'anything',
      })
    ).toThrow(ConfirmationRequiredError);

    // Reject missing confirmation
    expect(() =>
      guard.assertHumanConfirmedSend({
        connectorId: 'gmail',
        recipient: 'client@example.test',
        subject: 'Update',
        body: 'Draft text',
      })
    ).toThrow(expect.objectContaining({ statusCode: 403, code: 'CONFIRMATION_REQUIRED' }));

    // Issue legitimate human confirmation token
    const payload = {
      connectorId: 'gmail',
      recipient: 'client@example.test',
      subject: 'Project update',
      body: 'Sharing the latest milestone summary.',
    };
    const issued = guard.issueConfirmationToken(payload);

    // Reject automated / background / agent-initiated sends EVEN WITH a token
    expect(() =>
      guard.assertHumanConfirmedSend({
        ...payload,
        humanConfirmed: true,
        confirmationToken: issued.confirmationToken,
        automated: true,
      })
    ).toThrow(expect.objectContaining({ statusCode: 403, code: 'CONFIRMATION_REQUIRED' }));

    expect(() =>
      guard.assertHumanConfirmedSend({
        ...payload,
        humanConfirmed: true,
        confirmationToken: issued.confirmationToken,
        background: true,
      })
    ).toThrow(expect.objectContaining({ statusCode: 403, code: 'CONFIRMATION_REQUIRED' }));

    expect(() =>
      guard.assertHumanConfirmedSend({
        ...payload,
        humanConfirmed: true,
        confirmationToken: issued.confirmationToken,
        initiator: 'agent',
      })
    ).toThrow(expect.objectContaining({ statusCode: 403, code: 'CONFIRMATION_REQUIRED' }));

    // Reject tampered body (token is consumed and fails)
    expect(() =>
      guard.assertHumanConfirmedSend({
        ...payload,
        body: 'TAMPERED MESSAGE BODY',
        humanConfirmed: true,
        confirmationToken: issued.confirmationToken,
        initiator: 'human',
      })
    ).toThrow(expect.objectContaining({ statusCode: 403, code: 'CONFIRMATION_REQUIRED' }));

    // Fresh token works ONCE for exact human-confirmed payload, then replay is rejected
    const issued2 = guard.issueConfirmationToken(payload);
    const verified = guard.assertHumanConfirmedSend({
      ...payload,
      humanConfirmed: true,
      confirmationToken: issued2.confirmationToken,
      initiator: 'human',
    });
    expect(verified.ok).toBe(true);

    expect(() =>
      guard.assertHumanConfirmedSend({
        ...payload,
        humanConfirmed: true,
        confirmationToken: issued2.confirmationToken,
        initiator: 'human',
      })
    ).toThrow(expect.objectContaining({ statusCode: 403, code: 'CONFIRMATION_REQUIRED' }));

    // Also verify HTTP 403 CONFIRMATION_REQUIRED via Fastify route + full confirm-token round-trip
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true });
    try {
      const unattended = await app.inject({
        method: 'POST',
        url: '/api/connectors/missive/send',
        payload: {
          recipient: 'partner@example.test',
          body: 'Unattended send attempt',
          automated: true,
        },
      });
      expect(unattended.statusCode).toBe(403);
      expect(unattended.json()).toMatchObject({
        code: 'CONFIRMATION_REQUIRED',
        confirmationRequired: true,
      });

      const readOnlySend = await app.inject({
        method: 'POST',
        url: '/api/connectors/github/send/confirm-token',
        payload: { recipient: 'dev@example.test', body: 'Should not issue' },
      });
      expect(readOnlySend.statusCode).toBe(403);
      expect(readOnlySend.json()).toMatchObject({ code: 'SEND_NOT_PERMITTED' });

      const tokenRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/missive/send/confirm-token',
        payload: {
          recipient: 'partner@example.test',
          subject: 'Follow-up',
          body: 'Explicitly confirmed human reply.',
        },
      });
      expect(tokenRes.statusCode).toBe(200);
      const { confirmationToken } = tokenRes.json() as { confirmationToken: string };

      const confirmedRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/missive/send',
        payload: {
          recipient: 'partner@example.test',
          subject: 'Follow-up',
          body: 'Explicitly confirmed human reply.',
          humanConfirmed: true,
          confirmationToken,
          initiator: 'human',
        },
      });
      expect(confirmedRes.statusCode).toBe(200);
      expect(confirmedRes.json()).toMatchObject({
        ok: true,
        policy: 'confirm_before_send',
        queuedForConfirmedDispatch: true,
      });

      // Replay of same confirmation token must be blocked with 403
      const replayRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/missive/send',
        payload: {
          recipient: 'partner@example.test',
          subject: 'Follow-up',
          body: 'Explicitly confirmed human reply.',
          humanConfirmed: true,
          confirmationToken,
          initiator: 'human',
        },
      });
      expect(replayRes.statusCode).toBe(403);
      expect(replayRes.json()).toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    } finally {
      await app.close();
    }
  });
});

describe('Phase 4 — Tier C Remote OAuth MCP & Explicit MCP File Import', () => {
  it('blocks SSRF, private IPs, metadata endpoints, non-HTTPS URLs, and URL credentials while allowing HTTPS and explicit localhost dev', () => {
    const blockedUrls = [
      'http://mcp.example.com/v1',
      'https://169.254.169.254/latest/meta-data/',
      'http://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/mcp',
      'https://172.16.12.1/mcp',
      'https://192.168.1.42/mcp',
      'https://127.0.0.1:4000/mcp',
      'https://localhost:4000/mcp',
      'https://[::1]:4000/mcp',
      'https://[::ffff:169.254.169.254]/mcp',
      'https://[::ffff:10.0.0.1]/mcp',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://service.internal/mcp',
      'https://printer.local/mcp',
      'https://redis/mcp',
      'https://user:secret@mcp.example.com/v1',
      'https://mcp.example.com/v1?api_key=leak',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ];
    for (const bad of blockedUrls) {
      expect(() => validateRemoteMcpUrl(bad), `Should block ${bad}`).toThrow(McpImportError);
    }

    // Valid public HTTPS works
    expect(validateRemoteMcpUrl('https://mcp.linear.app/sse')).toBe('https://mcp.linear.app/sse');

    // Explicit localhost dev override permits ONLY loopback, NEVER cloud metadata or LAN IPs
    expect(validateRemoteMcpUrl('http://127.0.0.1:4123/mcp', { allowLocalhostDev: true })).toBe(
      'http://127.0.0.1:4123/mcp'
    );
    expect(validateRemoteMcpUrl('http://localhost:4123/mcp', { allowLocalhostDev: true })).toBe(
      'http://localhost:4123/mcp'
    );
    expect(() =>
      validateRemoteMcpUrl('http://169.254.169.254/latest', { allowLocalhostDev: true })
    ).toThrow(McpImportError);
    expect(() =>
      validateRemoteMcpUrl('http://192.168.1.10/mcp', { allowLocalhostDev: true })
    ).toThrow(McpImportError);
  });

  it('strips ALL env vars, headers, Authorization, API keys, CLI secret args, and URL credentials during MCP import preview & confirm', async () => {
    const sampleConfig = JSON.stringify({
      mcpServers: {
        linear: {
          url: 'https://alice:TOP_SECRET_URL_PASS@mcp.linear.app/sse?api_key=SECRET_QUERY_KEY&token=SECRET_TOK&region=us',
          headers: {
            Authorization: 'Bearer SECRET_HEADER_BEARER_XYZ',
            'X-API-Key': 'SECRET_X_API_KEY',
          },
          apiKey: 'SECRET_TOP_LEVEL_KEY',
        },
        githubLocal: {
          command: '/Users/operator/.local/bin/npx',
          args: ['-y', '@modelcontextprotocol/server-github', '--token=ghp_SECRET_CLI_TOKEN_12345'],
          env: {
            GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_SECRET_ENV_TOKEN_99999',
            ORG_SECRET: 'env_secret_value',
          },
        },
      },
    });

    const preview = previewMcpImport(sampleConfig);
    expect(preview.servers).toHaveLength(2);
    expect(preview.redactedSecretsCount).toBeGreaterThanOrEqual(8);

    const previewSerialized = JSON.stringify(preview);
    for (const secret of [
      'TOP_SECRET_URL_PASS',
      'SECRET_QUERY_KEY',
      'SECRET_TOK',
      'SECRET_HEADER_BEARER_XYZ',
      'SECRET_X_API_KEY',
      'SECRET_TOP_LEVEL_KEY',
      'ghp_SECRET_CLI_TOKEN_12345',
      'ghp_SECRET_ENV_TOKEN_99999',
      'env_secret_value',
      '/Users/operator',
    ]) {
      expect(previewSerialized).not.toContain(secret);
    }

    const linearPreview = preview.servers.find((s) => s.name === 'linear')!;
    expect(linearPreview.transport).toBe('sse');
    expect(linearPreview.endpoint).toBe('https://mcp.linear.app/sse?region=us');
    expect(linearPreview.requiresAuth).toBe(true);

    const ghPreview = preview.servers.find((s) => s.name === 'githubLocal')!;
    expect(ghPreview.transport).toBe('stdio');
    expect(ghPreview.endpoint).toBe('npx');

    // End-to-end HTTP preview + confirm (requiring explicit consentConfirmed: true)
    const { app, store } = await createApp({ dbPath: ':memory:', disableTimer: true });
    try {
      const previewRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/mcp/import-preview',
        payload: { content: sampleConfig },
      });
      expect(previewRes.statusCode).toBe(200);
      expect(previewRes.body).not.toContain('SECRET_HEADER_BEARER_XYZ');

      // Confirm without consent must fail
      const noConsentRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/mcp/import-confirm',
        payload: {
          consentConfirmed: false,
          servers: [{ name: 'linear', transport: 'sse', endpoint: linearPreview.endpoint }],
        },
      });
      expect(noConsentRes.statusCode).toBe(400);
      expect(noConsentRes.json()).toMatchObject({ code: 'CONSENT_REQUIRED' });

      // Confirm with explicit consent persists ONLY sanitized entries (even if caller tries to sneak URL creds)
      const confirmRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/mcp/import-confirm',
        payload: {
          consentConfirmed: true,
          servers: [
            {
              name: 'linear',
              transport: 'sse',
              endpoint: 'https://smuggled:pass@mcp.linear.app/sse?token=sneaky',
              redactedSecretsCount: linearPreview.redactedSecretsCount,
            },
            {
              name: 'githubLocal',
              transport: 'stdio',
              endpoint: '/home/someone/bin/npx',
              redactedSecretsCount: ghPreview.redactedSecretsCount,
            },
          ],
        },
      });
      expect(confirmRes.statusCode).toBe(201);
      expect(confirmRes.body).not.toContain('smuggled');
      expect(confirmRes.body).not.toContain('sneaky');
      expect(confirmRes.body).not.toContain('/home/someone');

      // Verify raw SQLite rows contain zero secrets
      const rows = store.db.prepare('SELECT * FROM remote_mcp_servers').all();
      const rawDbDump = JSON.stringify(rows);
      expect(rawDbDump).not.toContain('smuggled');
      expect(rawDbDump).not.toContain('sneaky');
      expect(rawDbDump).not.toContain('SECRET_');
      expect(rows).toHaveLength(2);

      // Register + delete remote OAuth MCP server
      const addRemoteRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/mcp/remote',
        payload: {
          name: 'Remote Plane MCP',
          endpoint: 'https://mcp.plane.so/v1',
          transport: 'http',
          workspaceMode: 'selected',
          workspaceIds: ['workspace-a'],
        },
      });
      expect(addRemoteRes.statusCode).toBe(201);
      const createdId = (addRemoteRes.json() as { server: { id: string } }).server.id;

      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/connectors/mcp/remote/${createdId}`,
      });
      expect(delRes.statusCode).toBe(200);
      expect(delRes.json()).toMatchObject({ ok: true, deleted: true });
    } finally {
      await app.close();
    }
  });
});

describe('Phase 4 — Deduplicated Expired-Token Recovery Alerts & Auto-Clear', () => {
  it('creates a SINGLE deduplicated Needs you alert card on expiry/401 and auto-clears on re-authentication', async () => {
    let nowMs = 1_750_000_000_000;
    const upsertedFingerprints: string[] = [];
    const resolvedFingerprints: string[] = [];

    const store = new ConnectorStore(':memory:');
    const tokenStore = new EncryptedTokenStore({ vaultDir: null, masterKey: crypto.randomBytes(32) });

    let probeStatus = 401;
    const healthMonitor = new ConnectorHealthMonitor({
      connectorStore: store,
      tokenStore,
      now: () => nowMs,
      probeTransport: {
        async probe() {
          return { status: probeStatus, ok: probeStatus === 200 };
        },
      },
      onRecoveryAlertUpsert: (card) => upsertedFingerprints.push(card.fingerprint),
      onRecoveryAlertResolved: (fp) => resolvedFingerprints.push(fp),
    });

    const oauth = new OAuthPkceManager({
      tokenStore,
      connectorStore: store,
      allowedOrigins: new Set(['http://127.0.0.1:8470']),
      env: { DUSK_OAUTH_GMAIL_CLIENT_ID: 'gmail-client' },
      now: () => nowMs,
      transport: {
        async postForm() {
          return {
            status: 200,
            body: JSON.stringify({
              access_token: `gmail_tok_${nowMs}`,
              refresh_token: 'gmail_ref',
              expires_in: 120,
              scope: 'https://www.googleapis.com/auth/gmail.readonly',
            }),
          };
        },
      },
      onReauthenticated: (id) => healthMonitor.clearRecoveryAlert(id, true),
    });

    // Connect Gmail
    const s1 = oauth.startAuthorization({
      connectorId: 'gmail',
      redirectUri: 'http://127.0.0.1:8470/api/connectors/gmail/oauth/callback',
    });
    await oauth.handleCallback({ connectorId: 'gmail', code: 'c1', state: s1.state });

    // Trigger 401 revoked probe multiple times + token expiration scans multiple times
    await healthMonitor.probeConnector('gmail');
    await healthMonitor.probeConnector('gmail');
    nowMs += 300_000; // past expires_in
    healthMonitor.scanAllConnectors();
    healthMonitor.scanAllConnectors();
    healthMonitor.scanAllConnectors();

    // Exactly ONE deduplicated alert card must exist (never spammed!)
    const alerts = healthMonitor.listRecoveryAlertCards();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      fingerprint: recoveryAlertFingerprint('gmail'),
      connectorId: 'gmail',
      kind: 'connector_alert',
      priority: 'high',
      status: 'open',
      title: 'Reconnect Gmail',
    });

    // Also verify DB table only has ONE unresolved alert row for Gmail
    const openRows = store.listOpenAlerts();
    expect(openRows).toHaveLength(1);
    expect(upsertedFingerprints.every((fp) => fp === 'connector_auth_recovery:gmail')).toBe(true);

    // Re-authenticate Gmail -> alert card MUST auto-clear cleanly
    probeStatus = 200;
    const s2 = oauth.startAuthorization({
      connectorId: 'gmail',
      redirectUri: 'http://127.0.0.1:8470/api/connectors/gmail/oauth/callback',
    });
    await oauth.handleCallback({ connectorId: 'gmail', code: 'c2', state: s2.state });

    expect(healthMonitor.listRecoveryAlertCards()).toEqual([]);
    expect(store.listOpenAlerts()).toEqual([]);
    expect(resolvedFingerprints).toContain('connector_auth_recovery:gmail');
    expect(store.getConnector('gmail')?.status).toBe('connected');

    const probeAfter = await healthMonitor.probeConnector('gmail');
    expect(probeAfter.ok).toBe(true);
    expect(probeAfter.needsReconnect).toBe(false);

    store.close();
  });
});

describe('Phase 4 — Tier A Paired-T3 MCP Reuse, Workspace Routing & Contextual Nudge Dismissal', () => {
  it('lists paired T3 MCPs via injectable provider, toggles reuse, persists routing, and dismisses nudges', async () => {
    const mockT3Provider: T3McpProvider = {
      async listRegisteredServers() {
        return {
          available: true,
          servers: [
            {
              name: 'linear',
              transport: 'sse',
              endpointSummary: 'https://mcp.linear.app/sse',
              capabilities: ['issues', 'cycles', 'projects'],
              status: 'available',
              source: 't3_api',
            },
            {
              name: 'github-mcp',
              transport: 'http',
              endpointSummary: 'https://api.githubcopilot.com/mcp',
              capabilities: ['prs', 'issues', 'repos'],
              status: 'available',
              source: 't3_api',
            },
          ],
        };
      },
    };

    const { app } = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      connectors: {
        vaultDir: null,
        masterKey: crypto.randomBytes(32),
        t3McpProvider: mockT3Provider,
      },
    });

    try {
      // Overview lists Tier A servers
      const initial = (await app.inject({ method: 'GET', url: '/api/connectors' })).json() as {
        t3Bridge: { available: boolean; servers: Array<{ name: string; enabled: boolean }> };
        connectors: Array<{ id: string }>;
      };
      expect(initial.t3Bridge.available).toBe(true);
      expect(initial.t3Bridge.servers).toHaveLength(2);
      expect(initial.t3Bridge.servers[0].enabled).toBe(false);
      expect(initial.connectors).toHaveLength(10);

      // 1-tap toggle enable + routing for Tier A linear
      const toggleRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/t3-mcp/linear/toggle',
        payload: { enabled: true, routing: { mode: 'selected', workspaceIds: ['workspace-b'] } },
      });
      expect(toggleRes.statusCode).toBe(200);
      expect(toggleRes.json()).toMatchObject({
        ok: true,
        server: {
          name: 'linear',
          enabled: true,
          routing: { mode: 'selected', workspaceIds: ['workspace-b'] },
        },
      });

      // Workspace routing PATCH works for Tier B connectors too
      const routeRes = await app.inject({
        method: 'PATCH',
        url: '/api/connectors/plane/routing',
        payload: { mode: 'selected', workspaceIds: ['workspace-a'] },
      });
      expect(routeRes.statusCode).toBe(200);
      expect(routeRes.json()).toMatchObject({
        ok: true,
        routing: { mode: 'selected', workspaceIds: ['workspace-a'] },
      });

      // Dismiss contextual nudge persists cleanly
      const dismissRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/nudges/dismiss',
        payload: { connectorId: 'jira', reason: 'not_used' },
      });
      expect(dismissRes.statusCode).toBe(200);
      expect(dismissRes.json()).toMatchObject({
        ok: true,
        connectorId: 'jira',
        dismissedNudges: ['jira'],
      });

      // Local demo OAuth completion when client ID isn't configured warns clearly and encrypts token
      const demoStart = await app.inject({
        method: 'POST',
        url: '/api/connectors/slack/oauth/start',
        payload: {},
      });
      expect(demoStart.statusCode).toBe(200);
      const demoPayload = demoStart.json() as {
        demoMode: boolean;
        warning: string;
        authorizationUrl: string;
      };
      expect(demoPayload.demoMode).toBe(true);
      expect(demoPayload.warning).toContain('DUSK_OAUTH_SLACK_CLIENT_ID');

      const demoCbUrl = new URL(demoPayload.authorizationUrl);
      const demoCb = await app.inject({
        method: 'GET',
        url: `${demoCbUrl.pathname}${demoCbUrl.search}&format=json`,
      });
      expect(demoCb.statusCode).toBe(200);
      expect(demoCb.json()).toMatchObject({
        ok: true,
        connectorId: 'slack',
        status: 'connected',
        authMode: 'local_demo',
      });
    } finally {
      await app.close();
    }
  });

  it('sanitizes paired T3 HTTP API responses and falls back cleanly when T3 API is unreachable', async () => {
    const store = new ConnectorStore(':memory:');
    const provider = createPairedT3McpProvider({
      t3ApiBaseUrl: 'http://127.0.0.1:3773',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            servers: [
              {
                name: 'plane',
                type: 'http',
                url: 'https://user:secret@mcp.plane.so/v1?api_key=leak',
                env: { PLANE_API_KEY: 'must_be_ignored' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch,
    });
    const service = new T3McpReuseService(store, provider);
    const listed = await service.listServers();
    expect(listed.available).toBe(true);
    expect(listed.servers).toHaveLength(1);
    expect(listed.servers[0].endpointSummary).toBe('https://mcp.plane.so/v1');
    expect(JSON.stringify(listed)).not.toContain('secret');
    expect(JSON.stringify(listed)).not.toContain('leak');
    expect(JSON.stringify(listed)).not.toContain('must_be_ignored');

    // Unreachable T3 API fails gracefully with empty list
    const unreachableProvider = createPairedT3McpProvider({
      t3ApiBaseUrl: 'http://127.0.0.1:3773',
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch,
    });
    const offline = await unreachableProvider.listRegisteredServers();
    expect(offline.available).toBe(false);
    expect(offline.servers).toEqual([]);

    // Also test registerRemoteMcpServer directly
    const registered = registerRemoteMcpServer(store, {
      name: 'Direct Remote',
      endpoint: 'https://mcp.example.org/v1',
      transport: 'http',
    });
    expect(registered.status).toBe('needs_auth');
    store.close();
  });

  it('handles browser OAuth navigate callback HTML safely while still blocking cross-site CORS fetches', async () => {
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true });
    try {
      const startRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/jira/oauth/start',
        payload: {},
      });
      const started = startRes.json() as { authorizationUrl: string };
      const cbUrl = new URL(started.authorizationUrl);

      // Cross-site CORS fetch to callback is rejected by CSRF guard
      const corsCrossSite = await app.inject({
        method: 'GET',
        url: `${cbUrl.pathname}${cbUrl.search}`,
        headers: {
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'cors',
        },
      });
      expect(corsCrossSite.statusCode).toBe(403);

      // Browser top-level redirect (sec-fetch-mode: navigate) succeeds with safe HTML
      const browserNav = await app.inject({
        method: 'GET',
        url: `${cbUrl.pathname}${cbUrl.search}`,
        headers: {
          accept: 'text/html',
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
        },
      });
      expect(browserNav.statusCode).toBe(200);
      expect(browserNav.headers['content-type']).toContain('text/html');
      expect(browserNav.body).toContain('Jira connected');
      expect(browserNav.body).not.toContain('dusk_demo_tok_');

      // Revoking clears session and returns disconnected
      const revokeRes = await app.inject({
        method: 'POST',
        url: '/api/connectors/jira/revoke',
        payload: {},
      });
      expect(revokeRes.statusCode).toBe(200);
      expect(revokeRes.json()).toMatchObject({ ok: true, connectorId: 'jira', revoked: true });
    } finally {
      await app.close();
    }
  });
});
