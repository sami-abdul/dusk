import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { act, Children, createElement, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { CommandPalette } from '@/components/CommandPalette';
import { HealthView } from '@/components/HealthView';
import {
  buildCommsChat,
  classifyCommsRevisionError,
  clearAllCommsRequestIds,
  clearCommsRequestId,
  clearUncertainCommsRevision,
  commsRevisionRequestStorageKey,
  commsUncertainRevisionStorageKey,
  CommsView,
  executeCommsRevisionRequest,
  pruneStaleUncertainCommsRevisions,
  readOrCreateCommsRequestId,
  readUncertainCommsRevision,
  type UncertainCommsRevision,
} from '@/components/CommsView';
import {
  buildExpectedCardStates,
  executeBatchUndoWithToast,
  findReplacementCard,
  handleInboxQueueNavigationKey,
  InboxView,
  runChunkedBatchRestore,
  syncQueueRowAfterKeyboardStep,
} from '@/components/InboxView';
import {
  buildWorkstreamLaunchPayload,
  clearNewWorkstreamDraft,
  clearPendingWorkstreamLaunch,
  isWorkstreamLaunchInFlight,
  NEW_WORKSTREAM_PENDING_LAUNCH_KEY,
  NewWorkstreamModal,
  readNewWorkstreamDraft,
  readPendingWorkstreamLaunch,
  resetNewWorkstreamLaunchTrackerForTest,
  writeNewWorkstreamDraft,
} from '@/components/NewWorkstreamModal';
import {
  clearSettleT3Notices,
  getSettleT3Notice,
  settleWorkstreamWithFeedback,
  WorkstreamsView,
} from '@/components/WorkstreamsView';
import {
  buildExpectedReplyItems,
  clearAllSentHistory,
  shouldKeepCardOpenOnReply,
  useCardReply,
  type CardReplyState,
} from '@/components/composer/useCardReply';
import { PromptComposer } from '@/components/composer/PromptComposer';
import {
  clearAllCardOutboxes,
  createQueuedMessageItem,
  formatQueueErrorMessage,
  getCardEditingItemId,
  getCardOutboxItems,
  isCardOutboxPaused,
  markQueueItemFailed,
  markQueueItemSending,
  markQueueItemSent,
  nextDispatchableItem,
  resetOutboxMemoryForTest,
  setCardOutboxItems,
  updateQueueItemInPlace,
  useMessageQueue,
  type MessageQueueState,
  type QueueDispatchPayload,
} from '@/components/composer/useMessageQueue';
import { OptimisticChatRows } from '@/components/chat/OptimisticChatRows';
import { ChatThread } from '@/components/chat/ChatThread';
import { withReplyContext } from '../../../../server/src/services/reply-context';
import {
  applyReviewLatestToDraft,
  buildRowModels,
  buildSelections,
  choicesFor,
  decisionContextCard,
  draftStorageKey as decisionDraftStorageKey,
  emptyDraft,
  hasMultipleDecisionAsksInPlay,
  isRowDraftStale,
  parseStoredDraft,
  reconcileDecisionDraftAfterConflict,
  rowDraftStaleReason,
  selectSafeDefaults,
} from '@/components/decision/logic';
import { DecisionPanel } from '@/components/decision/DecisionPanel';
import { useDecisionDraft } from '@/components/decision/useDecisionDraft';
import {
  buildCardStatusGuard,
  buildUndoCardStatusGuard,
  CardDetail,
} from '@/components/inbox/CardDetail';
import { parseT3RuntimeRequest, SecretRequestBanner } from '@/components/inbox/SecretRequestBanner';
import {
  clearThreadTimelineCache,
  createThreadTimelineController,
} from '@/components/inbox/useThreadTimeline';
import { PendingModalOverlay, ViewSkeleton } from '@/components/LoadingSkeleton';
import { toast } from '@/components/liquid-glass/glass-toast';
import { CopyAction } from '@/components/rich/CopyAction';
import { ImageGallery } from '@/components/rich/ImageCard';
import { RichContent } from '@/components/rich/RichContent';
import {
  ApiError,
  api,
  assertMutationResult,
  assertSnapshotResult,
  type CardStateSnapshot,
  isValidDashboardSnapshot,
} from '@/lib/api';
import { pr11Api } from '@/lib/pr11-api';
import {
  canAutoReloadOnChunkError,
  CHUNK_RELOAD_CARD_STORAGE_KEY,
  CHUNK_RELOAD_STORAGE_KEY,
  consumeChunkReloadCardId,
  createRetryableLazy,
  hasUnsentWork,
  installChunkPreloadRecovery,
  peekChunkReloadCardId,
  persistChunkReloadCardId,
  registerUnsentWorkGuard,
  resolveRetryModuleUrl,
  setActiveChunkRecoveryCardId,
  subscribeBlockedChunkReload,
  tryGuardedChunkReload,
} from '@/lib/chunk-recovery';
import {
  clearAllScopedDrafts,
  computeNativeQuestionsHash,
  getNativeUserInputQuestionsHash,
  hasUnsentComposerInput,
  preserveRetiredWorkspaceDrafts,
  readScopedDraft,
  scopedDraftKey,
  sha256Hex,
  simpleTextHash,
  subscribeDraftMigrations,
  writeCardDraft,
  writeScopedDraft,
} from '@/lib/draft-store';
import {
  installShortcutGuard,
  isShortcutSuppressedAfterInvoluntaryBlur,
  notifyEditableContainerUnmounting,
  resetShortcutGuardForTest,
} from '@/lib/shortcut-guard';
import { FluidProvider } from '@/lib/fluid-provider';
import {
  type EventSourceLike,
  SSE_HEARTBEAT_WATCHDOG_MS,
  startManagedSseStream,
} from '@/lib/live-events';
import type {
  CommsItem,
  DashboardSnapshot,
  InboxCard,
  SubscriptionStatus,
  Workstream,
} from '@/lib/types';
import {
  formatDueChip,
  getNearestDueMs,
  getRemainingDecisionItems,
  getUrgencyLevel,
  sortBlockedWorkstreams,
  sortOpenCards,
} from '@/lib/urgency';

function installSessionStorage() {
  const entries = new Map<string, string>();
  const sessionStorage = {
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  };
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {},
    sessionStorage,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  return { entries, sessionStorage };
}

function makeCard(overrides: Partial<InboxCard> = {}): InboxCard {
  return {
    id: overrides.id ?? 'card-1',
    fingerprint: overrides.fingerprint ?? 'fp-1',
    kind: overrides.kind ?? 'decision',
    workspace: overrides.workspace ?? 'ws-alpha',
    priority: overrides.priority ?? 'normal',
    basePriority: overrides.basePriority ?? 'normal',
    score: overrides.score ?? 50,
    status: overrides.status ?? 'open',
    title: overrides.title ?? 'Alpha: Select color palette for demo banner',
    summary: overrides.summary ?? 'Select Red or Blue for the synthetic demo banner.',
    body: overrides.body ?? 'NEEDS YOU\nNeeds operator: Select Red or Blue for the demo banner.',
    recommendedDefault: overrides.recommendedDefault ?? null,
    defaultDeadlinePkt: overrides.defaultDeadlinePkt ?? null,
    dueAt: overrides.dueAt ?? null,
    askMessageId: overrides.askMessageId !== undefined ? overrides.askMessageId : 'ask-1',
    reversibleDefault: overrides.reversibleDefault ?? false,
    items: overrides.items ?? [],
    threadId: overrides.threadId !== undefined ? overrides.threadId : 'th-1',
    threadTitle: overrides.threadTitle ?? 'Alpha Release Pipeline',
    threadLink: overrides.threadLink ?? 't3-thread://v2/local/th-1',
    sourceRef: overrides.sourceRef ?? 't3:th-1',
    sender: overrides.sender ?? 'Alpha',
    channel: overrides.channel ?? 'T3 Thread',
    buriedTurns: overrides.buriedTurns ?? 0,
    askCreatedAt: overrides.askCreatedAt ?? '2026-12-20T02:00:00.000Z',
    snoozedUntil: overrides.snoozedUntil ?? null,
    resolvedAt: overrides.resolvedAt ?? null,
    resolutionNote: overrides.resolutionNote ?? null,
    appliedRuleIds: overrides.appliedRuleIds ?? [],
    metadata: overrides.metadata ?? {},
    updatedAt: overrides.updatedAt ?? '2026-12-20T02:00:00.000Z',
  };
}

function makeWorkstream(overrides: Partial<Workstream> = {}): Workstream {
  return {
    id: overrides.id ?? 'ws_th-1',
    workspace: overrides.workspace ?? 'ws-alpha',
    title: overrides.title ?? 'Alpha Stream',
    threadId: overrides.threadId ?? 'th-1',
    threadLink: overrides.threadLink ?? 't3-thread://v2/local/th-1',
    status: overrides.status ?? 'needs_you',
    activeProvider: overrides.activeProvider ?? 'codex',
    activeModel: overrides.activeModel ?? 'gpt-5',
    lane: overrides.lane ?? 'min',
    blockedOnMeCount: overrides.blockedOnMeCount ?? 1,
    waitingOnOthersCount: overrides.waitingOnOthersCount ?? 0,
    runningWorkersCount: overrides.runningWorkersCount ?? 0,
    itemCount: overrides.itemCount ?? 3,
    compactionRisk: overrides.compactionRisk ?? false,
    openPrs: overrides.openPrs ?? [],
    blockedOnMeSummary: overrides.blockedOnMeSummary ?? ['Approve next step'],
    waitingOnOthersSummary: overrides.waitingOnOthersSummary ?? [],
    runningSummary: overrides.runningSummary ?? [],
    lastActivityAt: overrides.lastActivityAt ?? '2026-12-20T02:00:00.000Z',
  };
}

function makeComms(overrides: Partial<CommsItem> = {}): CommsItem {
  return {
    id: overrides.id ?? 'comm-draft-1',
    workspace: overrides.workspace ?? 'ws-alpha',
    channel: overrides.channel ?? 'Email',
    direction: overrides.direction ?? 'outbound_draft',
    state: overrides.state ?? 'pending_review',
    contact: overrides.contact ?? 'Partner Alpha',
    subject: overrides.subject ?? 'Quarterly schedule confirmation',
    preview: overrides.preview ?? 'Confirming the synthetic schedule for next week.',
    fullText: overrides.fullText ?? 'Hi Partner Alpha, confirming the synthetic schedule for next week.',
    ...(overrides.messages !== undefined ? { messages: overrides.messages } : {}),
    ...(overrides.waitReason !== undefined ? { waitReason: overrides.waitReason } : {}),
    ...(overrides.sourceMessageId !== undefined ? { sourceMessageId: overrides.sourceMessageId } : {}),
    sourceFile: overrides.sourceFile ?? null,
    threadId: overrides.threadId ?? 'th-comms-1',
    threadLink: overrides.threadLink ?? 't3-thread://v2/local/th-comms-1',
    createdAt: overrides.createdAt ?? '2026-12-20T01:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-20T02:00:00.000Z',
  };
}

function makeSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    ...(overrides.t3Coverage !== undefined ? { t3Coverage: overrides.t3Coverage } : {}),
    syncedAt: overrides.syncedAt ?? '2026-12-20T05:00:00.000Z',
    hostName: overrides.hostName ?? 'synthetic-host',
    tailscaleUrl: overrides.tailscaleUrl ?? 'https://synthetic.example.invalid',
    workspaces: overrides.workspaces ?? [
      { id: 'ws-alpha', label: 'Alpha Workspace' },
      { id: 'ws-beta', label: 'Beta Workspace' },
    ],
    counts: overrides.counts ?? {
      needsYou: 1,
      urgent: 0,
      buried: 0,
      brokenHealth: 0,
      healthIssues: 0,
      pendingDrafts: 0,
      dueTrackerMe: 0,
      waitingOnOthers: 0,
    },
    cards: overrides.cards ?? [makeCard()],
    workstreams: overrides.workstreams ?? [makeWorkstream()],
    projects: overrides.projects ?? [
      {
        id: 'proj-alpha',
        title: 'Alpha Project',
        workspace: 'ws-alpha',
        defaultProvider: null,
        defaultModel: null,
      },
    ],
    comms: overrides.comms ?? [makeComms()],
    health: overrides.health ?? [],
    subscriptions: overrides.subscriptions ?? [],
    trackers: overrides.trackers ?? [],
    rules: overrides.rules ?? [],
    recentAudit: overrides.recentAudit ?? [],
    pushStatus: overrides.pushStatus ?? {
      enabled: false,
      subscriptionCount: 0,
      vapidPublicKey: null,
      quietHoursPkt: { start: 23, end: 8 },
    },
    voiceStatus: overrides.voiceStatus ?? {
      available: false,
      model: 'none',
    },
  };
}

afterEach(() => {
  clearAllScopedDrafts();
  clearAllCommsRequestIds();
  clearAllCardOutboxes();
  clearAllSentHistory();
  clearSettleT3Notices();
  clearThreadTimelineCache();
  resetNewWorkstreamLaunchTrackerForTest();
  resetShortcutGuardForTest();
  setActiveChunkRecoveryCardId(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PR #12 Round 1 — Fix 1: Deep snapshot validation & null-safe urgency parsing', () => {
  it('rejects malformed nested card items (such as items: [null]) and malformed collection rows', () => {
    const valid = makeSnapshot({
      cards: [
        makeCard({
          items: [
            {
              ask: 'Approve staging cutover',
              defaultAction: 'Use default window',
              reversible: true,
              deadlinePkt: '18:00 PKT',
              deadlineAt: '2026-12-20T13:00:00.000Z',
            },
          ],
        }),
      ],
    });
    expect(isValidDashboardSnapshot(valid)).toBe(true);

    const invalidCases: unknown[] = [
      { ...valid, cards: [{ ...valid.cards[0], items: [null] }] },
      { ...valid, cards: [{ ...valid.cards[0], items: [undefined] }] },
      { ...valid, cards: [{ ...valid.cards[0], items: [{}] }] },
      { ...valid, cards: [{ ...valid.cards[0], items: [{ ask: 42 }] }] },
      { ...valid, cards: [{ ...valid.cards[0], items: [valid.cards[0].items[0], null] }] },
      { ...valid, cards: [{ ...valid.cards[0], id: 99 }] },
      { ...valid, workstreams: [null] },
      { ...valid, workstreams: [{ ...valid.workstreams[0], id: null }] },
      { ...valid, workstreams: [{ ...valid.workstreams[0], openPrs: [null] }] },
      { ...valid, comms: [null] },
      { ...valid, comms: [{ ...valid.comms[0], id: 123 }] },
      { ...valid, comms: [{ ...valid.comms[0], messages: [null] }] },
      { ...valid, workspaces: [null] },
      { ...valid, workspaces: [{ label: 'Missing id' }] },
    ];

    for (const malformed of invalidCases) {
      expect(isValidDashboardSnapshot(malformed)).toBe(false);
      expect(() => assertSnapshotResult(malformed)).toThrow(/Incomplete or malformed snapshot/i);
      expect(() => assertMutationResult({ ok: true, snapshot: malformed })).toThrow(
        /Incomplete or malformed response/i
      );
    }
  });

  it('guards against null and malformed elements inside card.items in urgency helpers', () => {
    const nowMs = Date.parse('2026-12-20T05:00:00.000Z');
    const validItem = {
      ask: 'Choose color',
      defaultAction: 'Red',
      reversible: true,
      deadlinePkt: '12:00 PKT',
      deadlineAt: '2026-12-20T07:00:00.000Z',
    };
    const corruptCard = makeCard({
      id: 'corrupt-1',
      dueAt: '2026-12-20T09:00:00.000Z',
      items: [null, undefined, 'bad', validItem] as unknown as InboxCard['items'],
    });
    const onlyNullItemsCard = makeCard({
      id: 'corrupt-2',
      dueAt: '2026-12-20T08:00:00.000Z',
      items: [null, null] as unknown as InboxCard['items'],
    });

    expect(getRemainingDecisionItems(corruptCard)).toEqual([validItem]);
    expect(getNearestDueMs(corruptCard, nowMs)).toBe(Date.parse('2026-12-20T07:00:00.000Z'));
    expect(formatDueChip(corruptCard, nowMs).label).toBe('Due Today 12:00 PKT');
    expect(getUrgencyLevel(corruptCard, nowMs)).toBe('high');

    expect(getRemainingDecisionItems(onlyNullItemsCard)).toEqual([]);
    expect(getNearestDueMs(onlyNullItemsCard, nowMs)).toBeNull();
    expect(formatDueChip(onlyNullItemsCard, nowMs).label).toBe('No deadline');

    expect(sortOpenCards([onlyNullItemsCard, corruptCard], nowMs).map((c) => c.id)).toEqual([
      'corrupt-1',
      'corrupt-2',
    ]);
  });
});

describe('PR #12 Round 1 — Fix 2: Chunk preload recovery preserves unsent New Workstream prompts', () => {
  it('blocks vite:preloadError auto-reload when a New Workstream prompt or title or uncertain launch exists and restores prompt across reload', () => {
    const { entries } = installSessionStorage();
    const target = new EventTarget();
    const reload = vi.fn();
    const blockedListener = vi.fn();
    const cleanupPreload = installChunkPreloadRecovery(target, { reload });
    const cleanupBlocked = subscribeBlockedChunkReload(blockedListener);

    try {
      // 1. Persisted New Workstream modal draft blocks auto-reload (both vite:preloadError and ChunkErrorBoundary)
      writeNewWorkstreamDraft({
        projectId: 'proj-alpha',
        title: 'Synthetic rollout task',
        message: 'Verify the synthetic staging plan without discarding this draft.',
        useWorktree: false,
        worktreeRef: 'main',
        branchName: '',
        uncertainLaunch: null,
      });

      expect(hasUnsentWork()).toBe(true);
      expect(canAutoReloadOnChunkError()).toBe(false);

      const preloadEvent = new Event('vite:preloadError', { cancelable: true });
      target.dispatchEvent(preloadEvent);
      expect(reload).not.toHaveBeenCalled();
      expect(preloadEvent.defaultPrevented).toBe(false);
      expect(entries.has(CHUNK_RELOAD_STORAGE_KEY)).toBe(false);
      expect(blockedListener).toHaveBeenCalledTimes(1);

      vi.spyOn(console, 'error').mockImplementation(() => {});
      const boundary = new ChunkErrorBoundary({
        children: null,
        label: 'Workstreams',
        onGuardedReload: () => {
          reload();
          return true;
        },
      });
      boundary.setState = vi.fn();
      boundary.componentDidCatch(new Error('Failed to fetch dynamically imported module'), {
        componentStack: '',
      });
      expect(reload).not.toHaveBeenCalled();

      // 2. Rendering NewWorkstreamModal restores the persisted prompt & title across reloads
      const restored = readNewWorkstreamDraft();
      expect(restored?.message).toBe(
        'Verify the synthetic staging plan without discarding this draft.'
      );
      const modalHtml = renderToStaticMarkup(
        <NewWorkstreamModal
          open={true}
          onClose={() => {}}
          snapshot={makeSnapshot()}
          workspaceFilter="all"
          onSnapshot={() => {}}
        />
      );
      expect(modalHtml).toContain('Synthetic rollout task');
      expect(modalHtml).toContain(
        'Verify the synthetic staging plan without discarding this draft.'
      );

      // 3. Registered guard callback alone blocks auto-reload even if sessionStorage draft is empty
      clearNewWorkstreamDraft();
      expect(canAutoReloadOnChunkError()).toBe(true);

      let modalDirty = true;
      const unregister = registerUnsentWorkGuard(() => modalDirty);
      expect(hasUnsentWork()).toBe(true);
      expect(canAutoReloadOnChunkError()).toBe(false);

      const preloadWithGuard = new Event('vite:preloadError', { cancelable: true });
      target.dispatchEvent(preloadWithGuard);
      expect(reload).not.toHaveBeenCalled();
      expect(preloadWithGuard.defaultPrevented).toBe(false);
      expect(blockedListener).toHaveBeenCalledTimes(2);

      // 4. Clearing guard and draft restores one-shot guarded reload
      modalDirty = false;
      unregister();
      expect(canAutoReloadOnChunkError()).toBe(true);

      const preloadAfterClear = new Event('vite:preloadError', { cancelable: true });
      target.dispatchEvent(preloadAfterClear);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(preloadAfterClear.defaultPrevented).toBe(true);
      expect(entries.has(CHUNK_RELOAD_STORAGE_KEY)).toBe(true);
    } finally {
      cleanupPreload();
      cleanupBlocked();
    }
  });
});

describe('PR #12 Round 1 — Fix 3: Workspace migration preserves native T3 input drafts', () => {
  it('migrates ci.edit.<oldWs>::<cardId>::t3-user-input::<requestId> even when requestId differs from turnItemId', () => {
    installSessionStorage();
    const migratedDestinations: string[] = [];
    const unsubscribe = subscribeDraftMigrations((dest) => migratedDestinations.push(dest));

    try {
      const runtimeReqRaw = {
        type: 'user_input_request',
        turnItemId: 'turn-item-11',
        requestId: 'req-different-99',
        questionsHash: 'qhash-v1',
        title: 'Choose synthetic backend',
        questions: [
          {
            id: 'q-engine',
            question: 'Which backend should be used?',
            options: [
              { value: 'alpha', label: 'Alpha Engine' },
              { value: 'beta', label: 'Beta Engine' },
            ],
            allowCustom: true,
          },
        ],
      };

      const oldCard = makeCard({
        id: 'card-native-1',
        workspace: 'ws-retired',
        threadId: 'th-native-1',
        metadata: { t3RuntimeRequest: runtimeReqRaw },
      });
      const movedCard = { ...oldCard, workspace: 'ws-alpha' };

      // Also ensure an unrelated card whose id happens to be "card-draft" does not steal another card's card-draft key
      const unrelatedCard = makeCard({
        id: 'card-other',
        workspace: 'ws-retired',
        threadId: 'th-other',
      });
      const trickyIdCard = makeCard({
        id: 'card-draft',
        workspace: 'ws-retired',
        threadId: 'th-tricky',
      });

      const previous = makeSnapshot({
        workspaces: [
          { id: 'ws-retired', label: 'Retired Workspace' },
          { id: 'ws-beta', label: 'Beta Workspace' },
        ],
        cards: [oldCard, trickyIdCard, unrelatedCard],
      });
      const next = makeSnapshot({
        workspaces: [
          { id: 'ws-alpha', label: 'Alpha Workspace' },
          { id: 'ws-beta', label: 'Beta Workspace' },
        ],
        cards: [
          movedCard,
          { ...trickyIdCard, workspace: 'ws-alpha' },
          { ...unrelatedCard, workspace: 'ws-beta' },
        ],
      });

      const oldKey = scopedDraftKey('ws-retired::card-native-1', 't3-user-input', 'req-different-99');
      const newKey = scopedDraftKey('ws-alpha::card-native-1', 't3-user-input', 'req-different-99');
      const draftPayload = JSON.stringify({
        selected: { 'q-engine': ['beta'] },
        custom: { 'q-engine': 'Prefer Beta with synthetic retry policy' },
      });
      writeScopedDraft(oldKey, draftPayload, 'qhash-v1');
      // Another card's card-draft key in retired workspace
      writeScopedDraft(scopedDraftKey('ws-retired', 'card-draft', 'card-other'), 'Other draft', 'h1');

      preserveRetiredWorkspaceDrafts(previous, next);

      expect(readScopedDraft(oldKey, 'qhash-v1')).toBeNull();
      expect(readScopedDraft(newKey, 'qhash-v1')).toEqual({
        value: draftPayload,
        sourceChanged: false,
      });
      expect(migratedDestinations).toContain(newKey);
      // Other card's card-draft migrated only to ws-beta, never stolen by card id "card-draft"
      expect(readScopedDraft(scopedDraftKey('ws-beta', 'card-draft', 'card-other'), 'h1')?.value).toBe(
        'Other draft'
      );
      expect(readScopedDraft(scopedDraftKey('ws-alpha', 'card-draft', 'card-other'), 'h1')).toBeNull();

      // SecretRequestBanner renders the migrated custom answer and selection under the new workspace scope
      const parsedReq = parseT3RuntimeRequest(movedCard.metadata);
      expect(parsedReq?.kind).toBe('user_input_request');
      const bannerHtml = renderToStaticMarkup(
        <SecretRequestBanner
          request={parsedReq!}
          scopeKey="ws-alpha::card-native-1"
          threadLink={movedCard.threadLink}
        />
      );
      expect(bannerHtml).toContain('Prefer Beta with synthetic retry policy');
      expect(bannerHtml).toContain('aria-checked="true"');
    } finally {
      unsubscribe();
    }
  });
});

describe('PR #12 Round 1 — Fix 4: Comms revision uncertain failure handling', () => {
  it('shows uncertain warning copy, blocks blind Enter re-dispatch, and preserves clientRequestId across retries', async () => {
    installSessionStorage();
    const warningSpy = vi.spyOn(toast, 'warning').mockReturnValue('warn-id');
    const errorSpy = vi.spyOn(toast, 'error').mockReturnValue('err-id');
    const successSpy = vi.spyOn(toast, 'success').mockReturnValue('ok-id');

    expect(classifyCommsRevisionError(new TypeError('Failed to fetch'))).toMatchObject({
      uncertain: true,
      definitePreDispatchFailure: false,
    });
    expect(classifyCommsRevisionError(new ApiError('Bad Gateway', 502, false, false))).toMatchObject({
      uncertain: true,
      definitePreDispatchFailure: false,
    });
    expect(classifyCommsRevisionError(new ApiError('Gateway Timeout', 504, false, false))).toMatchObject({
      uncertain: true,
      definitePreDispatchFailure: false,
    });
    expect(classifyCommsRevisionError(new ApiError('Already dispatched', 409, true, false))).toMatchObject({
      uncertain: true,
      duplicateConflict: true,
      definitePreDispatchFailure: false,
    });
    expect(
      classifyCommsRevisionError(new ApiError('Storage read-only', 503, true, true))
    ).toMatchObject({
      uncertain: false,
      definitePreDispatchFailure: true,
    });

    const item = makeComms();
    const confirmMock = vi.fn(
      async (
        _id: string,
        _action: 'approved_sent' | 'archive' | 'request_revision',
        _note?: string,
        _opts?: { clientRequestId?: string }
      ): Promise<{ ok: boolean; snapshot: DashboardSnapshot }> => {
        throw new TypeError('Failed to fetch');
      }
    );

    // 1. Initial revision fails with Failed to fetch -> uncertain warning, NOT definite error
    const first = await executeCommsRevisionRequest({
      item,
      note: 'Shorten paragraph two',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof import('@/lib/api').api.confirmComms,
    });
    expect(first.outcome).toBe('uncertain');
    expect(first.clientRequestId).toBeTruthy();
    expect(first.uncertainRevision?.clientRequestId).toBe(first.clientRequestId);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warningSpy).toHaveBeenCalledWith(
      'Revision request outcome is uncertain',
      expect.objectContaining({
        description: expect.stringMatching(/may already have reached T3.*check the thread/i),
      })
    );

    // 2. Pressing Enter again without editing must NOT blindly re-dispatch or mint a new clientRequestId
    const enterAgain = await executeCommsRevisionRequest({
      item,
      note: 'Shorten paragraph two',
      currentUncertain: first.uncertainRevision as UncertainCommsRevision,
      allowRetry: false,
      confirmComms: confirmMock as unknown as typeof import('@/lib/api').api.confirmComms,
    });
    expect(enterAgain.outcome).toBe('blocked_uncertain');
    expect(confirmMock).toHaveBeenCalledTimes(1);

    // 3. Explicit retry reuses the EXACT same clientRequestId (tested across 504 -> 409 -> success)
    confirmMock.mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false));
    const retry504 = await executeCommsRevisionRequest({
      item,
      note: 'Shorten paragraph two',
      currentUncertain: first.uncertainRevision as UncertainCommsRevision,
      allowRetry: true,
      overrideClientRequestId: first.uncertainRevision!.clientRequestId,
      confirmComms: confirmMock as unknown as typeof import('@/lib/api').api.confirmComms,
    });
    expect(retry504.outcome).toBe('uncertain');
    expect(retry504.clientRequestId).toBe(first.clientRequestId);
    expect(errorSpy).not.toHaveBeenCalled();

    confirmMock.mockRejectedValueOnce(
      new ApiError('This comms action was already dispatched.', 409, true, false)
    );
    const retry409 = await executeCommsRevisionRequest({
      item,
      note: 'Shorten paragraph two',
      currentUncertain: retry504.uncertainRevision as UncertainCommsRevision,
      allowRetry: true,
      overrideClientRequestId: retry504.uncertainRevision!.clientRequestId,
      confirmComms: confirmMock as unknown as typeof import('@/lib/api').api.confirmComms,
    });
    expect(retry409.outcome).toBe('uncertain');
    expect(retry409.uncertainRevision?.duplicateConflict).toBe(true);
    expect(retry409.clientRequestId).toBe(first.clientRequestId);
    expect(errorSpy).not.toHaveBeenCalled();

    // 4. Editing to a genuinely new revision request gets a fresh clientRequestId
    const newSnap = makeSnapshot();
    confirmMock.mockResolvedValueOnce({ ok: true, snapshot: newSnap });
    const edited = await executeCommsRevisionRequest({
      item,
      note: 'Make the tone warmer and include Friday',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof import('@/lib/api').api.confirmComms,
    });
    expect(edited.outcome).toBe('sent');
    expect(edited.clientRequestId).not.toBe(first.clientRequestId);
    expect(successSpy).toHaveBeenCalledWith('Revision request sent to thread');

    // Verify exact ID sequence from actual call arguments: first, retry504, retry409 all identical; edited is fresh
    const calledIds = confirmMock.mock.calls.map((call) => call[3]?.clientRequestId);
    expect(calledIds[0]).toBe(first.clientRequestId);
    expect(calledIds[1]).toBe(first.clientRequestId);
    expect(calledIds[2]).toBe(first.clientRequestId);
    expect(calledIds[3]).toBeTruthy();
    expect(calledIds[3]).not.toBe(first.clientRequestId);

    // 5. Definite dispatchFailedBeforeDelivery === true resets clientRequestId and shows definite error
    const bodyHash = sha256Hex(item.fullText);
    const definiteKey = commsRevisionRequestStorageKey(item.id, bodyHash, 'Definite failure note');
    confirmMock.mockRejectedValueOnce(
      new ApiError('T3 unavailable before dispatch', 503, true, true)
    );
    const definite = await executeCommsRevisionRequest({
      item,
      note: 'Definite failure note',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof import('@/lib/api').api.confirmComms,
    });
    expect(definite.outcome).toBe('failed');
    expect(errorSpy).toHaveBeenCalledWith('Revision request failed', {
      description: 'T3 unavailable before dispatch',
    });
    const freshAfterDefinite = readOrCreateCommsRequestId(definiteKey, 'rev');
    expect(freshAfterDefinite).not.toBe(definite.clientRequestId);
    clearCommsRequestId(definiteKey);
  });
});

