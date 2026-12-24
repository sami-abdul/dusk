import fs from 'node:fs';
import path from 'node:path';
import type { ConnectorProbeResponse, ConnectorSetupResponse, TrackerSnapshot } from '@dusk/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorStore, EncryptedTokenStore } from '../connectors/index.js';
import { SIGN_IN_SERVICE_IDS, SIGN_IN_SERVICES } from '../connectors/sign-in/services.js';
import { SignInSessions, type SignInToken } from '../connectors/sign-in/sessions.js';
import { Browser, startSignInApp, type SignInApp } from './sign-in-app.js';

vi.mock('../collectors/t3.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietT3 }));
vi.mock('../collectors/t3-runtime-requests.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietRequests }));
vi.mock('../collectors/comms.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietComms }));

const MINUTE = 60_000;

let dusk: SignInApp;
const start = async (options?: Parameters<typeof startSignInApp>[0]) => (dusk = await startSignInApp(options));
afterEach(() => dusk.close());

const sync = () => dusk.read();
/** The titles of the open cards that ask for a new sign-in. */
const signInCards = () => dusk.store.listCards('open').filter((card) => card.id.startsWith('auto-health:')).map((card) => card.title);
const rows = (source: string) => dusk.store.listTrackerItems().filter((item) => item.source === source).map((item) => item.issueKey).sort();
/** What a tool's row says that an earlier sign-in left at its company. */
const leftover = async (browser: Browser, id: string) =>
  (await browser.ask<ConnectorSetupResponse>('GET', '/api/connectors/setup')).body.services.find((service) => service.id === id)!.leftover;
/** A promise, and what ends it. */
function held() {
  let release!: () => void;
  const until = new Promise<void>((resolve) => { release = resolve; });
  return { until, release };
}
const ROBIN = { id: '66666666-6666-4666-8666-666666666666', name: 'Robin Okafor', email: 'robin@northwind.example' };

describe('a session is renewed without anyone noticing', () => {
  it('shortly before it ends, once for all that reads at that moment, and it outlives a restart', async () => {
    await start({ keep: true });
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    const { linear } = dusk.companies;
    dusk.pass(50 * MINUTE);
    await sync();
    expect(linear.count('POST /token')).toBe(1);

    dusk.pass(6 * MINUTE);
    const [, checked] = await Promise.all([sync(), browser.ask<{ ok: boolean }>('POST', '/api/connectors/linear/probe')]);
    expect(checked.body.ok).toBe(true);
    expect(linear.count('POST /token')).toBe(2);
    expect(linear.liveSessions).toHaveLength(1);
    expect(await browser.connector('linear')).toMatchObject({ status: 'connected', tokenExpiresAt: null });
    expect(signInCards()).toEqual([]);

    await dusk.restart();
    dusk.pass(2 * MINUTE);
    const asked = linear.calls.length;
    await sync();
    expect(linear.calls.length).toBeGreaterThan(asked);
    expect(linear.count('POST /token')).toBe(2);
    expect(rows('linear')).toEqual(['WEB-1', 'WEB-2']);
  });

  it('also when the service ended it early', async () => {
    await start();
    await new Browser(dusk).signIn('plane');
    dusk.companies.plane.sessions[0].endsAt = 0;
    dusk.pass(2 * MINUTE);
    await sync();
    expect(rows('plane')).toEqual(['WEB-1', 'WEB-2']);
    expect(dusk.companies.plane.count('POST /token')).toBe(2);
    expect(signInCards()).toEqual([]);
  });

  it('also while it closes: the new session is stored first, because the old one is gone', async () => {
    await start({ keep: true });
    await new Browser(dusk).signIn('plane');
    const { plane } = dusk.companies;
    const slow = held();
    plane.odd = { wait: (part) => (part === 'token' ? slow.until : undefined) };
    dusk.pass(61 * MINUTE);
    void dusk.sync.syncNow(false);
    await vi.waitFor(() => expect(plane.count('POST /token')).toBe(2));
    const restarted = dusk.restart();
    setTimeout(slow.release, 200);
    await restarted;
    plane.odd = {};
    plane.issues.pop();
    dusk.pass(2 * MINUTE);
    await sync();
    expect(rows('plane')).toEqual(['WEB-1']);
    expect(plane.count('POST /token')).toBe(2);
    expect(signInCards()).toEqual([]);
  });

  it.each(['at the next read', 'when Dusk stops'])('also while it cannot be written: reads go on, and it is written %s', async (when) => {
    await start({ keep: true });
    const browser = new Browser(dusk);
    await browser.signIn('plane');
    const { plane } = dusk.companies;
    const full = vi.spyOn(EncryptedTokenStore.prototype, 'setToken').mockImplementation(() => { throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }); });
    dusk.pass(61 * MINUTE);
    await sync();
    expect(rows('plane')).toEqual(['WEB-1', 'WEB-2']);
    expect(full).toHaveBeenCalled();
    dusk.pass(2 * MINUTE);
    plane.issues.pop();
    await sync();
    expect(rows('plane')).toEqual(['WEB-1']);
    expect(dusk.log()).toContain('the renewed session of plane could not be written and stays in memory: ENOSPC');
    // Not at every request: each try may take the computer seconds.
    const tries = full.mock.calls.length;
    await browser.ask('POST', '/api/connectors/plane/probe');
    expect(full.mock.calls.length).toBe(tries);

    full.mockRestore();
    if (when === 'at the next read') {
      dusk.pass(2 * MINUTE);
      await sync();
      vi.spyOn(EncryptedTokenStore.prototype, 'setToken').mockImplementation(() => { throw new Error('nothing is left to write'); });
    }
    await dusk.restart();
    plane.issues.length = 0;
    dusk.pass(2 * MINUTE);
    await sync();
    expect(rows('plane')).toEqual([]);
    // The one renewal: Plane takes each way to renew only once.
    expect(plane.count('POST /token')).toBe(2);
    expect(signInCards()).toEqual([]);
  });

  it('a service that does not answer for a while loses nothing and asks for nothing', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    await sync();
    dusk.companies.linear.odd = { status: { token: { status: 503 } } };
    // The renewal failed, and the session still has four minutes.
    dusk.pass(56 * MINUTE);
    await sync();
    expect(rows('linear')).toEqual(['WEB-1', 'WEB-2']);
    // Now it ended, and nobody can say whether it can be renewed.
    dusk.pass(6 * MINUTE);
    await sync();
    expect(rows('linear')).toEqual(['WEB-1', 'WEB-2']);
    expect(signInCards()).toEqual([]);
    expect((await browser.connector('linear')).status).toBe('connected');
    dusk.companies.linear.odd = {};
    dusk.pass(2 * MINUTE);
    dusk.companies.linear.issues.pop();
    await sync();
    expect(rows('linear')).toEqual(['WEB-1']);
  });

  it('a renewal is not tried again and again while the service is down', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    dusk.companies.linear.odd = { status: { token: { status: 503, headers: { 'retry-after': '600' } } } };
    dusk.pass(61 * MINUTE);
    for (let press = 0; press < 4; press++) await browser.ask('POST', '/api/connectors/linear/probe');
    expect(dusk.companies.linear.count('POST /token')).toBe(2);
    dusk.pass(11 * MINUTE);
    dusk.companies.linear.odd = {};
    expect((await browser.ask<{ ok: boolean }>('POST', '/api/connectors/linear/probe')).body.ok).toBe(true);
  });

  it('a renewal that has to wait holds the account from when its service said so, not from when the session ended', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    await sync();
    dusk.companies.linear.odd = { status: { token: { status: 429, headers: { 'retry-after': '2400' } } } };
    dusk.pass(56 * MINUTE);
    await sync();
    dusk.pass(6 * MINUTE);
    await sync();
    const { since, until } = JSON.parse(dusk.store.getMeta('account_reads_v1')!).linear.pause;
    expect(until - since).toBe(34 * MINUTE);
  });
});

