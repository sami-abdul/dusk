import crypto from 'node:crypto';
import os from 'node:os';
import { createHostAdapters, type HostAdapterRegistry } from './adapters/index.js';
import { readerProfileKey, t3HistoryAvailable } from './adapters/t3-history.js';
import { classifyStoredCommsItem } from './collectors/comms.js';
import {
  buildVaultConnectorHealthAndAlerts,
  collectHealthAndUsage,
  isActionableHealthIssue,
  isExcludedVaultCheckId,
  isTrackerAuthError,
  parseStoredVaultConnectorSources,
  reconcileVaultConnectorSources,
} from './collectors/health.js';
import {
  collectFromT3,
  compareOpenT3CardsForCap,
  evaluateT3ThreadAsksAsync,
  findDispatchedMessageIndices,
  findInactiveThreadIds,
  fingerprintAsk,
  getT3DbChangeSignature,
  isNoOpAsk,
  matchDispatchedReplies,
  PER_THREAD_OPEN_ASK_CAP,
  readT3ChangeMark,
  t3AlertStillDue,
  t3DraftSourceSuperseded,
  resolveStoredCardsFromThreadEval,
  T3KeptReads,
  T3_KEPT_READ_MAX_AGE_MS,
  T3_WATCHED_ROWS_MAX,
  type T3WatchedRows,
  withT3KeptReads,
  type T3CollectionResult,
  type ThreadAskEvalResult,
} from './collectors/t3.js';
import {
  collectT3RuntimeRequests,
  ensureRuntimeRequestMetadata,
  resolveFinishedRuntimeRequests,
  runtimeCardForStorage,
  type RuntimeCard,
  withLiveRequest,
} from './collectors/t3-runtime-requests.js';
import { trackerTriageContent } from './collectors/tracker-triage.js';
import { collectLinearTrackers, collectPlaneTrackers, getTodayPkt, linkedTrackerKeyInUse } from './collectors/trackers.js';
import type { LinkedAccountsProvider } from './linked-accounts/index.js';
import { connectorName, dropChangedAccounts, linkedHealthCheck, refusedSummary, signInAlertCard } from './linked-accounts/index.js';
import { classifyWorkspace, fallbackWorkspaceId, t3ProfileMismatch, t3ProfileState } from './config.js';
import type { Store } from './db.js';
import { immediateHealthCards, resolveRecoveredHealth } from './services/automation.js';
import { reconcileCards } from './services/card-dedup.js';
import { isDecisionItemSensitive } from './services/decisions.js';
import { evaluateCardWithRules } from './services/preferences.js';
import type { PushService } from './services/push.js';
import type { VoiceService } from './services/voice.js';
import type { WhatsAppIntake } from './whatsapp/intake.js';
import type {
  ActiveRunInfo,
  DashboardSnapshot,
  HealthCheck,
  InboxCard,
  PreferenceRule,
  Priority,
  RuntimeConfig,
  SubscriptionStatus,
  TimelineUpdatedEvent,
  TrackerItem,
} from './types.js';
import {
  filterCardsForView,
  filterItemsByVisibleWorkspaces,
  isWorkspaceHidden,
  ContextService,
} from './contexts/service.js';

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export interface T3FastWatchResult {
  ran: boolean;
  changed: boolean;
  dbChanged: boolean;
  changedThreadIds: string[];
  snapshot?: DashboardSnapshot;
  /** Set when the pass ran and its read of T3 history failed, so what it filed may be stale. */
  readError?: string;
  /** Threads whose run and item details could not be read in the pass, so their drafts may be stale. */
  unreadThreadIds?: ReadonlySet<string>;
  /** Threads the pass read, whose drafts it filed again. */
  scannedThreadIds?: ReadonlySet<string>;
}

const TRACKER_PERSISTENT_FAILURE_MS = 15 * 60_000;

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

/** How long the full pass waits on account reads before it reads T3 without them. */
const EARLY_T3_DELAY_MS = 1000;
/** How often the full pass reads T3 while it still waits on account reads. */
const EARLY_T3_READ_MS = 2000;

