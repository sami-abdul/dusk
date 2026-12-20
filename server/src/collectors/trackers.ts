import { readEnvValue } from './tracker-credentials.js';
import {
  planeModuleClaimed, planeModuleIssueId, planeModuleRefs, planeProjectWanted, selectorsUse, trackerItemWorkspace,
  type TrackerEntity, type TrackerGroup,
} from './tracker-ownership.js';
import type { Priority, RuntimeConfig, TrackerItem } from '../types.js';

/** A tracker row with the groups its owner was worked out from. Only the server keeps them. */
export type OwnedTrackerItem = TrackerItem & { ownerScopes: TrackerGroup[] };

export function getTodayPkt(): string {
  const pkt = new Date(Date.now() + 5 * 3600 * 1000);
  return pkt.toISOString().slice(0, 10);
}

function mapLinearPriority(p: number | null | undefined): Priority {
  if (p === 1) return 'urgent';
  if (p === 2) return 'high';
  if (p === 4) return 'low';
  return 'normal';
}

function mapPlanePriority(p: string | null | undefined): Priority {
  const low = (p ?? '').toLowerCase();
  if (low === 'urgent') return 'urgent';
  if (low === 'high') return 'high';
  if (low === 'low') return 'low';
  return 'normal';
}

const GENERIC_OPERATOR_PRONOUNS = new Set(['me', 'you', 'i', 'myself', 'operator']);

function operatorMatchRank(
  config: RuntimeConfig,
  name: string,
  email: string
): 0 | 1 | 2 {
  const lowEmail = email.trim().toLowerCase();
  const lowName = name.trim().toLowerCase();
  const configEmail = (config.operatorEmail ?? '').trim().toLowerCase();
  if (configEmail) {
    // Support either an exact email (`operator@example.com`) or a local-part prefix (`operator@`).
    // Never match suffix/substring emails like `other.operator@example.com`, and never fall back
    // to a name token when a member carries a conflicting email address.
    const matchesEmail = configEmail.endsWith('@')
      ? lowEmail.startsWith(configEmail)
      : lowEmail === configEmail;
    if (matchesEmail) return 2;
    if (lowEmail) return 0;
  }
  // Exact or whole-word match against non-generic configured operator names (rank 1)
  const matchedName = config.operatorNames.some((n) => {
    const clean = n.trim().toLowerCase();
    if (clean.length < 3 || GENERIC_OPERATOR_PRONOUNS.has(clean)) return false;
    return lowName === clean || lowName.split(/\s+/).includes(clean);
  });
  return matchedName ? 1 : 0;
}

