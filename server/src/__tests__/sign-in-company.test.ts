import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitlabTodos } from '../connectors/sign-in/gitlab.js';
import { askedWaitMs, callService, LIST_ANSWER, ServiceError, SMALL_ANSWER, type CallLimits } from '../connectors/sign-in/http.js';
import { findIssuer, metadataUrl, registerApp, type OAuthDeps } from '../connectors/sign-in/oauth.js';
import { isReadingCall, itemLink, serviceAddress, SIGN_IN_SERVICE_IDS, SIGN_IN_SERVICES } from '../connectors/sign-in/services.js';
import { cleanDay, cleanId, cleanMoment, cleanText } from '../connectors/sign-in/text.js';
import { ToolsClient } from '../connectors/sign-in/tools-client.js';
import { FakeCompanies, fakeIssue, fakeTodo } from './fake-company.js';

/** What a company may answer, and what Dusk then does and does not do. */

const problemOf = (work: Promise<unknown>) => work.then(() => 'none', (error: unknown) => (error instanceof ServiceError ? error.problem : String(error)));

describe('addresses', () => {
  const { linear, jira, gitlab } = SIGN_IN_SERVICES;

  it('asks only https addresses on the company\'s own domain', () => {
    for (const good of ['https://mcp.linear.app/token', 'https://linear.app/x', 'https://a.b.linear.app/x?y=1']) expect(serviceAddress(good, linear)).toBe(good);
    for (const bad of [
      'http://mcp.linear.app/token', 'https://linear.app.evil.example/token', 'https://evil-linear.app/token', 'https://evil.example/linear.app',
      'https://mcp.linear.app:8443/token', 'https://user:pw@mcp.linear.app/token', 'https://mcp.linear.app/token#x', 'https://127.0.0.1/token', 'http://127.0.0.1/token',
      'http://169.254.169.254/latest', 'file:///etc/passwd', '//mcp.linear.app/token', '/token', '', null, undefined, 7, ['https://mcp.linear.app/token'], `https://mcp.linear.app/${'x'.repeat(3_000)}`,
    ]) expect(serviceAddress(bad, linear), String(bad)).toBeNull();
  });

  it('a stand-in on this computer reaches nothing but this computer', () => {
    const standIn = { ...linear, resource: 'http://127.0.0.1:9000/linear/mcp', domain: '127.0.0.1' };
    expect(serviceAddress('http://127.0.0.1:9000/token', standIn)).toBe('http://127.0.0.1:9000/token');
    for (const bad of ['http://10.0.0.1/token', 'https://127.0.0.1:9000/token', 'https://mcp.linear.app/token']) expect(serviceAddress(bad, standIn)).toBeNull();
  });

  it('links lead only to the company, whatever the item says', () => {
    expect(itemLink('https://linear.app/northwind/issue/WEB-1', linear)).toBe('https://linear.app/northwind/issue/WEB-1');
    expect(itemLink('https://northwind.atlassian.net/browse/WEB-1', jira)).toBe('https://northwind.atlassian.net/browse/WEB-1');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://gitlab.com/a', 'https://gitlab.com.evil.example/a', 'https://evil.example/?u=gitlab.com', 'https://gitlab.com@evil.example/', 'https://gitlab.com:444/a']) {
      expect(itemLink(bad, gitlab), bad).toBeNull();
    }
  });

  it('the four services are asked at their own https addresses, for reading only', () => {
    for (const id of SIGN_IN_SERVICE_IDS) {
      const service = SIGN_IN_SERVICES[id];
      expect(serviceAddress(service.resource, service)).toBe(service.resource);
      expect(service.scopes.join(' ')).not.toMatch(/write|admin|manage|create|delete/);
      for (const tool of Object.keys(service.tools)) expect(tool).toMatch(/^(list|get|search|atlassianUserInfo$|workitem$|workitem_comment$|module$|member$|workspace$|project$)/i);
    }
  });

  it('a call that could change something is never sent', async () => {
    const { plane } = SIGN_IN_SERVICES;
    for (const [tool, action] of [['workitem', 'list'], ['workitem', 'list_archived'], ['workitem', 'count'], ['module', 'list'], ['module', 'list_workitems']]) {
      expect(isReadingCall(plane, tool, { action }), action).toBe(true);
    }
    for (const [tool, args] of [['workitem', { action: 'delete' }], ['workitem', { action: 'archive' }], ['module', { action: 'archive' }], ['module', { action: 'manage_workitems' }], ['workitem', {}], ['workitem', { action: ['list'] }], ['page', { action: 'list' }], ['toString', {}], ['constructor', {}]] as const) {
      expect(isReadingCall(plane, tool, args), tool).toBe(false);
    }
    expect(isReadingCall(linear, 'ListIssues', { action: 'delete' })).toBe(false);
    let sent = 0;
    const client = new ToolsClient(plane, { fetch: async () => { sent++; return new Response(); }, now: Date.now });
    await expect(client.call('workitem', { action: 'delete' }, { accessToken: 'x' })).rejects.toThrow('not on the list');
    expect(sent).toBe(0);
  });

  it('finds metadata where the standards put it', () => {
    expect(metadataUrl('https://mcp.linear.app/mcp/readonly', 'oauth-protected-resource')).toBe('https://mcp.linear.app/.well-known/oauth-protected-resource/mcp/readonly');
    expect(metadataUrl('https://gitlab.com', 'oauth-authorization-server')).toBe('https://gitlab.com/.well-known/oauth-authorization-server');
  });
});

