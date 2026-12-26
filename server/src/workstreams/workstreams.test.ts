import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { answerFor, SIGNED_OUT_UNSAVED } from '../access/asker.js';
import { ServiceError } from '../connectors/sign-in/index.js';
import type { LinkedGitHub } from '../linked-accounts/types.js';
import { createApp } from '../index.js';
import { describe, expect, it, vi } from 'vitest';
import { attachReviews, describePr, MERGE_STATE_MS, readGitHub, type GitHubPr, type OpenPulls } from './github.js';
import { registerTrackerWorkstreamsRoutes } from './routes.js';
import { CACHE_MS, COLD_RETRY_MS, createTrackerWorkstreamsService, MAX_COLD_RETRY_MS, MOMENT_MS } from './service.js';
import {
  LINEAR_RECENT_PAGES, PAGE_LIMIT, PLANE_MAX_WAIT_MS, PLANE_PACE_MS, PLANE_RATE_RETRIES, PLANE_WAIT_BUDGET_MS,
  readLinear as readLinearSource, readPlane as readPlaneSource,
  retryAfterMs, streamFor,
  type PlaneReadOptions, type TrackerConfig, type TrackerRead,
} from './sources.js';

// Tests read Plane without the pause between requests, unless they test that pause.
const quick: PlaneReadOptions = { paceMs: 0, warn: () => undefined };
// Of what a read brings, these tests look at the rows.
const readPlane = async (config: TrackerConfig, key: string, request: typeof fetch, options: PlaneReadOptions = {}) =>
  (await readPlaneSource(config, key, request, { ...quick, ...options })).rows;
const readLinear = async (config: TrackerConfig, key: string, request: typeof fetch) => (await readLinearSource(config, key, request)).rows;
/** What came of a read that is not whole, and why that is not all. */
const partOf = async (read: Promise<TrackerRead>) => {
  const { rows, partial, fault } = await read;
  return { rows: rows.map(row => [row.title, row.issues.length]), partial, why: (fault as Error).message };
};

const config: TrackerConfig = {
  planeBaseUrl: 'https://plane.example.test/', planeWorkspaceSlug: 'studio', planeEnvFile: '',
  linearEnvVar: 'CUSTOM_LINEAR', linearEnvFile: '',
  operatorNames: ['Casey', '@operator-login'],
  prReviewerRules: [{ repoPattern: '^studio/core$', label: 'Morgan reviewer' }],
  workspaces: [
    { id: 'a', label: 'Studio', trackerSources: ['plane'], githubRepos: ['studio/core'] },
    { id: 'b', label: 'Tools', trackerSources: ['linear'] },
  ],
};
const readKey = () => 'fixture';
const timestamp = '2026-08-01T12:00:00.000Z';
const project = { id: 'p', name: 'Studio Core', identifier: 'PAY' };
const state = { id: 'w', name: 'In Review', color: '#289abc', group: 'started' };
const planeIssue = {
  id: '1', sequence_id: 4, name: 'Tune alerts', updated_at: timestamp, state: 'w',
  priority: 'low', assignees: ['m'], labels: ['l'], modules: ['u'],
};
const planeFetch: typeof fetch = async (url, init) => {
  expect(init?.redirect).toBe('error');
  expect(new Headers(init?.headers).get('X-API-Key')).toBe(readKey());
  const { pathname, searchParams } = new URL(String(url));
  const page = (results: unknown[], more = false) => Response.json({
    results, next_page_results: more, next_cursor: more ? 'page:2' : null,
  });
  if (pathname.endsWith('/projects/')) return page([project]);
  if (pathname.endsWith('/labels/')) return page([{ id: 'l', name: 'Design' }]);
  if (pathname.endsWith('/members/')) return Response.json([{ id: 'a', member: { id: 'm', display_name: 'Morgan' } }]);
  if (pathname.endsWith('/states/')) return page([state, { ...state, id: 'd', name: 'Released', group: 'completed' }]);
  if (pathname.endsWith('/modules/')) return page([{ id: 'u', name: 'Alerts' }]);
  if (pathname.endsWith('/work-items/')) {
    return searchParams.get('cursor') === 'page:2'
      ? page([{ ...planeIssue, id: '2', sequence_id: 42, modules: [], state: 'd' }])
      : page([planeIssue], true);
  }
  throw new Error('Unexpected request');
};

const linearIssue = {
  id: 'i', identifier: 'APP-31', title: 'List invoices', url: 'https://linear.example.test/APP-31',
  updatedAt: timestamp, priority: 2, assignee: { name: 'Casey' },
  team: { id: 't', key: 'APP', name: 'Platform' },
  labels: { nodes: [{ id: 'l', name: 'UI' }], pageInfo: { hasNextPage: false, endCursor: null } },
  state: { name: 'Ready for QA', color: '#00ccbb', type: 'started' },
  project: {
    id: 'p', name: 'Invoices',
    initiatives: { nodes: [{ id: 'i1', name: 'Billing' }], pageInfo: { hasNextPage: false, endCursor: null } },
  },
};
const linearFetch: typeof fetch = async (url, init) => {
  expect(url).toBe('https://api.linear.app/graphql');
  expect(init?.redirect).toBe('error');
  expect(new Headers(init?.headers).get('Authorization')).toBe(readKey());
  const { query, variables: { after } } = JSON.parse(String(init?.body));
  expect(query).not.toMatch(/isMe|mutation|nin:/);
  const second = {
    ...linearIssue, id: 'i2', identifier: 'APP-32', project: null, assignee: null,
    state: { ...linearIssue.state, type: 'canceled', name: 'Won’t do' },
  };
  return Response.json({ data: { issues: {
    nodes: after ? [linearIssue, second] : [linearIssue],
    pageInfo: { hasNextPage: !after, endCursor: 'second' },
  } } });
};

const issueRow = (issueKey: string) => ({
  id: issueKey, issueKey, title: issueKey, url: '', stateName: 'Todo', stateGroup: 'unstarted' as const,
  stateColor: null, priority: 'none', assigneeName: null, labels: [], updatedAt: null, dueDate: null, pullRequests: [],
});

const pr: GitHubPr = {
  repository: 'studio/core', title: 'Pay-4 tune alerts', number: 1,
  url: 'https://github.com/studio/core/pull/1',
};

describe('tracker workstreams', () => {
  it('paginates Plane, resolves foreign keys and groups by module or project without dropping completed issues', async () => {
    const rows = await readPlane(config, readKey(), planeFetch);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ title: 'Alerts', parent: 'Studio Core', workspaceId: 'a' });
    expect(rows[0].issues[0]).toMatchObject({
      issueKey: 'PAY-4', title: 'Tune alerts', stateName: 'In Review', stateGroup: 'started', stateColor: state.color,
      assigneeName: 'Morgan', labels: ['Design'], priority: 'low', updatedAt: timestamp,
      url: 'https://plane.example.test/studio/projects/p/issues/1', dueDate: null,
    });
    expect(rows[1].issues[0]).toMatchObject({ stateName: 'Released', stateGroup: 'completed', issueKey: 'PAY-42' });
    const scoped = { ...config, workspaces: [{ ...config.workspaces[0], planeProjects: ['PAY'] }] };
    expect((await readPlane(scoped, readKey(), planeFetch))[0].issues).toHaveLength(2);
  });

  it('supports separate module membership, expanded fields and legacy Plane routes', async () => {
    const result = await readPlane(config, readKey(), async (url, init) => {
      if (String(url).includes('/work-items/')) return new Response(null, { status: 404 });
      if (String(url).includes('/issues/')) return Response.json({ results: [{
        ...planeIssue, modules: undefined, state, assignees: [{ display_name: 'Casey' }], labels: [{ name: 'QA' }],
      }] });
      if (String(url).includes('/module-issues/')) return Response.json({ results: [{ id: '1' }] });
      return planeFetch(url, init);
    });
    expect(result[0]).toMatchObject({ title: 'Alerts', issues: [{ assigneeName: 'Casey', labels: ['QA'] }] });
  });

  it('names the day an issue is due, whatever time stands behind it', async () => {
    const due = async (target_date: unknown) => (await readPlane(config, readKey(), async (url, init) => (
      String(url).includes('/work-items/') ? Response.json([{ ...planeIssue, target_date }]) : planeFetch(url, init)
    )))[0].issues[0].dueDate;
    expect([await due('2026-08-03'), await due('2026-08-03T00:00:00Z'), await due('soon'), await due(null)])
      .toEqual(['2026-08-03', '2026-08-03', null, null]);
    const linear = await readLinear(config, readKey(), async (url, init) => {
      const { data } = await (await linearFetch(url, init)).json();
      for (const node of data.issues.nodes) if (node.id === 'i') node.dueDate = '2026-08-04';
      return Response.json({ data });
    });
    expect(linear.flatMap(row => row.issues.map(issue => [issue.issueKey, issue.dueDate])))
      .toEqual([['APP-31', '2026-08-04'], ['APP-32', null]]);
  });

  it('resolves references when Plane rejects expansion and omits priority', async () => {
    const rows = await readPlane(config, readKey(), async (url, init) => {
      if (String(url).includes('expand=')) return new Response(null, { status: 400 });
      if (String(url).includes('/work-items/')) return Response.json([{ ...planeIssue, priority: null }]);
      return planeFetch(url, init);
    });
    expect(rows[0].issues[0]).toMatchObject({ stateName: 'In Review', priority: 'none' });
  });

  it('reads every Linear page and keeps exact states, labels, assignee and project or team', async () => {
    const rows = await readLinear(config, readKey(), linearFetch);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      title: 'Invoices', parent: 'Billing', workspaceId: 'b', issues: [{
        issueKey: 'APP-31', stateName: 'Ready for QA', stateColor: '#00ccbb', stateGroup: 'started',
        priority: 'High', assigneeName: 'Casey', labels: ['UI'], url: linearIssue.url, updatedAt: timestamp,
      }],
    });
    expect(rows[1]).toMatchObject({ title: 'Platform', issues: [{ stateGroup: 'cancelled', assigneeName: null }] });
  });

  it.each([
    ['linearInitiatives', 'i1', 'Billing', 1],
    ['linearTeams', 'APP', 'Platform', 2],
    ['linearProjects', 'Invoices', 'Invoices', 1],
  ] as const)('honours explicit %s scopes', async (scope, key, title, count) => {
    const ws = { ...config.workspaces[1], [scope]: [key] };
    const rows = await readLinear({ ...config, workspaces: [ws] }, readKey(), linearFetch);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe(title);
    expect(rows[0].issues).toHaveLength(count);
  });

  it('remembers the project of an issue whose row is a team, and tells no window', async () => {
    const teams = { ...config, workspaces: [{ ...config.workspaces[1], linearTeams: ['APP'] }] };
    const [row] = await readLinear(teams, readKey(), linearFetch);
    expect(row.issues.map(({ issueKey, within }) => [issueKey, within?.scope, within?.entity.name, within?.parent]))
      .toEqual([['APP-31', 'linearProjects', 'Invoices', 'Billing'], ['APP-32', undefined, undefined, undefined]]);
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config: teams, runGh: async () => noPrs(), request: linearFetch, readKey: (_file, names) => names.includes('CUSTOM_LINEAR') ? readKey() : null,
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: rows => rows.map(one => ({ ...one, contextId: 'b', contextLabel: 'Tools' })) },
    });
    const { body } = await app.inject({ url: '/api/workstreams/tracker' });
    expect(body).toContain('APP-31');
    expect(body).not.toMatch(/within|Invoices/);
    await app.close();
  });

  it('keeps an exact repository mapping isolated from a broader organization mapping', async () => {
    const rows = await readLinear(config, readKey(), linearFetch);
    const scoped = { ...config, workspaces: [
      { ...config.workspaces[0], githubRepos: [], githubOrgs: ['studio'] },
      { ...config.workspaces[1], githubRepos: ['STUDIO/core'] },
    ] };
    attachReviews(rows, [{ ...pr, title: 'app-31' }, { ...pr, title: 'Housekeeping', number: 2 }], scoped);
    expect(rows[0]).toMatchObject({
      workspaceId: 'b', issues: [{ pullRequests: [{ number: 1 }] }], unmatchedPrs: [{ number: 2 }],
    });
    expect(rows[1].unmatchedPrs).toEqual([]);
  });

  it('matches entire keys once across title, branch and body, isolates workspace collisions and keeps unmatched PRs', async () => {
    const rows = [...await readPlane(config, readKey(), planeFetch), ...await readLinear(config, readKey(), linearFetch)];
    rows[2].issues[0].issueKey = 'PAY-4';
    const prs = [
      pr, { ...pr, number: 2, title: 'fix', headRefName: 'feat/pay-42-test' },
      { ...pr, number: 3, title: 'fix', body: 'Closes [PAY-4], also pay-4. Private notes.' },
      { ...pr, number: 4, title: 'xPAY-4 PAY-42x PAY-421' },
    ];
    attachReviews(rows, prs, config);
    expect(rows[0].issues[0].pullRequests.map(p => p.number)).toEqual([1, 3]);
    expect(rows[1].issues[0].pullRequests.map(p => p.number)).toEqual([2]);
    expect(rows[2].issues[0].pullRequests).toEqual([]);
    expect(rows.at(-1)).toMatchObject({ workspaceId: 'a', unmatchedPrs: [{ number: 4 }] });
    expect(JSON.stringify(rows)).not.toMatch(/Private notes|feat\/pay|thread/i);
  });
});

