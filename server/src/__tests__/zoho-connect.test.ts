import { describe, expect, it, vi } from 'vitest';
import { bench, connect, connected, expectNoSecrets, HOUR, look, MINUTE, row, start, wait, waits, zoho } from './fakes/zoho-bench.js';
import { FakeZoho, RIGHTS, ZOHO_CLIENT } from './fakes/zoho.js';
import { matchService } from '../connectors/api-keys.js';
import { EncryptedTokenStore } from '../connectors/token-store.js';
import { sanitizeEndpointUrl } from '../connectors/url-secrets.js';

const askedForSessions = () => zoho.requests.filter(({ path }) => path === '/oauth/v2/token');
const renewals = () => askedForSessions().filter(({ form }) => form.get('grant_type') === 'refresh_token');
const fullDisk = () => vi.spyOn(EncryptedTokenStore.prototype, 'setToken').mockImplementation(() => { throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }); });
const signInCards = () => bench.openCards().filter((title) => /Zoho Mail/.test(title));

describe('Connecting a Zoho mailbox', () => {
  it('exchanges the code and names the mailbox', async () => {
    await start();
    expect(await row()).toMatchObject({ name: 'Zoho Mail', status: 'disconnected', methods: ['api_key'] });
    expect(await connect()).toMatchObject({ status: 200 });
    expect(await row()).toMatchObject({ status: 'connected', accountLabel: 'kim@northwind.example' });
    await expectNoSecrets();
  });

  it('takes the mailbox that Zoho holds, not one that it fetches from elsewhere', async () => {
    zoho.accounts.unshift({ accountId: '7000000009', type: 'IMAP_ACCOUNT', primaryEmailAddress: 'kim@elsewhere.example', displayName: 'Kim' });
    await start();
    await connect();
    expect((await row()).accountLabel).toBe('kim@northwind.example');
  });

  it.each([
    ['an old code', () => { const values = zoho.form(); wait(11 * MINUTE); return values; }, 409, /code ran out or was used before/],
    ['another region', () => ({ ...zoho.form(), region: 'zoho.eu' }), 409, /does not know this client ID for zoho\.eu/],
    ['a wrong secret', () => ({ ...zoho.form(), clientSecret: 'of-another-client' }), 409, /secret does not belong/],
    ['no right to read', () => zoho.form(RIGHTS.filter((right) => right !== 'ZohoMail.messages.READ')), 409, /does not let .* read your mail/],
    ['no code', () => ({ ...zoho.form(), code: ' ' }), 400, /Paste the code/],
    ['a made-up region', () => ({ ...zoho.form(), region: 'zoho.example' }), 400, /Pick the address/],
  ])('says what to do about %s, and stores nothing', async (_name, values, status, words) => {
    await start();
    const answer = await connect(values());
    expect(answer).toEqual({ status, error: expect.stringMatching(words) });
    expect((await row()).status).toBe('disconnected');
    // A session that nobody uses is over at Zoho too.
    expect(zoho.sessions.size).toBe(0);
    await expectNoSecrets();
  });

  it('does not take a code twice', async () => {
    await start();
    const values = zoho.form();
    expect((await connect(values)).status).toBe(200);
    expect(await connect(values)).toEqual({ status: 409, error: expect.stringMatching(/used before/) });
    expect((await row()).status).toBe('connected');
  });

  it.each(['the code', 'the mailbox'])('says that Zoho did not answer to %s', async (what) => {
    await start();
    zoho.instead = ({ host }) => (host.startsWith(what === 'the code' ? 'accounts.' : 'mail.') ? { breaks: true } : undefined);
    expect(await connect()).toEqual({ status: 502, error: expect.stringMatching(/did not answer.*new code/) });
    zoho.instead = undefined;
    expect((await connect()).status).toBe(200);
  });

  it('tries the first read again, because the code is used up', async () => {
    await start();
    let failures = 0;
    zoho.instead = ({ path }) => (path === '/api/accounts' && failures++ === 0 ? { breaks: true } : undefined);
    expect((await connect()).status).toBe(200);
  });

  it('keeps a mail that comes in between the two lists it reads first', async () => {
    zoho.mail({ subject: 'Opened before', at: Date.now() - HOUR, unread: false });
    await start();
    let lists = 0;
    zoho.instead = ({ path }) => {
      if (path.endsWith('/messages/view') && ++lists === 2) zoho.mail({ subject: 'In between' });
      return undefined;
    };
    expect((await connect()).status).toBe(200);
    await bench.sync.accountChanged('zoho-mail');
    expect(waits()).toEqual(['In between']);
  });

  it('connects without the right to reply, as reading works', async () => {
    await start();
    expect((await connect(zoho.form(RIGHTS.slice(0, 3)))).status).toBe(200);
  });

  it('says so when this computer cannot save the sign-in, and ends it at Zoho', async () => {
    await start();
    const disk = fullDisk();
    expect(await connect()).toEqual({ status: 500, error: expect.stringMatching(/could not save the sign-in.*nothing was connected/) });
    expect(zoho.sessions.size).toBe(0);
    disk.mockRestore();
    expect((await row()).status).toBe('disconnected');
  });

  it('lets a second computer use the same client with a code of its own', async () => {
    await connected();
    const other = new FakeZoho();
    expect(ZOHO_CLIENT.clientId).toBe([...other.clients.keys()][0]);
    // The other computer begins its own session with the same client, and this one goes on.
    await fetchSession();
    expect(zoho.sessions.size).toBe(2);
    zoho.mail({ subject: 'After that' });
    await look();
    expect(waits()).toEqual(['After that']);
  });
});