describe('when a session cannot be renewed', () => {
  it.each(SIGN_IN_SERVICE_IDS)('%s: the row says so, one card asks, nothing it brought in is lost, and one press is enough', async (id) => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn(id);
    await sync();
    const cards = () => dusk.store.listCards('open').filter((card) => !card.id.startsWith('auto-health:')).map((card) => card.title).sort();
    const before = cards();
    expect(before.length).toBeGreaterThan(0);
    const board = async () => {
      await browser.ask('POST', '/api/workstreams/tracker/refresh');
      const { workstreams, signedOut = [] } = (await browser.ask<TrackerSnapshot>('GET', '/api/workstreams/tracker')).body;
      return { signedOut, issues: workstreams.flatMap(({ issues }) => issues.map(({ issueKey }) => issueKey)).sort() };
    };
    const isOnBoard = id === 'linear' || id === 'plane';
    const issues = isOnBoard ? ['WEB-1', 'WEB-2'] : [];
    expect(await board()).toEqual({ signedOut: [], issues });

    dusk.companies[id].endSessions();
    for (let round = 0; round < 3; round++) {
      dusk.pass(2 * MINUTE);
      await sync();
    }
    expect((await browser.connector(id)).status).toBe('expired');
    expect(signInCards()).toEqual([expect.stringMatching(/^Connect (Linear|Jira|Plane|GitLab) again$/)]);
    expect(cards()).toEqual(before);
    if (isOnBoard) expect(rows(id)).toEqual(issues);
    expect(await board()).toEqual({ signedOut: isOnBoard ? [id] : [], issues });

    expect((await browser.signIn(id)).page.body).toContain('is connected');
    await sync();
    expect((await browser.connector(id)).status).toBe('connected');
    expect(signInCards()).toEqual([]);
    expect(cards()).toEqual(before);
  });

  it('after a restart Workstreams has nothing of it left, and says so instead of naming no tracker', async () => {
    await start({ keep: true });
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    dusk.companies.linear.endSessions();
    dusk.pass(2 * MINUTE);
    await sync();
    await dusk.restart();
    const { body } = await browser.ask<TrackerSnapshot>('GET', '/api/workstreams/tracker');
    expect(body).toMatchObject({ configured: ['linear'], unavailable: ['linear'], signedOut: ['linear'], workstreams: [] });
  });

  it('a service that hands out no way to renew: the row knows the end beforehand and says it then', async () => {
    await start();
    dusk.companies.linear.odd = { noRenewal: true };
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    const row = await browser.connector('linear');
    expect(row.status).toBe('connected');
    expect(row.tokenExpiresAt).not.toBeNull();
    dusk.pass(61 * MINUTE);
    expect((await browser.connector('linear')).status).toBe('expired');
  });

  it('a renewal that brings more access is not kept', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    dusk.companies.linear.odd = { grants: 'read write' };
    dusk.pass(56 * MINUTE);
    await browser.ask('POST', '/api/connectors/linear/probe');
    expect((await browser.connector('linear')).status).toBe('expired');
    expect(dusk.companies.linear.liveSessions).toEqual([]);
  });

  it('the check in Settings says how it stands', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('gitlab');
    const check = async () => (await browser.ask<ConnectorProbeResponse>('POST', '/api/connectors/gitlab/probe')).body.probe;
    expect(await check()).toMatchObject({ ok: true, status: 'connected', summary: 'GitLab accepts this sign-in.' });
    dusk.companies.gitlab.odd = { forbidReads: true };
    expect(await check()).toMatchObject({ ok: false, status: 'error', needsReconnect: false, summary: 'GitLab lets this sign-in read only when a group you are in allows it.' });
    dusk.companies.gitlab.odd = { status: { tools: { status: 502 } } };
    expect(await check()).toMatchObject({ ok: false, status: 'error', summary: 'GitLab sent an answer that could not be read.' });
    dusk.companies.gitlab.odd = {};
    dusk.companies.gitlab.endSessions();
    expect(await check()).toMatchObject({ ok: false, status: 'expired', needsReconnect: true, summary: 'GitLab no longer accepts this sign-in. Sign in again in Settings, Connectors.' });
  });
});