describe('review summaries', () => {
  const pills = (extra: Partial<GitHubPr>) => describePr({ ...pr, ...extra }, config).pills;
  it('prefers real requests and includes each blocking reviewer alongside failures', () => {
    expect(pills({
      reviewRequests: [{ login: 'Operator-Login' }, { name: 'Chen', login: 'c' }, { slug: 'design' }],
      reviewDecision: 'REVIEW_REQUIRED', statusCheckRollup: [{ conclusion: 'FAILURE' }],
    })).toEqual([
      { kind: 'review_by_you', label: 'PR open · Review by you' },
      { kind: 'blocked_on_reviewer', label: 'PR open · Code review blocked on Chen, the design team' },
      { kind: 'checks_failing', label: 'PR open · Checks failing' },
    ]);
  });

  it('recognizes the authenticated GitHub user and names teams without treating a team as the operator', () => {
    expect(pills({
      viewerLogin: 'current', reviewRequests: [{ login: 'CURRENT' }, { teamName: 'Design', slug: 'casey' }],
    })).toEqual([
      { kind: 'review_by_you', label: 'PR open · Review by you' },
      { kind: 'blocked_on_reviewer', label: 'PR open · Code review blocked on the Design team' },
    ]);
  });

  it('uses runtime rules only while a review is still outstanding', () => {
    expect(pills({})[0].label).toBe('PR open · Code review blocked on Morgan');
    expect(describePr(pr, { ...config, operatorNames: ['morgan'] }).pills[0].kind).toBe('review_by_you');
    expect(pills({ reviews: [{ author: { login: 'morgan' }, state: 'APPROVED' }] })[0].kind).toBe('approved');
    expect(pills({ reviewRequests: [{ name: 'Casey' }], reviews: [{ author: { name: 'Casey' }, state: 'APPROVED' }] })[0].kind).toBe('review_by_you');
  });

  it.each([
    [{ isDraft: true }, 'PR draft'],
    [{ reviewDecision: 'CHANGES_REQUESTED' }, 'PR open · Changes requested'],
    [{ reviewDecision: 'APPROVED' }, 'PR open · Approved'],
    [{ reviewDecision: 'APPROVED', statusCheckRollup: [{ state: 'ERROR' }] }, 'PR open · Checks failing'],
    [{ reviewDecision: 'APPROVED', mergeStateStatus: 'DIRTY' }, 'PR open · Merge conflict'],
    [{ reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN' }, 'PR open · Ready to merge'],
    [{ reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN', statusCheckRollup: [{ state: 'PENDING' }] }, 'PR open · Approved'],
  ] as const)('describes %j', (extra, label) => {
    expect(pills(extra as Partial<GitHubPr>)[0].label).toBe(label);
  });
});

const lastPage = { hasNextPage: false, endCursor: null };
const githubPages = () => JSON.stringify([{ data: { viewer: { login: 'viewer' }, repository: { pullRequests: { nodes: [{
  number: pr.number, title: pr.title, url: pr.url, body: 'Private body',
  reviewRequests: { nodes: [{ requestedReviewer: { login: 'Operator-login' } }] },
  reviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
}], pageInfo: lastPage } } } }]);
/** GitHub's answer for a repository with no open PRs: one page, and it is the last. */
const noPrs = () => JSON.stringify([{ data: { viewer: { login: 'viewer' }, repository: { pullRequests: { nodes: [], pageInfo: lastPage } } } }]);

describe('source isolation and caching', () => {
  it('discovers configured organizations and rule matches, deduplicates and limits concurrency', async () => {
    let active = 0;
    let peak = 0;
    const gh = vi.fn(async (args: string[]) => {
      if (args[1].startsWith('user/')) return 'more/tools\nunknown/unrelated';
      if (args[1].startsWith('orgs/')) return 'studio/core\nstudio/a\nstudio/b\nstudio/c\nstudio/d';
      expect(args).toContain('--paginate');
      peak = Math.max(++active, peak);
      await Promise.resolve();
      active--;
      return githubPages();
    });
    const { prs, partial } = await readGitHub({
      ...config, workspaces: [{ ...config.workspaces[0], githubOrgs: ['studio'] }],
      prReviewerRules: [{ repoPattern: 'core|tools', label: 'Casey' }],
    }, gh);
    expect(partial).toBe(false);
    expect(prs.map(p => p.repository)).toEqual(['more/tools', 'studio/a', 'studio/b', 'studio/c', 'studio/core', 'studio/d']);
    expect(peak).toBe(4);
    expect(prs.every(p => p.viewerLogin === 'viewer')).toBe(true);
  });

  it('never reads unconfigured services or reports missing configuration as a fault', async () => {
    const runGh = vi.fn();
    const request = vi.fn();
    const { get } = createTrackerWorkstreamsService({ config, request, runGh });
    expect(await get()).toEqual({ workstreams: [], configured: [], unavailable: [], syncedAt: null });
    const { get: unset } = createTrackerWorkstreamsService({
      config: { ...config, workspaces: [{ id: 'empty', label: 'Empty' }] }, request, readKey, runGh,
    });
    expect(await unset()).toEqual({ workstreams: [], configured: [], unavailable: [], syncedAt: null });
    expect(request).not.toHaveBeenCalled();
    expect(runGh).not.toHaveBeenCalled();
  });

  it('applies the app auth and origin guards before any tracker or GitHub read', async () => {
    const readKey = vi.fn(() => null);
    const token = randomUUID();
    const { app } = await createApp({
      disableTimer: true, dbPath: ':memory:', configOverride: { apiToken: token },
      trackerDeps: { readKey },
    });
    try {
      const url = '/api/workstreams/tracker';
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: url + '/refresh' })).statusCode).toBe(401);
      const headers = { authorization: 'Bearer ' + token };
      expect((await app.inject({ url, headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(403);
      expect(readKey).not.toHaveBeenCalled();
      const allowed = await app.inject({ url, headers });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json()).toMatchObject({ workstreams: [], configured: [], unavailable: [] });
      expect(allowed.body).not.toContain(token);
    } finally {
      await app.close();
    }
  });

  it('serves private, independent snapshots, coalesces refreshes and expires the cache', async () => {
    let now = Date.parse(timestamp);
    const runGh = vi.fn(async () => githubPages());
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config, runGh, request: planeFetch, now: () => now, plane: quick,
      readKey: (_file, names) => names.includes('PLANE_API_KEY') ? readKey() : null,
      contexts: {
        assignWorkstream: vi.fn(),
        placeWorkstreams: rows => rows.map(row => ({ ...row, contextId: row.workspaceId, contextLabel: row.workspaceLabel })),
      },
    });
    try {
      const url = '/api/workstreams/tracker';
      const first = await app.inject({ url });
      expect(first.statusCode).toBe(200);
      expect(first.headers['cache-control']).toContain('no-store');
      expect(first.json()).toMatchObject({ configured: ['plane'], unavailable: [], syncedAt: timestamp });
      expect(first.body).toContain('PR open · Review by you');
      expect(first.body).not.toMatch(/thread|Private body|fixture|envFile|t3-/i);
      expect((await app.inject({ url })).body).toBe(first.body);
      expect(runGh).toHaveBeenCalledTimes(1);
      now += 10;
      const refreshed = await app.inject({ method: 'POST', url: url + '/refresh' });
      expect(refreshed.json().syncedAt).not.toBe(timestamp);
      expect(runGh).toHaveBeenCalledTimes(2);
      now += CACHE_MS;
      await app.inject({ url });
      expect(runGh).toHaveBeenCalledTimes(3);
    } finally {
      await app.close();
    }
  });

  it('shares pending reads and keeps the last good source after a repeated cursor or request failure', async () => {
    let failed = false;
    const runGh = vi.fn(async () => {
      if (failed) throw new Error('Private command detail');
      return githubPages();
    });
    const request: typeof fetch = (url, init) => {
      if (String(url).includes('linear')) return linearFetch(url, init);
      if (failed) return Promise.resolve(Response.json({ results: [], next_cursor: 'same', next_page_results: true }));
      return planeFetch(url, init);
    };
    const { get } = createTrackerWorkstreamsService({ config, readKey, request, runGh, plane: quick, warn: () => undefined });
    const [a, b] = await Promise.all([get(), get(true)]);
    expect(a).toBe(b);
    expect(runGh).toHaveBeenCalledTimes(1);
    failed = true;
    const stale = await get(true);
    expect(stale.unavailable).toEqual(['plane', 'github']);
    expect(stale.workstreams).toEqual(a.workstreams);
    expect(JSON.stringify(stale)).not.toMatch(/Private/);
  });

  it('retains an unmatched PR under its only workspace stream and removes it when closed', async () => {
    const runGh = vi.fn().mockResolvedValueOnce(githubPages()).mockResolvedValueOnce(noPrs());
    const { get } = createTrackerWorkstreamsService({
      config: { ...config, workspaces: [{ ...config.workspaces[0], planeModules: ['Alerts'] }] },
      readKey, runGh, request: planeFetch, plane: quick,
    });
    const rows = (await get()).workstreams;
    attachReviews(rows, [{ ...pr, title: 'Maintenance', number: 10 }], config);
    expect(rows[0].unmatchedPrs).toMatchObject([{ number: 10 }]);
    expect((await get(true)).workstreams[0].issues[0].pullRequests).toEqual([]);
  });
});

describe('a connected GitHub account', () => {
  /** One pull request as GitHub's search answers it. Without more, it waits for nobody. */
  const found = (number: number, over: Record<string, unknown> = {}, repository = 'northwind/shop') => ({
    repository: { nameWithOwner: repository }, number, title: 'Change ' + number, url: `https://github.com/${repository}/pull/${number}`,
    headRefName: 'private/branch', body: 'Private body', isDraft: false, reviewDecision: null, mergeStateStatus: 'BLOCKED',
    reviewRequests: { nodes: [] }, reviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    ...over,
  });
  const answers = (asked: unknown[], own: unknown[] = []) => async () => ({
    status: 200, body: { data: { viewer: { login: 'dana-reyes' }, asked: { nodes: asked }, own: { nodes: own } } },
  });
  const askedOf = (...reviewers: object[]) => ({ reviewRequests: { nodes: reviewers.map(requestedReviewer => ({ requestedReviewer })) } });
  const starting: TrackerConfig = {
    ...config, prReviewerRules: [],
    workspaces: [{ id: 'work', label: 'Work', trackerSources: ['plane', 'linear'] }, { id: 'home', label: 'Home' }],
  };
  /** Workstreams as a person has it who connected this account in Connectors. */
  function connected(ask: LinkedGitHub['ask'], more: Partial<Parameters<typeof createTrackerWorkstreamsService>[0]> = {}) {
    const account = { ask, generation: 1, route: { mode: 'all', workspaceIds: [], updatedAt: null } } as LinkedGitHub;
    const access: { linear: null; plane: null; github: LinkedGitHub | null } = { linear: null, plane: null, github: account };
    const runGh = vi.fn(async () => noPrs());
    const service = createTrackerWorkstreamsService({
      config: starting, readKey: () => null, request: vi.fn(), runGh, linkedAccess: () => access, now: () => Date.parse(timestamp),
      workspaceForAccount: (_repository, { workspaceIds }) => workspaceIds[0] ?? 'work', warn: () => undefined, ...more,
    });
    return { ...service, access, account, runGh };
  }
  const listed = (rows: { title: string; unmatchedPrs: { number: number }[] }[]) =>
    rows.map(row => [row.title, row.unmatchedPrs.map(({ number }) => number)]);
  const pillsOf = (row: { unmatchedPrs: { number: number; pills: { kind: string }[] }[] }) =>
    row.unmatchedPrs.map(({ number, pills }) => [number, ...pills.map(({ kind }) => kind)]);
  /** With issues of the other tools beside it. */
  const besideTrackers = {
    config, readKey, plane: quick, workspaceForAccount: () => 'b',
    request: (url: string | URL | Request, init?: RequestInit) => (String(url).includes('linear') ? linearFetch : planeFetch)(url, init),
  };

  it('fills the tab by itself with what waits on the person, one row for each repository', async () => {
    const { get, runGh } = connected(answers([
      found(1, askedOf({ login: 'dana-reyes' })), null,
      found(2, askedOf({ __typename: 'Team' }, { login: 'lee-park' })),
      found(3, askedOf({ login: 'dana-reyes' }), 'northwind/Api'),
      found(12, { ...askedOf({ login: 'dana-reyes' }), isDraft: true }),
    ], [
      found(4, { reviewDecision: 'CHANGES_REQUESTED' }), found(5, { mergeStateStatus: 'DIRTY' }),
      found(6, { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } }),
      found(7, { reviewDecision: 'APPROVED' }), found(8, { mergeStateStatus: 'CLEAN' }),
      // It may be merged already, although one more was asked.
      found(13, { reviewDecision: 'APPROVED', ...askedOf({ __typename: 'Team' }) }),
      // Someone else's turn, not finished, and nothing to do.
      found(9, askedOf({ login: 'lee-park' })), found(10, { isDraft: true, mergeStateStatus: 'DIRTY' }), found(11),
      found(14, { mergeStateStatus: 'CLEAN', ...askedOf({ __typename: 'Team' }) }),
    ]));
    const snapshot = await get();
    expect(snapshot).toMatchObject({ configured: ['github'], unavailable: [], syncedAt: timestamp });
    expect(snapshot.workstreams).toMatchObject([
      { id: 'work:github:repository:northwind/api', title: 'northwind/Api', tracker: 'github', workspaceId: 'work', issues: [] },
      { id: 'work:github:repository:northwind/shop', title: 'northwind/shop', tracker: 'github', workspaceId: 'work', issues: [] },
    ]);
    expect(snapshot.workstreams[1].unmatchedPrs.map(({ number, pills }) => [number, ...pills.map(({ label }) => label.replace('PR open · ', ''))])).toEqual([
      [1, 'Review by you'], [2, 'Review by you', 'Code review blocked on lee-park'], [12, 'Review by you', 'PR draft'],
      [4, 'Changes requested'], [5, 'Merge conflict'], [6, 'Checks failing'], [7, 'Approved'], [8, 'Ready to merge'],
      [13, 'Code review blocked on a team', 'Approved'],
    ]);
    expect(JSON.stringify(snapshot)).not.toMatch(/private/i);
    expect(runGh).not.toHaveBeenCalled();
  });

  it('waits for a reviewer of the person’s own again once that one is asked again', async () => {
    const said = (login: string, state: string) => ({ author: { login }, state });
    const own = (number: number, reviewDecision: string | null, asked: string, ...reviews: object[]) =>
      found(number, { reviewDecision, reviews: { nodes: reviews }, ...askedOf({ login: asked }) });
    const { get } = connected(answers([], [
      own(1, 'CHANGES_REQUESTED', 'lee-park', said('lee-park', 'CHANGES_REQUESTED')),
      own(2, null, 'lee-park', said('lee-park', 'CHANGES_REQUESTED')),
      own(3, null, 'lee-park', said('lee-park', 'CHANGES_REQUESTED'), said('mika-sol', 'APPROVED')),
      // Somebody else's changes are still to make.
      own(4, 'CHANGES_REQUESTED', 'lee-park', said('lee-park', 'CHANGES_REQUESTED'), said('mika-sol', 'CHANGES_REQUESTED')),
      // An approval holds until GitHub takes it back, so these may be merged.
      own(5, null, 'lee-park', said('mika-sol', 'APPROVED')), own(6, 'APPROVED', 'lee-park', said('lee-park', 'APPROVED')),
    ]));
    expect(pillsOf((await get()).workstreams[0])).toEqual([
      [4, 'blocked_on_reviewer', 'changes_requested'], [5, 'blocked_on_reviewer', 'approved'], [6, 'blocked_on_reviewer', 'approved'],
    ]);
  });

  it('never makes the person a reviewer of their own, also where a rule of the settings files names them', async () => {
    const rules = { ...starting, operatorNames: ['Dana'], prReviewerRules: [{ repoPattern: '^northwind/shop$', label: 'Dana reviewer' }] };
    const { get } = connected(answers([], [found(1, { mergeStateStatus: 'CLEAN' }), found(2, { mergeStateStatus: 'DIRTY' })]), { config: rules });
    expect(pillsOf((await get()).workstreams[0])).toEqual([[1, 'ready_to_merge'], [2, 'conflicts']]);
  });

  it('works without the GitHub CLI, and never names a tool that is not connected', async () => {
    const withoutKeys = { ...besideTrackers, readKey: () => null };
    const gone = connected(answers([found(1)]), { ...withoutKeys, runGh: async () => { throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }); } });
    expect(await gone.get()).toMatchObject({ unavailable: [], workstreams: [{ title: 'northwind/shop' }] });
    // The workspace of this repository is one for Plane, which nobody connected here.
    const { get } = connected(answers([]), { ...withoutKeys, runGh: async () => githubPages() });
    expect((await get()).workstreams).toMatchObject([{ title: 'Repository reviews', tracker: 'github' }]);
  });

  it('asks only for what every account may read, and not for its own to review', async () => {
    const ask = vi.fn(answers([]));
    await connected(ask as LinkedGitHub['ask']).get();
    const [[query]] = ask.mock.calls as unknown as [string][];
    expect(query).toContain('-author:@me review-requested:@me');
    // The name of a team needs another right, and without it GitHub answers nothing at all.
    expect(query).not.toMatch(/on \w*Team|slug/);
  });

  it('reads on where GitHub leaves gaps for what the account may not see', async () => {
    const gaps = { reviewRequests: { nodes: [null, { requestedReviewer: null }] }, reviews: { nodes: [null] }, commits: { nodes: [null] } };
    const { get } = connected(answers([found(1, gaps)], [found(2, { ...gaps, mergeStateStatus: 'DIRTY' })]));
    expect(listed((await get()).workstreams)).toEqual([['northwind/shop', [1, 2]]]);
  });

  it('hands on every open one that it read, also those that wait for nobody', async () => {
    const logins: string[][] = [];
    const onPulls = vi.fn<(open: OpenPulls[]) => void>(() => void logins.push(service.logins()));
    const own = found(2, { updatedAt: timestamp, author: { __typename: 'User', login: 'dana-reyes', name: 'Dana Reyes' } });
    const service = connected(answers([found(1)], [own, found(3, { isDraft: true })]), { onPulls });
    await service.get();
    const [[[account, cli]]] = onPulls.mock.calls;
    // Whose they are is known by then, also after the first read.
    expect([account.viewer, logins]).toEqual(['dana-reyes', [['dana-reyes']]]);
    expect([account.by, account.prs.map(({ number }) => number), cli.by, cli.prs]).toEqual(['account', [1, 2, 3], 'cli', []]);
    expect(account.prs[1]).toMatchObject({ updatedAt: timestamp, author: { login: 'dana-reyes', name: 'Dana Reyes' } });
    // Of somebody else's it names only those that wait for the person.
    const has = (author: string | null) => account.wouldHave({ repository: 'northwind/shop', author, movedAt: timestamp });
    expect([has('Dana-Reyes'), has('lee-park'), has(null)]).toEqual([true, false, false]);
  });

  it('says of each when GitHub was asked about it, and not when all was read', async () => {
    vi.useFakeTimers({ now: Date.parse(timestamp), toFake: ['Date'] });
    try {
      const slow = <T>(answer: () => Promise<T>) => async () => {
        vi.setSystemTime(Date.now() + 5_000);
        return answer();
      };
      const onPulls = vi.fn<(open: OpenPulls[]) => void>();
      await connected(slow(answers([found(1)])), { onPulls }).get();
      expect(onPulls.mock.calls[0][0][0].prs[0].readAt).toBe(timestamp);
      vi.setSystemTime(Date.parse(timestamp));
      expect((await readGitHub(config, slow(async () => githubPages()))).open.prs[0].readAt).toBe(timestamp);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not take tests that the account may not see for none', async () => {
    const onPulls = vi.fn<(open: OpenPulls[]) => void>();
    const none = { commits: { nodes: [{ commit: { statusCheckRollup: null } }] } };
    const answer = answers([found(1, none), found(2)]);
    const forbidden = async () => {
      const { status, body } = await answer();
      return { status, body: { ...body, errors: [{ type: 'FORBIDDEN', path: ['asked', 'nodes', 0, 'commits', 'nodes', 0, 'commit', 'statusCheckRollup'] }] } };
    };
    for (const ask of [answer, forbidden]) await connected(ask, { onPulls }).get();
    expect(onPulls.mock.calls.map(([[account]]) => account.prs.map(({ statusCheckRollup }) => statusCheckRollup))).toEqual([[[], [{ state: 'SUCCESS' }]], [undefined, [{ state: 'SUCCESS' }]]]);
  });

  it('does not know what comes after a list that is full', async () => {
    const onPulls = vi.fn<(open: OpenPulls[]) => void>();
    const fifty = Array.from({ length: 50 }, (_, i) => found(i + 1, { updatedAt: new Date(Date.parse(timestamp) - i * 60_000).toISOString() }));
    const { get } = connected(answers([], fifty), { onPulls });
    await get();
    const has = (minutes: number) => onPulls.mock.calls[0][0][0].wouldHave({ repository: 'northwind/shop', author: 'dana-reyes', movedAt: new Date(Date.parse(timestamp) - minutes * 60_000).toISOString() });
    expect([has(10), has(49), has(50)]).toEqual([true, true, false]);
  });

  it('hands on nothing of an account or a repository that did not answer', async () => {
    const onPulls = vi.fn<(open: OpenPulls[]) => void>();
    const nothing = async () => { throw new Error('no network'); };
    const { get, access } = connected(nothing, { ...besideTrackers, readKey: () => null, onPulls, runGh: async () => githubPages() });
    await get();
    const [[cli]] = onPulls.mock.calls[0];
    expect([onPulls.mock.calls[0][0].length, cli.by, cli.prs.map(({ number }) => number)]).toEqual([1, 'cli', [1]]);
    const has = (repository: string) => cli.wouldHave({ repository, author: null, movedAt: null });
    expect([has('Studio/Core'), has('studio/other')]).toEqual([true, false]);
    // A Disconnect is a read as well.
    access.github = null;
    await get(true);
    expect(onPulls.mock.calls.at(-1)).toEqual([[]]);
  });

  it('hands on a slow GitHub account once it answers, and tells on Disconnect while another tool stays', async () => {
    vi.useFakeTimers({ now: Date.parse(timestamp) });
    try {
      const gate = Promise.withResolvers<Awaited<ReturnType<typeof answers>>>();
      const onPulls = vi.fn<(open: OpenPulls[]) => void>();
      const linearFetch: typeof fetch = async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
      const { get, reload, asked, access } = connected(() => gate.promise as never, {
        ...besideTrackers, readKey: () => null, request: linearFetch, onPulls, runGh: async () => githubPages(),
      });
      access.linear = { authorization: 'made-up', generation: 1 } as never;
      const first = get();
      await vi.advanceTimersByTimeAsync(MOMENT_MS);
      await first;
      // Only the CLI answered before the wait ended; it must not mask the unread linked GitHub account in asked().
      expect(onPulls.mock.calls.map(([batch]) => batch.map(({ by }) => by))).toEqual([['cli']]);
      expect(asked().has('github')).toBe(false);
      gate.resolve(await answers([found(1)])() as never);
      await vi.advanceTimersByTimeAsync(0);
      expect(onPulls.mock.calls.map(([batch]) => batch.map(({ by }) => by))).toEqual([['cli'], ['account']]);
      expect(asked().get('github')).toEqual({ account: 'linked:1', hasAnswered: true });
      // Disconnecting GitHub while Linear stays fresh still tells whoever tracks open pull requests.
      access.github = null;
      await reload();
      expect(onPulls.mock.calls.at(-1)).toEqual([[]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives GitHub time to work out what can be merged, and keeps what it said last', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let states: (string | null)[] = [];
      const ask = vi.fn(async () => {
        const mergeStateStatus = states.shift();
        if (mergeStateStatus === null) throw new Error('Private detail');
        return answers([found(1)], [found(2, { mergeStateStatus }), found(3, { mergeStateStatus: 'UNKNOWN', isDraft: true })])();
      });
      const { get } = connected(ask);
      const read = async (...answered: (string | null)[]) => {
        states = answered;
        const reading = get(true);
        await vi.advanceTimersByTimeAsync(MERGE_STATE_MS);
        const { workstreams, unavailable } = await reading;
        expect([states, unavailable]).toEqual([[], []]);
        return workstreams[0].unmatchedPrs.map(({ number, pills }) => [number, pills[0].kind]);
      };
      expect(await read('UNKNOWN', 'UNKNOWN')).toEqual([[1, 'review_by_you']]);
      expect(await read('UNKNOWN', 'DIRTY')).toEqual([[1, 'review_by_you'], [2, 'conflicts']]);
      // Another change on the main branch makes GitHub think again.
      expect(await read('UNKNOWN', 'UNKNOWN')).toEqual([[1, 'review_by_you'], [2, 'conflicts']]);
      expect(await read('UNKNOWN', null)).toEqual([[1, 'review_by_you'], [2, 'conflicts']]);
      // One answer is enough when it says it all.
      expect(await read('BLOCKED')).toEqual([[1, 'review_by_you']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts one that names an issue under the issue, and lists each only once', async () => {
    const { get } = connected(answers([
      found(1, { ...askedOf({ login: 'dana-reyes' }), title: pr.title }, 'studio/core'), found(2, { title: 'List invoices (APP-31)' }), found(3), found(4, {}, 'northwind/site'),
    ]), { ...besideTrackers, runGh: async () => githubPages() });
    const { workstreams, configured } = await get();
    expect(configured).toEqual(['plane', 'linear', 'github']);
    const issues = workstreams.flatMap(row => row.issues.filter(issue => issue.pullRequests.length));
    expect(issues.map(issue => [issue.issueKey, issue.pullRequests.map(({ number }) => number)])).toEqual([['PAY-4', [1]], ['APP-31', [2]]]);
    // The repository of the one under the issue belongs to that issue's workstream. The other has none.
    expect(listed(workstreams.filter(row => row.unmatchedPrs.length)).sort()).toEqual([['Invoices', [3]], ['northwind/site', [4]]]);
  });

  it('joins what the GitHub CLI read of a repository, which the settings files may write differently', async () => {
    const [page] = JSON.parse(githubPages());
    const { nodes } = page.data.repository.pullRequests;
    const second = { number: 2, title: 'Mute at night', url: 'https://github.com/studio/core/pull/2' };
    const third = { number: 3, title: 'Mute at lunch', url: 'https://github.com/studio/core/pull/3' };
    nodes.push({ ...nodes[0], ...second, ...askedOf({ teamName: 'Design', slug: 'design' }) }, { ...nodes[0], ...third, ...askedOf({ login: 'lee-park' }) });
    const { get } = connected(answers(
      [found(2, { ...second, ...askedOf({ login: 'dana-reyes' }, { __typename: 'Team' }) }, 'Studio/Core')],
      // Lee has answered since the GitHub CLI read it.
      [found(3, { ...third, reviewDecision: 'CHANGES_REQUESTED', reviews: { nodes: [{ author: { login: 'lee-park' }, state: 'CHANGES_REQUESTED' }] } }, 'Studio/Core')],
    ), { ...besideTrackers, runGh: async () => JSON.stringify([page]) });
    const rows = (await get()).workstreams.filter(row => row.unmatchedPrs.length);
    // Their row is the one whose issue the first pull request names.
    expect(listed(rows)).toEqual([['Alerts', [2, 3]]]);
    expect(rows[0].unmatchedPrs.map(({ pills }) => pills.map(({ label }) => label))).toEqual([
      ['PR open · Review by you', 'PR open · Code review blocked on the Design team'], ['PR open · Changes requested'],
    ]);
  });

  it('keeps its rows when GitHub cannot be read, and says so', async () => {
    const retrySoon = vi.fn();
    const ask = vi.fn(answers([found(1)]));
    ask.mockResolvedValueOnce({ status: 502, body: null } as never);
    const { get } = connected(ask, { retrySoon });
    expect(await get(true)).toMatchObject({ configured: ['github'], unavailable: ['github'], workstreams: [], syncedAt: null });
    ask.mockResolvedValueOnce({ status: 403, body: null, retryAfterMs: 40_000 } as never);
    await get(true);
    // GitHub says how long it wants to be left alone when it was asked too often.
    expect(retrySoon.mock.calls).toEqual([[COLD_RETRY_MS], [40_000]]);
    expect(listed((await get(true)).workstreams)).toEqual([['northwind/shop', [1]]]);
    ask.mockRejectedValueOnce(new Error('Private detail'));
    const stale = await get(true);
    expect(stale.unavailable).toEqual(['github']);
    expect(listed(stale.workstreams)).toEqual([['northwind/shop', [1]]]);
  });

  it('says whom the held rows are from, and who has not answered', async () => {
    const missing = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
    const two = { ...config, workspaces: config.workspaces.map((one) => ({ ...one, githubRepos: ['studio/core', 'studio/old'] })) };
    const ask = async (runGh: (args: string[]) => Promise<string>, linear: object, more = {}) => {
      const service = createTrackerWorkstreamsService({ config: two, readKey: () => null, request: linearFetch, runGh, linkedAccess: () => ({ linear, plane: null }), warn: () => undefined, ...more });
      expect(service.asked().size).toBe(0);
      await service.get();
      return Object.fromEntries([...service.asked()].map(([tool, { account, hasAnswered }]) => [tool, [account, hasAnswered]]));
    };
    const fails = async () => { throw new Error('Private detail'); };
    const [key, waiting] = [{ authorization: 'fixture', generation: 3 }, { waiting: true, generation: 3 }];
    expect(await ask(async () => noPrs(), key)).toEqual({ github: ['cli', true], linear: ['linked:3', true] });
    // Nothing is open, which the GitHub CLI says also while Linear waits for the person.
    expect(await ask(async () => noPrs(), waiting)).toEqual({ github: ['cli', true], linear: ['linked:3', false] });
    expect(await ask(async () => { throw missing; }, waiting)).toMatchObject({ github: ['cli', true] });
    expect(await ask(async (args) => (args.some((one) => one.includes('old')) ? fails() : noPrs()), key)).toMatchObject({ github: ['cli', true] });
    expect(await ask(fails, key)).toEqual({ github: ['cli', false], linear: ['linked:3', true] });
    // The account of one that waits for a new key has the name it had, and so has GitHub's with the CLI beside it.
    const plane = (access: object) => ask(fails, {}, {
      config: { ...config, workspaces: [config.workspaces[0]] }, request: planeFetch, plane: quick,
      linkedAccess: () => ({ linear: null, plane: { generation: 7, ...access }, github: { generation: 2, route: 'auto' } }),
    });
    expect(await plane({ headers: { 'X-API-Key': 'fixture' } })).toEqual({ github: ['linked:2', false], plane: ['linked:7', true] });
    expect(await plane({ waiting: true })).toEqual({ github: ['linked:2', false], plane: ['linked:7', false] });
  });

  it('takes a part of a list for no answer until a whole one from before would be too old', async () => {
    let time = Date.parse(timestamp);
    let isDown = true;
    const service = createTrackerWorkstreamsService({
      config, readKey: () => null, now: () => time, runGh: async () => noPrs(), warn: () => undefined,
      linkedAccess: () => ({ linear: { authorization: 'fixture', generation: 3 }, plane: null }),
      request: async (url, init) => (isDown && String(init?.body).includes('"second"') ? new Response(null, { status: 500 }) : linearFetch(url, init)),
    });
    const after = async (minutes: number) => {
      time += minutes * 60_000;
      const { unavailable } = await service.get(true);
      return [unavailable, service.asked().get('linear')?.hasAnswered];
    };
    expect(await after(0)).toEqual([['linear'], false]);
    expect(await after(14)).toEqual([['linear'], false]);
    expect(await after(2)).toEqual([['linear'], true]);
    isDown = false;
    expect(await after(2)).toEqual([[], true]);
    // From here on the service has a whole list of its own to stand in.
    isDown = true;
    expect(await after(2)).toEqual([['linear'], true]);
    expect(await after(20)).toEqual([['linear'], true]);
  });

  it('lets the other tools and the GitHub CLI go on while the account waits for a new sign-in', async () => {
    let now = Date.parse(timestamp);
    const [page] = JSON.parse(githubPages());
    const { nodes } = page.data.repository.pullRequests;
    const merged = found(2, askedOf({ login: 'dana-reyes' }), 'studio/core');
    nodes.push({ ...nodes[0], ...merged });
    let down = false;
    const runGh = async () => {
      if (down) throw new Error('Private detail');
      return JSON.stringify([page]);
    };
    const { get, held, access, account } = connected(
      answers([found(1, { ...askedOf({ login: 'dana-reyes' }), title: pr.title }, 'studio/core'), merged, found(3)]),
      { ...besideTrackers, runGh, now: () => now },
    );
    const pills = async (force = true) => (await get(force)).workstreams
      .flatMap(row => [...row.unmatchedPrs, ...row.issues.flatMap(issue => issue.pullRequests)])
      .map(({ number, pills: said }) => [number, said[0].kind]).sort();
    expect(await pills()).toEqual([[1, 'review_by_you'], [2, 'review_by_you'], [3, 'review_by_you']]);

    // Said at once, although the last read still counts.
    access.github = { generation: account.generation, route: account.route };
    for (const read of [held(), await get()]) {
      expect(read).toMatchObject({ signedOut: ['github'], unavailable: ['github'], syncedAt: timestamp });
      expect(read.workstreams.length).toBeGreaterThan(0);
    }
    // The person reviewed the first and merged the second, which the GitHub CLI sees.
    nodes.splice(0, 2, { ...nodes[0], reviewDecision: 'APPROVED', reviewRequests: { nodes: [] } });
    now += CACHE_MS;
    expect(await pills()).toEqual([[1, 'approved'], [3, 'review_by_you']]);
    expect(held().syncedAt).toBe(new Date(now).toISOString());
    down = true;
    expect(await pills()).toEqual([[1, 'review_by_you'], [2, 'review_by_you'], [3, 'review_by_you']]);
  });

  it('shows nothing, and no fault, when the account is the GitHub CLI’s and that is gone', async () => {
    const { get } = connected(async () => null);
    expect(await get()).toMatchObject({ configured: ['github'], unavailable: [], workstreams: [] });
  });

  it('drops what it read when the account goes during the read', async () => {
    const { get, access } = connected(async () => {
      access.github = null;
      return answers([found(1)])();
    });
    expect(await get()).toEqual({ configured: [], unavailable: [], workstreams: [], syncedAt: null });
  });

  it('moves its rows when the person sends the account’s items to another workspace', async () => {
    const { get, access, account } = connected(answers([found(1)]));
    expect((await get()).workstreams[0].workspaceId).toBe('work');
    access.github = { ...account, route: { mode: 'selected', workspaceIds: ['home'], updatedAt: timestamp } };
    expect((await get()).workstreams[0]).toMatchObject({ id: 'home:github:repository:northwind/shop', workspaceLabel: 'Home' });
  });
});

describe('Plane reads that used to drop or stop', () => {
  const only = (route: string, answer: (url: URL) => Response | Promise<Response>): typeof fetch =>
    async (url, init) => {
      const parsed = new URL(String(url));
      return parsed.pathname.endsWith(route) ? answer(parsed) : planeFetch(url, init);
    };

  it('keeps every member when membership rows share an id of their own', async () => {
    const request: typeof fetch = async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname.endsWith('/members/')) {
        return Response.json([
          { id: 'row', member: { id: 'm', display_name: 'Morgan' } },
          { id: 'row', member: { id: 'n', display_name: 'Nadia' } },
        ]);
      }
      if (pathname.endsWith('/work-items/') && !searchParams.get('cursor')) {
        return Response.json({ results: [{ ...planeIssue, assignees: ['m', 'n'] }], next_page_results: false });
      }
      return planeFetch(url, init);
    };
    const [stream] = await readPlane(config, readKey(), request);
    expect(stream.issues[0].assigneeName).toBe('Morgan, Nadia');
  });

  it('shows a work item whose state is missing or unknown as open work', async () => {
    const rows = await readPlane(config, readKey(), only('/work-items/', () => Response.json({ results: [
      { ...planeIssue, state: null },
      { ...planeIssue, id: '3', sequence_id: 43, state: 'deleted-state' },
    ] })));
    const issues = rows.flatMap(r => r.issues);
    expect(issues.map(i => [i.issueKey, i.stateName, i.stateGroup, i.stateColor])).toEqual([
      ['PAY-4', 'Open', 'started', null], ['PAY-43', 'Open', 'started', null],
    ]);
  });

  it('follows page numbers as well as cursors, without sending the key to the URL the tracker supplied', async () => {
    const seen: string[] = [];
    const rows = await readPlane(config, readKey(), async (url, init) => {
      seen.push(String(url));
      const parsed = new URL(String(url));
      if (parsed.pathname.endsWith('/work-items/')) {
        return parsed.searchParams.get('page') === '2'
          ? Response.json({ results: [{ ...planeIssue, id: '2', sequence_id: 42, modules: [] }], next: null })
          : Response.json({ results: [planeIssue], next: 'https://elsewhere.example.test/steal?page=2' });
      }
      return planeFetch(url, init);
    });
    expect(rows.flatMap(r => r.issues.map(i => i.issueKey)).sort()).toEqual(['PAY-4', 'PAY-42']);
    expect(seen.some(url => url.includes('elsewhere'))).toBe(false);
    expect(seen.some(url => url.startsWith('https://plane.example.test/') && url.includes('page=2'))).toBe(true);
  });

  it('reads module membership by work item and skips a module removed since the list was read', async () => {
    const request: typeof fetch = async (url, init) => {
      const { pathname } = new URL(String(url));
      if (pathname.endsWith('/work-items/')) return Response.json({ results: [{ ...planeIssue, modules: undefined }] });
      if (pathname.endsWith('/modules/')) return Response.json({ results: [{ id: 'u', name: 'Alerts' }, { id: 'g', name: 'Gone' }] });
      if (pathname.includes('/modules/u/module-issues/')) return Response.json({ results: [{ id: 'link-row', issue: '1' }] });
      if (pathname.includes('/modules/g/module-issues/')) return new Response(null, { status: 404 });
      return planeFetch(url, init);
    };
    const rows = await readPlane(config, readKey(), request);
    expect(rows.map(r => [r.title, r.issues.map(i => i.issueKey)])).toEqual([['Alerts', ['PAY-4']]]);
    const gone: typeof fetch = async (url, init) => String(url).includes('/module-issues/')
      ? new Response(null, { status: 404 }) : request(url, init);
    expect(await partOf(readPlaneSource(config, readKey(), gone, quick)))
      .toEqual({ rows: [['Studio Core', 1]], partial: true, why: 'Plane module membership unavailable' });
  });

  it('reads no membership for a module that says it holds no work items', async () => {
    const seen: string[] = [];
    const request: typeof fetch = async (url, init) => {
      const { pathname } = new URL(String(url));
      seen.push(pathname);
      if (pathname.endsWith('/work-items/')) return Response.json({ results: [{ ...planeIssue, modules: undefined }] });
      if (pathname.endsWith('/modules/')) {
        return Response.json({ results: [{ id: 'u', name: 'Alerts', total_issues: 1 }, { id: 'e', name: 'Empty', total_issues: 0 },
          { id: 'n', name: 'Uncounted' }] });
      }
      if (pathname.includes('/modules/u/module-issues/')) return Response.json({ results: [{ id: 'link-row', issue: '1' }] });
      if (pathname.includes('/modules/n/module-issues/')) return Response.json({ results: [] });
      return planeFetch(url, init);
    };
    const rows = await readPlane(config, readKey(), request);
    expect(rows.map(r => [r.title, r.issues.map(i => i.issueKey)])).toEqual([['Alerts', ['PAY-4']]]);
    expect(seen.some(path => path.includes('/modules/e/'))).toBe(false);
    // A module that gives no count, or a count above zero, is read as before.
    expect(seen.filter(path => path.includes('/module-issues/'))).toHaveLength(2);
  });

  it('stops at the page limit instead of reading forever', async () => {
    let calls = 0;
    const endless: typeof fetch = async (url, init) => {
      if (!new URL(String(url)).pathname.endsWith('/projects/')) return planeFetch(url, init);
      calls++;
      return Response.json({ results: [], next_page_results: true, next_cursor: 'page:' + calls });
    };
    await expect(readPlane(config, readKey(), endless)).rejects.toThrow('Plane pagination exceeded the page limit');
    expect(calls).toBe(PAGE_LIMIT);
  });

  it('treats a page without rows as an error, so the last good read stays', async () => {
    await expect(readPlane(config, readKey(), only('/projects/', () => Response.json({ next_page_results: false }))))
      .rejects.toThrow('Plane response malformed');
  });
});

describe('Linear reads that used to stop short', () => {
  it('treats a page without page info as an error and keeps the last good Workstreams', async () => {
    let broken = false;
    const request: typeof fetch = async (url, init) => broken
      ? Response.json({ data: { issues: { nodes: [] } } })
      : linearFetch(url, init);
    const linearOnly = { ...config, workspaces: [config.workspaces[1]] };
    const { get } = createTrackerWorkstreamsService({
      config: linearOnly, readKey, request, runGh: async () => noPrs(), warn: () => undefined,
    });
    const good = await get();
    expect(good.workstreams).toHaveLength(2);
    broken = true;
    const stale = await get(true);
    expect(stale.unavailable).toEqual(['linear']);
    expect(stale.workstreams).toEqual(good.workstreams);
  });

  it('stops at the page limit instead of reading forever', async () => {
    let calls = 0;
    const endless: typeof fetch = async () => {
      calls++;
      return Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'c' + calls } } } });
    };
    await expect(readLinear(config, readKey(), endless)).rejects.toThrow('Linear pagination exceeded the page limit');
    expect(calls).toBe(LINEAR_RECENT_PAGES + PAGE_LIMIT);
  });
});

