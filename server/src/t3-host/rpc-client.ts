import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { z } from 'zod';
import { parseProviderLimits, type T3ProviderLimits } from './provider-limits.js';
import { safeLookup, socketUrl, type Target } from './transport.js';
import {
  AuthError, HostError, UnknownOutcome, dispatchPayload, message, projection, provider, run, runtimeRequest, shellThread,
  threadId, type AuthSession, type Dispatch, type ShellThread, type StreamEvent,
} from './types.js';

interface Options {
  environmentId: string;
  target: Target;
  session: AuthSession;
  onEvent(event: StreamEvent): void;
  onChange(connected: boolean, authRejected?: boolean): void;
  /** Whether a thread may raise cards. Agent-made threads, forks and excluded titles stay out. */
  accepts(thread: ShellThread): boolean;
  onDiscovery?(hints: { kind: 'lan' | 'tailnet'; httpBaseUrl: string }[]): void;
  heartbeatMs?: number;
}
const envelope = z.object({
  _tag: z.string(), requestId: z.string().optional(), values: z.array(z.unknown()).optional(),
  exit: z.object({ _tag: z.string(), value: z.unknown() }).optional(),
});
const shell = z.object({
  kind: z.string(), location: z.string().optional(), threadId: threadId.optional(),
  thread: z.unknown(), snapshot: z.object({ threads: z.array(z.unknown()) }).optional(),
});
const config = z.object({
  environment: z.object({ environmentId: z.string() }).optional(),
  providers: z.array(z.unknown()),
  directEndpoints: z.array(z.object({ kind: z.enum(['lan', 'tailnet']), httpBaseUrl: z.string() })).optional(),
});
const detail = z.object({
  kind: z.string(), projection: projection.optional(),
  event: z.object({ type: z.string(), payload: z.unknown() }).optional(),
});
const offline = () => new HostError('The T3 connection closed. Check the thread before retrying.', 503);
// `peerLinks.list` adds addresses and a status to what `peerLinks.names` gives. Access, dates and
// errors are not read.
const peerLink = z.object({
  environmentId: z.string().max(200), label: z.string().max(400),
  urls: z.array(z.string().max(2048)).max(32).optional(), status: z.string().max(40).optional(),
});
const LINK_STATUSES = ['reachable', 'unreachable', 'expired'] as const;
// `tools.agentMcpServers`: the MCP servers T3 found in the user's agent apps. Only the name, the
// transport's type and address and the agents in `sources` are read; env, headers and values are not.
const agentMcpServer = z.object({
  name: z.string().max(200),
  transport: z.object({ type: z.string().max(20).optional(), url: z.string().max(2048).optional() }).passthrough().optional(),
  sources: z.array(z.object({ agent: z.string().max(80).optional(), driver: z.string().max(80).optional() }).passthrough()).max(50).optional(),
}).passthrough();

/** An MCP server an agent app uses, as T3 reported it, with nothing but names and an address host. */
export interface AgentMcpServer {
  name: string;
  host: string | null;
  agents: string[];
}

/** An environment the server links to, as it reported it. The adapter checks the fields before use. */
export interface PeerLink {
  environmentId: string;
  label: string;
  urls: string[];
  status: (typeof LINK_STATUSES)[number] | 'unknown';
}

export function reconnectDelay(attempt: number, random = Math.random) {
  return Math.floor(Math.min(30_000, 400 * 2 ** Math.min(attempt, 8)) * (0.75 + random() * 0.25));
}

/** T3 protocol 2 uses Effect RPC JSON frames. Stream chunks require explicit acknowledgement. */
export class RpcClient {
  private socket?: WebSocket;
  private controller?: AbortController;
  private retry?: NodeJS.Timeout;
  private heartbeat?: NodeJS.Timeout;
  private startup?: NodeJS.Timeout;
  private attempt = 0;
  private stopped = true;
  private seq = 0;
  private pong = true;
  private shellReady = false;
  private configReady = false;
  private streams = new Map<string, (raw: unknown) => void>();
  private watching = new Map<string, string>();
  private hydration = new Map<string, ShellThread>();
  private reading = new Map<string, ShellThread>();
  /** Threads updated while a read of them was in flight: that read is older news and is dropped. */
  private outdated = new Set<string>();
  private requests = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
  /** The server refused `peerLinks.list` on this socket, so only names are asked for. */
  private linkListRefused = false;

