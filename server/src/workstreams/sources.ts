import { issueGroups, unsortable, type SignedInTracker } from '../collectors/signed-in-trackers.js';
import { isEntity, isText, LINEAR_FINISHED, markUnsaid, PLANE_REQUEST_MS, UNNAMED_MEMBER } from '../collectors/tracker-answers.js';
import { TrackerAccessChangedError } from '../collectors/tracker-credentials.js';
import {
  claimedGroups, planeModuleClaimed, planeModuleIssueId, planeModuleRefs, planeProjectWanted, resolveTrackerOwners,
  selectorsUse, type TrackerEntity, type TrackerGroup, type TrackerScope, type TrackerSelectors,
} from '../collectors/tracker-ownership.js';
import { nextPlanePage, type PlaneNextPage, type PlanePageInfo } from '../collectors/plane-pages.js';
import { ServiceError, type NamedPart, type SignedInIssue } from '../connectors/sign-in/index.js';
import { askedWaitMs } from '../connectors/sign-in/http.js';
import { cleanId, cleanMoment, cleanText } from '../connectors/sign-in/text.js';
import { list as listOf, rec } from '../linked-accounts/ask.js';
import type {
  RuntimeConfig, StateGroup, Tracker, TrackerIssue, TrackerWorkstream, WorkspaceDefinition,
} from '../types.js';

/** `within` is the project or module of an issue whose row stands for more, such as a team. It stays in the server. */
export interface SourceIssue extends TrackerIssue { within?: TrackerGroup }
/** What the trackers hold. The operator's choice of context is added to each response. */
export interface SourceWorkstream extends Omit<TrackerWorkstream, 'contextId' | 'contextLabel' | 'issues'> { issues: SourceIssue[] }
/** The same as the older board has it, which shows neither the project of an issue nor what it is part of. */
export const forBoard = (rows: readonly SourceWorkstream[]): Omit<TrackerWorkstream, 'contextId' | 'contextLabel'>[] =>
  rows.map((row) => ({
    ...row,
    issues: row.issues.map(({ within: _within, parent: _parent, milestone: _milestone, createdAt: _createdAt, startedAt: _startedAt, doneAt: _doneAt, ...issue }) => issue),
  }));

// Optional selectors on each runtime workspace. Existing trackerSources entries need no migration.
export interface TrackerWorkspace extends Pick<WorkspaceDefinition, 'id' | 'label'>, Omit<TrackerSelectors, 'id' | 'trackerSources'> {
  trackerSources?: WorkspaceDefinition['trackerSources'];
  githubRepos?: string[];
  githubOrgs?: string[];
}

export interface TrackerConfig extends Pick<RuntimeConfig,
  'linearEnvFile' | 'linearEnvVar' | 'planeBaseUrl' | 'planeWorkspaceSlug' | 'planeEnvFile' |
  'operatorNames' | 'prReviewerRules' | 'trackerFileKeyIgnored' | 'trackerAccessGeneration' | 'trackerDisconnects'> {
  workspaces: TrackerWorkspace[];
}

type Named = TrackerEntity;

/**
 * What one read of a tracker brought. `unreadable` counts the open issues that came without something a
 * row needs. `partial` says that a part of the lists did not come, and `fault` why. The server's own rounds
 * leave the tracker alone for `restMs` from the start of the read, so that they stay within its limit.
 */
export interface TrackerRead { rows: SourceWorkstream[]; unreadable: number; partial: boolean; fault?: unknown; restMs?: number }
/** The IDs of all open issues of the account, when the whole list of them came. */
export interface LinearRead extends TrackerRead { open?: ReadonlySet<string> }

/** The most pages of one list that are read. What a longer list has on them shows, and the tracker counts as not read in full. */
export const PAGE_LIMIT = 100;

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

  add(issue: TrackerIssue, groups: TrackerGroup[], defaultScope: TrackerScope) {
    // The Inbox files the same issue with the same rule, so a hidden context's claim holds in both.
    const { owners, explicit } = resolveTrackerOwners(this.workspaces, this.tracker, groups);
    for (const ws of owners) {
      const targets = explicit ? claimedGroups(ws, groups) : groups.filter(g => g.scope === defaultScope);
      for (const { scope, entity, parent } of targets) {
        const id = scope + ':' + entity.id;
        const key = ws.id + ':' + id;
        let stream = this.streams.get(key);
        if (!stream) {
          stream = streamFor(ws, this.tracker, id, entity.name, parent);
          this.streams.set(key, stream);
        }
        const within = scope === defaultScope ? undefined : groups.find((group) => group.scope === defaultScope);
        stream.issues.push({ ...issue, pullRequests: [], ...(within ? { within } : {}) });
      }
    }
  }

  list() {
    return [...this.streams.values()];
  }
}

function category(value: string): StateGroup {
  if (value === 'canceled' || value === 'duplicate') return 'cancelled';
  if (value === 'triage') return 'backlog';
  if (['backlog', 'started', 'completed', 'cancelled'].includes(value)) return value as StateGroup;
  return 'unstarted';
}

/** Whether an issue in this state is still work. One whose state nobody knows is. */
export const isOpen = (group: unknown) => !['completed', 'cancelled'].includes(category(String(group)));

/** The day a tracker names, without the time that some put behind it. */
const dayOf = (value: unknown) => /^\d{4}-\d{2}-\d{2}/.exec(typeof value === 'string' ? value : '')?.[0] ?? null;