describe('every answer has an end', () => {
  let server: http.Server;
  let origin = '';
  let handler: http.RequestListener = () => undefined;
  const hits: string[] = [];
  beforeEach(async () => {
    hits.length = 0;
    server = http.createServer((req, res) => { hits.push(req.url ?? ''); handler(req, res); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const get = (limits: CallLimits, over: Partial<Parameters<typeof callService>[2]> = {}) => callService(fetch, `${origin}/x`, { method: 'GET', headers: {}, limits, ...over });

  it('one that never comes, one that trickles and one that never stops', async () => {
    handler = () => undefined;
    const began = Date.now();
    expect(await problemOf(get({ maxBytes: 1_000, timeoutMs: 150 }))).toBe('unreachable');
    let drip: NodeJS.Timeout | undefined;
    handler = (_req, res) => { res.write('{'); drip = setInterval(() => res.write(' '), 20); };
    expect(await problemOf(get({ maxBytes: 100_000, timeoutMs: 200 }))).toBe('unreachable');
    clearInterval(drip);
    handler = (_req, res) => { const pour = () => { while (!res.destroyed && res.write('x'.repeat(4_096))); }; res.on('drain', pour); pour(); };
    expect(await problemOf(get({ maxBytes: 64 * 1_024, timeoutMs: 5_000 }))).toBe('unexpected');
    expect(Date.now() - began).toBeLessThan(4_000);
    expect(SMALL_ANSWER.timeoutMs).toBeLessThanOrEqual(10_000);
    expect(LIST_ANSWER.maxBytes).toBeLessThanOrEqual(4 * 1_024 * 1_024);
  });

  it('a refused connection and a stop from outside end like any other silence', async () => {
    handler = () => undefined;
    const stop = new AbortController();
    const waiting = problemOf(get({ maxBytes: 1_000, timeoutMs: 5_000 }, { signal: stop.signal }));
    stop.abort();
    expect(await waiting).toBe('unreachable');
    expect(await problemOf(get({ maxBytes: 1_000, timeoutMs: 5_000 }, { signal: stop.signal }))).toBe('unreachable');
    expect(await problemOf(callService(fetch, 'http://127.0.0.1:9/', { method: 'GET', headers: {}, limits: SMALL_ANSWER }))).toBe('unreachable');
  });

  it('follows no redirect, so nothing goes to an address a page picked', async () => {
    handler = (_req, res) => res.writeHead(302, { location: `${origin}/elsewhere` }).end();
    expect((await get(SMALL_ANSWER)).status).toBe(302);
    expect(hits).toEqual(['/x']);
  });

  it('an error says neither the address nor what came back', async () => {
    handler = (_req, res) => res.end('x'.repeat(2_000));
    const error = await get({ maxBytes: 100, timeoutMs: 5_000 }).catch((caught: unknown) => caught);
    expect(String(error)).toBe('ServiceError: The service call ended with: unexpected');
  });

  const nowMs = Date.parse('2026-12-23T10:00:00Z');
  const asked = (headers: Record<string, string>) => askedWaitMs(new Headers(headers), nowMs);

  it('waits as long as the service asks, an hour at most', () => {
    const at = (value: string) => asked({ 'retry-after': value });
    expect([at('30'), at('Wed, 23 Dec 2026 10:02:00 GMT'), at('999999'), at('soon'), at('-5'), at('Wed, 23 Dec 2026 09:00:00 GMT')]).toEqual([30_000, 120_000, 3_600_000, null, null, null]);
  });

  it.each([
    ['GitHub and Plane', { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': `${nowMs / 1000 + 120}` }],
    ['Jira', { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '2026-12-23T10:02:00Z' }],
    ['GitLab', { 'RateLimit-Remaining': '0', 'RateLimit-Reset': `${nowMs / 1000 + 120}`, 'RateLimit-ResetTime': 'Wed, 23 Dec 2026 10:02:00 GMT' }],
    ['Linear', { 'X-RateLimit-Requests-Remaining': '0', 'X-RateLimit-Requests-Reset': `${nowMs + 120_000}`, 'X-RateLimit-Complexity-Remaining': '90', 'X-RateLimit-Complexity-Reset': `${nowMs + 900_000}` }],
  ])('waits until the limit that is used up starts again, as %s says it', (_, headers) => {
    expect(asked(headers)).toBe(120_000);
    expect(asked({ ...headers, 'Retry-After': '7' })).toBe(7_000);
  });

  it('waits for the last of two limits that are used up, and for none that is not', () => {
    const limits = (requests: string, points: string) => asked({
      'X-RateLimit-Requests-Remaining': requests, 'X-RateLimit-Requests-Reset': `${nowMs + 60_000}`,
      'X-RateLimit-Complexity-Remaining': points, 'X-RateLimit-Complexity-Reset': `${nowMs + 90_000}`,
    });
    expect([limits('0', '0'), limits('0', '5'), limits('5', '5')]).toEqual([90_000, 60_000, null]);
    expect(asked({ 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': `${nowMs / 1000 - 5}` })).toBeNull();
    expect(asked({ 'X-RateLimit-Reset': `${nowMs / 1000 + 120}` })).toBeNull();
  });
});

describe('the metadata and the registration', () => {
  let companies: FakeCompanies;
  let deps: OAuthDeps;
  beforeEach(async () => {
    companies = await FakeCompanies.start();
    deps = { fetch, now: Date.now };
  });
  afterEach(() => companies.close());

  it.each([
    ['names another resource', { resource: { resource: 'https://mcp.example/other' } }],
    ['names no one to sign in with', { resource: { authorization_servers: [] } }],
    ['sends the person to another domain', { resource: { authorization_servers: ['https://evil.example'] } }],
    ['has an issuer that calls itself something else', { issuer: { issuer: 'https://evil.example' } }],
    ['has its page elsewhere', { issuer: { authorization_endpoint: 'https://evil.example/authorize' } }],
    ['hands out sessions elsewhere', { issuer: { token_endpoint: 'https://evil.example/token' } }],
    ['registers apps elsewhere', { issuer: { registration_endpoint: 'https://evil.example/register' } }],
    ['registers no apps', { issuer: { registration_endpoint: undefined } }],
    ['protects no code', { issuer: { code_challenge_methods_supported: undefined } }],
    ['protects a code the weak way only', { issuer: { code_challenge_methods_supported: ['plain'] } }],
    ['answers with a page', { status: { issuer: { status: 200, body: '<html></html>' } } }],
    ['answers with a list', { status: { resource: { status: 200, body: '[]' } } }],
    ['leads elsewhere', { status: { issuer: { status: 302, headers: { location: 'https://evil.example/' } } } }],
  ])('a service that %s is not signed in to', async (_, odd) => {
    companies.jira.odd = odd as never;
    expect(await problemOf(findIssuer(deps, companies.jira.service))).toBe('unexpected');
    expect(companies.jira.count('POST /register')).toBe(0);
  });

  it('ending a session elsewhere is not a way to end it, and signing in still works', async () => {
    companies.jira.odd = { issuer: { revocation_endpoint: 'https://evil.example/revoke' } };
    expect((await findIssuer(deps, companies.jira.service)).revokeUrl).toBeNull();
  });

  it('sends the app\'s name, the return address and nothing about the person', async () => {
    const issuer = await findIssuer(deps, companies.plane.service);
    let sent: Record<string, unknown> = {};
    const app = await registerApp({ ...deps, fetch: (input, init) => { sent = JSON.parse(String(init?.body)) as never; return fetch(input, init); } }, companies.plane.service, issuer, ['http://127.0.0.1:8471/back']);
    expect(sent).toEqual({
      client_name: 'Dusk', redirect_uris: ['http://127.0.0.1:8471/back'], application_type: 'native', scope: 'read',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_post',
    });
    expect(app).toMatchObject({ clientMethod: 'client_secret_post', endsAt: null, redirectUris: ['http://127.0.0.1:8471/back'] });
  });

  const answer = (status: number, body: unknown): OAuthDeps => ({ ...deps, fetch: async () => new Response(JSON.stringify(body), { status }) });

  it('takes what the service decided, and turns down what makes no sense', async () => {
    const issuer = await findIssuer(deps, companies.gitlab.service);
    const { service } = companies.gitlab;
    const uris = ['http://127.0.0.1:8471/back'];
    expect(await registerApp(answer(201, { client_id: 'abc', token_endpoint_auth_method: 'none' }), service, issuer, uris)).toMatchObject({ clientId: 'abc', clientSecret: null, clientMethod: 'none' });
    expect(await registerApp(answer(200, { client_id: 'abc', client_secret: 's', client_secret_expires_at: 1_900_000_000, token_endpoint_auth_method: 'client_secret_basic' }), service, issuer, uris))
      .toMatchObject({ clientSecret: 's', clientMethod: 'client_secret_basic', endsAt: new Date(1_900_000_000_000).toISOString() });
    for (const [status, body, problem] of [
      [400, { error: 'invalid_redirect_uri' }, 'return_address'],
      [400, { error: 'invalid_client_metadata' }, 'refused'],
      [201, { client_id: 'abc', redirect_uris: ['https://evil.example/back'] }, 'return_address'],
      [201, { client_id: 'a b\r\nc' }, 'unexpected'],
      [201, { client_id: 7 }, 'unexpected'],
      [201, [], 'unexpected'],
      [500, {}, 'unreachable'],
      [429, {}, 'busy'],
    ] as const) expect(await problemOf(registerApp(answer(status, body), service, issuer, uris)), JSON.stringify(body)).toBe(problem);
  });
});

describe('asking a tool', () => {
  let companies: FakeCompanies;
  let access = '';
  beforeEach(async () => {
    companies = await FakeCompanies.start();
    companies.linear.issues = [fakeIssue(1)];
    for (const id of ['linear', 'plane', 'jira', 'gitlab'] as const) {
      (companies[id].sessions as unknown[]).push({ app: 'x', access: 'a-made-up-session', refresh: null, endsAt: Date.now() + 1e9, scope: '', live: true });
    }
    access = 'a-made-up-session';
  });
  afterEach(() => companies.close());
  const client = (id: 'linear' | 'plane' | 'jira' | 'gitlab') => new ToolsClient(companies[id].service, { fetch, now: Date.now });

  it('greets once, also for calls that start together, and stops at the answer of a stream that stays open', async () => {
    const linear = client('linear');
    const call = () => linear.call('GetCurrentUser', { select: { id: true } }, { accessToken: access });
    const answers = await Promise.all([call(), call(), call()]);
    for (const data of answers) expect(data).toMatchObject({ user: { name: 'Dana Reyes' } });
    // One greeting, one word that it arrived, three calls.
    expect(companies.linear.count('POST /mcp')).toBe(5);
  });

  it('greets again when the service dropped its greeting, once', async () => {
    const linear = client('linear');
    await linear.call('GetCurrentUser', {}, { accessToken: access });
    companies.linear.dropGreetings();
    expect(await linear.call('GetCurrentUser', {}, { accessToken: access })).toMatchObject({ user: { name: 'Dana Reyes' } });
    expect(companies.linear.count('POST /mcp')).toBe(3 + 1 + 3);
  });

  it('tells a session that ended from one that may not read, and from a tool that is not there', async () => {
    const linear = client('linear');
    expect(await problemOf(linear.call('GetCurrentUser', {}, { accessToken: 'ended' }))).toBe('signed_out');
    expect(await problemOf(linear.call('list_issues', {}, { accessToken: access }))).toBe('no_such_tool');
    companies.linear.odd = { forbidReads: true };
    expect(await problemOf(linear.call('GetCurrentUser', {}, { accessToken: access }))).toBe('forbidden');
    companies.gitlab.odd = { status: { tools: { status: 404 } } };
    expect(await problemOf(client('gitlab').call('get_user', { me: true }, { accessToken: access }))).toBe('forbidden');
  });

  it.each([
    ['an error', { error: { code: -32000, message: 'Went wrong' } }, 'tool_failed'],
    ['a refusal of the tool', { result: { isError: true, content: [{ type: 'text', text: 'JQL is not valid' }] } }, 'tool_failed'],
    ['a tool it does not know', { error: { code: -32601, message: 'x' } }, 'no_such_tool'],
    ['words and no data', { result: { content: [{ type: 'text', text: 'Here are your issues' }] } }, 'unexpected'],
    ['nothing', { result: { content: [] } }, 'unexpected'],
  ])('an answer with %s is a failed read, never an empty list', async (_, answer, problem) => {
    companies.jira.odd = { toolAnswer: () => answer };
    expect(await problemOf(client('jira').call('atlassianUserInfo', {}, { accessToken: access }))).toBe(problem);
  });

  it('a page or an answer to another question in place of data is a failed read', async () => {
    companies.jira.odd = { status: { tools: { status: 200, body: '<html>Sign in</html>' } } };
    expect(await problemOf(client('jira').call('atlassianUserInfo', {}, { accessToken: access }))).toBe('unexpected');
    companies.jira.odd = { status: { tools: { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 99, result: {} }) } } };
    expect(await problemOf(client('jira').call('atlassianUserInfo', {}, { accessToken: access }))).toBe('unexpected');
  });

  it('an answer in very many pieces, or a very long number, holds Dusk up for no longer than a short one', async () => {
    const answer = `data: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent: { text: 'x'.repeat(3_000_000) } } })}\n\n`;
    const pieces = answer.match(/[^]{1,64}/g)!;
    const greeting = JSON.stringify({ jsonrpc: '2.0', id: 0, result: { protocolVersion: '2025-06-18' } });
    let asked = 0;
    const slow: typeof fetch = async (_, init) => {
      const { id, method } = JSON.parse(String(init?.body)) as { id?: number; method: string };
      if (method !== 'tools/call') return new Response(id === undefined ? null : greeting.replace('"id":0', `"id":${id}`), { status: id === undefined ? 202 : 200, headers: { 'content-type': 'application/json' } });
      asked = id!;
      const body = new ReadableStream({
        start(controller) {
          for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece.replace('"id":1,', `"id":${asked},`)));
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    };
    let began = performance.now();
    expect(await new ToolsClient(SIGN_IN_SERVICES.gitlab, { fetch: slow, now: Date.now }).call('get_user', { me: true }, { accessToken: access })).toMatchObject({ text: expect.stringMatching(/^x/) });
    expect(performance.now() - began).toBeLessThan(2_000);

    began = performance.now();
    const todos = [fakeTodo(1), fakeTodo(2, { id: `${'9'.repeat(200_000)}x` })];
    expect(await gitlabTodos(async () => ({ nodes: todos, pageInfo: {} }), SIGN_IN_SERVICES.gitlab)).toMatchObject({ todos: [{ id: '5001' }], missing: 1 });
    expect(performance.now() - began).toBeLessThan(200);
  });

  it('sends the session to the service\'s own address and nowhere else', async () => {
    const urls = new Set<string>();
    const spy: typeof fetch = (input, init) => { urls.add(String(input)); return fetch(input, init); };
    await new ToolsClient(companies.gitlab.service, { fetch: spy, now: Date.now }).call('get_user', { me: true }, { accessToken: access });
    expect([...urls]).toEqual([companies.gitlab.resource]);
  });
});

describe('text from a tool', () => {
  it('becomes one plain line of a sane length', () => {
    expect(cleanText('  Fix\u0000 the\r\n\u202eheader\u200b  now ')).toBe('Fix the header now');
    expect(cleanText('👩‍👩‍👧 family')).toBe('👩‍👩‍👧 family');
    expect(cleanText('x'.repeat(10_000))).toHaveLength(500);
    expect(cleanText('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
    for (const nothing of ['', ' \n\u200b', null, undefined, 7, {}, ['x']]) expect(cleanText(nothing)).toBeNull();
  });

  it('gives IDs, days and moments only when they are ones', () => {
    expect([cleanId('ab-1:x_Y'), cleanId(12), cleanId('../../x'), cleanId('a b'), cleanId(''), cleanId(1.5), cleanId({})]).toEqual(['ab-1:x_Y', '12', null, null, null, null, null]);
    expect([cleanDay('2026-12-24'), cleanDay('2026-12-24T10:00:00Z'), cleanDay(null), cleanDay(''), cleanDay('soon'), cleanDay(5)]).toEqual(['2026-12-24', '2026-12-24', null, null, undefined, undefined]);
    expect([cleanMoment('2026-12-24T10:00:00.000+0500'), cleanMoment('nonsense'), cleanMoment(5)]).toEqual(['2026-12-24T05:00:00.000Z', null, null]);
  });
});