describe('review requests and repositories nobody claims', () => {
  const pills = (extra: Partial<GitHubPr>, operatorNames = ['Casey']) =>
    describePr({ ...pr, repository: 'other/tools', ...extra }, { ...config, operatorNames, prReviewerRules: [] }).pills;

  it('names the operator only by the signed-in login or a configured @login', () => {
    expect(pills({ viewerLogin: 'casey-gh', reviewRequests: [{ login: 'teammate', name: 'Casey' }] }))
      .toEqual([{ kind: 'blocked_on_reviewer', label: 'PR open · Code review blocked on Casey' }]);
    expect(pills({ viewerLogin: 'casey-gh', reviewRequests: [{ login: 'casey' }] })[0].kind).toBe('blocked_on_reviewer');
    expect(pills({ viewerLogin: 'current', reviewRequests: [{ login: 'someone', name: 'current' }] })[0].kind)
      .toBe('blocked_on_reviewer');
    expect(pills({ viewerLogin: 'casey-gh', reviewRequests: [{ login: 'Casey-GH' }] })[0].kind).toBe('review_by_you');
    expect(pills({ reviewRequests: [{ login: 'Operator-Login' }] }, ['@operator-login'])[0].kind).toBe('review_by_you');
    expect(pills({ reviewRequests: [{ login: 'x', name: 'operator-login' }] }, ['@operator-login'])[0].kind)
      .toBe('blocked_on_reviewer');
  });

  it('links a PR from an unclaimed repository to an issue key only where one workspace is named', async () => {
    const two = { ...config, workspaces: [
      { id: 'a', label: 'Studio', trackerSources: ['linear' as const] },
      { id: 'b', label: 'Tools', trackerSources: ['linear' as const] },
    ] };
    const streams = () => [
      { ...streamFor(two.workspaces[0], 'linear', 'x', 'Studio work'), issues: [{ ...issueRow('APP-7') }] },
      { ...streamFor(two.workspaces[1], 'linear', 'y', 'Tools work'), issues: [{ ...issueRow('APP-7') }] },
    ];
    const unclaimed = { ...pr, repository: 'someone/else', title: 'APP-7 fix' };

    const generic = streams();
    attachReviews(generic, [unclaimed], two, () => undefined);
    expect(generic.flatMap(s => s.issues.flatMap(i => i.pullRequests))).toEqual([]);
    expect(generic.flatMap(s => s.unmatchedPrs)).toEqual([]);
    expect(generic).toHaveLength(2);

    const named = streams();
    attachReviews(named, [unclaimed], two, repo => repo === 'someone/else' ? 'b' : undefined);
    expect(named.map(s => s.issues[0].pullRequests.length)).toEqual([0, 1]);
  });
});

