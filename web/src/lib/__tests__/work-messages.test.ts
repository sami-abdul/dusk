import { expect, it } from 'vitest';
import { forBuild, headingsOf, reasonWords, saidBy, saidWhere, waitsOnWords } from '../work-messages';
import { NOW, ago, matter, message, wait } from './work-builders';

it('puts each message under its heading, the newest last, and leaves out a heading with nothing under it', () => {
  const checkout = matter('task:nw-1', 'Checkout in one step', { abouts: ['task:nw-1', 'pull:214'] });
  const [gifts, search] = [matter('pull:209', 'Gift cards'), matter('pull:300', 'Search', { waits: [wait('Mira', 'pull:300')] })];
  const said = [message('c', 'pull:214', 'It is ready', { at: ago(1) }), message('b', 'task:nw-1', 'How far is it?', { at: ago(5) })];
  expect(headingsOf({ messages: said, matters: [checkout, gifts, search] }).map(({ matter: { title }, said }) => [title, said.map(({ id }) => id)]))
    .toEqual([['Checkout in one step', ['b', 'c']], ['Search', []]]);
});

it('says who wrote to whom, over which channel and when', () => {
  expect([
    saidBy({ direction: 'in', person: 'Theo' }), saidBy({ direction: 'out', person: 'Theo' }), saidBy({ direction: 'out', person: null }), saidBy({ direction: 'in', person: null }),
  ]).toEqual(['Theo', 'You to Theo', 'You', 'Somebody']);
  expect(saidWhere({ channel: 'Slack', at: ago(3) }, NOW)).toBe('Slack, 3 hours ago');
  // Nobody knows yet where a reminder without a conversation goes
  expect(saidWhere({ channel: 'Other', at: ago(3) }, NOW)).toBe('3 hours ago');
  expect([reasonWords({ link: 'certain', why: 'Names NW-1' }), reasonWords({ link: 'confirmed', why: 'Both say “gift”' })]).toEqual(['Names NW-1', 'You said so']);
});

it('says who the work waits on and since when', () => {
  const words = (more: Parameters<typeof wait>[2]) => waitsOnWords(wait('Theo', null, more), NOW);
  expect([
    words({ since: ago(72) }), words({ since: null }), words({ kind: 'late', since: '2026-12-22' }), words({ kind: 'due', since: '2026-12-24' }), words({ kind: 'answer', since: ago(24) }),
  ]).toEqual(['Waits on Theo since Monday', 'Waits on Theo', 'Waits on Theo, was due on Tuesday', 'Waits on Theo, due today', 'Waits on Theo since yesterday']);
});

it('keeps a sibling pull and its reviewer out of a build that has the same task', () => {
  const abouts = ['task:nw-1', 'pull:214', 'pull:215'];
  const heading = {
    matter: matter(abouts[0], 'Checkout', { abouts, waits: [wait('Mira', abouts[1]), wait('Theo', abouts[2])] }),
    said: abouts.map((about) => message(about, about, 'Can you look?')),
  };
  const [one] = forBuild([heading], { id: 'pull:214', taskId: 'nw-1' });
  expect(one.said.map(({ about }) => about)).toEqual(abouts.slice(0, 2));
  expect(one.matter.waits.map(({ on }) => on)).toEqual(['Mira']);
  const [guess] = forBuild([heading], { id: 'pull:214', taskId: 'nw-1', taskBy: 'plan' });
  expect(guess.said.map(({ about }) => about)).toEqual(['pull:214']);
  expect(forBuild([heading], { id: 'pull:999', taskId: null })).toEqual([]);
});
