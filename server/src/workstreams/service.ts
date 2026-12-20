import { readEnvValue } from '../collectors/tracker-credentials.js';
import type { Tracker, TrackerSnapshot } from '../types.js';
import { attachReviews, readGitHub, type Gh, type GitHubPr } from './github.js';
import { readLinear, readPlane, type SourceWorkstream, type TrackerConfig } from './sources.js';

export interface TrackerDependencies {
  config: TrackerConfig;
  request?: typeof fetch;
  runGh?: Gh;
  /** The workspace whose patterns name a repository, or nothing when none does. */
  workspaceForRepo?: (repository: string) => string | null | undefined;
  readKey?: typeof readEnvValue;
  now?: () => number;
}

export const CACHE_MS = 120_000;

export type SourceSnapshot = Omit<TrackerSnapshot, 'workstreams'> & { workstreams: SourceWorkstream[] };

export function createTrackerWorkstreamsService(deps: TrackerDependencies) {
  const { config, request = fetch, readKey = readEnvValue, now = Date.now } = deps;
  let snapshot: SourceSnapshot | undefined;
  let expiresAt = 0;
  let pending: Promise<SourceSnapshot> | undefined;
  const previous = new Map<Tracker, { rows: SourceWorkstream[]; at: number }>();
  let previousPrs: GitHubPr[] = [];

  async function refresh(): Promise<SourceSnapshot> {
    const sources = new Map<Tracker, () => Promise<SourceWorkstream[]>>();
    const enabled = (tracker: Tracker) => config.workspaces.some(ws => ws.trackerSources?.includes(tracker));
    const plane = enabled('plane') && config.planeBaseUrl && config.planeWorkspaceSlug &&
      readKey(config.planeEnvFile, ['PLANE_API_KEY']);
    const linear = enabled('linear') && readKey(config.linearEnvFile, [config.linearEnvVar, 'LINEAR_API_KEY']);
    if (plane) sources.set('plane', () => readPlane(config, plane, request));
    if (linear) sources.set('linear', () => readLinear(config, linear, request));
    const configured = [...sources.keys()];
    for (const tracker of previous.keys()) if (!sources.has(tracker)) previous.delete(tracker);
    if (!configured.length) {
      previousPrs = [];
      return { configured, workstreams: [], syncedAt: null, unavailable: [] };
    }

    const unavailable: TrackerSnapshot['unavailable'] = [];
    const [results, github] = await Promise.all([
      Promise.allSettled([...sources.values()].map(load => load())),
      readGitHub(config, deps.runGh, previousPrs),
    ]);
    const workstreams: SourceWorkstream[] = [];
    const times: number[] = [];
    results.forEach((result, index) => {
      const tracker = configured[index];
      if (result.status === 'fulfilled') previous.set(tracker, { rows: result.value, at: now() });
      else unavailable.push(tracker);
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
      configured, unavailable, workstreams,
      syncedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
    };
  }

  function get(force = false) {
    if (pending) return pending;
    if (!force && snapshot && now() < expiresAt) return Promise.resolve(snapshot);
    pending = refresh().then(result => {
      snapshot = result;
      expiresAt = now() + CACHE_MS;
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
