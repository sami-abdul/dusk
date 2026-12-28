import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { resolveTrackerOwners, selectorValues, trackerItemWorkspace, trackerOwners } from '../../collectors/tracker-ownership.js';
import { matchWorkspace } from '../../config.js';
import { readTrackerFileKey } from '../../collectors/tracker-credentials.js';
import { SignInsClosedError } from '../../connectors/closed.js';
import type { ConnectorRouteDeps } from '../../connectors/routes.js';
import { ServiceError, untilStopped } from '../../connectors/sign-in/index.js';
import { isReadingCall, isSignInServiceId, SIGN_IN_SERVICES } from '../../connectors/sign-in/services.js';
import { listContexts } from '../../contexts/service.js';
import { ask, ReadStopped } from '../../linked-accounts/ask.js';
import { connectorCredentialSource } from '../../linked-accounts/credentials.js';
import { fetchLinkedHttp, runGhApi } from '../../linked-accounts/feed.js';
import type { LinkedAccountsOptions } from '../../linked-accounts/index.js';
import type { LinkedCredential } from '../../linked-accounts/types.js';
import type { InboxCard, RuntimeConfig } from '../../types.js';
import type { Filing } from '../../workstreams/found/filing.js';
import { MOST_HITS, PlaceUnread, type LookHits, type PlacesFor } from '../places.js';
import { searchWords, wordsAround } from '../words.js';
import { forge } from './forge.js';
import { jira } from './jira.js';
import { linear } from './linear.js';
import { plane } from './plane.js';
import { clean, Missing, type Entry, type Reader, type Service } from './source.js';

const services = { linear: 'Linear', plane: 'Plane', jira: 'Jira', github: 'GitHub', gitlab: 'GitLab' };
const sources = { linear, plane, jira, github: forge, gitlab: forge };
const pace = { linear: 1600, plane: 1200, jira: 500, github: 850, gitlab: 500 };
const ids = Object.keys(services) as Service[];

interface Deps extends LinkedAccountsOptions {
  config: RuntimeConfig;
  runtime: Pick<ConnectorRouteDeps, 'connectorStore' | 'tokenStore' | 'signIn'>;
  filing(): Filing;
  hidden(): ReadonlySet<string>;
  repository(card: InboxCard): string | null;
  busy(id: string): boolean;
  refused(id: string, generation?: number): void;
  paceMs?: number;
}

function partial(result: LookHits | undefined, service: Service) {
  if (result) result.incomplete = services[service] + ' returned only part of the search.';
}

