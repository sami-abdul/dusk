import { BRAND } from '@dusk/shared/brand';
import { parseGrantedScopes } from '../oauth-pkce.js';
import type { ClientMethod, StoredAppRegistration, StoredSignIn } from '../types.js';
import { callService, parseRecord, ServiceError, SMALL_ANSWER, statusProblem, type CallAnswer } from './http.js';
import { serviceAddress, type SignInService } from './services.js';

/**
 * Signing in at a service as an app that registered itself: metadata (RFC 9728 and 8414),
 * registration (RFC 7591), PKCE, the exchange, renewal and ending a session (RFC 7009). Only
 * addresses that the metadata names on the company's own domain are called.
 */

export interface OAuthDeps {
  fetch: typeof fetch;
  now: () => number;
}

/** What a service's metadata says about signing in to it. */
export interface Issuer {
  issuer: string;
  authorizeUrl: string;
  tokenUrl: string;
  registerUrl: string;
  revokeUrl: string | null;
  /** How an app may name itself when it asks for a session. */
  clientMethods: readonly string[];
  /** The service says that it always names itself in the return address (RFC 9207). */
  namesItself: boolean;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

/** The metadata address of a resource or an issuer: the well-known part goes before its own path. */
export function metadataUrl(address: string, kind: 'oauth-protected-resource' | 'oauth-authorization-server'): string {
  const url = new URL(address);
  const path = url.pathname === '/' ? '' : url.pathname;
  return `${url.origin}/.well-known/${kind}${path}`;
}

async function readMetadata(deps: OAuthDeps, url: string): Promise<Record<string, unknown>> {
  const answer = await callService(deps.fetch, url, { method: 'GET', headers: { Accept: 'application/json' }, limits: SMALL_ANSWER });
  const problem = statusProblem(answer, deps.now());
  if (problem) throw problem;
  const record = answer.status === 200 ? parseRecord(answer.body) : null;
  if (!record) throw new ServiceError('unexpected');
  return record;
}

/** Reads who signs people in for this service, and refuses metadata that does not name itself. */
export async function findIssuer(deps: OAuthDeps, service: SignInService): Promise<Issuer> {
  const resource = await readMetadata(deps, metadataUrl(service.resource, 'oauth-protected-resource'));
  if (resource.resource !== service.resource) throw new ServiceError('unexpected');
  const issuer = strings(resource.authorization_servers).find((address) => serviceAddress(address, service));
  if (!issuer) throw new ServiceError('unexpected');

  const metadata = await readMetadata(deps, metadataUrl(issuer, 'oauth-authorization-server'));
  const authorizeUrl = serviceAddress(metadata.authorization_endpoint, service);
  const tokenUrl = serviceAddress(metadata.token_endpoint, service);
  const registerUrl = serviceAddress(metadata.registration_endpoint, service);
  if (metadata.issuer !== issuer || !authorizeUrl || !tokenUrl || !registerUrl) throw new ServiceError('unexpected');
  // Without S256 a stolen code could be used by someone else, so there is no sign-in then.
  if (!strings(metadata.code_challenge_methods_supported).includes('S256')) throw new ServiceError('unexpected');
  return {
    issuer,
    authorizeUrl,
    tokenUrl,
    registerUrl,
    revokeUrl: metadata.revocation_endpoint === undefined ? null : serviceAddress(metadata.revocation_endpoint, service),
    clientMethods: strings(metadata.token_endpoint_auth_methods_supported),
    namesItself: metadata.authorization_response_iss_parameter_supported === true,
  };
}

const CLIENT_METHODS: readonly ClientMethod[] = ['none', 'client_secret_post', 'client_secret_basic'];
const isClientMethod = (value: unknown): value is ClientMethod => (CLIENT_METHODS as readonly unknown[]).includes(value);

/** A value Dusk sends back in a header or a form later: printable, with no spaces, of a sane length. */
const isToken = (value: unknown): value is string => typeof value === 'string' && value.length <= 16_384 && /^[\x21-\x7e]+$/.test(value);

/**
 * Registers this install with a service, for these return addresses. The app's name and the
 * addresses are all it sends.
 */
export async function registerApp(deps: OAuthDeps, service: SignInService, issuer: Issuer, redirectUris: string[]): Promise<StoredAppRegistration> {
  const asked = CLIENT_METHODS.find((method) => issuer.clientMethods.includes(method)) ?? 'client_secret_post';
  const answer = await callService(deps.fetch, issuer.registerUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: BRAND.name,
      redirect_uris: redirectUris,
      // An app on the person's own computer is `native`. One reached over `https` is `web`.
      application_type: redirectUris.every((uri) => uri.startsWith('http://')) ? 'native' : 'web',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: asked,
      scope: service.scopes.join(' '),
    }),
    limits: SMALL_ANSWER,
  });
  const problem = statusProblem(answer, deps.now());
  if (problem) throw problem;
  const record = parseRecord(answer.body);
  if (answer.status !== 200 && answer.status !== 201) {
    throw new ServiceError(record?.error === 'invalid_redirect_uri' ? 'return_address' : 'refused');
  }
  if (!record || !isToken(record.client_id)) throw new ServiceError('unexpected');
  // A service that leaves an address out would refuse the sign-in later, on its own page.
  if (Array.isArray(record.redirect_uris) && redirectUris.some((uri) => !strings(record.redirect_uris).includes(uri))) {
    throw new ServiceError('return_address');
  }
  // The service decides how the app names itself. GitLab answers `none`, which its metadata does not list.
  const clientSecret = isToken(record.client_secret) ? record.client_secret : null;
  const given = isClientMethod(record.token_endpoint_auth_method) ? record.token_endpoint_auth_method : asked;
  const secretEnds = Number(record.client_secret_expires_at);
  return {
    issuer: issuer.issuer,
    clientId: record.client_id,
    clientSecret,
    clientMethod: clientSecret ? given : 'none',
    redirectUris,
    endsAt: clientSecret && Number.isFinite(secretEnds) && secretEnds > 0 ? new Date(secretEnds * 1_000).toISOString() : null,
    registeredAt: new Date(deps.now()).toISOString(),
  };
}

