import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { z } from 'zod';
import { clientName } from '../this-computer.js';
import { socketOptions, type Target } from './address.js';
import { AuthError, BASE_SCOPES, HostError, authSession, descriptor, ticket, type AuthSession } from './types.js';

export { directTarget, safeLookup, target, type Target } from './address.js';

/** T3 can send several messages together. Each client validates them in order as it reads them. */
export function rpcMessages(text: string): unknown[] {
  const data: unknown = JSON.parse(text);
  return Array.isArray(data) ? data : [data];
}

export async function requestJson(
  to: Target, path: string, signal: AbortSignal,
  options: { method?: string; headers?: Record<string, string>; body?: URLSearchParams | object; maxBytes?: number } = {},
) {
  const { maxBytes = 512 * 1024 } = options;
  const url = new URL(path, to.origin);
  if (url.origin !== to.origin) throw new HostError('Check the T3 address.');
  const form = options.body instanceof URLSearchParams;
  const body = form ? options.body!.toString() : JSON.stringify(options.body);
  return new Promise<{ status: number; data: unknown }>((resolve, reject) => {
    const request = url.protocol === 'https:' ? https : http;
    const socket = socketOptions(to);
    const req = request(url, {
      // One connection for one request. An agent would open its own in place of a checked one.
      method: options.method ?? (body ? 'POST' : 'GET'), signal, ...socket, ...(socket.createConnection ? {} : { agent: false }),
      headers: {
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

/** T3 refuses a session in JSON. A page from something in between, such as a relay, is no word from T3. */
const refused = ({ status, data }: { status: number; data: unknown }) => (status === 401 || status === 403) && data !== undefined;

export async function checkedJson(...args: Parameters<typeof requestJson>) {
  const result = await requestJson(...args);
  if (refused(result)) throw new AuthError();
  if (result.status !== 200) throw new HostError('T3 did not accept the request.', 502);
  return result.data;
}

/** What T3 says about itself to anyone who asks: its ID, its name and what it offers. */
export async function describe(to: Target, signal: AbortSignal, expected?: string) {
  const { status, data } = await requestJson(to, '/.well-known/t3/environment', signal);
  const info = descriptor.safeParse(data);
  if (status !== 200 || !info.success) throw new HostError('No T3 answers at that address. Check the address, and that T3 is open on that machine.', 502);
  if (expected && expected !== info.data.environmentId) throw new HostError('That address belongs to a different machine.', 409);
  return info.data;
}

/** T3 gives one answer to a code that is wrong, spent or too old. */
export const CODE_REFUSED = 'That pairing code is wrong, already used or too old. Make a new one in T3, then try again.';

/**
 * Trades a pairing code for a session. T3 grants what was asked for, as far as the code allows. In its list of clients
 * T3 shows the name a code brings, and the client's own only for a code without one. A code a person made, `theirs`,
 * can bring any, such as `t3 pair`. Below it T3 shows what the client says it runs on, so the client's name goes there too.
 */
export async function exchange(to: Target, code: string, signal: AbortSignal, requested: readonly string[] = BASE_SCOPES, theirs = false) {
  const name = clientName();
  let raw: unknown;
  try {
    raw = await checkedJson(to, '/oauth/token', signal, { body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      subject_token_type: 'urn:t3:params:oauth:token-type:environment-bootstrap',
      subject_token: code, client_label: name, ...(theirs ? { client_os: name } : {}), client_device_type: 'desktop',
      scope: requested.join(' '),
    }) });
  } catch (error) {
    throw error instanceof AuthError ? new AuthError(CODE_REFUSED) : error;
  }
  const result = z.object({
    access_token: z.string(), token_type: z.literal('Bearer'), expires_in: z.number().positive(), scope: z.string(),
  }).parse(raw);
  const scopes = result.scope.split(' ');
  if (!scopes.includes('orchestration:read')) throw new AuthError('That pairing code cannot read threads. Make a new one in T3, then try again.');
  return authSession.parse({ token: result.access_token, scopes, expiresAt: Date.now() + result.expires_in * 1000, name });
}

export function authorization(session: AuthSession): Record<string, string> {
  if (session.expiresAt <= Date.now()) throw new AuthError();
  return { Authorization: 'Bearer ' + session.token };
}

/** What a session may do now, as the machine itself says. */
export async function verifySession(to: Target, session: AuthSession, signal: AbortSignal) {
  const status = await checkedJson(to, '/api/auth/session', signal, { headers: authorization(session) });
  const result = z.object({ authenticated: z.boolean(), scopes: z.array(z.string()).optional() }).parse(status);
  if (!result.authenticated || (result.scopes && !result.scopes.includes('orchestration:read'))) throw new AuthError();
  return result.scopes ?? session.scopes;
}

export async function socketUrl(to: Target, session: AuthSession, signal: AbortSignal, expected: string) {
  await describe(to, signal, expected);
  const mint = (path: string) => requestJson(to, path, signal, { method: 'POST', headers: authorization(session) });
  let result = await mint('/api/auth/websocket-ticket/rpc');
  if (result.status === 404) result = await mint('/api/auth/websocket-ticket');
  if (refused(result)) throw new AuthError();
  if (result.status !== 200) throw new HostError('Cannot open a T3 session.', 502);
  // T3 made it a moment ago. When it ends is told by that machine's clock, which can be far from this one's.
  const issued = ticket.parse(result.data);
  const url = new URL('/ws', to.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('wsTicket', issued.ticket);
  url.searchParams.set('orchestrationProtocol', '2');
  url.searchParams.set('clientSurface', 'web');
  return url;
}
