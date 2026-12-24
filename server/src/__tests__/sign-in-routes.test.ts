import crypto from 'node:crypto';
import type { AccessState } from '@dusk/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGNED_OUT_UNSAVED } from '../access/asker.js';
import { SIGN_IN_SERVICE_IDS, type SignInServiceId } from '../connectors/sign-in/services.js';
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

  it.each(['invalid_redirect_uri', 'invalid_client_metadata'])('a company that takes one return address and refuses two with %s', async (reason) => {
    await start();
    dusk.companies.plane.odd = { oneReturn: reason };
    expect((await new Browser(dusk).signIn('plane')).page.body).toContain('Plane is connected');
    expect([...dusk.companies.plane.apps.values()].map((app) => app.redirects)).toEqual([[`${HERE}/api/connectors/plane/sign-in/return`]]);
  });

  it('a second sign-in after a Disconnect is news to an open Dusk again, and a last page loaded again is not', async () => {
    await start();
    const browser = new Browser(dusk);
    const news: string[] = [];
    for (let round = 0; round < 2; round++) {
      const back = await browser.press((await browser.panel('linear')).openPath);
      const [first, again] = [await browser.visit(back, 'cross-site'), await browser.visit(back)].map(({ body }) => /"nonce":"([^"]+)"/.exec(body)![1]);
      expect(again).toBe(first);
      news.push(first);
      await browser.disconnect('linear');
    }
    expect(new Set(news).size).toBe(2);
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

  it('a phone that threw the page away meanwhile goes on with the same sign-in', async () => {
    await start();
    const phone = new Browser(dusk, REMOTE);
    const first = await phone.panel('jira');
    const back = await phone.press(first.openPath);
    dusk.pass(3 * 60_000);
    const again = await phone.panel('jira');
    expect(again).toMatchObject({ attempt: first.attempt, openPath: first.openPath, status: { state: 'waiting', back: 'paste' } });
    // Another address of Dusk, or another tool, has a sign-in of its own.
    expect((await new Browser(dusk).panel('jira')).attempt).not.toBe(first.attempt);
    expect((await phone.panel('plane')).attempt).not.toBe(first.attempt);
    expect((await phone.paste('jira', again.attempt, back)).body).toMatchObject({ state: 'connected', account: ACCOUNTS.jira });
    // That one is over, so the next panel starts from the beginning.
    const next = await phone.panel('jira');
    expect(next.attempt).not.toBe(first.attempt);
    expect(next.status).toEqual({ state: 'ready', back: 'paste', account: null, message: null });
  });

  it('a company that turns the https address down still works, with one page of words in between', async () => {
    await start();
    dusk.companies.linear.odd = { noHttpsReturn: true };
    const phone = new Browser(dusk, REMOTE);
    const panel = await phone.panel('linear');
    expect(panel.status.back).toBe('here');
    const opened = await phone.visit(panel.openPath, 'same-origin');
    expect(opened.statusCode).toBe(200);
    expect(words(opened.body)).toBe("One more step on this device Sign in on Linear's page and agree. The page after that does not open here. That is expected. Copy its address and paste it into Dusk, under Linear. That address is for Dusk alone. Give it to nobody else. Go to Linear");
    expect((await phone.status('linear', panel.attempt)).back).toBe('paste');
    const address = /href="([^"]+)"/.exec(opened.body)![1].replaceAll('&amp;', '&');
    const back = await pressOnPage(address);
    const { body } = await phone.paste('linear', panel.attempt, back);
    expect(body.state).toBe('connected');
    // Known from now on, so the next panel says it before the press.
    expect((await phone.panel('linear')).status.back).toBe('paste');
  });

  it('also when the company gives another reason than the standard for turning the address down', async () => {
    await start();
    dusk.companies.linear.odd = { noHttpsReturn: 'invalid_client_metadata' };
    const phone = new Browser(dusk, REMOTE);
    const panel = await phone.panel('linear');
    expect(words((await phone.visit(panel.openPath, 'same-origin')).body)).toMatch(/^One more step on this device/);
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

  /** A phone that is signed in to Dusk with the token, and what signs it out in Settings. */
  async function phoneIn() {
    const headers = { authorization: `Bearer ${TOKEN}` };
    const phone = new Browser(dusk, REMOTE);
    await phone.ask('POST', '/api/auth/session', { typed: TOKEN });
    const signOut = async () => {
      const { signIns } = (await dusk.app.inject({ url: '/api/access', headers })).json() as AccessState;
      await dusk.app.inject({ method: 'DELETE', url: `/api/access/sign-ins/${signIns[0].id}`, headers });
    };
    return { phone, signOut };
  }

  it('ends when a phone is signed out of Dusk, because its link and the way back ask for no session', async () => {
    await start({ apiToken: TOKEN });
    const { phone, signOut } = await phoneIn();
    const { openPath } = await phone.panel('linear');
    const back = await phone.press((await phone.panel('gitlab')).openPath);
    await signOut();
    expect((await phone.visit(openPath, 'same-origin')).statusCode).toBe(410);
    expect((await phone.visit(back, 'cross-site')).statusCode).toBe(410);
    expect(dusk.companies.gitlab.count('POST /token')).toBe(0);
  });

  it('connects nothing for a phone that is signed out while its sign-in finishes, and leaves it no link that works', async () => {
    await start({ apiToken: TOKEN });
    const { phone, signOut } = await phoneIn();
    const { gitlab } = dusk.companies;
    const { openPath } = await phone.panel('gitlab');
    const back = await phone.press(openPath);
    const computer = new Browser(dusk, HERE, { authorization: `Bearer ${TOKEN}` });
    const { attempt, openPath: second } = await computer.panel('gitlab');
    const secondBack = await computer.press(second);
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    gitlab.odd = { wait: (part) => (part === 'token' ? answered : undefined) };
    const page = phone.visit(back, 'cross-site');
    await vi.waitFor(() => expect(gitlab.count('POST /token')).toBe(1));
    // One more came back meanwhile and waits for the first.
    const waiting = computer.visit(secondBack, 'cross-site');
    await vi.waitFor(async () => expect((await computer.status('gitlab', attempt)).state).toBe('finishing'));
    await signOut();
    answer();
    const { body } = await page;
    expect(body).toContain('A browser was signed out of Dusk while you signed in, so nothing was connected.');
    expect(body).not.toContain('Try again');
    expect((await phone.visit(openPath, 'same-origin')).statusCode).toBe(410);
    // GitLab hears that the session it made is not used, and makes none for the second.
    expect(gitlab.count('POST /revoke')).toBeGreaterThan(0);
    expect((await waiting).body).toContain('A browser was signed out of Dusk');
    expect(gitlab.count('POST /token')).toBe(1);
    const { phone: other } = await phoneIn();
    expect((await other.connector('gitlab')).status).toBe('disconnected');
    gitlab.odd = {};
    await other.signIn('gitlab');
    expect((await other.connector('gitlab')).status).toBe('connected');
  });

  it('a link that a phone opened leads nowhere when the phone is signed out before the way is found', async () => {
    await start({ apiToken: TOKEN });
    const { phone, signOut } = await phoneIn();
    const { openPath } = await phone.panel('linear');
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => { answer = resolve; });
    const asked = vi.fn();
    dusk.companies.linear.odd = { wait: (part) => (part === 'resource' ? (asked(), slow) : undefined) };
    const opening = phone.visit(openPath, 'same-origin');
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await signOut();
    answer();
    expect((await opening).statusCode).toBe(410);
  });

  it('nor is a key stored for a phone that is signed out while the company checks it', async () => {
    let answer!: () => void;
    await start({ apiToken: TOKEN, keyChecked: new Promise<void>((resolve) => { answer = resolve; }) });
    const { phone, signOut } = await phoneIn();
    const connecting = phone.useKey('linear');
    await vi.waitFor(() => expect(dusk.keyed).toHaveLength(1));
    await signOut();
    answer();
    expect(await connecting).toEqual({ status: 409, body: { error: SIGNED_OUT_UNSAVED } });
    const { phone: other } = await phoneIn();
    expect((await other.connector('linear')).status).toBe('disconnected');
    expect((await other.useKey('linear')).status).toBe(200);
    expect((await other.connector('linear')).status).toBe('connected');
  });

  it("without a token, somebody else's device on the same tailnet gets no link, and the two pages do nothing for it", async () => {
    await start();
    const phone = new Browser(dusk, REMOTE);
    const { attempt, openPath } = await phone.panel('gitlab');
    const back = await phone.press(openPath);
    const stranger = new Browser(dusk, REMOTE, { 'x-forwarded-for': '100.64.0.3' });
    expect((await stranger.ask('POST', '/api/connectors/gitlab/sign-in', { origin: REMOTE })).status).toBe(401);
    expect((await stranger.visit('/api/connectors/gitlab/sign-in/open?ticket=guess')).statusCode).toBe(410);
    expect((await stranger.visit(back, 'cross-site')).statusCode).toBe(409);
    expect((await phone.status('gitlab', attempt)).state).toBe('waiting');
    expect((await phone.visit(back, 'cross-site')).body).toContain('GitLab is connected');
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
    expect(words(other.body)).toBe('One more step Copy the address of this page and paste it into Dusk, under Jira. Do that where you pressed “Sign in with Jira”. That address is for Dusk alone. Give it to nobody else. Copy the address');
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

describe('when it does not work, the person reads why and what to press', () => {
  /** Presses, answers on the company's page and comes back. Returns the words of the last page and what the panel says. */
  async function tryOnce(browser: Browser, id: SignInServiceId, agree = true) {
    const { attempt, openPath } = await browser.panel(id);
    const page = await browser.visit(await browser.press(openPath, agree), 'cross-site');
    const status = await browser.status(id, attempt);
    // The page and the panel never say two things.
    if (status.message) expect(words(page.body)).toBe(`${NAMES[id]} is not connected ${status.message} Try again`);
    return { page, status, attempt, openPath };
  }

  it('said no: nothing changes, and the page itself offers another try', async () => {
    await start();
    const browser = new Browser(dusk);
    const { page, status, attempt } = await tryOnce(browser, 'linear', false);
    expect(status).toEqual({ state: 'failed', back: 'here', account: null, message: "You said no on Linear's page, so nothing was connected." });
    expect((await browser.connector('linear')).status).toBe('disconnected');
    const again = /href="([^"]+)"/.exec(page.body)![1].replaceAll('&amp;', '&');
    expect((await browser.visit(await browser.press(again), 'cross-site')).body).toContain('Linear is connected');
    expect((await browser.status('linear', attempt)).state).toBe('connected');
  });

  it.each([
    ['another issuer', 'linear', 'https://evil.example'],
    ['no issuer from a company that always names itself', 'linear', null],
    ['another issuer from a company that never promised one', 'jira', 'https://evil.example'],
  ] as const)('%s in the way back: the code is not sent anywhere', async (_, id, returnIssuer) => {
    await start();
    dusk.companies[id].odd = { returnIssuer };
    const { status } = await tryOnce(new Browser(dusk), id);
    expect(status.state).toBe('failed');
    expect(status.message).toMatch(/sent an answer Dusk does not understand, so nothing was connected/);
    expect(dusk.companies[id].count('POST /token')).toBe(0);
  });

  it.each([
    ['server_error', 'GitLab did not answer. Try again in a moment.'],
    ['temporarily_unavailable', 'GitLab did not answer. Try again in a moment.'],
    ['unauthorized_client', 'GitLab did not recognise Dusk. Press the button again.'],
    ['<b>made up</b>', 'GitLab sent an answer Dusk does not understand, so nothing was connected. Try again, or use a key.'],
    ['constructor', 'GitLab sent an answer Dusk does not understand, so nothing was connected. Try again, or use a key.'],
  ])('the company comes back with %s', async (error, message) => {
    await start();
    const browser = new Browser(dusk);
    const { attempt, openPath } = await browser.panel('gitlab');
    const back = new URL(await browser.press(openPath));
    back.searchParams.delete('code');
    back.searchParams.set('error', error);
    back.searchParams.set('error_description', 'words from outside');
    const page = await browser.visit(back.href, 'cross-site');
    expect((await browser.status('gitlab', attempt)).message).toBe(message);
    expect(page.body).toContain(message);
    expect(page.body).not.toMatch(/made up|words from outside/);
  });

  it.each([
    ['is down', 'resource', { status: { resource: { status: 503 } } }, 'did not answer. Try again in a moment.'],
    ['asks to wait', 'register', { status: { register: { status: 429, headers: { 'retry-after': '120' } } } }, 'asks to wait a little. Try again in a few minutes.'],
    ['sends an endless answer', 'issuer', { flood: ['issuer'] }, 'sent an answer Dusk does not understand, so nothing was connected. Try again, or use a key.'],
    ['names another place for its codes', 'issuer', { issuer: { token_endpoint: 'https://evil.example/token' } }, 'sent an answer Dusk does not understand, so nothing was connected. Try again, or use a key.'],
  ] as const)('the company %s: the tab that opened says so, and works once the trouble is over', async (_, part, odd, rest) => {
    await start();
    const browser = new Browser(dusk);
    dusk.companies.linear.odd = odd as never;
    const { attempt, openPath } = await browser.panel('linear');
    const opened = await browser.visit(openPath, 'same-origin');
    expect(opened.statusCode).toBe(200);
    expect(words(opened.body)).toBe(`Linear is not connected Linear ${rest} Try again`);
    expect(await browser.status('linear', attempt)).toMatchObject({ state: 'failed', message: `Linear ${rest}` });
    expect(dusk.companies.linear.asked.at(-1)).toMatch(new RegExp(` /${part}$`));
    dusk.companies.linear.odd = {};
    expect((await browser.visit(await browser.press(openPath), 'cross-site')).body).toContain('Linear is connected');
  });

  it('a trip that took longer than a quarter of an hour is over, and the same button starts another', async () => {
    await start();
    const browser = new Browser(dusk);
    const { attempt, openPath } = await browser.panel('jira');
    const back = await browser.press(openPath);
    dusk.pass(16 * 60_000);
    const page = await browser.visit(back, 'cross-site');
    expect(page.statusCode).toBe(410);
    expect(words(page.body)).toBe('This sign-in cannot be finished here Go back to Dusk and press “Sign in with Jira” again. If you pressed it on another device, copy the address of this page and paste it into Dusk there. That address is for Dusk alone. Give it to nobody else. Copy the address');
    expect(dusk.companies.jira.count('POST /token')).toBe(0);
    expect((await browser.visit(await browser.press(openPath), 'cross-site')).body).toContain('Jira is connected');
    expect((await browser.status('jira', attempt)).state).toBe('connected');
  });

  it('a press at the end of the hour still has its quarter of an hour', async () => {
    await start();
    const browser = new Browser(dusk);
    const { openPath } = await browser.panel('jira');
    dusk.pass(59 * 60_000);
    const back = await browser.press(openPath);
    dusk.pass(5 * 60_000);
    expect((await browser.visit(back, 'cross-site')).body).toContain('Jira is connected');
  });

  it('while the company is slow the panel is told to wait, and not what went wrong before', async () => {
    await start();
    const browser = new Browser(dusk);
    const { attempt, openPath } = await browser.panel('linear');
    dusk.companies.linear.odd = { status: { resource: { status: 503 } } };
    await browser.visit(openPath, 'same-origin');
    expect((await browser.status('linear', attempt)).state).toBe('failed');
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const asked = vi.fn();
    dusk.companies.linear.odd = { wait: (part) => (part === 'resource' ? (asked(), slow) : undefined) };
    const opening = browser.visit(openPath, 'same-origin');
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    expect(await browser.status('linear', attempt)).toEqual({ state: 'waiting', back: 'here', account: null, message: null });
    answer();
    expect((await opening).statusCode).toBe(303);
  });

  it('a panel left open for over an hour gets a new link', async () => {
    await start();
    const browser = new Browser(dusk);
    const { attempt, openPath, endsAt } = await browser.panel('jira');
    dusk.pass(61 * 60_000);
    expect(Date.parse(endsAt)).toBeLessThan(Date.now() + 61 * 60_000);
    const page = await browser.visit(openPath, 'same-origin');
    expect(page.statusCode).toBe(410);
    expect(words(page.body)).toBe('This link is too old Go back to Dusk and press “Sign in with Jira” again.');
    expect((await browser.ask('GET', `/api/connectors/jira/sign-in/${attempt}`)).status).toBe(404);
  });

  it('a company that lost its list of apps is signed up with again on the second press', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('plane');
    dusk.companies.plane.forgetApps();
    dusk.pass(60_000);
    const { openPath } = await browser.panel('plane');
    // The company says it on its own page, which Dusk cannot see.
    await expect(browser.press(openPath)).rejects.toThrow('This app is not registered.');
    // Pressed again at once, as people do: too early to conclude anything.
    await expect(browser.press(openPath)).rejects.toThrow('This app is not registered.');
    expect(dusk.companies.plane.count('POST /register')).toBe(1);
    dusk.pass(21_000);
    expect((await browser.visit(await browser.press(openPath), 'cross-site')).body).toContain('Plane is connected');
    expect(dusk.companies.plane.count('POST /register')).toBe(2);
  });

  it('an app the company no longer knows when the code comes back is signed up again on the next press', async () => {
    await start();
    const browser = new Browser(dusk);
    const { attempt, openPath } = await browser.panel('plane');
    const back = await browser.press(openPath);
    dusk.companies.plane.forgetApps();
    await browser.visit(back, 'cross-site');
    expect((await browser.status('plane', attempt)).message).toBe('Plane did not recognise Dusk. Press the button again.');
    expect((await browser.visit(await browser.press(openPath), 'cross-site')).body).toContain('Plane is connected');
    expect(dusk.companies.plane.count('POST /register')).toBe(2);
  });

  it.each([1e300, 1e12, -5, 'soon', null])('a session that is said to last %s is kept, with no end known', async (expires_in) => {
    await start();
    dusk.companies.linear.odd = { grant: { expires_in } };
    const browser = new Browser(dusk);
    const { status } = await tryOnce(browser, 'linear');
    expect(status.state).toBe('connected');
    expect(dusk.companies.linear.liveSessions).toHaveLength(1);
    dusk.pass(60_000);
    expect((await browser.ask<{ ok: boolean }>('POST', '/api/connectors/linear/probe')).body.ok).toBe(true);
    expect(dusk.companies.linear.count('POST /token')).toBe(1);
  });

  it('more access than asked for: nothing is stored, and the session is ended', async () => {
    await start();
    dusk.companies.linear.odd = { grants: 'read write' };
    const { status } = await tryOnce(new Browser(dusk), 'linear');
    expect(status.message).toBe('Linear gave more access than Dusk asked for, so nothing was connected. Use a key instead.');
    expect(dusk.companies.linear.liveSessions).toEqual([]);
    expect(dusk.companies.linear.calls).toEqual([]);
    expect((await new Browser(dusk).connector('linear')).status).toBe('disconnected');
  });

  it.each([
    ['linear', 'Linear let you in, but it does not let Dusk read your issues. Use a key instead.'],
    ['jira', 'Atlassian let you in, but your site does not let Dusk read. Ask its admin, or use a key.'],
    ['gitlab', 'GitLab let you in, but it lets Dusk read only when a group you are in allows it. Ask an owner of your group, or use a key.'],
  ] as const)('%s lets the person in and no reading: the row never says connected', async (id, message) => {
    await start();
    dusk.companies[id].odd = { forbidReads: true };
    const { status } = await tryOnce(new Browser(dusk), id);
    expect(status).toMatchObject({ state: 'failed', message });
    expect(dusk.companies[id].liveSessions).toEqual([]);
    expect((await new Browser(dusk).connector(id)).status).toBe('disconnected');
  });

  it('no Jira site picked on the page', async () => {
    await start();
    dusk.companies.jira.sites = [];
    const { status } = await tryOnce(new Browser(dusk), 'jira');
    expect(status.message).toBe('You picked no Jira site. Press the button again, and pick your site on the page of Atlassian.');
    expect(dusk.companies.jira.liveSessions).toEqual([]);
  });

  it('a list that is slow or busy at that moment has refused nothing', async () => {
    await start();
    dusk.companies.gitlab.odd = { toolStatus: (tool) => (tool === 'list_todos' ? { status: 429, headers: { 'retry-after': '30' } } : undefined) };
    const { status } = await tryOnce(new Browser(dusk), 'gitlab');
    expect(status).toEqual({ state: 'connected', back: 'here', account: 'Dana Reyes', message: null });
  });

  it('disconnected, or connected with a key, while the company was answering: this sign-in is not used and is ended', async () => {
    await start();
    const browser = new Browser(dusk);
    for (const [meanwhile, message] of [
      [() => browser.disconnect('linear'), 'Linear was disconnected while you signed in, so nothing was connected.'],
      [() => browser.useKey('linear'), 'Linear was connected another way while you signed in, so this sign-in was not used.'],
    ] as const) {
      let done = false;
      dusk.companies.linear.odd = {
        wait: async (_, tool) => {
          if (tool !== 'ListIssues' || done) return;
          done = true;
          expect((await meanwhile()).status).toBe(200);
        },
      };
      const { status } = await tryOnce(browser, 'linear');
      expect(status.message).toBe(message);
      expect(dusk.companies.linear.liveSessions).toEqual([]);
    }
    expect(await browser.connector('linear')).toMatchObject({ status: 'connected', authMode: 'api_key' });
  });

  it('opened twice and agreed twice: one account, one session kept', async () => {
    await start();
    const browser = new Browser(dusk);
    const { attempt, openPath } = await browser.panel('jira');
    const [first, second] = [await browser.press(openPath), await browser.press(openPath)];
    const pages = await Promise.all([browser.visit(second, 'cross-site'), browser.visit(first, 'cross-site')]);
    for (const page of pages) expect(page.body).toContain('Jira is connected');
    // Reloading the page the company led to says the same, though its code is used up.
    expect((await browser.visit(first, 'cross-site')).body).toContain('Jira is connected');
    expect((await browser.status('jira', attempt)).state).toBe('connected');
    expect(dusk.companies.jira.count('POST /token')).toBe(1);
    expect(dusk.companies.jira.liveSessions).toHaveLength(1);
  });

  it('pressed twice at the same moment: either tab finishes it', async () => {
    for (const used of [0, 1]) {
      if (used) await dusk.close();
      await start();
      const browser = new Browser(dusk);
      const { attempt, openPath } = await browser.panel('linear');
      const tabs = await Promise.all([browser.press(openPath), browser.press(openPath)]);
      expect((await browser.visit(tabs[used], 'cross-site')).body).toContain('Linear is connected');
      expect((await browser.status('linear', attempt)).state).toBe('connected');
    }
  });

  it('disconnected while a sign-in waits for another one to end: neither connects', async () => {
    await start();
    const [one, two] = [new Browser(dusk), new Browser(dusk, `http://localhost:${PORT}`)];
    const [first, second] = [await one.panel('linear'), await two.panel('linear')];
    const [backOne, backTwo] = [await one.press(first.openPath), await two.press(second.openPath)];
    let waiting: Promise<unknown> | null = null;
    dusk.companies.linear.odd = {
      wait: async (_, tool) => {
        if (tool !== 'ListIssues' || waiting) return;
        waiting = two.visit(backTwo, 'cross-site');
        await vi.waitFor(async () => expect((await two.status('linear', second.attempt)).state).toBe('finishing'));
        await one.disconnect('linear');
      },
    };
    await one.visit(backOne, 'cross-site');
    await waiting;
    for (const [browser, { attempt }] of [[one, first], [two, second]] as const) {
      expect((await browser.status('linear', attempt)).message).toBe('Linear was disconnected while you signed in, so nothing was connected.');
    }
    expect((await one.connector('linear')).status).toBe('disconnected');
    expect(dusk.companies.linear.liveSessions).toEqual([]);
  });

  it('what is pasted and is not the last page is turned down, with what to copy instead', async () => {
    await start();
    const phone = new Browser(dusk, REMOTE);
    const { attempt, openPath } = await phone.panel('jira');
    await phone.press(openPath);
    // A sign-in pressed on the computer Dusk runs on comes back to the same address.
    const back = await phone.press((await new Browser(dusk).panel('jira')).openPath);
    for (const [address, message] of [
      ['not an address at all', 'That is not an address. Copy the whole address of the last page, from its start to its end.'],
      ['https://home.atlassian.com/', "That is not the last page. Agree on Atlassian's page first, then copy the address of the page that did not open."],
      [back, 'That address is from another sign-in. Press the button, and copy the address of the page you get then.'],
      [back.replace(HERE, 'http://evil.example'), 'That address is from another sign-in. Press the button, and copy the address of the page you get then.'],
    ]) {
      const { status, body } = await phone.paste('jira', attempt, address);
      expect(status).toBe(400);
      expect(body.error).toBe(message);
    }
    expect((await phone.status('jira', attempt)).state).toBe('waiting');
    expect(dusk.companies.jira.count('POST /token')).toBe(0);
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
