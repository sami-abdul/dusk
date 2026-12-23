import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SignInStatus } from '@dusk/shared/types';
import { SIGN_IN_SERVICE_IDS } from '../connectors/sign-in/services.js';
import { pressOnPage } from './fake-company.js';
import { Browser, HERE, PORT, REMOTE, startSignInApp, words, type SignInApp } from './sign-in-app.js';

const TOKEN = 'a-made-up-access-token';

let dusk: SignInApp;
const start = async (options?: Parameters<typeof startSignInApp>[0]) => (dusk = await startSignInApp(options));
afterEach(() => dusk.close());

const NAMES = { linear: 'Linear', jira: 'Jira', plane: 'Plane', gitlab: 'GitLab' };
const ACCOUNTS = { linear: 'Dana Reyes, Northwind', jira: 'Dana Reyes, northwind', plane: 'Dana Reyes, Northwind', gitlab: 'Dana Reyes' };

describe('one press on the computer Dusk runs on', () => {
  it.each(SIGN_IN_SERVICE_IDS)('%s: press, agree, come back, connected', async (id) => {
    await start();
    const browser = new Browser(dusk);
    const panel = await browser.panel(id);
    expect(panel.status).toEqual({ state: 'ready', back: 'here', account: null, message: null });
    // Opening the panel asks nobody.
    expect(dusk.companies[id].asked).toEqual([]);

    const back = await browser.press(panel.openPath);
    expect(back.startsWith(`${HERE}/api/connectors/${id}/sign-in/return?`)).toBe(true);
    expect((await browser.status(id, panel.attempt)).state).toBe('waiting');

    const page = await browser.visit(back, 'cross-site');
    expect(page.statusCode).toBe(200);
    expect(words(page.body)).toBe(`${NAMES[id]} is connected You are signed in as ${ACCOUNTS[id]}. You can close this tab and go back to Dusk.`);
    expect(await browser.status(id, panel.attempt)).toEqual({ state: 'connected', back: 'here', account: ACCOUNTS[id], message: null });
    expect(await browser.connector(id)).toMatchObject({ status: 'connected', accountLabel: ACCOUNTS[id], authMode: 'remote_oauth', tokenExpiresAt: null });
    expect(dusk.companies[id].liveSessions).toHaveLength(1);
  });

  it.each(['localhost', '127.0.0.1'])('comes back to %s when Dusk is open there, with one registration for both', async (host) => {
    await start();
    const browser = new Browser(dusk, `http://${host}:${PORT}`);
    const back = await browser.press((await browser.panel('jira')).openPath);
    expect(new URL(back).host).toBe(`${host}:${PORT}`);
    expect((await browser.visit(back, 'cross-site')).body).toContain('Jira is connected');

    const other = new Browser(dusk, host === 'localhost' ? HERE : `http://localhost:${PORT}`);
    await other.press((await other.panel('jira')).openPath);
    expect(dusk.companies.jira.count('POST /register')).toBe(1);
  });

  it('registers once and asks only for reading', async () => {
    await start();
    const browser = new Browser(dusk);
    for (let round = 0; round < 3; round++) {
      const panel = await browser.panel('linear');
      const opened = await browser.visit(panel.openPath, 'same-origin');
      const { searchParams } = new URL(opened.headers.location as string);
      expect(searchParams.get('scope')).toBe('read');
      expect(searchParams.get('resource')).toBe(dusk.companies.linear.resource);
      expect(searchParams.get('code_challenge_method')).toBe('S256');
      await browser.visit(await pressOnPage(opened.headers.location as string), 'cross-site');
    }
    expect(dusk.companies.linear.count('POST /register')).toBe(1);
    expect([...dusk.companies.linear.apps.values()]).toEqual([expect.objectContaining({ name: 'Dusk' })]);
  });
});

