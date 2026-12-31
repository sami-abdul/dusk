import { randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import WebSocket from 'ws';
import { z } from 'zod';
import type { SignInAnswer } from '@dusk/shared/t3-sign-ins';
import { isOpenedByPerson } from '../config.js';
import { linkOfRawItem, matchesSibling, siblingItemIds } from './approvals.js';
import type { Launch } from './new-thread.js';
import { parseProviderLimits, type T3ProviderLimits } from './provider-limits.js';
import { socketOptions } from './address.js';
import { authorization, requestJson, socketUrl, type Target } from './transport.js';
import {
  AuthError, HostError, UnknownMethod, UnknownOutcome, actionItem, approvalItem, dispatchPayload, ending, failure, followed, message, messageStep, newThreadSettings, notGiven,
  project, projection, provider, questionItem, run, runtimeRequest, sequence, shellThread, signInItem, threadEntry, threadFind, threadId, threadPart, type AuthSession,
  type Dispatch, type Ending, type NewThreadSettings, type RequestAnswer, type ShellThread, type SignIn, type StreamEvent, type ThreadFind, type ThreadPart,
} from './types.js';

interface Options {
  environmentId: string;
  target: Target;
  session: AuthSession;
  onEvent(event: StreamEvent): void;
  onChange(connected: boolean, authRejected?: boolean): void;
  /** Whose a thread is, or null for one that never shows. All of the person's threads come in. An agent's does while T3 waits for a person in it. */
  owner(thread: ShellThread): 'person' | 'agent' | null;
  /** Which threads T3's own command opened, as far as T3 was asked. It outlives the connection. */
  openers?: Map<string, boolean>;
  byFlow?(id: string): boolean;
  keepForFlow?: boolean;
  /** The threads the inbox holds, each with its last row, to keep up with one whose new row cannot be read. */
  held?(): ReadonlyMap<string, { row: ShellThread }>;
  onDiscovery?(hints: { kind: 'lan' | 'tailnet'; httpBaseUrl: string }[]): void;
  /** Takes each message of T3's thread list as it came, before the inbox takes what it needs. `first` says that this connection brought no list yet. */
  onList?(raw: unknown, first: boolean): void;
  heartbeatMs?: number;
  /** The waits before a failed read of an idle thread is tried again, one for each further try. */
  readAgainMs?: readonly number[];
}
const envelope = z.object({
  _tag: z.string(), requestId: z.string().optional(), values: z.array(z.unknown()).optional(),
  exit: z.object({ _tag: z.string(), value: z.unknown(), cause: z.unknown() }).optional(),
});
// Why T3 refused a request, in a sentence or in a name of its own such as `agent_stopped`. A fault of T3's own comes without
// either, and can quote what was sent.
const maybeWords = z.string().trim().min(1).optional().catch(undefined);
const refusal = z.array(z.object({ error: z.object({ message: maybeWords, reason: maybeWords }) }).nullable().catch(null));
const reasonIn = (cause: unknown) => refusal.safeParse(cause).data?.map((part) => part?.error.message ?? part?.error.reason).find((said) => said !== undefined);
// A message of T3's thread list stream. A `snapshot` is T3's full list, unless it carries
// `resolvedRepositoryIdentityRoots`: then it brings details of the projects' repositories, and its
// thread list is empty on purpose. T3's own client tells the two apart by that field.
const shell = z.object({
  kind: z.string(), location: z.string().optional(), threadId: threadId.optional(),
  thread: z.unknown(), snapshot: z.object({ threads: z.array(z.unknown()), projects: z.unknown() }).optional(),
  project: z.unknown(), projectId: z.unknown(),
  resolvedRepositoryIdentityRoots: z.unknown(), sequence,
});
// What a thread row says when it cannot be read as a whole: which thread it is, and whether it has left.
const rowPart = z.object({ id: threadId, archivedAt: z.unknown(), settledAt: z.unknown(), deletedAt: z.unknown() });
// What T3 says of itself. A newer T3 may say more, or say it in another way. What cannot be read is left
// out, as T3's own client does, since the same connection brings the threads.
const config = z.object({
  environment: z.object({ environmentId: z.string() }).optional().catch(undefined),
  providers: z.array(z.unknown()).optional().catch(undefined),
  directEndpoints: z.array(z.unknown()).optional().catch(undefined),
  settings: z.unknown(),
}).catch({});
const endpoint = z.object({ kind: z.enum(['lan', 'tailnet']), httpBaseUrl: z.string() });
const detail = z.object({
  kind: z.string(), projection: followed.optional(), snapshotSequence: sequence,
  event: z.object({ type: z.string(), payload: z.unknown() }).optional(), sequence,
});
/** What a thread at work tells of itself that its conversation never shows. */
const BEHIND_THE_SCENES = new Set([
  'node.updated', 'run-attempt.created', 'run-attempt.updated', 'provider-thread.updated', 'provider-turn.updated',
  'provider-session.attached', 'provider-session.updated', 'provider-session.detached', 'subagent.updated',
  'checkpoint-scope.created', 'checkpoint.captured',
]);
const step = z.object({ type: z.string(), status: z.string() });
/** The steps in which T3 itself asks a person. Of a sign-in, or of a machine to connect, it says nothing else on the thread. */
const REQUEST_STEPS = new Set(['secret_request', 'link_request', 'user_input_request', 'approval_request']);
/** T3 cannot be asked now, so nothing was read or sent. */
export const offline = () => new HostError('T3 is not answering right now.', 503);
const READ_AGAIN_MS = [5_000, 15_000];
// T3 leaves these out of its list: idle threads of subagents, and settled ones but the newest. The inbox
// shows neither, and after months of work they are most of the list.
const SHORT_LIST = { omitIdleSubagents: true, omitOlderSettled: true };
/** How many heartbeats in a row may bring nothing of a first list before it is given up. About a minute. */
const QUIET_BEATS = 5;
/** Answers to heartbeats, and what a relay sends of its own to keep a line open, bring less than this in one beat. */
const PONG_BYTES = 100;
/** How often T3 may refuse to say who opened a thread before it is left alone, until the next row of the thread. */
const OPENER_TRIES = 3;
/** How long a request waits for an answer. */
const ANSWER_MS = 8_000;
/** The same for a question that T3 starts another program for. */
const PROGRAM_MS = 60_000;
/**
 * How many times that long a request may wait on a slow line, while the line brings something: its answer can
 * be behind others. Nobody waits on the screen for the read of an idle thread.
 */
const SLOW_WAITS = 4;
const IDLE_READ_WAITS = 15;
/**
 * How long T3 may take to start a thread. It gets a worktree ready first, with news from its remote, which
 * takes a while in a large repository. A line that broke is noticed long before.
 */
const LAUNCH_MS = 90_000;
/** How long a part of a thread may take on a slow line, and how large it may be. T3 ends one at about 2 MB. */
const PART_MS = 60_000;
const PART_BYTES = 8 * 1024 * 1024;
// `peerLinks.list` adds addresses, access and a status to what `peerLinks.names` gives. Dates and
// errors are not read.
const peerLink = z.object({
  environmentId: z.string().max(200), label: z.string().max(400),
  urls: z.array(z.string().max(2048)).max(32).optional(), status: z.string().max(40).optional(),
  access: z.string().max(40).optional(),
});
const LINK_STATUSES = ['reachable', 'unreachable', 'expired'] as const;
/** Far more machines than a person links to. It only bounds an answer that makes no sense. */
export const MOST_LINKS = 1_000;

/** An environment the server links to, as it reported it. The adapter checks the fields before use. */
export interface PeerLink {
  environmentId: string;
  label: string;
  urls: string[];
  status: (typeof LINK_STATUSES)[number] | 'unknown';
  /** What the link may do on that machine, such as `full-access` or `read-only`, when T3 said it. */
  access?: string;
}

/** The linked environments in what T3 answered, over its interface or through its `t3` command. */
export function readPeerLinks(entries: readonly unknown[]): PeerLink[] {
  return entries.slice(0, MOST_LINKS).flatMap((entry) => {
    const parsed = peerLink.safeParse(entry);
    if (!parsed.success) return [];
    const { environmentId, label, urls = [], status, access } = parsed.data;
    const known = LINK_STATUSES.find((s) => s === status);
    return [{ environmentId, label, urls, status: known ?? 'unknown', ...(access ? { access } : {}) }];
  });
}

export function reconnectDelay(attempt: number, random = Math.random) {
  return Math.floor(Math.min(30_000, 400 * 2 ** Math.min(attempt, 8)) * (0.75 + random() * 0.25));
}

/**
 * Whether T3's list leaves open who opened a thread. Its command, `t3 thread start`, and the tool with which an agent
 * opens one make the same thread. Only its first message tells them apart, and before the first run there is none.
 */
const leavesOpen = ({ id, creationSource, latestRunId }: ShellThread) =>
  creationSource === 'mcp' && Boolean(latestRunId) && /^mcp:[^:]+$/.test(id);

/** What a row of T3's list says: which thread it is, and `thread` when it belongs in the inbox or `left` when it does not. */
interface Row { id?: string; thread?: ShellThread; left?: boolean }
/** A row that leaves open who opened its thread, and how often T3 refused to say so since. */
interface UnopenedRow { raw: unknown; sequence?: number; refused: number }

let connections = 0;

/** T3 protocol 2 uses Effect RPC JSON frames. Stream chunks require explicit acknowledgement. */
export class RpcClient {
  private socket?: WebSocket;
  private controller?: AbortController;
  private retry?: NodeJS.Timeout;
  private heartbeat?: NodeJS.Timeout;
  private attempt = 0;
  private stopped = true;
  private seq = 0;
  private pong = true;
  /** The connection's raw line. It counts what has arrived, also of a message that is not complete yet. */
  private line?: Socket;
  /** How much had arrived at the last heartbeat, and whether that was more than an answer to the one before. */
  private counted = 0;
  private moving = false;
  /** How many heartbeats in a row it was not. */
  private quiet = 0;
  /** How much had arrived with the last whole message. What came since is of one that is still on its way. */
  private told = 0;
  private shellReady = false;
  private configReady = false;
  private streams = new Map<string, (raw: unknown) => void>();
  private watching = new Map<string, string>();
  /** Those of them of which T3 has said something, which it does at once with all it holds of the thread. */
  private following = new Set<string>();
  private hydration = new Map<string, ShellThread>();
  private reading = new Map<string, ShellThread>();
  /** Threads updated while a read of them was in flight: that read is older news and is dropped. */
  private outdated = new Set<string>();
  /** Threads whose last read failed: how many tries that makes, and the timer of the next one. */
  private failed = new Map<string, { tries: number; timer: NodeJS.Timeout }>();
  /** The newest row of each thread of which T3 has yet to say who opened it. */
  private unopened = new Map<string, UnopenedRow>();
  /** Those of them that T3 is asked about now, and those it is asked about again at the next heartbeat. */
  private asking = new Set<string>();
  private resting = new Set<string>();
  private requests = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
  /** Each provider's health and quota as T3 sent them last. It sends them again with each change. */
  sentLimits: readonly T3ProviderLimits[] = [];
  /** The server refused `peerLinks.list` on this socket, so only names are asked for. */
  private linkListRefused = false;
  /** The server has no `orchestration.searchThread`. It is asked for once on a socket, not once for each card. */
  private hasNoSearch = false;
  /** When T3 last said something of its threads. What it says of its settings and plans does not count, nor an answer to a heartbeat. */
  spokeAt = -Infinity;
  /** A number of its own for each connection. */
  connection = 0;

  /** Only the local link with a list needs to reconsider a row that belonged to an agent. */
  private readonly agents?: Map<string, ShellThread>;
  constructor(private readonly options: Options) {
    if (options.keepForFlow) this.agents = new Map();
  }

  takeFlowThreads(ids: string[]): void {
    if (!this.agents) return;
    for (const id of ids) {
      const row = this.agents.get(id);
      if (!row) continue;
      this.agents.delete(id);
      // An answer already on the way can tell us that the person's command opened it.
      if (this.unopened.has(id) && !this.resting.has(id)) continue;
      this.unopened.delete(id);
      const thread = { ...row, byFlow: true };
      if (this.options.owner(thread) === 'person') this.take({ id, thread });
    }
    this.readIdleThreads();
  }
  get ready() { return this.shellReady && this.configReady && this.open; }
  /** Whether T3 tells what happens in this thread. It does so of those at work, queued or waiting for an answer. */
  follows(threadId: string) { return this.following.has(threadId); }
  /** Whether messages that T3's list leaves out are still to come. An agent's last one may ask for something. */
  get catchingUp() { return this.hydration.size + this.reading.size + this.failed.size > 0; }
  get open() { return this.socket?.readyState === WebSocket.OPEN; }
  /** Whether the session may write messages. A person can pair with a code that only reads. */
  get canReply() { return this.options.session.scopes.includes('orchestration:operate'); }
  /** How many bytes this connection has brought so far. */
  get heard() { return this.line?.bytesRead ?? 0; }
  /** T3 took the connection, and its first list is not here yet. */
  get loading() { return this.open && !this.ready; }
  /**
   * Some of that list came in the last seconds. What T3 sends ahead of it, such as its settings, comes at
   * once and whole, also when the list never does.
   */
  get arriving() {
    return this.loading && this.heard - this.told > PONG_BYTES && (this.moving || this.heard - this.counted > PONG_BYTES);
  }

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
    const old = this.socket;
    this.socket = this.line = undefined;
    old?.terminate();
    this.shellReady = this.configReady = false;
    this.streams.clear();
    this.watching.clear();
    this.following.clear();
    this.forgetReads();
    this.unopened.clear();
    this.agents?.clear();
    this.resting.clear();
    this.linkListRefused = this.hasNoSearch = false;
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
        followRedirects: false, ...socketOptions(target),
      });
      const lost = () => { if (socket === this.socket) this.disconnected(); };
      socket.on('error', lost);
      socket.on('close', lost);
      socket.on('upgrade', (response) => { if (socket === this.socket) this.line = response.socket; });
      socket.on('open', () => {
        if (socket !== this.socket) return;
        this.connection = ++connections;
        this.counted = this.told = this.heard;
        this.moving = false;
        this.quiet = 0;
        this.pong = true;
        this.heartbeat = setInterval(() => {
          // A list is one message, and it can take minutes. Nothing else gets through before all of it
          // is here, not even the answer to a Ping. So what the line brings says whether T3 is there.
          const arrived = this.heard - this.counted;
          this.counted += arrived;
          this.moving = arrived > PONG_BYTES;
          this.quiet = this.moving ? 0 : this.quiet + 1;
          if (this.ready ? !this.pong && !this.moving : this.quiet >= QUIET_BEATS) return lost();
          this.pong = false;
          this.send({ _tag: 'Ping' });
          this.resting.clear();
          this.askOpeners();
        }, heartbeatMs).unref();
        this.subscribe('subscribeServerConfig', { omitKeybindings: true, workspaceSnapshotsOnDemand: true },
          (data) => this.catalog(data));
        this.subscribe('orchestration.subscribeShell', SHORT_LIST, (data) => {
          this.spokeAt = Date.now();
          this.options.onList?.(data, !this.shellReady);
          this.shell(data);
        });
      });
      socket.on('message', (data) => {
        if (socket !== this.socket) return;
        this.told = this.heard;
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
        this.attempt = 0;
        this.options.onChange(true);
      }
      this.askOpeners();
      this.readIdleThreads();
    } else if (frame._tag === 'Exit') {
      const request = this.requests.get(id);
      if (request) {
        this.requests.delete(id);
        if (frame.exit?._tag === 'Success') request.resolve(frame.exit.value);
        else if (JSON.stringify(frame.exit?.cause ?? null).includes('Unknown request tag')) request.reject(new UnknownMethod());
        else request.reject(new HostError('T3 refused the request.', 502, reasonIn(frame.exit?.cause)));
      } else if (this.streams.delete(id)) {
        const watch = [...this.watching].find(([, requestId]) => requestId === id);
        if (!watch) return this.disconnected();
        this.watching.delete(watch[0]);
        this.following.delete(watch[0]);
      }
    }
  }

  /** Asks T3 for one thing. With `waits`, up to that many times the usual wait, while the line brings something. */
  private call(tag: string, payload: object, { interrupt = true, waits = 1, ms = ANSWER_MS } = {}): Promise<unknown> {
    if (!this.ready) return Promise.reject(offline());
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      let heard = this.heard;
      const late = () => {
        const more = this.heard - heard;
        if (--waits > 0 && more > PONG_BYTES) {
          heard += more;
          timer = setTimeout(late, ms).unref();
          return;
        }
        this.requests.delete(id);
        if (interrupt) this.send({ _tag: 'Interrupt', requestId: id, interruptors: [] });
        reject(offline());
      };
      let timer = setTimeout(late, ms).unref();
      this.requests.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.send({ _tag: 'Request', id, tag, payload, headers: [] });
    });
  }

  private catalog(raw: unknown) {
    const event = z.object({ type: z.string(), config: z.unknown(), payload: z.unknown() }).safeParse(raw).data;
    if (event?.type !== 'snapshot' && event?.type !== 'providerStatuses' && event?.type !== 'settingsUpdated') return;
    const { environment, providers, directEndpoints, settings } = config.parse(event.type === 'snapshot' ? event.config : event.payload);
    if (environment && environment.environmentId !== this.options.environmentId) throw offline();
    if (event.type === 'snapshot') this.configReady = true;
    if (providers) this.plans(providers);
    const set = newThreadSettings.safeParse(settings).data;
    if (set) this.options.onEvent({ type: 'settings', settings: set });
    if (directEndpoints) this.options.onDiscovery?.(directEndpoints.flatMap((e) => endpoint.safeParse(e).data ?? []));
  }

  /** Takes T3's list of plans. One of which nothing can be read says nothing, so the plans known before stay. */
  private plans(raw: readonly unknown[]) {
    const known = raw.flatMap((p) => provider.safeParse(p).data ?? []);
    if (!known.length && raw.length) return;
    this.sentLimits = parseProviderLimits({ providers: raw });
    this.options.onEvent({ type: 'catalog', providers: known, plans: this.sentLimits });
  }

  /**
   * Reads a row of T3's list. With neither `thread` nor `left`, it cannot be read, or T3 has yet to say who opened the
   * thread. Then `id` still says which one it is, unless not even that can be read.
   */
  private row(raw: unknown, sequence?: number, tried = false): Row {
    const read = shellThread.safeParse(raw).data;
    const part = read ?? rowPart.safeParse(raw).data;
    const id = part?.id;
    if (id) { this.unopened.delete(id); this.agents?.delete(id); }
    if (part?.archivedAt || part?.settledAt || part?.deletedAt) return { id, left: true };
    if (!read) return { id };
    const thread = { ...read, byCommand: this.options.openers?.get(read.id), ...(this.options.byFlow?.(read.id) && { byFlow: true }) };
    const owner = this.options.owner(thread);
    // Even one already on the list by a person's later word can have earlier drafts.
    if (this.agents && owner && !isOpenedByPerson(thread)) this.agents.set(read.id, thread);
    const open = owner && !tried && (owner === 'agent' || thread.byFlow) && thread.byCommand === undefined && leavesOpen(thread);
    if (owner === 'person' && !open) return { id, thread };
    if (open) this.unopened.set(read.id, { raw, sequence, refused: 0 });
    // What T3 itself waits for is for the person, whoever opened the thread.
    if (owner === 'agent' && thread.pendingRuntimeRequest) return { id, thread: { ...thread, isAgents: true } };
    return open ? { id } : { id, left: true };
  }

  /** Takes a single row of T3's list. */
  private take({ id, thread, left }: Row, sequence?: number) {
    if (!id) return this.unread();
    if (left) return this.remove(id);
    if (!thread) {
      this.follow(id, true);
      // It may ask for something, or have another name now.
      this.options.onEvent({ type: 'conversation.updated', threadId: id, forCards: 'perhaps' });
      return;
    }
    this.options.onEvent({ type: 'thread.updated', thread, sequence });
    this.track(thread);
  }

  /** Asks T3 who opened the threads whose rows leave it open, a few at a time. */
  private askOpeners() {
    if (!this.ready) return;
    for (const [id, row] of this.unopened) {
      if (this.asking.size >= 4) return;
      if (this.asking.has(id) || this.resting.has(id)) continue;
      this.asking.add(id);
      void this.askOpener(id, row).finally(() => {
        this.asking.delete(id);
        this.askOpeners();
        this.readIdleThreads();
      });
    }
  }

  /** Asks T3 who opened one thread, and then takes the row that it has by now. */
  private async askOpener(id: string, asked: UnopenedRow) {
    const answer = await this.openedByCommand(id).catch((error: Error) => error);
    if (typeof answer === 'boolean') this.options.openers?.set(id, answer);
    const row = this.unopened.get(id);
    // It has left, or a newer row says by itself whose it is.
    if (!row) return;
    if (typeof answer === 'boolean' || this.options.byFlow?.(id)) {
      try { this.take(this.row(row.raw, row.sequence, true), row.sequence); }
      // As with any news that cannot be taken in, a new connection brings it again.
      catch { this.disconnected(); }
    } else if (answer === null) {
      // T3 has not written the first message yet. The next row of the thread asks again, also one that came meanwhile.
      if (row === asked) this.unopened.delete(id);
    } else {
      // Asked again at the next heartbeat, as long as T3 gives no answer. One that refuses each time never will.
      this.resting.add(id);
      const refused = !(answer instanceof HostError && answer.status === 503);
      if (row === asked && refused && ++row.refused >= OPENER_TRIES) this.unopened.delete(id);
    }
  }

  /**
   * Whether T3's own command opened a thread, by its first message, which goes by the thread's name. T3 notes the thread
   * that sent it, or the scheduled task. Without either, somebody typed the command. Null when there is no such message.
   */
  private async openedByCommand(id: string): Promise<boolean | null> {
    const { item } = messageStep.parse(await this.call('orchestration.getTurnItem', {
      threadId: id, itemId: 'turn-item:message:' + encodeURIComponent(id),
    }, { waits: SLOW_WAITS }));
    return item && !item.senderThreadId && !item.linkedSender && !item.scheduledTaskId;
  }

  private shell(raw: unknown) {
    const item = shell.safeParse(raw).data;
    // Ending the connection over a message that cannot be read would only bring it again.
    if (!item) return this.unread();
    switch (item.kind) {
      case 'snapshot': {
        const { threads: rows, projects } = item.snapshot ?? {};
        // Repository details never stand for the list, and name only the projects they are about. Only a
        // connection's first message is taken as the list when it carries threads too, as T3's own client does.
        const details = item.resolvedRepositoryIdentityRoots !== undefined;
        if (!rows || (details && this.shellReady)) return;
        if (!details || rows.length) {
          this.projects(projects);
          return this.list(rows);
        }
        // Details came before any list. They still say that T3 answers.
        this.shellReady = true;
        return;
      }
      case 'thread.updated': {
        const row = this.row(item.thread, item.sequence);
        if (item.location === 'archive' && row.id) this.agents?.delete(row.id);
        return this.take(item.location === 'archive' ? { ...row, left: true } : row, item.sequence);
      }
      case 'thread.removed':
        if (item.threadId) this.agents?.delete(item.threadId);
        return item.threadId ? this.remove(item.threadId) : this.unread();
      case 'project.updated': {
        const row = project.safeParse(item.project).data;
        if (row) this.options.onEvent({ type: 'project.updated', project: row });
        return;
      }
      // T3 sends a `thread.removed` for each thread of a removed one.
      case 'project.removed': {
        const id = threadId.safeParse(item.projectId).data;
        if (id) this.options.onEvent({ type: 'project.removed', projectId: id });
        return;
      }
      // T3 sends these only to a client that asks for them, and this one does not. After
      // `snapshot-required` it ends the stream, so this client connects again and reads a new list.
      case 'synchronized':
      case 'cursor':
      case 'thread.patched':
      case 'snapshot-required':
        return;
      // A kind of a newer T3.
      default:
        this.unread();
    }
  }

  /** Takes T3's projects, which come whole with its list. */
  private projects(raw: unknown) {
    if (!Array.isArray(raw)) return;
    this.options.onEvent({ type: 'projects', projects: raw.flatMap((row) => project.safeParse(row).data ?? []) });
  }

  /** T3 said something on its list that nobody here can read. It may have been news of any thread. */
  private unread() {
    this.options.onEvent({ type: 'conversation.updated' });
  }

  /**
   * Takes T3's full list. A row that cannot be read still says its thread is there. One that does not
   * even say which thread it is may be any thread the list does not name. So such a list is no full one:
   * it brings the rows it holds, and takes away only the threads it says have left.
   */
  private list(raw: readonly unknown[]) {
    this.unopened.clear();
    this.agents?.clear();
    const rows = raw.map((row) => this.row(row));
    const threads = rows.flatMap((row) => row.thread ?? []);
    const unread = rows.flatMap((row) => (row.id && !row.thread && !row.left ? [row.id] : []));
    this.shellReady = true;
    if (rows.every((row) => row.id)) {
      this.options.onEvent({ type: 'snapshot', threads, ...(unread.length ? { unread } : {}) });
      const kept = new Set([...unread, ...threads.map((t) => t.id)]);
      for (const id of [...this.watching.keys()]) if (!kept.has(id)) this.watch(id, false);
      this.forgetReads();
    } else {
      const named = new Set(rows.map((row) => row.id));
      unread.push(...[...this.options.held?.().keys() ?? []].filter((id) => !named.has(id)));
      for (const { id, thread, left } of rows) {
        if (thread) this.options.onEvent({ type: 'thread.updated', thread });
        else if (id && left) this.remove(id);
      }
    }
    for (const t of threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) this.track(t);
    for (const id of unread) this.follow(id);
  }

  private remove(id: string) {
    this.unopened.delete(id);
    this.hydration.delete(id);
    this.reading.delete(id);
    this.outdated.delete(id);
    this.forgetFailure(id);
    this.watch(id, false);
    this.options.onEvent({ type: 'thread.removed', threadId: id });
  }

  private forgetFailure(id: string) {
    clearTimeout(this.failed.get(id)?.timer);
    this.failed.delete(id);
  }

  private forgetReads() {
    this.hydration.clear();
    this.reading.clear();
    this.outdated.clear();
    for (const id of [...this.failed.keys()]) this.forgetFailure(id);
  }

  private track(t: ShellThread, live = Boolean(t.activeRunId || t.pendingRuntimeRequest || t.status === 'queued')) {
    this.forgetFailure(t.id);
    if (this.reading.has(t.id)) this.outdated.add(t.id);
    this.watch(t.id, live);
    if (!live && !t.latestVisibleMessage) this.hydration.set(t.id, t);
    else this.hydration.delete(t.id);
  }

  /**
   * Keeps up with a thread whose row cannot be read, by what the thread itself sends. In a new list it
   * goes by the last row the inbox holds: its live stream when it ran then, or else one read. With `news`
   * of it the live stream starts, and stays until a row of it can be read again.
   */
  private follow(id: string, news = false) {
    const held = this.options.held?.().get(id);
    if (!held) return;
    const row = { ...held.row, latestVisibleMessage: null };
    if (news || this.watching.has(id)) this.track(row, true);
    else this.track(row);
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
      const current = () => this.reading.get(id) === row && !this.outdated.has(id) && !this.hydration.has(id) && !this.watching.has(id);
      void this.timeline(id, IDLE_READ_WAITS).then((data) => {
        if (!current()) return;
        this.options.onEvent({ type: 'projection', threadId: id, projection: data });
        // Only now: a read the inbox could not take counts as a failed try too, so the tries still end.
        this.forgetFailure(id);
      }).catch(() => {
        // A thread can disappear between the list and its detail read. The shell owns removal. Any
        // other failure, such as a busy T3 that answers too late, would keep the thread's card away
        // until the next connection, so the read is tried again.
        if (current()) this.readAgain(id, row);
      }).finally(() => {
        if (this.reading.get(id) === row) {
          this.reading.delete(id);
          this.outdated.delete(id);
        }
        this.readIdleThreads();
      });
    }
  }

  /** Tries a failed read again after a wait, a few times. News of the thread starts over with a read of its own. */
  private readAgain(id: string, row: ShellThread) {
    const { readAgainMs = READ_AGAIN_MS } = this.options;
    const tries = this.failed.get(id)?.tries ?? 0;
    const wait = readAgainMs[tries];
    this.forgetFailure(id);
    if (wait === undefined) return;
    const timer = setTimeout(() => {
      this.hydration.set(id, row);
      this.readIdleThreads();
    }, wait).unref();
    this.failed.set(id, { tries: tries + 1, timer });
  }

  private watch(id: string, enabled: boolean) {
    const current = this.watching.get(id);
    if (!enabled && current) {
      this.streams.delete(current);
      this.watching.delete(id);
      this.following.delete(id);
      this.send({ _tag: 'Interrupt', requestId: current, interruptors: [] });
    }
    if (!enabled || current) return;
    const request = this.subscribe('orchestration.subscribeThread', { threadId: id, acceptBoundedSnapshot: true }, (raw) => {
      this.spokeAt = Date.now();
      this.following.add(id);
      // A message that cannot be read never ends the connection. Its conversation may still be another one now.
      const { projection, event, sequence, snapshotSequence } = detail.safeParse(raw).data ?? {};
      if (projection) this.options.onEvent({ type: 'projection', threadId: id, projection, sequence: snapshotSequence });
      const news: StreamEvent | null = event ? this.newsIn(id, event.type, event.payload, sequence)
        : projection ? null : { type: 'conversation.updated', threadId: id, forCards: 'perhaps' };
      if (news) this.options.onEvent(news);
    });
    this.watching.set(id, request);
  }

  /** What an event of a thread's own stream says. One that cannot be read, or that is not known here, may still change its conversation. */
  private newsIn(id: string, type: string, payload: unknown, sequence?: number): StreamEvent | null {
    if (type === 'message.updated') {
      const update = message.safeParse(payload).data;
      if (update) return { type, threadId: id, message: update };
    }
    if (type === 'runtime-request.updated') {
      const update = runtimeRequest.safeParse(payload).data;
      if (update) return { type, threadId: id, request: update, sequence };
    }
    if (type === 'run.updated' || type === 'run.created') {
      const update = run.safeParse(payload).data;
      if (update) return { type: update.status === 'queued' ? 'queue.updated' : 'run.updated', threadId: id, run: update, sequence };
    }
    if (type === 'turn-item.updated') {
      const wrong = failure.safeParse(payload).data;
      if (wrong) return { type: 'failure.updated', threadId: id, failure: wrong };
      const question = questionItem.safeParse(payload).data;
      if (question) return { type: 'question.updated', threadId: id, item: question };
      const approval = approvalItem.safeParse(payload).data;
      if (approval) return { type: 'approval.updated', threadId: id, item: approval };
      const signIn = signInItem.safeParse(payload).data;
      if (signIn) return { type: 'sign-in.updated', threadId: id, item: signIn, sequence };
      const action = actionItem.safeParse(payload).data;
      if (action) return { type: 'approval-sibling.updated', threadId: id, item: action };
      const update = step.safeParse(payload).data;
      // Of the agent's steps only its messages show, and the text of one that it still writes comes as the message itself.
      if (update?.type === 'user_message' || (update?.type === 'assistant_message' && update.status !== 'running')) {
        return { type: 'conversation.updated', threadId: id };
      }
      if (update) return REQUEST_STEPS.has(update.type) ? { type: 'conversation.updated', threadId: id, forCards: 'certain' } : null;
    }
    return BEHIND_THE_SCENES.has(type) ? null : { type: 'conversation.updated', threadId: id, forCards: 'perhaps' };
  }

  async check() {
    // As on the connection itself, a T3 that names itself in a way not known here still answered.
    const { environment } = config.parse(await this.call('server.getConfig', {}));
    if (environment && environment.environmentId !== this.options.environmentId) throw offline();
    return this.canReply;
  }

  /** What T3 says of itself now. */
  private async config(): Promise<unknown> {
    const raw = await this.call('server.getConfig', {});
    const env = z.object({ environment: z.object({ environmentId: z.string() }) }).safeParse(raw);
    if (env.success && env.data.environment.environmentId !== this.options.environmentId) throw offline();
    return raw;
  }

  /** Each provider's health and quota, read fresh from `server.getConfig`. */
  async providerLimits(): Promise<T3ProviderLimits[]> {
    return parseProviderLimits(await this.config());
  }

  /** What T3 would do with a new thread now, or null when it says so in a way not known here. */
  async newThreadConfig(): Promise<{ settings: NewThreadSettings; providers: T3ProviderLimits[] } | null> {
    const raw = await this.config();
    const settings = z.object({ settings: newThreadSettings }).safeParse(raw).data?.settings;
    return settings ? { settings, providers: parseProviderLimits(raw) } : null;
  }

  /** The branch checked out in a folder on T3's computer, or null when there is none or T3 does not say. */
  async branch(folder: string): Promise<string | null> {
    const status = await this.call('vcs.refreshStatus', { cwd: folder, localOnly: true }).catch(() => null);
    return z.object({ refName: z.string().min(1) }).safeParse(status).data?.refName ?? null;
  }

  /**
   * Starts a thread, and says which one it is. T3 answers a command it knows with the thread it made for it, so
   * the same one can go out again. An error without an answer from T3 is an `UnknownOutcome`.
   */
  async launch(command: Launch): Promise<string> {
    if (!this.canReply) throw new HostError('This session cannot start a thread.', 403);
    if (!this.ready) throw offline();
    try {
      return z.object({ threadId }).parse(
        await this.call('orchestration.launchThread', command, { interrupt: false, ms: LAUNCH_MS })).threadId;
    } catch (error) {
      if (error instanceof HostError && error.status === 502) throw error;
      throw new UnknownOutcome('T3 did not answer.', 503);
    }
  }

  /** Has T3 ask a plan's own program how it stands, and takes what it says. */
  async refreshPlan(instanceId: string): Promise<void> {
    // T3 finishes what it began, so a slow program is not interrupted.
    const raw = await this.call('server.refreshProviders', { instanceId }, { interrupt: false, ms: PROGRAM_MS });
    // What it found comes with its own news too, so an answer of another shape is no fault.
    const answer = z.object({ providers: z.array(z.unknown()) }).safeParse(raw);
    if (answer.success) this.plans(answer.data.providers);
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
    return readPeerLinks(z.object({ links: z.array(z.unknown()) }).parse(raw).links);
  }

  async timeline(id: string, waits = SLOW_WAITS) {
    return projection.parse(await this.call('orchestration.getThreadProjection', {
      threadId: threadId.parse(id), fields: ['messages', 'runtimeRequests', 'runs'],
      acceptPrunedOffWindowMessages: true, omitCheckpointFiles: true,
    }, { waits }));
  }

  /** How a thread came to its newest message, with what its runs changed. T3 has to look for that, so it is asked only for a thread whose agent is done. */
  async ending(id: string): Promise<Ending> {
    return ending.parse(await this.call('orchestration.getThreadProjection', {
      threadId: threadId.parse(id), fields: ['messages', 'runs', 'checkpoints'], acceptPrunedOffWindowMessages: true,
    }, { waits: IDLE_READ_WAITS }));
  }

  /** The newest messages of a thread, with no gap between them. `timeline` has older ones too, but not all of them. */
  async newest(id: string) {
    return projection.parse(await this.call('orchestration.getThreadProjection', {
      threadId: threadId.parse(id), fields: ['messages', 'runtimeRequests', 'runs'], omitCheckpointFiles: true,
    }, { waits: SLOW_WAITS }));
  }

  /** The part of a thread before the place `cursor` names, or with `null` its newest part, within `ms`. */
  async part(id: string, cursor: string | null, ms = PART_MS) {
    if (!this.ready) throw offline();
    const { target, session } = this.options;
    const path = `/api/orchestration/threads/${encodeURIComponent(threadId.parse(id))}/${cursor === null ? 'bounded' : 'history'}`;
    // What the tools gave back is most of a part, and nobody reads it here.
    const query = new URLSearchParams(cursor === null ? { compactTurnItems: '1', compactItemBodies: '1' } : { cursor, view: 'conversation' });
    const answer = await requestJson(target, `${path}?${query}`, AbortSignal.any([this.controller!.signal, AbortSignal.timeout(Math.ceil(ms))]), {
      headers: authorization(session), maxBytes: PART_BYTES,
    }).catch(() => null);
    const part = threadPart.safeParse(answer?.data).data;
    if (!part) throw notGiven();
    return part;
  }

  /** The places of some words in a whole thread, the oldest first. Fails with `UnknownMethod` on a T3 that cannot search one. */
  async find(id: string, query: string, at: { index: number } | { start: { entryId: string; occurrence: number } }): Promise<ThreadFind> {
    if (this.hasNoSearch) throw new UnknownMethod();
    try {
      return threadFind.parse(await this.call('orchestration.searchThread', { threadId: threadId.parse(id), query, ...at }, { waits: SLOW_WAITS }));
    } catch (error) {
      if (error instanceof UnknownMethod) this.hasNoSearch = true;
      throw error;
    }
  }

  /** One message of a thread, as the part that it is. */
  async said(id: string, messageId: string): Promise<ThreadPart> {
    // T3 names the entry of what a plan's program wrote in another way.
    const itemId = messageId.startsWith('message:provider:') ? messageId.replace('message:', 'turn-item:') : 'turn-item:message:' + encodeURIComponent(messageId);
    return threadEntry.parse(await this.call('orchestration.getTurnItem', { threadId: threadId.parse(id), itemId }, { waits: SLOW_WAITS }));
  }

  /**
   * What T3 has of its requests in a thread just now, the entry with the words of one, and its sibling tool/action entry
   * when the approval refers to one. `itemId` names the approval entry and `siblingId` any already-known sibling entry.
   * An agent goes on to its next step under the same IDs, so the entries are read after the request list: read first,
   * they could be those of a step that is over, beside the next one that waits.
   */
  async request(id: string, itemId: string | null, siblingId: string | null = null) {
    const thread = threadId.parse(id);
    const live = projection.parse(await this.call('orchestration.getThreadProjection', {
      threadId: thread, fields: ['runtimeRequests', 'runs', 'providerSessions'], omitCheckpointFiles: true,
    }, { waits: SLOW_WAITS }));
    const rawEntry = itemId && await this.call('orchestration.getTurnItem', { threadId: thread, itemId }, { waits: SLOW_WAITS });
    const entry = itemId ? z.object({ item: z.unknown() }).parse(rawEntry).item : null;
    let sibling: unknown = null;
    const entryLink = linkOfRawItem(entry);
    if (entryLink?.type === 'approval_request' && entryLink.nativeId) {
      const runProvider = entryLink.runId ? live.runs.find((one) => one.id === entryLink.runId)?.providerInstanceId : undefined;
      const providerInstanceId = runProvider ?? live.thread?.providerInstanceId ?? this.options.held?.().get(thread)?.row.providerInstanceId ?? null;
      for (const candidateId of siblingItemIds(entry, siblingId, providerInstanceId)) {
        const rawSibling = await this.call('orchestration.getTurnItem', { threadId: thread, itemId: candidateId }, { waits: SLOW_WAITS });
        const found = z.object({ item: z.unknown() }).parse(rawSibling).item;
        const foundLink = linkOfRawItem(found);
        if (foundLink && matchesSibling(entryLink, foundLink)) {
          sibling = found;
          break;
        }
      }
    }
    return { live, entry, sibling };
  }

  /**
   * What T3 has just now of a sign-in that it asks for: null when the thread has none by that ID, and undefined when what it
   * has cannot be read here.
   */
  async signIn(id: string, itemId: string): Promise<SignIn | null | undefined> {
    const entry = await this.call('orchestration.getTurnItem', { threadId: threadId.parse(id), itemId }, { waits: SLOW_WAITS });
    const { item } = z.object({ item: z.unknown() }).parse(entry);
    const isIt = z.object({ id: z.literal(itemId), threadId: z.literal(id) }).safeParse(item).success;
    return item === null ? null : isIt ? signInItem.safeParse(item).data : undefined;
  }

  /** Answers a request that T3 waits on, as T3's own page does. An error without an answer from T3 is an `UnknownOutcome`. */
  async respond(id: string, requestId: string, commandId: string, answer: RequestAnswer) {
    if (!this.canReply) throw new HostError('This session cannot answer that thread.', 403);
    await this.command({ type: 'runtime-request.respond', commandId, threadId: threadId.parse(id), requestId, ...answer }, 'answer');
  }

  /**
   * Hands T3 what a person gives for a sign-in, as T3's own page does. Nothing here keeps it. T3 has no name for such a
   * try and takes one answer: after an `UnknownOutcome` only the request itself can say whether this one arrived.
   */
  async answerSignIn(id: string, itemId: string, answer: SignInAnswer) {
    if (!this.canReply) throw new HostError('This session cannot answer that thread.', 403);
    await this.certain('secrets.answerRequest', { threadId: threadId.parse(id), turnItemId: itemId, answer }, 'answer', z.unknown());
  }

  /**
   * T3 takes a command ID once, also after a restart. A T3 that is only slow finishes the command, so the next try finds
   * what it did.
   */
  private async command(command: { commandId: string; type: string; [field: string]: unknown }, what: string): Promise<number> {
    return (await this.certain('orchestration.dispatchCommand', command, what, z.object({ sequence: z.number() }))).sequence;
  }

  /** Has T3 do a thing that must not get lost, so nothing interrupts it. An error without an answer from T3 is an `UnknownOutcome`. */
  private async certain<Answer>(tag: string, payload: object, what: string, answer: z.ZodType<Answer>): Promise<Answer> {
    if (!this.ready) throw offline();
    try {
      return answer.parse(await this.call(tag, payload, { interrupt: false, waits: SLOW_WAITS }));
    } catch (error) {
      if (error instanceof HostError && error.status === 502) throw error;
      throw new UnknownOutcome(`T3 did not answer, so it is not known whether your ${what} arrived.`, 503);
    }
  }

  /** Writes a message. An error without an answer from T3 is an `UnknownOutcome`. */
  async dispatch(input: Dispatch, busy: boolean, messageId: string = randomUUID()) {
    const data = dispatchPayload.parse(input);
    if (data.environmentId !== this.options.environmentId || !this.canReply) {
      throw new HostError('This session cannot reply to that thread.', 403);
    }
    const sequence = await this.command({
      type: 'message.dispatch', commandId: data.requestId, messageId, threadId: data.threadId,
      text: data.text, attachments: [], createdBy: 'user', creationSource: 'web',
      dispatchMode: { type: busy ? 'queue_after_active' : 'start_immediately' },
    }, 'message');
    return { messageId, sequence };
  }
}
