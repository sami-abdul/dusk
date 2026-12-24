import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { isFile } from '../adapters/files.js';
import { t3BaseDir } from '../adapters/t3-cli.js';
import { T3_COMMAND_MISSING, configuredCommandMissing, t3InstallState, t3NotAnsweringMessage } from '../adapters/t3-install.js';
import { localHistoryReadable } from '../adapters/t3-history.js';
import { checkThreadExclusionStatus, getThreadTimelineMessagesWithMeta, runT3Sql } from '../collectors/t3.js';
import { isExcludedThreadTitle, isOperatorRootThread, t3ProfileProblem, t3ProfileState, type ThreadOrigin } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { failedRunOf, runMovedOn, stillOpenIn, type AskContent, type StoredAsk } from './asks.js';
import { RouteManager } from './route-manager.js';
import type { T3ProviderLimits } from './provider-limits.js';
import { RpcClient, offline, type PeerLink } from './rpc-client.js';
import type { EnvironmentStore } from './store.js';
import { describe, target, verifySession, type Target } from './transport.js';
import type { EnvironmentView, LinkedEnvironment } from '@dusk/shared/types';
import { environmentNameSchema } from '@dusk/shared/schemas';
import { BASE_SCOPES, HostError, dispatchPayload, environmentId, pairingCredential,
  type Descriptor, type Dispatch, type Environment, type HostStatus, type Patch, type Projection, type Route,
  type ShellThread, type StreamEvent } from './types.js';

/** How long a reply waits for a connection that went away before it may go another way. */
const RECONNECT_MS = 60_000;
/**
 * So long without a refusal, and T3's earlier ones count no more. The computer slept, or the machine was away or turned off,
 * and Dusk may be about to renew the pairing of this device by itself.
 */
const PAUSE_MS = 3 * 60_000;

export async function discoverLocal(config: RuntimeConfig, signal: AbortSignal) {
  const directory = config.t3DataDir;
  if (!directory) throw new HostError('Local T3 data is not configured.', 404);
  // A T3 that is another profile than this inbox's is never found as this device.
  if (t3ProfileState(config) === 'mismatch') throw new HostError(t3ProfileProblem(config)!, 409);
  const id = environmentId.parse((await readFile(path.join(directory, 'environment-id'), 'utf8')).trim());
  if (config.t3EnvironmentId !== 'local' && config.t3EnvironmentId !== id) {
    throw new HostError('The local T3 identity changed. Check the configured data directory.', 409);
  }
  const file = path.join(directory, 'server-runtime.json');
  const runtime = z.object({ port: z.number().int().min(1024).max(65535) })
    .parse(JSON.parse(await readFile(file, 'utf8')));
  const to = target('http://127.0.0.1:' + runtime.port, 'local');
  const info = await describe(to, signal, id);
  return { target: to, info };
}

export { t3BaseDir } from '../adapters/t3-cli.js';

/**
 * Why this device's `t3` command cannot mint a pairing code, before anything runs: the T3 on this
 * computer is another profile than this inbox's or cannot be identified, a data folder not named
 * `userdata` cannot be named to the command, or the command is missing. Null when it can run.
 */
export function localCredentialProblem(config: RuntimeConfig): HostError | null {
  const refused = t3ProfileProblem(config);
  if (refused) return new HostError(refused, 409);
  if (!t3BaseDir(config.t3DataDir)) {
    return new HostError('This T3 folder cannot be paired from here. In T3, open Settings, Sharing & access, and pair with a link.');
  }
  if (!isFile(config.t3CliBin)) {
    if (config.t3CliConfigured) return new HostError(configuredCommandMissing(config.t3CliBin), 404);
    const state = t3InstallState(config);
    return new HostError(state === 'ready' ? T3_COMMAND_MISSING : t3NotAnsweringMessage(state), 404);
  }
  return null;
}

/**
 * A short-lived pairing code for this device's T3, minted by its own `t3` command. Only a data folder
 * named `userdata` can be named to the command, so any other layout pairs with a link from T3.
 */