describe('the app’s repository lookup', () => {
  it('never hands a PR from an unclaimed repository to the default workspace', async () => {
    const linear = (identifier: string, team: string) => ({
      ...linearIssue, id: identifier + team, identifier, project: null, team: { id: team, key: team, name: team },
    });
    const request: typeof fetch = async () => Response.json({ data: { issues: {
      nodes: [linear('APP-7', 'one'), linear('APP-7', 'two')], pageInfo: { hasNextPage: false, endCursor: null },
    } } });
    const runGh = async (args: string[]) => args.includes('graphql') ? JSON.stringify([{ data: {
      viewer: { login: 'viewer' }, repository: { pullRequests: { nodes: [{
        number: 9, title: 'APP-7 fix', url: 'https://github.com/someone/else/pull/9', body: '',
        reviewRequests: { nodes: [] }, reviews: { nodes: [] }, commits: { nodes: [] },
      }], pageInfo: lastPage } },
    } }]) : '';
    const workspaces = [
      // Each workspace claims one team, so the same key is found in both.
      { id: 'a', label: 'Studio', threadTitlePatterns: ['^studio'], commsFilePatterns: [], trackerSources: ['linear' as const], linearTeams: ['one'] },
      { id: 'b', label: 'Tools', threadTitlePatterns: ['^tools'], commsFilePatterns: [], trackerSources: ['linear' as const], linearTeams: ['two'] },
    ];
    const { app } = await createApp({
      disableTimer: true, dbPath: ':memory:',
      configOverride: { workspaces, prReviewerRules: [{ repoPattern: '^someone/else$', label: 'Lead' }] },
      trackerDeps: { request, runGh, readKey: (_file, names) => names.includes('LINEAR_API_KEY') ? 'key' : null },
    });
    try {
      const body = (await app.inject({ url: '/api/workstreams/tracker' })).json() as {
        workstreams: { workspaceId: string; issues: { pullRequests: unknown[] }[]; unmatchedPrs: unknown[] }[];
      };
      expect(body.workstreams.map(s => s.workspaceId)).toEqual(['a', 'b']);
      expect(body.workstreams.flatMap(s => s.issues.flatMap(i => i.pullRequests))).toEqual([]);
      expect(body.workstreams.flatMap(s => s.unmatchedPrs)).toEqual([]);
    } finally {
      await app.close();
    }
  });
});

