import { createHmac, randomBytes } from 'node:crypto';
import { BRAND } from '@dusk/shared';
import { ask, jsonHttp, list, pause, ReadStopped, rec, str, UNREADABLE } from '../linked-accounts/ask.js';
import type { LinkedHttp, ReadGaps } from '../linked-accounts/types.js';
import { nextPlanePage, type PlaneNextPage, type PlanePageInfo } from './plane-pages.js';
import {
  readTrackerFileKey, TrackerAccessChangedError, trackerAccessGuard, trackerDisconnected, type TrackerAccessGuard,
} from './tracker-credentials.js';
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
}

/** Whether a tracker read used a linked account's key, because its settings file holds none. */
export function linkedTrackerKeyInUse(
  config: RuntimeConfig,
  source: 'linear' | 'plane',
  linked?: LinkedTrackerAccess | null
): boolean {
  if (source === 'linear') {
    return !readTrackerFileKey(config, 'linear') && Boolean(linked?.authorization);
  }
  return !readTrackerFileKey(config, 'plane') && Boolean(linked?.headers);
}

/** What a tracker read found. Its gaps name an item by its row ID here, such as `linear:<id>`. */
export interface TrackerReadResult extends ReadGaps {
  items: OwnedTrackerItem[];
  /** Why there is nothing from this read, in words that follow the tracker's name. */
  error: string | null;
  /** The tracker does not take this key any more. */
  refused?: boolean;
  /** Whether the tracker answered at all. */
  reached?: boolean;
  /** The person disconnected it, so its stored items go. */
  disconnected?: boolean;
  /** Which account the read used, stored with its items so a later change goes out only for it. */
  account?: string;
  /** Which stored rows a read with gaps may have missed. Without it, any of them. */
  mayMiss?: (rowId: string) => boolean;
  /** How long the tracker is left alone after this read, so its limit also holds for others with this key. */
  restMs?: number;
}

/** What a tracker's own reader finds. The rest of the result is the same for both. */
type TrackerFindings = Omit<TrackerReadResult, 'refused' | 'reached' | 'disconnected' | 'account'>;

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

