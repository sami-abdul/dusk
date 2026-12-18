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