describe('PR #12 Round 1 — Fix 5: Synchronize list focus and nearest scroll on j/k navigation', () => {
  interface MockRow {
    id: string;
    scrollIntoView: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    getAttribute: (name: string) => string | null;
    closest: (selector: string) => MockRow | object | null;
    click: ReturnType<typeof vi.fn>;
  }

  function buildMockQueueDom(ids: string[]) {
    let activeEl: unknown = null;
    const queueAside = { tagName: 'ASIDE' };
    const rows: MockRow[] = ids.map((id) => {
      const row: MockRow = {
        id,
        scrollIntoView: vi.fn(),
        focus: vi.fn(() => {
          activeEl = row;
        }),
        getAttribute: (name: string) => (name === 'data-card-id' ? id : null),
        closest: (selector: string) => {
          if (selector.includes('[data-queue-row]')) return row;
          if (selector.includes('[data-inbox-queue]')) return queueAside;
          return null;
        },
        click: vi.fn(),
      };
      return row;
    });
    const container = {
      querySelectorAll: (selector: string) => (selector === '[data-queue-row]' ? rows : []),
    } as unknown as ParentNode;

    vi.stubGlobal('document', {
      get activeElement() {
        return activeEl;
      },
      set activeElement(v: unknown) {
        activeEl = v;
      },
    });
    return {
      rows,
      container,
      getActive: () => activeEl,
      setActive: (el: unknown) => {
        activeEl = el;
      },
    };
  }

  it('scrolls newly selected row with block nearest, syncs focus so Enter stays on target row, wraps cleanly, and ignores typing fields', () => {
    const cards = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
    const dom = buildMockQueueDom(['c1', 'c2', 'c3']);
    let activeCardId = 'c1';
    dom.setActive(dom.rows[0]);

    const press = (key: string, target: EventTarget | null = dom.getActive() as EventTarget) => {
      const preventDefault = vi.fn();
      const result = handleInboxQueueNavigationKey({
        event: {
          key,
          defaultPrevented: false,
          target,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          isComposing: false,
          preventDefault,
        },
        cards,
        activeCardId,
        selectMode: false,
        container: dom.container,
        onSelectCard: (id) => {
          activeCardId = id;
        },
      });
      return { ...result, preventDefault };
    };

    // Step c1 -> c2 via 'j'
    const step1 = press('j');
    expect(step1.selectedId).toBe('c2');
    expect(step1.preventDefault).toHaveBeenCalledOnce();
    expect(dom.rows[1].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(dom.rows[1].focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(dom.getActive()).toBe(dom.rows[1]);
    // Simulating Enter activates document.activeElement, which is now row c2 (NOT c1!)
    expect((dom.getActive() as MockRow).id).toBe('c2');

    // Step c2 -> c3 -> wrap to c1 via 'j'
    expect(press('j').selectedId).toBe('c3');
    expect(dom.getActive()).toBe(dom.rows[2]);
    expect(press('j').selectedId).toBe('c1');
    expect(dom.rows[0].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(dom.rows[0].focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(dom.getActive()).toBe(dom.rows[0]);

    // Wrap c1 -> c3 via 'k'
    expect(press('k').selectedId).toBe('c3');
    expect(dom.rows[2].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(dom.rows[2].focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(dom.getActive()).toBe(dom.rows[2]);

    // Typing 'j'/'k' in input, textarea, select, or contentEditable must NOT navigate or steal focus
    const mockInput = {
      tagName: 'INPUT',
      isContentEditable: false,
      closest: (sel: string) =>
        sel.includes('input') || sel.includes('[data-inbox-queue]') ? {} : null,
    };
    const mockTextarea = {
      tagName: 'TEXTAREA',
      isContentEditable: false,
      closest: (sel: string) => (sel.includes('textarea') ? {} : null),
    };
    const mockEditable = {
      tagName: 'DIV',
      isContentEditable: true,
      closest: (sel: string) => (sel.includes('contenteditable') ? {} : null),
    };

    for (const typingEl of [mockInput, mockTextarea, mockEditable]) {
      dom.setActive(typingEl);
      dom.rows[0].focus.mockClear();
      const typedJ = press('j', typingEl as unknown as EventTarget);
      const typedK = press('k', typingEl as unknown as EventTarget);
      expect(typedJ.selectedId).toBeNull();
      expect(typedK.selectedId).toBeNull();
      expect(typedJ.preventDefault).not.toHaveBeenCalled();
      expect(typedK.preventDefault).not.toHaveBeenCalled();
      expect(activeCardId).toBe('c3');

      // Direct sync helper also refuses to steal focus from typing targets
      syncQueueRowAfterKeyboardStep('c1', dom.container);
      expect(dom.rows[0].focus).not.toHaveBeenCalled();
      expect(dom.getActive()).toBe(typingEl);
    }
  });
});

describe('PR #12 Round 1 — Fix 6: Responsive CardDetail header & short-viewport layout', () => {
  it('renders a flex-wrapping header with protected title/meta width, compact pre-xl action labels, and short-viewport scroll guards', () => {
    const snap = makeSnapshot();
    const card = makeCard({
      title: 'Very Long Synthetic Engineering Project Workspace Source Name That Must Remain Readable',
      threadTitle: 'Very Long Synthetic Engineering Project Workspace Source Name',
      items: Array.from({ length: 4 }, (_, idx) => ({
        ask: `Synthetic decision item ${idx + 1}`,
        defaultAction: 'Use default',
        hasDefault: true,
        reversible: true,
        deadlinePkt: null,
      })),
    });

    const html = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={card}
          snapshot={snap}
          nowMs={Date.parse(snap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={2}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );

    // Header uses responsive flex-wrap + items-center + gap-y-1.5 + min-h-12 instead of rigid single-row h-12 clipping
    expect(html).toMatch(/<header[^>]*data-card-header[^>]*min-h-12[^>]*flex-wrap[^>]*items-center[^>]*gap-y-1\.5/);
    expect(html).not.toMatch(/<header[^>]*data-card-header[^>]*[\s"]h-12[\s"]/);

    // Title/meta block guarantees min-w-[160px] flex-1 so source & context never collapse
    expect(html).toMatch(/data-card-title-block[^>]*min-w-\[160px\][^>]*flex-1/);
    expect(html).toContain('data-card-source');
    expect(html).toContain('data-card-context');

    // Toolbar labels collapse to icon-only below xl (1280px) so 768/1024/1040/1100/390/360/320 have ample room
    expect(html).toContain('xl:inline">Done<');
    expect(html).toContain('xl:inline">Snooze<');
    expect(html).toContain('xl:inline">Priority<');
    expect(html).toContain('xl:inline">Hide<');
    expect(html).not.toContain('md:inline">Done<');

    // Short-viewport landscape layout prevents chat from collapsing to 28px or overlapping Decisions heading
    expect(html).toMatch(/data-card-body[^>]*\[@media\(max-height:500px\)\]:overflow-y-auto/);
    expect(html).toContain('[@media(max-height:500px)]:min-h-[120px]');
    expect(html).toMatch(/data-detail-dock[^>]*max-h-\[min\(60dvh,500px\)\][^>]*\[@media\(max-height:500px\)\]:max-h-none/);
    expect(html).toMatch(/data-card-body.*aria-label="Conversation".*data-detail-dock.*data-decision-panel/s);
  });
});

describe('PR #12 Round 1 — Fix 7: Workstreams Blocked on you deadline ordering & due badges', () => {
  it('orders Blocked on you identically to Needs you (overdue -> now -> future -> undated, older-first) and renders matching due badges', () => {
    const nowMs = Date.parse('2026-12-20T05:00:00.000Z');
    const wsOverdueOlder = makeWorkstream({
      id: 'ws-overdue-2h',
      threadId: 'th-overdue-2h',
      title: 'Overdue Two Hours',
      status: 'needs_you',
      lastActivityAt: '2026-12-20T04:50:00.000Z',
    });
    const wsOverdueRecent = makeWorkstream({
      id: 'ws-overdue-30m',
      threadId: 'th-overdue-30m',
      title: 'Overdue Thirty Minutes',
      status: 'needs_you',
      lastActivityAt: '2026-12-20T04:55:00.000Z',
    });
    const wsNow = makeWorkstream({
      id: 'ws-now',
      threadId: 'th-now',
      title: 'Immediate Now Stream',
      status: 'needs_you',
      lastActivityAt: '2026-12-20T04:40:00.000Z',
    });
    const wsFuture = makeWorkstream({
      id: 'ws-future',
      threadId: 'th-future',
      title: 'Due Later Today Stream',
      status: 'needs_you',
      lastActivityAt: '2026-12-20T01:00:00.000Z',
    });
    const wsUndatedOld = makeWorkstream({
      id: 'ws-undated-old',
      threadId: 'th-undated-old',
      title: 'Undated Older Stream',
      status: 'needs_you',
      lastActivityAt: '2026-12-19T10:00:00.000Z',
    });
    const wsUndatedNew = makeWorkstream({
      id: 'ws-undated-new',
      threadId: 'th-undated-new',
      title: 'Undated Newer Stream',
      status: 'needs_you',
      lastActivityAt: '2026-12-20T04:00:00.000Z',
    });

    const cards = [
      makeCard({
        id: 'c-undated-new',
        threadId: 'th-undated-new',
        dueAt: null,
        askCreatedAt: '2026-12-20T04:00:00.000Z',
      }),
      makeCard({
        id: 'c-undated-old',
        threadId: 'th-undated-old',
        dueAt: null,
        askCreatedAt: '2026-12-19T10:00:00.000Z',
      }),
      makeCard({
        id: 'c-future',
        threadId: 'th-future',
        dueAt: '2026-12-20T08:00:00.000Z',
        askCreatedAt: '2026-12-20T01:00:00.000Z',
      }),
      makeCard({
        id: 'c-now',
        threadId: 'th-now',
        dueAt: null,
        defaultDeadlinePkt: 'Now',
        askCreatedAt: '2026-12-20T04:40:00.000Z',
      }),
      // Multi-card thread: earlier overdue card wins over later future card
      makeCard({
        id: 'c-overdue-2h-later',
        threadId: 'th-overdue-2h',
        dueAt: '2026-12-21T08:00:00.000Z',
      }),
      makeCard({
        id: 'c-overdue-2h',
        threadId: 'th-overdue-2h',
        dueAt: '2026-12-20T03:00:00.000Z',
      }),
      makeCard({
        id: 'c-overdue-30m',
        threadId: 'th-overdue-30m',
        dueAt: '2026-12-20T04:30:00.000Z',
      }),
    ];

    const shuffled = [
      wsUndatedNew,
      wsFuture,
      wsOverdueRecent,
      wsUndatedOld,
      wsNow,
      wsOverdueOlder,
    ];

    const ordered = sortBlockedWorkstreams(shuffled, cards, nowMs);
    expect(ordered.map((w) => w.id)).toEqual([
      'ws-overdue-2h',
      'ws-overdue-30m',
      'ws-now',
      'ws-future',
      'ws-undated-old',
      'ws-undated-new',
    ]);

    const html = renderToStaticMarkup(
      createElement(WorkstreamsView, {
        snapshot: makeSnapshot({
          syncedAt: '2026-12-20T05:00:00.000Z',
          workstreams: shuffled,
          cards,
        }),
        workspaceFilter: 'all',
        nowMs,
        onSnapshot: () => {},
        onJumpToCard: () => {},
        onSettle: () => {},
        settlingThreadIds: {},
      })
    );

    const renderedIds = [...html.matchAll(/data-workstream-id="([^"]+)"/g)].map((m) => m[1]);
    expect(renderedIds).toEqual([
      'ws-overdue-2h',
      'ws-overdue-30m',
      'ws-now',
      'ws-future',
      'ws-undated-old',
      'ws-undated-new',
    ]);

    expect(html.match(/data-workstream-deadline/g)).toHaveLength(6);
    expect(html).toContain('Overdue 2h');
    expect(html).toContain('Overdue 30m');
    expect(html).toContain('>Now<');
    expect(html).toContain('Due Today 13:00 PKT');
  });
});

describe('PR #12 Round 1 — Fix 8: Expanded single-ask deferral guards in useCardReply', () => {
  it('keeps single-ask decision cards open (markDone: false) for all deferral phrases while closing concrete answers', async () => {
    const decisionCard = { kind: 'decision' as const, items: [] };

    const mustKeepOpen = [
      'Please wait for my decision.',
      'Please wait for me.',
      'Hold this.',
      'Please defer.',
      'I am not sure.',
      'I need to consider this.',
      'I will let you know.',
      'Wait for my approval.',
      'I need to check with my team.',
      'Before I decide, explain the risks.',
      'Read only. Explain both options.',
      'Before we decide, show the tradeoffs.',
      'Just explain the options first.',
      'I have not made up my mind.',
      'Please explain both options.',
      'I will wait for your recommendation.',
    ];

    for (const phrase of mustKeepOpen) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, phrase), phrase).toBe(true);
    }

    const mustMarkDone = [
      'Go with Red.',
      'Use Red.',
      'Go with read-only.',
      'Use PostgreSQL.',
    ];

    for (const answer of mustMarkDone) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, answer), answer).toBe(false);
    }

    // Verify end-to-end through useCardReply's submit -> queue.enqueue markDone flag
    installSessionStorage();
    const fullCard = makeCard({
      id: 'card-deferral-test',
      askMessageId: 'ask-def-1',
      items: [
        {
          ask: 'Pick Red or Blue',
          defaultAction: 'Red',
          reversible: true,
          deadlinePkt: null,
        },
      ],
    });
    const enqueue = vi.fn();

    const submitText = async (noteText: string) => {
      writeCardDraft(
        `ci.draft.${fullCard.id}`,
        JSON.stringify({ askMessageId: fullCard.askMessageId, rows: {}, note: noteText, reopened: [] })
      );
      let reply!: CardReplyState;
      function Harness() {
        const decision = useDecisionDraft(fullCard);
        reply = useCardReply({
          card: fullCard,
          decision,
          onSnapshot: () => {},
          queue: { enqueue } as unknown as MessageQueueState,
        });
        return null;
      }
      renderToStaticMarkup(<Harness />);
      await reply.submit();
    };

    await submitText('Please wait for my decision.');
    expect(enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'Please wait for my decision.',
        markDone: false,
      })
    );

    await submitText('Before we decide, show the tradeoffs.');
    expect(enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'Before we decide, show the tradeoffs.',
        markDone: false,
      })
    );

    await submitText('Go with Red.');
    expect(enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'Go with Red.',
        markDone: true,
      })
    );

    await submitText('Use Red.');
    expect(enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'Use Red.',
        markDone: true,
      })
    );
  });
});

describe('PR #12 Round 1 Pass 2 — Opus & Peer QA hardening (items 1–6)', () => {
  it('1. wraps lazy rich renderers (CsvTable, HtmlPreview, Lightbox) in inline ChunkErrorBoundary with Reload recovery', () => {
    installSessionStorage();
    // Verify RichContent and ImageCard sources wrap every lazy renderer in inline ChunkErrorBoundary
    const richSrc = readFileSync(
      new URL('../../components/rich/RichContent.tsx', import.meta.url),
      'utf8'
    );
    const imageSrc = readFileSync(
      new URL('../../components/rich/ImageCard.tsx', import.meta.url),
      'utf8'
    );
    expect(richSrc).toMatch(/<ChunkErrorBoundary[^>]*inline[^>]*>[\s\S]*?<CsvTable\s+text=/);
    expect(richSrc).toMatch(/<ChunkErrorBoundary[^>]*inline[^>]*>[\s\S]*?<HtmlPreview\s+code=/);
    expect(richSrc).toMatch(/<ChunkErrorBoundary[^>]*inline[^>]*>[\s\S]*?<CsvTable\s+path=/);
    expect(richSrc).toMatch(/<ChunkErrorBoundary[^>]*inline[^>]*>[\s\S]*?<HtmlPreview\s+path=/);
    expect(imageSrc).toMatch(/<ChunkErrorBoundary[^>]*inline[^>]*>[\s\S]*?<Lightbox\b/);

    // Happy-path render still works cleanly
    const richHtml = renderToStaticMarkup(<RichContent content="Plain **bold** text" />);
    expect(richHtml).toContain('<strong>bold</strong>');
    const galleryHtml = renderToStaticMarkup(
      <ImageGallery images={[{ source: '/srv/shots/demo.png', alt: 'Demo' }]} />
    );
    expect(galleryHtml).toContain('data-image-gallery="1"');

    // When a lazy renderer chunk fails while a half-typed reply exists, inline ChunkErrorBoundary
    // never auto-reloads and renders a visible Reload button rather than blanking the app.
    writeCardDraft('ci.draft.card-1', JSON.stringify({ askMessageId: 'ask-1', note: 'Half-typed reply', rows: {}, reopened: [] }));
    expect(hasUnsentComposerInput()).toBe(true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const autoReloadSpy = vi.fn(() => true);
    const manualReloadSpy = vi.fn();
    const boundary = new ChunkErrorBoundary({
      inline: true,
      label: 'table preview',
      onGuardedReload: autoReloadSpy,
      onManualReload: manualReloadSpy,
      children: null,
    });
    const chunkErr = new Error('Failed to fetch dynamically imported module /assets/CsvTable-abc.js');
    boundary.state = {
      ...boundary.state,
      ...ChunkErrorBoundary.getDerivedStateFromError(chunkErr),
    };
    boundary.setState = vi.fn((patch) => {
      boundary.state = {
        ...boundary.state,
        ...(typeof patch === 'function' ? patch(boundary.state, boundary.props) : patch),
      };
    });
    boundary.componentDidCatch(chunkErr, { componentStack: '' });

    expect(autoReloadSpy).not.toHaveBeenCalled();
    const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(fallbackHtml).toContain('data-chunk-error-inline');
    expect(fallbackHtml).toContain('Could not open table preview');
    expect(fallbackHtml).toContain('data-chunk-reload');
    expect(fallbackHtml).toContain('Reload');
    expect(fallbackHtml).not.toContain('CsvTable-abc.js');
  });

  it('2. validates subscriptions[].providerId and id strictly in isValidDashboardSnapshot', () => {
    const validSub: SubscriptionStatus = {
      id: 'sub-alpha-1',
      name: 'Slot Alpha',
      provider: 'codex',
      providerId: 'codex-slot-alpha',
      state: 'can_serve',
      canServe: true,
      fiveHourPct: 12,
      sevenDayPct: 24,
      fiveHourResetsAt: null,
      sevenDayResetsAt: null,
      runs24h: 4,
      failedRuns24h: 0,
      routingOrder: 1,
      isLastResort: false,
      updatedAt: '2026-12-20T04:00:00.000Z',
    };
    const valid = makeSnapshot({ subscriptions: [validSub] });
    expect(isValidDashboardSnapshot(valid)).toBe(true);

    const missingProviderId = { ...validSub } as Record<string, unknown>;
    delete missingProviderId.providerId;
    const invalidSubSnapshots: unknown[] = [
      { ...valid, subscriptions: [null] },
      { ...valid, subscriptions: [missingProviderId] },
      { ...valid, subscriptions: [{ ...validSub, providerId: '' }] },
      { ...valid, subscriptions: [{ ...validSub, providerId: '   ' }] },
      { ...valid, subscriptions: [{ ...validSub, providerId: 123 }] },
      { ...valid, subscriptions: [{ ...validSub, id: '' }] },
      { ...valid, subscriptions: [{ ...validSub, id: '   ' }] },
    ];
    for (const malformed of invalidSubSnapshots) {
      expect(isValidDashboardSnapshot(malformed)).toBe(false);
      expect(() => assertSnapshotResult(malformed)).toThrow(/Incomplete or malformed snapshot/i);
    }
  });

  it('3. runs a ~35s SSE heartbeat watchdog that detects silent stalls, reopens EventSource, fetches /api/snapshot, and keeps drafts', async () => {
    vi.useFakeTimers();
    installSessionStorage();
    // Stage an unsent draft to verify stall recovery never wipes it
    const draftKey = scopedDraftKey('ws-alpha', 'card-draft', 'card-1');
    writeScopedDraft(draftKey, 'Unsent draft kept across SSE stall', 'hash-v1');

    class FakeEventSource implements EventSourceLike {
      readyState = 1;
      onopen: ((ev: Event) => unknown) | null = null;
      onmessage: ((ev: MessageEvent) => unknown) | null = null;
      onerror: ((ev: Event) => unknown) | null = null;
      closed = false;
      private listeners = new Map<string, Set<EventListener>>();
      constructor(readonly url: string) {}
      addEventListener(type: string, listener: EventListener): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(listener);
      }
      emit(type: string, data = '{}'): void {
        const ev = { data } as MessageEvent;
        if (type === 'message') {
          this.onmessage?.(ev);
          return;
        }
        for (const fn of this.listeners.get(type) ?? []) {
          fn(ev as unknown as Event);
        }
      }
      close(): void {
        this.closed = true;
        this.readyState = 2;
      }
    }

    const openedSources: FakeEventSource[] = [];
    const disconnectedEvents: boolean[] = [];
    const fetchSnapshotSpy = vi.fn();
    const appliedSnapshots: string[] = [];

    expect(SSE_HEARTBEAT_WATCHDOG_MS).toBeGreaterThanOrEqual(30_000);
    expect(SSE_HEARTBEAT_WATCHDOG_MS).toBeLessThanOrEqual(40_000);

    const stop = startManagedSseStream({
      url: '/api/events',
      watchdogMs: SSE_HEARTBEAT_WATCHDOG_MS,
      closedReadyState: 2,
      createEventSource: (url) => {
        const src = new FakeEventSource(url);
        openedSources.push(src);
        return src;
      },
      onSnapshotData: (raw) => {
        appliedSnapshots.push(raw);
        return true;
      },
      onFetchSnapshot: fetchSnapshotSpy,
      onDisconnectedChange: (disconnected) => disconnectedEvents.push(disconnected),
    });

    try {
      expect(openedSources).toHaveLength(1);
      // Healthy 15s heartbeats keep the watchdog reset well past 35s
      vi.advanceTimersByTime(15_000);
      openedSources[0].emit('heartbeat', '{"ts":1}');
      vi.advanceTimersByTime(15_000);
      openedSources[0].emit('heartbeat', '{"ts":2}');
      vi.advanceTimersByTime(15_000);
      openedSources[0].emit('message', 'ping');
      expect(openedSources).toHaveLength(1);
      expect(openedSources[0].closed).toBe(false);
      expect(fetchSnapshotSpy).not.toHaveBeenCalled();
      expect(disconnectedEvents.every((d) => d === false)).toBe(true);

      // Stream goes silently dark for 35s -> watchdog fires, surfaces Reconnecting,
      // closes stalled EventSource, opens a fresh one, and fetches /api/snapshot
      vi.advanceTimersByTime(SSE_HEARTBEAT_WATCHDOG_MS);
      expect(disconnectedEvents.at(-1)).toBe(true);
      expect(openedSources[0].closed).toBe(true);
      expect(openedSources).toHaveLength(2);
      expect(fetchSnapshotSpy).toHaveBeenCalledTimes(1);
      // Unsent draft survives stall recovery untouched
      expect(readScopedDraft(draftKey, 'hash-v1')?.value).toBe('Unsent draft kept across SSE stall');

      // Heartbeat on the reopened stream clears the reconnecting indicator
      openedSources[1].emit('heartbeat', '{"ts":3}');
      expect(disconnectedEvents.at(-1)).toBe(false);
    } finally {
      stop();
    }
    expect(openedSources[1].closed).toBe(true);
  });

  it('4. sends two-tab expected version guards on status, Undo, batch-status, and priority mutations and surfaces 409 conflicts', async () => {
    const snap = makeSnapshot({
      cards: [
        makeCard({
          id: 'c-guard-1',
          status: 'open',
          updatedAt: '2026-12-20T04:10:00.000Z',
          askMessageId: 'ask-guard-1',
        }),
        makeCard({
          id: 'c-guard-2',
          status: 'open',
          updatedAt: '2026-12-20T04:11:00.000Z',
          askMessageId: null,
        }),
      ],
    });
    const afterDoneSnap = makeSnapshot({
      cards: [
        makeCard({
          id: 'c-guard-1',
          status: 'done',
          updatedAt: '2026-12-20T04:12:00.000Z',
          askMessageId: 'ask-guard-1',
        }),
        snap.cards[1],
      ],
    });

    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({
          ok: true,
          updatedCount: 2,
          updatedIds: ['c-guard-1', 'c-guard-2'],
          previousStates: [],
          snapshot: afterDoneSnap,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const requestAt = (index: number) => ({
      url: String(fetchMock.mock.calls[index]?.[0] ?? ''),
      body: JSON.parse(String(fetchMock.mock.calls[index]?.[1]?.body ?? '{}')) as Record<
        string,
        unknown
      >,
    });

    // 1. Single-card status guard + Undo guard derived from post-action snapshot
    const card1 = snap.cards[0];
    const doneGuard = buildCardStatusGuard(card1);
    expect(doneGuard).toEqual({
      expectedStatus: 'open',
      expectedUpdatedAt: '2026-12-20T04:10:00.000Z',
      expectedAskMessageId: 'ask-guard-1',
    });
    const doneRes = await api.setCardStatus(card1.id, 'done', {
      note: 'marked_done_in_inbox',
      ...doneGuard,
    });
    expect(requestAt(0)).toEqual({
      url: '/api/cards/c-guard-1/status',
      body: {
        status: 'done',
        note: 'marked_done_in_inbox',
        expectedStatus: 'open',
        expectedUpdatedAt: '2026-12-20T04:10:00.000Z',
        expectedAskMessageId: 'ask-guard-1',
      },
    });

    const undoGuard = buildUndoCardStatusGuard(card1, 'done', doneRes.snapshot);
    expect(undoGuard).toEqual({
      expectedStatus: 'done',
      expectedUpdatedAt: '2026-12-20T04:12:00.000Z',
      expectedAskMessageId: 'ask-guard-1',
    });

    // Simulate another tab snoozing card1 before Undo -> server responds 409 Conflict
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Card was modified in another tab.' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await expect(api.setCardStatus(card1.id, 'open', undoGuard)).rejects.toMatchObject({
      status: 409,
      message: 'Card was modified in another tab.',
    });
    expect(requestAt(1).body).toMatchObject({
      status: 'open',
      expectedStatus: 'done',
      expectedUpdatedAt: '2026-12-20T04:12:00.000Z',
      expectedAskMessageId: 'ask-guard-1',
    });

    // 2. Batch status passes expectedCardStates map matching Lane 1 contract
    const expectedCardStates = buildExpectedCardStates(['c-guard-1', 'c-guard-2'], snap.cards);
    expect(expectedCardStates).toEqual({
      'c-guard-1': {
        status: 'open',
        updatedAt: '2026-12-20T04:10:00.000Z',
        askMessageId: 'ask-guard-1',
      },
      'c-guard-2': {
        status: 'open',
        updatedAt: '2026-12-20T04:11:00.000Z',
        askMessageId: null,
      },
    });
    await api.batchSetCardStatus(['c-guard-1', 'c-guard-2'], 'done', {
      note: 'batch_done_in_inbox',
      expectedCardStates,
    });
    expect(requestAt(2)).toEqual({
      url: '/api/cards/batch-status',
      body: {
        ids: ['c-guard-1', 'c-guard-2'],
        status: 'done',
        note: 'batch_done_in_inbox',
        expectedCardStates,
      },
    });

    // 3. Priority update passes expectedStatus, expectedUpdatedAt, expectedAskMessageId
    await api.setCardPriority(card1.id, 'urgent', true, doneGuard);
    expect(requestAt(3)).toEqual({
      url: '/api/cards/c-guard-1/priority',
      body: {
        priority: 'urgent',
        remember: true,
        expectedStatus: 'open',
        expectedUpdatedAt: '2026-12-20T04:10:00.000Z',
        expectedAskMessageId: 'ask-guard-1',
      },
    });
  });

  it('5. applies chunk 1 snapshot immediately on partial batch-undo 503 failure and retries ONLY the remaining chunk', async () => {
    const warningSpy = vi.spyOn(toast, 'warning').mockReturnValue('warn-undo');
    const successSpy = vi.spyOn(toast, 'success').mockReturnValue('ok-undo');

    const entries: CardStateSnapshot[] = Array.from({ length: 220 }, (_, i) => ({
      id: `card-${i}`,
      status: 'open',
      snoozedUntil: null,
      resolvedAt: null,
      resolutionNote: null,
      expectedStatus: 'done',
    }));

    const snapAfterChunk1 = makeSnapshot({ syncedAt: '2026-12-20T05:01:00.000Z' });
    const snapAfterChunk2 = makeSnapshot({ syncedAt: '2026-12-20T05:02:00.000Z' });
    const appliedSnapshots: DashboardSnapshot[] = [];
    const sentChunks: CardStateSnapshot[][] = [];

    const restoreChunk = vi.fn(async (chunk: CardStateSnapshot[]) => {
      sentChunks.push(chunk);
      if (sentChunks.length === 1) {
        return {
          ok: true,
          restoredCount: 200,
          skippedCount: 0,
          snapshot: snapAfterChunk1,
        };
      }
      if (sentChunks.length === 2) {
        throw new ApiError('Service temporarily unavailable', 503, true, true);
      }
      return {
        ok: true,
        restoredCount: 19,
        skippedCount: 1,
        snapshot: snapAfterChunk2,
      };
    });

    // First attempt: chunk 1 (200) succeeds, chunk 2 (20) fails with 503
    const firstRun = await executeBatchUndoWithToast({
      entries,
      chunkSize: 200,
      onSnapshot: (s) => appliedSnapshots.push(s),
      restoreChunk,
    });

    // Chunk 1's snapshot was IMMEDIATELY applied to UI state even though chunk 2 failed
    expect(appliedSnapshots).toEqual([snapAfterChunk1]);
    expect(firstRun.restoredTotal).toBe(200);
    expect(firstRun.skippedTotal).toBe(0);
    expect(firstRun.remainingEntries).toHaveLength(20);
    expect(firstRun.remainingEntries[0].id).toBe('card-200');
    expect(firstRun.remainingEntries[19].id).toBe('card-219');

    // Warning toast reports restored, skipped, remaining AND provides Retry action
    expect(warningSpy).toHaveBeenCalledTimes(1);
    const [warnTitle, warnOpts] = warningSpy.mock.calls[0];
    expect(warnTitle).toContain('200 restored');
    expect(warnTitle).toContain('0 skipped');
    expect(warnTitle).toContain('20 remaining');
    expect(warnOpts?.action?.label).toBe('Retry');

    // Clicking Retry sends ONLY the 20 remaining cards (never re-sending the first 200!)
    expect(warnOpts?.action?.onAction).toBeTypeOf('function');
    await warnOpts?.action?.onAction?.(undefined, {} as never);
    expect(sentChunks).toHaveLength(3);
    expect(sentChunks[2]).toHaveLength(20);
    expect(sentChunks[2][0].id).toBe('card-200');
    expect(sentChunks[2][19].id).toBe('card-219');
    expect(appliedSnapshots).toEqual([snapAfterChunk1, snapAfterChunk2]);
    expect(successSpy).toHaveBeenCalledWith('Restored 219 cards', {
      description: '1 skipped because they changed after the batch',
    });

    // Sanity check runChunkedBatchRestore directly when all chunks succeed
    const directSnaps: DashboardSnapshot[] = [];
    const direct = await runChunkedBatchRestore({
      entries: entries.slice(0, 5),
      chunkSize: 3,
      onSnapshot: (s) => directSnaps.push(s),
      restoreChunk: async (c) => ({
        ok: true,
        restoredCount: c.length,
        skippedCount: 0,
        snapshot: snapAfterChunk2,
      }),
    });
    expect(direct.restoredTotal).toBe(5);
    expect(direct.remainingEntries).toEqual([]);
    expect(directSnaps).toHaveLength(2);
  });

  it('6. marks concrete-answer lead-ins done ("Blue. Which font comes next?") and keeps deferred actions open', async () => {
    const decisionCard = { kind: 'decision' as const, items: [] };
    const authCard = { kind: 'auth_grant' as const, items: [] };

    // Concrete answer followed by a follow-up question -> markDone: true (shouldKeepCardOpenOnReply === false)
    for (const concreteWithFollowUp of [
      'Blue. Which font comes next?',
      'Red. What else do you need?',
      'Dark blue. Which spacing scale should we pair with it?',
      'Postgres. When can we start the migration?',
    ]) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, concreteWithFollowUp), concreteWithFollowUp).toBe(
        false
      );
    }

    // Deferred actions & non-answer lead-ins -> markDone: false (shouldKeepCardOpenOnReply === true)
    for (const keepOpen of [
      'On my way to the laptop, will do it in ten minutes',
      "I'll let you know",
      'Hold this one',
      'Hold on this one',
      'Quick question. Which font comes next?',
      'Hi. Can you explain both options?',
      'Read only. Which option is faster?',
      'Thanks. What is the status?',
      'Sorry. What were the options again?',
      'Not sure. Which font comes next?',
    ]) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, keepOpen), keepOpen).toBe(true);
    }

    expect(
      shouldKeepCardOpenOnReply(authCard, 0, 'On my way to the laptop, will do it in ten minutes')
    ).toBe(true);

    // End-to-end verification through useCardReply queue.enqueue markDone flag
    installSessionStorage();
    const card = makeCard({
      id: 'card-opus-reply-test',
      askMessageId: 'ask-opus-1',
      items: [{ ask: 'Pick banner color', defaultAction: 'Blue', reversible: true, deadlinePkt: null }],
    });
    const enqueue = vi.fn();
    const submitNote = async (noteText: string) => {
      writeCardDraft(
        `ci.draft.${card.id}`,
        JSON.stringify({ askMessageId: card.askMessageId, rows: {}, note: noteText, reopened: [] })
      );
      let reply!: CardReplyState;
      function Harness() {
        const decision = useDecisionDraft(card);
        reply = useCardReply({
          card,
          decision,
          onSnapshot: () => {},
          queue: { enqueue } as unknown as MessageQueueState,
        });
        return null;
      }
      renderToStaticMarkup(<Harness />);
      await reply.submit();
    };

    await submitNote('Blue. Which font comes next?');
    expect(enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'Blue. Which font comes next?', markDone: true })
    );

    await submitNote('On my way to the laptop, will do it in ten minutes');
    expect(enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'On my way to the laptop, will do it in ten minutes',
        markDone: false,
      })
    );

    await submitNote("I'll let you know");
    expect(enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "I'll let you know", markDone: false })
    );

    await submitNote('Hold this one');
    expect(enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'Hold this one', markDone: false })
    );
  });
});

