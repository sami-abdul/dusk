import { describe, expect, it } from 'vitest';
import { NOW, ago, group, need, question, row } from '@/lib/__tests__/work-builders';
import { asksInOrder, countWords, needBeside, needsBeside, putOffIn, waitingIn, waitingOf, withKept } from '../asks';

const ids = (cards: readonly { id: string }[]) => cards.map(({ id }) => id);

it('takes the questions of a workstream from the cards that the page holds, so one that is dealt with is gone at once', () => {
  const cards = [question('a', 'One'), question('b', 'Two', { status: 'done' }), question('c', 'Three', { status: 'snoozed' }), question('d', 'Four'), question('e', 'Five')];
  expect(ids(waitingOf(['d', 'c', 'b', 'a', 'gone'], cards))).toEqual(['a', 'd']);
  expect(waitingOf([], cards)).toEqual([]);
});

it('keeps one that words closed while the person is at it, also once the list of the workstream has it no more', () => {
  const cards = [question('a', 'One'), question('b', 'Two'), question('c', 'Three', { status: 'done' }), question('d', 'Elsewhere')];
  const now = waitingOf(['a'], cards);
  expect(ids(withKept(now, new Set(['a', 'b', 'c']), cards, () => true))).toEqual(['a', 'b']);
  // One that moved to another workstream, and that nobody is at, goes at once
  expect(withKept(now, new Set(['a', 'b', 'c']), cards, () => false)).toBe(now);
});

it('gathers for a group what waits in its workstreams and in none of them, and nothing that belongs elsewhere', () => {
  const workstreams = [row('shop', 'north', { askCards: ['shop-1'] }), row('site', 'harbor', { askCards: ['site-1'] })];
  const cards = [
    // The workstream says where a card stands, also when its own group is another one
    question('shop-1', 'In the shop', { groupId: 'harbor' }), question('site-1', 'On the site', { groupId: 'north' }),
    question('loose', 'In no workstream'), question('late', 'Answered', { status: 'done' }), question('nowhere', 'In no group', { groupId: null }),
    question('tasks', 'Two tasks are late', { kind: 'tracker_triage', groupId: 'north' }),
    question('disk', 'The disk is full', { source: 'health', metadata: { host: 'studio' } }),
  ];
  const inGroups = (...askCards: string[][]) => ['north', 'harbor'].map((id, at) => group(id, id, { askCards: askCards[at] }));
  const waits = (groups = inGroups([], [])) => groups.map((one) => ids(waitingIn(one, { groups, workstreams }, cards)));
  // The server has not said yet where the loose one stands
  expect(waits()).toEqual([['shop-1', 'loose'], ['site-1']]);
  // It says so also of one that has no group, and of one that its own group would not have
  expect(waits(inGroups(['nowhere'], ['loose', 'late']))).toEqual([['shop-1', 'nowhere'], ['site-1', 'loose']]);
  // A server of before says it of none
  expect(waits([{ id: 'north' }, { id: 'harbor' }] as ReturnType<typeof inGroups>)).toEqual([['shop-1', 'loose'], ['site-1']]);
});

it('takes the card of due tasks for the question of the agent that works on them, as it stands in there', () => {
  const its = question('question', 'Which of the two?', { groupId: 'north' });
  const cards = [question('tasks', 'Two tasks are late', { kind: 'tracker_triage', groupId: null, request: {
    words: 'Close them', askedAt: ago(5), press: 'press', messageId: 'message', machine: 'Laptop', project: 'website', state: 'asks', ask: its,
  } })];
  expect(ids(waitingOf(['question'], cards))).toEqual(['tasks']);
  const waits = (its: string[], own: string[] = []) => ids(waitingIn({ id: 'north' }, { groups: [group('north', 'North', { askCards: own })], workstreams: [row('shop', 'north', { askCards: its })] }, cards));
  expect([waits(['question']), waits([], ['question']), waits([])]).toEqual([['tasks'], ['tasks'], []]);
  // So the row needs no second line for what that card asks, and names it once the card is put off
  const beside = (shown: typeof cards, held = cards) => needBeside(need('Which of the two?', { card: 'question' }), shown, held)?.what ?? null;
  expect([beside(cards), beside([]), beside([], [{ ...cards[0], status: 'snoozed' }])]).toEqual([null, null, 'Which of the two?']);
});

it('stands in the order of Needs you, with the newest question of a thread first and its older ones right after', () => {
  const cards = [
    question('old', 'Asked first', { threadId: 'one', askCreatedAt: ago(9), priority: 'high', score: 80 }),
    question('low', 'Not so important', { priority: 'low', score: 20 }),
    question('new', 'Asked again', { threadId: 'one', askCreatedAt: ago(1) }),
    question('urgent', 'Now', { priority: 'urgent', score: 110 }),
    question('alone', 'Of no thread', { threadId: null }), question('alone-too', 'Of no thread either', { threadId: null, askCreatedAt: ago(2) }),
  ];
  const order = ids(asksInOrder(cards, NOW));
  expect(order[0]).toBe('urgent');
  expect(order.slice(1, 3)).toEqual(['new', 'old']);
  expect([...order].sort()).toEqual(ids(cards).sort());
});

