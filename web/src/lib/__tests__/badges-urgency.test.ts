import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveWorkspaceFilter } from '@/App';
import { InboxQueue } from '@/components/inbox/InboxQueue';
import { matchesStreamFilter, WorkstreamsView } from '@/components/WorkstreamsView';
import {
  clearAllScopedDrafts, preserveRetiredWorkspaceDrafts, readScopedDraft, scopedDraftKey, writeScopedDraft,
} from '../draft-store';
import { describe, expect, it } from 'vitest';
import {
  computeRailBadges,
  getActionableHealthSummary,
  isActionableHealthCheck,
  isSnapshotStale,
} from '../badges';
import {
  commsPreviewLine,
  commsSubjectLine,
  countWaitingOnOperator,
  describeCommsAttention,
  isPendingDraft,
  isWaitingOnOperator,
  normalizeChannelGroup,
} from '../comms';
import type {
  CommsItem,
  DashboardSnapshot,
  HealthCheck,
  InboxCard,
  SubscriptionStatus,
  Workstream,
} from '../types';
import {
  formatDueChip,
  formatElapsedShort,
  getUrgencyLevel,
  groupOpenCards,
  sortOpenCards,
} from '../urgency';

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
    title: overrides.title ?? 'Test Card',
    summary: overrides.summary ?? 'Summary',
    body: overrides.body ?? 'Body',
    recommendedDefault: overrides.recommendedDefault ?? null,
    defaultDeadlinePkt: overrides.defaultDeadlinePkt ?? null,
    dueAt: overrides.dueAt ?? null,
    askMessageId: overrides.askMessageId ?? null,
    reversibleDefault: overrides.reversibleDefault ?? false,
    items: overrides.items ?? [],
    threadId: overrides.threadId ?? null,
    threadTitle: overrides.threadTitle ?? null,
    threadLink: overrides.threadLink ?? null,
    sourceRef: overrides.sourceRef ?? 't3:test',
    sender: overrides.sender ?? null,
    channel: overrides.channel ?? null,
    buriedTurns: overrides.buriedTurns ?? 0,
    askCreatedAt: overrides.askCreatedAt ?? '2026-12-18T10:00:00.000Z',
    snoozedUntil: overrides.snoozedUntil ?? null,
    resolvedAt: overrides.resolvedAt ?? null,
    resolutionNote: overrides.resolutionNote ?? null,
    appliedRuleIds: overrides.appliedRuleIds ?? [],
    metadata: overrides.metadata ?? {},
    updatedAt: overrides.updatedAt ?? '2026-12-18T10:00:00.000Z',
  };
}

function makeSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    syncedAt: overrides.syncedAt ?? '2026-12-18T12:00:00.000Z',
    hostName: overrides.hostName ?? 'test-host',
    tailscaleUrl: overrides.tailscaleUrl ?? 'https://test.example',
    workspaces: overrides.workspaces ?? [
      { id: 'ws-alpha', label: 'Alpha' },
      { id: 'ws-beta', label: 'Beta' },
    ],
    counts: overrides.counts ?? {
      needsYou: 0,
      urgent: 0,
      buried: 0,
      brokenHealth: 0,
      healthIssues: 0,
      pendingDrafts: 0,
      commsActionableByWorkspace: {},
      dueTrackerMe: 0,
      waitingOnOthers: 0,
    },
    cards: overrides.cards ?? [],
    workstreams: overrides.workstreams ?? [],
    projects: overrides.projects ?? [],
    subscriptions: overrides.subscriptions ?? [],
    comms: overrides.comms ?? [],
    trackers: overrides.trackers ?? [],
    health: overrides.health ?? [],
    rules: overrides.rules ?? [],
    recentAudit: overrides.recentAudit ?? [],
    pushStatus: overrides.pushStatus ?? {
      enabled: false,
      subscriptionCount: 0,
      vapidPublicKey: null,
      quietHoursPkt: { start: 23, end: 7 },
    },
    voiceStatus: overrides.voiceStatus ?? {
      available: false,
      model: 'none',
    },
  };
}

