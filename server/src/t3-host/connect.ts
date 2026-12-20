import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuthError, HostError, environmentId } from './types.js';
import { checkedJson, newProofKey, proof, requestJson, target, thumbprint, tokenExchange } from './transport.js';

const relay = target('https://relay.t3.codes', 't3_connect');
const issuer = target('https://clerk.t3.codes', 't3_connect');
const machine = z.object({ environmentId, label: z.string().max(80) });
const authorization = z.object({
  device_code: z.string(), user_code: z.string(), verification_uri: z.string().url(),
  expires_in: z.number().positive(), interval: z.number().positive().default(5),
});
type Flow = {
  expires: number; next: number; interval: number; code: string; proofKey: string;
  account?: string; machines?: z.infer<typeof machine>[];
};

/** The browser receives a short-lived UI handle and the verification prompt only. */
export class ConnectLogin {
  private flows = new Map<string, Flow>();
  constructor(private readonly clientId = process.env.T3CODE_CLERK_CLI_OAUTH_CLIENT_ID) {}
  get available() { return Boolean(this.clientId); }

  prune() {
    for (const [key, value] of this.flows) if (value.expires <= Date.now()) this.flows.delete(key);
  }
  private get(id: string) {
    this.prune();
    const flow = this.flows.get(id);
    if (!flow) throw new HostError('Sign-in expired. Start again.', 410);
    return flow;
  }
  clear() { this.flows.clear(); }

  async start(signal: AbortSignal) {
    this.prune();
    if (!this.clientId) throw new HostError('This installation needs a T3 Connect OAuth client ID.', 503);
    if (this.flows.size >= 8) throw new HostError('Finish an open sign-in first.', 429);
    const data = authorization.parse(await checkedJson(issuer, '/oauth/device_authorization', signal, {
      body: new URLSearchParams({ client_id: this.clientId, scope: 'openid profile email' }),
    }));
    const url = new URL(data.verification_uri);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.t3.codes') || url.username || url.password) {
      throw new HostError('Invalid sign-in address.', 502);
    }
    const id = randomUUID();
    const interval = Math.max(2, data.interval) * 1000;
    this.flows.set(id, { code: data.device_code, interval, next: Date.now() + interval,
      expires: Date.now() + Math.min(900, data.expires_in) * 1000, proofKey: newProofKey() });
    return { flowId: id, verificationUrl: url.href, userCode: data.user_code, retryMs: interval };
  }

  async poll(id: string, signal: AbortSignal) {
    const flow = this.get(id);
    if (!flow.account) {
      if (Date.now() < flow.next) return { retryMs: flow.interval };
      flow.next = Date.now() + flow.interval;
      const result = await requestJson(issuer, '/oauth/token', signal, { body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: this.clientId!, device_code: flow.code,
      }) });
      if (result.status === 400) {
        const error = z.object({ error: z.string() }).parse(result.data).error;
        if (error === 'slow_down') flow.interval += 5000;
        if (error === 'authorization_pending' || error === 'slow_down') return { retryMs: flow.interval };
      }
      if (result.status !== 200) throw new AuthError();
      flow.account = z.object({ access_token: z.string().min(1) }).parse(result.data).access_token;
    }
    const data = await checkedJson(relay, '/v1/environments', signal, {
      headers: { Authorization: 'Bearer ' + flow.account },
    });
    flow.machines = z.object({ environments: z.array(machine) }).parse(data).environments;
    return { machines: flow.machines };
  }

  async bootstrap(id: string, hostId: string, signal: AbortSignal) {
    const flow = this.get(id);
    if (!flow.account || !flow.machines?.some((m) => m.environmentId === hostId)) throw new AuthError();
    const key = flow.proofKey;
    const exchangePath = '/v1/client/dpop-token';
    const access = z.object({ access_token: z.string().min(1), token_type: z.literal('DPoP') })
      .parse(await checkedJson(relay, exchangePath, signal, {
        headers: { DPoP: proof(key, 'POST', relay.origin + exchangePath) },
        body: new URLSearchParams({
          ...tokenExchange, subject_token: flow.account, subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
          resource: relay.origin, scope: 'environment:connect', client_id: 't3-web',
        }),
      }));
    const path = '/v1/environments/' + hostId + '/connect';
    const connected = z.object({
      environmentId: z.literal(hostId), endpoint: z.object({ httpBaseUrl: z.string() }), credential: z.string().min(1),
    }).parse(await checkedJson(relay, path, signal, {
      headers: { Authorization: 'DPoP ' + access.access_token, DPoP: proof(key, 'POST', relay.origin + path, access.access_token) },
      body: { clientProofKeyThumbprint: thumbprint(key) },
    }));
    return { target: target(connected.endpoint.httpBaseUrl, 't3_connect', true), credential: connected.credential, key };
  }
  finish(id: string) { this.flows.delete(id); }
}
