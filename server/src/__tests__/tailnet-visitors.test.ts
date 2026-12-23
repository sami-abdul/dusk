import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { createApp } from '../index.js';
import type { PushService } from '../services/push.js';
import type { InboxCard } from '../types.js';
import { apiRoutes, OPEN } from './api-routes.js';

const HOST = 'laptop.example.ts.net';
const OWNER = 11, COLLEAGUE = 22, GUEST = 33, TAGS = 99;

let dir = '';
let app: Awaited<ReturnType<typeof createApp>>['app'];
let made: Awaited<ReturnType<typeof createApp>>;
/** Each route whose own code would have run. */
let ran: string[] = [];
const at = (name: string) => path.join(dir, name);

/** What `tailscale status --json` says on the owner's laptop. The tailnet is named after the person who made it. */
function tailnet(change: { self?: object; peers?: object; name?: string } = {}) {
  const peer = (UserID: number, last: number, extra = {}) => ({
    ID: `n${last}CNTRL`, HostName: `device-${last}`, DNSName: `device-${last}.example.ts.net.`, UserID,
    TailscaleIPs: [`100.64.0.${last}`, `fd7a:115c:a1e0::${last}`], Online: true, ...extra,
  });
  return {
    BackendState: 'Running',
    CurrentTailnet: { Name: change.name ?? 'Dana@example.com' },
    Self: { ...peer(OWNER, 1), ...change.self },
    Peer: change.peers ?? {
      phone: peer(OWNER, 2),
      colleague: peer(COLLEAGUE, 3),
      guest: peer(GUEST, 4, { ShareeNode: true }),
      server: peer(TAGS, 5, { Tags: ['tag:server'] }),
    },
    User: {
      [OWNER]: { ID: OWNER, LoginName: 'dana@example.com', DisplayName: 'Dana Reyes' },
      [COLLEAGUE]: { ID: COLLEAGUE, LoginName: 'sam@example.com', DisplayName: 'Sam' },
      [GUEST]: { ID: GUEST, LoginName: 'guest@example.net', DisplayName: 'Guest' },
      [TAGS]: { ID: TAGS, LoginName: 'tagged-devices', DisplayName: 'Tagged Devices' },
    },
  };
}
const says = (status: object) => fs.writeFileSync(at('status.json'), JSON.stringify(status));
const asked = () => fs.readFileSync(at('asked'), 'utf8').length;

/** The headers Tailscale Serve sends with a request from this address. */
const serve = (address: string, login?: string) => ({
  host: HOST, 'x-forwarded-host': HOST, 'x-forwarded-proto': 'https', 'x-forwarded-for': address,
  ...(login ? {
    'tailscale-user-login': login, 'tailscale-user-name': 'Somebody', 'tailscale-user-profile-pic': '',
    'tailscale-headers-info': 'https://tailscale.com/s/serve-headers',
  } : {}),
});

async function start(config: { apiToken?: string; tailscaleUsers?: string[] } = {}, stopBeforeRoutes = true) {
  made = await createApp({
    dbPath: at('dusk.sqlite'), disableTimer: true, webDistDir: at('page'),
    configOverride: {
      port: 8471, host: '127.0.0.1', tailscaleUrl: `https://${HOST}`, apiToken: null,
      t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: at('no-t3-history'),
      wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      linearEnvFile: at('no-linear.env'), planeEnvFile: at('no-plane.env'), ...config,
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
  });
  app = made.app;
  if (!stopBeforeRoutes) return;
  // Comes after the check and before the route's own code, which never starts here.
  app.addHook('preHandler', async (req, reply) => {
    if (!req.routeOptions.url?.startsWith('/api/')) return;
    ran.push(`${req.method} ${req.routeOptions.url}`);
    return reply.code(204).send();
  });
}
const open = async (headers: Record<string, string>) =>
  (await app.inject({ method: 'GET', url: '/api/snapshot', headers })).statusCode;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tailnet-visitors-'));
  ran = [];
  fs.mkdirSync(at('page'));
  fs.writeFileSync(at('page/index.html'), '<!doctype html><title>Page</title>');
  fs.writeFileSync(at('asked'), '');
  // Stands in for the `tailscale` command and counts how often it is asked.
  fs.writeFileSync(at('tailscale'), [
    '#!/bin/sh', `printf . >> '${at('asked')}'`, '[ "$1 $2" = "status --json" ] || exit 2',
    '[ "$TAILSCALE_BE_CLI" = 1 ] || exit 3', `cat '${at('status.json')}'`,
  ].join('\n'), { mode: 0o700 });
  says(tailnet());
  vi.stubEnv('COMMAND_INBOX_CONFIG', at('workspaces.json'));
  vi.stubEnv('TAILSCALE_BIN', at('tailscale'));
});

