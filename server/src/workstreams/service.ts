import { createHash } from 'node:crypto';
import { readEnvValue, readTrackerFileKey, trackerAccessGuard } from '../collectors/tracker-credentials.js';
import type { SignedInTracker } from '../collectors/signed-in-trackers.js';
import type { LinkedTrackerAccess } from '../collectors/trackers.js';
import { ServiceError } from '../connectors/sign-in/index.js';
import type { LinkedGitHub } from '../linked-accounts/types.js';
import type { Tracker, TrackerSnapshot, WorkstreamSource } from '../types.js';
import { attachReviews, readGitHub, readWaiting, repoKey, type Gh, type GitHubPr, type OpenPulls } from './github.js';
import {
  linearAsk, readLinear, readPlane, readSignedIn, TrackerReadError,
  type PlaneLine, type PlaneReadOptions, type SourceIssue, type SourceWorkstream, type TrackerConfig, type TrackerRead,
} from './sources.js';
import { linearTasks, planeTasks, signedInTasks } from './task-readers.js';
import { createWholeTasks, type TaskReader } from './whole.js';

export interface TrackerDependencies {
  config: TrackerConfig;
  request?: typeof fetch;
  runGh?: Gh;
  /** The workspace whose patterns name a repository, or nothing when none does. */
  workspaceForRepo?: (repository: string) => string | null | undefined;
  readKey?: typeof readEnvValue;
  /** The accounts linked in Connectors. For Linear and Plane, a key in a settings file wins over them. */
  linkedAccess?: () => { linear: LinkedTrackerAccess | null; plane: LinkedTrackerAccess | null; github?: LinkedGitHub | null } | null;
  /** The workspace a repository goes to under the choice made for the GitHub account, as its cards do. */
  workspaceForAccount?: (repository: string, route: LinkedGitHub['route']) => string;
  now?: () => number;
  /** How Plane reads are paced and how long a rate limit is waited out. */
  plane?: PlaneReadOptions;
  /** Reports a source that could not be read. Nothing secret is passed to it. */
  warn?: (message: string, details: Record<string, unknown>) => void;
  /** Called when a source failed with nothing cached, with the time until it should be read again. */
  retrySoon?: (delayMs: number) => void;
  /** Called after each read of the trackers, also one that gave up, and when more is known of the tasks of a project. */
  onRead?: () => void;
  /** Whether a page is open. The tasks of whole projects are read only then. */
  isWatched?: () => boolean;
  /** Called after each read with the open pull requests that it brought, one list for each way to GitHub that answered. */
  onPulls?: (open: OpenPulls[]) => void;
}

export const CACHE_MS = 120_000;
/**
 * A source that fails before it has ever been read is asked again this soon. Caching that failure for
 * the whole CACHE_MS would leave its rows off the board for two minutes after every start.
 */
export const COLD_RETRY_MS = 15_000;
/** How long the last whole list of a tracker stands in for one that was cut short, as in Needs You. */
export const WHOLE_LIST_MS = 15 * 60_000;
/** The longest a tracker's own `Retry-After` holds back that early read. */
export const MAX_COLD_RETRY_MS = 60_000;
/** How many times one request reads again when the accounts change under it. */
const MAX_READS_PER_GET = 3;

const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * What a log line may say about a failure: the error's kind, and the HTTP status or fixed code the
 * reader gave it. Never the message, which can quote a tracker's reply, as a `JSON.parse` error does.
 */
function reasonOf(err: unknown): { error: string; status?: number; code?: string } {
  if (!(err instanceof Error)) return { error: 'unknown' };
  const reason: { error: string; status?: number; code?: string } = { error: SAFE_CODE.test(err.name) ? err.name : 'Error' };
  const { status, code, cause } = err as { status?: unknown; code?: unknown; cause?: { code?: unknown } };
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) reason.status = status;
  const safeCode = [code, cause?.code].find((c): c is string => typeof c === 'string' && SAFE_CODE.test(c));
  if (safeCode) reason.code = safeCode;
  return reason;
}

