import fs from 'node:fs';
import type { Priority, RuntimeConfig, TrackerItem } from '../types.js';

function readEnvValue(filePath: string, keyNames: string[]): string | null {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m) continue;
      if (keyNames.includes(m[1])) {
        return m[2].trim().replace(/^["']|["']$/g, '');
      }
    }
  } catch {
    // ignore
  }
  return null;
}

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
  const lowEmail = email.toLowerCase();
  const lowName = name.trim().toLowerCase();
  // Email match has highest precedence (rank 2)
  if (config.operatorEmail && lowEmail.includes(config.operatorEmail.toLowerCase())) {
    return 2;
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
  items: TrackerItem[];
  error: string | null;
}> {
  const apiKey = readEnvValue(config.linearEnvFile, [config.linearEnvVar, 'LINEAR_API_KEY']);
  if (!apiKey) {
    return { items: [], error: 'Linear API key file not configured' };
  }

  const todayPkt = getTodayPkt();
  const wsId =
    config.workspaces.find((w) => w.trackerSources.includes('linear'))?.id ??
    config.workspaces[1]?.id ??
    'workspace-b';

  const query = `
    query CommandInboxIssues {
      viewer { id name }
      myIssues: issues(
        first: 60
        filter: { assignee: { isMe: { eq: true } }, state: { type: { nin: ["completed", "canceled"] } } }
        orderBy: updatedAt
      ) {
        nodes {
          id
          identifier
          title
          dueDate
          priority
          url
          updatedAt
          state { name type }
          assignee { id name }
          project { name }
        }
      }
      teamIssues: issues(
        first: 60
        filter: { state: { type: { nin: ["completed", "canceled"] } } }
        orderBy: updatedAt
      ) {
        nodes {
          id
          identifier
          title
          dueDate
          priority
          url
          updatedAt
          state { name type }
          assignee { id name }
          project { name }
        }
      }
    }
  `;

  try {
    const res = await fetch('https://api.linear.app/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: apiKey,
      },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      return { items: [], error: `Linear HTTP ${res.status}` };
    }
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
      project: { name: string } | null;
    };
    const json = (await res.json()) as {
      data?: {
        viewer?: { id: string; name: string };
        myIssues?: { nodes: LinearNode[] };
        teamIssues?: { nodes: LinearNode[] };
      };
      errors?: { message: string }[];
    };
    if (json.errors && json.errors.length > 0) {
      return { items: [], error: json.errors[0].message };
    }

    const viewerId = json.data?.viewer?.id ?? '';
    const mergedMap = new Map<string, LinearNode>();
    for (const n of json.data?.myIssues?.nodes ?? []) mergedMap.set(n.id, n);
    for (const n of json.data?.teamIssues?.nodes ?? []) {
      if (!mergedMap.has(n.id)) mergedMap.set(n.id, n);
    }
    const nodes = Array.from(mergedMap.values());
    const items: TrackerItem[] = nodes.map((n) => {
      const due = n.dueDate ? n.dueDate.slice(0, 10) : null;
      const isOverdue = Boolean(due && due < todayPkt);
      const isDueToday = Boolean(due && due === todayPkt);
      const ownerBucket: TrackerItem['ownerBucket'] = !n.assignee
        ? 'unassigned'
        : n.assignee.id === viewerId
          ? 'me'
          : 'others';
      return {
        id: `linear:${n.id}`,
        source: 'linear',
        workspace: wsId,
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
      };
    });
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
  items: TrackerItem[];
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
  const wsId =
    config.workspaces.find((w) => w.trackerSources.includes('plane'))?.id ??
    config.workspaces[0]?.id ??
    'workspace-a';

  const headers = { 'X-API-Key': apiKey, Accept: 'application/json' };
  const base = `${config.planeBaseUrl.replace(/\/$/, '')}/api/v1/workspaces/${config.planeWorkspaceSlug}`;

  try {
    const projRes = await fetch(`${base}/projects/`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (!projRes.ok) {
      return { items: [], error: `Plane projects HTTP ${projRes.status}` };
    }
    const projData = (await projRes.json()) as {
      results?: { id: string; name: string; identifier: string }[];
    };
    const projects = (projData.results ?? []).slice(0, 30);

    // Resolve members from either raw array or paginated { results: [...] }
    const membersMap = new Map<string, string>();
    let myMemberId: string | null = null;
    let myMemberMatchRank: 0 | 1 | 2 = 0;
    try {
      const memRes = await fetch(`${base}/members/`, {
        headers,
        signal: AbortSignal.timeout(8000),
      });
      if (memRes.ok) {
        const memJson = (await memRes.json()) as
          | PlaneMemberRaw[]
          | { results?: PlaneMemberRaw[] };
        const arr = Array.isArray(memJson) ? memJson : (memJson.results ?? []);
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
              myMemberId = id;
              myMemberMatchRank = rank;
            }
          }
        }
      }
    } catch {
      // optional
    }

    const items: TrackerItem[] = [];
    const failedProjects: string[] = [];

    for (const proj of projects) {
      const statesMap = new Map<string, { name: string; group: string }>();
      try {
        const stRes = await fetch(`${base}/projects/${proj.id}/states/`, {
          headers,
          signal: AbortSignal.timeout(8000),
        });
        if (!stRes.ok) {
          failedProjects.push(`${proj.identifier} states HTTP ${stRes.status}`);
          continue;
        }
        const stJson = (await stRes.json()) as {
          results?: { id: string; name: string; group: string }[];
        };
        for (const st of stJson.results ?? []) {
          statesMap.set(st.id, { name: st.name, group: st.group });
        }
      } catch (err) {
        failedProjects.push(`${proj.identifier} states ${(err as Error).message}`);
        continue;
      }

      // Paginate through project issues (up to 5 pages x 100 items) and report errors instead of dropping silently
      type PlaneIssueRaw = {
        id: string;
        sequence_id: number;
        name: string;
        priority: string;
        state: string;
        assignees?: string[];
        target_date?: string | null;
        updated_at?: string;
      };
      let cursor: string | null = null;
      let pages = 0;
      while (pages < 5) {
        pages++;
        const url = cursor
          ? `${base}/projects/${proj.id}/issues/?per_page=100&cursor=${encodeURIComponent(cursor)}`
          : `${base}/projects/${proj.id}/issues/?per_page=100`;
        let issRes: Response;
        try {
          issRes = await fetch(url, {
            headers,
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

        for (const iss of issJson.results ?? []) {
          const stInfo = statesMap.get(iss.state) ?? { name: 'Open', group: 'started' };
          if (stInfo.group === 'completed' || stInfo.group === 'cancelled') continue;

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
            workspace: wsId,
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
          });
        }

        if (issJson.next_page_results && issJson.next_cursor) {
          cursor = issJson.next_cursor;
        } else {
          break;
        }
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
    const stRes = await fetch(`${base}/states/`, { headers, signal: AbortSignal.timeout(8000) });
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
    signal: AbortSignal.timeout(8000),
  });
  return {
    ok: res.ok,
    detail: res.ok ? 'Plane work item updated' : `Plane PATCH HTTP ${res.status}`,
  };
}
