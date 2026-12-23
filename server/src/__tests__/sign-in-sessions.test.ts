import fs from 'node:fs';
import path from 'node:path';
import type { ConnectorProbeResponse, TrackerSnapshot } from '@dusk/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGN_IN_SERVICE_IDS } from '../connectors/sign-in/services.js';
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
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => { answer = resolve; });
    plane.odd = { wait: (part) => (part === 'token' ? slow : undefined) };
    dusk.pass(61 * MINUTE);
    void dusk.sync.syncNow(false);
    await vi.waitFor(() => expect(plane.count('POST /token')).toBe(2));
    const restarted = dusk.restart();
    setTimeout(answer, 200);
    await restarted;
    plane.odd = {};
    plane.issues.pop();
    dusk.pass(2 * MINUTE);
    await sync();
    expect(rows('plane')).toEqual(['WEB-1']);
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
    expect(signInCards()).toEqual([expect.stringMatching(/^Sign in to (Linear|Jira|Plane|GitLab)/)]);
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
    expect(await check()).toMatchObject({ ok: false, status: 'error', summary: 'GitLab did not answer.' });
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
      remoteRevoked: false, note: 'Dusk deleted this sign-in. That was the only copy, so there is nothing to remove at Plane.',
    });
    expect((await browser.connector('plane')).status).toBe('disconnected');
  });

  it('while a renewal is on its way: the new session is ended and nothing comes back', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    dusk.pass(56 * MINUTE);
    let gone = false;
    dusk.companies.jira.odd = {
      wait: async (part) => {
        if (part !== 'token' || gone) return;
        gone = true;
        await browser.disconnect('jira');
      },
    };
    await browser.ask('POST', '/api/connectors/jira/probe');
    expect(gone).toBe(true);
    expect((await browser.connector('jira')).status).toBe('disconnected');
    expect(dusk.companies.jira.liveSessions).toEqual([]);
    expect(signInCards()).toEqual([]);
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
    dusk.companies.jira.me = { id: '66666666-6666-4666-8666-666666666666', name: 'Robin Okafor', email: 'robin@northwind.example' };
    await browser.signIn('jira');
    await vi.waitFor(() => expect(dusk.companies.jira.liveSessions).toHaveLength(2));
    expect((await browser.connector('jira')).accountLabel).toBe('Robin Okafor, northwind');
    expect(dusk.companies.jira.liveSessions.at(-1)).toBe(dusk.companies.jira.sessions.at(-1));
  });
});
