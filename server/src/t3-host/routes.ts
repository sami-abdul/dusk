import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BRAND } from '@dusk/shared/brand';
import type { ApprovalAnswer, ApprovalNow } from '@dusk/shared/t3-approvals';
import type { CardSignInRequest } from '@dusk/shared/schemas';
import type { T3Drafts, ToldAnswer } from '@dusk/shared/t3-asks';
import { askerStillIn, SIGNED_OUT_UNSAVED } from '../access/asker.js';
import type { AnswerReader } from '../answers/reader.js';
import type {
  EnvironmentDisconnected, EnvironmentPaired, EnvironmentView, LinkedEnvironment, MachineKind, OpenInT3, ReplyFailure, RouteHint, SetupMap,
} from '@dusk/shared/types';
import { dispatchToT3Thread, type T3Dispatch } from '../actions/t3-dispatch.js';
import { historyReadWithin, localHistoryReadable, localHistoryState, t3HistoryAvailable } from '../adapters/t3-history.js';
import { t3AppInstalled, t3InstallState, t3NotAnsweringMessage, withoutT3 } from '../adapters/t3-install.js';
import { endT3Session, listT3Links, t3SessionId } from '../adapters/t3-links.js';
import { checkLocalHistory, t3WrittenAt } from '../collectors/t3.js';
import { readT3Approval } from '../collectors/t3-runtime-requests.js';
import { eligibleThread, type LocalLinkSource } from '../collectors/t3-sign-in-links.js';
import { readEnvironmentId, t3ProfileProblem, t3ProfileState } from '../config.js';
import { LinkedThreads } from '../look/linked-thread.js';
import type { Store } from '../db.js';
import type { SyncEngine } from '../sync.js';
import { clientName, computerName } from '../this-computer.js';
import type { InboxCard, RuntimeConfig, T3Project } from '../types.js';
import { answerApproval, answerQuestion, requestVersionOf, versionOf, type AnswerWay } from './answer-request.js';
import { answerSignIn } from './answer-sign-in.js';
import { isSameTriedApproval, type KeptApproval } from './approvals.js';
import { T3HostAdapter, cannotAnswer, discoverLocal, localCredential, localCredentialProblem, readLinked, replyEligible, type Linked } from './adapter.js';
import { EnvironmentAggregator, listState, threadOf } from './aggregator.js';
import { EnvironmentAskStore, markOf, oldAsksUntil, type MessageMark } from './asks.js';
import { ConnectOffers } from './connect-offers.js';
import { Connector, hasTailscale, onTailscale } from './connector.js';
import type { Conversation } from './conversation.js';
import { scoped, shownAsk, whyClosed } from './linked-cards.js';
import { linkedSource, type LinkedSource } from './linked-source.js';
import { SILENT_MS as AWAY_MS, t3Health } from './machine-health.js';
import type { NewThread } from './new-thread.js';
import { PlanChecks } from './plan-checks.js';
import type { T3ProviderLimits } from './provider-limits.js';
import type { KeptQuestion } from './questions.js';
import type { ReplyIds, StartIds } from './reply-ids.js';
import { MOST_LINKS, readPeerLinks } from './rpc-client.js';
import { EnvironmentStore } from './store.js';
import { ThreadRead } from './thread-read.js';
import { buildSetupMap, scanTailnet, tailnetOrigins, TAILNET_PROBE_MS, type FoundServer } from './setup-map.js';
import { tailnetPeers } from '../adapters/tailscale.js';
import { badCode, TAILSCALE_OFF } from './address.js';
import { CODE_REFUSED, describe, directTarget, exchange, verifySession, type Target } from './transport.js';
import { AuthError, BASE_SCOPES, HostError, LOCAL_SCOPES, MACHINE_SCOPES, NoLongerAsked, Unencrypted, UnknownOutcome, environment, environmentId,
  pairRequest, patchRequest, routeOrder, threadId, type AuthSession, type Descriptor, type Ending, type Environment, type PairRequest,
  type Projection, type Route, type StreamEvent } from './types.js';

type Dependencies = {
  config: RuntimeConfig;
  dbPath: string;
  store: Store;
  sync: SyncEngine;
  disableTimer?: boolean;
  listening?: () => boolean;
  noticeAsks?: () => void;
  /**
   * Whether this install may add this device on its own: an existing install, or one whose setup
   * is completed. A fresh install waits for the operator.
   */
  autoRegister?: () => boolean;
  /** Reads what the person writes to their agents. */
  answers?: AnswerReader;
  /** Whether the first setup is over, finished or not. Until then it shows itself which machines are not connected. */
  setupOver?: () => boolean;
  pulls?: EnvironmentAggregator['pulls'];
  /** The person disconnected a machine. */
  disconnected?: (environmentId: string) => void;
};

/** Waits between automatic attempts to add this device while T3 is not ready. */
const RETRY_MS = [30_000, 60_000, 120_000, 300_000];
/** A session of this device that ends sooner than this is renewed. */
const RENEW_BEFORE_MS = 7 * 86_400_000;
/** The least time between two codes the `t3` command mints on its own: each adds a client to T3's Sharing & access list. */
const PAIR_EVERY_MS = 5 * 60_000;

/** A read through the history reader that worked stands for a check of it this long. */
const READER_TRUSTED_MS = 5 * 60_000;

/** The server's own check of this device. It renews a pairing and changes no setting the operator chose. */
type Automatic = {
  /** Startup and a completed setup check at once, and may mint a code inside the five-minute wait. */
  force: boolean;
  /** Aborted when the operator disconnects this device while the check runs. */
  signal: AbortSignal;
};

/** This device's name when T3 does not give one. */
const deviceName = () => computerName() || 'This device';

/** Refuses a link or an address that works only on the machine it belongs to, and says how that one is connected from here. */
function onlyThere(given: 'link' | 'address', t3Here: boolean, own: string): HostError {
  const what = given === 'link' ? 'This link only works on the machine it was made on.' : 'That address only works on the machine itself.';
  if (!t3Here) return new HostError(`${what} In T3 there, turn on Tailscale HTTPS under Settings, Sharing & access, and make a new link.`);
  return new HostError(`${what} Link that machine in T3 here, under Settings, Environments, and it shows up by itself, also over T3 Connect.${own}`);
}
/** What T3 on this device refused may be a code of another machine, whose address there looks the same. */
const OWN_CODE_REFUSED = 'That pairing code is wrong, already used or too old, or it was made on another machine. ' +
  'Make a new one in T3 on this device, then try again.';

/** The machine sleeps, or its network is away. An answer to it goes out once it is back. */
const unreachable = (name: string) => new HostError(`${name} cannot be reached right now.`, 503);
/**
 * Sends an answer to a machine, whose connection is not renewed before T3's word on it is here. An error says in plain
 * words why nothing went out, but for an `UnknownOutcome`.
 */
async function sending<Sent>(adapter: T3HostAdapter, send: () => Promise<Sent>, verb: 'send to' | 'read from' = 'send to'): Promise<Sent> {
  const machine = adapter.host.name;
  try {
    return await adapter.whole(send());
  } catch (error) {
    if (error instanceof UnknownOutcome) throw error;
    if (!(error instanceof HostError)) throw new HostError(`Could not ${verb} ${machine}.`, 502);
    throw error.status === 503 ? unreachable(machine) : error;
  }
}

/** How long a pairing may take. The history reader's check inside it is bounded well below this. */
export const PAIRING_MS = 30_000;
/** How often the route in use is looked at while another could take over. */
const WATCH_MS = 3_000;
/** How often T3 is asked again which machines it links to while setup shows them: over its interface, and by its command. */
const LINKS_MS = 10_000;
const LIST_MS = 30_000;
/** How long it counts that T3 did not reach a machine it links to. */
const UNREACHED_MS = 180_000;
/**
 * How long Tailscale may take to find its machines after it came on, and how often T3 is asked meanwhile. The server's own
 * check of the machines runs once in that time too.
 */
const SETTLING_MS = 20_000;
const SETTLING_LINKS_MS = 3_000;
/** How long closing waits for T3 to end sessions this app no longer uses. */
const ENDING_MS = 2_000;
/** How long a disconnect waits for this device's T3 to end its session. The command takes many seconds on a busy computer. */
const LEAVING_MS = 10_000;
/** How long T3 may take to say who it is. */
const T3_ANSWER_MS = 5_000;
/** News joins what comes this soon after it. */
const JOIN_MS = 80;
/** While an agent writes, an open conversation is read again at most this often. */
const CONVERSATION_MS = 2_500;
/** T3 says over the link what it wrote within a tenth of a second. Once it wrote and said nothing for this long, the link counts as silent. */
const SILENT_MS = 2_000;