describe('Dusk open from another device', () => {
  it.each(['linear', 'gitlab'] as const)('%s comes back to the https address by itself', async (id) => {
    await start();
    const phone = new Browser(dusk, REMOTE);
    const panel = await phone.panel(id);
    expect(panel.status.back).toBe('here');
    const back = await phone.press(panel.openPath);
    expect(back.startsWith(`${REMOTE}/api/connectors/${id}/sign-in/return?`)).toBe(true);
    expect((await phone.visit(back, 'cross-site')).body).toContain(`${NAMES[id]} is connected`);
    expect((await phone.status(id, panel.attempt)).state).toBe('connected');
  });

  it.each(['jira', 'plane'] as const)('%s says beforehand that the last page will not open, and takes its address', async (id) => {
    await start();
    const phone = new Browser(dusk, REMOTE);
    const panel = await phone.panel(id);
    expect(panel.status.back).toBe('paste');
    const back = await phone.press(panel.openPath);
    expect(back.startsWith(`${HERE}/api/connectors/${id}/sign-in/return?`)).toBe(true);
    // The phone cannot open that address, so its owner copies it. Browsers hide `http://` in what is copied.
    const { status, body } = await phone.paste(id, panel.attempt, `  ${back.replace('http://', '')}\n`);
    expect(status).toBe(200);
    expect(body).toEqual({ state: 'connected', back: 'paste', account: ACCOUNTS[id], message: null });
    expect((await phone.connector(id)).status).toBe('connected');
  });

  it('a company that turns the https address down still works, with one page of words in between', async () => {
    await start();
    dusk.companies.linear.odd = { noHttpsReturn: true };
    const phone = new Browser(dusk, REMOTE);
    const panel = await phone.panel('linear');
    expect(panel.status.back).toBe('here');
    const opened = await phone.visit(panel.openPath, 'same-origin');
    expect(opened.statusCode).toBe(200);
    expect(words(opened.body)).toBe("One more step on this device Sign in on Linear's page and agree. The page after that does not open here. That is expected. Copy its address and paste it into Dusk, under Linear. Go to Linear");
    expect((await phone.status('linear', panel.attempt)).back).toBe('paste');
    const address = /href="([^"]+)"/.exec(opened.body)![1].replaceAll('&amp;', '&');
    const back = await pressOnPage(address);
    const { body } = await phone.paste('linear', panel.attempt, back);
    expect(body.state).toBe('connected');
    // Known from now on, so the next panel says it before the press.
    expect((await phone.panel('linear')).status.back).toBe('paste');
  });

  it('the link works in a browser that holds no session, and the way back finishes there', async () => {
    await start({ apiToken: TOKEN });
    const panel = new Browser(dusk, REMOTE, { authorization: `Bearer ${TOKEN}` });
    const { attempt, openPath } = await panel.panel('gitlab');
    const other = new Browser(dusk, REMOTE);
    const back = await other.press(openPath);
    expect((await other.visit(back, 'cross-site')).body).toContain('GitLab is connected');
    expect((await panel.status('gitlab', attempt)).state).toBe('connected');
    // Everything else about sign-ins needs the session.
    expect((await other.ask('GET', `/api/connectors/gitlab/sign-in/${attempt}`)).status).toBe(401);
    expect((await other.ask('POST', '/api/connectors/gitlab/sign-in', { origin: REMOTE })).status).toBe(401);
    expect((await other.ask('POST', `/api/connectors/gitlab/sign-in/${attempt}/return`, { address: back })).status).toBe(401);
  });
});