describe('urgency sorting and grouping', () => {
  const nowMs = Date.parse('2026-12-18T12:00:00.000Z');

  it('keeps dated asks first, then urgent and undated asks by priority and wait', () => {
    const waitingNewer = makeCard({
      id: 'c-wait-new',
      priority: 'high',
      dueAt: null,
      askCreatedAt: '2026-12-18T11:30:00.000Z',
    });
    const waitingOlder = makeCard({
      id: 'c-wait-old',
      priority: 'low',
      dueAt: null,
      askCreatedAt: '2026-12-18T08:00:00.000Z',
    });
    const dueLater = makeCard({
      id: 'c-due-late',
      priority: 'normal',
      dueAt: '2026-12-18T19:00:00.000Z',
      askCreatedAt: '2026-12-18T07:00:00.000Z',
    });
    const dueSoon = makeCard({
      id: 'c-due-soon',
      priority: 'normal',
      dueAt: '2026-12-18T14:00:00.000Z',
      askCreatedAt: '2026-12-18T11:00:00.000Z',
    });
    const urgentUndated = makeCard({
      id: 'c-urg-nodue',
      priority: 'urgent',
      dueAt: null,
      askCreatedAt: '2026-12-18T09:00:00.000Z',
    });
    const urgentDue = makeCard({
      id: 'c-urg-due',
      priority: 'urgent',
      dueAt: '2026-12-18T15:00:00.000Z',
      askCreatedAt: '2026-12-18T11:50:00.000Z',
    });

    const sorted = sortOpenCards([
      waitingNewer,
      dueLater,
      urgentUndated,
      waitingOlder,
      dueSoon,
      urgentDue,
    ]);

    expect(sorted.map((c) => c.id)).toEqual([
      'c-due-soon',
      'c-urg-due',
      'c-due-late',
      'c-urg-nodue',
      'c-wait-new',
      'c-wait-old',
    ]);

    const sections = groupOpenCards(sorted);
    expect(sections.map((s) => [s.id, s.cards.map((c) => c.id)])).toEqual([
      ['due', ['c-due-soon', 'c-urg-due', 'c-due-late']],
      ['urgent', ['c-urg-nodue']],
      ['waiting', ['c-wait-new', 'c-wait-old']],
    ]);
  });

  it('displays a fulfillment badge for every open ask using the PKT calendar', () => {
    const thursday = Date.parse('2026-12-17T05:00:00.000Z');
    const label = (dueAt: string | null, defaultDeadlinePkt: string | null = null) =>
      formatDueChip(makeCard({ dueAt, defaultDeadlinePkt }), thursday).label;
    expect(label('2026-12-17T03:00:00Z')).toBe('Overdue 2h');
    expect(label('2026-12-17T06:25:00Z')).toBe('Due Today 11:25 PKT');
    expect(label('2026-12-17T10:00:00Z', '10:00 UTC')).toBe('Due Today 15:00 PKT');
    expect(label('2026-12-18T04:00:00Z', '9 AM PKT')).toBe('Due Fri 09:00 PKT');
    expect(label('2026-12-17T19:00:00Z')).toBe('Due Fri 00:00 PKT');
    expect(label('2026-12-18T06:20:00Z')).toBe('Due Fri 11:20 PKT');
    expect(label('2026-12-21T18:59:00Z', '21 Dec')).toBe('Due 21 Dec');
    expect(label(null, 'Now')).toBe('Now');
    expect(label(null)).toBe('No deadline');
    expect(label('bad timestamp')).toBe('No deadline');
  });

  it('puts Now after overdue and before future deadlines, including partially answered cards', () => {
    const immediate = makeCard({ id: 'now', items: [
      { ask: 'Choose now', deadlinePkt: 'Now', defaultAction: '', reversible: false },
      { ask: 'Pick a colour', deadlinePkt: null, defaultAction: '', reversible: false },
    ] });
    const cards = [makeCard({ id: 'later', priority: 'high' }), immediate,
      makeCard({ id: 'old', priority: 'high', askCreatedAt: '2026-12-17T12:00:00Z' }),
      makeCard({ id: 'future', dueAt: '2026-12-21T12:00:00Z' }),
      makeCard({ id: 'past', dueAt: '2026-12-16T12:00:00Z' })];
    const sorted = sortOpenCards(cards, nowMs);
    expect(sorted.map((card) => card.id)).toEqual(['past', 'now', 'future', 'old', 'later']);
    expect(groupOpenCards(sorted, nowMs).flatMap((section) => section.cards)).toEqual(sorted);
    expect(groupOpenCards(sorted, nowMs)[0].cards).toEqual(sorted.slice(0, 3));
    expect(formatDueChip(immediate, nowMs).label).toBe('Now');
    immediate.metadata = { answeredDecisions: { '0': { choice: 'done' } } };
    expect(formatDueChip(immediate, nowMs).label).toBe('No deadline');
    expect(sortOpenCards(cards, nowMs).at(-1)?.id).toBe('now');
  });

  it('uses only unanswered clocks for both the chip and queue, even with a stale card roll-up', () => {
    const now = { ask: 'Choose', deadlinePkt: 'Now', defaultAction: '', reversible: false };
    const soon = { ...now, deadlinePkt: '18:00 PKT', deadlineAt: '2026-12-18T13:00:00Z' };
    const past = { ...now, deadlinePkt: '15:00 PKT', deadlineAt: '2026-12-18T10:00:00Z' };
    const earlier = { ...past, deadlineAt: '2026-12-18T09:00:00Z' };
    for (const items of [[now, soon], [soon, now]]) {
      const multi = makeCard({ id: 'multi', items, dueAt: soon.deadlineAt });
      expect(formatDueChip(multi, nowMs)).toMatchObject({ label: 'Now', ms: nowMs });
      expect(sortOpenCards([makeCard({ dueAt: soon.deadlineAt, priority: 'urgent' }), multi], nowMs)[0]).toBe(multi);
    }
    const multi = makeCard({ id: 'multi', items: [soon, past, now, earlier], dueAt: earlier.deadlineAt });
    expect(formatDueChip(multi, nowMs).label).toBe('Overdue 3h');
    multi.metadata = { answeredDecisions: { 3: {} } };
    expect(formatDueChip(multi, nowMs).label).toBe('Overdue 2h');
    multi.metadata = { answeredDecisions: { 3: {}, 1: {} } };
    expect(formatDueChip(multi, nowMs).label).toBe('Now');
    multi.metadata = { answeredDecisions: { 3: {}, 1: {}, 2: {} } };
    expect(formatDueChip(multi, nowMs).label).toBe('Due Today 18:00 PKT');
    multi.metadata = { answeredDecisions: { 3: {}, 1: {}, 2: {}, 0: {} } };
    expect(formatDueChip(multi, nowMs).label).toBe('No deadline');
    expect(groupOpenCards([multi], nowMs)[0].id).toBe('waiting');
  });

  it('breaks Now ties by priority then oldest ask and groups undated urgent work separately', () => {
    const current = makeCard({ id: 'current', defaultDeadlinePkt: 'Now' });
    const high = { ...current, id: 'high', priority: 'high' as const };
    const old = { ...current, id: 'old', askCreatedAt: '2026-12-17T12:00:00Z' };
    const urgent = makeCard({ id: 'urgent', priority: 'urgent' });
    const sorted = sortOpenCards([urgent, current, old, high], nowMs);
    expect(sorted.map((card) => card.id)).toEqual(['high', 'old', 'current', 'urgent']);
    expect(groupOpenCards(sorted, nowMs).map((s) => s.id)).toEqual(['due', 'urgent']);
  });

  it('keeps urgency level aligned with grouping and formats overdue and due chips cleanly', () => {
    const overdue = makeCard({
      id: 'c-overdue',
      priority: 'normal',
      dueAt: '2026-12-18T11:15:00.000Z',
    });
    expect(getUrgencyLevel(overdue, nowMs)).toBe('high');
    expect(formatDueChip(overdue, nowMs)).toMatchObject({
      label: 'Overdue 45m',
      tone: 'overdue',
    });
    expect(groupOpenCards(sortOpenCards([overdue])).map((s) => s.id)).toEqual(['due']);

    const explicitUrgent = makeCard({
      id: 'c-urgent',
      priority: 'urgent',
      dueAt: null,
    });
    expect(getUrgencyLevel(explicitUrgent, nowMs)).toBe('urgent');
    expect(groupOpenCards(sortOpenCards([explicitUrgent])).map((s) => s.id)).toEqual(['urgent']);

    const failedHigh = makeCard({
      id: 'c-failed-high',
      kind: 'failed_run',
      priority: 'high',
      dueAt: null,
    });
    expect(getUrgencyLevel(failedHigh, nowMs)).toBe('high');
    expect(groupOpenCards(sortOpenCards([failedHigh])).map((s) => s.id)).toEqual(['waiting']);

    const dueSoon = makeCard({
      priority: 'normal',
      dueAt: '2026-12-18T16:00:00.000Z',
    });
    expect(getUrgencyLevel(dueSoon, nowMs)).toBe('high');
    expect(formatDueChip(dueSoon, nowMs)).toMatchObject({
      label: 'Due Today 21:00 PKT',
      tone: 'soon',
    });

    expect(formatElapsedShort('2026-12-18T11:59:30.000Z', nowMs)).toBe('now');
    expect(formatElapsedShort('2026-12-18T11:30:00.000Z', nowMs)).toBe('30m');
    expect(formatElapsedShort('2026-12-18T09:00:00.000Z', nowMs)).toBe('3h');
    expect(formatElapsedShort('2026-12-16T12:00:00.000Z', nowMs)).toBe('2d');
  });
});

