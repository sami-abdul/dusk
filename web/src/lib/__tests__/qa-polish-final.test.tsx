import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared';
import { BOOT_STALL_TIMEOUT_MS } from '@/App';
import { AppBootSkeleton } from '@/components/LoadingSkeleton';
import { CardDetail } from '@/components/inbox/CardDetail';
import { FluidProvider } from '@/lib/fluid-provider';
import { setStagedCardAttachments } from '@/lib/draft-store';
import {
  classifyWorkstreamLaunchError,
  createWorkstreamClientRequestId,
  NewWorkstreamModal,
  shouldApplyWorkstreamModalOutcome,
} from '@/components/NewWorkstreamModal';
import { shouldKeepCardOpenOnReply } from '@/components/composer/useCardReply';
import { formatQueueErrorMessage } from '@/components/composer/useMessageQueue';
import {
  ApiError,
  api,
  assertMutationResult,
  assertSnapshotResult,
  assertStartThreadResult,
  isValidDashboardSnapshot,
} from '@/lib/api';
import { pr11Api } from '@/lib/pr11-api';
import type { DashboardSnapshot } from '@/lib/types';

function makeValidSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    syncedAt: '2026-12-20T03:00:00.000Z',
    hostName: 'synthetic-host',
    tailscaleUrl: 'https://synthetic.example.invalid',
    workspaces: [{ id: 'ws-alpha', label: 'Alpha' }],
    counts: {
      needsYou: 1,
      urgent: 0,
      buried: 0,
      brokenHealth: 0,
      healthIssues: 0,
      pendingDrafts: 0,
      dueTrackerMe: 0,
      waitingOnOthers: 0,
    },
    cards: [
      {
        id: 'card-1',
        fingerprint: 'fp-1',
        kind: 'decision',
        workspace: 'ws-alpha',
        priority: 'normal',
        basePriority: 'normal',
        score: 50,
        status: 'open',
        title: 'Alpha: Choose storage engine',
        summary: 'Which storage engine should we use?',
        body: 'NEEDS YOU\nNeeds operator: Which storage engine should we use?',
        recommendedDefault: null,
        defaultDeadlinePkt: null,
        askMessageId: 'ask-1',
        reversibleDefault: false,
        items: [],
        threadId: 'th-1',
        threadTitle: 'Alpha',
        threadLink: null,
        sourceRef: 't3:th-1',
        sender: 'Alpha',
        channel: 'T3 Thread',
        buriedTurns: 0,
        askCreatedAt: '2026-12-20T02:00:00.000Z',
        snoozedUntil: null,
        resolvedAt: null,
        resolutionNote: null,
        appliedRuleIds: [],
        metadata: {},
        updatedAt: '2026-12-20T02:00:00.000Z',
      },
    ],
    workstreams: [
      {
        id: 'ws_th-1',
        workspace: 'ws-alpha',
        title: 'Alpha',
        threadId: 'th-1',
        threadLink: 't3-thread://v2/local/th-1',
        status: 'needs_you',
        activeProvider: 'codex',
        activeModel: 'gpt-5',
        lane: 'min',
        blockedOnMeCount: 1,
        waitingOnOthersCount: 0,
        runningWorkersCount: 0,
        itemCount: 2,
        compactionRisk: false,
        openPrs: [],
        blockedOnMeSummary: ['Which storage engine should we use?'],
        waitingOnOthersSummary: [],
        runningSummary: [],
        lastActivityAt: '2026-12-20T02:00:00.000Z',
      },
    ],
    projects: [
      {
        id: 'proj-alpha',
        title: 'Alpha',
        workspace: 'ws-alpha',
        defaultProvider: null,
        defaultModel: null,
      },
    ],
    comms: [],
    health: [],
    subscriptions: [],
    trackers: [],
    rules: [],
    recentAudit: [],
    pushStatus: {
      enabled: false,
      subscriptionCount: 0,
      vapidPublicKey: null,
      quietHoursPkt: { start: 23, end: 8 },
    },
    voiceStatus: {
      available: false,
      model: 'none',
    },
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Final QA polish: single-ask reply semantics, launch safety, snapshot validation, and boot recovery', () => {
  it('places one missing-file alert before the entire scrollable dock on a four-decision card', () => {
    const snapshot = makeValidSnapshot();
    const card = snapshot.cards[0];
    card.items = Array.from({ length: 4 }, (_, i) => ({
      ask: `Approve step ${i + 1}`, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null,
    }));
    setStagedCardAttachments(card.id, {
      askMessageId: card.askMessageId ?? null, lane: null, files: [], uploads: {},
      missing: [{ name: 'diagram.csv', status: 'ready' }],
    });
    try {
      const html = renderToStaticMarkup(
        <FluidProvider>
          <CardDetail card={card} snapshot={snapshot} nowMs={Date.parse(snapshot.syncedAt)}
            workspaceLabel={null} threadCount={1} threadFilterActive={false} onToggleThreadFilter={vi.fn()}
            keysEnabled={false} onSnapshot={vi.fn()} onOpenHealth={vi.fn()} />
        </FluidProvider>
      );
      expect(html.match(/data-missing-attachments/g)).toHaveLength(1);
      expect(html).toMatch(/data-missing-attachments.*diagram\.csv.*Remove missing files.*data-detail-dock.*data-decision-panel.*data-prompt-composer/s);
    } finally {
      setStagedCardAttachments(card.id, null);
    }
  });

  it('keeps single-ask decision questions and deferrals open while closing concrete answers', () => {
    const decisionCard = { kind: 'decision' as const, items: [] };
    for (const keepOpen of [
      'Can I test now?',
      'How much work is left?',
      'What is the status of the checks?',
      'Could you explain the difference? This is a read-only question.',
      'I have not decided.',
      'I will decide on this tomorrow.',
      'Please wait. I have not chosen an engine.',
      'Show me the evidence first.',
      'Before I choose, can you list the tradeoffs?',
      'What are you recommending and why?',
      'How much would it cost to switch?',
      'Do not use Blue for Copper. I have not made a choice.',
      'You previously said “Use Red for Copper”. I have not decided on it.',
    ]) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, keepOpen), keepOpen).toBe(true);
    }

    for (const closeNow of [
      'Use PostgreSQL.',
      'Use the second option.',
      'Go with the default.',
      'Use PostgreSQL for release. What else do you need?',
      'Use Postgres instead of MySQL',
      "Don't deploy, merge only",
    ]) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, closeNow), closeNow).toBe(false);
    }
  });

  it('validates /api/threads/start responses strictly, forwards clientRequestId, and classifies uncertain vs pre-launch errors', async () => {
    const snap = makeValidSnapshot();
    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, threadId: 'synthetic-run-1', threadLink: null, snapshot: snap }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const reqId = createWorkstreamClientRequestId();
    expect(reqId.startsWith('ws-')).toBe(true);
    const okRes = await pr11Api.startThreadWithEffort({
      projectId: 'proj-alpha',
      message: 'Check the fictional pricing page.',
      clientRequestId: reqId,
    });
    expect(okRes.threadId).toBe('synthetic-run-1');
    expect(sentBodies[0].clientRequestId).toBe(reqId);

    // Reject 200 {}, 200 { ok: false, error }, and missing/blank threadId
    expect(() => assertStartThreadResult({})).toThrow(/confirm a new workstream ID/i);
    expect(() => assertStartThreadResult({ ok: true, threadId: '   ', snapshot: snap })).toThrow(
      /confirm a new workstream ID/i
    );
    expect(() =>
      assertStartThreadResult({ ok: false, error: 'Synthetic service rejected this launch.' })
    ).toThrow('Synthetic service rejected this launch.');

    // Error classification: pre-launch rejection vs uncertain outcome
    expect(
      classifyWorkstreamLaunchError(
        new ApiError('Temporarily unavailable.', 503, true, true)
      ).uncertain
    ).toBe(false);
    expect(
      classifyWorkstreamLaunchError(
        new ApiError('Active T3 project not found', 404, true, false)
      ).uncertain
    ).toBe(false);
    expect(
      classifyWorkstreamLaunchError(
        new ApiError('Synthetic service rejected this launch.', 200, true, false)
      ).uncertain
    ).toBe(false);
    expect(classifyWorkstreamLaunchError(new TypeError('Failed to fetch')).uncertain).toBe(true);
    expect(
      classifyWorkstreamLaunchError(new ApiError('Server did not confirm a new workstream ID', 200, false, false))
        .uncertain
    ).toBe(true);
    expect(classifyWorkstreamLaunchError(new ApiError('Gateway timeout', 504, false, false)).uncertain).toBe(true);
    expect(classifyWorkstreamLaunchError(new ApiError('Already submitted', 409, true, false))).toMatchObject({
      uncertain: true,
      duplicateConflict: true,
    });

    // Verify pr11Fetch propagates dispatchFailedBeforeDelivery on 503 JSON error
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: 'Temporarily unavailable. No job started.', dispatchFailedBeforeDelivery: true }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await expect(
      pr11Api.startThreadWithEffort({ projectId: 'proj-alpha', message: 'Hello', clientRequestId: 'ws-declined' })
    ).rejects.toMatchObject({
      status: 503,
      dispatchFailedBeforeDelivery: true,
      isServerJsonError: true,
    });

    // Modal session isolation: late response from an Escape-closed session never closes or wipes a reopened modal
    expect(
      shouldApplyWorkstreamModalOutcome({
        mounted: true,
        currentSession: 1,
        launchSession: 1,
        currentPrompt: 'Check the fictional pricing page.',
        launchedPrompt: 'Check the fictional pricing page.',
      })
    ).toEqual({ updateModalState: true, closeModal: true });
    expect(
      shouldApplyWorkstreamModalOutcome({
        mounted: true,
        currentSession: 3, // Escape (2) -> reopen (3)
        launchSession: 1,
        currentPrompt: 'Another distinct task. Do not discard this text.',
        launchedPrompt: 'Check the fictional pricing page.',
      })
    ).toEqual({ updateModalState: false, closeModal: false });
    expect(
      shouldApplyWorkstreamModalOutcome({
        mounted: true,
        currentSession: 1,
        launchSession: 1,
        currentPrompt: 'Edited while in flight',
        launchedPrompt: 'Check the fictional pricing page.',
      })
    ).toEqual({ updateModalState: true, closeModal: false });
    expect(
      shouldApplyWorkstreamModalOutcome({
        mounted: false,
        currentSession: 1,
        launchSession: 1,
        currentPrompt: 'Check the fictional pricing page.',
        launchedPrompt: 'Check the fictional pricing page.',
      })
    ).toEqual({ updateModalState: false, closeModal: false });

    // Modal SSR smoke check
    const modalHtml = renderToStaticMarkup(
      <NewWorkstreamModal
        open={true}
        onClose={() => {}}
        snapshot={snap}
        workspaceFilter="all"
        onSnapshot={() => {}}
      />
    );
    expect(modalHtml).toContain('Start new workstream');
    expect(modalHtml).toContain('Launch workstream');
  });

  it('rejects partial/malformed snapshots across startup, SSE, and mutations without losing state', async () => {
    const valid = makeValidSnapshot();
    expect(isValidDashboardSnapshot(valid)).toBe(true);

    // Every malformed variant from boot-edge and incomplete-snapshot must be rejected
    const missingWorkspaces = { ...valid } as Record<string, unknown>;
    delete missingWorkspaces.workspaces;
    const badCardRow = { ...valid, cards: [...valid.cards, null] };
    const badWorkstreamRow = { ...valid, workstreams: [{}] };
    const missingTrackers = { ...valid } as Record<string, unknown>;
    delete missingTrackers.trackers;

    for (const invalid of [
      null,
      undefined,
      {},
      { cards: [] },
      { cards: [], comms: [] },
      missingWorkspaces,
      badCardRow,
      badWorkstreamRow,
      missingTrackers,
      { ...valid, projects: 'not-an-array' },
      { ...valid, rules: null },
      { ...valid, counts: null },
    ]) {
      expect(isValidDashboardSnapshot(invalid)).toBe(false);
      expect(() => assertSnapshotResult(invalid)).toThrow(/Incomplete or malformed snapshot/i);
      expect(() => assertMutationResult({ ok: true, snapshot: invalid })).toThrow(
        /Incomplete or malformed response/i
      );
    }

    // Malformed /api/cards/:id/reply and /api/cards/:id/status snapshots throw uncertain ApiError (isServerJsonError=false)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, snapshot: { cards: [], comms: [] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

    let replyErr: unknown;
    try {
      await api.replyCard('card-1', 'Synthetic reply', { expectedAskMessageId: 'ask-1' });
    } catch (err) {
      replyErr = err;
    }
    expect(replyErr).toBeInstanceOf(ApiError);
    expect((replyErr as ApiError).isServerJsonError).toBe(false);
    expect((replyErr as ApiError).dispatchFailedBeforeDelivery).toBe(false);
    // Message queue treats malformed 200 mutation response as uncertain (timedOut: true) rather than blind retry
    expect(formatQueueErrorMessage(replyErr, true, true).timedOut).toBe(true);

    await expect(api.setCardStatus('card-1', 'done')).rejects.toMatchObject({
      status: 200,
      isServerJsonError: false,
    });
    await expect(api.getSnapshot()).rejects.toMatchObject({
      status: 200,
      isServerJsonError: false,
    });
  });

  it('renders a calm stall notice and Retry button inside AppBootSkeleton after bounded boot timeout', () => {
    expect(BOOT_STALL_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
    expect(BOOT_STALL_TIMEOUT_MS).toBeLessThanOrEqual(15_000);

    const normalHtml = renderToStaticMarkup(<AppBootSkeleton />);
    expect(normalHtml).toContain('data-loading-skeleton="app-boot"');
    expect(normalHtml).not.toContain('data-boot-stall-banner');
    expect(normalHtml).not.toContain('data-retry-connection');

    const stalledHtml = renderToStaticMarkup(<AppBootSkeleton stalled onRetry={() => {}} />);
    expect(stalledHtml).toContain('data-loading-skeleton="app-boot"');
    expect(stalledHtml).toContain('data-boot-stalled="true"');
    expect(stalledHtml).toContain('data-boot-stall-banner');
    expect(stalledHtml).toContain('data-retry-connection');
    expect(stalledHtml).toContain('Retry connection');
    expect(stalledHtml).toContain(renderToStaticMarkup(<>{`Still connecting to ${BRAND.name}`}</>));
  });
});

