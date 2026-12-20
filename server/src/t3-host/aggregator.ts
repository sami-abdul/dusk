import { parseClosingBlock } from '../collectors/t3.js';
import { classifyWorkspace } from '../config.js';
import type { ActiveRunInfo, DashboardSnapshot, InboxCard, RuntimeConfig, Workstream } from '../types.js';
import { filterCardsForView, filterItemsByVisibleWorkspaces, isHostAlert } from '../contexts/service.js';
import type { T3HostAdapter } from './adapter.js';
import type { EnvironmentSource } from '@dusk/shared/types';
import type { Provider, ShellThread, StreamEvent } from './types.js';

type Pending = NonNullable<ShellThread['pendingRuntimeRequest']>;
type Thread = { row: ShellThread; requests: Map<string, Pending>; queue: Set<string> };
type Host = { adapter: T3HostAdapter; threads: Map<string, Thread>; providers: Provider[] };
const active = new Set(['running', 'starting', 'preparing', 'waiting']);
const link = (env: string, id: string) => 't3-thread://v2/' + env + '/' + id;
// A dashboard key cannot pass the local CLI's thread ID validator, even for an identical T3 ID.
export const scoped = (env: string, id: string) => '@' + env + '/' + id;

function thread(row: ShellThread, existing?: Thread): Thread {
  const requests = row.pendingRuntimeRequest ? existing?.requests ?? new Map<string, Pending>() : new Map<string, Pending>();
  if (row.pendingRuntimeRequest) requests.set(row.pendingRuntimeRequest.id, row.pendingRuntimeRequest);
  const latestVisibleMessage = row.latestVisibleMessage ?? existing?.row.latestVisibleMessage;
  return { row: { ...row, latestVisibleMessage }, requests, queue: existing?.queue ?? new Set<string>() };
}

function reduce(host: Host, event: StreamEvent) {
  if (event.type === 'catalog') { host.providers = event.providers; return; }
  if (event.type === 'snapshot') {
    host.threads = new Map(event.threads.map((row) => [row.id, thread(row, host.threads.get(row.id))]));
    return;
  }
  if (event.type === 'thread.removed') { host.threads.delete(event.threadId); return; }
  if (event.type === 'thread.updated') {
    host.threads.set(event.thread.id, thread(event.thread, host.threads.get(event.thread.id)));
    return;
  }
  const state = host.threads.get(event.threadId);
  if (!state) return;
  const { row, requests, queue } = state;
  if (event.type === 'projection') {
    requests.clear();
    for (const request of event.projection.runtimeRequests) if (request.status === 'pending') requests.set(request.id, request);
    state.queue = new Set(event.projection.runs.filter((r) => r.status === 'queued').map((r) => r.id));
    const latest = event.projection.messages.at(-1);
    if (latest && latest.updatedAt >= (row.latestVisibleMessage?.updatedAt ?? '')) row.latestVisibleMessage = latest;
  } else if (event.type === 'runtime-request.updated') {
    if (event.request.status === 'pending') requests.set(event.request.id, event.request);
    else requests.delete(event.request.id);
  } else if (event.type === 'message.updated') {
    if (event.message.updatedAt >= (row.latestVisibleMessage?.updatedAt ?? '')) {
      row.latestVisibleMessage = event.message;
      row.updatedAt = event.message.updatedAt;
    }
  } else if (event.type === 'queue.updated') queue.add(event.run.id);
  else {
    queue.delete(event.run.id);
    if (active.has(event.run.status)) {
      row.activeRunId = event.run.id;
      row.latestRunStartedAt = event.run.startedAt;
      row.status = event.run.status;
    } else if (row.activeRunId === event.run.id) {
      row.activeRunId = null;
      row.status = event.run.status;
    }
  }
}

/** The card's `metadata.environment`, as the shared `EnvironmentSource` describes it. */
function tags(adapter: T3HostAdapter): Omit<EnvironmentSource, 'threadId' | 'request' | 'signIn'> {
  const { host, status } = adapter;
  return { environmentId: host.id, environmentName: host.name, environmentKind: host.kind,
    activeRoute: host.activeRoute, stale: status !== 'online' && status !== 'compatibility', linkOut: host.linkOut };
}

