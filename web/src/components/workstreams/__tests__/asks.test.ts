import { describe, expect, it } from 'vitest';
import { NOW, ago, question, row } from '@/lib/__tests__/work-builders';
import { asksInOrder, countWords, waitingIn, waitingOf, withKept } from '../asks';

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
  const streams = [row('shop', 'north', { askCards: ['shop-1'] }), row('site', 'harbor', { askCards: ['site-1'] })];
  const cards = [
    // The workstream says where a card stands, also when its own group is another one
    question('shop-1', 'In the shop', { groupId: 'harbor' }), question('site-1', 'On the site', { groupId: 'north' }),
    question('loose', 'In no workstream'), question('late', 'Answered', { status: 'done' }), question('nowhere', 'In no group', { groupId: null }),
    question('tasks', 'Two tasks are late', { kind: 'tracker_triage', groupId: null, taskGroups: { one: 'north' } }),
    question('disk', 'The disk is full', { source: 'health', metadata: { host: 'studio' } }),
  ];
  expect(ids(waitingIn({ id: 'north' }, streams, cards))).toEqual(['shop-1', 'loose']);
  expect(ids(waitingIn({ id: 'harbor' }, streams, cards))).toEqual(['site-1']);
});

it('takes the card of due tasks for the question of the agent that works on them, as it stands in there', () => {
  const its = question('question', 'Which of the two?', { groupId: 'north' });
  const cards = [question('tasks', 'Two tasks are late', { kind: 'tracker_triage', groupId: null, request: {
    words: 'Close them', askedAt: ago(5), press: 'press', messageId: 'message', machine: 'Laptop', project: 'website', state: 'asks', ask: its,
  } })];
  expect(ids(waitingOf(['question'], cards))).toEqual(['tasks']);
  expect(ids(waitingIn({ id: 'north' }, [row('shop', 'north', { askCards: ['question'] })], cards))).toEqual(['tasks']);
  expect(waitingIn({ id: 'north' }, [row('shop', 'north')], cards)).toEqual([]);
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