it('says beside the questions what the person is needed for next, unless one of them says it or was dealt with just now', () => {
  const cards = [question('open', 'One'), question('answered', 'Two', { status: 'done' }), question('later', 'Three', { status: 'snoozed', snoozedUntil: '2026-12-28T04:00:00.000Z' })];
  const beside = (card: string | null, shown = [cards[0]]) => needBeside(need('It', { card }), shown, cards)?.what ?? null;
  // A review or a task has no card
  expect([beside(null), beside('open'), beside('answered'), beside('later')]).toEqual(['It', null, null, 'It']);
  // One that was put off speaks for itself once it stands among them, and one that the page does not hold stays
  expect([beside('later', [cards[0], cards[2]]), beside('unknown'), needBeside(null, [], cards)]).toEqual([null, 'It', null]);
  // Both that a row names, each for itself
  const both = needsBeside({ nextNeeded: need('It', { card: 'open' }), thenNeeded: [need('The grant', { day: '2026-12-29' }), need('The bank', { day: '2026-12-30' })] }, [cards[0]], cards);
  expect(both.map(({ what }) => what)).toEqual(['The grant']);
  // And each question that they put off, however much comes before it. The others that come later are not for now
  const late = { nextNeeded: need('The bill', { day: '2026-12-20' }), thenNeeded: [need('The bank', { day: '2026-12-24' }), need('The grant', { day: '2026-12-26' }), need('Three', { card: 'later', day: '2026-12-28' }), need('One', { card: 'open', day: '2026-12-29' })] };
  expect(needsBeside(late, [cards[0]], cards).map(({ what }) => what)).toEqual(['The bill', 'The bank', 'Three']);
  // A second question for the same time takes the place of nothing, and two questions of one card have one line
  const monday = { day: '2026-12-28', card: 'later' };
  const same = { nextNeeded: need('One', { card: 'open', day: '2026-12-28' }), thenNeeded: [need('Three', monday), need('And four', monday), need('The grant', { day: '2026-12-30' }), need('The bank', { day: '2026-12-31' })] };
  expect(needsBeside(same, [cards[0]], cards).map(({ what }) => what)).toEqual(['Three', 'The grant']);
  expect(ids(asksInOrder([cards[2], question('low', 'Four', { priority: 'low' }), cards[0]], NOW))).toEqual(['open', 'low', 'later']);
});

it('shows a question that was put off once it was asked for, until it is answered or put off anew', () => {
  const [monday, tuesday] = ['2026-12-28T04:00:00.000Z', '2026-12-29T04:00:00.000Z'];
  const shown = (more: Parameters<typeof question>[2]) => putOffIn([question('later', 'Three', more)], { id: 'later', until: monday }) !== undefined;
  expect([shown({ status: 'snoozed', snoozedUntil: monday }), shown({ status: 'open' })]).toEqual([true, true]);
  expect([shown({ status: 'snoozed', snoozedUntil: tuesday }), shown({ status: 'done' })]).toEqual([false, false]);
  // Once it was open again, the hour that it had before means nothing any more
  const again = (until: string | null, more: Parameters<typeof question>[2]) => putOffIn([question('later', 'Three', more)], { id: 'later', until, reopened: true }) !== undefined;
  expect([again(monday, { status: 'open' }), again(monday, { status: 'snoozed', snoozedUntil: monday }), again(null, { status: 'snoozed' })]).toEqual([true, false, false]);
});

describe('which of them is open', () => {
  const [a, b, c] = [question('a', 'One'), question('b', 'Two'), question('c', 'Three')];
  const seen = new Set(['a', 'b', 'c']);

  it('counts on as they are dealt with, and says nothing while there is only one', () => {
    expect(countWords(a, [a, b, c], new Set(), [a, b, c])).toBe('1 of 3');
    expect(countWords(b, [b, c], seen, [{ ...a, status: 'done', resolutionNote: 'answered_in_dusk' }, b, c])).toBe('2 of 3');
    expect(countWords(c, [c], seen, [{ ...a, status: 'done', resolutionNote: null }, { ...b, status: 'hidden' }, c])).toBe('3 of 3');
    expect(countWords(a, [a], new Set(['a']), [a])).toBeNull();
  });

  it('does not count one whose agent went on without an answer', () => {
    expect(countWords(b, [b, c], seen, [{ ...a, status: 'done', resolutionNote: 'superseded_in_t3' }, b, c])).toBe('1 of 2');
  });
});
