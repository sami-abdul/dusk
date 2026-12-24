import { describe, expect, it } from 'vitest';
import {
  computeRailBadges, getActionableHealthSummary, getNearestDueMs, getRemainingDecisionItems, getUrgencyLevel,
  groupOpenCards, isSnapshotStale, isWaitingOnOperator, sortBlockedWorkstreams, sortOpenCards, t3Faults,
  type CommsPerson, type CommsPersonConversation, type DashboardSnapshot, type HealthCheck, type InboxCard,
  type MachineHealth, type NeedsOperatorItem, type T3Health, type Workstream,
} from '../index.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const at = (hours: number) => new Date(NOW + hours * 3600_000).toISOString();

const item = (patch: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ask: 'Ship it?', defaultAction: '', reversible: false, deadlinePkt: null, ...patch,
});
const card = (patch: Partial<InboxCard> = {}): InboxCard => ({
  id: 'card', fingerprint: 'fp', kind: 'decision', workspace: 'a', priority: 'normal', basePriority: 'normal', score: 0,
  status: 'open', title: 'Title', summary: 'Summary', body: '', recommendedDefault: null, defaultDeadlinePkt: null,
  reversibleDefault: false, items: [item()], threadId: null, threadTitle: null, threadLink: null, sourceRef: null,
  sender: null, channel: null, buriedTurns: 0, askCreatedAt: at(-1), snoozedUntil: null, resolvedAt: null,
  resolutionNote: null, appliedRuleIds: [], metadata: {}, updatedAt: at(-1), ...patch,
});
const stream = (patch: Partial<Workstream> = {}): Workstream => ({
  id: 'ws', workspace: 'a', title: 'Stream', threadId: 'thread', threadLink: '', status: 'needs_you', activeProvider: '',
  activeModel: '', lane: 'min', blockedOnMeCount: 0, waitingOnOthersCount: 0, runningWorkersCount: 0, itemCount: 0,
  compactionRisk: false, openPrs: [], blockedOnMeSummary: [], waitingOnOthersSummary: [], runningSummary: [],
  lastActivityAt: at(-1), ...patch,
});
const check = (patch: Partial<HealthCheck> = {}): HealthCheck => ({
  id: 'connector:x', category: 'connector', name: 'X', state: 'ok', summary: '', detail: null, repairHint: null,
  lastCheckedAt: at(0), lastSuccessAt: null, ...patch,
});
const snapshot = (patch: Partial<DashboardSnapshot> = {}): DashboardSnapshot => ({
  syncedAt: at(0), hostName: 'host', tailscaleUrl: '', workspaces: [],
  counts: {
    needsYou: 0, urgent: 0, buried: 0, brokenHealth: 0, healthIssues: 0, pendingDrafts: 0, dueTrackerMe: 0, waitingOnOthers: 0,
  },
  cards: [], workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
  pushStatus: { enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 22, end: 7 } },
  voiceStatus: { available: false, model: '' }, ...patch,
});