describe('Workstreams live updates', () => {
  const placed = <T extends { id: string; workspaceId: string; workspaceLabel: string }>(rows: readonly T[]) =>
    rows.map(row => ({ ...row, contextId: row.workspaceId, contextLabel: row.workspaceLabel }));

  it('tells every open window when a workstream moves to another context', async () => {
    const broadcast = vi.fn();
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config, request: planeFetch, runGh: async () => noPrs(), broadcast, plane: quick,
      readKey: (_file, names) => names.includes('PLANE_API_KEY') ? readKey() : null,
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: placed },
    });
    try {
      const { workstreams, syncedAt } = (await app.inject({ url: '/api/workstreams/tracker' })).json();
      const res = await app.inject({
        method: 'PATCH', url: `/api/workstreams/tracker/${encodeURIComponent(workstreams[0].id)}/context`,
        payload: { contextId: null },
      });
      expect(res.statusCode).toBe(200);
      expect(broadcast).toHaveBeenCalledWith({ changed: [res.json()], syncedAt });
    } finally {
      await app.close();
    }
  });

  it('moves nothing for a phone that is signed out while the trackers are read', async () => {
    let stillIn = true;
    const assignWorkstream = vi.fn();
    const app = Fastify();
    app.addHook('preHandler', (_req, _reply, done) => answerFor(() => stillIn, done));
    registerTrackerWorkstreamsRoutes(app, {
      config, runGh: async () => noPrs(), plane: quick,
      request: (...asked) => {
        stillIn = false;
        return planeFetch(...asked);
      },
      readKey: (_file, names) => names.includes('PLANE_API_KEY') ? readKey() : null,
      contexts: { assignWorkstream, placeWorkstreams: placed },
    });
    try {
      const res = await app.inject({ method: 'PATCH', url: '/api/workstreams/tracker/one/context', payload: { contextId: null } });
      expect([res.statusCode, res.json()]).toEqual([409, { error: SIGNED_OUT_UNSAVED }]);
      expect(assignWorkstream).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('reads the trackers on the server’s schedule only while a window listens, and says so', async () => {
    vi.useFakeTimers();
    let listening = false;
    let now = Date.parse(timestamp);
    const broadcast = vi.fn();
    const runGh = vi.fn(async () => noPrs());
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config, request: planeFetch, runGh, broadcast, listening: () => listening, refreshMs: 60_000, now: () => now, plane: quick,
      readKey: (_file, names) => names.includes('PLANE_API_KEY') ? readKey() : null,
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: placed },
    });
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(runGh).not.toHaveBeenCalled();
      listening = true;
      now += 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(runGh).toHaveBeenCalledTimes(1);
      expect(broadcast).toHaveBeenCalledWith({ changed: [], syncedAt: new Date(now).toISOString() });
      await app.close();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(runGh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks open windows once to read again when a tracker begins to wait for a new sign-in', async () => {
    vi.useFakeTimers();
    let waiting = false;
    const broadcast = vi.fn();
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config, request: linearFetch, runGh: async () => noPrs(), broadcast, listening: () => true, refreshMs: 60_000,
      now: () => Date.parse(timestamp), readKey: () => null, warn: () => undefined,
      linkedAccess: () => ({ linear: waiting ? { waiting, generation: 3 } : { authorization: readKey(), generation: 3 }, plane: null }),
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: placed },
    });
    try {
      const syncedAt = new Date(Date.parse(timestamp)).toISOString();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(broadcast).toHaveBeenLastCalledWith({ changed: [], syncedAt });
      waiting = true;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(broadcast).toHaveBeenLastCalledWith({ changed: [], syncedAt, reload: true });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(broadcast).toHaveBeenCalledTimes(3);
      expect(broadcast).toHaveBeenLastCalledWith({ changed: [], syncedAt });
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });
});

