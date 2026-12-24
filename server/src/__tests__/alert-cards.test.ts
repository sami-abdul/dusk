import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertInfo } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import { alertCard, alertKind, longUnread } from '../services/alert-cards.js';
import { isTier1PushWorthy } from '../services/push.js';
import type { HealthCheck, InboxCard } from '../types.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import type { FakeReply, ServiceId } from './fakes/services.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let bench: AccountsBench;
/** A folder with made-up readings of the plans, and one with a WhatsApp log. */
let files: string;

beforeEach(() => {
  files = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-cards-'));
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(async () => {
  await bench?.close();
  fs.rmSync(files, { recursive: true, force: true });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
const card = (checkId: string) => bench.store.getCardById(`auto-health:${checkId}`)!;
const told = (checkId: string) => card(checkId).metadata.alert as AlertInfo;
const shown = ({ title, summary, body, askCreatedAt, status }: InboxCard) => ({ title, summary, body, askCreatedAt, status });
const post = (url: string, payload: object = {}) => bench.app.inject({ method: 'POST', url, payload });

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** What the readings say of each plan now. A plan that is not named is left out of them. */
function readings(plans: Record<string, 'ok' | 'signed_out'>) {
  write(path.join(files, 'usage', 'readings.jsonl'), `${JSON.stringify({
    at: new Date().toISOString(),
    accounts: Object.entries(plans).map(([name, state]) => ({
      name, provider: 'claude', provider_id: name.replace('-', '_'), state, can_serve: state === 'ok',
      five_hour: 10, seven_day: 20, five_hour_resets: null, seven_day_resets: null,
    })),
  })}\n`);
}
const withPlans = () => accountsBench({ configOverride: { wattsonDir: files } });

/** A WhatsApp log whose newest message is `hours` old. */
function whatsappLog(hours: number) {
  const log = path.join(files, 'meetings', '2026-01-02-dana-whatsapp.md');
  write(log, '# Dana on WhatsApp\n');
  fs.utimesSync(log, new Date(Date.now() - hours * HOUR), new Date(Date.now() - hours * HOUR));
  return log;
}

/** Connects GitHub and reads it once. Returns when that was. */
async function workingGitHub() {
  bench = await accountsBench();
  await bench.connect('github');
  await bench.tick();
  expect(await bench.until(() => bench.health('linked:github')?.state === 'ok')).toBe(true);
  return bench.health('linked:github')!.lastSuccessAt;
}

/** Connects GitHub, reads it once, and lets it refuse from then on. */
async function refusedGitHub() {
  const lastRead = await workingGitHub();
  pass(10 * MINUTE);
  bench.services.services.github.instead = () => ({ status: 401, body: null });
  await bench.tick();
  expect(await bench.until(() => card('linked:github')?.status === 'open')).toBe(true);
  return lastRead;
}

/** From now on these tools answer so. Without a reply no answer comes at all, as on a computer without a network. */
function answers(ids: readonly ServiceId[], reply?: FakeReply) {
  for (const id of ids) {
    bench.services.services[id].instead = () => {
      if (!reply) throw new TypeError('fetch failed');
      return reply;
    };
  }
}

/** Reads every tool again each eight minutes, until `minutes` have passed. */
async function readsFor(minutes: number) {
  for (let gone = 0; gone <= minutes; gone += 8) {
    if (gone > 0) pass(8 * MINUTE);
    await bench.tick();
    // The read is over, so the next one is a new one.
    await bench.until(() => false, 100);
  }
}

describe('the card of an alert', () => {
  it('is one card, whichever pass finds it and however often, so it goes to the phone once', async () => {
    bench = await withPlans();
    readings({ 'acct-a': 'signed_out' });
    await bench.tick();
    const first = shown(card('sub-auth:acct-a'));
    expect(first).toMatchObject({ title: 'Sign in to acct-a again', status: 'open' });
    expect(first.body).toContain('In T3, open Settings, then Providers.');

    pass(15 * MINUTE);
    expect((await post('/api/automation/run', { taskId: 'triage_degraded_health' })).json()).toMatchObject({ ok: true });
    expect(shown(card('sub-auth:acct-a'))).toEqual(first);
    // The next reading says the same again, at a later time. A phone hears of a card once for the time it asks since.
    readings({ 'acct-a': 'signed_out' });
    await bench.tick();
    expect(shown(card('sub-auth:acct-a'))).toEqual(first);
    expect(bench.openCards()).toEqual(['Sign in to acct-a again']);
  });

  it('says since when nothing came in, and when that was noticed', async () => {
    const lastRead = await refusedGitHub();
    expect(card('linked:github')).toMatchObject({ title: 'Connect GitHub again', kind: 'auth_grant' });
    expect(told('linked:github')).toEqual({ since: lastRead, fix: { text: 'Connect again', to: 'connectors', tool: 'github' } });
    expect(Date.parse(card('linked:github').askCreatedAt) - Date.parse(lastRead!)).toBeGreaterThanOrEqual(10 * MINUTE);
  });

  it('stays closed when the person closed it in an earlier version, and opens when the tool refuses the next time', async () => {
    await refusedGitHub();
    const { db } = bench.store as unknown as { db: DatabaseSync };
    db.exec(`UPDATE cards SET title = 'Sign in to GitHub', summary = 'GitHub refused the sign-in.', body = 'GitHub refused the sign-in.',
      items_json = REPLACE(items_json, 'Connect GitHub again', 'Sign in to GitHub') WHERE id = 'auto-health:linked:github'`);
    bench.store.updateCardStatus('auto-health:linked:github', 'done', { resolutionNote: 'marked_done_in_inbox' });
    pass(MINUTE);
    await bench.tick();
    await bench.until(() => false, 200);
    expect(card('linked:github').status).toBe('done');

    bench.services.services.github.instead = undefined;
    await bench.connect('github');
    expect(await bench.until(() => card('linked:github').resolutionNote === 'recovered_automatically')).toBe(true);
    pass(MINUTE);
    bench.services.services.github.instead = () => ({ status: 401, body: null });
    await bench.tick();
    expect(await bench.until(() => card('linked:github').status === 'open')).toBe(true);
    expect(card('linked:github').title).toBe('Connect GitHub again');
  });

  it('asks for a new sign-in only when one was refused', () => {
    const check = (id: string, summary: string, state: HealthCheck['state'] = 'broken'): HealthCheck => ({
      id, category: 'connector', name: 'Linear Tracker', state, summary, detail: null, repairHint: null,
      lastCheckedAt: new Date().toISOString(), lastSuccessAt: null,
    });
    expect(alertKind(check('connector:linear', 'Linear HTTP 401'))).toBe('auth_grant');
    expect(alertKind(check('connector:linear', 'Linear does not let this sign-in read'))).toBe('connector_alert');
    expect(alertKind(check('linked:github', 'GitHub refused the sign-in.'))).toBe('auth_grant');
    // A tool that fails now and then is no alert, whatever its words are.
    expect(alertKind(check('connector:linear', 'Linear is unreachable', 'degraded'))).toBeNull();
    expect(alertKind(check('vault-connector:missive', 'Missive HTTP 429', 'degraded'))).toBeNull();
    // T3's own reader can fail with such words too, and nobody can sign in to it.
    expect(alertKind(check('t3:history-reader', 'T3 read failed: 401'))).toBe('connector_alert');
  });
});

describe('a connected tool that does not answer', () => {
  it('is an alert after fifteen minutes, which goes to the phone and closes with the first answer', async () => {
    const lastRead = await workingGitHub();
    answers(['github'], { status: 503, body: null });
    await readsFor(8);
    expect([bench.openCards(), bench.health('linked:github')?.state]).toEqual([[], 'degraded']);
    await readsFor(8);
    expect(card('linked:github')).toMatchObject({
      status: 'open', kind: 'connector_alert', title: 'Nothing new from GitHub for a while', summary: `You see what it sent last. ${BRAND.name} keeps trying.`,
    });
    expect(told('linked:github')).toEqual({ since: lastRead, fix: null });
    expect(bench.pushed).toEqual(['Nothing new from GitHub for a while']);
    expect(isTier1PushWorthy(card('linked:github'), new Date(), { enabled: false } as never)).toMatchObject({ shouldSend: true });

    // The computer sleeps. Its first read afterwards fails too, so nothing is over.
    pass(9 * HOUR);
    await readsFor(0);
    expect([card('linked:github').status, bench.health('linked:github')?.state]).toEqual(['open', 'degraded']);
    bench.services.services.github.instead = undefined;
    expect(await post('/api/cards/auto-health:linked:github/check').then((res) => res.json())).toMatchObject({ state: 'works' });
    expect(card('linked:github')).toMatchObject({ status: 'done', resolutionNote: 'recovered_automatically' });
  });

  it('asks for a new sign-in once it refuses, and for none once that was made', async () => {
    await workingGitHub();
    answers(['github'], { status: 503, body: null });
    await readsFor(16);
    answers(['github'], { status: 401, body: null });
    await readsFor(0);
    expect(card('linked:github')).toMatchObject({ status: 'open', kind: 'auth_grant', title: 'Connect GitHub again' });
    // It takes the new sign-in, but still gives no list.
    bench.services.services.github.instead = ({ url }) => (url.pathname.startsWith('/search') ? { status: 503, body: null } : undefined);
    await bench.connect('github');
    expect(await bench.until(() => card('linked:github').status === 'done')).toBe(true);
    await readsFor(24);
    expect(card('linked:github')).toMatchObject({ status: 'open', kind: 'connector_alert', title: 'Nothing new from GitHub for a while' });
  });

  it('is no alert while no tool answers, because then the computer has no network', async () => {
    bench = await accountsBench();
    const tools = ['github', 'linear', 'gitlab'] as const;
    for (const id of tools) await bench.connect(id);
    await readsFor(0);
    answers(tools);
    await readsFor(40);
    expect(bench.openCards()).toEqual([]);
    // The network is back, and one of them stays away.
    for (const id of ['linear', 'gitlab'] as const) bench.services.services[id].instead = undefined;
    await readsFor(24);
    expect(bench.openCards()).toEqual(['Nothing new from GitHub for a while']);
  });

  it('is an alert only after two hours while a limit was reached, which ends by itself', async () => {
    await workingGitHub();
    answers(['github'], { status: 429, body: null });
    await readsFor(112);
    expect([bench.openCards(), bench.health('linked:github')?.state]).toEqual([[], 'degraded']);
    await readsFor(8);
    expect(bench.openCards()).toEqual(['Nothing new from GitHub for a while']);
  });

  it('does not count the time of a limit toward a fault that follows it', async () => {
    await workingGitHub();
    answers(['github'], { status: 429, body: null });
    await readsFor(40);
    answers(['github'], { status: 503, body: null });
    await readsFor(8);
    expect(bench.openCards()).toEqual([]);
    await readsFor(8);
    expect(bench.openCards()).toEqual(['Nothing new from GitHub for a while']);
  });

  it('waits out the limit of a mailbox too', async () => {
    bench = await accountsBench();
    await bench.connect('missive');
    await readsFor(0);
    answers(['missive'], { status: 429, body: null });
    await readsFor(24);
    expect([bench.openCards(), bench.health('linked:missive')?.summary]).toEqual([[], expect.stringContaining('is rate limited for now')]);
  });

  it('is an alert also when every tool is a mailbox or chat that answers with a fault', async () => {
    bench = await accountsBench();
    const tools = ['slack', 'missive'] as const;
    for (const id of tools) await bench.connect(id);
    await readsFor(0);
    answers(tools, { status: 500, body: null });
    await readsFor(16);
    expect(tools.map((id) => card(`linked:${id}`)?.status)).toEqual(['open', 'open']);
  });
});

describe('an alert closes when its cause is gone', () => {
  it('closes a plan that no reading has named for a day', async () => {
    bench = await withPlans();
    readings({ 'acct-a': 'signed_out', 'acct-b': 'ok' });
    await bench.tick();
    expect(bench.openCards()).toEqual(['Sign in to acct-a again']);
    for (const hours of [1, 22]) {
      pass(hours * HOUR);
      readings({ 'acct-b': 'ok' });
      for (let round = 0; round < 3; round++) await bench.tick();
      expect(bench.openCards(), `${hours} hours later`).toEqual(['Sign in to acct-a again']);
    }
    pass(2 * HOUR);
    readings({ 'acct-b': 'ok' });
    for (let round = 0; round < 3; round++) await bench.tick();
    expect(card('sub-auth:acct-a')).toMatchObject({ status: 'done', resolutionNote: 'recovered_automatically' });
    expect(bench.store.listSubscriptions().map((sub) => sub.name)).toEqual(['acct-b']);
  });

  it.each<[string, () => void, number]>([
    ['was removed', () => { for (const folder of ['usage', 'health']) fs.rmSync(path.join(files, folder), { recursive: true }); }, 24],
    // Its last reading counts for a day.
    ['stopped and left its files behind', () => undefined, 48],
  ])('closes when the program that raised it %s, once the computer was on for a day since', async (_how, stop, hours) => {
    const on = async (count: number) => {
      for (let hour = 0; hour < count; hour++) {
        pass(HOUR);
        await bench.tick();
      }
    };
    bench = await withPlans();
    readings({ 'acct-a': 'signed_out' });
    write(path.join(files, 'health', 'latest.json'), JSON.stringify({
      at: new Date().toISOString(), checks: [{ name: 'updater', state: 'broken', line: 'The updater has not run since Monday.' }],
    }));
    await bench.tick();
    const both = ['Sign in to acct-a again', 'Vault Updater does not work'];
    expect(bench.openCards().sort()).toEqual(both);
    stop();
    await on(hours);
    expect(bench.openCards().sort()).toEqual(both);
    // Off for a weekend, which says nothing.
    pass(60 * HOUR);
    for (let round = 0; round < 3; round++) await bench.tick();
    expect(bench.openCards().sort()).toEqual(both);

    await on(3);
    await post('/api/automation/run', { taskId: 'triage_degraded_health' });
    expect([bench.openCards(), bench.store.listSubscriptions()]).toEqual([[], []]);
    expect(card('sub-auth:acct-a')).toMatchObject({ status: 'done', resolutionNote: 'recovered_automatically' });
  });

  it('counts the time a source could not be read anew once it was read, and writes that down every few minutes', () => {
    const kept = new Map<string, string>();
    const setMeta = vi.fn((key: string, value: string) => void kept.set(key, value));
    const store = { getMeta: (key: string) => kept.get(key) ?? null, setMeta } as unknown as AccountsBench['store'];
    let now = Date.now();
    /** Passes twice a minute for so many hours. Says which sources are gone at the end. */
    const passes = (hours: number, failed: string[]) => {
      let gone: ReadonlySet<string> = new Set();
      for (const end = now + hours * HOUR; now < end; now += MINUTE / 2) gone = longUnread(store, failed, now);
      return [...gone];
    };
    expect(passes(23, ['health:sub-auth:', 'health:wattson:'])).toEqual([]);
    expect(setMeta.mock.calls.length).toBeLessThan(23 * 13);
    expect(passes(0.5, ['health:sub-auth:'])).toEqual([]);
    expect(passes(1, ['health:sub-auth:', 'health:wattson:'])).toEqual(['health:sub-auth:']);
    expect(passes(24, ['health:wattson:'])).toEqual(['health:wattson:']);
  });

  it('closes when what it was about is gone from this computer, once two passes in a row say so', async () => {
    const log = whatsappLog(80);
    bench = await accountsBench({ configOverride: { vaultDir: files } });
    await bench.tick();
    expect(bench.openCards()).toEqual(['No new WhatsApp messages for a while']);
    fs.rmSync(log);
    await bench.tick();
    expect(bench.openCards()).toEqual(['No new WhatsApp messages for a while']);
    await bench.tick();
    expect(card('connector:whatsapp-bridge')).toMatchObject({ status: 'done', resolutionNote: 'recovered_automatically' });
  });

  it('closes also while the person wants no new alerts', async () => {
    await refusedGitHub();
    const off = await bench.app.inject({
      method: 'PATCH', url: '/api/automation/settings', payload: { tasks: { triage_degraded_health: false } },
    });
    expect(off.statusCode).toBe(200);
    bench.services.services.github.instead = undefined;
    await bench.connect('github');
    expect(await bench.until(() => card('linked:github').status === 'done')).toBe(true);
  });

  it('leaves the card about a plan for tidying to the one who asked for it', async () => {
    bench = await accountsBench();
    const check: HealthCheck = {
      id: 'pick-tidying-plan', category: 'host', name: 'Tidying', state: 'broken', summary: 'Pick one.', detail: null, repairHint: null,
      lastCheckedAt: new Date().toISOString(), lastSuccessAt: null,
    };
    bench.store.upsertCard(alertCard({ workspaces: [] }, check));
    for (let round = 0; round < 3; round++) await bench.tick();
    expect(card('pick-tidying-plan').status).toBe('open');
    expect((await post('/api/cards/auto-health:pick-tidying-plan/status', { status: 'done' })).statusCode).toBe(200);
  });
});

describe('what an alert refuses', () => {
  const url = '/api/cards/auto-health:linked:github';

  it('takes no answer, no default and no closing word, and can be put off', async () => {
    await refusedGitHub();
    const before = shown(card('linked:github'));
    for (const [route, payload] of [
      ['decide', { decisions: [{ index: 0, choice: 'approve' }] }], ['take-default', {}],
      ['status', { status: 'done' }], ['status', { status: 'hidden' }],
    ] as const) {
      const res = await post(`${url}/${route}`, payload);
      expect([route, res.statusCode]).toEqual([route, 409]);
      expect(res.json().error).toMatch(route === 'status' ? /^This card closes by itself/ : /^This card asks no question/);
    }
    expect(shown(card('linked:github'))).toEqual(before);

    const snoozedUntil = new Date(Date.now() + HOUR).toISOString();
    expect((await post(`${url}/status`, { status: 'snoozed', snoozedUntil })).statusCode).toBe(200);
    expect(card('linked:github').status).toBe('snoozed');
    // Putting it right closes it also while it is put off.
    bench.services.services.github.instead = undefined;
    await bench.connect('github');
    expect(await bench.until(() => card('linked:github').status === 'done')).toBe(true);
  });

  it('stays when it is closed together with others', async () => {
    await refusedGitHub();
    const other = bench.store.upsertCard({
      ...alertCard({ workspaces: [] }, bench.health('linked:github')!), id: 'other', fingerprint: 'other', source: 't3', sourceRef: 't3:thread-1',
      kind: 'decision', metadata: {},
    }).card;
    const res = await post('/api/cards/batch-status', { ids: [other.id, 'auto-health:linked:github'], status: 'done' });
    expect(res.statusCode).toBe(200);
    expect([bench.store.getCardById('other')!.status, card('linked:github').status]).toEqual(['done', 'open']);
    const alone = await post('/api/cards/batch-status', { ids: ['auto-health:linked:github'], status: 'hidden' });
    expect([alone.statusCode, card('linked:github').status]).toEqual([409, 'open']);
  });
});

describe('what a person may still decide about an alert', () => {
  it('is done with one that says only that nothing new came, until it works and stops again', async () => {
    whatsappLog(80);
    bench = await accountsBench({ configOverride: { vaultDir: files } });
    await bench.tick();
    const url = '/api/cards/auto-health:connector:whatsapp-bridge/status';
    expect((await post(url, { status: 'done', note: 'marked_done_in_inbox' })).statusCode).toBe(200);
    for (let round = 0; round < 3; round++) await bench.tick();
    await post('/api/automation/run', { taskId: 'triage_degraded_health' });
    expect(bench.openCards()).toEqual([]);

    whatsappLog(0);
    await bench.tick();
    pass(80 * HOUR);
    await bench.tick();
    expect(bench.openCards()).toEqual(['No new WhatsApp messages for a while']);
  });

  it('keeps the priority the person gave it in an earlier version, which named it after its check', async () => {
    bench = await withPlans();
    for (const matchValue of ['Linear Tracker', 'Subscription Auth: acct-a']) {
      bench.store.addRule({
        ruleType: 'demote', workspace: null, matchField: 'sender', matchValue, priorityOverride: 'low', reason: '', active: true,
      });
    }
    readings({ 'acct-a': 'signed_out', 'acct-b': 'signed_out' });
    await bench.connect('linear');
    answers(['linear'], { status: 500, body: null });
    await readsFor(16);
    expect(['sub-auth:acct-a', 'sub-auth:acct-b', 'connector:linear'].map((id) => card(id)?.priority)).toEqual(['low', 'urgent', 'low']);
  });
});

describe('Check again', () => {
  const check = async (checkId: string) => {
    const res = await post(`/api/cards/auto-health:${checkId}/check`);
    return { ...(res.json() as { state?: string; checkedAt?: string | null; error?: string }), code: res.statusCode };
  };

  it('reads the plans again at once, and says whether that helped', async () => {
    bench = await withPlans();
    readings({ 'acct-a': 'signed_out' });
    await bench.tick();
    pass(MINUTE);
    readings({ 'acct-a': 'signed_out' });
    expect(await check('sub-auth:acct-a')).toMatchObject({ code: 200, state: 'same', checkedAt: new Date(Date.now()).toISOString() });
    pass(MINUTE);
    readings({ 'acct-a': 'ok' });
    expect(await check('sub-auth:acct-a')).toMatchObject({ code: 200, state: 'works' });
    expect(card('sub-auth:acct-a').status).toBe('done');
  });

  it('finds the checks of the computer up to date again, and alerts anew when they stop once more', async () => {
    const checksFrom = (minutes: number) => write(path.join(files, 'health', 'latest.json'), JSON.stringify({
      at: new Date(Date.now() - minutes * MINUTE).toISOString(), checks: [{ name: 'units', state: 'ok', line: 'All run.' }],
    }));
    // Only the plan for tidying raises this one, so the test files it.
    const raise = () => bench.store.upsertCard(alertCard({ workspaces: [] }, bench.health('wattson:stale')!));
    bench = await withPlans();
    checksFrom(60);
    await bench.tick();
    raise();
    expect(await check('wattson:stale')).toMatchObject({ code: 200, state: 'same' });
    checksFrom(0);
    expect(await check('wattson:stale')).toMatchObject({ code: 200, state: 'works' });

    pass(HOUR);
    await bench.tick();
    raise();
    expect((await post('/api/cards/auto-health:wattson:stale/status', { status: 'done', note: 'marked_done_in_inbox' })).statusCode).toBe(200);
    raise();
    expect(card('wattson:stale').status).toBe('done');
    checksFrom(0);
    await bench.tick();
    pass(HOUR);
    await bench.tick();
    raise();
    expect(card('wattson:stale').status).toBe('open');
  });

  it('asks a chat again, though it had asked for a pause', async () => {
    bench = await accountsBench();
    await bench.connect('slack');
    await readsFor(0);
    expect(bench.health('linked:slack')?.state).toBe('ok');
    const { requests } = bench.services.services.slack;
    answers(['slack'], { status: 429, headers: { 'retry-after': '600' }, body: null });
    pass(5 * MINUTE);
    await readsFor(0);
    expect(bench.health('linked:slack')).toMatchObject({ state: 'degraded', summary: expect.stringContaining('is rate limited for now') });
    bench.services.services.slack.instead = undefined;
    requests.length = 0;
    pass(MINUTE);
    await readsFor(0);
    expect(requests).toEqual([]);
    await bench.sync.checkAgain('linked:slack');
    expect(requests.length).toBeGreaterThan(0);
    expect(bench.health('linked:slack')?.state).toBe('ok');
  });

  /** Lets Linear fail for long enough that it is an alert. */
  async function silentLinear() {
    bench = await accountsBench();
    await bench.connect('linear');
    answers(['linear'], { status: 500, body: null });
    await readsFor(16);
    expect(card('connector:linear')).toMatchObject({ status: 'open', title: 'Nothing new from Linear for a while' });
  }

  it('asks the tool itself, and only that one', async () => {
    await silentLinear();
    expect(await check('connector:linear')).toMatchObject({ code: 200, state: 'same' });
    bench.services.services.linear.instead = undefined;
    expect(await check('connector:linear')).toMatchObject({ code: 200, state: 'works' });
    expect(bench.openCards()).toEqual([]);
  });

  it('answers after a while also when the tool does not, and the check goes on', async () => {
    await silentLinear();
    let answer = () => {};
    bench.services.services.linear.instead = () => new Promise((resolve) => { answer = () => resolve(undefined); });
    // The wait is twenty seconds, which a test need not sit through.
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...rest: []) =>
      later(run, ms === 20_000 ? 50 : ms, ...rest)) as typeof setTimeout);
    expect(await check('connector:linear')).toMatchObject({ code: 200, state: 'checking' });
    expect(card('connector:linear').status).toBe('open');
    bench.services.services.linear.instead = undefined;
    answer();
    expect(await bench.until(() => card('connector:linear').status === 'done')).toBe(true);
  });

  it('is refused where a second look can find nothing else', async () => {
    await refusedGitHub();
    const asked = bench.services.services.github.requests.length;
    expect(await check('linked:github')).toMatchObject({ code: 409, error: 'There is nothing to check again on this card.' });
    expect(bench.services.services.github.requests).toHaveLength(asked);
    expect(await check('no-such-check')).toMatchObject({ code: 404 });
  });
});
