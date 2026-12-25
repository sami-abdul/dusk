import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeServices, make, type FakeReply, type FakeRequest } from '../__tests__/fakes/services.js';
import type { LinkedTrackerAccess } from '../collectors/trackers.js';
import type { TrackerSnapshot } from '../types.js';
import { registerTrackerWorkstreamsRoutes } from './routes.js';
import { CACHE_MS, COLD_RETRY_MS, LONGEST_REST_MS, MOMENT_MS } from './service.js';
import type { TrackerConfig } from './sources.js';

/**
 * Workstreams with Linear and Plane beside each other, when one of them is slow, fails or holds a great many
 * issues. Both are made up, and so is the time.
 */

type Tool = 'linear' | 'plane';
type Row = Record<string, unknown>;

let app: FastifyInstance;
let services: FakeServices;
let access: Record<Tool, LinkedTrackerAccess | null>;
let routes: ReturnType<typeof registerTrackerWorkstreamsRoutes>;
const broadcast = vi.fn();
const onRead = vi.fn();
/** What the GitHub CLI says about a repository without an open pull request. */
const noPulls = JSON.stringify([{ data: { viewer: { login: 'dana' }, repository: { pullRequests: { nodes: [], pageInfo: { hasNextPage: false } } } } }]);
const runGh = vi.fn(async () => noPulls);