export async function localCredential(config: RuntimeConfig, signal: AbortSignal, scopes: readonly string[] = BASE_SCOPES) {
  const problem = localCredentialProblem(config);
  if (problem) throw problem;
  const base = t3BaseDir(config.t3DataDir)!;
  const { stdout } = await promisify(execFile)(config.t3CliBin, [
    'auth', 'pairing', 'create', '--base-dir', base, ...scopes.flatMap((scope) => ['--scope', scope]),
    '--ttl', '5m', '--label', 'Inbox', '--json',
  ], { timeout: 5000, maxBuffer: 16384, signal });
  return z.object({ credential: pairingCredential }).parse(JSON.parse(stdout)).credential;
}

/**
 * A link another machine reported, cut to what Connections shows. Its addresses are reduced to
 * origins the pairing form accepts. An address on the reporting machine's own loopback says nothing
 * about how to reach the linked one, so it is dropped.
 */
export function linkedEnvironment(link: PeerLink, allowInsecureLan = false): LinkedEnvironment | null {
  const id = environmentId.safeParse(link.environmentId);
  if (!id.success) return null;
  const label = environmentNameSchema.safeParse(link.label.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80));
  const routeHints: LinkedEnvironment['routeHints'] = [];
  for (const url of link.urls.slice(0, 16)) {
    try {
      const hint = target(new URL(url).origin, undefined, false, allowInsecureLan);
      if (hint.kind !== 'local' && !routeHints.some((h) => h.origin === hint.origin)) routeHints.push(hint);
    } catch {
      // Not an address this app can pair with.
    }
    if (routeHints.length === 8) break;
  }
  // A blank label falls back to the ID, cut to the label's own limit.
  return { environmentId: id.data, label: label.success ? label.data : id.data.slice(0, 80), status: link.status, routeHints };
}

/**
 * Whether a thread T3 described just now may take a reply: a person started it at the top level.
 * A field the read leaves out is unknown, not a refusal; the stream already let the thread in.
 */
export function replyEligible(config: RuntimeConfig, thread: ThreadOrigin): boolean {
  return isOperatorRootThread(config, { ...thread, createdBy: thread.createdBy === undefined ? 'user' : thread.createdBy });
}

/** A read of a thread holds its newest messages only, and names the message that started each run. */
const holdsMessage = ({ messages, runs }: Projection, id: string) =>
  messages.some((m) => m.id === id) || runs.some((r) => r.userMessageId === id);

/** The ask a confirmed reply answers, as the reply checks it against a fresh read. */
export type ReplyAsk = Pick<StoredAsk, 'kind' | 'askId' | 'askAt'> & { content?: Pick<AskContent, 'runId' | 'runStartedAt'> };

export class T3HostAdapter {
  readonly manager: RouteManager;
  /** Since when T3 has refused the pairing without a pause, as far as this run of the server saw, and when it last did. */
  private refusing: { since: number; last: number } | null = null;
  private client?: RpcClient;
  private selected?: Route;
  private stopped = false;
  private connected = false;
  /** When the connection was last there. A machine this inbox just took up counts from now. */
  private lastConnectedAt = Date.now();
  private lost = false;
  private lastSyncedAt: string | null = null;
  private hints: Target[] = [];
  /** Whether the server advertises peer links. Asking one that does not closes the socket. */
  private peerLinks = false;
  private links: LinkedEnvironment[] = [];
  private linksAt = 0;
  /** Counts changes to what the server advertises, so an answer to an older question is dropped. */
  private linksGeneration = 0;
  private linksLoading?: { generation: number; done: Promise<void> };