describe('the card that asks for a tidying plan', () => {
  function render(metadata: Record<string, unknown>, onOpenTidyingPlan = vi.fn()) {
    const snapshot = makeValidSnapshot();
    const card = { ...snapshot.cards[0], kind: 'connector_alert' as const, threadId: null, threadLink: null, metadata };
    return renderToStaticMarkup(
      <FluidProvider>
        <CardDetail card={card} snapshot={snapshot} nowMs={Date.parse(snapshot.syncedAt)}
          workspaceLabel={null} threadCount={1} threadFilterActive={false} onToggleThreadFilter={vi.fn()}
          keysEnabled={false} onSnapshot={vi.fn()} onOpenHealth={vi.fn()} onOpenTidyingPlan={onOpenTidyingPlan} />
      </FluidProvider>
    );
  }

  it('offers a button to the plan picker in Settings and says nothing about a sign-in', () => {
    const html = render({ checkId: 'pick-tidying-plan', settingsTarget: 'tidying-plan' });
    expect(html).toContain('data-open-tidying-plan');
    expect(html).toContain('Pick a plan in Settings');
    expect(html).not.toContain('Complete the sign-in');
  });

  it('offers the same button on a pick card raised before it carried a settings target', () => {
    const html = render({ checkId: 'pick-tidying-plan' });
    expect(html).toContain('data-open-tidying-plan');
    expect(html).not.toContain('Complete the sign-in');
  });

  it('keeps the health button and the sign-in note on other connector alerts', () => {
    const html = render({ checkId: 'linear' });
    expect(html).not.toContain('data-open-tidying-plan');
    expect(html).toContain('Inspect health and subscriptions');
    expect(html).toContain('Complete the sign-in');
  });
});
