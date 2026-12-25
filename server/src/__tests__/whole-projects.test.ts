import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTrackerWorkstreamsService } from '../workstreams/service.js';
import type { SourceIssue } from '../workstreams/sources.js';
import { FAKE_TEAM, fakeId, fakeIssue, fakeUuid, type FakeCompany, type FakeIssue } from './fake-company.js';
import { Browser, startSignInApp, type SignInApp } from './sign-in-app.js';

vi.mock('../collectors/t3.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietT3 }));
vi.mock('../collectors/t3-runtime-requests.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietRequests }));
vi.mock('../collectors/comms.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietComms }));

/** Dusk counts the tasks of a project when they are 5,000 at most. Here a few are enough to see that. */
const { MOST } = vi.hoisted(() => ({ MOST: 8 }));
vi.mock('../connectors/sign-in/reading.js', async (real) => ({ ...(await real<object>()), MOST_TASKS: MOST }));

/** Every task of a project, in each of the four ways that Linear and Plane can be connected. */

type Tracker = 'linear' | 'plane';
type Way = 'a key' | 'a browser sign-in';
const WAYS: [Tracker, Way][] = [['linear', 'a key'], ['linear', 'a browser sign-in'], ['plane', 'a key'], ['plane', 'a browser sign-in']];
const MINUTE = 60_000;

const done = (day: string) => ({ state: 'Done', stateType: 'completed', done: `2026-12-${day}T10:00:00.000Z`, updated: `2026-12-${day}T10:00:00.000Z` });
/** A project with a task of every kind, and another one beside it. */
const tasks = (): FakeIssue[] => [
  fakeIssue(1, { project: 'Checkout', title: 'Read invoices', created: '2026-12-01T08:00:00.000Z', started: '2026-12-03T09:00:00.000Z', milestone: 'Beta' }),
  fakeIssue(2, { project: 'Checkout', title: 'Match the amounts', created: '2026-12-02T08:00:00.000Z', parent: fakeUuid(1), ...done('10') }),
  fakeIssue(3, { project: 'Checkout', title: 'Print them', created: '2026-12-03T08:00:00.000Z', ...done('11'), state: 'Canceled', stateType: 'canceled' }),
  fakeIssue(4, { project: 'Checkout', title: 'Pick a colour', created: '2025-10-01T08:00:00.000Z', state: 'Done', stateType: 'completed', done: '2025-11-02T10:00:00.000Z', updated: '2026-06-01T10:00:00.000Z', archived: true }),
  fakeIssue(5, { project: 'Handbook', title: 'Write the first page', created: '2026-12-04T08:00:00.000Z' }),
  fakeIssue(6, { project: 'Handbook', title: 'Name the chapters', created: '2026-12-04T09:00:00.000Z', ...done('12') }),
];

let dusk: SignInApp;
let company: FakeCompany;
let clock: number;
let isWatched: boolean;
let news: number;
let warnings: object[];
/** Every request, as text, the refused ones too. */
let asked: string[];
/** The most requests with a key that were on their way at the same time. */
let atOnce: number;
let service: ReturnType<typeof createTrackerWorkstreamsService>;
/** Which requests are turned down, by their text, and how. */
let refused: { isIt: (request: string) => boolean; status: number; headers?: Record<string, string> } | null;
/** Which outgoing key requests fail at the network layer (before any HTTP status). */
let dropped: ((request: string) => boolean) | null;

beforeEach(() => {
  [isWatched, news, warnings, asked, atOnce, refused, dropped] = [true, 0, [], [], 0, null, null];
  clock = Date.parse('2026-12-24T12:00:00Z');
});
afterEach(async () => {
  service.stop();
  await dusk.close();
});

/** What was asked since the last time this was called. */
const requests = () => asked.splice(0);
/** Whether a request is for all of a project. */
const isWhole = (request: string) => /"orderBy":"createdAt"|"order_by":"created_at"|archived-work-items/.test(request);
const wholeReads = () => requests().filter(isWhole);

async function connect(tracker: Tracker, way: Way, issues = tasks()) {
  dusk = await startSignInApp();
  company = dusk.companies[tracker];
  company.issues = [...issues];
  const turnedDown = (request: string) => {
    asked.push(request);
    return refused?.isIt(request) ? { status: refused.status, headers: refused.headers } : undefined;
  };
  company.odd.toolStatus = (tool, args) => turnedDown(`${tool} ${JSON.stringify(args)}`);
  company.odd.keyAnswer = (url, body) => {
    const no = turnedDown(`${url.pathname}${url.searchParams} ${body}`);
    return no && new Response('{}', no);
  };
  const browser = new Browser(dusk);
  if (way === 'a key') await browser.useKey(tracker);
  else await browser.signIn(tracker);
  let going = 0;
  const request: typeof fetch = async (input, init) => {
    const label = `${typeof input === 'string' ? input : input instanceof URL ? input.href : input.url} ${String(init?.body ?? '')}`;
    if (dropped?.(label)) {
      asked.push(label);
      throw new TypeError('fetch failed');
    }
    atOnce = Math.max(atOnce, ++going);
    await new Promise(setImmediate);
    return fetch(input, init).finally(() => { going--; });
  };
  service = createTrackerWorkstreamsService({
    config: dusk.config, linkedAccess: () => dusk.sync.linkedAccounts!.trackerAccess(), request,
    runGh: async () => '[]', now: () => clock, plane: { paceMs: 0, sleep: async () => undefined }, isWatched: () => isWatched,
    onRead: () => { news++; }, warn: (_message, details) => { warnings.push(details); },
  });
  requests();
  return browser;
}
const placeOf = (tracker: Tracker, project: string) => `${tracker}:${tracker}Projects:${fakeId(project)}`;
const byKey = (list: readonly SourceIssue[] | undefined) => list && Object.fromEntries([...list].sort((a, b) => a.issueKey.localeCompare(b.issueKey, 'en', { numeric: true })).map((one) => [one.issueKey, one]));
/** The board is read once more, some minutes later, and what that starts comes to its end. */
async function readAgain(minutes = 3) {
  clock += minutes * MINUTE;
  dusk.pass(minutes * MINUTE);
  // A browser sign-in runs out after an hour, and the sync renews it.
  if (minutes >= 60) await dusk.read();
  await service.get(true);
  await idle();
}
/** Waits until nothing was asked for some looks in a row. One look could fall between two requests on a busy computer. */
async function idle() {
  let [last, quiet] = [-1, 0];
  await vi.waitFor(() => {
    const now = company.asked.length + asked.length;
    quiet = now === last ? quiet + 1 : 0;
    last = now;
    expect(quiet).toBeGreaterThanOrEqual(5);
  }, { timeout: 8_000, interval: 30 });
}
/** Reads the board and then the tasks of these places, and gives them by their keys. */
async function whole(...places: string[]) {
  await readAgain();
  service.whole(places);
  await idle();
  const known = service.whole(places);
  return places.map((place) => byKey(known.get(place)));
}

describe.each(WAYS)('the tasks of a project in %s, read with %s', (tracker, way) => {
  const [checkout, handbook] = [placeOf(tracker, 'Checkout'), placeOf(tracker, 'Handbook')];

  it('are all known, those that are done, cancelled or archived too, with what they are part of and their days', async () => {
    await connect(tracker, way);
    expect(service.whole([checkout, handbook]).size).toBe(0);
    const [all, others] = await whole(checkout, handbook);
    expect(Object.keys(all!)).toEqual(['WEB-1', 'WEB-2', 'WEB-3', 'WEB-4']);
    expect(all!['WEB-1']).toMatchObject({
      id: fakeUuid(1), title: 'Read invoices', stateGroup: 'started', parent: null, createdAt: '2026-12-01T08:00:00.000Z', doneAt: null,
      // Plane does not know when work began.
      startedAt: tracker === 'linear' ? '2026-12-03T09:00:00.000Z' : null,
      milestone: tracker === 'linear' ? { id: fakeId('Beta'), name: 'Beta' } : null,
    });
    expect(all!['WEB-2']).toMatchObject({ stateGroup: 'completed', parent: fakeUuid(1), doneAt: '2026-12-10T10:00:00.000Z' });
    expect(all!['WEB-3']).toMatchObject({ stateGroup: 'cancelled', doneAt: null });
    expect(all!['WEB-4']).toMatchObject({ stateGroup: 'completed', createdAt: '2025-10-01T08:00:00.000Z', doneAt: '2025-11-02T10:00:00.000Z' });
    expect(Object.keys(others!)).toEqual(['WEB-5', 'WEB-6']);
    expect(news).toBeGreaterThan(1);
    expect(warnings).toEqual([]);

    // The board has the same open ones under the same IDs, and none that is archived.
    const board = byKey((await service.get()).workstreams.flatMap(({ issues }) => issues))!;
    expect(board).not.toHaveProperty('WEB-4');
    for (const key of ['WEB-1', 'WEB-5']) expect(board[key].id).toBe((all![key] ?? others![key]).id);
    expect(board['WEB-1']).toMatchObject({ createdAt: '2026-12-01T08:00:00.000Z', parent: null });
  });

  it('are read once, and after that only what moved is asked for', async () => {
    await connect(tracker, way);
    await whole(checkout, handbook);
    expect(wholeReads().length).toBeGreaterThan(0);
    const [before, same] = [service.whole([checkout, handbook]).get(checkout), service.whole([checkout, handbook]).get(handbook)];

    company.issues = company.issues.map((one) => (one.key === 'WEB-1' ? { ...one, state: 'Done', stateType: 'completed', done: '2026-12-24T12:05:00.000Z', updated: '2026-12-24T12:05:00.000Z' } : one));
    company.issues.push(fakeIssue(7, { project: 'Checkout', title: 'Send a receipt', created: '2026-12-24T12:04:00.000Z', updated: '2026-12-24T12:04:00.000Z' }));
    await readAgain();
    expect(wholeReads()).toEqual([]);
    const now = service.whole([checkout, handbook]);
    expect(byKey(now.get(checkout))).toMatchObject({ 'WEB-1': { stateGroup: 'completed', doneAt: '2026-12-24T12:05:00.000Z' }, 'WEB-7': { stateGroup: 'started' }, 'WEB-4': {} });
    // A list in which nothing changed is still the same one.
    expect(now.get(checkout)).not.toBe(before);
    expect(now.get(handbook)).toBe(same);
    const told = news;
    await readAgain();
    expect(service.whole([checkout]).get(checkout)).toBe(now.get(checkout));
    // The board's own read is told each time, and nothing beside it.
    expect(news).toBe(told + 1);
  });

  it('follow one that goes to another project, one that is archived and one that is deleted', async () => {
    await connect(tracker, way);
    await whole(checkout, handbook);
    const change = (key: string, to: Partial<FakeIssue>) => { company.issues = company.issues.map((one) => (one.key === key ? { ...one, updated: new Date(clock).toISOString(), ...to } : one)); };
    change('WEB-1', { project: 'Handbook' });
    change('WEB-2', { archived: true });
    await readAgain();
    await readAgain();
    const keys = () => [checkout, handbook].map((place) => Object.keys(byKey(service.whole([place]).get(place))!));
    expect(keys()).toEqual([['WEB-2', 'WEB-3', 'WEB-4'], ['WEB-1', 'WEB-5', 'WEB-6']]);
    change('WEB-3', { trashed: true });
    change('WEB-5', { trashed: true });
    await readAgain();
    await readAgain();
    expect(keys()).toEqual([['WEB-2', 'WEB-4'], ['WEB-1', 'WEB-6']]);
  });

  it('are asked for only where a workstream is, and only while somebody looks', async () => {
    await connect(tracker, way);
    await readAgain();
    expect(wholeReads()).toEqual([]);
    isWatched = false;
    await whole(checkout);
    expect(wholeReads()).toEqual([]);
    expect(service.whole([checkout]).size).toBe(0);
    isWatched = true;
    expect((await whole(checkout))[0]).toHaveProperty('WEB-4');
    const reads = wholeReads();
    expect(reads.length).toBeGreaterThan(0);
    for (const one of reads) expect(one).not.toContain(fakeId('Handbook'));
  });

  it('are not known while one of them comes without its state, and cost no other project anything', async () => {
    await connect(tracker, way);
    company.issues = company.issues.map((one) => (one.key === 'WEB-2' ? { ...one, state: undefined as unknown as string, stateType: undefined as unknown as string } : one));
    const [all, others] = await whole(checkout, handbook);
    expect(all).toBeUndefined();
    expect(Object.keys(others!)).toEqual(['WEB-5', 'WEB-6']);
    requests();
    await readAgain();
    // It is not asked for again at each read.
    expect(wholeReads()).toEqual([]);
    company.issues = tasks();
    await readAgain(12);
    expect(Object.keys(byKey(service.whole([checkout]).get(checkout))!)).toHaveLength(4);
  });

  it('cost no other project anything when they do not come, and are asked for again later', async () => {
    await connect(tracker, way);
    const isOfCheckout = (request: string) => isWhole(request) && request.includes(fakeId('Checkout'));
    refused = { isIt: isOfCheckout, status: 403 };
    const [all, others] = await whole(checkout, handbook);
    expect(all).toBeUndefined();
    expect(Object.keys(others!)).toEqual(['WEB-5', 'WEB-6']);
    refused = null;
    requests();
    await readAgain();
    expect(wholeReads()).toEqual([]);
    await readAgain(8);
    expect(Object.keys(byKey(service.whole([checkout]).get(checkout))!)).toHaveLength(4);

    // What was known stays when it is read again after some hours and does not come.
    refused = { isIt: isOfCheckout, status: 403 };
    requests();
    await readAgain(7 * 60);
    await readAgain();
    expect(wholeReads().filter(isOfCheckout).length).toBeGreaterThan(0);
    expect(Object.keys(byKey(service.whole([checkout]).get(checkout))!)).toHaveLength(4);
  });

  it('rest the tracker once when the service is down, without putting each project to sleep', async () => {
    await connect(tracker, way);
    refused = { isIt: isWhole, status: 503 };
    requests();
    expect(await whole(checkout, handbook)).toEqual([undefined, undefined]);
    // Stopped at the first project instead of blaming every wanted project one by one.
    expect(wholeReads()).toHaveLength(1);
    expect(warnings).toContainEqual({ tracker, reason: expect.objectContaining({ code: expect.stringMatching(/unavailable|unreachable/) }) });
    refused = null;
    // Two minutes is past the tracker's 1-minute rest, and far shorter than a project's 10-minute backoff.
    await readAgain(2);
    expect(service.whole([checkout, handbook]).size).toBe(2);
  });

  it('are left alone for as long as the tracker asks, and stay as they were', async () => {
    await connect(tracker, way);
    await whole(handbook);
    refused = { isIt: isWhole, status: 429, headers: { 'retry-after': '600' } };
    expect(await whole(checkout, handbook)).toEqual([undefined, expect.objectContaining({ 'WEB-5': expect.anything() })]);
    expect(warnings).toContainEqual({ tracker, reason: expect.objectContaining({ code: expect.stringMatching(/unavailable|busy|rate_limited/) }) });
    refused = null;
    requests();
    for (const _ of [1, 2, 3]) {
      await readAgain();
      service.whole([checkout, handbook]);
      await idle();
    }
    expect(wholeReads()).toEqual([]);
    expect(Object.keys((await whole(checkout))[0]!)).toHaveLength(4);
  });

  it('are not known when they are too many, and cost no other project anything', async () => {
    const many = (count: number) => Array.from({ length: count }, (_, n) => fakeIssue(n + 10, { project: 'Checkout', created: `2026-12-01T08:${n + 10}:00.000Z`, ...(n ? done('02') : {}) }));
    await connect(tracker, way, [...tasks().slice(4), ...many(MOST + 1)]);
    company.odd.pageOf = MOST / 2;
    const [all, others] = await whole(checkout, handbook);
    expect(all).toBeUndefined();
    expect(Object.keys(others!)).toEqual(['WEB-5', 'WEB-6']);
    company.issues = [...tasks().slice(4), ...many(MOST)];
    await readAgain(12);
    expect(service.whole([checkout]).get(checkout)).toHaveLength(MOST);
  });

  it('are gone with the account that they were read with', async () => {
    const browser = await connect(tracker, way);
    await whole(checkout);
    expect(service.whole([checkout]).size).toBe(1);
    await browser.disconnect(tracker);
    requests();
    expect(service.whole([checkout]).size).toBe(0);
    await readAgain();
    expect(service.whole([checkout]).size).toBe(0);
    expect(requests()).toEqual([]);
  });
});

describe('the tasks of a project', () => {
  it.each(['a key', 'a browser sign-in'] as const)('in a team of Linear are those without a project, and one that was archived before anybody finished it is left out, with %s', async (way) => {
    await connect('linear', way, [
      fakeIssue(1, { project: '' }), fakeIssue(2, { project: '', ...done('10') }), fakeIssue(3, { project: '', archived: true }), fakeIssue(4),
      // One that is a duplicate of another is no work of its own.
      fakeIssue(5, { project: '', state: 'Duplicate', stateType: 'duplicate' }), fakeIssue(6, { project: '', state: 'Duplicate', stateType: 'duplicate', archived: true }),
    ]);
    const [all] = await whole(`linear:linearTeams:${FAKE_TEAM}`);
    expect(Object.values(all!).map(({ issueKey, stateGroup }) => [issueKey, stateGroup])).toEqual([['WEB-1', 'started'], ['WEB-2', 'completed'], ['WEB-5', 'cancelled'], ['WEB-6', 'cancelled']]);
  });

  it.each(['a key', 'a browser sign-in'] as const)('in Plane are not those that were archived and have no state any more, with %s', async (way) => {
    await connect('plane', way, [...tasks(), fakeIssue(7, { project: 'Checkout', state: '', archived: true })]);
    expect(Object.keys((await whole(placeOf('plane', 'Checkout')))[0]!)).toEqual(['WEB-1', 'WEB-2', 'WEB-3', 'WEB-4']);
  });

  it('wait too when only the limits of Linear say that it was asked too often', async () => {
    const both = [placeOf('linear', 'Checkout'), placeOf('linear', 'Handbook')];
    await connect('linear', 'a key');
    refused = { isIt: isWhole, status: 400, headers: { 'x-ratelimit-requests-remaining': '0', 'x-ratelimit-requests-reset': String(Date.now() + 10 * MINUTE) } };
    await whole(...both);
    // If it were the fault of the one project, the other one would be asked for.
    expect(wholeReads()).toHaveLength(1);
    refused = null;
    await readAgain();
    expect(wholeReads()).toEqual([]);
    await readAgain(8);
    expect(service.whole(both).size).toBe(2);
  });

  it('go in one line with the board where Plane is read with a key, so that both together keep to its limit', async () => {
    await connect('plane', 'a key');
    await readAgain();
    requests();
    service.whole([placeOf('plane', 'Checkout'), placeOf('plane', 'Handbook')]);
    await service.get(true);
    await idle();
    const order = requests().map(isWhole);
    expect(order.indexOf(false)).toBeLessThan(order.lastIndexOf(true));
    expect(atOnce).toBe(1);
  });

  it.each([[1, ['WEB-2', 'WEB-3', 'WEB-4', 'WEB-5', 'WEB-6', 'WEB-7']], [5, ['WEB-6', 'WEB-7']]])('come page by page, and are read once more when %i of them go meanwhile', async (count, left) => {
    await connect('linear', 'a browser sign-in', Array.from({ length: 7 }, (_, n) => fakeIssue(n + 1, { created: `2026-12-0${n + 1}T08:00:00.000Z` })));
    company.odd.pageOf = 3;
    let pages = 0;
    company.odd.wait = async (part, tool) => {
      // The first ones go while the second page is on its way, so all the others move up. It can be empty then.
      if (part === 'tools' && tool === 'ListIssues' && isWhole(`${tool} ${JSON.stringify(company.calls.at(-1)?.args)}`) && ++pages === 1) company.issues = company.issues.slice(count);
    };
    expect(Object.keys((await whole(placeOf('linear', 'Website')))[0]!)).toEqual(left);
  });

  it('rest the tracker once on a raw network drop in Linear, without backing off projects', async () => {
    const both = [placeOf('linear', 'Checkout'), placeOf('linear', 'Handbook')];
    await connect('linear', 'a key');
    dropped = isWhole;
    requests();
    expect(await whole(...both)).toEqual([undefined, undefined]);
    expect(wholeReads()).toHaveLength(1);
    dropped = null;
    await readAgain(2);
    expect(service.whole(both).size).toBe(2);
  });

  it.each([['returns trashed', false], ['rejects trashed in select', true]])('exclude deleted Linear issues with a browser sign-in when Linear %s, even across several trash pages', async (_, rejectTrashed) => {
    const checkout = placeOf('linear', 'Checkout');
    await connect('linear', 'a browser sign-in', [
      ...tasks(),
      fakeIssue(7, { project: 'Checkout', ...done('13'), trashed: true }),
      fakeIssue(8, { project: 'Checkout', ...done('14') }),
      fakeIssue(9, { project: 'Checkout', ...done('15') }),
      fakeIssue(10, { project: 'Checkout', ...done('16') }),
    ]);
    if (rejectTrashed) {
      company.odd.toolAnswer = (_tool, args) => (JSON.stringify(args.select ?? {}).includes('"trashed"')
        ? { result: { isError: true, content: [{ type: 'text', text: 'Unknown field trashed' }] } } : undefined);
    }
    company.odd.pageOf = 2;
    const [all] = await whole(checkout);
    expect(Object.keys(all!)).toEqual(['WEB-1', 'WEB-2', 'WEB-3', 'WEB-4', 'WEB-8', 'WEB-9', 'WEB-10']);

    // Delete 3 issues at once (more than one page of trash) and verify none come back through moved().
    const deleted = new Set(['WEB-8', 'WEB-9', 'WEB-10']);
    company.issues = company.issues.map((one) => (deleted.has(one.key) ? { ...one, trashed: true, updated: new Date(clock + MINUTE).toISOString() } : one));
    await readAgain();
    expect(Object.keys(byKey(service.whole([checkout]).get(checkout))!)).toEqual(['WEB-1', 'WEB-2', 'WEB-3', 'WEB-4']);
  });

  it('still read whole Plane projects with a browser sign-in when the workspace moves during moved()', async () => {
    const [checkout, handbook] = [placeOf('plane', 'Checkout'), placeOf('plane', 'Handbook')];
    await connect('plane', 'a browser sign-in', [
      ...tasks(),
      fakeIssue(7, { project: 'Checkout', updated: '2026-12-24T12:04:00.000Z' }),
      fakeIssue(8, { project: 'Checkout', updated: '2026-12-24T12:05:00.000Z' }),
      fakeIssue(9, { project: 'Checkout', updated: '2026-12-24T12:06:00.000Z' }),
    ]);
    await whole(checkout);
    // Force moved(since) to page, and add a new item right before page 2 of every try so total_count changes twice.
    company.odd.pageOf = 2;
    let added = 100;
    company.odd.wait = async (part, tool) => {
      const prev = company.calls.at(-1)?.args;
      if (part === 'tools' && tool === 'workitem' && prev?.action === 'list' && prev?.order_by === '-updated_at'
        && !prev?.project_id && !prev?.pql && !prev?.cursor && prev?.per_page !== 1) {
        company.issues.push(fakeIssue(++added, { project: 'Other', updated: new Date(clock + added * 1_000).toISOString() }));
      }
    };
    company.issues = company.issues.map((one) => (['WEB-1', 'WEB-2', 'WEB-7', 'WEB-8', 'WEB-9'].includes(one.key)
      ? { ...one, updated: new Date(clock + MINUTE).toISOString() } : one));
    warnings.length = 0;
    const [first, second] = await whole(checkout, handbook);
    expect(added).toBeGreaterThanOrEqual(102);
    expect(warnings).toEqual([]);
    expect(Object.keys(first!)).toEqual(['WEB-1', 'WEB-2', 'WEB-3', 'WEB-4', 'WEB-7', 'WEB-8', 'WEB-9']);
    expect(Object.keys(second!)).toEqual(['WEB-5', 'WEB-6']);
  });

  it('are not known with the older tools of Linear, nor with those that do not say what a task is a step of', async () => {
    const place = placeOf('linear', 'Checkout');
    await connect('linear', 'a browser sign-in');
    company.odd.toolAnswer = (_tool, args) => (JSON.stringify(args).includes('parentIssue') ? { result: { isError: true, content: [{ type: 'text', text: 'Unknown field parentIssue' }] } } : undefined);
    expect(await whole(place)).toEqual([undefined]);
    const open = async () => (await service.get()).workstreams.flatMap(({ issues }) => issues.map(({ issueKey }) => issueKey)).sort();
    expect(await open()).toEqual(['WEB-1', 'WEB-5']);
    company.linearStyle = 'old';
    company.odd = {};
    company.issues.push(fakeIssue(7, { project: 'Checkout' }));
    for (const _ of [1, 2, 3, 4]) await readAgain(60);
    expect(await open()).toEqual(['WEB-1', 'WEB-5', 'WEB-7']);
    expect(service.whole([place]).size).toBe(0);
  });
});

describe('the modules of Plane', () => {
  const modules: FakeIssue[] = [
    fakeIssue(1, { project: 'Checkout', modules: ['Beta'] }), fakeIssue(2, { project: 'Checkout', modules: ['Beta', 'Print'], ...done('10') }),
    fakeIssue(3, { project: 'Checkout', modules: ['Beta'], ...done('02'), archived: true }), fakeIssue(4, { project: 'Checkout', ...done('03'), archived: true }), fakeIssue(5, { project: 'Checkout' }),
  ];
  const [checkout, beta, print] = [placeOf('plane', 'Checkout'), `plane:planeModules:${fakeId('Beta')}`, `plane:planeModules:${fakeId('Print')}`];
  const keysOf = (known: (Record<string, SourceIssue> | undefined)[]) => known.map((one) => one && Object.keys(one));
  const modulesOf = () => Object.fromEntries(Object.entries(byKey(service.whole([checkout]).get(checkout))!).map(([key, { milestone }]) => [key, milestone?.name ?? null]));

  it.each([['says', false], ['does not say', true]])('are places of their own with a key, when Plane %s them with an item', async (_, hidesModules) => {
    await connect('plane', 'a key', modules);
    company.hidesModules = hidesModules;
    const known = await whole(checkout, beta, print);
    expect(keysOf(known)).toEqual([['WEB-4', 'WEB-5'], ['WEB-1', 'WEB-2', 'WEB-3'], ['WEB-2']]);
    expect(known[1]!['WEB-3'].milestone).toEqual({ id: fakeId('Beta'), name: 'Beta' });
    expect(known[0]!['WEB-4'].milestone).toBeNull();
  });

  it('are on each task with a browser sign-in, the archived ones too', async () => {
    await connect('plane', 'a browser sign-in', modules);
    expect(await whole(checkout, beta)).toEqual([expect.anything(), undefined]);
    expect(modulesOf()).toEqual({ 'WEB-1': 'Beta', 'WEB-2': 'Beta', 'WEB-3': 'Beta', 'WEB-4': null, 'WEB-5': null });
    /** A deleted task is missed in Plane's count, so its project is read whole again. */
    const readWholeWithout = async (key: string) => {
      company.issues = company.issues.map((one) => (one.key === key ? { ...one, trashed: true } : one));
      await readAgain();
    };
    // When Plane fails to give the modules, they stay as they were.
    company.odd.toolAnswer = (tool) => (tool === 'module' ? { result: { isError: true, content: [{ type: 'text', text: 'Try again later' }] } } : undefined);
    await readWholeWithout('WEB-5');
    expect(modulesOf()).toEqual({ 'WEB-1': 'Beta', 'WEB-2': 'Beta', 'WEB-3': 'Beta', 'WEB-4': null });
    // When it does not let the person see them, that costs the count nothing.
    refused = { isIt: (request) => request.startsWith('module '), status: 403 };
    await readWholeWithout('WEB-2');
    expect(modulesOf()).toEqual({ 'WEB-1': null, 'WEB-3': null, 'WEB-4': null });
  });

  it('are known for a new task some minutes after it came, with a browser sign-in', async () => {
    await connect('plane', 'a browser sign-in', modules);
    await whole(checkout);
    company.issues.push(fakeIssue(6, { project: 'Checkout', modules: ['Print'], updated: new Date(clock).toISOString() }));
    requests();
    await readAgain();
    await readAgain();
    expect([wholeReads(), modulesOf()['WEB-6']]).toEqual([[], null]);
    await readAgain(8);
    expect(modulesOf()['WEB-6']).toBe('Print');
  });

  it('make a project unknown when Plane cannot tell which of them an archived task is in', async () => {
    await connect('plane', 'a key', modules);
    company.hidesModules = true;
    const answer = company.odd.keyAnswer!;
    // An older server takes no notice of a search.
    company.odd.keyAnswer = (url, body) => {
      url.searchParams.delete('pql');
      return answer(url, body);
    };
    expect(await whole(checkout, beta)).toEqual([undefined, undefined]);
  });

  it('leave archived tasks without a module when Plane sign-in ignores pql on list_archived', async () => {
    await connect('plane', 'a browser sign-in', modules);
    const allArchived = modules.filter(({ archived }) => archived).map(({ id }) => ({ id }));
    company.odd.toolAnswer = (tool, args) => (tool === 'workitem' && args.action === 'list_archived' && args.pql
      ? {
        result: {
          content: [{ type: 'text', text: JSON.stringify({ results: allArchived, total_count: allArchived.length, count: allArchived.length, next_page_results: false }) }],
          structuredContent: { results: allArchived, total_count: allArchived.length, count: allArchived.length, next_page_results: false },
        },
      } : undefined);
    await whole(checkout);
    expect(modulesOf()).toEqual({ 'WEB-1': 'Beta', 'WEB-2': 'Beta', 'WEB-3': null, 'WEB-4': null, 'WEB-5': null });
  });

  it.each([['nothing by itself', 0, 4], ['what is over', 3, null]])('and an older Plane without a list of the archived tasks: a project that archives %s', async (_, archiveIn, count) => {
    const open = modules.filter(({ archived }) => !archived).map((one) => ({ ...one, modules: [] }));
    await connect('plane', 'a key', [...open, fakeIssue(6, { project: 'Checkout', ...done('09') })]);
    const answer = company.odd.keyAnswer!;
    company.odd.keyAnswer = (url, body) => {
      const project = { id: fakeId('Checkout'), name: 'Checkout', identifier: 'WEB', archive_in: archiveIn };
      if (url.pathname.endsWith('/projects/')) return Response.json({ results: [project] });
      return url.pathname.endsWith('/archived-work-items/') ? new Response('{}', { status: 404 }) : answer(url, body);
    };
    const [all] = await whole(checkout);
    expect(all ? Object.keys(all).length : null).toBe(count);
  });
});