  constructor(readonly host: Environment, private readonly config: RuntimeConfig,
    private readonly store: EnvironmentStore, private readonly event: (event?: StreamEvent) => void,
    /** The threads of this machine the inbox holds, each with its last row. */
    private readonly held: () => ReadonlyMap<string, { row: ShellThread }> = () => new Map()) {
    this.manager = new RouteManager(host, async (route, signal) => {
      // A route to this device reaches the T3 on this computer. It is not used while that T3 is another
      // profile than this inbox's, or one whose profile cannot be read: the machine is offline.
      const refused = route.kind === 'local' ? t3ProfileProblem(config) : null;
      if (refused) throw new HostError(refused, 503);
      if (route.mode === 'compatibility') {
        if (!this.compatible()) throw new HostError('Local history is unavailable.', 503);
        return;
      }
      const to = this.address(route);
      this.described(await describe(to, signal, host.id));
      await verifySession(to, store.session(host, route.kind), signal);
    }, () => this.reconcile());
  }

  /** Notes what the server said about itself. A server that starts offering peer links is asked at once. */
  described(info: Pick<Descriptor, 'capabilities'>) {
    const supported = info.capabilities?.peerLinks === true;
    if (supported === this.peerLinks) return;
    this.peerLinks = supported;
    // A read still on its way answered the server as it was: its answer no longer counts.
    this.linksGeneration++;
    if (!supported) {
      const had = this.links.length > 0;
      this.links = [];
      if (had) this.event();
    } else void this.refreshLinks(true);
  }

  /**
   * Reads the environments this machine links to in T3, at most once a minute unless forced. A
   * failure keeps the last list and never touches the connection.
   */
  refreshLinks(force = false): Promise<void> {
    const client = this.client;
    if (!this.peerLinks || !client?.ready || !this.connected) return Promise.resolve();
    const generation = this.linksGeneration;
    if (this.linksLoading?.generation === generation) return this.linksLoading.done;
    if (!force && Date.now() - this.linksAt < 60_000) return Promise.resolve();
    this.linksAt = Date.now();
    const done: Promise<void> = client.peerLinks(() => this.peerLinks).then((links) => {
      if (client !== this.client || this.stopped || generation !== this.linksGeneration || !this.peerLinks) return;
      this.links = links.slice(0, 50).flatMap((link) => linkedEnvironment(link, this.config.allowInsecureLan) ?? []);
      this.event();
    }, () => undefined).finally(() => {
      if (this.linksLoading?.done === done) this.linksLoading = undefined;
    });
    this.linksLoading = { generation, done };
    return done;
  }

  /** Whether the stored session for a route is missing, unreadable or ends within `ms`. */
  sessionEndsWithin(kind: Route['kind'], ms: number) {
    try {
      return this.store.session(this.host, kind).expiresAt - Date.now() < ms;
    } catch {
      return true;
    }
  }

  private address(route: Route) {
    return target(route.origin!, route.kind, route.kind === 't3_connect', this.config.allowInsecureLan);
  }

  private compatible() {
    return this.host.localFallback && this.host.id === this.config.t3EnvironmentId &&
      this.host.routes.some((r) => r.kind === 'local') && localHistoryReadable(this.config);
  }

  get status(): HostStatus {
    if (!this.host.enabled) return 'disabled';
    if (this.connected) return 'online';
    // Not while one address has just taken the pairing and the rest are still asked: it is about to connect.
    const { activeRoute, routes } = this.host;
    if (!activeRoute && routes.some((r) => r.health === 'unauthorized') && !routes.some((r) => r.health === 'healthy')) return 'sign_in';
    if ((!this.host.activeRoute || this.selected?.mode === 'compatibility') && this.compatible()) return 'compatibility';
    return this.lost || (!this.host.activeRoute && this.host.routes.every((r) => r.health !== 'unknown'))
      ? 'degraded' : 'connecting';
  }

  /** Whether this machine has a connection that is there, or that comes back without the person. */
  get paired() {
    return this.host.enabled && this.host.routes.some((r) => r.mode === 'rpc' && r.health !== 'unauthorized');
  }

  /** Whether a reply goes over the connection: it may write, and is there or went away less than a minute ago. */
  get takesReplies() {
    return this.paired && this.client?.canReply !== false &&
      (this.connected || Date.now() - this.lastConnectedAt < RECONNECT_MS);
  }

