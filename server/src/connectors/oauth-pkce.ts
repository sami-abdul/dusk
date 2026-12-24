import crypto from 'node:crypto';
import { BRAND } from '@dusk/shared/brand';
import { getConnectorCatalogEntry } from './catalog.js';
import { isSignInServiceId } from './sign-in/services.js';
import type { ConnectorStore } from './store.js';
import type { EncryptedTokenStore } from './token-store.js';
import type { OAuthStartResult, StoredOAuthToken, TokenMetadataSummary } from './types.js';

const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 256;
const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

export class OAuthPkceError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    /** Safe, structured facts for the caller, such as the scopes a provider added. Never a secret. */
    readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'OAuthPkceError';
  }
}

/**
 * What a provider may say went wrong, from RFC 6749 and OpenID Connect. Anything else is reported as
 * `other`, and the provider's own description is never repeated, since the provider writes it.
 */
const PROVIDER_AUTH_ERRORS: Record<string, string> = {
  access_denied: 'Access was declined at the provider, so nothing was connected.',
  invalid_request: 'The provider did not accept the sign-in request. Start again from Settings.',
  unauthorized_client: "This host's OAuth app is not allowed to ask for this access.",
  unsupported_response_type: 'The provider does not support this kind of sign-in.',
  invalid_scope: 'The provider did not accept the requested access.',
  server_error: 'The provider had an error. Try again later.',
  temporarily_unavailable: 'The provider is busy. Try again in a few minutes.',
  login_required: 'Sign in at the provider, then connect again.',
  consent_required: 'Approve the access at the provider, then connect again.',
  interaction_required: 'The provider needs you to finish signing in there, then connect again.',
};

const TOKEN_ERRORS = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'server_error',
  'temporarily_unavailable',
]);

function tokenErrorCode(payload: Record<string, unknown>, status: number): string {
  const raw = typeof payload.error === 'string' ? payload.error : '';
  if (TOKEN_ERRORS.has(raw)) return raw;
  return raw ? 'other' : `HTTP ${status}`;
}

/**
 * Scopes that only name the signed-in person. Providers add them to a grant on their own, and they
 * give no access to the account's data.
 */
const IDENTITY_SCOPES = new Set([
  'openid',
  'profile',
  'email',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
]);

const GRAPH_PREFIX = 'https://graph.microsoft.com/';

function normalizeScope(scope: string): string {
  const trimmed = scope.trim();
  return trimmed.toLowerCase().startsWith(GRAPH_PREFIX) ? trimmed.slice(GRAPH_PREFIX.length) : trimmed;
}

/**
 * The scopes in a token answer, from a string split on spaces or commas or from an array of strings,
 * or null when the answer names none. Any other shape throws: a grant that cannot be read cannot be
 * checked against what the operator agreed to, so it is never taken on trust.
 */
export function parseGrantedScopes(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return null;
  let parts: string[];
  if (typeof raw === 'string') parts = raw.split(/[\s,]+/);
  else if (Array.isArray(raw) && raw.every((item) => typeof item === 'string')) {
    parts = raw.flatMap((item: string) => item.split(/[\s,]+/));
  } else {
    throw new OAuthPkceError(502, 'MALFORMED_SCOPE', 'The provider described the granted access in a form that cannot be checked.', {
      providerError: 'malformed_scope',
    });
  }
  const scopes = parts.map(normalizeScope).filter(Boolean);
  return scopes.length > 0 ? Array.from(new Set(scopes)) : null;
}

/** The granted scopes that the operator did not agree to. Identity-only scopes are allowed. */
export function scopesBeyondConsent(granted: readonly string[], consented: readonly string[]): string[] {
  const allowed = new Set(consented.map((scope) => normalizeScope(scope).toLowerCase()));
  return granted.filter((scope) => {
    const key = normalizeScope(scope).toLowerCase();
    return !allowed.has(key) && !IDENTITY_SCOPES.has(key);
  });
}

export interface OAuthHttpResponse {
  status: number;
  body: string;
  headers?: Record<string, string | undefined>;
}

export interface OAuthHttpTransport {
  postForm(
    url: string,
    form: Record<string, string>,
    headers?: Record<string, string>
  ): Promise<OAuthHttpResponse>;
}

