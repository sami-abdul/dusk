import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dispatchToT3Thread } from '../actions/t3-dispatch.js';
import { getT3DbChangeSignature } from '../collectors/t3.js';
import type { Store } from '../db.js';
import type { SyncEngine } from '../sync.js';
import type { RuntimeConfig } from '../types.js';
import { T3HostAdapter, discoverLocal, localCredential } from './adapter.js';
import { EnvironmentAggregator, scoped } from './aggregator.js';
import { EnvironmentAskStore, failedRunOf } from './asks.js';
import { ConnectLogin } from './connect.js';
import { EnvironmentStore } from './store.js';
import { describe, directTarget, exchange, verifySession } from './transport.js';
import { HostError, dispatchPayload, environment, environmentId, pairRequest, patchRequest, routeOrder,
  threadId, type AuthSession, type Environment, type PairRequest, type Route, type StreamEvent } from './types.js';

type Dependencies = {
  config: RuntimeConfig;
  dbPath: string;
  store: Store;
  sync: SyncEngine;
  disableTimer?: boolean;
  listening?: () => boolean;
};

export function registerEnvironmentRoutes(app: FastifyInstance, deps: Dependencies) {
  const { config, sync } = deps;
  const sessions = new EnvironmentStore(deps.store.db, deps.dbPath);
  const hosts = new Map<string, T3HostAdapter>();
  const asks = new EnvironmentAskStore(deps.store.db);
  const aggregate = new EnvironmentAggregator(config, asks);
  const login = new ConnectLogin();
  const sending = new Set<string>();
  const closing = new AbortController();
  const signal = (ms = 8000) => AbortSignal.any([closing.signal, AbortSignal.timeout(ms)]);
  sync.environmentFeed = (base, hiddenWorkspaceIds) => aggregate.merge(base, hiddenWorkspaceIds);
  // Paired machines' asks alert like stored cards, through the same filter for hidden contexts.
  sync.environmentPushCards = () => aggregate.pushable();
  sync.environmentThreadWorkspace = (key) => aggregate.workspaceOf(key);
  aggregate.onOpened = (card) => sync.notifyCards([card]);

  let flush: NodeJS.Timeout | undefined;
  const changed = new Set<string>();
  function publish(id: string, event?: StreamEvent) {
    // The browser never saw a thread this inbox never held, such as an agent's child thread that
    // the stream filter dropped, so news of its removal is not passed on.
    const unknown = event?.type === 'thread.removed' && !aggregate.lookup(id, event.threadId);
    if (event) aggregate.update(id, event);
    if (deps.listening && !deps.listening()) return;
    if (event && 'threadId' in event && !unknown) changed.add(scoped(id, event.threadId));
    else if (event?.type === 'thread.updated') changed.add(scoped(id, event.thread.id));
    flush ??= setTimeout(() => {
      flush = undefined;
      sync.emitSnapshot();
      if (changed.size) {
        sync.emitTimelineUpdated({ threadIds: [...changed], dbChanged: false, updatedAt: new Date().toISOString() });
        changed.clear();
      }
    }, 80).unref();
  }

  function attach(host: Environment) {
    hosts.get(host.id)?.stop();
    const adapter = new T3HostAdapter(host, config, sessions, (event) => publish(host.id, event));
    hosts.set(host.id, adapter);
    aggregate.attach(adapter);
    return adapter;
  }

  function get(params: unknown) {
    const { id } = z.object({ id: environmentId }).parse(params);
    const adapter = hosts.get(id);
    if (!adapter) throw new HostError('Machine not found.', 404);
    return adapter;
  }

  function list() {
    const environments = [...hosts.values()].map((adapter) => adapter.publicView());
    const links = environments.flatMap((host) => host.routes.map((route) => ({
      environmentId: host.id, route: route.kind, active: route.kind === host.activeRoute, health: route.health,
    })));
    return {
      environments, links, connectAvailable: login.available,
      summary: {
        total: hosts.size, links: links.length,
        online: environments.filter((e) => e.status === 'online' || e.status === 'compatibility').length,
        degraded: environments.filter((e) => e.status === 'degraded' || e.status === 'sign_in').length,
        disabled: environments.filter((e) => !e.enabled).length,
      },
    };
  }

  async function discover(abort: AbortSignal) {
    try { return await discoverLocal(config, abort); }
    catch (error) {
      if (error instanceof HostError && (error.status === 409 || error.status === 403)) throw error;
      if (getT3DbChangeSignature(config)) return null;
      throw new HostError('Start T3 on this device and try again.', 404);
    }
  }

  async function pair(input: PairRequest) {
    const abort = signal(15_000);
    const start = performance.now();
    const local = input.mode === 'local' ? await discover(abort) : undefined;
    const credentials = input.mode === 'connect' ? await login.bootstrap(input.flowId, input.environmentId, abort)
      : input.mode === 'direct' ? directTarget(input, config.allowInsecureLan) : undefined;
    const to = credentials?.target ?? (input.mode === 'local' && !input.compatibility ? local?.target : undefined);
    const kind = to?.kind ?? 'local';
    const info = credentials ? await describe(credentials.target, abort, input.environmentId) : local?.info;
    const id = info?.environmentId ?? config.t3EnvironmentId;
    if (input.environmentId && input.environmentId !== id) throw new HostError('Check the selected machine.', 409);
    if (kind !== 'local' && id === config.t3EnvironmentId && !hosts.get(id)?.host.routes.some((r) => r.kind === 'local')) {
      throw new HostError('Pair this device locally before adding a network route.', 409);
    }
    if (!to && !getT3DbChangeSignature(config)) throw new HostError('Local history is unavailable.', 404);
    let session: AuthSession | null = null;
    if (to) {
      const credential = credentials?.credential ?? await localCredential(config, abort);
      const key = credentials && 'key' in credentials && typeof credentials.key === 'string' ? credentials.key : undefined;
      session = await exchange(to, credential, abort, key);
      session.scopes = await verifySession(to, session, abort);
    }
    abort.throwIfAborted();
    // Read after I/O so simultaneous pairings of the same host cannot lose each other's routes.
    const prior = hosts.get(id)?.host;
    const now = new Date().toISOString();
    const route: Route = {
      kind, origin: to?.origin ?? null, health: 'healthy', successes: 1, checkedAt: now,
      lastSuccessAt: now, latencyMs: to ? Math.round(performance.now() - start) : null,
      mode: to ? 'rpc' : 'compatibility',
    };
    const routes = [...(prior?.routes ?? []).filter((r) => r.kind !== kind), route]
      .sort((a, b) => routeOrder.indexOf(a.kind) - routeOrder.indexOf(b.kind));
    const host = environment.parse({
      id, routes, name: input.name ?? prior?.name ?? info?.label ?? 'This device',
      kind: input.kind ?? prior?.kind ?? (kind === 'local' || info?.platform.machine === 'desktop' ? 'desktop' : 'server'),
      enabled: prior?.enabled ?? true, localFallback: !to || (prior?.localFallback ?? false),
      addedAt: prior?.addedAt ?? now, t3Version: info?.serverVersion ?? prior?.t3Version ?? null,
      linkOut: prior?.linkOut ?? 'app', preferredRoute: prior?.preferredRoute ?? null,
      activeRoute: prior?.activeRoute ?? null, switchedAt: prior?.switchedAt ?? 0,
    });
    sessions.pair(host, kind, session);
    if (input.mode === 'connect') login.finish(input.flowId);
    const adapter = attach(host);
    adapter.manager.select(true);
    return { environment: adapter.publicView() };
  }

  const refresh = () => Promise.allSettled([...hosts.values()].map((a) => a.manager.refresh()));
  for (const host of sessions.list()) {
    // Persist the measurements, but never trust a previous process's successful probe.
    host.activeRoute = null;
    for (const route of host.routes) { route.health = 'unknown'; route.successes = 0; }
    attach(host);
  }
  void refresh();
  asks.prune();
  const interval = deps.disableTimer ? undefined : setInterval(() => {
    login.prune();
    void refresh();
  }, 15_000).unref();
  const pruning = deps.disableTimer ? undefined : setInterval(() => asks.prune(), 3_600_000).unref();
  app.addHook('preClose', async () => {
    closing.abort();
    clearTimeout(flush);
    clearInterval(interval);
    clearInterval(pruning);
    login.clear();
    for (const adapter of hosts.values()) adapter.stop();
  });

  app.register(async (api) => {
    api.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'private, no-store'); });
    api.setErrorHandler((error, _req, reply) => {
      if (error instanceof HostError) return reply.code(error.status).send({ error: error.message });
      if (error instanceof z.ZodError || error instanceof TypeError || (error as { statusCode?: number }).statusCode === 400) {
        return reply.code(400).send({ error: 'Check the T3 address, pairing details and machine identity.' });
      }
      return reply.code(502).send({ error: 'Could not reach T3. Check the route and try again.' });
    });
    api.get('/', async () => list());
    api.get('/feed', async () => aggregate.publicFeed(sync.hiddenWorkspaceIds()));
    api.post('/discover-local', async () => {
      const result = await discover(signal(3500));
      return { detected: true, environmentId: result?.info.environmentId ?? config.t3EnvironmentId,
        name: result?.info.label ?? 'This device', mode: result ? 'rpc' : 'compatibility' };
    });
    api.post('/connect/start', async () => login.start(signal()));
    api.post('/connect/poll', async (req) => login.poll(z.object({ flowId: z.string().uuid() }).parse(req.body).flowId, signal()));
    api.post('/pair', async (req) => {
      const input = pairRequest.parse(req.body);
      if (input.mode === 'direct') {
        const { target } = directTarget(input, config.allowInsecureLan);
        if (target.kind === 'local') {
          const local = await discover(signal(3500));
          if (!local || target.origin.replace('://localhost', '://127.0.0.1') !== local.target.origin) {
            throw new HostError('Use the T3 address detected on this device.');
          }
          input.environmentId ??= local.info.environmentId;
        }
      }
      return pair(input);
    });
    api.patch('/:id', async (req) => {
      const adapter = get(req.params);
      adapter.patch(patchRequest.parse(req.body));
      return { environment: adapter.publicView() };
    });
    api.delete('/:id', async (req) => {
      const adapter = get(req.params);
      const id = adapter.host.id;
      sessions.forget(id);
      adapter.stop();
      hosts.delete(id);
      aggregate.remove(id);
      publish(id);
      return { disconnected: true };
    });
    api.post('/probe-all', async () => { await refresh(); return list(); });
    api.post('/:id/probe', async (req) => {
      const adapter = get(req.params);
      await adapter.manager.refresh();
      return { environment: adapter.publicView() };
    });
    api.post('/:id/test-dispatch', async (req) => get(req.params).check());
    api.get('/:id/threads/:threadId/messages', async (req) => {
      const adapter = get(req.params);
      const params = z.object({ threadId }).parse(req.params);
      if (!adapter.host.enabled || !aggregate.lookup(adapter.host.id, params.threadId)) throw new HostError('Thread unavailable.', 404);
      const messages = await adapter.timeline(params.threadId);
      return { messages: messages.slice(-20).map((m) => ({ ...m, createdAt: 'updatedAt' in m ? m.createdAt ?? m.updatedAt : m.createdAt })) };
    });
    api.post('/:id/reply', async (req) => {
      const adapter = get(req.params);
      const { cardId, ...data } = dispatchPayload.extend({ cardId: z.string().max(1400) }).parse(req.body);
      const key = scoped(adapter.host.id, data.threadId);
      const state = aggregate.lookup(adapter.host.id, data.threadId);
      // The same stored, reconciled asks the inbox shows: a card this device already holds in any
      // state, a closed ask or another thread's card cannot carry a reply.
      const ask = data.environmentId === adapter.host.id ? aggregate.replyTarget(adapter.host.id, data.threadId, cardId) : null;
      if (!ask || !state || state.requests.size) {
        throw new HostError('The request changed. Refresh the thread.', 409);
      }
      const reservation = 'environment-reply:' + data.requestId;
      if (sending.has(key) || !deps.store.reserveClientRequest(reservation)) {
        throw new HostError('Check T3 for the previous reply.', 409);
      }
      sending.add(key);
      try {
        const result = await adapter.dispatch(data, {
          ...ask, content: { runId: failedRunOf(ask), runStartedAt: ask.content.runStartedAt ?? null },
        });
        deps.store.finishClientRequest(reservation, 'confirmed');
        aggregate.answered(ask.id);
        publish(adapter.host.id);
        return { ok: true, ...result };
      } catch (error) {
        deps.store.finishClientRequest(reservation, 'uncertain');
        throw error;
      } finally {
        sending.delete(key);
      }
    });
  }, { prefix: '/api/environments' });

  // Keep the existing receipt, stale-ask and duplicate protections for upgraded local cards.
  return {
    /** Paired machines' live thread lists, for setup's import preview. */
    threadLists: () => aggregate.threadLists(),
    async localReply(id: string, text: string): ReturnType<typeof dispatchToT3Thread> {
      const adapter = hosts.get(config.t3EnvironmentId);
      if (!adapter || adapter.status === 'compatibility') return dispatchToT3Thread(config, id, text);
      if (adapter.status !== 'online' || !aggregate.lookup(adapter.host.id, id)) {
        return { ok: false, stdout: '', stderr: 'The local T3 thread is unavailable.', failedBeforeDelivery: true };
      }
      try {
        const result = await adapter.dispatch({
          threadId: id, text, environmentId: adapter.host.id, requestId: randomUUID(), confirmed: true,
        });
        return { ok: true, stdout: JSON.stringify(result), stderr: '' };
      } catch (error) {
        return { ok: false, stdout: '', stderr: error instanceof HostError ? error.message : 'Check the thread before retrying.' };
      }
    },
  };
}
