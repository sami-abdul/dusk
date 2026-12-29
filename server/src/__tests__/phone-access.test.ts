import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { KEEP_NOTHING_HEADER, type AccessState, type PhoneCodeFate, type PhoneCodeResponse, type SignInRequest } from '@dusk/shared/types';
import { SIGNED_OUT } from '../access/asker.js';
import { OwnAddress } from '../access/own-address.js';
import { answersAt, servedAt, type ServedAt } from '../adapters/tailscale-serve.js';
import { createApp } from '../index.js';
import type { RuntimeConfig } from '../types.js';
import { readQr } from './qr-reader.js';

const NAME = 'laptop.example.ts.net';
const PORT = 8471;
const TOKEN = 'a-made-up-access-token';
const OWNER = 11, COLLEAGUE = 22;
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

let dir = '';
let now = 0;
let made: Awaited<ReturnType<typeof createApp>> | null = null;
const at = (file: string) => path.join(dir, file);

interface Tailnet {
  /** This computer's name now. */
  name?: string;
  state?: string;
  /** What `tailscale serve status --json` says. By default the machine's https address leads to this copy. */
  serve?: object;
}
const leadsTo = (port: number, name = NAME, httpsPort = 443) =>
  ({ TCP: { [httpsPort]: { HTTPS: true } }, Web: { [`${name}:${httpsPort}`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } } });
const FUNNEL = { AllowFunnel: { [`${NAME}:443`]: true } };
/** Only a path of the machine's https address leads to this copy. */
const atPath = (at: string) =>
  ({ TCP: { 443: { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { [at]: { Proxy: `http://127.0.0.1:${PORT}` } } } } });
/** A private address at another port leads to this copy as well. */
const besidePrivate = (serve: { TCP: object; Web: object }) => {
  const own = leadsTo(PORT, NAME, 8443);
  return { ...serve, TCP: { ...own.TCP, ...serve.TCP }, Web: { ...own.Web, ...serve.Web } };
};

function tailnet({ name = NAME, state = 'Running', serve = leadsTo(PORT, name) }: Tailnet = {}) {
  const device = (UserID: number, last: number) => ({
    ID: `n${last}CNTRL`, HostName: `device-${last}`, DNSName: `device-${last}.example.ts.net.`, UserID,
    TailscaleIPs: [`100.64.0.${last}`], Online: true,
  });
  fs.writeFileSync(at('status.json'), JSON.stringify({
    BackendState: state,
    CurrentTailnet: { Name: 'dana@example.com' },
    Self: { ...device(OWNER, 1), DNSName: `${name}.` },
    Peer: { phone: device(OWNER, 2), colleague: device(COLLEAGUE, 3) },
    User: {
      [OWNER]: { ID: OWNER, LoginName: 'dana@example.com' },
      [COLLEAGUE]: { ID: COLLEAGUE, LoginName: 'sam@example.com' },
    },
  }));
  fs.writeFileSync(at('serve.json'), JSON.stringify(serve));
}
const serveDoes = (script: string) => fs.writeFileSync(at('serve.sh'), script);
const DOES_IT = `cat > "$(dirname "$0")/serve.json" <<'END'
${JSON.stringify(leadsTo(PORT))}
END
printf 'Available within your tailnet:\\n\\nhttps://${NAME}/\\n|-- proxy http://127.0.0.1:${PORT}\\n\\nServe started and running in the background.\\n'
`;
/** What it says to somebody whom the computer does not let change its settings. */
const DENIES = `printf "Access denied: serve config denied\\n\\nUse 'sudo tailscale serve --bg 8471'.\\nTo not require root, use 'sudo tailscale set --operator=\\$USER' once.\\n" >&2
exit 1`;
const DENIED = {
  problem: 'forward', command: 'sudo tailscale serve --bg 8471',
  refused: "Access denied: serve config denied. Use 'sudo tailscale serve --bg 8471'. To not require root, use 'sudo tailscale set --operator=$USER' once.",
};
/** The commands that were run to lead an address somewhere. */
const ran = () => fs.readFileSync(at('ran'), 'utf8').split('\n').filter(Boolean);
/** How often Tailscale was asked where it leads. */
const askedWhere = () => fs.readFileSync(at('asked'), 'utf8').length;

/** The headers Tailscale Serve sends with a request from this address. It passes on the host the visitor wrote. */
const via = (address: string, host = NAME) =>
  ({ host, 'x-forwarded-host': host, 'x-forwarded-proto': 'https', 'x-forwarded-for': address });
const HERE = { host: `127.0.0.1:${PORT}` };
const OWNERS_PHONE = via('100.64.0.2');
const COLLEAGUES_PHONE = via('100.64.0.3');

type Headers = Record<string, string>;
const app = () => made!.app;
async function start(config: Partial<RuntimeConfig> = {}) {
  await made?.app.close();
  made = await createApp({
    dbPath: at('dusk.sqlite'), disableTimer: true, webDistDir: at('no-page'),
    configOverride: {
      port: PORT, host: '127.0.0.1', tailscaleUrl: `http://127.0.0.1:${PORT}`, apiToken: null,
      t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: at('no-t3-history'),
      wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      linearEnvFile: at('no-linear.env'), planeEnvFile: at('no-plane.env'), ...config,
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
  });
}
const get = (url: string, headers: Headers = HERE) => app().inject({ method: 'GET', url, headers });
const post = (url: string, payload: object = {}, headers: Headers = HERE) => app().inject({ method: 'POST', url, payload, headers });
const opens = async (headers: Headers) => (await get('/api/snapshot', headers)).statusCode;
const withToken = { ...HERE, authorization: `Bearer ${TOKEN}` };

const code = async (headers: Headers = HERE) => (await post('/api/access/code', {}, headers)).json() as PhoneCodeResponse;
const state = async (headers: Headers = HERE) => (await get('/api/access', headers)).json() as AccessState;
/** What became of a code, as the screen that shows it asks. */
const fate = async (id: string, headers: Headers = HERE) => (await get(`/api/access/code/${id}`, headers)).json() as PhoneCodeFate;
/** The link's code, as a phone's camera reads it. The page takes it from the address it was opened with. */
const linkOf = async (headers: Headers = HERE) => {
  const { code: made } = await code(headers);
  const { text } = readQr(made!.qr);
  expect(text.startsWith(`${made!.address}/#code=`)).toBe(true);
  return text.slice(text.indexOf('=') + 1);
};
const signIn = (body: SignInRequest & { token?: string }, headers: Headers = COLLEAGUES_PHONE) => post('/api/auth/session', body, headers);
/** The cookie the browser keeps, with what the server said about it. */
const kept = (res: Awaited<ReturnType<typeof signIn>>) => {
  const all = [res.headers['set-cookie'] ?? []].flat().map(String);
  const line = all.find((cookie) => /sign_in_\w+=[^;]/.test(cookie)) ?? '';
  return { cookie: line.split(';')[0], rules: line.split('; ').slice(1).sort(), all };
};
/** Signs a phone in with a fresh code and gives the headers it sends from then on. */
async function phoneIn(headers: Headers = COLLEAGUES_PHONE, body: Partial<SignInRequest> = {}, computer: Headers = HERE) {
  const res = await signIn({ link: await linkOf(computer), device: 'iphone', browser: 'safari', ...body }, headers);
  expect(res.statusCode).toBe(200);
  return { ...headers, cookie: kept(res).cookie };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-access-'));
  now = Date.parse('2026-06-01T10:00:00.000Z');
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  // At the ports Tailscale would take, nothing answers, whatever runs on this computer.
  const { connect } = net;
  vi.spyOn(net, 'connect').mockImplementation(((to: net.TcpNetConnectOpts) => {
    if (![443, 8443, 8444].includes(to.port)) return connect(to);
    const socket = new net.Socket();
    setImmediate(() => socket.destroy(new Error('Nothing answers there.')));
    return socket;
  }) as typeof net.connect);
  fs.writeFileSync(at('asked'), '');
  const unlessHeld = `while [ -e '${at('hold')}' ]; do sleep 0.02; done;`;
  // Stands in for the `tailscale` command.
  fs.writeFileSync(at('tailscale'), [
    '#!/bin/sh', `case "$1 $2" in`,
    `"status --json") cat '${at('status.json')}' ;;`,
    `"serve status") printf . >> '${at('asked')}'; ${unlessHeld} cat '${at('serve.json')}' ;;`,
    `"serve --bg") printf '%s\\n' "$*" >> '${at('ran')}'; . '${at('serve.sh')}' ;;`,
    '*) exit 2 ;;', 'esac',
  ].join('\n'), { mode: 0o700 });
  // What it does when somebody has it lead an address somewhere. By default it does so at once.
  fs.writeFileSync(at('ran'), '');
  serveDoes(DOES_IT);
  tailnet();
  vi.stubEnv('COMMAND_INBOX_CONFIG', at('workspaces.json'));
  vi.stubEnv('TAILSCALE_BIN', at('tailscale'));
});