  constructor(private readonly options: Options) {}
  get ready() { return this.shellReady && this.configReady && this.socket?.readyState === WebSocket.OPEN; }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.reset();
  }

  private reset() {
    this.controller?.abort();
    this.controller = undefined;
    clearInterval(this.heartbeat);
    clearTimeout(this.startup);
    const old = this.socket;
    this.socket = undefined;
    old?.terminate();
    this.shellReady = this.configReady = false;
    this.streams.clear();
    this.watching.clear();
    this.hydration.clear();
    this.reading.clear();
    this.outdated.clear();
    this.linkListRefused = false;
    for (const pending of this.requests.values()) pending.reject(offline());
    this.requests.clear();
  }

  private disconnected(auth = false) {
    if (this.stopped || !this.controller) return;
    this.reset();
    this.options.onChange(false, auth);
    if (!this.stopped && !auth) {
      this.retry = setTimeout(() => void this.connect(), reconnectDelay(this.attempt++)).unref();
    }
  }

  private async connect() {
    const controller = this.controller = new AbortController();
    const { target, environmentId, session, heartbeatMs = 12_000 } = this.options;
    try {
      const url = await socketUrl(target, session,
        AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]), environmentId);
      if (controller.signal.aborted) return;
      const socket = this.socket = new WebSocket(url, {
        handshakeTimeout: 6000, maxPayload: 32 * 1024 * 1024, perMessageDeflate: false,
        followRedirects: false, lookup: safeLookup(target.kind), family: 4,
      });
      const lost = () => { if (socket === this.socket) this.disconnected(); };
      socket.on('error', lost);
      socket.on('close', lost);
      socket.on('open', () => {
        if (socket !== this.socket) return;
        this.startup = setTimeout(lost, 12000).unref();
        this.pong = true;
        this.heartbeat = setInterval(() => {
          if (!this.pong) return lost();
          this.pong = false;
          this.send({ _tag: 'Ping' });
        }, heartbeatMs).unref();
        this.subscribe('orchestration.subscribeShell', {}, (data) => this.shell(data));
        this.subscribe('subscribeServerConfig', { omitKeybindings: true, workspaceSnapshotsOnDemand: true },
          (data) => this.catalog(data));
      });
      socket.on('message', (data) => {
        if (socket !== this.socket) return;
        try { this.receive(envelope.parse(JSON.parse(data.toString()))); }
        catch { lost(); }
      });
    } catch (error) {
      if (!controller.signal.aborted) this.disconnected(error instanceof AuthError);
    }
  }

  private send(frame: object) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  private subscribe(tag: string, payload: object, receive: (data: unknown) => void) {
    const id = String(++this.seq);
    this.streams.set(id, receive);
    this.send({ _tag: 'Request', id, tag, payload, headers: [] });
    return id;
  }

  private receive(frame: z.infer<typeof envelope>) {
    if (frame._tag === 'Pong') { this.pong = true; return; }
    if (frame._tag === 'Defect') return this.disconnected();
    const id = frame.requestId;
    if (!id) return;
    if (frame._tag === 'Chunk') {
      const wasReady = this.ready;
      for (const value of frame.values ?? []) this.streams.get(id)?.(value);
      this.send({ _tag: 'Ack', requestId: id });
      if (!wasReady && this.ready) {
        clearTimeout(this.startup);
        this.attempt = 0;
        this.options.onChange(true);
      }
      this.readIdleThreads();
    } else if (frame._tag === 'Exit') {
      const request = this.requests.get(id);
      if (request) {
        this.requests.delete(id);
        if (frame.exit?._tag === 'Success') request.resolve(frame.exit.value);
        else request.reject(new HostError('T3 refused the request.', 502));
      } else if (this.streams.delete(id)) {
        const watch = [...this.watching].find(([, requestId]) => requestId === id);
        if (!watch) return this.disconnected();
        this.watching.delete(watch[0]);
      }
    }
  }

  private call(tag: string, payload: object, { interrupt = true } = {}): Promise<unknown> {
    if (!this.ready) return Promise.reject(offline());
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        if (interrupt) this.send({ _tag: 'Interrupt', requestId: id, interruptors: [] });
        reject(offline());
      }, 8000).unref();
      this.requests.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.send({ _tag: 'Request', id, tag, payload, headers: [] });
    });
  }

  private catalog(raw: unknown) {
    const event = z.object({ type: z.string(), config: z.unknown(), payload: z.unknown() }).parse(raw);
    if (event.type !== 'snapshot' && event.type !== 'providerStatuses') return;
    const data = config.parse(event.type === 'snapshot' ? event.config : event.payload);
    if (data.environment && data.environment.environmentId !== this.options.environmentId) throw offline();
    if (event.type === 'snapshot') this.configReady = true;
    this.options.onEvent({ type: 'catalog', providers: data.providers.flatMap((p) => {
      const parsed = provider.safeParse(p);
      return parsed.success ? [parsed.data] : [];
    }) });
    if (data.directEndpoints) this.options.onDiscovery?.(data.directEndpoints);
  }

  private shell(raw: unknown) {
    const item = shell.parse(raw);
    const accept = (value: unknown) => {
      const t = shellThread.safeParse(value);
      return t.success && !t.data.archivedAt && !t.data.settledAt && !t.data.deletedAt && this.options.accepts(t.data)
        ? [t.data] : [];
    };
    if (item.kind === 'snapshot' && item.snapshot) {
      const threads = item.snapshot.threads.flatMap(accept);
      this.shellReady = true;
      this.options.onEvent({ type: 'snapshot', threads });
      for (const id of this.watching.keys()) this.watch(id, false);
      this.hydration.clear();
      this.reading.clear();
      this.outdated.clear();
      for (const t of threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) this.track(t);
    } else if (item.kind === 'thread.updated') {
      const [t] = accept(item.thread);
      if (t && item.location !== 'archive') {
        this.options.onEvent({ type: 'thread.updated', thread: t });
        this.track(t);
      } else {
        const key = z.object({ id: threadId }).safeParse(item.thread);
        if (key.success) this.remove(key.data.id);
      }
    } else if (item.kind === 'thread.removed' && item.threadId) this.remove(item.threadId);
  }

  private remove(id: string) {
    this.hydration.delete(id);
    this.reading.delete(id);
    this.outdated.delete(id);
    this.watch(id, false);
    this.options.onEvent({ type: 'thread.removed', threadId: id });
  }

  private track(t: ShellThread) {
    if (this.reading.has(t.id)) this.outdated.add(t.id);
    const live = Boolean(t.activeRunId || t.pendingRuntimeRequest || t.status === 'queued');
    this.watch(t.id, live);
    if (!live && !t.latestVisibleMessage) this.hydration.set(t.id, t);
    else this.hydration.delete(t.id);
  }

  // T3 deliberately omits message bodies from shell snapshots, even for completed runs.
  // Fetch bounded windows independently of the live subscriptions. Ignore superseded reads.
  private readIdleThreads() {
    if (!this.ready) return;
    for (const [id, row] of this.hydration) {
      if (this.reading.size >= 4) break;
      if (this.reading.has(id)) continue;
      this.reading.set(id, row);
      this.hydration.delete(id);
      void this.timeline(id).then((data) => {
        if (this.reading.get(id) !== row || this.outdated.has(id) || this.hydration.has(id) || this.watching.has(id)) return;
        this.options.onEvent({ type: 'projection', threadId: id, projection: data });
      }).catch(() => {
        // A thread can disappear between the list and its detail read. The shell owns removal.
      }).finally(() => {
        if (this.reading.get(id) === row) {
          this.reading.delete(id);
          this.outdated.delete(id);
        }
        this.readIdleThreads();
      });
    }
  }

  private watch(id: string, enabled: boolean) {
    const current = this.watching.get(id);
    if (!enabled && current) {
      this.streams.delete(current);
      this.watching.delete(id);
      this.send({ _tag: 'Interrupt', requestId: current, interruptors: [] });
    }
    if (!enabled || current) return;
    const request = this.subscribe('orchestration.subscribeThread', { threadId: id, acceptBoundedSnapshot: true }, (raw) => {
      const item = detail.parse(raw);
      const emit = this.options.onEvent;
      if (item.projection) emit({ type: 'projection', threadId: id, projection: item.projection });
      const event = item.event;
      if (event?.type === 'message.updated') emit({ type: 'message.updated', threadId: id, message: message.parse(event.payload) });
      if (event?.type === 'runtime-request.updated') {
        emit({ type: 'runtime-request.updated', threadId: id, request: runtimeRequest.parse(event.payload) });
      }
      if (event?.type === 'run.updated' || event?.type === 'run.created') {
        const update = run.parse(event.payload);
        emit({ type: update.status === 'queued' ? 'queue.updated' : 'run.updated', threadId: id, run: update });
      }
    });
    this.watching.set(id, request);
  }

  async check() {
    const info = z.object({ environment: z.object({ environmentId: z.string() }) }).parse(await this.call('server.getConfig', {}));
    if (info.environment.environmentId !== this.options.environmentId) throw offline();
    return this.options.session.scopes.includes('orchestration:operate');
  }

  /** Each provider's health and quota, read fresh from `server.getConfig`. */
  async providerLimits(): Promise<T3ProviderLimits[]> {
    const raw = await this.call('server.getConfig', {});
    const env = z.object({ environment: z.object({ environmentId: z.string() }) }).safeParse(raw);
    if (env.success && env.data.environment.environmentId !== this.options.environmentId) throw offline();
    return parseProviderLimits(raw);
  }

  /**
   * The environments this server links to in T3. `peerLinks.list` needs `access:read`, so a session
   * without it asks only for names, and a refusal is remembered until the socket reconnects. Call
   * it only on a server that advertises peer links. `offered` says whether it still does: after a
   * refused list, names are asked for only while it does.
   */
  async peerLinks(offered: () => boolean = () => true): Promise<PeerLink[]> {
    let raw: unknown;
    if (!this.linkListRefused && this.options.session.scopes.includes('access:read')) {
      try {
        raw = await this.call('peerLinks.list', {});
      } catch (error) {
        if (!(error instanceof HostError) || error.status !== 502) throw error;
        this.linkListRefused = true;
        if (!offered()) return [];
      }
    }
    raw ??= await this.call('peerLinks.names', {});
    const links = z.object({ links: z.array(z.unknown()).max(500) }).parse(raw).links;
    return links.flatMap((entry) => {
      const parsed = peerLink.safeParse(entry);
      if (!parsed.success) return [];
      const { environmentId, label, urls = [], status } = parsed.data;
      const known = LINK_STATUSES.find((s) => s === status);
      return [{ environmentId, label, urls, status: known ?? 'unknown' }];
    });
  }

  /** The MCP servers T3 found in the user's agent apps, reduced to names and address hosts. */
  async agentMcpServers(): Promise<AgentMcpServer[]> {
    const raw = z.object({ servers: z.array(z.unknown()).max(500) }).parse(await this.call('tools.agentMcpServers', {}));
    return raw.servers.flatMap((item) => {
      const parsed = agentMcpServer.safeParse(item);
      if (!parsed.success) return [];
      const { name, transport, sources = [] } = parsed.data;
      let host: string | null = null;
      try {
        if (transport?.url) host = new URL(transport.url).hostname.toLowerCase() || null;
      } catch {
        host = null;
      }
      const agents = [...new Set(sources.map((s) => (s.agent ?? s.driver ?? '').trim()).filter(Boolean))].slice(0, 8);
      return [{ name: name.trim(), host, agents }];
    });
  }

  async timeline(id: string) {
    return projection.parse(await this.call('orchestration.getThreadProjection', {
      threadId: threadId.parse(id), fields: ['messages', 'runtimeRequests', 'runs'],
      acceptPrunedOffWindowMessages: true, omitCheckpointFiles: true,
    }));
  }

  /** Writes a message. An error without an answer from T3 is an `UnknownOutcome`. */
  async dispatch(input: Dispatch, busy: boolean, messageId: string = randomUUID()) {
    const data = dispatchPayload.parse(input);
    if (data.environmentId !== this.options.environmentId || !this.options.session.scopes.includes('orchestration:operate')) {
      throw new HostError('This session cannot reply to that thread.', 403);
    }
    if (!this.ready) throw offline();
    try {
      // T3 takes a command ID once, also after a restart. A T3 that is only slow finishes the command,
      // so it is not interrupted, and the next try finds the message.
      const result = z.object({ sequence: z.number() }).parse(await this.call('orchestration.dispatchCommand', {
        type: 'message.dispatch', commandId: data.requestId, messageId, threadId: data.threadId,
        text: data.text, attachments: [], createdBy: 'user', creationSource: 'web',
        dispatchMode: { type: busy ? 'queue_after_active' : 'start_immediately' },
      }, { interrupt: false }));
      return { messageId, sequence: result.sequence };
    } catch (error) {
      if (error instanceof HostError && error.status === 502) throw error;
      throw new UnknownOutcome('T3 did not answer. Check the thread before retrying.', 503);
    }
  }
}
