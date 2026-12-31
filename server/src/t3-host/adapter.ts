import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { askerStillIn, SIGNED_OUT } from '../access/asker.js';
import { isFile } from '../adapters/files.js';
import { t3BaseDir } from '../adapters/t3-cli.js';
import { T3_COMMAND_MISSING, configuredCommandMissing, t3InstallState, t3NotAnsweringMessage } from '../adapters/t3-install.js';
import { localHistoryReadable } from '../adapters/t3-history.js';
import { checkThreadExclusionStatus, getThreadTimelineMessagesWithMeta, runT3Sql } from '../collectors/t3.js';
import { isExcludedThreadTitle, t3ProfileProblem, t3ProfileState, threadOwner, type ThreadOrigin } from '../config.js';
import { clientName } from '../this-computer.js';
import type { RuntimeConfig } from '../types.js';
import { routeKindOf, usableTargets } from './address.js';
import { approvalNow, isStepBefore, linkOfRawItem, matchesSibling } from './approvals.js';
import { inOrder } from './asks.js';
import { Conversation, partLines } from './conversation.js';
import { launchOf, pickedPlan, planFor, setupOf, whyNotStarted, type NewThread } from './new-thread.js';
import { RouteManager } from './route-manager.js';
import type { T3ProviderLimits } from './provider-limits.js';
import type { StartIds } from './reply-ids.js';
import { RpcClient, offline, type PeerLink } from './rpc-client.js';
import type { EnvironmentStore } from './store.js';
import { authorization, checkedJson, describe, target, verifySession, type Target } from './transport.js';
import { WorkList } from './work-list.js';
import { BRAND } from '@dusk/shared/brand';
import type { EnvironmentView, LinkedEnvironmentStatus, RouteHint } from '@dusk/shared/types';
import { environmentNameSchema } from '@dusk/shared/schemas';
import { combineApprovalVersion, type Approval } from '@dusk/shared/t3-approvals';
import type { SignInAnswer } from '@dusk/shared/t3-sign-ins';
import { BASE_SCOPES, HostError, MACHINE_SCOPES, UnknownOutcome, actionItem, askedItem, dispatchPayload, environmentId, pairingCredential, routeOrder,
  type ActionItem, type ApprovalItem, type AuthSession, type Descriptor, type Dispatch, type Ending, type Environment, type HostStatus, type Patch, type Project,
  type Projection, type Provider, type QuestionItem, type RequestAnswer, type Route, type RouteKind, type RuntimeRequest, type ShellThread, type SignIn,
  type StreamEvent } from './types.js';

/** How long a reply waits for a connection that went away before it may go another way, and how long the machine keeps its page. */
const RECONNECT_MS = 60_000;
/**
 * So long without a refusal, and T3's earlier ones count no more. The computer slept, or the machine was away or turned off,
 * and Dusk may be about to renew the pairing of this device by itself.
 */
const PAUSE_MS = 3 * 60_000;
/** How many conversations of a machine are kept, the ones opened last. */
const KEPT_CONVERSATIONS = 8;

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

/** The `t3` command starts in a second, and takes many on a busy computer. */
const CREDENTIAL_MS = 20_000;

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
    '--ttl', '5m', '--label', clientName(), '--json',
  ], { timeout: CREDENTIAL_MS, maxBuffer: 16384, signal });
  return z.object({ credential: pairingCredential }).parse(JSON.parse(stdout)).credential;
}

/** A machine that a T3 links to, cut to what this app uses. */
export interface Linked {
  environmentId: string;
  label: string;
  status: LinkedEnvironmentStatus;
  /** The addresses this app can use, in T3's order. */
  targets: Target[];
  /** T3 gave addresses, and none of them is one this app can use. */
  unusable: boolean;
  /** The link may do too little on that machine for T3 to pair this app with it. */
  narrow: boolean;
}

/** What a link's access is called in T3 when it is less than full access. Only full access pairs a client. */
const NARROW_ACCESS = ['read-only', 'approval-required', 'auto-accept-edits', 'auto'];

/**
 * A link T3 reported, cut to what is shown and used. Its addresses are reduced to origins. One on the
 * reporting machine's own loopback says nothing about how to reach the linked one, so it is dropped.
 */
export function readLinked(link: PeerLink, allowInsecureLan = false): Linked | null {
  const id = environmentId.safeParse(link.environmentId);
  if (!id.success) return null;
  const label = environmentNameSchema.safeParse(link.label.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80));
  const targets = usableTargets(link.urls, allowInsecureLan).slice(0, 8);
  return {
    // A blank label falls back to the ID, cut to the label's own limit.
    environmentId: id.data, label: label.success ? label.data : id.data.slice(0, 80), status: link.status,
    targets, unusable: link.urls.length > 0 && !targets.length, narrow: NARROW_ACCESS.includes(link.access ?? ''),
  };
}

/**
 * Whether a thread T3 described just now may take a reply. Whose it is does not matter: it had a card, and the reply is
 * the person's own. A field the read leaves out is unknown, not a refusal; the stream already let the thread in.
 */
export function replyEligible(config: RuntimeConfig, thread: ThreadOrigin): boolean {
  return threadOwner(config, thread) !== null;
}

/** T3 itself asks for a choice or an approval, which only its own app can give. */
export const T3_ASKS = 'T3 waits for an answer to a question or an approval first. Answer it in T3.';

/** A read of a thread holds its newest messages only, and names the message that started each run. */
const holdsMessage = ({ messages, runs }: Projection, id: string) =>
  messages.some((m) => m.id === id) || runs.some((r) => r.userMessageId === id);