const planeOnly: TrackerConfig = { ...config, workspaces: [config.workspaces[0]] };
const prNumbers = (snapshot: { workstreams: { issues: { pullRequests: { number: number }[] }[] }[] }) =>
  snapshot.workstreams.flatMap(s => s.issues.flatMap(i => i.pullRequests.map(p => p.number)));

describe('GitHub pages that stop short', () => {
  const page = (pullRequests: unknown) => ({ data: { viewer: { login: 'viewer' }, repository: { pullRequests } } });

  it('keeps the last good PRs and marks GitHub unavailable when a page has no page info', async () => {
    let output = githubPages();
    const { get } = createTrackerWorkstreamsService({
      config: planeOnly, readKey, request: planeFetch, runGh: async () => output, plane: quick, warn: () => undefined,
    });
    const good = await get();
    expect(good.unavailable).toEqual([]);
    expect(prNumbers(good)).toEqual([1]);
    output = JSON.stringify([page({ nodes: [] })]);
    const stale = await get(true);
    expect(stale.unavailable).toEqual(['github']);
    expect(prNumbers(stale)).toEqual([1]);
  });

  it.each([
    ['no pages', []],
    ['page info that is not a flag', [page({ nodes: [], pageInfo: { hasNextPage: 'no', endCursor: null } })]],
    ['a last page that says more follow', [page({ nodes: [], pageInfo: { hasNextPage: true, endCursor: 'c1' } })]],
    ['a page that says more follow but has no cursor', [
      page({ nodes: [], pageInfo: { hasNextPage: true, endCursor: null } }),
      page({ nodes: [], pageInfo: lastPage }),
    ]],
  ])('treats %s as a failed read of that repository', async (_name, pages) => {
    const { prs, partial } = await readGitHub(config, async () => JSON.stringify(pages), [pr]);
    expect(partial).toBe(true);
    expect(prs).toEqual([pr]);
  });
});

describe('Linear pages that repeat under a new cursor', () => {
  it('stops when the issue list repeats a page', async () => {
    let calls = 0;
    const repeating: typeof fetch = async () => {
      calls++;
      return Response.json({ data: { issues: {
        nodes: [linearIssue], pageInfo: { hasNextPage: true, endCursor: 'c' + calls },
      } } });
    };
    expect(await partOf(readLinearSource(config, readKey(), repeating)))
      .toEqual({ rows: [['Invoices', 1]], partial: true, why: 'Pagination repeated a page' });
    expect(calls).toBe(2);
  });

  it('stops when an issue’s labels repeat a page, and shows it with those that came', async () => {
    let calls = 0;
    const request: typeof fetch = async (url, init) => {
      const { query } = JSON.parse(String(init?.body));
      if (!String(query).includes('query Related')) {
        return Response.json({ data: { issues: { nodes: [{
          ...linearIssue, labels: { nodes: [{ id: 'l', name: 'UI' }], pageInfo: { hasNextPage: true, endCursor: 'l0' } },
        }], pageInfo: { hasNextPage: false, endCursor: null } } } });
      }
      calls++;
      return Response.json({ data: { item: { related: {
        nodes: [{ id: 'l', name: 'UI' }], pageInfo: { hasNextPage: true, endCursor: 'l' + calls },
      } } } });
    };
    expect((await readLinear(config, readKey(), request)).map(row => row.issues.map(({ issueKey, labels }) => [issueKey, labels])))
      .toEqual([[['APP-31', ['UI']]]]);
    expect(calls).toBe(1);
  });
});

describe('Plane module membership a workspace depends on', () => {
  const claims = (planeModules: string[]): TrackerConfig => ({ ...config, workspaces: [{ ...config.workspaces[0], planeModules }] });
  const noModuleList: typeof fetch = async (url, init) => new URL(String(url)).pathname.endsWith('/modules/')
    ? new Response(null, { status: 404 })
    : planeFetch(url, init);

  it('fails when the module list is missing and a workspace claims work items by module', async () => {
    // With no module selector a missing list hands nothing to the wrong workspace, so the read goes on.
    expect((await readPlane(planeOnly, readKey(), noModuleList)).map(r => r.title)).toEqual(['Studio Core']);
    await expect(readPlane(claims(['Alerts']), readKey(), noModuleList)).rejects.toThrow('Plane route missing');
  });

  it('fails when a claimed module’s members cannot be read, and skips only a module nobody claims', async () => {
    const request: typeof fetch = async (url, init) => {
      const { pathname } = new URL(String(url));
      if (pathname.endsWith('/work-items/')) return Response.json({ results: [{ ...planeIssue, modules: undefined }] });
      if (pathname.endsWith('/modules/')) return Response.json({ results: [{ id: 'u', name: 'Alerts' }, { id: 'g', name: 'Gone' }] });
      if (pathname.includes('/modules/g/module-issues/')) return new Response(null, { status: 404 });
      if (pathname.includes('/modules/u/module-issues/')) return Response.json({ results: [{ id: 'link-row', issue: '1' }] });
      return planeFetch(url, init);
    };
    expect((await readPlane(claims(['Alerts']), readKey(), request)).map(r => [r.title, r.issues.map(i => i.issueKey)]))
      .toEqual([['Alerts', ['PAY-4']]]);
    await expect(readPlane(claims(['Gone']), readKey(), request)).rejects.toThrow('Plane route missing');
  });

  it('keeps the last good Workstreams and marks Plane unavailable when the module list goes missing', async () => {
    let broken = false;
    const request: typeof fetch = (url, init) => (broken ? noModuleList : planeFetch)(url, init);
    const warn = vi.fn();
    const { get } = createTrackerWorkstreamsService({
      config: claims(['Alerts']), readKey, request, runGh: async () => noPrs(), plane: quick, warn,
    });
    const good = await get();
    expect(good.workstreams.map(s => s.title)).toEqual(['Alerts']);
    broken = true;
    const stale = await get(true);
    expect(stale.unavailable).toEqual(['plane']);
    expect(stale.workstreams).toEqual(good.workstreams);
    expect(warn).toHaveBeenCalledWith('Tracker source unavailable', {
      tracker: 'plane', cachedRows: true, reason: { error: 'PlaneNotFound', status: 404, code: 'plane_route_missing' },
    });
  });
});