/** How long a tracker asked to be left alone, from a rate-limited read, or 0. */
function retryAfterOf(err: unknown): number {
  const ms = err instanceof TrackerReadError ? err.retryAfterMs : null;
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export type SourceSnapshot = Omit<TrackerSnapshot, 'workstreams'> & { workstreams: SourceWorkstream[] };

/**
 * One source's answer: rows of its own from a tracker, or pull requests still to be placed from GitHub. `tasks` reads
 * the tasks of whole projects with the same account.
 */
interface SourceRead extends Partial<Omit<TrackerRead, 'rows'>> { rows: SourceWorkstream[]; prs?: GitHubPr[]; open?: OpenPulls; tasks?: TaskReader }

/**
 * The account that each source of the last read was asked with, by a name that holds no secret, and whether that read has
 * an answer of it, if an old one. A part of a list is none for a while, as something else may know the whole one from
 * before the start. GitHub is there without an account too, for its CLI.
 */
export type AskedSources = ReadonlyMap<WorkstreamSource, { account: string; hasAnswered: boolean }>;

export function createTrackerWorkstreamsService(deps: TrackerDependencies) {
  const { config, request = fetch, readKey = readEnvValue, now = Date.now } = deps;
  const warn = deps.warn ?? ((message, details) => console.warn('[workstreams] ' + message, details));
  let snapshot: SourceSnapshot | undefined;
  let expiresAt = 0;
  /** Until when a source that failed with nothing cached is left alone, as its tracker asked. */
  let coolUntil = 0;
  let pending: Promise<SourceSnapshot> | undefined;
  /** The last good read of each source, and the account it was read with. Before `partUntil` it is a part, and there was no whole list before it. */
  const previous = new Map<WorkstreamSource, SourceRead & { at: number; account: string; partUntil: number }>();
  let previousPrs: GitHubPr[] = [];
  /** The board and the whole projects ask Plane in one line. Another account gets its own, and waits for nothing of the one before. */
  let planeLine: PlaneLine & { account?: string } = { last: null };
  const wholeTasks = createWholeTasks({
    now, isWatched: deps.isWatched ?? (() => true), changed: () => deps.onRead?.(), restFor: retryAfterOf,
    failed: (tracker, err) => warn('The tasks of whole projects could not be read', { tracker, reason: reasonOf(err) }),
  });

  /**
   * Which key each source reads with now, and a name for that account that holds no secret: the
   * linked account's generation, which every connect and Disconnect moves on, and a hash of the key.
   */
  function chooseKeys() {
    const enabled = (tracker: Tracker) => config.workspaces.some(ws => ws.trackerSources?.includes(tracker));
    let linked: ReturnType<NonNullable<TrackerDependencies['linkedAccess']>> = null;
    try {
      linked = deps.linkedAccess?.() ?? null;
    } catch {
      // A token store that cannot be read leaves the settings files only.
    }
    // A tracker the person disconnected in Connectors has its settings-file key ignored.
    const planeFileKey = readTrackerFileKey(config, 'plane', readKey);
    // A linked key goes as its own headers: an API key or an OAuth bearer token.
    const linkedPlaneHeaders = linked?.plane?.headers && Object.keys(linked.plane.headers).length ? linked.plane.headers : null;
    let plane: { key: string | Record<string, string>; config: TrackerConfig } | null = null;
    if (enabled('plane') && planeFileKey && config.planeBaseUrl && config.planeWorkspaceSlug) {
      plane = { key: planeFileKey, config };
    } else if (enabled('plane') && !planeFileKey && linkedPlaneHeaders) {
      // A linked key carries its own workspace and address; the config's fill in what it leaves out.
      const planeConfig = {
        ...config,
        planeBaseUrl: linked?.plane?.baseUrl || config.planeBaseUrl || 'https://api.plane.so',
        planeWorkspaceSlug: linked?.plane?.workspace || config.planeWorkspaceSlug,
      };
      if (planeConfig.planeWorkspaceSlug) plane = { key: { ...linkedPlaneHeaders }, config: planeConfig };
    }
    const linearFileKey = enabled('linear') ? readTrackerFileKey(config, 'linear', readKey) : null;
    const linear = enabled('linear') && (linearFileKey || linked?.linear?.authorization || null);
    const github = linked?.github ?? null;
    const accounts = new Map<WorkstreamSource, string>();
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
    // A linked account is its generation, so a refreshed sign-in token is still the same account.
    const linkedId = (generation: number | undefined, key: unknown) =>
      generation === undefined ? 'linked:' + hash(key) : `linked:${generation}`;
    if (plane) {
      const where = [plane.config.planeBaseUrl, plane.config.planeWorkspaceSlug];
      accounts.set('plane', planeFileKey
        ? 'file:' + hash([plane.key, ...where])
        : linkedId(linked?.plane?.generation, plane.key) + ':' + hash(where));
    }
    if (linear) {
      accounts.set('linear', linearFileKey ? 'file:' + hash(linear) : linkedId(linked?.linear?.generation, linear));
    }
    // Its rows go where the person sends the account's items, so another choice there reads as another account.
    if (github) accounts.set('github', linkedId(github.generation, null) + ':' + hash(github.route));
    // What each read pins its requests to: the file's key, or the linked key's generation.
    const pins = new Map<Tracker, { fromFile: boolean; key: string | null; generation?: number }>();
    if (plane) pins.set('plane', planeFileKey ? { fromFile: true, key: planeFileKey } : { fromFile: false, key: null, generation: linked?.plane?.generation });
    if (linear) pins.set('linear', linearFileKey ? { fromFile: true, key: linearFileKey } : { fromFile: false, key: null, generation: linked?.linear?.generation });
    // A browser sign-in has no key to choose. It reads by itself, and only for its own account.
    const signedIn = new Map<Tracker, SignedInTracker>();
    // An account that waits for a new sign-in or key keeps the rows read with it, as in Needs You.
    const signedOut = new Set<WorkstreamSource>();
    if (github && !github.ask) signedOut.add('github');
    for (const tracker of ['plane', 'linear'] as const) {
      const access = linked?.[tracker];
      if (!access || !enabled(tracker) || (tracker === 'plane' ? planeFileKey : linearFileKey)) continue;
      const account = linkedId(access.generation, null);
      const readWith = previous.get(tracker)?.account;
      if (access.signedIn) {
        signedIn.set(tracker, access.signedIn);
        accounts.set(tracker, account);
      } else if (access.waiting) {
        signedOut.add(tracker);
        accounts.set(tracker, readWith?.startsWith(account + ':') ? readWith : account);
      }
    }
    return { plane, linear, github, accounts, pins, signedIn, signedOut };
  }

  async function refresh(): Promise<{ result: SourceSnapshot; asked?: AskedSources; cold: boolean; retryMs: number; stale: boolean }> {
    const sources = new Map<WorkstreamSource, () => Promise<SourceRead>>();
    const { plane, linear, github: account, accounts, pins, signedIn, signedOut } = chooseKeys();
    wholeTasks.keep(accounts);
    // Every request of a read, retries included, goes out only while the account it started with is
    // still the one connected; a Disconnect or a new account stops the read at its next request.
    const pinned = (tracker: Tracker) => trackerAccessGuard(config, tracker as 'linear' | 'plane', pins.get(tracker)!, readKey, request).fetch;
    if (plane) {
      const read = plane;
      const name = accounts.get('plane');
      if (planeLine.account !== name) planeLine = { account: name, last: null };
      const line = planeLine;
      sources.set('plane', async () => {
        const { projects, ...rest } = await readPlane(read.config, read.key, pinned('plane'), { ...deps.plane, line });
        return { ...rest, tasks: planeTasks(projects) };
      });
    }
    if (linear) {
      sources.set('linear', async () => {
        const { open, ...rest } = await readLinear(config, linear, pinned('linear'));
        return { ...rest, tasks: linearTasks(linearAsk(linear, pinned('linear')), open) };
      });
    }
    const ask = account?.ask;
    if (ask) {
      sources.set('github', async () => ({ rows: [], ...await readWaiting(ask, config, previous.get('github')?.prs) }));
    }
    for (const [tracker, read] of signedIn) {
      sources.set(tracker, async () => {
        const brought = await readSignedIn(config, tracker, read);
        try {
          return { ...brought, tasks: signedInTasks(tracker, read.tasks()) };
        } catch (err) {
          if (err instanceof ServiceError && err.problem === 'gone') return brought;
          throw err;
        }
      });
    }
    for (const tracker of signedOut) {
      sources.set(tracker, () => Promise.reject(new TrackerReadError('The account waits for a new sign-in', 'signed_out')));
    }
    const configured = [...sources.keys()];
    // Rows read with another account, or a source no longer read, are never shown again.
    for (const [tracker, cached] of previous) {
      if (!sources.has(tracker) || cached.account !== accounts.get(tracker)) previous.delete(tracker);
    }
    if (!configured.length) {
      previousPrs = [];
      deps.onPulls?.([]);
      return { result: { configured, workstreams: [], syncedAt: null, unavailable: [] }, cold: false, retryMs: CACHE_MS, stale: false };
    }

    const unavailable: TrackerSnapshot['unavailable'] = [];
    const [results, github] = await Promise.all([
      Promise.allSettled([...sources.values()].map(load => load())),
      readGitHub(config, deps.runGh, previousPrs),
    ]);
    // An account disconnected or replaced during the read: nothing it read is kept or returned, and
    // the caller reads again with the account there now.
    const accountsNow = chooseKeys().accounts;
    if (configured.some((tracker) => accountsNow.get(tracker) !== accounts.get(tracker)) ||
        [...accountsNow.keys()].some((tracker) => !accounts.has(tracker))) {
      return { result: { configured, workstreams: [], syncedAt: null, unavailable: [] }, cold: false, retryMs: CACHE_MS, stale: true };
    }
    const workstreams: SourceWorkstream[] = [];
    const waiting: GitHubPr[] = [];
    const unreadable: Partial<Record<WorkstreamSource, number>> = {};
    const readAt = new Map<WorkstreamSource, number>();
    let cold = false;
    let asked = 0;
    results.forEach((result, index) => {
      const tracker = configured[index];
      if (result.status === 'fulfilled') {
        const { fault, tasks, ...read } = result.value;
        const { partial } = read;
        if (tasks && tracker !== 'github') wholeTasks.follow(tracker, accounts.get(tracker)!, tasks);
        const before = previous.get(tracker);
        if (partial) unavailable.push(tracker);
        if (fault) warn('Tracker source read in part', { tracker, reason: reasonOf(fault) });
        // An issue that a list cut short leaves out may still be open, so the last whole list stands a while.
        if (!partial || !before || before.partial || now() - before.at >= WHOLE_LIST_MS) {
          const partUntil = !partial ? 0 : before ? before.partUntil : now() + WHOLE_LIST_MS;
          previous.set(tracker, { ...read, at: now(), account: accounts.get(tracker)!, partUntil });
        }
      } else {
        unavailable.push(tracker);
        // Asking again changes nothing for one that waits for the person, and its own row says so.
        if (!signedOut.has(tracker)) {
          // The other sources still show. One with nothing cached shows nothing, so it is asked again soon.
          if (!previous.has(tracker)) cold = true;
          asked = Math.max(asked, retryAfterOf(result.reason));
          warn('Tracker source unavailable', { tracker, cachedRows: previous.has(tracker), reason: reasonOf(result.reason) });
        }
      }
      const cached = previous.get(tracker);
      if (cached) {
        readAt.set(tracker, cached.at);
        workstreams.push(...structuredClone(cached.rows));
        waiting.push(...cached.prs ?? []);
        if (cached.unreadable) unreadable[tracker] = cached.unreadable;
      }
    });
    if (github.partial && !unavailable.includes('github')) unavailable.push('github');
    previousPrs = github.prs;
    // Whoever takes them asks for the logins, which come with the same read.
    deps.onPulls?.([...results.flatMap(result => (result.status === 'fulfilled' && result.value.open) || []), github.open]);
    // One that both name is listed once, as the account knows it. Only the GitHub CLI has the names of its teams.
    const prs = new Map(github.prs.map(pr => [pr.url, pr]));
    for (const pr of waiting) {
      // What an account brought before it began to wait is old, and the GitHub CLI has just read this repository.
      if (signedOut.has('github') && github.whole.has(repoKey(pr.repository))) continue;
      const teams = prs.get(pr.url)?.reviewRequests?.filter(({ teamName }) => teamName);
      prs.set(pr.url, { ...pr, reviewRequests: pr.reviewRequests?.flatMap(one => one.teamName && teams?.length ? teams : one) });
    }
    attachReviews(workstreams, [...prs.values()], config, deps.workspaceForRepo,
      repository => account ? deps.workspaceForAccount?.(repository, account.route) : undefined);
    workstreams.sort((a, b) => a.workspaceLabel.localeCompare(b.workspaceLabel) || a.title.localeCompare(b.title));
    // One that waits for the person is not read any more. Its age would stand for all while the others go on.
    const going = [...readAt].filter(([tracker]) => !signedOut.has(tracker));
    const times = (going.length ? going : [...readAt]).map(([, at]) => at);
    // Without where it reads, which one that waits for a new key no longer says.
    const nameOf = (account = '') => account.split(':').slice(0, 2).join(':');
    // One repository that the GitHub CLI may not read is no silence of GitHub.
    const cli = { account: 'cli', hasAnswered: github.whole.size > 0 || !github.partial };
    const hasAnswered = (tracker: WorkstreamSource) => (previous.get(tracker)?.partUntil ?? Infinity) <= now();
    return {
      result: {
        configured, unavailable, workstreams, ...(signedOut.size ? { signedOut: [...signedOut] } : {}),
        ...(Object.keys(unreadable).length ? { unreadable } : {}),
        syncedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
      },
      asked: new Map([['github', cli], ...configured.map((tracker) => [tracker, { account: nameOf(accounts.get(tracker)), hasAnswered: hasAnswered(tracker) }] as const)]),
      cold,
      // Every source is read again together, so a longer wait a tracker asked for holds them all back.
      retryMs: cold ? Math.max(COLD_RETRY_MS, Math.min(asked, MAX_COLD_RETRY_MS)) : CACHE_MS,
      stale: false,
    };
  }

  /** Bumped when the keys change, so a read that started before keeps none of its result. */
  let generation = 0;
  /** The accounts the snapshot was read with, and the reload it belongs to. */
  let snapshotAccounts = '';
  let snapshotGeneration = -1;
  let snapshotAsked: AskedSources = new Map();
  const keyOf = (accounts: Map<WorkstreamSource, string>) => JSON.stringify([...accounts].sort());
  /**
   * The last read, unless the accounts it was read with are no longer the ones in use. One that began to wait
   * for a new sign-in since is named at once, and not at the next read.
   */
  function current(): SourceSnapshot | undefined {
    if (!snapshot || snapshotGeneration !== generation) return undefined;
    const { accounts, signedOut } = chooseKeys();
    if (snapshotAccounts !== keyOf(accounts)) return undefined;
    const { signedOut: known = [], unavailable } = snapshot;
    const since = [...signedOut].filter(tracker => !known.includes(tracker));
    return since.length
      ? { ...snapshot, signedOut: [...known, ...since], unavailable: [...new Set([...unavailable, ...since])] }
      : snapshot;
  }
  /** What can be said without a read: what is connected, and which of it waits for a new sign-in. */
  function unread(): SourceSnapshot {
    const { accounts, signedOut } = chooseKeys();
    const waiting = [...signedOut];
    return {
      configured: [...accounts.keys()], workstreams: [], syncedAt: null, unavailable: waiting,
      ...(waiting.length ? { signedOut: waiting } : {}),
    };
  }

  function get(force = false) {
    if (pending) return pending;
    const kept = !force && now() < expiresAt ? current() : undefined;
    if (kept) return Promise.resolve(kept);
    pending = (async () => {
      // A read whose keys changed before it finished is thrown away and read again, so neither the
      // cache nor anyone waiting on this read gets the old account's rows. After a few changes in a
      // row it answers with nothing rather than keep reading.
      for (let attempt = 0; attempt < MAX_READS_PER_GET; attempt++) {
        const startedIn = generation;
        const startedWith = keyOf(chooseKeys().accounts);
        const { result, asked = new Map(), cold, retryMs, stale } = await refresh();
        if (stale || startedIn !== generation) continue;
        snapshot = result;
        snapshotAsked = asked;
        snapshotAccounts = startedWith;
        snapshotGeneration = startedIn;
        expiresAt = now() + retryMs;
        coolUntil = cold ? expiresAt : 0;
        if (cold) deps.retrySoon?.(retryMs);
        deps.onRead?.();
        return result;
      }
      // Whatever was kept belongs to accounts that changed since, so it goes too.
      snapshot = undefined;
      expiresAt = 0;
      deps.onRead?.();
      const configured = [...chooseKeys().accounts.keys()];
      return { configured, workstreams: [], syncedAt: null, unavailable: configured };
    })().finally(() => { pending = undefined; });
    return pending;
  }

  /**
   * Reads again with the keys as they are now, as after a Disconnect. A read already running started
   * with the old keys, so its result is not kept; this waits for it and then reads afresh.
   */
  function reload(): Promise<SourceSnapshot> {
    generation++;
    expiresAt = 0;
    const running = pending;
    if (!running) return get(true);
    // The running read sees the new generation and reads again itself, so its answer is used as it is
    // unless it finished before the bump.
    return running.then(
      (result) => (current() ? result : get(true)),
      () => get(true)
    );
  }

  return {
    get,
    reload,
    /** The last read, however old. Asks the trackers only when there has been none. */
    latest: async () => current() ?? get(),
    /** The same without asking. */
    held: () => current() ?? unread(),
    /** Whom the held rows are from. Nobody before the first read, nor while an account that was just connected is asked. */
    asked: (): AskedSources => (current() ? snapshotAsked : new Map()),
    /** The logins that GitHub knows the person by, as far as the last reads said. */
    logins: () => [...new Set([...previousPrs, ...previous.get('github')?.prs ?? []].flatMap(({ viewerLogin }) => viewerLogin?.trim() || []))],
    /**
     * Every task of these places, however it ended, for each that is known whole. A place goes by the ID that the found
     * list has for it. The others are left out and read as soon as that can be, while a page is open.
     */
    whole(places: Iterable<string>): ReadonlyMap<string, readonly SourceIssue[]> {
      wholeTasks.keep(chooseKeys().accounts);
      return wholeTasks.whole(places);
    },
    stop: () => wholeTasks.stop(),
    /**
     * Whether a source that failed with nothing cached is still waiting out its retry. Only a
     * person's refresh asks the trackers before then; the server's own schedule waits.
     */
    coolingDown: () => now() < coolUntil,
  };
}
