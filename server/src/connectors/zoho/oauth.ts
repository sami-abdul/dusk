import { isZohoRegion, ZOHO_REGIONS, type ZohoRegion } from '@dusk/shared';
import { endOf } from '../oauth-pkce.js';
import { callService, parseRecord, ServiceError, SMALL_ANSWER, statusProblem, type CallAnswer } from '../sign-in/http.js';
import type { Grant, OAuthDeps } from '../sign-in/oauth.js';
import type { StoredSignIn } from '../types.js';

/**
 * Signing in at Zoho with a client that the person made themself, a "Self Client". Zoho's own pages differ from the
 * standard that `sign-in/oauth.ts` follows: an error comes with the status 200, "Access Denied" means that too many
 * asked, and the address that ends a session wants the client in a header. No error repeats what Zoho wrote.
 */

export const ZOHO_MAIL = 'zoho-mail';

/** Zoho hands out ten sessions in ten minutes and then refuses all for a while. */
const TOO_MANY_WAIT_MS = 10 * 60_000;
/** Two failed renewals are this far apart, so that ten failures never come within ten minutes. */
export const ZOHO_RENEW_PAUSE_MS = 2 * 60_000;

type Client = Pick<StoredSignIn, 'clientId' | 'clientSecret'>;

/** Everything about a region that is stored with a session. */
export const zohoPlaces = (region: ZohoRegion) => ({
  resource: `https://mail.${region}`,
  issuer: `https://accounts.${region}`,
  tokenUrl: `https://accounts.${region}/oauth/v2/token`,
  revokeUrl: `https://accounts.${region}/oauth/v2/revoke/token`,
});

/** The region of a stored session, or null when an address in it is not that region's own. A session goes nowhere else. */
export function zohoRegionOf(signIn: Pick<StoredSignIn, 'resource' | 'issuer' | 'tokenUrl' | 'revokeUrl'>): ZohoRegion | null {
  const region = ZOHO_REGIONS.find((one) => zohoPlaces(one).resource === signIn.resource);
  if (!isZohoRegion(region)) return null;
  const places = zohoPlaces(region);
  return signIn.issuer === places.issuer && signIn.tokenUrl === places.tokenUrl && signIn.revokeUrl === places.revokeUrl ? region : null;
}

const isToken = (value: unknown): value is string => typeof value === 'string' && value.length <= 16_384 && /^[\x21-\x7e]+$/.test(value);

/** What Zoho's token address says, whatever the status is. */
function readGrant(answer: CallAnswer, nowMs: number): Grant {
  const record = parseRecord(answer.body);
  const error = typeof record?.error === 'string' ? record.error.toLowerCase().replace(/[\s_]+/g, ' ').trim() : null;
  // This one is no refusal of the person, though it reads like one.
  if (error === 'access denied') throw new ServiceError('busy', TOO_MANY_WAIT_MS);
  const problem = statusProblem(answer, nowMs);
  if (problem) throw problem;
  if (error === 'invalid client') throw new ServiceError('unknown_app');
  if (error === 'invalid client secret') throw new ServiceError('wrong_secret');
  if (error !== null) throw new ServiceError('refused');
  if (answer.status !== 200 || !isToken(record?.access_token)) throw new ServiceError('unexpected');
  return {
    accessToken: record.access_token,
    refreshToken: isToken(record.refresh_token) ? record.refresh_token : null,
    endsAt: endOf(record.expires_in, nowMs),
    // Zoho's answer names no rights.
    scopes: [],
  };
}

async function ask({ fetch, now }: OAuthDeps, url: string, client: Client, form: Record<string, string>): Promise<Grant> {
  const body = new URLSearchParams({ ...form, client_id: client.clientId, client_secret: client.clientSecret ?? '' }).toString();
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  return readGrant(await callService(fetch, url, { method: 'POST', headers, body, limits: SMALL_ANSWER }), now());
}

/** Exchanges a code of the Self Client. Each code works once, whatever comes of it. */
export const exchangeZohoCode = (deps: OAuthDeps, region: ZohoRegion, client: Client, code: string): Promise<Grant> =>
  ask(deps, zohoPlaces(region).tokenUrl, client, { grant_type: 'authorization_code', code });

export const renewZohoSession = (deps: OAuthDeps, signIn: StoredSignIn, refreshToken: string): Promise<Grant> =>
  ask(deps, signIn.tokenUrl, signIn, { grant_type: 'refresh_token', refresh_token: refreshToken });

/** Ends a session and everything made from it. True once Zoho has said that it is over. */
export async function endZohoSession({ fetch }: OAuthDeps, signIn: StoredSignIn, refreshToken: string | null | undefined): Promise<boolean> {
  if (!refreshToken || !signIn.revokeUrl) return false;
  try {
    const { status, body } = await callService(fetch, signIn.revokeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${signIn.clientId}:${signIn.clientSecret ?? ''}`).toString('base64')}`,
      },
      body: new URLSearchParams({ token: refreshToken, token_type: 'refresh_token' }).toString(),
      limits: SMALL_ANSWER,
    });
    // As everywhere at Zoho, a fault can come with the status 200.
    const error = parseRecord(body)?.error;
    // One about the client or too many requests ended nothing. Any other says that there is no such session.
    if (typeof error === 'string' && /client|denied/i.test(error)) return false;
    return status === 200 || status === 400;
  } catch {
    return false;
  }
}