function accountPart(
  config: Pick<RuntimeConfig, 'trackerDisconnects'>,
  tracker: 'linear' | 'plane',
  fileKey: string | null,
  linked: LinkedTrackerAccess | null | undefined,
  where: readonly string[],
  hash: (value: unknown) => string
): string {
  if (fileKey) return `file:${config.trackerDisconnects?.(tracker) ?? 0}:${hash([fileKey, ...where])}`;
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

/** No key anywhere: a tracker the person disconnected, or one nobody set up. */
function noKey(config: RuntimeConfig, tracker: 'linear' | 'plane', error: string): TrackerReadResult {
  return trackerDisconnected(config, tracker)
    ? { items: [], error: `${error}: disconnected in Connectors`, disconnected: true }
    : { items: [], error };
}

/** Runs one read of a tracker. Every request of it is sent for the account it started with, or not at all. */
async function readTracker(
  account: string,
  guard: TrackerAccessGuard,
  signal: AbortSignal | undefined,
  read: (http: LinkedHttp) => Promise<TrackerFindings>
): Promise<TrackerReadResult> {
  const send = jsonHttp(guard.fetch);
  let reached = false;
  try {
    const found = await read(async (req) => {
      const res = await send({ ...req, signal });
      reached = true;
      return res;
    });
    guard.check();
    return { ...found, account, reached };
  } catch (err) {
    if (err instanceof TrackerAccessChangedError) return { items: [], error: 'was disconnected or connected to another account during the read' };
    if (err instanceof ReadStopped) return { items: [], error: err.message, refused: err.refused, waitMs: err.waitMs, account, reached };
    throw err;
  }
}

/** A team, project, initiative or module that says which one it is, or null. */
function trackerEntity(value: unknown): TrackerEntity | null {
  const { id, name } = rec(value);
  return str(id) && typeof name === 'string' ? (value as TrackerEntity) : null;
}

/** The most pages of one Linear list a read follows. */
const LINEAR_PAGES = 10;

export async function collectLinearTrackers(
  config: RuntimeConfig, linked?: LinkedTrackerAccess | null, signal?: AbortSignal
): Promise<TrackerReadResult> {
  // The settings file wins, so a host set up by hand reads as it always has, unless the person
  // disconnected Linear in Connectors.
  const fileKey = readTrackerFileKey(config, 'linear');
  const apiKey = fileKey || linked?.authorization || null;
  if (!apiKey) return noKey(config, 'linear', 'Linear API key file not configured');
  const guard = trackerAccessGuard(config, 'linear', { fromFile: Boolean(fileKey), key: fileKey, generation: fileKey ? undefined : linked?.generation });
  const account = trackerAccountStamp(config, 'linear', fileKey, fileKey ? null : linked);
  return readTracker(account, guard, signal, (http) => readLinear(config, apiKey, http));
}

/** Where the next page of a Linear list starts, or null after its last one. */
function nextLinearPage(connection: unknown, seen: Set<string>): string | null {
  const { hasNextPage, endCursor } = rec(rec(connection).pageInfo);
  if (hasNextPage === false) return null;
  const next = str(endCursor);
  // A list that does not say how it goes on, or goes round in circles, was not read to its end.
  if (hasNextPage !== true || !next || seen.has(next)) throw new ReadStopped(UNREADABLE);
  if (seen.size >= LINEAR_PAGES - 1) throw new ReadStopped('has more than can be read at once');
  seen.add(next);
  return next;
}

/** The rows on one page of a Linear list. */
function linearNodes(connection: unknown): unknown[] {
  const { nodes } = rec(connection);
  if (!Array.isArray(nodes)) throw new ReadStopped(UNREADABLE);
  return nodes;
}

async function readLinear(config: RuntimeConfig, apiKey: string, http: LinkedHttp): Promise<TrackerFindings> {
  const todayPkt = getTodayPkt();
  // Initiatives are read only when a workspace claims issues by initiative.
  const wantsInitiatives = selectorsUse(config.workspaces, 'linear', 'linearInitiatives');
  const initiativeFields = wantsInitiatives
    ? 'initiatives(first: 10) { nodes { id name } pageInfo { hasNextPage endCursor } }'
    : '';
  const issues = (more: string, filter: string) => `issues(
        first: 100 ${more}
        filter: { ${filter} state: { type: { nin: ["completed", "canceled"] } } }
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
          team { id key name }
          project { id name ${initiativeFields} }
        }
        pageInfo { hasNextPage endCursor }
      }`;
  const assigned = 'assignee: { isMe: { eq: true } },';

  async function query(text: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { body } = await ask(async () => {
      const res = await http({
        url: 'https://api.linear.app/graphql',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: apiKey },
        body: JSON.stringify({ query: text, variables }),
      });
      // Linear says in the body why it refuses, whatever the HTTP status is.
      const codes = list(rec(res.body).errors).map((error) => rec(rec(error).extensions).code);
      if (codes.includes('RATELIMITED')) return { ...res, status: 429 };
      return codes.includes('AUTHENTICATION_ERROR') ? { ...res, status: 401 } : res;
    });
    const { data, errors } = rec(body);
    if (list(errors).length > 0) {
      throw new ReadStopped(`answered with an error: ${str(rec(list(errors)[0]).message) ?? 'it does not say which'}`);
    }
    return rec(data);
  }

  // Set once a request fails after others were answered. What those hold still counts.
  let cutShort: string | undefined;
  let waitMs: number | undefined;
  const stop = (err: unknown) => {
    if (!(err instanceof ReadStopped) || err.refused) throw err;
    cutShort ??= err.message;
    waitMs ??= err.waitMs;
  };

  const first = await query(`
    query CommandInboxIssues {
      viewer { id name }
      myIssues: ${issues('', assigned)}
      teamIssues: ${issues('', '')}
    }
  `);
  const viewerId = str(rec(first.viewer).id);
  if (!viewerId) throw new ReadStopped('does not say whose key this is');

  const byId = new Map<string, Record<string, unknown>>();
  let unnamed = 0;
  const take = (nodes: unknown[], newer: boolean) => {
    for (const node of nodes) {
      const id = str(rec(node).id);
      if (!id) unnamed++;
      else if (newer || !byId.has(id)) byId.set(id, rec(node));
    }
  };
  take(linearNodes(first.myIssues), true);
  try {
    const seen = new Set<string>();
    for (let after = nextLinearPage(first.myIssues, seen); after;) {
      const { myIssues } = await query(`
        query CommandInboxMyIssuesPage($after: String!) {
          myIssues: ${issues('after: $after', assigned)}
        }
      `, { after });
      take(linearNodes(myIssues), true);
      after = nextLinearPage(myIssues, seen);
    }
  } catch (err) {
    stop(err);
  }
  try {
    take(linearNodes(first.teamIssues), false);
  } catch (err) {
    stop(err);
  }
  const listed = !cutShort && unnamed === 0;

  /** Every initiative of a project, or null when they cannot all be read. */
  async function readInitiatives(project: Record<string, unknown>): Promise<TrackerEntity[] | null> {
    try {
      let page = project.initiatives;
      const nodes = [...linearNodes(page)];
      const seen = new Set<string>();
      for (let after = nextLinearPage(page, seen); after; after = nextLinearPage(page, seen)) {
        if (waitMs !== undefined) return null;
        page = rec((await query(`
          query CommandInboxProjectInitiatives($id: String!, $after: String!) {
            project(id: $id) { initiatives(first: 50, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }
          }`, { id: project.id, after })).project).initiatives;
        nodes.push(...linearNodes(page));
      }
      return nodes.map((node) => {
        const entity = trackerEntity(node);
        if (!entity) throw new ReadStopped(UNREADABLE);
        return entity;
      });
    } catch (err) {
      stop(err);
      return null;
    }
  }

  const items: OwnedTrackerItem[] = [];
  const skippedIds: string[] = [];
  /** Issues whose owner is not known this time, so they are filed nowhere and their stored rows stay. */
  const unfiled = new Set<string>();
  const initiativesOf = new Map<string, TrackerEntity[] | null>();
  for (const [id, issue] of byId) {
    const rowId = `linear:${id}`;
    const { identifier, title, dueDate, updatedAt } = issue;
    const { name: stateName, type: stateGroup } = rec(issue.state);
    const assigneeId = str(rec(issue.assignee).id);
    const team = trackerEntity(issue.team);
    const project = trackerEntity(issue.project);
    // An issue without a field the store needs, or that does not say whose it is, is skipped, so one
    // odd answer never stops the rest. One read before keeps its row: it is still open.
    if (typeof identifier !== 'string' || typeof title !== 'string' || typeof updatedAt !== 'string' ||
        typeof stateName !== 'string' || typeof stateGroup !== 'string' || (dueDate != null && typeof dueDate !== 'string') ||
        (issue.assignee != null && !assigneeId) || (issue.team != null && !team) || (issue.project != null && !project)) {
      skippedIds.push(rowId);
      continue;
    }
    // The same groups and rule as the Workstreams view decide which workspace files the issue.
    const ownerScopes: TrackerGroup[] = [];
    if (team) ownerScopes.push({ scope: 'linearTeams', entity: team });
    if (project) {
      ownerScopes.push({ scope: 'linearProjects', entity: project });
      if (wantsInitiatives) {
        let initiatives = initiativesOf.get(project.id);
        if (initiatives === undefined) initiativesOf.set(project.id, initiatives = await readInitiatives(rec(issue.project)));
        if (!initiatives) {
          unfiled.add(rowId);
          continue;
        }
        for (const entity of initiatives) ownerScopes.push({ scope: 'linearInitiatives', entity });
      }
    }
    const workspace = trackerItemWorkspace(config, 'linear', ownerScopes);
    if (!workspace) continue;
    const due = dueDate ? dueDate.slice(0, 10) : null;
    items.push({
      id: rowId,
      source: 'linear',
      workspace,
      issueKey: identifier,
      title,
      stateName,
      stateGroup,
      priority: mapLinearPriority(issue.priority as number | null | undefined),
      assigneeName: str(rec(issue.assignee).name),
      ownerBucket: !assigneeId ? 'unassigned' : assigneeId === viewerId ? 'me' : 'others',
      dueDate: due,
      isOverdue: Boolean(due && due < todayPkt),
      isDueToday: Boolean(due && due === todayPkt),
      url: str(issue.url),
      projectName: project?.name ?? null,
      updatedAt,
      ownerScopes,
    });
  }
  return {
    items, error: null, skippedIds, unnamed, cutShort, waitMs,
    // The list itself was whole, so only what could not be filed is still open there.
    ...(listed ? { mayMiss: (rowId: string) => unfiled.has(rowId) } : {}),
  };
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
  const access = resolvePlaneAccess(config, linked);
  if ('error' in access) {
    // Without a key, a Disconnect is told apart from a tracker nobody set up.
    const keyed = Boolean(readTrackerFileKey(config, 'plane')) || Boolean(linked?.headers);
    return keyed ? { items: [], error: access.error } : noKey(config, 'plane', access.error);
  }
  const guard = trackerAccessGuard(config, 'plane', { fromFile: Boolean(access.fileKey), key: access.fileKey, generation: access.fileKey ? undefined : linked?.generation });
  return readTracker(planeAccount(config, access, linked), guard, signal, (http) => readPlane(config, access, http, signal));
}