  /** The shared `EnvironmentView`: the stored environment, its status and nothing secret. */
  publicView(): EnvironmentView {
    return {
      ...this.host, routes: this.host.routes.map((r) => ({ ...r })), status: this.status,
      lastSyncedAt: this.lastSyncedAt, suggestedRoutes: this.hints.map(({ kind, origin }) => ({ kind, origin })),
      linkedEnvironments: this.host.enabled
        ? this.links.map((link) => ({ ...link, routeHints: link.routeHints.map((hint) => ({ ...hint })) })) : [],
      thisDevice: this.host.id === this.config.t3EnvironmentId,
    };
  }

  patch(patch: Patch) {
    if (patch.preferredRoute && !this.host.routes.some((r) => r.kind === patch.preferredRoute)) {
      throw new HostError('Pair this route first.');
    }
    // The history reader reads this device's T3 alone, so another T3 reached on this device cannot use it.
    if (patch.localFallback && (this.host.id !== this.config.t3EnvironmentId || !this.host.routes.some((r) => r.kind === 'local'))) {
      throw new HostError('Only this device can use local history.');
    }
    Object.assign(this.host, patch);
    if (!this.host.enabled) this.manager.stop();
    this.manager.select('preferredRoute' in patch);
    if (patch.enabled) void this.manager.refresh();
  }

  private setConnected(connected: boolean) {
    if (connected || this.connected) this.lastConnectedAt = Date.now();
    this.connected = connected;
  }

  private reconcile() {
    if (this.stopped) return;
    this.store.save(this.host);
    const next = this.host.routes.find((r) => r.kind === this.host.activeRoute);
    // A single dropped socket retries with jitter. A healthy alternative takes over immediately.
    const retrying = !next && !this.connected && this.host.enabled && this.selected?.health === 'offline' && this.client;
    if (this.selected !== next && !retrying) {
      this.client?.stop();
      this.client = undefined;
      this.setConnected(false);
      this.selected = next;
      if (next?.mode === 'rpc') {
        try { this.attach(next); }
        catch { this.manager.drop(next, true); return; }
      }
    }
    this.noteRefusal();
    this.event();
  }

  /**
   * Keeps with the machine when T3 first refused the pairing, until T3 takes one again. The next check stores it. A check
   * without an answer says neither.
   */
  private noteRefusal() {
    const now = Date.now();
    if (this.status === 'sign_in') {
      this.refusing = { since: this.refusing && now - this.refusing.last < PAUSE_MS ? this.refusing.since : now, last: now };
      this.host.refusedAt ??= new Date(now).toISOString();
    } else if (this.host.activeRoute) {
      this.refusing = null;
      this.host.refusedAt = undefined;
    }
  }

  /** Whether T3 has refused the pairing for this long, up to now and without a pause. */
  refusedFor(ms: number): boolean {
    const now = Date.now();
    return this.status === 'sign_in' && this.refusing !== null &&
      now - this.refusing.since > ms && now - this.refusing.last < PAUSE_MS;
  }

  private attach(route: Route) {
    const client: RpcClient = new RpcClient({
      environmentId: this.host.id, target: this.address(route), session: this.store.session(this.host, route.kind),
      accepts: (thread) => isOperatorRootThread(this.config, thread),
      held: this.held,
      onChange: (connected, unauthorized) => {
        if (client !== this.client || this.stopped) return;
        this.setConnected(connected);
        this.lost = !connected;
        if (!connected) this.manager.drop(route, unauthorized);
        else {
          route.health = 'healthy';
          route.lastSuccessAt = new Date().toISOString();
          this.manager.select();
          void this.refreshLinks(true);
        }
      },
      onEvent: (update) => {
        if (client !== this.client || this.stopped) return;
        this.lastSyncedAt = new Date().toISOString();
        this.event(update);
      },
      onDiscovery: (hints) => {
        // Hints from a peer are untrusted. A new origin must earn its own session.
        this.hints = hints.slice(0, 16).flatMap((hint) => {
          const kind = hint.kind === 'tailnet' ? 'tailscale' : 'lan';
          if (this.host.routes.some((r) => r.kind === kind)) return [];
          try { return [target(hint.httpBaseUrl, kind, false, this.config.allowInsecureLan)]; } catch { return []; }
        });
      },
    });
    this.client = client;
    client.start();
  }

