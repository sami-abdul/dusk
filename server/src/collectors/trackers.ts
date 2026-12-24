import { createHmac, randomBytes } from 'node:crypto';
import { BRAND } from '@dusk/shared';
import { nextPlanePage, type PlaneNextPage, type PlanePageInfo } from './plane-pages.js';
import { readTrackerFileKey, TrackerAccessChangedError, trackerAccessGuard, trackerDisconnected } from './tracker-credentials.js';
import {
  planeModuleClaimed, planeModuleIssueId, planeModuleRefs, planeProjectWanted, selectorsUse, trackerItemWorkspace,
  type TrackerEntity, type TrackerGroup,
} from './tracker-ownership.js';
import type { SignedInTracker } from './signed-in-trackers.js';
import { askerStillIn, SIGNED_OUT } from '../access/asker.js';
import { personToday } from '../person-time.js';
import type { Priority, RuntimeConfig, TrackerItem } from '../types.js';

/** A tracker row with the groups its owner was worked out from. Only the server keeps them. */
export type OwnedTrackerItem = TrackerItem & { ownerScopes: TrackerGroup[] };

/** Today where the person is. It has kept the name it had when every day was read in Pakistan time. */
export function getTodayPkt(): string {
  return personToday();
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

/** The names in the settings that stand for one person. A new install has only words such as "me". */
function namesOfOperator(config: RuntimeConfig): string[] {
  return config.operatorNames.map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '' && !GENERIC_OPERATOR_PRONOUNS.has(name));
}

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
  // Exact or whole-word match against non-generic configured operator names (rank 1). One of two letters
  // names somebody too, but it could be a part of anybody's name, so nobody is found by it.
  return namesOfOperator(config).some((clean) => clean.length >= 3 && (lowName === clean || lowName.split(/\s+/).includes(clean))) ? 1 : 0;
}

/** A linked account's credential for a tracker, used when no settings file holds a key. */
export interface LinkedTrackerAccess {
  /** Linear: the Authorization header value. */
  authorization?: string;
  /** Plane: the headers that carry the key or token. */
  headers?: Record<string, string>;
  baseUrl?: string;
  workspace?: string;
  /** The connector's generation when the key was taken, so a read for a gone account is dropped. */
  generation?: number;
  /** Reads with a browser sign-in in place of a key. Nothing can be changed with it. */
  signedIn?: SignedInTracker;
  /** The account waits for a new sign-in. Nothing is read with it, and what it brought in stays. */
  waiting?: boolean;
}

/** Whether a tracker read used a linked account's key, because its settings file holds none. */
export function linkedTrackerKeyInUse(
  config: RuntimeConfig,
  source: 'linear' | 'plane',
  linked?: LinkedTrackerAccess | null
): boolean {
  if (source === 'linear') {
    return !readTrackerFileKey(config, 'linear') && Boolean(linked?.authorization || linked?.signedIn);
  }
  return !readTrackerFileKey(config, 'plane') && Boolean(linked?.headers || linked?.signedIn);
}

/** A stored row: whether it is the person's own, and the account it was read with, null when that is not known. */
export interface StoredTrackerRow { id: string; issueKey: string; mine: boolean; account: string | null }

/** What a tracker read found. `disconnected` means the person disconnected it, so its stored items go. */
export interface TrackerReadResult {
  items: OwnedTrackerItem[];
  error: string | null;
  disconnected?: boolean;
  /** Items the service listed but sent malformed this time. Their stored rows stay as they were. */
  keepIds?: string[];
  /** The same where a whole stored ID is not known: whether a stored row is one of those items. */
  keeps?: (row: StoredTrackerRow) => boolean;
  /**
   * Set when an item came back with no usable id, so which stored row it is cannot be told. Every
   * stored row this read does not replace then stays until a complete read.
   */
  incomplete?: boolean;
  /** The same for a list that did not come whole, as when it changed while it was read. */
  cutShort?: boolean;
  /** Which account the read used, stored with its items so a later change goes out only for it. */
  account?: string;
  /** What to do about `error`, when it is not a key to check. */
  repair?: string;
  /** What the tool's own row says in place of `error`: what happened, and what to do. */
  why?: string;
  /** What this read had to leave out, for the tool's own row. */
  note?: string;
}

/** Stamps written before they were keyed have no prefix and count as no stamp at all. */
const STAMP_VERSION = 'v2:';
/** Used only when the app wired no install secret, so no stamp is ever a plain hash of a key. */
const processHashKey = randomBytes(32);