/** What an issue is part of and when it was at work, as a row carries it. */
const partsOf = (group: StateGroup, { parent, part, createdAt, startedAt, doneAt }: {
  parent: unknown; part: unknown; createdAt?: unknown; startedAt?: unknown; doneAt: unknown;
}): Pick<TrackerIssue, 'parent' | 'milestone' | 'createdAt' | 'startedAt' | 'doneAt'> => {
  const { id, name } = rec(part);
  const milestone: NamedPart | null = isText(id) && isText(name) ? { id, name: cleanText(name, 200) ?? name } : null;
  return {
    parent: cleanId(parent), milestone, createdAt: cleanMoment(createdAt), startedAt: cleanMoment(startedAt),
    doneAt: group === 'completed' ? cleanMoment(doneAt) : null,
  };
};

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

/**
 * A tracker read that failed for a reason the reader knows. `code` and `status` say why and are safe
 * to log, as neither holds anything the tracker sent. A rate limit keeps the wait the tracker asked for.
 */
export class TrackerReadError extends Error {
  constructor(message: string, readonly code: string, readonly status?: number, readonly retryAfterMs?: number | null) {
    super(message);
    this.name = 'TrackerReadError';
  }
}

/** Whether a request got no answer, or one that broke off in its middle. A refusal is an answer, and so is what is no JSON. */
const isUnanswered = (err: unknown) => ![TrackerReadError, SyntaxError, TrackerAccessChangedError].some((kind) => err instanceof kind);

/** So many requests may stay without an answer in one read. Each of them costs its whole time limit. */
const MOST_UNANSWERED = 3;

function advance(cursor: string | null | undefined, seen: Set<string>) {
  if (!cursor || seen.has(cursor)) throw new TrackerReadError('Pagination did not advance', 'pagination_stalled');
  seen.add(cursor);
  return cursor;
}

const idsOf = (rows: readonly unknown[]) => rows.map((row) => rec(row).id).filter(isText);

/**
 * Remembers the items of each page. A page that repeats one already read, even under a new cursor,
 * means the tracker is not moving forward, so the read stops as unavailable instead of looping.
 */
function samePageGuard() {
  const pages = new Set<string>();
  return (ids: readonly string[]) => {
    if (!ids.length) return;
    const key = ids.join('\n');
    if (pages.has(key)) throw new TrackerReadError('Pagination repeated a page', 'pagination_repeated');
    pages.add(key);
  };
}

/** One page of a Linear connection. A page without nodes or page info is an error, never an empty list. */
export function linearPage<T>(page: Connection<T> | undefined): { nodes: T[]; next: string | null | undefined; more: boolean } {
  if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== 'boolean') {
    throw new TrackerReadError('Linear response malformed', 'linear_malformed');
  }
  return { nodes: page.nodes, more: page.pageInfo.hasNextPage, next: page.pageInfo.endCursor };
}

export interface Connection<T> { nodes: T[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } }
export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  priority?: unknown;
  priorityLabel?: unknown;
  url?: unknown;
  createdAt?: unknown;
  startedAt?: unknown;
  completedAt?: unknown;
  updatedAt?: unknown;
  dueDate?: unknown;
  parent?: unknown;
  projectMilestone?: unknown;
  state: { name: string; type: string; color?: unknown };
  assignee?: { name?: unknown } | null;
  team?: Named | null;
  project?: Named & { initiatives?: Connection<Named> } | null;
  labels?: Connection<Named>;
}

/** Whether an issue came with all that a row needs, and says where it belongs. Its project is enough for that. */
export const isLinearIssue = ({ identifier, title, state, team, project }: LinearIssue): boolean =>
  [identifier, title, state?.name, state?.type].every((value) => typeof value === 'string') &&
  (project == null ? isEntity(team) : isEntity(project));

/** Whether an error ends the whole read and not only a part of it: Linear refuses the key, or wants to be left alone, or nobody waits for it. */
const endsLinearRead = (err: unknown) => err instanceof TrackerAccessChangedError ||
  (err instanceof TrackerReadError && err.status !== undefined && err.status < 500);

/** Where an issue without a link of its own leads. */
const LINEAR_HOME = 'https://linear.app/';

/** So many issues, the newest change first, are read whatever their state. Of a longer list only the open ones are, too. */
export const LINEAR_RECENT_PAGES = 20;
/** Linear counts what a request costs, and a page of issues costs about a 1,800th of what a person may use in an hour. This is a third of it. */
const LINEAR_REQUEST_MS = 6_000;

/** What a row shows of an issue, but for where it belongs. */
export const LINEAR_FIELDS = `id identifier title priority priorityLabel url createdAt startedAt completedAt updatedAt dueDate
        state { name type color }
        assignee { name }
        parent { id }
        projectMilestone { id name }`;

