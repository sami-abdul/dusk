import { describe, expect, it } from 'vitest';
import {
  computeRailBadges,
  getActionableHealthSummary,
  isActionableHealthCheck,
  isSnapshotStale,
} from '../badges';
import type { DashboardSnapshot, HealthCheck, InboxCard, SubscriptionStatus } from '../types';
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

  it('sorts open cards strictly by Urgent -> earliest dueAt -> oldest askCreatedAt -> id', () => {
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
      'c-urg-due',
      'c-urg-nodue',
      'c-due-soon',
      'c-due-late',
      'c-wait-old',
      'c-wait-new',
    ]);

    const sections = groupOpenCards(sorted);
    expect(sections.map((s) => [s.id, s.cards.map((c) => c.id)])).toEqual([
      ['urgent', ['c-urg-due', 'c-urg-nodue']],
      ['due', ['c-due-soon', 'c-due-late']],
      ['waiting', ['c-wait-old', 'c-wait-new']],
    ]);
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
      label: 'Due 4h',
      tone: 'soon',
    });

    expect(formatElapsedShort('2026-12-18T11:59:30.000Z', nowMs)).toBe('now');
    expect(formatElapsedShort('2026-12-18T11:30:00.000Z', nowMs)).toBe('30m');
    expect(formatElapsedShort('2026-12-18T09:00:00.000Z', nowMs)).toBe('3h');
    expect(formatElapsedShort('2026-12-16T12:00:00.000Z', nowMs)).toBe('2d');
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