describe('only the browser that went there finishes the sign-in', () => {
  it('another browser gets no account in, and the address it shows works where the button was pressed', async () => {
    await start();
    const browser = new Browser(dusk);
    const panel = await browser.panel('jira');
    const back = await browser.press(panel.openPath);
    const other = await new Browser(dusk).visit(back, 'cross-site');
    expect(other.statusCode).toBe(409);
    expect(words(other.body)).toBe('One more step Copy the address of this page and paste it into Dusk, under Jira. Do that where you pressed “Sign in with Jira”. Copy the address');
    expect((await browser.status('jira', panel.attempt)).state).toBe('waiting');
    expect(dusk.companies.jira.count('POST /token')).toBe(0);
    const { body } = await browser.paste('jira', panel.attempt, back);
    expect(body.state).toBe('connected');
  });

  it('a made-up state, a missing one and a service without a sign-in change nothing', async () => {
    await start();
    const browser = new Browser(dusk);
    const panel = await browser.panel('linear');
    await browser.press(panel.openPath);
    expect((await browser.visit('/api/connectors/linear/sign-in/return?code=x&state=y', 'cross-site')).statusCode).toBe(410);
    expect((await browser.visit('/api/connectors/linear/sign-in/return', 'cross-site')).statusCode).toBe(400);
    expect((await browser.visit('/api/connectors/slack/sign-in/return?code=x&state=y', 'cross-site')).statusCode).toBe(404);
    expect((await browser.ask('POST', '/api/connectors/slack/sign-in', { origin: HERE })).status).toBe(404);
    expect((await browser.visit('/api/connectors/linear/sign-in/open?ticket=guess')).statusCode).toBe(410);
    expect((await browser.status('linear', panel.attempt)).state).toBe('waiting');
    expect(dusk.companies.linear.count('POST /token')).toBe(0);
  });

  it('a state sent twice, or in a list, is no state', async () => {
    await start();
    const browser = new Browser(dusk);
    const panel = await browser.panel('linear');
    const back = await browser.press(panel.openPath);
    const { searchParams } = new URL(back);
    const twice = `${back}&state=${searchParams.get('state')}`;
    expect((await browser.visit(twice, 'cross-site')).statusCode).toBe(400);
    expect((await browser.status('linear', panel.attempt)).state).toBe('waiting');
  });

  it('a page of another site opens nothing here, and only a real visit to the way back is let through', async () => {
    await start();
    const browser = new Browser(dusk);
    const panel = await browser.panel('linear');
    expect((await browser.visit(panel.openPath, 'cross-site')).statusCode).toBe(403);
    const back = await browser.press(panel.openPath);
    const url = new URL(back);
    const quiet = await dusk.app.inject({ method: 'GET', url: url.pathname + url.search, headers: { host: url.host, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' } });
    expect(quiet.statusCode).toBe(403);
    expect((await browser.status('linear', panel.attempt)).state).toBe('waiting');
  });

  it('a browser that loads the link ahead of a press starts nothing', async () => {
    await start();
    const browser = new Browser(dusk);
    const panel = await browser.panel('linear');
    const ahead = await browser.visit(panel.openPath, 'same-origin', { 'sec-purpose': 'prefetch;prerender' });
    expect(ahead.statusCode).toBe(204);
    expect(dusk.companies.linear.asked).toEqual([]);
    expect((await browser.status('linear', panel.attempt)).state).toBe('ready');
  });

  it('only an address Dusk is open at can start one', async () => {
    await start();
    const { status, body } = await new Browser(dusk).ask<{ error: string }>('POST', '/api/connectors/linear/sign-in', { origin: 'https://evil.example' });
    expect(status).toBe(400);
    expect(body.error).toBe('Open this page at the address you use for it, and try again.');
  });
});

describe('nothing secret leaves the sign-in', () => {
  it('no code, state, session or registration secret is in a page, an answer or the log', async () => {
    await start();
    const browser = new Browser(dusk);
    const seen: string[] = [];
    for (const id of SIGN_IN_SERVICE_IDS) {
      const panel = await browser.panel(id);
      const opened = await browser.visit(panel.openPath, 'same-origin');
      const back = await pressOnPage(opened.headers.location as string);
      const page = await browser.visit(back, 'cross-site');
      const { searchParams } = new URL(back);
      const secrets = [
        searchParams.get('code')!, searchParams.get('state')!,
        ...dusk.companies[id].sessions.flatMap((session) => [session.access, session.refresh ?? session.access]),
        ...[...dusk.companies[id].apps.values()].flatMap((one) => one.secret ?? []),
      ];
      seen.push(page.body, JSON.stringify(await browser.status(id, panel.attempt)), JSON.stringify((await browser.ask('GET', '/api/connectors')).body), JSON.stringify((await browser.ask('GET', '/api/connectors/health')).body), dusk.log());
      for (const secret of secrets) for (const text of seen) expect(text.includes(secret)).toBe(false);
      expect(page.headers['referrer-policy']).toBe('no-referrer');
      expect(page.headers['cache-control']).toBe('no-store');
      expect(String(page.headers['content-security-policy'])).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
    }
  });

  it('a failure inside Dusk names neither the address nor the reason', async () => {
    await start();
    const browser = new Browser(dusk);
    const panel = await browser.panel('linear');
    vi.spyOn(crypto, 'randomBytes').mockImplementation((() => { throw new Error(`secret in ${panel.openPath}`); }) as never);
    const res = await browser.visit(panel.openPath, 'same-origin').finally(() => vi.mocked(crypto.randomBytes).mockRestore());
    expect(res.statusCode).toBe(500);
    expect(dusk.log()).not.toContain('ticket');
    expect(res.body).not.toContain('secret');
  });
});