const linearQuery = `
  query TrackerIssues($after: String, $filter: IssueFilter) {
    issues(first: 50, after: $after, orderBy: updatedAt, filter: $filter) {
      nodes {
        ${LINEAR_FIELDS}
        team { id key name }
        project { id name initiatives(first: 5) { nodes { id name } pageInfo { hasNextPage endCursor } } }
        labels(first: 15) { nodes { id name } pageInfo { hasNextPage endCursor } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

/** Asks Linear with a key. It stops for good once Linear has left several requests without an answer. */
export function linearAsk(key: string, request: typeof fetch) {
  let unanswered = 0;
  return async function query<T>(text: string, variables: Record<string, unknown>): Promise<T> {
    if (unanswered >= MOST_UNANSWERED) throw new TrackerReadError('Linear stopped answering', 'linear_unanswered');
    let json: { data?: T; errors?: unknown } | null;
    try {
      const response = await request('https://api.linear.app/graphql', {
        method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: text, variables }), redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
      // Linear can turn down one request too many with a 400, and only its limits say so then.
      if (!response.ok) throw new TrackerReadError('Linear unavailable', 'linear_unavailable', response.status, askedWaitMs(response.headers, Date.now()));
      json = await response.json() as typeof json;
    } catch (err) {
      if (isUnanswered(err)) unanswered++;
      throw err;
    }
    const failed = listOf(json?.errors).some((error) => !markUnsaid(json?.data, rec(error).path));
    if (failed || !json?.data) throw new TrackerReadError('Linear query failed', 'linear_query_failed');
    return json.data;
  };
}

/** The row of an issue that came with all that one needs. */
export function linearRow(issue: LinearIssue, labels: readonly string[]): TrackerIssue {
  const { state, url, priorityLabel, priority, assignee, updatedAt } = issue;
  const stateGroup = category(state.type);
  return {
    id: issue.id, issueKey: issue.identifier, title: issue.title, url: isText(url) ? url : LINEAR_HOME,
    priority: isText(priorityLabel) ? priorityLabel : ['None', 'Urgent', 'High', 'Medium', 'Low'][Number(priority)] ?? 'None',
    stateName: state.name, stateGroup, stateColor: isText(state.color) ? state.color : null,
    assigneeName: assignee ? isText(assignee.name) ? assignee.name : UNNAMED_MEMBER : null, labels: [...labels],
    updatedAt: isText(updatedAt) ? updatedAt : null, dueDate: dayOf(issue.dueDate), pullRequests: [],
    ...partsOf(stateGroup, { ...issue, parent: rec(issue.parent).id, part: issue.projectMilestone, doneAt: issue.completedAt }),
  };
}

export async function readLinear(config: TrackerConfig, key: string, request: typeof fetch): Promise<LinearRead> {
  const groups = new Groups('linear', config.workspaces);
  // Initiatives and teams decide ownership only when a workspace claims issues by them.
  const initiativesDecide = selectorsUse(config.workspaces, 'linear', 'linearInitiatives');
  const teamsDecide = selectorsUse(config.workspaces, 'linear', 'linearTeams');
  let unreadable = 0;
  const leaveOut = (issue: unknown) => { if (isOpen(rec(rec(issue).state).type)) unreadable++; };
  let sent = 0;
  const query = linearAsk(key, (...asked) => {
    sent++;
    return request(...asked);
  });

  /**
   * The labels of an issue or the initiatives of a project, and whether those are all. What Linear cannot
   * say of one costs no other its place. Only a refusal ends the read, as it is about the key or its limit.
   * `hasAsked` says that the rest of them were asked for, and `fault` why those did not come.
   */
  async function related(first: Connection<Named> | undefined, field: 'labels' | 'initiatives', id: string) {
    const named: Named[] = [];
    let whole = true;
    let hasAsked = false;
    const seen = new Set<string>();
    const repeated = samePageGuard();
    try {
      let page = linearPage(first);
      for (let pages = 1; ; pages++) {
        repeated(idsOf(page.nodes));
        named.push(...page.nodes.filter(isEntity));
        whole &&= page.nodes.every(isEntity);
        if (!page.more) return { named, whole, hasAsked };
        if (pages >= PAGE_LIMIT) throw new TrackerReadError('Linear pagination exceeded the page limit', 'linear_page_limit');
        const after = advance(page.next, seen);
        hasAsked = true;
        const next = await query<{ item?: { related?: Connection<Named> } }>(`
          query Related($id: String!, $after: String!) {
            item: ${field === 'labels' ? 'issue' : 'project'}(id: $id) {
              related: ${field}(first: 50, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } }
            }
          }`, { after, id });
        page = linearPage(next.item?.related);
      }
    } catch (err) {
      if (endsLinearRead(err)) throw err;
      return { named, whole: false, hasAsked, fault: hasAsked ? err : undefined };
    }
  }

  const issues = new Map<string, LinearIssue>();
  /** Takes in a list of issues, page by page, and says whether that was all of it. */
  async function take(mostPages: number, filter?: object): Promise<boolean> {
    const seen = new Set<string>();
    const repeated = samePageGuard();
    let after: string | null = null;
    for (let pages = 0; pages < mostPages; pages++) {
      const data: { issues?: Connection<LinearIssue> } = await query(linearQuery, { after, filter });
      const page = linearPage(data.issues);
      repeated(idsOf(page.nodes));
      for (const issue of page.nodes) {
        if (!isText(issue?.id)) leaveOut(issue);
        else if (!issues.has(issue.id)) issues.set(issue.id, issue);
      }
      if (!page.more) return true;
      after = advance(page.next, seen);
    }
    return false;
  }
  let fault: unknown;
  try {
    if (!await take(LINEAR_RECENT_PAGES) && !await take(PAGE_LIMIT, { state: { type: { nin: LINEAR_FINISHED } } })) {
      throw new TrackerReadError('Linear pagination exceeded the page limit', 'linear_page_limit');
    }
  } catch (err) {
    // The pages before one that does not come still count.
    if (!issues.size || endsLinearRead(err)) throw err;
    fault = err;
  }
  const cameAll = fault === undefined;

  const initiativeCache = new Map<string, Awaited<ReturnType<typeof related>>>();
  for (const issue of issues.values()) {
    if (!isLinearIssue(issue)) {
      leaveOut(issue);
      continue;
    }
    const { project } = issue;
    const team = isEntity(issue.team) ? issue.team : null;
    const scopes: TrackerGroup[] = team ? [{ scope: 'linearTeams', entity: team }] : [];
    /** Whether all came that a workspace may claim it by. */
    let isPlaced = Boolean(team) || !teamsDecide;
    if (project) {
      const initiatives = initiativeCache.get(project.id) ?? await related(project.initiatives, 'initiatives', project.id);
      // An odd copy at one issue says nothing of the copy at the next, and nothing is asked for twice.
      if (initiatives.whole || initiatives.hasAsked) initiativeCache.set(project.id, initiatives);
      scopes.push({ scope: 'linearProjects', entity: project, parent: initiatives.named.map(i => i.name).join(', ') || team?.name });
      for (const entity of initiatives.named) scopes.push({ scope: 'linearInitiatives', entity });
      if (initiativesDecide && !initiatives.whole) {
        isPlaced = false;
        fault ??= initiatives.fault;
      }
    }
    // It is missing where a workspace claims it by what did not come. It goes to no other one, unless that claims it by the rest.
    if (!isPlaced) {
      leaveOut(issue);
      if (!resolveTrackerOwners(config.workspaces, 'linear', scopes).explicit) continue;
    }
    const labels = await related(issue.labels, 'labels', issue.id);
    groups.add(linearRow(issue, labels.named.map(l => l.name)), scopes, project ? 'linearProjects' : 'linearTeams');
  }
  const open = cameAll ? new Set([...issues.values()].filter(({ state }) => isOpen(rec(state).type)).map(({ id }) => id)) : undefined;
  return { rows: groups.list(), unreadable, partial: fault !== undefined, fault, restMs: sent * LINEAR_REQUEST_MS, open };
}

/** The row of an issue that was read with a browser sign-in. */
export function signedInRow(tracker: Tracker, issue: SignedInIssue): TrackerIssue {
  const { id, key, title, url, stateName, stateType, stateColor, priority, labels, updatedAt, parent, milestone, createdAt, startedAt, doneAt } = issue;
  return {
    id, title, stateName, stateColor, labels, updatedAt, issueKey: key, pullRequests: [], parent, milestone, createdAt, startedAt, doneAt,
    // It may be known only from the person's own list that it is theirs.
    assigneeName: issue.assigneeName ?? (issue.mine ? 'You' : null),
    // Plane's links are always there. An issue whose link is not Linear's own leads to Linear itself.
    url: url ?? LINEAR_HOME,
    priority: tracker === 'linear' ? priority[0].toUpperCase() + priority.slice(1) : priority,
    stateGroup: category(stateType), dueDate: issue.due,
  };
}

/**
 * The issues of a browser sign-in, sorted as those read with a key. They come from the read that the
 * Inbox uses too, so a board and the Inbox never ask twice.
 */
export async function readSignedIn(config: TrackerConfig, tracker: Tracker, signedIn: SignedInTracker): Promise<TrackerRead> {
  if (unsortable(config, tracker)) throw new TrackerReadError('This sign-in cannot sort the issues', 'sign_in_cannot_sort');
  const groups = new Groups(tracker, config.workspaces);
  try {
    const { issues, missing, cutShort } = await signedIn.issues();
    for (const issue of issues) {
      const scope = tracker === 'plane' ? 'planeProjects' : issue.project ? 'linearProjects' : 'linearTeams';
      groups.add({ ...signedInRow(tracker, issue), milestone: issue.milestone ?? null }, issueGroups(tracker, issue), scope);
    }
    return { rows: groups.list(), unreadable: missing, partial: cutShort };
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error;
    throw new TrackerReadError('The signed-in tracker could not be read', error.problem, undefined, error.retryAfterMs);
  }
}

/** `is_member` is missing on older servers. */
interface PlaneProject extends Named { identifier: string; is_member?: unknown; archive_in?: unknown }
interface PlaneState extends Named { group: string; color?: string }
interface PlaneMember { id: string; display_name?: string; first_name?: string; last_name?: string }
interface PlaneIssue extends Named {
  sequence_id: number | string;
  state?: string | PlaneState | null;
  priority?: unknown;
  updated_at?: unknown;
  target_date?: unknown;
  created_at?: unknown;
  completed_at?: unknown;
  parent?: unknown;
  assignees?: (string | PlaneMember | null)[] | null;
  labels?: unknown;
  modules?: (string | Named)[] | null;
  module_ids?: string[] | null;
  module?: string | Named | (string | Named)[] | null;
}
interface PlanePage<T> extends PlanePageInfo { results?: T[]; total_count?: unknown; total_results?: unknown }
/** A module as Plane lists it, with the count of its work items when Plane sends one. */
type PlaneModule = Named & { total_issues?: unknown };

/** A task of Plane with the modules that it is in. */
export interface PlaneTask { issue: TrackerIssue; modules: readonly TrackerEntity[] }
/** The tasks of a project, for whoever counts them. */
export interface PlaneProjectTasks {
  /** Those that are not archived. Null when one came without something a count needs. */
  live: readonly PlaneTask[] | null;
  /** The IDs of its modules, as far as the read had to know them. */
  modules: ReadonlySet<string>;
  /** Asks Plane for the archived ones. Null as with the others. */
  archived: () => Promise<readonly PlaneTask[] | null>;
}
/** `projects` has those whose list came whole, by their ID. */
export interface PlaneRead extends TrackerRead { projects: ReadonlyMap<string, PlaneProjectTasks> }

/** A work item whose state is gone or never sent still shows, as open work. */
const UNKNOWN_STATE: Pick<PlaneState, 'name' | 'group' | 'color'> = { name: 'Open', group: 'started', color: undefined };

/** Whether a work item came with all that a row needs. What is only shown beside that may be missing. */
const isPlaneIssue = ({ name, sequence_id: number, state, assignees }: PlaneIssue): boolean =>
  typeof name === 'string' && (typeof number === 'number' || isText(number)) &&
  (state == null || typeof state === 'string' || typeof state === 'object') && (assignees == null || Array.isArray(assignees));

/** Whether a work item says which module it is in, by its ID or whole. */
const isModuleRef = (ref: unknown): ref is string | Named => isText(ref) || isEntity(ref);

/** Whether an error ends the whole read and not only a part of it: the key is refused, or Plane wants to be left alone, or nobody waits for it. */
const endsPlaneRead = (err: unknown) => err instanceof TrackerAccessChangedError ||
  (err instanceof TrackerReadError && (err.status === 401 || err.status === 429 || err.code === 'plane_aborted'));

const planeMalformed = () => new TrackerReadError('Plane response malformed', 'plane_malformed');

class PlaneNotFound extends TrackerReadError {
  constructor() {
    super('Plane route missing', 'plane_route_missing', 404);
    this.name = 'PlaneNotFound';
  }
}

/** The last request in a line, whichever read it is of. The next one leaves after it. */
export interface PlaneLine { last: Promise<unknown> | null }

/** How Plane reads are paced and retried. Tests pass a `sleep` that returns at once. */
export interface PlaneReadOptions {
  sleep?: (ms: number) => Promise<void>;
  /** The clock a `Retry-After` date is read against. */
  now?: () => number;
  /** The pause between two Plane requests, so one read never uses up the key's rate limit. */
  paceMs?: number;
  /** Shared by the reads that go on beside each other with one key, so that they keep to its limit together. */
  line?: PlaneLine;
  /** Where a rate limit or a failed read is reported. Nothing secret is passed to it. */
  warn?: (message: string, details: Record<string, unknown>) => void;
  /** Stops the read: once it fires, no wait goes on and no request leaves. */
  signal?: AbortSignal;
}

/** Plane allows a key about 60 requests a minute, and the Inbox reads with the same key. */
export const PLANE_PACE_MS = 1_100;
/** A rate-limited request is tried again at most this often, each time after Plane's own wait. */
export const PLANE_RATE_RETRIES = 4;
/** The longest wait honoured, enough for Plane's minute to pass. A longer `Retry-After` makes the read unavailable at once. */
export const PLANE_MAX_WAIT_MS = 65_000;
/** The most one read waits out rate limits in all, so it never hangs on them. */
export const PLANE_WAIT_BUDGET_MS = 180_000;

/** Waits `ms`, or less when the signal fires first. */
export const wait = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, signal?.aborted ? 0 : ms);
  timer.unref?.();
  signal?.addEventListener('abort', done, { once: true });
});

interface PlaneListOptions<T> {
  expand?: string;
  search?: Record<string, string>;
  key?: (row: T) => string | null | undefined;
  /** Gets each row that does not say which one it is. */
  nameless?: (row: unknown) => void;
  /** Hears why the list, or the rest of it, did not come, and how much did. That counts then, unless this throws. */
  short?: (err: unknown, came: number) => void;
  /** Hears that the list changed between two of its pages. They are cut by position, so one of it may be missing. */
  moved?: () => void;
}

/** The lists a Plane read asks for. A log line names only one of these, never a path with an ID in it. */
const PLANE_LISTS = new Set(['projects', 'members', 'work-items', 'archived-work-items', 'issues', 'states', 'labels', 'modules', 'module-issues']);
const planeList = (route: string) => {
  const name = route.slice(route.lastIndexOf('/') + 1);
  return PLANE_LISTS.has(name) ? name : 'other';
};

/** Plane's `Retry-After`, in seconds or as a date, as a wait in milliseconds, or null when absent or bad. */
export function retryAfterMs(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** `key` is a Plane API key, or the headers a linked account sends, such as an OAuth bearer token. */
export async function readPlane(
  config: TrackerConfig, key: string | Record<string, string>, request: typeof fetch, options: PlaneReadOptions = {},
): Promise<PlaneRead> {
  const auth: Record<string, string> = typeof key === 'string' ? { 'X-API-Key': key } : key;
  const { signal, sleep = (ms: number) => wait(ms, signal), paceMs = PLANE_PACE_MS, now = Date.now, line = { last: null } } = options;
  const stopped = () => { if (signal?.aborted) throw new TrackerReadError('Plane read stopped', 'plane_aborted'); };
  const warn = options.warn ?? ((message, details) => console.warn('[workstreams] ' + message, details));
  const groups = new Groups('plane', config.workspaces);
  const root = config.planeBaseUrl.replace(/\/+$/, '');
  // Plane's cloud shows its pages at another address than the one a key is sent to.
  const shownAt = root.replace('//api.plane.so', '//app.plane.so');
  const slug = encodeURIComponent(config.planeWorkspaceSlug);
  const base = root + '/api/v1/workspaces/' + slug + '/';
  const byId = (row: { id?: unknown }) => (typeof row.id === 'string' ? row.id : null);
  // Module membership decides ownership only when a workspace claims work items by module.
  const modulesDecide = selectorsUse(config.workspaces, 'plane', 'planeModules');

  // Requests leave one at a time with a gap, and a rate limit is waited out as Plane asks, within the
  // read's budget for such waits.
  let sent = 0;
  let waited = 0;
  let unanswered = 0;
  /** Set when the account changed under the read, or Plane stopped answering: every request still to come stops at once. */
  let halted: unknown = null;
  function paced(url: string, route: string): Promise<{ res: Response; body: unknown }> {
    const before = line.last;
    const run = Promise.resolve(before).then(async () => {
      for (let attempt = 0; ; attempt++) {
        if (halted) throw halted;
        if ((before || attempt) && paceMs > 0) await sleep(paceMs);
        sent++;
        stopped();
        const timeout = AbortSignal.timeout(15_000);
        let res: Response;
        let body: unknown;
        try {
          res = await request(url, {
            headers: { ...auth, Accept: 'application/json' },
            redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          });
          if (res.ok) body = await res.json();
        } catch (err) {
          if (err instanceof TrackerAccessChangedError || (isUnanswered(err) && ++unanswered >= MOST_UNANSWERED)) halted = err;
          throw err;
        }
        if (res.status !== 429) return { res, body };
        await res.body?.cancel().catch(() => undefined);
        const after = retryAfterMs(res.headers.get('retry-after'), now());
        const waitMs = after ?? 1000 * 2 ** attempt;
        if (attempt >= PLANE_RATE_RETRIES || waitMs > PLANE_MAX_WAIT_MS || waited + waitMs > PLANE_WAIT_BUDGET_MS) {
          warn('Plane rate limit: source unavailable for now', {
            status: 429, route: planeList(route), attempts: attempt + 1, retryAfterMs: after,
          });
          throw new TrackerReadError('Plane rate limited', 'plane_rate_limited', 429, after);
        }
        warn('Plane rate limit: waiting before retrying', { status: 429, route: planeList(route), attempt: attempt + 1, waitMs });
        waited += waitMs;
        await sleep(waitMs);
        stopped();
      }
    });
    line.last = run.catch(() => undefined);
    return run;
  }
  async function list<T>(route: string, options: PlaneListOptions<T> = {}): Promise<Map<string, T>> {
    const keyOf = options.key ?? (byId as (row: T) => string | null);
    const items = new Map<string, T>();
    const seen = new Set<string>();
    let next: PlaneNextPage | null = null;
    let pages = 0;
    let nameless = 0;
    const totals = new Set<unknown>();
    try {
      do {
        if (++pages > PAGE_LIMIT) throw new TrackerReadError('Plane pagination exceeded the page limit', 'plane_page_limit');
        const url = new URL(base + route + '/');
        url.searchParams.set('per_page', '100');
        for (const [name, value] of Object.entries(options.search ?? {})) url.searchParams.set(name, value);
        if (next) url.searchParams.set(next[0], next[1]);
        if (options.expand) url.searchParams.set('expand', options.expand);
        const { res, body } = await paced(url.href, route);
        if (!res.ok) {
          if (res.status === 400 && options.expand && pages === 1) return list<T>(route, { ...options, expand: undefined });
          // Without modules no workspace can claim a work item by module, so none is lost. When one
          // does, an unreadable module list would hand that module's items to another workspace.
          if ([403, 404].includes(res.status) && pages === 1 && route.endsWith('/modules') && !modulesDecide) return items;
          // Older self-hosted instances expose issues instead of work-items.
          if (res.status === 404 && pages === 1 && route.endsWith('/work-items')) {
            return list<T>(route.replace(/work-items$/, 'issues'), options);
          }
          if (res.status === 404) throw new PlaneNotFound();
          throw new TrackerReadError('Plane unavailable', 'plane_unavailable', res.status);
        }
        const page = body as T[] | PlanePage<T>;
        const rows = Array.isArray(page) ? page : page?.results;
        // A page without rows is an error, so a bad reply never replaces the last good read with nothing.
        if (!Array.isArray(rows)) throw planeMalformed();
        for (const item of rows) {
          const id = item && typeof item === 'object' ? keyOf(item) : null;
          if (!id) {
            nameless++;
            options.nameless?.(item);
          } else if (!items.has(id)) items.set(id, item);
        }
        if (!Array.isArray(page)) totals.add(page.total_count ?? page.total_results);
        next = Array.isArray(page) ? null : nextPlanePage(page, url, seen);
      } while (next);
      if (totals.size > 1 || [...totals].some((total) => typeof total === 'number' && items.size + nameless < total)) options.moved?.();
    } catch (err) {
      if (!options.short || endsPlaneRead(err)) throw err;
      options.short(err, items.size);
    }
    return items;
  }

  let unreadable = 0;
  /** Why a part of what the person has did not come. */
  let fault: unknown;
  const lose = (err: unknown) => { fault ??= err; };
  /** For a list whose first pages count when a later one does not come. */
  const loseRest = (err: unknown, came: number) => {
    if (!came) throw err;
    lose(err);
  };
  /** For a list that only gives names to what is shown. Nothing is left out for want of it. */
  const goOn = () => undefined;
  let members: Promise<Map<string, PlaneMember>> | undefined;
  async function loadMembers() {
    // Membership rows nest the person, and several rows can share an id of their own.
    const rows = await list<PlaneMember & { member?: PlaneMember }>('members', {
      key: row => byId(row.member ?? row), short: goOn,
    });
    return new Map([...rows.entries()].map(([id, row]) => [id, row.member ?? row]));
  }
  const wholeProjects = new Map<string, PlaneProjectTasks>();
  /** Reads one project. It shows only once all came that says which of its items are open and where they belong. */
  async function readProject(project: PlaneProject) {
    const prefix = 'projects/' + encodeURIComponent(project.id);
    const odd: unknown[] = [];
    /** Whether every item came, and all that says which module it is in. */
    let isWhole = true;
    const lack = () => { isWhole = false; };
    const issues = await list<PlaneIssue>(prefix + '/work-items', {
      expand: 'state,assignees,labels,module', nameless: row => odd.push(row), moved: lack,
      short: (err, came) => {
        lack();
        loseRest(err, came);
      },
    });
    // Plane shows them to the members only.
    project.is_member = true;
    for (const [id, row] of issues) {
      if (isPlaneIssue(row)) continue;
      odd.push(row);
      issues.delete(id);
    }
    const rows = [...issues.values()];
    // A state that came whole but for its colour says enough. One that is only counted can do without.
    const lacksGroup = (row: unknown) => {
      const { state } = rec(row);
      return typeof state === 'string' || (isText(rec(state).id) && !isText(rec(state).group));
    };
    let states = new Map<string, PlaneState>();
    let labels = new Map<string, Named>();
    let assignees = new Map<string, PlaneMember>();
    /** Asks for what these items name only by its ID. */
    async function learnNames(items: readonly PlaneIssue[], counted: readonly unknown[] = []) {
      const needsStates = items.some(lacksGroup);
      if (!states.size && (needsStates || counted.some(lacksGroup) || items.some(row => !rec(row.state).color))) {
        states = await list<PlaneState>(prefix + '/states', needsStates ? {} : { short: goOn });
      }
      if (!labels.size && items.some(row => listOf(row.labels).some(l => typeof l === 'string'))) {
        labels = await list<Named>(prefix + '/labels', { short: goOn });
      }
      // Plane does not show the members to a guest.
      if (!assignees.size && items.some(row => row.assignees?.some(m => typeof m === 'string'))) assignees = await (members ??= loadMembers());
    }
    await learnNames(rows, odd);
    /** Its group says whether an item is still open, so a state without a name goes by that. */
    const stateOf = (row: unknown): typeof UNKNOWN_STATE => {
      const { state } = rec(row);
      const listed = states.get(typeof state === 'string' ? state : String(rec(state).id));
      const { name, group, color } = [listed, state].map(rec).find((one) => isText(one.group)) ?? {};
      return isText(group) ? { name: isText(name) ? name : group, group, color: isText(color) ? color : undefined } : UNKNOWN_STATE;
    };
    const modulesOf = (row: PlaneIssue) => (planeModuleRefs(row) ?? []).filter(isModuleRef);
    // Some v1 servers expose membership only through the per-module collection.
    const separateMembership = rows.length > 0 && rows.every(row => planeModuleRefs(row) === undefined);
    // An item of a module that did not come whole could go to another workspace than the one that claims it.
    const oddModule = () => {
      if (modulesDecide) throw planeMalformed();
      lack();
    };
    /** What does not come of the modules costs no item where no workspace claims any by module. It shows under its project then. */
    const loseModules = (err: unknown) => {
      if (modulesDecide) throw err;
      lack();
      lose(err);
    };
    const namesModules = (items: readonly PlaneIssue[]) => items.some(row => modulesOf(row).some(m => typeof m === 'string'));
    let modules = new Map<string, PlaneModule>();
    const hasModules = separateMembership || namesModules(rows);
    if (hasModules) modules = await list<PlaneModule>(prefix + '/modules', { nameless: oddModule, short: loseModules, moved: lack });
    for (const [id, mod] of modules) {
      if (isEntity(mod)) continue;
      oddModule();
      modules.delete(id);
    }
    if (separateMembership) {
      let attempted = 0;
      let missing = 0;
      for (const mod of modules.values()) {
        // A module that says it holds no work items has no membership to read.
        if (mod.total_issues === 0) continue;
        attempted++;
        const isClaimed = planeModuleClaimed(config.workspaces, mod);
        const linked = await list<{ id?: unknown; issue?: unknown; issue_id?: unknown }>(
          prefix + '/modules/' + encodeURIComponent(mod.id) + '/module-issues', {
            key: planeModuleIssueId, moved: lack,
            nameless: () => {
              if (isClaimed) throw planeMalformed();
              lack();
            },
            short: (err) => {
              // The items of a module that a workspace claims must not fall to another one, so the project fails
              // instead. Any other module costs no item its place, and one removed since the list was read is skipped.
              if (isClaimed) throw err;
              if (err instanceof PlaneNotFound) missing++;
              else {
                lack();
                lose(err);
              }
            },
          });
        for (const id of linked.keys()) {
          const row = issues.get(id);
          if (row) ((row.modules ??= []) as (string | Named)[]).push(mod);
        }
      }
      // When every module asked for its members is gone, membership is unknown. A module that holds no
      // work items is never asked, so it shows nothing.
      if (attempted > 0 && missing === attempted) {
        lack();
        lose(new TrackerReadError('Plane module membership unavailable', 'plane_modules_unavailable'));
      }
    }
    // Plane lists no archived module. What is in one goes by its project, as in the Inbox.
    const entitiesOf = (row: PlaneIssue) => modulesOf(row).flatMap(ref => (typeof ref === 'string' ? modules.get(ref) : ref) ?? []);
    const taskOf = (row: PlaneIssue, inModules: readonly TrackerEntity[]): PlaneTask => {
      const state = stateOf(row);
      const stateGroup = category(state.group);
      const people = row.assignees?.map(ref => {
        const m = rec(typeof ref === 'string' ? assignees.get(ref) : ref);
        return isText(m.display_name) ? m.display_name : [m.first_name, m.last_name].filter(isText).join(' ') || UNNAMED_MEMBER;
      });
      return {
        modules: inModules,
        issue: {
          id: row.id, issueKey: project.identifier + '-' + row.sequence_id, title: row.name,
          url: shownAt + '/' + slug + '/' + prefix + '/issues/' + encodeURIComponent(row.id),
          stateName: state.name, stateGroup, stateColor: state.color ?? null,
          priority: isText(row.priority) ? row.priority : 'none', assigneeName: people?.join(', ') || null,
          labels: listOf(row.labels).map(l => (typeof l === 'string' ? labels.get(l)?.name : rec(l).name)).filter(isText),
          updatedAt: isText(row.updated_at) ? row.updated_at : null, dueDate: dayOf(row.target_date), pullRequests: [],
          // Plane does not say when work began, only when somebody planned to begin.
          ...partsOf(stateGroup, { parent: rec(row.parent).id ?? row.parent, part: inModules[0], createdAt: row.created_at, doneAt: row.completed_at }),
        },
      };
    };

    for (const row of odd) if (isOpen(stateOf(row).group)) unreadable++;
    const live: PlaneTask[] = [];
    for (const row of rows) {
      const task = taskOf(row, entitiesOf(row));
      live.push(task);
      const scopes: TrackerGroup[] = [
        { scope: 'planeProjects', entity: project }, ...task.modules.map((entity) => ({ scope: 'planeModules' as const, entity, parent: project.name })),
      ];
      // One that does not say all its modules, where the others do, may be missing where a workspace claims it by one.
      if (!separateMembership && !planeModuleRefs(row)?.every(isModuleRef)) {
        lack();
        if (modulesDecide) {
          if (isOpen(task.issue.stateGroup)) unreadable++;
          if (!resolveTrackerOwners(config.workspaces, 'plane', scopes).explicit) continue;
        }
      }
      groups.add(task.issue, scopes, scopes.length > 1 ? 'planeModules' : 'planeProjects');
    }
    if (!isWhole) return;

    /** Plane says so when an item has no state any more. One whose state came odd may be done. */
    const lacksState = (row: PlaneIssue) => row.state !== null && stateOf(row) === UNKNOWN_STATE;
    const strict = { moved: () => { throw new TrackerReadError('The list changed while it was read', 'plane_list_moved'); } };
    /** Reads the archived items, which Plane keeps apart. */
    async function archived(): Promise<PlaneTask[] | null> {
      const route = prefix + '/archived-work-items';
      let isOdd = false;
      const found = await list<PlaneIssue>(route, { ...strict, expand: 'state,assignees,labels,module', nameless: () => { isOdd = true; } })
        .catch((err: unknown) => {
          // An older server does not have this list. Then nobody can tell, unless the project archives nothing by itself.
          if (err instanceof PlaneNotFound && project.archive_in === 0) return new Map<string, PlaneIssue>();
          throw err;
        });
      const old = [...found.values()];
      if (isOdd || !old.every(isPlaneIssue)) return null;
      await learnNames(old);
      if (old.some(lacksState)) return null;
      const saysModules = old.every((row) => planeModuleRefs(row)?.every(isModuleRef));
      if (!hasModules && (!saysModules || namesModules(old))) modules = await list<PlaneModule>(prefix + '/modules', strict);
      const inModules = saysModules ? null : await findModules(route, old.length);
      return old.map((row) => taskOf(row, inModules ? inModules.get(row.id) ?? [] : entitiesOf(row)));
    }
    /** The modules of the archived items, where an item does not say them. No module names those either, but Plane can look for them. */
    async function findModules(route: string, all: number): Promise<Map<string, TrackerEntity[]>> {
      const inModules = new Map<string, TrackerEntity[]>();
      if (!modules.size) return inModules;
      const search = (pql: string) => list<Named>(route, { ...strict, search: { pql, fields: 'id' } });
      const some = await search('module IS NOT NULL');
      // A server that does not understand the question sends all of them each time.
      if (some.size === all && (await search('module IS NULL')).size) {
        throw new TrackerReadError('Plane does not say the modules of archived items', 'plane_modules_unavailable');
      }
      for (const mod of some.size ? modules.values() : []) {
        if (!isEntity(mod) || !cleanId(mod.id)) throw planeMalformed();
        for (const id of (await search(`module = "${mod.id}"`)).keys()) inModules.set(id, [...inModules.get(id) ?? [], mod]);
      }
      return inModules;
    }
    wholeProjects.set(project.id, {
      live: odd.length || rows.some(lacksState) ? null : live, archived,
      modules: new Set([...modules.keys(), ...live.flatMap((task) => task.modules.map(({ id }) => id))]),
    });
  }

  let hasRead = false;
  /** Why the projects that seem to be of others were not read. */
  let refused: unknown;
  const projects = await list<PlaneProject>('projects', { nameless: () => lose(planeMalformed()), short: loseRest });
  for (const project of projects.values()) {
    // Plane lists the public projects of others to everybody, and what is in them to their members only.
    if (project.is_member === false) continue;
    if (!isEntity(project) || typeof (project as PlaneProject).identifier !== 'string') {
      lose(planeMalformed());
      continue;
    }
    // Only projects a workspace could claim are read, one at a time.
    if (!planeProjectWanted(config.workspaces, project)) continue;
    try {
      await readProject(project);
      hasRead = true;
    } catch (err) {
      if (endsPlaneRead(err)) throw err;
      // An older server does not say that the person is not in a project. It only refuses.
      if (err instanceof TrackerReadError && err.status === 403 && project.is_member !== true) refused ??= err;
      else lose(err);
    }
  }
  // When no project can be read, it is not one of them that is at fault.
  if (!hasRead && (fault ?? refused)) throw fault ?? refused;
  // A server can refuse a key that no longer works in the same way. Then it does not give the list again either.
  if (refused) await list('projects', { short: () => lose(refused) });
  return { rows: groups.list(), unreadable, partial: fault !== undefined, fault, restMs: sent * PLANE_REQUEST_MS, projects: wholeProjects };
}
