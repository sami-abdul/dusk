import { describe, expect, it } from 'vitest';
import { facts, machine, project, pull, row, thread } from '../../__tests__/made-up-work.js';
import type { WorkThread } from '../../t3-host/work-list.js';
import { gather } from './facts.js';

const read = (threads: WorkThread[], more: Parameters<typeof facts>[0] = {}) => gather(facts({ machines: [machine('Studio', [project('s', 'shop', 'northwind/shop')], threads)], ...more }));
const leaders = (threads: WorkThread[]) => Object.fromEntries([...read(threads).threads.values()].map(({ title, leader, own }) => [title, own ? 'their own' : leader]));

describe('who a thread works for', () => {
  it('is the person\'s thread over it, through all that lie between', () => {
    expect(leaders([
      thread('s', 'Shop', { id: 'shop' }), thread('s', 'Plan', { by: 'agent', id: 'plan', under: 'shop' }), thread('s', 'Build', { by: 'agent', id: 'build', under: 'plan', root: 'shop' }),
      thread('s', 'Handed over', { by: 'agent', from: 'Studio:build' }), thread('s', 'By itself', { by: 'agent' }),
    ])).toEqual({ Shop: 'their own', Plan: 'Studio:shop', Build: 'Studio:shop', 'Handed over': 'Studio:shop', 'By itself': null });
  });

  it('is found by the thread at the top when T3 leaves out one in between', () => {
    expect(leaders([thread('s', 'Shop', { id: 'shop' }), thread('s', 'Build', { by: 'agent', under: 'idle', root: 'shop' })])).toMatchObject({ Build: 'Studio:shop' });
  });

  it('is nobody when two hand each other the work', () => {
    expect(leaders([thread('s', 'One', { by: 'agent', id: 'one', from: 'Studio:two' }), thread('s', 'Two', { by: 'agent', id: 'two', from: 'Studio:one' })])).toEqual({ One: null, Two: null });
  });

  it('is the person where they write in it, unless it works for a thread of theirs', () => {
    expect(leaders([
      thread('s', 'Shop', { id: 'shop' }), thread('s', 'Taken up', { by: 'agent', said: 3 }), thread('s', 'Long ago', { by: 'agent', made: 60, said: 40 }), thread('s', 'Step', { by: 'agent', under: 'shop', said: 1 }),
    ])).toEqual({ Shop: 'their own', 'Taken up': 'their own', 'Long ago': null, Step: 'Studio:shop' });
  });

  it('is the person where they go on after they closed the thread over it', () => {
    expect(leaders([
      thread('s', 'Shop', { id: 'shop', settled: true }), thread('s', 'Shop returns', { by: 'agent', under: 'shop', said: 1 }), thread('s', 'Step', { by: 'agent', under: 'shop' }),
    ])).toEqual({ Shop: 'their own', 'Shop returns': 'their own', Step: 'Studio:shop' });
  });
});

describe('what the lists say of one another', () => {
  it('ties a thread, its pull request and the task that these name', () => {
    const work = read([thread('s', 'Pay by card', { id: 'card', branch: 'feat/nw-7-card', pulls: [['northwind/shop', 4, 'NW-8 Pay by card']] })], {
      board: [row('linear:linearProjects', 'Checkout', null, [['NW-7', 'Card'], ['NW-8', 'Wallet', { pulls: [pull('northwind/shop', 4, 'NW-8 Pay by card')] }], ['NW-70', 'Another']])],
    });
    expect([...work.threads.get('Studio:card')!.tasks].sort()).toEqual(['linear:NW-7', 'linear:NW-8']);
    expect([...work.pulls.values()].map(({ tasks, threads }) => [[...tasks], [...threads]])).toEqual([[['linear:NW-8'], ['Studio:card']]]);
  });

  it('leaves out what a clock starts, and keeps what somebody started again', () => {
    const titles = (threads: WorkThread[]) => [...read(threads).threads.values()].map(({ title }) => title);
    const [byClock, all] = [{ byClock: true }, ['Check 09:00', 'Check 10:00', 'Standup', 'Standup', 'Standup']];
    expect(titles(all.map((title) => thread('s', title, byClock)))).toEqual([]);
    expect(titles(['Offer 1', 'Offer 2', 'Talk', 'Talk'].map((title) => thread('s', title, byClock)))).toEqual(['Offer 1', 'Offer 2', 'Talk', 'Talk']);
    expect(titles([...all, 'Trip in May', 'Trip in June'].map((title) => thread('s', title)))).toEqual([...all, 'Trip in May', 'Trip in June']);
  });
});
