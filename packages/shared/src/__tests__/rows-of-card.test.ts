import { describe, expect, it } from 'vitest';
import { computeRailBadges, groupOpenCards, rowKey, rowsOfCard, sortOpenCards, whenCardNeeded } from '../index.js';
import type { DashboardSnapshot, InboxCard, NeedsOperatorItem } from '../index.js';

const NOW = Date.parse('2026-12-24T09:00:00.000Z');
const item = (ask: string, day?: string, patch: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({
  ask, defaultAction: '', reversible: false, deadlinePkt: null,
  ...(day && { needed: { day, at: null, is: 'by', quote: day, messageId: 'm1', saidBy: 'agent' } }), ...patch,
} as NeedsOperatorItem);
const offer = (ask: string) => item(ask, undefined, { reading: { kind: 'offer' } as NeedsOperatorItem['reading'] });
const card = (items: NeedsOperatorItem[], patch: Partial<InboxCard> = {}): InboxCard => ({
  id: 'c-1', kind: 'decision', workspace: 'alpha', priority: 'normal', status: 'open', title: 'Poster', summary: 'Poster', body: '', dueAt: null,
  defaultDeadlinePkt: null, askMessageId: 'ask-1', items, threadId: 't-1', askCreatedAt: '2026-12-24T08:00:00.000Z', metadata: {}, ...patch,
} as InboxCard);
const answered = (...places: number[]) =>
  ({ answeredDecisions: { askMessageId: 'ask-1', items: Object.fromEntries(places.map((place) => [place, { choice: 'default' }])) } });

/** Each row as its name, its heading and the questions it shows. */
const rows = (one: InboxCard, now = NOW) =>
  rowsOfCard(one, now, 'UTC').map((row) => [rowKey(row), whenCardNeeded(row, now, 'UTC').heading.id, row.part ? row.part.shows.join() : 'all']);

describe('the rows of a card', () => {
  const [colour, size, tomorrow, tuesday, late] = [item('Which colour?'), item('Which size?'), item('Book it?', '2026-12-25'), item('Print it?', '2026-12-29'), item('Pay it?', '2026-12-22')];

  it('has one for each day, and one for all that waits now', () => {
    expect(rows(card([tomorrow, tuesday]))).toEqual([['c-1', 'tomorrow', '0'], ['c-1~1', 'day:2026-12-29', '1']]);
    expect(rows(card([tuesday, colour, size]))).toEqual([['c-1~1', 'today', '1,2'], ['c-1', 'day:2026-12-29', '0']]);
    expect(rows(card([colour, late, tuesday]))).toEqual([['c-1~1', 'overdue', '1'], ['c-1', 'today', '0'], ['c-1~2', 'day:2026-12-29', '2']]);
  });

  it('has one for two questions of a day, and leaves such a card as it is', () => {
    const one = card([tomorrow, item('Send it?', '2026-12-25')]);
    expect(rowsOfCard(one, NOW, 'UTC')).toEqual([one]);
    expect(rowsOfCard(one, NOW, 'UTC')[0]).toBe(one);
    // A day of the card alone is for all its questions.
    const whole = card([colour, size], { dueAt: '2026-12-29T10:00:00.000Z' });
    expect(rowsOfCard(whole, NOW, 'UTC')[0]).toBe(whole);
  });

  it('puts an offer under No date, and with it what an agent asks in passing', () => {
    expect(rows(card([colour, offer('Shall I tidy up?'), tuesday]))).toEqual([['c-1', 'today', '0'], ['c-1~2', 'day:2026-12-29', '2'], ['c-1~1', 'no_date', '1']]);
    const nobodyWaits = { askRead: { askMessageId: 'ask-1', needsYou: false } };
    expect(rows(card([colour, tuesday], { metadata: nobodyWaits })).map(([, heading]) => heading)).toEqual(['day:2026-12-29', 'no_date']);
  });

  it('keeps the name of a row while a question beside it is answered, and shows each question once', () => {
    const three = (...places: number[]) => rows(card([colour, size, tuesday], { metadata: answered(...places) }));
    expect(three()).toEqual([['c-1', 'today', '0,1'], ['c-1~2', 'day:2026-12-29', '2']]);
    expect(three(0)).toEqual(three());
    // The answered ones stand with what is left.
    expect(three(0, 1)).toEqual([['c-1~2', 'day:2026-12-29', '0,1,2']]);
    expect(rows(card([colour, tomorrow, tuesday], { metadata: answered(0) }))).toEqual([['c-1~1', 'tomorrow', '0,1'], ['c-1~2', 'day:2026-12-29', '2']]);
    expect(three(0, 1, 2)).toEqual([['c-1', 'today', 'all']]);
  });

  it('moves a question to its new day, and joins rows once their day is the same', () => {
    expect(rows(card([colour, item('Which size?', '2026-12-29'), tuesday]))).toEqual([['c-1', 'today', '0'], ['c-1~1', 'day:2026-12-29', '1,2']]);
    expect(rows(card([colour, tomorrow]), Date.parse('2026-12-25T09:00:00.000Z'))).toEqual([['c-1', 'today', 'all']]);
  });

  it('has one row for a card that is about one thing, or that is not open', () => {
    const days = [colour, tuesday];
    for (const patch of [
      { kind: 'pr_review' }, { kind: 'tracker_triage' }, { kind: 'linked_item' }, { kind: 'failed_run' }, { kind: 'outbound_draft' }, { kind: 'connector_alert' },
      { source: 'health' }, { status: 'snoozed' }, { status: 'done' }, { request: { ask: card(days) } },
    ] as Partial<InboxCard>[]) expect([patch, rows(card(days, patch)).length]).toEqual([patch, 1]);
    expect(rows(card(days, { kind: 'auth_grant' }))).toHaveLength(2);
  });

  it('counts rows under the headings, and only what is for today at Needs you', () => {
    const cards = [card([colour, tomorrow, tuesday]), card([tomorrow], { id: 'c-2' })];
    const sections = groupOpenCards(sortOpenCards(cards.flatMap((one) => rowsOfCard(one, NOW, 'UTC')), NOW, 'UTC'), NOW, 'UTC');
    expect(sections.map(({ label, cards: there }) => [label, there.map(rowKey)])).toEqual([['Today', ['c-1']], ['Tomorrow', ['c-1~1', 'c-2']], ['Tue 29 Dec', ['c-1~2']]]);
    const snapshot = { cards, workstreams: [], comms: [], health: [], subscriptions: [], trackers: [] } as unknown as DashboardSnapshot;
    expect(computeRailBadges(snapshot, 'all', NOW, 'UTC').inbox.count).toBe(1);
    const both: InboxCard[] = [card([late, colour])];
    expect(computeRailBadges({ ...snapshot, cards: both }, 'all', NOW, 'UTC').inbox.count).toBe(2);
  });
});
