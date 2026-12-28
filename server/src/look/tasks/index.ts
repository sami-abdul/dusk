import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { existsSync } from 'node:fs';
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
import { clean, type Entry, type Reader, type Service } from './source.js';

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

function allowed(deps: Deps, service: Service, card: InboxCard, entry: Entry): boolean {
  const list = deps.filing();
  const hidden = deps.hidden();
  const contexts = listContexts(deps.config.workspaces);
  const groupOf = (id: string) => contexts.find((one) => one.workspaceIds.includes(id))?.id ?? id;
  const own = card.groupId ?? groupOf(card.workspace);
  const visible = (id: string) => !hidden.has(id) && !list.groups.some((one) => one.id === id && one.hidden);
  if (!visible(own)) return false;
  const group = entry.repository ? list.groupOfPlace({ kind: 'repository', key: entry.repository })
    : entry.task && (service === 'linear' || service === 'plane') ? list.groupOfPlace({
      kind: 'task', tracker: service, key: entry.task, project: entry.project,
    }) : null;
  if (group === undefined || (group && (group !== own || !visible(group)))) return false;
  const route = deps.runtime.connectorStore.getWorkspaceRoute(service);
  return route.mode !== 'selected' || !route.workspaceIds.length || route.workspaceIds.some((ws) => groupOf(ws) === own);
}

const stamp = (c: LinkedCredential) => createHash('sha256').update(JSON.stringify(c)).digest('hex');
class Missing extends Error {}

/** One queue per account, shared between looks. The inbox can start a read at any time. */
export function taskPlaces(deps: Deps): PlacesFor {
  const credentials = deps.credentials ?? connectorCredentialSource(deps.runtime);
  const now = deps.now ?? Date.now;
  const next = new Map<Service, number>();
  const refused = new Map<Service, string>();
  const queue = new Map<Service, Promise<void>>();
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
    const allows = (entry: Entry) => allowed(deps, service, card, entry);
    const fail = (ms?: number) => new PlaceUnread(name + ' could not be read.', ms);
    const note = (error: unknown) => {
      if (!(error instanceof ReadStopped || error instanceof ServiceError)) return;
      if (error.waitMs) next.set(service, now() + error.waitMs);
      const rejected = error instanceof ReadStopped ? error.kind === 'refused' : ['signed_out', 'refused'].includes(error.problem);
      if (rejected && current() && refused.get(service) !== account) {
        refused.set(service, account);
        deps.refused(service, c.generation);
      }
    };
    const session = c.via === 'sign_in' && isSignInServiceId(service) ? deps.runtime.signIn.sessions.account(service) : null;
    const tool = session && deps.runtime.signIn.sessions.reader(session.service, session.generation);

    const reader = (signal: AbortSignal): Reader => {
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
        credential: c, allows, facts: session?.signIn.facts ?? {},
        ...(c.via === 'sign_in' && { tool: async (method, args) => {
          if (!session || !tool || session.generation !== c.generation || !isReadingCall(SIGN_IN_SERVICES[session.service], method, args)) throw fail();
          return run(() => tool(method, args));
        } }),
        get: (url, headers, body) => run(async () => {
          if (c.via === 'sign_in') throw fail();
          const cli = c.via === 'gh_cli';
          const github = 'https://api.github.com/';
          if (cli && (!url.startsWith(github) || body)) throw fail();
          const response = cli ? await (deps.ghApi ?? runGhApi)(url.slice(github.length), signal)
            : await (deps.http ?? fetchLinkedHttp)({ url, headers, method: body ? 'POST' : 'GET', body, signal });
          if (response?.status === 404 && /\/(?:issues|merge_requests)\/\d+$|\/work-items\/[\w-]+\/\?expand=project$/.test(url)) throw new Missing();
          return (await ask(async () => response)).body;
        }, url.includes('/search/issues?') ? 2200 : pace[service]),
      };
    };
    const source = (signal: AbortSignal) => sources[service](reader(signal));
    const problem = (error: unknown): never => {
      if (error instanceof PlaceUnread) throw error;
      // Linear can also report a limit in a successful GraphQL response.
      note(error);
      throw fail(error instanceof ServiceError || error instanceof ReadStopped ? error.waitMs : undefined);
    };
    return [{
      id: service, name, holds: service === 'github' || service === 'gitlab' ? 'issues and pull requests with comments and reviews' : 'tasks with their text and comments',
      named(words: string) {
        const fromCard = /^linked:github:([\w.-]+\/[\w.-]+)\//.exec(card.sourceRef ?? '')?.[1];
        const repo = deps.repository(card) || (fromCard ? 'github.com/' + fromCard : null);
        try { return source(new AbortController().signal).named(words, repo); } catch { return []; }
      },
      async search(words: string, signal: AbortSignal): Promise<LookHits> {
        const hits: LookHits['hits'] = [];
        const terms = searchWords(words);
        const seen = new Set<string>();
        try {
          for await (const entry of source(signal).search(words)) {
            if (!allows(entry) || seen.has(entry.key)) continue;
            const [first] = clean(entry).messages;
            if (!first) continue;
            if (hits.length === MOST_HITS) return { hits, more: true, heldBy: null };
            const { by, title, who, at, text } = first;
            seen.add(entry.key);
            hits.push({ key: entry.key, title, by, who, at, around: wordsAround(text, terms, by) });
          }
          return { hits, more: false, heldBy: null };
        } catch (error) { return problem(error); }
      },
      async open(key: string, signal: AbortSignal) {
        signal.throwIfAborted();
        if (!current() || refused.get(service) === account) throw fail();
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
