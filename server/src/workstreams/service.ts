import { readEnvValue } from '../collectors/tracker-credentials.js';
import type { Tracker, TrackerSnapshot } from '../types.js';
import { attachReviews, readGitHub, type Gh, type GitHubPr } from './github.js';
import { readLinear, readPlane, type PlaneReadOptions, type SourceWorkstream, type TrackerConfig } from './sources.js';

export interface TrackerDependencies {
  config: TrackerConfig;
  request?: typeof fetch;
  runGh?: Gh;
  /** The workspace whose patterns name a repository, or nothing when none does. */
  workspaceForRepo?: (repository: string) => string | null | undefined;
  readKey?: typeof readEnvValue;
  now?: () => number;
  /** How Plane reads are paced and how long a rate limit is waited out. */
  plane?: PlaneReadOptions;
  /** Reports a source that could not be read. Nothing secret is passed to it. */
  warn?: (message: string, details: Record<string, unknown>) => void;
  /** Called when a source failed with nothing cached, with the time until it should be read again. */
  retrySoon?: (delayMs: number) => void;
}

export const CACHE_MS = 120_000;
/**
 * A source that fails before it has ever been read is asked again this soon. Caching that failure for
 * the whole CACHE_MS would leave its rows off the board for two minutes after every start.
 */
export const COLD_RETRY_MS = 15_000;

/** A failure's message, which the readers keep free of keys and URLs, cut to a log line's length. */
function reasonOf(err: unknown) {
  return err instanceof Error ? err.message.slice(0, 120) : 'unknown';
}

export type SourceSnapshot = Omit<TrackerSnapshot, 'workstreams'> & { workstreams: SourceWorkstream[] };

export function createTrackerWorkstreamsService(deps: TrackerDependencies) {
  const { config, request = fetch, readKey = readEnvValue, now = Date.now } = deps;
  const warn = deps.warn ?? ((message, details) => console.warn('[workstreams] ' + message, details));
  let snapshot: SourceSnapshot | undefined;
  let expiresAt = 0;
  let pending: Promise<SourceSnapshot> | undefined;
  const previous = new Map<Tracker, { rows: SourceWorkstream[]; at: number }>();
  let previousPrs: GitHubPr[] = [];

  async function refresh(): Promise<{ result: SourceSnapshot; cold: boolean }> {
    const sources = new Map<Tracker, () => Promise<SourceWorkstream[]>>();
    const enabled = (tracker: Tracker) => config.workspaces.some(ws => ws.trackerSources?.includes(tracker));
    const plane = enabled('plane') && config.planeBaseUrl && config.planeWorkspaceSlug &&
      readKey(config.planeEnvFile, ['PLANE_API_KEY']);
    const linear = enabled('linear') && readKey(config.linearEnvFile, [config.linearEnvVar, 'LINEAR_API_KEY']);
    if (plane) sources.set('plane', () => readPlane(config, plane, request, deps.plane));
    if (linear) sources.set('linear', () => readLinear(config, linear, request));
    const configured = [...sources.keys()];
    for (const tracker of previous.keys()) if (!sources.has(tracker)) previous.delete(tracker);
    if (!configured.length) {
      previousPrs = [];
      return { result: { configured, workstreams: [], syncedAt: null, unavailable: [] }, cold: false };
    }

    const unavailable: TrackerSnapshot['unavailable'] = [];
    const [results, github] = await Promise.all([
      Promise.allSettled([...sources.values()].map(load => load())),
      readGitHub(config, deps.runGh, previousPrs),
    ]);
    const workstreams: SourceWorkstream[] = [];
    const times: number[] = [];
    let cold = false;
    results.forEach((result, index) => {
      const tracker = configured[index];
      if (result.status === 'fulfilled') previous.set(tracker, { rows: result.value, at: now() });
      else {
        unavailable.push(tracker);
        // The other sources still show. One with nothing cached shows nothing, so it is asked again soon.
        if (!previous.has(tracker)) cold = true;
        warn('Tracker source unavailable', { tracker, cachedRows: previous.has(tracker), reason: reasonOf(result.reason) });
      }
      const cached = previous.get(tracker);
      if (cached) {
        times.push(cached.at);
        workstreams.push(...structuredClone(cached.rows));
      }
    });
    if (github.partial) unavailable.push('github');
    previousPrs = github.prs;
    attachReviews(workstreams, github.prs, config, deps.workspaceForRepo);
    workstreams.sort((a, b) => a.workspaceLabel.localeCompare(b.workspaceLabel) || a.title.localeCompare(b.title));
    return {
      result: {
        configured, unavailable, workstreams,
        syncedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
      },
      cold,
    };
  }

  function get(force = false) {
    if (pending) return pending;
    if (!force && snapshot && now() < expiresAt) return Promise.resolve(snapshot);
    pending = refresh().then(({ result, cold }) => {
      snapshot = result;
      expiresAt = now() + (cold ? COLD_RETRY_MS : CACHE_MS);
      if (cold) deps.retrySoon?.(COLD_RETRY_MS);
      return result;
    }).finally(() => { pending = undefined; });
    return pending;
  }

  return {
    get,
    /** The last read, however old. Asks the trackers only when there has been none. */
    latest: () => snapshot ? Promise.resolve(snapshot) : get(),
  };
}
