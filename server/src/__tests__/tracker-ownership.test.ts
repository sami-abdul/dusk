import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectLinearTrackers, collectPlaneTrackers, type TrackerReadResult } from '../collectors/trackers.js';
import {
  parseStoredGroups, planeModuleIssueId, resolveTrackerOwners, storedGroups, trackerItemWorkspace,
  type TrackerGroup, type TrackerSelectors,
} from '../collectors/tracker-ownership.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { personToday } from '../person-time.js';
import type { InboxCard, RuntimeConfig, TrackerItem, WorkspaceDefinition } from '../types.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-owner-'));
  fs.writeFileSync(path.join(dir, 'linear.env'), 'LINEAR_API_KEY=lin_test\n');
  fs.writeFileSync(path.join(dir, 'plane.env'), 'PLANE_API_KEY=plane_test\n');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

type Workspace = Partial<WorkspaceDefinition> & TrackerSelectors;
const ws = (id: string, extra: Partial<Workspace> = {}): WorkspaceDefinition => ({
  id, label: id, threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [], ...extra,
} as WorkspaceDefinition);

function runtime(workspaces: WorkspaceDefinition[]): RuntimeConfig {
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'missing.json'));
  return {
    ...loadConfig(dir),
    workspaces,
    linearEnvFile: path.join(dir, 'linear.env'),
    planeEnvFile: path.join(dir, 'plane.env'),
    planeBaseUrl: 'https://plane.example.test',
    planeWorkspaceSlug: 'demo',
    operatorEmail: 'operator@example.com',
    operatorNames: ['Operator'],
  };
}

const project = (id: string, name: string): TrackerGroup => ({ scope: 'linearProjects', entity: { id, name } });
const team = (key: string): TrackerGroup => ({ scope: 'linearTeams', entity: { id: 't-' + key, name: key, key } });

describe('the shared tracker owner rule', () => {
  // `visible` reads every Linear issue. `hidden` claims one project by name.
  const visible = ws('visible', { trackerSources: ['linear'] });
  const hidden = ws('hidden', { trackerSources: ['linear'], linearProjects: ['Invoices'] });

  it('gives an issue a workspace claims by name to that workspace alone, whichever is listed first', () => {
    for (const order of [[visible, hidden], [hidden, visible]]) {
      const config = { workspaces: order };
      expect(resolveTrackerOwners(order, 'linear', [team('APP'), project('p1', 'Invoices')]))
        .toEqual({ owners: [hidden], explicit: true });
      expect(trackerItemWorkspace(config, 'linear', [team('APP'), project('p1', 'Invoices')])).toBe('hidden');
      expect(trackerItemWorkspace(config, 'linear', [team('APP'), project('p2', 'Website')])).toBe('visible');
    }
  });

  it('files an issue under the most specific claim, then by the order of workspaces.json', () => {
    const byTeam = ws('team', { trackerSources: ['linear'], linearTeams: ['APP'] });
    const byProject = ws('project', { trackerSources: ['linear'], linearProjects: ['p1'] });
    const groups = [team('APP'), project('p1', 'Invoices')];
    expect(trackerItemWorkspace({ workspaces: [byTeam, byProject] }, 'linear', groups)).toBe('project');
    const second = ws('second', { trackerSources: ['linear'], linearTeams: ['app'] });
    expect(trackerItemWorkspace({ workspaces: [byTeam, second] }, 'linear', groups)).toBe('team');
  });

  it('leaves an issue nobody claims without a workspace once every owner names what it takes', () => {
    expect(trackerItemWorkspace({ workspaces: [hidden] }, 'linear', [team('APP'), project('p2', 'Website')])).toBeNull();
  });

  it('keeps the old rule on a host where no workspace lists the tracker', () => {
    const plain = [ws('first'), ws('second')];
    expect(trackerItemWorkspace({ workspaces: plain }, 'linear', [project('p1', 'Invoices')])).toBe('second');
    expect(trackerItemWorkspace({ workspaces: plain }, 'plane', [])).toBe('first');
  });

  it('ignores selectors that are not lists of names', () => {
    const broken = ws('broken', { trackerSources: ['linear'], linearProjects: 'Invoices' as unknown as string[] });
    expect(trackerItemWorkspace({ workspaces: [broken] }, 'linear', [project('p1', 'Invoices')])).toBe('broken');
  });

  it('keeps the groups with a stored row and reads back only well-formed ones', () => {
    const groups = [team('APP'), { ...project('p1', 'Invoices'), parent: 'Billing' }];
    expect(parseStoredGroups(storedGroups(groups))).toEqual([team('APP'), project('p1', 'Invoices')]);
    expect(parseStoredGroups('[{"scope":"githubRepos","entity":{"id":"x","name":"x"}}]')).toBeNull();
    expect(parseStoredGroups('not json')).toBeNull();
    expect(parseStoredGroups(null)).toBeNull();
  });

  it('reads the work item a module-issues row points at in each shape servers send', () => {
    expect(planeModuleIssueId({ id: 'link', issue: 'item' })).toBe('item');
    expect(planeModuleIssueId({ id: 'link', issue: { id: 'item' } })).toBe('item');
    expect(planeModuleIssueId({ id: 'link', issue_id: 'item' })).toBe('item');
    expect(planeModuleIssueId({ id: 'item' })).toBe('item');
    expect(planeModuleIssueId({})).toBeNull();
  });
});