  async check() {
    if (this.status === 'compatibility') {
      const result = await runT3Sql<{ ok: number }>(this.config, 'SELECT 1 AS ok', 1);
      if (result.error || result.rows[0]?.ok !== 1) throw new HostError('Local T3 history is unavailable.', 503);
      return { ok: true, mode: 'compatibility', canDispatch: false };
    }
    if (!this.client?.ready || !this.connected) throw new HostError('Wait for the machine to connect.', 503);
    const canDispatch = await this.client.check();
    return { ok: true, mode: 'rpc', canDispatch };
  }

  /** The providers' health and quota from this machine's T3, or null while it is not connected over RPC. */
  async providerLimits(): Promise<T3ProviderLimits[] | null> {
    if (!this.client?.ready || !this.connected) return null;
    return this.client.providerLimits();
  }

  async timeline(id: string) {
    if (this.status === 'compatibility' && await checkThreadExclusionStatus(this.config, id) === 'allowed') {
      return (await getThreadTimelineMessagesWithMeta(this.config, id))?.messages ?? [];
    }
    if (!this.connected || !this.client) throw offline();
    return (await this.client.timeline(id)).messages;
  }

  /** Whether T3 has a message that this app gave an ID. Throws when the thread cannot be read now. */
  async holds(id: string, messageId: string): Promise<boolean> {
    if (!this.client?.ready || !this.connected) throw offline();
    return holdsMessage(await this.client.timeline(id), messageId);
  }

  /**
   * Sends a confirmed reply. With `ask`, the thread is read from T3 first and the reply goes out only
   * while that ask is still the one the thread waits on: an agent's progress message since then is
   * fine, a person's answer, a newer closing block or a failed run that has moved on is not. A thread
   * the read shows an agent started, forked or delegated never takes a reply.
   *
   * A reply that T3 already has under `messageId`, from an earlier try, is done, and nothing else
   * counts: the agent may have answered it since. It goes over the connection alone, so that the next
   * try finds it.
   */
  async dispatch(input: Dispatch, messageId: string, ask?: ReplyAsk) {
    const data = dispatchPayload.parse(input);
    if (!this.host.enabled || data.environmentId !== this.host.id) throw new HostError('Check the machine.', 409);
    const changed = () => new HostError('The thread changed. Review the latest message in T3.', 409);
    const client = this.client;
    if (!client?.ready || !this.connected) throw offline();
    const live = await client.timeline(data.threadId);
    if (holdsMessage(live, messageId)) return { messageId };
    if (live.thread && (live.thread.id !== data.threadId || isExcludedThreadTitle(this.config, live.thread.title)
        || live.thread.archivedAt || live.thread.settledAt || live.thread.deletedAt)) throw new HostError('Thread unavailable.', 403);
    if (live.thread && !replyEligible(this.config, live.thread)) throw changed();
    // The read's own run list says which run a failed-run ask means, when the ask knows only half of it.
    if (ask && !stillOpenIn(ask, live.messages, live.runs)) throw changed();
    if (ask?.kind === 'failed' && runMovedOn(live.runs, failedRunOf(ask))) throw changed();
    if (live.runtimeRequests.some((r) => r.status === 'pending')) {
      throw new HostError('Answer the pending request in T3 first.', 409);
    }
    const busy = live.runs.some((r) => ['preparing', 'starting', 'running', 'waiting', 'queued'].includes(r.status));
    return client.dispatch(data, busy, messageId);
  }

  stop() {
    this.stopped = true;
    this.manager.stop();
    this.client?.stop();
    this.connected = false;
  }
}