describe('live workspace and queue rendering', () => {
  const noop = () => {};

  it('renders one timing badge per open row and keeps urgent styling without reordering the queue', () => {
    const cards = sortOpenCards([
      makeCard({ id: 'untimed' }),
      makeCard({ id: 'urgent', priority: 'urgent', dueAt: '2026-12-18T08:00:00Z' }),
      makeCard({ id: 'early', dueAt: '2026-12-18T06:25:00Z' }),
      makeCard({ id: 'immediate', defaultDeadlinePkt: 'Now' }),
    ], Date.parse('2026-12-18T05:00:00Z'));
    const html = renderToStaticMarkup(createElement(InboxQueue, {
      hiddenOnMobile: false, statusTab: 'open', onStatusTab: noop, query: '', onQuery: noop,
      threadFilter: null, onClearThreadFilter: noop, cards, sections: groupOpenCards(cards),
      activeCardId: null, nowMs: Date.parse('2026-12-18T05:00:00Z'), workspaceLabelFor: null,
      selectMode: false, selectedIds: new Set<string>(), selectedCount: 0, batchBusy: false,
      onToggleSelectMode: noop, onToggleSelected: noop, onSelectAll: noop, onBatch: noop, onOpenCard: noop,
    }));
    expect([...html.matchAll(/data-card-id="([^"]+)"/g)].map((m) => m[1]))
      .toEqual(['immediate', 'early', 'urgent', 'untimed']);
    expect(html.match(/data-queue-deadline/g)).toHaveLength(4);
    expect(html).toContain('Due Today 11:25 PKT');
    expect(html).toContain('data-urgency="urgent"');
    expect(html).toContain('>Now<');
    expect(html).toContain('No deadline');
  });

  it('filters by verified runs independently of open asks and renders Settle for each row', () => {
    const active: Workstream = {
      id: 'active', threadId: 'thread-active', workspace: 'ws-alpha', title: 'Active task', threadLink: '',
      activeProvider: 'slot', activeModel: 'model', lane: 'min', status: 'running', hasActiveRun: true,
      blockedOnMeCount: 0, waitingOnOthersCount: 0, runningWorkersCount: 0, itemCount: 1,
      compactionRisk: false, openPrs: [], blockedOnMeSummary: [], waitingOnOthersSummary: [],
      runningSummary: [], lastActivityAt: '2026-12-19T02:00:00Z',
    };
    const blocked: Workstream = { ...active, id: 'blocked', threadId: 'thread-blocked', title: 'Blocked task',
      status: 'needs_you', blockedOnMeCount: 1, blockedOnMeSummary: ['Approve the change'] };
    expect(matchesStreamFilter(blocked, 'running')).toBe(true);
    expect(matchesStreamFilter(blocked, 'blocked')).toBe(true);
    expect(matchesStreamFilter(active, 'blocked')).toBe(false);
    expect(matchesStreamFilter({ ...active, hasActiveRun: false, runningSummary: ['RUNNING'] }, 'running')).toBe(false);
    const idle: Workstream = { ...active, id: 'idle', threadId: 'thread-idle', title: 'Quiet task',
      hasActiveRun: false, status: 'idle' };
    expect(matchesStreamFilter(idle, 'all')).toBe(true);
    const html = renderToStaticMarkup(createElement(WorkstreamsView, {
      snapshot: makeSnapshot({ workstreams: [active, blocked, idle] }), workspaceFilter: 'all',
      onSnapshot: noop, onJumpToCard: noop, onSettle: noop, settlingThreadIds: { 'thread-blocked': 'Settle' },
    }));
    expect(html.match(/aria-label="Settle /g)).toHaveLength(3);
    expect(html).toContain('aria-label="Settle Quiet task"');
    expect(html).toMatch(/aria-label="Settle Blocked task"[^>]*disabled=""[^>]*aria-busy="true"/);
    expect(html).toMatch(/aria-label="Settle Active task"[^>]*aria-busy="false"/);
    expect(html.match(/Settling…/g)).toHaveLength(1);
  });

  it('resets only retired filters and follows the same record with its unsent edits', () => {
    clearAllScopedDrafts();
    const card = makeCard({ id: 'draft', workspace: 'old', threadId: 'same-thread',
      metadata: { t3RuntimeRequest: { type: 'user_input_request', turnItemId: 'question' } } });
    const comm: CommsItem = { id: 'conversation', workspace: 'old', channel: 'Email', direction: 'outbound_draft',
      state: 'pending_review', contact: 'Contact', subject: 'Subject', preview: '', fullText: '', sourceFile: null,
      threadId: null, threadLink: null, createdAt: card.updatedAt, updatedAt: card.updatedAt };
    const previous = makeSnapshot({ workspaces: [{ id: 'old', label: 'Previous' }, { id: 'ws-beta', label: 'Beta' }],
      cards: [card], comms: [comm] });
    const next = makeSnapshot({ cards: [{ ...card, workspace: 'ws-alpha' }], comms: [{ ...comm, workspace: 'ws-beta' }] });
    expect(resolveWorkspaceFilter('old', next.workspaces)).toBe('all');
    expect(resolveWorkspaceFilter('ws-beta', next.workspaces)).toBe('ws-beta');
    expect(resolveWorkspaceFilter('all', next.workspaces)).toBe('all');
    expect(resolveWorkspaceFilter('old', undefined)).toBe('old');
    expect(resolveWorkspaceFilter('old', [])).toBe('all');
    writeScopedDraft(scopedDraftKey('old', 'card-draft', card.id), 'Unsent reply', 'v1');
    writeScopedDraft(scopedDraftKey('old::draft', 't3-user-input', 'question'), 'Choice', 'v1');
    writeScopedDraft(scopedDraftKey('old', 'comms-revision', comm.id), 'Revise this', 'v1');
    writeScopedDraft(scopedDraftKey('old', 'comms-draft', comm.id), 'Old draft', 'v1');
    writeScopedDraft(scopedDraftKey('ws-beta', 'comms-draft', comm.id), 'Newer draft', 'v2');
    preserveRetiredWorkspaceDrafts(previous, next);
    expect(readScopedDraft(scopedDraftKey('ws-alpha', 'card-draft', card.id), 'v2'))
      .toEqual({ value: 'Unsent reply', sourceChanged: true });
    expect(readScopedDraft(scopedDraftKey('ws-alpha::draft', 't3-user-input', 'question'), 'v1')?.value).toBe('Choice');
    expect(readScopedDraft(scopedDraftKey('ws-beta', 'comms-revision', comm.id), 'v1')?.value).toBe('Revise this');
    expect(readScopedDraft(scopedDraftKey('ws-beta', 'comms-draft', comm.id), 'v2')?.value).toBe('Newer draft');
    expect(readScopedDraft(scopedDraftKey('ws-beta', 'card-draft', card.id), 'v1')).toBeNull();
    clearAllScopedDrafts();
  });
});

describe('rail badges and actionable health logic', () => {
  const nowMs = Date.parse('2026-12-18T12:00:00.000Z');

  it('ignores subscription quota limits and counts only broken connectors and re-auth issues without double counting', () => {
    const quotaLimitedSub: SubscriptionStatus = {
      id: 'sub_1',
      name: 'slot-a',
      provider: 'claude',
      providerId: 'claude-slot-a',
      state: 'limited',
      canServe: false,
      fiveHourPct: 100,
      sevenDayPct: 100,
      fiveHourResetsAt: null,
      sevenDayResetsAt: null,
      runs24h: 10,
      failedRuns24h: 0,
      routingOrder: 1,
      isLastResort: false,
      updatedAt: '2026-12-18T11:59:00.000Z',
    };
    const signedOutSub: SubscriptionStatus = {
      ...quotaLimitedSub,
      id: 'sub_2',
      name: 'slot-b',
      state: 'signed_out',
    };
    const hostDegraded: HealthCheck = {
      id: 'host:local-resources',
      category: 'host',
      name: 'Host',
      state: 'degraded',
      summary: 'High memory',
      detail: null,
      repairHint: null,
      lastCheckedAt: '2026-12-18T11:59:00.000Z',
      lastSuccessAt: null,
    };
    const brokenConnector: HealthCheck = {
      id: 'vault-connector:email',
      category: 'connector',
      name: 'Email Connector',
      state: 'broken',
      summary: '401 Unauthorized',
      detail: null,
      repairHint: 'Re-authenticate token',
      lastCheckedAt: '2026-12-18T11:59:00.000Z',
      lastSuccessAt: null,
    };
    const subAuthCheck: HealthCheck = {
      id: 'sub-auth:slot-b',
      category: 'watch',
      name: 'slot-b login',
      state: 'broken',
      summary: 'Session expired',
      detail: null,
      repairHint: null,
      lastCheckedAt: '2026-12-18T11:59:00.000Z',
      lastSuccessAt: null,
    };

    expect(isActionableHealthCheck(hostDegraded)).toBe(false);
    expect(isActionableHealthCheck(brokenConnector)).toBe(true);
    expect(isActionableHealthCheck(subAuthCheck)).toBe(true);

    // Quota limited alone -> 0 health issues
    const calmSnap = makeSnapshot({
      subscriptions: [quotaLimitedSub],
      health: [hostDegraded],
    });
    expect(getActionableHealthSummary(calmSnap).count).toBe(0);

    // Broken connector + sub-auth check + aggregate wattson:logins + signed_out subscription -> 2 (folds wattson:logins)
    const wattsonLoginsCheck: HealthCheck = {
      id: 'wattson:logins',
      category: 'watch',
      name: 'Account logins',
      state: 'broken',
      summary: '1 account signed out',
      detail: null,
      repairHint: null,
      lastCheckedAt: '2026-12-18T11:59:00.000Z',
      lastSuccessAt: null,
    };
    const coveredSnap = makeSnapshot({
      subscriptions: [quotaLimitedSub, signedOutSub],
      health: [hostDegraded, brokenConnector, subAuthCheck, wattsonLoginsCheck],
    });
    expect(getActionableHealthSummary(coveredSnap).count).toBe(2);

    // Aggregate wattson:logins with 2 signed_out subscriptions -> 2 (counts each signed-out account, drops aggregate)
    const secondSignedOutSub: SubscriptionStatus = {
      ...signedOutSub,
      id: 'sub_3',
      name: 'slot-c',
      providerId: 'claude-slot-c',
    };
    const twoSignedOutWithAggregate = makeSnapshot({
      subscriptions: [signedOutSub, secondSignedOutSub],
      health: [wattsonLoginsCheck],
    });
    expect(getActionableHealthSummary(twoSignedOutWithAggregate).count).toBe(2);
    expect(getActionableHealthSummary(twoSignedOutWithAggregate).labels).toEqual([
      'slot-b needs sign-in',
      'slot-c needs sign-in',
    ]);

    // Aggregate wattson:logins alone with NO identified signed_out subscription -> 1
    const aggregateWithoutSub = makeSnapshot({
      subscriptions: [quotaLimitedSub],
      health: [wattsonLoginsCheck],
    });
    expect(getActionableHealthSummary(aggregateWithoutSub).count).toBe(1);

    // Signed-out subscription with NO matching health check -> still counted once
    const uncoveredSnap = makeSnapshot({
      subscriptions: [signedOutSub],
      health: [hostDegraded],
    });
    expect(getActionableHealthSummary(uncoveredSnap).count).toBe(1);
    expect(getActionableHealthSummary(uncoveredSnap).labels).toEqual(['slot-b needs sign-in']);
  });

  it('scopes inbox, workstreams, and comms counts to the active workspace while keeping health global', () => {
    const snap = makeSnapshot({
      syncedAt: '2026-12-18T11:58:00.000Z',
      counts: {
        needsYou: 2,
        urgent: 1,
        buried: 0,
        brokenHealth: 1,
        healthIssues: 1,
        pendingDrafts: 0,
        commsActionableByWorkspace: { 'ws-alpha': 3, 'ws-beta': 2 },
        dueTrackerMe: 0,
        waitingOnOthers: 0,
      },
      cards: [
        makeCard({ id: 'a1', workspace: 'ws-alpha', priority: 'urgent', status: 'open' }),
        makeCard({
          id: 'b1',
          workspace: 'ws-beta',
          priority: 'normal',
          dueAt: '2026-12-18T15:00:00.000Z',
          status: 'open',
        }),
        makeCard({ id: 'a2', workspace: 'ws-alpha', status: 'snoozed' }),
      ],
      workstreams: [
        {
          id: 'w1',
          workspace: 'ws-alpha',
          title: 'Alpha Stream',
          threadId: 't1',
          threadLink: 't3-thread://v2/env/t1',
          status: 'failed',
          activeProvider: 'claude-slot-a',
          activeModel: 'claude-opus',
          lane: 'max',
          blockedOnMeCount: 1,
          waitingOnOthersCount: 0,
          runningWorkersCount: 0,
          itemCount: 4,
          compactionRisk: false,
          openPrs: [],
          blockedOnMeSummary: [],
          waitingOnOthersSummary: [],
          runningSummary: [],
          lastActivityAt: '2026-12-18T11:55:00.000Z',
        },
        {
          id: 'w2',
          workspace: 'ws-beta',
          title: 'Beta Stream',
          threadId: 't2',
          threadLink: 't3-thread://v2/env/t2',
          status: 'needs_you',
          activeProvider: 'claude-slot-a',
          activeModel: 'claude-opus',
          lane: 'min',
          blockedOnMeCount: 1,
          waitingOnOthersCount: 0,
          runningWorkersCount: 0,
          itemCount: 2,
          compactionRisk: false,
          openPrs: [],
          blockedOnMeSummary: [],
          waitingOnOthersSummary: [],
          runningSummary: [],
          lastActivityAt: '2026-12-18T11:55:00.000Z',
        },
        {
          id: 'w3',
          workspace: 'ws-beta',
          title: 'Running Stream',
          threadId: 't3',
          threadLink: 't3-thread://v2/env/t3',
          status: 'running',
          activeProvider: 'claude-slot-a',
          activeModel: 'claude-opus',
          lane: 'unknown',
          blockedOnMeCount: 0,
          waitingOnOthersCount: 0,
          runningWorkersCount: 1,
          itemCount: 2,
          compactionRisk: false,
          openPrs: [],
          blockedOnMeSummary: [],
          waitingOnOthersSummary: [],
          runningSummary: [],
          lastActivityAt: '2026-12-18T11:55:00.000Z',
        },
      ],
      health: [
        {
          id: 'vault-connector:email',
          category: 'connector',
          name: 'Email Connector',
          state: 'broken',
          summary: 'Token expired',
          detail: null,
          repairHint: null,
          lastCheckedAt: '2026-12-18T11:58:00.000Z',
          lastSuccessAt: null,
        },
      ],
    });

    expect(computeRailBadges(snap, 'all', nowMs)).toEqual({
      inbox: { count: 2, tone: 'crimson' },
      workstreams: { count: 2, tone: 'crimson' },
      comms: { count: 5, tone: 'cobalt' },
      health: { count: 1, tone: 'crimson' },
    });

    expect(computeRailBadges(snap, 'ws-beta', nowMs)).toEqual({
      inbox: { count: 1, tone: 'amber' },
      workstreams: { count: 1, tone: 'amber' },
      comms: { count: 2, tone: 'cobalt' },
      health: { count: 1, tone: 'crimson' },
    });

    expect(isSnapshotStale('2026-12-18T11:58:00.000Z', nowMs)).toBe(false);
    expect(isSnapshotStale('2026-12-18T11:50:00.000Z', nowMs)).toBe(true);
    expect(isSnapshotStale(null, nowMs)).toBe(true);
  });
});

function makeComms(overrides: Partial<CommsItem> = {}): CommsItem {
  return {
    id: overrides.id ?? 'comm-1',
    workspace: overrides.workspace ?? 'ws-alpha',
    channel: overrides.channel ?? 'WhatsApp',
    direction: overrides.direction ?? 'inbound',
    state: overrides.state ?? 'needs_reply',
    conversationKey: overrides.conversationKey ?? null,
    waitReason: overrides.waitReason ?? null,
    contact: overrides.contact ?? 'Contact A',
    subject: overrides.subject ?? 'Client Thread',
    preview: overrides.preview ?? 'Can you confirm the date?',
    fullText: overrides.fullText ?? 'Can you confirm the date?',
    messages: overrides.messages,
    sourceFile: overrides.sourceFile ?? null,
    threadId: overrides.threadId ?? null,
    threadLink: overrides.threadLink ?? null,
    createdAt: overrides.createdAt ?? '2026-12-18T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-18T10:00:00.000Z',
  };
}

describe('Comms badge counts only people waiting on a reply', () => {
  const realClient = makeComms({ id: 'c-client', contact: 'Contact A' });
  const realTeammate = makeComms({
    id: 'c-team',
    contact: 'Teammate One',
    channel: 'Missive',
    workspace: 'ws-beta',
    preview: 'Which branch should I deploy?',
  });
  const bot = makeComms({
    id: 'c-bot',
    contact: 'Service Notifications',
    channel: 'Email',
    state: 'waiting',
    waitReason: 'automated',
    preview: 'Your weekly digest is ready',
  });
  const zohoAlert = makeComms({
    id: 'c-zoho',
    contact: 'Zoho Accounts',
    channel: 'Zoho Mail',
    state: 'waiting',
    waitReason: 'automated',
    preview: 'New sign-in to your account',
  });
  const newsletter = makeComms({
    id: 'c-news',
    contact: 'Partner One Newsletter',
    channel: 'Email',
    state: 'waiting',
    waitReason: 'automated',
    preview: 'Unsubscribe or manage preferences',
  });
  const closingAck = makeComms({
    id: 'c-ack',
    contact: 'Contact B',
    state: 'waiting',
    waitReason: 'acknowledged',
    preview: 'Thanks, got it',
  });
  const call = makeComms({
    id: 'c-call',
    contact: 'Contact C',
    channel: 'Calls',
    state: 'waiting',
    waitReason: 'call',
  });
  const operatorSpokeLast = makeComms({
    id: 'c-ext',
    contact: 'Contact D',
    direction: 'waiting_external',
    state: 'waiting',
    waitReason: 'operator_replied',
  });
  const pendingDraft = makeComms({
    id: 'c-draft',
    contact: 'Contact E',
    direction: 'outbound_draft',
    state: 'pending_review',
  });
  const archived = makeComms({ id: 'c-arch', contact: 'Contact F', state: 'archived' });
  const all = [
    realClient,
    realTeammate,
    bot,
    zohoAlert,
    newsletter,
    closingAck,
    call,
    operatorSpokeLast,
    pendingDraft,
    archived,
  ];

  it('treats only inbound needs_reply conversations as waiting on the operator', () => {
    expect(all.filter(isWaitingOnOperator).map((c) => c.id)).toEqual(['c-client', 'c-team']);
    expect(isWaitingOnOperator(realClient)).toBe(true);
    expect(isWaitingOnOperator(realTeammate)).toBe(true);
    for (const quiet of [bot, zohoAlert, newsletter, closingAck, call, operatorSpokeLast, archived]) {
      expect(isWaitingOnOperator(quiet)).toBe(false);
    }
    // A draft the operator has not sent is his own to-do, not someone waiting on him
    expect(isWaitingOnOperator(pendingDraft)).toBe(false);
    expect(isPendingDraft(pendingDraft)).toBe(true);
    // A state the collector should never write still cannot leak into the count
    expect(
      isWaitingOnOperator(makeComms({ direction: 'waiting_external', state: 'needs_reply' }))
    ).toBe(false);
    expect(
      isWaitingOnOperator(makeComms({ direction: 'outbound_draft', state: 'needs_reply' }))
    ).toBe(false);
  });

  it('keeps the fallback badge, the helper count and the default tab in exact parity', () => {
    const base = makeSnapshot({ comms: all });
    const withoutServerCounts: DashboardSnapshot = {
      ...base,
      counts: { ...base.counts, commsActionableByWorkspace: undefined },
    };
    const defaultTabRows = (ws: string) =>
      all.filter((c) => (ws === 'all' || c.workspace === ws) && isWaitingOnOperator(c));

    for (const ws of ['all', 'ws-alpha', 'ws-beta', 'ws-none']) {
      const badge = computeRailBadges(withoutServerCounts, ws).comms.count;
      expect(badge).toBe(defaultTabRows(ws).length);
      expect(badge).toBe(countWaitingOnOperator(all, ws));
    }
    expect(computeRailBadges(withoutServerCounts, 'all').comms.count).toBe(2);
    expect(computeRailBadges(withoutServerCounts, 'ws-alpha').comms.count).toBe(1);
    expect(computeRailBadges(withoutServerCounts, 'ws-beta').comms.count).toBe(1);
  });

  it('does not double count a person when a draft reply to them is pending', () => {
    const draftForSamePerson = makeComms({
      id: 'c-draft-a',
      contact: 'Contact A',
      direction: 'outbound_draft',
      state: 'pending_review',
      threadId: 'thread-1',
    });
    const base = makeSnapshot({
      comms: [realClient, draftForSamePerson],
      cards: [makeCard({ id: 'card-draft', kind: 'outbound_draft', threadId: 'thread-1' })],
    });
    const snap: DashboardSnapshot = {
      ...base,
      counts: { ...base.counts, commsActionableByWorkspace: undefined },
    };
    expect(computeRailBadges(snap, 'all').comms.count).toBe(1);
  });

  it('prefers the server full-table count and scopes it by workspace', () => {
    const snap = makeSnapshot({
      comms: [realClient],
      counts: {
        needsYou: 0,
        urgent: 0,
        buried: 0,
        brokenHealth: 0,
        healthIssues: 0,
        pendingDrafts: 0,
        commsActionableByWorkspace: { 'ws-alpha': 4, 'ws-beta': 1 },
        dueTrackerMe: 0,
        waitingOnOthers: 0,
      },
    });
    expect(computeRailBadges(snap, 'all').comms.count).toBe(5);
    expect(computeRailBadges(snap, 'ws-alpha').comms.count).toBe(4);
    expect(computeRailBadges(snap, 'ws-none').comms.count).toBe(0);
  });

  it('says who has the next move for each kind of conversation', () => {
    expect(describeCommsAttention(realClient)).toEqual({
      kind: 'waiting_on_you',
      label: 'Waiting on you',
    });
    expect(describeCommsAttention(pendingDraft)).toEqual({ kind: 'draft', label: 'Draft, not sent' });
    expect(describeCommsAttention(bot).label).toBe('Automated message');
    expect(describeCommsAttention(closingAck).label).toBe('Closed with thanks');
    expect(describeCommsAttention(call).label).toBe('Call record');
    expect(describeCommsAttention(operatorSpokeLast).label).toBe('You replied last');
    expect(
      describeCommsAttention(makeComms({ direction: 'waiting_external', state: 'waiting' })).label
    ).toBe('You replied last');
    expect(describeCommsAttention(makeComms({ state: 'approved' })).label).toBe('Sent');
    expect(describeCommsAttention(archived).label).toBe('Archived');
  });

  it('cleans the subject and preview for display', () => {
    expect(commsSubjectLine({ subject: 'Contact A · 2026-12-18', contact: 'Contact A' })).toBeNull();
    expect(commsSubjectLine({ subject: 'Launch timeline · 2026-12-18', contact: 'Partner One' })).toBe(
      'Launch timeline'
    );
    expect(commsSubjectLine({ subject: 'Draft reply for Partner One', contact: 'Partner One' })).toBe(
      'Draft reply for Partner One'
    );
    expect(
      commsPreviewLine({ preview: 'Partner One <partner.one@client.example>: Re: Launch timeline' })
    ).toBe('Partner One: Re: Launch timeline');
    expect(commsPreviewLine({ preview: 'Use a < b when a > 0' })).toBe('Use a < b when a > 0');
  });

  it('groups channels by family', () => {
    expect(normalizeChannelGroup('WhatsApp')).toBe('WhatsApp');
    expect(normalizeChannelGroup('Missive')).toBe('Missive');
    expect(normalizeChannelGroup('Zoho Mail')).toBe('Email');
    expect(normalizeChannelGroup('Gmail')).toBe('Email');
    expect(normalizeChannelGroup('Calls')).toBe('Calls');
    expect(normalizeChannelGroup('Fathom')).toBe('Calls');
    expect(normalizeChannelGroup('Signal')).toBe('Other');
  });
});
