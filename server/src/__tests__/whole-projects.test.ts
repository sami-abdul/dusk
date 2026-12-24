import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTrackerWorkstreamsService } from '../workstreams/service.js';
import type { SourceIssue } from '../workstreams/sources.js';
import { FAKE_TEAM, fakeId, fakeIssue, fakeUuid, type FakeCompany, type FakeIssue } from './fake-company.js';
import { Browser, startSignInApp, type SignInApp } from './sign-in-app.js';

vi.mock('../collectors/t3.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietT3 }));
vi.mock('../collectors/t3-runtime-requests.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietRequests }));
vi.mock('../collectors/comms.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietComms }));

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
/** Every request for the tasks of whole projects, as text. */
let asked: string[];
let service: ReturnType<typeof createTrackerWorkstreamsService>;

beforeEach(() => {
  [isWatched, news, warnings, asked] = [true, 0, [], []];
  clock = Date.parse('2026-12-24T12:00:00Z');
});
afterEach(async () => {
  service.stop();
  await dusk.close();
});

/** What was asked since the last time this was called. */
const requests = () => {
  const [sent, calls] = [asked.splice(0), company.calls.splice(0)];
  return [...sent, ...calls.map(({ tool, args }) => `${tool} ${JSON.stringify(args)}`)];
};
/** Those of them that ask for all of a project. */
const wholeReads = () => requests().filter((one) => /"orderBy":"createdAt"|"order_by":"created_at"|archived-work-items/.test(one));

async function connect(tracker: Tracker, way: Way, issues = tasks()) {
  dusk = await startSignInApp();
  company = dusk.companies[tracker];
  company.issues = issues;
  company.odd.keyAnswer = (url, body) => {
    asked.push(`${url.pathname}${decodeURIComponent(url.search)} ${body}`);
    return undefined;
  };
  const browser = new Browser(dusk);
  if (way === 'a key') await browser.useKey(tracker);
  else await browser.signIn(tracker);
  service = createTrackerWorkstreamsService({
    config: dusk.config, linkedAccess: () => dusk.sync.linkedAccounts!.trackerAccess(), request: (input, init) => fetch(input, init),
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
  await service.get(true);
  await idle();
}
/** Waits until nothing was asked for a moment. */
async function idle() {
  let last = -1;
  await vi.waitFor(() => {
    const [now, before] = [asked.length + company.asked.length, last];
    last = now;
    expect(now).toBe(before);
  }, { timeout: 8_000, interval: 150 });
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
