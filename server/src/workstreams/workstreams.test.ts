import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { createApp } from '../index.js';
import { describe, expect, it, vi } from 'vitest';
import { attachReviews, describePr, readGitHub, type GitHubPr } from './github.js';
import { registerTrackerWorkstreamsRoutes } from './routes.js';
import { CACHE_MS, createTrackerWorkstreamsService } from './service.js';
import { PAGE_LIMIT, readLinear, readPlane, streamFor, type TrackerConfig } from './sources.js';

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
  stateColor: null, priority: 'none', assigneeName: null, labels: [], updatedAt: null, pullRequests: [],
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
    await expect(readPlane(config, readKey(), gone)).rejects.toThrow('Plane module membership unavailable');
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
    const { get } = createTrackerWorkstreamsService({ config: linearOnly, readKey, request, runGh: async () => '[]' });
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
    expect(calls).toBe(PAGE_LIMIT);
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
      }] } },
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
      config, request: planeFetch, runGh: async () => '[]', broadcast,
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

  it('reads the trackers on the server’s schedule only while a window listens, and says so', async () => {
    vi.useFakeTimers();
    let listening = false;
    let now = Date.parse(timestamp);
    const broadcast = vi.fn();
    const runGh = vi.fn(async () => '[]');
    const app = Fastify();
    registerTrackerWorkstreamsRoutes(app, {
      config, request: planeFetch, runGh, broadcast, listening: () => listening, refreshMs: 60_000, now: () => now,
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
});