describe('Disconnect', () => {
  it.each(['linear', 'jira', 'gitlab'] as const)('%s: Dusk\'s copy goes first, then the company ends the session', async (id) => {
    await start({ keep: true });
    const browser = new Browser(dusk);
    await browser.signIn(id);
    await sync();
    const [{ access, refresh }] = dusk.companies[id].liveSessions;
    const vault = path.join(dusk.dir, 'connectors');
    const kept = () => fs.readdirSync(vault).map((name) => fs.readFileSync(path.join(vault, name), 'utf8')).join('\n');
    expect(kept()).not.toMatch(new RegExp(`${access}|${refresh}`));
    let copy: string | undefined;
    dusk.companies[id].odd = { wait: async (part) => { if (part !== 'tools') copy ??= (await browser.connector(id)).status; } };
    expect((await browser.disconnect(id)).body).toMatchObject({ remoteRevoked: true, note: null });
    expect(copy).toBe('disconnected');
    expect(dusk.companies[id].liveSessions).toEqual([]);
    dusk.companies[id].calls.length = 0;
    dusk.pass(2 * MINUTE);
    await sync();
    expect(dusk.companies[id].calls).toEqual([]);
    expect(rows(id)).toEqual([]);
    expect(dusk.store.listCards('open')).toEqual([]);
    // The registration stays, so signing in again registers nothing.
    await browser.signIn(id);
    expect(dusk.companies[id].count('POST /register')).toBe(1);
  });

  it('a company that does not confirm it, or has no way to: the person reads what is left', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    dusk.companies.jira.odd = { status: { revoke: { status: 500 } } };
    expect((await browser.disconnect('jira')).body).toMatchObject({
      remoteRevoked: false,
      note: 'Dusk deleted its copy of this sign-in, but Atlassian did not say that it ended it. To be sure, remove Dusk at id.atlassian.com/manage-profile/apps.',
    });
    await browser.signIn('plane');
    expect((await browser.disconnect('plane')).body).toMatchObject({
      remoteRevoked: false,
      note: 'Dusk deleted this sign-in. Plane offers no way to end it there too. If you updated Dusk while you were signed in, its backups folder still holds a copy. Delete that copy to be sure.',
    });
    expect((await browser.connector('plane')).status).toBe('disconnected');
    // Said once. The row does not say it a second time.
    expect(await leftover(browser, 'plane')).toBeUndefined();
  });

  it.each([
    ['ended, and the person is told so', undefined, { remoteRevoked: true, note: null }],
    ['not ended, and the person is told so', { revoke: { status: 500 } }, { remoteRevoked: false, note: expect.stringContaining('did not say that it ended it') }],
  ] as const)('while a renewal is on its way: the session it brings is %s', async (_, status, told) => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    dusk.pass(56 * MINUTE);
    const renewal = held();
    const { jira } = dusk.companies;
    // The company answers in the order it was asked, so it renews the session and then hears of the Disconnect.
    jira.odd = { wait: (part) => (part === 'token' || part === 'revoke' ? renewal.until : undefined) };
    const check = browser.ask('POST', '/api/connectors/jira/probe');
    await vi.waitFor(() => expect(jira.count('POST /token')).toBe(2));
    const answer = browser.disconnect('jira');
    // Nothing waits for the company before Dusk's own copy is gone.
    await vi.waitFor(async () => expect((await browser.connector('jira')).status).toBe('disconnected'));
    jira.odd = { ...jira.odd, status };
    renewal.release();
    expect((await answer).body).toMatchObject(told);
    await check;
    expect(jira.sessions).toHaveLength(2);
    expect(jira.liveSessions).toHaveLength(status ? 1 : 0);
    expect((await browser.connector('jira')).status).toBe('disconnected');
    expect(signInCards()).toEqual([]);
  });

  it('while a renewal is on its way, and the company hears of the Disconnect first: it brings none', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    dusk.pass(56 * MINUTE);
    const renewal = held();
    const { jira } = dusk.companies;
    jira.odd = { wait: (part) => (part === 'token' ? renewal.until : undefined) };
    const check = browser.ask('POST', '/api/connectors/jira/probe');
    await vi.waitFor(() => expect(jira.count('POST /token')).toBe(2));
    const answer = browser.disconnect('jira');
    await vi.waitFor(() => expect(jira.liveSessions).toEqual([]));
    renewal.release();
    expect((await answer).body).toMatchObject({ remoteRevoked: true, note: null });
    await check;
    expect(jira.sessions).toHaveLength(1);
    expect((await browser.connector('jira')).status).toBe('disconnected');
    expect(signInCards()).toEqual([]);
  });
});