describe('PR #12 Round 2 — Lane 4 Frontend hardening', () => {
  it('1. enforces deferral/answer parity including lead-in deferrals and read-only role choices', async () => {
    const decisionCard = { kind: 'decision' as const, items: [] };

    const mustKeepOpen = [
      'No decision yet. What do you recommend?',
      'More context please. What are the risks?',
      'No decision yet.',
      'More context please.',
      'Not sure. What do you recommend?',
      'Need more info. What are the risks?',
      'Quick question. Which font comes next?',
      'Before I decide. What are the options?',
      'Wait. What are the risks?',
      'Read-only question. What are the risks?',
      'Read only. Explain both options.',
      'Read only. Which option is faster?',
    ];

    for (const phrase of mustKeepOpen) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, phrase), phrase).toBe(true);
    }

    const mustMarkDone = [
      'Use the read-only role.',
      'Use the read-only role. Which permission tier next?',
      'Read-only role.',
      'Read-only role. Which permission tier next?',
      'Go with read-only.',
      'Blue. Which font comes next?',
      'Blue please. Which font comes next?',
      'Include more details in the summary.',
    ];

    for (const answer of mustMarkDone) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, answer), answer).toBe(false);
    }

    // Verify end-to-end markDone payload sent to queue.enqueue via useCardReply
    installSessionStorage();
    const card = makeCard({
      id: 'card-r2-deferral-parity',
      askMessageId: 'ask-r2-1',
      items: [{ ask: 'Select role or banner color', defaultAction: 'Blue', reversible: true, deadlinePkt: null }],
    });
    const enqueue = vi.fn();

    const submitReply = async (noteText: string) => {
      writeCardDraft(
        `ci.draft.${card.id}`,
        JSON.stringify({ askMessageId: card.askMessageId, rows: {}, note: noteText, reopened: [] })
      );
      let reply!: CardReplyState;
      function Harness() {
        const decision = useDecisionDraft(card);
        reply = useCardReply({
          card,
          decision,
          onSnapshot: () => {},
          queue: { enqueue } as unknown as MessageQueueState,
        });
        return null;
      }
      renderToStaticMarkup(<Harness />);
      await reply.submit();
    };

    for (const [text, expectedMarkDone] of [
      ['No decision yet. What do you recommend?', false],
      ['More context please. What are the risks?', false],
      ['Use the read-only role.', true],
      ['Blue. Which font comes next?', true],
    ] as const) {
      await submitReply(text);
      expect(enqueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ text, markDone: expectedMarkDone })
      );
    }
  });

  it('2. persists Comms uncertain-revision warning banner across remounts/reloads and clears only on valid terminal events', async () => {
    const { entries } = installSessionStorage();
    vi.spyOn(toast, 'warning').mockReturnValue('warn-r2');
    vi.spyOn(toast, 'error').mockReturnValue('err-r2');
    vi.spyOn(toast, 'success').mockReturnValue('ok-r2');

    const draftA = makeComms({
      id: 'comm-draft-r2-a',
      workspace: 'ws-alpha',
      fullText: 'Hi Partner Alpha, synthetic draft version one.',
    });
    const draftB = makeComms({
      id: 'comm-draft-r2-b',
      workspace: 'ws-beta',
      contact: 'Partner Beta',
      fullText: 'Hi Partner Beta, independent draft.',
    });
    const hashA = sha256Hex(draftA.fullText);
    const hashB = sha256Hex(draftB.fullText);

    const confirmMock = vi.fn(
      async (
        _id: string,
        _action: 'approved_sent' | 'archive' | 'request_revision',
        _note?: string,
        _opts?: { clientRequestId?: string }
      ): Promise<{ ok: boolean; snapshot: DashboardSnapshot }> => {
        throw new TypeError('Failed to fetch');
      }
    );

    // 1. Uncertain failure persists state keyed by (workspace, commsId) in sessionStorage
    const failed = await executeCommsRevisionRequest({
      item: draftA,
      note: 'Shorten paragraph two and keep Friday',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    expect(failed.outcome).toBe('uncertain');
    const persistedKeyA = commsUncertainRevisionStorageKey(draftA.workspace, draftA.id);
    expect(entries.has(persistedKeyA)).toBe(true);
    const rawStored = JSON.parse(entries.get(persistedKeyA)!) as Record<string, unknown>;
    expect(rawStored).toMatchObject({
      clientRequestId: failed.clientRequestId,
      detail: 'Failed to fetch',
      duplicateConflict: false,
      text: 'Shorten paragraph two and keep Friday',
    });

    // 2. Simulated view switch / page reload rehydrates both the warning banner and editable note
    const snap = makeSnapshot({ comms: [draftA, draftB], cards: [] });
    const renderCommsDrafts = (selectedId: string, snapshotOverride: DashboardSnapshot = snap) =>
      renderToStaticMarkup(
        <FluidProvider>
          <CommsView
            snapshot={snapshotOverride}
            workspaceFilter="all"
            initialTab="drafts"
            selectedId={selectedId}
            onSnapshot={() => {}}
          />
        </FluidProvider>
      );

    const remountedHtml = renderCommsDrafts(draftA.id);
    expect(remountedHtml).toContain('data-uncertain-revision');
    expect(remountedHtml).toContain('data-retry-revision');
    expect(remountedHtml).toContain('Failed to fetch');
    expect(remountedHtml).toContain('Shorten paragraph two and keep Friday');

    // Switching to another item/workspace does NOT leak or erase draftA's persisted uncertain banner
    const otherItemHtml = renderCommsDrafts(draftB.id);
    expect(otherItemHtml).not.toContain('data-uncertain-revision');
    expect(readUncertainCommsRevision(draftA.workspace, draftA.id, hashA, true)?.clientRequestId).toBe(
      failed.clientRequestId
    );
    expect(readUncertainCommsRevision(draftB.workspace, draftB.id, hashB, true)).toBeNull();

    // 3. Even after reload (in-memory currentUncertain === null), blind Enter stays blocked using persisted state
    const blindAfterReload = await executeCommsRevisionRequest({
      item: draftA,
      note: 'Shorten paragraph two and keep Friday',
      currentUncertain: null,
      allowRetry: false,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    expect(blindAfterReload.outcome).toBe('blocked_uncertain');
    expect(blindAfterReload.clientRequestId).toBe(failed.clientRequestId);
    expect(confirmMock).toHaveBeenCalledTimes(1);

    // 4. Explicit retry after reload reuses exact clientRequestId and clears persisted warning on 200
    confirmMock.mockResolvedValueOnce({ ok: true, snapshot: snap });
    const retried = await executeCommsRevisionRequest({
      item: draftA,
      note: 'Shorten paragraph two and keep Friday',
      currentUncertain: null,
      allowRetry: true,
      overrideClientRequestId: failed.clientRequestId,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    expect(retried.outcome).toBe('sent');
    expect(confirmMock.mock.calls[1]?.[3]?.clientRequestId).toBe(failed.clientRequestId);
    expect(entries.has(persistedKeyA)).toBe(false);
    expect(renderCommsDrafts(draftA.id)).not.toContain('data-uncertain-revision');

    // 5. Definite dispatchFailedBeforeDelivery === true clears persisted state
    confirmMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await executeCommsRevisionRequest({
      item: draftA,
      note: 'Check deadline line',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    expect(entries.has(persistedKeyA)).toBe(true);
    confirmMock.mockRejectedValueOnce(
      new ApiError('T3 unavailable before dispatch', 503, true, true)
    );
    const definite = await executeCommsRevisionRequest({
      item: draftA,
      note: 'Check deadline line',
      currentUncertain: null,
      allowRetry: true,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    expect(definite.outcome).toBe('failed');
    expect(entries.has(persistedKeyA)).toBe(false);

    // 6. Updating underlying draft body OR closing item (state !== pending_review) prunes persisted state
    confirmMock.mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false));
    await executeCommsRevisionRequest({
      item: draftA,
      note: 'Tighten opening sentence',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    expect(entries.has(persistedKeyA)).toBe(true);
    const updatedDraftA = { ...draftA, fullText: 'Hi Partner Alpha, synthetic draft version two.' };
    pruneStaleUncertainCommsRevisions([updatedDraftA]);
    expect(entries.has(persistedKeyA)).toBe(false);

    confirmMock.mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false));
    await executeCommsRevisionRequest({
      item: draftA,
      note: 'Keep closing line shorter',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    expect(entries.has(persistedKeyA)).toBe(true);
    pruneStaleUncertainCommsRevisions([{ ...draftA, state: 'approved' }]);
    expect(entries.has(persistedKeyA)).toBe(false);

    // Explicit clear helper removes entry without affecting other workspaces
    confirmMock.mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false));
    await executeCommsRevisionRequest({
      item: draftA,
      note: 'Explicit dismiss check',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    confirmMock.mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false));
    await executeCommsRevisionRequest({
      item: draftB,
      note: 'Keep Beta warning',
      currentUncertain: null,
      confirmComms: confirmMock as unknown as typeof api.confirmComms,
    });
    clearUncertainCommsRevision(draftA.workspace, draftA.id);
    expect(entries.has(persistedKeyA)).toBe(false);
    expect(entries.has(commsUncertainRevisionStorageKey(draftB.workspace, draftB.id))).toBe(true);
  });

  it('3. wraps narrow decision header cleanly and isolates decision scrolling from the pinned reply composer', () => {
    const snap = makeSnapshot();
    const fourDecisionCard = makeCard({
      id: 'card-r2-dock-layout',
      items: [
        {
          ask: 'First irreversible choice with no safe default',
          defaultAction: 'Run production migration',
          hasDefault: true,
          reversible: false,
          deadlinePkt: '18:00 PKT',
        },
        {
          ask: 'Second reversible choice with safe default',
          defaultAction: 'Use Staging A',
          hasDefault: true,
          reversible: true,
          deadlinePkt: '19:00 PKT',
        },
        {
          ask: 'Third reversible choice with safe default',
          defaultAction: 'Enable metrics flag',
          hasDefault: true,
          reversible: true,
          deadlinePkt: '20:00 PKT',
        },
        {
          ask: 'Fourth choice requiring custom note',
          defaultAction: '',
          hasDefault: false,
          reversible: true,
          deadlinePkt: null,
        },
      ],
    });

    const html = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={fourDecisionCard}
          snapshot={snap}
          nowMs={Date.parse(snap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );

    // 3a. Decision header wraps cleanly; "Use 2 safe defaults" allows wrapping at narrow widths and hides ⇧D below sm
    expect(html).toContain('Use 2 safe defaults');
    expect(html).toMatch(
      /data-decision-panel[^>]*>[\s\S]*?<header[^>]*flex-wrap[^>]*items-center[^>]*gap-x-2[^>]*gap-y-1\.5/
    );
    expect(html).toMatch(
      /data-safe-defaults[^>]*max-w-full[^>]*whitespace-normal[^>]*sm:whitespace-nowrap|max-w-full[^>]*whitespace-normal[^>]*sm:whitespace-nowrap[^>]*data-safe-defaults/
    );
    expect(html).toMatch(/hidden sm:inline-flex[^>]*>[^<]*⇧D|hidden sm:inline-flex[^>]*><kbd/);

    // 3b. [data-detail-dock] is a flex column (not dock-wide overflow-y-auto); only [data-decision-rows] scrolls while composer is pinned shrink-0
    expect(html).toMatch(
      /data-detail-dock[^>]*class="[^"]*flex\s+max-h-\[min\(60dvh,500px\)\]\s+shrink-0\s+flex-col[^"]*"/
    );
    expect(html).not.toMatch(/data-detail-dock[^>]*class="[^"]*overflow-y-auto[^"]*"/);
    expect(html).toMatch(
      /data-decision-rows[^>]*overflow-y-auto[^>]*max-h-\[min\(28dvh,320px\)\]\s+sm:max-h-\[min\(30dvh,340px\)\]/
    );
    expect(html).toMatch(/data-composer-dock[^>]*class="[^"]*shrink-0[^"]*"/);
    expect(html).toMatch(/data-decision-panel[\s\S]*data-decision-rows[\s\S]*data-composer-dock[\s\S]*data-prompt-composer/);
  });

  it('4. attaches expectedPriorAnsweredAt on every decision selection and recovers 409 conflicts by refreshing and keeping unanswered item drafts', async () => {
    const { entries } = installSessionStorage();
    const warningSpy = vi.spyOn(toast, 'warning').mockReturnValue('warn-409');

    const answeredAtT1 = '2026-12-20T03:00:00.000Z';
    const answeredAtT2 = '2026-12-20T04:00:00.000Z';

    const cardBefore = makeCard({
      id: 'card-r2-stale-guard',
      askMessageId: 'ask-stale-1',
      items: [
        {
          ask: 'Approve staging deploy window',
          defaultAction: 'Deploy at 18:00 PKT',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
        {
          ask: 'Select region for worker pool',
          defaultAction: 'eu-central',
          hasDefault: true,
          reversible: false,
          deadlinePkt: null,
        },
        {
          ask: 'Confirm existing cache policy',
          defaultAction: 'Keep 24h TTL',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ],
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-stale-1',
          items: {
            '2': { choice: 'default', text: 'Keep 24h TTL', answeredAt: answeredAtT1 },
          },
        },
      },
    });

    // 1. buildSelections emits expectedPriorAnsweredAt: null for unanswered items and T1 for reopened items with baseAnsweredAt: T1
    const rowsBefore = buildRowModels(cardBefore);
    const built = buildSelections(rowsBefore, {
      askMessageId: 'ask-stale-1',
      rows: {
        '0': { choice: 'default', text: '', baseAnsweredAt: null },
        '1': { choice: 'override', text: 'Keep beta region', baseAnsweredAt: null },
        '2': { choice: 'hold', text: '', baseAnsweredAt: answeredAtT1 },
      },
      reopened: [2],
      note: 'Carry note forward',
    });
    expect(built.problems).toEqual([]);
    expect(built.selections).toEqual([
      {
        index: 0,
        choice: 'default',
        expectedDefaultAction: 'Deploy at 18:00 PKT',
        expectedAsk: 'Approve staging deploy window',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
      {
        index: 1,
        choice: 'override',
        overrideText: 'Keep beta region',
        expectedAsk: 'Select region for worker pool',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
      {
        index: 2,
        choice: 'hold',
        expectedAsk: 'Confirm existing cache policy',
        expectedContext: '',
        expectedPriorAnsweredAt: answeredAtT1,
      },
    ]);

    // selectSafeDefaults also stamps baseAnsweredAt
    const safeDraft = selectSafeDefaults(rowsBefore, emptyDraft('ask-stale-1'));
    expect(safeDraft.rows['0']).toMatchObject({ choice: 'default', baseAnsweredAt: null });

    // 2. Pure conflict reconciliation: Tab B answered item 0 (T2) and updated item 2 (T2), while item 1 stays unanswered
    const cardRefreshed = {
      ...cardBefore,
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-stale-1',
          items: {
            '0': { choice: 'override', text: 'Cancel deploy', answeredAt: answeredAtT2 },
            '2': { choice: 'override', text: 'Use 1h TTL', answeredAt: answeredAtT2 },
          },
        },
      },
    };
    const reconciled = reconcileDecisionDraftAfterConflict({
      currentDraft: emptyDraft('ask-stale-1'),
      previousDraft: {
        askMessageId: 'ask-stale-1',
        rows: {
          '0': { choice: 'default', text: '', baseAnsweredAt: null },
          '1': { choice: 'override', text: 'Keep beta region', baseAnsweredAt: null },
          '2': { choice: 'hold', text: '', baseAnsweredAt: answeredAtT1 },
        },
        reopened: [2],
        note: 'Carry note forward',
      },
      submittedDecisions: built.selections,
      submittedNote: 'Carry note forward',
      refreshedCard: cardRefreshed,
    });
    // Item 0 and item 2 are dropped (NOT reopened!), item 1 and note are preserved
    expect(reconciled.reopened).toEqual([]);
    expect(reconciled.rows['0']).toBeUndefined();
    expect(reconciled.rows['2']).toBeUndefined();
    expect(reconciled.rows['1']).toEqual({
      choice: 'override',
      text: 'Keep beta region',
      baseAnsweredAt: null,
      baseAsk: 'Select region for worker pool',
      baseContext: '',
    });
    expect(reconciled.note).toBe('Carry note forward');

    // 3. End-to-end through useCardReply direct dispatch: 409 refreshes snapshot, warns, and keeps unanswered item 1
    const refreshedSnap = makeSnapshot({ cards: [cardRefreshed] });
    const onSnapshot = vi.fn();
    const decideSpy = vi
      .spyOn(api, 'decideCard')
      .mockRejectedValueOnce(new ApiError('Item 1 was already answered in another tab.', 409, true, true));
    const snapSpy = vi.spyOn(api, 'getSnapshot').mockResolvedValueOnce(refreshedSnap);

    writeCardDraft(
      decisionDraftStorageKey(cardBefore.id),
      JSON.stringify({
        askMessageId: 'ask-stale-1',
        rows: {
          '0': {
            choice: 'default',
            text: '',
            baseAnsweredAt: null,
            baseDefaultAction: 'Deploy at 18:00 PKT',
            baseAsk: 'Approve staging deploy window',
          },
          '1': {
            choice: 'override',
            text: 'Keep beta region',
            baseAnsweredAt: null,
            baseAsk: 'Select region for worker pool',
          },
        },
        reopened: [],
        note: 'Mixed case note',
      })
    );

    let reply!: CardReplyState;
    function Harness() {
      const decision = useDecisionDraft(cardBefore);
      reply = useCardReply({ card: cardBefore, decision, onSnapshot });
      return null;
    }
    renderToStaticMarkup(<Harness />);
    const ok = await reply.submit();
    expect(ok).toBe(false);
    // Wait for async getSnapshot promise inside 409 catch
    await new Promise((r) => setTimeout(r, 0));

    expect(decideSpy).toHaveBeenCalledWith(
      cardBefore.id,
      expect.objectContaining({
        decisions: [
          expect.objectContaining({ index: 0, choice: 'default', expectedPriorAnsweredAt: null }),
          expect.objectContaining({
            index: 1,
            choice: 'override',
            overrideText: 'Keep beta region',
            expectedPriorAnsweredAt: null,
          }),
        ],
      })
    );
    expect(snapSpy).toHaveBeenCalledTimes(1);
    expect(onSnapshot).toHaveBeenCalledWith(refreshedSnap);
    expect(warningSpy).toHaveBeenCalledWith(
      expect.stringMatching(/conflict.*nothing was sent/i),
      expect.any(Object)
    );
    const savedAfter409 = parseStoredDraft(
      entries.get(decisionDraftStorageKey(cardBefore.id)) ?? null,
      'ask-stale-1'
    );
    expect(savedAfter409.reopened).toEqual([]);
    expect(savedAfter409.rows['0']).toBeUndefined();
    expect(savedAfter409.rows['1']).toEqual({
      choice: 'override',
      text: 'Keep beta region',
      baseAnsweredAt: null,
      baseAsk: 'Select region for worker pool',
      baseContext: '',
    });
    expect(savedAfter409.note).toBe('Mixed case note');
  });

  it('5. preserves baseAnsweredAt across live SSE updates and reloads so stale reopened drafts warn, block blind send, and still send T1', async () => {
    const { entries } = installSessionStorage();
    const warningSpy = vi.spyOn(toast, 'warning').mockReturnValue('warn-staged');

    const t1 = '2026-12-20T03:00:00.000Z';
    const t2 = '2026-12-20T04:15:00.000Z';

    const baseCard = makeCard({
      id: 'card-r2-live-sse-staged',
      askMessageId: 'ask-sse-1',
      items: [
        {
          ask: 'Approve the rehearsal plan',
          defaultAction: 'Run rehearsal tonight',
          hasDefault: true,
          reversible: false,
          deadlinePkt: null,
        },
        {
          ask: 'Select notification channel',
          defaultAction: 'Use alerts channel',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ],
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-sse-1',
          items: {
            '0': { choice: 'override', text: 'Proceed after 18:00', answeredAt: t1 },
          },
        },
      },
    });

    // Window A clicks "Change the answer" (seeing T1) and stages Approve without sending yet.
    const stagedDraftRaw = JSON.stringify({
      askMessageId: 'ask-sse-1',
      rows: {
        '0': { choice: 'approve', text: '', baseAnsweredAt: t1 },
      },
      reopened: [0],
      note: '',
    });
    writeCardDraft(decisionDraftStorageKey(baseCard.id), stagedDraftRaw);

    // Window B saves "Cancel the rehearsal. Do not proceed." (T2), and live SSE / reload delivers T2 to Window A.
    const sseUpdatedCard = {
      ...baseCard,
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-sse-1',
          items: {
            '0': {
              choice: 'override',
              text: 'Cancel the rehearsal. Do not proceed.',
              answeredAt: t2,
            },
          },
        },
      },
    };

    // Reload hydration keeps baseAnsweredAt === T1!
    const reloadedDraft = parseStoredDraft(
      entries.get(decisionDraftStorageKey(baseCard.id)) ?? null,
      'ask-sse-1'
    );
    expect(reloadedDraft.rows['0']).toEqual({
      choice: 'approve',
      text: '',
      baseAnsweredAt: t1,
    });

    const rowsAfterSse = buildRowModels(sseUpdatedCard);
    expect(isRowDraftStale(rowsAfterSse[0], reloadedDraft.rows['0'], true)).toBe(true);

    // buildSelections MUST still emit expectedPriorAnsweredAt: T1 (NOT T2!)
    const builtStale = buildSelections(rowsAfterSse, reloadedDraft);
    expect(builtStale.selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: 'Run rehearsal tonight',
        expectedAsk: 'Approve the rehearsal plan',
        expectedContext: '',
        expectedPriorAnsweredAt: t1,
      },
    ]);

    // Visual DecisionPanel / CardDetail renders inline conflict alert showing Window B's answer + "Review latest" and disables Send
    const snapAfterSse = makeSnapshot({ cards: [sseUpdatedCard] });
    const html = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={sseUpdatedCard}
          snapshot={snapAfterSse}
          nowMs={Date.parse(snapAfterSse.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );
    expect(html).toContain('data-decision-row-conflict');
    expect(html).toContain('Cancel the rehearsal. Do not proceed.');
    expect(html).toContain('data-review-latest-decision');
    expect(html).toContain('Review latest');
    const staleSendBtn = html.match(/<button[^>]*data-send-decisions[^>]*>/)?.[0] ?? '';
    expect(staleSendBtn).toMatch(/\sdisabled(?:="")?(?=[\s>])/);

    // Blind keyboard submit is also blocked with a warning toast
    const enqueue = vi.fn();
    let staleReply!: CardReplyState;
    function StaleHarness() {
      const decision = useDecisionDraft(sseUpdatedCard);
      staleReply = useCardReply({
        card: sseUpdatedCard,
        decision,
        onSnapshot: () => {},
        queue: { enqueue } as unknown as MessageQueueState,
      });
      return null;
    }
    renderToStaticMarkup(<StaleHarness />);
    expect(await staleReply.submit()).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
    expect(warningSpy).toHaveBeenCalledWith(
      'An item changed in another tab',
      expect.any(Object)
    );

    // Control (a): genuinely fresh reopen opened AFTER B saved T2 records baseAnsweredAt: T2, baseDefaultAction, and baseAsk and is NOT stale
    const freshReopenDraft = {
      askMessageId: 'ask-sse-1',
      rows: {
        '0': {
          choice: 'approve' as const,
          text: '',
          baseAnsweredAt: t2,
          baseDefaultAction: 'Run rehearsal tonight',
          baseAsk: 'Approve the rehearsal plan',
        },
      },
      reopened: [0],
      note: '',
    };
    expect(isRowDraftStale(rowsAfterSse[0], freshReopenDraft.rows['0'], true)).toBe(false);
    expect(buildSelections(rowsAfterSse, freshReopenDraft).selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: 'Run rehearsal tonight',
        expectedAsk: 'Approve the rehearsal plan',
        expectedContext: '',
        expectedPriorAnsweredAt: t2,
      },
    ]);

    // Control (b): never-before-answered item 1 records baseAnsweredAt: null, baseDefaultAction, and baseAsk and is NOT stale
    const freshUnansweredDraft = {
      askMessageId: 'ask-sse-1',
      rows: {
        '1': {
          choice: 'default' as const,
          text: '',
          baseAnsweredAt: null,
          baseDefaultAction: 'Use alerts channel',
          baseAsk: 'Select notification channel',
        },
      },
      reopened: [],
      note: '',
    };
    expect(isRowDraftStale(rowsAfterSse[1], freshUnansweredDraft.rows['1'], false)).toBe(false);
    expect(buildSelections(rowsAfterSse, freshUnansweredDraft).selections).toEqual([
      {
        index: 1,
        choice: 'default',
        expectedDefaultAction: 'Use alerts channel',
        expectedAsk: 'Select notification channel',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);
  });

  it('6. derives [Re: ...] preview and queued context from the selected decision row ask rather than unselected card.summary', async () => {
    installSessionStorage();
    const multiAskCard = makeCard({
      id: 'card-r2-question-context',
      askMessageId: 'ask-ctx-1',
      summary: 'Confirm rollback window before deploy',
      items: [
        {
          ask: 'Pick deployment region for release',
          defaultAction: 'us-east',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
        {
          ask: 'Confirm rollback window before deploy',
          defaultAction: 'Keep 30 minute window',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
        {
          ask: 'Enable canary metrics export',
          defaultAction: 'Enable metrics',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
        {
          ask: 'Who is on call during the window?',
          defaultAction: '',
          hasDefault: false,
          reversible: true,
          deadlinePkt: null,
        },
      ],
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-ctx-1',
          items: {
            '0': {
              choice: 'override',
              text: 'eu-west',
              answeredAt: '2026-12-20T03:00:00.000Z',
            },
          },
        },
      },
    });

    const enqueue = vi.fn();
    const runPreviewAndEnqueue = async (draftObj: {
      rows: Record<string, { choice: 'default' | 'approve' | 'override' | 'hold' | 'done' | null; text: string; baseAnsweredAt?: string | null; baseDefaultAction?: string; baseAsk?: string }>;
      reopened: number[];
    }) => {
      writeCardDraft(
        decisionDraftStorageKey(multiAskCard.id),
        JSON.stringify({ askMessageId: multiAskCard.askMessageId, note: '', ...draftObj })
      );
      let reply!: CardReplyState;
      function Harness() {
        const decision = useDecisionDraft(multiAskCard);
        reply = useCardReply({
          card: multiAskCard,
          decision,
          includeAskContext: true,
          onSnapshot: () => {},
          queue: { enqueue } as unknown as MessageQueueState,
        });
        return null;
      }
      renderToStaticMarkup(<Harness />);
      await reply.submit();
      const lastQueued = enqueue.mock.calls.at(-1)?.[0] as { outgoingText?: string } | undefined;
      return { previewText: reply.previewText, outgoingText: lastQueued?.outgoingText ?? '' };
    };

    // 1. Answering ONLY item 4 previews item 4's ask ("Who is on call during the window?"), NOT item 1 or card.summary!
    const item4Only = await runPreviewAndEnqueue({
      rows: {
        '3': {
          choice: 'override',
          text: 'On-call engineer A',
          baseAnsweredAt: null,
          baseAsk: 'Who is on call during the window?',
        },
      },
      reopened: [],
    });
    expect(item4Only.previewText).toBe(
      '[Re: Who is on call during the window?]\n\n4. Override: On-call engineer A'
    );
    expect(item4Only.outgoingText).toBe(item4Only.previewText);

    // 2. Intentionally changing item 1 after an override previews item 1's ask, NOT item 2's card.summary!
    const reopenItem1 = await runPreviewAndEnqueue({
      rows: {
        '0': {
          choice: 'override',
          text: 'ap-south',
          baseAnsweredAt: '2026-12-20T03:00:00.000Z',
          baseAsk: 'Pick deployment region for release',
        },
      },
      reopened: [0],
    });
    expect(reopenItem1.previewText).toBe(
      '[Re: Pick deployment region for release]\n\n1. Override: ap-south'
    );
    expect(reopenItem1.outgoingText).toBe(reopenItem1.previewText);

    // 3. Selecting multiple items (items 4 and 2) uses the FIRST selected item in item order (item 2)
    const items2And4 = await runPreviewAndEnqueue({
      rows: {
        '3': {
          choice: 'override',
          text: 'On-call engineer A',
          baseAnsweredAt: null,
          baseAsk: 'Who is on call during the window?',
        },
        '1': {
          choice: 'default',
          text: '',
          baseAnsweredAt: null,
          baseDefaultAction: 'Keep 30 minute window',
          baseAsk: 'Confirm rollback window before deploy',
        },
      },
      reopened: [],
    });
    expect(items2And4.previewText).toBe(
      '[Re: Confirm rollback window before deploy]\n\n2. Default: Keep 30 minute window\n4. Override: On-call engineer A'
    );
    expect(items2And4.outgoingText).toBe(items2And4.previewText);

    // 4. Long selected ask is capped cleanly to 100 chars matching server withReplyContext
    const longAsk = 'Select the exact deployment verification window ' + 'x'.repeat(80);
    const longCard = makeCard({
      id: 'card-r2-long-ask',
      askMessageId: 'ask-long-1',
      summary: 'Short unrelated summary',
      items: [
        { ask: 'Unselected item 1', defaultAction: 'A', hasDefault: true, reversible: true, deadlinePkt: null },
        { ask: longAsk, defaultAction: 'B', hasDefault: true, reversible: true, deadlinePkt: null },
      ],
    });
    const ctxCard = decisionContextCard(longCard, buildRowModels(longCard), [{ index: 1 }]);
    expect(ctxCard.summary).toBe(longAsk);
    writeCardDraft(
      decisionDraftStorageKey(longCard.id),
      JSON.stringify({
        askMessageId: longCard.askMessageId,
        rows: { '1': { choice: 'default', text: '', baseAnsweredAt: null } },
        reopened: [],
        note: '',
      })
    );
    let longReply!: CardReplyState;
    function LongHarness() {
      const decision = useDecisionDraft(longCard);
      longReply = useCardReply({
        card: longCard,
        decision,
        includeAskContext: true,
        onSnapshot: () => {},
      });
      return null;
    }
    renderToStaticMarkup(<LongHarness />);
    expect(longReply.previewText).toBe(`[Re: ${longAsk.slice(0, 100)}]\n\n2. Default: B`);
  });
});

describe('PR #12 Round 3 — Lane 4 Frontend fixes (items 1–8)', () => {
  it('1. flags legacy reopened/staged drafts missing baseAnsweredAt as stale and sends expectedPriorAnsweredAt: null', async () => {
    installSessionStorage();
    const warningSpy = vi.spyOn(toast, 'warning').mockReturnValue('warn-legacy');
    const t2 = '2026-12-20T04:30:00.000Z';

    const cardWithTabBAnswer = makeCard({
      id: 'card-r3-legacy',
      askMessageId: 'ask-r3-1',
      items: [
        {
          ask: 'Approve the rehearsal plan',
          defaultAction: 'Run rehearsal tonight',
          hasDefault: true,
          reversible: false,
          deadlinePkt: null,
        },
        {
          ask: 'Enable canary flag',
          defaultAction: 'Enable canary',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ],
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-r3-1',
          items: {
            '0': { choice: 'override', text: 'Cancel rehearsal immediately', answeredAt: t2 },
          },
          revisions: {
            '0': t2,
          },
        },
      },
    });

    // Legacy 550b576 draft stored in sessionStorage WITHOUT baseAnsweredAt
    writeCardDraft(
      decisionDraftStorageKey(cardWithTabBAnswer.id),
      JSON.stringify({
        askMessageId: 'ask-r3-1',
        rows: {
          '0': { choice: 'approve', text: '' },
        },
        reopened: [0],
        note: '',
      })
    );

    const rows = buildRowModels(cardWithTabBAnswer);
    const parsedLegacy = parseStoredDraft(
      window.sessionStorage.getItem(decisionDraftStorageKey(cardWithTabBAnswer.id)),
      'ask-r3-1'
    );
    expect(parsedLegacy.rows['0'].baseAnsweredAt).toBeUndefined();
    expect(isRowDraftStale(rows[0], parsedLegacy.rows['0'], true)).toBe(true);

    // Even reopen-only legacy draft (no rows['0'] entry yet) is flagged stale
    expect(isRowDraftStale(rows[0], undefined, true)).toBe(true);

    // buildSelections MUST emit expectedPriorAnsweredAt: null (NEVER silently adopting T2!)
    const built = buildSelections(rows, parsedLegacy);
    expect(built.selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: 'Run rehearsal tonight',
        expectedAsk: 'Approve the rehearsal plan',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);

    // selectSafeDefaults on a legacy reopened safe row must also preserve baseAnsweredAt: null
    const safeAnsweredCard = {
      ...cardWithTabBAnswer,
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-r3-1',
          items: { '1': { choice: 'override', text: 'Keep canary off', answeredAt: t2 } },
          revisions: { '1': t2 },
        },
      },
    };
    const safeRows = buildRowModels(safeAnsweredCard);
    const afterSelectSafe = selectSafeDefaults(safeRows, {
      askMessageId: 'ask-r3-1',
      rows: {},
      reopened: [1],
      note: '',
    });
    expect(afterSelectSafe.rows['1']?.baseAnsweredAt).toBeNull();
    expect(isRowDraftStale(safeRows[1], afterSelectSafe.rows['1'], true)).toBe(true);

    // CardDetail renders inline conflict banner + "Review latest" immediately and disables Send
    const snap = makeSnapshot({ cards: [cardWithTabBAnswer] });
    const html = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={cardWithTabBAnswer}
          snapshot={snap}
          nowMs={Date.parse(snap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );
    expect(html).toContain('data-decision-row-conflict');
    expect(html).toContain('Cancel rehearsal immediately');
    expect(html).toContain('data-review-latest-decision');
    expect(html).toContain('Review latest');
    const staleSendBtn = html.match(/<button[^>]*data-send-decisions[^>]*>/)?.[0] ?? '';
    expect(staleSendBtn).toMatch(/\sdisabled(?:="")?(?=[\s>])/);

    // Blind submit is blocked and never enqueues
    const enqueue = vi.fn();
    let reply!: CardReplyState;
    function Harness() {
      const decision = useDecisionDraft(cardWithTabBAnswer);
      reply = useCardReply({
        card: cardWithTabBAnswer,
        decision,
        onSnapshot: () => {},
        queue: { enqueue } as unknown as MessageQueueState,
      });
      return null;
    }
    renderToStaticMarkup(<Harness />);
    expect(await reply.submit()).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
    expect(warningSpy).toHaveBeenCalledWith('An item changed in another tab', expect.any(Object));
  });

  it('2. detects deferred (hold) revision conflicts, renders Review latest even when row.answered is null, and recovers Send', () => {
    installSessionStorage();
    const t1 = '2026-12-20T03:00:00.000Z';
    const t2 = '2026-12-20T04:15:00.000Z';

    // Tab B deferred item 0 -> items['0'] cleared (row.answered === null), revisions['0'] advanced to T2
    const deferredCard = makeCard({
      id: 'card-r3-deferred',
      askMessageId: 'ask-r3-def',
      items: [
        {
          ask: 'Approve staging cutover window',
          defaultAction: 'Cut over at 20:00 PKT',
          hasDefault: true,
          reversible: false,
          deadlinePkt: null,
        },
        {
          ask: 'Pick telemetry bucket',
          defaultAction: 'Use default bucket',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ],
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-r3-def',
          items: {},
          revisions: {
            '0': t2,
          },
        },
      },
    });

    const rows = buildRowModels(deferredCard);
    expect(rows[0].answered).toBeNull();
    expect(rows[0].revision).toBe(t2);
    expect(rows[1].revision).toBeNull();

    // Window A had reopened item 0 at T1 and staged Override
    const draftWithStaleBase = {
      askMessageId: 'ask-r3-def',
      rows: {
        '0': {
          choice: 'override' as const,
          text: 'Run at 22:00 PKT',
          baseAnsweredAt: t1,
          baseAsk: 'Approve staging cutover window',
        },
      },
      reopened: [0],
      note: '',
    };
    writeCardDraft(decisionDraftStorageKey(deferredCard.id), JSON.stringify(draftWithStaleBase));
    expect(isRowDraftStale(rows[0], draftWithStaleBase.rows['0'], true)).toBe(true);

    // Even if an older server omitted revisions (so row.revision === null), null !== T1 is ALSO stale!
    const legacyDeferredCard = {
      ...deferredCard,
      metadata: { answeredDecisions: { askMessageId: 'ask-r3-def', items: {} } },
    };
    const legacyDeferredRows = buildRowModels(legacyDeferredCard);
    expect(legacyDeferredRows[0].answered).toBeNull();
    expect(legacyDeferredRows[0].revision).toBeNull();
    expect(isRowDraftStale(legacyDeferredRows[0], draftWithStaleBase.rows['0'], true)).toBe(true);

    // CardDetail renders [data-decision-row-conflict] WITH [data-review-latest-decision] even though row.answered === null!
    const snap = makeSnapshot({ cards: [deferredCard] });
    const html = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={deferredCard}
          snapshot={snap}
          nowMs={Date.parse(snap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );
    expect(html).toContain('data-decision-row-conflict');
    expect(html).toContain('Another tab deferred or updated this item');
    expect(html).toContain('data-review-latest-decision');
    expect(html).toContain('Review latest');
    const staleSendBtn = html.match(/<button[^>]*data-send-decisions[^>]*>/)?.[0] ?? '';
    expect(staleSendBtn).toMatch(/\sdisabled(?:="")?(?=[\s>])/);

    // Verify real reviewLatest transition (applyReviewLatestToDraft) on a deferred item:
    // clears stale conflict, syncs baseAnsweredAt to T2, preserves Override text, and re-enables Send
    const syncedDraft = applyReviewLatestToDraft(rows[0], draftWithStaleBase);
    expect(syncedDraft).toEqual({
      askMessageId: 'ask-r3-def',
      rows: {
        '0': {
          choice: 'override',
          text: 'Run at 22:00 PKT',
          baseAnsweredAt: t2,
          baseAsk: 'Approve staging cutover window',
          baseContext: '',
        },
      },
      reopened: [],
      note: '',
    });
    writeCardDraft(decisionDraftStorageKey(deferredCard.id), JSON.stringify(syncedDraft));
    expect(isRowDraftStale(rows[0], syncedDraft.rows['0'], false)).toBe(false);
    expect(buildSelections(rows, syncedDraft).selections).toEqual([
      {
        index: 0,
        choice: 'override',
        overrideText: 'Run at 22:00 PKT',
        expectedAsk: 'Approve staging cutover window',
        expectedContext: '',
        expectedPriorAnsweredAt: t2,
      },
    ]);

    // And when another tab answered (row.answered !== null), applyReviewLatestToDraft drops the stale draft to show the confirmed answer
    const answeredRow = {
      ...rows[0],
      answered: { choice: 'approve' as const, text: 'Cut over at 20:00 PKT', answeredAt: t2 },
      revision: t2,
    };
    expect(applyReviewLatestToDraft(answeredRow, draftWithStaleBase)).toEqual({
      askMessageId: 'ask-r3-def',
      rows: {},
      reopened: [],
      note: '',
    });
    const recoveredHtml = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={deferredCard}
          snapshot={snap}
          nowMs={Date.parse(snap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );
    expect(recoveredHtml).not.toContain('data-decision-row-conflict');
    const recoveredSendBtn = recoveredHtml.match(/<button[^>]*data-send-decisions[^>]*>/)?.[0] ?? '';
    expect(recoveredSendBtn).toBeTruthy();
    expect(recoveredSendBtn).not.toMatch(/\sdisabled(?:="")?(?=[\s>])/);

    // Conflict reconciliation after 409 drops the externally deferred item (revision changed) while keeping untouched item 1
    const reconciled = reconcileDecisionDraftAfterConflict({
      currentDraft: emptyDraft('ask-r3-def'),
      previousDraft: {
        askMessageId: 'ask-r3-def',
        rows: {
          '0': {
            choice: 'override',
            text: 'Run at 22:00 PKT',
            baseAnsweredAt: t1,
            baseAsk: 'Approve staging cutover window',
          },
          '1': {
            choice: 'default',
            text: '',
            baseAnsweredAt: null,
            baseDefaultAction: 'Use default bucket',
            baseAsk: 'Pick telemetry bucket',
          },
        },
        reopened: [0],
        note: '',
      },
      submittedDecisions: [
        {
          index: 0,
          choice: 'override',
          overrideText: 'Run at 22:00 PKT',
          expectedAsk: 'Approve staging cutover window',
          expectedPriorAnsweredAt: t1,
        },
        {
          index: 1,
          choice: 'default',
          expectedDefaultAction: 'Use default bucket',
          expectedAsk: 'Pick telemetry bucket',
          expectedPriorAnsweredAt: null,
        },
      ],
      refreshedCard: deferredCard,
    });
    expect(reconciled.rows['0']).toBeUndefined();
    expect(reconciled.rows['1']).toEqual({
      choice: 'default',
      text: '',
      baseAnsweredAt: null,
      baseDefaultAction: 'Use default bucket',
      baseAsk: 'Pick telemetry bucket',
      baseContext: '',
    });
  });

  it('3. prevents 320x568 Override collapse and removes overscroll-contain scroll traps on landscape viewports', () => {
    const snap = makeSnapshot();
    const fourDecisionCard = makeCard({
      id: 'card-r3-responsive-scroll',
      items: Array.from({ length: 4 }, (_, i) => ({
        ask: `Decision item ${i + 1}`,
        defaultAction: `Default ${i + 1}`,
        hasDefault: true,
        reversible: i === 1 || i === 2,
        deadlinePkt: null,
      })),
    });

    const html = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={fourDecisionCard}
          snapshot={snap}
          nowMs={Date.parse(snap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );

    // Body scrolls on both landscape (<=500px tall) and compact narrow portrait (320x568)
    expect(html).toMatch(/data-card-body[^>]*\[@media\(max-height:500px\)\]:overflow-y-auto/);
    expect(html).toMatch(/data-card-body[^>]*max-sm:\[@media\(max-height:680px\)\]:overflow-y-auto/);

    // Dock releases max-height on both landscape and narrow portrait so Override textarea never crushes to 4px
    expect(html).toMatch(/data-detail-dock[^>]*\[@media\(max-height:500px\)\]:max-h-none/);
    expect(html).toMatch(/data-detail-dock[^>]*max-sm:\[@media\(max-height:680px\)\]:max-h-none/);

    // Decision rows remove overscroll-contain (so 812x375 & 667x375 swipe-chaining reaches Reply)
    // and release max-height on short landscape & compact narrow portrait
    const rowsTag = html.match(/<div[^>]*data-decision-rows[^>]*>/)?.[0] ?? '';
    expect(rowsTag).toBeTruthy();
    expect(rowsTag).not.toContain('overscroll-contain');
    expect(rowsTag).toContain('[@media(max-height:500px)]:max-h-none');
    expect(rowsTag).toContain('[@media(max-height:500px)]:overflow-visible');
    expect(rowsTag).toContain('max-sm:[@media(max-height:680px)]:max-h-none');
    expect(rowsTag).toContain('max-sm:[@media(max-height:680px)]:overflow-visible');
  });

  it('4. matches server [Re: ...] rule (|unansweredIndices ∪ selectedIndices| > 1) when reopening answered items', async () => {
    installSessionStorage();
    const t1 = '2026-12-20T03:00:00.000Z';
    const twoItemCard = makeCard({
      id: 'card-r3-re-parity',
      askMessageId: 'ask-r3-parity',
      summary: 'Confirm notification channel',
      buriedTurns: 0,
      items: [
        {
          ask: 'Pick deployment region',
          defaultAction: 'us-east',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
        {
          ask: 'Confirm notification channel',
          defaultAction: 'alerts',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ],
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-r3-parity',
          items: {
            '0': { choice: 'default', text: 'us-east', answeredAt: t1 },
          },
        },
      },
    });

    const rows = buildRowModels(twoItemCard);
    // Reopening item 0 while item 1 is unanswered -> |{1} ∪ {0}| = 2 > 1 -> include [Re: ...]
    expect(hasMultipleDecisionAsksInPlay(rows, [{ index: 0 }])).toBe(true);
    // Selecting ONLY unanswered item 1 (even if item 0 happens to be reopened without a choice) -> |{1} ∪ {1}| = 1 -> no [Re: ...]
    expect(hasMultipleDecisionAsksInPlay(rows, [{ index: 1 }])).toBe(false);
    // Free-text reply -> |{1} ∪ {}| = 1 -> no [Re: ...]
    expect(hasMultipleDecisionAsksInPlay(rows, [])).toBe(false);

    // End-to-end via useCardReply: reopening item 0 with selection matches preview and queued outgoingText
    const enqueue = vi.fn();
    const runWithDraft = async (
      draftObj: {
        rows: Record<string, { choice: 'default' | 'override' | null; text: string; baseAnsweredAt: string | null; baseDefaultAction?: string; baseAsk?: string }>;
        reopened: number[];
      },
      only?: Array<{ index: number; choice: 'default'; expectedDefaultAction: string; expectedAsk?: string; expectedPriorAnsweredAt: string | null }>
    ) => {
      writeCardDraft(
        decisionDraftStorageKey(twoItemCard.id),
        JSON.stringify({ askMessageId: twoItemCard.askMessageId, note: '', ...draftObj })
      );
      let reply!: CardReplyState;
      function Harness() {
        const decision = useDecisionDraft(twoItemCard);
        const includeAskContext = hasMultipleDecisionAsksInPlay(decision.rows, decision.selections);
        reply = useCardReply({
          card: twoItemCard,
          decision,
          includeAskContext,
          onSnapshot: () => {},
          queue: { enqueue } as unknown as MessageQueueState,
        });
        return null;
      }
      renderToStaticMarkup(<Harness />);
      enqueue.mockClear();
      await reply.submit(only);
      const last = enqueue.mock.calls.at(-1)?.[0] as { outgoingText?: string } | undefined;
      return { previewText: reply.previewText, outgoingText: last?.outgoingText ?? '' };
    };

    const reopenedSelected = await runWithDraft({
      rows: {
        '0': {
          choice: 'override',
          text: 'eu-west',
          baseAnsweredAt: t1,
          baseAsk: 'Pick deployment region',
        },
      },
      reopened: [0],
    });
    expect(reopenedSelected.previewText).toBe('[Re: Pick deployment region]\n\n1. Override: eu-west');
    expect(reopenedSelected.outgoingText).toBe(reopenedSelected.previewText);

    // Reopened item 0 unselected (modern reopen stamped baseAnsweredAt: t1), answering only item 1 -> neither preview nor dispatch adds [Re: ...]
    const onlyUnansweredSelected = await runWithDraft({
      rows: {
        '0': { choice: null, text: '', baseAnsweredAt: t1, baseAsk: 'Pick deployment region' },
        '1': {
          choice: 'default',
          text: '',
          baseAnsweredAt: null,
          baseDefaultAction: 'alerts',
          baseAsk: 'Confirm notification channel',
        },
      },
      reopened: [0],
    });
    expect(onlyUnansweredSelected.previewText).toBe('2. Default: alerts');
    expect(onlyUnansweredSelected.outgoingText).toBe('2. Default: alerts');

    // Take all defaults on reopened item 0 (stamped baseAnsweredAt: t1) + unanswered item 1 -> outgoingText includes [Re: Pick deployment region]
    const takeAllBoth = await runWithDraft(
      { rows: { '0': { choice: null, text: '', baseAnsweredAt: t1, baseAsk: 'Pick deployment region' } }, reopened: [0] },
      [
        {
          index: 0,
          choice: 'default',
          expectedDefaultAction: 'us-east',
          expectedAsk: 'Pick deployment region',
          expectedPriorAnsweredAt: t1,
        },
        {
          index: 1,
          choice: 'default',
          expectedDefaultAction: 'alerts',
          expectedAsk: 'Confirm notification channel',
          expectedPriorAnsweredAt: null,
        },
      ]
    );
    expect(takeAllBoth.outgoingText).toBe('[Re: Pick deployment region]\n\n1. Default: us-east\n2. Default: alerts');
  });

  it('5. enforces composer opener/future parity for vague objections before ? and concrete actions before future remarks', async () => {
    const decisionCard = { kind: 'decision' as const, items: [] };

    const mustKeepOpen = [
      'Too expensive. What else is there?',
      'Looks risky. What are the alternatives?',
      'Too slow. Any other options?',
      'Too complex. Why do we need this tier?',
      'Not ideal. What else can we use?',
      'Seems fragile. Can we simplify it?',
      'I will review it tomorrow.',
      "Don't send it. I will review it tomorrow.",
      'Hold off on sending it. I will review it tomorrow.',
      'Send me the options first.',
    ];
    for (const phrase of mustKeepOpen) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, phrase), phrase).toBe(true);
    }

    const mustMarkDone = [
      'Blue. Which font comes next?',
      'Yes. When does it deploy?',
      'Send it. I will review it tomorrow.',
      'Go ahead. I will check it tomorrow.',
      "Proceed. I'll review it later.",
    ];
    for (const answer of mustMarkDone) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, answer), answer).toBe(false);
    }

    // End-to-end check through useCardReply.submit -> queue.enqueue markDone flag
    installSessionStorage();
    const card = makeCard({
      id: 'card-r3-composer-parity',
      askMessageId: 'ask-r3-comp',
      items: [{ ask: 'Approve quote or choose option', defaultAction: 'Standard plan', reversible: true, deadlinePkt: null }],
    });
    const enqueue = vi.fn();
    const sendNote = async (text: string) => {
      writeCardDraft(
        decisionDraftStorageKey(card.id),
        JSON.stringify({ askMessageId: card.askMessageId, rows: {}, reopened: [], note: text })
      );
      let reply!: CardReplyState;
      function Harness() {
        const decision = useDecisionDraft(card);
        reply = useCardReply({
          card,
          decision,
          onSnapshot: () => {},
          queue: { enqueue } as unknown as MessageQueueState,
        });
        return null;
      }
      renderToStaticMarkup(<Harness />);
      await reply.submit();
    };

    for (const [text, expectedMarkDone] of [
      ['Too expensive. What else is there?', false],
      ['Looks risky. What are the alternatives?', false],
      ['Too slow. Any other options?', false],
      ['Blue. Which font comes next?', true],
      ['Yes. When does it deploy?', true],
      ['Send it. I will review it tomorrow.', true],
    ] as const) {
      await sendNote(text);
      expect(enqueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ text, markDone: expectedMarkDone })
      );
    }
  });

  it('6. renders raw CSV/HTML in a <pre> fallback alongside an in-flow Retry/Reload notice when lazy preview chunks fail', () => {
    installSessionStorage();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const richSrc = readFileSync(
      new URL('../../components/rich/RichContent.tsx', import.meta.url),
      'utf8'
    );
    expect(richSrc).toContain('RawPreviewFallback');
    expect(richSrc).toMatch(/<ChunkErrorBoundary[^>]*inline[^>]*inFlow[^>]*fallback=\{rawFallback\}[^>]*>[\s\S]*?<CsvTable\s+text=/);
    expect(richSrc).toMatch(/<ChunkErrorBoundary[^>]*inline[^>]*inFlow[^>]*fallback=\{rawFallback\}[^>]*>[\s\S]*?<HtmlPreview\s+code=/);

    const renderFailedPreview = (label: string, kind: string, rawText: string) => {
      const boundary = new ChunkErrorBoundary({
        inline: true,
        inFlow: true,
        label,
        fallback: (
          <pre data-chunk-raw-fallback={kind}>
            <code>{rawText}</code>
          </pre>
        ),
        children: null,
      });
      const err = new Error(`Failed to fetch dynamically imported module /assets/${kind}-deadbeef.js`);
      boundary.state = {
        ...boundary.state,
        ...ChunkErrorBoundary.getDerivedStateFromError(err),
      };
      return renderToStaticMarkup(boundary.render() as React.ReactElement);
    };

    const csvHtml = renderFailedPreview('table preview', 'csv', 'day,signups\nMon,120\nTue,141');
    expect(csvHtml).toContain('data-chunk-error-inline');
    expect(csvHtml).toContain('data-chunk-error-flow');
    expect(csvHtml).toContain('data-chunk-retry');
    expect(csvHtml).toContain('data-chunk-reload');
    expect(csvHtml).toContain('<pre data-chunk-raw-fallback="csv"><code>day,signups\nMon,120\nTue,141</code></pre>');
    expect(csvHtml).not.toContain('fixed right-4 bottom-4');
    expect(csvHtml).not.toContain('deadbeef.js');

    const htmlFallback = renderFailedPreview('HTML preview', 'html', '<section><h1>Weekly report</h1></section>');
    expect(htmlFallback).toContain('data-chunk-error-flow');
    expect(htmlFallback).toContain('&lt;section&gt;&lt;h1&gt;Weekly report&lt;/h1&gt;&lt;/section&gt;');
    expect(htmlFallback).not.toContain('fixed right-4 bottom-4');
  });

  it('7. shows honest Open in T3 toast & inline notice when Settle returns 403 requiresT3Action and rejects unsafe links', async () => {
    const warningSpy = vi.spyOn(toast, 'warning').mockReturnValue('warn-settle');
    const errorSpy = vi.spyOn(toast, 'error').mockReturnValue('err-settle');
    const successSpy = vi.spyOn(toast, 'success').mockReturnValue('ok-settle');
    const openExternal = vi.fn();

    const wsFull = makeWorkstream({
      id: 'ws_full_1',
      threadId: 'th-full-1',
      title: 'Full-Access Release Thread',
      threadLink: 't3-thread://v2/local/th-full-1',
    });

    const fetch403 = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: 'T3 requires settling full-access threads directly in T3.',
          requiresT3Action: true,
          threadLink: 'https://t3.example.test/threads/th-full-1',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await settleWorkstreamWithFeedback({
      stream: wsFull,
      onSnapshot: () => {},
      fetchImpl: fetch403 as unknown as typeof fetch,
      openExternal,
    });
    expect(res).toEqual({
      status: 'requires_t3_action',
      message: 'T3 requires settling full-access threads directly in T3.',
      threadLink: 'https://t3.example.test/threads/th-full-1',
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warningSpy).toHaveBeenCalledWith(
      'Settle directly in T3',
      expect.objectContaining({
        description: 'T3 requires settling full-access threads directly in T3.',
        action: expect.objectContaining({ label: 'Open in T3' }),
      })
    );
    // Clicking the toast action opens the validated URL
    const actionFn = warningSpy.mock.calls[0]?.[1]?.action?.onAction;
    actionFn?.(undefined, {} as never);
    expect(openExternal).toHaveBeenCalledWith('https://t3.example.test/threads/th-full-1');

    // Rendered WorkstreamsView surfaces inline notice with safe "Open in T3" link
    const htmlWithNotice = renderToStaticMarkup(
      createElement(WorkstreamsView, {
        snapshot: makeSnapshot({ workstreams: [wsFull], cards: [] }),
        workspaceFilter: 'all',
        onSnapshot: () => {},
        onJumpToCard: () => {},
        onSettle: () => {},
        settlingThreadIds: {},
      })
    );
    expect(htmlWithNotice).toContain('data-settle-t3-notice="th-full-1"');
    expect(htmlWithNotice).toContain('T3 requires settling full-access threads directly in T3.');
    expect(htmlWithNotice).toContain('data-settle-open-t3');
    expect(htmlWithNotice).toContain('href="https://t3.example.test/threads/th-full-1"');
    expect(htmlWithNotice).toContain('Open in T3');

    // Unsafe javascript: threadLink is stripped (no Open in T3 link or action)
    const wsUnsafe = makeWorkstream({
      id: 'ws_full_unsafe',
      threadId: 'th-full-unsafe',
      title: 'Unsafe Link Thread',
      threadLink: '',
    });
    const fetch403Unsafe = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: 'Settle in T3 directly.',
          requiresT3Action: true,
          threadLink: 'javascript:alert(1)',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const unsafeRes = await settleWorkstreamWithFeedback({
      stream: wsUnsafe,
      onSnapshot: () => {},
      fetchImpl: fetch403Unsafe as unknown as typeof fetch,
      openExternal,
    });
    expect(unsafeRes.threadLink).toBeNull();
    expect(warningSpy.mock.calls[1]?.[1]?.action).toBeUndefined();
    const htmlUnsafe = renderToStaticMarkup(
      createElement(WorkstreamsView, {
        snapshot: makeSnapshot({ workstreams: [wsUnsafe], cards: [] }),
        workspaceFilter: 'all',
        onSnapshot: () => {},
        onJumpToCard: () => {},
        onSettle: () => {},
        settlingThreadIds: {},
      })
    );
    expect(htmlUnsafe).toContain('data-settle-t3-notice="th-full-unsafe"');
    expect(htmlUnsafe).not.toContain('javascript:');
    expect(htmlUnsafe).not.toContain('data-settle-open-t3');

    // Successful 200 settlement clears prior notice and updates snapshot
    const nextSnap = makeSnapshot({ workstreams: [], cards: [] });
    const onSnapshot = vi.fn();
    const fetch200 = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, snapshot: nextSnap }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const okRes = await settleWorkstreamWithFeedback({
      stream: wsFull,
      onSnapshot,
      fetchImpl: fetch200 as unknown as typeof fetch,
    });
    expect(okRes.status).toBe('settled');
    expect(getSettleT3Notice(wsFull.threadId)).toBeNull();
    expect(onSnapshot).toHaveBeenCalledWith(nextSnap);
    expect(successSpy).toHaveBeenCalledWith('Settled Full-Access Release Thread');

    // Generic 502 error shows error toast and does not create a requiresT3Action notice
    const fetch502 = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'T3 RPC unavailable' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const errRes = await settleWorkstreamWithFeedback({
      stream: wsFull,
      onSnapshot: () => {},
      fetchImpl: fetch502 as unknown as typeof fetch,
    });
    expect(errRes.status).toBe('error');
    expect(getSettleT3Notice(wsFull.threadId)).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith('Could not settle thread', {
      description: 'T3 RPC unavailable',
    });
  });

  it('8. qualifies empty open Inbox state when T3 coverage is partial instead of claiming "You\'re caught up"', () => {
    const renderEmptyInbox = (t3Coverage?: DashboardSnapshot['t3Coverage']) =>
      renderToStaticMarkup(
        <FluidProvider>
          <InboxView
            snapshot={makeSnapshot({ cards: [], t3Coverage })}
            workspaceFilter="all"
            selectedCardId={null}
            jumpRequest={null}
            paletteOpen={false}
            onSelectCard={() => {}}
            onSnapshot={() => {}}
            onOpenHealth={() => {}}
          />
        </FluidProvider>
      );

    // Partial coverage cases (threadsOmitted, asksOmitted, messageWindowsTruncated)
    for (const partial of [
      { incomplete: true, threadsScanned: 50, threadsOmitted: 8, messageWindowsTruncated: 0, asksOmitted: 0 },
      { incomplete: true, threadsScanned: 20, threadsOmitted: 0, messageWindowsTruncated: 0, asksOmitted: 3 },
      { incomplete: true, threadsScanned: 20, threadsOmitted: 0, messageWindowsTruncated: 2, asksOmitted: 0 },
    ]) {
      const html = renderEmptyInbox(partial);
      expect(html).toContain('data-inbox-empty-partial="true"');
      expect(html).toContain('No more loaded requests right now.');
      expect(html).toMatch(/older activity was omitted above.*check t3 directly/i);
      expect(html).not.toContain("You&#x27;re caught up");
      expect(html).not.toContain("You're caught up");
      expect(html).not.toContain('Nothing waits on your decision right now.');
    }

    // Complete coverage still renders normal "You're caught up"
    const completeHtml = renderEmptyInbox({
      incomplete: false,
      threadsScanned: 20,
      threadsOmitted: 0,
      messageWindowsTruncated: 0,
      asksOmitted: 0,
    });
    expect(completeHtml).not.toContain('data-inbox-empty-partial="true"');
    expect(completeHtml).toMatch(/You(?:&#x27;|')re caught up/);
    expect(completeHtml).toContain('Nothing waits on your decision right now.');

    // Undefined coverage also renders normal "You're caught up"
    const defaultHtml = renderEmptyInbox(undefined);
    expect(defaultHtml).toMatch(/You(?:&#x27;|')re caught up/);
    expect(defaultHtml).toContain('Nothing waits on your decision right now.');
  });

  it('9. forwards confirmNotDelivered: true ONLY on explicit post-check retries across reply, decide, comms, and startThread', async () => {
    installSessionStorage();
    vi.spyOn(toast, 'warning').mockReturnValue('warn-retry');
    vi.spyOn(toast, 'success').mockReturnValue('ok-retry');
    const snap = makeSnapshot();

    // 1. API wrappers omit confirmNotDelivered on initial calls and forward confirmNotDelivered: true when set
    const sentBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      sentBodies.push({
        url,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({
          ok: true,
          askSuperseded: false,
          allResolved: true,
          dispatchedMessage: 'ok',
          threadId: 'th-new-1',
          threadLink: null,
          snapshot: snap,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    await api.replyCard('c-1', 'Proceed', { expectedAskMessageId: 'ask-1', clientRequestId: 'r-1' });
    await api.replyCard('c-1', 'Proceed', {
      expectedAskMessageId: 'ask-1',
      clientRequestId: 'r-1',
      confirmNotDelivered: true,
    });
    await api.decideCard('c-1', {
      decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'A', expectedPriorAnsweredAt: null }],
      expectedAskMessageId: 'ask-1',
      clientRequestId: 'd-1',
    });
    await api.decideCard('c-1', {
      decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'A', expectedPriorAnsweredAt: null }],
      expectedAskMessageId: 'ask-1',
      clientRequestId: 'd-1',
      confirmNotDelivered: true,
    });
    await api.confirmComms('comm-1', 'request_revision', 'Tighten tone', {
      expectedBodyHash: 'h-1',
      clientRequestId: 'rev-1',
    });
    await api.confirmComms('comm-1', 'request_revision', 'Tighten tone', {
      expectedBodyHash: 'h-1',
      clientRequestId: 'rev-1',
      confirmNotDelivered: true,
    });
    await api.startThread({ projectId: 'proj-alpha', message: 'Start', clientRequestId: 'ws-1' });
    await api.startThread({
      projectId: 'proj-alpha',
      message: 'Start',
      clientRequestId: 'ws-1',
      confirmNotDelivered: true,
    });
    await pr11Api.startThreadWithEffort({
      projectId: 'proj-alpha',
      message: 'Start effort',
      clientRequestId: 'ws-2',
    });
    await pr11Api.startThreadWithEffort({
      projectId: 'proj-alpha',
      message: 'Start effort',
      clientRequestId: 'ws-2',
      confirmNotDelivered: true,
    });

    expect(sentBodies[0].body.confirmNotDelivered).toBeUndefined();
    expect(sentBodies[1].body.confirmNotDelivered).toBe(true);
    expect(sentBodies[2].body.confirmNotDelivered).toBeUndefined();
    expect(sentBodies[3].body.confirmNotDelivered).toBe(true);
    expect(sentBodies[4].body.confirmNotDelivered).toBeUndefined();
    expect(sentBodies[5].body.confirmNotDelivered).toBe(true);
    expect(sentBodies[6].body.confirmNotDelivered).toBeUndefined();
    expect(sentBodies[7].body.confirmNotDelivered).toBe(true);
    expect(sentBodies[8].body.confirmNotDelivered).toBeUndefined();
    expect(sentBodies[9].body.confirmNotDelivered).toBe(true);

    // 2. useCardReply: initial reply & decide omit confirmNotDelivered; explicit retryUnconfirmed after Verify sends confirmNotDelivered: true
    for (const mode of ['reply', 'decide'] as const) {
      const card = makeCard({
        id: `card-r3-cnd-${mode}`,
        askMessageId: `ask-cnd-${mode}`,
        items: [{ ask: 'Confirm window', defaultAction: 'Tonight', hasDefault: true, reversible: true, deadlinePkt: null }],
      });
      writeCardDraft(
        decisionDraftStorageKey(card.id),
        JSON.stringify({
          askMessageId: card.askMessageId,
          rows:
            mode === 'decide'
              ? {
                  '0': {
                    choice: 'default',
                    text: '',
                    baseAnsweredAt: null,
                    baseDefaultAction: 'Tonight',
                    baseAsk: 'Confirm window',
                  },
                }
              : {},
          reopened: [],
          note: mode === 'reply' ? 'Go with Tonight.' : '',
        })
      );

      const decideSpy = vi
        .spyOn(api, 'decideCard')
        .mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false))
        .mockResolvedValueOnce({
          ok: true,
          askSuperseded: false,
          allResolved: true,
          dispatchedMessage: 'Go with your default: Tonight',
          snapshot: snap,
        });
      const replySpy = vi
        .spyOn(api, 'replyCard')
        .mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false))
        .mockResolvedValueOnce({
          ok: true,
          askSuperseded: false,
          dispatchedMessage: 'Go with Tonight.',
          snapshot: snap,
        });
      const threadSpy = vi
        .spyOn(api, 'getThreadMessages')
        .mockResolvedValue({ ok: true, threadId: card.threadId!, messages: [] });

      let replyState!: CardReplyState;
      function Harness() {
        const decision = useDecisionDraft(card);
        replyState = useCardReply({ card, decision, onSnapshot: () => {}, timelineReady: true });
        return null;
      }
      renderToStaticMarkup(<Harness />);
      await replyState.submit();
      // Re-render to pick up persisted unconfirmed state from sessionStorage
      renderToStaticMarkup(<Harness />);
      expect(replyState.unconfirmed).not.toBeNull();
      await replyState.retryUnconfirmed();

      if (mode === 'decide') {
        expect(decideSpy).toHaveBeenCalledTimes(2);
        expect(decideSpy.mock.calls[0]?.[1]?.confirmNotDelivered).toBeUndefined();
        expect(decideSpy.mock.calls[1]?.[1]?.confirmNotDelivered).toBe(true);
        expect(decideSpy.mock.calls[1]?.[1]?.clientRequestId).toBe(
          decideSpy.mock.calls[0]?.[1]?.clientRequestId
        );
      } else {
        expect(replySpy).toHaveBeenCalledTimes(2);
        expect(replySpy.mock.calls[0]?.[2]?.confirmNotDelivered).toBeUndefined();
        expect(replySpy.mock.calls[1]?.[2]?.confirmNotDelivered).toBe(true);
        expect(replySpy.mock.calls[1]?.[2]?.clientRequestId).toBe(
          replySpy.mock.calls[0]?.[2]?.clientRequestId
        );
      }
      expect(threadSpy).toHaveBeenCalledTimes(1);
      decideSpy.mockRestore();
      replySpy.mockRestore();
      threadSpy.mockRestore();
    }

    // 3. CommsView: initial revision omits confirmNotDelivered; explicit Retry revision passes confirmNotDelivered: true
    const comm = makeComms({ id: 'comm-r3-cnd' });
    const confirmSpy = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false))
      .mockResolvedValueOnce({ ok: true, snapshot: snap });
    const firstRev = await executeCommsRevisionRequest({
      item: comm,
      note: 'Shorten opening',
      currentUncertain: null,
      confirmComms: confirmSpy as unknown as typeof api.confirmComms,
    });
    expect(firstRev.outcome).toBe('uncertain');
    expect(confirmSpy.mock.calls[0]?.[3]?.confirmNotDelivered).toBeUndefined();

    const retriedRev = await executeCommsRevisionRequest({
      item: comm,
      note: 'Shorten opening',
      currentUncertain: firstRev.uncertainRevision!,
      allowRetry: true,
      confirmNotDelivered: true,
      overrideClientRequestId: firstRev.clientRequestId,
      confirmComms: confirmSpy as unknown as typeof api.confirmComms,
    });
    expect(retriedRev.outcome).toBe('sent');
    expect(confirmSpy.mock.calls[1]?.[3]?.confirmNotDelivered).toBe(true);
    expect(confirmSpy.mock.calls[1]?.[3]?.clientRequestId).toBe(firstRev.clientRequestId);

    const commsSrc = readFileSync(new URL('../../components/CommsView.tsx', import.meta.url), 'utf8');
    expect(commsSrc).toMatch(/data-retry-revision[\s\S]{0,400}confirmNotDelivered:\s*true/);

    // 4. NewWorkstreamModal: initial launch payload omits confirmNotDelivered; explicit Retry launch sets confirmNotDelivered: true
    const initialLaunchPayload = buildWorkstreamLaunchPayload({
      projectId: 'proj-alpha',
      message: 'Audit rollout',
      selectedSub: 'default',
      model: '',
      effort: null,
      effortOptionId: null,
      useWorktree: false,
      worktreeRef: 'main',
      branchName: '',
      clientRequestId: 'ws-cnd-1',
    });
    expect(initialLaunchPayload.confirmNotDelivered).toBeUndefined();
    const retryLaunchPayload = buildWorkstreamLaunchPayload({
      projectId: 'proj-alpha',
      message: 'Audit rollout',
      selectedSub: 'default',
      model: '',
      effort: null,
      effortOptionId: null,
      useWorktree: false,
      worktreeRef: 'main',
      branchName: '',
      clientRequestId: 'ws-cnd-1',
      confirmNotDelivered: true,
    });
    expect(retryLaunchPayload.confirmNotDelivered).toBe(true);
    expect(retryLaunchPayload.clientRequestId).toBe('ws-cnd-1');

    const modalSrc = readFileSync(
      new URL('../../components/NewWorkstreamModal.tsx', import.meta.url),
      'utf8'
    );
    expect(modalSrc).toMatch(/data-retry-launch[\s\S]{0,300}confirmNotDelivered:\s*true/);
  });
});

