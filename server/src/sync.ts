import crypto from 'node:crypto';
import path from 'node:path';
import { planMachine, t3Faults } from '@dusk/shared/sorting';
import type { T3Health, TidyingFault } from '@dusk/shared/types';
import { isFlowCard } from '@dusk/shared/flow';
import type { FlowFile } from './adapters/flow.js';
import { createHostAdapters, type HostAdapterRegistry } from './adapters/index.js';
import { localHistoryState, readerProfileKey, t3HistoryAvailable } from './adapters/t3-history.js';
import type { AnswerReader } from './answers/reader.js';
import { withReading } from './asks/on-card.js';
import type { AskReader } from './asks/reader.js';
import { classifyStoredCommsItem, withOwnMessages } from './collectors/comms.js';
import {
  buildVaultConnectorHealthAndAlerts,
  collectHealthAndUsage,
  isActionableHealthIssue,
  isExcludedVaultCheckId,
  parseStoredVaultConnectorSources,
  reconcileVaultConnectorSources,
} from './collectors/health.js';
import { ASKED_AGAIN } from './activity.js';
import { passingFingerprint, withItems } from './collectors/closing-card.js';
import { isBareNothing } from './collectors/closing-lines.js';
import { asksInPassing, goesOnWith, planAsk, talkOf, REPLY_SHOWS_MS, type Plan } from './collectors/reports.js';
import {
  collectFromT3,
  evaluateT3ThreadAsksAsync,
  findDeletedThreadIds,
  findDispatchedMessageIndices,
  findInactiveThreadIds,
  fingerprintAsk,
  getT3DbChangeSignature,
  isAskedAgain,
  matchDispatchedReplies,
  readT3ChangeMark,
  forgetKeptThreads,
  t3AlertStillDue,
  t3FilesAtRest,
  resolveStoredCardsFromThreadEval,
  T3KeptReads,
  T3_KEPT_READ_MAX_AGE_MS,
  T3_MARK_TO_COME,
  T3_WATCHED_ROWS_MAX,
  tellUnread,
  type T3WatchedRows,
  withT3KeptReads,
  type CardMark,
  type T3CollectionResult,
  type ThreadAskEvalResult,
  type ThreadTimelineResult,
} from './collectors/t3.js';
import {
  collectT3RuntimeRequests,
  ensureRuntimeRequestMetadata,
  resolveFinishedRuntimeRequests,
  runtimeCardForStorage,
  type RuntimeCard,
  withLiveRequest,
} from './collectors/t3-runtime-requests.js';
import { cleanMaskedCard, cleanMaskedCommsItem, cleanMaskedText, hasMaskedLink, type LocalLinkSource } from './collectors/t3-sign-in-links.js';
import { draftNames } from './collectors/thread-drafts.js';
import { getTodayPkt } from './collectors/trackers.js';
import type { WhoIsMe } from './comms/me.js';
import { namesOf } from './comms/own-messages.js';
import { attachMessageLinks, contactEmailOfItem, syncBroughtDrafts } from './comms/message-for-person.js';
import { CommsPeople } from './comms/people.js';
import type { CommsTurns } from './comms/turns.js';
import { AccountReads, type FiledAccount } from './linked-accounts/account-reads.js';
import type { LinkedAccountsProvider, ToolReads } from './linked-accounts/index.js';
import { classifyWorkspace, T3_PROFILE_MISMATCH, t3ProfileState } from './config.js';
import type { GroupOf } from './contexts/grouping.js';
import type { Store } from './db.js';
import { FlowThreads } from './flow/threads.js';
import { sortDueCards } from './due-cards.js';
import { KeptConversations } from './kept-conversations.js';
import { quietHoursToPkt } from './onboarding/quiet-hours.js';
import { noteAskedAgain, type Replaced } from './services/asked-again.js';
import { alertCard, closeAlertsWithoutCheck, immediateHealthCards, longUnread, resolveRecoveredHealth } from './services/alert-cards.js';
import { reconcileCards } from './services/card-dedup.js';
import { doneAsksOnceMore, isDecisionItemSensitive, withSecondPresses, wordsAskOnceMore, wordsOffered } from './services/decisions.js';
import { evaluateCardWithRules, isHeldByRule } from './services/preferences.js';
import type { PushService } from './services/push.js';
import type { VoiceService } from './services/voice.js';
import { approvalOf, isSameTriedApproval } from './t3-host/approvals.js';
import { linkedSource } from './t3-host/linked-source.js';
import type { PlanReport } from './t3-host/plan-checks.js';
import type { CardRequests } from './requests/service.js';
import { questionOf } from './t3-host/questions.js';
import { computerName } from './this-computer.js';
import type { WhatsAppIntake } from './whatsapp/intake.js';
import type {
  ActiveRunInfo,
  DashboardSnapshot,
  HealthCheck,
  InboxCard,
  PreferenceRule,
  RuntimeConfig,
  SubscriptionStatus,
  TimelineUpdatedEvent,
  TrackerItem,
} from './types.js';
import {
  cardsForView,
  ContextService,
  isHidden,
  outsideHidden,
} from './contexts/service.js';

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

type NewCard = Omit<InboxCard, 'id' | 'updatedAt'>;

export interface T3FastWatchResult {
  ran: boolean;
  changed: boolean;
  dbChanged: boolean;
  changedThreadIds: string[];
  /** Set when the pass ran and its read of T3 history failed, so what it filed may be stale. */
  readError?: string;
  /** Threads whose run and item details could not be read in the pass, so their drafts may be stale. */
  unreadThreadIds?: ReadonlySet<string>;
  /** Threads the pass read, whose drafts it filed again. */
  scannedThreadIds?: ReadonlySet<string>;
}

function isAutomationTaskEnabled(store: Store, taskId: string): boolean {
  const raw = store.getMeta('automation_settings');
  if (!raw) return true;
  try {
    const parsed = JSON.parse(raw) as {
      enabled?: boolean;
      tasks?: { id?: string; enabled?: boolean }[];
    };
    if (parsed.enabled === false) return false;
    const taskRow = Array.isArray(parsed.tasks)
      ? parsed.tasks.find((t) => t?.id === taskId)
      : undefined;
    return taskRow?.enabled !== false;
  } catch {
    return true;
  }
}

/** How long a sync that has read T3 still waits for accounts, so its answer holds the quick ones. */
const ACCOUNTS_GRACE_MS = 2000;
/**
 * How long the threads on T3's list count as open once all of that read is done. A sync that waited longer for something else asks
 * T3 again. What is settled while Dusk reads changes T3's files, so the next look finds it.
 */
const T3_LIST_PROVES_MS = 2000;
/** So many reads of T3 in a row may run out of time and change nothing. The next one brings what it can get, and says what it could not. */
const T3_LATE_READS = 5;
/** How often T3 is read while accounts are still being read, as with a window open. */
const T3_DURING_ACCOUNTS_MS = 2000;
/** While T3 itself says what changes, the history reader looks this often for what it may have left out. */
const T3_LOOK_MS = 10_000;
/** What T3 says within this time of an ask, such as that its run has ended, goes into the same look. */
const T3_JOIN_MS = 250;
/** So long the alert of a day waits at most for cards that T3 has yet to be read again for. */
const DAY_WAITS_MS = 60_000;