function card(config: RuntimeConfig, adapter: T3HostAdapter, state?: Thread, request?: Pending): InboxCard | undefined {
  const row = state?.row;
  const latest = row?.latestVisibleMessage;
  const closing = latest?.role === 'assistant' && !latest.streaming && !request
    ? parseClosingBlock(latest.text, latest.updatedAt) : null;
  const auth = !row;
  const failed = row?.status === 'failed';
  if (row && !request && !failed && closing?.state !== 'NEEDS YOU') return;
  const summary = auth ? 'Pair ' + adapter.host.name + ' again'
    : request ? (request.kind === 'user_input' ? 'Input requested in T3' : 'Review ' + request.kind.replaceAll('_', ' ') + ' in T3')
    : closing?.items[0]?.ask ?? (failed ? 'Run failed' : 'Reply requested');
  const key = row ? scoped(adapter.host.id, row.id) : null;
  const id = key ? key + '/' + (request?.id ?? latest?.id ?? 'failed') : '@signin/' + adapter.host.id;
  const date = request?.createdAt ?? latest?.updatedAt ?? row?.updatedAt ?? adapter.host.addedAt;
  const priority = auth || failed ? 'urgent' : 'high';
  return {
    ...tags(adapter), id, fingerprint: id, threadId: key, threadTitle: row?.title ?? null,
    threadLink: row ? link(adapter.host.id, row.id) : null,
    source: 't3', sourceRef: id, sender: adapter.host.name, channel: 'T3 Thread',
    kind: auth ? 'auth_grant' : failed ? 'failed_run' : 'decision',
    title: row?.title ?? summary, summary, body: request ? summary : latest?.text ?? summary,
    workspace: classifyWorkspace(config, row?.title ?? ''), priority, basePriority: priority,
    score: priority === 'urgent' ? 116 : 85, status: 'open', recommendedDefault: null, defaultDeadlinePkt: null,
    reversibleDefault: false, items: closing?.items ?? [], askCreatedAt: date, updatedAt: date,
    buriedTurns: 0, appliedRuleIds: [], snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    metadata: { environment: { ...tags(adapter), threadId: row?.id, request: Boolean(request), signIn: auth } },
  };
}

/** Reads never await network I/O. Each socket publishes independently, including during recovery. */
export class EnvironmentAggregator {
  private hosts = new Map<string, Host>();
  constructor(private readonly config: RuntimeConfig) {}

  attach(adapter: T3HostAdapter) {
    const prior = this.hosts.get(adapter.host.id);
    this.hosts.set(adapter.host.id, { adapter, threads: prior?.threads ?? new Map(), providers: prior?.providers ?? [] });
  }
  remove(id: string) { this.hosts.delete(id); }
  update(id: string, event: StreamEvent) {
    const host = this.hosts.get(id);
    if (host) reduce(host, event);
  }
  lookup(id: string, threadId: string) { return this.hosts.get(id)?.threads.get(threadId); }

  feed() {
    const cards: InboxCard[] = [];
    const workstreams: Workstream[] = [];
    const activeRunsByThread: Record<string, ActiveRunInfo> = {};
    const enabled = [...this.hosts.values()].filter(({ adapter }) => adapter.host.enabled);
    const providers = enabled.flatMap(({ adapter, providers }) => providers.map((p) => ({ ...p, ...tags(adapter) })));
    const threads = enabled.flatMap(({ adapter, threads }) => {
      const info = tags(adapter);
      if (adapter.status === 'sign_in') cards.push(card(this.config, adapter)!);
      return [...threads.values()].map((state) => {
        const row = state.row;
        const threadId = scoped(info.environmentId, row.id);
        const threadLink = link(info.environmentId, row.id);
        const source = { ...info, threadLink, nativeThreadId: row.id };
        const requests = [...state.requests.values()].map((r) => ({ ...r, ...source }));
        const open = (requests.length ? requests : [undefined]).flatMap((request) => {
          const c = card(this.config, adapter, state, request);
          return c && !(row.snoozedUntil && Date.parse(row.snoozedUntil) > Date.now()) ? [c] : [];
        });
        cards.push(...open);
        const activeRun = row.activeRunId && active.has(row.status) ? {
          ...source, runId: row.activeRunId, status: row.status === 'running' || row.status === 'waiting'
            ? 'running' as const : 'starting' as const,
          startedAt: row.latestRunStartedAt ?? row.updatedAt, provider: row.providerInstanceId,
        } : null;
        if (activeRun) activeRunsByThread[threadId] = activeRun;
        workstreams.push({
          ...source, id: threadId, threadId, title: row.title, workspace: classifyWorkspace(this.config, row.title),
          status: open.length ? 'needs_you' : activeRun || state.queue.size || row.status === 'queued' ? 'running'
            : row.status === 'failed' ? 'failed' : 'idle',
          activeProvider: row.providerInstanceId, activeModel: row.modelSelection.model, lane: 'unknown',
          blockedOnMeCount: open.length, blockedOnMeSummary: open.map((c) => c.summary),
          waitingOnOthersCount: 0, waitingOnOthersSummary: [], runningSummary: state.queue.size ? [state.queue.size + ' queued'] : [],
          runningWorkersCount: row.runningSubagentCount ?? 0, activeRun, hasActiveRun: Boolean(activeRun),
          itemCount: row.itemCount ?? 0, compactionRisk: false, openPrs: [], lastActivityAt: row.updatedAt,
        });
        return { ...source, threadId: row.id, title: row.title, status: row.status, requests, activeRun,
          queuedRuns: [...state.queue], latestMessage: row.latestVisibleMessage };
      });
    });
    return { cards, workstreams, threads, activeRunsByThread, providers,
      requests: threads.flatMap((t) => t.requests), activeRuns: Object.values(activeRunsByThread),
      subscriptions: providers.map(({ models, ...p }) => p),
      environments: enabled.map(({ adapter }) => ({ ...tags(adapter), status: adapter.status })) };
  }