describe('PR #12 Round 4 — Lane 4 Frontend fixes', () => {
  it('1. prevents staged approval from silently adopting a changed default after sync/reload and requires Review latest', async () => {
    const { entries } = installSessionStorage();
    const warningSpy = vi.spyOn(toast, 'warning').mockReturnValue('warn-default-changed');

    const initialCard = makeCard({
      id: 'card-r4-default-change',
      askMessageId: 'ask-r4-default',
      items: [
        {
          ask: 'Approve prod-db-cutover',
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: null,
        },
      ],
    });

    // Operator stages Approve when row.defaultAction === '' -> stamped with baseDefaultAction: ''
    writeCardDraft(
      decisionDraftStorageKey(initialCard.id),
      JSON.stringify({
        askMessageId: 'ask-r4-default',
        rows: {
          '0': {
            choice: 'approve',
            text: '',
            baseAnsweredAt: null,
            baseDefaultAction: '',
            baseAsk: 'Approve prod-db-cutover',
          },
        },
        reopened: [],
        note: '',
      })
    );

    // Control: before sync changes the default, Send is enabled and dispatches cleanly
    const initialRows = buildRowModels(initialCard);
    const initialDraft = parseStoredDraft(
      entries.get(decisionDraftStorageKey(initialCard.id)) ?? null,
      'ask-r4-default'
    );
    expect(isRowDraftStale(initialRows[0], initialDraft.rows['0'], false)).toBe(false);
    expect(buildSelections(initialRows, initialDraft).selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: '',
        expectedAsk: 'Approve prod-db-cutover',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);
    const initialSnap = makeSnapshot({ cards: [initialCard] });
    const initialHtml = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={initialCard}
          snapshot={initialSnap}
          nowMs={Date.parse(initialSnap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );
    expect(initialHtml).not.toContain('data-decision-row-conflict');
    const enabledSendBtn = initialHtml.match(/<button[^>]*data-send-decisions[^>]*>/)?.[0] ?? '';
    expect(enabledSendBtn).toBeTruthy();
    expect(enabledSendBtn).not.toMatch(/\sdisabled(?:="")?(?=[\s>])/);

    // Sync updates the SAME ask with a concrete defaultAction ("Deploy v2 to production")
    const updatedCard = makeCard({
      id: 'card-r4-default-change',
      askMessageId: 'ask-r4-default',
      items: [
        {
          ask: 'Approve prod-db-cutover',
          defaultAction: 'Deploy v2 to production',
          hasDefault: true,
          reversible: false,
          deadlinePkt: null,
        },
      ],
    });
    const updatedRows = buildRowModels(updatedCard);

    // Reload hydration keeps baseDefaultAction: '' (never overwritten by sync)
    const reloadedDraft = parseStoredDraft(
      entries.get(decisionDraftStorageKey(updatedCard.id)) ?? null,
      'ask-r4-default'
    );
    expect(reloadedDraft.rows['0']).toEqual({
      choice: 'approve',
      text: '',
      baseAnsweredAt: null,
      baseDefaultAction: '',
      baseAsk: 'Approve prod-db-cutover',
    });
    expect(rowDraftStaleReason(updatedRows[0], reloadedDraft.rows['0'], false)).toBe(
      'default_changed'
    );
    expect(isRowDraftStale(updatedRows[0], reloadedDraft.rows['0'], false)).toBe(true);

    // Direct buildSelections still emits expectedDefaultAction: '' (NEVER "Deploy v2 to production")
    expect(buildSelections(updatedRows, reloadedDraft).selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: '',
        expectedAsk: 'Approve prod-db-cutover',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);

    // CardDetail renders [data-decision-row-conflict] with changed-default copy + Review latest, and disables Send
    const updatedSnap = makeSnapshot({ cards: [updatedCard] });
    const conflictHtml = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={updatedCard}
          snapshot={updatedSnap}
          nowMs={Date.parse(updatedSnap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );
    expect(conflictHtml).toContain('data-decision-row-conflict');
    expect(conflictHtml).toContain('data-conflict-reason="default_changed"');
    expect(conflictHtml).toContain("The agent&#x27;s proposed default changed — review before sending");
    expect(conflictHtml).toContain('data-review-latest-decision');
    expect(conflictHtml).toContain('Review latest');
    const disabledSendBtn = conflictHtml.match(/<button[^>]*data-send-decisions[^>]*>/)?.[0] ?? '';
    expect(disabledSendBtn).toMatch(/\sdisabled(?:="")?(?=[\s>])/);

    // Blind submit is blocked and never enqueues
    const enqueue = vi.fn();
    let staleReply!: CardReplyState;
    function StaleHarness() {
      const decision = useDecisionDraft(updatedCard);
      staleReply = useCardReply({
        card: updatedCard,
        decision,
        onSnapshot: () => {},
        queue: { enqueue } as unknown as MessageQueueState,
      });
      return null;
    }
    renderToStaticMarkup(<StaleHarness />);
    expect(await staleReply.submit()).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
    expect(warningSpy).toHaveBeenCalled();

    // Clicking "Review latest" clears the stale choice so operator consciously re-selects against the new default
    const afterReview = applyReviewLatestToDraft(updatedRows[0], reloadedDraft);
    expect(afterReview.rows['0']).toBeUndefined();
    expect(isRowDraftStale(updatedRows[0], afterReview.rows['0'], false)).toBe(false);

    // Re-staging Approve against the new proposal stamps baseDefaultAction: 'Deploy v2 to production' and re-enables Send
    const reselectedDraft = {
      ...afterReview,
      rows: {
        '0': {
          choice: 'approve' as const,
          text: '',
          baseAnsweredAt: null,
          baseDefaultAction: 'Deploy v2 to production',
          baseAsk: 'Approve prod-db-cutover',
        },
      },
    };
    writeCardDraft(decisionDraftStorageKey(updatedCard.id), JSON.stringify(reselectedDraft));
    expect(isRowDraftStale(updatedRows[0], reselectedDraft.rows['0'], false)).toBe(false);
    expect(buildSelections(updatedRows, reselectedDraft).selections).toEqual([
      {
        index: 0,
        choice: 'approve',
        expectedDefaultAction: 'Deploy v2 to production',
        expectedAsk: 'Approve prod-db-cutover',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);
    const recoveredHtml = renderToStaticMarkup(
      <FluidProvider>
        <CardDetail
          card={updatedCard}
          snapshot={updatedSnap}
          nowMs={Date.parse(updatedSnap.syncedAt)}
          workspaceLabel="Alpha Workspace"
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
          onBack={() => {}}
        />
      </FluidProvider>
    );
    expect(recoveredHtml).not.toContain('data-decision-row-conflict');
    const recoveredSendBtn = recoveredHtml.match(/<button[^>]*data-send-decisions[^>]*>/)?.[0] ?? '';
    expect(recoveredSendBtn).not.toMatch(/\sdisabled(?:="")?(?=[\s>])/);

    // Legacy stored draft lacking baseDefaultAction while row.hasDefault is true is also conservatively stale
    writeCardDraft(
      decisionDraftStorageKey(updatedCard.id),
      JSON.stringify({
        askMessageId: 'ask-r4-default',
        rows: { '0': { choice: 'approve', text: '', baseAnsweredAt: null } },
        reopened: [],
        note: '',
      })
    );
    const legacyDraft = parseStoredDraft(
      entries.get(decisionDraftStorageKey(updatedCard.id)) ?? null,
      'ask-r4-default'
    );
    expect(isRowDraftStale(updatedRows[0], legacyDraft.rows['0'], false)).toBe(true);
    expect(rowDraftStaleReason(updatedRows[0], legacyDraft.rows['0'], false)).toBe(
      'default_changed'
    );
  });

  it('2. creates fresh retryable chunk loads with cache-busted browser URLs and wires ChunkErrorBoundary Retry for CSV/HTML previews', async () => {
    // 1. URL resolution in browser environments: error message, modulepreload fallback, loader fallback, and cross-origin rejection
    const fromChromeErr = resolveRetryModuleUrl({
      attempt: 1,
      chunkName: 'CsvTable',
      origin: 'http://127.0.0.1:8470',
      locationHref: 'http://127.0.0.1:8470/',
      lastError: new TypeError(
        'Failed to fetch dynamically imported module: http://127.0.0.1:8470/assets/CsvTable-CMtS5E1L.js'
      ),
      now: () => 1700000000001,
    });
    expect(fromChromeErr).toBe(
      'http://127.0.0.1:8470/assets/CsvTable-CMtS5E1L.js?retry=1&t=1700000000001'
    );

    // Second retry strips prior retry/t query params rather than stacking duplicates
    const fromSecondRetryErr = resolveRetryModuleUrl({
      attempt: 2,
      chunkName: 'CsvTable',
      origin: 'http://127.0.0.1:8470',
      locationHref: 'http://127.0.0.1:8470/',
      lastError: new TypeError(
        'Failed to fetch dynamically imported module: http://127.0.0.1:8470/assets/CsvTable-CMtS5E1L.js?retry=1&t=1700000000001'
      ),
      now: () => 1700000000002,
    });
    expect(fromSecondRetryErr).toBe(
      'http://127.0.0.1:8470/assets/CsvTable-CMtS5E1L.js?retry=2&t=1700000000002'
    );

    // Safari error message omits URL -> falls back to Vite's <link rel="modulepreload">
    const fromPreload = resolveRetryModuleUrl({
      attempt: 1,
      chunkName: 'HtmlPreview',
      origin: 'http://127.0.0.1:8470',
      locationHref: 'http://127.0.0.1:8470/',
      lastError: new TypeError('Importing a module script failed.'),
      preloadHrefs: ['/assets/CsvTable-CMtS5E1L.js', '/assets/HtmlPreview-DzxR3BrC.js'],
      now: () => 1700000000003,
    });
    expect(fromPreload).toBe(
      'http://127.0.0.1:8470/assets/HtmlPreview-DzxR3BrC.js?retry=1&t=1700000000003'
    );

    // Cross-origin URLs in error messages are NEVER dynamically imported
    const crossOrigin = resolveRetryModuleUrl({
      attempt: 1,
      chunkName: 'CsvTable',
      origin: 'http://127.0.0.1:8470',
      locationHref: 'http://127.0.0.1:8470/',
      lastError: new TypeError(
        'Failed to fetch dynamically imported module: https://evil.example.invalid/assets/CsvTable-abc.js'
      ),
      preloadHrefs: [],
    });
    expect(crossOrigin).toBeNull();

    // 2. Non-browser / Vitest fallback: retry() builds a brand new React.lazy that re-invokes loader()
    const FakeView = () => createElement('div', null, 'Recovered');
    const loader = vi
      .fn<() => Promise<{ default: typeof FakeView }>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValueOnce({ default: FakeView });
    const handle = createRetryableLazy(loader, { chunkName: 'CsvTable' });
    const firstLazy = handle.getComponent();
    expect(handle.getAttempt()).toBe(0);
    // Invoke initial React.lazy payload loader directly (simulating React Suspense)
    const initLazy = (comp: unknown) => {
      const payload = (comp as { _payload: { _result: () => Promise<unknown> } })._payload;
      return payload._result();
    };
    await expect(initLazy(firstLazy)).rejects.toThrow(/Failed to fetch/);
    expect(loader).toHaveBeenCalledTimes(1);

    // Clicking Retry advances attempt and creates a distinct React.lazy that calls loader() again
    expect(handle.retry(new TypeError('Failed to fetch dynamically imported module'))).toBe(1);
    const secondLazy = handle.getComponent();
    expect(secondLazy).not.toBe(firstLazy);
    const mod = (await initLazy(secondLazy)) as { default: typeof FakeView };
    expect(mod.default).toBe(FakeView);
    expect(loader).toHaveBeenCalledTimes(2);

    // 3. Browser production flow: Retry calls importUrl with ?retry=1 -> if still blocked, Retry 2 calls ?retry=2 -> recovers
    vi.stubGlobal('window', {
      location: { origin: 'http://127.0.0.1:8470', href: 'http://127.0.0.1:8470/' },
    });
    const browserErr = new TypeError(
      'Failed to fetch dynamically imported module: http://127.0.0.1:8470/assets/HtmlPreview-DzxR3BrC.js'
    );
    const prodLoader = vi
      .fn<() => Promise<{ default: typeof FakeView }>>()
      .mockRejectedValueOnce(browserErr);
    const importUrl = vi
      .fn<(url: string) => Promise<{ default: typeof FakeView }>>()
      .mockRejectedValueOnce(
        new TypeError(
          'Failed to fetch dynamically imported module: http://127.0.0.1:8470/assets/HtmlPreview-DzxR3BrC.js?retry=1&t=100'
        )
      )
      .mockResolvedValueOnce({ default: FakeView });
    let tick = 100;
    const prodHandle = createRetryableLazy(prodLoader, {
      chunkName: 'HtmlPreview',
      importUrl,
      now: () => tick,
    });
    await expect(initLazy(prodHandle.getComponent())).rejects.toThrow(/HtmlPreview/);
    prodHandle.retry(browserErr);
    await expect(initLazy(prodHandle.getComponent())).rejects.toThrow(/retry=1/);
    expect(importUrl).toHaveBeenNthCalledWith(
      1,
      'http://127.0.0.1:8470/assets/HtmlPreview-DzxR3BrC.js?retry=1&t=100'
    );
    tick = 200;
    prodHandle.retry();
    const recoveredMod = (await initLazy(prodHandle.getComponent())) as {
      default: typeof FakeView;
    };
    expect(recoveredMod.default).toBe(FakeView);
    expect(importUrl).toHaveBeenNthCalledWith(
      2,
      'http://127.0.0.1:8470/assets/HtmlPreview-DzxR3BrC.js?retry=2&t=200'
    );

    // 4. ChunkErrorBoundary Retry button invokes onRetry(error) and resets boundary state
    const onRetry = vi.fn();
    const boundary = new ChunkErrorBoundary({
      inline: true,
      inFlow: true,
      label: 'table preview',
      fallback: <pre data-chunk-raw-fallback="csv">a,b</pre>,
      onRetry,
      children: <div data-recovered="true">Table</div>,
    });
    boundary.state = {
      ...boundary.state,
      ...ChunkErrorBoundary.getDerivedStateFromError(browserErr),
    };
    boundary.setState = vi.fn((patch) => {
      boundary.state = {
        ...boundary.state,
        ...(typeof patch === 'function' ? patch(boundary.state, boundary.props) : patch),
      };
    });
    const rendered = boundary.render() as React.ReactElement;
    // Locate the data-chunk-retry button inside the React tree and invoke its onClick handler
    const findRetryOnClick = (node: unknown): (() => void) | null => {
      if (!node || typeof node !== 'object') return null;
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findRetryOnClick(item);
          if (hit) return hit;
        }
        return null;
      }
      const el = node as { props?: { 'data-chunk-retry'?: boolean; onClick?: () => void; children?: unknown } };
      if (el.props?.['data-chunk-retry'] && typeof el.props.onClick === 'function') {
        return el.props.onClick;
      }
      return findRetryOnClick(el.props?.children);
    };
    const clickRetry = findRetryOnClick(rendered);
    expect(clickRetry).toBeTypeOf('function');
    clickRetry!();
    expect(onRetry).toHaveBeenCalledWith(browserErr);
    expect(boundary.state.hasError).toBe(false);

    // RichContent wires onRetry for all CSV and HTML ChunkErrorBoundaries
    const richSrc = readFileSync(
      new URL('../../components/rich/RichContent.tsx', import.meta.url),
      'utf8'
    );
    expect(richSrc).toContain('createRetryableLazy');
    expect(richSrc).toContain('onRetry={retryCsvTableChunk}');
    expect(richSrc).toContain('onRetry={retryHtmlPreviewChunk}');
  });

  it('3. preserves and restores the open card across automatic and manual chunk-recovery reloads', () => {
    const { entries } = installSessionStorage();

    const releaseCard = makeCard({
      id: 'card-release',
      priority: 'urgent',
      title: 'Release Thread: Approve rollout',
      summary: 'Approve production rollout',
      threadTitle: 'Release Thread',
      updatedAt: '2026-12-20T05:00:00.000Z',
    });
    const reportingCard = makeCard({
      id: 'card-reporting',
      priority: 'normal',
      title: 'Reporting Thread: Review quarterly metrics',
      summary: 'Review quarterly metrics CSV and HTML report',
      threadTitle: 'Reporting Thread',
      updatedAt: '2026-12-20T04:00:00.000Z',
    });
    const snap = makeSnapshot({ cards: [releaseCard, reportingCard] });

    // 1. Automatic chunk reload (tryGuardedChunkReload) persists the active open card ID
    setActiveChunkRecoveryCardId(reportingCard.id);
    const reloadSpy = vi.fn();
    expect(tryGuardedChunkReload({ nowMs: 100_000, reload: reloadSpy })).toBe(true);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(entries.get(CHUNK_RELOAD_CARD_STORAGE_KEY)).toBe(reportingCard.id);
    expect(peekChunkReloadCardId()).toBe(reportingCard.id);

    // 2. After reload, InboxView with selectedCardId=null renders Reporting Thread (NOT Release Thread!)
    const restoredHtml = renderToStaticMarkup(
      <FluidProvider>
        <InboxView
          snapshot={snap}
          workspaceFilter="all"
          selectedCardId={null}
          jumpRequest={null}
          paletteOpen={false}
          onSelectCard={() => {}}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
        />
      </FluidProvider>
    );
    expect(restoredHtml).toContain('Review quarterly metrics CSV and HTML report');
    // The active queue row highlights Reporting Thread, not Release Thread
    expect(restoredHtml).toMatch(/aria-current="true"[^>]*data-card-id="card-reporting"/);
    expect(restoredHtml).not.toMatch(/aria-current="true"[^>]*data-card-id="card-release"/);

    // 3. Explicit deep link (?card=card-release) still takes precedence over stored chunk-reload card
    const deepLinkHtml = renderToStaticMarkup(
      <FluidProvider>
        <InboxView
          snapshot={snap}
          workspaceFilter="all"
          selectedCardId={releaseCard.id}
          jumpRequest={{ cardId: releaseCard.id, nonce: 1 }}
          paletteOpen={false}
          onSelectCard={() => {}}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
        />
      </FluidProvider>
    );
    expect(deepLinkHtml).toMatch(/aria-current="true"[^>]*data-card-id="card-release"/);

    // 4. Consuming the stored card ID clears it so later normal reloads open the first card
    expect(consumeChunkReloadCardId()).toBe(reportingCard.id);
    expect(peekChunkReloadCardId()).toBeNull();

    // 5. Manual Reload button in ChunkErrorBoundary also persists the active open card ID before reloading
    setActiveChunkRecoveryCardId(reportingCard.id);
    const manualReloadSpy = vi.fn();
    const boundary = new ChunkErrorBoundary({
      inline: true,
      inFlow: true,
      label: 'table preview',
      fallback: <pre data-chunk-raw-fallback="csv">a,b</pre>,
      onManualReload: manualReloadSpy,
      children: null,
    });
    boundary.state = {
      ...boundary.state,
      ...ChunkErrorBoundary.getDerivedStateFromError(
        new TypeError('Failed to fetch dynamically imported module')
      ),
    };
    const rendered = boundary.render() as React.ReactElement;
    const findReloadOnClick = (node: unknown): (() => void) | null => {
      if (!node || typeof node !== 'object') return null;
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findReloadOnClick(item);
          if (hit) return hit;
        }
        return null;
      }
      const el = node as { props?: { 'data-chunk-reload'?: boolean; onClick?: () => void; children?: unknown } };
      if (el.props?.['data-chunk-reload'] && typeof el.props.onClick === 'function') {
        return el.props.onClick;
      }
      return findReloadOnClick(el.props?.children);
    };
    const clickReload = findReloadOnClick(rendered);
    expect(clickReload).toBeTypeOf('function');
    clickReload!();
    expect(manualReloadSpy).toHaveBeenCalledTimes(1);
    expect(entries.get(CHUNK_RELOAD_CARD_STORAGE_KEY)).toBe(reportingCard.id);

    // 6. Snoozed/closed card restoration switches statusTab automatically so the card is visible
    const snoozedCard = makeCard({
      id: 'card-snoozed-report',
      status: 'snoozed',
      snoozedUntil: '2026-12-21T05:00:00.000Z',
      title: 'Snoozed Report',
      summary: 'Snoozed report details preserved across reload',
    });
    persistChunkReloadCardId(snoozedCard.id);
    const snoozedSnap = makeSnapshot({ cards: [releaseCard, snoozedCard] });
    const snoozedHtml = renderToStaticMarkup(
      <FluidProvider>
        <InboxView
          snapshot={snoozedSnap}
          workspaceFilter="all"
          selectedCardId={null}
          jumpRequest={null}
          paletteOpen={false}
          onSelectCard={() => {}}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
        />
      </FluidProvider>
    );
    expect(snoozedHtml).toContain('Snoozed report details preserved across reload');
    expect(snoozedHtml).toMatch(/aria-current="true"[^>]*data-card-id="card-snoozed-report"/);
  });

  it('4. preserves queue slot order on edit (head failed, middle while #1 sending, and across reload) and clarifies OptimisticChatRows queue resume controls', async () => {
    installSessionStorage();
    vi.spyOn(toast, 'info').mockReturnValue('info-q');
    vi.spyOn(toast, 'success').mockReturnValue('ok-q');
    vi.spyOn(toast, 'error').mockReturnValue('err-q');

    const card = makeCard({
      id: 'card-r4-queue-edit',
      askMessageId: 'ask-r4-q',
      threadId: 'th-r4-q',
    });
    const makeReplyPayload = (text: string): QueueDispatchPayload => ({
      kind: 'reply',
      text,
      outgoingText: text,
      expectedAskMessageId: card.askMessageId ?? null,
      markDone: false,
      lane: null,
      attachments: [],
    });

    // 1. Pure FIFO order preservation: head failed item (#1 of 2) updated IN PLACE at index 0
    const q1 = createQueuedMessageItem(card.id, makeReplyPayload('1. Only review page one.'), '2026-12-20T05:00:00.000Z', 'opt-1');
    const q2 = createQueuedMessageItem(card.id, makeReplyPayload('2. Start that review.'), '2026-12-20T05:00:01.000Z', 'opt-2');
    const failedQueue = markQueueItemFailed(
      [q1, q2],
      'opt-1',
      { message: 'Pre-dispatch error (503)', status: 503, timedOut: false }
    );
    const updatedHead = updateQueueItemInPlace(
      failedQueue,
      'opt-1',
      makeReplyPayload('1. Only review page two.'),
      'req-1-edited'
    );
    expect(updatedHead.map((i) => [i.id, i.text, i.delivery])).toEqual([
      ['opt-1', '1. Only review page two.', 'queued'],
      ['opt-2', '2. Start that review.', 'queued'],
    ]);
    expect(updatedHead[0].payload.clientRequestId).toBe('req-1-edited');
    expect(updatedHead[0].errorMessage).toBeNull();

    // 2. Pure FIFO order preservation: middle item (#2 of 3) while #1 is in flight stays at index 1
    //    and nextDispatchableItem holds #2 and #3 while #2 is being edited even after #1 finishes
    const m1 = createQueuedMessageItem(card.id, makeReplyPayload('1. First in flight.'), '2026-12-20T05:01:00.000Z', 'mid-1');
    const m2 = createQueuedMessageItem(card.id, makeReplyPayload('2. Original middle.'), '2026-12-20T05:01:01.000Z', 'mid-2');
    const m3 = createQueuedMessageItem(card.id, makeReplyPayload('3. Third trailing.'), '2026-12-20T05:01:02.000Z', 'mid-3');
    let midQueue = markQueueItemSending([m1, m2, m3], 'mid-1');
    expect(nextDispatchableItem(midQueue, 'mid-2')).toBeNull();
    // Even if #1 finishes while #2 is still open in composer, #2 and #3 wait for the edit
    const afterM1Sent = markQueueItemSent(midQueue, 'mid-1', Date.now());
    expect(nextDispatchableItem(afterM1Sent, 'mid-2')).toBeNull();
    // Submitting edited #2 replaces index 1 in place between #1 and #3
    midQueue = updateQueueItemInPlace(midQueue, 'mid-2', makeReplyPayload('2. Edited middle.'));
    expect(midQueue.map((i) => [i.id, i.text, i.delivery])).toEqual([
      ['mid-1', '1. First in flight.', 'sending'],
      ['mid-2', '2. Edited middle.', 'queued'],
      ['mid-3', '3. Third trailing.', 'queued'],
    ]);
    // Once #1 finishes, FIFO dispatches #2 (edited) BEFORE #3
    const afterM1Done = markQueueItemSent(midQueue, 'mid-1', Date.now());
    expect(nextDispatchableItem(afterM1Done, null)?.id).toBe('mid-2');
    const afterM2Done = markQueueItemSent(afterM1Done, 'mid-2', Date.now());
    expect(nextDispatchableItem(afterM2Done, null)?.id).toBe('mid-3');

    // 3. End-to-end hook + sessionStorage reload test for #1 failed + #2 queued -> Edit #1 -> reload mid-edit -> submit -> reload -> Send delivers #1 then #2
    setCardOutboxItems(card.id, () => failedQueue);
    const restoredCalls: Array<{ text: string; replaceExisting?: boolean }> = [];
    const dispatchedTexts: string[] = [];
    const snap = makeSnapshot({ cards: [card] });
    const replySpy = vi.spyOn(api, 'replyCard').mockImplementation(async (_cardId, text) => {
      dispatchedTexts.push(text);
      return { ok: true, askSuperseded: false, dispatchedMessage: text, snapshot: snap };
    });

    let queueState!: MessageQueueState;
    function QueueHarness() {
      queueState = useMessageQueue({
        card,
        timelineMessages: [],
        onSnapshot: () => {},
        onRestoreDraft: (text, _files, _decisions, _attachments, opts) => {
          restoredCalls.push({ text, replaceExisting: opts?.replaceExisting });
        },
        disableInternalPolling: true,
      });
      return null;
    }

    renderToStaticMarkup(<QueueHarness />);
    // Click Edit on failed head item #1
    queueState.editItem('opt-1');
    expect(restoredCalls).toEqual([{ text: '1. Only review page one.', replaceExisting: false }]);
    expect(getCardEditingItemId(card.id)).toBe('opt-1');
    expect(isCardOutboxPaused(card.id)).toBe(true);
    expect(getCardOutboxItems(card.id).map((i) => i.id)).toEqual(['opt-1', 'opt-2']);

    // Simulate reload MID-EDIT: slot order and editingItemId survive reload cleanly
    resetOutboxMemoryForTest();
    expect(getCardOutboxItems(card.id).map((i) => [i.id, i.text])).toEqual([
      ['opt-1', '1. Only review page one.'],
      ['opt-2', '2. Start that review.'],
    ]);
    expect(getCardEditingItemId(card.id)).toBe('opt-1');
    expect(isCardOutboxPaused(card.id)).toBe(true);

    // Re-mount after reload and submit edited #1 -> updates slot 0 IN PLACE (NOT behind #2!)
    renderToStaticMarkup(<QueueHarness />);
    queueState.enqueue(makeReplyPayload('1. Only review page two.'));
    expect(getCardEditingItemId(card.id)).toBeNull();
    expect(isCardOutboxPaused(card.id)).toBe(true);
    expect(getCardOutboxItems(card.id).map((i) => [i.id, i.text, i.delivery])).toEqual([
      ['opt-1', '1. Only review page two.', 'queued'],
      ['opt-2', '2. Start that review.', 'queued'],
    ]);

    // Simulate reload AFTER editing #1 (before clicking Send queue) -> order still #1 then #2!
    resetOutboxMemoryForTest();
    expect(getCardOutboxItems(card.id).map((i) => [i.id, i.text])).toEqual([
      ['opt-1', '1. Only review page two.'],
      ['opt-2', '2. Start that review.'],
    ]);
    expect(isCardOutboxPaused(card.id)).toBe(true);

    // Click Send queue (2) on head item -> delivers #1 FIRST, then #2 SECOND!
    renderToStaticMarkup(<QueueHarness />);
    queueState.retryItem('opt-1');
    await new Promise((r) => setTimeout(r, 20));
    expect(dispatchedTexts).toEqual(['1. Only review page two.', '2. Start that review.']);
    expect(replySpy).toHaveBeenCalledTimes(2);

    // 4. OptimisticChatRows resume/send button rules & multi-item labels
    const renderRows = (opts: {
      items: ReturnType<typeof createQueuedMessageItem>[];
      paused?: boolean;
      editingItemId?: string | null;
    }) =>
      renderToStaticMarkup(
        <FluidProvider>
          <OptimisticChatRows
            items={opts.items}
            paused={opts.paused ?? false}
            editingItemId={opts.editingItemId ?? null}
            agentWorking={false}
            onRetry={() => {}}
            onEdit={() => {}}
            onCancelEdit={() => {}}
            onCancelQueued={() => {}}
          />
        </FluidProvider>
      );

    // (a) 2 paused items -> Send queue (2) ONLY on head #1, NOT on #2; Edit & Cancel on BOTH
    const pausedTwoHtml = renderRows({ items: updatedHead, paused: true });
    expect(pausedTwoHtml).toContain('data-resume-queued="opt-1"');
    expect(pausedTwoHtml).toContain('Send queue (2)');
    expect(pausedTwoHtml).not.toContain('data-resume-queued="opt-2"');
    expect(pausedTwoHtml).toContain('data-edit-queued="opt-1"');
    expect(pausedTwoHtml).toContain('data-cancel-queued="opt-1"');
    expect(pausedTwoHtml).toContain('data-edit-queued="opt-2"');
    expect(pausedTwoHtml).toContain('data-cancel-queued="opt-2"');

    // (b) 1 paused item -> plain "Send" (no queue count)
    const pausedOneHtml = renderRows({ items: [updatedHead[0]], paused: true });
    expect(pausedOneHtml).toContain('data-resume-queued="opt-1"');
    expect(pausedOneHtml).toContain('>Send<');
    expect(pausedOneHtml).not.toContain('Send queue (');

    // (c) Failed head + 1 trailing queued -> Retry queue (2) ONLY on head #1; NO Send on #2; Edit & Cancel on both
    const failedTwoHtml = renderRows({ items: failedQueue, paused: false });
    expect(failedTwoHtml).toContain('data-retry-message="opt-1"');
    expect(failedTwoHtml).toContain('Retry queue (2)');
    expect(failedTwoHtml).not.toContain('data-resume-queued="opt-2"');
    expect(failedTwoHtml).toContain('data-edit-message="opt-1"');
    expect(failedTwoHtml).toContain('data-edit-queued="opt-2"');
    expect(failedTwoHtml).toContain('data-cancel-queued="opt-2"');

    // (d) Single failed item -> plain "Retry"
    const failedOneHtml = renderRows({ items: [failedQueue[0]], paused: false });
    expect(failedOneHtml).toContain('data-retry-message="opt-1"');
    expect(failedOneHtml).toContain('>Retry<');
    expect(failedOneHtml).not.toContain('Retry queue (');

    // (e) Actively editing head #1 -> shows Editing in composer + Cancel edit, hides Send/Retry on #1 and #2
    const editingHeadHtml = renderRows({ items: updatedHead, paused: true, editingItemId: 'opt-1' });
    expect(editingHeadHtml).toContain('data-editing-queued="true"');
    expect(editingHeadHtml).toContain('Editing in composer');
    expect(editingHeadHtml).toContain('data-cancel-edit="opt-1"');
    expect(editingHeadHtml).not.toContain('data-resume-queued=');
    expect(editingHeadHtml).toContain('data-edit-queued="opt-2"');
    expect(editingHeadHtml).toContain('data-cancel-queued="opt-2"');

    // (f) Paused #1 while #2 is being edited -> head #1 shows "Send" (count 1, stops before #2)
    const editingSecondHtml = renderRows({ items: updatedHead, paused: true, editingItemId: 'opt-2' });
    expect(editingSecondHtml).toContain('data-resume-queued="opt-1"');
    expect(editingSecondHtml).not.toContain('Send queue (2)');
    expect(editingSecondHtml).toContain('data-cancel-edit="opt-2"');
  });

  it('5. renders amber Unconfirmed pill on InboxQueue for uncertain 504/connection timeouts and reserves red Send failed for definite failures', () => {
    installSessionStorage();
    const unconfirmedCard = makeCard({
      id: 'card-r4-unconfirmed',
      askMessageId: 'ask-r4-unc',
      title: 'Timeout Thread: Approve plan',
      summary: 'Waiting on uncertain 504 reply',
    });
    const definiteFailedCard = makeCard({
      id: 'card-r4-definite-fail',
      askMessageId: 'ask-r4-def',
      title: 'Definite Fail Thread: Approve plan',
      summary: 'Definite pre-delivery rejection',
    });
    const persistedOnlyCard = makeCard({
      id: 'card-r4-persisted-unc',
      askMessageId: 'ask-r4-pers',
      title: 'Persisted Unconfirmed Thread',
      summary: 'Persisted unconfirmed record only',
    });
    const stalePersistedCard = makeCard({
      id: 'card-r4-stale-unc',
      askMessageId: 'ask-r4-new',
      title: 'Stale Unconfirmed Thread',
      summary: 'Newer ask supersedes old unconfirmed record',
    });

    const mkPayload = (text: string, askMessageId: string): QueueDispatchPayload => ({
      kind: 'reply',
      text,
      outgoingText: text,
      expectedAskMessageId: askMessageId,
      markDone: false,
      lane: null,
      attachments: [],
    });

    setCardOutboxItems(unconfirmedCard.id, () =>
      markQueueItemFailed(
        [createQueuedMessageItem(unconfirmedCard.id, mkPayload('Proceed', 'ask-r4-unc'), '2026-12-20T05:00:00Z', 'opt-unc')],
        'opt-unc',
        { message: 'Timed out waiting for T3 (504)', status: 504, timedOut: true }
      )
    );
    setCardOutboxItems(definiteFailedCard.id, () =>
      markQueueItemFailed(
        [createQueuedMessageItem(definiteFailedCard.id, mkPayload('Proceed', 'ask-r4-def'), '2026-12-20T05:00:00Z', 'opt-def')],
        'opt-def',
        { message: 'Pre-dispatch storage unavailable', status: 503, timedOut: false }
      )
    );
    window.sessionStorage.setItem(
      `ci.unconfirmed.${persistedOnlyCard.id}`,
      JSON.stringify({ expectedAskMessageId: 'ask-r4-pers', outgoing: 'Proceed' })
    );
    window.sessionStorage.setItem(
      `ci.unconfirmed.${stalePersistedCard.id}`,
      JSON.stringify({ expectedAskMessageId: 'ask-r4-older', outgoing: 'Proceed' })
    );

    const snap = makeSnapshot({
      cards: [unconfirmedCard, definiteFailedCard, persistedOnlyCard, stalePersistedCard],
    });
    const html = renderToStaticMarkup(
      <FluidProvider>
        <InboxView
          snapshot={snap}
          workspaceFilter="all"
          selectedCardId={unconfirmedCard.id}
          jumpRequest={null}
          paletteOpen={false}
          onSelectCard={() => {}}
          onSnapshot={() => {}}
          onOpenHealth={() => {}}
        />
      </FluidProvider>
    );

    const rowFor = (cardId: string) => {
      const m = html.match(new RegExp(`<button[^>]*data-card-id="${cardId}"[\\s\\S]*?</button>`));
      return m?.[0] ?? '';
    };

    const uncRow = rowFor(unconfirmedCard.id);
    expect(uncRow).toContain('data-queue-outbox="unconfirmed"');
    expect(uncRow).toContain('data-tone="high"');
    expect(uncRow).toContain('Unconfirmed');
    expect(uncRow).not.toContain('Send failed');

    const defRow = rowFor(definiteFailedCard.id);
    expect(defRow).toContain('data-queue-outbox="failed"');
    expect(defRow).toContain('data-tone="urgent"');
    expect(defRow).toContain('Send failed');
    expect(defRow).not.toContain('data-queue-outbox="unconfirmed"');

    const persRow = rowFor(persistedOnlyCard.id);
    expect(persRow).toContain('data-queue-outbox="unconfirmed"');
    expect(persRow).toContain('Unconfirmed');
    expect(persRow).not.toContain('Send failed');

    const staleRow = rowFor(stalePersistedCard.id);
    expect(staleRow).not.toContain('data-queue-outbox="unconfirmed"');
    expect(staleRow).not.toContain('Send failed');
  });

  it('6. renders distinct priority SignalMeter and ToneBadge urgency cues on Workstreams Blocked on you rows matching Needs you', () => {
    const priorities = [
      { priority: 'urgent' as const, bars: '4', label: 'Urgent', fill: 'var(--u-urgent)' },
      { priority: 'high' as const, bars: '3', label: 'High', fill: 'var(--u-high)' },
      { priority: 'normal' as const, bars: '2', label: 'Normal', fill: 'var(--u-normal)' },
      { priority: 'low' as const, bars: '1', label: 'Low', fill: 'var(--u-low)' },
    ];

    const cards = priorities.map(({ priority }, i) =>
      makeCard({
        id: `card-prio-${priority}`,
        threadId: `th-prio-${priority}`,
        priority,
        basePriority: priority,
        dueAt: null,
        items: [],
        title: `Undated ${priority} thread`,
        summary: `Undated ${priority} decision`,
        askCreatedAt: `2026-12-20T0${i + 1}:00:00.000Z`,
      })
    );
    const blockedStreams = priorities.map(({ priority }) =>
      makeWorkstream({
        id: `ws-prio-${priority}`,
        threadId: `th-prio-${priority}`,
        title: `Stream ${priority}`,
        status: 'needs_you',
        blockedOnMeCount: 1,
        blockedOnMeSummary: [`Undated ${priority} decision`],
      })
    );
    const runningStream = makeWorkstream({
      id: 'ws-running-clean',
      threadId: 'th-running-clean',
      title: 'Background Stream',
      status: 'running',
      hasActiveRun: true,
      blockedOnMeCount: 0,
      blockedOnMeSummary: [],
    });

    const snap = makeSnapshot({
      cards,
      workstreams: [...blockedStreams, runningStream],
    });

    const html = renderToStaticMarkup(
      <FluidProvider>
        <WorkstreamsView
          snapshot={snap}
          workspaceFilter="all"
          onSnapshot={() => {}}
          onJumpToCard={() => {}}
          onSettle={() => {}}
          settlingThreadIds={{}}
          nowMs={Date.parse('2026-12-20T05:00:00.000Z')}
        />
      </FluidProvider>
    );

    const streamChunk = (wsId: string) => {
      const idx = html.indexOf(`data-workstream-id="${wsId}"`);
      expect(idx, wsId).toBeGreaterThan(-1);
      const nextIdx = html.indexOf('data-workstream-id="', idx + 25);
      return nextIdx === -1 ? html.slice(idx) : html.slice(idx, nextIdx);
    };

    for (const { priority, bars, label, fill } of priorities) {
      const row = streamChunk(`ws-prio-${priority}`);
      expect(row).toContain(`data-urgency="${priority}"`);
      expect(row).toContain(`data-signal-level="${priority}"`);
      expect(row).toContain(`data-signal-bars="${bars}"`);
      expect(row).toContain(`background-color:${fill}`);
      expect(row).toContain(`data-workstream-urgency="${priority}"`);
      expect(row).toContain(`data-tone="${priority}"`);
      expect(row).toContain(`>${label}<`);
      expect(row).toContain('data-workstream-deadline');
      expect(row).toContain('No deadline');
    }

    // Running (non-blocked) stream keeps its active dot without a blocking urgency badge
    const runningRow = streamChunk('ws-running-clean');
    expect(runningRow).not.toContain('data-workstream-urgency=');
    expect(runningRow).not.toContain('data-signal-level=');
  });

  it('7. shows distinct priority SignalMeter, ToneBadge, and accessible aria-label on CommandPalette Needs You search results', () => {
    const priorities = [
      { priority: 'urgent' as const, bars: '4', label: 'Urgent', fill: 'var(--u-urgent)' },
      { priority: 'high' as const, bars: '3', label: 'High', fill: 'var(--u-high)' },
      { priority: 'normal' as const, bars: '2', label: 'Normal', fill: 'var(--u-normal)' },
      { priority: 'low' as const, bars: '1', label: 'Low', fill: 'var(--u-low)' },
    ];
    const cards = priorities.map(({ priority }) =>
      makeCard({
        id: `card-pal-${priority}`,
        priority,
        basePriority: priority,
        dueAt: null,
        items: [],
        summary: `Palette ${priority} task`,
      })
    );
    const snap = makeSnapshot({ cards, workstreams: [], comms: [], health: [] });

    const html = renderToStaticMarkup(
      <FluidProvider>
        <CommandPalette
          open={true}
          onClose={() => {}}
          snapshot={snap}
          onNavigate={() => {}}
          onSelectCard={() => {}}
          onSelectComms={() => {}}
          onSyncNow={() => {}}
        />
      </FluidProvider>
    );

    const rowFor = (cardId: string) => {
      const m = html.match(new RegExp(`<button[^>]*data-palette-result="${cardId}"[\\s\\S]*?</button>`));
      return m?.[0] ?? '';
    };

    for (const { priority, bars, label, fill } of priorities) {
      const row = rowFor(`card-pal-${priority}`);
      expect(row, priority).toBeTruthy();
      expect(row).toContain(`data-urgency="${priority}"`);
      expect(row.match(/^<button[^>]*>/)?.[0] ?? '').not.toContain('aria-label=');
      expect(row).toContain(`role="option"`);
      expect(row).toContain(`Palette ${priority} task`);
      expect(row).toContain('>Alpha<');
      expect(row).toContain(`data-signal-level="${priority}"`);
      expect(row).toContain(`data-signal-bars="${bars}"`);
      expect(row).toContain(`background-color:${fill}`);
      expect(row).toContain(`data-palette-urgency="${priority}"`);
      expect(row).toContain(`data-tone="${priority}"`);
      expect(row).toContain(`>${label}<`);
      expect(row).toContain('>Needs you<');
    }
  });

  it('8. resets unconfirmed banner from missing back to not_yet when Retry fails due to offline history or 503/uncertain dispatch', async () => {
    installSessionStorage();
    vi.spyOn(toast, 'error').mockReturnValue('err-retry-reset');
    vi.spyOn(toast, 'warning').mockReturnValue('warn-retry-reset');

    const card = makeCard({
      id: 'card-r4-retry-reset',
      askMessageId: 'ask-r4-reset',
      threadId: 'th-r4-reset',
      items: [],
    });
    const snap = makeSnapshot({ cards: [card] });

    writeCardDraft(
      decisionDraftStorageKey(card.id),
      JSON.stringify({ askMessageId: card.askMessageId, rows: {}, reopened: [], note: 'Proceed now.' })
    );

    const replySpy = vi
      .spyOn(api, 'replyCard')
      .mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false))
      .mockRejectedValueOnce(new ApiError('Storage offline', 503, true, true))
      .mockRejectedValueOnce(new ApiError('Gateway Timeout', 504, false, false));
    const threadSpy = vi
      .spyOn(api, 'getThreadMessages')
      // 1. Initial Verify succeeds with empty messages -> checked: 'missing'
      .mockResolvedValueOnce({ ok: true, threadId: card.threadId!, messages: [] })
      // 2. Retry pre-check fails with 503 (history offline) -> MUST reset checked back to 'not_yet'
      .mockRejectedValueOnce(new ApiError('Thread history offline', 503, true, true))
      // 3. Re-Verify succeeds -> 'missing'
      .mockResolvedValueOnce({ ok: true, threadId: card.threadId!, messages: [] })
      // 4. Retry pre-check succeeds -> 'missing', then replyCard fails with definite 503 -> MUST reset to 'not_yet'
      .mockResolvedValueOnce({ ok: true, threadId: card.threadId!, messages: [] })
      // 5. Re-Verify succeeds -> 'missing'
      .mockResolvedValueOnce({ ok: true, threadId: card.threadId!, messages: [] })
      // 6. Retry pre-check succeeds -> 'missing', then replyCard fails with uncertain 504 -> MUST reset to 'not_yet'
      .mockResolvedValueOnce({ ok: true, threadId: card.threadId!, messages: [] });

    let replyState!: CardReplyState;
    const renderHarness = () => {
      function Harness() {
        const decision = useDecisionDraft(card);
        replyState = useCardReply({ card, decision, onSnapshot: () => {}, timelineReady: true });
        return (
          <PromptComposer
            card={card}
            reply={replyState}
            snapshot={snap}
            onSnapshot={() => {}}
            keysEnabled={false}
          />
        );
      }
      return renderToStaticMarkup(
        <FluidProvider>
          <Harness />
        </FluidProvider>
      );
    };

    // Initial send times out with 504 -> unverified ('not_yet')
    renderHarness();
    await replyState.submit();
    let html = renderHarness();
    expect(replyState.unconfirmed?.checked).toBe('not_yet');
    expect(html).toContain('data-unconfirmed="not_yet"');
    expect(html).toContain('It may still have arrived');

    // Verify finds nothing -> 'missing' ("It is not in the thread yet...")
    await replyState.checkUnconfirmed();
    html = renderHarness();
    expect(replyState.unconfirmed?.checked).toBe('missing');
    expect(html).toContain('data-unconfirmed="missing"');
    expect(html).toContain('It is not in the thread yet');

    // Case A: Retry fails because thread history is offline (503) -> resets back to 'not_yet'
    await replyState.retryUnconfirmed();
    html = renderHarness();
    expect(replyState.unconfirmed?.checked).toBe('not_yet');
    expect(html).toContain('data-unconfirmed="not_yet"');
    expect(html).not.toContain('It is not in the thread yet');

    // Re-Verify -> 'missing', then Case B: Retry dispatch fails with definite 503 (storage offline) -> resets back to 'not_yet'
    await replyState.checkUnconfirmed();
    renderHarness();
    expect(replyState.unconfirmed?.checked).toBe('missing');
    await replyState.retryUnconfirmed();
    html = renderHarness();
    expect(replyState.unconfirmed?.checked).toBe('not_yet');
    expect(html).toContain('data-unconfirmed="not_yet"');
    expect(html).not.toContain('It is not in the thread yet');

    // Re-Verify -> 'missing', then Case C: Retry dispatch fails with uncertain 504 -> resets back to 'not_yet'
    await replyState.checkUnconfirmed();
    renderHarness();
    expect(replyState.unconfirmed?.checked).toBe('missing');
    await replyState.retryUnconfirmed();
    html = renderHarness();
    expect(replyState.unconfirmed?.checked).toBe('not_yet');
    expect(html).toContain('data-unconfirmed="not_yet"');
    expect(html).not.toContain('It is not in the thread yet');

    expect(replySpy).toHaveBeenCalledTimes(3);
    expect(threadSpy).toHaveBeenCalledTimes(6);
  });

  it('9. renders CommandPalette combobox/listbox ARIA wiring and exposes Tab-focus Enter & scroll-into-view guarantees', () => {
    const cards = Array.from({ length: 14 }, (_, idx) =>
      makeCard({
        id: `card-nav-${idx + 1}`,
        priority: 'normal',
        basePriority: 'normal',
        dueAt: null,
        items: [],
        sender: `Source ${idx + 1}`,
        summary: `Task ${idx + 1}`,
      })
    );
    const snap = makeSnapshot({ cards, workstreams: [], comms: [], health: [] });
    const html = renderToStaticMarkup(
      <FluidProvider>
        <CommandPalette
          open={true}
          onClose={() => {}}
          snapshot={snap}
          onNavigate={() => {}}
          onSelectCard={() => {}}
          onSelectComms={() => {}}
          onSyncNow={() => {}}
          onOpenActivity={() => {}}
        />
      </FluidProvider>
    );

    // Combobox input links to listbox + active option 0
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-controls="command-palette-listbox"');
    expect(html).toContain('aria-activedescendant="palette-option-0"');
    expect(html).toContain('id="command-palette-listbox" role="listbox"');
    expect(html).toContain('id="palette-option-0" role="option" aria-selected="true"');
    expect(html).toContain('id="palette-option-2" role="option" aria-selected="false"');
    // Options expose their visible label, sublabel, urgency badge, and group directly without a mismatched aria-label
    expect(html).not.toContain('aria-label="Task 1,');
    expect(html).toContain('Automation &amp; cleanup settings');
    expect(html).toContain('Configure subscription');
    expect(html).toContain('>Source 1<');
    expect(html).toContain('>Normal<');
    expect(html).toContain('>Needs you<');

    // Verify source guards: Tab-focused Enter honors focused button, onFocus syncs cursor,
    // and ArrowDown/ArrowUp scroll active option into view with block: 'nearest'.
    const src = readFileSync(new URL('../../components/CommandPalette.tsx', import.meta.url), 'utf8');
    expect(src).toContain("active.closest<HTMLElement>('[data-palette-result]')");
    expect(src).toContain('onFocus={() => onActivate(index)}');
    expect(src).toContain("scrollIntoView({ block: 'nearest' })");
  });
});