describe('an earlier session the company did not say it ended', () => {
  const WORDS = 'Dusk deleted its copy of your earlier sign-in, but Atlassian did not say that it ended it. To be sure, remove Dusk from that account at id.atlassian.com/manage-profile/apps.';

  it.each(['a key', 'another person'])('is told in the row after %s took its place, for a day at most', async (way) => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    dusk.companies.jira.odd = { status: { revoke: { status: 500 } } };
    if (way === 'a key') {
      const { body } = await browser.ask<{ service: { leftover?: string } }>('POST', '/api/connectors/jira/connect', {
        method: 'api_key', values: { apiKey: 'a-made-up-key', site: 'northwind.atlassian.net', email: 'dana@northwind.example' },
      });
      // At once, without another look at the list.
      expect(body.service.leftover).toBe(WORDS);
    } else {
      dusk.companies.jira.me = ROBIN;
      expect((await browser.signIn('jira')).page.body).toContain('Jira is connected');
    }
    expect((await browser.connector('jira')).status).toBe('connected');
    expect(await leftover(browser, 'jira')).toBe(WORDS);
    dusk.pass(23 * 60 * MINUTE);
    expect(await leftover(browser, 'jira')).toBe(WORDS);
    dusk.pass(2 * 60 * MINUTE);
    expect(await leftover(browser, 'jira')).toBeUndefined();
  });

  it.each(['a key', 'another person'])('Plane has no way to end one, so after %s took its place the row says where a copy may be', async (way) => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('plane');
    dusk.companies.plane.me = ROBIN;
    await (way === 'a key' ? browser.useKey('plane') : browser.signIn('plane'));
    expect(await leftover(browser, 'plane')).toBe(
      'Dusk deleted your earlier sign-in. Plane offers no way to end it there too. If you updated Dusk while you were signed in, its backups folder still holds a copy. Delete that copy to be sure.'
    );
  });

  it('says nothing when the company ended it, and nothing any more once the tool is disconnected', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    await browser.useKey('jira');
    expect(dusk.companies.jira.liveSessions).toEqual([]);
    expect(await leftover(browser, 'jira')).toBeUndefined();
    await browser.signIn('jira');
    dusk.companies.jira.odd = { status: { revoke: { status: 500 } } };
    await browser.useKey('jira');
    expect(await leftover(browser, 'jira')).toBe(WORDS);
    await browser.disconnect('jira');
    expect(await leftover(browser, 'jira')).toBeUndefined();
  });

  it('Dusk waits for it when it stops, and not for ever', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    const { jira } = dusk.companies;
    const ending = held();
    jira.odd = { wait: (part) => (part === 'revoke' ? ending.until : undefined) };
    void browser.useKey('jira');
    await vi.waitFor(() => expect(jira.count('POST /revoke')).toBeGreaterThan(0));
    let stopped = false;
    const stop = dusk.app.close().then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(stopped).toBe(false);
    ending.release();
    await stop;
    expect(jira.liveSessions).toEqual([]);

    const tokenStore = new EncryptedTokenStore({ vaultDir: null });
    const sessions = new SignInSessions({ fetch: () => new Promise(() => undefined), now: Date.now, services: SIGN_IN_SERVICES, connectorStore: new ConnectorStore(':memory:'), tokenStore });
    tokenStore.setToken({
      connectorId: 'jira', accessToken: 'a-made-up-session', refreshToken: null, tokenType: 'Bearer', scope: '', scopes: [], expiresAt: null, obtainedAt: '', accountLabel: null, authMode: 'remote_oauth',
      signIn: { resource: '', issuer: '', tokenUrl: 'https://atlassian.com/token', revokeUrl: 'https://atlassian.com/revoke', clientId: 'a', clientSecret: null, clientMethod: 'none', accessEndsAt: null, accountId: null, facts: {} },
    } satisfies SignInToken);
    tokenStore.deleteToken('jira');
    const began = performance.now();
    await sessions.close(50);
    expect(performance.now() - began).toBeLessThan(1_000);
  });
});