/**
 * Names the account a tracker key belongs to, without the key: a settings-file key with the count of
 * Disconnects at the time, or a linked sign-in's generation. A refreshed sign-in token keeps its
 * generation, so it is still the same account; a new sign-in or a Disconnect is not.
 */

export function trackerAccountStamp(
  config: Pick<RuntimeConfig, 'trackerDisconnects' | 'trackerAccountHash'>,
  tracker: 'linear' | 'plane',
  fileKey: string | null,
  linked: LinkedTrackerAccess | null | undefined,
  where: readonly string[] = []
): string {
  const hash = (value: unknown) => {
    const text = JSON.stringify([tracker, value]);
    return config.trackerAccountHash?.(text) ?? createHmac('sha256', processHashKey).update(text).digest('hex').slice(0, 32);
  };
  // Names the secret without giving it away, so a stamp made with another one, as when the vault key
  // could not be read, reads as an item not read since, not as another account.
  const prefix = `${STAMP_VERSION}${hash('key-id').slice(0, 8)}:`;
  return prefix + accountPart(config, tracker, fileKey, linked, where, hash);
}

/** What the stamp of a browser sign-in says in place of `file` or `linked`. */
const SIGN_IN_PART = 'sign-in';

/** Whether a stamp names a browser sign-in, with which nothing can be changed. */
export function stampOnlyReads(stamp: string | null | undefined): boolean {
  return stamp?.split(':')[2] === SIGN_IN_PART;
}

function accountPart(
  config: Pick<RuntimeConfig, 'trackerDisconnects'>,
  tracker: 'linear' | 'plane',
  fileKey: string | null,
  linked: LinkedTrackerAccess | null | undefined,
  where: readonly string[],
  hash: (value: unknown) => string
): string {
  if (fileKey) return `file:${config.trackerDisconnects?.(tracker) ?? 0}:${hash([fileKey, ...where])}`;
  if (linked?.signedIn) return `${SIGN_IN_PART}:${linked.generation ?? 0}:${hash(where)}`;
  if (linked?.generation !== undefined) return `linked:${linked.generation}:${hash(where)}`;
  return `linked:${hash([linked?.authorization ?? linked?.headers ?? null, ...where])}`;
}

/** A change for an item read with another account, or before reads named their account, is refused. */
function readWithOtherAccount(
  tracker: 'linear' | 'plane',
  readWith: string | null | undefined,
  now: string
): { ok: false; detail: string; changed: true } | null {
  if (readWith === undefined || readWith === now) return null;
  const name = tracker === 'linear' ? 'Linear' : 'Plane';
  return {
    ok: false,
    changed: true,
    detail: readWith === null || !readWith.startsWith(now.slice(0, now.indexOf(':', STAMP_VERSION.length) + 1))
      ? `${BRAND.name} needs to read this item again before changing it. It is reading ${name} now; try once the list updates.`
      : `This item was read with a different ${name} account. ${BRAND.name} is reading ${name} again; try once the list updates.`,
  };
}

/** A browser sign-in is asked only to read, so a change stays the person's to make at the tracker. */
const onlyReads = (name: string) => ({
  ok: false, detail: `${BRAND.name} only reads ${name} with this sign-in. Make the change in ${name}, or connect ${name} with a key.`,
});

/** No key anywhere: a tracker the person disconnected, one that waits for a new sign-in, or one nobody set up. */
function noKey(config: RuntimeConfig, tracker: 'linear' | 'plane', error: string, linked?: LinkedTrackerAccess | null): TrackerReadResult {
  return trackerDisconnected(config, tracker) && !linked?.waiting
    ? { items: [], error: `${error}: disconnected in Connectors`, disconnected: true }
    : { items: [], error };
}

/** `send`, with every request also ending when `outer` does. */
function stoppable(send: typeof fetch, outer?: AbortSignal): typeof fetch {
  if (!outer) return send;
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    send(input, { ...init, signal: init?.signal ? AbortSignal.any([outer, init.signal]) : outer })) as typeof fetch;
}