afterEach(async () => {
  vi.useRealTimers();
  await made?.app.close();
  made = null;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('A code signs in once', () => {
  it('signs a phone in with the code of the link, and says so on the computer', async () => {
    await start({ apiToken: TOKEN });
    expect(await opens(COLLEAGUES_PHONE)).toBe(401);
    const { id } = (await code(withToken)).code!;
    expect(await fate(id, withToken)).toEqual({ works: true, usedBy: null });
    const res = await signIn({ link: await linkOf(withToken), device: 'iphone', browser: 'safari' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(TOKEN);
    const phone = { ...COLLEAGUES_PHONE, cookie: kept(res).cookie };
    expect(await opens(phone)).toBe(200);
    expect((await state(withToken)).signIns).toMatchObject([{ device: 'iphone', browser: 'safari', current: false }]);
    expect((await state(phone)).signIns[0].current).toBe(true);
    // Also when the phone shows a code of its own by then, for its copy on the Home Screen.
    expect((await code(phone)).code!.id).not.toBe(id);
    expect(await fate(id, withToken)).toEqual({ works: false, usedBy: { device: 'iphone', browser: 'safari' } });
  });

  it('works without an access token, for somebody who does not own the computer', async () => {
    await start();
    expect(await opens(COLLEAGUES_PHONE)).toBe(401);
    expect(await opens(await phoneIn())).toBe(200);
  });

  it('takes the short code typed by hand, however it is written', async () => {
    await start({ apiToken: TOKEN });
    const { typed } = (await code(withToken)).code!;
    expect(typed).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await signIn({ typed: ` ${typed.toLowerCase().replace('-', ' ')} ` })).statusCode).toBe(200);
  });

  it('refuses a code that was used, replaced or is too old', async () => {
    await start();
    const first = await linkOf();
    expect((await signIn({ link: first })).statusCode).toBe(200);
    const again = await signIn({ link: first });
    expect(again.statusCode).toBe(401);
    expect(again.json().error).toMatch(/used|too old/);
    expect(kept(again).cookie).toBe('');

    const old = await linkOf();
    const ids = [(await code()).code!.id];
    now += 9 * MINUTE;
    const newer = await linkOf();
    ids.push((await code()).code!.id);
    expect(newer).not.toBe(old);
    expect((await signIn({ link: old })).statusCode).toBe(401);
    expect((await fate(ids[1])).works).toBe(true);
    now += 10 * MINUTE;
    expect((await signIn({ link: newer })).statusCode).toBe(401);
    for (const id of ids) expect(await fate(id)).toEqual({ works: false, usedBy: null });
    expect((await state()).signIns).toHaveLength(1);
  });

  it('shows the same code while it is good for some minutes, so two screens never spoil each other', async () => {
    await start();
    const first = (await code()).code!;
    now += 5 * MINUTE;
    const second = (await code()).code!;
    expect(second).toMatchObject({ id: first.id, typed: first.typed, secondsLeft: 300 });
    expect((await signIn({ typed: first.typed })).statusCode).toBe(200);
    expect((await code()).code!.id).not.toBe(first.id);
  });

  it('signs in once when the answer was lost and the same page asks again', async () => {
    await start();
    const link = await linkOf();
    const mine = { link, tryId: 'a-random-name-of-this-page', device: 'iphone' } as const;
    const lost = kept(await signIn(mine)).cookie;
    const second = await signIn(mine);
    expect(second.statusCode).toBe(200);
    expect(await opens({ ...COLLEAGUES_PHONE, cookie: kept(second).cookie })).toBe(200);
    expect(await opens({ ...COLLEAGUES_PHONE, cookie: lost })).toBe(401);
    expect((await state()).signIns).toHaveLength(1);
    expect((await signIn({ link })).statusCode).toBe(401);
    expect((await signIn({ link, tryId: 'the-random-name-of-another' })).statusCode).toBe(401);
  });

  it('lets one of two phones in that use the same code at the same moment', async () => {
    await start();
    const link = await linkOf();
    const both = await Promise.all(['the-first-phone-of-two', 'the-second-phone-of-two'].map((tryId) => signIn({ link, tryId }, OWNERS_PHONE)));
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 401]);
    expect((await state()).signIns).toHaveLength(1);
  });

  it('does not let a signed-out phone use its own code again', async () => {
    await start();
    const mine = { link: await linkOf(), tryId: 'a-random-name-of-this-page' };
    expect((await signIn(mine)).statusCode).toBe(200);
    const [{ id }] = (await state()).signIns;
    expect((await app().inject({ method: 'DELETE', url: `/api/access/sign-ins/${id}`, headers: HERE })).statusCode).toBe(200);
    expect((await signIn(mine)).statusCode).toBe(401);
  });

  it('takes the access token by hand, also from a page that is older than the server', async () => {
    await start({ apiToken: TOKEN });
    for (const body of [{ typed: TOKEN }, { token: TOKEN }]) {
      const res = await signIn(body);
      expect(res.statusCode).toBe(200);
      expect(JSON.stringify(res.headers) + res.body).not.toContain(TOKEN);
      expect(await opens({ ...COLLEAGUES_PHONE, cookie: kept(res).cookie })).toBe(200);
    }
    expect((await signIn({ typed: 'another-token' })).statusCode).toBe(401);
  });

  it('keeps a browser that signs in again the same sign-in, so its other pages go on', async () => {
    await start({ apiToken: TOKEN });
    const phone = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    const other = await listen('/api/events', phone);
    now += DAY;
    const res = await signIn({ typed: TOKEN, tryId: 'a-random-name-of-this-page', device: 'iphone', browser: 'home' }, phone);
    expect(res.statusCode).toBe(200);
    expect(kept(res).cookie).toBe(phone.cookie);
    expect((await state(withToken)).signIns).toMatchObject([{ browser: 'home', signedInAt: new Date(now).toISOString() }]);
    expect(await opens(phone)).toBe(200);
    expect(other.ended()).toBe(false);
    await other.end();
  });

  it('makes no sign-in on this computer where it gets in without one, and leaves the code to the phone', async () => {
    await start();
    const link = await linkOf();
    const res = await signIn({ link }, HERE);
    expect(res.statusCode).toBe(200);
    expect(res.headers).not.toHaveProperty('set-cookie');
    expect((await state()).signIns).toEqual([]);
    expect((await signIn({ link: 'wrong' }, HERE)).statusCode).toBe(401);
    expect((await signIn({ link })).statusCode).toBe(200);
  });

  it('refuses a body it does not know, and any word for a device that is not on the list', async () => {
    await start();
    const link = await linkOf();
    for (const body of [{}, { link, typed: link }, { link, device: '<b>phone</b>' }, { link, browser: 'curl' }, { link: 'x'.repeat(129) }, { link, more: 1 }]) {
      expect((await signIn(body as SignInRequest)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await state()).signIns).toEqual([]);
  });

  it('keeps the reminder of a phone until a phone signed in, and leaves the draft of setup as it was', async () => {
    await start();
    const setup = async () => (await get('/api/onboarding/state')).json().state;
    const before = await setup();
    await phoneIn(COLLEAGUES_PHONE, { device: 'mac' });
    expect((await setup()).mobile.paired).toBe(false);
    await phoneIn();
    expect((await setup()).mobile.paired).toBe(true);
    expect((await setup()).version).toBe(before.version);
  });
});

describe('The cookie', () => {
  it('is bound to the exact host over https, and holds a random value and nothing else', async () => {
    await start({ apiToken: TOKEN });
    const { cookie, rules } = kept(await signIn({ link: await linkOf(withToken) }));
    expect(cookie).toMatch(/^__Host-command_inbox_sign_in_[0-9a-f]{8}=[A-Za-z0-9_-]{43}$/);
    expect(rules).toEqual(['HttpOnly', `Max-Age=${90 * 24 * 3600}`, 'Path=/', 'SameSite=Strict', 'Secure']);
  });

  it('works over plain http, where a browser takes no such cookie', async () => {
    await start({ apiToken: TOKEN });
    const { cookie, rules } = kept(await signIn({ typed: TOKEN }, HERE));
    expect(cookie).not.toContain('__Host-');
    expect(rules).not.toContain('Secure');
    expect(await opens({ ...HERE, cookie })).toBe(200);
  });

  it('counts over https only under the name that no other computer of the network can set', async () => {
    await start();
    const guest = await phoneIn();
    const planted = guest.cookie.replace('__Host-', '');
    expect(await opens({ ...COLLEAGUES_PHONE, cookie: planted })).toBe(401);
    await signOut();
    // So nobody who was signed out can make a phone of the owner's look like theirs.
    const own = { ...OWNERS_PHONE, cookie: planted };
    expect(await opens(own)).toBe(200);
    expect(await opens(OWNERS_PHONE)).toBe(200);
  });

  describe('of the page in T3\'s window', () => {
    const OWN_PAGE = { ...HERE, origin: `http://${HERE.host}`, 'sec-fetch-site': 'same-origin' };
    const inT3 = async (headers: Headers = OWN_PAGE) => signIn({ typed: TOKEN, device: 'mac', browser: 't3' }, headers);

    it('is one of its own that stays inside that window', async () => {
      await start({ apiToken: TOKEN });
      const { cookie, rules } = kept(await inT3());
      expect(cookie).toMatch(/^__Host-command_inbox_sign_in_[0-9a-f]{8}_in_t3=[A-Za-z0-9_-]{43}$/);
      expect(rules).toEqual(['HttpOnly', `Max-Age=${90 * 24 * 3600}`, 'Partitioned', 'Path=/', 'SameSite=None', 'Secure']);
      expect(await opens({ ...OWN_PAGE, cookie })).toBe(200);
      expect((await state({ ...OWN_PAGE, cookie })).signIns).toMatchObject([{ device: 'mac', browser: 't3', current: true }]);
      // Every other browser goes on with the strict one.
      expect(kept(await signIn({ typed: TOKEN, device: 'mac', browser: 'chrome' }, OWN_PAGE)).rules).toContain('SameSite=Strict');
    });

    it('opens nothing for a request that does not come from Dusk\'s own page', async () => {
      await start({ apiToken: TOKEN });
      const { cookie } = kept(await inT3());
      // A frame of anybody else in T3's window sends it too.
      for (const site of ['cross-site', 'same-site']) expect(await opens({ ...HERE, cookie, 'sec-fetch-site': site }), site).toBe(403);
      for (const more of [{}, { 'sec-fetch-site': 'none' }, { 'sec-fetch-site': 'same-origin, cross-site' }] as Record<string, string>[]) expect(await opens({ ...HERE, cookie, ...more })).toBe(401);
      expect(await opens({ ...HERE, cookie, 'sec-fetch-site': 'same-origin', origin: 'https://elsewhere.example' })).toBe(403);
      // Nor does the value open anything under the name of the strict one that another site cannot send.
      expect(await opens({ ...OWN_PAGE, cookie: cookie.replace('_in_t3', '_in_t4') })).toBe(401);
    });

    it('is not given for a wrong token, and ends with its sign-in', async () => {
      await start({ apiToken: TOKEN });
      const wrong = await signIn({ typed: 'not-the-token', device: 'mac', browser: 't3' }, OWN_PAGE);
      expect([wrong.statusCode, wrong.headers['set-cookie']]).toEqual([401, undefined]);
      const own = { ...OWN_PAGE, cookie: kept(await inT3()).cookie };
      const [{ id }] = (await state(own)).signIns;
      now += 61 * MINUTE;
      // Used on, it stays, under the rules it came with.
      const renewed = kept(await get('/api/snapshot', own));
      expect([renewed.cookie, renewed.rules]).toEqual([own.cookie, expect.arrayContaining(['Partitioned', 'SameSite=None', 'Secure'])]);
      // Whoever gets in another way drops it, and a browser drops it only under the same rules.
      const other = await get('/api/snapshot', { ...own, cookie: own.cookie.replace(/=.*/, '=ended'), authorization: `Bearer ${TOKEN}` });
      expect(kept(other).all).toEqual([`${own.cookie.split('=')[0]}=; HttpOnly; SameSite=None; Secure; Partitioned; Path=/; Max-Age=0`]);
      await app().inject({ method: 'DELETE', url: `/api/access/sign-ins/${id}`, headers: withToken });
      expect(await opens(own)).toBe(401);
    });
  });

  it('is found over plain http beside another one of the same name', async () => {
    await start({ apiToken: TOKEN });
    const { cookie } = kept(await signIn({ typed: TOKEN }, HERE));
    const another = cookie.replace(/=.*/, '=somebody-else-set-this');
    for (const both of [`${cookie}; ${another}`, `${another}; ${cookie}`]) expect(await opens({ ...HERE, cookie: both })).toBe(200);
  });

  it('believes the scheme only on a connection from this computer', async () => {
    await start({ apiToken: TOKEN });
    const res = await app().inject({ method: 'POST', url: '/api/auth/session', headers: { ...HERE, 'x-forwarded-proto': 'https' },
      payload: { typed: TOKEN }, remoteAddress: '192.0.2.7' });
    expect(kept(res).cookie).not.toContain('__Host-');
    expect(kept(res).rules).toContain('Secure');
  });

  it('has a name of its own for each copy, because one computer can run two and cookies know no ports', async () => {
    await start({ apiToken: TOKEN });
    const first = kept(await signIn({ typed: TOKEN })).cookie;
    await start({ apiToken: TOKEN });
    const same = kept(await signIn({ typed: TOKEN })).cookie;
    expect(same.split('=')[0]).toBe(first.split('=')[0]);
    await made!.app.close();
    made = null;
    fs.rmSync(at('dusk.sqlite'));
    await start({ apiToken: TOKEN });
    const second = kept(await signIn({ typed: TOKEN })).cookie;
    expect(second.split('=')[0]).not.toBe(first.split('=')[0]);
    // The browser sends both to both.
    expect(await opens({ ...COLLEAGUES_PHONE, cookie: `${first}; ${second}` })).toBe(200);
  });

  it('leaves only hashes in the database', async () => {
    await start({ apiToken: TOKEN });
    const link = await linkOf(withToken);
    const { typed } = (await code(withToken)).code!;
    const secret = kept(await signIn({ link })).cookie.split('=')[1];
    const db = made!.store.db;
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    const all = tables.map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())).join('\n');
    expect(secret).toHaveLength(43);
    for (const text of [secret, link, typed, typed.replace('-', ''), TOKEN]) expect(all).not.toContain(text);
  });

  it('drops the cookie from before the update, and says that nobody was signed out', async () => {
    await start({ apiToken: TOKEN });
    const old = crypto.createHmac('sha256', TOKEN).update('command-inbox-session-v1').digest('hex');
    const before = { ...COLLEAGUES_PHONE, cookie: `command_inbox_session=${old}` };
    const refused = await get('/api/snapshot', before);
    expect(refused.statusCode).toBe(401);
    expect(refused.headers).not.toHaveProperty(KEEP_NOTHING_HEADER);
    expect((await get('/api/snapshot', { ...before, cookie: 'command_inbox_session=wrong' })).headers).toHaveProperty(KEEP_NOTHING_HEADER);
    expect(kept(await signIn({ typed: TOKEN }, before)).all.join('\n')).toMatch(/command_inbox_session=;.*Max-Age=0/);
  });
});