export async function collectLinearTrackers(config: RuntimeConfig): Promise<{
  items: OwnedTrackerItem[];
  error: string | null;
}> {
  const apiKey = readEnvValue(config.linearEnvFile, [config.linearEnvVar, 'LINEAR_API_KEY']);
  if (!apiKey) {
    return { items: [], error: 'Linear API key file not configured' };
  }

  const todayPkt = getTodayPkt();
  // Initiatives are read only when a workspace claims issues by initiative.
  const wantsInitiatives = selectorsUse(config.workspaces, 'linear', 'linearInitiatives');
  const initiativeFields = wantsInitiatives
    ? 'initiatives(first: 10) { nodes { id name } pageInfo { hasNextPage endCursor } }'
    : '';

  const issueFields = `
    id
    identifier
    title
    dueDate
    priority
    url
    updatedAt
    state { name type }
    assignee { id name }
    team { id key name }
    project { id name ${initiativeFields} }
  `;

  const initialQuery = `
    query CommandInboxIssues {
      viewer { id name }
      myIssues: issues(
        first: 100
        filter: { assignee: { isMe: { eq: true } }, state: { type: { nin: ["completed", "canceled"] } } }
        orderBy: updatedAt
      ) {
        nodes { ${issueFields} }
        pageInfo { hasNextPage endCursor }
      }
      teamIssues: issues(
        first: 100
        filter: { state: { type: { nin: ["completed", "canceled"] } } }
        orderBy: updatedAt
      ) {
        nodes { ${issueFields} }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;

  const nextMyIssuesQuery = `
    query CommandInboxMyIssuesPage($after: String!) {
      myIssues: issues(
        first: 100
        after: $after
        filter: { assignee: { isMe: { eq: true } }, state: { type: { nin: ["completed", "canceled"] } } }
        orderBy: updatedAt
      ) {
        nodes { ${issueFields} }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;

  type LinearNode = {
    id: string;
    identifier: string;
    title: string;
    dueDate: string | null;
    priority: number;
    url: string;
    updatedAt: string;
    state: { name: string; type: string };
    assignee: { id: string; name: string } | null;
    team?: TrackerEntity | null;
    project: (TrackerEntity & { initiatives?: { nodes?: TrackerEntity[]; pageInfo?: LinearPageInfo } }) | null;
  };
  type LinearPageInfo = { hasNextPage?: boolean; endCursor?: string | null };
  type LinearConnection = { nodes?: LinearNode[]; pageInfo?: LinearPageInfo };

  async function linearQuery<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    const res = await fetch('https://api.linear.app/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: apiKey! },
      body: JSON.stringify({ query, variables }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`Linear HTTP ${res.status}`);
    const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (json.errors && json.errors.length > 0) throw new Error(json.errors[0].message);
    if (!json.data) throw new Error('Linear response malformed');
    return json.data;
  }

  // The rest of a project's initiatives, when the first page did not hold them all.
  const initiativesByProject = new Map<string, TrackerEntity[]>();
  async function projectInitiatives(project: NonNullable<LinearNode['project']>): Promise<TrackerEntity[]> {
    const cached = initiativesByProject.get(project.id);
    if (cached) return cached;
    const first = project.initiatives;
    if (!Array.isArray(first?.nodes) || typeof first.pageInfo?.hasNextPage !== 'boolean') {
      throw new Error('Linear initiatives response malformed');
    }
    const nodes = [...first.nodes];
    let info = first.pageInfo;
    const seen = new Set<string>();
    for (let pages = 1; info.hasNextPage; pages++) {
      const after = info.endCursor;
      if (!after || seen.has(after) || pages >= 10) throw new Error('Linear initiatives pagination incomplete');
      seen.add(after);
      const data = await linearQuery<{ project?: { initiatives?: { nodes?: TrackerEntity[]; pageInfo?: LinearPageInfo } } }>(`
        query CommandInboxProjectInitiatives($id: String!, $after: String!) {
          project(id: $id) { initiatives(first: 50, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }
        }`, { id: project.id, after });
      const page = data.project?.initiatives;
      if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== 'boolean') {
        throw new Error('Linear initiatives response malformed');
      }
      nodes.push(...page.nodes);
      info = page.pageInfo;
    }
    initiativesByProject.set(project.id, nodes);
    return nodes;
  }

  try {
    const res = await fetch('https://api.linear.app/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: apiKey,
      },
      body: JSON.stringify({ query: initialQuery }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      return { items: [], error: `Linear HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      data?: {
        viewer?: { id?: string; name?: string } | null;
        myIssues?: LinearConnection;
        teamIssues?: LinearConnection;
      };
      errors?: { message: string }[];
    };
    if (json.errors && json.errors.length > 0) {
      return { items: [], error: json.errors[0].message };
    }

    const viewerId = json.data?.viewer?.id?.trim() ?? '';
    if (!viewerId) {
      return { items: [], error: 'Linear viewer missing from GraphQL response' };
    }

    const mergedMap = new Map<string, LinearNode>();
    const rawMyNodes = json.data?.myIssues?.nodes;
    if (!Array.isArray(rawMyNodes)) {
      return { items: [], error: 'Linear assigned issues response malformed (missing nodes)' };
    }
    if (json.data?.teamIssues !== undefined && !Array.isArray(json.data.teamIssues.nodes)) {
      return { items: [], error: 'Linear team issues response malformed (missing nodes)' };
    }
    const firstMyNodes = rawMyNodes;
    for (const n of firstMyNodes) mergedMap.set(n.id, n);

    let myPageInfo = json.data?.myIssues?.pageInfo;
    if (!myPageInfo && firstMyNodes.length >= 60) {
      return {
        items: [],
        error: 'Linear assigned issues reached page cap without pagination metadata',
      };
    }

    let cursor = myPageInfo?.endCursor ?? null;
    let hasNext = Boolean(myPageInfo?.hasNextPage);
    let pages = 1;
    const seenCursors = new Set<string>();
    while (hasNext && pages < 10) {
      if (!cursor || seenCursors.has(cursor)) {
        return { items: [], error: 'Linear assigned issues pagination incomplete' };
      }
      seenCursors.add(cursor);
      pages++;
      const pageRes = await fetch('https://api.linear.app/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: apiKey,
        },
        body: JSON.stringify({ query: nextMyIssuesQuery, variables: { after: cursor } }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (!pageRes.ok) {
        return { items: [], error: `Linear pagination HTTP ${pageRes.status}` };
      }
      const pageJson = (await pageRes.json()) as {
        data?: { myIssues?: LinearConnection };
        errors?: { message: string }[];
      };
      if (pageJson.errors && pageJson.errors.length > 0) {
        return { items: [], error: pageJson.errors[0].message };
      }
      const rawNextNodes = pageJson.data?.myIssues?.nodes;
      if (!Array.isArray(rawNextNodes)) {
        return { items: [], error: 'Linear assigned issues pagination response malformed' };
      }
      const nextNodes = rawNextNodes;
      let added = 0;
      for (const n of nextNodes) {
        if (!mergedMap.has(n.id)) added++;
        mergedMap.set(n.id, n);
      }
      myPageInfo = pageJson.data?.myIssues?.pageInfo;
      if (!myPageInfo || typeof myPageInfo.hasNextPage !== 'boolean') {
        return { items: [], error: 'Linear assigned issues pagination metadata missing on subsequent page' };
      }
      hasNext = myPageInfo.hasNextPage;
      cursor = myPageInfo.endCursor ?? null;
      if (hasNext && added === 0) {
        return { items: [], error: 'Linear assigned issues pagination did not advance' };
      }
    }
    if (hasNext) {
      return { items: [], error: 'Linear assigned issues truncated after 10 pages' };
    }

    for (const n of json.data?.teamIssues?.nodes ?? []) {
      if (!mergedMap.has(n.id)) mergedMap.set(n.id, n);
    }
    const nodes = Array.from(mergedMap.values());
    const items: OwnedTrackerItem[] = [];
    for (const n of nodes) {
      // The same groups and rule as the Workstreams view decide which workspace files the issue.
      const ownerScopes: TrackerGroup[] = [];
      if (n.team?.id) ownerScopes.push({ scope: 'linearTeams', entity: n.team });
      if (n.project?.id) {
        ownerScopes.push({ scope: 'linearProjects', entity: n.project });
        if (wantsInitiatives) {
          for (const entity of await projectInitiatives(n.project)) {
            ownerScopes.push({ scope: 'linearInitiatives', entity });
          }
        }
      }
      const workspace = trackerItemWorkspace(config, 'linear', ownerScopes);
      if (!workspace) continue;
      const due = n.dueDate ? n.dueDate.slice(0, 10) : null;
      const isOverdue = Boolean(due && due < todayPkt);
      const isDueToday = Boolean(due && due === todayPkt);
      const ownerBucket: TrackerItem['ownerBucket'] = !n.assignee
        ? 'unassigned'
        : n.assignee.id === viewerId
          ? 'me'
          : 'others';
      items.push({
        id: `linear:${n.id}`,
        source: 'linear',
        workspace,
        issueKey: n.identifier,
        title: n.title,
        stateName: n.state.name,
        stateGroup: n.state.type,
        priority: mapLinearPriority(n.priority),
        assigneeName: n.assignee?.name ?? null,
        ownerBucket,
        dueDate: due,
        isOverdue,
        isDueToday,
        url: n.url,
        projectName: n.project?.name ?? null,
        updatedAt: n.updatedAt,
        ownerScopes,
      });
    }
    return { items, error: null };
  } catch (err) {
    return { items: [], error: `Linear fetch error: ${(err as Error).message}` };
  }
}

interface PlaneMemberRaw {
  member?: { id?: string; display_name?: string; first_name?: string; email?: string };
  id?: string;
  display_name?: string;
  first_name?: string;
  email?: string;
}

export async function collectPlaneTrackers(config: RuntimeConfig): Promise<{
  items: OwnedTrackerItem[];
  error: string | null;
}> {
  if (!config.planeBaseUrl || !config.planeWorkspaceSlug) {
    return { items: [], error: 'Plane workspace not configured' };
  }
  const apiKey = readEnvValue(config.planeEnvFile, ['PLANE_API_KEY']);
  if (!apiKey) {
    return { items: [], error: 'Plane API key file not configured' };
  }

  const todayPkt = getTodayPkt();
  // Module membership is read only when a workspace claims work items by module.
  const wantsModules = selectorsUse(config.workspaces, 'plane', 'planeModules');

  const headers = { 'X-API-Key': apiKey, Accept: 'application/json' };
  const base = `${config.planeBaseUrl.replace(/\/$/, '')}/api/v1/workspaces/${config.planeWorkspaceSlug}`;

  /** Every row of one paged Plane list, or why it could not be read whole. */
  async function readAll<T>(route: string): Promise<{ rows: T[] } | { status: number | null; error: string }> {
    const rows: T[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let pages = 1; pages <= 10; pages++) {
      const url = `${base}/${route}/?per_page=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      let res: Response;
      try {
        res = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10000) });
      } catch (err) {
        return { status: null, error: (err as Error).message };
      }
      if (!res.ok) return { status: res.status, error: `HTTP ${res.status}` };
      const json = (await res.json()) as T[] | { results?: T[]; next_page_results?: boolean; next_cursor?: string | null };
      const results = Array.isArray(json) ? json : json?.results;
      if (!Array.isArray(results)) return { status: res.status, error: 'response malformed' };
      rows.push(...results);
      if (Array.isArray(json) || !json.next_page_results) return { rows };
      if (!json.next_cursor || seen.has(json.next_cursor)) return { status: res.status, error: 'pagination incomplete' };
      seen.add(json.next_cursor);
      cursor = json.next_cursor;
    }
    return { status: null, error: 'pagination incomplete' };
  }

  type ModuleRef = string | TrackerEntity;
  /**
   * Which modules each work item is in. Items that name their modules are read as they are. Servers
   * that keep membership apart are asked module by module. A module no workspace claims may vanish
   * meanwhile and is skipped. When the module list, or a claimed module's members, cannot be read,
   * the project fails closed: a claimed module's items must never fall to another workspace.
   */
  async function moduleMembership(
    projectId: string,
    rows: { id: string; modules?: ModuleRef[] | null; module_ids?: string[] | null; module?: ModuleRef | ModuleRef[] | null }[],
  ): Promise<{ byIssue: Map<string, TrackerEntity[]> } | { error: string }> {
    const byIssue = new Map<string, TrackerEntity[]>();
    if (rows.length === 0) return { byIssue };
    const prefix = `projects/${encodeURIComponent(projectId)}`;
    const separate = rows.every((row) => planeModuleRefs(row) === undefined);
    const needsList = separate || rows.some((row) => planeModuleRefs(row)?.some((ref) => typeof ref === 'string'));
    const modules = new Map<string, TrackerEntity>();
    if (needsList) {
      const listed = await readAll<TrackerEntity>(`${prefix}/modules`);
      if ('error' in listed) return { error: listed.status === 404 ? 'module list unavailable' : `modules ${listed.error}` };
      for (const mod of listed.rows) {
        if (typeof mod?.id === 'string' && typeof mod.name === 'string') modules.set(mod.id, mod);
      }
    }
    if (!separate) {
      for (const row of rows) {
        const refs = planeModuleRefs(row) ?? [];
        byIssue.set(row.id, refs.flatMap((ref) => {
          const entity = typeof ref === 'string' ? modules.get(ref) : ref;
          return entity && typeof entity.id === 'string' ? [entity] : [];
        }));
      }
      return { byIssue };
    }
    let missing = 0;
    for (const mod of modules.values()) {
      const linked = await readAll<{ id?: unknown; issue?: unknown; issue_id?: unknown }>(
        `${prefix}/modules/${encodeURIComponent(mod.id)}/module-issues`
      );
      if ('error' in linked) {
        if (linked.status === 404 && !planeModuleClaimed(config.workspaces, mod)) {
          missing++;
          continue;
        }
        return { error: linked.status === 404 ? 'module membership unavailable' : `module issues ${linked.error}` };
      }
      for (const item of linked.rows) {
        const issueId = item && typeof item === 'object' ? planeModuleIssueId(item) : null;
        if (issueId) byIssue.set(issueId, [...(byIssue.get(issueId) ?? []), mod]);
      }
    }
    if (modules.size > 0 && missing === modules.size) return { error: 'module membership unavailable' };
    return { byIssue };
  }

  try {
    type PlaneProjectRaw = { id: string; name: string; identifier: string };
    const projects: PlaneProjectRaw[] = [];
    let projCursor: string | null = null;
    let projPages = 0;
    const seenProjCursors = new Set<string>();
    while (projPages < 10) {
      projPages++;
      const projUrl = projCursor
        ? `${base}/projects/?per_page=100&cursor=${encodeURIComponent(projCursor)}`
        : `${base}/projects/`;
      const projRes = await fetch(projUrl, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (!projRes.ok) {
        return { items: [], error: `Plane projects HTTP ${projRes.status}` };
      }
      const projData = (await projRes.json()) as {
        results?: PlaneProjectRaw[];
        next_page_results?: boolean;
        next_cursor?: string | null;
      };
      if (!Array.isArray(projData?.results)) {
        return { items: [], error: 'Plane projects response malformed (missing results)' };
      }
      projects.push(...projData.results);
      if (projData.next_page_results) {
        if (!projData.next_cursor || seenProjCursors.has(projData.next_cursor) || projPages >= 10) {
          return { items: [], error: 'Plane projects pagination incomplete' };
        }
        seenProjCursors.add(projData.next_cursor);
        projCursor = projData.next_cursor;
      } else {
        break;
      }
    }

    // Resolve workspace members across all pages. An empty, truncated, failed, or unmatched
    // membership read makes operator ownership impossible to determine safely, so abort the
    // Plane replacement and report the error rather than wiping due items.
    const membersMap = new Map<string, string>();
    let myMemberId: string | null = null;
    let myMemberMatchRank: 0 | 1 | 2 = 0;
    let myMemberCandidates: string[] = [];
    try {
      let memUrl: string | null = `${base}/members/`;
      let memPages = 0;
      const seenMemUrls = new Set<string>();
      while (memUrl && memPages < 10) {
        if (seenMemUrls.has(memUrl)) {
          return { items: [], error: 'Plane members pagination did not advance' };
        }
        seenMemUrls.add(memUrl);
        memPages++;
        const memRes = await fetch(memUrl, {
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        });
        if (!memRes.ok) {
          return { items: [], error: `Plane members HTTP ${memRes.status}` };
        }
        const memJson = (await memRes.json()) as
          | PlaneMemberRaw[]
          | {
              results?: PlaneMemberRaw[];
              next_page_results?: boolean;
              next_cursor?: string | null;
              next?: string | null;
            };
        if (!Array.isArray(memJson) && !Array.isArray(memJson?.results)) {
          return { items: [], error: 'Plane members response malformed (missing results)' };
        }
        const arr = Array.isArray(memJson) ? memJson : memJson.results!;
        for (const m of arr) {
          const id = m.member?.id ?? m.id ?? '';
          const name =
            m.member?.display_name ??
            m.member?.first_name ??
            m.display_name ??
            m.first_name ??
            'Member';
          const email = (m.member?.email ?? m.email ?? '').toLowerCase();
          if (id) {
            membersMap.set(id, name);
            const rank = operatorMatchRank(config, name, email);
            if (rank > myMemberMatchRank) {
              myMemberMatchRank = rank;
              myMemberCandidates = [id];
            } else if (rank > 0 && rank === myMemberMatchRank && !myMemberCandidates.includes(id)) {
              myMemberCandidates.push(id);
            }
          }
        }
        if (!Array.isArray(memJson) && (memJson.next_page_results || memJson.next)) {
          if (memPages >= 10) {
            return { items: [], error: 'Plane members pagination truncated' };
          }
          if (memJson.next && typeof memJson.next === 'string') {
            let parsedNext: URL;
            let parsedBase: URL;
            try {
              parsedBase = new URL(base);
              parsedNext = new URL(memJson.next, parsedBase);
            } catch {
              return { items: [], error: 'Plane members pagination returned invalid URL' };
            }
            const basePath = parsedBase.pathname.replace(/\/+$/, '');
            if (
              parsedNext.origin !== parsedBase.origin ||
              !(parsedNext.pathname === basePath || parsedNext.pathname.startsWith(`${basePath}/`))
            ) {
              return { items: [], error: 'Plane members pagination returned off-origin URL' };
            }
            memUrl = parsedNext.toString();
          } else if (memJson.next_cursor) {
            memUrl = `${base}/members/?cursor=${encodeURIComponent(memJson.next_cursor)}`;
          } else {
            return { items: [], error: 'Plane members pagination incomplete' };
          }
        } else {
          memUrl = null;
        }
      }
      if (membersMap.size === 0) {
        return { items: [], error: 'Plane members list empty' };
      }
      if (myMemberCandidates.length > 1) {
        return { items: [], error: 'Plane operator match is ambiguous across multiple members' };
      }
      myMemberId = myMemberCandidates[0] ?? null;
      if (!myMemberId) {
        return { items: [], error: 'Plane operator could not be matched in members' };
      }
    } catch (err) {
      return { items: [], error: `Plane members fetch error: ${(err as Error).message}` };
    }

    const items: OwnedTrackerItem[] = [];
    const failedProjects: string[] = [];

    // A project no workspace could own is not read, as in the Workstreams view.
    for (const proj of projects.filter((p) => planeProjectWanted(config.workspaces, p))) {
      const statesMap = new Map<string, { name: string; group: string }>();
      try {
        const stRes = await fetch(`${base}/projects/${proj.id}/states/`, {
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        });
        if (!stRes.ok) {
          failedProjects.push(`${proj.identifier} states HTTP ${stRes.status}`);
          continue;
        }
        const stJson = (await stRes.json()) as {
          results?: { id: string; name: string; group: string }[];
          next_page_results?: boolean;
        };
        if (!Array.isArray(stJson?.results)) {
          failedProjects.push(`${proj.identifier} states response malformed`);
          continue;
        }
        if (stJson.next_page_results) {
          failedProjects.push(`${proj.identifier} states pagination incomplete`);
          continue;
        }
        for (const st of stJson.results) {
          statesMap.set(st.id, { name: st.name, group: st.group });
        }
      } catch (err) {
        failedProjects.push(`${proj.identifier} states ${(err as Error).message}`);
        continue;
      }

      // Paginate through project issues (up to 10 pages x 100 items) and report truncation or errors
      type PlaneIssueRaw = {
        id: string;
        sequence_id: number;
        name: string;
        priority: string;
        state: string;
        assignees?: string[];
        target_date?: string | null;
        updated_at?: string;
        modules?: (string | TrackerEntity)[] | null;
        module_ids?: string[] | null;
        module?: string | TrackerEntity | (string | TrackerEntity)[] | null;
      };
      const rawIssues: PlaneIssueRaw[] = [];
      let issuesComplete = false;
      let cursor: string | null = null;
      let pages = 0;
      const seenIssueCursors = new Set<string>();
      while (pages < 10) {
        pages++;
        const url = cursor
          ? `${base}/projects/${proj.id}/issues/?per_page=100&cursor=${encodeURIComponent(cursor)}`
          : `${base}/projects/${proj.id}/issues/?per_page=100`;
        let issRes: Response;
        try {
          issRes = await fetch(url, {
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
          });
        } catch (err) {
          failedProjects.push(`${proj.identifier} issues ${(err as Error).message}`);
          break;
        }
        if (!issRes.ok) {
          failedProjects.push(`${proj.identifier} issues HTTP ${issRes.status}`);
          break;
        }
        const issJson = (await issRes.json()) as {
          results?: PlaneIssueRaw[];
          next_page_results?: boolean;
          next_cursor?: string | null;
        };
        if (!Array.isArray(issJson?.results)) {
          failedProjects.push(`${proj.identifier} issues response malformed`);
          break;
        }

        rawIssues.push(...issJson.results);

        if (issJson.next_page_results) {
          if (!issJson.next_cursor || seenIssueCursors.has(issJson.next_cursor) || pages >= 10) {
            failedProjects.push(`${proj.identifier} issues pagination incomplete`);
            break;
          }
          seenIssueCursors.add(issJson.next_cursor);
          cursor = issJson.next_cursor;
        } else {
          issuesComplete = true;
          break;
        }
      }
      if (!issuesComplete) continue;

      const openIssues = rawIssues.filter((iss) => {
        const group = (statesMap.get(iss.state) ?? { group: 'started' }).group;
        return group !== 'completed' && group !== 'cancelled';
      });
      let modulesByIssue = new Map<string, TrackerEntity[]>();
      if (wantsModules) {
        // Without membership a module's owner could lose its items to another workspace.
        const membership = await moduleMembership(proj.id, openIssues);
        if ('error' in membership) {
          failedProjects.push(`${proj.identifier} ${membership.error}`);
          continue;
        }
        modulesByIssue = membership.byIssue;
      }

      for (const iss of openIssues) {
        const stInfo = statesMap.get(iss.state) ?? { name: 'Open', group: 'started' };
        const ownerScopes: TrackerGroup[] = [{ scope: 'planeProjects', entity: proj }];
        for (const entity of modulesByIssue.get(iss.id) ?? []) {
          ownerScopes.push({ scope: 'planeModules', entity, parent: proj.name });
        }
        const workspace = trackerItemWorkspace(config, 'plane', ownerScopes);
        if (!workspace) continue;

        const assignees = iss.assignees ?? [];
        const assigneeNames = assignees.map((id) => membersMap.get(id) ?? id.slice(0, 6));
        const isMine = myMemberId ? assignees.includes(myMemberId) : false;
        const ownerBucket: TrackerItem['ownerBucket'] =
          assignees.length === 0 ? 'unassigned' : isMine ? 'me' : 'others';
        const due = iss.target_date ? iss.target_date.slice(0, 10) : null;
        const isOverdue = Boolean(due && due < todayPkt);
        const isDueToday = Boolean(due && due === todayPkt);

        items.push({
          id: `plane:${proj.id}:${iss.id}`,
          source: 'plane',
          workspace,
          issueKey: `${proj.identifier}-${iss.sequence_id}`,
          title: iss.name,
          stateName: stInfo.name,
          stateGroup: stInfo.group,
          priority: mapPlanePriority(iss.priority),
          assigneeName: assigneeNames.length > 0 ? assigneeNames.join(', ') : null,
          ownerBucket,
          dueDate: due,
          isOverdue,
          isDueToday,
          url: `${config.planeBaseUrl.replace(/\/$/, '')}/${config.planeWorkspaceSlug}/projects/${proj.id}/issues/${iss.id}`,
          projectName: proj.name,
          updatedAt: iss.updated_at ?? new Date().toISOString(),
          ownerScopes,
        });
      }
    }

    if (failedProjects.length > 0) {
      return {
        items,
        error: `Plane partial sync failed (${failedProjects.slice(0, 2).join('; ')})`,
      };
    }

    return { items, error: null };
  } catch (err) {
    return { items: [], error: `Plane fetch error: ${(err as Error).message}` };
  }
}