const fetchSession = () => zoho.fetch('https://accounts.zoho.com/oauth/v2/token', {
  method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: ZOHO_CLIENT.clientId, client_secret: ZOHO_CLIENT.clientSecret, code: zoho.code() }).toString(),
});

describe('The session', () => {
  it('is renewed once for three who need it at the same time', async () => {
    await connected();
    wait(57 * MINUTE);
    const check = () => bench.app.inject({ method: 'POST', url: '/api/connectors/zoho-mail/probe', payload: {} });
    const [, first, second] = await Promise.all([bench.tick(), check(), check()]);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(renewals()).toHaveLength(1);
    await expectNoSecrets();
  });

  it('is used on after a restart within the hour, and not renewed', async () => {
    await connected();
    wait(20 * MINUTE);
    await bench.restart();
    zoho.mail({ subject: 'After the restart' });
    await look();
    expect(waits()).toEqual(['After the restart']);
    expect(renewals()).toHaveLength(0);
  });

  it('raises no alert while Zoho does not answer, and asks less often than Zoho allows', async () => {
    await connected();
    wait(HOUR);
    zoho.instead = ({ host }) => (host.startsWith('accounts.') ? { status: 503, body: '' } : undefined);
    for (let minute = 0; minute < 10; minute++) await look();
    expect(renewals().length).toBeGreaterThan(1);
    expect(renewals().length).toBeLessThan(10);
    expect((await row()).status).not.toBe('expired');
    expect(signInCards().filter((title) => /sign in/i.test(title))).toEqual([]);
    zoho.instead = undefined;
    zoho.mail({ subject: 'It answers again' });
    await look(3 * MINUTE);
    expect(waits()).toEqual(['It answers again']);
  });

  it('goes on when the disk takes nothing, with one renewal, and is written once there is room', async () => {
    await connected();
    const disk = fullDisk();
    wait(56 * MINUTE);
    zoho.mail({ subject: 'Came meanwhile' });
    await look();
    await look();
    expect(waits()).toEqual(['Came meanwhile']);
    expect(renewals()).toHaveLength(1);
    expect(signInCards()).toEqual([]);
    disk.mockRestore();
    await look();
    await look();
    await bench.restart();
    await look();
    expect(renewals()).toHaveLength(1);
    await expectNoSecrets();
  });

  it('waits when Zoho says that too many asked', async () => {
    await connected();
    for (let count = 0; count < 9; count++) await fetchSession();
    wait(56 * MINUTE);
    for (let count = 0; count < 10; count++) await fetchSession();
    const before = renewals().length;
    for (let minute = 0; minute < 5; minute++) await look();
    expect(renewals().length - before).toBe(1);
    expect((await row()).status).not.toBe('expired');
  });

  it('that was ended at Zoho raises one alert, and a code alone brings it back with all that waited', async () => {
    await connected();
    zoho.mail({ subject: 'Before the end' });
    await look();
    zoho.sessions.clear();
    await look();
    await look();
    await look();
    expect(await row()).toMatchObject({ status: 'expired', needsOnlyCode: true });
    expect(signInCards()).toHaveLength(1);
    // Nothing that waited went, and what came meanwhile counts, also when it was opened on the phone.
    expect(waits()).toEqual(['Before the end']);
    zoho.mail({ subject: 'Opened meanwhile', unread: false });
    wait(MINUTE);
    expect(await connect({ code: zoho.code() })).toMatchObject({ status: 200 });
    await bench.sync.accountChanged('zoho-mail');
    expect(waits()).toEqual(['Opened meanwhile', 'Before the end']);
    expect(signInCards()).toEqual([]);
    expect(await row()).toMatchObject({ status: 'connected' });
    await expectNoSecrets();
  });

  it.each([200, 400])('is not called ended when Zoho refuses the client under the status %s', async (status) => {
    await connected();
    zoho.instead = ({ path }) => (path.endsWith('/revoke/token') ? { status, body: { error: 'invalid_client' } } : undefined);
    const res = await bench.app.inject({ method: 'POST', url: '/api/connectors/zoho-mail/revoke' });
    expect(res.body).toMatch(/Zoho did not say that it ended it/);
  });

  it('is ended at Zoho by a Disconnect, and everything of it goes', async () => {
    await connected();
    zoho.mail();
    await look();
    await bench.disconnect('zoho-mail');
    expect(zoho.sessions.size).toBe(0);
    expect(waits()).toEqual([]);
    expect(await row()).toMatchObject({ status: 'disconnected' });
    expect((await row()).needsOnlyCode).toBeUndefined();
    // Afterwards it begins anew: what is there and was opened is old.
    zoho.mail({ subject: 'Opened before', unread: false });
    wait(MINUTE);
    await connect();
    await bench.sync.accountChanged('zoho-mail');
    expect(waits()).not.toContain('Opened before');
  });
});

describe('A Zoho server in the settings of an agent app', () => {
  it('counts for mail alone', () => {
    expect(matchService('zoho-mail', null, [])).toBe('zoho-mail');
    expect(matchService('ZohoMail', null, [])).toBe('zoho-mail');
    expect(matchService('mine', 'zoho-mail-123.zohomcp.com', [])).toBe('zoho-mail');
    for (const other of ['zoho-crm', 'zoho', 'zoho-books']) expect(matchService(other, null, [])).toBeNull();
  });

  it('keeps nothing of its address, which is a key', () => {
    expect(sanitizeEndpointUrl('https://zoho-mail-60012345.zohomcp.com/mcp/message')).toEqual({ url: null, redactedCount: 1, redactedCategories: ['URL that is a key'] });
  });
});