describe('A phone stays signed in until it is signed out', () => {
  it('is still in after the server was restarted', async () => {
    await start({ apiToken: TOKEN });
    const phone = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    await start({ apiToken: TOKEN });
    expect(await opens(phone)).toBe(200);
  });

  it('lasts for 90 days after its last use', async () => {
    await start();
    const phone = await phoneIn();
    for (let i = 0; i < 3; i++) {
      now += 80 * DAY;
      expect(await opens(phone)).toBe(200);
    }
    now += 91 * DAY;
    expect(await opens(phone)).toBe(401);
    expect((await state()).signIns).toEqual([]);
  });

  it('makes the browser keep the cookie longer once an hour, and never through the live stream', async () => {
    await start();
    const phone = await phoneIn();
    const renewed = async (url = '/api/snapshot') => kept(await get(url, phone));
    now += 30 * MINUTE;
    expect((await renewed()).cookie).toBe('');
    now += 31 * MINUTE;
    const { cookie, rules } = await renewed();
    expect(cookie).toBe(phone.cookie);
    expect(rules).toContain('Secure');
    expect((await renewed()).cookie).toBe('');
    // The stream's answer cannot carry the cookie, so it leaves the hour to the next request.
    now += 2 * HOUR;
    const stream = await listen('/api/events', phone);
    await stream.end();
    expect((await renewed()).cookie).toBe(phone.cookie);
  });

  it.each([
    ['another access token', TOKEN, 'the-next-token'],
    ['the first access token', undefined, TOKEN],
    ['no access token any more', TOKEN, undefined],
  ])('ends with %s', async (_what, first, second) => {
    await start({ apiToken: first });
    const computer = first ? withToken : HERE;
    const phone = await phoneIn(COLLEAGUES_PHONE, {}, computer);
    expect(await opens(phone)).toBe(200);
    await start({ apiToken: second });
    expect(await opens(phone)).toBe(401);
    // Also when the first one comes back.
    await start({ apiToken: first });
    expect(await opens(phone)).toBe(401);
  });

  it('stays when its person is taken out of the list for Tailscale, because the owner showed the code', async () => {
    await start({ tailscaleUsers: ['sam@example.com'] });
    const phone = await phoneIn();
    await start();
    expect(await opens(COLLEAGUES_PHONE)).toBe(401);
    expect(await opens(phone)).toBe(200);
  });
});

/** Where a real connection to this copy leads. */
async function connection(path: string, headers: Headers) {
  const address = app().server.address() ?? (await app().listen({ port: 0, host: '127.0.0.1' }), app().server.address());
  return { host: '127.0.0.1', port: (address as { port: number }).port, path, headers };
}
/** Opens a live stream on a real connection, as a page does. */
async function listen(url: string, headers: Headers) {
  let ended = false;
  let text = '';
  const req = http.get(await connection(url, headers));
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => { req.once('response', resolve); req.once('error', reject); });
  res.on('data', (part: Buffer) => { text += part.toString(); });
  res.on('close', () => { ended = true; });
  return {
    status: res.statusCode,
    text: () => text,
    ended: () => ended,
    end: async () => { req.destroy(); await vi.waitFor(() => expect(ended).toBe(true)); },
  };
}
const signOut = async (headers: Headers = HERE, which = 0) => {
  const { signIns } = await state(headers);
  return app().inject({ method: 'DELETE', url: `/api/access/sign-ins/${signIns[which].id}`, headers });
};

