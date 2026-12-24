import { createHmac, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { BRAND } from '@dusk/shared';
import { askedWaitMs, USUAL_WAIT_MS } from '../connectors/sign-in/http.js';
import { CUT_SHORT_WORDS, LESS_OFTEN, lessOftenWords, missingWords } from '../connectors/sign-in/words.js';
import { list, rec } from '../linked-accounts/ask.js';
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

function mapPlanePriority(p: unknown): Priority {
  const low = typeof p === 'string' ? p.toLowerCase() : '';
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
  /** Stored rows this read did settle, whatever else is missing: filed, finished at the service, or of no workspace. */
  settled?: ReadonlySet<string>;
  /** Which account the read used, stored with its items so a later change goes out only for it. */
  account?: string;
  /** What to do about `error`, when it is not a key to check. */
  repair?: string;
  /** What the tool's own row says in place of `error`: what happened, and what to do. */
  why?: string;
  /** What this read had to leave out, for the tool's own row. */
  note?: string;
  /** What could not be read and why, in a few words for Health. */
  unread?: string;
  /** How long the tracker asks to be left alone. */
  waitMs?: number;
  /** How long the reads of the timer leave it alone after this one, so that they stay within its limit. */
  restMs?: number;
}

/** Ends a read, or the read of one part. The message says why as it is. */
class BadAnswer extends Error {
  constructor(message: string, readonly status: number | null = null) {
    super(message);
  }
}

/** Whether an error ends the whole read and not only a part of it: the key is refused, or the account is gone. */
const endsRead = (err: unknown) =>
  err instanceof TrackerAccessChangedError || (err instanceof BadAnswer && (err.status === 401 || err.status === 403));

/**
 * Why one part could not be read. A service's or the network's own words could read as an alert in
 * Health. An alert waits while no tool answers, and knows that by "did not answer".
 */
const whyUnread = (err: unknown): string =>
  err instanceof BadAnswer || err instanceof SyntaxError ? (err instanceof BadAnswer && err.status ? `HTTP ${err.status}` : 'malformed') : 'did not answer';

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
/** A team, a project or the like, as the workspace rule reads it. */
const isEntity = (value: unknown): value is TrackerEntity =>
  typeof value === 'object' && value !== null && isText((value as TrackerEntity).id) && typeof (value as TrackerEntity).name === 'string';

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

/**
 * The longest pause that is waited out in the middle of a read, and the shortest: a limit that counts
 * the last minute frees one request after another, and may say to come back in a second for each.
 */
const LONGEST_WAIT_MS = 90_000;
const SHORTEST_WAIT_MS = 5_000;

/**
 * The requests of one read, until the tracker asks to be left alone. Then nothing more goes out, and
 * every other request gets the same refusal. Until `patientUntil`, and once the tracker has answered,
 * such a pause is waited out instead.
 */
class TrackerRequests {
  sent = 0;
  pause: { status: number; waitMs: number } | null = null;

  constructor(private readonly send: typeof fetch, private readonly signal?: AbortSignal, private readonly patientUntil = 0) {}

  async ask(url: string, init: RequestInit): Promise<Response> {
    while (!this.pause) {
      this.sent++;
      const res = await this.send(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      const { status } = res;
      const waitMs = status === 429 || status >= 500 ? askedWaitMs(res.headers, Date.now()) ?? (status === 429 ? USUAL_WAIT_MS : 0) : 0;
      if (!waitMs) return res;
      const waited = Math.max(waitMs, SHORTEST_WAIT_MS);
      const patient = status === 429 && this.sent > 1 && waited <= LONGEST_WAIT_MS && Date.now() + waited <= this.patientUntil;
      if (patient) await sleep(waited, undefined, { signal: this.signal });
      else this.pause = { status, waitMs };
    }
    return new Response(null, { status: this.pause.status });
  }

  /** A read as it goes on from here. One that a limit left without anything says so. */
  told(tracker: 'Linear' | 'Plane', res: TrackerReadResult): TrackerReadResult {
    const limit = res.error !== null && this.pause?.status === 429;
    return { ...res, waitMs: this.pause?.waitMs, ...(limit ? { error: `${tracker} ${LESS_OFTEN}`, why: lessOftenWords(tracker) } : {}) };
  }
}

interface LinearConnection<T> { nodes?: T[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } }
interface LinearNode {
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
  project: (TrackerEntity & { initiatives?: LinearConnection<TrackerEntity> }) | null;
}

/**
 * Linear can send its lists and an error beside them, whose path says what it is about. When that is
 * one issue, all but its ID goes, so it counts as odd and never as an issue without a project. False
 * for an error about anything else.
 */
function dropOddIssue(data: unknown, path: unknown): boolean {
  const [name, key, index] = list(path);
  const nodes = rec(rec(data)[String(name)]).nodes;
  if (key !== 'nodes' || typeof index !== 'number' || !Array.isArray(nodes) || !(index in nodes)) return false;
  nodes[index] = { id: rec(nodes[index]).id };
  return true;
}

/** Whether an issue came with all that a stored row needs, and says whose it is and where it belongs. */
const isLinearIssue = ({ identifier, title, dueDate, updatedAt, state, assignee, team, project }: LinearNode): boolean =>
  [identifier, title, updatedAt, state?.name, state?.type].every((value) => typeof value === 'string') &&
  (dueDate == null || typeof dueDate === 'string') && (assignee == null || isText(assignee.id)) &&
  (team == null || isEntity(team)) && (project == null || isEntity(project));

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
  const linear = new TrackerRequests(stoppable(guard.fetch, signal));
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

  async function linearQuery<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    const res = await linear.ask('https://api.linear.app/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: apiKey! },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new BadAnswer(`Linear HTTP ${res.status}`, res.status);
    const json = (await res.json()) as { data?: T; errors?: unknown } | null;
    const error = list(json?.errors).map(rec).find(({ path }) => !dropOddIssue(json?.data, path));
    if (error) throw new BadAnswer(String(error.message ?? 'Linear refused the query'));
    if (!json?.data) throw new BadAnswer('Linear response malformed');
    return json.data;
  }

  /** A project's initiatives, or null when they cannot all be read. Each project is asked for the rest of them once. */
  const initiativesByProject = new Map<string, TrackerEntity[] | null>();
  async function projectInitiatives(project: NonNullable<LinearNode['project']>): Promise<TrackerEntity[] | null> {
    const known = initiativesByProject.get(project.id);
    if (known !== undefined) return known;
    const nodes: TrackerEntity[] = [];
    let whole = false;
    try {
      let page = project.initiatives;
      const seen = new Set<string>();
      while (Array.isArray(page?.nodes) && page.nodes.every(isEntity)) {
        nodes.push(...page.nodes);
        whole = page.pageInfo?.hasNextPage === false;
        const after = page.pageInfo?.endCursor;
        if (whole || !after || seen.has(after) || seen.size >= 9) break;
        seen.add(after);
        const data = await linearQuery<{ project?: { initiatives?: LinearConnection<TrackerEntity> } | null }>(`
          query CommandInboxProjectInitiatives($id: String!, $after: String!) {
            project(id: $id) { initiatives(first: 50, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }
          }`, { id: project.id, after });
        page = data.project?.initiatives;
      }
    } catch (err) {
      if (endsRead(err)) throw err;
    }
    const initiatives = whole ? nodes : null;
    initiativesByProject.set(project.id, initiatives);
    return initiatives;
  }

  const issues = new Map<string, LinearNode>();
  /** Issues with no usable ID. None can be matched to a stored row, so every row may be one of them. */
  let unnamed = 0;
  /** Why a part of the lists did not come. */
  let failed: string | null = null;
  /** The lists do not say themselves that this is all. */
  let cutShort = false;

  /** Takes in one page, and says whether it brought anything new. A page of issues with no ID cannot tell. */
  function take(nodes: unknown[], newer: boolean): boolean {
    let usable = 0;
    const before = issues.size;
    for (const node of nodes as (LinearNode | null)[]) {
      if (!isText(node?.id) || node.id.trim() !== node.id) {
        unnamed++;
        continue;
      }
      usable++;
      if (newer || !issues.has(node.id)) issues.set(node.id, node);
    }
    return issues.size > before || (usable === 0 && nodes.length > 0);
  }

  /** The person's issues, page by page. When a page does not come, the ones before it still count. */
  async function readMine(first: LinearConnection<LinearNode> | undefined): Promise<void> {
    if (!Array.isArray(first?.nodes)) throw new BadAnswer('Linear assigned issues response malformed (missing nodes)');
    take(first.nodes, true);
    // A long first page that does not say whether more follow is not taken for the whole list.
    if (typeof first.pageInfo?.hasNextPage !== 'boolean') cutShort = first.nodes.length >= 60;
    let info = first.pageInfo;
    const seen = new Set<string>();
    for (let pages = 1; info?.hasNextPage; pages++) {
      const after = info.endCursor;
      if (!after || seen.has(after) || pages >= 10) {
        cutShort = true;
        return;
      }
      seen.add(after);
      let page: LinearConnection<LinearNode> | undefined;
      try {
        page = (await linearQuery<{ myIssues?: LinearConnection<LinearNode> }>(nextMyIssuesQuery, { after })).myIssues;
        if (!Array.isArray(page?.nodes)) throw new BadAnswer('malformed');
      } catch (err) {
        if (endsRead(err)) throw err;
        failed = `page ${pages + 1}: ${whyUnread(err)}`;
        return;
      }
      info = page.pageInfo;
      const advanced = take(page.nodes, true);
      if (typeof info?.hasNextPage !== 'boolean' || (info.hasNextPage && !advanced)) {
        cutShort = true;
        return;
      }
    }
  }

  try {
    const answer = await linearQuery<{
      viewer?: { id?: unknown } | null; myIssues?: LinearConnection<LinearNode>; teamIssues?: LinearConnection<LinearNode>;
    }>(initialQuery);
    const viewerId = answer.viewer?.id;
    if (!isText(viewerId)) throw new BadAnswer('Linear viewer missing from GraphQL response');
    await readMine(answer.myIssues);
    // The person's own copy of an issue is the newer one.
    if (Array.isArray(answer.teamIssues?.nodes)) take(answer.teamIssues.nodes, false);
    else if (answer.teamIssues !== undefined) failed = 'the list of the whole team: malformed';

    const items: OwnedTrackerItem[] = [];
    const keepIds: string[] = [];
    for (const n of issues.values()) {
      const initiatives = isLinearIssue(n) ? (wantsInitiatives && n.project ? await projectInitiatives(n.project) : []) : null;
      // An issue without a field the store needs, or that cannot say where it belongs, is left out, so
      // one odd answer never stops the rest. One read before keeps its row: it is still open.
      if (!initiatives) {
        keepIds.push(`linear:${n.id}`);
        continue;
      }
      // The same groups and rule as the Workstreams view decide which workspace files the issue.
      const ownerScopes: TrackerGroup[] = [];
      if (n.team) ownerScopes.push({ scope: 'linearTeams', entity: n.team });
      if (n.project) {
        ownerScopes.push({ scope: 'linearProjects', entity: n.project });
        for (const entity of initiatives) ownerScopes.push({ scope: 'linearInitiatives', entity });
      }
      const workspace = trackerItemWorkspace(config, 'linear', ownerScopes);
      if (!workspace) continue;
      const due = n.dueDate ? n.dueDate.slice(0, 10) : null;
      const isOverdue = Boolean(due && due < todayPkt);
      const isDueToday = Boolean(due && due === todayPkt);
      const ownerBucket: TrackerItem['ownerBucket'] = !n.assignee
        ? 'unassigned'
        : n.assignee.id === viewerId.trim()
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
    return linear.told('Linear', {
      items, error: null, keepIds, account,
      incomplete: unnamed > 0,
      cutShort: cutShort || failed !== null,
      // What did not come stays as it was for as long as it does not come, also right after a new key.
      keeps: failed === null ? undefined : () => true,
      note: missingWords(keepIds.length + unnamed, 'open issue') ?? undefined,
      unread: failed ?? undefined,
    });
  } catch (err) {
    if (err instanceof TrackerAccessChangedError) return { items: [], error: err.message };
    if (err instanceof BadAnswer) return linear.told('Linear', { items: [], error: err.message });
    const reason = (err as Error).name === 'TimeoutError' ? 'did not answer in time' : `fetch error: ${(err as Error).message}`;
    return { items: [], error: `Linear ${reason}` };
  }
}

const UNNAMED_MEMBER = 'Member';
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

/** Plane takes 60 requests a minute for one key, which Workstreams uses too. The reads of the timer aim at a third of that. */
const PLANE_REQUEST_MS = 3_000;
/** The timer reads twice a minute, so few requests need no rest. */
const TIMER_MS = 30_000;
/** A longer rest would look as if nobody read the account any more. */
const LONGEST_REST_MS = 10 * 60_000;
/** A large workspace takes more requests than that, so its read goes on in the next minutes. The rest of its time is for the last of them. */
const PLANE_PATIENCE_MS = 7 * 60_000;

/** The account a read would use now, as `account` of what it brings. Null when its key cannot be read. */
export function trackerAccountNow(config: RuntimeConfig, tracker: 'linear' | 'plane', linked?: LinkedTrackerAccess | null): string | null {
  try {
    const access = tracker === 'plane' ? resolvePlaneAccess(config, linked) : null;
    if (access && !('error' in access)) return planeAccount(config, access, linked);
    const fileKey = readTrackerFileKey(config, tracker);
    return trackerAccountStamp(config, tracker, fileKey, fileKey ? null : linked);
  } catch {
    return null;
  }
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
  const startedAt = Date.now();
  const plane = new TrackerRequests(stoppable(guard.fetch, signal), signal, startedAt + PLANE_PATIENCE_MS);
  try {
    const result = await readPlane(config, access, plane);
    guard.check();
    const share = plane.sent * PLANE_REQUEST_MS;
    const restMs = share > TIMER_MS ? Math.min(LONGEST_REST_MS, Math.max(0, share - (Date.now() - startedAt))) : 0;
    return { ...plane.told('Plane', result), account, restMs };
  } catch (err) {
    if (err instanceof TrackerAccessChangedError) return { items: [], error: err.message };
    throw err;
  }
}

/** `is_member` is missing on older servers. */
type PlaneProject = TrackerEntity & { identifier: string; is_member?: unknown };
interface PlaneState { id: string; name: string; group: string }
type PlaneModuleRef = string | TrackerEntity;
interface PlaneIssue {
  id: string;
  sequence_id: number | string;
  name: string;
  priority?: unknown;
  /** Servers send a state and a person as an ID, or as the whole object. */
  state?: unknown;
  assignees?: unknown[] | null;
  target_date?: string | null;
  updated_at?: unknown;
  modules?: PlaneModuleRef[] | null;
  module_ids?: string[] | null;
  module?: PlaneModuleRef | PlaneModuleRef[] | null;
}

function planeRef(value: unknown): string | null {
  const id = typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : value;
  return isText(id) ? id : null;
}

const isPlaneState = (value: unknown): value is PlaneState => isEntity(value) && typeof (value as Partial<PlaneState>).group === 'string';

/** Whether a work item came with all that a stored row needs, and says whose it is. */
const isPlaneIssue = ({ name, sequence_id: number, target_date: day, assignees, state }: PlaneIssue): boolean =>
  typeof name === 'string' && (typeof number === 'number' || isText(number)) && (day == null || typeof day === 'string') &&
  (assignees == null || (Array.isArray(assignees) && assignees.every(planeRef))) && (state == null || planeRef(state) !== null);

/** One paged list of Plane: the rows that came, and why the rest did not. `longer`: it goes on after the last page that is read. */
interface PlaneList<T> { rows: T[]; error: string | null; status: number | null; longer?: boolean }

const listNames = new Intl.ListFormat('en-GB', { type: 'conjunction' });

async function readPlane(
  config: RuntimeConfig,
  access: { baseUrl: string; workspace: string; headers: Record<string, string>; linkedKey: boolean },
  plane: TrackerRequests
): Promise<TrackerReadResult> {
  const { baseUrl: planeBaseUrl, workspace: planeWorkspace, headers: accessHeaders, linkedKey } = access;

  const todayPkt = getTodayPkt();
  // Module membership is read only when a workspace claims work items by module.
  const wantsModules = selectorsUse(config.workspaces, 'plane', 'planeModules');

  const get = (url: string) => plane.ask(url, { headers: { ...accessHeaders, Accept: 'application/json' } });
  const base = `${planeBaseUrl.replace(/\/$/, '')}/api/v1/workspaces/${encodeURIComponent(planeWorkspace)}`;

  /**
   * Every row of one paged Plane list that came, and why the rest did not. Pages follow a cursor or a
   * `next` URL's page number, as in the Workstreams reader, and a page that repeats or does not say
   * where the next one starts ends the read as incomplete. Pages can overlap: a row listed twice is
   * kept once, as its later copy. A refused key ends the whole read.
   */
  async function readAll<T>(route: string): Promise<PlaneList<T>> {
    const rows: T[] = [];
    const at = new Map<string, number>();
    const seen = new Set<string>();
    let next: PlaneNextPage | null = null;
    for (let pages = 1; pages <= 10; pages++) {
      const url: string = `${base}/${route}/?per_page=100${next ? `&${next[0]}=${encodeURIComponent(next[1])}` : ''}`;
      let json: T[] | ({ results?: T[] } & PlanePageInfo) | null;
      try {
        const res = await get(url);
        if (!res.ok) throw new BadAnswer(`Plane HTTP ${res.status}`, res.status);
        json = await res.json();
      } catch (err) {
        const status = err instanceof BadAnswer ? err.status : null;
        if (err instanceof TrackerAccessChangedError || status === 401) throw err;
        return { rows, error: whyUnread(err), status };
      }
      const results = Array.isArray(json) ? json : json?.results;
      if (!Array.isArray(results)) return { rows, error: 'malformed', status: null };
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
        next = Array.isArray(json) ? null : nextPlanePage(json!, url, seen);
      } catch {
        return { rows, error: 'pagination incomplete', status: null };
      }
      if (!next) return { rows, error: null, status: null };
    }
    return { rows, error: 'pagination incomplete', status: null, longer: true };
  }

  /** Why a part of a project did not come. A project may refuse what the key may read elsewhere, which is no refused key. */
  const reason = ({ error, status }: PlaneList<unknown>) => (status === 403 ? 'refused' : error);

  /**
   * Which modules each work item is in. Items that name their modules are read as they are. Servers
   * that keep membership apart are asked module by module. A module no workspace claims may vanish
   * meanwhile and is skipped. When the module list, or a claimed module's members, cannot be read,
   * the project fails closed: a claimed module's items must never fall to another workspace.
   */
  async function moduleMembership(projectId: string, rows: PlaneIssue[]): Promise<{ byIssue: Map<string, TrackerEntity[]> } | { error: string }> {
    const byIssue = new Map<string, TrackerEntity[]>();
    if (rows.length === 0) return { byIssue };
    const prefix = `projects/${encodeURIComponent(projectId)}`;
    const separate = rows.every((row) => planeModuleRefs(row) === undefined);
    const needsList = separate || rows.some((row) => planeModuleRefs(row)?.some((ref) => typeof ref === 'string'));
    const modules = new Map<string, TrackerEntity>();
    if (needsList) {
      const listed = await readAll<unknown>(`${prefix}/modules`);
      if (listed.error) return { error: listed.status === 404 ? 'module list unavailable' : `modules ${reason(listed)}` };
      for (const mod of listed.rows) {
        if (!isEntity(mod)) return { error: 'modules malformed' };
        modules.set(mod.id, mod);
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
      if (linked.error) {
        if (linked.status === 404 && !planeModuleClaimed(config.workspaces, mod)) {
          missing++;
          continue;
        }
        return { error: linked.status === 404 ? 'module membership unavailable' : `module issues ${reason(linked)}` };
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
    const listed = await readAll<Partial<PlaneProject> | null>('projects');
    if (listed.error && listed.rows.length === 0) throw new BadAnswer(`Plane projects ${listed.error}`);
    const projects = new Map<string, PlaneProject>();
    /** Projects of others. Plane lists public ones to everyone, and what is in them to their members only. */
    const foreign = new Set<string>();
    /** What did not come of a project, by its ID. Its stored rows stay as they were. */
    const lost = new Map<string, string>();
    let oddProjects = 0;
    /** Whether every project is known. One that is not may be the project of any stored row. */
    let allKnown = listed.error === null;
    for (const row of listed.rows) {
      if (isText(row?.id) && row.is_member === false) foreign.add(row.id);
      else if (isEntity(row) && typeof row.identifier === 'string') projects.set(row.id, row as PlaneProject);
      else {
        oddProjects++;
        if (isText(row?.id)) lost.set(row.id, 'a project malformed');
        else allKnown = false;
      }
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
    let keyOwnerName = UNNAMED_MEMBER;
    let keyOwnerError: string | null = null;
    if (linkedKey || !named) {
      try {
        const meRes = await get(`${planeBaseUrl.replace(/\/$/, '')}/api/v1/users/me/`);
        const refused = meRes.status === 401 || meRes.status === 403;
        if (refused && linkedKey) return { items: [], error: `Plane HTTP ${meRes.status}` };
        if (meRes.ok) {
          const me = (await meRes.json()) as { id?: unknown; display_name?: unknown; first_name?: unknown } | null;
          if (typeof me?.id === 'string' && me.id) keyOwnerId = me.id;
          keyOwnerName = [me?.display_name, me?.first_name].find(isText) ?? UNNAMED_MEMBER;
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
        const memRes = await get(memUrl);
        // Plane does not show the members to a guest. A guest's own key still says whose it is.
        if (memRes.status === 403 && keyOwnerId) {
          membersMap.set(keyOwnerId, keyOwnerName);
          break;
        }
        if (memRes.status === 403 && keyOwnerError) return { items: [], error: `Plane users/me unavailable (${keyOwnerError})` };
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
          const id = [m?.member?.id, m?.id].find(isText);
          const name = [m?.member?.display_name, m?.member?.first_name, m?.display_name, m?.first_name].find(isText) ?? UNNAMED_MEMBER;
          const email = [m?.member?.email, m?.email].find(isText)?.toLowerCase() ?? '';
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
    const keepIds: string[] = [];
    let unnamed = 0;
    /** A project holds more than is read of it. As with every such list, what is missing stays for a while only. */
    let cutShort = false;
    const settled = new Set<string>();
    /** Projects that refuse the key and do not say whether the person is in them. */
    const refusing: PlaneProject[] = [];

    // A project no workspace could own is not read, as in the Workstreams view.
    const wanted = [...projects.values()].filter((proj) => planeProjectWanted(config.workspaces, proj));
    for (const proj of wanted) {
      const route = `projects/${encodeURIComponent(proj.id)}`;
      const miss = (why: string) => lost.set(proj.id, `${proj.identifier} ${why}`);
      if (plane.pause) {
        miss('not asked');
        continue;
      }
      const states = await readAll<unknown>(`${route}/states`);
      if (states.status === 403) {
        if (proj.is_member === true) miss('refused');
        else refusing.push(proj);
        continue;
      }
      // Without every state, a closed item could pass for an open one.
      if (states.error || !states.rows.every(isPlaneState)) {
        miss(`states ${states.error ?? 'malformed'}`);
        continue;
      }
      const statesById = new Map(states.rows.map((state) => [state.id, state]));
      const stateOf = (iss: PlaneIssue) => statesById.get(planeRef(iss.state) ?? '') ?? { name: 'Open', group: 'started' };

      // The items on the pages that came count, also when a later page (of up to 10 x 100) does not.
      const issues = await readAll<PlaneIssue | null>(`${route}/issues`);
      if (issues.longer) cutShort = true;
      else if (issues.error) miss(`issues ${reason(issues)}`);
      const openIssues: PlaneIssue[] = [];
      for (const iss of issues.rows) {
        if (!isText(iss?.id)) unnamed++;
        else if (['completed', 'cancelled'].includes(stateOf(iss).group)) settled.add(`plane:${proj.id}:${iss.id}`);
        else openIssues.push(iss);
      }
      let modulesByIssue = new Map<string, TrackerEntity[]>();
      if (wantsModules) {
        // Without membership a module's owner could lose its items to another workspace.
        const membership = await moduleMembership(proj.id, openIssues);
        if ('error' in membership) {
          miss(membership.error);
          continue;
        }
        modulesByIssue = membership.byIssue;
      }

      for (const iss of openIssues) {
        const id = `plane:${proj.id}:${iss.id}`;
        // An item in an odd shape is left out, so it never stops the rest. One read before keeps its row.
        if (!isPlaneIssue(iss)) {
          keepIds.push(id);
          continue;
        }
        settled.add(id);
        const ownerScopes: TrackerGroup[] = [{ scope: 'planeProjects', entity: proj }];
        for (const entity of modulesByIssue.get(iss.id) ?? []) {
          ownerScopes.push({ scope: 'planeModules', entity, parent: proj.name });
        }
        const workspace = trackerItemWorkspace(config, 'plane', ownerScopes);
        if (!workspace) continue;

        const state = stateOf(iss);
        const assignees = (iss.assignees ?? []).map((person) => planeRef(person)!);
        const assigneeNames = assignees.map((person) => membersMap.get(person) ?? UNNAMED_MEMBER);
        const isMine = myMemberId ? assignees.includes(myMemberId) : false;
        const ownerBucket: TrackerItem['ownerBucket'] =
          assignees.length === 0 ? 'unassigned' : isMine ? 'me' : 'others';
        const due = iss.target_date ? iss.target_date.slice(0, 10) : null;
        const isOverdue = Boolean(due && due < todayPkt);
        const isDueToday = Boolean(due && due === todayPkt);

        items.push({
          id,
          source: 'plane',
          workspace,
          issueKey: `${proj.identifier}-${iss.sequence_id}`,
          title: iss.name,
          stateName: state.name,
          stateGroup: state.group,
          priority: mapPlanePriority(iss.priority),
          assigneeName: assigneeNames.length > 0 ? assigneeNames.join(', ') : null,
          ownerBucket,
          dueDate: due,
          isOverdue,
          isDueToday,
          url: `${planeBaseUrl.replace(/\/$/, '').replace('//api.plane.so', '//app.plane.so')}/${planeWorkspace}/projects/${proj.id}/issues/${iss.id}`,
          projectName: proj.name,
          updatedAt: isText(iss.updated_at) ? iss.updated_at : new Date().toISOString(),
          ownerScopes,
        });
      }
    }
    // The person is not in those, as long as the key reads another project and still the list. A server
    // can refuse a key that no longer works in the same way, and then every row has to stay.
    const readOne = wanted.some((proj) => !lost.has(proj.id) && !refusing.includes(proj));
    if (refusing.length > 0 && (!readOne || (await readAll('projects')).error)) {
      for (const proj of refusing) lost.set(proj.id, `${proj.identifier} refused`);
    }

    const unread = [...(listed.error ? [`projects ${reason(listed)}`] : []), ...lost.values()].slice(0, 2).join('; ') || undefined;
    // When no project could be read at all, this read says nothing.
    if (lost.size > 0 && settled.size === 0 && wanted.every((proj) => lost.has(proj.id))) {
      return { items: [], error: `Plane sync failed (${unread})` };
    }
    const names = [...lost.keys()].flatMap((id) => projects.get(id)?.name ?? []);
    const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
    const note = [
      missingWords(keepIds.length + unnamed, 'open issue'),
      names.length > 0 ? `${BRAND.name} could not read all of ${listNames.format(shown)}.` : null,
      missingWords(oddProjects, 'project'),
      listed.error && !cutShort ? CUT_SHORT_WORDS : null,
    ].filter((words) => words !== null).join(' ');
    return {
      items, error: null, keepIds, unread, cutShort, settled,
      incomplete: unnamed > 0,
      // Also right after a new key: a part that did not come says nothing about the rows it had before.
      keeps: ({ id }) => {
        const project = id.split(':')[1];
        return !settled.has(id) && (lost.has(project) || (!allKnown && !projects.has(project) && !foreign.has(project)));
      },
      note: note || undefined,
    };
  } catch (err) {
    if (err instanceof TrackerAccessChangedError) throw err;
    if (err instanceof BadAnswer) return { items: [], error: err.message };
    return { items: [], error: `Plane ${(err as Error).name === 'TimeoutError' ? 'did not answer in time' : `fetch error: ${(err as Error).message}`}` };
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
