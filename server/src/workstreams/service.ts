import { createHash } from 'node:crypto';
import { readEnvValue, readTrackerFileKey, trackerAccessGuard } from '../collectors/tracker-credentials.js';
import type { LinkedTrackerAccess } from '../collectors/trackers.js';
import { MAX_WAIT_MS } from '../connectors/sign-in/http.js';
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
  /** Called when a source failed that has nothing to show yet, with the time until it should be read again. */
  retrySoon?: (delayMs: number) => void;
  /**
   * Called after each read, also one that gave up, and when more is known of the tasks of a project. `isOver`: a source
   * has been read that nobody waited for any longer, and a page may still name it.
   */
  onRead?: (isOver?: boolean) => void;
  /** Whether a page is open. The tasks of whole projects are read only then. */
  isWatched?: () => boolean;
  /** Called after each read with the open pull requests that it brought, one list for each way to GitHub that answered. */
  onPulls?: (open: OpenPulls[]) => void;
}

export const CACHE_MS = 120_000;
/**
 * A source that fails before it has ever been read is asked again this soon. Leaving it alone for the whole
 * CACHE_MS would leave its rows off the board for two minutes after every start.
 */
export const COLD_RETRY_MS = 15_000;
/** How long the last whole list of a tracker stands in for one that was cut short, as in Needs You. */
export const WHOLE_LIST_MS = 15 * 60_000;
/** The longest a tracker's own `Retry-After` holds back that early read. */
export const MAX_COLD_RETRY_MS = 60_000;
/** The longest the server's rounds leave a source alone after a long read, so nobody waits longer for what is new there. */
export const LONGEST_REST_MS = 10 * 60_000;
/** How long whoever asks waits for the slowest source. What comes later is told when it is there. */
export const MOMENT_MS = 5_000;
/** How many times one request reads again when the accounts change under it. */
const MAX_READS_PER_GET = 3;
/** The least time until a source is asked again, also when a timer rang a little early. */
const SOONEST_RETRY_MS = 1_000;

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

/** How long a tracker asked to be left alone, from a rate-limited read, or 0. An hour at most, as in the Inbox. */
function retryAfterOf(err: unknown): number {
  const ms = err instanceof TrackerReadError ? err.retryAfterMs : null;
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_WAIT_MS) : 0;
}

export type SourceSnapshot = Omit<TrackerSnapshot, 'workstreams'> & { workstreams: SourceWorkstream[] };

/**
 * One source's answer: rows of its own from a tracker, or pull requests still to be placed from GitHub. `tasks` reads
 * the tasks of whole projects with the same account.
 */
interface SourceRead extends Partial<Omit<TrackerRead, 'rows'>> { rows: SourceWorkstream[]; prs?: GitHubPr[]; open?: OpenPulls; tasks?: TaskReader }

/**
 * The account that each source was asked with, by a name that holds no secret, and whether there is an answer of it, if
 * an old one. A part of a list is none for a while, as something else may know the whole one from before the start. One
 * that nobody asked yet is not there. GitHub is there without an account too, for its CLI.
 */
export type AskedSources = ReadonlyMap<WorkstreamSource, { account: string; hasAnswered: boolean }>;

/** What is read on its own, one read at a time, so that a slow one holds up no other. */
interface Line {
  /** Reads it and keeps what came. Never fails. */
  load: () => Promise<void>;
  running?: Promise<void>;
  /** Whoever asked went on without the read that is running, so its end is told. */
  isLate?: boolean;
  /** The person wants to know what is new there, so the page names it until it has been read, also when it shows what was there before. */
  isPressed?: boolean;
  /** Whether the last try brought everything. Null before the first. */
  isWhole: boolean | null;
  /** It failed and has nothing to show, so the server asks it again soon. */
  isCold: boolean;
  /** Until then an opened page needs nothing newer. */
  freshUntil: number;
  /** Until then only a press of the person asks it again. */
  restsUntil: number;
}
const untried = { isWhole: null, isCold: false, freshUntil: 0, restsUntil: 0 };

/** Linear, Plane or GitHub with the account it is read with now. Another account is another one of these. */
interface Source extends Line {
  account: string;
  /** It waits for a new sign-in or key. What was read with the account before stays. */
  waits: boolean;
  /** The last good read. Before `partUntil` it is a part, and there was no whole list before it. */
  kept?: SourceRead & { at: number; partUntil: number };
  /** The open pull requests from the last good read, until they have been handed on. */
  pendingOpen?: OpenPulls;
}

