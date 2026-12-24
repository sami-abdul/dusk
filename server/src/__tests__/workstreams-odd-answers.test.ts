import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrackerSnapshot, WorkspaceDefinition } from '../types.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make, type FakeReply, type FakeRequest, type ServiceId } from './fakes/services.js';

/**
 * What Workstreams shows of Linear and Plane, connected with a key, when one project, one issue or one list
 * of them cannot be read. Every outside service is made up.
 */

type Row = Record<string, unknown>;

let bench: AccountsBench;
afterEach(async () => {
  await bench?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** What Dusk wrote into its log about a tool. */
let log: unknown[][];
/** The app before a tool is connected. Its Workstreams ask Plane without the pause between two requests. */
async function open(workspaces?: WorkspaceDefinition[]) {
  log = [];
  bench = await accountsBench({
    trackerDeps: { plane: { paceMs: 0 }, runGh: async () => '[]', warn: (...said) => { log.push(said); } }, ...(workspaces ? { configOverride: { workspaces } } : {}),
  });
}

/** What the page gets after a press on Refresh. The number at the end of a title names the issue. */
async function page(tool: ServiceId) {
  if (!bench.services.services[tool].requests.length) await bench.connect(tool);
  const res = await bench.app.inject({ method: 'POST', url: '/api/workstreams/tracker/refresh' });
  const { workstreams, unavailable, unreadable } = res.json() as TrackerSnapshot;
  const issues = workstreams.flatMap((row) => row.issues.map((issue) => ({ ...issue, row: row.title })));
  return { issues, shows: issues.map(({ title }) => Number(/ (\d+)$/.exec(title)?.[1])).sort((a, b) => a - b), unavailable, unreadable };
}
/** The same with the row of each issue in place of all that the page shows of it. */
async function rowsOf(tool: ServiceId) {
  const { issues, shows, ...rest } = await page(tool);
  const rows = Object.fromEntries(shows.map((n) => [n, issues.filter(({ title }) => title.endsWith(` ${n}`)).map(({ row }) => row).join(', ')]));
  return { rows, ...rest };
}

/** Answers in place of a service for the requests that `when` picks. */
function answers(id: ServiceId, when: (req: FakeRequest) => boolean, reply: FakeReply) {
  bench.services.services[id].instead = (req) => (when(req) ? reply : undefined);
}
const asBefore = (id: ServiceId) => { bench.services.services[id].instead = undefined; };

type Claims = Partial<Record<'linearInitiatives' | 'linearProjects' | 'linearTeams' | 'planeModules' | 'planeProjects', string[]>>;
const workspace = (id: string, over: Partial<WorkspaceDefinition> & Claims) =>
  ({ id, label: id, threadTitlePatterns: [], commsFilePatterns: [], trackerSources: ['linear', 'plane'], isolated: false, ...over }) as WorkspaceDefinition;

describe('the work items of Plane in Workstreams', () => {
  const item = make.planeIssue;
  const put = (...projects: unknown[][]) => {
    bench.services.plane.projects = projects.map((issues, i) => make.planeProject(i + 1, issues as Row[]));
  };
  const inProject = (n: number, list = '') => ({ url }: FakeRequest) => url.pathname.includes(`/projects/project-${n}/${list}`);
  const payroll = { id: 'module-1', name: 'Payroll' };

  it('leave out a public project that the person is not in, and ask nothing of it', async () => {
    await open();
    put([item(1)], [item(2)]);
    bench.services.plane.projects[1].is_member = false;
    expect(await page('plane')).toMatchObject({ shows: [1], unavailable: [] });
    expect(bench.services.services.plane.requests.filter(inProject(2))).toEqual([]);
  });

  it('leave out a project that refuses, where an older Plane does not say that the person is not in it', async () => {
    await open();
    put([item(1)], [item(2)], [item(3)]);
    answers('plane', inProject(2), { status: 403 });
    expect(await page('plane')).toMatchObject({ shows: [1, 3], unavailable: [] });
  });

  it.each<[string, FakeReply, boolean?]>([
    ['fails', { status: 500 }], ['refuses a person who is in it', { status: 403 }, true], ['is gone', { status: 404 }], ['sends half an answer', { body: { results: [] }, half: true }],
  ])('come from every other project when one %s, and the page says so', async (_what, reply, isMember) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await open();
    put([item(1)], [item(2)], [item(3)]);
    if (isMember) for (const project of bench.services.plane.projects) project.is_member = true;
    answers('plane', inProject(2), reply);
    expect(await page('plane')).toMatchObject({ shows: [1, 3], unavailable: ['plane'] });
    expect(log).toContainEqual(['Tracker source read in part', { tracker: 'plane', reason: expect.objectContaining({ error: expect.any(String) }) }]);
    expect(JSON.stringify(log)).not.toMatch(/project-2|Project 2/);
    asBefore('plane');
    expect(await page('plane')).toMatchObject({ shows: [1, 2, 3], unavailable: [] });
    // The last whole list stands in for a while, so nothing comes and goes with one bad answer.
    put([item(4)], [item(2)], [item(3)]);
    if (isMember) for (const project of bench.services.plane.projects) project.is_member = true;
    answers('plane', inProject(2), reply);
    expect(await page('plane')).toMatchObject({ shows: [1, 2, 3], unavailable: ['plane'] });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect(await page('plane')).toMatchObject({ shows: [3, 4], unavailable: ['plane'] });
  });

  it.each([401, 403])('are not there when no project can be read, as with a key that Plane takes back with %d', async (status) => {
    await open();
    put([item(1)], [item(2)]);
    answers('plane', ({ url }) => url.pathname.includes('/projects/project-'), { status });
    expect(await page('plane')).toMatchObject({ shows: [], unavailable: ['plane'] });
    // A refused key ends the read at once. A project that refuses may be one of others.
    expect(bench.services.services.plane.requests.some(inProject(2, 'work-items'))).toBe(status === 403);
  });

  it.each([['does not begin', undefined], ['breaks off in its middle', { body: { results: [] }, breaks: true }]])(
  'are not asked for much longer once every answer of Plane %s', async (_what, reply) => {
    await open();
    put(...Array.from({ length: 9 }, (_, i) => [item(i + 1)]));
    bench.services.services.plane.instead = (req) => {
      if (inProject(1)(req) || !/\/projects\/project-/.test(req.url.pathname)) return undefined;
      if (reply) return reply;
      throw new TypeError('fetch failed');
    };
    expect(await page('plane')).toMatchObject({ shows: [1], unavailable: ['plane'] });
    const asked = new Set(bench.services.services.plane.requests.flatMap(({ url }) => /\/projects\/(project-\d)\/work-items/.exec(url.pathname)?.[1] ?? []));
    expect(asked.size).toBeLessThan(6);
  });

  it.each<[string, unknown]>([
    ['name', item(2, { name: null })], ['number', item(2, { sequence_id: null })], ['ID', item(2, { id: null })], ['people', item(2, { assignees: 'plane-me' })],
    ['state', item(2, { state: 5 })], ['whole self', null],
  ])('come but for one whose %s cannot be read, which is counted', async (_what, odd) => {
    await open();
    put([item(1), odd, item(3)]);
    expect(await page('plane')).toMatchObject({ shows: [1, 3], unavailable: [], unreadable: { plane: 1 } });
  });

  it('do not count an odd one that is finished, and need no label, day, urgency or change to show, nor the name of their state', async () => {
    await open();
    const done = { id: 'state-9', group: 'completed' };
    put([
      item(1), item(2, { name: null, state: 'state-done' }), item(3, { labels: 'design', target_date: 20200101, priority: 5, updated_at: 7 }),
      item(4, { state: done }), item(5, { name: null, state: done }),
    ]);
    const { issues, ...rest } = await page('plane');
    expect(rest).toEqual({ shows: [1, 3, 4], unavailable: [], unreadable: undefined });
    expect(issues.find(({ title }) => title.endsWith('3'))).toMatchObject({ labels: [], dueDate: null, priority: 'none', updatedAt: null });
    expect(issues.find(({ title }) => title.endsWith('4'))).toMatchObject({ stateGroup: 'completed', stateName: 'completed', stateColor: null });
  });

  it('need no list of the states for one that is only counted', async () => {
    await open();
    put([item(1), item(2, { name: null, state: 'state-9' })]);
    answers('plane', inProject(1, 'states'), { status: 500 });
    expect(await page('plane')).toMatchObject({ shows: [1], unavailable: [], unreadable: { plane: 1 } });
  });

  it('stay when the key ends in the middle of a read, which an older Plane only shows by refusing', async () => {
    await open();
    put([item(1)], [item(2)], [item(3)]);
    expect(await page('plane')).toMatchObject({ shows: [1, 2, 3], unavailable: [] });
    let hasEnded = false;
    bench.services.services.plane.instead = (req) => {
      hasEnded ||= inProject(2)(req);
      return hasEnded ? { status: 403 } : undefined;
    };
    expect(await page('plane')).toMatchObject({ shows: [1, 2, 3], unavailable: ['plane'] });
  });

  it('come for a guest, whom Plane does not show the members, and are not said to be nobody’s', async () => {
    await open();
    bench.services.plane.expands = false;
    put([item(1), item(2, { assignees: [] })]);
    answers('plane', ({ url }) => url.pathname.endsWith('/members/'), { status: 403 });
    const { issues, ...rest } = await page('plane');
    expect(rest).toEqual({ shows: [1, 2], unavailable: [], unreadable: undefined });
    expect(issues.map(({ title, assigneeName }) => [title, assigneeName])).toEqual([['Work item 1', 'Member'], ['Work item 2', null]]);
  });

  it('come from the other projects when one in the list cannot be read, and stay as they were when none can', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await open();
    put([item(1)], [item(2)]);
    const spoil = (n: number) => { bench.services.plane.projects[n].identifier = null as unknown as string; };
    spoil(1);
    expect(await page('plane')).toMatchObject({ shows: [1], unavailable: ['plane'] });
    spoil(0);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect(await page('plane')).toMatchObject({ shows: [1], unavailable: ['plane'] });
  });

  it('come as far as a list goes when a later page of it fails', async () => {
    await open();
    put(...Array.from({ length: 101 }, (_, i) => (i ? [item(1_000 + i)] : Array.from({ length: 150 }, (_one, n) => item(n + 1)))));
    const isLater = ({ url }: FakeRequest) => /\/(projects|work-items)\/$/.test(url.pathname) && url.searchParams.has('cursor');
    answers('plane', isLater, { status: 500 });
    const { shows, unavailable } = await page('plane');
    expect([shows.length, shows[99], shows.at(-1), unavailable]).toEqual([199, 100, 1_099, ['plane']]);
  });

  it('are missing, and the page says so, when a project shows them and not which of them are open', async () => {
    await open();
    bench.services.plane.expands = false;
    put([item(1)], [item(2)]);
    // An older Plane does not say who is in a project. Whoever it shows the items to is.
    answers('plane', inProject(2, 'states'), { status: 403 });
    expect(await page('plane')).toMatchObject({ shows: [1], unavailable: ['plane'] });
  });

  it('come without the colour of their state, and without their modules where no workspace goes by them', async () => {
    await open();
    put([item(1)]);
    bench.services.plane.projects[0].states = [{ id: 'state-todo', name: 'Todo', group: 'unstarted' }];
    answers('plane', inProject(1, 'states'), { status: 500 });
    expect(await page('plane')).toMatchObject({ shows: [1], unavailable: [], issues: [{ stateName: 'Todo', stateColor: null }] });
    bench.services.plane.expands = false;
    for (const [status, unavailable] of [[403, []], [500, ['plane']]]) {
      answers('plane', inProject(1, 'modules'), { status: Number(status) });
      expect(await page('plane')).toMatchObject({ shows: [1], unavailable, issues: [{ row: 'Project 1' }] });
    }
    bench.services.plane.projects[0].modules = [payroll];
    answers('plane', inProject(1, 'modules/module-1/'), { status: 500 });
    expect(await page('plane')).toMatchObject({ shows: [1], unavailable: ['plane'], issues: [{ row: 'Project 1' }] });
  });

  it('go by their project when their module is archived, which Plane does not list', async () => {
    await open([workspace('pay', { planeModules: ['Payroll'] }), workspace('rest', { fallback: true })]);
    put([item(1), item(2, { module: ['module-9'] }), item(3, { module: ['module-1'] }), item(4, { module: ['module-9', 'module-1'] })]);
    bench.services.plane.projects[0].modules = [payroll];
    expect(await rowsOf('plane')).toEqual({ rows: { 1: 'Project 1', 2: 'Project 1', 3: 'Payroll', 4: 'Payroll' }, unavailable: [], unreadable: undefined });
  });

  it('go to no other workspace when one does not say all its modules and another one does, and stay where their project is claimed', async () => {
    const odd = () => put([item(1, { module_ids: [] }), item(2), item(3, { modules: [null] })], [item(4, { module_ids: [] }), item(5)]);
    await open([workspace('pay', { planeModules: ['Payroll'] }), workspace('app', { planeProjects: ['Project 2'] }), workspace('rest', { fallback: true })]);
    bench.services.plane.expands = false;
    odd();
    expect(await rowsOf('plane')).toEqual({ rows: { 1: 'Project 1', 4: 'Project 2', 5: 'Project 2' }, unavailable: [], unreadable: { plane: 3 } });
    // Where no workspace goes by modules, none is missed.
    await bench.close();
    await open();
    odd();
    expect(await page('plane')).toMatchObject({ shows: [1, 2, 3, 4, 5], unavailable: [], unreadable: undefined });
  });

  it('are missing when it cannot be read what is in a module that a workspace claims, and not for any other module', async () => {
    await open([workspace('pay', { planeModules: ['Payroll'] }), workspace('rest', { fallback: true })]);
    bench.services.plane.expands = false;
    put([item(1), item(2)], [item(3)]);
    bench.services.plane.projects[0].modules = [payroll, { id: 'module-2', name: 'Website' }];
    const inModules = (...replies: FakeReply[]) => {
      bench.services.services.plane.instead = (req) => replies.find((_reply, i) => inProject(1, `modules/module-${i + 1}/`)(req));
    };
    inModules({ body: { results: [{ issue: 'plane-issue-1' }] } }, { status: 500 });
    expect(await rowsOf('plane')).toEqual({ rows: { 1: 'Payroll', 2: 'Project 1', 3: 'Project 2' }, unavailable: ['plane'], unreadable: undefined });
    // One of its rows says nothing, or Plane does not.
    for (const reply of [{ body: { results: [{ issue: null }] } }, { status: 500 }, { status: 404 }]) {
      inModules(reply, { body: { results: [] } });
      expect(await rowsOf('plane')).toEqual({ rows: { 3: 'Project 2' }, unavailable: ['plane'], unreadable: undefined });
    }
  });
});