describe('Plane rate limits', () => {
  /** Answers the project list with these responses in turn, then as Plane normally does. */
  const limitedProjects = (...answers: (() => Response)[]) => {
    const seen: string[] = [];
    const request: typeof fetch = async (url, init) => {
      seen.push(String(url));
      const next = new URL(String(url)).pathname.endsWith('/projects/') ? answers.shift() : undefined;
      return next ? next() : planeFetch(url, init);
    };
    return { request, seen };
  };
  const tooMany = (retryAfter?: string) => () =>
    new Response('slow down', { status: 429, headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter } });
  const issueKeys = (rows: Awaited<ReturnType<typeof readPlane>>) => rows.flatMap(r => r.issues.map(i => i.issueKey)).sort();

  it('waits as long as Plane asks, then reads on, and reports the wait without the key or the URL', async () => {
    const sleep = vi.fn(async () => undefined);
    const warn = vi.fn();
    const { request, seen } = limitedProjects(tooMany('2'));
    expect(issueKeys(await readPlane(config, readKey(), request, { sleep, warn }))).toEqual(['PAY-4', 'PAY-42']);
    expect(sleep.mock.calls).toEqual([[2000]]);
    expect(seen.filter(url => url.includes('/projects/?'))).toHaveLength(2);
    expect(warn.mock.calls).toEqual([['Plane rate limit: waiting before retrying', { status: 429, route: 'projects', attempt: 1, waitMs: 2000 }]]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/fixture|plane\.example/);
  });

  it('reads a Retry-After date against the clock it is given', async () => {
    const at = Date.parse('2026-08-01T12:00:00.000Z');
    expect(retryAfterMs('Sat, 01 Aug 2026 12:00:04 GMT', at)).toBe(4000);
    expect(retryAfterMs(' 3 ', at)).toBe(3000);
    expect(retryAfterMs('Sat, 01 Aug 2026 11:59:00 GMT', at)).toBe(0);
    expect(retryAfterMs('soon', at)).toBeNull();
    expect(retryAfterMs(null, at)).toBeNull();
    const sleep = vi.fn(async () => undefined);
    const { request } = limitedProjects(tooMany('Sat, 01 Aug 2026 12:00:04 GMT'));
    await readPlane(config, readKey(), request, { sleep, now: () => at });
    expect(sleep.mock.calls).toEqual([[4000]]);
  });

  it('backs off without a Retry-After and gives up after four retries', async () => {
    const sleep = vi.fn(async () => undefined);
    const warn = vi.fn();
    const { request, seen } = limitedProjects(...Array.from({ length: 6 }, () => tooMany()));
    await expect(readPlane(config, readKey(), request, { sleep, warn })).rejects.toThrow('Plane rate limited');
    expect(PLANE_RATE_RETRIES).toBe(4);
    expect(seen).toHaveLength(1 + PLANE_RATE_RETRIES);
    expect(sleep.mock.calls).toEqual([[1000], [2000], [4000], [8000]]);
    expect(warn).toHaveBeenLastCalledWith('Plane rate limit: source unavailable for now', {
      status: 429, route: 'projects', attempts: 1 + PLANE_RATE_RETRIES, retryAfterMs: null,
    });
  });

  it('waits out a Retry-After of up to a minute, as Plane asks when its minute window is used up', async () => {
    const sleep = vi.fn(async () => undefined);
    const { request, seen } = limitedProjects(tooMany('17'), tooMany('60'));
    expect(issueKeys(await readPlane(config, readKey(), request, { sleep }))).toEqual(['PAY-4', 'PAY-42']);
    expect(sleep.mock.calls).toEqual([[17_000], [60_000]]);
    expect(seen.filter(url => url.includes('/projects/?'))).toHaveLength(3);
    expect(PLANE_MAX_WAIT_MS).toBeGreaterThanOrEqual(60_000);
  });

  it('stops waiting once one read has waited out its whole budget for rate limits', async () => {
    const sleep = vi.fn(async (_ms: number) => undefined);
    const { request, seen } = limitedProjects(...Array.from({ length: 6 }, () => tooMany('60')));
    await expect(readPlane(config, readKey(), request, { sleep })).rejects.toThrow('Plane rate limited');
    // Three waits of a minute fill the 180-second budget, so the fourth limit ends the read.
    expect(sleep.mock.calls).toEqual([[60_000], [60_000], [60_000]]);
    expect(sleep.mock.calls.reduce((sum, [ms]) => sum + ms, 0)).toBeLessThanOrEqual(PLANE_WAIT_BUDGET_MS);
    expect(seen).toHaveLength(4);
  });

  it('stops a rate-limit wait and sends nothing more once the read is stopped', async () => {
    const controller = new AbortController();
    const { request, seen } = limitedProjects(tooMany('60'));
    const started = Date.now();
    setTimeout(() => controller.abort(), 20);
    await expect(readPlane(config, readKey(), request, { signal: controller.signal })).rejects.toThrow('Plane read stopped');
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(seen).toHaveLength(1);
  });

  it('fails at once when Plane asks for a longer wait than the cap', async () => {
    const sleep = vi.fn(async () => undefined);
    const { request, seen } = limitedProjects(tooMany(String(PLANE_MAX_WAIT_MS / 1000 + 1)));
    await expect(readPlane(config, readKey(), request, { sleep })).rejects.toThrow('Plane rate limited');
    expect(seen).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('sends one request at a time with a pause between, and reads only the projects a workspace claims', async () => {
    let active = 0;
    let peak = 0;
    const seen: string[] = [];
    const sleep = vi.fn(async () => { await new Promise(resolve => setTimeout(resolve, 1)); });
    const request: typeof fetch = async (url, init) => {
      peak = Math.max(peak, ++active);
      seen.push(new URL(String(url)).pathname);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
      if (new URL(String(url)).pathname.endsWith('/projects/')) {
        return Response.json({ results: [project, { id: 'q', name: 'Elsewhere', identifier: 'ELS' }, { ...project, id: 'r', identifier: 'OPS', name: 'Ops' }] });
      }
      return planeFetch(url, init);
    };
    const scoped = { ...config, workspaces: [{ ...config.workspaces[0], planeProjects: ['PAY', 'OPS'] }] };
    const rows = await readPlane(scoped, readKey(), request, { sleep, paceMs: PLANE_PACE_MS });
    expect(rows.length).toBeGreaterThan(0);
    expect(peak).toBe(1);
    // Paced under Plane's 60 requests a minute.
    expect(60_000 / PLANE_PACE_MS).toBeLessThan(60);
    expect(sleep.mock.calls).toEqual(Array.from({ length: seen.length - 1 }, () => [PLANE_PACE_MS]));
    expect(seen.some(path => path.includes('/projects/q/'))).toBe(false);
    expect(seen.some(path => path.includes('/projects/r/'))).toBe(true);
  });

  it('keeps that pause also between two reads in the same line', async () => {
    const sleep = vi.fn(async () => undefined);
    const { request, seen } = limitedProjects();
    const line = { last: null };
    await Promise.all([1, 2].map(() => readPlane(config, readKey(), request, { sleep, paceMs: PLANE_PACE_MS, line })));
    expect(sleep.mock.calls).toEqual(Array.from({ length: seen.length - 1 }, () => [PLANE_PACE_MS]));
  });
});

describe('Workstreams after a failed read', () => {
  const placed = <T extends { id: string; workspaceId: string; workspaceLabel: string }>(rows: readonly T[]) =>
    rows.map(row => ({ ...row, contextId: row.workspaceId, contextLabel: row.workspaceLabel }));
  const flaky = () => {
    const state = { down: true };
    const request = vi.fn<typeof fetch>(async (url, init) => state.down ? new Response(null, { status: 503 }) : planeFetch(url, init));
    return { state, request };
  };

  it('asks a source that failed with nothing cached again after COLD_RETRY_MS, not CACHE_MS', async () => {
    let now = Date.parse(timestamp);
    const { state, request } = flaky();
    const retrySoon = vi.fn();
    const warn = vi.fn();
    const { get } = createTrackerWorkstreamsService({
      config: planeOnly, readKey, request, runGh: async () => noPrs(), now: () => now, plane: quick, warn, retrySoon,
    });
    const first = await get();
    expect(first).toMatchObject({ configured: ['plane'], unavailable: ['plane'], workstreams: [], syncedAt: null });
    expect(retrySoon).toHaveBeenCalledWith(COLD_RETRY_MS);
    expect(warn).toHaveBeenCalledWith('Tracker source unavailable', {
      tracker: 'plane', cachedRows: false, reason: { error: 'TrackerReadError', status: 503, code: 'plane_unavailable' },
    });
    state.down = false;
    now += COLD_RETRY_MS - 1;
    expect(await get()).toBe(first);
    now += 1;
    const second = await get();
    expect(second.unavailable).toEqual([]);
    expect(second.workstreams.map(s => s.title)).toEqual(['Alerts', 'Studio Core']);
    expect(retrySoon).toHaveBeenCalledTimes(1);
  });

  it('does not ask again soon for an account that waits for a new sign-in or key', async () => {
    const [retrySoon, warn, request] = [vi.fn(), vi.fn(), vi.fn<typeof fetch>()];
    const { get } = createTrackerWorkstreamsService({
      config, readKey: () => null, request, runGh: async () => noPrs(), warn, retrySoon,
      linkedAccess: () => ({ linear: { waiting: true, generation: 3 }, plane: null }),
    });
    expect(await get()).toEqual({ configured: ['linear'], unavailable: ['linear'], signedOut: ['linear'], workstreams: [], syncedAt: null });
    for (const quiet of [retrySoon, warn, request]) expect(quiet).not.toHaveBeenCalled();
  });

  it('holds the last read without asking again, and says what is connected before the first', async () => {
    const onRead = vi.fn();
    const request = vi.fn<typeof fetch>(linearFetch);
    let generation = 3;
    let waiting = false;
    const service = createTrackerWorkstreamsService({
      config, readKey: () => null, request, runGh: async () => noPrs(), onRead,
      linkedAccess: () => ({ linear: waiting ? { waiting, generation } : { authorization: 'fixture', generation }, plane: null }),
    });
    expect(service.held()).toEqual({ configured: ['linear'], unavailable: [], workstreams: [], syncedAt: null });
    waiting = true;
    expect(service.held()).toEqual({ configured: ['linear'], unavailable: ['linear'], signedOut: ['linear'], workstreams: [], syncedAt: null });
    waiting = false;
    expect(request).not.toHaveBeenCalled();
    const read = await service.get();
    expect(service.held()).toBe(read);
    expect(onRead).toHaveBeenCalledTimes(1);
    // What another account brought is never held for this one, which nobody asked yet.
    expect(service.asked().get('linear')).toEqual({ account: 'linked:3', hasAnswered: true });
    generation = 4;
    expect(service.held()).toMatchObject({ configured: ['linear'], workstreams: [], syncedAt: null });
    expect([...service.asked().keys()]).toEqual(['github']);
    // A read that gives up because the account keeps changing took that list away too.
    request.mockImplementation(async (url, init) => {
      generation++;
      return linearFetch(url, init);
    });
    expect(await service.get()).toMatchObject({ unavailable: ['linear'], workstreams: [] });
    expect(onRead).toHaveBeenCalledTimes(2);
  });

  it('keeps the full cache time when the failed source still shows its last good rows', async () => {
    let now = Date.parse(timestamp);
    const { state, request } = flaky();
    state.down = false;
    const retrySoon = vi.fn();
    const { get } = createTrackerWorkstreamsService({
      config: planeOnly, readKey, request, runGh: async () => noPrs(), now: () => now, plane: quick,
      warn: () => undefined, retrySoon,
    });
    const good = await get();
    state.down = true;
    const stale = await get(true);
    expect(stale.unavailable).toEqual(['plane']);
    expect(stale.workstreams).toEqual(good.workstreams);
    expect(retrySoon).not.toHaveBeenCalled();
    const reads = request.mock.calls.length;
    now += COLD_RETRY_MS;
    expect(await get()).toBe(stale);
    expect(request.mock.calls.length).toBe(reads);
    now += CACHE_MS - COLD_RETRY_MS;
    await get();
    expect(request.mock.calls.length).toBeGreaterThan(reads);
  });

  it('shows Linear while Plane is rate limited, and asks Plane again once its Retry-After has passed', async () => {
    const retrySoon = vi.fn();
    const request: typeof fetch = async (url, init) => String(url).includes('linear')
      ? linearFetch(url, init)
      : new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    // Plane asks for a minute every time, so the read spends its whole wait budget and gives up.
    const { get } = createTrackerWorkstreamsService({
      config, readKey, request, runGh: async () => noPrs(), plane: { ...quick, sleep: async () => undefined }, now: () => Date.parse(timestamp),
      warn: () => undefined, retrySoon,
    });
    const snapshot = await get();
    expect(snapshot.configured).toEqual(['plane', 'linear']);
    expect(snapshot.unavailable).toEqual(['plane']);
    expect(snapshot.workstreams.map(s => [s.workspaceId, s.title])).toEqual([['b', 'Invoices'], ['b', 'Platform']]);
    expect(retrySoon).toHaveBeenCalledWith(60_000);
  });

  it('reads a source that failed cold again soon on the server’s schedule, and stops when the server closes', async () => {
    vi.useFakeTimers();
    let now = Date.parse(timestamp);
    const { state, request } = flaky();
    const broadcast = vi.fn();
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config: planeOnly, request, runGh: async () => noPrs(), broadcast, listening: () => true, refreshMs: 60_000,
      now: () => now, plane: quick, warn: () => undefined,
      readKey: (_file, names) => names.includes('PLANE_API_KEY') ? readKey() : null,
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: placed },
    });
    try {
      now += 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(broadcast).toHaveBeenLastCalledWith({ changed: [], syncedAt: null });
      state.down = false;
      now += COLD_RETRY_MS;
      await vi.advanceTimersByTimeAsync(COLD_RETRY_MS);
      expect(broadcast).toHaveBeenCalledTimes(2);
      expect(broadcast).toHaveBeenLastCalledWith({ changed: [], syncedAt: new Date(now).toISOString() });
      // With rows read, nothing is asked again before the schedule.
      const reads = request.mock.calls.length;
      now += COLD_RETRY_MS;
      await vi.advanceTimersByTimeAsync(COLD_RETRY_MS);
      expect(request.mock.calls.length).toBe(reads);
      await app.close();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(broadcast).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Workstreams after a failed read, Codex R3', () => {
  it('logs only the error kind and a safe status or code, never what a tracker sent', async () => {
    const fragment = 'leaked-response-fragment-31';
    const warn = vi.fn();
    let reply: () => Response | Promise<Response> = () => new Response(`<html>${fragment}</html>`, { status: 200 });
    const request: typeof fetch = async () => reply();
    const { get } = createTrackerWorkstreamsService({
      config: planeOnly, readKey, request, runGh: async () => noPrs(), plane: quick, warn,
    });
    await get(true);
    // A reply that is not JSON throws a `SyntaxError` whose message quotes the reply.
    expect(warn).toHaveBeenLastCalledWith('Tracker source unavailable', {
      tracker: 'plane', cachedRows: false, reason: { error: 'SyntaxError' },
    });
    // A network failure keeps its system code, never its message.
    reply = () => {
      throw Object.assign(new TypeError(`fetch failed ${fragment}`), { cause: { code: 'ECONNREFUSED', message: fragment } });
    };
    await get(true);
    expect(warn).toHaveBeenLastCalledWith('Tracker source unavailable', {
      tracker: 'plane', cachedRows: false, reason: { error: 'TypeError', code: 'ECONNREFUSED' },
    });
    // A refusal keeps its HTTP status and the reader's own code.
    reply = () => new Response(fragment, { status: 502 });
    await get(true);
    expect(warn).toHaveBeenLastCalledWith('Tracker source unavailable', {
      tracker: 'plane', cachedRows: false, reason: { error: 'TrackerReadError', status: 502, code: 'plane_unavailable' },
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(fragment);
  });

  it('holds a cold retry back for as long as Plane\'s Retry-After asks, up to a minute', async () => {
    for (const [retryAfter, expected] of [['45', 45_000], ['600', MAX_COLD_RETRY_MS], ['5', COLD_RETRY_MS]] as const) {
      let now = Date.parse(timestamp);
      const retrySoon = vi.fn();
      const request = vi.fn<typeof fetch>(async () => new Response(null, { status: 429, headers: { 'Retry-After': retryAfter } }));
      const { get } = createTrackerWorkstreamsService({
        config: planeOnly, readKey, request, runGh: async () => noPrs(), now: () => now,
        plane: { ...quick, sleep: async () => undefined }, warn: () => undefined, retrySoon,
      });
      const first = await get();
      expect(first.unavailable).toEqual(['plane']);
      expect(retrySoon).toHaveBeenCalledWith(expected);
      // Nothing asks Plane again before that wait is over.
      const reads = request.mock.calls.length;
      now += expected - 1;
      expect(await get()).toBe(first);
      expect(request.mock.calls.length).toBe(reads);
      now += 1;
      await get();
      expect(request.mock.calls.length).toBeGreaterThan(reads);
    }
  });
});

describe('Workstreams after Codex R4', () => {
  const placed = <T extends { id: string; workspaceId: string; workspaceLabel: string }>(rows: readonly T[]) =>
    rows.map(row => ({ ...row, contextId: row.workspaceId, contextLabel: row.workspaceLabel }));

  it('names only the list in a rate-limit warning, never the project ID Plane sent', async () => {
    const projectId = 'synthetic-project-7731';
    const sleep = vi.fn(async () => undefined);
    const warn = vi.fn();
    let limited = 0;
    const request: typeof fetch = async (url, init) => {
      const { pathname } = new URL(String(url));
      if (pathname.endsWith('/projects/')) return Response.json({ results: [{ ...project, id: projectId }] });
      if (pathname.includes('/' + projectId + '/work-items/')) {
        // Plane limits this project's work items: first with a short wait, then past the cap.
        limited++;
        return new Response(null, { status: 429, headers: { 'Retry-After': limited === 1 ? '1' : String(PLANE_MAX_WAIT_MS / 1000 + 1) } });
      }
      return planeFetch(url, init);
    };
    await expect(readPlane(config, readKey(), request, { sleep, warn })).rejects.toThrow('Plane rate limited');
    expect(warn.mock.calls).toEqual([
      ['Plane rate limit: waiting before retrying', { status: 429, route: 'work-items', attempt: 1, waitMs: 1000 }],
      ['Plane rate limit: source unavailable for now', {
        status: 429, route: 'work-items', attempts: 2, retryAfterMs: PLANE_MAX_WAIT_MS + 1000,
      }],
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(projectId);
  });

  it('reads nothing on the server\'s schedule while a cold failure waits out a 45-second Retry-After', async () => {
    vi.useFakeTimers();
    let now = Date.parse(timestamp);
    let limited = true;
    const broadcast = vi.fn();
    const request = vi.fn<typeof fetch>(async (url, init) => limited
      ? new Response(null, { status: 429, headers: { 'Retry-After': '45' } })
      : planeFetch(url, init));
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config: planeOnly, request, runGh: async () => noPrs(), broadcast, listening: () => true, refreshMs: 5_000,
      now: () => now, plane: { ...quick, sleep: async () => undefined }, warn: () => undefined,
      readKey: (_file, names) => names.includes('PLANE_API_KEY') ? readKey() : null,
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: placed },
    });
    const tick = async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms); };
    try {
      // The first scheduled read meets a 429 that asks for 45 seconds each time it retries, with nothing
      // cached, and gives up once its retries are spent.
      await tick(5_000);
      const first = request.mock.calls.length;
      expect(first).toBe(1 + PLANE_RATE_RETRIES);
      expect(broadcast).toHaveBeenLastCalledWith({ changed: [], syncedAt: null });
      // The schedule comes round 5 seconds later, inside that wait, and asks Plane nothing.
      await tick(5_000);
      expect(request).toHaveBeenCalledTimes(first);
      await tick(39_999);
      expect(request).toHaveBeenCalledTimes(first);
      // Once the wait is over, Plane is read again.
      limited = false;
      await tick(1);
      expect(request.mock.calls.length).toBeGreaterThan(first);
      expect(broadcast).toHaveBeenLastCalledWith({ changed: [], syncedAt: new Date(now).toISOString() });
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });
});

describe('Workstreams after Codex R5', () => {
  const placed = <T extends { id: string; workspaceId: string; workspaceLabel: string }>(rows: readonly T[]) =>
    rows.map(row => ({ ...row, contextId: row.workspaceId, contextLabel: row.workspaceLabel }));

  it('waits out a second cold 429\'s Retry-After, never retrying when the first one\'s wait ends', async () => {
    vi.useFakeTimers();
    const start = Date.parse(timestamp);
    let now = start;
    // The seconds at which Plane was asked.
    const asked: number[] = [];
    const request = vi.fn<typeof fetch>(async () => {
      asked.push((now - start) / 1000);
      return new Response(null, { status: 429, headers: { 'Retry-After': '45' } });
    });
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config: planeOnly, request, runGh: async () => noPrs(), broadcast: vi.fn(), listening: () => true, refreshMs: 5_000,
      now: () => now, plane: { ...quick, sleep: async () => undefined }, warn: () => undefined,
      readKey: (_file, names) => names.includes('PLANE_API_KEY') ? readKey() : null,
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: placed },
    });
    const tick = async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms); };
    const refresh = async () => (await app.inject({ method: 'POST', url: '/api/workstreams/tracker/refresh' })).statusCode;
    // The seconds at which a read began: each read asks again within its retries, all at that second.
    const reads = () => [...new Set(asked)];
    try {
      // Second 0: a person's refresh meets a 429 that asks for 45 seconds, with nothing cached.
      expect(await refresh()).toBe(200);
      expect(asked).toHaveLength(1 + PLANE_RATE_RETRIES);
      // Second 30: another refresh meets a 429 that asks for 45 seconds again, so the wait now ends at 75.
      await tick(30_000);
      expect(await refresh()).toBe(200);
      expect(reads()).toEqual([0, 30]);
      // Second 45, when the first wait would have ended, and every scheduled read up to 75 ask nothing.
      await tick(15_000);
      expect(reads()).toEqual([0, 30]);
      await tick(29_999);
      expect(reads()).toEqual([0, 30]);
      // Second 75: the renewed wait is over, and Plane is asked again, by one read.
      await tick(1);
      expect(reads()).toEqual([0, 30, 75]);
      expect(asked).toHaveLength(3 * (1 + PLANE_RATE_RETRIES));
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });
});