export function createTrackerWorkstreamsService(deps: TrackerDependencies) {
  const { config, request = fetch, readKey = readEnvValue, now = Date.now } = deps;
  const warn = deps.warn ?? ((message, details) => console.warn('[workstreams] ' + message, details));
  let sources: ReadonlyMap<WorkstreamSource, Source> = new Map();
  let githubChanged = false;
  let stopped = false;
  /** The pull requests that the GitHub CLI sees, beside those of a connected account. */
  const cli: Line & { prs: GitHubPr[]; whole: ReadonlySet<string>; pendingOpen?: OpenPulls } = {
    ...untried, prs: [], whole: new Set(),
    async load() {
      const { prs, whole, partial, open } = await readGitHub(config, deps.runGh, cli.prs);
      Object.assign(cli, { prs, whole, isWhole: !partial, freshUntil: now() + CACHE_MS, pendingOpen: open });
      snapshot = undefined;
    },
  };
  /** Without a source there is nothing that the GitHub CLI could add to. */
  const lines = (): Line[] => (sources.size ? [...sources.values(), cli] : []);
  /** Where the person sends the items of the connected GitHub account. */
  let route: LinkedGitHub['route'] | undefined;
  /** What all of them brought, put together. Gone as soon as one of them has news. */
  let snapshot: SourceSnapshot | undefined;
  /** The board and the whole projects ask Plane in one line. Another account gets its own, and waits for nothing of the one before. */
  let planeLine: PlaneLine & { account?: string } = { last: null };
  const wholeTasks = createWholeTasks({
    now, isWatched: deps.isWatched ?? (() => true), changed: () => deps.onRead?.(), restFor: retryAfterOf,
    failed: (tracker, err) => warn('The tasks of whole projects could not be read', { tracker, reason: reasonOf(err) }),
  });

  /**
   * What there is to read now: each source with the account it reads with, by a name that holds no secret, and its
   * read. That name is the linked account's generation, which every connect and Disconnect moves on, and a hash of the
   * key. One that waits for a new sign-in or key has no read.
   */
  function choose() {
    const found = new Map<WorkstreamSource, { account: string; read: ((before?: SourceRead) => Promise<SourceRead>) | null }>();
    let linked: ReturnType<NonNullable<TrackerDependencies['linkedAccess']>> = null;
    try {
      linked = deps.linkedAccess?.() ?? null;
    } catch {
      // A token store that cannot be read leaves the settings files only.
    }
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
    // A linked account is its generation, so a refreshed sign-in token is still the same account.
    const linkedId = (generation: number | undefined, key: unknown) =>
      generation === undefined ? 'linked:' + hash(key) : `linked:${generation}`;
    for (const tracker of ['plane', 'linear'] as const) {
      if (!config.workspaces.some(ws => ws.trackerSources?.includes(tracker))) continue;
      // A tracker the person disconnected in Connectors has its settings-file key ignored.
      const fileKey = readTrackerFileKey(config, tracker, readKey);
      const access = fileKey ? null : linked?.[tracker];
      const generation = access?.generation;
      const account = linkedId(generation, null);
      if (access?.signedIn) {
        // A browser sign-in has no key to choose. It reads by itself, and only for its own account.
        const { signedIn } = access;
        found.set(tracker, {
          account,
          read: async () => {
            const brought = await readSignedIn(config, tracker, signedIn);
            try {
              return { ...brought, tasks: signedInTasks(tracker, signedIn.tasks()) };
            } catch (err) {
              if (err instanceof ServiceError && err.problem === 'gone') return brought;
              throw err;
            }
          },
        });
        continue;
      }
      // An account that waits for a new sign-in or key keeps the rows read with it, as in Needs You.
      if (access?.waiting) {
        const readWith = sources.get(tracker)?.account;
        found.set(tracker, { account: readWith?.startsWith(account + ':') ? readWith : account, read: null });
        continue;
      }
      // Every request of a read, retries included, goes out only while the account it started with is
      // still the one connected; a Disconnect or a new account stops the read at its next request.
      const pinned = () => trackerAccessGuard(config, tracker, { fromFile: Boolean(fileKey), key: fileKey, generation }, readKey, request).fetch;
      if (tracker === 'linear') {
        const key = fileKey || access?.authorization;
        if (key) found.set(tracker, {
          account: fileKey ? 'file:' + hash(key) : linkedId(generation, key),
          read: async () => {
            const { open, ...rest } = await readLinear(config, key, pinned());
            return { ...rest, tasks: linearTasks(linearAsk(key, pinned()), open) };
          },
        });
        continue;
      }
      // A linked key goes as its own headers: an API key or an OAuth bearer token. It carries its own
      // workspace and address; the config's fill in what it leaves out.
      const headers = access?.headers && Object.keys(access.headers).length ? { ...access.headers } : null;
      const key = fileKey || headers;
      const planeBaseUrl = access?.baseUrl || config.planeBaseUrl || (fileKey ? '' : 'https://api.plane.so');
      const planeWorkspaceSlug = access?.workspace || config.planeWorkspaceSlug;
      if (!key || !planeBaseUrl || !planeWorkspaceSlug) continue;
      const where = [planeBaseUrl, planeWorkspaceSlug];
      const name = fileKey ? 'file:' + hash([key, ...where]) : linkedId(generation, key) + ':' + hash(where);
      found.set(tracker, {
        account: name,
        read: async () => {
          if (planeLine.account !== name) planeLine = { account: name, last: null };
          const { projects, ...rest } = await readPlane({ ...config, planeBaseUrl, planeWorkspaceSlug }, key, pinned(), { ...deps.plane, line: planeLine });
          return { ...rest, tasks: planeTasks(projects) };
        },
      });
    }
    const github = linked?.github;
    route = github?.route;
    if (github) {
      const { ask } = github;
      // Its rows go where the person sends the account's items, so another choice there reads as another account.
      found.set('github', {
        account: linkedId(github.generation, null) + ':' + hash(github.route),
        read: ask ? async (before) => ({ rows: [], ...await readWaiting(ask, config, before?.prs) }) : null,
      });
    }
    return found;
  }

  /** Goes by the accounts as they are now. What another account brought, or a source no longer read, is never shown again. */
  function tune(): void {
    const next = new Map<WorkstreamSource, Source>();
    for (const [name, { account, read }] of choose()) {
      const known = sources.get(name);
      const waits = !read;
      const one: Source = known?.account === account ? known : { ...untried, account, waits, load: async () => undefined };
      // One that goes again has not been tried with its new sign-in.
      if (one.waits && !waits) Object.assign(one, untried);
      if (one !== known || one.waits !== waits) snapshot = undefined;
      Object.assign(one, { waits, load: () => load(name, one, read) });
      next.set(name, one);
    }
    if (sources.has('github') && sources.get('github') !== next.get('github')) githubChanged = true;
    if (next.size !== sources.size) snapshot = undefined;
    if (!next.size) cli.pendingOpen = undefined;
    sources = next;
    wholeTasks.keep(new Map([...next].map(([name, { account }]) => [name, account])));
  }

  async function load(name: WorkstreamSource, one: Source, read: ((before?: SourceRead) => Promise<SourceRead>) | null): Promise<void> {
    const began = now();
    try {
      // Asking again changes nothing for one that waits for the person, and its own row says so.
      if (!read) throw new TrackerReadError('The account waits for a new sign-in', 'signed_out');
      const { fault, restMs = 0, tasks, open, ...brought } = await read(one.kept);
      if (stopped) return;
      tune();
      if (sources.get(name) !== one) return;
      if (tasks && name !== 'github') wholeTasks.follow(name, one.account, tasks);
      const { kept } = one;
      // An issue that a list cut short leaves out may still be open, so the last whole list stands a while.
      if (!brought.partial || !kept || kept.partial || now() - kept.at >= WHOLE_LIST_MS) {
        one.kept = { ...brought, at: now(), partUntil: !brought.partial ? 0 : kept ? kept.partUntil : now() + WHOLE_LIST_MS };
      }
      if (open) one.pendingOpen = open;
      const restsUntil = Math.min(began + restMs, now() + LONGEST_REST_MS);
      Object.assign(one, { isWhole: !brought.partial, isCold: false, freshUntil: now() + CACHE_MS, restsUntil });
      if (fault) warn('Tracker source read in part', { tracker: name, reason: reasonOf(fault) });
    } catch (err) {
      if (stopped) return;
      tune();
      // Not a word of an account that is gone. The one there now has not been tried.
      if (sources.get(name) !== one) return;
      const isCold = !one.waits && !one.kept;
      const askedMs = retryAfterOf(err);
      const waitMs = isCold ? Math.max(COLD_RETRY_MS, Math.min(askedMs, MAX_COLD_RETRY_MS)) : askedMs;
      Object.assign(one, { isWhole: false, isCold, freshUntil: now() + (isCold ? waitMs : CACHE_MS), restsUntil: now() + waitMs });
      if (!one.waits) warn('Tracker source unavailable', { tracker: name, cachedRows: !isCold, reason: reasonOf(err) });
    } finally {
      snapshot = undefined;
    }
  }

  /** What every source brought last, with the pull requests at their issues. */
  function compose(): SourceSnapshot {
    if (!sources.size) return { configured: [], workstreams: [], syncedAt: null, unavailable: [] };
    const all = [...sources];
    const those = (which: (one: Source) => unknown) => all.flatMap(([name, one]) => (which(one) ? name : []));
    const signedOut = those(({ waits }) => waits);
    const unavailable = those(({ waits, isWhole }) => waits || isWhole === false);
    if (cli.isWhole === false && !unavailable.includes('github')) unavailable.push('github');
    const isAwaited = ({ isLate, isWhole, isPressed }: Line) => isLate && (isWhole === null || isPressed);
    const reading = those(isAwaited);
    if (isAwaited(cli) && !reading.includes('github')) reading.push('github');
    const workstreams = all.flatMap(([, { kept }]) => structuredClone(kept?.rows ?? []));
    const unreadable = Object.fromEntries(all.flatMap(([name, { kept }]) => (kept?.unreadable ? [[name, kept.unreadable]] : [])));
    // One that both name is listed once, as the account knows it. Only the GitHub CLI has the names of its teams.
    const prs = new Map(cli.prs.map(pr => [pr.url, pr]));
    for (const pr of sources.get('github')?.kept?.prs ?? []) {
      // What an account brought before it began to wait is old, and the GitHub CLI has just read this repository.
      if (signedOut.includes('github') && cli.whole.has(repoKey(pr.repository))) continue;
      const teams = prs.get(pr.url)?.reviewRequests?.filter(({ teamName }) => teamName);
      prs.set(pr.url, { ...pr, reviewRequests: pr.reviewRequests?.flatMap(one => one.teamName && teams?.length ? teams : one) });
    }
    attachReviews(workstreams, [...prs.values()], config, deps.workspaceForRepo,
      repository => route ? deps.workspaceForAccount?.(repository, route) : undefined);
    workstreams.sort((a, b) => a.workspaceLabel.localeCompare(b.workspaceLabel) || a.title.localeCompare(b.title));
    // One that waits for the person is not read any more. Its age would stand for all while the others go on.
    const read = all.flatMap(([, { kept, waits }]) => (kept ? { at: kept.at, waits } : []));
    const going = read.filter(({ waits }) => !waits);
    const times = (going.length ? going : read).map(({ at }) => at);
    return {
      configured: those(() => true), unavailable, workstreams, ...(signedOut.length ? { signedOut } : {}),
      ...(reading.length ? { reading } : {}), ...(Object.keys(unreadable).length ? { unreadable } : {}),
      syncedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
    };
  }

  /** What is held now, without a read. An account that began to wait since is named at once. */
  function current(): SourceSnapshot {
    if (!stopped) tune();
    return snapshot ??= compose();
  }

  function ask(one: Line): void {
    one.running ??= one.load().finally(() => {
      const wasLate = one.isLate;
      Object.assign(one, { running: undefined, isLate: false, isPressed: false });
      if (!wasLate || stopped) return;
      snapshot = undefined;
      tune();
      // The account may be gone by now, and then there is no news.
      if (lines().includes(one)) told(true);
    });
  }

  /** Waits for what is being read, but not long for a slow one. */
  async function moment(): Promise<void> {
    const going = lines().flatMap((one) => (one.running && !one.isLate ? [[one, one.running] as const] : []));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise(resolve => { timer = setTimeout(resolve, MOMENT_MS).unref(); });
    await Promise.race([enough, Promise.all(going.map(([, run]) => run))]);
    clearTimeout(timer);
    for (const [one, run] of going) if (one.running === run) {
      one.isLate = true;
      snapshot = undefined;
    }
  }

  /** Hands on every open pull request that came since the last time, and tells when GitHub left. */
  function flushPulls(allowEmpty = false): void {
    const batch: OpenPulls[] = [];
    const github = sources.get('github');
    if (github?.pendingOpen) {
      batch.push(github.pendingOpen);
      github.pendingOpen = undefined;
    }
    if (sources.size && cli.pendingOpen) {
      batch.push(cli.pendingOpen);
      cli.pendingOpen = undefined;
    } else if (!sources.size) {
      cli.pendingOpen = undefined;
    }
    const tell = batch.length > 0 || githubChanged || (allowEmpty && !sources.size);
    githubChanged = false;
    // Whoever takes them asks for the logins, which come with the same read.
    if (tell) deps.onPulls?.(batch);
  }

  /** Whoever goes by the rows looks again, and a source that has nothing to show yet is asked again soon. */
  function told(isOver = false, allowEmpty = false): void {
    flushPulls(allowEmpty);
    deps.onRead?.(isOver);
    const soonest = Math.min(...lines().filter(({ isCold, running }) => isCold && !running).map(({ restsUntil }) => restsUntil));
    if (Number.isFinite(soonest)) deps.retrySoon?.(Math.max(SOONEST_RETRY_MS, soonest - now()));
  }

  /** Reads what `wants` picks, and answers with what is there a moment later. `always`: it is told also when nothing was due. */
  async function read(wants: (one: Line) => boolean, always = false): Promise<SourceSnapshot> {
    if (stopped) return current();
    const hadSources = sources.size > 0;
    tune();
    let due = lines().filter(one => wants(one) && !(one.running && one.isLate));
    if (!due.length && !always) {
      if (githubChanged || (hadSources && !sources.size)) flushPulls(true);
      return current();
    }
    // An account that changes under its read is read again, so nobody gets the old one's rows, but not for ever.
    for (let round = 0; due.length && round < MAX_READS_PER_GET; round++) {
      due.forEach(ask);
      await moment();
      if (stopped) return current();
      tune();
      due = [...sources.values()].filter(({ isWhole, running }) => isWhole === null && !running);
    }
    for (const one of due) Object.assign(one, { isWhole: false, isCold: true, restsUntil: now() + COLD_RETRY_MS });
    if (due.length) snapshot = undefined;
    told(false, true);
    return current();
  }

  /** Reads all of them, whether they rest or not, because the person wants to know what is new. */
  function press(): Promise<SourceSnapshot> {
    if (stopped) return Promise.resolve(current());
    tune();
    for (const one of lines()) one.isPressed = true;
    snapshot = undefined;
    return read(() => true, true);
  }

  /** The tracker's own name for the account, without where it reads, which one that waits for a new key no longer says. */
  const nameOf = (account: string) => account.split(':').slice(0, 2).join(':');
  return {
    /** The last read of each source, read again where that is too old. A person's press reads them all. */
    get: (force = false) => (force ? press() : read(one => now() >= Math.max(one.freshUntil, one.restsUntil))),
    /** The server's own round. It leaves out what still rests after a long read or a failure. */
    round: () => read(one => now() >= one.restsUntil),
    /** Asks the sources again that failed and have nothing to show yet. */
    retry: () => read(one => one.isCold && now() >= one.restsUntil, true),
    /** Reads what an account that was connected, repaired or taken away has changed. Another one that rests goes on resting. */
    reload: () => read(one => !one.isWhole && now() >= one.restsUntil, true),
    /** The last read, however old. Asks the trackers only when there has been none. */
    latest: async () => ([...sources.values()].some(({ isWhole }) => isWhole !== null) ? current() : read(() => true)),
    /** The same without asking. Before the first read it says what is connected, and which of it waits for a new sign-in. */
    held: current,
    /** Whom the held rows are from. */
    asked: (): AskedSources => {
      tune();
      const asked = new Map<WorkstreamSource, { account: string; hasAnswered: boolean }>();
      // One repository that the GitHub CLI may not read is no silence of GitHub.
      if (sources.size && !sources.has('github') && cli.isWhole !== null) asked.set('github', { account: 'cli', hasAnswered: cli.whole.size > 0 || cli.isWhole });
      for (const [name, { account, isWhole, kept }] of sources) {
        if (isWhole !== null || kept) asked.set(name, { account: nameOf(account), hasAnswered: (kept?.partUntil ?? Infinity) <= now() });
      }
      return asked;
    },
    /** The logins that GitHub knows the person by, as far as the last reads said. */
    logins: () => [...new Set([...sources.size ? cli.prs : [], ...sources.get('github')?.kept?.prs ?? []].flatMap(({ viewerLogin }) => viewerLogin?.trim() || []))],
    /**
     * Every task of these places, however it ended, for each that is known whole. A place goes by the ID that the found
     * list has for it. The others are left out and read as soon as that can be, while a page is open.
     */
    whole(places: Iterable<string>): ReadonlyMap<string, readonly SourceIssue[]> {
      tune();
      return wholeTasks.whole(places);
    },
    stop: () => { stopped = true; wholeTasks.stop(); },
    /** Whether a source that has nothing to show yet waits to be asked again. */
    coolingDown: () => lines().some(({ isCold, running }) => isCold && !running),
  };
}
