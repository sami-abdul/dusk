import type {
  RuntimeConfig, StateGroup, Tracker, TrackerIssue, TrackerWorkstream, WorkspaceDefinition,
} from '../types.js';

/** What the trackers hold. The operator's choice of context is added to each response. */
export type SourceWorkstream = Omit<TrackerWorkstream, 'contextId' | 'contextLabel'>;

// Optional selectors on each runtime workspace. Existing trackerSources entries need no migration.
export interface TrackerWorkspace extends Pick<WorkspaceDefinition, 'id' | 'label'> {
  trackerSources?: WorkspaceDefinition['trackerSources'];
  planeProjects?: string[];
  planeModules?: string[];
  linearTeams?: string[];
  linearProjects?: string[];
  linearInitiatives?: string[];
  githubRepos?: string[];
  githubOrgs?: string[];
}

export interface TrackerConfig extends Pick<RuntimeConfig,
  'linearEnvFile' | 'linearEnvVar' | 'planeBaseUrl' | 'planeWorkspaceSlug' | 'planeEnvFile' |
  'operatorNames' | 'prReviewerRules'> {
  workspaces: TrackerWorkspace[];
}

interface Named { id: string; name: string; identifier?: string; key?: string }
type Scope = 'planeProjects' | 'planeModules' | 'linearTeams' | 'linearProjects' | 'linearInitiatives';
interface Group { scope: Scope; entity: Named; parent?: string }

function matches(entity: Named, ids?: string[]) {
  return ids?.some(id => [entity.id, entity.name, entity.identifier, entity.key]
    .some(value => value?.toLowerCase() === id.trim().toLowerCase()));
}

export function streamFor(ws: TrackerWorkspace, tracker: SourceWorkstream['tracker'], id: string, title: string, parent?: string): SourceWorkstream {
  return {
    // Assignments are saved under this ID, so it has to stay the same from one read to the next.
    id: [ws.id, tracker, id].join(':'), workspaceId: ws.id, workspaceLabel: ws.label,
    tracker, title, parent: parent ?? null, issues: [], unmatchedPrs: [],
  };
}

class Groups {
  private readonly streams = new Map<string, SourceWorkstream>();

  constructor(private tracker: Tracker, private workspaces: TrackerWorkspace[]) {}

  add(issue: TrackerIssue, groups: Group[], defaultScope: Scope) {
    // Explicit mappings take precedence over the first unscoped tracker workspace.
    const scopes: Scope[] = this.tracker === 'plane'
      ? ['planeModules', 'planeProjects'] : ['linearProjects', 'linearInitiatives', 'linearTeams'];
    const owners = this.workspaces.filter(ws => ws.trackerSources?.includes(this.tracker));
    const selected = owners.filter(ws => groups.some(g => matches(g.entity, ws[g.scope])));
    const fallback = owners.find(ws => !scopes.some(scope => ws[scope]?.length));
    for (const ws of selected.length ? selected : fallback ? [fallback] : []) {
      const targets = selected.length
        ? groups.filter(g => matches(g.entity, ws[g.scope]))
        : groups.filter(g => g.scope === defaultScope);
      for (const { scope, entity, parent } of targets) {
        const id = scope + ':' + entity.id;
        const key = ws.id + ':' + id;
        let stream = this.streams.get(key);
        if (!stream) {
          stream = streamFor(ws, this.tracker, id, entity.name, parent);
          this.streams.set(key, stream);
        }
        stream.issues.push({ ...issue, pullRequests: [] });
      }
    }
  }

  list() {
    return [...this.streams.values()];
  }
}

function category(value: string): StateGroup {
  if (value === 'canceled') return 'cancelled';
  if (value === 'triage') return 'backlog';
  if (['backlog', 'started', 'completed', 'cancelled'].includes(value)) return value as StateGroup;
  return 'unstarted';
}

export async function mapLimited<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>) {
  const results: R[] = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function advance(cursor: string | null | undefined, seen: Set<string>) {
  if (!cursor || seen.has(cursor)) throw new Error('Pagination did not advance');
  seen.add(cursor);
  return cursor;
}

interface Connection<T> { nodes: T[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } }
interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  priority: number;
  priorityLabel?: string;
  url: string;
  updatedAt: string;
  state: { name: string; type: string; color: string };
  assignee?: Named;
  team: Named;
  project?: Named & { initiatives?: Connection<Named> };
  labels?: Connection<Named>;
}