/** A question or an approval as T3 has it now. `item` names its words, `sibling` its action entry, and `approval` what a card shows. */
export type RequestNow = RuntimeRequest & {
  item: QuestionItem | ApprovalItem | null;
  sibling: ActionItem | null;
  /** Combined version of `approval_request` + `sibling` (matching `CardApproval.version`), or null. */
  cardVersion: string | null;
  approval: Approval | null;
};

/** The statuses of a run that is not over. */
const UNDER_WAY = ['preparing', 'starting', 'running', 'waiting', 'queued'];

/** Why an answer to a machine that was paired for reading alone does not go out. */
export const cannotAnswer = (name: string) =>
  new HostError(`${name} can be read, but not answered. Open Settings, Machines to allow replies.`, 403);

/** Who gave an address of a machine: this device's T3 in its link, or the machine's own T3. */
export type AddressSource = 'link' | 'machine' | 'connect';

/** The least time between two tries of an address that did not answer. T3 Connect goes through T3's relay. */
const TRY_AGAIN_MS = 14_000;
const TRY_CONNECT_AGAIN_MS = 60_000;
/** How often a machine is asked for its own T3 Connect address. */
const CONNECT_STATE_MS = 5 * 60_000;
/** A connection lost this long ago waits long between its tries, so a route that answers starts it anew. */
const LOST_MS = 10_000;

export class T3HostAdapter {
  readonly manager: RouteManager;
  /** The projects and threads of this machine, an agent's too. They stay while it is away. */
  readonly work = new WorkList();
  /** Called when that list says something else. */
  onWork?: () => void;
  /** Since when T3 has refused the pairing without a pause, as far as this run of the server saw, and when it last did. */
  private refusing: { since: number; last: number } | null = null;
  private client?: RpcClient;
  private selected?: Route;
  /** The route of the connection that is there, or that was there last. */
  private lastUsed?: Route;
  /** Where the machine's T3 says it answers on its networks, https first, also where this app never connects to. */
  private ownPages: readonly RouteHint[] = [];
  private stopped = false;
  private connected = false;
  private onTheWay = 0;
  /** When the connection was last there. A machine this inbox just took up counts from now. */
  private lastConnectedAt = Date.now();
  private lost = false;
  /** Whether T3 has answered since the connection was lost, and took no new one. */
  tookNone = false;
  /** When the connection was last lost, while it is. */
  private lostAt: number | null = null;
  private lastSyncedAt: string | null = null;
  /** What the machine's session may do on each route, as T3 last said. */
  private scopes = new Map<RouteKind, readonly string[]>();
  /** Of threads that only T3 itself can tell: whether its own command opened them. That never changes. */
  private readonly openers = new Map<string, boolean>();
  /** The addresses T3 gave for this machine, by who gave them. */
  private given = new Map<AddressSource, readonly Target[]>();
  private triedAt = new Map<string, number>();
  private learning?: Promise<void>;
  private learnAgain = false;
  private connectReadAt = -Infinity;
  /** Whether the server advertises peer links. One that does not refuses every question about them. */
  private peerLinks = false;
  private links: Linked[] = [];
  /** T3 gave addresses with its links, not names alone. */
  private linksDetailed = false;
  /** When the question was asked that these links answer. */
  private linksReadAt = -Infinity;
  /** T3 will not name them on this connection. */
  private linksRefused = false;
  private linksAt = 0;
  /** Counts changes to what the server advertises, so an answer to an older question is dropped. */
  private linksGeneration = 0;
  /** The question that is out, and the one that follows it. */
  private linksLoading?: { generation: number; done: Promise<void>; next?: Promise<void> };
  private readonly conversations = new Map<string, Conversation>();
  /** The host's provider catalog as last reported over RPC, used to resolve a thread's or run's driver. */
  private providers: readonly Provider[] = [];

  constructor(readonly host: Environment, private readonly config: RuntimeConfig,
    private readonly store: EnvironmentStore, private readonly event: (event?: StreamEvent) => void,
    /** The threads of this machine the inbox holds, each with its last row. */
    private readonly held: () => ReadonlyMap<string, { row: ShellThread; news?: number }> = () => new Map()) {
    const look = async (route: Route, signal: AbortSignal) => {
      const info = await describe(this.address(route), signal, host.id);
      this.described(info);
    };
    this.manager = new RouteManager(host, async (route, signal) => {
      // A route to this device reaches the T3 on this computer. It is not used while that T3 is another
      // profile than this inbox's, or one whose profile cannot be read: the machine is offline.
      const refused = route.kind === 'local' ? t3ProfileProblem(config) : null;
      if (refused) throw new HostError(refused, 503);
      if (route.mode === 'compatibility') {
        if (!this.compatible()) throw new HostError('Local history is unavailable.', 503);
        return;
      }
      await look(route, signal);
      this.scopes.set(route.kind, await verifySession(this.address(route), store.session(host, route.kind), signal));
    }, () => this.reconcile(), undefined, look);
    this.manager.connection = (route) => route === this.selected && this.client?.open
      ? { heard: this.client.heard, loading: this.client.loading } : undefined;
  }

  /** Notes what the server said about itself. A server that starts offering peer links is asked at once. */
  described(info: Pick<Descriptor, 'capabilities'>) {
    const supported = info.capabilities?.peerLinks === true;
    if (supported === this.peerLinks) return;
    this.peerLinks = supported;
    this.linksRefused = false;
    // A read still on its way answered the server as it was: its answer no longer counts.
    this.linksGeneration++;
    if (!supported) {
      const had = this.links.length > 0;
      this.links = [];
      this.linksReadAt = -Infinity;
      this.linksDetailed = false;
      if (had) this.event();
    } else void this.refreshLinks(true);
  }

