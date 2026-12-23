import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { lookup } from 'node:dns';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIPv4, type LookupFunction } from 'node:net';
import { z } from 'zod';
import { AuthError, BASE_SCOPES, HostError, authSession, descriptor, pairingCredential, ticket,
  type AuthSession, type PairRequest, type RouteKind } from './types.js';

export type Target = { origin: string; kind: RouteKind };
const lan = new BlockList();
lan.addSubnet('10.0.0.0', 8);
lan.addSubnet('172.16.0.0', 12);
lan.addSubnet('192.168.0.0', 16);
const tailscale = new BlockList();
tailscale.addSubnet('100.64.0.0', 10);
const reserved = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) reserved.addSubnet(ip, bits);
reserved.addAddress('168.63.129.16');
reserved.addAddress('100.100.100.100');

function allowed(kind: RouteKind, ip: string) {
  if (!isIPv4(ip)) return false;
  if (kind === 'local') return ip === '127.0.0.1';
  if (reserved.check(ip)) return false;
  if (kind === 'lan') return lan.check(ip);
  if (kind === 'tailscale') return tailscale.check(ip);
  return !lan.check(ip) && !tailscale.check(ip);
}

const invalid = () => new HostError('Use a valid T3 address for the selected route.');
const plaintext = () => new HostError('Use an https address for a network route. Plain http is for this device only.');
/**
 * Checks an address for a route. Off this device, the address must be https, so a pairing code, a
 * bearer token and the socket never cross the network in the clear, unless `allowInsecureLan` is set.
 */
export function target(raw: string, kind?: RouteKind, relayIssued = false, allowInsecureLan = false): Target {
  if (!/^https?:\/\/[^/?#\\\s@]+\/?$/i.test(raw)) throw invalid();
  const url = new URL(raw);
  const host = url.hostname;
  const route = kind ?? (host === 'localhost' || host === '127.0.0.1' ? 'local'
    : host.endsWith('.ts.net') || (isIPv4(host) && tailscale.check(host)) ? 'tailscale'
    : host.endsWith('.t3.codes') ? 't3_connect' : 'lan');
  if (url.port && Number(url.port) < 1024) throw invalid();
  if (url.protocol === 'http:' && route !== 'local' && !allowInsecureLan) throw plaintext();
  if (isIPv4(host)) {
    if (!allowed(route, host) || route === 't3_connect') throw invalid();
  } else {
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || host.includes('..')) throw invalid();
    if (route === 'local' && host !== 'localhost') throw invalid();
    if (route === 'tailscale' && !host.endsWith('.ts.net')) throw invalid();
    if (route === 'lan' && (host === 'localhost' || (host.includes('.') && !host.endsWith('.local')))) throw invalid();
    if (route === 't3_connect' && (url.protocol !== 'https:' || url.port ||
        (!relayIssued && !host.endsWith('.t3.codes')))) throw invalid();
  }
  return { origin: url.origin, kind: route };
}

// Validate DNS answers inside connect(), on every attempt, without a second DNS resolution.
export function safeLookup(kind: RouteKind): LookupFunction {
  return (hostname, _opts, done) => {
    lookup(hostname, { family: 4 }, (error, ip) => {
      if (error || !allowed(kind, ip)) return done(error ?? invalid(), '', 4);
      done(null, ip, 4);
    });
  };
}

export function directTarget(input: Extract<PairRequest, { mode: 'direct' }>, allowInsecureLan = false) {
  let { code, url } = input;
  if (input.link) {
    if (code || url || /[\s\\]/.test(input.link)) throw invalid();
    let link = new URL(input.link);
    if (/^t3code(?:-[a-z]+)?:$/.test(link.protocol) && link.host === 'pair' && !link.pathname) {
      link = new URL(link.searchParams.get('pairingUrl') ?? '');
    }
    if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password ||
        !['/pair', '/pair/', '/'].includes(link.pathname)) throw invalid();
    const tokens = [...new URLSearchParams(link.hash.slice(1)).getAll('token'), ...link.searchParams.getAll('token')];
    if (tokens.length !== 1) throw invalid();
    code = tokens[0];
    url = link.origin === 'https://app.t3.codes' ? link.searchParams.get('host') ?? '' : link.origin;
  }
  if (!url || !code) throw invalid();
  return { target: target(url, input.route, false, allowInsecureLan), credential: pairingCredential.parse(code) };
}