const linearQuery = `
  query TrackerIssues($after: String) {
    issues(first: 50, after: $after, orderBy: updatedAt) {
      nodes {
        id identifier title priority priorityLabel url updatedAt
        state { name type color }
        assignee { name }
        team { id key name }
        project { id name initiatives(first: 5) { nodes { id name } pageInfo { hasNextPage endCursor } } }
        labels(first: 15) { nodes { id name } pageInfo { hasNextPage endCursor } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

export async function readLinear(config: TrackerConfig, key: string, request: typeof fetch) {
  const groups = new Groups('linear', config.workspaces);
  async function query<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await request('https://api.linear.app/graphql', {
      method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }), redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error('Linear unavailable');
    const json = await response.json() as { data: T; errors?: unknown[] };
    if (json.errors?.length || !json.data) throw new Error('Linear query failed');
    return json.data;
  }

  async function related(first: Connection<Named> | undefined, field: 'labels' | 'initiatives', id: string) {
    const nodes = [...(first?.nodes ?? [])];
    const seen = new Set<string>();
    let page = first;
    while (page?.pageInfo?.hasNextPage) {
      const after = advance(page.pageInfo.endCursor, seen);
      const next = await query<{ item: { related: Connection<Named> } }>(`
        query Related($id: String!, $after: String!) {
          item: ${field === 'labels' ? 'issue' : 'project'}(id: $id) {
            related: ${field}(first: 50, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } }
          }
        }`, { after, id });
      page = next.item.related;
      nodes.push(...page.nodes);
    }
    return nodes;
  }

  const seen = new Set<string>();
  const issues = new Map<string, LinearIssue>();
  let after: string | null = null;
  do {
    const data: { issues: Connection<LinearIssue> } = await query(linearQuery, { after });
    for (const issue of data.issues.nodes) if (!issues.has(issue.id)) issues.set(issue.id, issue);
    const info = data.issues.pageInfo;
    after = info?.hasNextPage ? advance(info.endCursor, seen) : null;
  } while (after);

  const initiativeCache = new Map<string, Named[]>();
  for (const issue of issues.values()) {
    const { team, project, state } = issue;
    const scopes: Group[] = [{ scope: 'linearTeams', entity: team }];
    if (project) {
      const initiatives = initiativeCache.get(project.id) ?? await related(project.initiatives, 'initiatives', project.id);
      initiativeCache.set(project.id, initiatives);
      scopes.push({ scope: 'linearProjects', entity: project, parent: initiatives.map(i => i.name).join(', ') || team.name });
      for (const entity of initiatives) scopes.push({ scope: 'linearInitiatives', entity });
    }
    const labels = await related(issue.labels, 'labels', issue.id);
    groups.add({
      id: issue.id, issueKey: issue.identifier, title: issue.title, url: issue.url,
      priority: issue.priorityLabel || ['None', 'Urgent', 'High', 'Medium', 'Low'][issue.priority] || 'None',
      stateName: state.name, stateGroup: category(state.type), stateColor: state.color ?? null,
      assigneeName: issue.assignee?.name ?? null, labels: labels.map(l => l.name),
      updatedAt: issue.updatedAt, pullRequests: [],
    }, scopes, project ? 'linearProjects' : 'linearTeams');
  }
  return groups.list();
}

interface PlaneState extends Named { group: string; color?: string }
interface PlaneMember { id: string; display_name?: string; first_name?: string; last_name?: string }
interface PlaneIssue extends Named {
  sequence_id: number;
  state: string | PlaneState;
  priority?: string | null;
  updated_at: string;
  assignees?: (string | PlaneMember)[];
  labels?: (string | Named)[];
  modules?: (string | Named)[];
  module_ids?: string[];
  module?: string | Named | (string | Named)[] | null;
}

export async function readPlane(config: TrackerConfig, key: string, request: typeof fetch) {
  const groups = new Groups('plane', config.workspaces);
  const root = config.planeBaseUrl.replace(/\/+$/, '');
  const slug = encodeURIComponent(config.planeWorkspaceSlug);
  const base = root + '/api/v1/workspaces/' + slug + '/';
  async function list<T extends { id: string }>(route: string, expand?: string): Promise<Map<string, T>> {
    const items = new Map<string, T>();
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const url = new URL(base + route + '/');
      url.searchParams.set('per_page', '100');
      if (cursor) url.searchParams.set('cursor', cursor);
      if (expand) url.searchParams.set('expand', expand);
      const res = await request(url.href, {
        headers: { 'X-API-Key': key, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        if (res.status === 400 && expand) return list<T>(route);
        if (res.status === 404 && route.endsWith('/modules')) return items;
        // Older self-hosted instances expose issues instead of work-items.
        if (res.status === 404 && route.endsWith('/work-items')) {
          return list<T>(route.replace(/work-items$/, 'issues'));
        }
        throw new Error('Plane unavailable');
      }
      const page = await res.json() as T[] | { results: T[]; next_page_results?: boolean; next_cursor?: string; next?: string };
      const rows = Array.isArray(page) ? page : page.results;
      for (const item of rows) if (!items.has(item.id)) items.set(item.id, item);
      // Never send a key to a next URL supplied by the tracker.
      cursor = !Array.isArray(page) && (page.next_page_results || page.next)
        ? advance(page.next_cursor || (page.next && new URL(page.next, url).searchParams.get('cursor')), seen)
        : null;
    } while (cursor);
    return items;
  }

  let members: Promise<Map<string, PlaneMember>> | undefined;
  async function loadMembers() {
    const rows = await list<PlaneMember & { member?: PlaneMember }>('members');
    return new Map([...rows.values()].map(row => {
      const m = row.member ?? row;
      return [m.id, m];
    }));
  }
  const projects = await list<Named>('projects');
  const owners = config.workspaces.filter(w => w.trackerSources?.includes('plane'));
  const wanted = [...projects.values()].filter(p =>
    owners.some(w => !w.planeProjects?.length || w.planeModules?.length || matches(p, w.planeProjects)));
  await mapLimited(wanted, 3, async project => {
    const prefix = 'projects/' + encodeURIComponent(project.id);
    const issues = await list<PlaneIssue>(prefix + '/work-items', 'state,assignees,labels,module');
    const rows = [...issues.values()];
    const states = rows.some(row => typeof row.state === 'string' || !row.state?.color)
      ? await list<PlaneState>(prefix + '/states') : new Map<string, PlaneState>();
    const labels = rows.some(row => row.labels?.some(l => typeof l === 'string'))
      ? await list<Named>(prefix + '/labels') : new Map<string, Named>();
    const assignees = rows.some(row => row.assignees?.some(m => typeof m === 'string'))
      ? await (members ??= loadMembers()) : new Map<string, PlaneMember>();
    const modulesOf = (row: PlaneIssue) => row.modules ?? row.module_ids ??
      (Array.isArray(row.module) ? row.module : row.module ? [row.module] : []);
    // Some v1 servers expose membership only through the per-module collection.
    const separateMembership = rows.length > 0 && rows.every(row =>
      row.modules === undefined && row.module_ids === undefined && row.module === undefined);
    const modules = separateMembership || rows.some(row => modulesOf(row).some(m => typeof m === 'string'))
      ? await list<Named>(prefix + '/modules') : new Map<string, Named>();
    if (separateMembership) {
      for (const mod of modules.values()) {
        const linked = await list<{ id: string }>(prefix + '/modules/' + encodeURIComponent(mod.id) + '/module-issues');
        for (const id of linked.keys()) {
          const row = issues.get(id);
          if (row) (row.modules ??= []).push(mod);
        }
      }
    }

    for (const row of rows) {
      const state = typeof row.state === 'string' ? states.get(row.state) : states.get(row.state.id) ?? row.state;
      if (!state) throw new Error('Unknown Plane state');
      const names = row.assignees?.map(ref => {
        const m = typeof ref === 'string' ? assignees.get(ref) : ref;
        return m?.display_name || [m?.first_name, m?.last_name].filter(Boolean).join(' ');
      }).filter(Boolean);
      const scopes: Group[] = [{ scope: 'planeProjects', entity: project }];
      for (const ref of modulesOf(row)) {
        const entity = typeof ref === 'string' ? modules.get(ref) : ref;
        if (entity) scopes.push({ scope: 'planeModules', entity, parent: project.name });
      }
      groups.add({
        id: row.id, issueKey: project.identifier + '-' + row.sequence_id, title: row.name,
        url: root + '/' + slug + '/' + prefix + '/issues/' + encodeURIComponent(row.id),
        stateName: state.name, stateGroup: category(state.group), stateColor: state.color ?? null,
        priority: row.priority || 'none', assigneeName: names?.join(', ') || null,
        labels: (row.labels ?? []).flatMap(l => typeof l === 'string' ? labels.get(l)?.name ?? [] : l.name),
        updatedAt: row.updated_at ?? null, pullRequests: [],
      }, scopes, scopes.length > 1 ? 'planeModules' : 'planeProjects');
    }
  });
  return groups.list();
}