describe('a company that ends every session of a person with one of them', () => {
  it('a renewal that comes in after the same person signed in again takes nothing from the new sign-in', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    const { linear } = dusk.companies;
    const since = (await browser.connector('linear')).connectedAt;
    dusk.pass(56 * MINUTE);
    const { openPath } = await browser.panel('linear');
    const back = await browser.press(openPath);
    const renewal = held();
    let tokens = 0;
    linear.odd = {
      endsAll: true,
      wait: async (part) => {
        // First the new sign-in's session, then the renewal. Linear ends sessions at this address too.
        if (part !== 'token' || ++tokens > 2) return;
        if (tokens === 2) return renewal.until;
        // While the new sign-in gets its session, something reads with the one before.
        void browser.ask('POST', '/api/connectors/linear/probe');
        await vi.waitFor(() => expect(tokens).toBe(2));
      },
    };
    const page = browser.visit(back, 'cross-site');
    await vi.waitFor(async () => expect((await browser.connector('linear')).connectedAt).not.toBe(since));
    renewal.release();
    expect((await page).body).toContain('Linear is connected');
    dusk.pass(2 * MINUTE);
    linear.issues.pop();
    await sync();
    expect(rows('linear')).toEqual(['WEB-1']);
    expect((await browser.connector('linear')).status).toBe('connected');
    expect(signInCards()).toEqual([]);
  });

  it('a second sign-in that fails takes nothing from the first', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    const { linear } = dusk.companies;
    linear.odd = { endsAll: true, grant: { scope: 'read write' } };
    expect((await browser.signIn('linear')).page.body).toContain('Linear gave more access than Dusk asked for');
    linear.odd = {};
    dusk.pass(2 * MINUTE);
    linear.issues.pop();
    await sync();
    expect(rows('linear')).toEqual(['WEB-1']);
    expect(signInCards()).toEqual([]);
  });

  it('a new sign-in waits until the one before it has ended', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    const { jira } = dusk.companies;
    const { openPath } = await browser.panel('jira');
    const ending = held();
    jira.odd = { endsAll: true, wait: (part) => (part === 'revoke' ? ending.until : undefined) };
    const answer = browser.disconnect('jira');
    await vi.waitFor(() => expect(jira.count('POST /revoke')).toBeGreaterThan(0));
    const page = browser.visit(await browser.press(openPath), 'cross-site');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(jira.count('POST /token')).toBe(1);
    ending.release();
    expect((await answer).body).toMatchObject({ remoteRevoked: true });
    expect((await page).body).toContain('Jira is connected');
    expect(jira.liveSessions).toHaveLength(1);
  });
});