  /**
   * Reads the environments this machine links to in T3, at most once in `everyMs` unless forced. A
   * failure keeps the last list and never touches the connection. Forced while a question is out, it
   * asks once more after that one, whose answer may be from before what just changed.
   */
  refreshLinks(force = false, everyMs = 60_000): Promise<void> {
    const client = this.client;
    if (!this.peerLinks || !client?.ready || !this.connected) return Promise.resolve();
    const generation = this.linksGeneration;
    const out = this.linksLoading;
    if (out?.generation === generation) {
      if (force) out.next ??= out.done.then(() => this.refreshLinks(true));
      return out.next ?? out.done;
    }
    if (!force && Date.now() - this.linksAt < everyMs) return Promise.resolve();
    const askedAt = this.linksAt = Date.now();
    const outdated = () => client !== this.client || this.stopped || generation !== this.linksGeneration || !this.peerLinks;
    const done: Promise<void> = client.peerLinks(() => this.peerLinks).then((links) => {
      if (outdated()) return;
      this.links = links.flatMap((link) => readLinked(link, this.config.allowInsecureLan) ?? []);
      // Names alone say nothing about where the machines are, unless there are none.
      this.linksDetailed = !links.length || links.some((link) => link.status !== 'unknown');
      this.linksReadAt = askedAt;
      this.linksRefused = false;
      this.event();
    }, (error) => {
      // A T3 that did not answer is asked again. One that refuses, or answers in a way not known here, does so again.
      if (!outdated()) this.linksRefused = !(error instanceof HostError && error.status === 503);
    }).finally(() => {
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
    return target(route.origin!, route.kind, this.config.allowInsecureLan, route.unencrypted);
  }

  /** This device, or another T3 on it. It is reached over the loopback and needs no other route. */
  private get here() {
    return this.host.id === this.config.t3EnvironmentId || this.host.routes.some((r) => r.kind === 'local');
  }

  private get active() {
    return this.host.routes.find((r) => r.kind === this.host.activeRoute);
  }

  /**
   * Whether T3 lets this app answer this machine's threads. A pairing by an earlier version may only
   * read them. True until T3 said, and for local history, which the `t3` command answers.
   */
  get canReply(): boolean {
    const route = this.active ?? this.selected;
    const scopes = route?.mode === 'rpc' ? this.scopes.get(route.kind) : undefined;
    return !scopes || scopes.includes('orchestration:operate');
  }

  /** What is stored for each route over T3's interface, also what T3 refused or ended. The route in use comes first. */
  private stored(): (AuthSession & { refused: boolean })[] {
    return this.host.routes.filter((r) => r.mode === 'rpc').sort((a, b) => Number(b === this.active) - Number(a === this.active))
      .flatMap((route) => {
        try { return { ...this.store.session(this.host, route.kind), refused: route.health === 'unauthorized' }; } catch { return []; }
      });
  }

  /** Every session of this machine that T3 may still take, once each. The one in use comes first. */
  sessions(): AuthSession[] {
    const all = this.stored().filter((session) => !session.refused && session.expiresAt > Date.now());
    return all.filter((session, i) => all.findIndex(({ token }) => token === session.token) === i);
  }

  /**
   * What this machine's T3 lists this app by, each name with the time its last entry ends. T3 keeps a session that a newer
   * one took the place of, also after it refused the newer one. The name is empty for one from an earlier version. `except`
   * is the token of a session whose own entry is left out.
   */
  entries(except?: string): Record<string, number> {
    const names: Record<string, number> = {}, stored = this.stored();
    // Every address reaches the same T3, so a session it refused on one is over on the others too.
    const out = [except, ...stored.filter((session) => session.refused).map((session) => session.token)];
    for (const { token, name = '', expiresAt, earlier } of stored) {
      const own = out.includes(token) ? {} : { [name]: expiresAt };
      for (const [one, until] of [...Object.entries(own), ...Object.entries(earlier ?? {})]) {
        if (until > Date.now()) names[one] = Math.max(until, names[one] ?? 0);
      }
    }
    return names;
  }

  /**
   * The session the machine's routes share: the one in use, else one T3 has not refused. All of a
   * machine's addresses reach the same T3, which takes the session on each.
   */
  session(): AuthSession | null {
    return this.sessions()[0] ?? null;
  }

  /** The address in use and its session, while this is another machine that is connected and the session ends within `ms`. */
  endingWithin(ms: number): { to: Target; session: AuthSession } | null {
    const route = this.active;
    if (!this.connected || !route || this.here || !this.sessionEndsWithin(route.kind, ms)) return null;
    try {
      return { to: this.address(route), session: this.store.session(this.host, route.kind) };
    } catch {
      return null;
    }
  }

  /**
   * Goes over to the next session on every address, once this machine's T3 is known to take it. One that was paired by
   * itself and may do more keeps its own. `earlier` names T3's other entries, now also that of the session before. The
   * connection starts over at once: the one that T3 shows as connected is then the one whose end ends this app's access.
   */
  renew(session: AuthSession, earlier: Record<string, number>) {
    const routes = this.host.routes.filter((r) => r.mode === 'rpc' && !this.mayMore(r, session));
    this.store.pair(this.host, routes.map((r) => r.kind), { ...session, earlier });
    // What T3 said of the session before on an address is no word on this one.
    const refused = routes.filter((r) => r.health === 'unauthorized');
    for (const { kind } of routes) this.scopes.delete(kind);
    for (const route of refused) route.health = 'unknown';
    this.disconnect();
    this.manager.select();
    for (const route of refused) void this.manager.ask(route);
  }

  /** Whether T3 still takes the session of a route, and for something that it would not take this one for. */
  private mayMore(route: Route, than: AuthSession) {
    if (route.health === 'unauthorized') return false;
    try {
      const own = this.store.session(this.host, route.kind), scopes = this.scopes.get(route.kind) ?? own.scopes;
      return own.expiresAt > Date.now() && MACHINE_SCOPES.some((scope) => scopes.includes(scope) && !than.scopes.includes(scope));
    } catch {
      return false;
    }
  }

  /** Whether something the person sends there is on its way, such as a reply. A connection that starts over would cut it off. */
  get sending() { return this.onTheWay > 0; }

  /** Counts it as such from its first look at the thread to the last answer of this machine's T3. */
  async whole<T>(sent: Promise<T>): Promise<T> {
    this.onTheWay++;
    try { return await sent; } finally { this.onTheWay--; }
  }

  /**
   * Notes that this machine's T3 may list this app by one more name until then, so that a disconnect says that one too.
   * Returns the names without it, for when that session is the one in use.
   */
  noteEntry(name: string, until: number): Record<string, number> {
    const route = this.active;
    if (!route) throw offline();
    const before = this.entries(), session = this.store.session(this.host, route.kind);
    this.store.pair(this.host, route.kind, { ...session, earlier: { ...session.earlier, [name]: until } });
    return before;
  }

  /** Every address T3 gave for this machine, once each, https before plain http. */
  private addresses(): Target[] {
    const all = [...this.given.values()].flat();
    return all.filter((to, i) => all.findIndex((other) => other.origin === to.origin) === i)
      .sort((a, b) => Number(b.origin.startsWith('https:')) - Number(a.origin.startsWith('https:')));
  }

  /** Notes the addresses T3 gave for this machine, and tries any that are new. */
  offer(source: AddressSource, targets: readonly Target[]) {
    const known = new Set(this.addresses().map((to) => to.origin));
    this.given.set(source, targets);
    if (targets.some((to) => !known.has(to.origin))) void this.learn(true);
  }

  /** The kinds of address T3 gave for this machine or it is paired on. */
  get kinds(): Set<RouteKind> {
    return new Set([...this.host.routes, ...this.addresses()].map((r) => r.kind));
  }

  /**
   * Turns the addresses T3 gave into routes. One is used only after it answered with this machine's
   * ID, and then gets the machine's session. A route that answers is kept. One that is offline moves
   * to another address of its kind that answers.
   */
  learn(force = false): Promise<void> {
    if (this.learning) {
      this.learnAgain ||= force;
      return this.learning;
    }
    const pass = this.tryAddresses(force).finally(() => {
      this.learning = undefined;
      if (this.learnAgain) {
        this.learnAgain = false;
        void this.learn(true);
      }
    });
    return this.learning = pass;
  }

  private async tryAddresses(force: boolean) {
    if (this.stopped || !this.host.enabled || this.here) return;
    await Promise.all(routeOrder.map(async (kind) => {
      const route = this.host.routes.find((r) => r.kind === kind);
      if (route && !this.replaceable(route)) return;
      for (const to of this.addresses()) {
        if (to.kind !== kind || to.origin === route?.origin) continue;
        const wait = kind === 't3_connect' && this.host.activeRoute ? TRY_CONNECT_AGAIN_MS : TRY_AGAIN_MS;
        if (!force && Date.now() - (this.triedAt.get(to.origin) ?? -Infinity) < wait) continue;
        this.triedAt.set(to.origin, Date.now());
        try {
          await describe(to, AbortSignal.timeout(3500), this.host.id);
        } catch {
          continue;
        }
        if (await this.adopt(to)) return;
      }
    }));
  }

  /** T3 has taken a connection, and the machine's thread list is on its way. */
  get loading() { return this.client?.loading ?? false; }

  /** Whether another address may take a route's place. Not once T3 has taken a new connection on it, whose list would start over. */
  private replaceable(route: Route) {
    return route.health === 'offline' && !(route === this.selected && this.client?.open);
  }

  /** Makes an address that answered as this machine its route of that kind, and checks it. */
  private async adopt(to: Target): Promise<boolean> {
    const prior = this.host.routes.find((r) => r.kind === to.kind);
    if (this.stopped || !this.host.enabled || (prior && !this.replaceable(prior))) return true;
    const session = this.session();
    if (!session) return false;
    // The route whose place this one takes may be the one that kept the names of the other entries.
    const earlier = this.entries(session.token);
    const before = this.host.routes;
    const route: Route = { kind: to.kind, origin: to.origin, health: 'unknown', latencyMs: null, mode: 'rpc',
      successes: 0, checkedAt: null, lastSuccessAt: null };
    this.host.routes = [...before.filter((r) => r !== prior), route]
      .sort((a, b) => routeOrder.indexOf(a.kind) - routeOrder.indexOf(b.kind));
    try {
      this.store.pair(this.host, to.kind, { ...session, earlier });
    } catch {
      this.host.routes = before;
      return false;
    }
    await this.manager.ask(route);
    return true;
  }

  /**
   * Asks the machine for its own T3 Connect address, for when this device's link lacks it. T3's
   * answer also names the account, which is not read.
   */
  private async readConnectAddress() {
    const route = this.active;
    if (this.here || !route || !this.scopes.get(route.kind)?.includes('relay:read')) return;
    if (Date.now() - this.connectReadAt < CONNECT_STATE_MS) return;
    this.connectReadAt = Date.now();
    try {
      const { linked, tunnelHostname } = z.object({ linked: z.boolean().optional(), tunnelHostname: z.string().max(253).nullish() })
        .parse(await checkedJson(this.address(route), '/api/connect/link-state', AbortSignal.timeout(5000),
          { headers: authorization(this.store.session(this.host, route.kind)) }));
      this.offer('connect', linked !== false && tunnelHostname ? usableTargets(['https://' + tunnelHostname]) : []);
    } catch {
      // Asked again a minute from now. The machine works without it.
      this.connectReadAt = Date.now() - CONNECT_STATE_MS + 60_000;
    }
  }

  /**
   * Routes paired one by one, or by an earlier version, may hold different sessions. Once T3 accepts
   * one that may reply, a route whose own is refused, unreadable or may only read takes it too. This
   * device's own route keeps its session, which its `t3` command renews.
   */
  private shareSession() {
    const best = [...this.host.routes].sort((a, b) => Number(b === this.active) - Number(a === this.active))
      .find((r) => r.mode === 'rpc' && r.health === 'healthy' && this.scopes.get(r.kind)?.includes('orchestration:operate'));
    if (!best || this.host.routes.length < 2) return;
    try {
      const session = this.store.session(this.host, best.kind);
      const behind = this.host.routes.filter((r) => {
        if (r === best || r.mode !== 'rpc' || r.kind === 'local') return false;
        try {
          const own = this.store.session(this.host, r.kind);
          return own.token !== session.token &&
            (r.health === 'unauthorized' || !(this.scopes.get(r.kind) ?? own.scopes).includes('orchestration:operate'));
        } catch {
          return true;
        }
      });
      if (!behind.length) return;
      this.store.pair(this.host, behind.map((r) => r.kind), { ...session, earlier: this.entries(session.token) });
      for (const route of behind) {
        this.scopes.delete(route.kind);
        if (route.health === 'unauthorized') route.health = 'unknown';
        if (route === this.selected) this.disconnect();
        void this.manager.ask(route);
      }
    } catch {
      // Each route keeps its own session.
    }
  }

  /** Checks this machine again now, as the operator asked, without waiting for its next turn. */
  async retry() {
    if (!this.connected) this.lostAt = 0;
    await Promise.all([this.manager.refresh(true), this.learn(true)]);
  }

  /** One pass of the server's own check: every route that is due, and the addresses T3 gave. */
  async refresh() {
    await this.manager.refresh();
    if (this.connected) void this.readConnectAddress();
    void this.learn();
  }

  private compatible() {
    return this.host.localFallback && this.host.id === this.config.t3EnvironmentId &&
      this.host.routes.some((r) => r.kind === 'local') && localHistoryReadable(this.config);
  }

  get status(): HostStatus {
    if (!this.host.enabled) return 'disabled';
    if (this.connected) return 'online';
    // Not while its connection is open, or one address has just taken the pairing and the rest are still asked.
    const { activeRoute, routes } = this.host;
    if (!this.client?.open && !activeRoute && routes.some((r) => r.health === 'unauthorized') && !routes.some((r) => r.health === 'healthy')) return 'sign_in';
    if ((!this.host.activeRoute || this.selected?.mode === 'compatibility') && this.compatible()) return 'compatibility';
    if (this.client?.arriving) return 'connecting';
    return this.lost || (!this.host.activeRoute && this.host.routes.every((r) => r.health !== 'unknown'))
      ? 'degraded' : 'connecting';
  }

  /** When T3 last said something of its threads, and over which connection. Null while there is none. */
  get spoke(): { at: number; connection: number } | null {
    return this.connected && this.client?.ready ? { at: this.client.spokeAt, connection: this.client.connection } : null;
  }

  takeFlowThreads(ids: string[]): void {
    this.client?.takeFlowThreads(ids);
  }

  /** Whether T3 tells over the connection what happens in a thread at work. */
  follows(threadId: string): boolean {
    return this.client?.follows(threadId) ?? false;
  }

  /** Whether T3 is still asked for messages of threads that no agent works in any more. */
  get catchingUp(): boolean {
    return this.client?.catchingUp ?? false;
  }

  /** Whether this machine has a connection that is there, or that comes back without the person. */
  get paired() {
    return this.host.enabled && this.host.routes.some((r) => r.mode === 'rpc' && r.health !== 'unauthorized');
  }

  /** Whether a reply goes over the connection: it may write, and is there or went away less than a minute ago. */
  get takesReplies() {
    return this.paired && this.canReply && this.downMs < RECONNECT_MS;
  }

  /** Whether threads start here over the connection. While it is away none can, and the machine's state says so. */
  get startsThreads() {
    return this.paired && this.canReply;
  }

  /** How long this machine has had no connection. A machine this inbox just took up counts from then. */
  get downMs() {
    return this.connected ? 0 : Date.now() - this.lastConnectedAt;
  }

  /**
   * The addresses at which a browser finds this machine's T3, the one in use first. It signs in there itself and gets
   * nothing from this app, so plain http on a local network is one too, and so is one where T3 refuses this app. T3
   * Connect's are for T3's own programs. One that stopped answering stays for a minute, because a T3 that starts again
   * is back sooner.
   */
  get pages(): RouteHint[] {
    const { lastUsed } = this;
    const lately = this.downMs < RECONNECT_MS;
    const answering = this.host.routes.filter(({ health }) => health === 'healthy' || health === 'unauthorized');
    const reached = [...(lastUsed && (lately || answering.includes(lastUsed)) ? [lastUsed] : []), ...answering]
      .flatMap(({ kind, origin }) => (origin && kind !== 't3_connect' ? [{ kind, origin }] : []));
    if (!reached.length && !lately) return [];
    // Where the T3 on this computer says it is, it is. This app has not tried what another machine says of itself.
    const all = this.host.id === this.config.t3EnvironmentId ? [...reached, ...this.ownPages] : reached;
    return all.filter((page, i) => all.findIndex(({ origin }) => origin === page.origin) === i);
  }

  /** The machines this one links to in T3, whether T3 said where they are, and when it was asked for that answer. */
  linked(): { links: readonly Linked[]; detailed: boolean; at: number } {
    return this.host.enabled ? { links: this.links, detailed: this.linksDetailed, at: this.linksReadAt }
      : { links: [], detailed: false, at: -Infinity };
  }

  /** Since when this machine is connected, or null while it is not. */
  get connectedSince(): number | null {
    return this.connected ? this.lastConnectedAt : null;
  }

  /** Whether this machine's T3 can be asked now what it links to. */
  get namesLinks(): boolean {
    return this.connected && this.peerLinks && !this.linksRefused;
  }

  /** The stored environment and its status, with nothing secret. Its state and its links are added to it. */
  publicView(): Omit<EnvironmentView, 'connection' | 'linkedEnvironments'> {
    return {
      ...this.host, routes: this.host.routes.map((r) => ({ ...r })), status: this.status,
      lastSyncedAt: this.lastSyncedAt, thisDevice: this.host.id === this.config.t3EnvironmentId,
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

  private disconnect() {
    this.client?.stop();
    this.client = undefined;
    this.setConnected(false);
    this.selected = undefined;
    this.lostAt = null;
    this.providers = [];
  }

  private reconcile() {
    if (this.stopped) return;
    this.store.save(this.host);
    this.shareSession();
    const next = this.active;
    // A client that lost its connection waits longer each time. Once its route answers again, a new one starts now.
    // Not while T3 has taken the next one already, which would start its list over.
    if (next && next === this.selected && !this.connected && !this.client?.open && this.lostAt !== null &&
        Date.now() - this.lostAt > LOST_MS) this.disconnect();
    // A single dropped socket retries with jitter. A healthy alternative takes over immediately.
    const retrying = !next && !this.connected && this.host.enabled && this.selected?.health === 'offline' && this.client;
    if (this.selected !== next && !retrying) {
      this.disconnect();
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
    const session = this.store.session(this.host, route.kind);
    const scopes = this.scopes.get(route.kind) ?? session.scopes;
    this.scopes.set(route.kind, scopes);
    const flow = this.config.flowThreads;
    const client: RpcClient = new RpcClient({
      environmentId: this.host.id, target: this.address(route), session: { ...session, scopes: [...scopes] },
      owner: (thread) => threadOwner(this.config, thread),
      openers: this.openers,
      byFlow: flow && ((id) => this.host.id === this.config.t3EnvironmentId && flow.has(id)),
      keepForFlow: Boolean(this.config.flowFile && this.host.id === this.config.t3EnvironmentId),
      held: this.held,
      onList: (raw, first) => {
        if (client !== this.client) return;
        const { revision } = this.work;
        this.work.take(raw, first);
        if (this.work.revision !== revision) this.onWork?.();
      },
      onChange: (connected, unauthorized) => {
        if (client !== this.client || this.stopped) return;
        if (connected) {
          this.tookNone = false;
          this.lastUsed = route;
        } else if (!this.connected && route.health === 'healthy') this.tookNone = true;
        this.setConnected(connected);
        this.lost = !connected;
        this.lostAt = connected ? null : Date.now();
        if (!connected) this.manager.drop(route, unauthorized);
        else {
          route.health = 'healthy';
          route.lastSuccessAt = new Date().toISOString();
          this.manager.select();
          this.linksRefused = false;
          void this.refreshLinks(true);
          void this.readConnectAddress();
          void this.learn();
        }
      },
      onEvent: (update) => {
        if (client !== this.client || this.stopped) return;
        if (update.type === 'catalog') this.providers = update.providers;
        this.lastSyncedAt = new Date().toISOString();
        this.event(update);
      },
      onDiscovery: (hints) => {
        if (client !== this.client) return;
        const addresses = hints.map((hint) => hint.httpBaseUrl);
        this.ownPages = addresses.flatMap((address) => {
          const kind = routeKindOf(address);
          return kind === 'lan' || kind === 'tailscale' ? [{ kind, origin: new URL(address).origin }] : [];
        }).sort((a, b) => Number(b.origin.startsWith('https:')) - Number(a.origin.startsWith('https:'))).slice(0, 8);
        // The machine's own T3 says where it is. Each address must still answer as this machine before use.
        this.offer('machine', usableTargets(addresses, this.config.allowInsecureLan));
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

  /** Has this machine's T3 look again at how one plan stands. What it finds comes with its list of plans. */
  async refreshPlan(instanceId: string): Promise<void> {
    if (!this.client?.ready || !this.connected) {
      throw new HostError(`${this.host.name} is not connected, so ${BRAND.name} cannot check now.`, 503);
    }
    await this.client.refreshPlan(instanceId).catch((error: unknown) => {
      // A T3 that cannot look again on request still says by itself what changed.
      if (!(error instanceof HostError) || error.status !== 502) throw error;
    });
  }

  /** The same as T3 sent it last by itself, without asking. */
  get sentLimits(): readonly T3ProviderLimits[] | null {
    return this.client?.ready && this.connected ? this.client.sentLimits : null;
  }

  async timeline(id: string) {
    if (this.status === 'compatibility' && await checkThreadExclusionStatus(this.config, id) === 'allowed') {
      return (await getThreadTimelineMessagesWithMeta(this.config, id))?.messages ?? [];
    }
    if (!this.connected || !this.client) throw offline();
    return [...inOrder(await this.client.timeline(id))];
  }

  /** A thread as T3 has it now. Throws when it cannot be read. */
  async read(id: string): Promise<Projection> {
    if (!this.client?.ready || !this.connected) throw offline();
    return this.client.timeline(id);
  }

  /** How a thread came to its newest message, and what changed on the way, as T3 says just now. */
  async ending(id: string): Promise<Ending> {
    if (!this.client?.ready || !this.connected) throw offline();
    return this.client.ending(id);
  }

  /**
   * The conversation of a thread a person started on this machine, also one that has left the list. The last
   * few are kept, so that reading further back goes on from where it was.
   */
  conversation(id: string): Conversation {
    const kept = this.conversations.get(id) ?? new Conversation(this.reader(id));
    this.conversations.delete(id);
    this.conversations.set(id, kept);
    if (this.conversations.size > KEPT_CONVERSATIONS) this.conversations.delete(this.conversations.keys().next().value!);
    return kept;
  }

  /** What T3 says of one thread, each time as it is now. */
  reader(id: string) {
    const client = () => {
      if (!this.client?.ready || !this.connected) throw offline();
      return this.client;
    };
    return {
      newest: async () => {
        const live = await client().newest(id);
        const { thread } = live;
        // The old copy of a thread that moved to another machine takes no reply, but can still be read.
        if (thread?.id !== id || thread.deletedAt || !replyEligible(this.config, { ...thread, handoff: null })) {
          throw new HostError('Thread unavailable.', 403);
        }
        return live;
      },
      news: () => {
        const spoke = this.spoke;
        const thread = this.held().get(id);
        if (!spoke || thread?.news === undefined || thread.row.deletedAt ||
            !replyEligible(this.config, { ...thread.row, handoff: null })) return null;
        const active = Boolean(thread.row.activeRunId);
        if (active && !this.follows(id)) return null;
        return { key: `${spoke.connection}/${thread.news}`, active };
      },
      part: async (cursor: string | null, ms?: number) => client().part(id, cursor, ms),
      find: async (query: string, at: Parameters<RpcClient['find']>[2]) => client().find(id, query, at),
      said: async (messageId: string) => {
        const part = await client().said(id, messageId);
        return partLines(part)[0] ?? (part.entries.length ? 'gone' as const : null);
      },
    };
  }

  /** Whether T3 has a message that this app gave an ID. Throws when the thread cannot be read now. */
  async holds(id: string, messageId: string): Promise<boolean> {
    return holdsMessage(await this.read(id), messageId);
  }

  /**
   * Sends a confirmed reply, and says what it is called in T3. The thread is read from T3 first, and `look`
   * says what that read holds for the reply: what keeps it back, such as an ask that was answered since, or the
   * message there that is this very one. A thread the read shows to be a fork, or at work for another one, never
   * takes a reply.
   *
   * A reply that T3 already has under `messageId`, from an earlier try, is done, and nothing else
   * counts: the agent may have answered it since. It goes over the connection alone, so that the next
   * try finds it. With `settled` it also goes into a settled thread.
   */
  async dispatch(input: Dispatch, messageId: string, look?: (live: Projection) => HostError | string | null, settled = false) {
    const data = dispatchPayload.parse(input);
    if (data.environmentId !== this.host.id) throw new HostError('Check the machine.', 409);
    const client = this.answering();
    const live = await client.timeline(data.threadId);
    if (holdsMessage(live, messageId)) return { messageId };
    this.checkThread(live, data.threadId, settled);
    const found = look?.(live);
    if (found instanceof HostError) throw found;
    if (found) return { messageId: found };
    if (live.runtimeRequests.some((r) => r.status === 'pending')) throw new HostError(T3_ASKS, 409);
    if (!askerStillIn()) throw new HostError(SIGNED_OUT, 409);
    const busy = live.runs.some((r) => UNDER_WAY.includes(r.status));
    return client.dispatch(data, busy, messageId);
  }

  /** The connection that takes an answer now. */
  private answering(): RpcClient {
    if (!this.host.enabled) throw new HostError('Check the machine.', 409);
    if (!this.client?.ready || !this.connected) throw offline();
    if (!this.canReply) throw cannotAnswer(this.host.name);
    return this.client;
  }

  /** Fails when a thread takes no answer from here, by what T3 says of it just now. */
  private checkThread({ thread }: Projection, id: string, settled = false) {
    if (!thread) return;
    if (thread.id !== id || isExcludedThreadTitle(this.config, thread.title) || thread.archivedAt || (thread.settledAt && !settled) ||
        thread.deletedAt) throw new HostError('Thread unavailable.', 403);
    if (!replyEligible(this.config, thread)) throw new HostError('The thread changed. Review the latest message in T3.', 409);
  }

  /** Resolves the provider driver of a thread or run from this host's catalog, or null when unknown. */
  private driverOf(threadId: string, live: Projection, entry: unknown): string | null {
    const runId = linkOfRawItem(entry)?.runId;
    const runProvider = runId ? live.runs.find((one) => one.id === runId)?.providerInstanceId : undefined;
    const instanceId = runProvider ?? live.thread?.providerInstanceId ?? this.held().get(threadId)?.row.providerInstanceId ?? null;
    return instanceId ? this.providers.find((one) => one.instanceId === instanceId)?.driver ?? null : null;
  }

  /**
   * What T3 says of a question or an approval just now: how it stands, its words (and sibling action entry, when present)
   * and, once it is over, what was answered. Null when T3 no longer has it. Without `itemId` it says only how it stands.
   */
  async request(threadId: string, requestId: string, itemId: string | null, siblingId: string | null = null): Promise<RequestNow | null> {
    if (!this.client?.ready || !this.connected) throw offline();
    const { live, entry, sibling } = await this.client.request(threadId, itemId, siblingId);
    this.checkThread(live, threadId);
    const request = live.runtimeRequests.find(({ id }) => id === requestId);
    if (!request) return null;
    // An agent goes on to its next step under the same ID, and T3 can have the request of that before its words.
    if (isStepBefore(request, entry)) throw new HostError('T3 is still writing down what the agent asks now. Try again in a moment.', 409);
    const item = askedItem(entry);
    const parsedAction = sibling ? actionItem.safeParse(sibling).data ?? null : null;
    const isApprovalEntry = item !== null && 'version' in item && item.requestId === requestId;
    const matchedAction = isApprovalEntry && parsedAction && matchesSibling(item, parsedAction) ? parsedAction : null;
    const matchedSibling = matchedAction ? sibling : null;
    const folder = live.providerSessions?.find(({ id }) => id === request.responseCapability?.providerSessionId)?.cwd ?? null;
    const fallbackDriver = this.driverOf(threadId, live, entry);
    return {
      ...request,
      answers: request.answers ?? (item && 'answers' in item ? item.answers : null),
      item: item?.requestId === requestId ? item : null,
      sibling: matchedAction,
      cardVersion: isApprovalEntry ? combineApprovalVersion(item.version, matchedAction?.version ?? null) : null,
      approval: approvalNow(request, entry, folder, matchedSibling, { fallbackDriver }),
    };
  }

  /** What T3 has just now of a sign-in that it asks for. Null when it has none by that ID, undefined when it cannot be read here. */
  async signIn(threadId: string, itemId: string): Promise<SignIn | null | undefined> {
    if (!this.client?.ready || !this.connected) throw offline();
    return this.client.signIn(threadId, itemId);
  }

  /** Hands T3 what `decide` makes of what T3 says of a sign-in just now. It sends nothing when that fails, and never waits for a machine that is away. */
  async answerSignIn(threadId: string, itemId: string, decide: (now: SignIn | null | undefined) => SignInAnswer): Promise<void> {
    const client = this.answering();
    const [{ live }, now] = await Promise.all([client.request(threadId, null), client.signIn(threadId, itemId)]);
    // Every T3 says how a thread stands. One of which that is not known gets nothing that a person typed.
    if (!live.thread) throw new HostError('Thread unavailable.', 403);
    this.checkThread(live, threadId);
    const answer = decide(now);
    if (!askerStillIn()) throw new HostError(SIGNED_OUT, 409);
    await this.answering().answerSignIn(threadId, itemId, answer);
  }

  /** Sends what `decide` makes of what T3 says of a request just now. It sends nothing when that gives none, or fails. */
  async respond(threadId: string, requestId: string, itemId: string | null,
    decide: (now: RequestNow | null) => { commandId: string; answer: RequestAnswer } | null, siblingId: string | null = null): Promise<void> {
    this.answering();
    const command = decide(await this.request(threadId, requestId, itemId, siblingId));
    if (!command) return;
    if (!askerStillIn()) throw new HostError(SIGNED_OUT, 409);
    await this.answering().respond(threadId, requestId, command.commandId, command.answer);
  }

  /**
   * Starts a thread on this machine and says which one it is. What the person did not pick is as T3 is set to there,
   * read right before. `offers` says whether the plan they picked is still there, by the plans T3 names now. The same
   * `ids` never make a second thread, however often they go out.
   */
  async startThread(asked: NewThread, ids: StartIds, project: Project, offers: (plans: readonly T3ProviderLimits[]) => boolean): Promise<string> {
    const { name } = this.host;
    if (!this.host.enabled) throw new HostError(`${name} is turned off in Machines. Turn it on there first.`, 409);
    if (this.status === 'sign_in') throw new HostError(`Pair ${name} again in Machines first.`, 409);
    if (!this.canReply) throw new HostError(`${name} can be read, but no thread can start there. Open Settings, Machines to allow it.`, 403);
    const client = this.client;
    if (!client?.ready || !this.connected) throw offline();
    // A T3 that refuses to say so has said nothing of the start, which an earlier try may have made. So it counts as not known.
    const now = await client.newThreadConfig().catch((error: unknown) => {
      if (error instanceof HostError && error.status === 502) return null;
      throw error;
    });
    const machine = now && setupOf(now.settings, now.providers, [...this.held().values()].map(({ row }) => row));
    const plan = asked.plan ? pickedPlan(asked.plan) : machine && planFor(machine, project, Date.now());
    if (machine && !plan) throw new HostError(`T3 on ${name} has no plan that can run now. Sign in to one there first.`, 409);
    const listed = plan && machine?.plans.get(plan.instanceId);
    if (listed?.auth === 'unauthenticated') {
      throw new HostError(`${listed.displayName ?? listed.instanceId} is signed out on ${name}. Sign in there, or pick another plan.`, 409);
    }
    if (now && asked.plan && !offers(now.providers)) throw new HostError(`${name} no longer has the plan or the model you picked. Pick another one.`, 400);
    // T3's own window names the branch too: a start from `HEAD` would leave out what is new at the remote.
    const start = asked.worktree === 'HEAD' && project.workspaceRoot
      ? { ...asked, worktree: await client.branch(project.workspaceRoot) ?? 'HEAD' } : asked;
    const command = machine && plan && launchOf(start, plan, ids, project, machine);
    if (!command) throw new HostError(`T3 on ${name} did not say how much an agent may do there. Start the thread in T3.`, 409);
    if (!askerStillIn()) throw new HostError(SIGNED_OUT, 409);
    try {
      return await client.launch(command);
    } catch (error) {
      if (!(error instanceof HostError) || error.status !== 502) throw error;
      const why = whyNotStarted(error.said, start, project.title, name);
      if (why) throw new HostError(why, 502);
      // T3 may have made the thread and failed on its first message. Then the same start goes on where that one stopped.
      throw new UnknownOutcome(`T3 on ${name} stopped before the thread was ready, and gave no reason.`, 502);
    }
  }

  stop() {
    this.stopped = true;
    this.manager.stop();
    this.client?.stop();
    this.connected = false;
  }
}
