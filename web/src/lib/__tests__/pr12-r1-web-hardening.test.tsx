import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import {
  classifyCommsRevisionError,
  clearAllCommsRequestIds,
  clearCommsRequestId,
  commsRevisionRequestStorageKey,
  executeCommsRevisionRequest,
  readOrCreateCommsRequestId,
  type UncertainCommsRevision,
} from '@/components/CommsView';
import {
  handleInboxQueueNavigationKey,
  syncQueueRowAfterKeyboardStep,
} from '@/components/InboxView';
import {
  clearNewWorkstreamDraft,
  NewWorkstreamModal,
  readNewWorkstreamDraft,
  writeNewWorkstreamDraft,
} from '@/components/NewWorkstreamModal';
import { WorkstreamsView } from '@/components/WorkstreamsView';
import {
  shouldKeepCardOpenOnReply,
  useCardReply,
  type CardReplyState,
} from '@/components/composer/useCardReply';
import type { MessageQueueState } from '@/components/composer/useMessageQueue';
import { useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { CardDetail } from '@/components/inbox/CardDetail';
import { parseT3RuntimeRequest, SecretRequestBanner } from '@/components/inbox/SecretRequestBanner';
import { toast } from '@/components/liquid-glass/glass-toast';
import {
  ApiError,
  assertMutationResult,
  assertSnapshotResult,
  isValidDashboardSnapshot,
} from '@/lib/api';
import {
  canAutoReloadOnChunkError,
  CHUNK_RELOAD_STORAGE_KEY,
  hasUnsentWork,
  installChunkPreloadRecovery,
  registerUnsentWorkGuard,
  subscribeBlockedChunkReload,
} from '@/lib/chunk-recovery';
import {
  clearAllScopedDrafts,
  preserveRetiredWorkspaceDrafts,
  readScopedDraft,
  scopedDraftKey,
  sha256Hex,
  subscribeDraftMigrations,
  writeCardDraft,
  writeScopedDraft,
} from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';
import type { CommsItem, DashboardSnapshot, InboxCard, Workstream } from '@/lib/types';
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
    sessionStorage,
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
    askMessageId: overrides.askMessageId ?? 'ask-1',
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
    sourceFile: overrides.sourceFile ?? null,
    threadId: overrides.threadId ?? 'th-comms-1',
    threadLink: overrides.threadLink ?? 't3-thread://v2/local/th-comms-1',
    createdAt: overrides.createdAt ?? '2026-12-20T01:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-20T02:00:00.000Z',
  };
}

function makeSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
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

    // Header uses responsive flex-wrap + items-start + gap-y-2 + min-h-12 instead of rigid single-row h-12 clipping
    expect(html).toMatch(/<header[^>]*data-card-header[^>]*min-h-12[^>]*flex-wrap[^>]*items-start[^>]*gap-y-2/);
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
    expect(html).toMatch(/data-detail-dock[^>]*max-h-\[45dvh\][^>]*\[@media\(max-height:500px\)\]:max-h-none/);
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