describe('a sign-in that could not be saved', () => {
  it('is not made at the company either', async () => {
    await start({ keep: true });
    const browser = new Browser(dusk);
    const { attempt, openPath } = await browser.panel('linear');
    const back = await browser.press(openPath);
    fs.writeFileSync(path.join(dusk.dir, 'connectors', 'connectors.vault.enc'), '{}');
    await browser.visit(back, 'cross-site');
    expect(await browser.status('linear', attempt)).toMatchObject({ state: 'failed', message: expect.stringContaining('could not save the sign-in') });
    expect(dusk.companies.linear.count('POST /token')).toBe(0);
    expect(dusk.companies.linear.liveSessions).toEqual([]);
  });
});

describe('one way in at a time', () => {
  it('a key in place of a sign-in ends its session, and a sign-in in place of a key is used from then on', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    await sync();
    expect((await browser.useKey('linear')).status).toBe(200);
    await vi.waitFor(() => expect(dusk.companies.linear.liveSessions).toEqual([]));
    dusk.keyed.length = 0;
    await sync();
    expect(dusk.keyed).toContain('api.linear.app');

    await browser.signIn('linear');
    dusk.keyed.length = 0;
    dusk.companies.linear.calls.length = 0;
    dusk.pass(2 * MINUTE);
    await sync();
    expect(dusk.keyed).toEqual([]);
    expect(dusk.companies.linear.calls.length).toBeGreaterThan(0);
    expect(rows('linear')).toEqual(['WEB-1', 'WEB-2']);
  });

  it('a key in the settings file gives way to a sign-in, and stays out of use after a Disconnect', async () => {
    await start();
    fs.writeFileSync(path.join(dusk.dir, 'linear.env'), 'LINEAR_API_KEY=a-made-up-key\n');
    const browser = new Browser(dusk);
    await sync();
    expect(dusk.keyed).toContain('api.linear.app');
    await browser.signIn('linear');
    dusk.keyed.length = 0;
    await sync();
    expect(dusk.keyed).toEqual([]);
    expect(rows('linear')).toEqual(['WEB-1', 'WEB-2']);
    await browser.disconnect('linear');
    await sync();
    expect(dusk.keyed).toEqual([]);
    expect(rows('linear')).toEqual([]);
  });

  it('the same person again leaves the older session to run out, another person ends it', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    await browser.signIn('jira');
    // Some companies end every session of a person with one of them.
    expect(dusk.companies.jira.count('POST /revoke')).toBe(0);
    expect(dusk.companies.jira.liveSessions).toHaveLength(2);
    dusk.companies.jira.me = ROBIN;
    await browser.signIn('jira');
    await vi.waitFor(() => expect(dusk.companies.jira.liveSessions).toHaveLength(2));
    expect((await browser.connector('jira')).accountLabel).toBe('Robin Okafor, northwind');
    expect(dusk.companies.jira.liveSessions.at(-1)).toBe(dusk.companies.jira.sessions.at(-1));
  });
});
