import { describe, expect, it } from 'vitest';
import { computeRailBadges, groupOpenCards, openPlacesOf, rowKey, rowsOfCard, sortOpenCards, whenCardNeeded } from '../index.js';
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

it('has each open question of any card in one row, with one row for a heading and the same number at Needs you', () => {
  let seed = 7;
  const upTo = (count: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % count;
  const pick = <One,>(from: readonly One[]): One => from[upTo(from.length)];
  const day = (days: number) => new Date(NOW + days * 86_400_000).toISOString().slice(0, 10);
  const any = (_: unknown, place: number) => {
    const when = upTo(8);
    const on = day(pick([-3, -1, 0, 0, 1, 2, 9, 30, 45]));
    return item(`Question ${place}`, undefined, {
      ...(when < 3 && { needed: { day: on, at: upTo(2) ? `${on}T${pick(['02', '09', '12', '20'])}:00:00.000Z` : null, is: pick(['by', 'from']), quote: '', messageId: null, saidBy: 'agent' } }),
      ...(when === 3 && { deadlinePkt: 'Now' }),
      ...(when === 4 && { deadlineAt: `${day(pick([-1, 0, 1, 3]))}T12:00:00.000Z` }),
      ...(!upTo(4) && { reading: { kind: pick(['offer', 'ask', 'do']) } }),
    } as Partial<NeedsOperatorItem>);
  };
  const sorted = (places: number[]) => [...places].sort((a, b) => a - b);
  for (let n = 0; n < 1500; n++) {
    const items = Array.from({ length: 1 + upTo(6) }, any);
    const metadata = { closingState: pick(['RUNNING', 'NEEDS YOU']), ...answered(...items.flatMap((_, place) => (upTo(4) ? [] : [place]))) };
    const one = card(items, { kind: pick(['decision', 'decision', 'auth_grant', 'failed_run', 'pr_review']), dueAt: pick([null, '2026-12-23T00:00:00Z']), metadata });
    const all = rowsOfCard(one, NOW, 'UTC');
    const about = JSON.stringify(one);
    expect(sorted(all.flatMap((row) => openPlacesOf(row))), about).toEqual(openPlacesOf(one));
    expect(new Set(all.map(rowKey)).size, about).toBe(all.length);
    expect(new Set(all.map((row) => whenCardNeeded(row, NOW, 'UTC').heading.id)).size, about).toBe(all.length);
    if (all.length > 1) {
      expect(sorted(all.flatMap(({ part }) => part!.shows)), about).toEqual(items.map((_, place) => place));
      expect(all.every(({ part }) => part!.shows.includes(part!.first)), about).toBe(true);
    }
    const now = groupOpenCards(sortOpenCards(all, NOW, 'UTC'), NOW, 'UTC').filter(({ kind }) => kind === 'overdue' || kind === 'today').flatMap(({ cards }) => cards);
    const counted = computeRailBadges({ cards: [one], workstreams: [], comms: [], health: [], subscriptions: [], trackers: [] } as unknown as DashboardSnapshot, 'all', NOW, 'UTC');
    expect(counted.inbox?.count ?? 0, about).toBe(now.length);
  }
});