const today = personToday();
const linearNode = (id: string, extra: Record<string, unknown> = {}) => ({
  id, identifier: id.toUpperCase(), title: `${id} title`, dueDate: today, priority: 2,
  url: `https://linear.example.test/${id}`, updatedAt: '2026-12-01T00:00:00.000Z',
  state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Operator' },
  team: { id: 't1', key: 'APP', name: 'Platform' }, project: null, ...extra,
});

function linearApi(nodes: unknown[], extra: (query: string, variables: Record<string, unknown>) => unknown = () => null) {
  const queries: string[] = [];
  const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const { query, variables = {} } = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    queries.push(query);
    const answer = extra(query, variables);
    if (answer) return Response.json(answer);
    return Response.json({ data: {
      viewer: { id: 'v1', name: 'Operator' },
      myIssues: { nodes, pageInfo: { hasNextPage: false, endCursor: null } },
      teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { queries, fetchMock };
}

describe('Linear Inbox items', () => {
  const visible = ws('visible', { trackerSources: ['linear'] });
  const hidden = ws('hidden', { trackerSources: ['linear'], linearProjects: ['Invoices'] });

  it('files an issue a hidden workspace claims under it, never under the first Linear workspace', async () => {
    const { queries } = linearApi([
      linearNode('a-1', { project: { id: 'p1', name: 'Invoices' } }),
      linearNode('a-2', { project: { id: 'p2', name: 'Website' } }),
      linearNode('a-3'),
    ]);
    const { items, error } = await collectLinearTrackers(runtime([visible, hidden]));
    expect(error).toBeNull();
    expect(items.map((i) => [i.issueKey, i.workspace])).toEqual([['A-1', 'hidden'], ['A-2', 'visible'], ['A-3', 'visible']]);
    expect(items[0].ownerScopes).toEqual([
      { scope: 'linearTeams', entity: { id: 't1', key: 'APP', name: 'Platform' } },
      { scope: 'linearProjects', entity: { id: 'p1', name: 'Invoices' } },
    ]);
    expect(queries[0]).toMatch(/team \{ id key name \}/);
    // Initiatives are read only when a workspace claims by initiative.
    expect(queries[0]).not.toMatch(/initiatives/);
  });

  it('drops an issue no workspace owns once every Linear workspace names what it takes', async () => {
    linearApi([linearNode('a-1', { project: { id: 'p1', name: 'Invoices' } }), linearNode('a-2')]);
    const { items } = await collectLinearTrackers(runtime([hidden]));
    expect(items.map((i) => i.issueKey)).toEqual(['A-1']);
  });

  it('reads every page of a project’s initiatives once when a workspace claims by initiative', async () => {
    const byInitiative = ws('hidden', { trackerSources: ['linear'], linearInitiatives: ['Billing'] });
    const firstPage = { nodes: [{ id: 'i0', name: 'Growth' }], pageInfo: { hasNextPage: true, endCursor: 'c1' } };
    const project = { id: 'p1', name: 'Invoices', initiatives: firstPage };
    const { queries } = linearApi(
      [linearNode('a-1', { project }), linearNode('a-2', { project }), linearNode('a-3')],
      (query, variables) => query.includes('CommandInboxProjectInitiatives')
        ? (expect(variables).toEqual({ id: 'p1', after: 'c1' }), { data: { project: { initiatives: {
          nodes: [{ id: 'i1', name: 'Billing' }], pageInfo: { hasNextPage: false, endCursor: null },
        } } } })
        : null,
    );
    const { items, error } = await collectLinearTrackers(runtime([visible, byInitiative]));
    expect(error).toBeNull();
    expect(items.map((i) => [i.issueKey, i.workspace])).toEqual([['A-1', 'hidden'], ['A-2', 'hidden'], ['A-3', 'visible']]);
    expect(queries.filter((q) => q.includes('CommandInboxProjectInitiatives'))).toHaveLength(1);
  });

  it('leaves an issue whose initiatives cannot be read where it was, and files every other one', async () => {
    const project = { id: 'p1', name: 'Invoices', initiatives: { nodes: [] } };
    linearApi([linearNode('a-1', { project }), linearNode('a-2')]);
    const byInitiative = ws('hidden', { trackerSources: ['linear'], linearInitiatives: ['Billing'] });
    const { items, error, keepIds } = await collectLinearTrackers(runtime([visible, byInitiative]));
    expect(error).toBeNull();
    expect(items.map((i) => [i.issueKey, i.workspace])).toEqual([['A-2', 'visible']]);
    expect(keepIds).toEqual(['linear:a-1']);
  });
});

interface PlaneFixture {
  projects?: unknown[];
  issues?: Record<string, unknown[]>;
  modules?: Record<string, unknown[] | number>;
  moduleIssues?: Record<string, unknown[] | number>;
}
function planeApi(fixture: PlaneFixture = {}) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const { pathname } = new URL(String(input));
    const route = pathname.replace('/api/v1/workspaces/demo/', '');
    const page = (results: unknown[]) => Response.json({ results, next_page_results: false });
    if (route === 'projects/') return page(fixture.projects ?? [
      { id: 'p1', name: 'Payments', identifier: 'PAY' }, { id: 'p2', name: 'Website', identifier: 'WEB' },
    ]);
    if (route === 'members/') return Response.json([{ id: 'm1', display_name: 'Operator', email: 'operator@example.com' }]);
    let match = route.match(/^projects\/([^/]+)\/states\/$/);
    if (match) return page([{ id: 's1', name: 'Todo', group: 'unstarted' }]);
    match = route.match(/^projects\/([^/]+)\/issues\/$/);
    if (match) return page(fixture.issues?.[match[1]] ?? []);
    match = route.match(/^projects\/([^/]+)\/modules\/$/);
    if (match) {
      const rows = fixture.modules?.[match[1]] ?? [];
      return typeof rows === 'number' ? new Response(null, { status: rows }) : page(rows);
    }
    match = route.match(/^projects\/[^/]+\/modules\/([^/]+)\/module-issues\/$/);
    if (match) {
      const rows = fixture.moduleIssues?.[match[1]] ?? [];
      return typeof rows === 'number' ? new Response(null, { status: rows }) : page(rows);
    }
    throw new Error('Unexpected request ' + route);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const planeIssue = (id: string, sequence: number) => ({
  id, sequence_id: sequence, name: `${id} title`, priority: 'high', state: 's1', assignees: ['m1'],
  target_date: today, updated_at: '2026-12-01T00:00:00.000Z',
});

describe('Plane Inbox items', () => {
  const visible = ws('visible', { trackerSources: ['plane'] });
  /** Whether the stored rows of these work items stay as they were after a read. */
  const stays = ({ keeps, account }: TrackerReadResult, ...ids: string[]) =>
    ids.map((id) => keeps?.({ id: `plane:${id}`, issueKey: id, mine: true, account: account ?? null }));

  it('files a work item a hidden workspace claims by project under it', async () => {
    planeApi({ issues: { p1: [planeIssue('w1', 1)], p2: [planeIssue('w2', 2)] } });
    const hidden = ws('hidden', { trackerSources: ['plane'], planeProjects: ['PAY'] });
    const { items, error } = await collectPlaneTrackers(runtime([visible, hidden]));
    expect(error).toBeNull();
    expect(items.map((i) => [i.issueKey, i.workspace])).toEqual([['PAY-1', 'hidden'], ['WEB-2', 'visible']]);
  });

  it('reads module membership through module-issues, keyed by the work item, and skips a removed module', async () => {
    const fetchMock = planeApi({
      issues: { p1: [planeIssue('w1', 1), planeIssue('w2', 2)], p2: [] },
      modules: { p1: [{ id: 'alerts', name: 'Alerts' }, { id: 'gone', name: 'Gone' }] },
      moduleIssues: { alerts: [{ id: 'link-row', issue: 'w1' }], gone: 404 },
    });
    const hidden = ws('hidden', { trackerSources: ['plane'], planeModules: ['Alerts'] });
    const { items, error } = await collectPlaneTrackers(runtime([visible, hidden]));
    expect(error).toBeNull();
    expect(items.map((i) => [i.issueKey, i.workspace])).toEqual([['PAY-1', 'hidden'], ['PAY-2', 'visible']]);
    expect(items[0].ownerScopes).toContainEqual({
      scope: 'planeModules', entity: { id: 'alerts', name: 'Alerts' }, parent: 'Payments',
    });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/modules/gone/module-issues/'))).toBe(true);
  });

  it('uses the modules a work item names when the server sends them', async () => {
    const fetchMock = planeApi({
      issues: { p1: [{ ...planeIssue('w1', 1), module_ids: ['alerts'] }, { ...planeIssue('w2', 2), module_ids: [] }] },
      modules: { p1: [{ id: 'alerts', name: 'Alerts' }] },
    });
    const hidden = ws('hidden', { trackerSources: ['plane'], planeModules: ['alerts'] });
    const { items } = await collectPlaneTrackers(runtime([visible, hidden]));
    expect(items.map((i) => [i.issueKey, i.workspace])).toEqual([['PAY-1', 'hidden'], ['PAY-2', 'visible']]);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('module-issues'))).toBe(false);
  });

  it('files nothing of a project when no module can be read, so a module’s owner never loses its items', async () => {
    planeApi({
      issues: { p1: [planeIssue('w1', 1)], p2: [] },
      modules: { p1: [{ id: 'alerts', name: 'Alerts' }] },
      moduleIssues: { alerts: 404 },
    });
    const hidden = ws('hidden', { trackerSources: ['plane'], planeModules: ['Alerts'] });
    const read = await collectPlaneTrackers(runtime([visible, hidden]));
    expect(read).toMatchObject({ items: [], error: null, unread: 'PAY module membership unavailable' });
    expect(stays(read, 'p1:w1', 'p2:w9')).toEqual([true, false]);
  });

  it('fails a project closed when its module list is missing and a workspace claims by module', async () => {
    planeApi({
      issues: { p1: [planeIssue('w1', 1)], p2: [planeIssue('w2', 2)] },
      modules: { p1: 404, p2: [] },
    });
    const hidden = ws('hidden', { trackerSources: ['plane'], planeModules: ['Alerts'] });
    const read = await collectPlaneTrackers(runtime([visible, hidden]));
    // PAY's items could belong to the hidden module's owner, so none of them is filed anywhere.
    expect(read).toMatchObject({ error: null, unread: 'PAY module list unavailable' });
    expect(read.items.map((i) => [i.issueKey, i.workspace])).toEqual([['WEB-2', 'visible']]);
    expect(stays(read, 'p1:w1', 'p2:w2')).toEqual([true, false]);
  });

  it('fails a project closed when a claimed module\'s members cannot be read, even if other modules can', async () => {
    planeApi({
      issues: { p1: [planeIssue('w1', 1), planeIssue('w2', 2)], p2: [] },
      modules: { p1: [{ id: 'alerts', name: 'Alerts' }, { id: 'other', name: 'Other' }] },
      moduleIssues: { alerts: 404, other: [{ id: 'link', issue: 'w2' }] },
    });
    const hidden = ws('hidden', { trackerSources: ['plane'], planeModules: ['Alerts'] });
    const read = await collectPlaneTrackers(runtime([visible, hidden]));
    expect(read).toMatchObject({ items: [], error: null, unread: 'PAY module membership unavailable' });
    expect(stays(read, 'p1:w1', 'p1:w2')).toEqual([true, true]);
  });

  it('does not read a project no workspace could own', async () => {
    const fetchMock = planeApi({ issues: { p1: [planeIssue('w1', 1)], p2: [planeIssue('w2', 2)] } });
    const only = ws('hidden', { trackerSources: ['plane'], planeProjects: ['Payments'] });
    const { items } = await collectPlaneTrackers(runtime([only]));
    expect(items.map((i) => i.issueKey)).toEqual(['PAY-1']);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/projects/p2/'))).toBe(false);
  });
});

describe('stored tracker rows of a retired workspace', () => {
  const visible = ws('visible', { trackerSources: ['linear'] });
  const hidden = ws('hidden', { trackerSources: ['linear'], linearProjects: ['Invoices'] });
  const item = (id: string, extra: Partial<TrackerItem> = {}): TrackerItem => ({
    id, source: 'linear', workspace: 'retired', issueKey: id, title: id, stateName: 'Todo', stateGroup: 'unstarted',
    priority: 'normal', assigneeName: 'Operator', ownerBucket: 'me', dueDate: today, isOverdue: false,
    isDueToday: true, url: null, projectName: null, updatedAt: '2026-12-01T00:00:00.000Z', ...extra,
  });
  const triage = (id: string, itemIds: string[]): Omit<InboxCard, 'updatedAt'> => ({
    id, fingerprint: id, kind: 'tracker_triage', workspace: 'retired', priority: 'normal', basePriority: 'normal',
    score: 55, status: 'open', title: id, summary: id, body: id, recommendedDefault: null, defaultDeadlinePkt: null,
    reversibleDefault: false, items: [], threadId: null, threadTitle: null, threadLink: null, sourceRef: 'tracker:retired',
    sender: 'Linear', channel: 'Linear', buriedTurns: 0, askCreatedAt: '2026-12-01T00:00:00.000Z', snoozedUntil: null,
    resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: { trackerItemIds: itemIds },
  });

  it('moves each row by the same owner rule and closes a card none of whose items has an owner', () => {
    const store = new Store(path.join(dir, 'inbox.sqlite'));
    try {
      store.replaceTrackerItems('linear', [
        { ...item('claimed'), ownerScopes: [team('APP'), project('p1', 'Invoices')] },
        { ...item('unclaimed'), ownerScopes: [team('APP'), project('p2', 'Website')] },
        item('legacy'),
      ]);
      store.upsertCard(triage('card-claimed', ['claimed']));
      store.upsertCard(triage('card-legacy', ['legacy']));

      store.remapRetiredWorkspaces(runtime([visible, hidden]), today);

      expect(store.listTrackerItems().map((t) => [t.id, t.workspace]).sort()).toEqual([
        ['claimed', 'hidden'], ['unclaimed', 'visible'],
      ]);
      const cards = new Map(store.listCards().map((c) => [c.id, c]));
      expect(cards.get('card-claimed')).toMatchObject({ workspace: 'hidden', sourceRef: 'tracker:hidden', status: 'open' });
      expect(cards.get('card-legacy')).toMatchObject({ status: 'done', resolutionNote: 'all_due_items_cleared' });
    } finally {
      store.close();
    }
  });

  it('leaves what the person put off until its time, beside the card of the day', () => {
    const store = new Store(path.join(dir, 'inbox.sqlite'));
    try {
      store.replaceTrackerItems('linear', ['now', 'also-now', 'later', 'much-later'].map((id) => item(id)));
      const snoozedUntil = new Date(Date.now() + 86_400_000).toISOString();
      for (const id of ['now', 'also-now']) store.upsertCard(triage(`card-${id}`, [id]));
      for (const id of ['later', 'much-later']) store.upsertCard({ ...triage(`card-${id}`, [id]), status: 'snoozed', snoozedUntil });

      store.remapRetiredWorkspaces(runtime([visible]), today);

      expect(store.listCards().map((card) => [card.id, card.workspace, card.status, card.snoozedUntil]).sort()).toEqual([
        ['card-also-now', 'visible', 'done', null], ['card-later', 'visible', 'snoozed', snoozedUntil],
        ['card-much-later', 'visible', 'snoozed', snoozedUntil], ['card-now', 'visible', 'open', null],
      ]);
    } finally {
      store.close();
    }
  });

  it('leaves the card of the day open beside one that the person put away in the workspace it goes to', () => {
    const store = new Store(path.join(dir, 'inbox.sqlite'));
    try {
      store.replaceTrackerItems('linear', [item('now'), item('later', { workspace: 'visible' })]);
      store.upsertCard({
        ...triage('card-later', ['later']), workspace: 'visible', fingerprint: store.triageCardsOf('visible', today).next,
        status: 'snoozed', snoozedUntil: new Date(Date.now() + 86_400_000).toISOString(),
      });
      store.upsertCard(triage('card-now', ['now']));

      store.remapRetiredWorkspaces(runtime([visible]), today);

      expect(store.triageCardsOf('visible', today).cards.map(({ id, status }) => [id, status]))
        .toEqual([['card-later', 'snoozed'], ['card-now', 'open']]);
    } finally {
      store.close();
    }
  });

  it('moves a rule about a thread by the name of the thread, and leaves other rules where they are', () => {
    const store = new Store(path.join(dir, 'inbox.sqlite'));
    try {
      const rule = { ruleType: 'suppress', matchField: 'thread_id', priorityOverride: null, reason: '', active: true } as const;
      store.addRule({ ...rule, workspace: 'retired', matchValue: 'gone', matchName: 'Studio launch' });
      store.addRule({ ...rule, workspace: 'visible', matchValue: 'here', matchName: 'Studio plans' });
      store.addRule({ ...rule, workspace: null, matchValue: 'anywhere', matchName: 'Studio notes' });
      store.remapRetiredWorkspaces(runtime([visible, ws('studio', { threadTitlePatterns: ['studio'] })]), today);
      expect(Object.fromEntries(store.listRules().map((r) => [r.matchValue, r.workspace])))
        .toEqual({ gone: 'studio', here: 'visible', anywhere: null });
    } finally {
      store.close();
    }
  });

  it('still moves rows from an older build when no workspace names what it takes', () => {
    const store = new Store(path.join(dir, 'inbox.sqlite'));
    try {
      store.replaceTrackerItems('linear', [item('legacy')]);
      store.remapRetiredWorkspaces(runtime([ws('other'), visible]), today);
      expect(store.listTrackerItems().map((t) => t.workspace)).toEqual(['visible']);
    } finally {
      store.close();
    }
  });
});