export async function collectLinearTrackers(
  config: RuntimeConfig, linked?: LinkedTrackerAccess | null, signal?: AbortSignal
): Promise<TrackerReadResult> {
  // The settings file wins, so a host set up by hand reads as it always has, unless the person
  // disconnected Linear in Connectors.
  const fileKey = readTrackerFileKey(config, 'linear');
  if (!fileKey && linked?.signedIn) return linked.signedIn.read(config, signal);
  const apiKey = fileKey || linked?.authorization || null;
  if (!apiKey) return noKey(config, 'linear', 'Linear API key file not configured', linked);
  // Every request of this read is sent for the account it started with, or not at all.
  const guard = trackerAccessGuard(config, 'linear', { fromFile: Boolean(fileKey), key: fileKey, generation: fileKey ? undefined : linked?.generation });
  const fetch = stoppable(guard.fetch, signal);
  const account = trackerAccountStamp(config, 'linear', fileKey, fileKey ? null : linked);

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
    // An issue with no usable id cannot be matched to a stored row, so it makes the whole read incomplete.
    let incomplete = false;
    const hasUsableId = (n: unknown): n is LinearNode =>
      typeof n === 'object' && n !== null && typeof (n as { id?: unknown }).id === 'string' && (n as { id: string }).id !== '' && (n as { id: string }).id.trim() === (n as { id: string }).id;
    const rawMyNodes = json.data?.myIssues?.nodes;
    if (!Array.isArray(rawMyNodes)) {
      return { items: [], error: 'Linear assigned issues response malformed (missing nodes)' };
    }
    if (json.data?.teamIssues !== undefined && !Array.isArray(json.data.teamIssues.nodes)) {
      return { items: [], error: 'Linear team issues response malformed (missing nodes)' };
    }
    const firstMyNodes = rawMyNodes;
    for (const n of firstMyNodes) {
      if (hasUsableId(n)) mergedMap.set(n.id, n);
      else incomplete = true;
    }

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
      let usableOnPage = 0;
      for (const n of nextNodes) {
        if (!hasUsableId(n)) {
          incomplete = true;
          continue;
        }
        usableOnPage++;
        if (!mergedMap.has(n.id)) added++;
        mergedMap.set(n.id, n);
      }
      myPageInfo = pageJson.data?.myIssues?.pageInfo;
      if (!myPageInfo || typeof myPageInfo.hasNextPage !== 'boolean') {
        return { items: [], error: 'Linear assigned issues pagination metadata missing on subsequent page' };
      }
      hasNext = myPageInfo.hasNextPage;
      cursor = myPageInfo.endCursor ?? null;
      // A page of nothing but nodes with no id cannot show the cursor is stuck, so only a page with
      // usable issues and none of them new, or an empty page, counts as not advancing.
      if (hasNext && added === 0 && (usableOnPage > 0 || nextNodes.length === 0)) {
        return { items: [], error: 'Linear assigned issues pagination did not advance' };
      }
    }
    if (hasNext) {
      return { items: [], error: 'Linear assigned issues truncated after 10 pages' };
    }

    for (const n of json.data?.teamIssues?.nodes ?? []) {
      if (!hasUsableId(n)) incomplete = true;
      else if (!mergedMap.has(n.id)) mergedMap.set(n.id, n);
    }
    const nodes = Array.from(mergedMap.values());
    const items: OwnedTrackerItem[] = [];
    const keepIds: string[] = [];
    for (const n of nodes) {
      // An issue missing a field the store needs is skipped, so one odd answer never stops the sync.
      // One read before keeps its row: it is still open, only this answer was odd.
      if (typeof n.identifier !== 'string' || typeof n.title !== 'string' ||
          typeof n.state?.name !== 'string' || typeof n.state?.type !== 'string' || typeof n.updatedAt !== 'string' ||
          (n.dueDate != null && typeof n.dueDate !== 'string')) {
        keepIds.push(`linear:${n.id}`);
        continue;
      }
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
        url: typeof n.url === 'string' ? n.url : null,
        projectName: n.project?.name ?? null,
        updatedAt: n.updatedAt,
        ownerScopes,
      });
    }
    guard.check();
    return { items, error: null, keepIds, incomplete, account };
  } catch (err) {
    if (err instanceof TrackerAccessChangedError) return { items: [], error: err.message };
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

/**
 * Where Plane is read and written, and with which key. The settings file wins, so a host set up by
 * hand reads as it always has; a linked account's key is used only when the file holds none.
 */
function resolvePlaneAccess(
  config: RuntimeConfig,
  linked?: LinkedTrackerAccess | null
): { baseUrl: string; workspace: string; headers: Record<string, string>; linkedKey: boolean; fileKey: string | null } | { error: string } {
  const fileKey = readTrackerFileKey(config, 'plane');
  const useLinked = !fileKey && Boolean(linked?.headers);
  const baseUrl = (useLinked ? linked?.baseUrl : null) || config.planeBaseUrl || (useLinked ? 'https://api.plane.so' : '');
  const workspace = (useLinked ? linked?.workspace : null) || config.planeWorkspaceSlug;
  if (!baseUrl || !workspace) return { error: 'Plane workspace not configured' };
  if (!fileKey && !useLinked) return { error: 'Plane API key file not configured' };
  const headers: Record<string, string> = fileKey ? { 'X-API-Key': fileKey } : { ...linked!.headers };
  return { baseUrl, workspace, headers, linkedKey: useLinked, fileKey: useLinked ? null : fileKey };
}

function planeAccount(
  config: RuntimeConfig,
  access: { baseUrl: string; workspace: string; fileKey: string | null },
  linked?: LinkedTrackerAccess | null
): string {
  return trackerAccountStamp(config, 'plane', access.fileKey, access.fileKey ? null : linked, [access.baseUrl, access.workspace]);
}

export async function collectPlaneTrackers(
  config: RuntimeConfig, linked?: LinkedTrackerAccess | null, signal?: AbortSignal
): Promise<TrackerReadResult> {
  if (linked?.signedIn && !readTrackerFileKey(config, 'plane')) return linked.signedIn.read(config, signal);
  const access = resolvePlaneAccess(config, linked);
  if ('error' in access) {
    // Without a key, a Disconnect is told apart from a tracker nobody set up.
    const keyed = Boolean(readTrackerFileKey(config, 'plane')) || Boolean(linked?.headers);
    return keyed ? { items: [], error: access.error } : noKey(config, 'plane', access.error, linked);
  }
  // Every request of this read is sent for the account it started with, or not at all.
  const guard = trackerAccessGuard(config, 'plane', { fromFile: Boolean(access.fileKey), key: access.fileKey, generation: access.fileKey ? undefined : linked?.generation });
  const account = planeAccount(config, access, linked);
  try {
    const result = await readPlane(config, access, stoppable(guard.fetch, signal));
    guard.check();
    return { ...result, account };
  } catch (err) {
    if (err instanceof TrackerAccessChangedError) return { items: [], error: err.message };
    throw err;
  }
}

async function readPlane(
  config: RuntimeConfig,
  access: { baseUrl: string; workspace: string; headers: Record<string, string>; linkedKey: boolean },
  fetch: typeof globalThis.fetch
): Promise<TrackerReadResult> {
  const { baseUrl: planeBaseUrl, workspace: planeWorkspace, headers: accessHeaders, linkedKey } = access;

  const todayPkt = getTodayPkt();
  // Module membership is read only when a workspace claims work items by module.
  const wantsModules = selectorsUse(config.workspaces, 'plane', 'planeModules');

  const headers: Record<string, string> = { ...accessHeaders, Accept: 'application/json' };
  const base = `${planeBaseUrl.replace(/\/$/, '')}/api/v1/workspaces/${encodeURIComponent(planeWorkspace)}`;

  /**
   * Every row of one paged Plane list, or why it could not be read whole. Pages follow a cursor or a
   * `next` URL's page number, as in the Workstreams reader, and a page that repeats or does not say
   * where the next one starts ends the read as incomplete. Pages can overlap: a row listed twice is
   * kept once, as its later copy.
   */
  async function readAll<T>(route: string): Promise<{ rows: T[] } | { status: number | null; error: string }> {
    const rows: T[] = [];
    const at = new Map<string, number>();
    const seen = new Set<string>();
    let next: PlaneNextPage | null = null;
    for (let pages = 1; pages <= 10; pages++) {
      const url: string = `${base}/${route}/?per_page=100${next ? `&${next[0]}=${encodeURIComponent(next[1])}` : ''}`;
      let res: Response;
      try {
        res = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10000) });
      } catch (err) {
        if (err instanceof TrackerAccessChangedError) throw err;
        return { status: null, error: (err as Error).message };
      }
      if (!res.ok) return { status: res.status, error: `HTTP ${res.status}` };
      const json = (await res.json()) as T[] | ({ results?: T[] } & PlanePageInfo);
      const results = Array.isArray(json) ? json : json?.results;
      if (!Array.isArray(results)) return { status: res.status, error: 'response malformed' };
      for (const row of results) {
        const id = (row as { id?: unknown } | null)?.id;
        const index = typeof id === 'string' ? at.get(id) : undefined;
        if (index !== undefined) rows[index] = row;
        else {
          if (typeof id === 'string') at.set(id, rows.length);
          rows.push(row);
        }
      }
      try {
        next = Array.isArray(json) ? null : nextPlanePage(json, url, seen);
      } catch {
        return { status: res.status, error: 'pagination incomplete' };
      }
      if (!next) return { rows };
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
    // By ID: overlapping pages list a project twice, and its work items must be read once.
    const projectsById = new Map<string, PlaneProjectRaw>();
    let projNext: PlaneNextPage | null = null;
    let projPages = 0;
    const seenProjPages = new Set<string>();
    while (projPages < 10) {
      projPages++;
      // Every page asks for the same page size. A first page at the server's default size would make
      // page 2 start past the projects page 1 left out.
      const projUrl = `${base}/projects/?per_page=100${projNext ? `&${projNext[0]}=${encodeURIComponent(projNext[1])}` : ''}`;
      const projRes = await fetch(projUrl, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (!projRes.ok) {
        return { items: [], error: `Plane projects HTTP ${projRes.status}` };
      }
      const projData = (await projRes.json()) as { results?: PlaneProjectRaw[] } & PlanePageInfo;
      if (!Array.isArray(projData?.results)) {
        return { items: [], error: 'Plane projects response malformed (missing results)' };
      }
      for (const proj of projData.results) projectsById.set(proj.id, proj);
      try {
        projNext = nextPlanePage(projData, projUrl, seenProjPages);
      } catch {
        return { items: [], error: 'Plane projects pagination incomplete' };
      }
      if (!projNext) break;
      if (projPages >= 10) return { items: [], error: 'Plane projects pagination incomplete' };
    }

    // Resolve workspace members across all pages. An empty, truncated, failed, or unmatched
    // membership read makes operator ownership impossible to determine safely, so abort the
    // Plane replacement and report the error rather than wiping due items.
    const membersMap = new Map<string, string>();
    let myMemberId: string | null = null;
    let myMemberMatchRank: 0 | 1 | 2 = 0;
    let myMemberCandidates: string[] = [];
    // A key linked in Connectors belongs to one Plane user, so it names the user itself. So does one
    // in a settings file that says nothing about who the person is. Where it does, only that counts,
    // since such a key may be somebody else's.
    const named = Boolean(config.operatorEmail?.trim()) || namesOfOperator(config).length > 0;
    let keyOwnerId: string | null = null;
    let keyOwnerError: string | null = null;
    if (linkedKey || !named) {
      try {
        const meRes = await fetch(`${planeBaseUrl.replace(/\/$/, '')}/api/v1/users/me/`, {
          headers, redirect: 'error', signal: AbortSignal.timeout(10000),
        });
        const refused = meRes.status === 401 || meRes.status === 403;
        if (refused && linkedKey) return { items: [], error: `Plane HTTP ${meRes.status}` };
        if (meRes.ok) {
          const me = (await meRes.json()) as { id?: unknown } | null;
          if (typeof me?.id === 'string' && me.id) keyOwnerId = me.id;
        } else if (!refused && meRes.status !== 404) {
          // Asking again can help here. It does not help with an older Plane, which has no such page, or with
          // a key that may read the projects and not ask this.
          keyOwnerError = `HTTP ${meRes.status}`;
        }
      } catch (err) {
        // Fall back to the config's operator email or names below.
        keyOwnerError = (err as Error).message;
      }
    }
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
      if (keyOwnerId && membersMap.has(keyOwnerId)) {
        myMemberCandidates = [keyOwnerId];
      }
      if (myMemberCandidates.length !== 1) {
        // Plane only failed to say whose key it is, so the next read can still find the person.
        if (keyOwnerError) return { items: [], error: `Plane users/me unavailable (${keyOwnerError})` };
        const several = myMemberCandidates.length > 1;
        const what = several ? 'Several people in Plane have the name you set.'
          : named ? 'Nobody in Plane has the name or email you set.'
          : `${BRAND.name} cannot tell which person in Plane you are.`;
        // It stays so until the settings change, so the tool's row says what to add and where.
        const repair = `Put your Plane email into workspaces.json as "operatorEmail", then start ${BRAND.name} again.`;
        return {
          items: [], why: `${what} ${repair}`, repair,
          error: several ? 'Plane operator match is ambiguous across multiple members' : 'Plane operator could not be matched in members',
        };
      }
      myMemberId = myMemberCandidates[0];
    } catch (err) {
      return { items: [], error: `Plane members fetch error: ${(err as Error).message}` };
    }

    const items: OwnedTrackerItem[] = [];
    const failedProjects: string[] = [];

    // A project no workspace could own is not read, as in the Workstreams view.
    for (const proj of [...projectsById.values()].filter((p) => planeProjectWanted(config.workspaces, p))) {
      const statesMap = new Map<string, { name: string; group: string }>();
      const states = await readAll<{ id: string; name: string; group: string }>(`projects/${proj.id}/states`);
      if ('error' in states) {
        failedProjects.push(`${proj.identifier} states ${states.error}`);
        continue;
      }
      for (const st of states.rows) {
        statesMap.set(st.id, { name: st.name, group: st.group });
      }

      // Every page of the project's issues (up to 10 pages x 100 items), or the project fails closed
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
      const issues = await readAll<PlaneIssueRaw>(`projects/${proj.id}/issues`);
      if ('error' in issues) {
        failedProjects.push(`${proj.identifier} issues ${issues.error}`);
        continue;
      }
      const rawIssues = issues.rows;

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
          url: `${planeBaseUrl.replace(/\/$/, '').replace('//api.plane.so', '//app.plane.so')}/${planeWorkspace}/projects/${proj.id}/issues/${iss.id}`,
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
  mutation: { dueDate?: string; close?: boolean },
  linked?: LinkedTrackerAccess | null,
  readWith?: string | null
): Promise<{ ok: boolean; detail: string; changed?: boolean }> {
  // The same key the collector read the item with: the settings file, else a linked account's.
  const fileKey = readTrackerFileKey(config, 'linear');
  if (!fileKey && linked?.signedIn) return onlyReads('Linear');
  const apiKey = fileKey || linked?.authorization || null;
  if (!apiKey) return { ok: false, detail: 'Linear API key missing' };
  const other = readWithOtherAccount('linear', readWith, trackerAccountStamp(config, 'linear', fileKey, fileKey ? null : linked));
  if (other) return other;
  const rawId = issueId.replace(/^linear:/, '');
  // The write goes out only for the account the lookup used: a Disconnect or a new account in
  // between stops it.
  const fetch = trackerAccessGuard(config, 'linear', { fromFile: Boolean(fileKey), key: fileKey, generation: fileKey ? undefined : linked?.generation }).fetch;
  return stopWhenAccessChanges(async () => {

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
    if (!askerStillIn()) return { ok: false, detail: SIGNED_OUT };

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
  });
}

export async function mutatePlaneIssue(
  config: RuntimeConfig,
  compositeId: string,
  mutation: { dueDate?: string; close?: boolean },
  linked?: LinkedTrackerAccess | null,
  readWith?: string | null
): Promise<{ ok: boolean; detail: string; changed?: boolean }> {
  if (linked?.signedIn && !readTrackerFileKey(config, 'plane')) return onlyReads('Plane');
  // The same address and key the collector read the item with.
  const access = resolvePlaneAccess(config, linked);
  if ('error' in access) {
    return { ok: false, detail: /key/i.test(access.error) ? 'Plane API key missing' : access.error };
  }
  const other = readWithOtherAccount('plane', readWith, planeAccount(config, access, linked));
  if (other) return other;
  const parts = compositeId.split(':');
  if (parts.length !== 3) return { ok: false, detail: 'Invalid Plane item id' };
  const [, projectId, issueId] = parts;
  const fetch = trackerAccessGuard(config, 'plane', { fromFile: Boolean(access.fileKey), key: access.fileKey, generation: access.fileKey ? undefined : linked?.generation }).fetch;
  return stopWhenAccessChanges(async () => {

    const base = `${access.baseUrl.replace(/\/$/, '')}/api/v1/workspaces/${encodeURIComponent(access.workspace)}/projects/${projectId}`;
    const headers = {
      ...access.headers,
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
    if (!askerStillIn()) return { ok: false, detail: SIGNED_OUT };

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
  });
}

/** Runs a tracker change, and turns an account change between its requests into a plain refusal. */
async function stopWhenAccessChanges(run: () => Promise<{ ok: boolean; detail: string }>): Promise<{ ok: boolean; detail: string; changed?: boolean }> {
  try {
    return await run();
  } catch (err) {
    // The account changed partway, so the change is refused like one for an item read with another.
    if (err instanceof TrackerAccessChangedError) return { ok: false, detail: err.message, changed: true };
    throw err;
  }
}