describe('PR #12 Round 5 — Lane 4 Frontend Hardening', () => {
  type ElementProps = Record<string, unknown> & { children?: ReactNode };
  function findElementByProp(
    node: ReactNode,
    predicate: (props: ElementProps, type: unknown) => boolean
  ): ElementProps | undefined {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<ElementProps>(child)) continue;
      if (predicate(child.props, child.type)) return child.props;
      if (child.props.children) {
        const found = findElementByProp(child.props.children, predicate);
        if (found) return found;
      }
    }
    return undefined;
  }

  it('1. pending-dialog: ViewSkeleton/PendingModalOverlay renders interactive loading dialog, traps/blocks background keys, cancels on Escape & restores focus, and App sets inert', async () => {
    // 1a. Verify SSR dialog attributes across all 3 lazy overlay variants
    for (const [view, label] of [
      ['overlay', 'Command Palette'],
      ['drawer', 'Activity Drawer'],
      ['modal', 'New Workstream'],
    ] as const) {
      const html = renderToStaticMarkup(
        <ViewSkeleton view={view} label={label} onCancel={() => {}} />
      );
      expect(html).toContain(`data-loading-skeleton="view-${view}"`);
      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain(`aria-label="Loading ${label}"`);
      expect(html).toContain('tabindex="-1"');
      expect(html).toContain('data-pending-dialog-cancel');
      expect(html).toContain('>Cancel<');
    }

    // 1b. Verify synchronous useLayoutEffect focus capture, keystroke blocking, and Escape cancel + focus restore
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    class FakeNode {
      children: FakeNode[] = [];
      parentNode: FakeNode | null = null;
      isConnected = true;
      contains(other: unknown): boolean {
        if (other === this) return true;
        return this.children.some((c) => c.contains(other));
      }
    }
    class FakeElement extends FakeNode {
      attrs = new Map<string, string>();
      constructor(public tagName: string) {
        super();
      }
      focus = vi.fn(() => {
        activeEl = this;
      });
      hasAttribute(name: string) {
        return this.attrs.has(name);
      }
      getAttribute(name: string) {
        return this.attrs.get(name) ?? null;
      }
      closest(_sel: string) {
        return null;
      }
      querySelectorAll(_sel: string) {
        return [];
      }
    }
    const composerTextarea = new FakeElement('TEXTAREA');
    const dialogHost = new FakeElement('DIV');
    let activeEl: FakeElement | null = composerTextarea;

    const listeners = new Map<string, Set<EventListener>>();
    const winStub = {
      HTMLIFrameElement: class {},
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
    };
    const docStub = {
      body: new FakeElement('BODY'),
      documentElement: new FakeElement('HTML'),
      get activeElement() {
        return activeEl;
      },
      contains: (node: unknown) => node === composerTextarea || node === dialogHost,
    };
    vi.stubGlobal('Node', FakeNode);
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('window', winStub);
    vi.stubGlobal('document', docStub);

    const onCancel = vi.fn();
    let capturedTree: ReactNode;
    function PendingHarness() {
      capturedTree = PendingModalOverlay({
        view: 'overlay',
        label: 'Command Palette',
        onCancel,
        children: createElement('div', null, 'Loading body'),
      });
      return null;
    }

    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);

    // Manually attach the captured ref during mount by exercising PendingModalOverlay with a real ref hook
    // (React's hostless root runs useLayoutEffect synchronously!)
    await act(async () => {
      root.render(<PendingHarness />);
    });
    const dialogProps = findElementByProp(capturedTree, (p) => p.role === 'dialog');
    expect(dialogProps).toBeDefined();
    expect(dialogProps?.['aria-modal']).toBe('true');
    expect(dialogProps?.['aria-busy']).toBe('true');
    expect(dialogProps?.['aria-label']).toBe('Loading Command Palette');
    expect(dialogProps?.tabIndex).toBe(-1);

    // Attach dialogHost to the dialogRef and re-run mount cleanly so useLayoutEffect sees dialogRef.current
    const refObj = dialogProps?.ref as { current: unknown } | undefined;
    expect(refObj).toBeDefined();
    if (refObj) refObj.current = dialogHost;

    // Trigger effect with dialogHost present by mounting a second harness that sets ref synchronously
    await act(async () => {
      root.unmount();
    });
    const keydownListeners = new Set<EventListener>();
    winStub.addEventListener = (type: string, fn: EventListener) => {
      if (type === 'keydown') keydownListeners.add(fn);
    };
    winStub.removeEventListener = (type: string, fn: EventListener) => {
      if (type === 'keydown') keydownListeners.delete(fn);
    };
    activeEl = composerTextarea;

    const root2 = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    function PendingHarnessWithRef() {
      const tree = PendingModalOverlay({
        view: 'overlay',
        label: 'Command Palette',
        onCancel,
        children: createElement('div', null, 'Loading body'),
      });
      const dlg = findElementByProp(tree, (p) => p.role === 'dialog');
      const r = dlg?.ref as { current: unknown } | undefined;
      if (r && !r.current) r.current = dialogHost;
      return null;
    }
    await act(async () => {
      root2.render(<PendingHarnessWithRef />);
    });

    // Dialog container was focused synchronously in useLayoutEffect (NOT setTimeout!)
    expect(dialogHost.focus).toHaveBeenCalledTimes(1);
    expect(activeEl).toBe(dialogHost);
    expect(keydownListeners.size).toBe(1);

    // Stray keystrokes targeting the background composer textarea are blocked (preventDefault + stopPropagation)
    const leakEvent = {
      key: 'Enter',
      target: composerTextarea,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    for (const fn of keydownListeners) fn(leakEvent);
    expect(leakEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(leakEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    // Pressing Escape cancels opening and restores focus back to composerTextarea
    const escEvent = {
      key: 'Escape',
      target: dialogHost,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    for (const fn of keydownListeners) fn(escEvent);
    expect(escEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(escEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(composerTextarea.focus).toHaveBeenCalledTimes(1);
    expect(activeEl).toBe(composerTextarea);

    await act(async () => {
      root2.unmount();
    });

    // 1c. Verify App.tsx wires onCancel on all 4 lazy overlays, sets inert on layout container,
    // and CommandPalette focuses synchronously in useLayoutEffect (no setTimeout gap)
    const appSrc = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    expect(appSrc).toContain('data-app-layout');
    expect(appSrc).toContain('inert={anyOverlayOpen || undefined}');
    expect(appSrc).toContain('label="Command Palette"');
    expect(appSrc).toContain('label="Activity Drawer"');
    expect(appSrc).toContain('label="New Workstream"');
    expect(appSrc).toContain('label="Keyboard shortcuts"');
    const paletteSrc = readFileSync(new URL('../../components/CommandPalette.tsx', import.meta.url), 'utf8');
    expect(paletteSrc).toContain('useLayoutEffect');
    expect(paletteSrc).toContain('inputRef.current?.focus()');
    expect(paletteSrc).not.toContain('setTimeout(() => inputRef.current?.focus()');
  });

  it('2. edit-proposal (Codex R5 #5): Edit of failed queued decision approval preserves original baseDefaultAction across reload and blocks Send with Review latest when proposal changed', async () => {
    installSessionStorage();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(toast, 'warning').mockReturnValue('warn-edit-prop');
    vi.spyOn(toast, 'error').mockReturnValue('err-edit-prop');

    const cardOriginal = makeCard({
      id: 'card-edit-prop',
      askMessageId: 'ask-edit-prop-1',
      items: [
        {
          itemNumber: 1,
          ask: 'Approve production cutover window',
          defaultAction: 'Cutover at 22:00 PKT',
          hasDefault: true,
          reversible: false,
          deadlinePkt: null,
          deadlineAt: null,
        },
      ],
    });
    const cardChanged = makeCard({
      ...cardOriginal,
      items: [
        {
          ...cardOriginal.items[0],
          defaultAction: 'Run immediately',
        },
      ],
    });

    // 1. Failed queued decision approval saved in outbox with original expectedDefaultAction
    const queuedDecision = createQueuedMessageItem(
      cardOriginal.id,
      {
        kind: 'decide',
        text: '',
        outgoingText: 'Approved: Cutover at 22:00 PKT',
        expectedAskMessageId: cardOriginal.askMessageId ?? null,
        markDone: true,
        lane: null,
        attachments: [],
        decisions: [
          {
            index: 0,
            choice: 'approve',
            expectedAsk: cardOriginal.items[0].ask,
            expectedDefaultAction: 'Cutover at 22:00 PKT',
            expectedPriorAnsweredAt: null,
          },
        ],
      },
      '2026-12-20T05:00:00.000Z',
      'opt-dec-1'
    );
    setCardOutboxItems(cardOriginal.id, () =>
      markQueueItemFailed([queuedDecision], 'opt-dec-1', {
        message: 'Pre-delivery storage offline',
        status: 503,
        timedOut: false,
      })
    );

    // 2. Simulate full page reload after the card's default changed to "Run immediately"
    resetOutboxMemoryForTest();
    const hydrated = getCardOutboxItems(cardOriginal.id);
    expect(hydrated[0]?.payload.decisions?.[0]?.expectedDefaultAction).toBe('Cutover at 22:00 PKT');
    expect(hydrated[0]?.payload.decisionBaseDefaults).toEqual({ '0': 'Cutover at 22:00 PKT' });

    // 3. Mount decision + reply + queue hooks against the CHANGED card and click Edit on failed item
    let activeCard = cardChanged;
    let decisionState!: ReturnType<typeof useDecisionDraft>;
    let replyState!: CardReplyState;
    let queueState!: MessageQueueState;
    let panelTree: ReactNode;

    function EditDecisionHarness() {
      decisionState = useDecisionDraft(activeCard);
      queueState = useMessageQueue({
        card: activeCard,
        timelineMessages: [],
        onSnapshot: () => {},
        onRestoreDraft: (text, _files, decisions, _attachments, opts) => {
          decisionState.setNote(text);
          if (decisions?.length) {
            decisionState.restoreSelections(decisions, {
              replaceExisting: opts?.replaceExisting,
              baseDefaults: opts?.decisionBaseDefaults,
            });
          }
        },
        disableInternalPolling: true,
      });
      replyState = useCardReply({
        card: activeCard,
        decision: decisionState,
        onSnapshot: () => {},
        queue: queueState,
      });
      panelTree = DecisionPanel({
        state: decisionState,
        disabled: false,
        sending: false,
        hasNote: replyState.hasNote,
        fileCount: 0,
        previewText: replyState.previewText,
        onSend: () => void replyState.submit(),
        onSendSelections: async () => {},
        keysEnabled: false,
      });
      return null;
    }

    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root.render(<EditDecisionHarness />));

    // Click Edit on failed queued approval -> MUST restore baseDefaultAction = 'Cutover at 22:00 PKT'
    await act(async () => {
      queueState.editItem('opt-dec-1');
    });

    expect(decisionState.draft.rows['0']?.choice).toBe('approve');
    expect(decisionState.draft.rows['0']?.baseDefaultAction).toBe('Cutover at 22:00 PKT');
    expect(decisionState.staleRows).toHaveLength(1);
    expect(rowDraftStaleReason(decisionState.rows[0], decisionState.draft.rows['0'], false)).toBe(
      'default_changed'
    );
    const panelHtml = renderToStaticMarkup(<FluidProvider>{panelTree}</FluidProvider>);
    expect(panelHtml).toContain('Review latest');
    expect(panelHtml).toContain('data-conflict-reason="default_changed"');
    expect(replyState.canSendText).toBe(false);

    // Blind submit MUST be blocked (cannot silently approve "Run immediately")
    const blocked = await replyState.submit();
    expect(blocked).toBe(false);

    // Clicking "Review latest" clears the stale choice so the operator consciously picks fresh
    await act(async () => {
      decisionState.reviewLatest(0);
    });
    expect(decisionState.staleRows).toHaveLength(0);
    expect(decisionState.draft.rows['0']).toBeUndefined();

    // Explicit Override works cleanly
    await act(async () => {
      decisionState.setChoice(0, 'override');
      decisionState.setText(0, 'Wait until 23:00 PKT');
    });
    expect(decisionState.staleRows).toHaveLength(0);
    expect(decisionState.selections[0]).toMatchObject({
      index: 0,
      choice: 'override',
      overrideText: 'Wait until 23:00 PKT',
    });

    // Unchanged default proposal stays sendable without "Review latest"
    activeCard = cardOriginal;
    await act(async () => root.render(<EditDecisionHarness />));
    await act(async () => {
      decisionState.restoreSelections(hydrated[0].payload.decisions!, {
        replaceExisting: true,
        baseDefaults: hydrated[0].payload.decisionBaseDefaults,
      });
    });
    expect(decisionState.staleRows).toHaveLength(0);
    expect(decisionState.draft.rows['0']?.baseDefaultAction).toBe('Cutover at 22:00 PKT');
    expect(replyState.canSendText).toBe(true);

    await act(async () => root.unmount());
  });

  it('3. question-hold & reply-revision (Codex R5 #1): sends expectedQuestionsHash & expectedItems on /reply and guards unsent draft when native question or option description changes', async () => {
    installSessionStorage();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(toast, 'warning').mockReturnValue('warn-qhold');

    const questionsV1 = [
      {
        id: 'q1',
        header: 'Deploy window',
        question: 'Which rollout plan should we use?',
        multiSelect: false,
        options: [
          { label: 'Canary', description: '5% traffic for 30 minutes' },
          { label: 'Immediate', description: '100% traffic immediately' },
        ],
      },
    ];
    // ONLY an option description changes!
    const questionsV2 = [
      {
        ...questionsV1[0],
        options: [
          { label: 'Canary', description: '50% traffic with destructive schema migration' },
          { label: 'Immediate', description: '100% traffic immediately' },
        ],
      },
    ];
    const hashV1 = computeNativeQuestionsHash(questionsV1);
    const hashV2 = computeNativeQuestionsHash(questionsV2);
    expect(hashV1).toBeTruthy();
    expect(hashV2).toBeTruthy();
    expect(hashV1).not.toBe(hashV2);

    // Parity with Node crypto.createHash('sha256') matching server/src/collectors/t3-runtime-requests.ts
    const expectedServerHash = createHash('sha256')
      .update(
        JSON.stringify([
          {
            id: 'q1',
            header: 'Deploy window',
            question: 'Which rollout plan should we use?',
            multiSelect: false,
            options: [
              { label: 'Canary', description: '5% traffic for 30 minutes' },
              { label: 'Immediate', description: '100% traffic immediately' },
            ],
          },
        ])
      )
      .digest('hex');
    expect(hashV1).toBe(expectedServerHash);

    const nativeCardV1 = makeCard({
      id: 'card-native-hold',
      askMessageId: null,
      threadId: 'th-native-hold',
      items: [
        {
          itemNumber: 1,
          ask: 'Which rollout plan should we use?',
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: null,
          deadlineAt: null,
        },
      ],
      metadata: {
        t3RuntimeRequest: {
          type: 'user_input_request',
          turnItemId: 'turn-1',
          requestId: 'req-1',
          questions: questionsV1,
          questionsHash: hashV1,
        },
      },
    });
    const nativeCardV2 = makeCard({
      ...nativeCardV1,
      metadata: {
        t3RuntimeRequest: {
          type: 'user_input_request',
          turnItemId: 'turn-1',
          requestId: 'req-1',
          questions: questionsV2,
          questionsHash: hashV2,
        },
      },
    });
    expect(getNativeUserInputQuestionsHash(nativeCardV1)).toBe(hashV1);
    expect(getNativeUserInputQuestionsHash(nativeCardV2)).toBe(hashV2);

    const snap = makeSnapshot({ cards: [nativeCardV1] });
    const replySpy = vi.spyOn(api, 'replyCard').mockResolvedValue({
      ok: true,
      askSuperseded: false,
      dispatchedMessage: 'Go with Canary',
      snapshot: snap,
    });

    let activeCard = nativeCardV1;
    let decisionState!: ReturnType<typeof useDecisionDraft>;
    let replyState!: CardReplyState;
    let composerTree: ReactNode;

    function NativeReplyHarness() {
      decisionState = useDecisionDraft(activeCard);
      replyState = useCardReply({ card: activeCard, decision: decisionState, onSnapshot: () => {} });
      composerTree = (
        PromptComposer as unknown as { render: (props: Record<string, unknown>, ref: unknown) => ReactNode }
      ).render(
        {
          card: activeCard,
          reply: replyState,
          snapshot: snap,
          onSnapshot: () => {},
          keysEnabled: false,
        },
        null
      );
      return null;
    }

    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root.render(<NativeReplyHarness />));

    // Type draft against V1 -> persists baseQuestionsHash = hashV1
    await act(async () => {
      decisionState.setNote('Go with Canary');
    });
    expect(decisionState.draft.baseQuestionsHash).toBe(hashV1);
    expect(replyState.nativeQuestionChanged).toBe(false);

    // Live refresh changes ONLY option description (hashV1 -> hashV2)
    activeCard = nativeCardV2;
    await act(async () => root.render(<NativeReplyHarness />));
    expect(replyState.nativeQuestionChanged).toBe(true);
    expect(replyState.canSendText).toBe(false);
    const bannerHtml = renderToStaticMarkup(<FluidProvider>{composerTree}</FluidProvider>);
    expect(bannerHtml).toContain('data-native-question-changed');
    expect(bannerHtml).toContain('The pending T3 question changed. Review before sending.');
    expect(bannerHtml).toContain('Review &amp; keep draft');

    // Blind Enter / submit MUST NOT dispatch!
    const blocked = await replyState.submit();
    expect(blocked).toBe(false);
    expect(replySpy).not.toHaveBeenCalled();

    // Reloading against V2 STILL preserves the draft + stale warning banner
    await act(async () => root.unmount());
    const rootReload = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => rootReload.render(<NativeReplyHarness />));
    expect(decisionState.draft.note).toBe('Go with Canary');
    expect(replyState.nativeQuestionChanged).toBe(true);
    expect(await replyState.submit()).toBe(false);

    // Clicking "Review & keep draft" clears warning and sends expectedQuestionsHash: hashV2
    await act(async () => {
      replyState.acknowledgeNativeQuestionChange();
    });
    expect(replyState.nativeQuestionChanged).toBe(false);
    expect(replyState.canSendText).toBe(true);
    await act(async () => {
      await replyState.submit();
    });
    expect(replySpy).toHaveBeenCalledWith(
      nativeCardV2.id,
      'Go with Canary',
      expect.objectContaining({
        expectedQuestionsHash: hashV2,
      })
    );

    // Verify expectedItems is captured & sent on plain /reply for decision cards (reply-revision.mjs)
    replySpy.mockClear();
    const decisionCard = makeCard({
      id: 'card-plain-reply-items',
      askMessageId: 'ask-rev-1',
      items: [
        {
          itemNumber: 1,
          ask: 'Cutover schedule',
          defaultAction: '22:00 PKT',
          hasDefault: true,
          reversible: true,
          deadlinePkt: '22:00 PKT',
          deadlineAt: '2026-12-20T17:00:00.000Z',
        },
      ],
    });
    expect(buildExpectedReplyItems(decisionCard)).toEqual([
      { ask: 'Cutover schedule', defaultAction: '22:00 PKT', deadlinePkt: '22:00 PKT', context: null },
    ]);
    activeCard = decisionCard;
    await act(async () => rootReload.render(<NativeReplyHarness />));
    await act(async () => {
      decisionState.setNote('Go with your default.');
    });
    await act(async () => {
      await replyState.submit();
    });
    expect(replySpy).toHaveBeenCalledWith(
      decisionCard.id,
      'Go with your default.',
      expect.objectContaining({
        expectedAskMessageId: 'ask-rev-1',
        expectedItems: [
          { ask: 'Cutover schedule', defaultAction: '22:00 PKT', deadlinePkt: '22:00 PKT', context: null },
        ],
      })
    );

    await act(async () => rootReload.unmount());
  });

  it('4. ThreadTimeline slow-read retry supersedes a hung initial GET without blind write retries', async () => {
    let resolveHung!: (v: { messages: []; activeRun: null }) => void;
    const fetchPage = vi
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => { resolveHung = resolve; }))
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'msg-fresh',
            role: 'assistant' as const,
            text: 'Fresh reply',
            createdAt: '2026-12-20T05:00:00.000Z',
            truncated: false,
          },
        ],
        activeRun: null,
      });

    const states: string[] = [];
    const ctrl = createThreadTimelineController({
      threadId: 'th-slow-read',
      fetchPage,
      onChange: (next) => states.push(next.state),
    });
    ctrl.start();
    expect(ctrl.getState().state).toBe('loading');
    expect(fetchPage).toHaveBeenCalledTimes(1);

    // User clicks Retry on slow-read banner -> supersedes hung GET immediately
    await ctrl.retry();
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(ctrl.getState().state).toBe('ready');
    expect(ctrl.getState().messages.map((m) => m.id)).toEqual(['msg-fresh']);

    // Late resolution of the first hung GET MUST NOT overwrite fresh messages
    resolveHung({ messages: [], activeRun: null });
    await Promise.resolve();
    expect(ctrl.getState().messages.map((m) => m.id)).toEqual(['msg-fresh']);
    ctrl.dispose();
  });

  it('5. palette-stream: CommandPalette tracks active selection by stable selectedId across live SSE reorders and keeps valid listbox for aria-controls when empty', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const keyListeners = new Set<EventListener>();
    vi.stubGlobal('window', {
      HTMLIFrameElement: class {},
      addEventListener: (type: string, fn: EventListener) => {
        if (type === 'keydown') keyListeners.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        if (type === 'keydown') keyListeners.delete(fn);
      },
    });
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', { activeElement: null });

    const cardA = makeCard({ id: 'card-a', summary: 'Alpha item' });
    const cardTarget = makeCard({ id: 'card-target', summary: 'Target item' });
    const cardInserted = makeCard({ id: 'card-inserted', summary: 'Urgent newly arrived item' });

    let liveSnap = makeSnapshot({ cards: [cardA, cardTarget], workstreams: [], comms: [], health: [] });
    const onSelectCard = vi.fn();
    let paletteTree: ReactNode;

    function PaletteHarness() {
      paletteTree = CommandPalette({
        open: true,
        onClose: () => {},
        snapshot: liveSnap,
        onNavigate: () => {},
        onSelectCard,
        onSelectComms: () => {},
        onSyncNow: () => {},
      });
      return null;
    }

    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root.render(<PaletteHarness />));

    // Move selection down to card-target (index 0: act_sync, 1: act_settings, 2: card-a, 3: card-target)
    const sendKey = async (key: string) => {
      await act(async () => {
        const ev = { key, preventDefault: vi.fn() } as unknown as KeyboardEvent;
        for (const fn of keyListeners) fn(ev);
      });
    };
    await sendKey('ArrowDown'); // act_settings
    await sendKey('ArrowDown'); // card-a
    await sendKey('ArrowDown'); // card-target

    let html = renderToStaticMarkup(<FluidProvider>{paletteTree}</FluidProvider>);
    expect(html).toContain('aria-selected="true" type="button" data-palette-result="card-target"');
    expect(html).toContain('aria-activedescendant="palette-option-3"');

    // Live SSE snapshot inserts card-inserted ABOVE card-a and card-target!
    liveSnap = makeSnapshot({
      cards: [cardInserted, cardA, cardTarget],
      workstreams: [],
      comms: [],
      health: [],
    });
    await act(async () => root.render(<PaletteHarness />));

    // Selection MUST stay pinned to card-target (now index 4), NOT jump to card-a at index 3!
    html = renderToStaticMarkup(<FluidProvider>{paletteTree}</FluidProvider>);
    expect(html).toContain('aria-selected="true" type="button" data-palette-result="card-target"');
    expect(html).toContain('aria-activedescendant="palette-option-4"');

    // Pressing Enter activates card-target
    await sendKey('Enter');
    expect(onSelectCard).toHaveBeenCalledWith('card-target');

    // Type a query with zero matches -> aria-controls target #command-palette-listbox STILL exists!
    const inputProps = findElementByProp(paletteTree, (p) => p.role === 'combobox');
    expect(inputProps).toBeDefined();
    await act(async () => {
      (inputProps!.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'zzzz-no-match-9999' },
      });
    });
    const emptyHtml = renderToStaticMarkup(<FluidProvider>{paletteTree}</FluidProvider>);
    expect(emptyHtml).toContain('aria-controls="command-palette-listbox"');
    expect(emptyHtml).toContain('id="command-palette-listbox" role="listbox"');
    expect(emptyHtml).toContain('No matches found.');
    expect(emptyHtml).not.toContain('aria-activedescendant=');

    await act(async () => root.unmount());
  });

  it('6. progress-inbox-status & deferral parity: status imperatives stay open, mixed concrete answers and concrete-value-for-now clauses close', () => {
    const decisionCard = { kind: 'decision' as const, items: [] };

    // Pure status / progress imperatives keep card open (markDone: false => shouldKeepCardOpenOnReply: true)
    for (const keepOpen of [
      'Give me a progress update.',
      'Please give me an update.',
      'Give me an ETA.',
      'Please tell me how long this will take.',
      'Tell me how much longer this will take.',
      'I want to know if we are still on track.',
      'Please summarize what you have done so far.',
      'Status update please.',
      'Progress update.',
      'Any updates?',
      'Tell me where things stand.',
      'Summarize your progress so far.',
      'Update me on this.',
      'Blue for now, actually hold.',
      'Blue for now, let me think.',
      'Not yet, we can revisit next week.',
    ]) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, keepOpen), keepOpen).toBe(true);
    }

    // Mixed concrete answers (including past-tense choice verbs) & concrete-value-for-now close (markDone: true => false)
    for (const closeCard of [
      'Use PostgreSQL. Any update on the rest?',
      'Use PostgreSQL. Tell me how much longer this will take.',
      'Use PostgreSQL. I want to know if we are still on track.',
      'I chose Postgres. Any updates on the migration?',
      'We went with Option B. Give me a progress update.',
      'Picked staging. Give me an ETA.',
      'Selected Redis. Please summarize what you have done so far.',
      'Decided on Blue. Please give me an update.',
      '$500 for now, we can revisit next week.',
      'Blue for now, we can review later.',
    ]) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, closeCard), closeCard).toBe(false);
    }
  });

  it('7. table-controls: MdTable toolbar and CopyAction manual-copy fallback wrap cleanly at narrow 320px/390px viewports', async () => {
    const md = '| Metric | Value |\n| --- | --- |\n| Latency | 12ms |\n';
    const tableHtml = renderToStaticMarkup(
      <FluidProvider>
        <RichContent content={md} />
      </FluidProvider>
    );
    expect(tableHtml).toContain('data-md-table');
    expect(tableHtml).toContain('Copy as CSV');
    expect(tableHtml).toContain('Copy as Markdown');
    expect(tableHtml).toContain('flex max-w-full min-w-0 flex-wrap items-center gap-1');

    // Verify CopyAction renders wrapping manual-copy fallback with min-w-0/max-w-full when clipboard is denied
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      HTMLIFrameElement: class {},
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.spyOn(toast, 'error').mockReturnValue('err-copy');
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) },
    });
    vi.stubGlobal('document', {
      createElement: () => ({
        value: '',
        style: {},
        setAttribute() {},
        select() {},
        remove() {},
      }),
      body: { appendChild() {} },
      execCommand: () => false,
    });

    let copyTree: ReactNode;
    function CopyHarness() {
      copyTree = CopyAction({ label: 'Copy as Markdown', getText: () => md });
      return null;
    }
    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root.render(<CopyHarness />));

    const btnProps = findElementByProp(copyTree, (p) => typeof p.onClick === 'function');
    expect(btnProps).toBeDefined();
    await act(async () => {
      await (btnProps!.onClick as () => Promise<void>)();
    });

    const fallbackHtml = renderToStaticMarkup(<FluidProvider>{copyTree}</FluidProvider>);
    expect(fallbackHtml).toContain('data-copy-fallback');
    expect(fallbackHtml).toContain('max-w-full min-w-0 flex-wrap');
    expect(fallbackHtml).toContain('aria-label="Manual copy text"');
    expect(fallbackHtml).toContain('>Close<');

    await act(async () => root.unmount());
  });

  it('8. continue-typing (P1): shortcut-guard suppresses global shortcuts after focused editable unmounts until intentional pointerdown/focus/Escape', () => {
    const docListeners = new Map<string, Set<EventListener>>();
    const mockDoc = {
      activeElement: null as unknown,
      addEventListener: (type: string, fn: EventListener) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      },
    } as unknown as Document;

    const emit = (type: string, event: Record<string, unknown>) => {
      for (const fn of docListeners.get(type) ?? []) {
        fn(event as unknown as Event);
      }
    };

    const cleanup = installShortcutGuard(mockDoc);
    try {
      const cardATextarea = {
        tagName: 'TEXTAREA',
        isConnected: true,
        disabled: false,
        closest: (sel: string) => (sel.includes('textarea') ? cardATextarea : null),
        hasAttribute: () => false,
      };
      const queueRowButton = {
        tagName: 'BUTTON',
        isConnected: true,
        closest: () => null,
      };

      // Focusing Card A's textarea tracks it without suppressing
      emit('focusin', { target: cardATextarea });
      expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(false);

      // Card A unmounts externally (textarea disconnects without firing blur)
      cardATextarea.isConnected = false;
      expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(true);
      // Stays latched on subsequent keystrokes (e, p, x, 1-5, ?, d, r)
      expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(true);

      // Intentional click (pointerdown) clears lock so shortcuts work again
      emit('pointerdown', { target: queueRowButton });
      expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(false);

      // Also verify CardDetail container unmount hook latches lock synchronously before detach
      const cardBTextarea = {
        tagName: 'TEXTAREA',
        isConnected: true,
        disabled: false,
        closest: (sel: string) => (sel.includes('textarea') ? cardBTextarea : null),
        hasAttribute: () => false,
      };
      emit('focusin', { target: cardBTextarea });
      const cardBContainer = {
        contains: (node: unknown) => node === cardBTextarea,
      } as unknown as ParentNode;
      notifyEditableContainerUnmounting(cardBContainer);
      expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(true);

      // Intentional focusin on a queue row button restores shortcuts (e.g. `e` marks done normally)
      emit('focusin', { target: queueRowButton });
      expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(false);

      // Verify Escape also clears lock
      emit('focusin', { target: cardBTextarea });
      notifyEditableContainerUnmounting(cardBContainer);
      expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(true);
      emit('keydown', { key: 'Escape' });
      expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(false);
    } finally {
      cleanup();
    }

    // Verify all non-modifier shortcut hosts wire the guard (while App keeps Cmd+K working)
    for (const rel of [
      '../../App.tsx',
      '../../components/InboxView.tsx',
      '../../components/inbox/CardDetail.tsx',
      '../../components/decision/DecisionPanel.tsx',
      '../../components/composer/PromptComposer.tsx',
    ]) {
      const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
      expect(src, rel).toContain('isShortcutSuppressedAfterInvoluntaryBlur()');
    }
  });

  it('9. comms-transition & slide-transfer (P1): CommsView pins implicit selection on interaction and keys detail, revision editor, and GlassSlideToConfirm by draft identity + server body hash', async () => {
    installSessionStorage();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    const draftAmber = makeComms({
      id: 'comm-amber',
      contact: 'Amber Client',
      sourceMessageId: 'msg-amber-1',
      fullText: 'Hi Amber, confirming the Monday schedule.',
      preview: 'Hi Amber, confirming the Monday schedule.',
    });
    const draftCopper = makeComms({
      id: 'comm-copper',
      contact: 'Copper Client',
      sourceMessageId: 'msg-copper-1',
      fullText: 'Hi Copper, following up on Friday.',
      preview: 'Hi Copper, following up on Friday.',
    });

    const onSelectId = vi.fn();
    let controlledId: string | null = null;
    let liveSnap = makeSnapshot({ comms: [draftAmber] });
    let commsTree: ReactNode;

    function CommsHarness() {
      commsTree = CommsView({
        snapshot: liveSnap,
        workspaceFilter: 'all',
        selectedId: controlledId,
        initialTab: 'all',
        onSelectId: (id) => {
          controlledId = id;
          onSelectId(id);
        },
        onSnapshot: () => {},
      });
      return null;
    }

    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root.render(<CommsHarness />));

    // Before interaction, selectedId is still null (implicit items[0] = comm-amber)
    expect(controlledId).toBeNull();
    const detailProps = findElementByProp(commsTree, (p) => p['data-comms-id'] === 'comm-amber');
    expect(detailProps).toBeDefined();

    // Pointerdown/focus in detail pane immediately pins selectedId = 'comm-amber'
    await act(async () => {
      (detailProps!.onPointerDownCapture as () => void)();
    });
    expect(onSelectId).toHaveBeenCalledWith('comm-amber');
    expect(controlledId).toBe('comm-amber');

    // Now a newer draft (Copper) arrives at items[0] -> active MUST stay pinned to Amber!
    liveSnap = makeSnapshot({ comms: [draftCopper, draftAmber] });
    await act(async () => root.render(<CommsHarness />));
    const afterArrivalHtml = renderToStaticMarkup(<FluidProvider>{commsTree}</FluidProvider>);
    expect(afterArrivalHtml).toContain('data-comms-id="comm-amber"');
    const expectedConfirmKey = `comm-amber:${draftAmber.contact}:${draftAmber.channel}:msg-amber-1:${simpleTextHash(draftAmber.fullText)}`;
    expect(afterArrivalHtml).toContain(`data-confirm-key="${expectedConfirmKey}"`);

    // Verify source guards for both CommsView & CardDetail: slider + revision editor keyed by identity + recipient/channel + server body hash
    const commsSrc = readFileSync(new URL('../../components/CommsView.tsx', import.meta.url), 'utf8');
    expect(commsSrc).toContain('key={activeDraftConfirmKey}');
    expect(commsSrc).toContain('confirmKey={activeDraftConfirmKey}');
    expect(commsSrc).toContain('expectedEventId: targetEventId');
    expect(commsSrc).toContain('expectedContact: targetContact');
    expect(commsSrc).toContain('expectedChannel: targetChannel');

    const detailSrc = readFileSync(new URL('../../components/inbox/CardDetail.tsx', import.meta.url), 'utf8');
    expect(detailSrc).toContain('confirmKey={cardDraftConfirmKey}');
    expect(detailSrc).toContain('expectedDraftId');
    expect(detailSrc).toContain('expectedDraftContact');
    expect(detailSrc).toContain('expectedDraftChannel');
    expect(detailSrc).toContain('expectedDraftBody');

    const confirmBarSrc = readFileSync(
      new URL('../../components/composer/DraftConfirmBar.tsx', import.meta.url),
      'utf8'
    );
    expect(confirmBarSrc).toContain('<GlassSlideToConfirm');
    expect(confirmBarSrc).toContain('key={confirmKey}');

    await act(async () => root.unmount());
  });

  it('10. launch-pending: persists pending launch BEFORE POST, keeps Escape+reopen locked while in flight, clears on background 200, and promotes reload-during-flight to uncertain recovery', async () => {
    const { entries } = installSessionStorage();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', { activeElement: null });
    vi.spyOn(toast, 'success').mockReturnValue('ok');
    vi.spyOn(toast, 'warning').mockReturnValue('warn');
    vi.spyOn(toast, 'error').mockReturnValue('err');

    const snapshot = makeSnapshot({
      workspaces: [{ id: 'ws-alpha', label: 'Alpha' }],
      projects: [
        {
          id: 'proj-alpha',
          title: 'Alpha App',
          workspace: 'ws-alpha',
          defaultProvider: null,
          defaultModel: null,
        },
      ],
    });
    const nextSnapshot = makeSnapshot({
      ...snapshot,
      syncedAt: '2026-12-20T06:00:00.000Z',
    });

    let resolveStart!: (value: {
      ok: true;
      threadId: string;
      threadLink: string | null;
      snapshot: DashboardSnapshot;
    }) => void;
    const startSpy = vi.spyOn(pr11Api, 'startThreadWithEffort').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        })
    );

    const onSnapshot = vi.fn();
    let isOpen = true;
    const onClose = vi.fn(() => {
      isOpen = false;
    });
    const onStarted = vi.fn();
    let modalTree: ReactNode;

    function ModalHarness() {
      modalTree = NewWorkstreamModal({
        open: isOpen,
        onClose,
        snapshot,
        workspaceFilter: 'ws-alpha',
        onSnapshot,
        onStarted,
      });
      return null;
    }

    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root.render(<ModalHarness />));

    // Fill title + prompt and submit -> POST is held in flight
    const titleInput = findElementByProp(modalTree, (p) => p.id === 'nw-title');
    const messageInput = findElementByProp(modalTree, (p) => p.id === 'nw-message');
    await act(async () => {
      (titleInput!.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Ship launch guard' },
      });
      (messageInput!.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Run staging smoke checks before rollout.' },
      });
    });

    const formProps = findElementByProp(modalTree, (p) => typeof p.onSubmit === 'function');
    expect(formProps).toBeDefined();
    await act(async () => {
      (formProps!.onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault() {},
      });
    });

    // 1. Pending launch record persisted to sessionStorage BEFORE POST resolves!
    expect(startSpy).toHaveBeenCalledTimes(1);
    const firstClientRequestId = startSpy.mock.calls[0][0].clientRequestId!;
    expect(firstClientRequestId).toBeTruthy();
    expect(entries.has(NEW_WORKSTREAM_PENDING_LAUNCH_KEY)).toBe(true);
    const persisted = readPendingWorkstreamLaunch();
    expect(persisted?.status).toBe('pending');
    expect(persisted?.clientRequestId).toBe(firstClientRequestId);
    expect(persisted?.payload.projectId).toBe('proj-alpha');
    expect(persisted?.payload.title).toBe('Ship launch guard');
    expect(persisted?.payload.prompt).toBe('Run staging smoke checks before rollout.');
    expect(isWorkstreamLaunchInFlight(firstClientRequestId)).toBe(true);

    // 2. Escape closes modal while POST is still in flight -> pending launch is NOT cleared!
    const closeBtn = findElementByProp(modalTree, (p) => p['aria-label'] === 'Close modal');
    await act(async () => {
      (closeBtn!.onClick as () => void)();
    });
    expect(isOpen).toBe(false);
    await act(async () => root.render(<ModalHarness />));
    expect(readPendingWorkstreamLaunch()?.clientRequestId).toBe(firstClientRequestId);

    // 3. Reopen while STILL in flight -> Launch button stays disabled ("Launching...") and cannot dispatch a second job
    isOpen = true;
    await act(async () => root.render(<ModalHarness />));
    const submitBtnWhileInFlight = findElementByProp(modalTree, (p) => p.type === 'submit');
    expect(submitBtnWhileInFlight?.disabled).toBe(true);
    const pendingNotice = findElementByProp(modalTree, (p) => p['data-pending-launch'] === true);
    expect(pendingNotice).toBeDefined();

    // 4. Close again via Escape, then let POST resolve 200 WHILE CLOSED -> clears storage, updates snapshot, reopen is cleanly blank!
    isOpen = false;
    await act(async () => root.render(<ModalHarness />));
    await act(async () => {
      resolveStart({ ok: true, threadId: 'th-new-1', threadLink: null, snapshot: nextSnapshot });
      await Promise.resolve();
    });
    expect(isWorkstreamLaunchInFlight(firstClientRequestId)).toBe(false);
    expect(readPendingWorkstreamLaunch()).toBeNull();
    expect(readNewWorkstreamDraft()).toBeNull();
    expect(onSnapshot).toHaveBeenCalledWith(nextSnapshot);

    isOpen = true;
    await act(async () => root.render(<ModalHarness />));
    const reopenedMessage = findElementByProp(modalTree, (p) => p.id === 'nw-message');
    const reopenedTitle = findElementByProp(modalTree, (p) => p.id === 'nw-title');
    expect(reopenedMessage?.value).toBe('');
    expect(reopenedTitle?.value).toBe('');
    await act(async () => root.unmount());

    // 5. Simulate page reload while POST /api/threads/start is in flight:
    // Start a fresh launch, then unmount & clear inFlight map (preserving sessionStorage across reload!)
    startSpy.mockClear();
    let resolveSecond!: (value: {
      ok: true;
      threadId: string;
      threadLink: string | null;
      snapshot: DashboardSnapshot;
    }) => void;
    startSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSecond = resolve;
        })
    );

    isOpen = true;
    const root2 = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root2.render(<ModalHarness />));
    await act(async () => {
      const msg = findElementByProp(modalTree, (p) => p.id === 'nw-message');
      const ttl = findElementByProp(modalTree, (p) => p.id === 'nw-title');
      (ttl!.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Reloaded launch' },
      });
      (msg!.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Do not duplicate after reload.' },
      });
    });
    await act(async () => {
      const form = findElementByProp(modalTree, (p) => typeof p.onSubmit === 'function');
      (form!.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault() {} });
    });
    expect(startSpy).toHaveBeenCalledTimes(1);
    const reloadedClientRequestId = startSpy.mock.calls[0][0].clientRequestId!;
    await act(async () => root2.unmount());

    // Simulate reload: JS memory cleared (inFlightLaunchesByRequestId empty), sessionStorage preserved!
    resetNewWorkstreamLaunchTrackerForTest();
    expect(readPendingWorkstreamLaunch()?.status).toBe('pending');
    expect(readPendingWorkstreamLaunch()?.clientRequestId).toBe(reloadedClientRequestId);

    const root3 = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    isOpen = true;
    await act(async () => root3.render(<ModalHarness />));

    // Reopening after reload MUST immediately enter uncertain recovery, block blind Launch, and preserve exact clientRequestId
    const uncertainBanner = findElementByProp(modalTree, (p) => p['data-uncertain-launch'] === true);
    expect(uncertainBanner).toBeDefined();
    const blindSubmitBtn = findElementByProp(modalTree, (p) => p.type === 'submit');
    expect(blindSubmitBtn?.disabled).toBe(true);
    expect(readPendingWorkstreamLaunch()?.status).toBe('uncertain');

    // Explicit Retry reuses the EXACT clientRequestId + confirmNotDelivered: true
    const retryBtn = findElementByProp(modalTree, (p) => p['data-retry-launch'] === true);
    expect(retryBtn).toBeDefined();
    await act(async () => {
      (retryBtn!.onClick as () => void)();
    });
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(startSpy.mock.calls[1][0].clientRequestId).toBe(reloadedClientRequestId);
    expect(startSpy.mock.calls[1][0].confirmNotDelivered).toBe(true);
    expect(startSpy.mock.calls[1][0].message).toBe('Do not duplicate after reload.');

    await act(async () => {
      resolveSecond({ ok: true, threadId: 'th-retried', threadLink: null, snapshot: nextSnapshot });
      await Promise.resolve();
    });
    clearPendingWorkstreamLaunch();
    await act(async () => root3.unmount());
  });

  it('11. launch-scope: after launching in Beta and switching workspaceFilter to Alpha, reopening NewWorkstreamModal starts blank with Alpha project selected', async () => {
    installSessionStorage();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', { activeElement: null });
    vi.spyOn(toast, 'success').mockReturnValue('ok');

    const snapshot = makeSnapshot({
      workspaces: [
        { id: 'ws-alpha', label: 'Alpha' },
        { id: 'ws-beta', label: 'Beta' },
      ],
      projects: [
        {
          id: 'proj-alpha',
          title: 'Alpha Repo',
          workspace: 'ws-alpha',
          defaultProvider: null,
          defaultModel: null,
        },
        {
          id: 'proj-beta',
          title: 'Beta Repo',
          workspace: 'ws-beta',
          defaultProvider: null,
          defaultModel: null,
        },
      ],
    });
    const startSpy = vi.spyOn(pr11Api, 'startThreadWithEffort').mockResolvedValue({
      ok: true,
      threadId: 'th-beta-1',
      threadLink: null,
      snapshot,
    });

    let isOpen = true;
    let currentWorkspace = 'ws-beta';
    let modalTree: ReactNode;

    function ScopedHarness() {
      modalTree = NewWorkstreamModal({
        open: isOpen,
        onClose: () => {
          isOpen = false;
        },
        snapshot,
        workspaceFilter: currentWorkspace,
        onSnapshot: () => {},
      });
      return null;
    }

    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root.render(<ScopedHarness />));

    // Opened under Beta -> Beta project selected
    expect(findElementByProp(modalTree, (p) => p.id === 'nw-project')?.value).toBe('proj-beta');

    // Fill Beta brief and launch cleanly (200)
    await act(async () => {
      const ttl = findElementByProp(modalTree, (p) => p.id === 'nw-title');
      const msg = findElementByProp(modalTree, (p) => p.id === 'nw-message');
      (ttl!.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Beta rollout' },
      });
      (msg!.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Run Beta checklist.' },
      });
    });
    await act(async () => {
      const form = findElementByProp(modalTree, (p) => typeof p.onSubmit === 'function');
      (form!.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault() {} });
      await Promise.resolve();
    });
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(startSpy.mock.calls[0][0].projectId).toBe('proj-beta');
    expect(isOpen).toBe(false);
    expect(readNewWorkstreamDraft()).toBeNull();
    expect(readPendingWorkstreamLaunch()).toBeNull();

    // Commit closed state (mimicking App.tsx keeping NewWorkstreamModal mounted with open={false})
    await act(async () => root.render(<ScopedHarness />));

    // Switch sidebar workspaceFilter to Alpha, then reopen NewWorkstreamModal
    currentWorkspace = 'ws-alpha';
    await act(async () => root.render(<ScopedHarness />));
    isOpen = true;
    await act(async () => root.render(<ScopedHarness />));

    // MUST have Alpha project selected and completely empty title + brief!
    expect(findElementByProp(modalTree, (p) => p.id === 'nw-project')?.value).toBe('proj-alpha');
    expect(findElementByProp(modalTree, (p) => p.id === 'nw-title')?.value).toBe('');
    expect(findElementByProp(modalTree, (p) => p.id === 'nw-message')?.value).toBe('');

    // Verify typing a new Alpha brief submits under proj-alpha (NOT proj-beta!)
    await act(async () => {
      const msg = findElementByProp(modalTree, (p) => p.id === 'nw-message');
      (msg!.onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Run Alpha task.' },
      });
    });
    await act(async () => {
      const form = findElementByProp(modalTree, (p) => typeof p.onSubmit === 'function');
      (form!.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault() {} });
      await Promise.resolve();
    });
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(startSpy.mock.calls[1][0].projectId).toBe('proj-alpha');
    expect(startSpy.mock.calls[1][0].message).toBe('Run Alpha task.');

    await act(async () => root.unmount());
  });

  it('11. launch-archived & workspace-scoped unsent drafts: isolates unsent drafts per workspace and never silently pairs a disappeared project with defaultProjectId', async () => {
    installSessionStorage();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    resetNewWorkstreamLaunchTrackerForTest();

    const fullSnapshot = makeSnapshot({
      workspaces: [
        { id: 'ws-alpha', label: 'Alpha' },
        { id: 'ws-beta', label: 'Beta' },
      ],
      projects: [
        { id: 'proj-alpha', title: 'Alpha QA', workspace: 'ws-alpha', defaultProvider: null, defaultModel: null },
        { id: 'proj-beta', title: 'Beta Ops', workspace: 'ws-beta', defaultProvider: null, defaultModel: null },
      ],
    });
    const betaArchivedSnapshot = makeSnapshot({
      ...fullSnapshot,
      projects: [
        { id: 'proj-alpha', title: 'Alpha QA', workspace: 'ws-alpha', defaultProvider: null, defaultModel: null },
      ],
    });

    // 1. User writes an unsent Beta brief under ws-beta (saved to sessionStorage, no launch yet)
    writeNewWorkstreamDraft(
      {
        workspace: 'ws-beta',
        projectId: 'proj-beta',
        title: 'Beta only title',
        message: 'Beta-only confidential brief.',
        useWorktree: false,
        worktreeRef: 'main',
        branchName: '',
        uncertainLaunch: null,
      },
      'ws-beta'
    );

    const mountModal = async (snap: DashboardSnapshot, ws: string) => {
      let modalTree: ReactNode;
      function Harness() {
        modalTree = NewWorkstreamModal({
          open: true,
          onClose: () => {},
          snapshot: snap,
          workspaceFilter: ws,
          onSnapshot: () => {},
        });
        return null;
      }
      const root = createRoot({
        nodeType: 1,
        tagName: 'DIV',
        ownerDocument: new EventTarget(),
        addEventListener() {},
      } as unknown as HTMLElement);
      await act(async () => root.render(<Harness />));
      return {
        tree: () => modalTree,
        unmount: () => act(async () => root.unmount()),
      };
    };

    // 2. Reload -> switch to Alpha (both when Beta still exists AND after Beta is archived):
    // Alpha MUST open completely clean targeting proj-alpha, NEVER showing the Beta brief!
    const alphaWhileBetaExists = await mountModal(fullSnapshot, 'ws-alpha');
    expect(findElementByProp(alphaWhileBetaExists.tree(), (p) => p.id === 'nw-project')?.value).toBe('proj-alpha');
    expect(findElementByProp(alphaWhileBetaExists.tree(), (p) => p.id === 'nw-message')?.value).toBe('');
    await alphaWhileBetaExists.unmount();

    const alphaAfterBetaArchived = await mountModal(betaArchivedSnapshot, 'ws-alpha');
    expect(findElementByProp(alphaAfterBetaArchived.tree(), (p) => p.id === 'nw-project')?.value).toBe('proj-alpha');
    expect(findElementByProp(alphaAfterBetaArchived.tree(), (p) => p.id === 'nw-message')?.value).toBe('');
    await alphaAfterBetaArchived.unmount();

    // 3. Resume the unsent Beta brief AFTER proj-beta is archived (under ws-beta OR under 'all'):
    // MUST restore the Beta brief, leave projectId EMPTY (never silently pair with proj-alpha),
    // show the missing-project warning, and DISABLE Launch until user picks a target project!
    const betaAfterArchived = await mountModal(betaArchivedSnapshot, 'ws-beta');
    expect(findElementByProp(betaAfterArchived.tree(), (p) => p.id === 'nw-message')?.value).toBe(
      'Beta-only confidential brief.'
    );
    expect(findElementByProp(betaAfterArchived.tree(), (p) => p.id === 'nw-project')?.value).toBe('');
    expect(
      findElementByProp(betaAfterArchived.tree(), (p) => p['data-missing-project-warning'] === 'true')
    ).toBeTruthy();
    const launchBtn = findElementByProp(betaAfterArchived.tree(), (p) => p.type === 'submit');
    expect(launchBtn?.disabled).toBe(true);
    await betaAfterArchived.unmount();

    // Also verify the 'all' scope draft when saved project disappears
    writeNewWorkstreamDraft(
      {
        workspace: 'all',
        projectId: 'proj-beta',
        title: 'All-scope Beta brief',
        message: 'Beta brief started from All view.',
        useWorktree: false,
        worktreeRef: 'main',
        branchName: '',
        uncertainLaunch: null,
      },
      'all'
    );
    const allAfterArchived = await mountModal(betaArchivedSnapshot, 'all');
    expect(findElementByProp(allAfterArchived.tree(), (p) => p.id === 'nw-project')?.value).toBe('');
    expect(findElementByProp(allAfterArchived.tree(), (p) => p.type === 'submit')?.disabled).toBe(true);
    await allAfterArchived.unmount();
  });

  it('13. launch-two-drafts: launching or discarding in a scoped workspace preserves an unrelated All-workspaces draft', async () => {
    installSessionStorage();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    clearNewWorkstreamDraft('all');
    clearNewWorkstreamDraft('ws-alpha');
    clearNewWorkstreamDraft('ws-beta');
    clearPendingWorkstreamLaunch();
    resetNewWorkstreamLaunchTrackerForTest();

    const fullSnapshot: DashboardSnapshot = makeSnapshot({
      workspaces: [
        { id: 'ws-alpha', label: 'Alpha' },
        { id: 'ws-beta', label: 'Beta' },
      ],
      projects: [
        { id: 'proj-alpha', title: 'Alpha Project', workspace: 'ws-alpha', defaultProvider: null, defaultModel: null },
        { id: 'proj-beta', title: 'Beta Project', workspace: 'ws-beta', defaultProvider: null, defaultModel: null },
      ],
    });

    // 1. User saves an unsent Beta brief under 'all' scope (e.g. before reload)
    writeNewWorkstreamDraft(
      {
        workspace: 'all',
        projectId: 'proj-beta',
        title: 'Beta all-scope title',
        message: 'Unrelated Beta brief saved under All.',
        useWorktree: false,
        worktreeRef: 'main',
        branchName: '',
        uncertainLaunch: null,
      },
      'all'
    );

    const startSpy = vi.spyOn(pr11Api, 'startThreadWithEffort').mockResolvedValueOnce({
      ok: true,
      threadId: 'th-alpha-1',
      threadLink: null,
      snapshot: fullSnapshot,
    });

    let modalTree: ReactNode;
    let openProp = true;
    let wsProp = 'ws-alpha';
    function Harness() {
      modalTree = NewWorkstreamModal({
        open: openProp,
        onClose: () => {
          openProp = false;
        },
        snapshot: fullSnapshot,
        workspaceFilter: wsProp,
        onSnapshot: () => {},
      });
      return null;
    }
    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);

    // 2. Switch to Alpha, enter an Alpha task, and launch it successfully
    await act(async () => root.render(<Harness />));
    const msgEl = findElementByProp(modalTree, (p) => p.id === 'nw-message');
    await act(async () => {
      (msgEl?.onChange as ((e: { target: { value: string } }) => void) | undefined)?.({
        target: { value: 'Launch distinct Alpha task.' },
      });
    });
    const formEl = findElementByProp(modalTree, (p) => typeof p.onSubmit === 'function');
    await act(async () => {
      (formEl?.onSubmit as ((e: { preventDefault(): void }) => void) | undefined)?.({
        preventDefault() {},
      });
    });
    // Commit closed transition mimicking App.tsx
    openProp = false;
    await act(async () => root.render(<Harness />));

    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(readNewWorkstreamDraft('ws-alpha')).toBeNull();
    // Unrelated 'all' draft MUST survive the successful Alpha launch!
    expect(readNewWorkstreamDraft('all')).toMatchObject({
      projectId: 'proj-beta',
      title: 'Beta all-scope title',
      message: 'Unrelated Beta brief saved under All.',
    });

    // Reopening in 'all' restores the Beta brief intact
    wsProp = 'all';
    openProp = true;
    await act(async () => root.render(<Harness />));
    expect(findElementByProp(modalTree, (p) => p.id === 'nw-project')?.value).toBe('proj-beta');
    expect(findElementByProp(modalTree, (p) => p.id === 'nw-message')?.value).toBe(
      'Unrelated Beta brief saved under All.'
    );
    await act(async () => root.unmount());

    // 3. Discarding an uncertain Alpha launch (even while opened from 'all') MUST NOT wipe 'all''s Beta draft
    startSpy.mockRejectedValueOnce(new Error('Failed to fetch'));
    openProp = true;
    wsProp = 'ws-alpha';
    const root2 = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root2.render(<Harness />));
    await act(async () => {
      (
        findElementByProp(modalTree, (p) => p.id === 'nw-message')?.onChange as
          | ((e: { target: { value: string } }) => void)
          | undefined
      )?.({
        target: { value: 'Uncertain Alpha task.' },
      });
    });
    await act(async () => {
      (
        findElementByProp(modalTree, (p) => typeof p.onSubmit === 'function')?.onSubmit as
          | ((e: { preventDefault(): void }) => void)
          | undefined
      )?.({
        preventDefault() {},
      });
    });
    // Switch to 'all' while Alpha's uncertain launch is active, then click Discard
    wsProp = 'all';
    await act(async () => root2.render(<Harness />));
    const discardBtn = findElementByProp(
      modalTree,
      (p) => p.type === 'button' && typeof p.onClick === 'function' && String(p.children).includes('Discard')
    );
    expect(discardBtn).toBeTruthy();
    await act(async () => {
      (discardBtn?.onClick as (() => void) | undefined)?.();
    });

    expect(readNewWorkstreamDraft('ws-alpha')).toBeNull();
    expect(readNewWorkstreamDraft('all')).toMatchObject({
      projectId: 'proj-beta',
      title: 'Beta all-scope title',
      message: 'Unrelated Beta brief saved under All.',
    });
    // Modal in 'all' restores the preserved 'all' Beta brief rather than wiping it
    expect(findElementByProp(modalTree, (p) => p.id === 'nw-message')?.value).toBe(
      'Unrelated Beta brief saved under All.'
    );

    await act(async () => root2.unmount());
    startSpy.mockRestore();
  });

  it('14. Codex R6 Medium #5: unchanged unstructured outbound_draft card sends null expectedDraftContact/Channel matching server cardDraft()', () => {
    const src = readFileSync(new URL('../../components/inbox/CardDetail.tsx', import.meta.url), 'utf8');
    expect(src).toContain('const draftMetaContact =');
    expect(src).toContain('const draftMetaChannel =');
    expect(src).toContain('const draftContact = draftMetaContact ?? card.sender;');
    expect(src).toContain('const draftChannel = draftMetaChannel ?? card.channel;');
    expect(src).toContain('expectedDraftContact: string | null = draftMetaContact');
    expect(src).toContain('expectedDraftChannel: string | null = draftMetaChannel');
  });

  it('15. implicit-approve.mjs: hides Approve/Approve default for unshown earlier-message defaults while keeping concrete proposals approvable', () => {
    const blockedAsks = [
      { ask: 'Confirm the four defaults from the earlier message.', def: 'Use the defaults above.' },
      { ask: 'Approve the defaults we discussed yesterday.', def: '' },
      { ask: 'Please approve the proposed steps in my last message.', def: '' },
      { ask: 'Please confirm the two defaults above.', def: 'Use the two proposed options.' },
    ];
    for (const { ask, def } of blockedAsks) {
      const card = makeCard({
        id: 'card-implicit-web',
        askMessageId: 'ask-implicit-web',
        kind: 'decision',
        items: [
          {
            itemNumber: 1,
            ask,
            defaultAction: def,
            hasDefault: Boolean(def),
            reversible: true,
            deadlinePkt: null,
            deadlineAt: null,
          },
        ],
      });
      const [row] = buildRowModels(card);
      expect(row.hasDefault, ask).toBe(false);
      expect(row.requiresAnswer, ask).toBe(true);
      expect(choicesFor(row), ask).toEqual(['override', 'hold']);
    }

    const explicitCard = makeCard({
      id: 'card-explicit-web',
      askMessageId: 'ask-explicit-web',
      kind: 'decision',
      items: [
        {
          itemNumber: 1,
          ask: 'Approve the blue preview layout?',
          defaultAction: 'Use the blue preview layout.',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
          deadlineAt: null,
        },
      ],
    });
    const [explicitRow] = buildRowModels(explicitCard);
    expect(explicitRow.hasDefault).toBe(true);
    expect(explicitRow.requiresAnswer).toBe(false);
    expect(choicesFor(explicitRow)).toEqual(['default', 'override', 'hold']);
  });

  it('16. restore-target.mjs & HealthView empty connectors: preserves saved Beta target+fields across Alpha Cancel->All reopen->Launch, and shows neutral No connector checks yet', async () => {
    installSessionStorage();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    clearPendingWorkstreamLaunch();
    clearNewWorkstreamDraft('all');
    clearNewWorkstreamDraft('ws-alpha');
    resetNewWorkstreamLaunchTrackerForTest();

    const snap = makeSnapshot({
      workspaces: [
        { id: 'ws-alpha', label: 'Alpha' },
        { id: 'ws-beta', label: 'Beta' },
      ],
      projects: [
        { id: 'proj-alpha', title: 'Alpha QA', workspace: 'ws-alpha', defaultProvider: null, defaultModel: null },
        { id: 'proj-beta', title: 'Beta QA', workspace: 'ws-beta', defaultProvider: null, defaultModel: null },
      ],
    });
    const catalog = [
      {
        providerId: 'codex_primary',
        label: 'Codex Primary',
        provider: 'codex',
        accentColor: '#10a37f',
        status: 'ok' as const,
        defaultModel: 'gpt-6-codex',
        models: [
          {
            id: 'gpt-6-codex',
            label: 'GPT-6 Codex',
            options: [
              {
                id: 'reasoningEffort',
                label: 'Effort',
                defaultValue: 'high',
                choices: [
                  { value: 'high', label: 'High' },
                  { value: 'max', label: 'Max' },
                ],
              },
            ],
          },
        ],
      },
    ];
    const postedPayloads: Array<Record<string, unknown>> = [];
    const startSpy = vi.spyOn(pr11Api, 'startThreadWithEffort').mockImplementation(async (payload) => {
      postedPayloads.push(payload as unknown as Record<string, unknown>);
      return { ok: true, threadId: 'th-beta-restored', threadLink: null, snapshot: snap };
    });

    // Seed saved 'all' Beta draft with custom fields (as if persisted before reload)
    writeNewWorkstreamDraft(
      {
        workspace: 'all',
        projectId: 'proj-beta',
        title: 'Beta branding title',
        message: 'Only Beta, review the sample branding for the Beta project.',
        selectedSub: 'codex_primary',
        model: 'gpt-6-codex',
        effort: 'max',
        effortOptionId: 'reasoningEffort',
        useWorktree: true,
        worktreeRef: 'release-v2',
        branchName: 'feat/beta-branding',
        uncertainLaunch: null,
      },
      'all'
    );

    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    let setOpenState!: (v: boolean) => void;
    let setWsState!: (v: string) => void;
    let modalTree: ReactNode = null;
    function Harness() {
      const [open, setOpen] = useState(false);
      const [ws, setWs] = useState('ws-alpha');
      setOpenState = setOpen;
      setWsState = setWs;
      modalTree = NewWorkstreamModal({
        open,
        snapshot: snap,
        workspaceFilter: ws,
        providerCatalog: catalog,
        onClose: () => setOpen(false),
        onSnapshot: () => {},
      });
      return null;
    }

    // 1. Mount closed, open in Alpha, type an Alpha brief, then Cancel (closes modal and resets state)
    await act(async () => root.render(<Harness />));
    await act(async () => setOpenState(true));
    await act(async () => {
      (
        findElementByProp(modalTree, (p) => p.id === 'nw-message')?.onChange as
          | ((e: { target: { value: string } }) => void)
          | undefined
      )?.({ target: { value: 'A separate Alpha brief.' } });
    });
    const cancelBtn = findElementByProp(
      modalTree,
      (p) => p.type === 'button' && typeof p.onClick === 'function' && String(p.children) === 'Cancel'
    );
    expect(cancelBtn).toBeTruthy();
    await act(async () => {
      (cancelBtn?.onClick as (() => void) | undefined)?.();
    });
    expect(findElementByProp(modalTree, (p) => p.id === 'nw-message')).toBeUndefined();
    expect(readNewWorkstreamDraft('ws-alpha')).toBeNull();
    expect(readNewWorkstreamDraft('all')).toMatchObject({ projectId: 'proj-beta' });

    // 2. Return to 'all', reopen modal, and immediately submit Launch
    await act(async () => {
      setWsState('all');
      setOpenState(true);
    });

    expect({
      proj: findElementByProp(modalTree, (p) => p.id === 'nw-project')?.value,
      msg: findElementByProp(modalTree, (p) => p.id === 'nw-message')?.value,
      draftAll: readNewWorkstreamDraft('all'),
    }).toMatchObject({
      proj: 'proj-beta',
      msg: 'Only Beta, review the sample branding for the Beta project.',
    });

    await act(async () => {
      (
        findElementByProp(modalTree, (p) => typeof p.onSubmit === 'function')?.onSubmit as
          | ((e: { preventDefault(): void }) => void)
          | undefined
      )?.({ preventDefault() {} });
    });

    expect(postedPayloads).toHaveLength(1);
    expect(postedPayloads[0]).toMatchObject({
      projectId: 'proj-beta',
      title: 'Beta branding title',
      message: 'Only Beta, review the sample branding for the Beta project.',
      provider: 'codex_primary',
      model: 'gpt-6-codex',
      worktree: 'release-v2',
      branch: 'feat/beta-branding',
    });

    await act(async () => root.unmount());
    startSpy.mockRestore();

    // 3. HealthView empty or host-only snapshot shows neutral "No connector checks yet" (never "All connectors healthy")
    const emptyHealthHtml = renderToStaticMarkup(
      <FluidProvider>
        <HealthView
          snapshot={makeSnapshot({ health: [] })}
          workspaceFilter="all"
          onSnapshot={() => {}}
        />
      </FluidProvider>
    );
    expect(emptyHealthHtml).toContain('No connector checks yet');
    expect(emptyHealthHtml).not.toContain('All connectors healthy');

    const hostOnlyHealthHtml = renderToStaticMarkup(
      <FluidProvider>
        <HealthView
          snapshot={makeSnapshot({
            health: [
              {
                id: 'host-cpu',
                category: 'host',
                name: 'Host runtime',
                state: 'ok',
                summary: 'Normal',
                detail: null,
                repairHint: null,
                lastCheckedAt: '2026-12-20T06:00:00.000Z',
                lastSuccessAt: '2026-12-20T06:00:00.000Z',
              },
            ],
          })}
          workspaceFilter="all"
          onSnapshot={() => {}}
        />
      </FluidProvider>
    );
    expect(hostOnlyHealthHtml).toContain('No connector checks yet');
    expect(hostOnlyHealthHtml).not.toContain('All connectors healthy');
  });

  it('17. prepared-items, notify-drafts, missive internal comments & distinguish-replies preview parity', async () => {
    installSessionStorage();

    // 1. prepared-items / carry-staged: baseAsk flags edited, swapped, shifted, removed, or legacy rows as ask_changed
    const origCard = makeCard({
      id: 'card-r6-item-id',
      askMessageId: 'ask-id-1',
      items: [
        { ask: 'Which theme should the cover use?', defaultAction: 'Use blue.', hasDefault: true, reversible: true, deadlinePkt: null },
        { ask: 'Which format should the export use?', defaultAction: 'Use CSV.', hasDefault: true, reversible: true, deadlinePkt: null },
        { ask: 'Which layout should the footer use?', defaultAction: 'Use the left pane.', hasDefault: true, reversible: true, deadlinePkt: null },
      ],
    });
    const replacedCard = makeCard({
      id: 'card-r6-item-id',
      askMessageId: 'ask-id-1',
      items: [
        { ask: 'Which theme should the cover use?', defaultAction: 'Use blue.', hasDefault: true, reversible: true, deadlinePkt: null },
        { ask: 'Which file type should we require for partner uploads?', defaultAction: 'Use CSV.', hasDefault: true, reversible: true, deadlinePkt: null },
        { ask: 'Which layout should the footer use?', defaultAction: 'Use the left pane.', hasDefault: true, reversible: true, deadlinePkt: null },
      ],
    });
    const stagedDraft = {
      askMessageId: 'ask-id-1',
      rows: {
        '1': {
          choice: 'override' as const,
          text: 'Use TSV for the export.',
          baseAnsweredAt: null,
          baseAsk: 'Which format should the export use?',
        },
      },
      reopened: [],
      note: '',
    };
    const origRows = buildRowModels(origCard);
    const replacedRows = buildRowModels(replacedCard);
    expect(rowDraftStaleReason(origRows[1], stagedDraft.rows['1'], false)).toBeNull();
    expect(rowDraftStaleReason(replacedRows[1], stagedDraft.rows['1'], false)).toBe('ask_changed');
    expect(isRowDraftStale(replacedRows[1], stagedDraft.rows['1'], false)).toBe(true);
    // Legacy draft without baseAsk is conservatively flagged ask_changed even before sync
    expect(
      rowDraftStaleReason(origRows[1], { choice: 'override', text: 'Use TSV.', baseAnsweredAt: null }, false)
    ).toBe('ask_changed');
    // buildSelections always carries the originally viewed ask text
    expect(buildSelections(replacedRows, stagedDraft).selections).toEqual([
      {
        index: 1,
        choice: 'override',
        overrideText: 'Use TSV for the export.',
        expectedAsk: 'Which format should the export use?',
        expectedContext: '',
        expectedPriorAnsweredAt: null,
      },
    ]);
    // Review latest clears choice on ask_changed while keeping typed override text for inspection
    const reviewed = applyReviewLatestToDraft(replacedRows[1], stagedDraft);
    expect(reviewed.rows['1']).toEqual({
      choice: null,
      text: 'Use TSV for the export.',
      baseAnsweredAt: null,
      baseAsk: 'Which file type should we require for partner uploads?',
      baseContext: '',
    });

    // 2. notify-drafts: background workspaceFilter switch while modal is open MUST NOT overwrite or erase 'all' Beta draft
    resetNewWorkstreamLaunchTrackerForTest();
    clearNewWorkstreamDraft('all');
    clearNewWorkstreamDraft('ws-alpha');
    writeNewWorkstreamDraft(
      {
        workspace: 'all',
        projectId: 'proj-beta',
        title: 'Beta all title',
        message: 'Saved Beta brief under All.',
        selectedSub: 'default',
        model: '',
        effort: null,
        effortOptionId: null,
        useWorktree: false,
        worktreeRef: 'main',
        branchName: '',
        uncertainLaunch: null,
      },
      'all'
    );
    const modalSnap = makeSnapshot({
      projects: [
        { id: 'proj-alpha', title: 'Alpha QA', workspace: 'ws-alpha', defaultProvider: null, defaultModel: null },
        { id: 'proj-beta', title: 'Beta QA', workspace: 'ws-beta', defaultProvider: null, defaultModel: null },
      ],
    });
    const root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    let setWs!: (ws: string) => void;
    let modalTree: ReactNode = null;
    function NotifyHarness() {
      const [ws, updateWs] = useState('ws-alpha');
      setWs = updateWs;
      modalTree = NewWorkstreamModal({
        open: true,
        snapshot: modalSnap,
        workspaceFilter: ws,
        providerCatalog: undefined,
        onClose: () => {},
        onSnapshot: () => {},
      });
      return null;
    }
    await act(async () => root.render(<NotifyHarness />));
    // Type into Alpha modal, then simulate notification changing background workspaceFilter to 'all'
    await act(async () => {
      (
        findElementByProp(modalTree, (p) => p.id === 'nw-message')?.onChange as
          | ((e: { target: { value: string } }) => void)
          | undefined
      )?.({ target: { value: 'In-progress Alpha note.' } });
    });
    await act(async () => setWs('all'));
    // 'all' Beta draft MUST remain completely untouched!
    expect(readNewWorkstreamDraft('all')).toMatchObject({
      projectId: 'proj-beta',
      title: 'Beta all title',
      message: 'Saved Beta brief under All.',
    });
    expect(readNewWorkstreamDraft('ws-alpha')?.message).toBe('In-progress Alpha note.');
    await act(async () => root.unmount());

    // 3. Missive internal comments render with Internal comment label and NO delivered double-ticks
    const missiveItem = makeComms({
      id: 'comm-missive-comment',
      channel: 'Missive',
      direction: 'inbound',
      state: 'needs_reply',
      waitReason: null,
      contact: 'Client North',
      messages: [
        {
          id: 'm-client',
          sender: 'Client North',
          isOperator: false,
          sentAt: '2026-12-20T06:00:00.000Z',
          text: 'When is the next demo?',
          external: true,
        },
        {
          id: 'm-internal',
          sender: 'Operator',
          isOperator: true,
          sentAt: '2026-12-20T06:01:00.000Z',
          text: 'The next demo starts at 3pm.',
          external: false,
        },
      ],
    });
    const chat = buildCommsChat(missiveItem, null);
    expect(chat[1]?.variant).toBe('note');
    expect(chat[1]?.delivery).toBeUndefined();
    const chatHtml = renderToStaticMarkup(<ChatThread messages={chat} />);
    expect(chatHtml).toContain('Internal comment');
    expect(chatHtml).toContain('aria-label="Internal comment"');
    expect(chatHtml).not.toContain('data-delivery="read"');

    // 4. distinguish-replies preview parity for late tail & Markdown link target
    const intro =
      'Before the next review, please choose which one of the two proposed release windows I should use for the rollout to ';
    const lateA = withReplyContext({ summary: `${intro}Amber.`, title: 'late', buriedTurns: 0, askCreatedAt: '2026-12-20T06:00:00.000Z' }, 'Use Tuesday.', true);
    const lateB = withReplyContext({ summary: `${intro}Birch.`, title: 'late', buriedTurns: 0, askCreatedAt: '2026-12-20T06:00:00.000Z' }, 'Use Tuesday.', true);
    expect(lateA).not.toBe(lateB);
    expect(lateA).toContain('Amber');
    expect(lateB).toContain('Birch');
    const linkA = withReplyContext(
      { summary: 'Choose the release date for [the attached ticket](https://tasks.example.invalid/Amber).', title: 'links', buriedTurns: 0, askCreatedAt: '2026-12-20T06:00:00.000Z' },
      'Use Tuesday.',
      true
    );
    const linkB = withReplyContext(
      { summary: 'Choose the release date for [the attached ticket](https://tasks.example.invalid/Birch).', title: 'links', buriedTurns: 0, askCreatedAt: '2026-12-20T06:00:00.000Z' },
      'Use Tuesday.',
      true
    );
    expect(linkA).not.toBe(linkB);
    expect(linkA).toContain('Amber');
    expect(linkB).toContain('Birch');
  });

  it('PR #12 Round 7 & Peer QA web regressions: legacy edit staleness, case-sensitive ask check, Workstreams filter alignment, gap-retry nonRetryable, visible-wait slow-send, and auth-sequence replacement targeting', async () => {
    // 1. R7 High #3 & #6: editing a legacy queued approval without expectedAsk stays stale; case change in ask is stale
    const legacyCard = makeCard({
      id: 'card-r7-legacy',
      askMessageId: 'ask-r7-legacy',
      items: [
        {
          ask: 'Deploy reports.csv immediately?',
          defaultAction: 'Deploy now',
          hasDefault: true,
          reversible: false,
          deadlinePkt: null,
        },
      ],
    });
    const rows = buildRowModels(legacyCard);
    expect(
      isRowDraftStale(rows[0], { choice: 'default', text: '', baseDefaultAction: 'Deploy now', baseAsk: 'Deploy Reports.csv immediately?' }, false)
    ).toBe(true);
    expect(
      isRowDraftStale(rows[0], { choice: 'default', text: '', baseDefaultAction: 'Deploy now', baseAsk: 'Deploy reports.csv immediately?' }, false)
    ).toBe(false);
    // Missing baseAsk on legacy queued approval -> MUST be flagged stale!
    expect(isRowDraftStale(rows[0], { choice: 'default', text: '', baseDefaultAction: 'Deploy now' }, false)).toBe(true);

    // 2. Peer QA gap-retry: nonRetryable 409 hides Retry button while keeping Edit (draft preserved) & alert copy
    const nonRetryableErr = new ApiError(
      'This ask is too far back in thread history to verify automatically. Open the original thread in T3 to check whether it is still open before replying. Nothing was sent.',
      409,
      true,
      true,
      false,
      undefined,
      false
    );
    const formatted = formatQueueErrorMessage(nonRetryableErr, true, true);
    expect(formatted.status).toBe(409);
    expect(formatted.nonRetryable).toBe(true);
    const basePayload: QueueDispatchPayload = {
      kind: 'reply',
      text: 'Use blue for the Copper cover.',
      outgoingText: 'Use blue for the Copper cover.',
      attachments: [],
      expectedAskMessageId: 'ask-gap',
      markDone: true,
      lane: null,
    };
    const queuedItem = createQueuedMessageItem('card-gap', basePayload, '2026-12-20T05:00:00.000Z', 'opt-gap-1');
    const failedNonRetryable = markQueueItemFailed([queuedItem], 'opt-gap-1', formatted);
    const failedHtml = renderToStaticMarkup(
      <FluidProvider>
        <OptimisticChatRows
          items={failedNonRetryable}
          agentWorking={false}
          onRetry={() => {}}
          onEdit={() => {}}
          onCancelQueued={() => {}}
        />
      </FluidProvider>
    );
    expect(failedHtml).toContain('Open the original thread in T3');
    expect(failedHtml).not.toContain('data-retry-message');
    expect(failedHtml).toContain('Edit');

    // 3. Peer QA visible-wait: OptimisticChatRows times slow-send from payload.startedAt while sentAtMs is null
    const startedMs = Date.parse('2026-12-20T05:00:00.000Z');
    const sendingItems = markQueueItemSending([queuedItem], 'opt-gap-1', startedMs);
    expect(sendingItems[0].sentAtMs).toBeNull();
    const fastHtml = renderToStaticMarkup(
      <FluidProvider>
        <OptimisticChatRows
          items={sendingItems}
          agentWorking={false}
          nowMs={startedMs + 4_000}
          onRetry={() => {}}
          onEdit={() => {}}
          onCancelQueued={() => {}}
        />
      </FluidProvider>
    );
    expect(fastHtml).toContain('>Sending<');
    expect(fastHtml).not.toContain('still waiting for T3');
    const slowHtml = renderToStaticMarkup(
      <FluidProvider>
        <OptimisticChatRows
          items={sendingItems}
          agentWorking={false}
          nowMs={startedMs + 15_000}
          onRetry={() => {}}
          onEdit={() => {}}
          onCancelQueued={() => {}}
        />
      </FluidProvider>
    );
    expect(slowHtml).toContain('Sending (still waiting for T3...)');

    // 4. Peer QA auth-sequence: findReplacementCard stays on unique refreshed Amber link instead of jumping to Birch
    const birchCard = makeCard({
      id: 'card-birch',
      threadId: 'access-room',
      kind: 'auth_grant',
      askMessageId: 'birch',
      askCreatedAt: '2026-12-20T04:00:00.000Z',
      summary: 'Sign in to AWS for the Birch profile via https://login.example.invalid/device/BIRCH',
    });
    const amberOld = makeCard({
      id: 'card-amber-old',
      threadId: 'access-room',
      kind: 'auth_grant',
      askMessageId: 'expired',
      askCreatedAt: '2026-12-20T04:05:00.000Z',
      summary: 'Sign in to AWS for the Amber profile via https://login.example.invalid/device/FIRST',
    });
    const amberNew = makeCard({
      id: 'card-amber-new',
      threadId: 'access-room',
      kind: 'auth_grant',
      askMessageId: 'fresh',
      askCreatedAt: '2026-12-20T04:15:00.000Z',
      summary: 'Sign in to AWS for the Amber profile via https://login.example.invalid/device/NEW',
    });
    const prevIds = new Set([birchCard.id, amberOld.id]);
    expect(findReplacementCard(amberOld, [birchCard, amberNew], prevIds)?.id).toBe(amberNew.id);
    // When Amber completes and only Birch remains, Birch must NOT match as Amber's replacement
    expect(findReplacementCard(amberNew, [birchCard], new Set([birchCard.id, amberNew.id]))).toBeNull();
    // profile-swap.mjs: URL-only query params (?profile=, ?role=, ?access=), separate domains, account numbers, 2-letter codes, and simultaneous dual renewal
    const mkAuth = (id: string, summary: string, at: string) =>
      makeCard({ id, threadId: 'swap-room', kind: 'auth_grant', askMessageId: id, askCreatedAt: at, summary, body: summary });
    for (const [label, oldS, peerS, newAmberS, newBirchS] of [
      ['query', 'Sign in to AWS via https://login.example.invalid/device/old1?profile=amber', 'Sign in to AWS via https://login.example.invalid/device/prior2?profile=birch', 'Sign in to AWS via https://login.example.invalid/device/new1?profile=amber', 'Sign in to AWS via https://login.example.invalid/device/new2?profile=birch'],
      ['role', 'Sign in to AWS via https://login.example.invalid/device/old1?role=amber', 'Sign in to AWS via https://login.example.invalid/device/prior2?role=birch', 'Sign in to AWS via https://login.example.invalid/device/new1?role=amber', 'Sign in to AWS via https://login.example.invalid/device/new2?role=birch'],
      ['access', 'Sign in to AWS via https://login.example.invalid/device/old1?access=amber', 'Sign in to AWS via https://login.example.invalid/device/prior2?access=birch', 'Sign in to AWS via https://login.example.invalid/device/new1?access=amber', 'Sign in to AWS via https://login.example.invalid/device/new2?access=birch'],
      ['domain', 'Sign in to AWS via https://amber.example.invalid/device/old1', 'Sign in to AWS via https://birch.example.invalid/device/prior2', 'Sign in to AWS via https://amber.example.invalid/device/new1', 'Sign in to AWS via https://birch.example.invalid/device/new2'],
      ['number', 'Sign in to AWS for account 2812 via https://login.example.invalid/device/old1', 'Sign in to AWS for account 9821 via https://login.example.invalid/device/prior2', 'Sign in to AWS for account 2812 via https://login.example.invalid/device/new1', 'Sign in to AWS for account 9821 via https://login.example.invalid/device/new2'],
      ['short-code', 'Sign in to AWS for profile QA via https://login.example.invalid/device/old1', 'Sign in to AWS for profile EU via https://login.example.invalid/device/prior2', 'Sign in to AWS for profile QA via https://login.example.invalid/device/new1', 'Sign in to AWS for profile EU via https://login.example.invalid/device/new2'],
      ['tenant-path', 'Sign in to AWS via https://login.example.invalid/amber/device/old1', 'Sign in to AWS via https://login.example.invalid/birch/device/prior2', 'Sign in to AWS via https://login.example.invalid/amber/device/new1', 'Sign in to AWS via https://login.example.invalid/birch/device/new2'],
      ['non-ts-a-path', 'Sign in to AWS via https://login.example.invalid/a/amber?code=111', 'Sign in to AWS via https://login.example.invalid/a/birch?code=222', 'Sign in to AWS via https://login.example.invalid/a/amber?code=333', 'Sign in to AWS via https://login.example.invalid/a/birch?code=444'],
      ['auth-verify-path', 'Sign in to AWS via https://login.example.invalid/auth/amber/verify/old1', 'Sign in to AWS via https://login.example.invalid/auth/birch/verify/prior2', 'Sign in to AWS via https://login.example.invalid/auth/amber/verify/new1', 'Sign in to AWS via https://login.example.invalid/auth/birch/verify/new2'],
    ] as const) {
      const oldC = mkAuth('old', oldS, '2026-12-20T04:00:00.000Z');
      const peerC = mkAuth('peer', peerS, '2026-12-20T04:05:00.000Z');
      const newA = mkAuth('new-a', newAmberS, '2026-12-20T04:10:00.000Z');
      const newB = mkAuth('new-b', newBirchS, '2026-12-20T04:10:00.000Z');
      const beforeIds = new Set([oldC.id, peerC.id]);
      expect(findReplacementCard(oldC, [peerC, newA], beforeIds)?.id, `${label} single`).toBe(newA.id);
      expect(findReplacementCard(oldC, [newB, newA], beforeIds)?.id, `${label} both`).toBe(newA.id);
    }

    // 5. Peer QA filter-targets: WorkstreamsView aligns matched card/item urgency, due label, and multi-item Spruce match
    const baseSnap = makeSnapshot();
    const valleyCard = makeCard({
      id: 'card-valley',
      threadId: 'th-filter',
      workspace: 'ws-a',
      priority: 'normal',
      summary: 'Review Valley deployment window',
      defaultDeadlinePkt: 'today 16:10 PKT',
      items: [
        {
          ask: 'Review Valley deployment window',
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: 'today 16:10 PKT',
          deadlineAt: '2026-12-20T11:10:00.000Z',
        },
      ],
    });
    const summitCard = makeCard({
      id: 'card-summit',
      threadId: 'th-filter',
      workspace: 'ws-a',
      priority: 'urgent',
      summary: 'Approve Summit cutover',
      defaultDeadlinePkt: 'Now',
      items: [
        {
          ask: 'Approve Summit cutover',
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: 'Now',
          deadlineAt: null,
        },
      ],
    });
    const birchSpruceCard = makeCard({
      id: 'card-birch-spruce',
      threadId: 'th-multi',
      workspace: 'ws-a',
      priority: 'normal',
      summary: 'Choose Birch layout',
      items: [
        { ask: 'Choose Birch layout', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, deadlineAt: null },
        { ask: 'Approve Spruce export format', defaultAction: 'Use CSV', hasDefault: true, reversible: true, deadlinePkt: null, deadlineAt: null },
      ],
    });
    const wsSnap: DashboardSnapshot = {
      ...baseSnap,
      cards: [summitCard, valleyCard, birchSpruceCard],
      workstreams: [
        makeWorkstream({
          id: 'ws-filter',
          threadId: 'th-filter',
          title: 'Release coordination',
          workspace: 'ws-a',
          status: 'needs_you',
          lastActivityAt: '2026-12-20T05:00:00.000Z',
          blockedOnMeCount: 2,
          blockedOnMeSummary: [summitCard.summary, valleyCard.summary],
        }),
        makeWorkstream({
          id: 'ws-multi',
          threadId: 'th-multi',
          title: 'Multi item stream',
          workspace: 'ws-a',
          status: 'needs_you',
          lastActivityAt: '2026-12-20T05:00:00.000Z',
          blockedOnMeCount: 1,
          blockedOnMeSummary: [birchSpruceCard.summary],
        }),
      ],
    };
    const spruceHtml = renderToStaticMarkup(
      <FluidProvider>
        <WorkstreamsView
          settlingThreadIds={{}}
          onSettle={() => {}}
          snapshot={wsSnap}
          workspaceFilter="all"
          onJumpToCard={() => {}}
          onSnapshot={() => {}}
          onNewWorkstream={() => {}}
          nowMs={Date.parse('2026-12-20T04:00:00.000Z')}
        />
      </FluidProvider>
    );
    expect(spruceHtml).toContain('Release coordination');
    expect(spruceHtml).toContain('Multi item stream');

    // 6. Codex R8 H3 & M1: context changes flag row stale, buildSelections sends expectedContext, buildExpectedReplyItems includes context
    const ctxCard = makeCard({
      id: 'card-r8-ctx',
      askMessageId: 'ask-r8-ctx',
      items: [
        {
          ask: 'Deploy pipeline?',
          context: 'Target: Production',
          defaultAction: 'Use blue',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ],
    });
    const ctxRows = buildRowModels(ctxCard);
    expect(
      isRowDraftStale(
        ctxRows[0],
        { choice: 'default', text: '', baseDefaultAction: 'Use blue', baseAsk: 'Deploy pipeline?', baseContext: 'Target: Staging' },
        false
      )
    ).toBe(true);
    expect(
      isRowDraftStale(
        ctxRows[0],
        { choice: 'default', text: '', baseDefaultAction: 'Use blue', baseAsk: 'Deploy pipeline?', baseContext: 'Target: Production' },
        false
      )
    ).toBe(false);
    const builtCtx = buildSelections(ctxRows, {
      askMessageId: 'ask-r8-ctx',
      rows: {
        '0': { choice: 'default', text: '', baseAnsweredAt: null, baseDefaultAction: 'Use blue', baseAsk: 'Deploy pipeline?', baseContext: 'Target: Production' },
      },
      reopened: [],
      note: '',
    });
    expect(builtCtx.selections[0]?.expectedContext).toBe('Target: Production');
    expect(buildExpectedReplyItems(ctxCard)?.[0]?.context).toBe('Target: Production');
  });
});