function allowed(deps: Deps, service: Service, card: InboxCard, entry: Entry, result?: LookHits): boolean {
  const list = deps.filing();
  const hidden = deps.hidden();
  const contexts = listContexts(deps.config.workspaces);
  const groupOf = (id: string) => contexts.find((one) => one.workspaceIds.includes(id))?.id ?? id;
  const own = card.groupId ?? groupOf(card.workspace);
  const visible = (id: string) => !hidden.has(id) && !list.groups.some((one) => one.id === id && one.hidden);
  if (!visible(own)) return false;
  const { config } = deps;
  // A project alone cannot vouch for a task when another group claims an initiative or module.
  const needTask = entry.task && (service === 'linear' || service === 'plane') &&
    trackerOwners(config.workspaces, service).some((ws) => groupOf(ws.id) !== own &&
      selectorValues(ws, service === 'linear' ? 'linearInitiatives' : 'planeModules').length);
  const group = entry.repository ? list.groupOfPlace({ kind: 'repository', key: entry.repository })
    : entry.task && (service === 'linear' || service === 'plane') ? list.groupOfPlace({
      kind: 'task', tracker: service, key: entry.task, project: needTask ? undefined : entry.project,
    }) : null;
  if (group === undefined) throw new PlaceUnread(services[service] + ' could not be read.');
  if (group && (group !== own || !visible(group))) return false;
  if (!group && needTask) {
    partial(result, service);
    return false;
  }
  if (!entry.key && (service === 'linear' || service === 'plane')) {
    const owners = trackerOwners(config.workspaces, service);
    if (owners.length && !owners.some((ws) => groupOf(ws.id) === own) && !list.hasTracker?.(own, service)) return false;
  } else if (entry.groups && (service === 'linear' || service === 'plane')) {
    const { explicit } = resolveTrackerOwners(config.workspaces, service, entry.groups);
    const owners = trackerOwners(config.workspaces, service);
    if (explicit || (!group && owners.length)) {
      const owner = trackerItemWorkspace(config, service, entry.groups);
      if (!owner || groupOf(owner) !== own) return false;
    }
    if (!group && service === 'plane' && !entry.project && (list.groups.length > 1 ||
      new Set(owners.map((ws) => groupOf(ws.id))).size > 1)) return false;
  } else if (entry.title) {
    const owner = matchWorkspace(config, [entry.title, entry.project ?? entry.repository?.replace(/^[^/]+\//, '')].filter(Boolean).join(' '));
    if (owner && groupOf(owner) !== own) return false;
  }
  const route = deps.runtime.connectorStore.getWorkspaceRoute(service);
  return route.mode !== 'selected' || !route.workspaceIds.length || route.workspaceIds.some((ws) => groupOf(ws) === own);
}

const stamp = (c: LinkedCredential) => createHash('sha256').update(JSON.stringify(c)).digest('hex');

/** One queue per account, shared between looks. The inbox can start a read at any time. */
export function taskPlaces(deps: Deps): PlacesFor {
  const credentials = deps.credentials ?? connectorCredentialSource(deps.runtime);
  const now = deps.now ?? Date.now;
  const next = new Map<Service, number>();
  const refused = new Map<Service, string>();
  const queue = new Map<Service, Promise<void>>();
  function forTenMinutes<T>() {
    let last: { account: string; until: number; value: T } | undefined;
    return async (account: string, load: () => Promise<T>) => {
      if (last?.account === account && last.until > now()) return last.value;
      const value = await load();
      if (value != null) last = { account, value, until: now() + 600_000 };
      return value;
    };
  }
  const projects = forTenMinutes<Map<string, string>>();
  const viewer = forTenMinutes<string | null>();
  const saved = new Map<string, { until: number; entry: Entry }>();
  function credential(service: Service): LinkedCredential | undefined {
    if (service === 'linear' || service === 'plane') {
      const token = readTrackerFileKey(deps.config, service);
      if (token) return { connectorId: service, via: 'api_key', token, account: null,
        settings: service === 'plane' ? { workspace: deps.config.planeWorkspaceSlug, baseUrl: deps.config.planeBaseUrl } : {} };
    }
    try {
      return credentials.list(service).find((c) => c.connectorId === service);
    } catch (error) {
      if (error instanceof SignInsClosedError) return undefined;
      throw error;
    }
  }
  const places: PlacesFor = (card) => ids.flatMap((service) => {
    const mayRead = () => allowed(deps, service, card, { key: '', messages: [] });
    if (!mayRead()) return [];
    const c = credential(service);
    if (!c) return [];
    const name = services[service];
    const account = stamp(c);
    const current = () => {
      const latest = credential(service);
      return latest && stamp(latest) === account;
    };
    const allows = (entry: Entry, result?: LookHits) => allowed(deps, service, card, entry, result);
    const fail = (ms?: number) => new PlaceUnread(name + ' could not be read.', ms);
    const note = (error: unknown) => {
      if (!(error instanceof ReadStopped || error instanceof ServiceError)) return;
      if (error.waitMs) next.set(service, now() + error.waitMs);
      const rejected = error instanceof ReadStopped ? error.kind === 'refused' : error.problem === 'signed_out';
      if (rejected && current() && refused.get(service) !== account) {
        refused.set(service, account);
        deps.refused(service, c.generation);
      }
    };
    const signedIn = c.via === 'sign_in' && isSignInServiceId(service) ? service : null;
    const session = signedIn && deps.runtime.signIn.sessions.account(signedIn);
    const tool = signedIn && session?.service === signedIn && deps.runtime.signIn.sessions.reader(signedIn, session.generation);

    const reader = (signal: AbortSignal, incomplete = () => {}): Reader => {
      const run = async (read: () => Promise<unknown>, gap = pace[service]) => {
        const pending = (queue.get(service) ?? Promise.resolve()).then(async () => {
          for (;;) {
            signal.throwIfAborted();
            if (!mayRead() || !current() || refused.get(service) === account) throw fail();
            const wait = Math.max((next.get(service) ?? 0) - now(), deps.busy(service) ? 250 : 0);
            if (wait > 10_000) throw fail(wait);
            if (wait <= 0) break;
            await pause(wait, undefined, { signal });
          }
          next.set(service, now() + (deps.paceMs ?? gap));
          try {
            const result = await read();
            signal.throwIfAborted();
            if (!mayRead() || !current()) throw fail();
            return result;
          } catch (error) {
            signal.throwIfAborted();
            note(error);
            throw error;
          }
        });
        queue.set(service, pending.then(() => {}, () => {}));
        return untilStopped(pending, signal);
      };
      return {
        credential: c, allows, incomplete,
        projects: (load) => projects(account, load),
        viewer: (load) => viewer(account, load),
        facts: session?.signIn.facts ?? {},
        ...(c.via === 'sign_in' && { tool: async (method, args, single) => {
          if (!session || !tool || session.generation !== c.generation || !isReadingCall(SIGN_IN_SERVICES[signedIn], method, args)) throw fail();
          try {
            return await run(() => tool(method, args));
          } catch (error) {
            if (single && error instanceof ServiceError && error.problem === 'tool_failed' && !error.waitMs) throw new Missing();
            throw error;
          }
        } }),
        get: (url, headers, body, single) => run(async () => {
          if (c.via === 'sign_in') throw fail();
          const cli = c.via === 'gh_cli';
          const github = 'https://api.github.com/';
          if (cli && (!url.startsWith(github) || body)) throw fail();
          const response = cli ? await (deps.ghApi ?? runGhApi)(url.slice(github.length), signal)
            : await (deps.http ?? fetchLinkedHttp)({ url, headers, method: body ? 'POST' : 'GET', body, signal, reportRedirect: single });
          try {
            return (await ask(async () => response)).body;
          } catch (error) {
            const status = response?.status;
            // ask has already separated a rate limit from an ordinary 403.
            const denied = status === 403 && error instanceof ReadStopped && error.kind === 'refused';
            if (single && (denied || status === 301 || status === 404 || status === 410 || (service === 'jira' && status === 400))) throw new Missing();
            if (denied && !/\/(?:user|users\/me\/|myself)$/.test(url)) throw fail();
            throw error;
          }
        }, url.includes('/search/issues?') ? 2200 : pace[service]),
      };
    };
    const source = (signal: AbortSignal, result?: LookHits) => sources[service](reader(signal, () => partial(result, service)));
    const problem = (error: unknown): never => {
      if (error instanceof PlaceUnread) throw error;
      // Linear can also report a limit in a successful GraphQL response.
      note(error);
      throw fail(error instanceof ServiceError || error instanceof ReadStopped ? error.waitMs : undefined);
    };
    return [{
      id: service, name, holds: service === 'plane' ? 'tasks with comments, search by titles and identifiers only'
        : service === 'github' || service === 'gitlab' ? 'issues and pull requests with comments and reviews' : 'tasks with their text and comments',
      named(words: string) {
        if (!mayRead()) return [];
        const fromCard = /^linked:github:([\w.-]+\/[\w.-]+)\//.exec(card.sourceRef ?? '')?.[1];
        const repo = deps.repository(card) || (fromCard ? 'github.com/' + fromCard : null);
        try { return source(new AbortController().signal).named(words, repo).map((key) => service + ':' + key); } catch { return []; }
      },
      async search(words: string, signal: AbortSignal): Promise<LookHits> {
        const result: LookHits = { hits: [], more: false, heldBy: null };
        const { hits } = result;
        const terms = searchWords(words);
        const seen = new Set<string>();
        try {
          for await (const entry of source(signal, result).search(words)) {
            if (!entry) {
              partial(result, service);
              continue;
            }
            if (!allows(entry, result) || seen.has(entry.key)) continue;
            const [first] = clean(entry).messages;
            if (!first) continue;
            if (hits.length === MOST_HITS) return { ...result, more: true };
            const { by, title, who, at, text } = first;
            seen.add(entry.key);
            hits.push({ key: first.id, title, by, who, at, around: wordsAround(text, terms, by) });
          }
          return result;
        } catch (error) { return problem(error); }
      },
      async open(key: string, signal: AbortSignal) {
        signal.throwIfAborted();
        if (!mayRead()) return [];
        if (!current() || refused.get(service) === account) throw fail();
        if (key.startsWith(service + ':')) key = key.slice(service.length + 1);
        const ref = account + ':' + key;
        for (const [id, row] of saved) if (row.until <= now()) saved.delete(id);
        try {
          let entry = saved.get(ref)?.entry;
          if (!entry) {
            const raw = await source(signal).open(key);
            signal.throwIfAborted();
            if (!raw || !current() || !allows(raw)) return [];
            entry = clean(raw);
            if (saved.size >= 100) saved.delete(saved.keys().next().value!);
            saved.set(ref, { entry, until: now() + 600_000 });
          }
          return allows(entry) ? entry.messages.map((row) => ({ ...row })) : [];
        } catch (error) {
          if (error instanceof Missing) return [];
          return problem(error);
        }
      },
    }];
  });
  // Settings needs only the connection list. Opening a saved key here can block even a GitHub CLI account.
  places.isConnected = () => deps.runtime.connectorStore.listConnectors().some(({ id, status }) =>
    Object.hasOwn(services, id) && (status === 'connected' || status === 'error')) ||
    (['linear', 'plane'] as const).some((id) => {
      const path = id === 'linear' ? deps.config.linearEnvFile : deps.config.planeEnvFile;
      return path && existsSync(path) && Boolean(readTrackerFileKey(deps.config, id));
    });
  return places;
}