  /**
   * Adds what every machine reports to a snapshot of the local store. `base` already leaves hidden
   * workspaces out, so the live rows leave them out too. Otherwise a hidden thread would pass for one
   * the store has not read yet, and come straight back.
   */
  merge(base: DashboardSnapshot, hiddenWorkspaceIds: ReadonlySet<string>): DashboardSnapshot {
    if (!this.hosts.size) return base;
    const localId = this.config.t3EnvironmentId;
    const local = this.hosts.get(localId)?.adapter;
    const active = local?.host.enabled ?? true;
    const localTags = local ? tags(local) : {
      environmentId: localId, environmentName: 'This device', environmentKind: 'desktop', activeRoute: 'local', stale: false,
    };
    const localMeta = (id: string) => ({ ...localTags, threadLink: link(localId, id) });
    const cards = base.cards.flatMap((c) => c.threadId && c.source !== 'health'
      ? active ? [{ ...c, ...localMeta(c.threadId) }] : [] : [c]);
    const feed = this.feed();
    const liveCards = filterCardsForView(feed.cards, hiddenWorkspaceIds, base.workspaces[0]?.id);
    const liveStreams = filterItemsByVisibleWorkspaces(feed.workstreams, hiddenWorkspaceIds);
    const byId = new Map(liveStreams.map((w) => [w.threadId, w]));
    const activeRunsByThread: Record<string, ActiveRunInfo> = Object.fromEntries(
      liveStreams.flatMap((w) => w.activeRun ? [[w.threadId, w.activeRun]] : []));
    if (active) {
      for (const [id, run] of Object.entries(base.activeRunsByThread ?? {})) {
        activeRunsByThread[id] = { ...run, ...localMeta(id) };
      }
    }
    const workstreams = active ? base.workstreams.map((w) => {
      const key = scoped(localId, w.threadId);
      const current = byId.get(key);
      const original = { ...w, ...localMeta(w.threadId) };
      if (!current || local?.status !== 'online') return original;
      // Existing local IDs carry audit receipts and workspace settings. Overlay live data in place.
      delete activeRunsByThread[key];
      if (current.activeRun) activeRunsByThread[w.threadId] = current.activeRun;
      else delete activeRunsByThread[w.threadId];
      return {
        ...original, activeRun: current.activeRun, hasActiveRun: current.hasActiveRun,
        activeModel: current.activeModel, activeProvider: current.activeProvider, lastActivityAt: current.lastActivityAt,
        status: w.blockedOnMeCount ? w.status : current.status,
      };
    }) : [];
    const localCards = new Set(cards.filter((c) => c.status === 'open').map((c) => c.threadId));
    const localStreams = new Set(workstreams.map((w) => w.threadId));
    const duplicate = (key: string, seen: Set<string | null>) => key.startsWith('@' + localId + '/') &&
      seen.has(key.slice(localId.length + 2));
    const added = liveCards.filter((c) => !c.threadId || !duplicate(c.threadId, localCards));
    const streams = liveStreams.filter((w) => !duplicate(w.threadId, localStreams));
    const open = [...cards, ...added].filter((c) => c.status === 'open');
    const counts = { ...base.counts, needsYou: open.length, urgent: open.filter((c) => c.priority === 'urgent').length,
      buried: open.filter((c) => c.buriedTurns > 0).length };
    // The store counted this machine's asks, hidden ones too. Only the feed has the other machines'.
    const asks = feed.cards.filter((c) => c.threadId && !c.threadId.startsWith('@' + localId + '/') && !isHostAlert(c));
    const contextVisibility = base.contextVisibility && {
      ...base.contextVisibility,
      contexts: base.contextVisibility.contexts.map((context) => ({
        ...context,
        activeItemCount: context.activeItemCount + asks.filter((c) => context.workspaceIds.includes(c.workspace)).length,
      })),
    };
    const result = {
      ...base, counts, contextVisibility, cards: [...cards, ...added], workstreams: [...workstreams, ...streams],
      activeRunsByThread,
      environments: feed.environments, environmentProviders: feed.providers, environmentSubscriptions: feed.subscriptions,
    };
    return result;
  }
}