describe('queue order', () => {
  it('groups open cards by day: overdue first, then today (dated then urgent and oldest), then future days and No date', () => {
    const cards = [
      card({ id: 'no-date', kind: 'pr_review', askCreatedAt: at(-10) }),
      card({ id: 'new', askCreatedAt: at(-1) }),
      card({ id: 'old', askCreatedAt: at(-9) }),
      card({ id: 'urgent', priority: 'urgent' }),
      card({ id: 'due-tomorrow', items: [item({ deadlineAt: at(20) })] }),
      card({ id: 'due-today', items: [item({ deadlineAt: at(3) })] }),
      card({ id: 'overdue', items: [item({ deadlineAt: at(-2) })] }),
    ];
    const sorted = sortOpenCards(cards, NOW, 'UTC');
    expect(sorted.map((c) => c.id)).toEqual(['overdue', 'due-today', 'urgent', 'old', 'new', 'due-tomorrow', 'no-date']);
    expect(groupOpenCards(sorted, NOW, 'UTC').map((s) => [s.id, s.label, s.cards.length])).toEqual([
      ['overdue', 'Overdue', 1],
      ['today', 'Today', 4],
      ['tomorrow', 'Tomorrow', 1],
      ['no_date', 'No date', 1],
    ]);
  });

  it('does not change the list it is given', () => {
    const cards = [card({ id: 'b' }), card({ id: 'a' })];
    sortOpenCards(cards, NOW);
    expect(cards.map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('ignores the deadline of a decision that is already answered', () => {
    const answered = card({
      askMessageId: 'ask-1',
      items: [item({ deadlineAt: at(1) }), item({ deadlineAt: at(30) })],
      metadata: { answeredDecisions: { askMessageId: 'ask-1', items: { 0: {} } } },
    });
    expect(getRemainingDecisionItems(answered)).toHaveLength(1);
    expect(getNearestDueMs(answered, NOW)).toBe(Date.parse(at(30)));
    expect(getUrgencyLevel(answered, NOW)).toBe('normal');
  });

  it('shows a failed run as high, unless T3 has its agent go on by itself soon', () => {
    const failed = (failure: object) => getUrgencyLevel(card({ kind: 'failed_run', items: [], metadata: { failure } }), NOW);
    const limit = (hours: number, goesOn = true) => failed({ reason: null, limitEndsAt: at(hours), goesOn });
    expect([failed({ reason: null }), limit(3, false), limit(3)]).toEqual(['high', 'high', 'normal']);
    // T3 may take a moment once the limit is over. Later than that the agent did not go on.
    expect([limit(-1 / 60), limit(-3 / 60)]).toEqual(['normal', 'high']);
  });

  it('shows a fault as high whatever a rule made of it, and an offer as what it is', () => {
    const level = (checkId: string, patch: Partial<InboxCard>) => getUrgencyLevel(card({ kind: 'connector_alert', metadata: { checkId }, ...patch }), NOW);
    const priorities = ['low', 'normal', 'high'] as const;
    expect(priorities.map((priority) => level('connector:github', { priority }))).toEqual(['high', 'high', 'high']);
    expect(priorities.map((priority) => level('connect-machine', { priority }))).toEqual(['low', 'normal', 'high']);
    expect(level('connect-machine', { priority: 'low', dueAt: at(1) })).toBe('high');
  });

  it('ranks the card of a tool as what its agent asks, when that is more pressing', () => {
    const withAsk = (id: string, ask?: Partial<InboxCard>) =>
      card({ id, kind: 'tracker_triage', items: [], dueAt: at(9), request: { words: 'Close them', state: 'asks', ask: ask && card(ask) } as InboxCard['request'] });
    const [quiet, low, failed, urgent] = [withAsk('quiet'), withAsk('low', { priority: 'low' }), withAsk('failed', { kind: 'failed_run', items: [] }), withAsk('urgent', { priority: 'urgent', dueAt: at(9) })];
    expect([quiet, low, failed, urgent].map((one) => getUrgencyLevel(one, NOW, 'UTC'))).toEqual(['normal', 'normal', 'high', 'urgent']);
    expect(sortOpenCards([low, urgent], NOW, 'UTC').map(({ id }) => id)).toEqual(['urgent', 'low']);
    expect([quiet, urgent].map((one) => computeRailBadges(snapshot({ cards: [one] }), 'all', NOW, 'UTC').inbox.tone)).toEqual(['amber', 'crimson']);
  });

  it('counts answers again once the ask itself changes', () => {
    const reasked = card({
      askMessageId: 'ask-2', metadata: { answeredDecisions: { askMessageId: 'ask-1', items: { 0: {} } } },
    });
    expect(getRemainingDecisionItems(reasked)).toHaveLength(1);
  });

  it('orders blocked workstreams by the deadline of the card that blocks them', () => {
    const streams = [stream({ id: 'idle', threadId: 't1' }), stream({ id: 'due', threadId: 't2' })];
    const cards = [card({ threadId: 't2', items: [item({ deadlineAt: at(3) })] })];
    expect(sortBlockedWorkstreams(streams, cards, NOW).map((w) => w.id)).toEqual(['due', 'idle']);
  });
});

describe('navigation badges', () => {
  it('is empty before the first snapshot', () => {
    const badges = computeRailBadges(null, 'all', NOW);
    expect(Object.values(badges).map((b) => b.count)).toEqual([0, 0, 0, 0]);
  });

  it('counts only Overdue and Today open cards in the chosen workspace and colours them by urgency', () => {
    const data = snapshot({
      cards: [
        card({ id: '1', workspace: 'a', priority: 'urgent' }),
        card({ id: '2', workspace: 'b', items: [item({ deadlineAt: at(5) })] }),
        card({ id: '3', workspace: 'b', status: 'done' }),
        card({ id: '4', workspace: 'b', items: [item({ deadlineAt: at(48) })] }),
        card({ id: '5', workspace: 'a', kind: 'pr_review' }),
      ],
      workstreams: [stream({ workspace: 'a', status: 'failed' }), stream({ workspace: 'b', status: 'running' })],
    });
    expect(computeRailBadges(data, 'all', NOW, 'UTC').inbox).toEqual({ count: 2, tone: 'crimson' });
    expect(computeRailBadges(data, 'b', NOW, 'UTC').inbox).toEqual({ count: 1, tone: 'amber' });
    expect(computeRailBadges(data, 'a', NOW, 'UTC').workstreams).toEqual({ count: 1, tone: 'crimson' });
    expect(computeRailBadges(data, 'b', NOW, 'UTC').workstreams.count).toBe(0);
  });

  it('counts people who wait, not their conversations, and only in the chosen workspace', () => {
    const row = (itemId: string, next: CommsPersonConversation['next']): CommsPersonConversation => ({
      itemId, kind: 'chat', channel: 'Email', channelGroup: 'Email', subject: null, account: null, lastActivityAt: at(-1), next,
      canSend: 'read_only',
    });
    const person = (id: string, workspace: string, conversations: CommsPersonConversation[]): CommsPerson => ({
      id, kind: 'person', name: id, workspace, conversations, lastActivityAt: at(-1), lastLine: null, next: 'none', waitingSince: null,
    });
    const people = [
      person('dana', 'a', [row('mail', 'you'), row('chat', 'you'), row('draft', 'draft')]),
      person('noor', 'a', [row('sent', 'them')]),
      person('elif', 'b', [row('slack', 'you')]),
    ];
    // The rows of the snapshot and an older count per conversation say something else
    const counts = { ...snapshot().counts, commsActionableByWorkspace: { a: 2, b: 1 } };
    const badge = (workspace: string) => computeRailBadges(snapshot({ people, counts }), workspace, NOW).comms.count;
    expect([badge('all'), badge('a'), badge('b'), badge('c')]).toEqual([2, 1, 1, 0]);
  });

  it('counts only people who wrote last as waiting', () => {
    const rows = [
      { direction: 'inbound', state: 'needs_reply' },
      { direction: 'inbound', state: 'waiting' },
      { direction: 'outbound_draft', state: 'pending_review' },
      { direction: 'waiting_external', state: 'needs_reply' },
    ] as const;
    expect(rows.map(isWaitingOnOperator)).toEqual([true, false, false, false]);
  });

  it('raises Health for broken and unchecked connectors, never for host notes', () => {
    const health = [
      check({ id: 'connector:a', state: 'broken' }), check({ id: 'connector:b', state: 'unknown' }),
      check({ id: 'host:c', category: 'host', state: 'broken' }), check({ id: 'watch:d', category: 'watch', state: 'degraded' }),
    ];
    expect(getActionableHealthSummary({ health, subscriptions: [] })).toMatchObject({
      criticalCount: 1, warningCount: 1, count: 2, tone: 'crimson',
    });
    expect(getActionableHealthSummary({ health: [], subscriptions: [] })).toMatchObject({ count: 0, severity: 'ok' });
  });

  describe('what is wrong with T3', () => {
    const machine = (name: string, patch: Partial<MachineHealth> = {}): MachineHealth => ({
      id: name.toLowerCase(), name, kind: 'desktop', thisDevice: false, state: 'connected', route: 'local', reason: null, silent: false, lastSuccessAt: null, ...patch,
    });
    const t3 = (machines: MachineHealth[], patch: Partial<T3Health> = {}): T3Health =>
      ({ state: 'connected', otherProfile: false, machines, ...patch });
    const here = (patch: Partial<MachineHealth>) => machine('Studio', { thisDevice: true, silent: true, ...patch });

    it('is a T3 that is not connected, or one that runs another profile, and never both', () => {
      expect(t3Faults(t3([], { state: 'missing' }))).toEqual([{ kind: 'missing' }]);
      expect(t3Faults(t3([], { state: 'missing', otherProfile: true }))).toEqual([{ kind: 'other_profile' }]);
      // The machine of this computer cannot answer then, so it is not named a second time.
      expect(t3Faults(t3([here({ state: 'asleep' })], { state: 'offline', otherProfile: true }))).toEqual([{ kind: 'other_profile' }]);
      expect(t3Faults(undefined)).toEqual([]);
    });

    it('is a T3 on this computer that has not answered for a minute, not a short break', () => {
      expect(t3Faults(t3([here({ state: 'asleep' })]))).toMatchObject([{ kind: 'silent', machine: { name: 'Studio' } }]);
      // Its threads still show from its history, and none of them can be answered.
      expect(t3Faults(t3([here({ state: 'history' })]))).toMatchObject([{ kind: 'silent', machine: { state: 'history' } }]);
      for (const patch of [{ state: 'asleep', silent: false }, { state: 'refused', silent: false }, { state: 'connecting', silent: false }] as const) {
        expect(t3Faults(t3([here(patch)])), patch.state).toEqual([]);
      }
    });

    it('is a machine that must be connected again, wherever it is, and never one that is asleep or turned off', () => {
      const machines = [
        here({ state: 'refused' }), machine('Laptop', { state: 'refused' }), machine('Attic', { state: 'asleep', silent: true }),
        machine('Garage', { state: 'off' }), machine('Porch'),
      ];
      expect(t3Faults(t3(machines))).toMatchObject([
        { kind: 'refused', machine: { name: 'Studio' } }, { kind: 'refused', machine: { name: 'Laptop' } },
      ]);
      expect(t3Faults(t3([machine('Attic', { state: 'asleep', silent: true })], { state: 'offline' }))).toEqual([]);
    });

    it('counts on the badge of Health, in red and named first', () => {
      const health = [check({ id: 'connector:linear', name: 'Linear', state: 'broken' })];
      const faulty = snapshot({ health, t3: t3([machine('Laptop', { state: 'refused' })]) });
      expect(getActionableHealthSummary(faulty)).toMatchObject({
        criticalCount: 2, count: 2, severity: 'urgent', criticalLabels: ['Laptop', 'Linear'],
      });
      expect(computeRailBadges(faulty, 'all', NOW).health).toMatchObject({ count: 2, tone: 'crimson' });
      expect(getActionableHealthSummary(snapshot({ t3: t3([], { state: 'missing' }) }))).toMatchObject({ count: 1, criticalLabels: ['T3'] });
    });
  });

  it('calls a snapshot stale after five minutes, or when its time is unreadable', () => {
    expect(isSnapshotStale(at(0), NOW + 4 * 60_000)).toBe(false);
    expect(isSnapshotStale(at(0), NOW + 6 * 60_000)).toBe(true);
    expect(isSnapshotStale('never', NOW)).toBe(true);
    expect(isSnapshotStale(null, NOW)).toBe(true);
  });
});