export function createDefaultOAuthHttpTransport(): OAuthHttpTransport {
  return {
    async postForm(url, form, headers = {}) {
      const body = new URLSearchParams(form).toString();
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          ...headers,
        },
        body,
        // Token requests carry the code verifier, client secret and tokens: never follow a redirect.
        redirect: 'error',
        signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
      });
      const text = await response.text();
      const outHeaders: Record<string, string | undefined> = {};
      response.headers.forEach((v, k) => {
        outHeaders[k.toLowerCase()] = v;
      });
      return {
        status: response.status,
        body: text,
        headers: outHeaders,
      };
    },
  };
}

/**
 * RFC 7636 PKCE code verifier: 48 random bytes -> 64 base64url chars (within 43..128 unreserved chars).
 */
export function generateCodeVerifier(): string {
  return crypto.randomBytes(48).toString('base64url');
}

/**
 * RFC 7636 S256 code challenge: BASE64URL-ENCODE(SHA256(ASCII(code_verifier))).
 */
export function deriveCodeChallenge(codeVerifier: string): string {
  return crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function generateOAuthState(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** No service hands out a session for longer than this. A number beyond it is a mistake, and so far off that no date can hold it. */
const MOST_AHEAD_MS = 10 * 365 * 24 * 60 * 60_000;

/** The moment `seconds` after `fromMs`, as a service writes the end of a session. Null when it says nothing that makes sense. */
export function endOf(seconds: unknown, nowMs: number, fromMs = nowMs): string | null {
  const ms = fromMs + Number(seconds) * 1_000;
  return Number(seconds) > 0 && ms <= nowMs + MOST_AHEAD_MS ? new Date(ms).toISOString() : null;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

/**
 * Strict redirect URI validation blocking open redirects, non-HTTP(S) schemes,
 * embedded credentials, URL fragments, path traversal, and mismatched callback paths.
 */
export function validateRedirectUri(
  rawRedirectUri: string,
  allowedOrigins: ReadonlySet<string>,
  expectedConnectorId?: string
): string {
  const trimmed = rawRedirectUri.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new OAuthPkceError(400, 'INVALID_REDIRECT_URI', 'Redirect URI is malformed');
  }
  if (/(^|\/)\.\.(\/|$)|%2e%2e/i.test(trimmed)) {
    throw new OAuthPkceError(400, 'INVALID_REDIRECT_URI', 'Redirect URI contains path traversal');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OAuthPkceError(400, 'INVALID_REDIRECT_URI', 'Redirect URI is not a valid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OAuthPkceError(400, 'INVALID_REDIRECT_URI', 'Redirect URI must use http or https');
  }
  if (parsed.username || parsed.password) {
    throw new OAuthPkceError(
      400,
      'INVALID_REDIRECT_URI',
      'Redirect URI must not embed credentials'
    );
  }
  if (parsed.hash) {
    throw new OAuthPkceError(400, 'INVALID_REDIRECT_URI', 'Redirect URI must not include a fragment');
  }
  if (parsed.search) {
    throw new OAuthPkceError(
      400,
      'INVALID_REDIRECT_URI',
      'Redirect URI must not include query parameters'
    );
  }

  const loopback = isLoopbackHost(parsed.hostname);
  if (parsed.protocol === 'http:' && !loopback) {
    throw new OAuthPkceError(
      400,
      'INVALID_REDIRECT_URI',
      'Non-loopback redirect URIs must use HTTPS'
    );
  }

  const originAllowed = allowedOrigins.has(parsed.origin);
  if (!originAllowed) {
    throw new OAuthPkceError(
      400,
      'INVALID_REDIRECT_URI',
      'Redirect URI origin is not in the allowed origins list'
    );
  }

  if (expectedConnectorId) {
    const expectedPath = `/api/connectors/${expectedConnectorId}/oauth/callback`;
    if (parsed.pathname !== expectedPath) {
      throw new OAuthPkceError(
        400,
        'INVALID_REDIRECT_URI',
        `Redirect URI path must match ${expectedPath}`
      );
    }
  }

  return parsed.toString();
}

interface PendingPkceTransaction {
  state: string;
  connectorId: string;
  codeVerifier: string;
  codeChallenge: string;
  redirectUri: string;
  scopes: string[];
  createdAtMs: number;
  expiresAtMs: number;
  demoMode: boolean;
  /** The connector's disconnect generation when sign-in started. */
  generation: number;
  /** Set in an HttpOnly cookie by the start route and checked when the provider sends the browser back. */
  correlation: string;
}

export type StartOAuthResult = OAuthStartResult;

export interface CompleteOAuthResult {
  connectorId: string;
  status: 'connected';
  authMode: 'oauth_pkce' | 'local_demo';
  tokenMetadata: TokenMetadataSummary;
}

export interface OAuthPkceManagerOptions {
  tokenStore: EncryptedTokenStore;
  connectorStore: ConnectorStore;
  allowedOrigins: ReadonlySet<string>;
  transport?: OAuthHttpTransport;
  env?: NodeJS.ProcessEnv;
  stateTtlMs?: number;
  now?: () => number;
  allowDemoFallback?: boolean;
  onReauthenticated?: (connectorId: string) => void;
  /**
   * Called once the local token of a disconnected account is gone, before the provider is asked to
   * revoke it, so whatever belonged to that account is cleared before a new one can link.
   */
  onDisconnected?: (connectorId: string) => void;
  /** Ends a browser sign-in at its service. `note` tells the person what is left there, if anything. */
  endSignIn?: (token: StoredOAuthToken) => Promise<{ ended: boolean; note: string | null }>;
}

function parseTokenPayload(rawBody: string): Record<string, unknown> {
  const trimmed = rawBody.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // GitHub and older OAuth servers may return form-urlencoded bodies.
    const params = new URLSearchParams(trimmed);
    const out: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  }
  return {};
}

export class OAuthPkceManager {
  private readonly pending = new Map<string, PendingPkceTransaction>();
  private readonly tokenStore: EncryptedTokenStore;
  private readonly connectorStore: ConnectorStore;
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly transport: OAuthHttpTransport;
  private readonly env: NodeJS.ProcessEnv;
  private readonly stateTtlMs: number;
  private readonly now: () => number;
  private readonly allowDemoFallback: boolean;
  private readonly onReauthenticated?: (connectorId: string) => void;
  private readonly onDisconnected?: (connectorId: string) => void;
  private readonly endSignIn?: OAuthPkceManagerOptions['endSignIn'];

  constructor(opts: OAuthPkceManagerOptions) {
    this.tokenStore = opts.tokenStore;
    this.connectorStore = opts.connectorStore;
    this.allowedOrigins = opts.allowedOrigins;
    this.transport = opts.transport ?? createDefaultOAuthHttpTransport();
    this.env = opts.env ?? process.env;
    this.stateTtlMs = opts.stateTtlMs ?? DEFAULT_STATE_TTL_MS;
    this.now = opts.now ?? (() => Date.now());
    this.allowDemoFallback = opts.allowDemoFallback ?? true;
    this.onReauthenticated = opts.onReauthenticated;
    this.onDisconnected = opts.onDisconnected;
    this.endSignIn = opts.endSignIn;
  }

  private pruneExpired(): void {
    const current = this.now();
    for (const [key, tx] of this.pending.entries()) {
      if (tx.expiresAtMs <= current) {
        this.pending.delete(key);
      }
    }
  }

  isOAuthConfigured(connectorId: string): boolean {
    const entry = getConnectorCatalogEntry(connectorId);
    if (!entry) return false;
    const clientId = this.env[entry.oauth.clientIdEnvVar]?.trim();
    return Boolean(clientId);
  }

  startAuthorization(input: {
    connectorId: string;
    redirectUri: string;
    scopes?: string[];
  }): StartOAuthResult {
    return this.startAuthorizationWithCorrelation(input).result;
  }

  /**
   * Starts sign-in and also returns the correlation value for the browser's HttpOnly cookie. The
   * value never goes into the JSON answer.
   */
  startAuthorizationWithCorrelation(input: {
    connectorId: string;
    redirectUri: string;
    scopes?: string[];
  }): { result: StartOAuthResult; correlation: string } {
    const entry = getConnectorCatalogEntry(input.connectorId);
    if (!entry) {
      throw new OAuthPkceError(404, 'UNKNOWN_CONNECTOR', `Unknown connector: ${input.connectorId}`);
    }

    const validatedRedirectUri = validateRedirectUri(
      input.redirectUri,
      this.allowedOrigins,
      entry.id
    );

    // Enforce minimal scopes: requested scopes may never escalate beyond catalog scopes.
    const allowedScopes = new Set(entry.scopes);
    const requestedScopes =
      input.scopes && input.scopes.length > 0 ? input.scopes : entry.oauth.defaultScopes;
    for (const scope of requestedScopes) {
      if (!allowedScopes.has(scope)) {
        throw new OAuthPkceError(
          400,
          'DISALLOWED_SCOPE',
          `Scope "${scope}" is not permitted for ${entry.name}. ${BRAND.name} only allows minimal read-only or draft-only scopes.`
        );
      }
    }

    // The stand-in would take the place of the person's real account.
    if (isSignInServiceId(entry.id) && !this.isOAuthConfigured(entry.id)) {
      throw new OAuthPkceError(409, 'USE_SIGN_IN', `${entry.name} connects from its own row in Settings, Connectors.`);
    }

    this.pruneExpired();
    if (this.pending.size >= MAX_PENDING_STATES) {
      const oldestKey = this.pending.keys().next().value;
      if (oldestKey) this.pending.delete(oldestKey);
    }

    const codeVerifier = generateCodeVerifier();
    const codeChallenge = deriveCodeChallenge(codeVerifier);
    const state = generateOAuthState();
    const nowMs = this.now();
    const expiresAtMs = nowMs + this.stateTtlMs;

    const clientId = this.env[entry.oauth.clientIdEnvVar]?.trim() ?? '';
    const oauthConfigured = Boolean(clientId);
    if (!oauthConfigured && !this.allowDemoFallback) {
      throw new OAuthPkceError(
        503,
        'OAUTH_NOT_CONFIGURED',
        `OAuth client ID (${entry.oauth.clientIdEnvVar}) is not configured on this host.`
      );
    }

    const demoMode = !oauthConfigured;
    const correlation = crypto.randomBytes(32).toString('base64url');

    this.pending.set(state, {
      state,
      connectorId: entry.id,
      codeVerifier,
      codeChallenge,
      redirectUri: validatedRedirectUri,
      scopes: [...requestedScopes],
      createdAtMs: nowMs,
      expiresAtMs,
      demoMode,
      generation: this.connectorStore.getGeneration(entry.id),
      correlation,
    });

    let authorizationUrl: string;
    let warning: string | null = null;
    if (demoMode) {
      const localUrl = new URL(validatedRedirectUri);
      localUrl.searchParams.set('code', `dusk_demo_${crypto.randomBytes(8).toString('hex')}`);
      localUrl.searchParams.set('state', state);
      localUrl.searchParams.set('mode', 'demo');
      authorizationUrl = localUrl.toString();
      warning = `${entry.oauth.clientIdEnvVar} is not configured on this host. Using safe local demo OAuth completion (no external credentials sent). Set ${entry.oauth.clientIdEnvVar} for live ${entry.name} OAuth.`;
    } else {
      const authUrl = new URL(entry.oauth.authorizationUrl);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', validatedRedirectUri);
      authUrl.searchParams.set('scope', requestedScopes.join(' '));
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      for (const [k, v] of Object.entries(entry.oauth.extraAuthParams ?? {})) {
        authUrl.searchParams.set(k, v);
      }
      authorizationUrl = authUrl.toString();
    }

    return {
      result: {
        connectorId: entry.id,
        authorizationUrl,
        state,
        codeChallengeMethod: 'S256',
        redirectUri: validatedRedirectUri,
        scopes: [...requestedScopes],
        expiresAt: new Date(expiresAtMs).toISOString(),
        oauthConfigured,
        demoMode,
        warning,
      },
      correlation,
    };
  }

  /**
   * True when `state` is a live, unused sign-in for this connector and `correlation` is the value
   * its start set in the browser's cookie. It does not use up the state.
   */
  matchesCorrelation(connectorId: string, state: string | undefined, correlation: string | undefined): boolean {
    if (!state || !correlation) return false;
    const tx = this.pending.get(state);
    if (!tx || tx.connectorId !== connectorId || tx.expiresAtMs <= this.now()) return false;
    const expected = Buffer.from(tx.correlation);
    const given = Buffer.from(correlation);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  }

  /** Revokes a token at the provider when it can, without waiting on or reporting the outcome. */
  private async discardIssuedToken(connectorId: string, accessToken: string): Promise<void> {
    const entry = getConnectorCatalogEntry(connectorId);
    if (!entry?.oauth.revokeUrl || !accessToken) return;
    try {
      const form: Record<string, string> = { token: accessToken };
      const clientId = this.env[entry.oauth.clientIdEnvVar]?.trim();
      if (clientId) form.client_id = clientId;
      await this.transport.postForm(entry.oauth.revokeUrl, form);
    } catch {
      // Best effort: the token was never stored, so nothing on this host can use it.
    }
  }

  private assertSameGeneration(connectorId: string, generation: number): void {
    if (this.connectorStore.getGeneration(connectorId) !== generation) {
      throw new OAuthPkceError(
        409,
        'AUTHORIZATION_SUPERSEDED',
        'This connector was disconnected while signing in, so the sign-in was discarded.'
      );
    }
  }

  async handleCallback(input: {
    connectorId: string;
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
  }): Promise<CompleteOAuthResult> {
    const entry = getConnectorCatalogEntry(input.connectorId);
    if (!entry) {
      throw new OAuthPkceError(404, 'UNKNOWN_CONNECTOR', `Unknown connector: ${input.connectorId}`);
    }

    const state = input.state?.trim() ?? '';
    if (!state) {
      throw new OAuthPkceError(400, 'MISSING_STATE', 'Missing OAuth state parameter');
    }

    // Atomic one-time consumption BEFORE any async work prevents replay & race attacks.
    const tx = this.pending.get(state);
    this.pending.delete(state);

    if (!tx) {
      throw new OAuthPkceError(
        400,
        'INVALID_OR_REPLAYED_STATE',
        'OAuth state is invalid, expired, or has already been used'
      );
    }

    const nowMs = this.now();
    if (nowMs > tx.expiresAtMs) {
      throw new OAuthPkceError(400, 'EXPIRED_STATE', 'OAuth authorization session expired');
    }

    if (tx.connectorId !== entry.id) {
      throw new OAuthPkceError(
        400,
        'CONNECTOR_MISMATCH',
        'OAuth state does not belong to this connector'
      );
    }

    if (input.error) {
      const known = Object.hasOwn(PROVIDER_AUTH_ERRORS, input.error) ? input.error : 'other';
      throw new OAuthPkceError(
        400,
        'PROVIDER_AUTH_ERROR',
        PROVIDER_AUTH_ERRORS[known] ?? `${entry.name} reported a sign-in error. Start again from Settings.`,
        { providerError: known }
      );
    }

    this.assertSameGeneration(entry.id, tx.generation);

    const code = input.code?.trim() ?? '';
    if (!code) {
      throw new OAuthPkceError(400, 'MISSING_CODE', 'Missing OAuth authorization code');
    }

    // Verify PKCE integrity
    if (deriveCodeChallenge(tx.codeVerifier) !== tx.codeChallenge) {
      throw new OAuthPkceError(500, 'PKCE_INTEGRITY_ERROR', 'PKCE verifier mismatch');
    }

    const obtainedAt = new Date(nowMs).toISOString();
    let tokenRecord: StoredOAuthToken;

    if (tx.demoMode) {
      const expiresAt = new Date(nowMs + 3600 * 1000).toISOString();
      tokenRecord = {
        connectorId: entry.id,
        accessToken: `dusk_demo_tok_${crypto.randomBytes(24).toString('base64url')}`,
        refreshToken: `dusk_demo_ref_${crypto.randomBytes(24).toString('base64url')}`,
        tokenType: 'Bearer',
        scope: tx.scopes.join(' '),
        scopes: [...tx.scopes],
        expiresAt,
        obtainedAt,
        accountLabel: `${entry.name} (Local Demo)`,
        authMode: 'local_demo',
      };
    } else {
      const clientId = this.env[entry.oauth.clientIdEnvVar]?.trim();
      if (!clientId) {
        throw new OAuthPkceError(
          503,
          'OAUTH_NOT_CONFIGURED',
          `OAuth client ID (${entry.oauth.clientIdEnvVar}) is no longer configured`
        );
      }
      const form: Record<string, string> = {
        grant_type: 'authorization_code',
        code,
        redirect_uri: tx.redirectUri,
        client_id: clientId,
        code_verifier: tx.codeVerifier,
      };
      const clientSecret = entry.oauth.clientSecretEnvVar
        ? this.env[entry.oauth.clientSecretEnvVar]?.trim()
        : undefined;
      if (clientSecret) {
        form.client_secret = clientSecret;
      }

      const response = await this.transport.postForm(entry.oauth.tokenUrl, form);
      const payload = parseTokenPayload(response.body);
      if (response.status < 200 || response.status >= 300 || payload.error) {
        const errCode = tokenErrorCode(payload, response.status);
        throw new OAuthPkceError(
          502,
          'TOKEN_EXCHANGE_FAILED',
          `OAuth token exchange failed for ${entry.name} (${errCode})`,
          { providerError: errCode }
        );
      }

      const accessToken =
        typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
      if (!accessToken) {
        throw new OAuthPkceError(
          502,
          'TOKEN_EXCHANGE_FAILED',
          `OAuth provider did not return an access token for ${entry.name}`
        );
      }

      // A disconnect during the exchange wins: the new token is thrown away, never stored.
      if (this.connectorStore.getGeneration(entry.id) !== tx.generation) {
        await this.discardIssuedToken(entry.id, accessToken);
        this.assertSameGeneration(entry.id, tx.generation);
      }

      // The grant must stay inside what the operator agreed to. A provider can widen it on its own,
      // for example GitHub returns every scope the app was ever granted. Nothing is stored then.
      let granted: string[];
      try {
        granted = parseGrantedScopes(payload.scope) ?? [...tx.scopes];
      } catch (err) {
        await this.discardIssuedToken(entry.id, accessToken);
        throw err;
      }
      const beyond = scopesBeyondConsent(granted, tx.scopes);
      if (beyond.length > 0) {
        await this.discardIssuedToken(entry.id, accessToken);
        throw new OAuthPkceError(
          403,
          'SCOPE_ESCALATION',
          `${entry.name} granted more access than you agreed to, so nothing was saved. Remove the app's extra access at ${entry.name}, then connect again.`,
          { requestedScopes: [...tx.scopes], grantedScopes: granted, extraScopes: beyond }
        );
      }

      const refreshToken =
        typeof payload.refresh_token === 'string' && payload.refresh_token.trim()
          ? payload.refresh_token.trim()
          : null;
      const tokenType =
        typeof payload.token_type === 'string' && payload.token_type.trim()
          ? payload.token_type.trim()
          : 'Bearer';
      const expiresAt = endOf(payload.expires_in, nowMs);
      const accountLabel =
        typeof payload.account_email === 'string'
          ? payload.account_email
          : typeof payload.email === 'string'
            ? payload.email
            : `${entry.name} OAuth`;

      tokenRecord = {
        connectorId: entry.id,
        accessToken,
        refreshToken,
        tokenType,
        scope: granted.join(' '),
        scopes: granted,
        expiresAt,
        obtainedAt,
        accountLabel,
        authMode: 'oauth_pkce',
      };
    }

    this.assertSameGeneration(entry.id, tx.generation);
    // A new account starts a new generation, so a refresh or health check begun for the account
    // before it can never write over this one.
    this.connectorStore.bumpGeneration(entry.id, obtainedAt);
    this.tokenStore.setToken(tokenRecord);
    this.connectorStore.upsertConnector({
      id: entry.id,
      tier: 'tier_b',
      status: 'connected',
      accountLabel: tokenRecord.accountLabel,
      grantedScopes: tokenRecord.scopes,
      tokenExpiresAt: tokenRecord.expiresAt,
      connectedAt: obtainedAt,
      lastProbeError: null,
      authMode: tokenRecord.authMode,
      updatedAt: obtainedAt,
    });

    this.onReauthenticated?.(entry.id);

    return {
      connectorId: entry.id,
      status: 'connected',
      authMode: tokenRecord.authMode === 'local_demo' ? 'local_demo' : 'oauth_pkce',
      tokenMetadata: this.tokenStore.getTokenMetadata(entry.id, nowMs),
    };
  }

  async refreshToken(connectorId: string): Promise<TokenMetadataSummary> {
    const entry = getConnectorCatalogEntry(connectorId);
    if (!entry) {
      throw new OAuthPkceError(404, 'UNKNOWN_CONNECTOR', `Unknown connector: ${connectorId}`);
    }
    const existing = this.tokenStore.getToken(connectorId);
    if (!existing || !existing.refreshToken) {
      throw new OAuthPkceError(400, 'NO_REFRESH_TOKEN', `No refresh token stored for ${entry.name}`);
    }

    // Taken before anything is awaited. A disconnect or a new account moves it on, and the refreshed
    // token is then thrown away instead of written over whatever is stored by then.
    const generation = this.connectorStore.getGeneration(entry.id);
    const nowMs = this.now();
    const obtainedAt = new Date(nowMs).toISOString();

    if (existing.authMode === 'local_demo') {
      const updated: StoredOAuthToken = {
        ...existing,
        accessToken: `dusk_demo_tok_${crypto.randomBytes(24).toString('base64url')}`,
        expiresAt: new Date(nowMs + 3600 * 1000).toISOString(),
        obtainedAt,
      };
      this.tokenStore.setToken(updated);
      this.connectorStore.upsertConnector({
        id: entry.id,
        tier: 'tier_b',
        status: 'connected',
        tokenExpiresAt: updated.expiresAt,
        lastProbeError: null,
        updatedAt: obtainedAt,
      });
      this.onReauthenticated?.(entry.id);
      return this.tokenStore.getTokenMetadata(entry.id, nowMs);
    }

    const clientId = this.env[entry.oauth.clientIdEnvVar]?.trim();
    if (!clientId) {
      throw new OAuthPkceError(
        503,
        'OAUTH_NOT_CONFIGURED',
        `OAuth client ID (${entry.oauth.clientIdEnvVar}) is not configured`
      );
    }

    const form: Record<string, string> = {
      grant_type: 'refresh_token',
      refresh_token: existing.refreshToken,
      client_id: clientId,
    };
    const clientSecret = entry.oauth.clientSecretEnvVar
      ? this.env[entry.oauth.clientSecretEnvVar]?.trim()
      : undefined;
    if (clientSecret) {
      form.client_secret = clientSecret;
    }

    const response = await this.transport.postForm(entry.oauth.tokenUrl, form);
    const payload = parseTokenPayload(response.body);
    if (response.status < 200 || response.status >= 300 || payload.error) {
      throw new OAuthPkceError(
        502,
        'TOKEN_REFRESH_FAILED',
        `Failed to refresh ${entry.name} token (HTTP ${response.status})`,
        { providerError: tokenErrorCode(payload, response.status) }
      );
    }

    const accessToken =
      typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
    if (!accessToken) {
      throw new OAuthPkceError(502, 'TOKEN_REFRESH_FAILED', 'Provider omitted refreshed access token');
    }

    // A disconnect while the refresh was in flight wins, and the new token is thrown away.
    const superseded = () =>
      this.connectorStore.getGeneration(entry.id) !== generation || !this.tokenStore.hasToken(entry.id);
    const discardSuperseded = async (): Promise<never> => {
      await this.discardIssuedToken(entry.id, accessToken);
      throw new OAuthPkceError(
        409,
        'AUTHORIZATION_SUPERSEDED',
        `${entry.name} was disconnected while its session was refreshing, so the new token was discarded.`
      );
    };
    if (superseded()) await discardSuperseded();

    // A refresh may never widen the grant past what was consented and stored at sign-in, and a grant
    // in a shape that cannot be checked is not saved either.
    let refreshedScopes: string[] | null;
    try {
      refreshedScopes = parseGrantedScopes(payload.scope);
    } catch (err) {
      await this.discardIssuedToken(entry.id, accessToken);
      throw err;
    }
    if (refreshedScopes) {
      const beyond = scopesBeyondConsent(refreshedScopes, existing.scopes);
      if (beyond.length > 0) {
        await this.discardIssuedToken(entry.id, accessToken);
        throw new OAuthPkceError(
          403,
          'SCOPE_ESCALATION',
          `${entry.name} widened the session's access on refresh, so the new token was not saved. Disconnect and connect again.`,
          { grantedScopes: refreshedScopes, consentedScopes: [...existing.scopes], extraScopes: beyond }
        );
      }
    }

    const expiresAt = endOf(payload.expires_in, nowMs) ?? existing.expiresAt;

    const updated: StoredOAuthToken = {
      ...existing,
      accessToken,
      refreshToken:
        typeof payload.refresh_token === 'string' && payload.refresh_token.trim()
          ? payload.refresh_token.trim()
          : existing.refreshToken,
      ...(refreshedScopes ? { scope: refreshedScopes.join(' '), scopes: refreshedScopes } : {}),
      expiresAt,
      obtainedAt,
    };
    // Checked again in the same synchronous step as the write, with nothing awaited in between.
    if (superseded()) await discardSuperseded();
    this.tokenStore.setToken(updated);
    this.connectorStore.upsertConnector({
      id: entry.id,
      tier: 'tier_b',
      status: 'connected',
      tokenExpiresAt: updated.expiresAt,
      lastProbeError: null,
      updatedAt: obtainedAt,
    });
    this.onReauthenticated?.(entry.id);
    return this.tokenStore.getTokenMetadata(entry.id, nowMs);
  }

  async revoke(connectorId: string): Promise<{ connectorId: string; revoked: boolean; remoteRevoked: boolean; note: string | null }> {
    const entry = getConnectorCatalogEntry(connectorId);
    if (!entry) {
      throw new OAuthPkceError(404, 'UNKNOWN_CONNECTOR', `Unknown connector: ${connectorId}`);
    }

    // Every sign-in still open for this connector stops working, and the new generation makes any
    // exchange, refresh or health check already in flight discard its result.
    for (const [state, tx] of this.pending.entries()) {
      if (tx.connectorId === entry.id) this.pending.delete(state);
    }
    const nowIso = new Date(this.now()).toISOString();
    this.connectorStore.bumpGeneration(entry.id, nowIso);
    // A key in linear.env or plane.env is ignored from now on, until the person connects again.
    this.connectorStore.setFileKeyIgnored(entry.id, nowIso);
    // A task reading with the settings file stops, even if the same file is connected again.
    this.connectorStore.recordDisconnect(entry.id);

    // The local token goes in the same step, before the provider is asked, so nothing can read or
    // refresh it while that call is out. A slow or unreachable revoke endpoint changes nothing here.
    const existing = this.tokenStore.getToken(connectorId);
    const wiped = this.tokenStore.deleteToken(connectorId);
    this.connectorStore.upsertConnector({
      id: entry.id,
      tier: 'tier_b',
      status: 'disconnected',
      accountLabel: null,
      grantedScopes: [],
      tokenExpiresAt: null,
      connectedAt: null,
      lastProbeAt: null,
      lastProbeOk: null,
      lastProbeLatencyMs: null,
      lastProbeError: null,
      authMode: null,
      updatedAt: nowIso,
    });
    this.connectorStore.recordHealthEvent({
      connectorId: entry.id,
      eventType: 'token_revoked',
      status: 'ok',
      summary: `${entry.name} disconnected and local encrypted token wiped.`,
      createdAt: nowIso,
    });
    // The account's sign-in alert goes with it now. Cleared after a slow revoke, it could take the
    // alert of an account linked while that call was out.
    this.onDisconnected?.(entry.id);

    let remoteRevoked = false;
    let note: string | null = null;
    if (existing?.authMode === 'remote_oauth' && this.endSignIn) {
      ({ ended: remoteRevoked, note } = await this.endSignIn(existing));
    } else if (existing && existing.authMode === 'oauth_pkce' && entry.oauth.revokeUrl) {
      try {
        const form: Record<string, string> = { token: existing.accessToken };
        const clientId = this.env[entry.oauth.clientIdEnvVar]?.trim();
        if (clientId) form.client_id = clientId;
        const res = await this.transport.postForm(entry.oauth.revokeUrl, form);
        remoteRevoked = res.status >= 200 && res.status < 300;
      } catch {
        // The local token is already gone, whatever the provider says.
        remoteRevoked = false;
      }
    }

    return { connectorId: entry.id, revoked: wiped || Boolean(existing), remoteRevoked, note };
  }

  pendingCount(): number {
    this.pruneExpired();
    return this.pending.size;
  }
}