describe('Signing out', () => {
  /** The owner's phone at an address of the settings, which Dusk answers to while Tailscale is silent. */
  const ownersPhone = via('100.64.0.2', 'dusk.example.test');

  it('refuses the phone at once and tells its page to keep nothing', async () => {
    await start({ apiToken: TOKEN });
    const phone = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    const res = await signOut(withToken);
    expect(res.statusCode).toBe(200);
    expect((res.json() as AccessState).signIns).toEqual([]);
    const refused = await get('/api/snapshot', phone);
    expect(refused.statusCode).toBe(401);
    expect(refused.headers).toHaveProperty(KEEP_NOTHING_HEADER);
  });

  it('ends a code that nobody used yet, because the phone may have seen it', async () => {
    await start({ apiToken: TOKEN });
    const phone = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    const link = await linkOf(phone);
    const { id, typed } = (await code(phone)).code!;
    await signOut(withToken);
    expect(await fate(id, withToken)).toEqual({ works: false, usedBy: null });
    for (const body of [{ link }, { typed }]) expect((await signIn(body, phone)).statusCode).toBe(401);
    await phoneIn(COLLEAGUES_PHONE, {}, withToken);
  });

  it('ends the live updates of that phone and of no other', async () => {
    await start({ apiToken: TOKEN });
    const lost = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    const other = await phoneIn(COLLEAGUES_PHONE, { device: 'android' }, withToken);
    const [lostPage, otherPage] = [await listen('/api/events', lost), await listen('/api/events', other)];
    expect([lostPage.status, otherPage.status]).toEqual([200, 200]);
    const { signIns } = await state(withToken);
    const { id } = signIns.find((row) => row.device === 'iphone')!;
    await app().inject({ method: 'DELETE', url: `/api/access/sign-ins/${id}`, headers: withToken });
    await vi.waitFor(() => expect(lostPage.ended()).toBe(true));
    expect(otherPage.ended()).toBe(false);
    expect((await listen('/api/events', lost)).status).toBe(401);
    await otherPage.end();
  });

  it('stops the alerts of that phone and of no other, with nothing else to clear', async () => {
    const sent: string[] = [];
    const leadTo = new Set<string>();
    vi.spyOn(webpush, 'sendNotification').mockImplementation(async ({ endpoint }, payload) => {
      sent.push(endpoint.split('/').at(-1)!);
      leadTo.add(JSON.parse(String(payload)).url);
      return { statusCode: 201, body: '', headers: {} };
    });
    await start({ apiToken: TOKEN });
    const lost = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    const other = await phoneIn(COLLEAGUES_PHONE, { device: 'android' }, withToken);
    for (const [name, headers] of [['lost', lost], ['other', other]] as const) {
      expect((await post('/api/push/subscribe', { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: 'k', auth: 'a' } }, headers)).statusCode).toBe(200);
    }
    await post('/api/push/test', {}, withToken);
    expect(sent.sort()).toEqual(['lost', 'other']);
    // With no host in it, since the address in the settings can be one that no phone opens.
    expect([...leadTo]).toEqual(['/']);
    const { signIns } = await state(withToken);
    await app().inject({ method: 'DELETE', url: `/api/access/sign-ins/${signIns.find((row) => row.device === 'iphone')!.id}`, headers: withToken });
    sent.length = 0;
    await post('/api/push/test', {}, withToken);
    expect(sent).toEqual(['other']);
  });

  it('keeps the owner\'s own lost phone out although Tailscale would let it in, until a new code', async () => {
    await start();
    expect(await opens(OWNERS_PHONE)).toBe(200);
    const phone = await phoneIn(OWNERS_PHONE);
    await signOut();
    expect(await opens(phone)).toBe(401);
    expect(await opens(OWNERS_PHONE)).toBe(401);
    await start();
    expect(await opens(OWNERS_PHONE)).toBe(401);
    // It is the owner's, so nothing says to add its login to a file.
    expect((await get('/api/health', OWNERS_PHONE)).json()).not.toHaveProperty('tailscaleLogin');
    await phoneIn(OWNERS_PHONE);
    expect(await opens(OWNERS_PHONE)).toBe(200);
  });

  it.each([
    ['until it is signed out', false],
    ['only when it signed in', true],
  ])('keeps it out also when Tailscale was silent %s', async (_when, usedAfter) => {
    fs.rmSync(at('status.json'));
    await start({ tailscaleUrl: 'https://dusk.example.test' });
    const phone = await phoneIn(ownersPhone);
    expect(await opens(phone)).toBe(200);
    const back = () => { tailnet(); now += 6 * SECOND; };
    if (usedAfter) {
      back();
      expect(await opens(phone)).toBe(200);
      await vi.waitFor(() => expect(made!.store.db.prepare('SELECT tailscale_device AS id FROM sign_ins').get()!.id).toBe('n2CNTRL'));
      await signOut();
    } else {
      await signOut();
      back();
      // Its own cookie gives it away.
      expect(await opens(phone)).toBe(401);
    }
    expect(await opens(ownersPhone)).toBe(401);
  });

  it('lets it in again after a new code, also when Tailscale was silent then', async () => {
    const tailscaleUrl = 'https://dusk.example.test';
    await start({ tailscaleUrl });
    const lost = await phoneIn(ownersPhone);
    await opens(lost);
    await signOut();
    expect(await opens(ownersPhone)).toBe(401);
    now += MINUTE;
    fs.rmSync(at('status.json'));
    await start({ tailscaleUrl });
    const found = await phoneIn(lost);
    // The browser keeps the new cookie alone.
    expect(found.cookie).not.toBe(lost.cookie);
    tailnet();
    now += 6 * SECOND;
    expect(await opens(found)).toBe(200);
    await vi.waitFor(async () => expect(await opens(ownersPhone)).toBe(200));
    // Another sign-in of the same phone, older than this one's end, changes nothing about it.
    const second = await phoneIn(ownersPhone, { browser: 'home' });
    await opens(second);
    now += MINUTE;
    const { signIns } = await state();
    await app().inject({ method: 'DELETE', url: `/api/access/sign-ins/${signIns.find((row) => row.browser === 'home')!.id}`, headers: HERE });
    expect(await opens(found)).toBe(200);
    expect(await opens(ownersPhone)).toBe(401);
    // Also when the new code is for the one that is still signed in.
    await phoneIn(found);
    expect(await opens(ownersPhone)).toBe(200);
  });

  it('ends a page that this phone opened without its sign-in too', async () => {
    await start();
    const page = await listen('/api/events', OWNERS_PHONE);
    expect(page.status).toBe(200);
    await phoneIn(OWNERS_PHONE);
    await signOut();
    await vi.waitFor(() => expect(page.ended()).toBe(true));
  });

  it('is written down for the person to see, like signing in', async () => {
    await start();
    await phoneIn();
    await signOut();
    const { recentAudit } = (await get('/api/snapshot')).json();
    expect(recentAudit.map((entry: { summary: string }) => entry.summary)).toEqual(['iPhone, Safari signed out', 'iPhone, Safari signed in']);
  });
});

describe('Alerts of a browser that signed in before the update', () => {
  it('go on and are counted until it signs in again, or until the person ends them', async () => {
    const sent: string[] = [];
    vi.spyOn(webpush, 'sendNotification').mockImplementation(async ({ endpoint }) => {
      sent.push(endpoint.split('/').at(-1)!);
      return { statusCode: 201, body: '', headers: {} };
    });
    const alerted = async () => {
      sent.length = 0;
      await post('/api/push/test', {}, withToken);
      return [...sent].sort();
    };
    const signUp = (name: string, headers: Headers) =>
      post('/api/push/subscribe', { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: 'k', auth: 'a' } }, headers);
    await start({ apiToken: TOKEN });
    // The token was all they brought then.
    for (const name of ['one', 'two', 'three']) await signUp(name, withToken);
    expect((await state(withToken)).oldAlerts).toBe(3);
    expect(await alerted()).toEqual(['one', 'three', 'two']);
    const phone = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    await signUp('one', phone);
    expect((await state(withToken)).oldAlerts).toBe(2);
    const ended = await app().inject({ method: 'DELETE', url: '/api/access/old-alerts', headers: withToken });
    expect(ended.json()).toMatchObject({ oldAlerts: 0, signIns: [{ device: 'iphone' }] });
    expect(await alerted()).toEqual(['one']);
    const { recentAudit } = (await get('/api/snapshot', withToken)).json();
    expect(recentAudit[0].summary).toBe('Ended the alerts from before the update');
  });
});

