import { describe, expect, it } from 'vitest';
import {
  compareWhenPoints,
  computeRailBadges,
  formatDueChip,
  formatNextNeededLine,
  formatWhenChip,
  groupOpenCards,
  isNeededTodayOrOverdue,
  msUntilNextMidnight,
  neededTogether,
  neededWords,
  sortOpenCards,
  whenCardNeeded,
  whenHeadingOf,
  whenItemNeeded,
  whenQuestionsNeeded,
  whenWordsInSentence,
  type DashboardSnapshot,
  type InboxCard,
  type Needed,
  type NeedsOperatorItem,
} from '../index.js';

const needed = (patch: Partial<Needed> & Pick<Needed, 'day'>): Needed => ({
  at: null,
  is: 'by',
  quote: 'Tuesday',
  messageId: 'msg-1',
  saidBy: 'person',
  ...patch,
});

const item = (patch: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ask: 'Approve the change?',
  defaultAction: '',
  reversible: false,
  deadlinePkt: null,
  ...patch,
});

const card = (patch: Partial<InboxCard> = {}): InboxCard => ({
  id: 'c-1',
  fingerprint: 'fp-1',
  kind: 'decision',
  workspace: 'alpha',
  priority: 'normal',
  basePriority: 'normal',
  score: 50,
  status: 'open',
  title: 'Release plan',
  summary: 'Approve the rollout',
  body: '',
  recommendedDefault: null,
  defaultDeadlinePkt: null,
  dueAt: null,
  reversibleDefault: false,
  items: [item()],
  threadId: null,
  threadTitle: null,
  threadLink: null,
  sourceRef: null,
  sender: null,
  channel: null,
  buriedTurns: 0,
  askCreatedAt: '2026-12-24T08:00:00.000Z',
  snoozedUntil: null,
  resolvedAt: null,
  resolutionNote: null,
  appliedRuleIds: [],
  metadata: {},
  updatedAt: '2026-12-24T08:00:00.000Z',
  ...patch,
});

const snapshot = (cards: InboxCard[]): DashboardSnapshot => ({
  syncedAt: '2026-12-24T12:00:00.000Z',
  hostName: 'host',
  tailscaleUrl: '',
  workspaces: [{ id: 'alpha', label: 'Alpha' }],
  counts: {
    needsYou: cards.length,
    urgent: 0,
    buried: 0,
    brokenHealth: 0,
    healthIssues: 0,
    pendingDrafts: 0,
    dueTrackerMe: 0,
    waitingOnOthers: 0,
  },
  cards,
  workstreams: [],
  projects: [],
  comms: [],
  health: [],
  subscriptions: [],
  trackers: [],
  rules: [],
  recentAudit: [],
  pushStatus: { enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 23, end: 7 } },
  voiceStatus: { available: false, model: '' },
});

