import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { createApp } from '../index.js';
import { describe, expect, it, vi } from 'vitest';
import { attachReviews, describePr, readGitHub, type GitHubPr } from './github.js';
import { registerTrackerWorkstreamsRoutes } from './routes.js';
import { CACHE_MS, createTrackerWorkstreamsService } from './service.js';
import { readLinear, readPlane, type TrackerConfig } from './sources.js';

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
  team: { id: 't', key: 'APP', name: 'Platform' }, labels: { nodes: [{ id: 'l', name: 'UI' }] },
  state: { name: 'Ready for QA', color: '#00ccbb', type: 'started' },
  project: { id: 'p', name: 'Invoices', initiatives: { nodes: [{ id: 'i1', name: 'Billing' }] } },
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
      url: 'https://plane.example.test/studio/projects/p/issues/1',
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
      { kind: 'blocked_on_reviewer', label: 'PR open · Code review blocked on Chen, design' },
      { kind: 'checks_failing', label: 'PR open · Checks failing' },
    ]);
  });

  it('recognizes the authenticated GitHub user and names teams without treating a team as the operator', () => {
    expect(pills({
      viewerLogin: 'current', reviewRequests: [{ login: 'CURRENT' }, { teamName: 'Design', slug: 'casey' }],
    })).toEqual([
      { kind: 'review_by_you', label: 'PR open · Review by you' },
      { kind: 'blocked_on_reviewer', label: 'PR open · Code review blocked on Design' },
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
    [{ reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN' }, 'PR open · Ready to merge'],
    [{ reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN', statusCheckRollup: [{ state: 'PENDING' }] }, 'PR open · Approved'],
  ] as const)('describes %j', (extra, label) => {
    expect(pills(extra as Partial<GitHubPr>)[0].label).toBe(label);
  });
});

const githubPages = () => JSON.stringify([{ data: { viewer: { login: 'viewer' }, repository: { pullRequests: { nodes: [{
  number: pr.number, title: pr.title, url: pr.url, body: 'Private body',
  reviewRequests: { nodes: [{ requestedReviewer: { login: 'Operator-login' } }] },
  reviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
}] } } } }]);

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
      config, runGh, request: planeFetch, now: () => now,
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
    const { get } = createTrackerWorkstreamsService({ config, readKey, request, runGh });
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
    const runGh = vi.fn().mockResolvedValueOnce(githubPages()).mockResolvedValueOnce('[]');
    const { get } = createTrackerWorkstreamsService({
      config: { ...config, workspaces: [{ ...config.workspaces[0], planeModules: ['Alerts'] }] },
      readKey, runGh, request: planeFetch,
    });
    const rows = (await get()).workstreams;
    attachReviews(rows, [{ ...pr, title: 'Maintenance', number: 10 }], config);
    expect(rows[0].unmatchedPrs).toMatchObject([{ number: 10 }]);
    expect((await get(true)).workstreams[0].issues[0].pullRequests).toEqual([]);
  });
});