export async function requestJson(
  to: Target, path: string, signal: AbortSignal,
  options: { method?: string; headers?: Record<string, string>; body?: URLSearchParams | object; maxBytes?: number } = {},
) {
  const { maxBytes = 512 * 1024 } = options;
  const url = new URL(path, to.origin);
  if (url.origin !== to.origin) throw invalid();
  const form = options.body instanceof URLSearchParams;
  const body = form ? options.body!.toString() : JSON.stringify(options.body);
  return new Promise<{ status: number; data: unknown }>((resolve, reject) => {
    const request = url.protocol === 'https:' ? https : http;
    const req = request(url, {
      method: options.method ?? (body ? 'POST' : 'GET'), agent: false, family: 4, signal,
      lookup: safeLookup(to.kind), headers: {
        Accept: 'application/json', 'x-t3-orchestration-protocol': '2',
        ...(body ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
          'Content-Length': Buffer.byteLength(body) } : {}),
        ...options.headers,
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('error', reject);
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) res.destroy(new Error('Response too large'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        let data: unknown;
        try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* Never forward raw server errors. */ }
        resolve({ status: res.statusCode ?? 0, data });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

export async function checkedJson(...args: Parameters<typeof requestJson>) {
  const { status, data } = await requestJson(...args);
  if (status === 401 || status === 403) throw new AuthError();
  if (status !== 200) throw new HostError('T3 did not accept the request.', 502);
  return data;
}

export async function describe(to: Target, signal: AbortSignal, expected?: string) {
  const info = descriptor.parse(await checkedJson(to, '/.well-known/t3/environment', signal));
  if (expected && expected !== info.environmentId) throw new HostError('That address belongs to a different machine.', 409);
  return info;
}

export function newProofKey() {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
}
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
export function thumbprint(key: string) {
  const { crv, kty, x, y } = createPublicKey(key).export({ format: 'jwk' });
  return digest(JSON.stringify({ crv, kty, x, y }));
}

// RFC 9449. The websocket upgrade proves possession against the ticket, not the bearer.
export function proof(key: string, method: string, url: string, token?: string) {
  const jwk = createPublicKey(key).export({ format: 'jwk' });
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = encode({ typ: 'dpop+jwt', alg: 'ES256', jwk }) + '.' + encode({
    htm: method, htu: url, jti: randomUUID(), iat: Math.floor(Date.now() / 1000), ath: token && digest(token),
  });
  return input + '.' + sign('sha256', Buffer.from(input), {
    key: createPrivateKey(key), dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
}
export const tokenExchange = {
  grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
  requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
};

export async function exchange(
  to: Target, code: string, signal: AbortSignal, key?: string, requested: readonly string[] = BASE_SCOPES,
) {
  const raw = await checkedJson(to, '/oauth/token', signal, {
    headers: key ? { DPoP: proof(key, 'POST', to.origin + '/oauth/token') } : {},
    body: new URLSearchParams({
      ...tokenExchange, subject_token_type: 'urn:t3:params:oauth:token-type:environment-bootstrap',
      subject_token: code, client_label: 'Inbox', client_device_type: 'desktop',
      scope: requested.join(' '),
    }),
  });
  const result = z.object({
    access_token: z.string(), token_type: z.literal(key ? 'DPoP' : 'Bearer'),
    expires_in: z.number().positive(), scope: z.string(),
  }).parse(raw);
  const scopes = result.scope.split(' ');
  if (!scopes.includes('orchestration:read')) throw new AuthError();
  return authSession.parse({ token: result.access_token, proofKey: key, scopes,
    expiresAt: Date.now() + result.expires_in * 1000 });
}

export function authorization(session: AuthSession, method: string, url: string) {
  if (session.expiresAt <= Date.now()) throw new AuthError();
  return session.proofKey ? {
    Authorization: 'DPoP ' + session.token, DPoP: proof(session.proofKey, method, url, session.token),
  } : { Authorization: 'Bearer ' + session.token } as Record<string, string>;
}

export async function verifySession(to: Target, session: AuthSession, signal: AbortSignal) {
  const path = '/api/auth/session';
  const status = await checkedJson(to, path, signal, { headers: authorization(session, 'GET', to.origin + path) });
  const result = z.object({ authenticated: z.boolean(), scopes: z.array(z.string()).optional() }).parse(status);
  if (!result.authenticated || (result.scopes && !result.scopes.includes('orchestration:read'))) throw new AuthError();
  return result.scopes ?? session.scopes;
}

export async function socketUrl(to: Target, session: AuthSession, signal: AbortSignal, expected: string) {
  await describe(to, signal, expected);
  const mint = (path: string) => requestJson(to, path, signal, {
    method: 'POST', headers: authorization(session, 'POST', to.origin + path),
  });
  let result = await mint('/api/auth/websocket-ticket/rpc');
  if (result.status === 404) result = await mint('/api/auth/websocket-ticket');
  if (result.status === 401 || result.status === 403) throw new AuthError();
  if (result.status !== 200) throw new HostError('Cannot open a T3 session.', 502);
  const issued = ticket.parse(result.data);
  if (!(Date.parse(issued.expiresAt) > Date.now())) throw new AuthError();
  const url = new URL('/ws', to.origin);
  if (session.proofKey) url.searchParams.set('dpop', proof(session.proofKey, 'GET', url.href, issued.ticket));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('wsTicket', issued.ticket);
  url.searchParams.set('orchestrationProtocol', '2');
  url.searchParams.set('clientSurface', 'web');
  return url;
}