describe('Plane module membership and early retries after Codex R10', () => {
  const placed = <T extends { id: string; workspaceId: string; workspaceLabel: string }>(rows: readonly T[]) =>
    rows.map(row => ({ ...row, contextId: row.workspaceId, contextLabel: row.workspaceLabel }));
  /** Plane with the work item's modules read per module: one module listed empty, and one holding the item. */
  const beside = (held: Response | (() => Response)) => {
    const seen: string[] = [];
    const request: typeof fetch = async (url, init) => {
      const { pathname } = new URL(String(url));
      seen.push(pathname);
      if (pathname.endsWith('/work-items/')) return Response.json({ results: [{ ...planeIssue, modules: undefined }] });
      if (pathname.endsWith('/modules/')) {
        return Response.json({ results: [{ id: 'e', name: 'Empty', total_issues: 0 }, { id: 'u', name: 'Alerts', total_issues: 1 }] });
      }
      if (pathname.includes('/modules/u/module-issues/')) return typeof held === 'function' ? held() : held;
      return planeFetch(url, init);
    };
    return { seen, request };
  };

  it('is not whole when every module it reads is gone, though an empty module is listed beside it', async () => {
    const { seen, request } = beside(new Response(null, { status: 404 }));
    expect(await partOf(readPlaneSource(config, readKey(), request, quick)))
      .toEqual({ rows: [['Studio Core', 1]], partial: true, why: 'Plane module membership unavailable' });
    expect(seen.some(path => path.includes('/modules/e/'))).toBe(false);
  });

  it('reads on when every module listed says it holds no work items', async () => {
    const seen: string[] = [];
    const request: typeof fetch = async (url, init) => {
      const { pathname } = new URL(String(url));
      seen.push(pathname);
      if (pathname.endsWith('/work-items/')) return Response.json({ results: [{ ...planeIssue, modules: undefined }] });
      if (pathname.endsWith('/modules/')) {
        return Response.json({ results: [{ id: 'e', name: 'Empty', total_issues: 0 }, { id: 'f', name: 'Also empty', total_issues: 0 }] });
      }
      return planeFetch(url, init);
    };
    const rows = await readPlane(config, readKey(), request);
    expect(rows.map(r => [r.title, r.issues.map(i => i.issueKey)])).toEqual([['Studio Core', ['PAY-4']]]);
    expect(seen.some(path => path.includes('/module-issues/'))).toBe(false);
  });

  it('keeps the last good Workstreams and marks Plane unavailable, never moving a module\'s work item to its project', async () => {
    let gone = false;
    const { request } = beside(() => gone
      ? new Response(null, { status: 404 })
      : Response.json({ results: [{ id: 'link-row', issue: '1' }] }));
    const { get } = createTrackerWorkstreamsService({
      config: planeOnly, readKey, request, runGh: async () => noPrs(), plane: quick, warn: () => undefined,
    });
    const good = await get();
    expect(good.workstreams.map(s => [s.title, s.issues.map(i => i.issueKey)])).toEqual([['Alerts', ['PAY-4']]]);
    gone = true;
    const stale = await get(true);
    expect(stale.unavailable).toEqual(['plane']);
    expect(stale.workstreams).toEqual(good.workstreams);
  });

  it('keeps signed-in board rows when tasks() reports the account generation just moved on', async () => {
    const warn = vi.fn();
    const signedIn = {
      read: vi.fn(),
      issues: vi.fn(async () => ({
        issues: [{
          id: 'lin-1', key: 'STU-1', title: 'Keep board rows', url: 'https://linear.app/studio/issue/STU-1',
          stateName: 'In Progress', stateType: 'started', stateColor: null, priority: 'medium' as const,
          mine: true, assigned: true, assigneeName: 'Dana Reyes', due: null, updatedAt: timestamp,
          labels: [], team: { id: 't1', name: 'Studio', key: 'STU' }, project: { id: 'p1', name: 'Billing' },
          parent: null, milestone: null, createdAt: timestamp, startedAt: null, doneAt: null,
        }],
        odd: new Map(), unnamed: 0, cutShort: false, missing: 0,
      })),
      tasks: vi.fn(() => { throw new ServiceError('gone'); }),
    };
    const { get } = createTrackerWorkstreamsService({
      config: { ...config, workspaces: [{ id: 'studio', label: 'Studio', trackerSources: ['linear'] }] },
      readKey: () => null, runGh: async () => noPrs(), warn,
      linkedAccess: () => ({ linear: { generation: 1, signedIn }, plane: null }),
    });
    const snapshot = await get();
    expect(snapshot.unavailable).toEqual([]);
    expect(snapshot.workstreams.map((row) => [row.title, row.issues.map((i) => i.issueKey)])).toEqual([['Billing', ['STU-1']]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('drops the early retry once a person\'s refresh reads the source that failed cold', async () => {
    vi.useFakeTimers();
    const start = Date.parse(timestamp);
    let now = start;
    let limited = true;
    // The seconds at which Plane was asked.
    const asked: number[] = [];
    const request = vi.fn<typeof fetch>(async (url, init) => {
      asked.push((now - start) / 1000);
      return limited ? new Response(null, { status: 429, headers: { 'Retry-After': '45' } }) : planeFetch(url, init);
    });
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config: planeOnly, request, runGh: async () => noPrs(), broadcast: vi.fn(), listening: () => true, refreshMs: 600_000,
      now: () => now, plane: { ...quick, sleep: async () => undefined }, warn: () => undefined,
      readKey: (_file, names) => names.includes('PLANE_API_KEY') ? readKey() : null,
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: placed },
    });
    const tick = async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms); };
    const refresh = async () => (await app.inject({ method: 'POST', url: '/api/workstreams/tracker/refresh' })).json();
    try {
      // Second 0: a person's refresh meets a 429 that asks for 45 seconds, with nothing cached.
      expect((await refresh()).unavailable).toEqual(['plane']);
      // Second 10: Plane answers a person's refresh, so nothing waits on a cold failure any more.
      await tick(10_000);
      limited = false;
      expect((await refresh()).unavailable).toEqual([]);
      const read = asked.length;
      // Second 45, when the retry for the first failure was due, and on to a minute: Plane is not asked again.
      await tick(50_000);
      expect(asked).toHaveLength(read);
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });
});