describe('the issues of Linear in Workstreams', () => {
  const issue = make.linearIssue;
  const put = (rows: unknown[]) => { bench.services.linear.team = rows; };
  const shop = { id: 'project-1', name: 'Shop' };

  it.each<[string, unknown]>([
    ['team', issue(2, { team: null })], ['project', issue(2, { project: { id: 5, name: 'Shop' } })], ['state', issue(2, { state: null })],
    ['title', issue(2, { title: null })], ['number', issue(2, { identifier: undefined })], ['ID', issue(2, { id: null })], ['whole self', null],
  ])('come but for one whose %s cannot be read, which is counted', async (_what, odd) => {
    await open();
    put([issue(1), odd, issue(3)]);
    expect(await page('linear')).toMatchObject({ shows: [1, 3], unavailable: [], unreadable: { linear: 1 } });
  });

  it('do not count an odd one that is finished, and need no team where there is a project', async () => {
    await open();
    put([issue(1, { title: null, state: { name: 'Done', type: 'completed' } }), issue(2, { team: null, project: shop, labels: null, url: null, updatedAt: null, priority: 'High' })]);
    const { issues, ...rest } = await page('linear');
    expect(rest).toEqual({ shows: [2], unavailable: [], unreadable: undefined });
    expect(issues[0]).toMatchObject({ row: 'Shop', labels: [], updatedAt: null, priority: 'None', url: 'https://linear.app/' });
  });

  /** Linear sends its list, and beside it that it could not say this of these issues. */
  const couldNotSay = (...what: [number, ...string[]][]) => {
    bench.services.services.linear.instead = (req) => {
      if (!req.body.includes('query TrackerIssues')) return undefined;
      const { body } = bench.services.answer(req) as { body: Row };
      return { body: { ...body, errors: what.map((path) => ({ message: 'Entity not found', path: ['issues', 'nodes', ...path] })) } };
    };
  };

  it('come also when Linear itself could not say all of one', async () => {
    await open();
    put([issue(1), issue(2, { project: null })]);
    couldNotSay([1, 'project']);
    // Without its project the issue would stand in a row it does not belong to.
    expect(await page('linear')).toMatchObject({ shows: [1], unavailable: [], unreadable: { linear: 1 } });
  });

  it('come with somebody when Linear could not say who, and a finished one that it could not say all of is not counted', async () => {
    await open();
    put([issue(1, { assignee: null }), issue(2, { labels: null }), issue(3, { project: null, state: { name: 'Done', type: 'completed' } })]);
    couldNotSay([0, 'assignee', 'name'], [1, 'labels'], [2, 'project']);
    const { issues, ...rest } = await page('linear');
    expect(rest).toEqual({ shows: [1, 2], unavailable: [], unreadable: undefined });
    expect(issues.map(({ assigneeName }) => assigneeName).sort()).toEqual(['Dana Reyes', 'Member']);
  });

  it('come with their project when Linear only could not say what that is for or whose it is, and without the day it could not say', async () => {
    await open();
    put([issue(1, { project: { ...shop, initiatives: null } }), issue(2, { dueDate: null }), issue(3, { team: null, project: shop })]);
    couldNotSay([0, 'project', 'initiatives'], [1, 'dueDate'], [2, 'team']);
    const { issues, ...rest } = await page('linear');
    expect(rest).toEqual({ shows: [1, 2, 3], unavailable: [], unreadable: undefined });
    expect(issues.map(({ row, dueDate }) => [row, dueDate]).sort()).toEqual([['Northwind', null], ['Shop', '2020-01-01'], ['Shop', '2020-01-01']]);
  });

  it('come from the pages before one that fails', async () => {
    await open();
    put(Array.from({ length: 180 }, (_, i) => issue(i + 1)));
    answers('linear', ({ body }) => body.includes('"after":"100"'), { status: 500 });
    const { shows, unavailable } = await page('linear');
    expect([shows.length, shows.at(-1), unavailable]).toEqual([100, 100, ['linear']]);
  });

  it('come without waiting for the names of each one after Linear stopped answering', async () => {
    await open();
    const more = { nodes: [{ id: 'l1', name: 'Design' }], pageInfo: { hasNextPage: true, endCursor: 'l1' } };
    put(Array.from({ length: 9 }, (_, i) => issue(i + 1, { labels: more })));
    bench.services.services.linear.instead = ({ body }) => {
      if (body.includes('query Related')) throw new TypeError('fetch failed');
      return undefined;
    };
    expect(await page('linear')).toMatchObject({ shows: [1, 2, 3, 4, 5, 6, 7, 8, 9], unavailable: [] });
    const { requests } = bench.services.services.linear;
    expect(requests.slice(requests.findLastIndex(({ body }) => body.includes('query TrackerIssues')) + 1)).toHaveLength(3);
  });

  it('come with the labels that could be read', async () => {
    await open();
    const more = { nodes: [{ id: 'l1', name: 'Design' }, null], pageInfo: { hasNextPage: true, endCursor: 'l1' } };
    put([issue(1, { labels: more }), issue(2)]);
    answers('linear', ({ body }) => body.includes('query Related'), { status: 500 });
    const { issues, ...rest } = await page('linear');
    expect(rest).toEqual({ shows: [1, 2], unavailable: [], unreadable: undefined });
    expect(issues.find(({ title }) => title.endsWith('1'))?.labels).toEqual(['Design']);
  });

  it('go to no other workspace when it cannot be said what their project is for, and stay with one that names the project', async () => {
    await open([workspace('launch', { linearInitiatives: ['Launch'] }), workspace('app', { linearProjects: ['App'] }), workspace('rest', { fallback: true })]);
    const initiatives = { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'more' } };
    put([issue(1), issue(2, { project: { ...shop, initiatives } }), issue(3, { project: { id: 'project-2', name: 'App', initiatives } })]);
    answers('linear', ({ body }) => body.includes('query Related'), { body: { data: { item: null } } });
    // Both are missing where a workspace may claim them by that, and asking again can help.
    expect(await page('linear')).toMatchObject({ shows: [1, 3], unavailable: ['linear'], unreadable: { linear: 2 } });
  });

  it('are not judged by the odd project of another one, nor asked for twice', async () => {
    await open([workspace('launch', { linearInitiatives: ['Launch'] }), workspace('rest', { fallback: true })]);
    const first = { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'more' } };
    const all = { nodes: [{ id: 'i1', name: 'Launch' }], pageInfo: { hasNextPage: false, endCursor: null } };
    put([issue(1, { project: { ...shop, initiatives: null } }), issue(2, { project: { ...shop, initiatives: all } })]);
    expect(await rowsOf('linear')).toEqual({ rows: { 2: 'Launch' }, unavailable: [], unreadable: { linear: 1 } });
    put([issue(3, { project: { ...shop, initiatives: first } }), issue(4, { project: { ...shop, initiatives: first } })]);
    answers('linear', ({ body }) => body.includes('query Related'), { body: { data: { item: { related: all } } } });
    expect(await rowsOf('linear')).toEqual({ rows: { 3: 'Launch', 4: 'Launch' }, unavailable: [], unreadable: undefined });
    expect(bench.services.services.linear.requests.filter(({ body }) => body.includes('query Related'))).toHaveLength(1);
  });

  it('go to no other workspace without the team that one may claim them by', async () => {
    await open([workspace('core', { linearTeams: ['NOR'] }), workspace('app', { linearProjects: ['App'] }), workspace('rest', { fallback: true })]);
    const noKey = { id: 'team-1', key: null, name: 'Northwind' };
    put([issue(1), issue(2, { team: null, project: shop }), issue(3, { team: null, project: { id: 'project-2', name: 'App' } }), issue(4, { team: noKey }), issue(5, { team: noKey, project: shop })]);
    couldNotSay([3, 'team', 'key'], [4, 'team', 'key']);
    expect(await rowsOf('linear')).toEqual({ rows: { 1: 'Northwind', 3: 'App' }, unavailable: [], unreadable: { linear: 4 } });
  });
});