export function authorizeAddress(service: SignInService, issuer: Issuer, request: {
  clientId: string; redirectUri: string; state: string; challenge: string;
}): string {
  const url = new URL(issuer.authorizeUrl);
  const params: Record<string, string> = {
    response_type: 'code',
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    scope: service.scopes.join(' '),
    state: request.state,
    code_challenge: request.challenge,
    code_challenge_method: 'S256',
    resource: service.resource,
    ...service.authorizeParams,
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

/** A session as a service hands it out. */
export interface Grant {
  accessToken: string;
  refreshToken: string | null;
  endsAt: string | null;
  scopes: string[];
}

type Client = Pick<StoredSignIn, 'clientId' | 'clientSecret' | 'clientMethod'>;

const formValue = (text: string) => encodeURIComponent(text).replaceAll('%20', '+');

/** Posts a form as this app, named the way its registration says. */
function postAsApp(deps: OAuthDeps, url: string, client: Client, form: Record<string, string>): Promise<CallAnswer> {
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  const fields = new URLSearchParams(form);
  if (client.clientMethod === 'client_secret_basic' && client.clientSecret) {
    headers.Authorization = `Basic ${Buffer.from(`${formValue(client.clientId)}:${formValue(client.clientSecret)}`).toString('base64')}`;
  } else {
    fields.set('client_id', client.clientId);
    if (client.clientMethod === 'client_secret_post' && client.clientSecret) fields.set('client_secret', client.clientSecret);
  }
  return callService(deps.fetch, url, { method: 'POST', headers, body: fields.toString(), limits: SMALL_ANSWER });
}

/** Words in a permission's name that let an app change something. */
const WRITES = /write|admin|manage|create|update|delete|edit|sudo|^api$/i;

/** Permissions that could change something and were not asked for. */
export function writesBeyond(granted: readonly string[], asked: readonly string[]): string[] {
  return granted.filter((scope) => !asked.includes(scope) && WRITES.test(scope));
}

function readGrant(deps: OAuthDeps, answer: CallAnswer, asked: readonly string[]): Grant {
  const problem = statusProblem(answer, deps.now());
  if (problem) throw problem;
  const record = parseRecord(answer.body);
  const error = record?.error;
  if (answer.status < 200 || answer.status > 299 || typeof error === 'string') {
    if (error === 'invalid_client' || error === 'unauthorized_client') throw new ServiceError('unknown_app');
    if (error === 'temporarily_unavailable' || error === 'server_error') throw new ServiceError('unreachable');
    // A page with no reason in it, such as a gateway's, decides nothing about the session.
    throw new ServiceError(typeof error === 'string' ? 'refused' : 'unexpected');
  }
  if (!record || !isToken(record.access_token)) throw new ServiceError('unexpected');
  if (typeof record.token_type === 'string' && record.token_type.toLowerCase() !== 'bearer') throw new ServiceError('unexpected');
  let scopes: string[];
  try {
    scopes = parseGrantedScopes(record.scope) ?? [...asked];
  } catch {
    throw new ServiceError('unexpected');
  }
  const seconds = Number(record.expires_in);
  return {
    accessToken: record.access_token,
    refreshToken: isToken(record.refresh_token) ? record.refresh_token : null,
    endsAt: Number.isFinite(seconds) && seconds > 0 ? new Date(deps.now() + seconds * 1_000).toISOString() : null,
    scopes,
  };
}

export async function exchangeCode(deps: OAuthDeps, service: SignInService, tokenUrl: string, client: Client, request: {
  code: string; redirectUri: string; verifier: string;
}): Promise<Grant> {
  return readGrant(deps, await postAsApp(deps, tokenUrl, client, {
    grant_type: 'authorization_code',
    code: request.code,
    redirect_uri: request.redirectUri,
    code_verifier: request.verifier,
    resource: service.resource,
  }), service.scopes);
}

export async function renewSession(deps: OAuthDeps, signIn: StoredSignIn, refreshToken: string, scopes: readonly string[]): Promise<Grant> {
  return readGrant(deps, await postAsApp(deps, signIn.tokenUrl, signIn, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    resource: signIn.resource,
  }), scopes);
}

/** Ends a session at the service. True once the service has said that it did. */
export async function endSession(deps: OAuthDeps, signIn: StoredSignIn, tokens: { accessToken: string; refreshToken?: string | null }): Promise<boolean> {
  const { revokeUrl } = signIn;
  if (!revokeUrl) return false;
  const end = async (token: string, hint: string) => {
    try {
      const { status } = await postAsApp(deps, revokeUrl, signIn, { token, token_type_hint: hint });
      return status >= 200 && status < 300;
    } catch {
      return false;
    }
  };
  // Asked together, as the person may be waiting. The one that renews decides: with it gone, the
  // other ends by itself within hours at most.
  const [reading, renewing] = await Promise.all([
    end(tokens.accessToken, 'access_token'),
    tokens.refreshToken ? end(tokens.refreshToken, 'refresh_token') : null,
  ]);
  return renewing ?? reading;
}
