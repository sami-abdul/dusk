import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InboxQueue } from '@/components/inbox/InboxQueue';
import { WorkstreamsView } from '@/components/WorkstreamsView';
import {
  answerDraftKey, clearAllScopedDrafts, forgetEndedAnswers, preserveRetiredWorkspaceDrafts, readScopedDraft, scopedDraftKey, writeScopedDraft,
} from '../draft-store';
import { describe, expect, it } from 'vitest';
import {
  computeRailBadges,
  getActionableHealthSummary,
  isActionableHealthCheck,
  isSnapshotStale,
  needsYouBadgeTip,
} from '../badges';
import { groupCommsPeople, isPendingDraft, isWaitingOnOperator, normalizeChannelGroup } from '../comms';
import { countTabs, listPeople, readDirectory } from '../comms-people';
import { resolveFilter } from '../groups';
import { T3State } from '../open-in-t3';
import { t3State } from './t3-state';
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
    source: overrides.source,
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
    people: overrides.people,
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

  it('groups by day: dated today before undated waiting today, then tomorrow and No date', () => {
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
    const tomorrow = makeCard({
      id: 'c-tomorrow',
      priority: 'normal',
      dueAt: '2026-12-19T10:00:00.000Z',
      askCreatedAt: '2026-12-18T06:00:00.000Z',
    });
    const review = makeCard({
      id: 'c-review',
      kind: 'pr_review',
      priority: 'normal',
      dueAt: null,
      askCreatedAt: '2026-12-18T05:00:00.000Z',
    });

    const sorted = sortOpenCards([
      review,
      waitingNewer,
      dueLater,
      tomorrow,
      urgentUndated,
      waitingOlder,
      dueSoon,
      urgentDue,
    ], nowMs, 'UTC');

    expect(sorted.map((c) => c.id)).toEqual([
      'c-due-soon',
      'c-urg-due',
      'c-due-late',
      'c-urg-nodue',
      'c-wait-new',
      'c-wait-old',
      'c-tomorrow',
      'c-review',
    ]);

    const sections = groupOpenCards(sorted, nowMs, 'UTC');
    expect(sections.map((s) => [s.id, s.label, s.cards.map((c) => c.id)])).toEqual([
      ['today', 'Today', ['c-due-soon', 'c-urg-due', 'c-due-late', 'c-urg-nodue', 'c-wait-new', 'c-wait-old']],
      ['tomorrow', 'Tomorrow', ['c-tomorrow']],
      ['no_date', 'No date', ['c-review']],
    ]);
  });

  it('shows a viewer outside Pakistan the due time on their own clock, without a zone name', () => {
    const thursday = Date.parse('2026-12-17T05:00:00Z');
    const card = makeCard({ dueAt: '2026-12-17T14:30:00Z' });
    expect(formatDueChip(card, thursday, 'America/New_York').label).toBe('Due Today 09:30');
    expect(formatDueChip(card, thursday, 'Asia/Karachi').label).toBe('Due Today 19:30');
    // Midnight moves with the zone: 02:00 UTC on Friday is still Thursday evening in New York.
    expect(formatDueChip(makeCard({ dueAt: '2026-12-18T02:00:00Z' }), thursday, 'America/New_York').label).toBe('Due Today 21:00');
    expect(formatDueChip(makeCard({ dueAt: '2026-12-18T02:00:00Z' }), thursday, 'Asia/Karachi').label).toBe('Due Fri 07:00');
  });

  it('displays a fulfillment badge for every open ask using the viewer\'s calendar', () => {
    const thursday = Date.parse('2026-12-17T05:00:00.000Z');
    const label = (dueAt: string | null, defaultDeadlinePkt: string | null = null) =>
      formatDueChip(makeCard({ dueAt, defaultDeadlinePkt }), thursday).label;
    expect(label('2026-12-17T03:00:00Z')).toBe('Overdue 2h');
    expect(label('2026-12-17T06:25:00Z')).toBe('Due Today 11:25');
    expect(label('2026-12-17T10:00:00Z', '10:00 UTC')).toBe('Due Today 15:00');
    expect(label('2026-12-18T04:00:00Z', '9 AM PKT')).toBe('Due Fri 09:00');
    expect(label('2026-12-17T19:00:00Z')).toBe('Due Fri 00:00');
    expect(label('2026-12-18T06:20:00Z')).toBe('Due Fri 11:20');
    expect(label('2026-12-21T18:59:00Z', '21 Dec')).toBe('Due 21 Dec');
    expect(label(null, 'Now')).toBe('Now');
    expect(label(null)).toBe('No deadline');
    expect(label('bad timestamp')).toBe('No deadline');
  });

  it('puts Overdue first, then Now and today asks, before future days, including partially answered cards', () => {
    const immediate = makeCard({ id: 'now', items: [
      { ask: 'Choose now', deadlinePkt: 'Now', defaultAction: '', reversible: false },
      { ask: 'Pick a colour', deadlinePkt: null, defaultAction: '', reversible: false },
    ] });
    const cards = [makeCard({ id: 'later', priority: 'high' }), immediate,
      makeCard({ id: 'old', priority: 'high', askCreatedAt: '2026-12-17T12:00:00Z' }),
      makeCard({ id: 'future', dueAt: '2026-12-21T12:00:00Z' }),
      makeCard({ id: 'past', dueAt: '2026-12-16T12:00:00Z' })];
    const sorted = sortOpenCards(cards, nowMs, 'UTC');
    expect(sorted.map((card) => card.id)).toEqual(['past', 'now', 'old', 'later', 'future']);
    expect(groupOpenCards(sorted, nowMs, 'UTC').flatMap((section) => section.cards)).toEqual(sorted);
    expect(groupOpenCards(sorted, nowMs, 'UTC').map((section) => [section.id, section.cards.map((c) => c.id)])).toEqual([
      ['overdue', ['past']],
      ['today', ['now', 'old', 'later']],
      ['day:2026-12-21', ['future']],
    ]);
    expect(formatDueChip(immediate, nowMs, 'UTC').label).toBe('Now');
    immediate.metadata = { answeredDecisions: { '0': { choice: 'done' } } };
    expect(formatDueChip(immediate, nowMs, 'UTC').label).toBe('No deadline');
    expect(sortOpenCards(cards, nowMs, 'UTC').map((card) => card.id)).toEqual(['past', 'old', 'later', 'now', 'future']);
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
    expect(formatDueChip(multi, nowMs).label).toBe('Due Today 18:00');
    multi.metadata = { answeredDecisions: { 3: {}, 1: {}, 2: {}, 0: {} } };
    expect(formatDueChip(multi, nowMs).label).toBe('No deadline');
    expect(groupOpenCards([multi], nowMs)[0].id).toBe('today');
  });

  it('breaks Now ties by priority then oldest ask and places undated urgent work after dated Today work', () => {
    const current = makeCard({ id: 'current', defaultDeadlinePkt: 'Now' });
    const high = { ...current, id: 'high', priority: 'high' as const };
    const old = { ...current, id: 'old', askCreatedAt: '2026-12-17T12:00:00Z' };
    const urgent = makeCard({ id: 'urgent', priority: 'urgent' });
    const sorted = sortOpenCards([urgent, current, old, high], nowMs);
    expect(sorted.map((card) => card.id)).toEqual(['high', 'old', 'current', 'urgent']);
    expect(groupOpenCards(sorted, nowMs).map((s) => s.id)).toEqual(['today']);
  });

  it('keeps urgency level aligned with day grouping and formats overdue and due chips cleanly', () => {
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
    expect(groupOpenCards(sortOpenCards([overdue], nowMs), nowMs).map((s) => s.id)).toEqual(['overdue']);

    const explicitUrgent = makeCard({
      id: 'c-urgent',
      priority: 'urgent',
      dueAt: null,
    });
    expect(getUrgencyLevel(explicitUrgent, nowMs)).toBe('urgent');
    expect(groupOpenCards(sortOpenCards([explicitUrgent], nowMs), nowMs).map((s) => s.id)).toEqual(['today']);

    const failedHigh = makeCard({
      id: 'c-failed-high',
      kind: 'failed_run',
      priority: 'high',
      dueAt: null,
    });
    expect(getUrgencyLevel(failedHigh, nowMs)).toBe('high');
    expect(groupOpenCards(sortOpenCards([failedHigh], nowMs), nowMs).map((s) => s.id)).toEqual(['today']);

    const dueSoon = makeCard({
      priority: 'normal',
      dueAt: '2026-12-18T16:00:00.000Z',
    });
    expect(getUrgencyLevel(dueSoon, nowMs)).toBe('high');
    expect(formatDueChip(dueSoon, nowMs)).toMatchObject({
      label: 'Due Today 21:00',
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
  /** The list in the shape a person sees: each row by the ID of its card. */
  const list = (statusTab: 'open' | 'later' | 'closed', cards: InboxCard[], now: string) => {
    const nowMs = Date.parse(now);
    const html = renderToStaticMarkup(createElement(InboxQueue, {
      hiddenOnMobile: false, placeKey: `${statusTab}|all`, statusTab, onStatusTab: noop, query: '', onQuery: noop,
      threadFilter: null, onClearThreadFilter: noop, cards, sections: statusTab === 'open' ? groupOpenCards(cards, nowMs) : null,
      activeCardId: null, nowMs, workspaceLabelFor: null, selectMode: false, selectedIds: new Set<string>(),
      selectedCount: 0, batchBusy: false,
      onToggleSelectMode: noop, onToggleSelected: noop, onSelectAll: noop, onBatch: noop, onOpenCard: noop,
    }));
    const row = (id: string) => html.split('data-queue-row').find((part) => part.includes(`data-card-id="${id}"`))!
      .split('</button>')[0].replace(/<[^>]*>/g, ' ').replace(/^[^>]*>/, '').replace(/\s+/g, ' ').trim();
    return { html, row };
  };

  it('shows a deadline only on a card that has one, and marks every open urgent card with an Urgent pill', () => {
    const now = '2026-12-18T05:00:00Z';
    const cards = sortOpenCards([
      makeCard({ id: 'untimed' }),
      makeCard({ id: 'pressing', priority: 'urgent' }),
      makeCard({ id: 'urgent', priority: 'urgent', dueAt: '2026-12-18T08:00:00Z' }),
      makeCard({ id: 'early', dueAt: '2026-12-18T06:25:00Z' }),
      makeCard({ id: 'immediate', defaultDeadlinePkt: 'Now' }),
    ], Date.parse(now));
    const { html, row } = list('open', cards, now);
    expect([...html.matchAll(/data-card-id="([^"]+)"/g)].map((m) => m[1]))
      .toEqual(['immediate', 'early', 'urgent', 'pressing', 'untimed']);
    expect(row('immediate')).toMatch(/Now$/);
    expect(row('early')).toMatch(/Due Today 11:25$/);
    expect(row('urgent')).toMatch(/Urgent Due Today 13:00$/);
    expect(row('pressing')).toMatch(/Urgent$/);
    expect(row('pressing')).not.toMatch(/deadline/);
    expect(row('untimed')).toMatch(/Summary$/);
    expect(html.match(/data-queue-deadline/g)).toHaveLength(3);
    // The meter and the wash still mark both.
    expect(html.match(/data-urgency="urgent"/g)).toHaveLength(2);
  });

  it('shows the calm Nothing needs you today summary when only future or undated No date cards are open', () => {
    const now = '2026-12-24T09:00:00Z';
    const future = makeCard({
      id: 'tuesday',
      title: 'Budget sign-off',
      summary: 'Approve **Q1 budget**',
      items: [{
        ask: 'Approve Q1 budget', defaultAction: '', reversible: false, deadlinePkt: null,
        needed: { day: '2026-12-29', at: '2026-12-29T05:00:00Z', is: 'by', quote: 'Tuesday 10:00 PKT', messageId: 'm1', saidBy: 'person' },
      }],
    });
    const { html } = list('open', sortOpenCards([future], Date.parse(now)), now);
    expect(html).toContain('data-nothing-today');
    expect(html).toContain('Nothing needs you today. Next: Tue 29 Dec,');
    expect(html).toContain('Approve Q1 budget.');
    expect(html).not.toContain('**Q1 budget**');

    const review = makeCard({ id: 'pr', kind: 'pr_review', summary: 'Review helper refactor' });
    const onlyNoDate = list('open', sortOpenCards([review], Date.parse(now)), now);
    expect(onlyNoDate.html).toContain('data-nothing-today');
    expect(onlyNoDate.html).toContain('>Nothing needs you today.</p>');
  });

  it('names the sender of an alert once and shows no deadline for it', () => {
    const cards = [
      { ...makeCard({ id: 'machine', kind: 'auth_grant', title: 'Connect Laptop again', sender: 'Laptop', metadata: { environment: { signIn: true } } }), environmentName: 'Laptop' } as InboxCard,
      makeCard({ id: 'plan', source: 'health', kind: 'auth_grant', title: 'Gemini is signed out', sender: 'Gemini', dueAt: '2026-12-19T08:00:00Z', metadata: { checkId: 'sub-auth:Gemini' } }),
    ];
    const { row } = list('open', cards, '2026-12-18T05:00:00Z');
    expect(row('machine').match(/Laptop/g)).toHaveLength(2); // Its sender, and its title.
    expect(row('plan')).not.toMatch(/Due|deadline/);
  });

  it('names another machine apart from the thread, and leaves out the computer it runs on', () => {
    const from = (id: string, environmentName: string, metadata: InboxCard['metadata'], stale = false) =>
      ({ ...makeCard({ id, threadTitle: 'Checkout page', metadata }), environmentName, stale }) as InboxCard;
    const linked = (thisDevice: boolean) => ({ environment: { thisDevice } });
    const cards = [from('there', 'Laptop', linked(false)), from('away', 'Studio', linked(false), true),
      from('here', 'Desk', linked(true)), from('here-away', 'Desk', linked(true), true),
      // Its threads are read here while only other machines are in Connections, so the card has no source.
      from('here-read', 'This device', {})];
    const { row } = list('open', cards, '2026-12-18T10:30:00Z');
    expect(row('there')).toBe('Checkout page · Laptop 30m Summary');
    expect(row('away')).toBe('Checkout page · Studio 30m Summary Out of reach');
    expect(row('here')).toBe('Checkout page 30m Summary');
    expect(row('here-away')).toBe('Checkout page 30m Summary Desk is out of reach');
    expect(row('here-read')).toBe(row('here'));
  });

  it('says in Later when a card is back, and its deadline only when that passes before', () => {
    const later = (id: string, card: Partial<InboxCard>) =>
      makeCard({ id, status: 'snoozed', threadTitle: 'Checkout page', snoozedUntil: '2026-12-19T04:00:00Z', ...card });
    const cards = [later('plain', {}), later('overdue', { dueAt: '2026-12-17T08:00:00Z' }), later('missed', { dueAt: '2026-12-18T12:00:00Z' }),
      later('in time', { dueAt: '2026-12-21T04:00:00Z' }), later('today', { snoozedUntil: '2026-12-18T13:00:00Z' })];
    const { row } = list('later', cards, '2026-12-18T10:30:00Z');
    expect(row('plain')).toBe('Checkout page 30m Summary Back tomorrow at 09:00');
    expect(row('overdue')).toBe(row('plain'));
    expect(row('in time')).toBe(row('plain'));
    expect(row('missed')).toBe('Checkout page 30m Summary Back tomorrow at 09:00 Due Today 17:00');
    expect(row('today')).toMatch(/Back today at 18:00$/);
  });

  it('says in Closed when a card was closed and how, without its deadline and its open decisions', () => {
    const items = ['One?', 'Two?'].map((ask) => ({ ask, deadlinePkt: null, defaultAction: '', reversible: false }));
    const closed = (id: string, card: Partial<InboxCard>) => makeCard({
      id, status: 'done', threadTitle: 'Checkout page', askCreatedAt: '2026-12-16T10:00:00Z', dueAt: '2026-12-17T08:00:00Z',
      resolvedAt: '2026-12-18T09:30:00Z', updatedAt: '2026-12-18T10:20:00Z', ...card,
    });
    const cards = [closed('by hand', { resolutionNote: 'marked_done_in_inbox' }), closed('in t3', { items, resolutionNote: 'answered_in_t3' }),
      closed('words', { resolutionNote: 'Blue, please' }), closed('a word of the language', { resolutionNote: 'constructor' }),
      closed('by an agent', { resolutionNote: 'non_user_thread_filtered' }), closed('default', { resolutionNote: 'default: Keep the layout' }),
      closed('lane and file', { resolutionNote: 'max lane\n\nBlue, please\n\nAttached files:\n- /data/uploads/blue.png' }),
      closed('file alone', { resolutionNote: 'Attached files:\n- /data/uploads/blue.png' }), closed('draft', { resolutionNote: 'Confirmed sent.' }),
      closed('hidden', { status: 'hidden', resolutionNote: 'hidden_by_operator' }),
      closed('rule', { status: 'hidden', resolutionNote: 'suppressed_by_rule' }), closed('no time', { resolvedAt: null }),
      closed('hidden as it came', { status: 'hidden', resolutionNote: 'suppressed_by_rule', resolvedAt: null }),
      { ...closed('away', { metadata: { environment: { thisDevice: false } } }), environmentName: 'Studio', stale: true } as InboxCard];
    const { html, row } = list('closed', cards, '2026-12-18T10:30:00Z');
    expect(row('by hand')).toBe('Checkout page 1h Summary');
    expect(row('in t3')).toBe('Checkout page 1h Summary Answered in T3');
    expect(row('words')).toBe('Checkout page 1h Summary “Blue, please”');
    expect(row('a word of the language')).toBe('Checkout page 1h Summary “constructor”');
    expect(row('by an agent')).toBe('Checkout page 1h Summary An agent started its thread, not you');
    expect(row('default')).toBe('Checkout page 1h Summary Default: Keep the layout');
    expect(row('lane and file')).toBe(row('words'));
    expect(row('file alone')).toBe('Checkout page 1h Summary Answered here');
    expect(row('draft')).toBe('Checkout page 1h Summary You said that it was sent');
    expect(row('hidden')).toBe('Checkout page 1h Summary Hidden');
    expect(row('rule')).toBe('Checkout page 1h Summary Hidden by a rule');
    expect(row('no time')).toBe('Checkout page 10m Summary');
    expect(row('hidden as it came')).toBe('Checkout page 2d Summary Hidden by a rule');
    expect(row('away')).toBe('Checkout page · Studio 1h Summary');
    expect(html).toContain('title="Closed 18 Dec, 14:30"');
  });

  it('says on an open card that its machine is out of reach, once that is more than a short break', () => {
    const nowMs = Date.parse('2026-12-18T05:00:00Z');
    const t3 = t3State();
    const list = (change: object, card: Partial<InboxCard> = {}) => {
      const cards = [{ ...makeCard({ items: ['Which blue?', 'Which day?'].map((ask) => ({ ask, defaultAction: '', reversible: false, deadlinePkt: null })), ...card }),
        environmentId: 'studio', environmentName: 'Studio', stale: true }];
      const machines = t3.machines.map((machine) => (machine.id === 'studio' ? { ...machine, ...change } : machine));
      const html = renderToStaticMarkup(createElement(T3State.Provider, { value: { ...t3, machines } }, createElement(InboxQueue, {
        hiddenOnMobile: false, placeKey: 'open|all', statusTab: 'open', onStatusTab: noop, query: '', onQuery: noop,
        threadFilter: null, onClearThreadFilter: noop, cards, sections: groupOpenCards(cards), activeCardId: null,
        nowMs, workspaceLabelFor: null, selectMode: false, selectedIds: new Set<string>(), selectedCount: 0, batchBusy: false,
        onToggleSelectMode: noop, onToggleSelected: noop, onSelectAll: noop, onBatch: noop, onOpenCard: noop,
      })));
      return html.slice(html.indexOf('data-queue-row')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    };
    expect(list({ silent: true })).toContain(' 2 questions Studio is out of reach ');
    expect(list({ silent: false })).toContain(' 2 questions ');
    expect(list({ silent: false })).not.toContain('out of reach');
    // Its T3 answers, and takes no connection before the person connects it again — remote refusal shows right away.
    expect(list({ silent: true, state: 'refused' })).toContain(' 2 questions Connect Studio again ');
    expect(list({ silent: false, state: 'refused', thisDevice: false })).toContain(' 2 questions Connect Studio again ');
    expect(list({ silent: false, state: 'refused', thisDevice: false }, { metadata: { environment: { thisDevice: false } } })).toContain(' 2 questions Connect again ');
    expect(list({ silent: false, state: 'history', refused: true, thisDevice: true })).not.toContain('Connect');
    expect(list({ silent: true, state: 'refused' }, { metadata: { environment: { thisDevice: false } } })).toContain(' 2 questions Connect again ');
    // Nobody waits for an answer to a closed card.
    expect(list({ silent: true }, { status: 'done' })).not.toContain('out of reach');
    // The card that asks to connect the machine again says so itself.
    expect(list({ silent: true }, { metadata: { environment: { signIn: true } } })).not.toContain('out of reach');
  });

  it('loads Workstreams independently of the thread snapshot', () => {
    const html = renderToStaticMarkup(createElement(WorkstreamsView, { workspaceFilter: 'all', nowMs: 0 }));
    expect(html).toContain('data-loading-skeleton="view-workstreams"');
    expect(html).not.toMatch(/Settle|t3-thread:|Blocked on you|workers running/);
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
    expect(['old', 'ws-beta', 'all'].map((chosen) => resolveFilter(chosen, next))).toEqual(['all', 'ws-beta', 'all']);
    // Until the server has answered, what was chosen stays.
    expect(resolveFilter('old', null)).toBe('old');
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

  it('forgets what was chosen for a question of T3 once that is over, and keeps it while an answer can still go out', () => {
    const asked = (id: string, change: Partial<InboxCard>, told?: object[]) =>
      makeCard({ id, ...change, metadata: { t3Question: { requestId: 'request-1', mark: 'mark-1', questions: [], told } } });
    const cards = [
      asked('cancelled', { status: 'done', resolutionNote: 't3_request_cancelled' }, []),
      asked('expired', { status: 'done', resolutionNote: 't3_request_expired' }, []),
      asked('answered', { status: 'done', resolutionNote: 'Dark' }, [{ question: 'Which blue?', answer: ['Dark'] }]),
      asked('waits', { status: 'open', resolutionNote: null }),
      asked('closed by hand', { status: 'done', resolutionNote: 'marked_done_in_inbox' }),
    ];
    for (const card of cards) writeScopedDraft(answerDraftKey(card, 'request-1'), '{}', 'mark-1');
    forgetEndedAnswers({ cards });
    expect(cards.filter((card) => readScopedDraft(answerDraftKey(card, 'request-1'), 'mark-1')).map(({ id }) => id)).toEqual(['waits', 'closed by hand']);
    clearAllScopedDrafts();
  });

  it('forgets why somebody wanted to say no to an approval once that is over', () => {
    const asked = (id: string, status: 'open' | 'done', resolutionNote: string | null) =>
      makeCard({ id, status, resolutionNote, metadata: { t3Approval: { requestId: 'request-1', kind: 'command', version: 'version-1' } } });
    const cards = [
      ...['allowed_in_t3', 'allowed_for_session_in_t3', 'declined_in_dusk', 'cancelled_in_t3', 't3_request_cancelled', 't3_request_expired']
        .map((note) => asked(note, 'done', note)),
      asked('waits', 'open', null), asked('closed by hand', 'done', 'marked_done_in_inbox'),
    ];
    for (const card of cards) writeScopedDraft(answerDraftKey(card, 'request-1'), 'Use the test folder.', 'mark-1');
    forgetEndedAnswers({ cards });
    expect(cards.filter((card) => readScopedDraft(answerDraftKey(card, 'request-1'), 'mark-1')).map(({ id }) => id)).toEqual(['waits', 'closed by hand']);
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
        dueTrackerMe: 0,
        waitingOnOthers: 0,
      },
      comms: ['ws-alpha', 'ws-alpha', 'ws-alpha', 'ws-beta', 'ws-beta'].map((workspace, i) =>
        makeComms({ id: `waits-${i}`, workspace, contact: `Contact ${i}` })
      ),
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

  it('keeps the badge and the count of the default tab in exact parity', () => {
    // A server that lists people, and an older one that does not
    const older = makeSnapshot({ comms: all });
    for (const snap of [older, { ...older, people: groupCommsPeople(all) }]) {
      for (const ws of ['all', 'ws-alpha', 'ws-beta', 'ws-none']) {
        const badge = computeRailBadges(snap, ws).comms.count;
        const directory = readDirectory(snap, ws);
        expect(badge).toBe(countTabs(directory).waiting_on_you);
        expect(badge).toBe(listPeople(directory, { tab: 'waiting_on_you', channel: 'all', query: '', sort: 'newest' }).length);
      }
      expect(computeRailBadges(snap, 'all').comms.count).toBe(2);
      expect(computeRailBadges(snap, 'ws-alpha').comms.count).toBe(1);
      expect(computeRailBadges(snap, 'ws-beta').comms.count).toBe(1);
    }
  });

  it('does not double count a person when a draft reply to them is pending', () => {
    const draftForSamePerson = makeComms({
      id: 'c-draft-a',
      contact: 'Contact A',
      direction: 'outbound_draft',
      state: 'pending_review',
      threadId: 'thread-1',
    });
    const snap = makeSnapshot({
      comms: [realClient, draftForSamePerson],
      cards: [makeCard({ id: 'card-draft', kind: 'outbound_draft', threadId: 'thread-1' })],
    });
    expect(computeRailBadges(snap, 'all').comms.count).toBe(1);
  });

  it('counts a person once who waits on two channels, and people the rows leave out', () => {
    const [mail, chat] = ['Email', 'WhatsApp'].map((channel) =>
      makeComms({ id: `dana-${channel}`, contact: 'Dana Reyes', channel })
    );
    expect(computeRailBadges(makeSnapshot({ comms: [mail!, chat!] }), 'all').comms.count).toBe(1);
    // The rows are limited, the list of people is not
    const people = groupCommsPeople([mail!, chat!, realClient, realTeammate]);
    const snap = makeSnapshot({ comms: [realClient], people });
    expect(computeRailBadges(snap, 'all').comms.count).toBe(3);
    expect(computeRailBadges(snap, 'ws-alpha').comms.count).toBe(2);
    expect(computeRailBadges(snap, 'ws-none').comms.count).toBe(0);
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

  it('explains the Needs you badge count on hover', () => {
    expect(needsYouBadgeTip(0)).toBeUndefined();
    expect(needsYouBadgeTip(1)).toBe('1 needs you by today');
    expect(needsYouBadgeTip(5)).toBe('5 need you by today');
  });
});