export function registerEnvironmentRoutes(app: FastifyInstance, deps: Dependencies) {
  const { config, sync } = deps;
  const sessions = new EnvironmentStore(deps.store.db, deps.dbPath);
  // This inbox serves one T3 profile: the one this device was first paired with locally. An install
  // with no binding yet, such as one upgraded from an earlier build, takes it from the machine stored
  // for this device, the one reached over the loopback, once T3's folder names a profile: the one it
  // names when that machine is stored, else one stored over T3's interface, so a switch made before the upgrade is
  // refused like one made after it.
  const named = config.t3DataDir ? readEnvironmentId(config.t3DataDir) : 'local';
  if (!sessions.profile() && named !== 'local') {
    const stored = sessions.list().filter((h) => h.id !== 'local' && h.routes.some((r) => r.kind === 'local'));
    // Another stored ID binds only when T3's interface paired it, which always carries T3's own ID; a
    // compatibility record under a configured ID may be this same profile, so it binds nothing.
    const mine = stored.find((h) => h.id === named)
      ?? stored.find((h) => h.routes.some((r) => r.kind === 'local' && r.mode === 'rpc'));
    if (mine) sessions.bind(mine.id);
  }
  const profile = sessions.profile();
  if (profile) config.t3BoundEnvironmentId = config.t3EnvironmentId = profile;
  const hosts = new Map<string, T3HostAdapter>();
  const oldUntil = { asks: oldAsksUntil(deps.store), reports: oldAsksUntil(deps.store, 'reports'),
    plain: oldAsksUntil(deps.store, 'plain'), agentTurns: oldAsksUntil(deps.store, 'agentTurns'),
    discovery: oldAsksUntil(deps.store, 'discovery') };
  const asks = new EnvironmentAskStore(deps.store.db);
  const linkedThreads = new LinkedThreads();
  const aggregate = new EnvironmentAggregator(config, asks, deps.store, () => sync.groupOf(), deps.answers ?? null);
  aggregate.oldUntil = oldUntil;
  aggregate.pulls = deps.pulls;
  const closing = new AbortController();
  const signal = (ms = 8000) => AbortSignal.any([closing.signal, AbortSignal.timeout(ms)]);
  sync.onFlowThreads = (ids) => localAdapter()?.takeFlowThreads(ids);
  sync.environmentFeed = (base, hiddenGroups) => aggregate.merge(base, hiddenGroups);
  sync.environmentShows = (card) => aggregate.shows(card) && !aggregate.holds(card);
  sync.environmentCardShown = (card) => aggregate.shows(card);
  sync.environmentAwaits = (card) => aggregate.awaits(card);
  sync.environmentAlerts = () => aggregate.refused();
  sync.environmentThreadGroup = (key) => aggregate.groupOfThread(key);
  const eligibleLocal = (id: string) => {
    const adapter = localAdapter();
    if (!adapter?.paired || !adapter.host.enabled) return null;
    const held = aggregate.lookup(adapter.host.id, id);
    if (!held || held.row.archivedAt || held.row.deletedAt || held.row.parentThreadId || held.row.lineage?.parentThreadId || held.row.isAgents) return null;
    if (!eligibleThread(config, id, held.row.title)) return null;
    return { adapter, held };
  };
  const localLinks: LocalLinkSource = {
    paired: () => localAdapter()?.paired === true,
    news: (id) => localAdapter()?.reader(id).news()?.key,
    threadTitle(id: string): string | null {
      return eligibleLocal(id)?.held.row.title ?? null;
    },
    cachedMessageText(id: string, messageId: string): string | null {
      const found = eligibleLocal(id);
      if (!found) return null;
      const { adapter, held } = found;
      const latest = held.row.latestVisibleMessage;
      if (latest && latest.role === 'assistant' && latest.id === messageId) return latest.text;
      const mark = held.evidence.marks.find((m) => m.id === messageId && m.agent && typeof m.text === 'string' && m.text.length > 0);
      if (mark?.text) return mark.text;
      const cached = adapter.conversation(id).cachedMessage(messageId);
      return cached && cached.role === 'assistant' ? cached.text : null;
    },
    async messageTexts(id: string, messageIds: readonly string[], budgetMs = 3_000): Promise<{ texts: Map<string, string>; timedOut: boolean }> {
      const texts = new Map<string, string>();
      const uniqueIds = [...new Set(messageIds)];
      if (uniqueIds.length === 0) return { texts, timedOut: false };
      const found = eligibleLocal(id);
      if (!found) return { texts, timedOut: false };
      const { adapter } = found;
      const missingIds: string[] = [];
      for (const messageId of uniqueIds) {
        const cached = localLinks.cachedMessageText?.(id, messageId) ?? null;
        if (cached !== null) {
          texts.set(messageId, cached);
        } else {
          missingIds.push(messageId);
        }
      }
      if (missingIds.length === 0) return { texts, timedOut: false };
      if (adapter.status !== 'online' && adapter.status !== 'degraded') return { texts, timedOut: true };
      const boundedMs = Math.max(1, budgetMs);
      const conv = adapter.conversation(id);
      let timer: NodeJS.Timeout | undefined;
      try {
        const result = await Promise.race([
          conv.messagesByIds(missingIds, boundedMs),
          new Promise<{ texts: null; timedOut: true }>((resolve) => {
            timer = setTimeout(() => resolve({ texts: null, timedOut: true }), boundedMs + 250);
            timer.unref();
          }),
        ]);
        if (result.texts) {
          for (const [msgId, entry] of result.texts) {
            if (entry.role === 'assistant') texts.set(msgId, entry.text);
          }
          return { texts, timedOut: result.timedOut };
        }
        for (const msgId of missingIds) {
          const entry = conv.cachedMessage(msgId);
          if (entry && entry.role === 'assistant') texts.set(msgId, entry.text);
        }
        return { texts, timedOut: true };
      } catch {
        for (const msgId of missingIds) {
          const entry = conv.cachedMessage(msgId);
          if (entry && entry.role === 'assistant') texts.set(msgId, entry.text);
        }
        return { texts, timedOut: true };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
  sync.localLinks = localLinks;
  const planChecks = new PlanChecks(deps.store, config);
  sync.environmentPlans = (subscriptions) => planChecks.read(aggregate.plans(), subscriptions);
  sync.environmentCheckPlan = async (machine, plan) => {
    const adapter = get({ id: machine });
    return adapter.whole(adapter.refreshPlan(plan));
  };
  /** The checks that a start or a finished setup asked for. While one runs, a T3 that is not there may still turn up. */
  let searching = 0;
  /** When this computer was last seen without a T3. One that turns up later is on its way, for as long as any that starts. */
  let withoutAt = -Infinity;
  const turnsUp = () => Boolean(deps.autoRegister?.()) && Date.now() - withoutAt < AWAY_MS;
  /** Whether T3's app is on this computer, as of the server's last check. Every state of the inbox says it, and reads no file for that. */
  let hasApp = false;
  /** Where the T3 on this computer last answered that check, and when, while this app had no connection to it, such as when it only reads its history. */
  let hereAt: { origin: string; at: number } | undefined;
  /**
   * Whether the syncs read this computer's T3 through its history. A reader whose check failed reads nothing. One that
   * was not checked yet counts, except while the server still looks: nobody checks it once this computer is disconnected.
   */
  function readsHistory(looking: boolean) {
    const reader = localHistoryState(config);
    return reader === 'readable' || (reader === 'unknown' && !looking);
  }
  sync.environmentHealth = () => {
    const never = withoutT3(config);
    if (never) withoutAt = Date.now();
    const looking = searching > 0 || turnsUp();
    return {
      ...t3Health({
        machines: [...hosts.values()].map((adapter) => (
          { view: { ...adapter.publicView(), connection: connector.paired(adapter) }, downMs: adapter.downMs, tookNone: adapter.tookNone })),
        looking, never, readsHistory: readsHistory(looking), otherProfile: t3ProfileState(config) === 'mismatch',
      }),
      openIn: openIn(),
    };
  };
  aggregate.onOpened = (card) => sync.notifyCards([card]);
  aggregate.onHeld = (card) => sync.bringTogether([card]);
  aggregate.untold = (id) => sync.untold(id);
  aggregate.onReturned = (cards) => (cards.length > 1 ? sync.notifyTogether(cards) : sync.notifyCards(cards));
  aggregate.onChanged = () => publish(config.t3EnvironmentId);
  // T3 said no more than that a request is over, as its list does after a reconnect. One look says how.
  aggregate.onUnclear = (id, threadId, requestId, itemId, askAt) => {
    void hosts.get(id)?.request(threadId, requestId, itemId).then((now) => {
      if (!now || now.status === 'pending' || aggregate.isAdvanced(id, threadId, requestId, askAt)) return;
      publish(id, { type: 'runtime-request.updated', threadId, request: now });
    }, () => undefined);
  };
  aggregate.onReread = (id, threadId) => {
    void hosts.get(id)?.read(threadId).then((projection) => {
      publish(id, { type: 'projection', threadId, projection });
    }, () => undefined);
  };

  aggregate.onUnread = async (id, threadId, signInId) => {
    const signIn = await hosts.get(id)?.signIn(threadId, signInId);
    if (signIn) publish(id, { type: 'sign-in.updated', threadId, item: signIn });
  };

  let flush: NodeJS.Timeout | undefined;
  const changed = new Set<string>();
  function publish(id: string, event?: StreamEvent) {
    const threadId = threadOf(event);
    const before = threadId && aggregate.lookup(id, threadId)?.news;
    const forCards = event ? aggregate.update(id, event) : null;
    if (forCards && id === config.t3EnvironmentId) sync.environmentChanged(forCards === 'certain');
    if (event?.type !== 'conversation.updated') sync.reconcileBroughtDrafts();
    if (event?.type !== 'conversation.updated') deps.noticeAsks?.();
    if (deps.listening && !deps.listening()) return;
    const unnamed = event?.type === 'snapshot' || (event?.type === 'conversation.updated' && !threadId);
    if (unnamed || (id === config.t3EnvironmentId && threadId && aggregate.lookup(id, threadId)?.news !== before)) {
      tellConversation(threadId);
    }
    // The browser never saw a thread this inbox never held, such as an agent's child thread that
    // the stream filter dropped, so news of its removal is not passed on.
    if (threadId && !(event!.type === 'thread.removed' && before === undefined)) changed.add(scoped(id, threadId));
    // Nothing on a list changes with what only the conversation shows.
    if (event?.type !== 'conversation.updated') sync.announce();
    if (!changed.size) return;
    flush ??= setTimeout(() => {
      flush = undefined;
      sync.emitTimelineUpdated({ threadIds: [...changed], dbChanged: false, updatedAt: new Date().toISOString() });
      changed.clear();
    }, JOIN_MS).unref();
  }

  /**
   * This computer's threads whose conversations changed, for pages that have one open. The first news goes
   * out at once. While an agent writes, more goes out together from time to time.
   */
  const news = new Set<string>();
  let anyThread = false;
  let newsTimer: NodeJS.Timeout | undefined;
  let newsAt = -Infinity;
  /** Without a thread, any of them may have changed, as while the link was away or silent. */
  function tellConversation(threadId?: string) {
    if (threadId) news.add(threadId);
    else anyThread = true;
    newsTimer ??= setTimeout(() => {
      newsTimer = undefined;
      newsAt = performance.now();
      sync.emitTimelineUpdated({ threadIds: anyThread ? [] : [...news], dbChanged: anyThread, updatedAt: new Date().toISOString() });
      anyThread = false;
      news.clear();
    }, Math.max(JOIN_MS, newsAt + CONVERSATION_MS - performance.now())).unref();
  }

  /** Whether T3 writes and says nothing of it, and how often that began. It may never say what it wrote meanwhile. */
  let silent = false;
  let silences = 0;
  /**
   * What this computer's T3 last said of each of its threads, by a name that is another one after every news, on
   * every connection and after every silence. Null while T3 may have more to say than came: the link is away, or
   * silent although T3 writes, or T3 does not tell what a thread at work does.
   */
  sync.environmentNews = () => {
    const adapter = localAdapter();
    const spoke = adapter?.spoke;
    const writtenAt = spoke ? t3WrittenAt(config) : null;
    if (!adapter || !spoke || writtenAt === null) return null;
    const before = silent;
    silent = writtenAt >= spoke.at + SILENT_MS;
    if (silent && !before) silences++;
    if (before && !silent) tellConversation();
    if (silent) return null;
    return (threadId) => {
      const thread = aggregate.lookup(config.t3EnvironmentId, threadId);
      return thread && (!thread.row.activeRunId || adapter.follows(threadId)) ? `${spoke.connection}/${silences}/${thread.news}` : null;
    };
  };

  /**
   * With the link away or silent, the history reader goes by its own pace. So it does while T3 does not tell what a
   * thread at work does, or has not answered yet what an agent said last, and until it has shown or closed an ask that
   * the link knows of. T3 may also have written something that it has no word for. That is known when it says nothing
   * for a while after it.
   */
  sync.environmentTells = () => {
    const adapter = localAdapter();
    const spokeAt = adapter?.spoke?.at;
    if (!sync.environmentNews!() || spokeAt === undefined || adapter!.catchingUp || aggregate.isWaitingForReader) return 0;
    for (const [threadId, { row }] of aggregate.threads(config.t3EnvironmentId)) {
      if (row.activeRunId && !adapter!.follows(threadId)) return 0;
    }
    return t3WrittenAt(config)! > spokeAt ? Math.max(0, spokeAt + SILENT_MS - Date.now()) : Infinity;
  };

  function attach(host: Environment) {
    hosts.get(host.id)?.stop();
    const adapter = new T3HostAdapter(host, config, sessions, (event) => {
      // Without a stream event, something about the machine itself changed, such as what it links to.
      if (!event && host.id === config.t3EnvironmentId) shareLinks();
      publish(host.id, event);
      if (firstT3 && host.id === config.t3EnvironmentId) tellPlans(hosts.get(host.id)?.sentLimits);
    }, () => aggregate.threads(host.id));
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

  /** The machine whose agent asks on a card, and T3's own ID of the thread there. */
  function askerOf(card: InboxCard) {
    const source = linkedSource(card);
    const { environmentId, threadId } = source ?? { environmentId: config.t3EnvironmentId, threadId: card.threadId! };
    const adapter = hosts.get(environmentId);
    return { environmentId, threadId, adapter, machine: adapter?.host.name ?? source?.environmentName ?? 'This device' };
  }

  /** Does something over the link to the machine whose agent asks on a card. An error says what a person can make of it. */
  async function overLink<T>(card: InboxCard, act: (way: AnswerWay & { adapter: T3HostAdapter }) => Promise<T>, verb?: 'read from'): Promise<T> {
    const { environmentId, threadId, adapter, machine } = askerOf(card);
    if (!adapter) throw unreachable(machine);
    return sending(adapter, () => act({ adapter, machine, threadId, cardThreadId: card.threadId!, tried: deps.store.answers,
      news: (event) => publish(environmentId, event) }), verb);
  }

  /** The machines this device's T3 links to, as its `t3` command listed them when it was asked at `listedAt`. */
  let listed: readonly Linked[] = [];
  let listedAt = -Infinity;
  /** When it was asked and could not list them here. A run that failed on the way says neither. */
  let cannotAt = -Infinity;
  let listing: Promise<void> | undefined;
  /** When the command was last asked, and when it may be again. */
  let askedAt = -Infinity;
  let nextList = -Infinity;
  /** Whether Tailscale ran on this device at the last look, and when it was seen to come on. Never while it is off. */
  let tailscaleOn = onTailscale();
  let cameOnAt = -Infinity;
  /** Whether Tailscale had not had the time to find its machines yet at that time, so that one did not answer then says nothing. */
  const settling = (at = Date.now()) => (onTailscale() && !tailscaleOn) || at < cameOnAt + SETTLING_MS;
  /** Every machine T3 has linked to in this run, by ID, with its name. */
  const seen = new Map<string, string>();

  /**
   * The machines this device's T3 links to. T3's interface lists them once this device is connected.
   * Before that, while it does not answer there, and for a session T3 gives names alone, its `t3` command does.
   */
  function links(): readonly Linked[] {
    const adapter = localAdapter();
    if (adapter && !adapter.host.enabled) return [];
    const streamed = adapter?.linked();
    const byCommand = sinceOn(listed, listedAt);
    if (!streamed || listedAt > streamed.at) return byCommand;
    return streamed.detailed ? sinceOn(streamed.links, streamed.at)
      : streamed.links.map((link) => byCommand.find((l) => l.environmentId === link.environmentId) ?? link);
  }

  /** The links as T3 gave them when it was asked `at`. Who is on Tailscale and did not answer it while that was off or settling may answer now. */
  function sinceOn(from: readonly Linked[], at: number): readonly Linked[] {
    return !settling(at) ? from : from.map((link) =>
      link.status === 'unreachable' && link.targets.some((to) => to.kind === 'tailscale') ? { ...link, status: 'unknown' } : link);
  }

  /**
   * Looks whether Tailscale came on or went off here. Who answered before is old news then, so T3 is asked
   * for its links at once, and every machine without a connection is tried once Tailscale is on.
   */
  function watchTailscale() {
    if (onTailscale() === tailscaleOn) return;
    tailscaleOn = !tailscaleOn;
    nextList = -Infinity;
    void localAdapter()?.refreshLinks(true);
    cameOnAt = tailscaleOn ? Date.now() : -Infinity;
    if (!tailscaleOn) return;
    void Promise.allSettled([...hosts.values()].filter((a) => a.connectedSince === null).map((a) => a.retry()));
  }

  /** Where the threads of each machine open in a browser. T3 here shows those of a machine only while it reaches that one. */
  function openIn(): OpenInT3 {
    const streamed = localAdapter()?.linked();
    // T3's command lists them again only while Connections is open. A machine that slept then may be awake since.
    const old = Date.now() - Math.max(listedAt, streamed?.detailed ? streamed.at : -Infinity) >= UNREACHED_MS;
    const linked = new Set(links().filter(({ status }) => status !== 'expired' && (old || status !== 'unreachable')).map((link) => link.environmentId));
    // T3 may be back on another port than the one where this app was last connected to it.
    const own = (pages: RouteHint[]): RouteHint[] => (
      hereAt ? [{ kind: 'local', origin: hereAt.origin }, ...pages.filter(({ kind }) => kind !== 'local')] : pages);
    const machines: OpenInT3['machines'] = { [config.t3EnvironmentId]: { linkOut: 'app', linked: false, pages: own([]) } };
    for (const { host, pages } of hosts.values()) {
      if (!host.enabled) continue;
      machines[host.id] = { linkOut: host.linkOut, linked: linked.has(host.id), pages: host.id === config.t3EnvironmentId ? own(pages) : pages };
    }
    // T3 here still shows the threads of a machine that the person took out of Connections. Its closed cards lead there.
    for (const id of linked) if (!hosts.has(id)) machines[id] = { linkOut: 'app', linked: true, pages: [] };
    return { here: config.t3EnvironmentId, app: hasApp, machines };
  }

  /** Tells each connected machine the addresses this device's T3 has for it. */
  function shareLinks() {
    for (const link of links()) {
      seen.set(link.environmentId, link.label);
      hosts.get(link.environmentId)?.offer('link', link.targets);
    }
    offerMachines();
  }

  /**
   * Lists the links through the `t3` command, in the background and seldom, while T3's interface does
   * not say where they are. A run that failed on the way says nothing about them, so another follows soon.
   * A T3 that nobody has opened links to nothing, and its command stays unused.
   */
  function listLinks() {
    if (withoutT3(config)) return;
    const adapter = localAdapter();
    const since = adapter?.connectedSince ?? 0;
    const streamed = adapter?.linked();
    if (listing || adapter?.host.enabled === false || (streamed?.detailed && streamed.at >= since)
      || (Date.now() < nextList && askedAt >= since)) return;
    let pause = settling() ? LINKS_MS : LIST_MS;
    nextList = Infinity;
    askedAt = Date.now();
    listing = listT3Links(config, closing.signal).then((entries) => {
      if (!entries) cannotAt = askedAt;
      if (!entries || closing.signal.aborted) return;
      listed = readPeerLinks(entries).flatMap((link) => readLinked(link, config.allowInsecureLan) ?? []);
      listedAt = askedAt;
      shareLinks();
      publish(config.t3EnvironmentId);
    }).catch(() => { pause = LINKS_MS; }).finally(() => {
      listing = undefined;
      // A press that found the links changed meanwhile has asked for the next run at once.
      nextList = Math.min(nextList, Date.now() + pause);
    });
  }

  /**
   * Whether machines may still come to the list. Each time this device connects, only what T3 was asked since then
   * counts: it may have been closed before, and the person may have linked a machine meanwhile. The first list ends the
   * looking, whether T3's interface gave it or its command. Without a list, it ends only when neither can give one here.
   */
  function looking(): boolean {
    const adapter = localAdapter();
    if (withoutT3(config) || (adapter && !adapter.host.enabled) || listsLinks()) return false;
    return cannotAt < (adapter?.connectedSince ?? 0) || Boolean(adapter?.namesLinks);
  }
  /** Whether T3 has listed its machines since this device last connected. */
  function listsLinks(): boolean {
    const adapter = localAdapter();
    return Math.max(adapter?.linked().at ?? -Infinity, listedAt) >= (adapter?.connectedSince ?? 0);
  }

  const offers = new ConnectOffers(deps.store, config);
  /** Says once in the inbox that a machine T3 links to can be connected with a press, and ends that once there is no need. */
  function offerMachines() {
    const here = localAdapter();
    const linked = links();
    // While this device connects again, the list is an older one of T3's command.
    const known = here?.host.enabled && here.connectedSince !== null && listsLinks();
    const closed = offers.close((id) => {
      const machine = hosts.get(id);
      // One that can only be read, or that slept before it was there, keeps its card with what helps.
      if (machine) return connector.paired(machine).state === 'connected' ? 'machine_connected' : null;
      if (sessions.removed(id)) return 'machine_removed';
      return known && !linked.some((link) => link.environmentId === id) ? 'no_longer_linked' : null;
    });
    const filed = known && deps.setupOver?.() && offers.file(linked, (link) => {
      if (link.status !== 'reachable' || hosts.has(link.environmentId) || sessions.removed(link.environmentId)) return false;
      const { state, fix } = connector.linked(link);
      return state === 'ready' && fix === 'press';
    });
    if (closed || filed) sync.announce();
  }

  const connector = new Connector({
    config, closing: closing.signal, machine: (id) => hosts.get(id),
    link: (id) => links().find((link) => link.environmentId === id),
    connectHere: (signal) => pair({ mode: 'local' }, signal && { force: true, signal }),
    store: (to, info, session, operator = true) => join({ to, info, session, operator }),
    changed: (id, linksToo) => {
      // A press cut off by closing ends after it, and then asks T3 for nothing more.
      if (closing.signal.aborted) return;
      if (linksToo) {
        void localAdapter()?.refreshLinks(true);
        nextList = -Infinity;
        listLinks();
        shareLinks();
      }
      publish(id);
    },
    settling,
  });

  /** Links as the API shows them, without the machines paired here and this device. */
  function unpaired(from: readonly Linked[]): LinkedEnvironment[] {
    const own = links();
    return from.filter((link) => !hosts.has(link.environmentId) && link.environmentId !== config.t3EnvironmentId).map((link) => {
      // A machine this device's T3 links to too is connected through that link, whoever else reports it.
      const here = own.find((l) => l.environmentId === link.environmentId);
      const { environmentId: id, label, status, targets } = here ?? link;
      return { environmentId: id, label, status, routeHints: targets.map(({ kind, origin }) => ({ kind, origin })),
        connection: here ? connector.linked(here) : connector.elsewhere() };
    });
  }

  /** A machine as the API shows it. */
  function view(adapter: T3HostAdapter): EnvironmentView {
    return {
      ...adapter.publicView(), connection: connector.paired(adapter),
      linkedEnvironments: unpaired(adapter.host.id === config.t3EnvironmentId ? links() : adapter.linked().links),
    };
  }

  function list() {
    const environments = [...hosts.values()].map(view);
    const routes = environments.flatMap((host) => host.routes.map((route) => ({
      environmentId: host.id, route: route.kind, active: route.kind === host.activeRoute, health: route.health,
    })));
    const discovered = new Set(environments.flatMap((e) => e.linkedEnvironments.map((link) => link.environmentId)));
    const state = t3ProfileState(config);
    return {
      environments, links: routes,
      profile: {
        state, boundEnvironmentId: config.t3BoundEnvironmentId ?? null,
        message: state === 'mismatch' ? t3ProfileProblem(config) : null,
      },
      summary: {
        total: hosts.size, links: routes.length,
        online: environments.filter((e) => e.status === 'online' || e.status === 'compatibility').length,
        degraded: environments.filter((e) => e.status === 'degraded' || e.status === 'sign_in').length,
        disabled: environments.filter((e) => !e.enabled).length,
        discovered: discovered.size,
      },
    };
  }

  /**
   * This device's machine: the T3 whose history this server reads and whose `t3` command it runs,
   * found by that T3's environment ID. A machine stored for another T3 on this device, such as the
   * one an earlier run read, is not this device even though it is reached over the loopback.
   */
  function localAdapter() {
    return hosts.get(config.t3EnvironmentId);
  }

  /** The machine of a thread, and T3's name for the thread there. `key` names both, or T3's ID alone on this device. */
  function machineOf(key: string): { adapter: T3HostAdapter | undefined; id: string } {
    const linked = [...hosts.values()].find((one) => key.startsWith(scoped(one.host.id, '')));
    return linked ? { adapter: linked, id: key.slice(scoped(linked.host.id, '').length) }
      : { adapter: key.startsWith('@') ? undefined : localAdapter(), id: key };
  }

  /** Why nothing can be sent to a machine, as far as this inbox knows, or null. It passes by itself only with a 503. */
  function shutOff(adapter: T3HostAdapter): HostError | null {
    const { name, enabled } = adapter.host;
    if (!enabled) return new HostError(`${name} is turned off in Machines. Turn it on there, then send again.`, 409);
    if (adapter.status === 'sign_in') return new HostError(`Pair ${name} again in Machines, then send again.`, 409);
    if (!adapter.canReply) return cannotAnswer(name);
    return adapter.status === 'online' ? null : unreachable(name);
  }

  /**
   * Whether T3 has the message an earlier try of a reply may have brought it. It fails with a 503 while
   * T3 cannot be asked. Asking again won't help when T3 does not show the thread, or when the machine was
   * turned off or signed out, so those fail with another status.
   */
  async function holds(adapter: T3HostAdapter, id: string, messageId: string): Promise<boolean> {
    if (!adapter.paired) {
      throw new UnknownOutcome('This machine is not connected, so it is not known whether your message arrived. Look in T3.', 409);
    }
    try {
      return await adapter.holds(id, messageId);
    } catch (error) {
      throw error instanceof HostError && error.status === 503
        ? new UnknownOutcome('T3 did not answer, so it is not known yet whether your message arrived.', 503)
        : new UnknownOutcome('T3 did not show this thread, so it is not known whether your message arrived. Look in T3.', 502);
    }
  }

  /** Sends a message over T3's connection alone, under IDs of ours. */
  async function send(
    adapter: T3HostAdapter | undefined, id: string, text: string, { commandId, messageId }: ReplyIds, settled: boolean
  ): Promise<T3Dispatch> {
    try {
      if (!adapter) throw new HostError('This device is not connected to T3.', 503);
      const result = await adapter.dispatch({
        threadId: id, text, environmentId: adapter.host.id, requestId: commandId, confirmed: true,
      }, messageId, undefined, settled);
      return { ok: true, stdout: JSON.stringify(result), stderr: '' };
    } catch (error) {
      const failedBeforeDelivery = !(error instanceof UnknownOutcome);
      if (!(error instanceof HostError)) return { ok: false, stdout: '', stderr: 'Could not send to T3.', failedBeforeDelivery };
      const repeat = error.status === 503;
      return { ok: false, stdout: '', stderr: error.message, failedBeforeDelivery, repeat, refused: !repeat };
    }
  }

  /**
   * T3 wrote its environment ID after this device was stored under the placeholder, in this run or
   * an earlier one. The ID becomes this device's everywhere, so the local reader and the paired
   * stream agree on one identity, and a machine stored under the placeholder moves to it. Only a
   * placeholder that reads local history can exist: a pairing over T3's interface always carries
   * T3's own ID. Only an install with no binding yet does this, and the ID it takes binds it.
   */
  function adoptIdentity(id: string) {
    // A bound inbox names this device by its profile alone.
    if (config.t3BoundEnvironmentId) return;
    if (id === 'local' || !environmentId.safeParse(id).success) return;
    if (config.t3EnvironmentId !== 'local' && config.t3EnvironmentId !== id) return;
    config.t3EnvironmentId = id;
    const placeholder = dropPlaceholder();
    if (!placeholder) return;
    const host = environment.parse({ ...placeholder.host, id });
    // A machine already stored under the real ID is this device: the placeholder only goes away.
    if (!hosts.has(id)) {
      sessions.pair(host, 'local', null);
      attach(host).manager.select(true);
    }
    bindLocal(id);
  }

  /** The same as `shutOff` for a machine that may be gone from Connections. */
  function noWay(id: string, name: string): HostError | null {
    const adapter = hosts.get(id);
    return adapter ? shutOff(adapter) : new HostError(`${name} is no longer in Machines.`, 409);
  }

  /** Takes the placeholder out of Connections, and returns it. */
  function dropPlaceholder() {
    const placeholder = hosts.get('local');
    if (!placeholder) return undefined;
    sessions.forget('local');
    placeholder.stop();
    hosts.delete('local');
    aggregate.remove('local');
    publish('local');
    return placeholder;
  }

  /** Whether this inbox got its T3 on this device in this run, who hears of that T3's plans then, and the last list told. */
  let firstT3 = false;
  let onFirstPlans: ((plans: readonly T3ProviderLimits[]) => void) | undefined;
  let told: readonly T3ProviderLimits[] | undefined;
  /** `sent` is the list of that T3, once it is connected. */
  function tellPlans(sent: readonly T3ProviderLimits[] | null | undefined) {
    if (!sent || sent === told) return;
    told = sent;
    onFirstPlans?.(sent);
  }

  /**
   * Binds this inbox to this device's T3 profile at its first local pairing: once this device is
   * stored under the ID T3's own folder names. A configured ID never binds, nor does the placeholder.
   */
  function bindLocal(id: string) {
    if (config.t3BoundEnvironmentId || id === 'local' || !config.t3DataDir || readEnvironmentId(config.t3DataDir) !== id) return;
    if (!hosts.get(id)?.host.routes.some((r) => r.kind === 'local')) return;
    sessions.bind(id);
    config.t3BoundEnvironmentId = config.t3EnvironmentId = sessions.profile() ?? id;
    firstT3 = true;
  }

  /**
   * Reads once through the history reader, within the check's bound. An ask of this device's stream
   * that waited for a reader that does not read shows and alerts now, before its own wait ends.
   */
  async function checkReader() {
    const readable = await checkLocalHistory(config);
    if (closing.signal.aborted) return readable;
    aggregate.check();
    publish(config.t3EnvironmentId);
    return readable;
  }

  async function discover(abort: AbortSignal) {
    try {
      const found = await discoverLocal(config, abort);
      adoptIdentity(found.info.environmentId);
      return found;
    } catch (error) {
      if (error instanceof HostError && (error.status === 409 || error.status === 403)) throw error;
      if (await checkReader()) return null;
      throw new HostError(t3NotAnsweringMessage(t3InstallState(config)), 404);
    }
  }

  /** When the `t3` command last ran to mint a code for this device. */
  let mintedAt = -Infinity;

  /**
   * A pairing code from this device's `t3` command. The server's own check mints one at most every
   * five minutes, counted from a run of the command. A command that is missing or cannot start
   * mints nothing, so it starts no wait: once it is back, the next check pairs.
   */
  async function mint(scopes: readonly string[], abort: AbortSignal, auto?: Automatic) {
    if (auto && !auto.force && Date.now() - mintedAt < PAIR_EVERY_MS) {
      throw new HostError('This device was paired a moment ago. It is checked again soon.', 429);
    }
    const problem = localCredentialProblem(config);
    if (problem) throw problem;
    try {
      const credential = await localCredential(config, abort, scopes);
      mintedAt = Date.now();
      return credential;
    } catch (error) {
      const syscall = (error as { syscall?: unknown }).syscall;
      if (!(typeof syscall === 'string' && syscall.startsWith('spawn'))) mintedAt = Date.now();
      throw error;
    }
  }

  /** Counts the operator's disconnects, and keeps the last one of each machine. A pairing that began before it stores nothing. */
  let disconnects = 0;
  const disconnectOf = new Map<string, number>();
  /** This device keeps one key, because T3 may give it an ID only later. */
  const disconnectKey = (id: string) => (id === config.t3EnvironmentId || id === 'local' ? '' : id);

  /** Sessions of this device's T3 that are being ended. Closing waits a moment for them. */
  const leaving = new Set<Promise<boolean>>();
  /** Ends a session of this device's T3 that this app holds no longer. False when T3 could not be told. */
  function leave(session: AuthSession): Promise<boolean> {
    const id = t3SessionId(session.token);
    const done = (id ? endT3Session(config, id) : Promise.resolve(false)).finally(() => { leaving.delete(done); });
    leaving.add(done);
    return done;
  }

  /**
   * No T3 lets a session end itself, and none ends one on another machine. There the operator does it, and finds it by the
   * name it was made with, which is empty for one from an earlier version.
   */
  function whereToRevoke(machine: string, names: readonly string[]) {
    const named = [...new Set(names)].filter(Boolean), link = 'the name of the link it was connected with, such as t3 pair.';
    const entries = !named.length ? `${BRAND.name}. It may stand there as Inbox, or under ${link}` : `every entry that says ${named.join(' or ')}.` +
      (names.includes('') ? ` One from an earlier version may say ${BRAND.name}, Inbox, or ${link}` : '');
    return `To end ${BRAND.name}'s access there too, open Settings, Sharing & access in T3 on ${machine} and revoke ${entries}`;
  }

  /** What a pairing answers. A pairing code gives what the person chose for it in T3, which may be reading alone. */
  function paired(adapter: T3HostAdapter): EnvironmentPaired {
    return { environment: view(adapter), canReply: adapter.session()?.scopes.includes('orchestration:operate') ?? true };
  }

  /** Who answers at an address the person gave. One on Tailscale is not waited for long while that does not run here. */
  async function whoAnswers(to: Target, abort: AbortSignal, expected?: string): Promise<Descriptor> {
    if (to.kind !== 'tailscale' || onTailscale()) return describe(to, abort, expected);
    return describe(to, AbortSignal.any([abort, signal(T3_ANSWER_MS)]), expected).catch((error: unknown) => {
      // Without Tailscale its names lead nowhere, or to whatever the network answers for a name it does not know.
      if (error instanceof HostError && error.status !== 400) throw error;
      const other = ' Or link that machine in T3 here, under Settings, Environments. That works over T3 Connect too.';
      throw new HostError(TAILSCALE_OFF + (t3InstallState(config) === 'not_installed' ? '' : other), 503);
    });
  }

  /**
   * This device's ID, for an address on the loopback that the person gave. T3 makes a link with one where it has no better,
   * and it works only on the machine it was made on. So its code goes to T3 on this device only when it may be meant for that:
   * it was given for this device, or nothing but a link connects this device. Any other is refused with what helps, before it is tried.
   */
  async function ownAddress(to: Target, { link, environmentId: wanted }: Extract<PairRequest, { mode: 'direct' }>): Promise<string> {
    const refuse = (own = '') => onlyThere(link ? 'link' : 'address', t3InstallState(config) !== 'not_installed', own && ` If it is this device's own${own}`);
    if (wanted && wanted !== config.t3EnvironmentId) throw refuse();
    if (!wanted) {
      const adapter = localAdapter();
      const { state, reason, fix } = adapter ? connector.paired(adapter) : (await connector.here()).connection;
      if (state === 'ready') throw refuse(', press Connect instead.');
      if (state === 'connecting') throw refuse(': this device is connecting already, so wait a moment.');
      if (state === 'asleep' || !fix) throw refuse(reason ? `: ${reason}` : '');
      // Without its command, or once a press was refused, T3 here takes a link alone.
      if (fix === 'press' && !connector.hereRefused && !localCredentialProblem(config)) throw refuse(', press the button in its row instead.');
    }
    const local = await discover(signal(3500)).catch((error: unknown) => {
      if (wanted) throw error;
      return null;
    });
    if (!local) throw refuse(', open T3 here first.');
    if (to.origin.replace('://localhost', '://127.0.0.1') !== local.target.origin) throw refuse();
    return local.info.environmentId;
  }

  async function pair(input: PairRequest, auto?: Automatic): Promise<EnvironmentPaired> {
    const began = disconnects;
    const time = signal(PAIRING_MS);
    const abort = auto ? AbortSignal.any([time, auto.signal]) : time;
    // A new record of this device turns the local fallback on when the reader reads, so a pairing
    // that may be this device reads through the reader while it finds T3, and uses that answer.
    const here = input.mode === 'local' || (input.mode === 'direct' && directTarget(input, config.allowInsecureLan).target.kind === 'local');
    // Another profile than this inbox's, or one that cannot be identified, is never paired as this device.
    const refused = here ? t3ProfileProblem(config) : null;
    if (refused) throw new HostError(refused, 409);
    const reading = here ? checkReader() : undefined;
    reading?.catch(() => undefined);
    const local = input.mode === 'local' ? await discover(abort) : undefined;
    // T3 is stopped, not gone: a compatibility pairing keeps this device's route to T3 and its
    // session, and only lets the device read local history until T3 answers again.
    const current = input.mode === 'local' ? localAdapter() : undefined;
    const readOnly = input.mode === 'local' && (input.compatibility || !local);
    if (current && readOnly && current.host.routes.some((r) => r.kind === 'local' && r.mode === 'rpc')) {
      // Reading local history in T3's place is the operator's choice. The check waits for T3 instead.
      if (auto) throw new HostError('Start T3 on this device and try again.', 503);
      if (!(await (reading ?? checkReader()))) throw new HostError('Local history is unavailable.', 404);
      if (!askerStillIn()) throw new HostError(SIGNED_OUT_UNSAVED, 409);
      if (!current.host.localFallback) current.patch({ localFallback: true });
      return paired(current);
    }
    const credentials = input.mode === 'direct' ? directTarget(input, config.allowInsecureLan) : undefined;
    const to = credentials?.target ?? (input.mode === 'local' && !input.compatibility ? local?.target : undefined);
    const info = credentials ? await whoAnswers(credentials.target, abort, input.environmentId) : local?.info;
    const id = info?.environmentId ?? config.t3EnvironmentId;
    if (input.environmentId && input.environmentId !== id) throw new HostError('Check the selected machine.', 409);
    if (to && to.kind !== 'local' && id === config.t3EnvironmentId && !hosts.get(id)?.host.routes.some((r) => r.kind === 'local')) {
      throw new HostError('Connect this device first. Its own T3 needs no pairing link.', 409);
    }
    if (!to && !(await (reading ?? checkReader()))) throw new HostError('Local history is unavailable.', 404);
    const own = id === config.t3EnvironmentId;
    let session: AuthSession | null = null;
    // A disconnect the operator made while this ran stands, and the server's own check takes back no earlier one.
    // Nor does it go on for a browser that was signed out while it ran.
    const stay = () => {
      const disconnected = (disconnectOf.get(disconnectKey(id)) ?? 0) > began || (auto && (sessions.removed(id) || placeholderRemoved()));
      if (!disconnected && askerStillIn()) return;
      const why = !disconnected ? SIGNED_OUT_UNSAVED : own ? 'This device was disconnected.' : 'That machine was disconnected.';
      throw new HostError(session && !own ? `${why} ${whereToRevoke(info?.label ?? 'that machine', [session.name ?? ''])}` : why, 409);
    };
    // Only T3's answer names the session it made, so a disconnect stops this before it begins and not in between.
    const trade = (at: Target, code: string, scopes: readonly string[], theirs?: boolean) => {
      stay();
      return exchange(at, code, time, scopes, theirs);
    };
    stay();
    if (to && credentials) {
      session = await trade(to, credentials.credential, to.kind === 'local' ? BASE_SCOPES : MACHINE_SCOPES, true);
    } else if (to) {
      // This device's own T3 also lets this app read where the machines it links to can be reached.
      // A T3 that will not allow that leaves it out of the session it gives.
      const scopes = local?.info.capabilities?.peerLinks ? LOCAL_SCOPES : BASE_SCOPES;
      session = await trade(to, await mint(scopes, abort, auto), scopes);
    }
    try {
      if (to && session) session.scopes = await verifySession(to, session, abort);
      await reading;
      abort.throwIfAborted();
      stay();
    } catch (error) {
      // T3 made this session, and nobody will use it.
      if (session && own) void leave(session);
      throw error;
    }
    const held = own ? [...hosts.get(id)?.sessions() ?? [], ...session ? [session] : []] : [];
    const adapter = join({ to, info, session, name: input.name, machineKind: input.kind, operator: !auto });
    // Of this device's sessions, T3 keeps those that are used now.
    const used = new Set(adapter.sessions().map(({ token }) => token));
    for (const old of held) if (!used.has(old.token)) void leave(old);
    // A press on this device that runs is this pairing. One on another machine is overtaken by its link.
    if (input.mode === 'direct') connector.forget(id);
    return paired(adapter);
  }

  /**
   * Stores a machine that answered at an address, with the session it gave this app, and connects to
   * it. All of a machine's addresses reach the same T3, so all its routes take the new session, unless
   * the one they use works and may reply while the new one may not. This device's own route keeps the
   * session that also reads its links.
   */
  function join(found: {
    to: Target | undefined; info: Descriptor | undefined; session: AuthSession | null;
    name?: string; machineKind?: MachineKind; operator: boolean;
  }): T3HostAdapter {
    const { to, info } = found;
    const kind = to?.kind ?? 'local';
    const id = info?.environmentId ?? config.t3EnvironmentId;
    // Read after I/O so simultaneous pairings of the same host cannot lose each other's routes.
    const current = hosts.get(id);
    const prior = current?.host;
    const now = new Date().toISOString();
    const route: Route = {
      kind, origin: to?.origin ?? null, health: 'healthy', successes: 1, checkedAt: now,
      // How fast it answers is measured by its first check. Pairing takes longer than an answer does.
      lastSuccessAt: now, latencyMs: null,
      mode: to ? 'rpc' : 'compatibility', ...(to?.unencrypted && { unencrypted: true }),
    };
    const replies = (session: AuthSession) => session.scopes.includes('orchestration:operate');
    const better = found.session && !replies(found.session) && current?.status === 'online' && current.canReply ? current.session() : null;
    let session = better ?? found.session;
    if (session && id !== config.t3EnvironmentId) {
      // T3 on another machine keeps every session until it is over, so a disconnect also names those that are not used any more.
      const earlier = current?.entries(session.token) ?? {};
      if (better && found.session) {
        const { name = '', expiresAt } = found.session;
        earlier[name] = Math.max(expiresAt, earlier[name] ?? 0);
      }
      session = { ...session, earlier };
    }
    const others = (prior?.routes ?? []).filter((r) => r.kind !== kind);
    const share = session && !better ? others.filter((r) => r.mode === 'rpc' && r.kind !== 'local') : [];
    const routes = [...others.map((r) => share.includes(r) && r.health === 'unauthorized' ? { ...r, health: 'unknown' as const } : r), route]
      .sort((a, b) => routeOrder.indexOf(a.kind) - routeOrder.indexOf(b.kind));
    const host = environment.parse({
      id, routes, name: found.name ?? prior?.name ?? info?.label ?? (kind === 'local' ? deviceName() : 'This device'),
      kind: found.machineKind ?? prior?.kind ?? (kind === 'local' || info?.platform.machine === 'desktop' ? 'desktop' : 'server'),
      // A new record of this device falls back to local history when the reader works. A stored one
      // keeps the operator's choice.
      enabled: prior?.enabled ?? true,
      localFallback: !to || (prior?.localFallback ?? (kind === 'local' && localHistoryReadable(config))),
      // When the person last connected it. What an agent asked there before then alerts nobody.
      addedAt: prior && !found.operator ? prior.addedAt : now, t3Version: info?.serverVersion ?? prior?.t3Version ?? null,
      firstAddedAt: prior?.firstAddedAt ?? prior?.addedAt ?? now,
      linkOut: prior?.linkOut ?? 'app', preferredRoute: prior?.preferredRoute ?? null,
      activeRoute: prior?.activeRoute ?? null, switchedAt: prior?.switchedAt ?? 0,
    });
    sessions.pair(host, [kind, ...share.map((r) => r.kind)], session, found.operator);
    const adapter = attach(host);
    if (info) adapter.described(info);
    adapter.manager.select(true);
    if (kind === 'local') bindLocal(id);
    shareLinks();
    return adapter;
  }

  /**
   * The operator disconnected this device: under its ID, or, on an install not bound yet, as the
   * placeholder, which stands for this device whatever ID T3 writes later. Only the operator's own
   * pairing of this device takes either back.
   */
  function disconnected() {
    return sessions.removed(config.t3EnvironmentId) || placeholderRemoved();
  }
  function placeholderRemoved() {
    return !config.t3BoundEnvironmentId && sessions.removed('local');
  }

  /** What the last tailnet scan found, kept for the map until the next scan. */
  let found: FoundServer[] = [];
  let scannedAt: string | null = null;
  let scanning: Promise<void> | undefined;

  async function setupMap(): Promise<SetupMap> {
    watchTailscale();
    const adapter = localAdapter();
    void adapter?.refreshLinks(false, settling() ? SETTLING_LINKS_MS : LINKS_MS);
    listLinks();
    const here = adapter ? { connection: connector.paired(adapter), opening: false } : await connector.here();
    // Read after that wait, so the answer holds the links that came in meanwhile.
    const own = links();
    const wasDisconnected = !adapter && disconnected();
    return buildSetupMap({
      here: {
        environmentId: config.t3EnvironmentId, label: connector.hereName ?? deviceName(),
        connection: here.connection, disconnected: wasDisconnected, opening: !wasDisconnected && here.opening,
      },
      machines: [...hosts.values()].map(view), linkOrder: own.map((link) => link.environmentId), links: unpaired(own),
      pressed: connector.leftovers((id) => hosts.has(id) || own.some((link) => link.environmentId === id)),
      found, elsewhere: connector.elsewhere(), scannedAt, looking: looking(),
      tailscale: tailscaleOn && hasTailscale(), t3: t3InstallState(config),
    });
  }

  let registering: Promise<void> | undefined;
  /** Cancels the check of this device that is running, when the operator disconnects the device. */
  let registration: AbortController | undefined;
  let nextAttempt = 0;
  let failures = 0;

  /**
   * Whether this device's machine needs T3's interface again: a rejected or ending session, T3
   * answering on another port, or no session yet while it reads local history.
   */
  async function needsPairing(adapter: T3HostAdapter, force: boolean) {
    if (!adapter.host.enabled) return false;
    const route = adapter.host.routes.find((r) => r.kind === 'local');
    if (route?.mode === 'rpc') {
      // Each code the t3 command mints adds a client in T3, so the check mints one at most every five minutes.
      if (!force && Date.now() - mintedAt < PAIR_EVERY_MS) return false;
      const renew = route.health === 'unauthorized' || adapter.sessionEndsWithin('local', RENEW_BEFORE_MS);
      if (!renew && route.health !== 'offline') return false;
      // An offline route checks the history reader if T3 is away. Checking a live
      // session for renewal should only ask T3, without another read of history.
      const check = route.health === 'offline' ? discover(signal(3500)) : discoverLocal(config, signal(3500));
      const found = await check.catch(() => null);
      return found !== null && (renew || found.target.origin !== route.origin);
    }
    // Reading local history: move to T3's interface once T3 answers.
    return (await discover(signal(3500)).catch(() => null)) !== null;
  }

  /**
   * Adds this device on an install that may have it on its own, and keeps it paired: over T3's
   * interface when T3 answers, else reading local history when that works. A disconnect the operator
   * made is never undone here, even one made while a check runs. Nothing is added while T3's identity
   * cannot be read, so a machine already stored never gets a second copy under a placeholder. Failed
   * tries wait longer each time.
   */
  function registerLocal(force = false): Promise<void> {
    if (registering) return registering;
    // Setup only gates adding this device. A connection the person made survives Skip.
    if ((!deps.autoRegister?.() && !localAdapter()) || (!force && Date.now() < nextAttempt)) return Promise.resolve();
    // Nothing is registered, paired or renewed on a T3 that is another profile or cannot be identified.
    if (t3ProfileProblem(config)) return Promise.resolve();
    if (config.t3EnvironmentId === 'local' && config.t3DataDir) adoptIdentity(readEnvironmentId(config.t3DataDir));
    if (config.t3EnvironmentId === 'local' || disconnected()) return Promise.resolve();
    const cancel = new AbortController();
    registration = cancel;
    const auto: Automatic = { force, signal: cancel.signal };
    registering = (async () => {
      try {
        const existing = localAdapter();
        if (existing && !(await needsPairing(existing, force))) return;
        try {
          await pair({ mode: 'local' }, auto);
        } catch (error) {
          if (existing || cancel.signal.aborted || !localHistoryReadable(config)) throw error;
          await pair({ mode: 'local', compatibility: true }, auto);
        }
        failures = 0;
        nextAttempt = Date.now() + RETRY_MS[0];
      } catch {
        nextAttempt = Date.now() + RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)];
      } finally {
        registering = undefined;
        if (registration === cancel) registration = undefined;
      }
    })();
    return registering;
  }

  /** Waits until T3 ended the sessions that presses asked with, and those this app holds no longer. */
  async function ended() {
    await connector.ended();
    while (leaving.size) await Promise.all(leaving);
  }
  const refresh = () => Promise.allSettled([...hosts.values()].map((a) => a.refresh()));
  const refreshLinks = (force = false) => Promise.allSettled([...hosts.values()].map((a) => a.refreshLinks(force)));
  const watchRoutes = () => {
    watchTailscale();
    return Promise.allSettled([...hosts.values()].map((a) => a.manager.watch()));
  };
  for (const host of sessions.list()) {
    // Persist the measurements, but never trust a previous process's successful probe.
    host.activeRoute = null;
    host.routes.sort((a, b) => routeOrder.indexOf(a.kind) - routeOrder.indexOf(b.kind));
    for (const route of host.routes) { route.health = 'unknown'; route.successes = 0; }
    attach(host);
  }
  // A placeholder an earlier run stored is this device, and moves to the ID T3 has written since. A
  // bound inbox keeps none: there it would be a second copy of this device.
  if (config.t3BoundEnvironmentId) dropPlaceholder();
  else adoptIdentity(config.t3EnvironmentId);
  aggregate.check();

  /**
   * One pass of the server's own check. The history reader is read first, so compatibility mode and
   * ask ownership rest on a read, but only while that matters: this device is stored, or may be
   * added. A pass that ends after the server began closing does nothing more.
   */
  async function checkPass(force: boolean) {
    hasApp = t3AppInstalled();
    if (withoutT3(config)) withoutAt = Date.now();
    if (force) searching++;
    try {
      const readerMatters = localAdapter() !== undefined || (Boolean(deps.autoRegister?.()) && !disconnected());
      // The syncs read through the same reader. While that works, a check of its own says nothing new.
      const readLately = !force && !aggregate.isWaitingForReader && historyReadWithin(config, READER_TRUSTED_MS);
      await Promise.all([refresh(), readerMatters && !readLately && checkReader()]);
      if (closing.signal.aborted) return;
      if (!readerMatters || readLately) {
        aggregate.check();
        if (sync.reconcileBroughtDrafts()) sync.announce();
      }
      if (!force) void refreshLinks();
      await registerLocal(force);
      if (closing.signal.aborted) return;
      offerMachines();
      // This device's history brings cards also after the person disconnected it. Before setup is done T3 is asked nothing.
      const here = localAdapter();
      const away = here ? here.host.enabled && here.connectedSince === null : Boolean(deps.autoRegister?.());
      const origin = away ? (await discoverLocal(config, signal(3500)).catch(() => undefined))?.target.origin : undefined;
      if (closing.signal.aborted) return;
      const before = hereAt?.origin;
      if (origin) hereAt = { origin, at: Date.now() };
      else if (!away || Date.now() - (hereAt?.at ?? 0) >= AWAY_MS) hereAt = undefined;
      if (hereAt?.origin !== before) sync.announce();
      // Another machine whose connection is in its last days gets the next one. This device's own was renewed above.
      if (!force) {
        for (const adapter of [...hosts.values()]) await connector.renew(adapter);
      }
    } finally {
      if (force) {
        searching--;
        if (!closing.signal.aborted) sync.announce();
      }
    }
  }
  void checkPass(true).catch(() => undefined);
  asks.prune();
  const interval = deps.disableTimer ? undefined : setInterval(() => {
    void checkPass(false).catch(() => undefined);
  }, 15_000).unref();
  const watching = deps.disableTimer ? undefined : setInterval(() => void watchRoutes(), WATCH_MS).unref();
  const pruning = deps.disableTimer ? undefined : setInterval(() => asks.prune(), 3_600_000).unref();
  app.addHook('preClose', async () => {
    closing.abort();
    linkedThreads.close();
    aggregate.stop();
    clearTimeout(flush);
    clearTimeout(newsTimer);
    clearInterval(interval);
    clearInterval(watching);
    clearInterval(pruning);
    for (const adapter of hosts.values()) adapter.stop();
    await Promise.race([ended(), new Promise((resolve) => { setTimeout(resolve, ENDING_MS).unref(); })]);
  });

  app.register(async (api) => {
    api.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'private, no-store'); });
    api.setErrorHandler((error, _req, reply) => {
      if (error instanceof HostError) {
        return reply.code(error.status).send({
          error: error.message,
          ...(error.status === 503 && { repeat: true }),
          ...(error instanceof UnknownOutcome && { mayHaveArrived: true }),
          ...(error instanceof Unencrypted && { unencrypted: true }),
        } satisfies ReplyFailure & Pick<Route, 'unencrypted'>);
      }
      if (error instanceof z.ZodError || error instanceof TypeError || (error as { statusCode?: number }).statusCode === 400) {
        return reply.code(400).send({ error: 'That request was not complete. Reload the page, then try again.' });
      }
      return reply.code(502).send({ error: 'T3 did not answer. Check that the machine is on and T3 is open there, then try again.' });
    });
    api.get('/', async () => list());
    api.get('/setup-map', async () => setupMap());
    api.post('/scan-tailnet', async () => {
      scanning ??= (async () => {
        try {
          const peers = await tailnetPeers(signal(10_000));
          // Enough time for every peer to be asked on every address, eight at a time, so a tailnet of
          // silent peers never cuts the scan short before the last ones are asked.
          const origins = Math.max(1, ...peers.map((peer) => tailnetOrigins(peer, config.allowInsecureLan).length));
          const abort = signal(Math.ceil(peers.length / 8) * origins * TAILNET_PROBE_MS + 2_000);
          found = (await scanTailnet(peers, abort, { allowInsecureLan: config.allowInsecureLan, timeoutMs: TAILNET_PROBE_MS }))
            .filter((server) => server.environmentId !== config.t3EnvironmentId);
          scannedAt = new Date().toISOString();
        } finally {
          scanning = undefined;
        }
      })();
      await scanning;
      return setupMap();
    });
    // Starts a press for each machine and answers at once. The map says how each one stands.
    api.post('/connect', async (req) => {
      // One press names this device and every machine that is ready: all it links to, and those paired before.
      const { environmentIds, automatic = false } = z.object({
        environmentIds: z.array(environmentId).min(1).max(2 * MOST_LINKS),
        automatic: z.boolean().optional(),
      }).strict().parse(req.body);
      // A page may know this device by the placeholder still, when T3 has given it its own ID meanwhile.
      const ids = new Set(environmentIds.map((id) => (id === 'local' ? config.t3EnvironmentId : id)));
      for (const id of ids) {
        if (id === config.t3EnvironmentId || hosts.has(id) || seen.has(id)) continue;
        // A card in the inbox can name one before T3 did in this run.
        throw new HostError(listsLinks() ? 'Machine not found.'
          : localAdapter()?.host.enabled === false ? 'This device is turned off in Machines. Turn it on there, then try again.'
            : 'T3 has not listed its machines yet. Open it if it is closed, then try again.', 404);
      }
      for (const id of ids) {
        if (automatic && (hosts.has(id) || (id === config.t3EnvironmentId ? disconnected() : sessions.removed(id)))) continue;
        void connector.connect(id, seen.get(id), automatic);
      }
      return setupMap();
    });
    api.get('/feed', async () => aggregate.publicFeed(sync.hiddenGroups()));
    api.post('/discover-local', async () => {
      const result = await discover(signal(3500));
      return { detected: true, environmentId: result?.info.environmentId ?? config.t3EnvironmentId,
        name: result?.info.label ?? deviceName(), mode: result ? 'rpc' : 'compatibility' };
    });
    api.post('/pair', async (req) => {
      const read = pairRequest.safeParse(req.body);
      // A code with a letter missing is a slip, not a broken request.
      if (!read.success) throw read.error.issues.some((issue) => issue.path[0] === 'code') ? badCode() : read.error;
      const input = read.data;
      const to = input.mode === 'direct' ? directTarget(input, config.allowInsecureLan).target : undefined;
      if (input.mode !== 'direct' || to?.kind !== 'local') return pair(input);
      return pair({ ...input, environmentId: await ownAddress(to, input) }).catch((error: unknown) => {
        throw error instanceof AuthError && error.message === CODE_REFUSED ? new AuthError(OWN_CODE_REFUSED) : error;
      });
    });
    api.patch('/:id', async (req) => {
      const adapter = get(req.params);
      adapter.patch(patchRequest.parse(req.body));
      // A machine that was turned off takes its drafts along now, not at the next check.
      aggregate.check();
      return { environment: view(adapter) };
    });
    api.delete('/:id', async (req): Promise<EnvironmentDisconnected> => {
      const adapter = get(req.params);
      const { id, name } = adapter.host;
      const here = id === config.t3EnvironmentId;
      // What T3 still takes, read before it is deleted here.
      const alive = adapter.sessions(), names = Object.keys(adapter.entries());
      // A disconnect is remembered by the machine's ID, so the server never adds it back on its own,
      // whatever identity this device reads at the next start, and a check of it that is running stops.
      sessions.forget(id, true);
      disconnectOf.set(disconnectKey(id), ++disconnects);
      if (here) registration?.abort();
      const cutOff = connector.forget(id);
      adapter.stop();
      hosts.delete(id);
      aggregate.remove(id);
      deps.disconnected?.(id);
      offerMachines();
      publish(id);
      if (!here) {
        if (cutOff) names.push(clientName());
        return { disconnected: true, note: names.length ? whereToRevoke(name, names) : null };
      }
      const waited = new Promise<boolean[]>((resolve) => { setTimeout(resolve, LEAVING_MS, [false]).unref(); });
      const all = await Promise.race([Promise.all(alive.map(leave)), waited]);
      return { disconnected: true, note: all.every(Boolean) ? null : whereToRevoke('this device', names) };
    });
    api.post('/probe-all', async () => {
      await Promise.allSettled([...hosts.values()].map((a) => a.retry()));
      await refreshLinks(true);
      return list();
    });
    api.post('/:id/probe', async (req) => {
      const adapter = get(req.params);
      await adapter.retry();
      await adapter.refreshLinks(true);
      return { environment: view(adapter) };
    });
    api.post('/:id/test-dispatch', async (req) => get(req.params).check());
    api.get('/:id/threads/:threadId/messages', async (req) => {
      const adapter = get(req.params);
      const params = z.object({ threadId }).parse(req.params);
      if (!adapter.host.enabled || !aggregate.lookup(adapter.host.id, params.threadId)) throw new HostError('Thread unavailable.', 404);
      const messages = await adapter.timeline(params.threadId);
      return { messages: messages.slice(-20).map((m) => ({ ...m, createdAt: 'updatedAt' in m ? m.createdAt ?? m.updatedAt : m.createdAt })) };
    });
    // Where a page that was opened before the update still sends its replies. What it holds is kept for the reload.
    api.post('/:id/reply', async () => {
      throw new HostError('Nothing was sent. This page is from before the last update. Reload this page, then send your reply again.', 410);
    });
  }, { prefix: '/api/environments' });

  // Keep the existing receipt, stale-ask and duplicate protections for upgraded local cards.
  /** The machine of a thread and its ID there, by the name a page has for it: `@machine/thread`, or this device's by its own ID. */
  const placeOf = (name: string) => {
    const [, id = config.t3EnvironmentId, thread = name] = /^@([^/]+)\/(.+)$/.exec(name) ?? [];
    const adapter = hosts.get(id);
    if (!adapter?.host.enabled) throw new HostError('This machine is not connected.', 404);
    return { adapter, thread: threadId.parse(thread) };
  };

  return {
    /** Paired machines' live thread lists, for setup and the search for workstreams. */
    threadLists: () => aggregate.threadLists(),
    /** What each machine's T3 says of its projects and threads, for the finding of workstreams, and a text that changes with it. */
    workLists: () => aggregate.workLists(),
    workStamp: () => aggregate.workStamp(),
    /** Calls this whenever those lists say something else. */
    onWork: (listener: () => void) => { aggregate.onWork = listener; },
    threadNow: (environmentId: string, thread: string) => aggregate.threadNow(environmentId, thread),
    workThread: (environmentId: string, thread: string) => aggregate.workThread(environmentId, thread),
    followsPull: (environmentId: string, id: string) => aggregate.followsPull(environmentId, id),
    openAsks: () => aggregate.openAsks(),
    putOffAsks: () => aggregate.putOffAsks(),
    /** How far each of the person's own threads is, and what T3 says just now of how one came to its newest message. */
    lastWords: () => aggregate.lastWords(),
    async ending(environmentId: string, thread: string): Promise<Ending> {
      const adapter = hosts.get(environmentId);
      if (!adapter) throw new HostError('This machine is not connected.', 404);
      return adapter.ending(thread);
    },
    /** Those of their threads that pass, as they are now, for the panel about a person in Comms. */
    liveThreads: (passes: (thread: { key: string; title: string }) => boolean) => aggregate.liveThreads(passes),
    endings: () => aggregate.endings(),
    /** When something happened last in threads and whether their agents work now, by the name that a card has for each. */
    activityOf: (names: Iterable<string>) => aggregate.activityOf(names),
    /** Waits up to `ms` while a machine is still connecting or sending its list, such as one paired a moment ago. */
    async settled(ms: number) {
      const until = Date.now() + ms;
      while (Date.now() < until && !closing.signal.aborted && [...hosts.values()].some((a) => listState(a) === 'sending')) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    /** Whether this device's T3 is paired, turned on and lets this server in, so it answers once it can be reached. */
    localConnected: () => ['online', 'connecting', 'degraded'].includes(hosts.get(config.t3EnvironmentId)?.status ?? ''),
    /** This device's T3 providers with their health and quota, or null when it is not connected over RPC. */
    async localProviderLimits() {
      try {
        return (await hosts.get(config.t3EnvironmentId)?.providerLimits()) ?? null;
      } catch {
        return null;
      }
    },
    /** The same as that T3 sent it last by itself, without asking. */
    localLimitsSent: () => hosts.get(config.t3EnvironmentId)?.sentLimits ?? null,
    /** Tells of each list of plans that the T3 on this device sends, in the run in which this inbox got that T3. */
    onFirstPlans(listener: (plans: readonly T3ProviderLimits[]) => void) { onFirstPlans = listener; },
    /** Adds this device now if this install may, such as right after setup is completed. */
    registerLocal: () => checkPass(true),
    /** The check the 15-second refresh runs for this device, which keeps to the waits between tries. */
    checkLocal: () => checkPass(false),
    /** The conversation of a thread, by the name a page has for it: `@machine/thread`, or this device's by its own ID. */
    conversation: (name: string): Conversation => {
      const { adapter, thread } = placeOf(name);
      return adapter.conversation(thread);
    },
    /** What T3 says of that thread by itself, each time as it is now, to look through all of it. */
    threadReader: (name: string) => {
      const { adapter, thread } = placeOf(name);
      const reader = adapter.reader(thread);
      return {
        ...reader,
        shared: { cache: linkedThreads, link: adapter, name },
        newest: (ms?: number) => adapter.reader(thread, ms).newest(),
        online: () => Boolean(adapter.spoke),
        counter: () => aggregate.lookup(adapter.host.id, thread)?.news,
        allowed: async () => {
          if (hosts.get(adapter.host.id) !== adapter || !adapter.host.enabled) throw new HostError('Machine unavailable.', 403);
          const row = aggregate.lookup(adapter.host.id, thread)?.row;
          if (!row) return 'unlisted' as const;
          if (row.deletedAt || !replyEligible(config, { ...row, handoff: null })) throw new HostError('Thread unavailable.', 403);
        },
      };
    },
    /** The look at each machine's route in use, which runs every few seconds. */
    watchRoutes,
    /** Waits until T3 lists no session that this app no longer uses, where this app can end it. */
    pressesEnded: ended,
    /**
     * Whether a reply to this device's T3 goes over its connection now, under an ID of ours. Otherwise
     * it goes through the `t3` command, which gives it an ID of T3's own.
     */
    namesReplies: () => localAdapter()?.takesReplies === true,
    /** Whether this device is connected with its own T3 to answer there, also while that T3 is away. */
    mayAnswer: () => localAdapter()?.startsThreads === true,
    /** Whether this device is connected with its own T3, but only to read there. */
    onlyReads: () => { const own = localAdapter(); return own?.paired === true && !own.canReply; },
    /**
     * Whether T3 has the message with this ID, or null when only the person can find out: the machine was
     * disconnected, turned off or signed out since. Fails while T3 cannot be asked. `key` names the thread as
     * its card does: with its machine, or by T3's ID alone on this device.
     */
    async holds(key: string, messageId: string): Promise<boolean | null> {
      const { adapter, id } = machineOf(key);
      return adapter?.paired ? holds(adapter, id, messageId) : null;
    },
    /** The question an agent left in this thread, with closing lines or in plain words, while nothing shows that a person answered it. */
    openAsk(key: string): string | null {
      const { adapter, id } = machineOf(key);
      return (adapter && asks.standing(adapter.host.id, id).findLast((ask) => ask.kind === 'closing' || ask.kind === 'plain')?.askId) ?? null;
    },
    /** Whether this device is connected with its own T3, also while that one does not answer. */
    localPaired: () => localAdapter()?.paired === true,
    localLinks,
    /**
     * A thread as T3 has it now, for a draft in it. It fails with why the thread cannot be read, and with `toSend`
     * also with why no note can go there. Only a 503 passes by itself.
     */
    async read(key: string, { toSend = false } = {}): Promise<ThreadRead> {
      const { adapter, id } = machineOf(key);
      if (!adapter) throw new HostError('This machine is no longer in Machines.', 409);
      const refused = toSend ? shutOff(adapter) : null;
      // The `t3` command still writes to this device when its connection may only read.
      if (refused && !(refused.status === 403 && adapter === localAdapter())) throw refused;
      try {
        return new ThreadRead(await adapter.read(id), aggregate.lookup(adapter.host.id, id));
      } catch (error) {
        throw error instanceof HostError && error.status === 503
          ? unreachable(adapter.host.name) : new HostError('T3 did not show this thread. Nothing was sent.', 502);
      }
    },
    /**
     * Why an answer to a linked card cannot go out, as far as this inbox knows, or null. It passes by itself
     * only with a 503, such as while the machine sleeps, and never with a `NoLongerAsked`. `more`: the person's own words
     * closed the card, and they go on.
     */
    keepsBack(source: LinkedSource, more = false): HostError | null {
      const name = hosts.get(source.environmentId)?.host.name ?? source.environmentName;
      const closed = !more && hosts.has(source.environmentId) ? aggregate.closedAsk(source) : null;
      return closed ? new NoLongerAsked(whyClosed(closed, name), 409) : noWay(source.environmentId, name);
    },
    /** Why nothing goes out to a machine, as far as this inbox knows, or null. It passes by itself only with a 503, such as while it sleeps. */
    machineKeepsBack: noWay,
    /**
     * Sends an answer over the link to the machine of a linked card, under IDs of ours. It goes out only while
     * T3 says just now that the thread still waits on the ask of that card, in the words the card shows. It fails
     * with an `UnknownOutcome` when the answer may have arrived. After any other error nothing went out. `bare`: the
     * answer does not say itself what it is for, such as an approval. `more`: the person's own words closed the card, and
     * they go on, so the thread need not wait on that ask any more. `late`: why it comes too late, once that read is there.
     * Returns what the message is called in T3, which is another window's name for it when that one sent one of `alike` and
     * the agent has not answered yet.
     */
    async answer(source: LinkedSource, text: string, { commandId, messageId }: ReplyIds, { bare, alike, more = false, late }: {
      bare: boolean; alike: readonly string[]; more?: boolean; late?: () => string | null;
    }): Promise<string> {
      const { environmentId, environmentName, threadId } = source;
      const adapter = hosts.get(environmentId);
      const name = adapter?.host.name ?? environmentName;
      const closedBy = aggregate.closedBy(source, messageId, bare);
      if (!adapter) throw unreachable(name);
      const sent = await sending(adapter, () => adapter.dispatch({ environmentId, threadId, text, requestId: commandId, confirmed: true }, messageId, (live) => {
        // This also hands over what the person wrote by now, which `late` goes by.
        const now = closedBy(live);
        const closed = more ? null : now;
        const there = closed ? null : aggregate.sentAlready(source, messageId, live, alike);
        const why = closed ? whyClosed(closed, name) : there ? null : late?.();
        if (!why) return there;
        // What keeps the answer back is news for the card too, which the person looks at next.
        publish(environmentId, { type: 'projection', threadId, projection: live });
        return new HostError(why, 409);
      }));
      return sent.messageId;
    },
    /**
     * Writes to a thread of a machine over the link, under IDs of ours, without an ask that it answers. It also goes into a
     * settled thread, which T3 then opens again. `look` says what keeps it back once T3 says that it does not have it, by
     * the messages that T3 has. It fails as an answer to a card does.
     */
    async write({ environmentId, threadId, machine }: { environmentId: string; threadId: string; machine: string }, text: string,
      { commandId, messageId }: ReplyIds, look: (marks: readonly MessageMark[]) => HostError | null): Promise<string> {
      const adapter = hosts.get(environmentId);
      if (!adapter) throw unreachable(machine);
      const lookAt = ({ messages }: Projection) => look(messages.map((message) => markOf(message, threadId)));
      return (await sending(adapter, () => adapter.dispatch({ environmentId, threadId, text, requestId: commandId, confirmed: true }, messageId, lookAt, true))).messageId;
    },
    /** Every plan of a machine as its T3 last named them, and whether it is there to say so now. Null for a machine that is not in Connections. */
    machinePlans(environmentId: string): { plans: readonly T3ProviderLimits[]; now: boolean } | null {
      const adapter = hosts.get(environmentId);
      return adapter ? { plans: adapter.sentLimits ?? aggregate.lastPlans(environmentId), now: adapter.sentLimits !== null } : null;
    },
    /**
     * Starts a thread on a machine over its connection, and says in which project and what T3 calls it there. `offers`
     * says whether these plans have the picked one. It fails with an `UnknownOutcome` when the thread may have started.
     * After any other error with a 503 the same start may go through a little later.
     */
    async startThread(environmentId: string, asked: NewThread, ids: StartIds, offers: (plans: readonly T3ProviderLimits[]) => boolean) {
      const adapter = hosts.get(environmentId);
      if (!adapter) throw new HostError('That machine is no longer in Machines.', 409);
      const { name } = adapter.host;
      const project = aggregate.project(environmentId, asked.projectId);
      // Before its list is here, nothing is known of the project.
      if (!project && adapter.status !== 'online') throw unreachable(name);
      if (!project) throw new HostError(`${name} no longer has that project. Pick another one.`, 404);
      try {
        return { machine: name, project: project.title, threadId: await adapter.whole(adapter.startThread(asked, ids, project, offers)) };
      } catch (error) {
        throw error instanceof HostError && !(error instanceof UnknownOutcome) && error.status === 503 ? unreachable(name) : error;
      }
    },
    /** The machines where threads start over the connection: first those that are there, and of these this computer before all others. */
    starters(): string[] {
      const able = [...hosts.values()].filter((adapter) => adapter.startsThreads);
      const rank = (adapter: T3HostAdapter) => (adapter.takesReplies ? 0 : 2) + (adapter === localAdapter() ? 0 : 1);
      return able.sort((a, b) => rank(a) - rank(b)).map((adapter) => adapter.host.id);
    },
    /** A project where a thread can start, with the name of its machine. Null when there is none like it. */
    startsIn(environmentId: string, projectId: string): { machine: string; project: T3Project } | null {
      const project = aggregate.projects().find((one) => one.environmentId === environmentId && one.id === projectId);
      return project ? { machine: hosts.get(environmentId)!.host.name, project } : null;
    },
    startedThread: (environmentId: string, thread: string) => aggregate.startedThread(environmentId, thread),
    asShown: (card: InboxCard) => aggregate.asShown(card),
    /**
     * Sends more words to a thread that this app started, under IDs of ours, whatever the thread waits on. A settled one
     * opens again. It fails with an `UnknownOutcome` when they may have arrived. After any other error nothing went out.
     */
    async tell(environmentId: string, thread: string, text: string, { commandId, messageId }: ReplyIds): Promise<string> {
      const adapter = hosts.get(environmentId);
      const name = adapter?.host.name ?? 'That machine';
      const refused = noWay(environmentId, name);
      if (refused) throw refused;
      try {
        return (await adapter!.dispatch({ environmentId, threadId: thread, text, requestId: commandId, confirmed: true }, messageId, undefined, true)).messageId;
      } catch (error) {
        if (error instanceof UnknownOutcome) throw error;
        if (!(error instanceof HostError)) throw new HostError(`Could not send to ${name}.`, 502);
        throw error.status === 503 ? unreachable(name) : error;
      }
    },
    /** A person closed or opened cards by hand, so the asks of linked ones follow. */
    cardsMoved: () => aggregate.check(),
    /** Something besides T3 says now what counts in the thread with this key, so its asks are weighed again. */
    heard: (threadKey: string, found?: { id: string; text: string }) => aggregate.heard(threadKey, found),
    /**
     * Sends what a person chose on the card of a question over the link to its machine, and returns what the agent got. It
     * fails with an `UnknownOutcome` when that may have arrived. After any other error nothing went out.
     */
    answerQuestion: (card: InboxCard, question: KeptQuestion, chosen: T3Drafts): Promise<ToldAnswer[]> =>
      overLink(card, (way) => answerQuestion(way, question, Boolean(card.metadata.t3RuntimeRequest), chosen)),
    /** Sends what a person said to the approval on a card, in the same way, and returns the note that the card closes with. */
    answerApproval: (card: InboxCard, approval: KeptApproval, mark: string, answer: ApprovalAnswer): Promise<string> =>
      overLink(card, (way) => answerApproval(way, approval, mark, answer)),
    /**
     * What an agent asks leave for, as T3 has it just now. It is for the person who looks at the card, and is kept nowhere.
     * While this computer has no link to its own T3, its history reader says it, which hides tokens, and nothing goes out.
     */
    async approval(card: InboxCard, { requestId, itemId, siblingId = null, version = null }: KeptApproval): Promise<ApprovalNow> {
      const { environmentId, threadId, adapter } = askerOf(card);
      if (environmentId === config.t3EnvironmentId && adapter?.status !== 'online' && itemId !== null && t3HistoryAvailable(config)) {
        const { isOver, approval } = await readT3Approval(config, threadId, requestId, itemId);
        return { approval, kept: isOver ? 'over' : !adapter?.paired ? 'not_connected' : adapter.canReply ? 'away' : 'read_only', tried: null };
      }
      return overLink(card, async ({ adapter: machine, news }) => {
        const now = await machine.request(threadId, requestId, itemId, siblingId);
        const isOver = now?.status !== 'pending';
        // It is news for the card too.
        if (now && isOver && card.status !== 'done') news({ type: 'runtime-request.updated', threadId, request: now });
        else if (now && !isOver && ((now.cardVersion && now.cardVersion !== version) || (now.sibling && now.sibling.id !== siblingId))) {
          if (now.item && 'version' in now.item) news({ type: 'approval.updated', threadId, item: now.item });
          if (now.sibling) news({ type: 'approval-sibling.updated', threadId, item: now.sibling });
        }
        const tried = now && deps.store.answers.get<ApprovalAnswer>(card.threadId!, requestId);
        return {
          approval: now?.approval ?? null,
          kept: isOver ? 'over' : !machine.canReply ? 'read_only' : now.responseCapability?.type === 'not_resumable' ? 'gone' : null,
          tried: !isOver && tried && now?.approval
            && isSameTriedApproval(tried.mark, { requestVersion: requestVersionOf(now), version: versionOf(now), mark: now.approval.mark })
            ? tried.drafts : null,
        };
      }, 'read from');
    },
    /**
     * Hands the machine of a card what a person gives for its sign-in, over the link and in no other way. It fails with an
     * `UnknownOutcome` when that may have arrived. After any other error T3 did not take it.
     */
    answerSignIn: (card: InboxCard, { signInId: id, mark, answer }: CardSignInRequest): Promise<void> =>
      overLink(card, (way) => answerSignIn({ ...way, id, mark }, answer)),
    /** An answer to the ask of a card is through, so its thread waits on it no longer. `note` says how the ask ended, when "answered" does not. */
    answered: (source: Pick<LinkedSource, 'environmentId' | 'threadId' | 'askId'>, note?: string) => aggregate.answered(shownAsk(source), note),
    /**
     * Whether this device's T3 runs but does not answer. It takes later what it was sent before, and the
     * `t3` command would only wait for it.
     */
    async hangs(): Promise<boolean> {
      const limit = AbortSignal.timeout(T3_ANSWER_MS);
      return discoverLocal(config, limit).then(() => false, () => limit.aborted);
    },
    /**
     * Sends a reply to this device's T3: with `ids` over the connection alone, without through the `t3`
     * command. With `settled` it also goes into a settled thread, which T3 then opens again.
     */
    async localReply(
      id: string, text: string, { ids, settled = false }: { ids?: ReplyIds; settled?: boolean } = {}
    ): Promise<T3Dispatch> {
      const refused = t3ProfileProblem(config);
      if (refused) return { ok: false, stdout: '', stderr: refused, failedBeforeDelivery: true };
      return ids ? send(localAdapter(), id, text, ids, settled) : dispatchToT3Thread(config, id, text);
    },
    /** Sends a note about a draft over the link to its thread on another machine. A settled thread opens again. */
    note(key: string, text: string, ids: ReplyIds): Promise<T3Dispatch> {
      const { adapter, id } = machineOf(key);
      return send(adapter, id, text, ids, true);
    },
  };
}