export class SyncEngine {
  /** Adds paired machines' threads to a snapshot. It leaves out the same workspaces the snapshot did. */
  environmentFeed?: (base: DashboardSnapshot, hiddenWorkspaceIds: ReadonlySet<string>) => DashboardSnapshot;
  /** Paired machines' open asks, as cards that may alert the operator like stored ones. */
  environmentPushCards?: () => InboxCard[];
  /** The workspace of a paired machine's thread key, such as `@machine/thread`, when it is known. */
  environmentThreadWorkspace?: (key: string) => string | null;
  /** WhatsApp on the Mac: the chats the user chose, as Comms conversations. */
  whatsapp?: Pick<WhatsAppIntake, 'collect' | 'keepChosen'>;
  /** Accounts linked in Settings, Connectors. Their items and sign-in alerts reach Needs You. */
  linkedAccounts?: LinkedAccountsProvider;
  private lastSyncedAt = new Date(0).toISOString();
  private readonly serverBootId = crypto.randomUUID();
  private snapshotSeq = 0;
  private readingAccounts = false;
  /**
   * While a full pass that may alert waits on account reads, each T3 read alerts its new asks at
   * once: the pass's own polls and a dashboard watcher pass alike.
   */
  private alertDuringAccountReads = false;
  private inFlight: Promise<DashboardSnapshot> | null = null;
  private fastInFlight: Promise<T3FastWatchResult> | null = null;
  private closing = false;
  private queuedResync = false;
  private queuedNotifyPush = false;
  /** Whether every sync queued behind the running one came from the 30-second timer. */
  private queuedCached = true;
  /**
   * T3 history answers kept against the fingerprint of what asks depend on. The fast watch skips a
   * tick and the 30-second sync reuses them while it holds, for five minutes at most.
   */
  private readonly t3Kept = new T3KeptReads();
  /** The reader, database and profile the last fingerprint was read with. Another one reads again. */
  private lastReaderKey: string | null = null;
  /** A request lookup that failed was tried again once; the next failure waits for the normal schedule. */
  private requestLookupRetried = false;
  /** A sync held back alerts it decided on kept answers; a fresh read sends them. */
  private freshReadForPushOwed = false;
  /**
   * Whether what the inbox shows of T3 may lag T3: a tick skipped on the fingerprint, or a sync
   * reused kept answers, since the last pass that read everything.
   */
  private t3ViewMayLag: boolean;
  /** The database signature an owed read was last retried at, so a read that keeps failing retries once per change. */
  private owedRetrySig: string | null = null;
  /** When a fresh read last ran for each held alert, so one that keeps failing to deliver reads once per window. */
  private readonly freshPushReads = new Map<string, number>();
  /** Held alerts waiting for the fresh read that sends them. */
  private readonly pendingFreshPushKeys = new Set<string>();
  private trackerFailureSince = new Map<string, number>();
  /** When each tracker's reads began coming back incomplete, cleared by the first complete read. */
  private trackerIncompleteSince = new Map<'linear' | 'plane', { since: number; lastSeen: number; account: string | null }>();
  // A successful row action can land while collectors are reading an older snapshot.
  private readonly settledDuringSync = new Set<string>();
  private readonly localSettlements = new Map<string, number>();
  private liveRequests = new Map<string, RuntimeCard>();
  private activeRunsByThread = new Map<string, ActiveRunInfo>();
  private lastT3DbSignature: string | null = null;
  private lastThreadVersions = new Map<string, string>();
  private listeners = new Set<(snapshot: DashboardSnapshot) => void>();
  private timelineListeners = new Set<(event: TimelineUpdatedEvent) => void>();
  private readonly adapters: HostAdapterRegistry;

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly push: PushService,
    voice: VoiceService,
    adapters?: HostAdapterRegistry,
    private readonly contexts = new ContextService(store, config)
  ) {
    this.adapters = adapters ?? createHostAdapters(config, voice);
    this.lastSyncedAt = this.store.getMeta('last_synced_at') ?? new Date(0).toISOString();
    // A store an earlier server synced may hold drafts that one filed from kept answers, so sends read
    // T3 first until a pass of this server has read everything.
    this.t3ViewMayLag = this.store.getMeta('last_synced_at') !== null;
  }

  subscribe(fn: (snapshot: DashboardSnapshot) => void): () => void {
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

  /** The workspaces of hidden contexts, which every view and live stream leaves out. */
  hiddenWorkspaceIds(): ReadonlySet<string> {
    return new Set(this.contexts.getState().hiddenWorkspaceIds);
  }

  emitTimelineUpdated(event: TimelineUpdatedEvent): void {
    // A hidden context's thread IDs stay off the live stream, as they stay out of the snapshot.
    const hidden = new Set(this.contexts.getState().hiddenWorkspaceIds);
    if (hidden.size > 0) {
      const workspaces = this.threadWorkspaces();
      const threadIds = event.threadIds.filter((id) => !isWorkspaceHidden(workspaces(id) ?? '', hidden));
      if (threadIds.length === 0 && !event.dbChanged && event.threadIds.length > 0) return;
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
   * Looks up the workspace each thread belongs to: a paired machine's from its live thread list,
   * this device's from its workstreams and then its cards. Unknown threads return null.
   */
  private threadWorkspaces(): (threadId: string) => string | null {
    let local: Map<string, string> | null = null;
    return (threadId) => {
      if (threadId.startsWith('@')) return this.environmentThreadWorkspace?.(threadId) ?? null;
      if (!local) {
        local = new Map();
        const rows = this.store.db
          .prepare('SELECT thread_id, workspace FROM cards WHERE thread_id IS NOT NULL ORDER BY updated_at')
          .all() as { thread_id: string; workspace: string }[];
        for (const row of rows) local.set(row.thread_id, row.workspace);
        for (const w of this.store.listWorkstreams()) local.set(w.threadId, w.workspace);
      }
      return local.get(threadId) ?? null;
    };
  }

  /**
   * Sends alerts for cards held outside the card store, such as a paired machine's asks, through the
   * same filter as stored cards: a hidden context stays quiet.
   */
  notifyCards(cards: readonly InboxCard[]): void {
    const allowed = cards.filter(this.contexts.pushFilter());
    if (allowed.length === 0) return;
    void Promise.allSettled(allowed.map((card) => Promise.race([
      this.push.notifyForCard(card),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000).unref?.()),
    ]))).catch((err) => console.warn('[push] batch notify error:', err));
  }

  /**
   * Alerts for every open card. The push log drops a card already delivered, and a card held back
   * in quiet hours goes once they end.
   */
  private pushOpenCards(only: (card: InboxCard) => boolean = () => true, decidedOnKeptReads = false): void {
    const filter = this.contexts.pushFilter();
    let stored = this.store.listCards('open').filter(filter).filter(only);
    // A card read from answers kept against the fingerprint may be stale: its thread renamed to an
    // excluded title, or its ask answered, in a way the fingerprint does not see. Such a card alerts
    // only after T3 is read again.
    if (decidedOnKeptReads && t3HistoryAvailable(this.config)) {
      const held = stored.filter((card) => card.threadId && (this.push.wouldNotify?.(card) ?? true));
      if (held.length > 0) {
        const heldIds = new Set(held.map((card) => card.id));
        stored = stored.filter((card) => !heldIds.has(card.id));
        // An alert that a fresh read already tried, and that did not reach a device, waits for the
        // next read of everything, at most five minutes away, so a push that keeps failing does not
        // read T3 on every sync.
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
    const openPushCandidates = [
      ...stored,
      // Paired machines' asks wait in their own table, read from their own stream, not from kept
      // answers. They alert through the same filter.
      ...(this.environmentPushCards?.() ?? []).filter(filter).filter(only),
    ];
    if (openPushCandidates.length === 0) return;
    const pushBatch = Promise.allSettled(
      openPushCandidates.map((card) =>
        Promise.race([
          this.checkThenNotify(card),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000).unref?.()),
        ])
      )
    );
    pushBatch.catch((err) => console.warn('[push] batch notify error:', err));
  }

  /**
   * Pushes a due alert for a card from this device's T3 only after one read by ID shows its thread
   * under an allowed title and, for a request card, the request still active. Anything else holds it,
   * and it goes on a later sync if it is still due.
   */
  private async checkThenNotify(card: InboxCard): Promise<boolean> {
    const local = card.threadId && !card.threadId.startsWith('@') && t3HistoryAvailable(this.config);
    if (local && (this.push.wouldNotify?.(card) ?? true)) {
      const requestId = card.metadata?.t3RuntimeRequest ? String((card.metadata.t3RuntimeRequest as { turnItemId?: unknown }).turnItemId ?? '') : null;
      const now = await t3AlertStillDue(this.config, { threadId: card.threadId!, requestId }).catch(() => 'unreadable' as const);
      if (now !== 'due') return false;
    }
    return this.push.notifyForCard(card);
  }

  emitSnapshot(): DashboardSnapshot {
    const snap = this.buildSnapshot();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        // ignore listener errors
      }
    }
    return snap;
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
    const draftSig = JSON.stringify(
      this.store
        .listComms()
        .filter((c) => c.direction === 'outbound_draft')
        .map((c) => [c.id, c.state, c.updatedAt])
    );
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
    for (const c of [...this.store.listCards('done'), ...this.store.listCards('hidden'), ...this.store.listCards('snoozed')]) {
      if (!c.threadId || c.metadata.t3RuntimeRequest) continue;
      if (c.status === 'snoozed') {
        const snoozeMs = c.snoozedUntil ? Date.parse(c.snoozedUntil) : NaN;
        if (!Number.isFinite(snoozeMs) || snoozeMs <= nowMs) continue;
      }
      if (
        c.status === 'done' &&
        (c.resolutionNote === 'settled_in_t3' || c.resolutionNote === 'capped_by_per_thread_limit')
      ) {
        continue;
      }
      locallyClosedAskKeys.add(c.fingerprint);
      locallyClosedCardsByFingerprint.set(c.fingerprint, {
        status: c.status as 'done' | 'hidden' | 'snoozed',
        askCreatedAt: c.askCreatedAt,
        askMessageId: c.askMessageId ?? null,
        resolvedAt: c.resolvedAt,
        resolutionNote: c.resolutionNote,
      });
    }
    return { locallyClosedAskKeys, locallyClosedCardsByFingerprint };
  }

  private collectStoredOpenCardsForCap(): Map<
    string,
    Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>
  > {
    const map = new Map<string, Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>>();
    const candidates = [
      ...this.store.listCards('open'),
      ...this.store
        .listCards('done')
        .filter((c) => c.resolutionNote === 'capped_by_per_thread_limit'),
    ];
    for (const c of candidates) {
      if (!c.threadId || c.metadata.t3RuntimeRequest || !c.metadata.answeredDecisions) continue;
      map.set(c.fingerprint, {
        askMessageId: c.askMessageId,
        items: c.items,
        metadata: c.metadata,
      });
    }
    return map;
  }

  private collectManualPriorityOverrides(): Map<string, Priority> {
    const overrides = new Map<string, Priority>();
    const candidates = [
      ...this.store.listCards('open'),
      ...this.store.listCards('snoozed'),
      ...this.store
        .listCards('done')
        .filter((c) => c.resolutionNote === 'capped_by_per_thread_limit'),
    ];
    for (const c of candidates) {
      if (!c.threadId || c.metadata.t3RuntimeRequest || !c.manualPriorityOverride) continue;
      overrides.set(c.fingerprint, c.priority);
    }
    return overrides;
  }

  /**
   * Collect all active T3 thread IDs with open/snoozed cards OR parked capped_by_per_thread_limit
   * cards so collectFromT3 always prioritizes and deep-scans them even after all 10 open cards
   * are marked done.
   */
  private listOpenOrParkedT3ThreadIds(): string[] {
    // A draft's thread is read on every pass, ahead of open cards under the reader's cap, so a draft
    // replaced there is retired before it can be sent.
    const ids = new Set<string>(this.store.listPendingDraftThreadIds());
    for (const threadId of this.store.listOpenT3ThreadIds()) ids.add(threadId);
    for (const c of this.store.listCards('done')) {
      if (
        c.resolutionNote === 'capped_by_per_thread_limit' &&
        c.threadId &&
        !c.metadata.t3RuntimeRequest
      ) {
        ids.add(c.threadId);
      }
    }
    return Array.from(ids);
  }

  /**
   * Reconcile persisted open/snoozed (and parked capped_by_per_thread_limit) non-native T3 cards
   * whose source assistant message was amended, withdrawn, changed to DONE / "no action required"
   * / another kind, or deleted.
   *
   * Rules (strictly gated on !t3Res.t3Error and thread actually scanned in t3Res):
   * 1. If card.askMessageId IS present in the thread's scanned messages (`evalInput.messages`),
   *    and that message is NO LONGER an open ask producing `card.fingerprint` (edited to a new
   *    question, changed to DONE, changed to "no action required" / withdrawn, or changed kind),
   *    retire the stale card as `done` / `superseded_duplicate` (or `answered_in_t3` for parked
   *    cards already resolved in T3).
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

    const candidates = [
      ...this.store.listCards('open'),
      ...this.store.listCards('snoozed'),
      ...this.store
        .listCards('done')
        .filter((c) => c.resolutionNote === 'capped_by_per_thread_limit'),
    ];
    if (candidates.length === 0) return;

    interface ThreadSourceIndex {
      scannedMsgIds: Set<string>;
      openFpsByMsg: Map<string, Set<string>>;
      resolvedFpsByMsg: Map<string, Set<string>>;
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
      const resolvedFpsByMsg = new Map<string, Set<string>>();
      const openThreadFps = new Set<string>();

      const recordAsk = (
        target: Map<string, Set<string>>,
        msgId: string | null,
        mergedIds: ReadonlySet<string>,
        fp: string
      ) => {
        const add = (id: string) => {
          let fps = target.get(id);
          if (!fps) {
            fps = new Set<string>();
            target.set(id, fps);
          }
          fps.add(fp);
        };
        if (msgId) add(msgId);
        for (const mergedId of mergedIds) {
          if (mergedId) add(mergedId);
        }
      };

      for (const ask of evalResult.unresolvedAsks) {
        if (ask.msgIdx < 0) continue;
        openThreadFps.add(ask.dedupKey);
        recordAsk(openFpsByMsg, ask.messageId, ask.mergedMessageIds, ask.dedupKey);
      }
      for (const ask of evalResult.resolvedAsks) {
        if (ask.msgIdx < 0) continue;
        recordAsk(resolvedFpsByMsg, ask.messageId, ask.mergedMessageIds, ask.dedupKey);
      }

      const idx: ThreadSourceIndex = {
        scannedMsgIds,
        openFpsByMsg,
        resolvedFpsByMsg,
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
        this.settledDuringSync.has(c.threadId)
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
        if (idx.openFpsByMsg.get(c.askMessageId)?.has(c.fingerprint)) continue;
        const note =
          c.status === 'done' &&
          c.resolutionNote === 'capped_by_per_thread_limit' &&
          idx.resolvedFpsByMsg.get(c.askMessageId)?.has(c.fingerprint)
            ? 'answered_in_t3'
            : 'superseded_duplicate';
        this.store.updateCardStatus(c.id, 'done', { resolutionNote: note });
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

  /**
   * Reopen a card previously parked by the per-thread 10-card cap when it re-enters the active
   * top-10 window (e.g., after the user marks earlier cards done).
   */
  private reopenIfCappedByPerThreadLimit(rawCard: Omit<InboxCard, 'id' | 'updatedAt'>): boolean {
    if (!rawCard.threadId || rawCard.metadata.t3RuntimeRequest || rawCard.status !== 'open') {
      return false;
    }
    const existing = this.store.getCardByFingerprint(rawCard.fingerprint);
    if (
      existing &&
      existing.status === 'done' &&
      existing.resolutionNote === 'capped_by_per_thread_limit'
    ) {
      this.store.updateCardStatus(existing.id, 'open', { resolutionNote: null });
      return true;
    }
    return false;
  }

  /**
   * Enforce the per-thread 10-card active cap on persisted open non-native T3 cards (handling
   * warm syncs, upgrades from older 50-cap builds, and refilling freed slots from persisted
   * `capped_by_per_thread_limit` cards even after >500 newer messages push them past the scan
   * window). Excess cards beyond the top 10 ranked by deadline -> priority -> oldest-first are
   * parked as done with resolutionNote 'capped_by_per_thread_limit' (never user 'done') so they
   * automatically reopen once slots clear.
   */
  private reconcilePerThreadOpenCap(
    t3Res: T3CollectionResult,
    rules: readonly PreferenceRule[] = []
  ): Map<string, string[]> {
    const cappedByThread = new Map<string, string[]>();
    if (t3Res.t3Error) return cappedByThread;

    const addCappedFingerprint = (tid: string, fp: string) => {
      const list = cappedByThread.get(tid) ?? [];
      if (!list.includes(fp)) list.push(fp);
      cappedByThread.set(tid, list);
    };

    const openByThread = new Map<string, InboxCard[]>();
    for (const c of this.store.listCards('open')) {
      if (!c.threadId || c.metadata.t3RuntimeRequest) continue;
      const arr = openByThread.get(c.threadId) ?? [];
      arr.push(c);
      openByThread.set(c.threadId, arr);
    }

    const nowRankMs = Date.now();
    const activeThreadIds = new Set(t3Res.workstreams.map((w) => w.threadId));
    const parkedByThread = new Map<string, InboxCard[]>();
    for (const c of this.store.listCards('done')) {
      if (
        c.resolutionNote !== 'capped_by_per_thread_limit' ||
        !c.threadId ||
        c.metadata.t3RuntimeRequest
      ) {
        continue;
      }
      const arr = parkedByThread.get(c.threadId) ?? [];
      arr.push(c);
      parkedByThread.set(c.threadId, arr);
    }

    const ruleList = rules.length > 0 ? [...rules] : [];
    for (const [tid, parkedList] of parkedByThread.entries()) {
      if (this.settledDuringSync.has(tid) || !activeThreadIds.has(tid)) continue;
      const doneAt = t3Res.latestDoneAtByThread.get(tid);
      const doneMs = doneAt ? Date.parse(doneAt) : NaN;
      const humanReplyAt = t3Res.latestHumanReplyByThread.get(tid);
      const humanReplyMs = humanReplyAt ? Date.parse(humanReplyAt) : NaN;
      const authConfirmAt = t3Res.latestAuthConfirmByThread.get(tid);
      const authConfirmMs = authConfirmAt ? Date.parse(authConfirmAt) : NaN;
      const progressAt = t3Res.latestProgressAfterReplyByThread.get(tid);
      const progressMs = progressAt ? Date.parse(progressAt) : NaN;

      const eligible: {
        card: InboxCard;
        rankCard: InboxCard;
        nextPriority: Priority;
        nextScore: number;
        appliedRuleIds: string[];
      }[] = [];

      for (const c of parkedList) {
        const askMs = Date.parse(c.askCreatedAt);
        const resolvedByDone =
          Number.isFinite(doneMs) && (!Number.isFinite(askMs) || doneMs > askMs);
        const resolvedByReply =
          c.kind === 'auth_grant'
            ? (Number.isFinite(authConfirmMs) && (!Number.isFinite(askMs) || authConfirmMs > askMs)) ||
              (Number.isFinite(progressMs) && (!Number.isFinite(askMs) || progressMs > askMs))
            : Number.isFinite(humanReplyMs) && (!Number.isFinite(askMs) || humanReplyMs > askMs);
        if (resolvedByDone || resolvedByReply) {
          this.store.updateCardStatus(c.id, 'done', { resolutionNote: 'answered_in_t3' });
          continue;
        }
        const evaluated = evaluateCardWithRules(
          { ...c, priority: c.basePriority, status: 'open' },
          ruleList
        );
        if (evaluated.status === 'hidden') {
          this.store.updateCardStatus(c.id, 'hidden', { resolutionNote: 'suppressed_by_rule' });
          continue;
        }
        const nextPriority = c.manualPriorityOverride ? c.priority : evaluated.priority;
        const nextScore = c.manualPriorityOverride ? c.score : evaluated.score;
        eligible.push({
          card: c,
          rankCard: nextPriority === c.priority ? c : { ...c, priority: nextPriority },
          nextPriority,
          nextScore,
          appliedRuleIds: evaluated.appliedRuleIds,
        });
      }

      if (eligible.length === 0) continue;
      eligible.sort((a, b) => {
        const cmp = compareOpenT3CardsForCap(a.rankCard, b.rankCard, nowRankMs);
        if (cmp !== 0) return cmp;
        return a.card.id < b.card.id ? -1 : a.card.id > b.card.id ? 1 : 0;
      });

      const openList = openByThread.get(tid) ?? [];
      const freeSlots = Math.max(0, PER_THREAD_OPEN_ASK_CAP - openList.length);
      for (let i = 0; i < eligible.length; i++) {
        const item = eligible[i];
        if (i < freeSlots) {
          const reopened = this.store.updateCardStatus(item.card.id, 'open', {
            resolutionNote: null,
          });
          if (
            item.nextPriority !== item.card.priority ||
            item.nextScore !== item.card.score
          ) {
            this.store.updateCardPriorityAndScore(
              item.card.id,
              item.nextPriority,
              item.nextScore,
              item.appliedRuleIds,
              Boolean(item.card.manualPriorityOverride)
            );
          }
          if (reopened) {
            openList.push({
              ...reopened,
              priority: item.nextPriority,
              score: item.nextScore,
            });
          }
        } else {
          addCappedFingerprint(tid, item.card.fingerprint);
        }
      }
      openByThread.set(tid, openList);
    }

    for (const [tid, list] of openByThread.entries()) {
      if (list.length <= PER_THREAD_OPEN_ASK_CAP) continue;
      const ranked = [...list].sort((a, b) => {
        const cmp = compareOpenT3CardsForCap(a, b, nowRankMs);
        if (cmp !== 0) return cmp;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      const overflow = ranked.slice(PER_THREAD_OPEN_ASK_CAP);
      for (const card of overflow) {
        this.store.updateCardStatus(card.id, 'done', {
          resolutionNote: 'capped_by_per_thread_limit',
        });
        addCappedFingerprint(tid, card.fingerprint);
      }
    }
    return cappedByThread;
  }

  private reconcileT3Coverage(
    t3Res: T3CollectionResult,
    cappedByThread: ReadonlyMap<string, string[]> = new Map()
  ): void {
    if (t3Res.t3Error) return;
    const omittedByThread = t3Res.omittedAskFingerprintsByThread;
    let actualAsksOmitted = t3Res.coverage.asksOmitted;
    if (omittedByThread || cappedByThread.size > 0) {
      const storedActiveFingerprints = new Set<string>();
      for (const c of [...this.store.listCards('open'), ...this.store.listCards('snoozed')]) {
        storedActiveFingerprints.add(c.fingerprint);
      }
      const allThreads = new Set<string>([
        ...(omittedByThread ? omittedByThread.keys() : []),
        ...cappedByThread.keys(),
      ]);
      let totalStillOmitted = 0;
      for (const tid of allThreads) {
        if (this.settledDuringSync.has(tid)) continue;
        const threadOmitted = new Set<string>([
          ...(omittedByThread?.get(tid) ?? []),
          ...(cappedByThread.get(tid) ?? []),
        ]);
        for (const fp of threadOmitted) {
          if (!storedActiveFingerprints.has(fp)) {
            totalStillOmitted++;
          }
        }
      }
      actualAsksOmitted = totalStillOmitted;
    }
    const reconciledCoverage = {
      ...t3Res.coverage,
      asksOmitted: actualAsksOmitted,
      incomplete:
        Boolean(t3Res.metadataUnavailable) ||
        t3Res.coverage.threadsOmitted > 0 ||
        t3Res.coverage.messageWindowsTruncated > 0 ||
        actualAsksOmitted > 0,
    };
    this.store.setMeta('t3_coverage', JSON.stringify(reconciledCoverage));
  }

  private async reconcileT3AnsweredAndDrafts(
    t3Res: T3CollectionResult,
    initialDispatchIds: ReadonlySet<string>
  ): Promise<Map<string, ThreadAskEvalResult>> {
    const refreshedEvalByThread = new Map<string, ThreadAskEvalResult>();
    if (t3Res.t3Error) return refreshedEvalByThread;
    if (t3Res.projectsOk) {
      this.store.replaceProjects(t3Res.projects);
    }
    // Positive-evidence pruning: close ONLY open cards whose thread_id T3 explicitly reports as settled or non-user
    const openThreadIds = this.store.listOpenT3ThreadIds();
    if (openThreadIds.length > 0) {
      const inactive = await findInactiveThreadIds(this.config, openThreadIds);
      for (const threadId of inactive.settled) this.settledDuringSync.add(threadId);
      this.store.pruneCardsForThreadIds(inactive.settled, 'settled_in_t3');
      if (inactive.nonUser.size > 0) {
        this.store.pruneCardsForThreadIds(inactive.nonUser);
      }
    }
    this.store.resolveNoOpOpenT3Cards(isNoOpAsk);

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

    // Evaluate stored open/snoozed T3 cards through the exact same pure evaluator used by
    // collectFromT3 so cold import and warm sync produce 100% identical per-ask resolutions.
    const resolvedCardIds = new Map<string, string>();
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
        const cachedResolved =
          !hasNewDispatches && evalInput.evalResult
            ? resolveStoredCardsFromThreadEval(evalInput.evalResult, cards)
            : null;
        if (cachedResolved) {
          for (const [cardId, resolvedAt] of cachedResolved.entries()) {
            resolvedCardIds.set(cardId, resolvedAt);
          }
        } else {
          const evalResult = await evaluateT3ThreadAsksAsync({
            threadId: tid,
            threadTitle: cards[0]?.threadTitle ?? tid,
            messages: evalInput.messages,
            dispatches: mergedDispatches,
            storedCards: cards,
          });
          if (hasNewDispatches) {
            refreshedEvalByThread.set(tid, evalResult);
          }
          for (const [cardId, resolvedAt] of evalResult.resolvedCardIds.entries()) {
            resolvedCardIds.set(cardId, resolvedAt);
          }
        }
      }
    }

    this.store.resolveAnsweredT3Cards(
      verifiedHumanReplies,
      t3Res.latestDoneAtByThread,
      verifiedAuthConfirms,
      t3Res.latestProgressAfterReplyByThread,
      { resolvedCardIds, managedThreadIds }
    );
    return refreshedEvalByThread;
  }

  private reconcileSettlements(t3Res: T3CollectionResult): void {
    // collectFromT3 only includes unsettled projection rows, and lastActivityAt
    // is the thread's updated_at. A pass already reading at settle time cannot
    // attest to reopening, even if the source clock is ahead of this process.
    if (!t3Res.t3Error && this.localSettlements.size) {
      for (const row of t3Res.workstreams) {
        const settledAt = this.localSettlements.get(row.threadId);
        if (settledAt !== undefined && !this.settledDuringSync.has(row.threadId) &&
            Date.parse(row.lastActivityAt) > settledAt) {
          this.localSettlements.delete(row.threadId);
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
      if (!c.threadId) continue;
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
        threadLink: primary.threadLink ?? `t3-thread://v2/thread/${threadId}`,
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
  }

  async close(): Promise<void> {
    this.halt();
    const pending: Promise<unknown>[] = [];
    if (this.inFlight) pending.push(this.inFlight.catch(() => undefined));
    if (this.fastInFlight) pending.push(this.fastInFlight.catch(() => undefined));
    await Promise.allSettled(pending);
  }

  /**
   * Reads T3 again when its database changed. A tick whose fingerprint shows nothing an ask depends
   * on changed reads nothing more, while the answers kept from the last read are under five minutes
   * old. `force` reads even when the database did not change; `fresh` reads everything again.
   */
  async syncT3Fast(opts?: { force?: boolean; fresh?: boolean; pushAfter?: boolean }): Promise<T3FastWatchResult> {
    if (this.closing || (this.inFlight && !this.readingAccounts) || this.fastInFlight) {
      return { ran: false, changed: false, dbChanged: false, changedThreadIds: [] };
    }
    const currentSig = getT3DbChangeSignature(this.config);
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

    // Taken when the read starts: a full pass that may alert was waiting on account reads then.
    const alertWhenDone = this.alertDuringAccountReads;
    const fresh = Boolean(opts?.force || opts?.fresh);
    const pushAfter = Boolean(opts?.pushAfter);
    const pass = (async (): Promise<T3FastWatchResult> => {
      const mark = await this.readT3Mark();
      if (this.closing) return { ran: false, changed: false, dbChanged: false, changedThreadIds: [] };
      if (!fresh && this.t3Kept.holds(mark)) {
        // T3 wrote only what asks do not depend on, such as a step of a running thread. An open
        // thread view still hears that T3 changed, so its timeline refreshes.
        if (currentSig !== null) this.lastT3DbSignature = currentSig;
        this.t3ViewMayLag = true;
        if (dbChanged) {
          this.emitTimelineUpdated({ threadIds: [], dbChanged: true, updatedAt: new Date().toISOString() });
        }
        return { ran: false, changed: dbChanged, dbChanged, changedThreadIds: [] };
      }
      this.t3Kept.start(mark);
      try {
        return await withT3KeptReads(this.t3Kept, () =>
          this.runFastT3Pass(currentSig, dbChanged, alertWhenDone, pushAfter)
        );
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

  private async runFastT3Pass(
    currentSig: string | null,
    dbChanged: boolean,
    alertWhenDone: boolean,
    pushAfter = false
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

      const runtime = await collectT3RuntimeRequests(this.config);
      const autoReconcileEnabled = isAutomationTaskEnabled(this.store, 'reconcile_cards');
      const locallyClosed = this.collectLocallyClosedT3Asks();
      const preCollectRules = this.store.listRules();
      const manualPriorityByFingerprint = this.collectManualPriorityOverrides();
      const storedOpenCardsByFingerprint = this.collectStoredOpenCardsForCap();
      const t3Res = await collectFromT3(
        this.config,
        dispatchedReplies,
        new Set(runtime.cards.map((card) => card.threadId)),
        this.listOpenOrParkedT3ThreadIds(),
        {
          reconcileCards: autoReconcileEnabled,
          locallyClosedAskKeys: locallyClosed.locallyClosedAskKeys,
          locallyClosedCardsByFingerprint: locallyClosed.locallyClosedCardsByFingerprint,
          rules: preCollectRules,
          manualPriorityByFingerprint,
          storedOpenCardsByFingerprint,
        }
      );
      // A server that closed while T3 was read keeps what it had: the read may have been stopped.
      if (this.closing) return { ran: false, changed: false, dbChanged: false, changedThreadIds: [] };
      if (!t3Res.t3Error && currentSig !== null) {
        this.lastT3DbSignature = currentSig;
      }
      // A read that failed keeps nothing, so the next tick reads everything.
      if (t3Res.t3Error || runtime.error) this.t3Kept.reset();

      if (!runtime.error) {
        this.retryRequestLookup(await resolveFinishedRuntimeRequests(this.config, this.store, runtime.activeRuntimeRequestIds));
      }
      let refreshedEvalByThread: Map<string, ThreadAskEvalResult> | undefined;
      if (!t3Res.t3Error) {
        refreshedEvalByThread = await this.reconcileT3AnsweredAndDrafts(t3Res, initialDispatchIds);
        for (const c of t3Res.draftComms) {
          this.store.upsertCommsItem(c);
        }
        this.store.retireSupersededThreadDrafts(t3Res.draftComms, t3Res.latestDoneAtByThread);
      }

      // Wake up snoozed cards whose snooze deadline passed before rule re-evaluation
      const nowMs = Date.now();
      for (const snoozed of this.store.listCards('snoozed')) {
        if (
          snoozed.snoozedUntil &&
          Number.isFinite(Date.parse(snoozed.snoozedUntil)) &&
          Date.parse(snoozed.snoozedUntil) <= nowMs
        ) {
          this.store.updateCardStatus(snoozed.id, 'open');
        }
      }

      const rules = this.store.listRules();
      this.reconcileSettlements(t3Res);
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
      let upsertChanged = false;
      for (const rawCard of candidateCards) {
        if (rawCard.threadId && this.settledDuringSync.has(rawCard.threadId)) continue;
        if (this.reopenIfCappedByPerThreadLimit(rawCard)) {
          upsertChanged = true;
        }
        const evaluated = evaluateCardWithRules(rawCard, rules);
        const { changed } = this.store.upsertCard({
          ...rawCard,
          priority: evaluated.priority,
          score: evaluated.score,
          status: evaluated.status,
          resolutionNote: evaluated.status === 'hidden' ? 'suppressed_by_rule' : rawCard.resolutionNote,
          appliedRuleIds: evaluated.appliedRuleIds,
        });
        if (changed) upsertChanged = true;
      }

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
        const cappedByThread = this.reconcilePerThreadOpenCap(t3Res, rules);
        this.reconcileT3Coverage(t3Res, cappedByThread);
        this.reconcileT3Workstreams(t3Res);
        this.lastSyncedAt = nowIso;
        this.store.setMeta('last_synced_at', nowIso);
      }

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

      let snapshot: DashboardSnapshot | undefined;
      if (snapshotChanged) {
        snapshot = this.emitSnapshot();
      }
      if (changedThreadIds.length > 0 || dbChanged) {
        this.emitTimelineUpdated({
          threadIds: changedThreadIds,
          dbChanged,
          updatedAt: nowIso,
        });
      }
      const changed = snapshotChanged || changedThreadIds.length > 0 || dbChanged;
      // A full pass waiting on account reads would alert these asks only after them. They go now,
      // also when the account reads ended while this read was out.
      // Pending requests read on their own, and an older T3 cannot answer them, so only the history
      // read decides whether the pass read T3. A thread whose details failed is listed apart.
      const readError = t3Res.t3Error ?? undefined;
      const unreadThreadIds = new Set<string>();
      for (const [threadId, input] of t3Res.threadEvalInputsByThread ?? []) {
        if (input.metadataUnavailable) unreadThreadIds.add(threadId);
      }
      // The pending requests read does not count, as for readError, but a thread whose details failed does.
      if (!readError && unreadThreadIds.size === 0) this.t3ViewMayLag = false;
      // An alert a sync held back goes after this read, which read everything again. A read that
      // failed sends nothing it held, and the next sync decides again.
      const sendHeld = pushAfter && !readError;
      if (((changed && (alertWhenDone || this.alertDuringAccountReads)) || sendHeld) && !this.closing) {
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
        snapshot,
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
   * Runs a full pass. Only the 30-second timer passes `cached`: its T3 reads reuse the answers kept
   * against an unchanged fingerprint. A sync a person or an event asks for reads T3 again.
   */
  async syncNow(notifyPush = true, opts?: { cached?: boolean }): Promise<DashboardSnapshot> {
    const cached = Boolean(opts?.cached);
    if (this.closing) {
      if (this.inFlight) return this.inFlight;
      return this.buildSnapshot();
    }
    if (this.inFlight) {
      if (!this.closing) {
        this.queuedCached = this.queuedResync ? this.queuedCached && cached : cached;
        this.queuedResync = true;
        this.queuedNotifyPush = this.queuedNotifyPush || notifyPush;
      }
      try {
        await this.inFlight;
      } catch {
        // First pass failed; fall through to await the queued pass or return snapshot
      }
      if (this.inFlight) {
        return this.inFlight;
      }
      return this.buildSnapshot();
    }

    const startPass = (allowPush: boolean, keep: boolean): Promise<DashboardSnapshot> => {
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

    return startPass(notifyPush, cached);
  }

  /**
   * Files what each tracker read and brings every triage card in line with it in one transaction, so
   * no read in between sees an item under its new workspace while a card, in any state, still shows
   * it under the old one. The pass calls this before it waits on T3. A tracker that could not be read
   * keeps the items stored from its last read, and the cards holding them wait for it.
   */
  private publishTrackers(
    reads: readonly (readonly ['linear' | 'plane', Awaited<ReturnType<typeof collectLinearTrackers>>])[],
    nowIso: string,
    todayPkt: string
  ): Map<'linear' | 'plane', number> {
    // For Health: how many stored rows each tracker kept from an earlier read.
    const keptRows = new Map<'linear' | 'plane', number>();
    // The incomplete-read clocks change only once the rows they describe are committed.
    const clocks = new Map<'linear' | 'plane', { since: number; lastSeen: number; account: string | null } | null>();
    this.store.transaction(() => {
      for (const [source, res] of reads) {
        // A tracker the person disconnected takes its items with it, so its cards close below. A read
        // that failed keeps what it had.
        // A Disconnect ends a run of incomplete answers. A failed read leaves it as it was, so reads
        // that fail now and then cannot hold rows open past the window.
        if (res.disconnected) {
          clocks.set(source, null);
          this.store.replaceTrackerItems(source, []);
        } else if (!res.error) {
          const stored = this.store.listTrackerRowAccounts(source);
          const account = res.account ?? null;
          const read = new Set(res.items.map((item) => item.id));
          const keep = new Set(res.keepIds ?? []);
          if (!res.incomplete) clocks.set(source, null);
          else {
            // An incomplete read cannot say which stored rows its odd items are, so it drops none of
            // the rows read with this same account. The next complete read settles them, closing the
            // issues that really closed. Should the answers stay incomplete past the failure window,
            // the rows settle anyway, so a closed issue never stays open for good. A new account, or
            // an incomplete answer after a window's length with none, starts a window afresh.
            const nowMs = Date.parse(nowIso);
            const prior = this.trackerIncompleteSince.get(source);
            const since =
              prior && prior.account === account && nowMs - prior.lastSeen < TRACKER_PERSISTENT_FAILURE_MS ? prior.since : nowMs;
            clocks.set(source, { since, lastSeen: nowMs, account });
            if (nowMs - since < TRACKER_PERSISTENT_FAILURE_MS) {
              for (const row of stored) if (row.account === account && !read.has(row.id)) keep.add(row.id);
            }
          }
          const storedIds = new Set(stored.map((row) => row.id));
          keptRows.set(source, [...keep].filter((id) => storedIds.has(id) && !read.has(id)).length);
          this.store.replaceTrackerItems(source, res.items, [...keep], todayPkt, account);
        }
      }

      // One card a workspace for the overdue and due-today items assigned to the operator.
      const byWorkspace = new Map<string, TrackerItem[]>();
      for (const t of this.store.listTrackerItems()) {
        if (t.ownerBucket !== 'me' || !(t.isOverdue || t.isDueToday)) continue;
        const list = byWorkspace.get(t.workspace) ?? [];
        list.push(t);
        byWorkspace.set(t.workspace, list);
      }
      const trackerCards = [...byWorkspace].map(([ws, list]) => {
        const { trackerItemIds, ...content } = trackerTriageContent(list, nowIso);
        return {
          ...content,
          fingerprint: fingerprintAsk(`tracker:${ws}`, 'tracker_triage', todayPkt),
          kind: 'tracker_triage' as const,
          workspace: ws,
          basePriority: content.priority,
          status: 'open' as const,
          recommendedDefault: null,
          askMessageId: null,
          reversibleDefault: false,
          threadId: null,
          threadTitle: null,
          threadLink: null,
          sourceRef: `tracker:${ws}`,
          buriedTurns: 0,
          askCreatedAt: nowIso,
          snoozedUntil: null,
          resolvedAt: null,
          resolutionNote: null,
          appliedRuleIds: [],
          metadata: { trackerItemIds },
        };
      });

      // A tracker that could not be read keeps its own cards as they are, workspace by workspace. A
      // Plane outage says nothing about Linear's items, so a card holding only those still closes.
      const failedTrackerSources = new Map<string, Set<'linear' | 'plane'>>();
      const isRealTrackerError = (err: string | null) => Boolean(err && !/not configured/i.test(err));
      for (const [source, res] of reads) {
        if (!isRealTrackerError(res.error)) continue;
        const owners = this.config.workspaces
          .filter((w) => w.trackerSources.includes(source))
          .map((w) => w.id);
        for (const ws of owners.length > 0 ? owners : [classifyWorkspace(this.config, source, 'tracker')]) {
          failedTrackerSources.set(ws, (failedTrackerSources.get(ws) ?? new Set<'linear' | 'plane'>()).add(source));
        }
      }
      this.store.resolveStaleTrackerCards(
        new Set(trackerCards.map((c) => c.fingerprint)),
        failedTrackerSources,
        new Map(trackerCards.map((c) => [c.workspace, new Set(c.metadata.trackerItemIds)]))
      );

      // Today's cards keep the state the operator gave them and take their content from the store.
      const rules = this.store.listRules();
      for (const rawCard of trackerCards) {
        const evaluated = evaluateCardWithRules(rawCard, rules);
        this.store.upsertCard({
          ...rawCard,
          priority: evaluated.priority,
          score: evaluated.score,
          status: evaluated.status,
          resolutionNote: evaluated.status === 'hidden' ? 'suppressed_by_rule' : rawCard.resolutionNote,
          appliedRuleIds: evaluated.appliedRuleIds,
        });
      }
    });
    for (const [source, clock] of clocks) {
      if (clock) this.trackerIncompleteSince.set(source, clock);
      else this.trackerIncompleteSince.delete(source);
    }
    return keptRows;
  }

  private async readAccounts() {
    // A token vault that cannot be read leaves the trackers on their settings files, not the sync stopped.
    let linkedTrackers: ReturnType<LinkedAccountsProvider['trackerAccess']> = { linear: null, plane: null };
    try {
      await this.linkedAccounts?.refreshExpired?.();
      linkedTrackers = this.linkedAccounts?.trackerAccess() ?? linkedTrackers;
    } catch {
      // Keep the settings files only.
    }
    // Each tracker's account when its read starts, whatever key it reads with: a linked key or a
    // settings file. Every connect and Disconnect moves it on.
    const trackerGenerations: Partial<Record<'linear' | 'plane', number>> = {};
    for (const source of ['linear', 'plane'] as const) {
      try {
        const generation = this.linkedAccounts?.generation(source);
        if (generation !== undefined) trackerGenerations[source] = generation;
      } catch {
        // No check without a connector store.
      }
    }
    // Whether each read uses the linked key, decided once with the keys it starts with. A Disconnect
    // during the read changes what the settings file says, not which key this read sent.
    const keyInUse = (source: 'linear' | 'plane') => {
      try {
        return linkedTrackerKeyInUse(this.config, source, linkedTrackers[source]);
      } catch {
        return false;
      }
    };
    const linkedKeyInUse = { linear: keyInUse('linear'), plane: keyInUse('plane') };
    const [linearRes, planeRes, linkedRes] = await Promise.all([
      collectLinearTrackers(this.config, linkedTrackers.linear),
      collectPlaneTrackers(this.config, linkedTrackers.plane),
      this.linkedAccounts?.collect(this.config).catch(() => null) ?? Promise.resolve(null),
    ]);
    return { linearRes, planeRes, linkedRes, linkedTrackers, trackerGenerations, linkedKeyInUse };
  }

  private async runSyncPass(notifyPush: boolean, cached: boolean): Promise<DashboardSnapshot> {
    // Only account I/O can overlap the fast watcher. Join it before taking any T3
    // snapshot, so the full pass cannot overwrite a newer ask with an older read.
    this.readingAccounts = true;
    this.alertDuringAccountReads = notifyPush;
    const accounts = this.readAccounts().finally(() => {
      this.readingAccounts = false;
      this.alertDuringAccountReads = false;
    });
    // T3 asks and their phone alerts do not wait for Linear, Plane or a linked account: T3 is read
    // again and again while those reads are out, as the fast watcher does with the dashboard open,
    // and each new ask alerts at once. A watcher pass already running does the same job.
    let accountsDone = false;
    const accountsSettled = accounts.then(() => { accountsDone = true; }, () => { accountsDone = true; });
    const early = (async () => {
      // Account reads that answer quickly leave T3 to the pass, so it is read once, not twice.
      await Promise.race([accountsSettled, new Promise((resolve) => setTimeout(resolve, EARLY_T3_DELAY_MS).unref?.())]);
      // A sync a person asked for reads T3 again on its first read; the reads after it follow the fingerprint.
      let fresh = !cached;
      while (!accountsDone && !this.closing) {
        try {
          // The read alerts its own new asks, see alertDuringAccountReads.
          await (this.fastInFlight ?? this.syncT3Fast({ fresh }));
          fresh = false;
        } catch (err) {
          console.warn('[sync] T3 read during account reads failed:', err);
        }
        // Without a change signature every read is a full one, so it reads once and leaves the rest
        // to the pass.
        if (getT3DbChangeSignature(this.config) === null) return;
        await Promise.race([accountsSettled, new Promise((resolve) => setTimeout(resolve, EARLY_T3_READ_MS).unref?.())]);
      }
    })();
    const accountReads = await accounts;
    await early;
    if (this.fastInFlight) {
      try {
        await this.fastInFlight;
      } catch {
        // ignore fast pass error before running full sync
      }
    }
    if (this.closing) return this.buildSnapshot();
    // The fingerprint is read before anything else, so a change made during the reads shows next time.
    const mark = await this.readT3Mark();
    if (this.closing) return this.buildSnapshot();
    const reusing = cached && this.t3Kept.holds(mark);
    if (reusing) this.t3ViewMayLag = true;
    else this.t3Kept.start(mark);
    try {
      return await withT3KeptReads(this.t3Kept, () => this.runSyncPassReads(notifyPush, accountReads, reusing));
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
  private readT3Mark(): Promise<string | null> {
    this.lastReaderKey = readerProfileKey(this.config);
    return readT3ChangeMark(this.config, this.t3WatchedRows());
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
      if (this.inFlight && !this.readingAccounts) {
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
   * Reads T3 again, past the fingerprint and anything kept, before something is sent on what the
   * inbox shows, so a draft or ask replaced in T3 is not sent. It reads when what the inbox shows may
   * lag T3: a tick skipped on the fingerprint or a sync reused kept answers since the last full read,
   * or the database changed since. Otherwise the last read was a full one of T3 as it is now. Without
   * the reader nothing is kept. Fails when the read fails, so the caller sends nothing.
   */
  async readT3BeforeSend(
    threadId: string,
    sourceMessageId?: string | null
  ): Promise<{ ok: true } | { ok: false; changed?: boolean; error: string }> {
    if (!t3HistoryAvailable(this.config)) return { ok: true };
    const sig = getT3DbChangeSignature(this.config);
    // The reader reads the same database file the signature stats, so with the reader there is a signature.
    const changedSinceRead = sig !== null && this.lastT3DbSignature !== null && sig !== this.lastT3DbSignature;
    if (!this.t3ViewMayLag && !changedSinceRead && !this.fastInFlight && !this.inFlight) return { ok: true };
    for (let attempt = 0; attempt < 3 && !this.closing; attempt += 1) {
      if (this.inFlight && !this.readingAccounts) await this.inFlight.catch(() => undefined);
      if (this.fastInFlight) await this.fastInFlight.catch(() => undefined);
      const result = await this.syncT3Fast({ force: true });
      if (!result.ran) continue;
      if (result.readError) return { ok: false, error: result.readError };
      if (result.unreadThreadIds?.has(threadId)) return { ok: false, error: 'The thread could not be read in full' };
      if (result.scannedThreadIds?.has(threadId)) return { ok: true };
      // The pass reads the most recently active threads. For one past them, the draft stands only if
      // its message is still there and nothing came after it.
      const superseded = sourceMessageId
        ? await t3DraftSourceSuperseded(this.config, threadId, sourceMessageId)
        : null;
      if (superseded === false) return { ok: true };
      return superseded === true
        ? { ok: false, changed: true, error: 'The draft has a later message in T3' }
        : { ok: false, error: 'The thread was not read' };
    }
    return { ok: false, error: 'T3 could not be read' };
  }

  /** The rest of a full pass, with its T3 reads answered from what is kept where that holds. */
  private async runSyncPassReads(
    notifyPush: boolean,
    accountReads: Awaited<ReturnType<SyncEngine['readAccounts']>>,
    reusedKeptReads = false
  ): Promise<DashboardSnapshot> {
    let { linearRes, planeRes, linkedRes, linkedTrackers, trackerGenerations, linkedKeyInUse } = accountReads;
    const todayPkt = getTodayPkt();
    this.store.remapRetiredWorkspaces(this.config, todayPkt);
    this.settledDuringSync.clear();
    const prevActiveRuns = new Map(this.activeRunsByThread);
    const beforeT3 = this.captureT3StateFingerprints();
    const prevDbSig = this.lastT3DbSignature;
    const preReadDbSig = getT3DbChangeSignature(this.config);
    const dispatchedReplies = this.store.getRecentDispatchedReplies(14);
    const initialDispatchIds = new Set<string>();
    for (const list of dispatchedReplies.values()) {
      for (const r of list) initialDispatchIds.add(r.id);
    }
    const runtime = await collectT3RuntimeRequests(this.config);
    const autoReconcileEnabled = isAutomationTaskEnabled(this.store, 'reconcile_cards');
    const locallyClosed = this.collectLocallyClosedT3Asks();
    const preCollectRules = this.store.listRules();
    const manualPriorityByFingerprint = this.collectManualPriorityOverrides();
    const storedOpenCardsByFingerprint = this.collectStoredOpenCardsForCap();
    const t3Res = await collectFromT3(
      this.config, dispatchedReplies, new Set(runtime.cards.map((card) => card.threadId)),
      this.listOpenOrParkedT3ThreadIds(),
      {
        reconcileCards: autoReconcileEnabled,
        locallyClosedAskKeys: locallyClosed.locallyClosedAskKeys,
        locallyClosedCardsByFingerprint: locallyClosed.locallyClosedCardsByFingerprint,
        rules: preCollectRules,
        manualPriorityByFingerprint,
        storedOpenCardsByFingerprint,
      }
    );
    // A server that closed while T3 was read keeps what it had: the read may have been stopped.
    if (this.closing) return this.buildSnapshot();
    const dbChanged = prevDbSig !== null && preReadDbSig !== null && prevDbSig !== preReadDbSig;
    if (!t3Res.t3Error && preReadDbSig !== null) {
      this.lastT3DbSignature = preReadDbSig;
    }
    // A read that failed keeps nothing, so the next pass reads everything.
    if (t3Res.t3Error || runtime.error) this.t3Kept.reset();
    else if (!reusedKeptReads && !t3Res.metadataUnavailable) this.t3ViewMayLag = false;
    if (t3Res.t3Error) {
      // Without the reader nothing here reads T3 history, so there is no partial coverage to report.
      if (t3HistoryAvailable(this.config)) this.store.setMeta('t3_coverage', JSON.stringify(t3Res.coverage));
      else this.store.deleteMeta('t3_coverage');
    }
    const healthRes = await collectHealthAndUsage(this.config, t3Res.providerRuns24h, this.adapters);
    const vaultCommsRes = this.adapters.vault.collectComms();
    const vaultComms = vaultCommsRes.items;
    const whatsappComms = this.whatsapp?.collect().items ?? [];
    // A tracker that refused a linked account's key waits for a new sign-in, as the other linked
    // accounts do, so the dead key is not sent again on every pass. Its one sign-in card is the
    // linked account's, so the tracker's own health stays quiet. A refusal of a key the user replaced
    // during the read files nothing.
    const refusedLinked = new Set<'linear' | 'plane'>();
    for (const [source, res] of [['linear', linearRes], ['plane', planeRes]] as const) {
      if (!res.error || !/\bHTTP 40[13]\b/.test(res.error)) continue;
      try {
        if (linkedKeyInUse[source] &&
            this.linkedAccounts?.reportRefused(source, linkedTrackers[source]?.generation)) {
          refusedLinked.add(source);
        }
      } catch {
        // The alert waits for the next pass.
      }
    }
    const linkedGeneration = (id: string) => this.linkedAccounts?.generation(id) ?? 0;

    const extraHealth: HealthCheck[] = [];
    const extraAlertCards: Omit<InboxCard, 'id' | 'updatedAt'>[] = [];
    const nowIso = new Date().toISOString();
    const nowTickMs = Date.now();
    const defaultAlertWs = fallbackWorkspaceId(this.config);

    const makeConnectorAlert = (
      id: string,
      title: string,
      summary: string,
      ask: string,
      sender: string
    ): Omit<InboxCard, 'id' | 'updatedAt'> => ({
      fingerprint: fingerprintAsk('health', 'connector_alert', id),
      kind: 'connector_alert',
      workspace: defaultAlertWs,
      priority: 'urgent',
      basePriority: 'urgent',
      score: 114,
      status: 'open',
      title,
      summary,
      body: `${summary}\n\nOpen Health to inspect and repair this connector.`,
      recommendedDefault: null,
      defaultDeadlinePkt: null,
      dueAt: null,
      askMessageId: null,
      reversibleDefault: false,
      items: [
        {
          ask,
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: null,
          deadlineAt: null,
        },
      ],
      threadId: null,
      threadTitle: null,
      threadLink: null,
      sourceRef: `health:${id}`,
      sender,
      channel: 'Connector Monitor',
      buriedTurns: 0,
      askCreatedAt: nowIso,
      snoozedUntil: null,
      resolvedAt: null,
      resolutionNote: null,
      appliedRuleIds: [],
      metadata: { checkId: id },
    });

    // A missing row can mean collection failed. Only explicit successful probes retire prior alerts.
    const reportRecovery = (id: string, name: string, category: HealthCheck['category']) => {
      if (!this.store.getCardById('auto-health:' + id)) return;
      extraHealth.push({
        id, category, name, state: 'ok', summary: 'Read succeeded.', detail: null,
        repairHint: null, lastCheckedAt: nowIso, lastSuccessAt: nowIso,
      });
    };
    // Absence from a bounded message scan is never proof of settlement.
    const inactive = await findInactiveThreadIds(this.config, [
      ...this.store.listOpenT3ThreadIds(), ...runtime.cards.map((card) => card.threadId),
    ]);
    for (const threadId of inactive.settled) this.settledDuringSync.add(threadId);
    this.store.pruneCardsForThreadIds(inactive.settled, 'settled_in_t3');
    if (!t3Res.t3Error) this.store.pruneCardsForThreadIds(inactive.nonUser);
    // Without the history reader there is nothing to repair: T3 is read through its own interface.
    const historyReader = t3HistoryAvailable(this.config);
    if (runtime.error && historyReader) {
      extraHealth.push({
        id: 't3:runtime-requests', category: 't3', name: 'T3 requests', state: 'degraded',
        summary: runtime.error, detail: null, repairHint: 'Check the T3 history reader.',
        lastCheckedAt: nowIso, lastSuccessAt: null,
      });
    } else if (!runtime.error) {
      reportRecovery('t3:runtime-requests', 'T3 requests', 't3');
      this.retryRequestLookup(await resolveFinishedRuntimeRequests(this.config, this.store, runtime.activeRuntimeRequestIds));
    }

    if (t3Res.t3Error && historyReader) {
      extraHealth.push({
        id: 't3:history-reader',
        category: 'connector',
        name: 'T3 History Connector',
        state: 'broken',
        summary: `T3 read failed: ${t3Res.t3Error.slice(0, 140)}`,
        detail: null,
        repairHint: 'Check t3-history CLI and local T3 database availability.',
        lastCheckedAt: nowIso,
        lastSuccessAt: null,
      });
      extraAlertCards.push(
        makeConnectorAlert(
          't3:history-reader',
          'Connector broken: T3 History',
          `T3 read failed: ${t3Res.t3Error.slice(0, 140)}`,
          'Check t3-history CLI and local T3 database availability',
          'T3 History'
        )
      );
    } else if (!t3Res.t3Error) {
      reportRecovery('t3:history-reader', 'T3 History Connector', 'connector');
    }
    // The T3 on this computer is another profile than this inbox's: nothing local is read or done.
    if (t3ProfileState(this.config) === 'mismatch') {
      extraHealth.push({
        id: 't3:profile', category: 't3', name: 'T3 profile', state: 'broken',
        summary: t3ProfileMismatch(this.config.t3BoundEnvironmentId!), detail: null,
        repairHint: 'Start T3 on the profile this data folder belongs to, or start with a fresh data folder.',
        lastCheckedAt: nowIso, lastSuccessAt: null,
      });
    } else reportRecovery('t3:profile', 'T3 profile', 't3');

    const evaluateTrackerHealth = (
      id: string,
      name: string,
      error: string | null,
      okSummary: string,
      repairHint: string
    ) => {
      // A refused linked key already has its sign-in card. A second alert would only repeat it. A
      // read for an account that changed says nothing about the tracker, so its row stays as it was.
      const source = id.replace(/^connector:/, '') as 'linear' | 'plane';
      if (changedTrackers.has(source)) return;
      if (error && refusedLinked.has(source)) {
        this.trackerFailureSince.delete(id);
        return;
      }
      if (!error) {
        this.trackerFailureSince.delete(id);
        extraHealth.push({
          id,
          category: 'connector',
          name,
          state: 'ok',
          summary: okSummary,
          detail: null,
          repairHint: null,
          lastCheckedAt: nowIso,
          lastSuccessAt: nowIso,
        });
        return;
      }
      if (/not configured/i.test(error)) {
        // An optional tracker nobody set up is a choice, not a fault: no Health row, no warning.
        // Settings, Connectors offers it.
        this.trackerFailureSince.delete(id);
        return;
      }
      const isPartialWarning = /\bpartial\b/i.test(error);
      const firstFail = this.trackerFailureSince.get(id) ?? nowTickMs;
      this.trackerFailureSince.set(id, firstFail);
      const isBroken =
        isTrackerAuthError(error) ||
        (!isPartialWarning && nowTickMs - firstFail >= TRACKER_PERSISTENT_FAILURE_MS);
      extraHealth.push({
        id,
        category: 'connector',
        name,
        state: isBroken ? 'broken' : 'degraded',
        summary: error,
        detail: null,
        repairHint,
        lastCheckedAt: nowIso,
        lastSuccessAt: null,
      });
      if (isBroken) {
        extraAlertCards.push(
          makeConnectorAlert(
            id,
            `Connector broken: ${name}`,
            error,
            `Repair or re-authenticate ${name}`,
            name
          )
        );
      }
    };

    // An account disconnected or linked again since its read started: nothing it read is kept.
    if (linkedRes) dropChangedAccounts(linkedRes, linkedGeneration);
    const trackerReads = { linear: linearRes, plane: planeRes };
    const changedTrackers = new Set<'linear' | 'plane'>();
    for (const source of ['linear', 'plane'] as const) {
      const started = trackerGenerations[source];
      if (started === undefined || linkedGeneration(source) === started) continue;
      refusedLinked.delete(source);
      changedTrackers.add(source);
      // An error keeps the tracker's cards as they were. Its Health row stays as it was too.
      trackerReads[source] = {
        items: [],
        error: `${connectorName(source)} was disconnected or connected again during the read. The next pass reads it as it is now.`,
      };
    }
    [linearRes, planeRes] = [trackerReads.linear, trackerReads.plane];
    for (const source of refusedLinked) {
      const summary = refusedSummary(source);
      extraHealth.push(linkedHealthCheck(source, 'broken', summary, nowIso));
      extraAlertCards.push(signInAlertCard(source, summary, defaultAlertWs, nowIso));
      linkedRes?.signInConnectorIds.add(source);
      // The check after the last wait drops this card too if the account changes by then.
      const generation = linkedTrackers[source]?.generation;
      if (generation !== undefined) linkedRes?.generations.set(source, generation);
    }

    if (linkedRes) {
      extraHealth.push(...linkedRes.health);
      extraAlertCards.push(...linkedRes.alertCards);
    } else if (this.linkedAccounts) {
      extraHealth.push({
        id: 'linked:collection', category: 'connector', name: 'Linked accounts', state: 'degraded',
        summary: 'Could not read linked accounts. Existing cards stay open.', detail: null,
        repairHint: 'Check your connections in Settings.', lastCheckedAt: nowIso, lastSuccessAt: null,
      });
    }

    const keptRows = this.publishTrackers([['linear', linearRes], ['plane', planeRes]], nowIso, todayPkt);
    // Issues Linear sent incomplete keep their last good rows. Health says so, as a partial read that
    // turns ok on the next complete one and never counts as a failure.
    const linearKept = (keptRows.get('linear') ?? 0) > 0;
    const linearPartial = !linearRes.error && (linearKept || Boolean(linearRes.incomplete));
    evaluateTrackerHealth(
      'connector:linear',
      'Linear Tracker',
      linearRes.error ?? (linearKept
        ? `Linear read partial: ${linearRes.items.length} open issues synced, and some it sent incomplete keep their last good rows until Linear sends them whole`
        : linearPartial
          ? `Linear read partial: ${linearRes.items.length} open issues synced, and some it sent incomplete were left out`
          : null),
      `${linearRes.items.length} open issues synced`,
      'Verify Linear API key configuration in local runtime settings.'
    );
    // A partial read is not a failure, so it starts no clock toward a broken alert.
    if (linearPartial) this.trackerFailureSince.delete('connector:linear');

    evaluateTrackerHealth(
      'connector:plane',
      'Plane Tracker',
      planeRes.error,
      `${planeRes.items.length} open work items synced`,
      'Verify Plane API key and workspace slug in local runtime settings.'
    );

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
        os.hostname(),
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
        !(
          h.id.startsWith('sub-auth:') &&
          ignoredStaleSignedOutNames.has(h.id.slice('sub-auth:'.length))
        )
    );
    const freshHealthIds = new Set(freshHealth.map((h) => h.id));
    const preservePrefixes = healthRes.preserveHealthPrefixes ?? [];
    const preservedHealth = storedHealth.filter((h) => {
      if (freshHealthIds.has(h.id)) return false;
      if (!linkedRes && this.linkedAccounts && h.id.startsWith('linked:')) return true;
      // An account that changed during the read keeps its row until a read of the new one.
      if (linkedRes?.changedConnectorIds.has(h.id.replace(/^linked:/, ''))) return true;
      if (changedTrackers.has(h.id.replace(/^connector:/, '') as 'linear' | 'plane')) return true;
      if (preservePrefixes.some((prefix) => h.id.startsWith(prefix))) return true;
      if (h.id.startsWith('sub-auth:') && retainedSignedOutNames.has(h.id.slice('sub-auth:'.length))) {
        return true;
      }
      return false;
    });
    const mergedHealth = [...freshHealth, ...preservedHealth];
    const preservedSubAuthSources = Array.from(retainedSignedOutNames).map((name) => `health:sub-auth:${name}`);
    this.store.replaceHealthChecks(mergedHealth);
    this.store.replaceSubscriptions(mergedSubs);
    const refreshedEvalByThread = await this.reconcileT3AnsweredAndDrafts(t3Res, initialDispatchIds);
    // Checked again after the last wait: an account changed during it keeps its cards as they were.
    if (linkedRes) {
      const changed = dropChangedAccounts(linkedRes, linkedGeneration);
      for (let i = extraAlertCards.length - 1; i >= 0; i--) {
        if (changed.has(String(extraAlertCards[i].metadata.checkId ?? '').replace(/^linked:/, ''))) extraAlertCards.splice(i, 1);
      }
      // Cards an earlier version kept under ids without the site become these items' cards first.
      this.store.adoptLegacyLinkedCards(linkedRes.legacyFingerprints);
    }

    // Upsert comms (vault inbound + T3 outbound drafts) and retire superseded hourly snapshots & drafts
    // WhatsApp was read before the waits above: keep only chats the user still allows now.
    const allowedWhatsappComms = this.whatsapp?.keepChosen(whatsappComms) ?? [];
    for (const c of [...vaultComms, ...allowedWhatsappComms, ...t3Res.draftComms]) {
      this.store.upsertCommsItem(c);
    }
    if (vaultCommsRes.scannedOk) {
      this.store.pruneSupersededVaultSnapshots(vaultComms, vaultCommsRes.supersededFiles);
      // Rows the scan no longer reaches keep the state an older build gave them. Apply the same
      // attention rules to what is stored so only a waiting person keeps the Comms badge lit.
      this.store.reclassifyStoredVaultComms(new Set(vaultComms.map((c) => c.id)), (item) =>
        classifyStoredCommsItem(item, this.config.operatorNames,
          this.config.workspaces.find((ws) => ws.id === item.workspace)?.teamMemberNames)
      );
    }
    if (!t3Res.t3Error) {
      this.store.retireSupersededThreadDrafts(
        t3Res.draftComms,
        t3Res.latestDoneAtByThread
      );
    }

    // Resolve stale connector alerts, skipping sources that failed to read. The trackers' triage
    // cards were brought in line with their items when those were filed, before the wait on T3.
    const autoHealthTriageEnabled = isAutomationTaskEnabled(this.store, 'triage_degraded_health');
    if (autoHealthTriageEnabled) {
      resolveRecoveredHealth(this.store);
      for (const excludedCheckId of clearedExcludedVaultCheckIds) {
        const excludedCard = this.store.getCardById(`auto-health:${excludedCheckId}`);
        if (excludedCard && excludedCard.status === 'open') {
          this.store.updateCardStatus(excludedCard.id, 'done', {
            resolutionNote: 'recovered_automatically',
          });
        }
      }
    }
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
    if (autoHealthTriageEnabled) {
      this.store.resolveStaleConnectorAlerts(
        activeConnectorFingerprints,
        [...healthRes.failedSourcePrefixes, ...preservedSubAuthSources]
      );
    }

    // Wake up snoozed cards whose snooze deadline passed BEFORE rule re-evaluation
    const nowMs = Date.now();
    for (const snoozed of this.store.listCards('snoozed')) {
      if (
        snoozed.snoozedUntil &&
        Number.isFinite(Date.parse(snoozed.snoozedUntil)) &&
        Date.parse(snoozed.snoozedUntil) <= nowMs
      ) {
        this.store.updateCardStatus(snoozed.id, 'open');
      }
    }

    // Read fresh preference rules AFTER slow async collectors complete so mid-sync rule edits are never undone
    const rules = this.store.listRules();
    this.reconcileSettlements(t3Res);
    const activeRequests = runtime.cards.filter((card) => !this.settledDuringSync.has(card.threadId));
    this.liveRequests = new Map(activeRequests
      .filter((card) => card.metadata.t3RuntimeRequest.type === 'secret_request')
      .map((card) => [card.fingerprint, card]));
    if (linkedRes?.comms) {
      const current = new Set(linkedRes.comms.map(item => item.id));
      for (const item of this.store.listComms()) {
        if (!item.linkedReply || item.state !== 'needs_reply' || current.has(item.id)) continue;
        const id = item.linkedReply.connectorId;
        const scanned = linkedRes.scanned?.get(id);
        if (linkedRes.settledConnectorIds.has(id) || scanned?.includes(item.conversationKey ?? '') || scanned?.includes(item.id)) {
          const card = this.store.getCardByFingerprint(item.id);
          if (card && (card.status === 'open' || card.status === 'snoozed')) {
            this.store.updateCardStatus(card.id, 'done', { resolutionNote: 'cleared_at_source' });
          }
          this.store.updateCommsState(item.id, 'waiting');
        }
      }
      for (const item of linkedRes.comms) this.store.upsertCommsItem(item);
      // An archived message, or a reply sent during this read, stays closed on the next poll.
      linkedRes.cards = linkedRes.cards.filter(card => typeof card.metadata.commsId !== 'string' ||
        this.store.getCommsById(card.metadata.commsId)?.state === 'needs_reply');
    }
    const candidateCards = [
      ...t3Res.cards.filter((c) => !c.threadId || !this.settledDuringSync.has(c.threadId)),
      ...activeRequests.map(runtimeCardForStorage), ...allAlertCards, ...(linkedRes?.cards ?? []),
    ];

    for (const rawCard of candidateCards) {
      this.reopenIfCappedByPerThreadLimit(rawCard);
      const evaluated = evaluateCardWithRules(rawCard, rules);
      this.store.upsertCard({
        ...rawCard,
        priority: evaluated.priority,
        score: evaluated.score,
        status: evaluated.status,
        resolutionNote: evaluated.status === 'hidden' ? 'suppressed_by_rule' : rawCard.resolutionNote,
        appliedRuleIds: evaluated.appliedRuleIds,
      });
    }
    if (linkedRes) {
      // A failure before these writes must leave the reader at its previous page.
      linkedRes.afterStored?.();
      this.store.resolveStaleLinkedItems(
        linkedRes.seenFingerprints,
        linkedRes.settledConnectorIds,
        linkedRes.settledScopes
      );
      // An older version filed a refused linked Linear or Plane key as the tracker's own alert. Once
      // the linked account's sign-in card stands for it, that alert closes, unless the tracker is
      // itself broken this pass. It can open again if the tracker breaks later.
      for (const source of ['linear', 'plane'] as const) {
        // Only while automatic health triage runs, as every other auto-health close here. The note
        // lets it open again if the tracker itself breaks later.
        if (!autoHealthTriageEnabled || !linkedRes.signInConnectorIds.has(source)) continue;
        if (mergedHealth.some((h) => h.id === `connector:${source}` && h.state !== 'ok')) continue;
        const old = this.store.getCardById(`auto-health:connector:${source}`);
        if (old && (old.status === 'open' || old.status === 'snoozed')) {
          this.store.updateCardStatus(old.id, 'done', { resolutionNote: 'recovered_automatically' });
        }
      }
      // A sign-in card closes once its account works again or is disconnected.
      for (const card of [...this.store.listCards('open'), ...this.store.listCards('snoozed')]) {
        const id = /^auto-health:linked:(.+)$/.exec(card.id)?.[1];
        if (id && !linkedRes.signInConnectorIds.has(id) && !linkedRes.changedConnectorIds.has(id)) {
          this.store.updateCardStatus(card.id, 'done', { resolutionNote: 'recovered_automatically' });
        }
      }
    }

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

    // Reconcile per-thread 10-card cap, T3 coverage, and workstreams against actual persisted
    // open cards so overflow trims cleanly, omission counts stay honest, and suppressed cards
    // never stick a workstream open.
    const cappedByThread = this.reconcilePerThreadOpenCap(t3Res, rules);
    this.reconcileT3Coverage(t3Res, cappedByThread);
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

    this.store.pruneOldResolvedCards(30);
    this.lastSyncedAt = nowIso;
    this.store.setMeta('last_synced_at', nowIso);
    const snapshot = this.emitSnapshot();
    if (changedThreadIds.length > 0 || dbChanged) {
      this.emitTimelineUpdated({
        threadIds: changedThreadIds,
        dbChanged,
        updatedAt: nowIso,
      });
    }
    return snapshot;
  }

  reapplyRules(): DashboardSnapshot {
    const rules = this.store.listRules();
    for (const card of this.store.listCards()) {
      if (card.status === 'done' && card.resolutionNote !== 'capped_by_per_thread_limit') continue;
      const isCapped = card.status === 'done' && card.resolutionNote === 'capped_by_per_thread_limit';
      const evaluated = evaluateCardWithRules(
        {
          ...card,
          priority: card.basePriority,
          status:
            isCapped || (card.status === 'hidden' && card.resolutionNote === 'suppressed_by_rule')
              ? 'open'
              : card.status,
        },
        rules
      );
      const keepManual = Boolean(card.manualPriorityOverride) && evaluated.appliedRuleIds.length === 0;
      this.store.updateCardPriorityAndScore(
        card.id,
        keepManual ? card.priority : evaluated.priority,
        keepManual ? card.score : evaluated.score,
        evaluated.appliedRuleIds,
        keepManual
      );
      if (!isCapped && evaluated.status !== card.status) {
        this.store.updateCardStatus(card.id, evaluated.status, {
          resolutionNote: evaluated.status === 'hidden' ? 'suppressed_by_rule' : null,
        });
      }
    }
    this.store.reconcileWorkstreamsFromOpenCards();
    return this.emitSnapshot();
  }

  /**
   * What the app shows. Hidden contexts are left out here and nowhere earlier, so collectors,
   * automation and the stored rows treat them like any other.
   */
  buildSnapshot({ includeHidden = false } = {}): DashboardSnapshot {
    const contextVisibility = this.contexts.getState();
    const hiddenIds = includeHidden ? [] : contextVisibility.hiddenWorkspaceIds;
    const hidden = new Set(hiddenIds);
    const workspaces = this.config.workspaces.filter((ws) => !isWorkspaceHidden(ws.id, hidden));
    const shownCards = filterCardsForView(
      this.store.listSnapshotCards(60, hiddenIds), hidden, workspaces[0]?.id
    );
    // Tell the client which items the decide endpoint treats as sensitive, with the same rule.
    const cards = shownCards.map((card) => {
      const hydrated = ensureRuntimeRequestMetadata(withLiveRequest(card, this.liveRequests));
      return hydrated.items.length === 0
        ? hydrated
        : {
            ...hydrated,
            items: hydrated.items.map((item) => ({
              ...item,
              sensitive: isDecisionItemSensitive(item),
            })),
          };
    });
    const workstreams = filterItemsByVisibleWorkspaces(this.store.listWorkstreams(), hidden);
    const projects = filterItemsByVisibleWorkspaces(this.store.listProjects(), hidden);
    const comms = this.store.listComms(hiddenIds);
    const health = this.store.listHealthChecks();
    const subscriptions = this.store.listSubscriptions();
    const trackers = filterItemsByVisibleWorkspaces(this.store.listTrackerItems(), hidden);
    const rules = this.store.listRules().filter((r) => !r.workspace || !isWorkspaceHidden(r.workspace, hidden));
    const recentAudit = this.store.listRecentAudit(30, hiddenIds);

    const openCards = cards.filter((c) => c.status === 'open');
    const dueTrackerMe = trackers.filter(
      (t) => t.ownerBucket === 'me' && (t.isOverdue || t.isDueToday)
    ).length;
    const waitingOnOthers =
      workstreams.reduce((sum, w) => sum + w.waitingOnOthersCount, 0) +
      trackers.filter((t) => t.ownerBucket === 'others').length;

    const healthIssues = health.filter(isActionableHealthIssue).length;
    const commsActionableByWorkspace = Object.fromEntries(
      Object.entries(this.store.countActionableCommsByWorkspace()).filter(([id]) => !isWorkspaceHidden(id, hidden))
    );

    const coverage = this.store.getMeta('t3_coverage');
    // A hidden context's runs stay out too: their thread and run IDs would name its work.
    const workspaceOf = this.threadWorkspaces();
    const activeRunsByThread = Object.fromEntries(
      [...this.activeRunsByThread].filter(([threadId]) => !hidden.size || !isWorkspaceHidden(workspaceOf(threadId) ?? '', hidden))
    );
    const snapshot: DashboardSnapshot = {
      ...(coverage ? { t3Coverage: JSON.parse(coverage) } : {}),
      activeRunsByThread,
      syncedAt: this.lastSyncedAt,
      snapshotSeq: ++this.snapshotSeq,
      serverBootId: this.serverBootId,
      hostName: os.hostname(),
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
      health,
      subscriptions,
      trackers,
      rules,
      recentAudit,
      pushStatus: {
        enabled: Boolean(this.push.getPublicKey()),
        subscriptionCount: this.store.listPushSubscriptions().length,
        vapidPublicKey: this.push.getPublicKey(),
        quietHoursPkt: this.config.quietHoursPkt,
      },
      voiceStatus: this.adapters.voice.getStatus(),
    };
    return this.environmentFeed?.(snapshot, hidden) ?? snapshot;
  }
}