export class SyncEngine {
  flow?: FlowFile;
  flowAnswers?: () => NonNullable<DashboardSnapshot['flow']>['answers'];
  /** Adds paired machines' threads to a snapshot. It leaves out the same groups the snapshot did. */
  environmentFeed?: (base: DashboardSnapshot, hiddenGroups: ReadonlySet<string>) => DashboardSnapshot;
  /** Joins each card that no thread waits behind with the agent that works on it. */
  requests?: Pick<CardRequests, 'show' | 'follow'>;
  /**
   * Whether a card is on the list now and alerts by itself. One of a paired machine that is turned off does not,
   * nor one that `notifyTogether` is about to tell of.
   */
  environmentShows?: (card: InboxCard) => boolean;
  /** Whether a card belongs to an active (non-disabled, non-T3-snoozed) machine/thread, ignoring startup alert batching. */
  environmentCardShown?: (card: InboxCard) => boolean;
  /** Whether the machine of a card has yet to say how the card stands, since this start or since it is back. */
  environmentAwaits?: (card: InboxCard) => boolean;
  /** Paired machines that must be connected again, as cards that alert. They are not stored. */
  environmentAlerts?: () => InboxCard[];
  /** The group of a paired machine's thread key, such as `@machine/thread`, when it is known. */
  environmentThreadGroup?: (key: string) => string | null;
  /** The plans that T3 calls signed out on a paired machine, and those of this computer that nobody has to sign in to. The kit's readings go first. */
  environmentPlans?: (readings: readonly SubscriptionStatus[]) => PlanReport;
  /** Has a paired machine's T3 look again at one plan. */
  environmentCheckPlan?: (machine: string, plan: string) => Promise<void>;
  /**
   * What this computer's T3 last said of each of its threads over the link: a name that changes with everything
   * their conversations show, or null for a thread the link does not hold. Null as a whole while there is no link
   * or it is silent, so T3 may have changed without a word.
   */
  environmentNews?: () => ((threadId: string) => string | null) | null;
  /**
   * For how many milliseconds this computer's T3 still counts as saying whatever a card may rest on. None while
   * something it said waits for the history reader.
   */
  environmentTells?: () => number;
  /** How often T3's history is looked at while a page is open. Null while none is. */
  lookEveryMs: number | null = null;
  /** The conversations of this computer's threads that pages have open. */
  readonly conversations = new KeptConversations<ThreadTimelineResult, 'excluded' | 'unavailable' | 'failed'>((threadId) => ({
    files: t3FilesAtRest(this.config), news: this.environmentNews?.()?.(threadId) ?? null,
  }));
  /** How T3 and each machine in Connections stand now. */
  environmentHealth?: () => T3Health;
  /** Whole text from this device's own T3 over its paired connection, when paired with itself. */
  localLinks?: LocalLinkSource;
  /** In-memory whole assistant texts seen over the paired link for open cards/drafts (never persisted). */
  private readonly keptAskWholeTexts = new Map<string, string>();
  /** Reads what the person writes to their agents, and folds what their words settle. */
  answers?: AnswerReader;
  /** Has the picked plan read what agents ask, and closes what waits for nobody any more. */
  asks?: Pick<AskReader, 'isAwaited' | 'waitsSince' | 'isLookedFor'>;
  /** How far T3 is on this computer while no tool is connected, and null when one is. Asked only without a T3. */
  unconnected?: () => DashboardSnapshot['unconnected'] | null;
  /** Knows who the person is, for the messages in Comms. */
  whoIsMe?: WhoIsMe;
  /** Reads Comms conversations through the tidying plan to say whose turn each one is. */
  private commsTurns?: CommsTurns;
  /** The plan picked for tidying while it cannot run. */
  tidyingFault?: (subscriptions: readonly SubscriptionStatus[]) => TidyingFault | null;
  /** When tidying last ran or was changed. */
  tidyingUpdatedAt?: () => string | null;
  /** Whether tidying runs now. */
  tidies?: () => boolean;
  /** How many workstreams have finished work that the person has not looked at. */
  workDone?: () => number;
  /** WhatsApp on the Mac: the chats the user chose, as Comms conversations. */
  whatsapp?: Pick<WhatsAppIntake, 'collect' | 'keepChosen'> & Partial<Pick<WhatsAppIntake, 'health'>>;
  /** Accounts linked in Settings, Connectors. Their items and sign-in alerts reach Needs You. */
  linkedAccounts?: LinkedAccountsProvider;
  /** Told what each read of an account brought, once that is stored. */
  toolReads?: Pick<ToolReads, 'stored'>;
  private lastSyncedAt = new Date(0).toISOString();
  private readonly serverBootId = crypto.randomUUID();
  private snapshotSeq = 0;
  /** Reads every connected account on its own, apart from what comes from T3. */
  private readonly accountReads: AccountReads;
  /** Syncs whose accounts are still being read, and whether each may alert. */
  private readonly readingAccounts = new Set<{ notify: boolean }>();
  /** Reads T3 for as long as `readingAccounts` holds any. */
  private t3Watch: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private fastInFlight: Promise<T3FastWatchResult> | null = null;
  private closing = false;
  private queuedResync = false;
  /** A pass that weighs the threads again waits for the one that runs. */
  private weighing: 'quiet' | 'alert' | null = null;
  private queuedNotifyPush = false;
  /** Whether every sync queued behind the running one came from the 30-second timer. */
  private queuedCached = true;
  /**
   * T3 history answers kept against the fingerprint of what asks depend on. The fast watch skips a
   * tick and the 30-second sync reuses them while it holds, for five minutes, or an hour while T3's
   * files did not change.
   */
  private readonly t3Kept = new T3KeptReads();
  /** The reader, database and profile the last fingerprint was read with. Another one reads again. */
  private lastReaderKey: string | null = null;
  /** A request lookup that failed was tried again once; the next failure waits for the normal schedule. */
  private requestLookupRetried = false;
  /** A sync held back alerts it decided on kept answers; a fresh read sends them. */
  private freshReadForPushOwed = false;
  /** The database signature an owed read was last retried at, so a read that keeps failing retries once per change. */
  private owedRetrySig: string | null = null;
  /** When a fresh read last ran for each held alert, so one that keeps failing to deliver reads once per window. */
  private readonly freshPushReads = new Map<string, number>();
  /** Held alerts waiting for the fresh read that sends them. */
  private readonly pendingFreshPushKeys = new Set<string>();
  /** Since when the alert of a day waits for some of its cards. */
  private dayHeldSince: number | null = null;
  // A successful row action can land while collectors are reading an older snapshot.
  private readonly settledDuringSync = new Set<string>();
  /** The cards that closed in this pass because their agent asked something newer. */
  private readonly replaced: Replaced[] = [];
  private readonly localSettlements = new Map<string, number>();
  /** Local pruned thread IDs absent from T3's projection on the last full read; dropped only if still absent on the next. */
  private missingPrunedThreads = new Set<string>();
  private liveRequests = new Map<string, RuntimeCard>();
  private activeRunsByThread = new Map<string, ActiveRunInfo>();
  private lastT3DbSignature: string | null = null;
  /** The last one that pages with an open conversation were told of. */
  private toldT3DbSignature: string | null = null;
  /** When the last read of T3 ended, which has the list of its threads. */
  private t3ReadAt = -Infinity;
  /** When the last read of T3 began. */
  private t3ReadFrom = '';
  /** How many reads of T3 in a row ran out of time. */
  private t3LateReads = 0;
  /** When the history reader last began to look for changes. */
  private t3LookedAt = -Infinity;
  /** When T3 last said that a card may rest on another thing now, and when it last did so in words that can be read here. */
  private t3ChangedAt = -Infinity;
  private t3CertainAt = -Infinity;
  /** The look that T3 asked for by saying so, and the one in case it says nothing more. */
  private t3Look: NodeJS.Timeout | undefined;
  private t3Doubt: NodeJS.Timeout | undefined;
  private lastThreadVersions = new Map<string, string>();
  private listeners = new Set<() => void>();
  private timelineListeners = new Set<(event: TimelineUpdatedEvent) => void>();
  private readonly adapters: HostAdapterRegistry;

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly push: PushService,
    voice: VoiceService,
    adapters?: HostAdapterRegistry,
    private readonly contexts = new ContextService(store, config),
    readonly people = new CommsPeople(store, config)
  ) {
    this.adapters = adapters ?? createHostAdapters(config, voice);
    config.flowThreads = FlowThreads.load(store, Boolean(config.flowFile));
    this.lastSyncedAt = this.store.getMeta('last_synced_at') ?? new Date(0).toISOString();
    this.accountReads = new AccountReads({
      store, config,
      provider: () => this.linkedAccounts,
      healthAlertsOn: () => isAutomationTaskEnabled(store, 'triage_degraded_health'),
      planJudges: () => this.commsTurns?.mayRead() ?? false,
      onAligned: () => this.requests?.follow(),
      onFiled: (filed) => this.accountFiled(filed),
    });
  }

  onFlowThreads?: (ids: string[]) => void;

  nameFlowThreads(threads: readonly { id: string }[]): void {
    const added = this.config.flowThreads?.add(this.store, threads);
    if (!added?.length) return;
    this.onFlowThreads?.(added);
    this.weighAgain(true);
  }

  readingAccount(id: string): boolean {
    return this.accountReads.busy(id);
  }

  /** Reads one account now, as it was connected or disconnected. */
  accountChanged(connectorId: string): Promise<void> {
    return this.accountReads.restart(connectorId);
  }

  /** Moves what came in from an account to the group the person chose for it, and shows it there. */
  accountRouted(connectorId: string): void {
    this.accountReads.reroute(connectorId);
    this.contexts.rerouted();
    this.announce();
  }

  /** Shows a change a tracker accepted at once. The answer to the person never waits for the tracker's next read. */
  trackerItemChanged({ id, source }: Pick<TrackerItem, 'id' | 'source'>, change: { close?: boolean; dueDate?: string }): DashboardSnapshot {
    this.accountReads.itemChanged(source, { ...change, id });
    return this.emitSnapshot();
  }

  /** Wires the live Comms turn reader so newly stored messages trigger a debounced reading. */
  setCommsTurns(turns: CommsTurns): void {
    this.commsTurns = turns;
  }

  /** The plan judged new mails, or cannot. Those that wait show in the Inbox now. */
  mailsJudged(): void {
    this.accountReads.showMessages();
    this.announce();
  }

  /** Whether new mails of this account still wait for the plan to judge them. */
  isJudging(connectorId: string): boolean {
    return this.accountReads.isJudging(connectorId);
  }

  /** An account's answer was stored. Open pages show it, and what it alerts goes out, without a pass. */
  private accountFiled(filed: FiledAccount): void {
    if (this.closing) return;
    const { id, changed, notify } = filed;
    this.toolReads?.stored(filed);
    // Only an account's sign-in and repair cards can alert. Its items never do.
    const alerts = [`auto-health:linked:${id}`, `auto-health:connector:${id}`].filter((alert) => this.store.getCardById(alert)?.status === 'open');
    if (notify && alerts.length > 0) this.pushOpenCards((card) => alerts.includes(card.id));
    if (changed) {
      this.announce();
      this.commsTurns?.look();
    }
  }

  /** When T3 and the other sources were last read. */
  get syncedAt(): string {
    return this.lastSyncedAt;
  }

  /** Calls `fn` when what the app shows may have changed. `buildSnapshot` says what it shows then. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  subscribeTimeline(fn: (event: TimelineUpdatedEvent) => void): () => void {
    this.timelineListeners.add(fn);
    return () => {
      this.timelineListeners.delete(fn);
    };
  }

  /** The hidden groups, which every view and live stream leaves out. */
  hiddenGroups(): ReadonlySet<string> {
    return this.contexts.hiddenGroups();
  }

  /** In which group a thread stands that is not stored, by the list as it is now. */
  groupOf(): GroupOf {
    return this.contexts.groupOf();
  }

  emitTimelineUpdated(event: TimelineUpdatedEvent): void {
    // A hidden group's thread IDs stay off the live stream, as they stay out of the snapshot.
    const hidden = this.contexts.hiddenGroups();
    if (hidden.size > 0) {
      const groups = this.threadGroups();
      const threadIds = event.threadIds.filter((id) => !isHidden({ groupId: groups(id) }, hidden));
      if (threadIds.length === 0 && event.threadIds.length > 0) return;
      event = { ...event, threadIds };
    }
    for (const fn of this.timelineListeners) {
      try {
        fn(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  /**
   * Tells open pages which conversations changed with T3's database. The link to this computer's T3 has said it of
   * the threads it holds. Without the link a pass compared the threads on T3's list, and one that found no change
   * there knows of none. An open conversation of any other thread is in question too.
   */
  private tellConversations(threadIds: string[], dbChanged: boolean, updatedAt = new Date().toISOString()): void {
    const newsOf = dbChanged ? this.environmentNews?.() : null;
    if (newsOf || (dbChanged && threadIds.length > 0)) {
      const doubtful = this.conversations.doubtful((id) => (newsOf ? newsOf(id) !== null : this.lastThreadVersions.has(id)));
      threadIds = [...new Set([...threadIds, ...doubtful])];
    }
    if (threadIds.length > 0 || (dbChanged && !newsOf)) this.emitTimelineUpdated({ threadIds, dbChanged, updatedAt });
  }

  /**
   * Looks up the group each thread stands in: a paired machine's from its live thread list, this
   * device's from its workstreams and then its cards. Unknown threads return null.
   */
  private threadGroups(): (threadId: string) => string | null {
    let local: Map<string, string | null> | null = null;
    return (threadId) => {
      if (threadId.startsWith('@')) return this.environmentThreadGroup?.(threadId) ?? null;
      if (!local) {
        local = new Map();
        const rows = this.store.db
          .prepare('SELECT thread_id, group_id FROM cards WHERE thread_id IS NOT NULL ORDER BY updated_at')
          .all() as { thread_id: string; group_id: string | null }[];
        for (const row of rows) local.set(row.thread_id, row.group_id);
        for (const w of this.store.listWorkstreams()) local.set(w.threadId, w.groupId ?? null);
      }
      return local.get(threadId) ?? null;
    };
  }

  /** Whether a plan is about to say that nothing on this card waits for the person. Until then nobody is alerted about it. */
  private isBeingRead(card: InboxCard): boolean {
    return this.answers?.readingOf(card) !== undefined || this.asks?.isAwaited(card) === true;
  }

  /** Keeps plan-read message drafts in Comms in sync with open and snoozed cards. */
  reconcileBroughtDrafts(): boolean {
    try {
      const cards = [...this.store.listCards('open'), ...this.store.listCards('snoozed')];
      return syncBroughtDrafts(this.store, cards, {
        canCreate: (card) => this.environmentCardShown?.(card) ?? true,
      });
    } catch (err) {
      console.warn('[sync] reconcileBroughtDrafts failed:', err);
      return false;
    }
  }

  /** A plan has read what the agent asks on this card, or none can. An alert that waited for that goes out now. */
  askRead(read: InboxCard): void {
    if (this.closing) return;
    this.reconcileBroughtDrafts();
    const machineOf = this.push.toldWith?.() ?? (() => null);
    this.pushOpenCards((card) => card.id === read.id || (machineOf(card) !== null && machineOf(card) === machineOf(read)));
    this.announce();
  }

  /** Sends the alerts of cards that were just filed, such as a paired machine's, unless their group is hidden. */
  notifyCards(cards: readonly InboxCard[]): void {
    const mayAlert = this.contexts.pushFilter();
    // The list can be newer than the card. Then the stored one stands in its new group already.
    const allowed = cards.filter((card) => mayAlert(this.store.getCardById(card.id) ?? card) && !this.isBeingRead(card));
    this.alert(allowed.map((card) => this.push.notifyForCard(card)));
  }

  /** Notes at once which cards make one alert, so that a restart before it is out makes no more of them. */
  bringTogether(cards: readonly InboxCard[]): void {
    this.push.bringTogether(cards);
  }

  /** The cards of a machine that this one alert is still to tell of. */
  untold(environmentId: string): InboxCard[] {
    return this.push.untold(environmentId);
  }

  /** Sends one alert for all the cards that a machine brought as it came back. */
  notifyTogether(cards: readonly InboxCard[]): void {
    const ids = new Set(cards.map((card) => card.id));
    this.pushOpenCards((card) => ids.has(card.id));
  }

  private alert(sent: readonly Promise<boolean>[]): void {
    if (sent.length === 0) return;
    void Promise.allSettled(sent.map((one) => Promise.race([
      one,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000).unref?.()),
    ]))).catch((err) => console.warn('[push] batch notify error:', err));
  }

  /**
   * Alerts for every open card. The push log drops a card already delivered, and a card held back
   * in quiet hours goes once they end.
   */
  private pushOpenCards(only: (card: InboxCard) => boolean = () => true, decidedOnKeptReads = false): void {
    const filter = this.contexts.pushFilter();
    // A card may be about to close with what the person wrote. It alerts once it is known that something is open, and one alert
    // for several cards once that is known of each.
    const open = this.store.listCards('open').filter((card) =>
      (!isFlowCard(card) || this.flow?.list) && (this.environmentShows?.(card) ?? true));
    const machineOf = this.push.toldWith?.() ?? (() => null);
    const unclear = open.filter((card) => this.isBeingRead(card));
    const machines = new Set(unclear.map(machineOf));
    const shown = open.filter((card) => !unclear.includes(card) && (machineOf(card) === null || !machines.has(machineOf(card))));
    const all = [...shown, ...(this.environmentAlerts?.() ?? [])].filter(filter);
    let stored = all.filter(only);
    // A card read from answers kept against the fingerprint may be stale: its thread renamed to an
    // excluded title, or its ask answered, in a way the fingerprint does not see. Such a card alerts
    // only after T3 is read again. A paired link keeps its cards itself, from what T3 sends it.
    if (decidedOnKeptReads && t3HistoryAvailable(this.config)) {
      const held = stored.filter((card) => card.threadId && !linkedSource(card) && (this.push.wouldNotify?.(card) ?? true));
      if (held.length > 0) {
        const heldIds = new Set(held.map((card) => card.id));
        stored = stored.filter((card) => !heldIds.has(card.id));
        // An alert that a fresh read already tried, and that did not reach a device, waits five
        // minutes for the next one, so a push that keeps failing does not read T3 on every sync.
        const now = performance.now();
        for (const [key, at] of this.freshPushReads) {
          if (now - at >= T3_KEPT_READ_MAX_AGE_MS || now < at) this.freshPushReads.delete(key);
        }
        for (const card of held) {
          const key = `${card.fingerprint}:${card.askCreatedAt}`;
          if (this.freshPushReads.has(key)) continue;
          this.pendingFreshPushKeys.add(key);
          this.freshReadForPushOwed = true;
        }
      }
    }
    const { alone, together, ofTheDay } = this.push.sortOut?.(stored) ?? { alone: stored, together: [], ofTheDay: [] };
    const looked = new Set(stored);
    const others = this.push.sortOut?.(all.filter((card) => !looked.has(card))).ofTheDay ?? [];
    this.alert([
      ...alone.map((card) => this.checkThenNotify(card)),
      ...together.map((cards) => this.push.notifyTogether(cards)),
      ...this.alertOfDay(ofTheDay, others),
    ]);
  }

  /**
   * The one alert for all cards whose day has come, `looked` and the `others` that this pass is not about. It waits a
   * little for those that T3 has yet to be read again for, here or on a machine that is not back yet.
   */
  private alertOfDay(looked: readonly InboxCard[], others: readonly InboxCard[]): Promise<boolean>[] {
    const isReadHere = (card: InboxCard) => Boolean(card.threadId) && !linkedSource(card) && t3HistoryAvailable(this.config);
    const cards = [...looked, ...others.filter((card) => !isReadHere(card))];
    const waits = others.some(isReadHere) || cards.some((card) => this.environmentAwaits?.(card));
    this.dayHeldSince = waits ? this.dayHeldSince ?? performance.now() : null;
    const isHeld = this.dayHeldSince !== null && performance.now() - this.dayHeldSince <= DAY_WAITS_MS;
    return isHeld || cards.length === 0 ? [] : [this.checkThenNotifyOfDay(cards)];
  }

  private async checkThenNotify(card: InboxCard): Promise<boolean> {
    return (await this.isStillDue(card)) && this.push.notifyForCard(card);
  }

  private async checkThenNotifyOfDay(cards: readonly InboxCard[]): Promise<boolean> {
    const due = await Promise.all(cards.map((card) => this.isStillDue(card)));
    return this.push.notifyOfDay(cards.filter((_card, index) => due[index]));
  }

  /**
   * Whether an alert may go for a card. For one that the history reader keeps, one read by ID has to show its thread
   * under an allowed title and, for a request card, the request still active. Anything else holds it, and it goes on
   * a later sync if it is still due.
   */
  private async isStillDue(card: InboxCard): Promise<boolean> {
    const local = card.threadId && !linkedSource(card) && t3HistoryAvailable(this.config);
    if (!local || !(this.push.wouldNotify?.(card) ?? true)) return true;
    // First, because Tailscale can take seconds to answer, and the read below is the last word on the card.
    await this.push.recheck?.();
    const requestId = card.metadata?.t3RuntimeRequest ? String((card.metadata.t3RuntimeRequest as { turnItemId?: unknown }).turnItemId ?? '') : null;
    const answered = this.store.answeredThreads().has(card.threadId!);
    const now = await t3AlertStillDue(this.config, { threadId: card.threadId!, requestId, answered }).catch(() => 'unreadable' as const);
    return now === 'due';
  }

  /** A stored card as a page gets it. It says which items the decide endpoint treats as sensitive, by the same rule. */
  private wholeMessageText(threadId: string, messageId: string | null | undefined, eligible: boolean): string | null {
    if (!this.localLinks?.paired?.()) {
      if (this.keptAskWholeTexts.size > 0) this.keptAskWholeTexts.clear();
      return null;
    }
    if (!messageId || !eligible) return null;
    const key = `${threadId}\0${messageId}`;
    const live = this.localLinks.cachedMessageText?.(threadId, messageId) ?? null;
    if (live !== null) {
      if (this.keptAskWholeTexts.size >= 500 && !this.keptAskWholeTexts.has(key)) {
        const oldest = this.keptAskWholeTexts.keys().next().value;
        if (oldest !== undefined) this.keptAskWholeTexts.delete(oldest);
      }
      this.keptAskWholeTexts.set(key, live);
      return live;
    }
    return this.keptAskWholeTexts.get(key) ?? null;
  }

  asShown(card: InboxCard): InboxCard {
    const reading = this.answers?.readingOf(card);
    const keptBy = this.answers?.keptBy(card);
    const askReadSince = this.asks?.waitsSince(card);
    // The page gets what was read of it on its items.
    const { askReading: _, ...metadata } = card.metadata;
    const shown = {
      ...this.withTriedAnswer(ensureRuntimeRequestMetadata(withLiveRequest({ ...withReading(card), metadata }, this.liveRequests))),
      ...(reading ? { reading } : {}), ...(keptBy ? { keptBy } : {}), ...(askReadSince ? { askReadSince } : {}),
    };
    // The page asks for a second press exactly where the server wants one.
    const withPresses = shown.items.length === 0 ? shown : {
      ...shown,
      items: shown.items.map((item) => {
        if (!item.reading) return { ...item, sensitive: isDecisionItemSensitive(item), onceMore: wordsAskOnceMore(item), confirmDone: doneAsksOnceMore(item), ...wordsOffered(item) };
        const { missing } = item.reading;
        const lookedFor = missing && this.asks?.isLookedFor(card, item.reading.quote) ? { missing: { ...missing, isLookedFor: true as const } } : {};
        const read = withSecondPresses(shown, { ...item, reading: { ...item.reading, ...lookedFor } });
        return { ...item, sensitive: read.kind === 'do', reversible: Boolean(item.hasDefault) && !read.default?.confirm, reading: read };
      }),
    };
    if (!withPresses.threadId || withPresses.metadata?.environment) return withPresses;
    const liveTitle = this.localLinks?.threadTitle(withPresses.threadId) ?? null;
    const liveBody = this.wholeMessageText(withPresses.threadId, withPresses.askMessageId, liveTitle !== null);
    return cleanMaskedCard(withPresses, liveTitle, liveBody);
  }

  /** Says that what the app shows may have changed. Nothing is built here: nobody may be looking. */
  announce(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // ignore listener errors
      }
    }
  }

  /** Announces a change and returns what the app shows with it, for the answer to a request. */
  emitSnapshot(): DashboardSnapshot {
    this.announce();
    return this.buildSnapshot();
  }

  private captureT3StateFingerprints(): {
    cardById: Map<string, string>;
    cardThreadById: Map<string, string>;
    workstreamSig: string;
    activeRunSig: string;
    draftSig: string;
    coverageSig: string;
  } {
    const cardById = new Map<string, string>();
    const cardThreadById = new Map<string, string>();
    for (const c of [...this.store.listCards('open'), ...this.store.listCards('snoozed')]) {
      if (c.threadId) cardThreadById.set(c.id, c.threadId);
      cardById.set(
        c.id,
        `${c.updatedAt}|${c.status}|${c.askMessageId ?? ''}|${c.priority}|${c.buriedTurns}|${c.summary}|${JSON.stringify(c.metadata.t3RuntimeRequest ?? null)}`
      );
    }
    const workstreamSig = JSON.stringify(
      this.store.listWorkstreams().map((w) => [
        w.threadId,
        w.status,
        w.blockedOnMeCount,
        w.runningWorkersCount,
        w.itemCount,
        w.lastActivityAt,
        w.activeRun?.runId ?? null,
        w.activeRun?.status ?? null,
      ])
    );
    const activeRunSig = JSON.stringify(
      Array.from(this.activeRunsByThread.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([tid, r]) => [tid, r.runId, r.status, r.startedAt])
    );
    const draftSig = this.store.draftsMark();
    const coverageSig = this.store.getMeta('t3_coverage') ?? '';
    return { cardById, cardThreadById, workstreamSig, activeRunSig, draftSig, coverageSig };
  }

  private collectLocallyClosedT3Asks(): {
    locallyClosedAskKeys: Set<string>;
    locallyClosedCardsByFingerprint: Map<
      string,
      {
        status: 'done' | 'hidden' | 'snoozed';
        askCreatedAt: string;
        askMessageId: string | null;
        resolvedAt: string | null;
        resolutionNote: string | null;
      }
    >;
    cardMarksByThread: Map<string, CardMark[]>;
  } {
    const locallyClosedAskKeys = new Set<string>();
    const locallyClosedCardsByFingerprint = new Map<
      string,
      {
        status: 'done' | 'hidden' | 'snoozed';
        askCreatedAt: string;
        askMessageId: string | null;
        resolvedAt: string | null;
        resolutionNote: string | null;
      }
    >();
    const nowMs = Date.now();
    const closed = this.store.listClosedT3Asks();
    for (const { fingerprint, snoozedUntil, ...ask } of closed) {
      if (ask.status === 'snoozed') {
        const snoozeMs = snoozedUntil ? Date.parse(snoozedUntil) : NaN;
        if (!Number.isFinite(snoozeMs) || snoozeMs <= nowMs) continue;
      }
      locallyClosedAskKeys.add(fingerprint);
      locallyClosedCardsByFingerprint.set(fingerprint, ask);
    }
    return { locallyClosedAskKeys, locallyClosedCardsByFingerprint, cardMarksByThread: this.store.cardMarks(closed) };
  }

  private collectPrunedClosedT3Asks(threadIds: readonly string[]): {
    locallyClosedAskKeys: Set<string>;
    locallyClosedCardsByFingerprint: Map<
      string,
      {
        status: 'done' | 'hidden' | 'snoozed';
        askCreatedAt: string;
        askMessageId: string | null;
        resolvedAt: string | null;
        resolutionNote: string | null;
        isPruned: true;
        isReport: boolean;
        bodyHash: string;
      }
    >;
    cardMarksByThread: Map<string, CardMark[]>;
  } {
    const locallyClosedAskKeys = new Set<string>();
    const locallyClosedCardsByFingerprint = new Map<
      string,
      {
        status: 'done' | 'hidden' | 'snoozed';
        askCreatedAt: string;
        askMessageId: string | null;
        resolvedAt: string | null;
        resolutionNote: string | null;
        isPruned: true;
        isReport: boolean;
        bodyHash: string;
      }
    >();
    const pruned = this.store.listPrunedClosedT3Asks(threadIds);
    for (const { fingerprint, snoozedUntil: _, ...ask } of pruned) {
      locallyClosedAskKeys.add(fingerprint);
      locallyClosedCardsByFingerprint.set(fingerprint, { ...ask, isPruned: true });
    }
    return {
      locallyClosedAskKeys,
      locallyClosedCardsByFingerprint,
      cardMarksByThread: this.store.cardMarks(pruned, { includeReopenedLive: false }),
    };
  }

  /**
   * The T3 threads that the reader looks at first: those with a draft that waits, ahead of open cards under the reader's
   * bound, so a draft replaced there is retired before it can be sent, and those with an open or snoozed card.
   */
  private threadsToRead(): string[] {
    return [...new Set([...this.store.listPendingDraftThreadIds(), ...this.store.listOpenT3ThreadIds()])];
  }

  /**
   * Reconcile persisted open/snoozed non-native T3 cards
   * whose source assistant message was amended, withdrawn, changed to DONE / "no action required"
   * / another kind, or deleted.
   *
   * Rules (strictly gated on !t3Res.t3Error and thread actually scanned in t3Res):
   * 1. If card.askMessageId IS present in the thread's scanned messages (`evalInput.messages`),
   *    and that message is NO LONGER an open ask producing `card.fingerprint` (edited to a new
   *    question, changed to DONE, changed to "no action required" / withdrawn, or changed kind),
   *    retire the stale card as `done` / `superseded_duplicate`.
   * 2. If the thread has FULL source coverage (`hasOlderUnscanned === false`, no read error, and
   *    no `metadataUnavailable`), and card.askMessageId is completely ABSENT from the thread's
   *    full scanned messages (deleted or replaced row) with no remaining open ask matching the
   *    card's fingerprint, retire the stale card as `done` / `superseded_duplicate`.
   * 3. CRITICAL GUARD: Whenever a thread has a read error (`t3Res.t3Error`), `metadataUnavailable`,
   *    is unscanned, or has a truncated message window (`hasOlderUnscanned === true`), NEVER retire
   *    absent pre-window cards — preserve them!
   */
  private reconcileAmendedT3Sources(
    t3Res: T3CollectionResult,
    refreshedEvalByThread?: ReadonlyMap<string, ThreadAskEvalResult>
  ): void {
    if (t3Res.t3Error) return;
    const threadEvalInputs = t3Res.threadEvalInputsByThread;
    if (!threadEvalInputs || threadEvalInputs.size === 0) return;

    const candidates = [...this.store.listCards('open'), ...this.store.listCards('snoozed')];
    if (candidates.length === 0) return;

    interface ThreadSourceIndex {
      scannedMsgIds: Set<string>;
      openFpsByMsg: Map<string, Set<string>>;
      openThreadFps: Set<string>;
    }
    const indexByThread = new Map<string, ThreadSourceIndex>();

    const getThreadIndex = (tid: string): ThreadSourceIndex | null => {
      const cached = indexByThread.get(tid);
      if (cached) return cached;
      const evalInput = threadEvalInputs.get(tid);
      if (!evalInput) return null;
      const evalResult = refreshedEvalByThread?.get(tid) ?? evalInput.evalResult;
      if (!evalResult) return null;

      const scannedMsgIds = new Set<string>();
      for (const m of evalInput.messages) {
        if (m.message_id) scannedMsgIds.add(m.message_id);
      }
      const openFpsByMsg = new Map<string, Set<string>>();
      const openThreadFps = new Set<string>();

      for (const { msgIdx, dedupKey, messageId, mergedMessageIds } of evalResult.unresolvedAsks) {
        if (msgIdx < 0) continue;
        openThreadFps.add(dedupKey);
        for (const id of [messageId, ...mergedMessageIds]) {
          if (id) openFpsByMsg.set(id, (openFpsByMsg.get(id) ?? new Set<string>()).add(dedupKey));
        }
      }

      const idx: ThreadSourceIndex = {
        scannedMsgIds,
        openFpsByMsg,
        openThreadFps,
      };
      indexByThread.set(tid, idx);
      return idx;
    };

    const emittedOpenByThreadMsg = new Map<string, Set<string>>();
    for (const card of t3Res.cards) {
      if (
        card.status !== 'open' ||
        !card.threadId ||
        !card.askMessageId ||
        card.metadata.t3RuntimeRequest ||
        this.settledDuringSync.has(card.threadId)
      ) {
        continue;
      }
      const key = `${card.threadId}\0${card.askMessageId}`;
      let fps = emittedOpenByThreadMsg.get(key);
      if (!fps) {
        fps = new Set<string>();
        emittedOpenByThreadMsg.set(key, fps);
      }
      fps.add(card.fingerprint);
    }

    for (const c of candidates) {
      if (
        !c.threadId ||
        !c.askMessageId ||
        c.metadata.t3RuntimeRequest ||
        c.reopenedAt ||
        // The paired link may have filed it after this pass read the thread, and closes it itself.
        linkedSource(c) ||
        this.settledDuringSync.has(c.threadId) ||
        this.store.holdsDraftOf(c)
      ) {
        continue;
      }
      if (emittedOpenByThreadMsg.get(`${c.threadId}\0${c.askMessageId}`)?.has(c.fingerprint)) {
        continue;
      }
      const evalInput = threadEvalInputs.get(c.threadId);
      if (!evalInput) continue;
      const idx = getThreadIndex(c.threadId);
      if (!idx) continue;

      if (idx.scannedMsgIds.has(c.askMessageId)) {
        const openFps = idx.openFpsByMsg.get(c.askMessageId);
        if (openFps?.has(c.fingerprint)) continue;
        // Nobody amended a message that has the text of the card. An older version took other words from it, and this is still its card.
        const isSameText = evalInput.messages.find((m) => m.message_id === c.askMessageId)?.text?.trim() === c.body;
        if (isSameText && [...(openFps ?? [])].some((fingerprint) => this.store.filedAs({ ...c, fingerprint }) === c.fingerprint)) continue;
        this.store.updateCardStatus(c.id, 'done', { resolutionNote: 'superseded_duplicate' });
        continue;
      }

      // askMessageId is absent from scanned messages: ONLY retire T3-collected cards under
      // verified full coverage (leaving truncated/error windows and manually-seeded fixtures intact).
      const hasFullCoverage =
        evalInput.hasOlderUnscanned === false &&
        !evalInput.metadataUnavailable &&
        !t3Res.metadataUnavailable;
      const isT3CollectedCard = c.sourceRef === `t3:${c.threadId}`;
      if (hasFullCoverage && isT3CollectedCard && !idx.openThreadFps.has(c.fingerprint)) {
        this.store.updateCardStatus(c.id, 'done', { resolutionNote: 'superseded_duplicate' });
      }
    }
  }

  /** Files what a pass found, and says whether that changed a card. */
  private fileCards(
    found: readonly NewCard[],
    rules: PreferenceRule[],
    t3Res: T3CollectionResult,
    refreshedEvalByThread?: ReadonlyMap<string, ThreadAskEvalResult>
  ): boolean {
    let filed = false;
    // What an agent stopped for comes first, because what it asks in passing leaves out what is on another card.
    const inPassing = found.filter(asksInPassing).sort((a, b) => Date.parse(a.askCreatedAt) - Date.parse(b.askCreatedAt));
    for (const rawCard of [...found.filter((card) => !asksInPassing(card)), ...inPassing]) {
      if (rawCard.threadId && this.settledDuringSync.has(rawCard.threadId)) continue;
      const plan = this.planFor(rawCard, t3Res, refreshedEvalByThread);
      for (const { id, status, snoozedUntil } of plan?.over ?? []) {
        // It closed when the agent went on, so that a question from after that counts as new.
        this.store.updateCardStatus(id, 'done', {
          resolutionNote: rawCard.resolutionNote ?? (plan!.items.length ? ASKED_AGAIN : 'superseded_in_t3'),
          resolvedAt: rawCard.resolvedAt ?? rawCard.askCreatedAt,
        });
        this.replaced.push({ id, before: { status, snoozedUntil } });
        filed = true;
      }
      if (plan?.retired) {
        this.store.giveUpFingerprint(plan.retired.id);
        filed = true;
      }
      if (plan && !plan.items.length) continue;
      const card = plan ? withItems(rawCard, plan.items) : rawCard;
      const evaluated = evaluateCardWithRules(card, rules);
      const { changed } = this.store.upsertCard({
        ...card,
        priority: evaluated.priority,
        score: evaluated.score,
        status: evaluated.status,
        resolutionNote: evaluated.status === 'hidden' ? 'suppressed_by_rule' : card.resolutionNote,
        appliedRuleIds: evaluated.appliedRuleIds,
        metadata: {
          ...card.metadata,
          ...(asksInPassing(card) ? { reportedAt: card.askCreatedAt } : {}),
          ...(plan?.answeredBefore ? { answeredBefore: plan.answeredBefore } : {}),
          ...(plan?.askRead ? { askRead: plan.askRead } : {}),
        },
      }, plan?.link);
      if (changed) filed = true;
    }
    noteAskedAgain(this.store, this.replaced.splice(0));
    return filed;
  }

  /**
   * Where a question goes that the agent asked in passing, or that takes over the card of such a one. Null
   * for any other, which the store files by its words.
   */
  private planFor(
    card: NewCard,
    t3Res: T3CollectionResult,
    refreshedEvalByThread?: ReadonlyMap<string, ThreadAskEvalResult>
  ): Plan | null {
    const { threadId, askMessageId, askCreatedAt } = card;
    const input = t3Res.threadEvalInputsByThread?.get(threadId ?? '');
    const read = refreshedEvalByThread?.get(threadId ?? '') ?? input?.evalResult;
    if (!threadId || !input || !read || card.metadata.t3RuntimeRequest) return null;
    const ask = read.unresolvedAsks.find(({ messageId, dedupKey }) => messageId === askMessageId && dedupKey === card.fingerprint);
    const before = ask?.mergedMessageIds ?? new Set();
    const inPassing = asksInPassing(card);

    const placeOf = ({ askMessageId: id }: InboxCard) => read.talk.findIndex((turn) => turn.id === id);
    const goesOn = (one: InboxCard) => !this.answers?.isPutOff({ threadId, askMessageId: one.askMessageId ?? null }) && (asksInPassing(one)
      ? before.has(one.askMessageId ?? '') ||
        // What it asks can stand before the first message that was read.
        (placeOf(one) < 0 && one.fingerprint === passingFingerprint(threadId) && goesOnWith(card, one, inPassing))
      // The agent stops once more, in other words, for all of what the person opened again.
      : one.reopenedAt && one.fingerprint !== card.fingerprint && before.has(one.askMessageId ?? ''));
    const takes = this.store.listThreadCards(threadId, 'waiting').filter((one) => goesOn(one) &&
      // One that the person opened again stays, until the agent says more.
      !(Date.parse(one.reopenedAt ?? '') >= Date.parse(askCreatedAt)))
      .sort((a, b) => Number(Boolean(b.reopenedAt)) - Number(Boolean(a.reopenedAt)) || placeOf(b) - placeOf(a));
    if (card.status === 'done') return inPassing ? { items: [], over: takes } : null;
    if (!inPassing && !takes.length) return null;

    const cards = this.store.listThreadCards(threadId);
    const shownAt = new Map([...input.dispatches].map(([at, { id }]) => [id, at]));
    // Nobody waits for a reply from before the first message that was read, or for one that T3 never showed.
    const mayShowFrom = Math.max(Date.parse(read.talk[0]?.at), Date.now() - REPLY_SHOWS_MS);
    const replies = (this.store.getRecentDispatchedReplies(14, threadId).get(threadId) ?? []).flatMap(({ id, cardId, messageId, createdAtMs }) => {
      const at = shownAt.get(id) ?? read.talk.findIndex((turn) => turn.id === messageId);
      const place = at < 0 && createdAtMs > mayShowFrom ? Infinity : at;
      return cardId && place >= 0 ? [{ cardId, sentAt: new Date(createdAtMs).toISOString(), at: place }] : [];
    });
    return planAsk(card, cards, talkOf(read.talk, cards, replies), takes);
  }

  private reconcileT3Coverage(t3Res: T3CollectionResult): void {
    if (t3Res.t3Error) return;
    const { threadsOmitted, messageWindowsTruncated, draftsUnread, threadsUnread } = t3Res.coverage;
    const incomplete = Boolean(t3Res.metadataUnavailable) || threadsOmitted > 0 || messageWindowsTruncated > 0 || Boolean(draftsUnread) || Boolean(threadsUnread);
    this.store.setMeta('t3_coverage', JSON.stringify({ ...t3Res.coverage, incomplete }));
    const readUntil = this.t3ReadUntil();
    for (const id of t3Res.readWhole ?? []) readUntil.set(id, Date.parse(this.t3ReadFrom));
    for (const id of readUntil.keys()) if (!t3Res.threadVersions.has(id)) readUntil.delete(id);
    this.store.setMeta('t3_read_until', JSON.stringify(Object.fromEntries(readUntil)));
  }

  /** When the last pass that read a long thread whole began, for each of them. A restart keeps it. */
  private t3ReadUntil(): Map<string, number> {
    return new Map(Object.entries(JSON.parse(this.store.getMeta('t3_read_until') || '{}') as Record<string, number>));
  }

  private async reconcileT3AnsweredAndDrafts(
    t3Res: T3CollectionResult,
    initialDispatchIds: ReadonlySet<string>
  ): Promise<Map<string, ThreadAskEvalResult>> {
    const refreshedEvalByThread = new Map<string, ThreadAskEvalResult>();
    if (t3Res.t3Error) return refreshedEvalByThread;
    // The history reader reads, so this computer's drafts are looked after, whatever Connections says.
    this.store.bringDraftsBack(this.config.t3EnvironmentId);
    if (t3Res.projectsOk) {
      this.store.replaceProjects(t3Res.projects);
    }
    // Positive-evidence pruning: close ONLY open cards whose thread_id T3 explicitly reports as settled or non-user
    await this.closeInactive(t3Res, this.store.listOpenT3ThreadIds());
    this.store.resolveNoOpOpenT3Cards(isBareNothing);

    // Re-check ONLY newly reserved dispatched_replies recorded while collectFromT3 was in flight,
    // preserving collectFromT3's chronological 1-to-1 matching for earlier echoes so a direct
    // T3 human reply repeating earlier text is never swallowed.
    const freshDispatched = this.store.getRecentDispatchedReplies(14);
    const verifiedHumanReplies = new Map<string, string>();
    for (const [tid, createdAt] of t3Res.latestHumanReplyByThread.entries()) {
      const msgInfo = t3Res.latestHumanMessageByThread.get(tid);
      const newlyReserved = (freshDispatched.get(tid) ?? []).filter(
        (r) => !initialDispatchIds.has(r.id)
      );
      if (msgInfo && newlyReserved.length > 0) {
        const matched = findDispatchedMessageIndices(
          [
            {
              message_id: msgInfo.messageId,
              role: 'user',
              created_by: 'user',
              created_at: msgInfo.createdAt,
              text: msgInfo.text,
            },
          ],
          newlyReserved
        );
        if (matched.size > 0) continue;
      }
      verifiedHumanReplies.set(tid, createdAt);
    }
    const verifiedAuthConfirms = new Map<string, string>();
    for (const [tid, createdAt] of t3Res.latestAuthConfirmByThread.entries()) {
      verifiedAuthConfirms.set(tid, createdAt);
    }
    for (const id of t3Res.recoveredReplyIds ?? []) this.store.resolveDispatchedReply(id);

    // Evaluate stored open/snoozed T3 cards through the exact same pure evaluator used by collectFromT3
    // so cold import and warm sync produce 100% identical per-ask resolutions.
    const resolvedCardIds = new Map<string, string>();
    /** What was asked in passing and closed with what the agent wrote since. */
    const closedByAgent = new Set<string>();
    const askedAgain = new Set<string>();
    const managedThreadIds = new Set<string>();
    const threadEvalInputs = t3Res.threadEvalInputsByThread;
    if (threadEvalInputs && threadEvalInputs.size > 0) {
      const openOrSnoozedByThread = new Map<string, InboxCard[]>();
      for (const c of [...this.store.listCards('open'), ...this.store.listCards('snoozed')]) {
        if (!c.threadId || c.metadata.t3RuntimeRequest) continue;
        const list = openOrSnoozedByThread.get(c.threadId) ?? [];
        list.push(c);
        openOrSnoozedByThread.set(c.threadId, list);
      }
      let evalThreadIdx = 0;
      for (const [tid, cards] of openOrSnoozedByThread.entries()) {
        const evalInput = threadEvalInputs.get(tid);
        if (!evalInput) continue;
        if (evalThreadIdx++ > 0) {
          await yieldToEventLoop();
        }
        managedThreadIds.add(tid);
        const newlyReserved = (freshDispatched.get(tid) ?? []).filter(
          (r) => !initialDispatchIds.has(r.id)
        );
        let mergedDispatches = evalInput.dispatches;
        let hasNewDispatches = false;
        if (newlyReserved.length > 0) {
          mergedDispatches = new Map(evalInput.dispatches);
          const extra = matchDispatchedReplies(
            evalInput.messages,
            newlyReserved,
            evalInput.messages.length >= 60
          );
          for (const [idx, rec] of extra.entries()) {
            if (!mergedDispatches.has(idx)) {
              mergedDispatches.set(idx, rec);
              hasNewDispatches = true;
            }
          }
        }
        let read = hasNewDispatches ? undefined : evalInput.evalResult;
        let resolved = read && resolveStoredCardsFromThreadEval(read, cards);
        if (!read || !resolved) {
          try {
            read = await evaluateT3ThreadAsksAsync({
              threadId: tid,
              threadTitle: cards[0]?.threadTitle ?? tid,
              messages: evalInput.messages,
              dispatches: mergedDispatches,
              storedCards: cards,
              doneRuleFrom: evalInput.doneRuleFrom,
              cardMarks: evalInput.cardMarks,
              laterCards: evalInput.laterCards,
              metadataUnavailable: evalInput.metadataUnavailable,
              answers: evalInput.answers,
              ending: this.store.asksRead.ending,
              workspace: evalInput.workspace,
              waiting: evalInput.waiting,
              openKey: evalInput.openKey,
              rules: evalInput.rules,
              nameDrafts: draftNames(tid, (threadId) => this.store.threadDrafts(threadId)),
            });
          } catch (error) {
            // A rule failed on a card from before what was read. The cards and drafts of this thread stay as they are,
            // and the next pass reads it whole again, since what is older was not weighed.
            tellUnread(`thread ${tid}`, error);
            t3Res.coverage.threadsUnread = (t3Res.coverage.threadsUnread ?? 0) + 1;
            threadEvalInputs.delete(tid);
            t3Res.latestDoneAtByThread.delete(tid);
            for (const id of evalInput.evalResult?.finishedDraftIds ?? []) t3Res.finishedDraftIds?.delete(id);
            t3Res.readWhole?.delete(tid);
            continue;
          }
          if (hasNewDispatches) refreshedEvalByThread.set(tid, read);
          resolved = read.resolvedCardIds;
        }
        const wroteAt = new Set(read.talk.filter(({ person }) => person).map(({ at }) => at));
        for (const [cardId, resolvedAt] of resolved) {
          resolvedCardIds.set(cardId, resolvedAt);
          if (!wroteAt.has(resolvedAt)) closedByAgent.add(cardId);
          const card = cards.find(({ id }) => id === cardId)!;
          if (!isAskedAgain(read, card, resolvedAt)) continue;
          askedAgain.add(cardId);
          this.replaced.push({ id: cardId, before: { status: card.status, snoozedUntil: card.snoozedUntil } });
        }
      }
    }

    this.store.resolveAnsweredT3Cards(
      verifiedHumanReplies,
      t3Res.latestDoneAtByThread,
      verifiedAuthConfirms,
      t3Res.latestProgressAfterReplyByThread,
      { resolvedCardIds, managedThreadIds, closedByAgent, askedAgain, isPutOff: (ask) => this.answers?.isPutOff(ask) ?? false }
    );
    return refreshedEvalByThread;
  }

  /**
   * Closes the drafts a newer one replaced and those the agent finished. A DONE may answer a message
   * this server sent after the pass took its list of them, so the next pass judges that thread by it.
   */
  private retireDrafts(t3Res: T3CollectionResult, initialDispatchIds: ReadonlySet<string>): void {
    const doneAt = new Map(t3Res.latestDoneAtByThread);
    for (const [threadId, sent] of this.store.getRecentDispatchedReplies(14)) {
      if (sent.some((r) => !initialDispatchIds.has(r.id))) doneAt.delete(threadId);
    }
    this.store.retireSupersededThreadDrafts(t3Res.draftComms, doneAt, t3Res.finishedDraftIds);
  }

  private reconcileSettlements(t3Res: T3CollectionResult, requests: readonly RuntimeCard[]): void {
    // collectFromT3 only includes unsettled projection rows, and lastActivityAt
    // is the thread's updated_at. A pass already reading at settle time cannot
    // attest to reopening, even if the source clock is ahead of this process.
    if (!t3Res.t3Error && this.localSettlements.size) {
      const active = t3Res.workstreams.map((row) => ({ id: row.threadId, at: row.lastActivityAt }));
      // An agent's own thread is not among those rows. What T3 asks in it shows that it is open again.
      const asking = requests.map((card) => ({ id: card.threadId, at: card.askCreatedAt }));
      for (const { id, at } of [...active, ...asking]) {
        const settledAt = this.localSettlements.get(id);
        if (settledAt !== undefined && !this.settledDuringSync.has(id) && Date.parse(at) > settledAt) {
          this.localSettlements.delete(id);
        }
      }
    }
    for (const id of this.localSettlements.keys()) this.settledDuringSync.add(id);
  }

  private reconcileT3Workstreams(t3Res: T3CollectionResult): void {
    if (t3Res.t3Error) return;
    this.activeRunsByThread = new Map(t3Res.activeRunsByThread);
    for (const id of this.settledDuringSync) this.activeRunsByThread.delete(id);
    const openByThread = new Map<string, InboxCard[]>();
    for (const c of this.store.listCards('open')) {
      // Another machine's thread is listed from its own link, never as one of this computer's.
      if (!c.threadId || c.threadId.startsWith('@')) continue;
      const arr = openByThread.get(c.threadId) ?? [];
      arr.push(c);
      openByThread.set(c.threadId, arr);
    }
    const activeStreams = t3Res.workstreams.filter((w) => !this.settledDuringSync.has(w.threadId));
    const reconciledWorkstreams = activeStreams.map((w) => {
      const openCards = openByThread.get(w.threadId) ?? [];
      const blockedSummary = openCards.map((c) => c.summary);
      const hasFailed = openCards.some((c) => c.kind === 'failed_run');
      const activeRun = t3Res.activeRunsByThread.get(w.threadId) ?? w.activeRun ?? null;
      const hasActiveRun = Boolean(w.hasActiveRun || activeRun);
      const nextStatus: typeof w.status = hasFailed
        ? 'failed'
        : blockedSummary.length > 0
          ? 'needs_you'
          : hasActiveRun
            ? 'running'
            : w.waitingOnOthersCount > 0
              ? 'waiting_others'
              : 'idle';
      return {
        ...w,
        activeRun,
        hasActiveRun,
        status: nextStatus,
        blockedOnMeCount: blockedSummary.length,
        blockedOnMeSummary: blockedSummary,
      };
    });
    // Keep Workstreams consistent with Needs You even for older (>14d) threads with open runtime requests.
    const seenWsThreads = new Set(reconciledWorkstreams.map((w) => w.threadId));
    for (const [threadId, openCards] of openByThread.entries()) {
      if (this.settledDuringSync.has(threadId) || seenWsThreads.has(threadId) || openCards.length === 0) continue;
      const primary = openCards[0];
      const hasFailed = openCards.some((c) => c.kind === 'failed_run');
      const activeProvider =
        typeof primary.metadata.activeProvider === 'string'
          ? primary.metadata.activeProvider
          : 'unknown';
      const activeModel =
        typeof primary.metadata.activeModel === 'string'
          ? primary.metadata.activeModel
          : 'unknown';
      reconciledWorkstreams.push({
        id: threadId,
        workspace: primary.workspace,
        title: primary.threadTitle ?? primary.title,
        threadId,
        threadLink: primary.threadLink ?? `t3-thread://v2/${this.config.t3EnvironmentId}/${threadId}`,
        status: hasFailed ? 'failed' : 'needs_you',
        activeProvider,
        activeModel,
        activeRun: t3Res.activeRunsByThread.get(threadId) ?? null,
        hasActiveRun: t3Res.activeRunsByThread.has(threadId),
        lane: 'unknown',
        blockedOnMeCount: openCards.length,
        blockedOnMeSummary: openCards.map((c) => c.summary),
        waitingOnOthersCount: 0,
        waitingOnOthersSummary: [],
        runningWorkersCount: 0,
        runningSummary: [],
        openPrs: [],
        compactionRisk: false,
        lastActivityAt: primary.askCreatedAt,
        itemCount: openCards.length,
      });
    }
    this.store.replaceWorkstreams(reconciledWorkstreams);
  }

  private diffChangedThreads(
    t3Res: T3CollectionResult,
    prevActiveRuns: ReadonlyMap<string, ActiveRunInfo>,
    prevCards: ReadonlyMap<string, string>,
    prevCardThreads: ReadonlyMap<string, string>,
    nextCards: ReadonlyMap<string, string>,
    nextCardThreads: ReadonlyMap<string, string>
  ): string[] {
    const changed = new Set<string>();
    const hadBaseline = this.lastThreadVersions.size > 0 || prevActiveRuns.size > 0;
    if (hadBaseline) {
      for (const [tid, ver] of t3Res.threadVersions.entries()) {
        if (this.lastThreadVersions.get(tid) !== ver) changed.add(tid);
      }
      for (const tid of this.lastThreadVersions.keys()) {
        if (!t3Res.threadVersions.has(tid)) changed.add(tid);
      }
      for (const [tid, run] of t3Res.activeRunsByThread.entries()) {
        const prev = prevActiveRuns.get(tid);
        if (!prev || prev.runId !== run.runId || prev.status !== run.status) changed.add(tid);
      }
      for (const tid of prevActiveRuns.keys()) {
        if (!t3Res.activeRunsByThread.has(tid)) changed.add(tid);
      }
    }
    for (const [id, sig] of nextCards.entries()) {
      if (prevCards.get(id) !== sig) {
        const tid = nextCardThreads.get(id);
        if (tid) changed.add(tid);
      }
    }
    for (const id of prevCards.keys()) {
      if (!nextCards.has(id)) {
        const tid = prevCardThreads.get(id);
        if (tid) changed.add(tid);
      }
    }
    this.lastThreadVersions = new Map(t3Res.threadVersions);
    return Array.from(changed);
  }

  /**
   * Lightweight T3-only watch pass for live SSE clients (~2.5s cadence).
   * Skips external collectors (Linear, Plane, Wattson, Vault comms) and short-circuits
   * with zero subprocesses when the T3 SQLite/WAL signature is unchanged.
   * Run progress and completion are writes to the same projection.
   */
  /** Starts no pass and ends the one running after its T3 read, which then writes nothing. */
  halt(): void {
    this.closing = true;
    this.queuedResync = false;
    this.queuedNotifyPush = false;
    if (this.t3Watch) clearInterval(this.t3Watch);
    this.t3Watch = null;
    clearTimeout(this.t3Look);
    clearTimeout(this.t3Doubt);
    this.accountReads.halt();
  }

  async close(): Promise<void> {
    this.halt();
    const pending: Promise<unknown>[] = [this.accountReads.close()];
    if (this.inFlight) pending.push(this.inFlight.catch(() => undefined));
    if (this.fastInFlight) pending.push(this.fastInFlight.catch(() => undefined));
    await Promise.allSettled(pending);
  }

  /**
   * T3 said over the link that a card may rest on another thing now, such as a message that asks for something. While
   * a page is open the history reader looks at once, and yet no more often than without the link. When it is `certain`
   * it reads everything, for the fingerprint does not show all that T3 has a word for.
   */
  environmentChanged(certain: boolean): void {
    this.t3ChangedAt = performance.now();
    if (certain) this.t3CertainAt = this.t3ChangedAt;
    if (this.lookEveryMs === null || this.closing) return;
    this.t3Look ??= setTimeout(() => {
      this.t3Look = undefined;
      this.lookAtT3();
    }, Math.max(T3_JOIN_MS, this.t3LookedAt + this.lookEveryMs - this.t3ChangedAt)).unref();
  }

  private lookAtT3(): void {
    if (this.lookEveryMs === null) return;
    void this.syncT3Fast().catch((err) => console.warn('[sync] T3 read between two ticks failed:', err));
  }

  /**
   * Weighs this computer's threads once more, after the pass that runs now, because something besides T3 says what counts
   * in one of them. Several calls before that make one pass.
   */
  weighAgain(alert = false): void {
    if (this.closing || !t3HistoryAvailable(this.config)) return;
    if (this.weighing) {
      if (alert) this.weighing = 'alert';
      return;
    }
    this.weighing = alert ? 'alert' : 'quiet';
    void (async () => {
      for (;;) {
        const running = this.inFlight ?? this.fastInFlight;
        if (!running || this.closing) break;
        await running.catch(() => undefined);
      }
      const pushAfter = this.weighing === 'alert';
      this.weighing = null;
      await this.syncT3Fast({ force: true, pushAfter });
    })().catch((err) => console.warn('[sync] T3 read after an answer failed:', err));
  }

  /** How long nothing has to be read, because T3 says by itself what changes, or is about to be looked at for that. */
  private canWaitMs(): number {
    if (performance.now() - this.t3LookedAt >= T3_LOOK_MS) return 0;
    return this.t3Look || this.t3LookedAt > this.t3ChangedAt ? this.environmentTells?.() ?? 0 : 0;
  }

  /**
   * Reads T3 again when its database changed. A tick whose fingerprint shows nothing an ask depends
   * on changed reads nothing more, while the answers kept from the last read are under five minutes
   * old. While T3 says over the link what changes, a tick reads only from time to time. `force` reads
   * even when the database did not change; `fresh` reads everything again.
   */
  async syncT3Fast(opts?: { force?: boolean; fresh?: boolean; pushAfter?: boolean }): Promise<T3FastWatchResult> {
    if (this.closing || this.inFlight || this.fastInFlight) {
      return { ran: false, changed: false, dbChanged: false, changedThreadIds: [] };
    }
    const currentSig = getT3DbChangeSignature(this.config);
    const files = t3FilesAtRest(this.config);
    const dbChanged =
      currentSig !== null &&
      this.lastT3DbSignature !== null &&
      currentSig !== this.lastT3DbSignature;
    // A read that failed, or a reader replaced, is read again on the next tick, also when the
    // database file did not change since.
    // A read that fails every time, such as one an older T3 cannot answer, retries once per database
    // change, not on every tick.
    const readerChanged = readerProfileKey(this.config) !== this.lastReaderKey;
    if (!this.t3Kept.owed) this.owedRetrySig = null;
    const retryOwed = this.t3Kept.owed && t3HistoryAvailable(this.config) && this.owedRetrySig !== currentSig;
    if (
      !opts?.force &&
      !readerChanged &&
      !retryOwed &&
      currentSig !== null &&
      currentSig === this.lastT3DbSignature
    ) {
      return { ran: false, changed: false, dbChanged: false, changedThreadIds: [] };
    }
    if (retryOwed) this.owedRetrySig = currentSig;

    const fresh = Boolean(opts?.force || opts?.fresh);
    const waitMs = fresh || readerChanged || this.t3Kept.owed ? 0 : this.canWaitMs();
    if (waitMs > 0) {
      // The link says nothing of a thread it does not hold, so its open conversation is read again as T3 writes.
      if (dbChanged && currentSig !== this.toldT3DbSignature) this.tellConversations([], true);
      this.toldT3DbSignature = currentSig;
      clearTimeout(this.t3Doubt);
      const lookAt = Math.min(waitMs, this.t3LookedAt + T3_LOOK_MS - performance.now());
      this.t3Doubt = setTimeout(() => this.lookAtT3(), lookAt).unref();
      return { ran: false, changed: false, dbChanged, changedThreadIds: [] };
    }
    /** T3 said that something changed. So the fingerprint saves no read, and goes along with the first of them. */
    const known = !fresh && this.t3CertainAt > this.t3LookedAt;
    const pushAfter = Boolean(opts?.pushAfter);
    const alertsChanges = this.alertsDuringAccounts();
    const pass = (async (): Promise<T3FastWatchResult> => {
      const asked = this.readT3Mark(known);
      const mark = known ? T3_MARK_TO_COME : await asked;
      if (this.closing) return { ran: false, changed: false, dbChanged: false, changedThreadIds: [] };
      if (!fresh && !known && this.t3Kept.holds(mark, files)) {
        // T3 wrote only what asks do not depend on, such as a step of a running thread. An open
        // thread view still hears that T3 changed, so its timeline refreshes.
        if (currentSig !== null) this.lastT3DbSignature = currentSig;
        this.tellConversations([], dbChanged);
        return { ran: false, changed: dbChanged, dbChanged, changedThreadIds: [] };
      }
      this.t3Kept.start(mark, files);
      try {
        const result = await withT3KeptReads(this.t3Kept, () =>
          this.runFastT3Pass(currentSig, dbChanged, pushAfter, alertsChanges)
        );
        if (known) this.t3Kept.named(await asked);
        return result;
      } catch (err) {
        // A pass that threw filed nothing, so the next tick must not skip on what it kept.
        this.t3Kept.reset();
        throw err;
      }
    })().finally(() => {
      if (this.fastInFlight === pass) {
        this.fastInFlight = null;
      }
    });

    this.fastInFlight = pass;
    return pass;
  }

  /** What T3's threads wait for and say. The first questions of both go to the history reader in one start. */
  private async readT3(dispatchedReplies: ReturnType<Store['getRecentDispatchedReplies']>) {
    this.t3ReadFrom = new Date().toISOString();
    const requests = collectT3RuntimeRequests(this.config);
    // What was typed since a question that still waits, and what led to a DONE since, can lie before the newest messages.
    const readUntil = this.t3ReadUntil();
    for (const [threadId, askedAt] of this.store.oldestOpenT3Asks()) {
      if (askedAt < (readUntil.get(threadId) ?? -Infinity)) readUntil.set(threadId, askedAt);
    }
    const autoReconcileEnabled = isAutomationTaskEnabled(this.store, 'reconcile_cards');
    const insists = this.t3LateReads >= T3_LATE_READS;
    const t3Res = await collectFromT3(
      this.config,
      dispatchedReplies,
      // Requests that cannot be read throw below, after everything that was started has ended.
      requests.then(({ cards }) => new Set(cards.map((card) => card.threadId)), () => new Set<string>()),
      this.threadsToRead(),
      {
        reconcileCards: autoReconcileEnabled,
        ...this.collectLocallyClosedT3Asks(),
        prunedClosedForThreads: (threadIds) => this.collectPrunedClosedT3Asks(threadIds),
        isDraftClosed: (id) => this.store.isDraftClosed(id),
        rules: this.store.listRules(),
        laterCardsByThread: this.store.laterCards(),
        storedDrafts: (threadId) => this.store.threadDrafts(threadId),
        openKey: (threadId, messageId, includeSnoozed) => {
          const card = this.store.getCardByAsk(threadId, messageId);
          return card?.status === 'open' || (includeSnoozed && card?.status === 'snoozed') ? card.fingerprint : undefined;
        },
        isAsked: (threadId, messageId) => this.store.getWaitingCard(threadId, messageId) !== null,
        filedAs: (ask) => this.store.filedAs(ask),
        doneRuleFrom: this.store.doneRuleFrom(),
        readUntil,
        answeredThreads: this.store.answeredThreads(),
        insists,
        answers: this.answers,
        ending: this.store.asksRead.ending,
      }
    );
    const runtime = await requests;
    this.t3ReadAt = performance.now();
    this.t3LateReads = t3Res.late || runtime.late ? this.t3LateReads + 1 : 0;
    // A part that is still missing now counts as one that cannot be read.
    if (insists) t3Res.late = runtime.late = false;
    return { runtime, t3Res, autoReconcileEnabled };
  }

  /**
   * Closes the cards of those threads that T3 says are closed, or not a person's own. In an agent's thread what T3
   * itself waits for stays. A list read a moment ago proves its threads open.
   */
  private async closeInactive(t3Res: T3CollectionResult, threadIds: readonly string[]): Promise<void> {
    const isNew = performance.now() - this.t3ReadAt < T3_LIST_PROVES_MS;
    const listed = new Set(isNew ? t3Res.workstreams.map((workstream) => workstream.threadId) : []);
    const { settled, nonUser, agents, settledAt = new Map() } =
      await findInactiveThreadIds(this.config, threadIds.filter((id) => !listed.has(id)), this.store.answeredThreads());
    for (const threadId of settled) this.settledDuringSync.add(threadId);
    this.store.pruneCardsForThreadIds(settled, 'settled_in_t3', settledAt);
    if (t3Res.t3Error) return;
    this.store.pruneCardsForThreadIds(nonUser, 'non_user_thread_filtered', new Map());
    this.store.pruneCardsForThreadIds(agents, 'non_user_thread_filtered', new Map(), true);
  }

  private async runFastT3Pass(
    currentSig: string | null,
    dbChanged: boolean,
    pushAfter = false,
    alertsChanges = false
  ): Promise<T3FastWatchResult> {
    {
      this.settledDuringSync.clear();
      const nowIso = new Date().toISOString();
      const prevActiveRuns = new Map(this.activeRunsByThread);
      const before = this.captureT3StateFingerprints();

      const dispatchedReplies = this.store.getRecentDispatchedReplies(14);
      const initialDispatchIds = new Set<string>();
      for (const list of dispatchedReplies.values()) {
        for (const r of list) initialDispatchIds.add(r.id);
      }

      const { runtime, t3Res, autoReconcileEnabled } = await this.readT3(dispatchedReplies);
      // A server that closed while T3 was read keeps what it had: the read may have been stopped.
      if (this.closing) return { ran: false, changed: false, dbChanged: false, changedThreadIds: [] };
      if (!t3Res.t3Error && currentSig !== null) {
        this.lastT3DbSignature = currentSig;
      }
      // A read that failed keeps nothing, so the next tick reads everything.
      if (t3Res.t3Error || runtime.error) this.t3Kept.reset();

      // A computer that had no time for all of it has none for more.
      if (!runtime.error && !t3Res.late) {
        this.retryRequestLookup(await resolveFinishedRuntimeRequests(this.config, this.store, runtime.activeRuntimeRequestIds));
      }
      let refreshedEvalByThread: Map<string, ThreadAskEvalResult> | undefined;
      if (!t3Res.t3Error) {
        refreshedEvalByThread = await this.reconcileT3AnsweredAndDrafts(t3Res, initialDispatchIds);
        for (const c of t3Res.draftComms) {
          this.store.upsertCommsItem(c);
        }
        this.retireDrafts(t3Res, initialDispatchIds);
      }

      // Before the rules are applied again.
      this.store.wakeSnoozedCards(!!this.flow?.list);

      const rules = this.store.listRules();
      this.reconcileSettlements(t3Res, runtime.cards);
      if (!runtime.error) {
        this.liveRequests = new Map(
          runtime.cards
            .filter((card) => !this.settledDuringSync.has(card.threadId) &&
              card.metadata.t3RuntimeRequest.type === 'secret_request')
            .map((card) => [card.fingerprint, card])
        );
      }
      const candidateCards = [
        ...(t3Res.t3Error ? [] : t3Res.cards),
        ...(runtime.error ? [] : runtime.cards.map(runtimeCardForStorage)),
      ];
      const upsertChanged = this.fileCards(candidateCards, rules, t3Res, refreshedEvalByThread);

      if (!t3Res.t3Error) {
        this.reconcileAmendedT3Sources(t3Res, refreshedEvalByThread);
        if (autoReconcileEnabled) {
          reconcileCards(this.store, t3Res.pullRequestsByThread);
        }
      }

      for (const existing of this.store.listCards('open')) {
        const evaluated = evaluateCardWithRules({ ...existing, priority: existing.basePriority }, rules);
        const nextPriority = existing.manualPriorityOverride ? existing.priority : evaluated.priority;
        const nextScore = existing.manualPriorityOverride ? existing.score : evaluated.score;
        if (
          nextPriority !== existing.priority ||
          nextScore !== existing.score ||
          evaluated.status !== existing.status
        ) {
          this.store.updateCardPriorityAndScore(
            existing.id,
            nextPriority,
            nextScore,
            evaluated.appliedRuleIds
          );
          if (evaluated.status === 'hidden') {
            this.store.updateCardStatus(existing.id, 'hidden', {
              resolutionNote: 'suppressed_by_rule',
            });
          }
        }
      }

      if (!t3Res.t3Error) {
        this.reconcileT3Coverage(t3Res);
        this.reconcileT3Workstreams(t3Res);
        this.lastSyncedAt = nowIso;
        this.store.setMeta('last_synced_at', nowIso);
      }

      this.reconcileBroughtDrafts();
      const after = this.captureT3StateFingerprints();
      const changedThreadIds = t3Res.t3Error
        ? []
        : this.diffChangedThreads(
            t3Res,
            prevActiveRuns,
            before.cardById,
            before.cardThreadById,
            after.cardById,
            after.cardThreadById
          );

      const cardsChanged =
        before.cardById.size !== after.cardById.size ||
        Array.from(after.cardById.entries()).some(([id, sig]) => before.cardById.get(id) !== sig);
      const snapshotChanged =
        upsertChanged ||
        cardsChanged ||
        before.workstreamSig !== after.workstreamSig ||
        before.activeRunSig !== after.activeRunSig ||
        before.draftSig !== after.draftSig ||
        before.coverageSig !== after.coverageSig;

      if (snapshotChanged) this.announce();
      this.tellConversations(changedThreadIds, dbChanged, nowIso);
      const changed = snapshotChanged || changedThreadIds.length > 0 || dbChanged;
      // Pending requests read on their own, and an older T3 cannot answer them, so only the history
      // read decides whether the pass read T3. A thread whose details failed is listed apart.
      const readError = t3Res.t3Error ?? undefined;
      const unreadThreadIds = new Set<string>();
      for (const [threadId, input] of t3Res.threadEvalInputsByThread ?? []) {
        if (input.metadataUnavailable) unreadThreadIds.add(threadId);
      }
      // An alert a sync held back goes after this read, which read everything again. So does one for
      // an ask that came while accounts were being read, also when they have just answered. A read
      // that failed sends nothing, and the next sync decides again.
      const sends = pushAfter || (changed && (alertsChanges || this.alertsDuringAccounts()));
      if (sends && !readError && !this.closing) {
        // A card whose thread, or whose request, this read could not read waits for the next one.
        this.pushOpenCards((card) =>
          Boolean(card.threadId) &&
          !unreadThreadIds.has(card.threadId!) &&
          !(runtime.error && card.metadata?.t3RuntimeRequest && !card.threadId!.startsWith('@'))
        );
      }
      return {
        ran: true,
        changed,
        dbChanged,
        changedThreadIds,
        ...(readError ? { readError } : {}),
        unreadThreadIds,
        scannedThreadIds: new Set(t3Res.threadEvalInputsByThread?.keys() ?? []),
      };
    }
  }

  settleThread(threadId: string): DashboardSnapshot {
    this.localSettlements.set(threadId, Date.now());
    this.settledDuringSync.add(threadId);
    this.store.pruneCardsForThreadIds(new Set([threadId]), 'settled_in_t3');
    this.activeRunsByThread.delete(threadId);
    for (const [key, request] of this.liveRequests) {
      if (request.threadId === threadId) this.liveRequests.delete(key);
    }
    return this.emitSnapshot();
  }

  /**
   * Reads T3 and, on their own lines, every connected account. T3 is read, filed and alerted at once.
   * The answer then waits a moment for accounts that are quick; a slower one is shown when it answers.
   * Only the 30-second timer passes `cached`: its T3 reads reuse the answers kept against an unchanged
   * fingerprint, and it has no use for the state. A sync a person or an event asks for reads T3 again
   * and returns the state after it. `accounts: false` is for what happened in T3 and says nothing about
   * an account. `everything` is for the person who presses Sync: nothing that is kept counts for them.
   */
  syncNow(notifyPush: boolean, opts: { cached: true }): Promise<void>;
  syncNow(notifyPush?: boolean, opts?: { cached?: false; accounts?: boolean; everything?: boolean }): Promise<DashboardSnapshot>;
  async syncNow(notifyPush = true, opts?: { cached?: boolean; accounts?: boolean; everything?: boolean }): Promise<DashboardSnapshot | void> {
    await this.syncAll(notifyPush, opts);
    if (!opts?.cached) return this.buildSnapshot();
  }

  /** Looks again at what one alert is about: at the tool, at a plan in T3, or at what this computer says of itself. */
  async checkAgain(checkId: string): Promise<void> {
    const pass = () => this.syncAll(false, { accounts: false, cached: true });
    const machine = planMachine(checkId);
    if (machine) await this.environmentCheckPlan?.(machine, checkId.slice(checkId.indexOf('/') + 1));
    else if (checkId.startsWith('sub-auth:')) {
      // The kit's own readings decide about its plans, and are there at once. T3 may know more by now, and need not be there.
      await pass();
      const plan = this.store.listSubscriptions().find((sub) => sub.state === 'signed_out' && checkId === `sub-auth:${sub.name}`);
      if (!plan) return;
      await this.environmentCheckPlan?.(this.config.t3EnvironmentId, plan.providerId).catch(() => undefined);
    }
    if (!this.accountReads.ownsHealthRow(checkId)) await pass();
    else if (checkId === 'linked:collection') await this.accountReads.start({ notify: false });
    else await this.accountReads.lookAgain(checkId.slice(checkId.indexOf(':') + 1));
  }

  /** A sync that nobody waits for. Open pages hear of what it finds, so no state is returned. */
  syncInBackground(when: string): void {
    void this.syncAll(false).catch((err) => console.warn(`[sync] sync ${when} failed:`, err));
  }

  private async syncAll(notifyPush: boolean, { cached = false, accounts = true, everything = false } = {}): Promise<void> {
    const startedAt = performance.now();
    if (everything) {
      forgetKeptThreads(this.config);
      this.adapters.watch.forgetStatus();
    }
    // Also while its mailbox does not answer, a mail that waited long enough for the plan shows.
    if (this.accountReads.showMessages()) this.announce();
    const reads = accounts ? this.accountReads.start({ notify: notifyPush, timed: cached }) : null;
    await this.runOrJoinPass(notifyPush, cached);
    if (!reads || this.closing) return;
    this.watchT3During(reads, notifyPush);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      reads,
      new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, startedAt + ACCOUNTS_GRACE_MS - performance.now())); }),
    ]);
    clearTimeout(timer);
  }

  /**
   * Reads T3 every two seconds until these accounts have answered, as with a window open, so an ask
   * that comes meanwhile and its alert never wait for a slow one.
   */
  private watchT3During(accounts: Promise<void>, notify: boolean): void {
    const sync = { notify };
    const done = () => this.readingAccounts.delete(sync);
    this.readingAccounts.add(sync);
    void accounts.then(done, done);
    this.t3Watch ??= setInterval(() => {
      if (this.readingAccounts.size === 0) {
        clearInterval(this.t3Watch!);
        this.t3Watch = null;
        return;
      }
      // Without a change signature every read is a full one, and the next round makes it anyway.
      if (getT3DbChangeSignature(this.config) === null) return;
      void this.syncT3Fast().catch((err) => console.warn('[sync] T3 read during account reads failed:', err));
    }, T3_DURING_ACCOUNTS_MS).unref();
  }

  /** Whether an ask found now alerts at once, because a sync that may alert still waits for accounts. */
  private alertsDuringAccounts(): boolean {
    return [...this.readingAccounts].some((sync) => sync.notify);
  }

  /** Reads T3 and files it, or waits for the pass that runs now and the one after it. */
  private async runOrJoinPass(notifyPush: boolean, cached: boolean): Promise<void> {
    if (this.closing) {
      await this.inFlight;
      return;
    }
    if (this.inFlight) {
      this.queuedCached = this.queuedResync ? this.queuedCached && cached : cached;
      this.queuedResync = true;
      this.queuedNotifyPush = this.queuedNotifyPush || notifyPush;
      try {
        await this.inFlight;
      } catch {
        // First pass failed; fall through to await the queued pass
      }
      await this.inFlight;
      return;
    }

    const startPass = (allowPush: boolean, keep: boolean): Promise<void> => {
      const passPromise = this.runSyncPass(allowPush, keep).finally(() => {
        if (this.inFlight === passPromise) {
          this.inFlight = null;
        }
        if (this.freshReadForPushOwed && !this.queuedResync && !this.closing) {
          this.freshReadForPushOwed = false;
          void this.freshReadThenPush().catch((err) => console.warn('[sync] T3 read before alerts failed:', err));
        }
        if (this.queuedResync && !this.closing) {
          const nextPush = this.queuedNotifyPush;
          const nextCached = this.queuedCached;
          this.queuedResync = false;
          this.queuedNotifyPush = false;
          this.queuedCached = true;
          const next = startPass(nextPush, nextCached);
          // Attach error listener so a background queued pass can never crash Node via unhandledRejection
          next.catch((err) => console.warn('[sync] queued sync failed:', err));
        }
      });
      this.inFlight = passPromise;
      return passPromise;
    };

    await startPass(notifyPush, cached);
  }

  private async runSyncPass(notifyPush: boolean, cached: boolean): Promise<void> {
    // Join the fast watcher before taking any T3 snapshot, so the full pass cannot overwrite a newer
    // ask with an older read. No other one starts while this pass runs.
    if (this.fastInFlight) {
      try {
        await this.fastInFlight;
      } catch {
        // ignore fast pass error before running full sync
      }
    }
    if (this.closing) return;
    // The fingerprint is read before anything else, so a change made during the reads shows next time.
    // While T3 wrote nothing it is the one from last time, and no reader starts. What a reader said
    // before it began to fail files no card: the paired link keeps the cards until it reads again.
    const files = t3FilesAtRest(this.config);
    const signature = getT3DbChangeSignature(this.config);
    const sameReader = readerProfileKey(this.config) === this.lastReaderKey && localHistoryState(this.config) !== 'unreadable';
    const lastMark = cached && sameReader ? this.t3Kept.markWhile(files) : null;
    // The fingerprint does not show all that T3 has a word for, such as an ask taken back in the middle of a run.
    const told = lastMark === null && this.t3CertainAt > this.t3LookedAt;
    const mark = lastMark ?? await this.readT3Mark();
    if (this.closing) return;
    const reusing = cached && !told && this.t3Kept.holds(mark, files);
    if (!reusing) this.t3Kept.start(mark, files);
    try {
      await withT3KeptReads(this.t3Kept, () => this.runSyncPassReads(notifyPush, signature, reusing));
    } catch (err) {
      // A pass that threw filed nothing, so the fast watch must not skip on what it kept.
      this.t3Kept.reset();
      throw err;
    }
  }

  /**
   * Drops the T3 history answers kept against the fingerprint, so the next watch tick or sync reads
   * everything again, even when a pass running now refuses a new read.
   */
  forgetKeptT3Reads(): void {
    this.t3Kept.reset();
  }

  /** The fingerprint, with the rows open cards and pending drafts rest on, and the reader it was read with. */
  private readT3Mark(along = false): Promise<string | null> {
    this.lastReaderKey = readerProfileKey(this.config);
    this.t3LookedAt = performance.now();
    // What T3 said before now is seen by this look.
    clearTimeout(this.t3Look);
    this.t3Look = undefined;
    return readT3ChangeMark(this.config, this.t3WatchedRows(), along);
  }

  /** The request items and messages pending drafts and open, snoozed and hidden cards rest on. */
  private t3WatchedRows(): T3WatchedRows {
    return this.store.listT3WatchedRows(T3_WATCHED_ROWS_MAX);
  }

  /** Reads T3 again, past the fingerprint, and sends the alerts a sync held back on kept answers. */
  private async freshReadThenPush(): Promise<void> {
    for (let attempt = 0; attempt < 3 && !this.closing; attempt += 1) {
      if (this.fastInFlight) await this.fastInFlight.catch(() => undefined);
      // A sync running now reads and alerts on its own, and hands this back when it reused answers.
      if (this.inFlight) {
        this.freshReadForPushOwed = true;
        return;
      }
      if ((await this.syncT3Fast({ force: true, pushAfter: true })).ran) {
        const now = performance.now();
        for (const key of this.pendingFreshPushKeys) this.freshPushReads.set(key, now);
        this.pendingFreshPushKeys.clear();
        return;
      }
    }
    // No read ran, so the held alerts are not counted as tried: the next sync holds them and asks again.
    this.pendingFreshPushKeys.clear();
  }

  /**
   * A lookup by ID of missing requests that failed, or missed a row once, is tried again on the next
   * tick with no database change, by dropping what is kept. Once per failure: a lookup that fails again
   * waits for the normal schedule, so a lookup that keeps failing does not read everything on every tick.
   */
  private retryRequestLookup(readAgain: boolean): void {
    if (!readAgain) {
      this.requestLookupRetried = false;
      return;
    }
    if (this.requestLookupRetried) return;
    this.requestLookupRetried = true;
    this.t3Kept.reset();
  }

  /**
   * The rest of a full pass, with its T3 reads answered from what is kept where that holds. `preReadDbSig` names
   * T3's files as they were before the fingerprint, so what T3 stores after it is read next time.
   */
  private async runSyncPassReads(
    notifyPush: boolean,
    preReadDbSig: string | null,
    reusedKeptReads: boolean
  ): Promise<void> {
    const todayPkt = getTodayPkt();
    const alignedAt = new Date();
    // One transaction, so no read in between sees an item under its new workspace while a card, in any
    // state, still shows it under the old one.
    this.store.transaction(() => {
      this.store.remapRetiredWorkspaces(this.config);
      this.accountReads.alignTriageCards(alignedAt.toISOString(), todayPkt);
    });
    this.settledDuringSync.clear();
    const prevActiveRuns = new Map(this.activeRunsByThread);
    const beforeT3 = this.captureT3StateFingerprints();
    const prevDbSig = this.lastT3DbSignature;
    const dispatchedReplies = this.store.getRecentDispatchedReplies(14);
    const initialDispatchIds = new Set<string>();
    for (const list of dispatchedReplies.values()) {
      for (const r of list) initialDispatchIds.add(r.id);
    }
    const { runtime, t3Res, autoReconcileEnabled } = await this.readT3(dispatchedReplies);
    // A server that closed while T3 was read keeps what it had: the read may have been stopped.
    if (this.closing) return;
    const dbChanged = prevDbSig !== null && preReadDbSig !== null && prevDbSig !== preReadDbSig;
    if (!t3Res.t3Error && preReadDbSig !== null) {
      this.lastT3DbSignature = preReadDbSig;
    }
    // A read that failed keeps nothing, so the next pass reads everything.
    if (t3Res.t3Error || runtime.error) this.t3Kept.reset();
    if (t3Res.t3Error && !t3Res.late) {
      // Without the reader nothing here reads T3 history, so there is no partial coverage to report.
      if (t3HistoryAvailable(this.config)) this.store.setMeta('t3_coverage', JSON.stringify(t3Res.coverage));
      else this.store.deleteMeta('t3_coverage');
    }
    // A pass that ran out of time counted no runs, so the counts of the last one stay.
    const runs24h = !t3Res.late ? t3Res.providerRuns24h
      : new Map(this.store.listSubscriptions().filter((sub) => sub.runs24h > 0)
        .map((sub) => [sub.providerId, { runs: sub.runs24h, failed: sub.failedRuns24h }]));
    const database = this.store.db.location();
    const healthRes = await collectHealthAndUsage(this.config, runs24h, this.adapters, database ? path.dirname(database) : undefined);
    const gone = longUnread(this.store, healthRes.failedSourcePrefixes);
    if (gone.size > 0) {
      healthRes.failedSourcePrefixes = healthRes.failedSourcePrefixes.filter((source) => !gone.has(source));
      healthRes.preserveHealthPrefixes = healthRes.preserveHealthPrefixes?.filter((checks) => !gone.has(`health:${checks}`));
      if (gone.has('health:sub-auth:')) healthRes.preserveSubscriptions = false;
    }
    // First, so what was stored has the same marks as what is read now, and counts as the same messages.
    this.whoIsMe?.refresh();
    const readFor = this.config.me;
    const vaultCommsRes = this.adapters.vault.collectComms();
    const vaultComms = vaultCommsRes.items;
    const whatsappComms = (await this.whatsapp?.collect())?.items ?? [];
    const extraHealth: HealthCheck[] = [];
    const extraAlertCards: Omit<InboxCard, 'id' | 'updatedAt'>[] = [];
    const nowIso = new Date().toISOString();

    // A missing row can mean collection failed, so an alert whose check is good again is told so.
    const reportRecovery = (id: string, name: string, category: HealthCheck['category']) => {
      if (!this.store.getCardById('auto-health:' + id)) return;
      extraHealth.push({
        id, category, name, state: 'ok', summary: 'Read succeeded.', detail: null,
        repairHint: null, lastCheckedAt: nowIso, lastSuccessAt: nowIso,
      });
    };
    // Checks that are up to date again have no row that says so, and a card the person was done with waits for it too.
    if (!gone.has('health:wattson:') && !healthRes.failedSourcePrefixes.includes('health:wattson:') &&
        !healthRes.health.some((check) => check.id === 'wattson:stale')) {
      reportRecovery('wattson:stale', 'Host: fleet-health timer', 'host');
    }
    // Absence from a bounded message scan is never proof of settlement. A computer that had no time for all of it has none for more.
    if (!t3Res.late) {
      await this.closeInactive(t3Res, [...this.store.listOpenT3ThreadIds(), ...runtime.cards.map((card) => card.threadId)]);
    }
    // Without the history reader there is nothing to repair: T3 is read through its own interface.
    const historyReader = t3HistoryAvailable(this.config);
    if (runtime.error && historyReader && !runtime.late) {
      extraHealth.push({
        id: 't3:runtime-requests', category: 'connector', name: 'T3 requests', state: 'degraded',
        summary: runtime.error, detail: null, repairHint: 'Check the T3 history reader.',
        lastCheckedAt: nowIso, lastSuccessAt: null,
      });
    } else if (!runtime.error) {
      reportRecovery('t3:runtime-requests', 'T3 requests', 'connector');
      if (!t3Res.late) {
        this.retryRequestLookup(await resolveFinishedRuntimeRequests(this.config, this.store, runtime.activeRuntimeRequestIds));
      }
    }

    if (t3Res.t3Error && historyReader && !t3Res.late) {
      const check: HealthCheck = {
        id: 't3:history-reader',
        category: 'connector',
        name: 'T3 History Connector',
        state: 'broken',
        summary: `T3 read failed: ${t3Res.t3Error.slice(0, 140)}`,
        detail: null,
        repairHint: 'Check t3-history CLI and local T3 database availability.',
        lastCheckedAt: nowIso,
        lastSuccessAt: null,
      };
      extraHealth.push(check);
      extraAlertCards.push(alertCard(this.config, check));
    } else if (!t3Res.t3Error) {
      reportRecovery('t3:history-reader', 'T3 History Connector', 'connector');
    }
    // The T3 on this computer is another profile than this inbox's: nothing local is read or done.
    if (t3ProfileState(this.config) === 'mismatch') {
      extraHealth.push({
        id: 't3:profile', category: 't3', name: 'T3 profile', state: 'broken',
        summary: T3_PROFILE_MISMATCH, detail: null,
        repairHint: 'Open the T3 you used before.',
        lastCheckedAt: nowIso, lastSuccessAt: null,
      });
    } else reportRecovery('t3:profile', 'T3 profile', 't3');

    // Preserve previously signed-out subscriptions until the SAME account has a newer positive
    // authenticated reading (can_serve or an explicit quota-limited state with real quota data),
    // and symmetrically reject stale older readings so an older outage never overwrites a newer
    // recovered reading.
    const existingSubs = this.store.listSubscriptions();
    const freshSubById = new Map(healthRes.subscriptions.map((s) => [s.id, s]));
    const verifiedLimitedSubIds = healthRes.verifiedLimitedSubIds ?? new Set<string>();
    const syntheticRunsOnlySubIds = healthRes.syntheticRunsOnlySubIds ?? new Set<string>();
    let prevSyntheticSubIds = new Set<string>();
    try {
      const rawPrevSynthetic = this.store.getMeta('synthetic_sub_ids');
      if (rawPrevSynthetic) {
        const parsed = JSON.parse(rawPrevSynthetic);
        if (Array.isArray(parsed)) prevSyntheticSubIds = new Set(parsed.map(String));
      }
    } catch {
      // ignore malformed meta
    }
    const freshSyntheticByProviderId = new Map<string, SubscriptionStatus>();
    for (const s of healthRes.subscriptions) {
      if (syntheticRunsOnlySubIds.has(s.id)) {
        freshSyntheticByProviderId.set(s.providerId, s);
      }
    }
    const retainedSignedOutNames = new Set<string>();
    const ignoredStaleSignedOutNames = new Set<string>();
    const retainedRealSubIds = new Set<string>();
    const nextSyntheticSubIds = new Set<string>();
    // A reading that leaves out a signed-out account says nothing about it. After a day of readings
    // without it, or of none at all, the account is gone, and with it the alert that nobody could close.
    const newestReadingMs = gone.has('health:sub-auth:') ? Infinity : Math.max(...healthRes.subscriptions
      .filter((sub) => !syntheticRunsOnlySubIds.has(sub.id)).map((sub) => Date.parse(sub.updatedAt)).filter(Number.isFinite));
    const mergedSubsRaw = healthRes.preserveSubscriptions
      ? [
          ...existingSubs.map((prev) => {
            const fresh = freshSubById.get(prev.id) ?? freshSyntheticByProviderId.get(prev.providerId);
            if (!fresh) {
              if (prev.state === 'signed_out') retainedSignedOutNames.add(prev.name);
              if (prevSyntheticSubIds.has(prev.id)) nextSyntheticSubIds.add(prev.id);
              else retainedRealSubIds.add(prev.id);
              return prev;
            }
            freshSubById.delete(fresh.id);
            if (prev.state === 'signed_out') {
              retainedSignedOutNames.add(prev.name);
            }
            // When usage readings are missing/empty, never let a synthetic runs.jsonl row overwrite
            // a stored subscription's state or advance its updatedAt past real readings.
            if (prev.state === 'signed_out' || syntheticRunsOnlySubIds.has(fresh.id)) {
              if (prevSyntheticSubIds.has(prev.id)) nextSyntheticSubIds.add(prev.id);
              else retainedRealSubIds.add(prev.id);
              return { ...prev, runs24h: fresh.runs24h, failedRuns24h: fresh.failedRuns24h };
            }
            retainedRealSubIds.add(fresh.id);
            return fresh;
          }),
          ...Array.from(freshSubById.values()),
        ]
      : [
          ...existingSubs.flatMap((prev) => {
            const fresh = freshSubById.get(prev.id) ?? freshSyntheticByProviderId.get(prev.providerId);
            const prevMs = Date.parse(prev.updatedAt);
            const freshMs = fresh ? Date.parse(fresh.updatedAt) : NaN;
            if (prev.state !== 'signed_out') {
              if (!fresh) return [];
              freshSubById.delete(fresh.id);
              if (syntheticRunsOnlySubIds.has(fresh.id)) {
                if (prevSyntheticSubIds.has(prev.id)) nextSyntheticSubIds.add(prev.id);
                else retainedRealSubIds.add(prev.id);
                return [{ ...prev, runs24h: fresh.runs24h, failedRuns24h: fresh.failedRuns24h }];
              }
              // Reject stale older readings (and same-timestamp outages) so an older signed_out
              // sample can never reopen an already-recovered account, EXCEPT when prev was
              // explicitly recorded as a synthetic runs.jsonl placeholder.
              const isStaleReading =
                !prevSyntheticSubIds.has(prev.id) &&
                Number.isFinite(prevMs) &&
                Number.isFinite(freshMs) &&
                (freshMs < prevMs || (fresh.state === 'signed_out' && freshMs <= prevMs));
              if (isStaleReading) {
                if (fresh.state === 'signed_out') {
                  ignoredStaleSignedOutNames.add(prev.name);
                }
                retainedRealSubIds.add(prev.id);
                return [{ ...prev, runs24h: fresh.runs24h, failedRuns24h: fresh.failedRuns24h }];
              }
              retainedRealSubIds.add(fresh.id);
              return [fresh];
            }
            const named = fresh && !syntheticRunsOnlySubIds.has(fresh.id);
            if (!named && newestReadingMs - prevMs > 24 * 3600_000) return [];
            // Both `can_serve` AND an explicit quota-limited reading (never unknown/error/empty
            // coerced to limited, and never a synthetic runs.jsonl fallback with null quota fields)
            // prove the account is signed in.
            const hasRealQuotaData = Boolean(
              fresh &&
                (fresh.fiveHourPct !== null ||
                  fresh.sevenDayPct !== null ||
                  fresh.fiveHourResetsAt !== null ||
                  fresh.sevenDayResetsAt !== null)
            );
            const isAuthenticatedReading = Boolean(
              fresh &&
                ((fresh.state === 'can_serve' && fresh.canServe === true) ||
                  (fresh.state === 'limited' &&
                    verifiedLimitedSubIds.has(fresh.id) &&
                    hasRealQuotaData))
            );
            const hasNewerPositiveRecovery = Boolean(
              isAuthenticatedReading &&
                Number.isFinite(prevMs) &&
                Number.isFinite(freshMs) &&
                freshMs > prevMs
            );
            if (fresh) freshSubById.delete(fresh.id);
            if (hasNewerPositiveRecovery && fresh) {
              retainedRealSubIds.add(fresh.id);
              return [fresh];
            }
            retainedSignedOutNames.add(prev.name);
            retainedRealSubIds.add(prev.id);
            const nextUpdatedAt =
              fresh &&
              fresh.state === 'signed_out' &&
              Number.isFinite(freshMs) &&
              (!Number.isFinite(prevMs) || freshMs > prevMs)
                ? fresh.updatedAt
                : prev.updatedAt;
            return [
              fresh
                ? {
                    ...prev,
                    updatedAt: nextUpdatedAt,
                    runs24h: fresh.runs24h,
                    failedRuns24h: fresh.failedRuns24h,
                  }
                : prev,
            ];
          }),
          ...Array.from(freshSubById.values()),
        ];
    const seenMergedProviderIds = new Set<string>();
    const mergedSubs: SubscriptionStatus[] = [];
    for (const sub of mergedSubsRaw) {
      if (syntheticRunsOnlySubIds.has(sub.id) && !retainedRealSubIds.has(sub.id)) {
        if (seenMergedProviderIds.has(sub.providerId)) continue;
        nextSyntheticSubIds.add(sub.id);
      }
      seenMergedProviderIds.add(sub.providerId);
      mergedSubs.push(sub);
    }
    this.store.setMeta('synthetic_sub_ids', JSON.stringify(Array.from(nextSyntheticSubIds)));

    // T3 says over the link which plans are signed out there, and which of this computer nobody has to sign in to.
    // Such a one is no signed-out plan here, whatever its last reading said, and its alert is over.
    const plans = this.environmentPlans?.(mergedSubs);
    const shownSubs = mergedSubs.filter((sub) => !plans?.overrules(sub));
    const stillOut = new Set(shownSubs.filter((sub) => sub.state === 'signed_out').map((sub) => sub.name));
    const settledRows = new Set(mergedSubs.filter((sub) => !shownSubs.includes(sub) && !stillOut.has(sub.name)).map((sub) => `sub-auth:${sub.name}`));
    extraHealth.push(...plans?.signedOut ?? []);
    extraAlertCards.push(...(plans?.signedOut ?? []).map((check) => alertCard(this.config, check)));

    // Reconcile per-underlying-source vault connector watermarks (keyed by underlying source key,
    // e.g. `missive:acct-a`, `missive:acct-b`) so older readings never overwrite newer ones and
    // partial snapshots never clear unresolved non-excluded outages or split Health from Needs You.
    const storedHealth = this.store.listHealthChecks();
    let reconciledVaultHealth: HealthCheck[] | null = null;
    let reconciledVaultAlertCards: Omit<InboxCard, 'id' | 'updatedAt'>[] | null = null;
    let clearedExcludedVaultCheckIds = new Set<string>();
    if (healthRes.vaultConnectorSnapshotRead === true) {
      const rawStoredVaultSources = this.store.getMeta('vault_connector_sources_v1');
      const prevVaultSources = parseStoredVaultConnectorSources(rawStoredVaultSources);
      const reconciled = reconcileVaultConnectorSources(
        prevVaultSources,
        healthRes.vaultConnectorSources ?? [],
        healthRes.excludedVaultSourceKeys ?? [],
        healthRes.excludedVaultConnectorCheckIds ?? []
      );
      this.store.setMeta('vault_connector_sources_v1', JSON.stringify(reconciled.nextWatermarks));
      const builtVault = buildVaultConnectorHealthAndAlerts(
        this.config,
        reconciled.displaySources,
        computerName(),
        nowIso
      );
      reconciledVaultHealth = builtVault.health;
      reconciledVaultAlertCards = builtVault.alertCards;
      clearedExcludedVaultCheckIds = reconciled.clearedExcludedCheckIds;

      // Upgrade safety: if kv_meta was never initialized yet and a legacy stored broken
      // vault-connector check was omitted from a partial snapshot (and not explicitly excluded),
      // keep it visible in Health so Health and Needs You never diverge on first sync.
      if (rawStoredVaultSources === null) {
        const builtIds = new Set(builtVault.health.map((h) => h.id));
        for (const prevCheck of storedHealth) {
          if (
            prevCheck.id.startsWith('vault-connector:') &&
            prevCheck.state === 'broken' &&
            !builtIds.has(prevCheck.id) &&
            !clearedExcludedVaultCheckIds.has(prevCheck.id) &&
            !isExcludedVaultCheckId(prevCheck.id)
          ) {
            reconciledVaultHealth.push(prevCheck);
          }
        }
      }
    }

    // Preserve existing stored health checks for any status source whose file was unreadable/corrupt
    // AND for any signed-out subscription that has not yet shown newer positive recovery evidence.
    const baseHealth =
      reconciledVaultHealth !== null
        ? [
            ...healthRes.health.filter((h) => !h.id.startsWith('vault-connector:')),
            ...reconciledVaultHealth,
          ]
        : healthRes.health;
    const freshHealth = [...baseHealth, ...extraHealth].filter(
      (h) =>
        !settledRows.has(h.id) &&
        !(
          h.id.startsWith('sub-auth:') &&
          ignoredStaleSignedOutNames.has(h.id.slice('sub-auth:'.length))
        )
    );
    const freshHealthIds = new Set(freshHealth.map((h) => h.id));
    const preservePrefixes = healthRes.preserveHealthPrefixes ?? [];
    const preservedHealth = storedHealth.filter((h) => {
      // What T3 says of its plans is whole in every pass.
      if (freshHealthIds.has(h.id) || settledRows.has(h.id) || planMachine(h.id)) return false;
      // An account's row is written by that account's own read.
      if (this.accountReads.ownsHealthRow(h.id)) return true;
      // A pass that ran out of time says nothing of the reader.
      if ((t3Res.late && h.id === 't3:history-reader') || (runtime.late && h.id === 't3:runtime-requests')) return true;
      if (preservePrefixes.some((prefix) => h.id.startsWith(prefix))) return true;
      if (h.id.startsWith('sub-auth:') && retainedSignedOutNames.has(h.id.slice('sub-auth:'.length))) {
        return true;
      }
      return false;
    });
    const allHealth = [...freshHealth, ...preservedHealth];
    // The kit can say no more than that some plan here is signed out. Once it is known which one, that says nothing.
    const here = this.config.t3EnvironmentId;
    const isNamed = allHealth.some((h) => h.id.startsWith('sub-auth:') && h.state === 'broken' && (planMachine(h.id) ?? here) === here);
    const vague = allHealth.find((h) => h.id === 'wattson:logins' && h.state !== 'ok' && (isNamed || plans?.names(h.lastCheckedAt)));
    if (vague) settledRows.add(vague.id);
    const mergedHealth = allHealth.filter((h) => h !== vague);
    const preservedSubAuthSources = Array.from(retainedSignedOutNames).map((name) => `health:sub-auth:${name}`);
    this.store.replaceHealthChecks(mergedHealth);
    this.store.replaceSubscriptions(shownSubs);
    const refreshedEvalByThread = await this.reconcileT3AnsweredAndDrafts(t3Res, initialDispatchIds);
    // Upsert comms (vault inbound + T3 outbound drafts) and retire superseded hourly snapshots & drafts
    // WhatsApp was read before the waits above: keep only chats the user still allows now.
    const allowedWhatsappComms = (this.whatsapp?.keepChosen(whatsappComms) ?? []).map((item) => withOwnMessages(item, this.config));
    // "This is me" can have been pressed since the files were read, and counts for them too.
    const vaultNow = this.config.me === readFor ? vaultComms : vaultComms.map((item) => withOwnMessages(item, this.config));
    // A mail that came from its mailbox as well stands there once.
    const joined = this.accountReads.join(vaultCommsRes.notedMails ?? []);
    for (const c of [...vaultNow.filter(({ id }) => !joined.has(id)), ...allowedWhatsappComms, ...t3Res.draftComms]) {
      this.store.upsertCommsItem(c);
    }
    if (vaultCommsRes.scannedOk) {
      this.store.pruneSupersededVaultSnapshots(vaultComms, vaultCommsRes.supersededFiles);
      // Rows the scan no longer reaches keep the state an older build gave them. Apply the same
      // attention rules to what is stored so only a waiting person keeps the Comms badge lit.
      this.store.reclassifyStoredVaultComms(new Set(vaultComms.map((c) => c.id)), (item) =>
        classifyStoredCommsItem(item, namesOf(this.config),
          this.config.workspaces.find((ws) => ws.id === item.workspace)?.teamMemberNames)
      );
    }
    if (vaultNow.length > 0 || allowedWhatsappComms.length > 0 || vaultCommsRes.scannedOk) {
      this.commsTurns?.look();
    }
    if (!t3Res.t3Error) {
      this.retireDrafts(t3Res, initialDispatchIds);
    }

    // Most alerts have no Done, so one whose cause is gone closes here, also while no new ones are raised.
    resolveRecoveredHealth(this.store);
    const storedIds = new Set(storedHealth.map((check) => check.id));
    closeAlertsWithoutCheck(this.store, (id) => !clearedExcludedVaultCheckIds.has(id) && !settledRows.has(id) && !planMachine(id) && (
      // A check missing from one pass alone can be a file that was just being written.
      storedIds.has(id) || this.accountReads.ownsHealthRow(id) ||
      healthRes.failedSourcePrefixes.some((prefix) => `health:${id}`.startsWith(prefix))
    ));
    const autoHealthTriageEnabled = isAutomationTaskEnabled(this.store, 'triage_degraded_health');
    const baseAlertCards =
      reconciledVaultAlertCards !== null
        ? [
            ...healthRes.alertCards.filter(
              (c) => !String(c.metadata?.checkId ?? '').startsWith('vault-connector:')
            ),
            ...reconciledVaultAlertCards,
          ]
        : healthRes.alertCards;
    const freshAlertCards = baseAlertCards.filter(
      (c) =>
        !(
          c.sourceRef?.startsWith('health:sub-auth:') &&
          ignoredStaleSignedOutNames.has(c.sourceRef.slice('health:sub-auth:'.length))
        )
    );
    const allAlertCards = autoHealthTriageEnabled
      ? immediateHealthCards(this.config, mergedHealth, [
          ...freshAlertCards,
          ...extraAlertCards,
        ])
      : [];
    const activeConnectorFingerprints = new Set(allAlertCards.map((c) => c.fingerprint));
    // Resolve stale connector alerts, skipping sources that failed to read.
    if (autoHealthTriageEnabled) {
      this.store.resolveStaleConnectorAlerts(
        activeConnectorFingerprints,
        [...healthRes.failedSourcePrefixes, ...preservedSubAuthSources]
      );
    }

    // Before the rules are applied again.
    this.store.wakeSnoozedCards(!!this.flow?.list);

    // Read fresh preference rules AFTER slow async collectors complete so mid-sync rule edits are never undone
    const rules = this.store.listRules();
    this.reconcileSettlements(t3Res, runtime.cards);
    const activeRequests = runtime.cards.filter((card) => !this.settledDuringSync.has(card.threadId));
    // Requests there was no time to read keep their links and codes.
    if (!runtime.late) {
      this.liveRequests = new Map(activeRequests
        .filter((card) => card.metadata.t3RuntimeRequest.type === 'secret_request')
        .map((card) => [card.fingerprint, card]));
    }
    this.fileCards([...t3Res.cards, ...activeRequests.map(runtimeCardForStorage), ...allAlertCards], rules, t3Res, refreshedEvalByThread);
    if (!t3Res.t3Error) {
      this.reconcileAmendedT3Sources(t3Res, refreshedEvalByThread);
      if (isAutomationTaskEnabled(this.store, 'reconcile_cards')) {
        reconcileCards(this.store, t3Res.pullRequestsByThread);
      }
    }

    // Re-evaluate all existing open cards against rules (preserving explicit one-off manual priority overrides)
    for (const existing of this.store.listCards('open')) {
      const evaluated = evaluateCardWithRules({ ...existing, priority: existing.basePriority }, rules);
      const nextPriority = existing.manualPriorityOverride ? existing.priority : evaluated.priority;
      const nextScore = existing.manualPriorityOverride ? existing.score : evaluated.score;
      if (
        nextPriority !== existing.priority ||
        nextScore !== existing.score ||
        evaluated.status !== existing.status
      ) {
        this.store.updateCardPriorityAndScore(
          existing.id,
          nextPriority,
          nextScore,
          evaluated.appliedRuleIds
        );
        if (evaluated.status === 'hidden') {
          this.store.updateCardStatus(existing.id, 'hidden', {
            resolutionNote: 'suppressed_by_rule',
          });
        }
      }
    }

    // Reconcile T3 coverage and workstreams against actual persisted open cards so suppressed cards
    // never stick a workstream open.
    this.reconcileT3Coverage(t3Res);
    this.reconcileT3Workstreams(t3Res);

    const afterT3 = this.captureT3StateFingerprints();
    const changedThreadIds = t3Res.t3Error
      ? []
      : this.diffChangedThreads(
          t3Res,
          prevActiveRuns,
          beforeT3.cardById,
          beforeT3.cardThreadById,
          afterT3.cardById,
          afterT3.cardThreadById
        );

    if (notifyPush) this.pushOpenCards(undefined, reusedKeptReads);

    this.reconcileBroughtDrafts();
    const prunedCount = this.store.pruneOldResolvedCards(30);
    if (!t3Res.t3Error && !t3Res.late && t3HistoryAvailable(this.config) &&
        (!reusedKeptReads || prunedCount > 0 || this.missingPrunedThreads.size > 0)) {
      const prunedLocalThreads = this.store.listPrunedLocalThreadIds();
      if (prunedLocalThreads.length > 0) {
        const { deleted, missing, complete } = await findDeletedThreadIds(this.config, prunedLocalThreads);
        const toForget = new Set(deleted);
        if (complete) {
          for (const id of missing) {
            if (this.missingPrunedThreads.has(id)) toForget.add(id);
          }
          this.missingPrunedThreads = new Set([...missing].filter((id) => !toForget.has(id)));
        }
        if (toForget.size > 0) this.store.forgetPrunedThreadIds(toForget);
      } else {
        this.missingPrunedThreads.clear();
      }
    }
    this.store.pruneAwayDrafts(90);
    // The page says how old it is when T3 could not be read for some minutes.
    if (!t3Res.late) {
      this.lastSyncedAt = nowIso;
      this.store.setMeta('last_synced_at', nowIso);
    }
    this.announce();
    this.tellConversations(changedThreadIds, dbChanged, nowIso);
  }

  reapplyRules(): void {
    const rules = this.store.listRules();
    for (const card of this.store.listCards()) {
      if (card.status === 'done') continue;
      const evaluated = evaluateCardWithRules(
        {
          ...card,
          priority: card.basePriority,
          status: isHeldByRule(card) ? 'open' : card.status,
        },
        rules
      );
      const keepManual = Boolean(card.manualPriorityOverride) && evaluated.appliedRuleIds.length === 0;
      const { priority, score } = keepManual ? card : evaluated;
      // A write makes a card newer than the one a page shows, so one that the rules leave as it is gets none.
      if (priority !== card.priority || score !== card.score || keepManual !== Boolean(card.manualPriorityOverride) ||
        evaluated.appliedRuleIds.join() !== card.appliedRuleIds.join()) {
        this.store.updateCardPriorityAndScore(card.id, priority, score, evaluated.appliedRuleIds, keepManual);
      }
      // The person changed the rule, so what alerts only because of it is no news to them. What was due already still is.
      const isDueByIt = card.status === 'open' ? card.priority === 'low' && priority !== 'low' : card.status === 'hidden' && evaluated.status === 'open';
      if (isDueByIt) this.push.markTold?.(card);
      if (evaluated.status !== card.status) {
        this.store.updateCardStatus(card.id, evaluated.status, {
          resolutionNote: evaluated.status === 'hidden' ? 'suppressed_by_rule' : null,
        });
        // Hiding a card with a rule archived its draft, so both come back when the rule goes.
        if (card.status === 'hidden') this.store.moveDraftsWithCards([card.id]);
      }
    }
    sortDueCards(this.store);
    this.store.reconcileWorkstreamsFromOpenCards();
    this.reconcileBroughtDrafts();
    this.announce();
  }

  /**
   * The card of a question says what set out for these very words while nobody knows whether that arrived. The one of an
   * approval says only that something did, as a page reads the words themselves from T3.
   */
  private withTriedAnswer(card: InboxCard): InboxCard {
    if (!card.threadId || (card.status !== 'open' && card.status !== 'snoozed')) return card;
    const question = questionOf(card);
    const approval = approvalOf(card);
    const asked = question ?? approval;
    const tried = asked && this.store.answers.get(card.threadId, asked.requestId);
    if (!tried?.drafts) return card;
    if (approval) {
      const linked = linkedSource(card);
      return isSameTriedApproval(tried.mark, { version: linked ? approval.version : null, createdAt: linked ? (linked.askAt ?? card.askCreatedAt) : null })
        ? { ...card, metadata: { ...card.metadata, t3Approval: { ...approval, isUnsure: true } } } : card;
    }
    return tried.mark === question?.mark
      ? { ...card, metadata: { ...card.metadata, t3Question: { ...question, tried: tried.drafts, ...(tried.taken && { taken: true }) } } } : card;
  }

  /**
   * What the app shows. Hidden groups are left out here and nowhere earlier, so collectors,
   * automation and the stored rows treat them like any other.
   */
  buildSnapshot({ includeHidden = false } = {}): DashboardSnapshot {
    const contextVisibility = this.contexts.getState();
    const hidden: ReadonlySet<string> = includeHidden ? new Set() : this.contexts.hiddenGroups();
    const hiddenIds = [...hidden];
    const hiddenWorkspaces = new Set(includeHidden ? [] : contextVisibility.hiddenWorkspaceIds);
    const workspaces = this.config.workspaces.filter((ws) => !hiddenWorkspaces.has(ws.id));
    const allTrackers = this.store.listTrackerItems();
    const allRules = this.store.listRules();
    const shownCards = cardsForView(this.store.listSnapshotCards(60, hiddenIds, !!this.flow), hidden);
    const cards = shownCards.map((card) => this.asShown(card));
    const workstreams = outsideHidden(this.store.listWorkstreams(), hidden).map((w) => {
      if (w.threadId.startsWith('@') || !hasMaskedLink(w.title)) return w;
      const title = cleanMaskedText(w.title, this.localLinks?.threadTitle(w.threadId) ?? null);
      return title === w.title ? w : { ...w, title };
    });
    // The page starts a new thread in one of these, and only T3's history reader can check a project for
    // that. So the ones kept from a time with the reader are not sent without it.
    const projects = t3HistoryAvailable(this.config)
      ? outsideHidden(this.store.listProjects(), hidden)
      : [];
    const comms = this.store.listComms(hiddenIds).map((item) => {
      if (item.direction !== 'outbound_draft' || !item.threadId || item.threadId.startsWith('@')) return item;
      const eligible = this.localLinks?.threadTitle(item.threadId) !== null;
      const liveBody = this.wholeMessageText(item.threadId, item.sourceMessageId, eligible);
      return cleanMaskedCommsItem(item, liveBody);
    });
    if (this.keptAskWholeTexts.size > 0) {
      if (!this.localLinks?.paired?.()) {
        this.keptAskWholeTexts.clear();
      } else {
        const activeKeys = new Set<string>();
        for (const c of [...this.store.listCards('open'), ...this.store.listCards('snoozed')]) {
          if (c.threadId && c.askMessageId && !c.metadata?.environment) {
            activeKeys.add(`${c.threadId}\0${c.askMessageId}`);
          }
        }
        for (const item of this.store.listComms([])) {
          if (item.direction === 'outbound_draft' && item.threadId && !item.threadId.startsWith('@') && item.sourceMessageId) {
            activeKeys.add(`${item.threadId}\0${item.sourceMessageId}`);
          }
        }
        for (const key of this.keptAskWholeTexts.keys()) {
          if (!activeKeys.has(key)) this.keptAskWholeTexts.delete(key);
        }
      }
    }
    const health = [...this.store.listHealthChecks(), ...(this.whatsapp?.health?.() ?? [])];
    // This information lives only on the page. Stored checks can raise alerts and make cards.
    if (this.flow?.health) health.push(this.flow.health);
    const flow = this.flow?.state;
    if (flow && this.flowAnswers) flow.answers = this.flowAnswers();
    const t3 = this.environmentHealth?.();
    const unconnected = t3?.state === 'absent' ? this.unconnected?.() : null;
    const subscriptions = this.store.listSubscriptions();
    const tidyingFault = this.tidyingFault?.(subscriptions);
    const trackers = outsideHidden(allTrackers, hidden);
    const groupOf = this.threadGroups();
    // A rule about a thread names it, so it stands where the thread does, or else where it stood last.
    const rules = hidden.size === 0 ? allRules : allRules.filter(({ matchField, matchValue, groupId }) =>
      !isHidden({ groupId: (matchField === 'thread_id' ? groupOf(matchValue) : null) ?? groupId }, hidden));
    const recentAudit = this.store.listRecentAudit(30, hiddenIds);

    const openCards = cards.filter((c) => c.status === 'open');
    const dueTrackerMe = trackers.filter(
      (t) => t.ownerBucket === 'me' && (t.isOverdue || t.isDueToday)
    ).length;
    const waitingOnOthers =
      workstreams.reduce((sum, w) => sum + w.waitingOnOthersCount, 0) +
      trackers.filter((t) => t.ownerBucket === 'others').length;

    const healthIssues = health.filter(isActionableHealthIssue).length + t3Faults(t3).length;
    const commsActionableByWorkspace = this.store.countActionableCommsByWorkspace(hiddenIds);

    const coverage = this.store.getMeta('t3_coverage');
    // A hidden group's runs stay out too: their thread and run IDs would name its work.
    const activeRunsByThread = Object.fromEntries(
      [...this.activeRunsByThread].filter(([threadId]) => !hidden.size || !isHidden({ groupId: groupOf(threadId) }, hidden))
    );
    const snapshot: DashboardSnapshot = {
      ...(coverage ? { t3Coverage: JSON.parse(coverage) } : {}),
      activeRunsByThread,
      syncedAt: this.lastSyncedAt,
      snapshotSeq: ++this.snapshotSeq,
      serverBootId: this.serverBootId,
      hostName: computerName(),
      tailscaleUrl: this.config.tailscaleUrl,
      workspaces,
      contextVisibility,
      counts: {
        needsYou: openCards.length,
        urgent: openCards.filter((c) => c.priority === 'urgent').length,
        buried: openCards.filter((c) => c.buriedTurns > 0).length,
        brokenHealth: healthIssues,
        healthIssues,
        pendingDrafts: comms.filter(
          (c) => c.direction === 'outbound_draft' && c.state === 'pending_review'
        ).length,
        commsActionableByWorkspace,
        dueTrackerMe,
        waitingOnOthers,
      },
      cards,
      workstreams,
      projects,
      comms,
      people: this.people.list(hidden),
      health,
      ...(flow ? { flow } : {}),
      ...(t3 ? { t3 } : {}),
      ...(unconnected ? { unconnected } : {}),
      ...(tidyingFault ? { tidyingFault } : {}),
      tidyingUpdatedAt: this.tidyingUpdatedAt?.() ?? null,
      ...(this.tidies?.() ? { tidying: true as const } : {}),
      ...(this.workDone ? { workDone: this.workDone() } : {}),
      subscriptions,
      trackers,
      rules,
      recentAudit,
      pushStatus: {
        enabled: Boolean(this.push.getPublicKey()),
        subscriptionCount: this.push.deviceCount ?? 0,
        vapidPublicKey: this.push.getPublicKey(),
        quietHoursPkt: quietHoursToPkt(this.push.alertSettings?.()?.quietHours ?? this.config.quietHours),
        settings: this.push.alertSettings?.() ?? undefined,
        refusal: this.push.lastRefusal?.() ?? null,
      },
      voiceStatus: this.adapters.voice.getStatus(),
      ...(this.adapters.lanes.isAvailable() ? { lanes: true } : {}),
    };
    const baseState = this.environmentFeed?.(snapshot, hidden) ?? snapshot;
    const shownState = this.requests?.show(baseState) ?? baseState;
    const commsById = new Map(shownState.comms.map((item) => [item.id, item]));
    const linkedCards = attachMessageLinks(
      shownState.cards,
      () => this.people.all(hidden),
      (threadId) => this.store.threadDrafts(threadId),
      (itemId) => contactEmailOfItem(commsById.get(itemId) ?? this.store.getCommsById(itemId) ?? undefined)
    );
    return linkedCards === shownState.cards ? shownState : { ...shownState, cards: [...linkedCards] };
  }
}