describe('The rule is asked again right before a request acts', () => {
  const COPIES: [string, Partial<RuntimeConfig>, Headers, Headers][] = [
    ['with an access token', { apiToken: TOKEN }, COLLEAGUES_PHONE, withToken],
    ['that lets the owner\'s Tailscale devices in', {}, OWNERS_PHONE, HERE],
  ];
  /** Sends the head of a request, which Dusk lets in. The call sends the rest. */
  async function begin(url: string, payload: object | string, headers: Headers) {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const req = http.request({
      ...await connection(url, { 'content-type': 'application/json', ...headers, 'content-length': `${body.length}`, expect: '100-continue' }),
      method: 'POST',
    });
    const answer = once(req, 'response') as Promise<[http.IncomingMessage]>;
    req.flushHeaders();
    await once(req, 'continue');
    return async () => {
      req.end(body);
      const [res] = await answer;
      let text = '';
      for await (const part of res) text += part;
      return { statusCode: res.statusCode, headers: res.headers, json: () => JSON.parse(text) };
    };
  }
  const isRefused = ({ statusCode, headers, json }: { statusCode?: number; headers: object; json: () => unknown }) => {
    expect({ statusCode, answer: json() }).toEqual({ statusCode: 401, answer: { error: 'Not signed in' } });
    expect(headers).toHaveProperty(KEEP_NOTHING_HEADER);
  };
  /** While it is held, neither the `tailscale` command nor the reader of T3's history answers. */
  const hold = () => fs.writeFileSync(at('hold'), '');
  const letGo = () => fs.rmSync(at('hold'));

  it.each(COPIES)('before a code is made, once the request is here, on a copy %s', async (_which, config, phone, computer) => {
    await start(config);
    const lost = await phoneIn(phone, {}, computer);
    const finish = await begin('/api/access/code', {}, lost);
    await signOut(computer);
    isRefused(await finish());
    // The same request before the sign-out does get one.
    const other = await phoneIn(phone, {}, computer);
    expect((await (await begin('/api/access/code', {}, other))()).json().code).toHaveProperty('typed');
  });

  it.each(COPIES)('before a code is made, after the wait for Tailscale, on a copy %s', async (_which, config, phone, computer) => {
    await start(config);
    const lost = await phoneIn(phone, {}, computer);
    const asked = askedWhere();
    hold();
    const waiting = post('/api/access/code', {}, lost);
    await vi.waitFor(() => expect(askedWhere()).toBe(asked + 1));
    await signOut(computer);
    letGo();
    isRefused(await waiting);
  });

  it.each([['a file is kept', '/api/uploads'], ['a recording is written out', '/api/voice/transcribe']])('before %s, once it is here', async (_what, url) => {
    await start();
    const lost = await phoneIn();
    const file = ['--part', 'content-disposition: form-data; name="file"; filename="note.txt"', '', 'A made-up note. '.repeat(20), '--part--', ''].join('\r\n');
    const finish = await begin(url, file, { ...lost, 'content-type': 'multipart/form-data; boundary=part' });
    await signOut();
    isRefused(await finish());
    expect(fs.existsSync(at('uploads')) ? fs.readdirSync(at('uploads')) : []).toEqual([]);
  });

  it('before Tailscale is told to lead an address here', async () => {
    await start({ apiToken: TOKEN });
    const lost = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    tailnet({ serve: {} });
    const asked = askedWhere();
    hold();
    const waiting = post('/api/access/address', {}, lost);
    await vi.waitFor(() => expect(askedWhere()).toBe(asked + 1));
    await signOut(withToken);
    letGo();
    isRefused(await waiting);
    expect(ran()).toEqual([]);
  });

  it('and a request has five minutes to arrive', async () => {
    await start();
    expect(app().server.requestTimeout).toBe(5 * MINUTE);
  });

  /** A copy with a card, a `t3` command and a reader of T3's history that both stand in for the real ones. */
  async function withCard() {
    const lines = (file: string) => (fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8').trimEnd().split('\n') : []);
    fs.writeFileSync(at('t3'), `#!/bin/sh\n{ cat; echo; } >> '${at('sent')}'; echo '{"messageId":"message-1"}'\n`, { mode: 0o700 });
    fs.writeFileSync(at('reader'), `#!/bin/sh\necho read >> '${at('read')}'; while [ -e '${at('hold')}' ]; do sleep 0.02; done; echo '[]'\n`, { mode: 0o700 });
    await start({
      apiToken: TOKEN, t3DataDir: at('userdata'), t3CliBin: at('t3'), t3HistoryBin: at('reader'), excludeThreadTitlePatterns: ['a title nobody uses'],
    });
    const { card } = made!.store.upsertCard({
      fingerprint: 'colour', kind: 'decision', workspace: 'work', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
      title: 'Pick a colour', summary: 'Pick a colour', body: 'Pick a colour', recommendedDefault: null, defaultDeadlinePkt: null,
      reversibleDefault: false, items: [], threadId: 'thread-1', threadTitle: 'Header', threadLink: null, sourceRef: null, sender: null,
      channel: null, buriedTurns: 0, askCreatedAt: new Date(now).toISOString(), snoozedUntil: null, resolvedAt: null, resolutionNote: null,
      appliedRuleIds: [], askMessageId: 'ask-1', metadata: {},
    });
    const lost = await phoneIn(COLLEAGUES_PHONE, {}, withToken);
    return {
      url: `/api/cards/${card.id}/reply`, answer: { message: 'The blue one', clientRequestId: 'answer-1' }, lost,
      sent: () => lines('sent'), reads: () => lines('read').length,
    };
  }
  /** Nothing went to T3, and the same answer from another phone still can. */
  async function isStillOpen({ url, answer, sent }: Awaited<ReturnType<typeof withCard>>) {
    expect(sent()).toEqual([]);
    const other = await phoneIn(COLLEAGUES_PHONE, { device: 'android' }, withToken);
    expect((await post(url, answer, other)).json()).toMatchObject({ ok: true });
    expect(sent()).toEqual(['The blue one']);
  }

  it('before a card is answered, once the request is here', async () => {
    const copy = await withCard();
    const finish = await begin(copy.url, copy.answer, copy.lost);
    await signOut(withToken);
    isRefused(await finish());
    await isStillOpen(copy);
  });

  it('before a card is answered, after the wait for T3', async () => {
    const copy = await withCard();
    const reads = copy.reads();
    hold();
    const waiting = post(copy.url, copy.answer, copy.lost);
    await vi.waitFor(() => expect(copy.reads()).toBeGreaterThan(reads));
    await signOut(withToken);
    letGo();
    expect((await waiting).json()).toMatchObject({ error: SIGNED_OUT, dispatchFailedBeforeDelivery: true });
    await isStillOpen(copy);
  });
});

describe('Who is refused and keeps what was typed', () => {
  const told = async (headers: Headers) => {
    const refused = await get('/api/snapshot', headers);
    expect(refused.statusCode).toBe(401);
    return refused.headers[KEEP_NOTHING_HEADER] ? 'to keep nothing' : refused.headers['retry-after'] ? 'to ask again' : 'to sign in';
  };

  it('is a device nobody knows now because Tailscale does not answer, and never a stranger', async () => {
    const tailscaleUrl = `https://${NAME}`;
    await start({ tailscaleUrl });
    expect(await told(COLLEAGUES_PHONE)).toBe('to keep nothing');
    fs.rmSync(at('status.json'));
    await start({ tailscaleUrl });
    expect(await told(OWNERS_PHONE)).toBe('to ask again');
    // A phone that was signed out keeps nothing, whatever Tailscale would say.
    const phone = await phoneIn(OWNERS_PHONE);
    await signOut();
    expect(await told(phone)).toBe('to keep nothing');
    // One whose sign-in ended with the access token was not.
    await start({ tailscaleUrl, apiToken: TOKEN });
    const other = await phoneIn(OWNERS_PHONE, {}, withToken);
    await start({ tailscaleUrl });
    expect(await told(other)).toBe('to ask again');
  });

  it('is not a stranger behind another proxy on a computer without Tailscale, who is no riddle', async () => {
    fs.rmSync(at('tailscale'));
    await start({ tailscaleUrl: 'https://dusk.example.test' });
    expect(await told(via('203.0.113.9', 'dusk.example.test'))).toBe('to keep nothing');
  });

  it('is a device that comes through Tailscale while its command is away, as during an update of it', async () => {
    const byServe = (phone: Headers) => ({ ...phone, 'tailscale-user-login': 'dana@example.com', 'tailscale-headers-info': 'https://tailscale.com/s/serve-headers' });
    const command = fs.readFileSync(at('tailscale'));
    const away = () => fs.rmSync(at('tailscale'));
    const back = () => { fs.writeFileSync(at('tailscale'), command, { mode: 0o700 }); now += 6 * SECOND; };
    away();
    await start({ tailscaleUrl: `https://${NAME}` });
    expect(await told(byServe(OWNERS_PHONE))).toBe('to ask again');
    back();
    expect(await opens(byServe(OWNERS_PHONE))).toBe(200);
    expect(await told(byServe(COLLEAGUES_PHONE))).toBe('to keep nothing');
    // The last answer counts for an hour, and then nobody can say.
    away();
    now += 30 * MINUTE;
    expect(await opens(byServe(OWNERS_PHONE))).toBe(200);
    now += 31 * MINUTE;
    expect(await told(byServe(OWNERS_PHONE))).toBe('to ask again');
    back();
    expect(await opens(byServe(OWNERS_PHONE))).toBe(200);
  });

  it('is a browser on this computer when the access token was set or changed, and no phone', async () => {
    await start();
    expect(await opens(HERE)).toBe(200);
    await start({ apiToken: 'the-first-token' });
    expect(await told(HERE)).toBe('to sign in');
    expect(await told({ ...HERE, 'x-forwarded-for': '127.0.0.1' })).toBe('to keep nothing');
    const here = async (typed: string) => ({ ...HERE, cookie: kept(await signIn({ typed }, HERE)).cookie });
    const before = await here('the-first-token');
    const phone = await phoneIn(COLLEAGUES_PHONE, {}, before);
    await start({ apiToken: TOKEN });
    expect(await told(before)).toBe('to sign in');
    expect(await told(phone)).toBe('to keep nothing');
    const after = await here(TOKEN);
    await signOut(withToken);
    expect(await told(after)).toBe('to keep nothing');
  });

  it('is a browser whose sign-in ended, once it got in another way', async () => {
    const tailscaleUrl = `https://${NAME}`;
    await start({ apiToken: TOKEN, tailscaleUrl });
    const phone = await phoneIn(OWNERS_PHONE, {}, withToken);
    // All sign-ins end with the token, and Tailscale lets the owner's phone in.
    await start({ tailscaleUrl });
    const back = await get('/api/snapshot', phone);
    expect(back.statusCode).toBe(200);
    expect(kept(back).all).toEqual([`${phone.cookie.split('=')[0]}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0; Secure`]);
    // So the browser brings no cookie any more, and an outage of Tailscale is no signing out for it.
    expect(kept(await get('/api/snapshot', OWNERS_PHONE)).all).toEqual([]);
    fs.rmSync(at('status.json'));
    await start({ tailscaleUrl });
    expect(await told(OWNERS_PHONE)).toBe('to ask again');
  });

  it('tells the browser to keep no answer', async () => {
    await start();
    for (const url of ['/api/snapshot', '/api/health', '/api/access', '/api/onboarding/state', '/api/automation/settings', '/api/media?path=/nowhere']) {
      expect(String((await get(url)).headers['cache-control']), url).toContain('no-store');
    }
    expect(String((await get('/api/snapshot', COLLEAGUES_PHONE)).headers['cache-control'])).toContain('no-store');
  });
});

describe('The address asked for never lets anybody in', () => {
  it.each(['127.0.0.1:8471', '127.0.0.1', 'localhost', 'localhost:8471', '[::1]', '[::1]:8471'])(
    'takes a visitor who writes %s for the visitor they are', async (host) => {
      await start();
      expect(await opens(via('100.64.0.3', host))).toBe(401);
      expect(await opens({ host, 'x-real-ip': '100.64.0.3' })).toBe(401);
      await start({ apiToken: TOKEN });
      expect(await opens(via('100.64.0.2', host))).toBe(401);
    });
});

describe('Guessing is limited and locks nobody out', () => {
  let tries = 0;
  const wrong = (from: Headers = COLLEAGUES_PHONE) => signIn({ typed: `wrong-${++tries}` }, from);
  const address = (i: number) => via(`203.0.${i >> 8}.${i & 255}`);

  it('closes the typed way for a visitor after ten wrong tries, for a minute', async () => {
    await start({ apiToken: TOKEN });
    for (let i = 0; i < 10; i++) expect((await wrong()).statusCode).toBe(401);
    const closed = await signIn({ typed: TOKEN });
    expect(closed.statusCode).toBe(429);
    expect(closed.json().error).toMatch(/minute/);
    expect(kept(closed).cookie).toBe('');
    expect((await signIn({ typed: TOKEN }, OWNERS_PHONE)).statusCode).toBe(200);
    now += 61 * SECOND;
    expect((await signIn({ typed: TOKEN })).statusCode).toBe(200);
  });

  it('never closes the link, and never the computer itself, whatever strangers do', async () => {
    await start({ apiToken: TOKEN });
    for (let i = 0; i < 100; i++) expect((await wrong(address(i))).statusCode).toBe(401);
    expect((await signIn({ typed: TOKEN }, OWNERS_PHONE)).statusCode).toBe(429);
    expect((await signIn({ typed: TOKEN }, HERE)).statusCode).toBe(200);
    expect((await signIn({ link: await linkOf(withToken) }, OWNERS_PHONE)).statusCode).toBe(200);
  });

  it('counts the same wrong one once, so that a script with an old token keeps no other out', async () => {
    await start({ apiToken: TOKEN });
    for (let i = 0; i < 12; i++) {
      expect(await opens({ ...HERE, authorization: 'Bearer the-token-from-before' })).toBe(401);
      expect((await signIn({ typed: 'ABCD-EFGH' })).statusCode).toBe(401);
    }
    expect(await opens(withToken)).toBe(200);
    expect((await signIn({ typed: TOKEN })).statusCode).toBe(200);
  });

  it('does not count wrong codes of a link', async () => {
    await start({ apiToken: TOKEN });
    for (let i = 0; i < 12; i++) expect((await signIn({ link: `wrong-${i}` })).statusCode).toBe(401);
    expect((await signIn({ typed: TOKEN })).statusCode).toBe(200);
  });

  it('counts a visitor by the address the proxy on this computer names, not by one they wrote before it', async () => {
    await start({ apiToken: TOKEN });
    for (let i = 0; i < 10; i++) await wrong(via(`198.51.100.${i}, 203.0.113.9`));
    expect((await signIn({ typed: TOKEN }, via('198.51.100.99, 203.0.113.9'))).statusCode).toBe(429);
  });

  it('tells the visitors of a proxy on another computer apart, and gives them a hundred tries together', async () => {
    await start({ apiToken: TOKEN });
    const PROXY = '192.0.2.7';
    const typed = async (visitor: string, text: string) => (await app().inject({
      method: 'POST', url: '/api/auth/session', headers: via(visitor), payload: { typed: text }, remoteAddress: PROXY,
    })).statusCode;
    const brought = async (visitor: string, token: string, remoteAddress = PROXY) => (await app().inject({
      method: 'GET', url: '/api/snapshot', headers: { ...via(visitor), authorization: `Bearer ${token}` }, remoteAddress,
    })).statusCode;
    for (let i = 0; i < 10; i++) {
      await typed('203.0.113.9', `wrong-${i}`);
      await brought('203.0.113.9', `wrong-${i}`);
    }
    expect(await typed('203.0.113.9', TOKEN)).toBe(429);
    expect(await brought('203.0.113.9', TOKEN)).toBe(401);
    expect(await typed('203.0.113.10', TOKEN)).toBe(200);
    expect(await brought('203.0.113.10', TOKEN)).toBe(200);
    // Without a proxy in front, a visitor can write any name there.
    for (let i = 10; i < 100; i++) await brought(`198.51.100.${i}`, `wrong-${i}`);
    expect(await brought('203.0.113.10', TOKEN)).toBe(401);
    expect(await brought('203.0.113.10', TOKEN, '192.0.2.8')).toBe(200);
  });

  it('counts a wrong token in the header of any request as well, for that visitor alone', async () => {
    await start({ apiToken: TOKEN });
    const guess = (token: string, from: Headers = COLLEAGUES_PHONE) => opens({ ...from, authorization: `Bearer ${token}` });
    expect(await guess(TOKEN)).toBe(200);
    for (let i = 0; i < 10; i++) expect(await guess(`guess-${i}`)).toBe(401);
    expect(await guess(TOKEN)).toBe(401);
    expect(await guess(TOKEN, OWNERS_PHONE)).toBe(200);
    expect(await guess(TOKEN, HERE)).toBe(200);
    // A script with an old token does not close the way for a person who types the right one.
    expect((await signIn({ typed: TOKEN })).statusCode).toBe(200);
    now += 61 * SECOND;
    expect(await guess(TOKEN)).toBe(200);
  });
});

describe('The address a phone can open', () => {
  const address = async () => (await code()).code?.address ?? (await code()).missing;

  it('is the one Tailscale leads to this copy, with nothing set', async () => {
    await start();
    expect(await address()).toBe(`https://${NAME}`);
    tailnet({ serve: leadsTo(PORT, NAME, 8443) });
    expect(await address()).toBe(`https://${NAME}:8443`);
  });

  it('is the first of several, and the others work too', async () => {
    const two = leadsTo(PORT, NAME, 8443);
    tailnet({ serve: { TCP: { ...leadsTo(PORT).TCP, ...two.TCP }, Web: { ...two.Web, ...leadsTo(PORT).Web } } });
    await start();
    expect(await address()).toBe(`https://${NAME}`);
    const change = (origin: string) => app().inject({ method: 'PATCH', url: '/api/onboarding/state', headers: { ...via('100.64.0.2', `${NAME}:8443`), origin }, payload: {} });
    expect((await change(`https://${NAME}:8443`)).statusCode).toBe(200);
    expect((await change(`https://${NAME}:9443`)).statusCode).toBe(403);
    // One that lasts only while a terminal is open counts as long as it does.
    tailnet({ serve: { Foreground: { 'a-terminal': leadsTo(PORT) } } });
    expect(await address()).toBe(`https://${NAME}`);
  });

  it('is an https address of the settings first, and a plain one last', async () => {
    await start({ tailscaleUrl: 'https://dusk.example.test/' });
    expect(await address()).toBe('https://dusk.example.test');
    await start({ tailscaleUrl: 'http://192.0.2.10:8471' });
    expect(await address()).toBe(`https://${NAME}`);
    tailnet({ serve: {} });
    expect(await address()).toBe('http://192.0.2.10:8471');
  });

  it.each(['http://localhost:8471', 'http://0.0.0.0:8471', 'http://[::]:8471', 'not an address', 'ftp://laptop.example'])(
    'is never %s, which no phone can open', async (tailscaleUrl) => {
      tailnet({ serve: {} });
      await start({ tailscaleUrl });
      expect(await address()).toMatchObject({ problem: 'forward' });
    });

  it.each<[string, () => void, object]>([
    ['Tailscale is not here', () => fs.rmSync(at('tailscale')), { problem: 'tailscale', command: null }],
    ['Tailscale is signed out', () => tailnet({ state: 'NeedsLogin' }), { problem: 'connection', command: null }],
    ['Tailscale does not answer', () => fs.rmSync(at('status.json')), { problem: 'connection', command: null }],
    ['it leads nowhere', () => tailnet({ serve: {} }), { problem: 'forward', command: 'tailscale serve --bg 8471' }],
    ['it leads to another program', () => tailnet({ serve: leadsTo(3000) }), { problem: 'forward', command: 'tailscale serve --bg --https=8443 8471' }],
    ['both usual ports are taken', () => tailnet({ serve: { ...leadsTo(3000), TCP: { 443: { HTTPS: true }, 8443: { TCPForward: '127.0.0.1:22' } } } }),
      { problem: 'forward', command: 'tailscale serve --bg --https=8444 8471' }],
    ['another program answers at one path of it', () => tailnet({ serve: {
      TCP: { 443: { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { '/api': { Proxy: 'http://127.0.0.1:3000' } } } } } }),
      { problem: 'forward', command: 'tailscale serve --bg --https=8443 8471' }],
    ['one path of an address leads here', () => tailnet({ serve: atPath('/inbox') }),
      { problem: 'forward', command: 'tailscale serve --bg --https=8443 8471' }],
    ['one path of an address open to the internet leads here', () => tailnet({ serve: { ...atPath('/inbox'), ...FUNNEL } }),
      { problem: 'private', command: 'tailscale funnel --https=443 --set-path=/inbox off' }],
    ['such a path is one that a terminal would cut', () => tailnet({ serve: { ...atPath("/dana's inbox"), ...FUNNEL } }),
      { problem: 'private', command: `tailscale funnel --https=443 --set-path='/dana'\\''s inbox' off` }],
    ['one path is open to the internet beside a private address', () => tailnet({ serve: { ...besidePrivate(atPath('/inbox')), ...FUNNEL } }),
      { problem: 'private', command: 'tailscale funnel --https=443 --set-path=/inbox off' }],
    ['one address is open to the internet beside a private one', () => tailnet({ serve: { ...besidePrivate(leadsTo(PORT)), ...FUNNEL } }),
      { problem: 'private', command: 'tailscale serve --bg 8471' }],
    ['it leads here over plain http only', () => tailnet({ serve: { ...leadsTo(PORT, NAME, 80), TCP: { 80: { HTTP: true } } } }),
      { problem: 'forward', command: 'tailscale serve --bg 8471' }],
    ['it opens this copy to the internet', () => tailnet({ serve: { ...leadsTo(PORT), AllowFunnel: { [`${NAME}:443`]: true } } }),
      { problem: 'private', command: 'tailscale serve --bg 8471' }],
    ['it opens this copy and another program to the internet at one port', () => tailnet({ serve: {
      TCP: { 443: { HTTPS: true } }, AllowFunnel: { [`${NAME}:443`]: true },
      Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${PORT}` }, '/other': { Proxy: 'http://127.0.0.1:3000' } } } } } }),
      { problem: 'private', command: 'tailscale funnel --https=443 --set-path=/ off' }],
  ])('says what is missing when %s, and makes no code', async (_what, set, missing) => {
    set();
    await start();
    expect(await code()).toEqual({ code: null, missing });
  });

  it.each<[string, Tailnet, object]>([
    ['is open to the internet', { serve: { ...leadsTo(PORT), AllowFunnel: { [`${NAME}:443`]: true } } }, { problem: 'private', command: 'tailscale serve --bg 8471' }],
    ['is not carried any more', { serve: {} }, { problem: 'forward', command: 'tailscale serve --bg 8471' }],
    ['is the name the computer had before', { name: 'studio.example.ts.net', serve: leadsTo(PORT) }, { problem: 'forward', command: 'tailscale serve --bg 8471' }],
    ['is off with Tailscale', { state: 'Stopped' }, { problem: 'connection', command: null }],
  ])('is never one of Tailscale\'s in the settings that %s', async (_what, says, missing) => {
    tailnet(says);
    await start({ tailscaleUrl: `https://${NAME}` });
    expect(await address()).toEqual(missing);
    // Another way into the computer is no concern of Tailscale's.
    await start({ tailscaleUrl: 'http://192.0.2.10:8471' });
    expect(await address()).toBe('http://192.0.2.10:8471');
  });

  it('is one of Tailscale\'s in the settings when another computer or a container carries it', async () => {
    fs.rmSync(at('tailscale'));
    await start({ tailscaleUrl: `https://${NAME}` });
    expect(await address()).toBe(`https://${NAME}`);
  });

  it('works for a page at another port of a known name, with no restart', async () => {
    await start({ tailscaleUrl: `https://${NAME}` });
    const phone = await phoneIn(OWNERS_PHONE);
    const press = () => app().inject({ method: 'PATCH', url: '/api/onboarding/state', headers: { ...phone, origin: `https://${NAME}:8443` }, payload: {} });
    now += 6 * SECOND;
    expect((await press()).statusCode).toBe(403);
    tailnet({ serve: leadsTo(PORT, NAME, 8443) });
    // Tailscale is not asked for every page that is not ours.
    expect((await press()).statusCode).toBe(403);
    now += 6 * SECOND;
    expect((await press()).statusCode).toBe(200);
  });

  it('answers to an address typed by hand on a phone, with no setting and no restart', async () => {
    tailnet({ serve: {} });
    await start();
    expect(await opens(OWNERS_PHONE)).toBe(403);
    tailnet();
    now += 6 * SECOND;
    expect(await opens(OWNERS_PHONE)).toBe(200);
    // Who is let in is another matter.
    expect(await opens(COLLEAGUES_PHONE)).toBe(401);
    const change = await app().inject({ method: 'PATCH', url: '/api/onboarding/state', headers: { ...OWNERS_PHONE, origin: `https://${NAME}` }, payload: { currentStep: 2 } });
    expect(change.statusCode).toBe(200);
  });

  it('forgets the old name when the computer got a new one', async () => {
    const next = 'studio.example.ts.net';
    await start();
    expect(await address()).toBe(`https://${NAME}`);
    expect(await opens(OWNERS_PHONE)).toBe(200);
    // Tailscale keeps the old name in its settings for Serve.
    tailnet({ name: next, serve: leadsTo(PORT, NAME) });
    expect(await address()).toMatchObject({ problem: 'forward', command: 'tailscale serve --bg 8471' });
    now += 6 * SECOND;
    expect(await opens(OWNERS_PHONE)).toBe(403);
    tailnet({ name: next });
    now += 6 * SECOND;
    expect(await opens(via('100.64.0.2', next))).toBe(200);
    expect(await address()).toBe(`https://${next}`);
    expect(await opens(OWNERS_PHONE)).toBe(403);
    expect((await app().inject({ method: 'PATCH', url: '/api/onboarding/state', headers: { ...via('100.64.0.2', next), origin: `https://${NAME}` }, payload: {} })).statusCode).toBe(403);
  });

  it.each([
    ['an address', leadsTo(PORT)], ['a path', atPath('/inbox')],
    ['an address beside a private one', besidePrivate(leadsTo(PORT))], ['a path beside a private address', besidePrivate(atPath('/inbox'))],
  ])('never answers by itself where %s is open to the internet', async (_what, serve) => {
    tailnet({ serve: { ...serve, ...FUNNEL } });
    await start();
    expect(await opens(OWNERS_PHONE)).toBe(403);
    // Not after somebody looked for a way in for a phone either.
    await code();
    expect(await opens(OWNERS_PHONE)).toBe(403);
  });

  it('asks Tailscale about names of Tailscale only, and not for every try', async () => {
    await start();
    expect(await opens(via('100.64.0.2', 'evil.example'))).toBe(403);
    expect(await opens(HERE)).toBe(200);
    expect(askedWhere()).toBe(0);
    await Promise.all(Array.from({ length: 10 }, () => opens(via('100.64.0.3', 'evil.example.ts.net'))));
    expect(await opens(via('100.64.0.3', 'evil.example.ts.net'))).toBe(403);
    expect(askedWhere()).toBe(1);
    now += 6 * SECOND;
    await opens(via('100.64.0.3', 'evil.example.ts.net'));
    expect(askedWhere()).toBe(2);
  });

  it('says whether Tailscale lets the owner\'s devices in without a code', async () => {
    await start();
    expect((await state()).tailscaleOpens).toBe(true);
    await start({ apiToken: TOKEN });
    expect((await state(withToken)).tailscaleOpens).toBe(false);
    fs.rmSync(at('tailscale'));
    await start();
    expect((await state()).tailscaleOpens).toBe(false);
  });
});

describe('One press has Tailscale lead an address here', () => {
  const ALLOW = 'https://login.tailscale.com/f/serve?node=n1CNTRL';
  const press = async (headers: Headers = HERE) => (await post('/api/access/address', {}, headers)).json() as PhoneCodeResponse;
  const waitFor = async (what: () => Promise<boolean>) => {
    for (let i = 0; i < 200; i += 1) {
      if (await what()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('It never came.');
  };

  it('runs the command it shows and gives the code', async () => {
    tailnet({ serve: {} });
    await start();
    const { command } = (await code()).missing!;
    expect((await press()).code?.address).toBe(`https://${NAME}`);
    expect(ran().map((args) => `tailscale ${args}`)).toEqual([command]);
    // The phone gets in there with nothing to set and no restart.
    expect(await opens(OWNERS_PHONE)).toBe(200);
    expect(await opens(COLLEAGUES_PHONE)).toBe(401);
    expect((await press()).code?.address).toBe(`https://${NAME}`);
    expect(ran()).toHaveLength(1);
  });

  it('is for somebody who is let in, on a page of ours', async () => {
    tailnet({ serve: {} });
    await start({ apiToken: TOKEN });
    expect((await post('/api/access/address', {}, HERE)).statusCode).toBe(401);
    expect((await post('/api/access/address', {}, { ...withToken, origin: 'https://evil.example' })).statusCode).toBe(403);
    expect(ran()).toEqual([]);
  });

  /** The program that the command starts, when the command is only a script around it. */
  const program = async () => {
    for (;;) {
      const pid = fs.existsSync(at('pid')) ? Number(fs.readFileSync(at('pid'), 'utf8')) : 0;
      if (pid) return pid;
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const ends = (pid: number) => waitFor(async () => { try { process.kill(pid, 0); return false; } catch { return true; } });
  const HANGS = 'sleep 60 & echo $! > "$(dirname "$0")/pid"';

  it.each<[string, () => void]>([
    ['is open to the internet', () => tailnet({ serve: { ...leadsTo(PORT), ...FUNNEL } })],
    ['is open to the internet at one path', () => tailnet({ serve: { ...atPath('/inbox'), ...FUNNEL } })],
    ['is there already', () => tailnet()],
    ['cannot work while Tailscale is signed out', () => tailnet({ state: 'NeedsLogin' })],
    ['cannot work without Tailscale', () => fs.rmSync(at('tailscale'))],
  ])('changes nothing where an address %s', async (_what, set) => {
    set();
    await start();
    const before = await code();
    expect({ ...(await press()), code: null }).toEqual({ ...before, code: null });
    expect(ran()).toEqual([]);
  });

  it('changes nothing where the settings name an address without Tailscale', async () => {
    tailnet({ serve: {} });
    await start({ tailscaleUrl: 'https://dusk.example.test' });
    expect((await press()).code?.address).toBe('https://dusk.example.test');
    expect(ran()).toEqual([]);
  });

  it('takes another https port where something answers already', async () => {
    tailnet({ serve: leadsTo(3000) });
    await start();
    await press();
    expect(ran()).toEqual(['serve --bg --https=8443 8471']);
  });

  it('shows the page where https has to be allowed first, and goes on by itself after that', async () => {
    tailnet({ serve: {} });
    serveDoes(`printf '\\nServe is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         ${ALLOW}\\n\\n'
while [ ! -e "$(dirname "$0")/allowed" ]; do sleep 0.05; done
echo Success.
${DOES_IT}`);
    await start();
    const asks = { code: null, missing: { problem: 'forward', command: 'tailscale serve --bg 8471', allowAt: ALLOW } };
    expect(await press()).toEqual(asks);
    // A screen that opens meanwhile says the same, and a second press starts nothing more.
    expect(await code()).toEqual(asks);
    expect(await press()).toEqual(asks);
    expect(ran()).toHaveLength(1);
    fs.writeFileSync(at('allowed'), '');
    await waitFor(async () => (await code()).code !== null);
  });

  it.each([['well', 0], ['with an error', 1]])('shows that page also when the command ends %s at once, and offers the press again', async (_how, exit) => {
    tailnet({ serve: {} });
    serveDoes(`printf '\\nTo enable, visit:\\n\\n         ${ALLOW}\\n\\n'; exit ${exit}`);
    await start();
    expect((await press()).missing).toMatchObject({ allowAt: ALLOW });
    await waitFor(async () => (await code()).missing?.allowAt === undefined);
    // That https has to be allowed is no refusal.
    expect((await code()).missing).toEqual({ problem: 'forward', command: 'tailscale serve --bg 8471' });
    serveDoes(DOES_IT);
    expect((await press()).code?.address).toBe(`https://${NAME}`);
  });

  it('says in Tailscale\'s own words why it refused, and which command an administrator has to run', async () => {
    tailnet({ serve: {} });
    serveDoes(DENIES);
    await start();
    expect((await press()).missing).toEqual(DENIED);
    serveDoes('printf "error: \\033[31mport 443 is in use\\033[0m\\n" >&2; exit 1');
    expect((await press()).missing).toMatchObject({ command: 'tailscale serve --bg 8471', refused: 'port 443 is in use.' });
  });

  it('says so also when it refuses after somebody allowed https, until the next press', async () => {
    tailnet({ serve: {} });
    serveDoes(`printf '\\nServe is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         ${ALLOW}\\n\\n'
while [ ! -e "$(dirname "$0")/allowed" ]; do sleep 0.05; done
echo Success.
${DENIES}`);
    await start();
    expect((await press()).missing).toMatchObject({ allowAt: ALLOW });
    fs.writeFileSync(at('allowed'), '');
    await waitFor(async () => (await code()).missing?.allowAt === undefined);
    expect((await code()).missing).toEqual(DENIED);
    expect((await code()).missing).toEqual(DENIED);
    serveDoes(DOES_IT);
    expect((await press()).code?.address).toBe(`https://${NAME}`);
  });

  it('forgets why it refused once an address leads here', async () => {
    tailnet({ serve: {} });
    serveDoes(DENIES);
    await start();
    await press();
    // Somebody ran the command as an administrator, and took the address away again another day.
    tailnet();
    expect((await code()).code?.address).toBe(`https://${NAME}`);
    tailnet({ serve: {} });
    expect((await code()).missing).toEqual({ problem: 'forward', command: 'tailscale serve --bg 8471' });
  });

  it('answers a press when the command hangs, ends all of it, and takes the next press', async () => {
    tailnet({ serve: {} });
    serveDoes(`${HANGS}; wait`);
    await start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pressed = press();
    const pid = await program();
    vi.advanceTimersByTime(15_000);
    expect((await pressed).missing).toEqual({ problem: 'forward', command: 'tailscale serve --bg 8471', refused: '' });
    vi.useRealTimers();
    await ends(pid);
    serveDoes(DOES_IT);
    expect((await press()).code?.address).toBe(`https://${NAME}`);
  });

  it('says so when the command ends well and leads nothing here', async () => {
    tailnet({ serve: {} });
    serveDoes('echo');
    await start();
    expect((await press()).missing).toEqual({ problem: 'forward', command: 'tailscale serve --bg 8471', refused: '' });
    serveDoes(`printf '\\nServe is not enabled on your tailnet.\\nAsk your administrator.\\n\\n'`);
    expect((await press()).missing).toMatchObject({ refused: 'Serve is not enabled on your tailnet. Ask your administrator.' });
  });

  it('knows the new address also when another screen asked while the command ran', async () => {
    serveDoes('while [ ! -e "$(dirname "$0")/go" ]; do sleep 0.02; done; : > "$(dirname "$0")/ended"');
    const nowhere: ServedAt = { state: 'nowhere', command: 'tailscale serve --bg 8471', args: ['serve', '--bg', '8471'], httpsPort: 443 };
    let late = (_: ServedAt) => {};
    const ask = vi.fn<(port: number) => Promise<ServedAt>>()
      .mockResolvedValueOnce(nowhere)
      .mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }))
      .mockResolvedValue({ state: 'served', addresses: [`https://${NAME}`] });
    const address = new OwnAddress(PORT, '', [], ask);
    const pressed = address.setUp();
    await waitFor(async () => ask.mock.calls.length === 1);
    const other = address.forPhone();
    fs.writeFileSync(at('go'), '');
    await waitFor(async () => fs.existsSync(at('ended')));
    await new Promise((resolve) => setTimeout(resolve, 100));
    late(nowhere);
    expect(await other).toMatchObject({ missing: { problem: 'forward' } });
    expect(await pressed).toEqual({ address: `https://${NAME}` });
  });

  it('ends all of a command that still waits when Dusk stops', async () => {
    tailnet({ serve: {} });
    serveDoes(`${HANGS}; printf '         ${ALLOW}\\n'; wait`);
    await start();
    expect((await press()).missing).toMatchObject({ allowAt: ALLOW });
    const pid = await program();
    await made!.app.close();
    made = null;
    await ends(pid);
  });
});

describe('A port that something else uses', () => {
  const ask = (used: number[]) => servedAt(PORT, process.env, async (port) => used.includes(port));

  it('is left alone, also when Tailscale knows nothing of it', async () => {
    tailnet({ serve: {} });
    expect(await ask([])).toMatchObject({ command: 'tailscale serve --bg 8471' });
    expect(await ask([443])).toMatchObject({ command: 'tailscale serve --bg --https=8443 8471' });
    expect(await ask([443, 8443])).toMatchObject({ command: 'tailscale serve --bg --https=8444 8471' });
    // Tailscale itself answers at the address for a name the computer had before.
    tailnet({ serve: leadsTo(PORT, 'before.example.ts.net') });
    expect(await ask([443])).toMatchObject({ command: 'tailscale serve --bg 8471' });
    // An address that leads here is used as it is.
    tailnet();
    expect(await ask([443])).toMatchObject({ state: 'served' });
  });

  it('is found by asking there, and at 127.0.0.1 where Tailscale runs without a network interface', async () => {
    const server = net.createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as net.AddressInfo;
    expect(await answersAt(port, ['127.0.0.1'])).toBe(true);
    // No interface holds these, so Tailscale leads them to 127.0.0.1.
    expect(await answersAt(port, ['192.0.2.1', '2001:db8::1'])).toBe(true);
    const interfaces = vi.spyOn(os, 'networkInterfaces').mockReturnValue({ tailscale0: [{ address: '127.0.0.2' } as os.NetworkInterfaceInfo] });
    expect(await answersAt(port, ['127.0.0.2'])).toBe(false);
    interfaces.mockRestore();
    server.close();
    await once(server, 'close');
    expect(await answersAt(port, ['127.0.0.1'])).toBe(false);
  });
});