const config = {
  planeBaseUrl: 'https://api.plane.so', planeWorkspaceSlug: 'northwind', planeEnvFile: '', linearEnvVar: 'NONE', linearEnvFile: '',
  operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'work', label: 'Work', trackerSources: ['linear', 'plane'], githubRepos: ['northwind/app'] }],
} as unknown as TrackerConfig;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-08-03T09:00:00Z') });
  services = new FakeServices();
  services.linear.team = [make.linearIssue(1)];
  services.plane.projects = [make.planeProject(1, [make.planeIssue(1)])];
  access = { linear: { authorization: 'made-up', generation: 1 }, plane: { headers: { 'X-API-Key': 'made-up' }, generation: 1 } } as typeof access;
  app = Fastify();
  routes = registerTrackerWorkstreamsRoutes(app, {
    config, request: services.fetch, runGh, broadcast, onRead, readKey: () => null, linkedAccess: () => access, warn: () => undefined, plane: { paceMs: 0, warn: () => undefined },
    listening: () => true, refreshMs: CACHE_MS,
    contexts: { assignWorkstream: vi.fn(), placeWorkstreams: (rows) => rows.map((row) => ({ ...row, contextId: row.workspaceId, contextLabel: row.workspaceLabel })) },
  });
});
afterEach(async () => {
  await app.close();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const asked = (tool: Tool) => services.services[tool].requests.length;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** What the page gets when it opens, or after a press on Check now. */
async function page(press = false) {
  const res = app.inject(press ? { method: 'POST', url: '/api/workstreams/tracker/refresh' } : { url: '/api/workstreams/tracker' });
  let answer: TrackerSnapshot | undefined;
  void res.then((one) => { answer = one.json(); });
  const began = Date.now();
  while (!answer) await pass(100);
  const { workstreams, configured, syncedAt, ...rest } = answer;
  return { shows: workstreams.flatMap(({ issues }) => issues.map(({ title }) => title)).sort(), ...rest, tookMs: Date.now() - began };
}
/** The tool answers nothing until the test lets it go on. */
function hold(tool: Tool) {
  const gate = Promise.withResolvers<undefined>();
  services.services[tool].instead = () => gate.promise;
  return () => { services.services[tool].instead = undefined; gate.resolve(undefined); };
}
const answers = (tool: Tool, reply: FakeReply | null, when: (req: FakeRequest) => boolean = () => true) => {
  services.services[tool].instead = (req) => (reply && when(req) ? reply : undefined);
};

describe('a slow tool', () => {
  it('holds nothing back of the others, is named while it is read, and comes by itself', async () => {
    const go = hold('plane');
    const first = await page();
    expect(first).toMatchObject({ shows: ['Issue 1'], unavailable: [], reading: ['plane'] });
    expect(first.tookMs).toBeLessThanOrEqual(MOMENT_MS + 100);
    expect([...routes.asked().keys()].sort()).toEqual(['github', 'linear']);
    // Nobody waits for it again, and it is not asked twice.
    expect(await page()).toMatchObject({ shows: ['Issue 1'], tookMs: 100 });
    expect(asked('plane')).toBe(1);

    onRead.mockClear();
    go();
    await pass(0);
    // Open windows hear of it in any case, as they still name it.
    expect(onRead.mock.calls).toEqual([[true]]);
    expect(await page()).toEqual({ shows: ['Issue 1', 'Work item 1'], unavailable: [], tookMs: 100 });
    expect(routes.asked().get('plane')).toEqual({ account: 'linked:1', hasAnswered: true });
  });

  it('keeps showing what it had, while the others go on', async () => {
    await page();
    const go = hold('plane');
    services.linear.team = [make.linearIssue(2)];
    await pass(CACHE_MS + MOMENT_MS);
    expect(await page()).toEqual({ shows: ['Issue 2', 'Work item 1'], unavailable: [], tookMs: 100 });
    // A press asks the others again and waits for them only. This one is named, or the press would seem to have done nothing.
    services.linear.team = [make.linearIssue(3)];
    expect(await page(true)).toEqual({ shows: ['Issue 3', 'Work item 1'], unavailable: [], reading: ['plane'], tookMs: 100 });
    services.plane.projects = [make.planeProject(1, [make.planeIssue(4)])];
    go();
    await pass(0);
    expect(await page()).toEqual({ shows: ['Issue 3', 'Work item 4'], unavailable: [], tookMs: 100 });
    // The next time that it is slow by itself, nobody asked.
    hold('plane');
    await pass(CACHE_MS + MOMENT_MS);
    expect(await page()).toEqual({ shows: ['Issue 3', 'Work item 4'], unavailable: [], tookMs: 100 });
  });

  it('is named after a press that asks it, and also when that is the GitHub CLI', async () => {
    await page();
    const go = hold('plane');
    const gh = Promise.withResolvers<string>();
    runGh.mockReturnValueOnce(gh.promise);
    const { tookMs, ...rest } = await page(true);
    expect(rest).toEqual({ shows: ['Issue 1', 'Work item 1'], unavailable: [], reading: ['plane', 'github'] });
    expect(tookMs).toBeLessThanOrEqual(MOMENT_MS + 100);
    go();
    await pass(0);
    expect(await page()).toMatchObject({ reading: ['github'] });
    gh.resolve(noPulls);
    await pass(0);
    expect(await page()).toEqual({ shows: ['Issue 1', 'Work item 1'], unavailable: [], tookMs: 100 });
  });

  it('shows nothing of an account that was taken away while it was read', async () => {
    const go = hold('plane');
    await page();
    access.plane = null;
    onRead.mockClear();
    go();
    await pass(0);
    expect(onRead).not.toHaveBeenCalled();
    expect(await page()).toEqual({ shows: ['Issue 1'], unavailable: [], tookMs: 100 });
  });

  it('tells open windows right away when Check now is pressed while every tool is already running late', async () => {
    await page();
    const goPlane = hold('plane');
    const goLinear = hold('linear');
    const gh = Promise.withResolvers<string>();
    runGh.mockReturnValueOnce(gh.promise);
    await pass(CACHE_MS + MOMENT_MS);
    expect(await page()).toEqual({ shows: ['Issue 1', 'Work item 1'], unavailable: [], tookMs: 100 });
    onRead.mockClear();
    expect(await page(true)).toEqual({ shows: ['Issue 1', 'Work item 1'], unavailable: [], reading: ['plane', 'linear', 'github'], tookMs: 100 });
    expect(onRead).toHaveBeenCalled();
    goPlane();
    goLinear();
    gh.resolve(noPulls);
    await pass(0);
    expect(await page()).toEqual({ shows: ['Issue 1', 'Work item 1'], unavailable: [], tookMs: 100 });
  });

  it('does not mark a fresh read late when an earlier wait ends right after it starts', async () => {
    const goPlane = hold('plane');
    const req1 = app.inject({ url: '/api/workstreams/tracker' });
    await pass(MOMENT_MS - 100);
    const goLinear = hold('linear');
    const req2 = app.inject({ method: 'POST', url: '/api/workstreams/tracker/refresh' });
    await pass(100);
    await req1;
    // Linear's fresh read is only 100ms old, so Request 1's expired wait must not mark it late.
    expect(routes.held().reading).toEqual(['plane']);
    goLinear();
    await pass(MOMENT_MS);
    expect((await req2).json()).toMatchObject({ reading: ['plane'] });
    goPlane();
    await pass(0);
  });

  it('starts no extra reads or callbacks when closed while a read is in flight', async () => {
    const goLinear = hold('linear');
    const pending = app.inject({ url: '/api/workstreams/tracker' });
    await pass(100);
    expect(asked('linear')).toBe(1);
    access.linear = { authorization: 'made-up', generation: 2 } as LinkedTrackerAccess;
    onRead.mockClear();
    await app.close();
    goLinear();
    await pass(0);
    await pending;
    expect(asked('linear')).toBe(1);
    expect(onRead).not.toHaveBeenCalled();
    await routes.read();
    await routes.refreshNow();
    expect(asked('linear')).toBe(1);
    expect(onRead).not.toHaveBeenCalled();
  });
});

describe('a tool that fails', () => {
  it('does not spin on a 1-second retry loop while a cold-failed slow retry is running', async () => {
    answers('plane', { status: 503 });
    expect(await page()).toMatchObject({ shows: ['Issue 1'], unavailable: ['plane'] });
    const go = hold('plane');
    await pass(COLD_RETRY_MS + MOMENT_MS);
    expect(asked('plane')).toBe(2);
    onRead.mockClear();
    broadcast.mockClear();
    await pass(10_000);
    expect(onRead).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(asked('plane')).toBe(2);
    go();
    await pass(0);
    expect(onRead.mock.calls).toEqual([[true]]);
    expect(await page()).toMatchObject({ shows: ['Issue 1', 'Work item 1'], unavailable: [] });
  });
  it('is asked again soon when it has nothing to show, and the others are not', async () => {
    answers('plane', { status: 503 });
    expect(await page()).toMatchObject({ shows: ['Issue 1'], unavailable: ['plane'] });
    const before = [asked('linear'), runGh.mock.calls.length];
    expect(before).toEqual([1, 1]);
    await pass(COLD_RETRY_MS);
    expect(asked('plane')).toBe(2);
    answers('plane', null);
    await pass(COLD_RETRY_MS);
    expect(await page()).toMatchObject({ shows: ['Issue 1', 'Work item 1'], unavailable: [] });
    expect([asked('linear'), runGh.mock.calls.length]).toEqual(before);
  });

  it('is left alone for as long as it asks, and the others go on', async () => {
    await page();
    answers('plane', { status: 429, headers: { 'retry-after': '600' } });
    await pass(CACHE_MS);
    expect(await page()).toMatchObject({ shows: ['Issue 1', 'Work item 1'], unavailable: ['plane'] });
    const before = asked('plane');
    services.linear.team = [make.linearIssue(2)];
    await pass(4 * CACHE_MS);
    expect(asked('plane')).toBe(before);
    expect(await page()).toMatchObject({ shows: ['Issue 2', 'Work item 1'], unavailable: ['plane'] });
    // Another tool that is connected meanwhile is no reason to ask this one.
    access.linear = { authorization: 'made-up', generation: 2 } as LinkedTrackerAccess;
    void routes.refreshNow();
    await pass(0);
    expect(asked('plane')).toBe(before);
    expect(await page()).toMatchObject({ shows: ['Issue 2', 'Work item 1'], unavailable: ['plane'] });
    answers('plane', null);
    await pass(CACHE_MS);
    expect(await page()).toMatchObject({ unavailable: [] });
  });

  it('is asked again after an hour, however long it wants to be left alone', async () => {
    await page();
    answers('plane', { status: 429, headers: { 'retry-after': '86400' } });
    await pass(CACHE_MS);
    answers('plane', null);
    const before = asked('plane');
    await pass(60 * 60_000 - CACHE_MS);
    expect(asked('plane')).toBe(before);
    await pass(CACHE_MS);
    expect(await page()).toMatchObject({ unavailable: [] });
  });
});

describe('another account', () => {
  it('is read at once, and the other tools are neither asked nor gone meanwhile', async () => {
    access.plane = null;
    await page();
    const before = asked('linear');
    access.plane = { headers: { 'X-API-Key': 'made-up' }, generation: 2 } as LinkedTrackerAccess;
    const go = hold('plane');
    void routes.refreshNow();
    await pass(0);
    expect(routes.held()).toMatchObject({ configured: ['plane', 'linear'], workstreams: [{ tracker: 'linear' }] });
    go();
    await pass(0);
    expect(broadcast).toHaveBeenLastCalledWith({ changed: [], syncedAt: expect.any(String), reload: true });
    expect(await page()).toEqual({ shows: ['Issue 1', 'Work item 1'], unavailable: [], tookMs: 100 });
    expect(asked('linear')).toBe(before);
  });
});

describe('a great many issues', () => {
  beforeEach(() => { services.plane.projects = []; });
  const issues = (from: number, count: number, over: Row = {}) => Array.from({ length: count }, (_, i) => make.linearIssue(from + i, over));
  const done = { state: { name: 'Done', type: 'completed' } };

  it('in Linear show when they are open, however old, and the finished ones when they are new', async () => {
    services.linear.team = [...issues(1, 5_990, done), ...issues(6_001, 120)];
    const { shows, ...rest } = await page();
    expect(rest).toEqual({ unavailable: [], tookMs: 100 });
    expect(shows.filter((title) => Number(title.split(' ')[1]) > 6_000)).toHaveLength(120);
    expect(shows).toHaveLength(1_000 + 120);
    expect(asked('linear')).toBe(20 + 3);
  });

  it('are read less often by themselves, and at once when the person wants to know', async () => {
    services.linear.team = issues(1, 1_100);
    await page();
    // Twenty pages of all, and then the twenty-two of the open ones, each worth six seconds.
    expect(asked('linear')).toBe(42);
    const others = asked('plane');
    await pass(2 * CACHE_MS);
    expect(await page()).toMatchObject({ unavailable: [] });
    expect(asked('linear')).toBe(42);
    expect(asked('plane')).toBeGreaterThan(others);
    await page(true);
    expect(asked('linear')).toBe(84);
    await pass(3 * CACHE_MS);
    expect(asked('linear')).toBe(126);
  });

  it('beyond the first five thousand open ones of Linear are missing, and the page says so', async () => {
    services.linear.team = issues(1, 5_200);
    const { shows, unavailable } = await page();
    expect([shows.length, unavailable]).toEqual([5_000, ['linear']]);
  });

  it('in Plane are read less often too, and never more than ten minutes apart', async () => {
    services.plane.projects = Array.from({ length: 250 }, (_, i) => make.planeProject(i + 1, [make.planeIssue(i + 1)]));
    await page();
    const once = asked('plane');
    expect(once * 3_000).toBeGreaterThan(LONGEST_REST_MS);
    await pass(LONGEST_REST_MS - CACHE_MS);
    expect(asked('plane')).toBe(once);
    await pass(2 * CACHE_MS);
    expect(asked('plane')).toBe(2 * once);
  });
});

it('takes a duplicate for finished', async () => {
  services.plane.projects = [];
  services.linear.team = [make.linearIssue(1), make.linearIssue(2, { state: { name: 'Duplicate', type: 'duplicate' } })];
  await page();
  expect(routes.held().workstreams.flatMap(({ issues }) => issues.map(({ stateGroup }) => stateGroup))).toEqual(['unstarted', 'cancelled']);
});