afterEach(async () => {
  await app.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Without a token only the owner\'s devices get in', () => {
  const colleague = serve('100.64.0.3', 'sam@example.com');

  it('runs no closed route for a colleague on the same tailnet', async () => {
    await start();
    await app.ready();
    for (const { method, url } of apiRoutes(app)) {
      const res = await app.inject({ method: method as 'GET', url: url.replace(/:\w+/g, 'x'), headers: colleague });
      expect(res.statusCode, `${method} ${url}`).toBe(OPEN.includes(`${method} ${url}`) ? 204 : 401);
    }
    expect([...new Set(ran)].sort()).toEqual([...OPEN].sort());
  });

  it.each([
    ['a guest the computer was shared with', serve('100.64.0.4', 'guest@example.net')],
    ['a tagged server', serve('100.64.0.5')],
    ['a device Tailscale does not name', serve('100.64.0.77', 'dana@example.com')],
    ['a colleague with a made-up login', serve('100.64.0.3', 'dana@example.com')],
    ['a colleague who asks for this computer\'s own address', { ...colleague, host: '127.0.0.1:8471' }],
    ['Funnel', { ...serve('203.0.113.9'), 'tailscale-funnel-request': '?1' }],
    ['Funnel with an address of the owner', { ...serve('100.64.0.2'), 'tailscale-funnel-request': '?1' }],
    ['another proxy', { host: HOST, 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' }],
    ['another proxy that keeps this computer\'s address', { host: '127.0.0.1:8471', 'x-real-ip': '203.0.113.9' }],
    ['another proxy in front of the owner\'s address', { ...serve('100.64.0.2'), 'cf-connecting-ip': '203.0.113.9' }],
    ['a list of addresses', serve('100.64.0.2, 203.0.113.9', 'dana@example.com')],
    ['a text in place of an address', serve('dana@example.com', 'dana@example.com')],
    ['the published address without a proxy\'s headers', { host: HOST }],
    ['a request that names no address it can read', { host: '[' }],
  ])('keeps out %s', async (_who, headers) => {
    await start();
    expect(await open(headers)).toBe(401);
    expect(ran).toEqual([]);
  });

  it.each([
    ['this computer', { host: '127.0.0.1:8471' }],
    ['this computer by name', { host: 'localhost:8471' }],
    ['this computer through its published address', serve('100.64.0.1')],
    ['the owner\'s phone', serve('100.64.0.2', 'dana@example.com')],
    ['the owner\'s phone over IPv6', serve('fd7a:115c:a1e0::2', 'dana@example.com')],
  ])('lets in %s', async (_who, headers) => {
    await start();
    expect(await open(headers as Record<string, string>)).toBe(204);
  });

  it('asks Tailscale nothing for a request from this computer', async () => {
    await start();
    await open({ host: '127.0.0.1:8471' });
    expect(asked()).toBe(0);
  });

  it.each([
    ['a list', ['Sam@Example.com']], ['one login', 'Sam@Example.com'], ['a list with a slip in it', [7, null, ' sam@example.com ']],
  ])('lets in the people the settings name: %s', async (_how, tailscaleUsers) => {
    fs.writeFileSync(at('workspaces.json'), JSON.stringify({ tailscaleUsers }));
    await start();
    expect(await open(colleague)).toBe(204);
    expect(await open(serve('100.64.0.2', 'dana@example.com'))).toBe(204);
    expect(await open(serve('100.64.0.4', 'guest@example.net'))).toBe(401);
  });

  it('names a visitor their own login in the open answer, and nobody else\'s', async () => {
    await start({}, false);
    const health = async (headers: Record<string, string>) =>
      (await app.inject({ method: 'GET', url: '/api/health', headers })).json();
    expect(await health(colleague)).toMatchObject({ ok: true, authRequired: false, tailscaleLogin: 'sam@example.com' });
    // The login in the header is not believed.
    expect(await health(serve('100.64.0.3', 'dana@example.com'))).toMatchObject({ tailscaleLogin: 'sam@example.com' });
    expect(await health(serve('203.0.113.9', 'dana@example.com'))).not.toHaveProperty('tailscaleLogin');
    expect(await health({ host: '127.0.0.1:8471' })).not.toHaveProperty('tailscaleLogin');
  });

  it('still serves the page and a CORS preflight, which run no route', async () => {
    await start();
    expect((await app.inject({ method: 'GET', url: '/', headers: colleague })).body).toContain('<title>Page</title>');
    const preflight = await app.inject({ method: 'OPTIONS', url: '/api/snapshot',
      headers: { ...colleague, origin: `https://${HOST}`, 'access-control-request-method': 'GET' } });
    expect(preflight.statusCode).toBe(204);
    expect(ran).toEqual([]);
  });

  it('keeps asking for the token when one is set, also from the owner\'s phone', async () => {
    const phone = serve('100.64.0.2', 'dana@example.com');
    await start({ apiToken: 'a-made-up-access-token' });
    expect(await open(phone)).toBe(401);
    expect(await open({ host: '127.0.0.1:8471' })).toBe(401);
    expect(await open({ ...phone, authorization: 'Bearer a-made-up-access-token' })).toBe(204);
  });
});

describe('A computer that carries a tag belongs to nobody', () => {
  const tagged = { UserID: TAGS, Tags: ['tag:server'] };
  const { phone, colleague, guest, server } = tailnet().Peer as Record<string, object>;

  it('never takes a guest it was shared with for the owner', async () => {
    says(tailnet({ self: tagged, peers: { guest, server } }));
    await start();
    expect(await open(serve('100.64.0.4', 'guest@example.net'))).toBe(401);
    await app.close();
    says(tailnet({ self: tagged, peers: { phone, guest, server } }));
    await start();
    expect(await open(serve('100.64.0.2', 'dana@example.com'))).toBe(204);
    expect(await open(serve('100.64.0.4', 'guest@example.net'))).toBe(401);
  });

  it('lets in the only person on a tailnet that is named after them', async () => {
    says(tailnet({ self: tagged, peers: { phone, server } }));
    await start();
    expect(await open(serve('100.64.0.2', 'dana@example.com'))).toBe(204);
    expect(await open(serve('100.64.0.1'))).toBe(204);
    expect(await open(serve('100.64.0.5'))).toBe(401);
  });

  // Tailscale lists only the devices this computer may see, so one person on the list can have company.
  it.each([
    ['somebody else\'s name', { colleague, server }, 'dana@example.com', serve('100.64.0.3', 'sam@example.com')],
    ['the name of a company', { phone, server }, 'example.com', serve('100.64.0.2', 'dana@example.com')],
    ['no name', { phone, server }, '', serve('100.64.0.2', 'dana@example.com')],
  ])('does not take the only person it sees for the owner when the tailnet has %s', async (_what, peers, name, visitor) => {
    says(tailnet({ self: tagged, peers, name }));
    await start();
    expect(await open(visitor)).toBe(401);
  });

  it('lets in nobody by itself when there are two people, and then those the settings name', async () => {
    says(tailnet({ self: tagged, peers: { phone, colleague, server } }));
    await start();
    expect(await open(serve('100.64.0.2', 'dana@example.com'))).toBe(401);
    await app.close();
    await start({ tailscaleUsers: ['dana@example.com'] });
    expect(await open(serve('100.64.0.2', 'dana@example.com'))).toBe(204);
    expect(await open(serve('100.64.0.3', 'sam@example.com'))).toBe(401);
  });
});

describe('When Tailscale does not answer', () => {
  const phone = serve('100.64.0.2', 'dana@example.com');
  const MINUTE = 60_000;
  let now = 0;
  beforeEach(() => {
    now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
  });

  it.each([
    ['is not installed', () => fs.rmSync(at('tailscale'))],
    ['answers with something else', () => fs.writeFileSync(at('status.json'), 'Tailscale is stopped.')],
    ['names no computer', () => says({ BackendState: 'NeedsLogin' })],
  ])('refuses everybody but this computer: %s', async (_how, broken) => {
    broken();
    await start();
    expect(await open(phone)).toBe(401);
    expect(await open({ host: '127.0.0.1:8471' })).toBe(204);
  });

  it('keeps a device of the owner in for an hour after the last answer', async () => {
    await start();
    expect(await open(phone)).toBe(204);
    fs.rmSync(at('status.json'));
    now += 50 * MINUTE;
    expect(await open(phone)).toBe(204);
    now += 15 * MINUTE;
    expect(await open(phone)).toBe(401);
    says(tailnet());
    now += MINUTE;
    expect(await open(phone)).toBe(204);
  });

  it('keeps out a device that stopped being the owner\'s, from its first request on', async () => {
    await start();
    expect(await open(phone)).toBe(204);
    says(tailnet({ peers: { phone: { ID: 'n2CNTRL', UserID: TAGS, TailscaleIPs: ['100.64.0.2'], Tags: ['tag:server'] } } }));
    now += 2 * MINUTE;
    expect(await open(phone)).toBe(401);
  });

  it('asks again when the clock was set back, rather than trust an answer from later on', async () => {
    await start();
    expect(await open(phone)).toBe(204);
    says(tailnet({ peers: { phone: { ID: 'n2CNTRL', UserID: TAGS, TailscaleIPs: ['100.64.0.2'], Tags: ['tag:server'] } } }));
    now -= 120 * MINUTE;
    expect(await open(phone)).toBe(401);
    expect(asked()).toBe(2);
  });

  it('asks once for many requests at the same time, and not for every try of a stranger', async () => {
    await start();
    await Promise.all(Array.from({ length: 20 }, () => open(serve('100.64.0.77'))));
    expect(asked()).toBe(1);
    await open(serve('100.64.0.77'));
    expect(asked()).toBe(1);
    now += 10_000;
    await open(serve('100.64.0.77'));
    expect(asked()).toBe(2);
  });

  it('lets a new phone of the owner in without a restart', async () => {
    await start();
    expect(await open(serve('100.64.0.9'))).toBe(401);
    says(tailnet({ peers: { tablet: { ID: 'n9CNTRL', HostName: 'tablet', UserID: OWNER, TailscaleIPs: ['100.64.0.9'], Online: true } } }));
    now += 10_000;
    expect(await open(serve('100.64.0.9'))).toBe(204);
  });
});

describe('Alerts go only where the page would open', () => {
  const here = { host: '127.0.0.1:8471' };
  const phone = serve('100.64.0.2', 'dana@example.com');
  const colleague = serve('100.64.0.3', 'sam@example.com');
  const PUSH = 'https://fcm.googleapis.com/fcm/send/';
  let sent: string[] = [];
  beforeEach(() => {
    sent = [];
    vi.spyOn(webpush, 'sendNotification').mockImplementation(async (device) => {
      sent.push(device.endpoint.slice(PUSH.length));
      return { statusCode: 201, body: '', headers: {} };
    });
  });

  /** A browser opens Dusk and gives its subscription, as the page does at the start. */
  const opens = async (browser: string, headers: Record<string, string>) => (await app.inject({
    method: 'POST', url: '/api/push/subscribe', headers,
    payload: { endpoint: PUSH + browser, keys: { p256dh: 'key', auth: 'auth' } },
  })).statusCode;
  /** The browsers a test alert reaches, and the number that Settings shows. */
  const reaches = async (headers: Record<string, string> = here) => {
    sent = [];
    await app.inject({ method: 'POST', url: '/api/push/test', headers, payload: {} });
    const { pushStatus } = (await app.inject({ method: 'GET', url: '/api/snapshot', headers })).json();
    expect(pushStatus.subscriptionCount).toBe(sent.length);
    return [...sent].sort();
  };
  /** Asked after every browser here signed up, because a browser gets no alert for what came before it. */
  const question = (id: string) => ({
    id, fingerprint: id, kind: 'decision', status: 'open', priority: 'urgent', title: 'Pick a colour', summary: 'Pick a colour',
    threadId: null, askMessageId: null, askCreatedAt: '2099-01-01T00:00:00.000Z', metadata: {}, workspace: 'work',
  } as unknown as InboxCard);
  const alert = (id: string) => (made.sync as unknown as { push: PushService }).push.notifyForCard(question(id));
  /** The browsers the alert for a question reaches. */
  const asks = async (id: string) => {
    sent = [];
    await alert(id);
    return [...sent].sort();
  };
  const later = (ms: number) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + ms);
  };
  const again = async (config: Parameters<typeof start>[0] = {}) => {
    await app.close();
    await start(config, false);
  };

  it('reaches the owner\'s own browsers', async () => {
    await start({}, false);
    expect(await opens('phone', phone)).toBe(200);
    expect(await opens('laptop', here)).toBe(200);
    expect(await reaches()).toEqual(['laptop', 'phone']);
    expect(await asks('q1')).toEqual(['laptop', 'phone']);
    await again();
    expect(await reaches()).toEqual(['laptop', 'phone']);
  });

  it('sends nothing to a browser from before, until it opens Dusk again', async () => {
    await start({}, false);
    made.store.db.prepare('INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?)')
      .run(PUSH + 'phone', 'key', 'auth', '2026-01-01T00:00:00.000Z');
    expect(await reaches()).toEqual([]);
    expect(await asks('q1')).toEqual([]);
    expect(await opens('phone', phone)).toBe(200);
    expect(await reaches()).toEqual(['phone']);
    // The question was not marked as told while nobody could be told.
    expect(await asks('q1')).toEqual(['phone']);
  });

  it('stops for a person who is not let in any more', async () => {
    await start({ tailscaleUsers: ['sam@example.com'] }, false);
    expect(await opens('phone', phone)).toBe(200);
    expect(await opens('colleague', colleague)).toBe(200);
    expect(await reaches()).toEqual(['colleague', 'phone']);
    await again();
    expect(await opens('colleague', colleague)).toBe(401);
    expect(await asks('q1')).toEqual(['phone']);
    expect(await reaches()).toEqual(['phone']);
  });

  it('stops for a phone that left, also when a new one took over its address', async () => {
    await start({}, false);
    expect(await opens('lost', phone)).toBe(200);
    const next = { ...(tailnet().Peer as { phone: object }).phone, ID: 'n7CNTRL' };
    says(tailnet({ peers: { next } }));
    later(2 * 60_000);
    expect(await asks('q1')).toEqual([]);
    expect(await opens('new', phone)).toBe(200);
    expect(await asks('q1')).toEqual(['new']);
    expect(await reaches()).toEqual(['new']);
  });

  it('asks Tailscale nothing while no browser has alerts', async () => {
    await start({}, false);
    expect(await asks('q1')).toEqual([]);
    expect(await reaches()).toEqual([]);
    expect(asked()).toBe(0);
  });

  // Whoever sends an alert first asks whether it would reach anybody, and reads the card again only then.
  it('leaves an alert to the next sync when nobody could have had it until now', async () => {
    await start({}, false);
    expect(await opens('phone', phone)).toBe(200);
    says({ BackendState: 'NoState' });
    await again();
    expect(await reaches()).toEqual([]);
    says(tailnet());
    later(10_000);
    expect(await asks('q1')).toEqual([]);
    expect(await asks('q1')).toEqual(['phone']);
  });

  it('leaves an alert to the next sync when another path was sending it and failed meanwhile', async () => {
    await start({}, false);
    expect(await opens('phone', phone)).toBe(200);
    let fail = (_: Error) => {};
    vi.mocked(webpush.sendNotification).mockImplementationOnce(() => {
      sent.push('first try');
      return new Promise((_, reject) => { fail = reject; });
    });
    const first = alert('q1');
    await vi.waitFor(() => expect(sent).toEqual(['first try']));
    // The second path has to wait for Tailscale, and the first gives up before it answers.
    later(2 * 60_000);
    const second = alert('q1');
    fail(new Error('No answer'));
    expect(await Promise.all([first, second])).toEqual([false, false]);
    expect(sent).toEqual(['first try']);
    expect(await asks('q1')).toEqual(['phone']);
  });

  it('shows an open page the right number once Tailscale is up', async () => {
    await start({}, false);
    expect(await opens('phone', phone)).toBe(200);
    says({ BackendState: 'NoState' });
    await again();
    const stream = (await fetch(`${await app.listen({ port: 0, host: '127.0.0.1' })}/api/events`)).body!.getReader();
    let text = '';
    const shows = async (count: number) => {
      while (!text.includes(`"subscriptionCount":${count},`)) text += Buffer.from((await stream.read()).value!).toString();
      text = '';
    };
    await shows(0);
    says(tailnet());
    later(10_000);
    // As at the end of every sync.
    made.sync.announce();
    await shows(1);
    await stream.cancel();
  });

  it('stops when the access token changes, until the browser signs in with the new one', async () => {
    const withToken = (token: string) => ({ ...phone, authorization: `Bearer ${token}` });
    await start({}, false);
    expect(await opens('laptop', here)).toBe(200);
    await again({ apiToken: 'the-first-token' });
    expect(await opens('phone', withToken('the-first-token'))).toBe(200);
    expect(await reaches(withToken('the-first-token'))).toEqual(['phone']);
    const session = String((await app.inject({ method: 'POST', url: '/api/auth/session', headers: here,
      payload: { token: 'the-first-token' } })).headers['set-cookie']).match(/=([^;]+)/)![1];
    const kept = JSON.stringify(made.store.db.prepare('SELECT * FROM push_subscriptions').all());
    expect(kept).not.toContain('the-first-token');
    expect(kept).not.toContain(session);
    await again({ apiToken: 'the-second-token' });
    expect(await asks('q1')).toEqual([]);
    expect(await reaches(withToken('the-second-token'))).toEqual([]);
    expect(await opens('phone', withToken('the-second-token'))).toBe(200);
    expect(await asks('q1')).toEqual(['phone']);
  });
});