/** The most pages of one Plane list a read follows, as in the Workstreams reader. */
const PLANE_PAGES = 100;
/** Plane lets a key send 60 requests a minute. This read takes a third, as Workstreams uses the same key. */
const PLANE_REQUEST_MS = 3_000;
/** How often one read waits as long as Plane asks and goes on, and the longest such wait. */
const PLANE_PAUSES = 4;
const PLANE_PAUSE_LIMIT_MS = 90_000;

const UNKNOWN_OWNER = 'so it is not clear which items are yours';
const NO_MODULES = 'does not say which module each work item is in';

interface PlaneProject extends TrackerEntity { identifier: string }

async function readPlane(
  config: RuntimeConfig,
  access: { baseUrl: string; workspace: string; headers: Record<string, string>; linkedKey: boolean },
  http: LinkedHttp,
  signal?: AbortSignal
): Promise<TrackerFindings> {
  const startedAt = Date.now();
  const todayPkt = getTodayPkt();
  // Module membership is read only when a workspace claims work items by module.
  const wantsModules = selectorsUse(config.workspaces, 'plane', 'planeModules');
  const root = access.baseUrl.replace(/\/$/, '');
  const base = `${root}/api/v1/workspaces/${encodeURIComponent(access.workspace)}`;
  let requests = 0;
  let pauses = 0;

  /** One answer. Many projects pass Plane's limit, so the read then waits as long as Plane asks and goes on. */
  async function get(url: string): Promise<unknown> {
    for (let waitMs = 0; ;) {
      try {
        const { body } = await ask(async () => {
          if (waitMs > 0) await pause(waitMs, signal);
          requests++;
          return http({ url, method: 'GET', headers: { ...access.headers, Accept: 'application/json' } });
        });
        return body;
      } catch (err) {
        if (!(err instanceof ReadStopped) || !err.waitMs || err.waitMs > PLANE_PAUSE_LIMIT_MS || pauses >= PLANE_PAUSES) throw err;
        pauses++;
        waitMs = err.waitMs;
      }
    }
  }

  /** Every row of one paged list. Pages can overlap, so a row can be there twice, its newer copy last. */
  async function readAll(route: string): Promise<unknown[]> {
    const rows: unknown[] = [];
    const seen = new Set<string>();
    let next: PlaneNextPage | null = null;
    for (let pages = 1; pages <= PLANE_PAGES; pages++) {
      const url: string = `${base}/${route}/?per_page=100${next ? `&${next[0]}=${encodeURIComponent(next[1])}` : ''}`;
      const body = await get(url);
      const results = Array.isArray(body) ? body : rec(body).results;
      if (!Array.isArray(results)) throw new ReadStopped(UNREADABLE);
      for (const row of results) rows.push(row);
      try {
        next = Array.isArray(body) ? null : nextPlanePage(body as PlanePageInfo, url, seen);
      } catch {
        throw new ReadStopped('stopped in the middle of a list');
      }
      if (!next) return rows;
    }
    throw new ReadStopped('has more than can be read at once');
  }

  // By ID: overlapping pages list a project twice, and its work items must be read once.
  const projects = new Map<string, PlaneProject>();
  /** Projects this read may have missed items of, whose stored rows therefore stay. */
  const missed = new Set<string>();
  /** Projects that are not the person's. Plane lists public ones to everyone, and their items to members only. */
  const foreign = new Set<string>();
  let nameless = false;
  let cutShort: string | undefined;
  for (const row of await readAll('projects')) {
    const id = str(rec(row).id);
    const project = trackerEntity(row);
    if (id && rec(row).is_member === false) foreign.add(id);
    else if (id && project && typeof project.identifier === 'string') projects.set(id, project as PlaneProject);
    else {
      cutShort = UNREADABLE;
      if (id) missed.add(id);
      else nameless = true;
    }
  }
  const names = new Map<string, string>();
  const me = await readOwner();

  /**
   * Whose key this is. That decides which items are the person's own, so without it nothing is stored.
   * A key linked in Connectors belongs to one Plane user, so it names the user itself. A host set up
   * with a settings file keeps matching the config's operator email or names.
   */
  async function readOwner(): Promise<string> {
    let owner: string | null = null;
    let unknown: ReadStopped | null = null;
    if (access.linkedKey) {
      try {
        owner = str(rec(await get(`${root}/api/v1/users/me/`)).id);
      } catch (err) {
        if (!(err instanceof ReadStopped) || err.refused) throw err;
        unknown = err;
      }
    }
    let members: unknown[] = [];
    try {
      members = await readAll('members');
    } catch (err) {
      // Plane does not show the members to a guest. A guest's own key still says whose it is.
      if (!owner || !(err instanceof ReadStopped) || err.status !== 403) throw err;
    }
    let rank: 0 | 1 | 2 = 0;
    let matches: string[] = [];
    for (const row of members) {
      const { member } = rec(row);
      const id = planeRef(member) ?? str(rec(row).id);
      if (!id) continue;
      const person = { ...rec(row), ...rec(member) };
      const name = str(person.display_name) ?? str(person.first_name) ?? 'Member';
      names.set(id, name);
      const match = operatorMatchRank(config, name, str(person.email) ?? '');
      if (match === 0 || match < rank) continue;
      if (match > rank) matches = [];
      rank = match;
      if (!matches.includes(id)) matches.push(id);
    }
    if (owner) return owner;
    if (names.size === 0) throw new ReadStopped(`sent an empty list of members, ${UNKNOWN_OWNER}`);
    if (matches.length > 1) throw new ReadStopped(`has more than one member with your name, ${UNKNOWN_OWNER}`);
    if (matches.length === 1) return matches[0];
    // On a new install the key's owner is the only match, so say why it could not be read.
    throw unknown ?? new ReadStopped(`has no member with your name or email, ${UNKNOWN_OWNER}`);
  }

  /**
   * Which modules each work item is in. Items that name their modules are read as they are. Servers
   * that keep membership apart are asked module by module. A module no workspace claims may vanish
   * meanwhile and is skipped. When the module list, or a claimed module's members, cannot be read,
   * the project is not filed: a claimed module's items must never fall to another workspace.
   */
  async function readModules(route: string, rows: Map<string, Record<string, unknown>>): Promise<Map<string, TrackerEntity[]>> {
    const byIssue = new Map<string, TrackerEntity[]>();
    if (rows.size === 0) return byIssue;
    const named = [...rows].map(([id, row]) => ({ id, refs: planeModuleRefs(row) }));
    const separate = named.every(({ refs }) => refs === undefined);
    const modules = new Map<string, TrackerEntity>();
    if (separate || named.some(({ refs }) => refs?.some((ref) => typeof ref === 'string'))) {
      let listed: unknown[];
      try {
        listed = await readAll(`${route}/modules`);
      } catch (err) {
        throw err instanceof ReadStopped && err.status === 404 ? new ReadStopped(NO_MODULES) : err;
      }
      for (const row of listed) {
        const mod = trackerEntity(row);
        if (!mod) throw new ReadStopped(UNREADABLE);
        modules.set(mod.id, mod);
      }
    }
    if (!separate) {
      for (const { id, refs = [] } of named) {
        byIssue.set(id, refs.flatMap((ref) => (typeof ref === 'string' ? modules.get(ref) : trackerEntity(ref)) ?? []));
      }
      return byIssue;
    }
    let gone = 0;
    for (const mod of modules.values()) {
      const claimed = planeModuleClaimed(config.workspaces, mod);
      let links: unknown[];
      try {
        links = await readAll(`${route}/modules/${encodeURIComponent(mod.id)}/module-issues`);
      } catch (err) {
        if (!(err instanceof ReadStopped) || err.status !== 404) throw err;
        if (claimed) throw new ReadStopped(NO_MODULES);
        gone++;
        continue;
      }
      for (const link of links) {
        const id = planeModuleIssueId(rec(link));
        if (id) byIssue.set(id, [...(byIssue.get(id) ?? []), mod]);
        else if (claimed) throw new ReadStopped(UNREADABLE);
      }
    }
    if (modules.size > 0 && gone === modules.size) throw new ReadStopped(NO_MODULES);
    return byIssue;
  }

  /** One project's open work items, all of them or none. Null when Plane does not show this key the project. */
  async function readProject(project: PlaneProject): Promise<{ items: OwnedTrackerItem[]; skippedIds: string[]; unnamed: number } | null> {
    const route = `projects/${encodeURIComponent(project.id)}`;
    const states = new Map<string, PlaneState>();
    try {
      for (const row of await readAll(`${route}/states`)) {
        const state = planeState(row);
        const id = str(rec(row).id);
        if (id && state) states.set(id, state);
      }
    } catch (err) {
      if (err instanceof ReadStopped && (err.status === 403 || err.status === 404)) return null;
      throw err;
    }
    const stateOf = (issue: Record<string, unknown>): PlaneState =>
      states.get(planeRef(issue.state) ?? '') ?? planeState(issue.state) ?? { name: 'Open', group: 'started' };
    const open = new Map<string, Record<string, unknown>>();
    let unnamed = 0;
    for (const row of await readAll(`${route}/issues`)) {
      const issue = rec(row);
      const id = str(issue.id);
      if (!id) unnamed++;
      else if (['completed', 'cancelled'].includes(stateOf(issue).group)) open.delete(id);
      else open.set(id, issue);
    }
    // Without membership a module's owner could lose its items to another workspace.
    const modules = wantsModules ? await readModules(route, open) : new Map<string, TrackerEntity[]>();

    const items: OwnedTrackerItem[] = [];
    const skippedIds: string[] = [];
    for (const [id, issue] of open) {
      const rowId = `plane:${project.id}:${id}`;
      const { name, sequence_id: number, target_date: target, assignees } = issue;
      const people = list(assignees).flatMap((person) => planeRef(person) ?? []);
      // An item without a field the store needs, or that does not say whose it is, is skipped, so one
      // odd answer never stops the rest. One read before keeps its row: it is still open.
      if (typeof name !== 'string' || (typeof number !== 'number' && !str(number)) || (target != null && typeof target !== 'string') ||
          (assignees != null && !Array.isArray(assignees)) || people.length < list(assignees).length ||
          (issue.state != null && !planeRef(issue.state))) {
        skippedIds.push(rowId);
        continue;
      }
      const ownerScopes: TrackerGroup[] = [{ scope: 'planeProjects', entity: project }];
      for (const entity of modules.get(id) ?? []) ownerScopes.push({ scope: 'planeModules', entity, parent: project.name });
      const workspace = trackerItemWorkspace(config, 'plane', ownerScopes);
      if (!workspace) continue;
      const due = target ? target.slice(0, 10) : null;
      const state = stateOf(issue);
      items.push({
        id: rowId,
        source: 'plane',
        workspace,
        issueKey: `${project.identifier}-${number}`,
        title: name,
        stateName: state.name,
        stateGroup: state.group,
        priority: mapPlanePriority(str(issue.priority)),
        assigneeName: people.map((person) => names.get(person) ?? person.slice(0, 6)).join(', ') || null,
        ownerBucket: people.length === 0 ? 'unassigned' : people.includes(me) ? 'me' : 'others',
        dueDate: due,
        isOverdue: Boolean(due && due < todayPkt),
        isDueToday: Boolean(due && due === todayPkt),
        url: `${root.replace('//api.plane.so', '//app.plane.so')}/${access.workspace}/projects/${project.id}/issues/${id}`,
        projectName: project.name,
        updatedAt: str(issue.updated_at) ?? str(issue.created_at) ?? new Date().toISOString(),
        ownerScopes,
      });
    }
    return { items, skippedIds, unnamed };
  }

  const items: OwnedTrackerItem[] = [];
  const skippedIds: string[] = [];
  let unnamed = 0;
  let answered = 0;
  let failure: ReadStopped | null = null;
  // A project no workspace could own is not read, as in the Workstreams view.
  for (const project of [...projects.values()].filter((p) => planeProjectWanted(config.workspaces, p))) {
    // Once Plane asked for a longer pause than a read waits out, the other projects keep what they had.
    if (failure?.waitMs !== undefined) {
      missed.add(project.id);
      continue;
    }
    try {
      const found = await readProject(project);
      answered++;
      if (!found) continue;
      items.push(...found.items);
      skippedIds.push(...found.skippedIds);
      unnamed += found.unnamed;
      if (found.unnamed > 0) missed.add(project.id);
    } catch (err) {
      if (!(err instanceof ReadStopped) || err.status === 401) throw err;
      missed.add(project.id);
      const why = err.refused ? `does not show this key all of ${project.name}` : `${err.message} for ${project.name}`;
      if (!failure || err.waitMs !== undefined) failure = new ReadStopped(why, { waitMs: err.waitMs });
    }
  }
  return {
    items, skippedIds, unnamed, waitMs: failure?.waitMs,
    // When no project could be read, this read says nothing at all.
    error: failure && answered === 0 ? failure.message : null,
    cutShort: failure?.message ?? cutShort,
    mayMiss: (rowId) => {
      const project = rowId.split(':')[1];
      return missed.has(project) || (nameless && !projects.has(project) && !foreign.has(project));
    },
    restMs: Math.max(0, requests * PLANE_REQUEST_MS - (Date.now() - startedAt)),
  };
}

interface PlaneState { name: string; group: string }

function planeState(value: unknown): PlaneState | null {
  const { name, group } = rec(value);
  return typeof name === 'string' && typeof group === 'string' ? { name, group } : null;
}

/** The ID of a state or a person. Servers send it alone, or with the whole object it belongs to. */
const planeRef = (value: unknown): string | null => str(value) ?? str(rec(value).id);

export async function mutateLinearIssue(
  config: RuntimeConfig,
  issueId: string,
  mutation: { dueDate?: string; close?: boolean },
  linked?: LinkedTrackerAccess | null,
  readWith?: string | null
): Promise<{ ok: boolean; detail: string; changed?: boolean }> {
  // The same key the collector read the item with: the settings file, else a linked account's.
  const fileKey = readTrackerFileKey(config, 'linear');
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