export async function mutateLinearIssue(
  config: RuntimeConfig,
  issueId: string,
  mutation: { dueDate?: string; close?: boolean }
): Promise<{ ok: boolean; detail: string }> {
  const apiKey = readEnvValue(config.linearEnvFile, [config.linearEnvVar, 'LINEAR_API_KEY']);
  if (!apiKey) return { ok: false, detail: 'Linear API key missing' };
  const rawId = issueId.replace(/^linear:/, '');

  let stateId: string | undefined;
  if (mutation.close) {
    const lookupRes = await fetch('https://api.linear.app/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: apiKey },
      body: JSON.stringify({
        query: `query($id: String!) { issue(id: $id) { team { states { nodes { id type } } } } }`,
        variables: { id: rawId },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    const lookup = (await lookupRes.json()) as {
      data?: { issue?: { team?: { states?: { nodes: { id: string; type: string }[] } } } };
    };
    stateId = lookup.data?.issue?.team?.states?.nodes.find((s) => s.type === 'completed')?.id;
    if (!stateId) return { ok: false, detail: 'Could not resolve Linear completed state' };
  }

  const input: Record<string, unknown> = {};
  if (mutation.dueDate) input.dueDate = mutation.dueDate;
  if (stateId) input.stateId = stateId;

  const res = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: apiKey },
    body: JSON.stringify({
      query: `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
      variables: { id: rawId, input },
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  const out = (await res.json()) as { data?: { issueUpdate?: { success: boolean } } };
  const ok = Boolean(out.data?.issueUpdate?.success);
  return { ok, detail: ok ? 'Linear issue updated' : 'Linear update rejected' };
}

export async function mutatePlaneIssue(
  config: RuntimeConfig,
  compositeId: string,
  mutation: { dueDate?: string; close?: boolean }
): Promise<{ ok: boolean; detail: string }> {
  if (!config.planeBaseUrl || !config.planeWorkspaceSlug) {
    return { ok: false, detail: 'Plane workspace not configured' };
  }
  const apiKey = readEnvValue(config.planeEnvFile, ['PLANE_API_KEY']);
  if (!apiKey) return { ok: false, detail: 'Plane API key missing' };
  const parts = compositeId.split(':');
  if (parts.length !== 3) return { ok: false, detail: 'Invalid Plane item id' };
  const [, projectId, issueId] = parts;

  const base = `${config.planeBaseUrl.replace(/\/$/, '')}/api/v1/workspaces/${config.planeWorkspaceSlug}/projects/${projectId}`;
  const headers = {
    'X-API-Key': apiKey,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  const patch: Record<string, unknown> = {};
  if (mutation.dueDate) patch.target_date = mutation.dueDate;

  if (mutation.close) {
    const stRes = await fetch(`${base}/states/`, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (stRes.ok) {
      const stJson = (await stRes.json()) as {
        results?: { id: string; group: string }[];
      };
      const doneState = (stJson.results ?? []).find((s) => s.group === 'completed');
      if (doneState) patch.state = doneState.id;
    }
    if (!patch.state) return { ok: false, detail: 'Could not resolve Plane completed state' };
  }

  const res = await fetch(`${base}/issues/${issueId}/`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(patch),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  return {
    ok: res.ok,
    detail: res.ok ? 'Plane work item updated' : `Plane PATCH HTTP ${res.status}`,
  };
}