describe('when-needed schedule rules', () => {
  it('converts an ask at 10:00 in Karachi to 08:00 in Istanbul and shifts calendar day across midnight', () => {
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    // 10:00 Asia/Karachi (+05:00) on 29 Dec 2026 is 05:00Z, which is 08:00 in Europe/Istanbul (+03:00).
    const tenKarachi = card({
      id: 'tue-10-pkt',
      items: [item({ needed: needed({ day: '2026-12-29', at: '2026-12-29T05:00:00.000Z' }) })],
    });
    expect(formatDueChip(tenKarachi, now, 'Asia/Karachi').label).toBe('Due Tue 10:00');
    expect(formatDueChip(tenKarachi, now, 'Europe/Istanbul').label).toBe('Due Tue 08:00');
    expect(formatNextNeededLine(tenKarachi, 'Approve the rollout', now, 'Asia/Karachi')).toBe(
      'Nothing needs you today. Next: Tue 29 Dec, 10:00, Approve the rollout.'
    );
    expect(formatNextNeededLine(tenKarachi, 'Approve the rollout', now, 'Europe/Istanbul')).toBe(
      'Nothing needs you today. Next: Tue 29 Dec, 08:00, Approve the rollout.'
    );

    // 01:00 Asia/Karachi on 29 Dec is 20:00Z on 28 Dec, which is 23:00 on Mon 28 Dec in Istanbul!
    const oneAmKarachi = card({
      id: 'after-midnight-pkt',
      items: [item({ needed: needed({ day: '2026-12-29', at: '2026-12-28T20:00:00.000Z' }) })],
    });
    expect(whenCardNeeded(oneAmKarachi, now, 'Asia/Karachi').heading).toEqual({
      id: 'day:2026-12-29',
      kind: 'day',
      label: 'Tue 29 Dec',
      standing: 'later',
    });
    expect(whenCardNeeded(oneAmKarachi, now, 'Europe/Istanbul').heading).toEqual({
      id: 'day:2026-12-28',
      kind: 'day',
      label: 'Mon 28 Dec',
      standing: 'later',
    });
    expect(formatNextNeededLine(oneAmKarachi, 'File the grant', now, 'Europe/Istanbul')).toBe(
      'Nothing needs you today. Next: Mon 28 Dec, 23:00, File the grant.'
    );
  });

  it('advances Tomorrow into Today right after local midnight in the viewer zone', () => {
    const dec25 = card({
      id: 'dec25',
      items: [item({ needed: needed({ day: '2026-12-25', at: null }) })],
    });
    // 23:59 in Asia/Karachi on Dec 24 is 18:59Z; 00:01 in Asia/Karachi on Dec 25 is 19:01Z.
    const beforeMidnightPkt = Date.parse('2026-12-24T18:59:00.000Z');
    const afterMidnightPkt = Date.parse('2026-12-24T19:01:00.000Z');

    expect(whenCardNeeded(dec25, beforeMidnightPkt, 'Asia/Karachi').heading.id).toBe('tomorrow');
    expect(isNeededTodayOrOverdue(dec25, beforeMidnightPkt, 'Asia/Karachi')).toBe(false);
    expect(computeRailBadges(snapshot([dec25]), 'all', beforeMidnightPkt, 'Asia/Karachi').inbox.count).toBe(0);

    expect(whenCardNeeded(dec25, afterMidnightPkt, 'Asia/Karachi').heading.id).toBe('today');
    expect(isNeededTodayOrOverdue(dec25, afterMidnightPkt, 'Asia/Karachi')).toBe(true);
    expect(computeRailBadges(snapshot([dec25]), 'all', afterMidnightPkt, 'Asia/Karachi').inbox.count).toBe(1);

    // At 19:01Z it is only 22:01 on Dec 24 in Istanbul, so Dec 25 is still Tomorrow there!
    expect(whenCardNeeded(dec25, afterMidnightPkt, 'Europe/Istanbul').heading.id).toBe('tomorrow');
    expect(computeRailBadges(snapshot([dec25]), 'all', afterMidnightPkt, 'Europe/Istanbul').inbox.count).toBe(0);

    // msUntilNextMidnight targets 00:00 local time cleanly.
    const waitMs = msUntilNextMidnight(beforeMidnightPkt, 'Asia/Karachi');
    expect(waitMs).toBeGreaterThanOrEqual(60_000);
    expect(waitMs).toBeLessThanOrEqual(62_000);
  });

  it('never displays 00:00 or 18:00 for a day without a time and never marks today date-only as overdue', () => {
    const lateEvening = Date.parse('2026-12-24T17:30:00.000Z'); // 22:30 PKT
    const neededDayOnly = card({
      id: 'day-only',
      items: [item({ needed: needed({ day: '2026-12-24', at: null }) })],
    });
    const legacyWeekday = card({
      id: 'legacy-weekday',
      items: [item({ deadlinePkt: 'Thursday', deadlineAt: '2026-12-24T13:00:00.000Z' })], // synthesized 18:00 PKT
    });
    const futureDayOnly = card({
      id: 'future-day',
      items: [item({ needed: needed({ day: '2026-12-29', at: null }) })],
    });

    for (const c of [neededDayOnly, legacyWeekday]) {
      const when = whenCardNeeded(c, lateEvening, 'Asia/Karachi');
      expect(when.bucket).toBe('today');
      expect(when.item?.hasTime).toBe(false);
      const chip = formatDueChip(c, lateEvening, 'Asia/Karachi');
      expect(chip.label).toBe('Due Today');
      expect(chip.label).not.toMatch(/00:00|18:00|23:59/);
    }

    const futureChip = formatDueChip(futureDayOnly, lateEvening, 'Asia/Karachi');
    expect(futureChip.label).toBe('Due 29 Dec');
    expect(futureChip.label).not.toMatch(/00:00|18:00/);
    expect(formatNextNeededLine(futureDayOnly, 'Review lease', lateEvening, 'Asia/Karachi')).toBe(
      'Nothing needs you today. Next: Tue 29 Dec, Review lease.'
    );
  });

  it('treats is="from" as ready Today once arrived rather than Overdue, and respects needed over deadlineAt', () => {
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    const readyFrom = card({
      id: 'from-past',
      items: [item({
        deadlinePkt: 'Yesterday',
        deadlineAt: '2026-12-23T09:00:00.000Z',
        needed: needed({ day: '2026-12-23', at: '2026-12-23T09:00:00.000Z', is: 'from' }),
      })],
    });
    expect(whenCardNeeded(readyFrom, now, 'UTC').bucket).toBe('today');
    expect(formatDueChip(readyFrom, now, 'UTC')).toMatchObject({ label: 'Now', tone: 'soon' });

    const movedByPerson = card({
      id: 'moved-to-tue',
      items: [item({
        deadlinePkt: '18:00 PKT',
        deadlineAt: '2026-12-24T13:00:00.000Z',
        needed: needed({ day: '2026-12-29', at: null, is: 'from', saidBy: 'person' }),
      })],
    });
    expect(whenCardNeeded(movedByPerson, now, 'UTC').heading).toEqual({
      id: 'day:2026-12-29',
      kind: 'day',
      label: 'Tue 29 Dec',
      standing: 'later',
    });
    expect(formatDueChip(movedByPerson, now, 'UTC')).toMatchObject({ label: 'From 29 Dec', tone: 'later' });
  });

  it('writes a day in the middle of a line without a capital', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const label = (day: string, at: string | null) => formatDueChip(card({ id: 'from', items: [item({ needed: needed({ day, at, is: 'from' }) })] }), now, 'UTC')?.label;
    expect([label('2026-12-25', null), label('2026-12-25', '2026-12-25T15:00:00.000Z'), label('2026-12-24', '2026-12-24T15:00:00.000Z')])
      .toEqual(['From tomorrow', 'From tomorrow 15:00', 'From today 15:00']);
  });

  it('groups days up to two weeks out individually and switches to month headings from the third week onward', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const mk = (id: string, day: string, at: string | null = null) =>
      card({ id, items: [item({ needed: needed({ day, at }) })] });
    const cards = [
      mk('jan-20', '2027-01-20'),
      mk('jan-07', '2027-01-07'), // +14 days -> third week -> month heading "January"
      mk('jan-06', '2027-01-06'), // +13 days -> still single day "Wed 6 Jan"
      mk('dec-29', '2026-12-29'), // +5 days -> "Tue 29 Dec"
      mk('dec-25', '2026-12-25'), // +1 day -> "Tomorrow"
      mk('dec-24', '2026-12-24'), // 0 days -> "Today"
      mk('dec-22', '2026-12-22'), // -2 days -> "Overdue"
      card({ id: 'offer', kind: 'connector_alert', metadata: { checkId: 'maintenance-plan' }, items: [] }),
    ];
    const sorted = sortOpenCards(cards, now, 'UTC');
    const sections = groupOpenCards(sorted, now, 'UTC');
    expect(sections.map((s) => [s.id, s.label, s.cards.map((c) => c.id)])).toEqual([
      ['overdue', 'Overdue', ['dec-22']],
      ['today', 'Today', ['dec-24']],
      ['tomorrow', 'Tomorrow', ['dec-25']],
      ['day:2026-12-29', 'Tue 29 Dec', ['dec-29']],
      ['day:2027-01-06', 'Wed 6 Jan', ['jan-06']],
      ['month:2027-01', 'January', ['jan-07', 'jan-20']],
      ['no_date', 'No date', ['offer']],
    ]);
  });

  it('classifies undated waiting agents, failed runs and faults under Today, and reviews/offers under No date', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const cases: Array<[string, Partial<InboxCard>, 'today' | 'no_date']> = [
      ['stopped agent decision', { kind: 'decision', items: [item()] }, 'today'],
      ['failed run', { kind: 'failed_run', items: [] }, 'today'],
      ['broken connector fault', { kind: 'connector_alert', metadata: { checkId: 'connector:email' }, items: [] }, 'today'],
      ['sign-in grant', { kind: 'auth_grant', items: [] }, 'today'],
      ['outbound draft', { kind: 'outbound_draft', items: [] }, 'today'],
      ['undated PR review', { kind: 'pr_review', items: [] }, 'no_date'],
      ['review that a stopped agent asks for', { kind: 'pr_review', threadId: 't1', metadata: { closingState: 'NEEDS YOU' }, items: [item()] }, 'today'],
      ['merge that a failed agent asks for', { kind: 'pr_review', threadId: 't1', metadata: { closingState: 'FAILED' }, items: [item()] }, 'today'],
      ['review of a thread without a last word', { kind: 'pr_review', threadId: 't1', items: [item()] }, 'today'],
      ['review that an agent mentions and goes on', { kind: 'pr_review', threadId: 't1', metadata: { closingState: 'RUNNING' }, items: [item()] }, 'no_date'],
      ['review that an agent leaves when it is done', { kind: 'pr_review', threadId: 't1', metadata: { closingState: 'DONE' }, items: [item()] }, 'no_date'],
      ['undated linked item', { kind: 'linked_item', items: [] }, 'no_date'],
      ['maintenance offer', { kind: 'connector_alert', metadata: { checkId: 'maintenance-plan' }, items: [] }, 'no_date'],
      ['report with needsYou false', { kind: 'decision', askReading: { id: 'r1', title: 'Done', needsYou: false, by: 'p', at: '2026-12-24T08:00:00Z' }, items: [item()] }, 'no_date'],
      ['ask that a plan read as one that waits for nobody', { kind: 'decision', askMessageId: 'ask-1', metadata: { askRead: { askMessageId: 'ask-1', needsYou: false, needed: {} } }, items: [item()] }, 'no_date'],
      ['newer ask than the one that a plan read', { kind: 'decision', askMessageId: 'ask-2', metadata: { askRead: { askMessageId: 'ask-1', needsYou: false, needed: {} } }, items: [item()] }, 'today'],
      ['offer-only reading items', {
        kind: 'decision',
        items: [item({
          reading: {
            kind: 'offer', number: null, oneOfSeveral: false, about: '', quote: 'Want me to tidy?',
            open: false, answers: [], default: null, brings: [], missing: null, priority: 'low',
          },
        })],
      }, 'no_date'],
      ['urgent PR review still needs you today', { kind: 'pr_review', priority: 'urgent', items: [] }, 'today'],
    ];

    for (const [label, patch, expected] of cases) {
      expect(whenCardNeeded(card(patch), now, 'UTC').bucket, label).toBe(expected);
    }
  });

  it('places the card of a tool where its agent needs the person, when that comes first', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const at = (patch: Partial<InboxCard>, ask?: Partial<InboxCard>) => {
      const { heading, countsToday } = whenCardNeeded(card({
        items: [], threadId: 't1', request: { words: 'Read it', state: ask ? 'asks' : 'working', ask: ask && card({ threadId: 't1', ...ask }) } as InboxCard['request'], ...patch,
      }), now, 'UTC');
      return [heading.label, countsToday];
    };
    const later = { items: [item({ deadlineAt: '2026-12-29T10:00:00.000Z' })] };
    expect(at({ kind: 'linked_item' })).toEqual(['No date', false]);
    expect(at({ kind: 'linked_item' }, {})).toEqual(['Today', true]);
    expect(at({ kind: 'linked_item' }, later)).toEqual(['Tue 29 Dec', false]);
    expect(at({ kind: 'tracker_triage', dueAt: '2026-12-23T12:00:00.000Z' }, later)).toEqual(['Overdue', true]);
  });

  it('places a multi-item card under its earliest unanswered item and moves it when that item is answered', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const multi = card({
      id: 'multi',
      askMessageId: 'ask-1',
      items: [
        item({ ask: 'Confirm tomorrow slot', needed: needed({ day: '2026-12-25', at: '2026-12-25T10:00:00Z' }) }),
        item({ ask: 'Approve next week release', needed: needed({ day: '2026-12-29', at: null }) }),
      ],
    });
    expect(whenCardNeeded(multi, now, 'UTC').heading.id).toBe('tomorrow');
    expect(whenItemNeeded(multi.items[0], now, 'UTC')?.heading.id).toBe('tomorrow');
    expect(whenItemNeeded(multi.items[1], now, 'UTC')?.heading.id).toBe('day:2026-12-29');
    expect(formatWhenChip(whenItemNeeded(multi.items[1], now, 'UTC'), now, 'UTC').label).toBe('Due 29 Dec');

    multi.metadata = { answeredDecisions: { askMessageId: 'ask-1', items: { 0: { choice: 'approve' } } } };
    expect(whenCardNeeded(multi, now, 'UTC').heading.id).toBe('day:2026-12-29');

    multi.metadata = { answeredDecisions: { askMessageId: 'ask-1', items: { 0: { choice: 'approve' }, 1: { choice: 'approve' } } } };
    expect(whenCardNeeded(multi, now, 'UTC').heading.id).toBe('today');
  });

  it('keeps a card under Today while one of its open items has no day, also when another was moved to a later one', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const moved = item({ ask: 'File the grant', needed: needed({ day: '2026-12-29' }) });
    const three = card({ askMessageId: 'ask-1', items: [item({ ask: 'Pick a colour' }), moved, item({ ask: 'Name the folder' })] });
    const at = (one: InboxCard) => {
      const when = whenCardNeeded(one, now, 'UTC');
      return [when.heading.id, when.countsToday, formatDueChip(one, now, 'UTC').label];
    };
    expect(at(three)).toEqual(['today', true, 'No deadline']);
    expect(whenItemNeeded(three.items[1], now, 'UTC')?.heading.id).toBe('day:2026-12-29');
    three.metadata = { answeredDecisions: { askMessageId: 'ask-1', items: { 0: { choice: 'default' } } } };
    expect(at(three)[0]).toBe('today');
    three.metadata = { answeredDecisions: { askMessageId: 'ask-1', items: { 0: { choice: 'default' }, 2: { choice: 'default' } } } };
    expect(at(three)).toEqual(['day:2026-12-29', false, 'Due 29 Dec']);

    const by30 = item({ deadlinePkt: '2026-12-30', deadlineAt: '2026-12-30T13:00:00Z' });
    expect(at(card({ items: [by30, item()] }))[0]).toBe('today');
    // What is overdue stays so, and a time of the card alone goes for all its items.
    expect(at(card({ items: [item({ needed: needed({ day: '2026-12-22' }) }), item()] }))[0]).toBe('overdue');
    expect(at(card({ dueAt: '2026-12-30T13:00:00Z', defaultDeadlinePkt: '2026-12-30', items: [item(), item()] }))[0]).toBe('day:2026-12-30');
    // An offer beside it holds nobody up, and neither does a card that only lists something.
    const offer = item({
      reading: {
        kind: 'offer', number: null, oneOfSeveral: false, about: '', quote: 'Want me to tidy?',
        open: false, answers: [], default: null, brings: [], missing: null, priority: 'low',
      },
    });
    expect(at(card({ items: [moved, offer] }))[0]).toBe('day:2026-12-29');
    expect(at(card({ kind: 'pr_review', items: [moved, item()] }))[0]).toBe('day:2026-12-29');
  });

  it('names the open question that puts a card under its day', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const colour = item({ ask: 'Pick a colour' });
    const grant = item({ ask: 'File the grant', needed: needed({ day: '2026-12-29' }) });
    const rent = item({ ask: 'Pay the rent', needed: needed({ day: '2026-12-22' }) });
    const first = (patch: Partial<InboxCard>) => whenCardNeeded(card(patch), now, 'UTC').ask?.ask ?? null;
    expect([[grant, rent], [grant, colour], [colour, rent], [colour, item()], []].map((items) => first({ items })))
      .toEqual(['Pay the rent', 'Pick a colour', 'Pay the rent', 'Pick a colour', null]);
    // One that is answered no longer counts, and a date of the whole card belongs to the first one that is left.
    const answered = { askMessageId: 'ask-1', metadata: { answeredDecisions: { askMessageId: 'ask-1', items: { 0: { choice: 'default' } } } } };
    expect(first({ ...answered, items: [rent, grant] })).toBe('File the grant');
    expect(first({ ...answered, items: [colour, item()], dueAt: '2026-12-30T13:00:00Z', defaultDeadlinePkt: '2026-12-30' })).toBe('Approve the change?');
  });

  it('says of each open question when it needs the person, and of the card where that has the date', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const lease = item({ ask: 'Sign the lease', needed: needed({ day: '2026-11-24' }) });
    const grant = item({ ask: 'File the grant', needed: needed({ day: '2026-12-29' }) });
    const colour = item({ ask: 'Pick a colour' });
    const said = (patch: Partial<InboxCard>) => whenQuestionsNeeded(card(patch), now, 'UTC').map(({ ask, heading }) => [ask?.ask ?? null, heading.id]);
    expect(said({ items: [lease, grant, colour] })).toEqual([['Sign the lease', 'overdue'], ['File the grant', 'day:2026-12-29'], ['Pick a colour', 'today']]);
    // Answered ones are gone, by their place in the list
    expect(said({ items: [lease, grant, colour], askMessageId: 'ask-1', metadata: { answeredDecisions: { askMessageId: 'ask-1', items: { 1: 'yes' } } } })).toEqual([['Sign the lease', 'overdue'], ['Pick a colour', 'today']]);
    // An offer holds nobody up, and neither does a question of an agent that goes on
    expect(said({ items: [grant, item({ ask: 'Shall I tidy up too?', reading: { kind: 'offer' } as NeedsOperatorItem['reading'] })] })).toEqual([['File the grant', 'day:2026-12-29']]);
    expect(said({ items: [grant, colour], kind: 'pr_review' })).toEqual([['File the grant', 'day:2026-12-29']]);
    expect(said({ items: [colour, item({ ask: 'Pick a size' })], dueAt: '2026-12-25T10:00:00.000Z' })).toEqual([['Pick a colour', 'tomorrow']]);
    expect(said({ items: [] })).toEqual([[null, 'today']]);
  });

  it('has a failed run under No date while its agent goes on by itself, and under Today once it did not', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z');
    const run = card({ kind: 'failed_run', items: [], metadata: { failure: { goesOn: true, limitEndsAt: '2026-12-24T10:00:00Z' } } });
    expect([whenCardNeeded(run, now, 'UTC').heading.id, isNeededTodayOrOverdue(run, now, 'UTC')]).toEqual(['no_date', false]);
    expect(whenCardNeeded(run, now + 3 * 3_600_000, 'UTC').heading.id).toBe('today');
  });

  it('supports plain WhenPoint helpers for non-card rows such as Workstreams nextNeeded', () => {
    const now = Date.parse('2026-12-24T09:00:00.000Z'); // 14:00 PKT, 12:00 Istanbul
    const overdue = { day: '2026-12-23', at: null };
    const todayTimed = { day: '2026-12-24', at: '2026-12-24T11:00:00.000Z' }; // 14:00 Istanbul
    const todayNow = { day: null, at: null, now: true };
    const tomorrow = { day: '2026-12-25', at: null };
    const tuesdayTimed = { day: '2026-12-29', at: '2026-12-29T05:00:00.000Z' }; // 08:00 Istanbul
    const tuesdayDay = { day: '2026-12-29', at: null };
    const january = { day: '2027-01-12', at: null };
    const undated = { day: null, at: null };

    expect(whenHeadingOf(overdue, now, 'Europe/Istanbul')).toEqual({ id: 'overdue', kind: 'overdue', label: 'Overdue', standing: 'overdue' });
    expect(whenHeadingOf(todayTimed, now, 'Europe/Istanbul')).toEqual({ id: 'today', kind: 'today', label: 'Today', standing: 'today' });
    expect(whenHeadingOf(todayNow, now, 'Europe/Istanbul')).toEqual({ id: 'today', kind: 'today', label: 'Today', standing: 'today' });
    expect(whenHeadingOf(tomorrow, now, 'Europe/Istanbul')).toEqual({ id: 'tomorrow', kind: 'tomorrow', label: 'Tomorrow', standing: 'later' });
    expect(whenHeadingOf(tuesdayTimed, now, 'Europe/Istanbul')).toEqual({ id: 'day:2026-12-29', kind: 'day', label: 'Tue 29 Dec', standing: 'later' });
    expect(whenHeadingOf(january, now, 'Europe/Istanbul')).toEqual({ id: 'month:2027-01', kind: 'month', label: 'January', standing: 'later' });
    expect(whenHeadingOf(undated, now, 'Europe/Istanbul')).toEqual({ id: 'no_date', kind: 'no_date', label: 'No date', standing: 'no_date' });

    const ordered = [undated, january, tuesdayDay, tuesdayTimed, tomorrow, todayNow, todayTimed, overdue]
      .sort((a, b) => compareWhenPoints(a, b, now, 'Europe/Istanbul'));
    // Only the first can be named there, and whoever stands still now cannot wait behind an hour that is still to come
    expect(ordered).toEqual([overdue, todayNow, todayTimed, tomorrow, tuesdayTimed, tuesdayDay, january, undated]);

    expect(whenWordsInSentence(todayTimed, now, 'Europe/Istanbul')).toBe('today, 14:00');
    expect(whenWordsInSentence(todayNow, now, 'Europe/Istanbul')).toBe('today');
    expect(whenWordsInSentence(tomorrow, now, 'Europe/Istanbul')).toBe('tomorrow');
    expect(whenWordsInSentence(tuesdayTimed, now, 'Europe/Istanbul')).toBe('Tue 29 Dec, 08:00');
    expect(whenWordsInSentence(tuesdayDay, now, 'Europe/Istanbul')).toBe('Tue 29 Dec');
    expect(whenWordsInSentence(undated, now, 'Europe/Istanbul')).toBe('');
  });

  it('says in an alert when a card is needed, and since when for one from before', () => {
    const now = Date.parse('2026-12-29T09:00:00.000Z');
    const words = (...days: (Needed | null)[]) => neededWords(card({ items: days.map((day) => item({ needed: day })) }), now, 'Europe/Istanbul');
    expect(words(needed({ day: '2026-12-29' }))).toBe('Needed today');
    // The clock of Istanbul is three hours ahead, so for 22:00 UTC of the day before the day is today there.
    expect(words(needed({ day: '2026-12-29', at: '2026-12-28T22:00:00.000Z' }))).toBe('Needed today, 01:00');
    expect(words(needed({ day: '2026-12-31' }), needed({ day: '2026-12-29', at: '2026-12-29T17:00:00.000Z', is: 'from' }))).toBe('Needed today, 20:00');
    expect(words(needed({ day: '2026-12-28' }))).toBe('Needed since Mon 28 Dec');
    // The evening before an early deadline, which is 07:05 where the person is.
    expect(words(needed({ day: '2026-12-30', at: '2026-12-30T04:05:00.000Z' }))).toBe('Needed tomorrow by 07:05');
    // Noon in Istanbul is 09:00 UTC.
    const [before, today, early, late] = ['2026-12-28T06:00', '2026-12-29T15:00', '2026-12-30T08:59', '2026-12-30T09:00']
      .map((at) => card({ items: [item({ needed: needed({ day: at.slice(0, 10), at: `${at}:00.000Z` }) })] }));
    expect([[today, today], [early, early], [early, late], [today, early], [before, today]].map((cards) => neededTogether(cards, now, 'Europe/Istanbul')))
      .toEqual(['today', 'by tomorrow morning', 'by tomorrow', '', '']);
    expect(words(needed({ day: '2026-12-28', at: '2026-12-28T11:00:00.000Z', is: 'from' }))).toBe('Needed since Mon 28 Dec, 14:00');
    expect(words(null)).toBe('');
  });
});
