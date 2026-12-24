import { describe, expect, it } from 'vitest';
import { NO_BUILDS, pullBuild } from '@dusk/shared';
import type { WorkBuild, WorkHold, WorkModule, WorkReview, WorkstreamWait } from '@/lib/types';
import {
  agentWords, buildsInOrder, buildWords, holdWords, linesByTurn, modulesOf, noBarWords, progressWords, reviewWords, stageWords, turnOf, waitLineWords,
} from '@/lib/workstreams-builds';
import { ago, detailOf, NOW, place, row, task } from './work-builders';

const HOUR_AGO = ago(1);
const MONDAY = ago(66);

const hold = (kind: WorkHold['kind'], on: string | null = null, more: Partial<WorkHold> = {}): WorkHold => ({ kind, on, since: MONDAY, url: null, card: null, ...more });
const review = (by: string, said: WorkReview['said'], more: Partial<WorkReview> = {}): WorkReview => ({ by, agent: false, said, at: MONDAY, url: null, rounds: null, ...more });
const agent = (title: string, more = {}) => ({ ref: `studio:${title}`, title, link: `t3-thread://v2/studio/${title}`, machine: 'Studio Mac', model: 'Opus 5.6', running: false, ranAt: MONDAY, ...more });
const build = (number: number, stage: WorkBuild['stage'], more: Partial<WorkBuild> = {}): WorkBuild => {
  const url = `https://example.com/northwind/shop/pull/${number}`;
  return {
    id: pullBuild(url), title: `Change ${number}`, stage, holds: [], pull: { repository: 'northwind/shop', number, url, draft: false, author: null }, checks: null,
    reviews: [], reviewers: [], agents: [], task: null, taskId: null, taskBy: null, module: null, startedAt: null, movedAt: MONDAY, landedAt: stage === 'landed' ? MONDAY : null, ...more,
  };
};
const waitOn = (on: string, number: number | null, more: Partial<WorkstreamWait> = {}): WorkstreamWait => ({
  on, kind: 'review', text: 'Something', ref: null, since: MONDAY, url: null, about: number === null ? null : pullBuild(`https://example.com/northwind/shop/pull/${number}`), ...more,
});
const numbers = (builds: readonly WorkBuild[]) => builds.map(({ pull }) => pull!.number);

describe('how far a workstream is', () => {
  it('says what is done, and names a review and a task at work only where there is one', () => {
    expect(progressWords({ all: 12, done: 7, review: 2, moving: 1 })).toBe('7 of 12 done, 2 in review, 1 in progress');
    expect(progressWords({ all: 3, done: 3, review: 0, moving: 0 })).toBe('3 of 3 done');
  });

  it('says what is open where the tracker gave only a part, and never how far that is', () => {
    const linear = { places: [place('p1', 'Shop 2.0', { kind: 'linear' })], stages: NO_BUILDS };
    expect(noBarWords({ ...linear, counts: { threads: 0, tasks: 12, pullRequests: 0 } })).toEqual({
      short: '12 open tasks', long: '12 tasks are open. Linear did not give every task, so nobody can say how far it is.',
    });
    expect(noBarWords({ ...linear, counts: { threads: 0, tasks: 1, pullRequests: 0 } })).toMatchObject({ short: '1 open task', long: expect.stringMatching(/^One task is open\./) });
  });

  it('counts what is open and merged where there is no tracker, and says nothing of one that has neither', () => {
    const alone = { places: [place('p1', 'northwind/shop')], counts: { threads: 3, tasks: 0, pullRequests: 2 } };
    expect(noBarWords({ ...alone, stages: { ...NO_BUILDS, held: 1, running: 1, landed: 5 } })).toEqual({
      short: '2 open, 5 merged', long: '2 open, 5 merged in the last 30 days. There is no bar, because it has no tasks in Linear or Plane.',
    });
    expect(noBarWords({ ...alone, stages: { ...NO_BUILDS, idle: 1 } })?.long).toBe('1 open. There is no bar, because it has no tasks in Linear or Plane.');
    expect(noBarWords({ ...alone, stages: NO_BUILDS })).toBeNull();
  });
});

describe('whose turn it is', () => {
  it('is the person’s for whatever waits on them, also while an agent works on it', () => {
    expect(turnOf(build(1, 'running', { holds: [hold('checks'), hold('review', 'you')] }))).toBe('you');
    expect(turnOf(build(1, 'landed', { holds: [hold('review', 'you')] }))).toBe('landed');
  });

  it('is somebody else’s when they have to do something, and nobody’s when nobody was asked', () => {
    expect(turnOf(build(1, 'review', { holds: [hold('review', 'Dana')] }))).toBe('others');
    expect(turnOf(build(1, 'review', { holds: [hold('review')] }))).toBe('stuck');
    expect(turnOf(build(1, 'held', { holds: [hold('checks'), hold('review', 'Dana')] }))).toBe('stuck');
    // Its task is held up, and that alone makes no stage of its own
    expect(turnOf(build(1, 'idle', { holds: [hold('task', 'Dana')] }))).toBe('others');
    expect(turnOf(build(1, 'idle'))).toBe('idle');
  });

  it('puts the person’s own first and the merged ones last', () => {
    const all = [build(1, 'landed'), build(2, 'idle'), build(3, 'ready'), build(4, 'running'), build(5, 'review', { holds: [hold('review', 'Dana')] }), build(6, 'held', { holds: [hold('checks')] }), build(7, 'review', { holds: [hold('review', 'you')] })];
    expect(numbers(buildsInOrder(all))).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });

  it('shows a build once, in place of what waits in it, and keeps what waits and is none', () => {
    const [mine, theirs, stuck] = [build(214, 'review', { holds: [hold('review', 'you')] }), build(209, 'review', { holds: [hold('review', 'Theo')] }), build(88, 'held', { holds: [hold('checks')] })];
    const late = waitOn('you', null, { kind: 'late', about: 'task:nw-131' });
    const lines = linesByTurn({ builds: [stuck, theirs, mine], waits: [waitOn('you', 214), waitOn('Theo', 214), late, waitOn('Theo', 209)] });
    expect(lines.you).toEqual([{ build: mine }, { wait: late }]);
    expect(lines.others).toEqual([{ build: theirs }]);
    expect(lines.stuck).toEqual([{ build: stuck }]);
  });

  it('puts a question of an agent before the reviews', () => {
    const [asks, reviews] = [build(3, 'held', { holds: [hold('ask', 'you')] }), build(4, 'review', { holds: [hold('review', 'you')] })];
    expect(linesByTurn({ builds: [reviews, asks], waits: [waitOn('you', 4)] }).you).toEqual([{ build: asks }, { build: reviews }]);
  });
});

describe('the words of a build', () => {
  it.each([
    [hold('review', 'you'), 'Waiting on your review since Monday'],
    [hold('review', 'Theo'), "Waiting on Theo's review since Monday"],
    [hold('review'), 'Needs a review, and nobody is asked yet'],
    [hold('ask', 'you', { since: null }), 'Waiting for your answer'],
    [hold('checks'), 'Tests failing since Monday'],
    [hold('conflict'), 'Merge conflict since Monday'],
    [hold('changes', 'you'), 'Changes asked for since Monday'],
    [hold('task', 'Dana'), 'Waiting on Dana since Monday'],
    [hold('task'), 'Its task is held up since Monday'],
  ])('say what holds it back: %j', (one, words) => {
    expect(holdWords(one, NOW)).toBe(words);
  });

  it('say who works on it, and since when', () => {
    const running = build(1, 'running', { agents: [agent('Shop: pay', { ranAt: null }), agent('Shop: emails', { model: 'Sonnet 5.5', running: true, ranAt: HOUR_AGO })] });
    expect(buildWords(running, NOW)).toMatch(/^Sonnet 5\.5 at work since \d\d:\d\d$/);
    expect(buildWords(build(1, 'running'), NOW)).toBe('An agent at work');
  });

  it('say what makes it ready, and name that where no heading does', () => {
    const ready = build(1, 'ready', { checks: 'passing', reviews: [review('Theo', 'approved'), review('Dana', 'approved'), review('Theo', 'approved')] });
    expect(buildWords(ready, NOW)).toBe('Approved by Theo and Dana, tests pass');
    expect(buildWords(ready, NOW, true)).toBe('Ready to merge, approved by Theo and Dana, tests pass');
    expect(buildWords(build(1, 'ready'), NOW)).toBe('Nothing stands in its way');
  });

  it('say when it last moved, and when it was merged and who looked at it', () => {
    expect(buildWords(build(1, 'idle'), NOW)).toBe('Last moved on Monday');
    expect(buildWords(build(1, 'idle'), NOW, true)).toBe('Nobody on it since Monday');
    expect(buildWords(build(1, 'landed', { reviews: [review('Theo', 'approved')] }), NOW)).toBe('Merged on Monday, approved by Theo');
    const rounds = { count: 2, found: 3, fixed: 3 };
    expect(buildWords(build(1, 'landed', { reviews: [review('Review agent', 'rounds', { agent: true, rounds })] }), NOW)).toBe('Merged on Monday, reviewed by an agent');
    expect(buildWords(build(1, 'landed'), NOW)).toBe('Merged on Monday');
  });

  it('say what a reviewer found', () => {
    const rounds = (count: number, found: number, fixed: number) => reviewWords(review('Review agent', 'rounds', { agent: true, rounds: { count, found, fixed } }));
    expect(rounds(3, 12, 11)).toBe('Reviewed by an agent in 3 rounds, 11 of 12 findings repaired');
    expect(rounds(2, 4, 4)).toBe('Reviewed by an agent in 2 rounds, all 4 findings repaired');
    expect(rounds(1, 1, 1)).toBe('Reviewed by an agent in 1 round, its one finding repaired');
    expect(rounds(1, 0, 0)).toBe('Reviewed by an agent in 1 round, nothing found');
    expect([review('Theo', 'approved'), review('Theo', 'changes'), review('Bot', 'commented', { agent: true })].map(reviewWords)).toEqual(['Theo approved it', 'Theo asked for changes', 'An agent commented on it']);
  });

  it('say which model on which machine', () => {
    expect(agentWords(agent('Shop'), NOW)).toBe('Opus 5.6 on Studio Mac, last at work on Monday');
    expect(agentWords(agent('Shop', { model: null, running: true, ranAt: null }), NOW)).toBe('Studio Mac, at work');
  });

  it('say of a task only when it last moved, because nobody knows since when it waits', () => {
    expect(waitLineWords(waitOn('Elif', null, { kind: 'answer' }), NOW)).toBe('Waiting on Elif, last moved on Monday');
    expect(waitLineWords(waitOn('you', null, { kind: 'late', since: '2026-12-22' }), NOW)).toBe('Was due on Tuesday');
    expect(waitLineWords(waitOn('you', null, { kind: 'due', since: '2026-12-24' }), NOW)).toBe('Due today');
  });
});

describe('the modules', () => {
  const module = (id: string, all: number, done: number, more: Partial<WorkModule> = {}): WorkModule => ({
    id, kind: 'milestone', name: id, ref: null, url: null, progress: { all, done, review: 0, moving: 0 }, stages: NO_BUILDS, ...more,
  });

  it('hold their builds in order and the tasks that nobody has begun', () => {
    const detail = detailOf(row('shop', 'north', { progress: { all: 5, done: 2, review: 0, moving: 0 } }), {
      modules: [module('pay', 5, 2)],
      builds: [build(1, 'landed', { module: 'pay' }), build(2, 'running', { module: 'pay', task: 'NW-2', taskId: 'nw-2' })],
      tasks: [task('NW-2', 'At work', { module: 'pay' }), task('NW-3', 'Not begun', { module: 'pay' }), task('NW-4', 'Done', { module: 'pay', stateGroup: 'completed' })],
    });
    const [pay, ...rest] = modulesOf(detail);
    expect(numbers(pay.builds)).toEqual([2, 1]);
    expect(pay.tasks.map(({ issueKey }) => issueKey)).toEqual(['NW-3']);
    expect(rest).toEqual([]);
  });

  it('add up: what is in none of them stands at the end, and what has no task apart from that', () => {
    const detail = detailOf(row('shop', 'north', { progress: { all: 9, done: 4, review: 1, moving: 1 } }), {
      modules: [module('pay', 5, 3), module('mail', 2, 1)],
      builds: [build(1, 'review', { task: 'NW-1', taskId: 'nw-1' }), build(2, 'held')],
      tasks: [task('NW-1', 'In none', {}), task('NW-5', 'In one that is gone', { module: 'old' })],
    });
    const [, , others, loose] = modulesOf(detail);
    expect(others).toMatchObject({ name: 'Other tasks', progress: { all: 2, done: 0, review: 1, moving: 1 }, stages: { ...NO_BUILDS, review: 1 } });
    expect(others.tasks.map(({ issueKey }) => issueKey)).toEqual(['NW-5']);
    expect(loose).toMatchObject({ name: 'Without a task', progress: null, stages: { ...NO_BUILDS, held: 1 } });
  });

  it('are none where the workstream has none', () => {
    expect(modulesOf(detailOf(row('shop', 'north'), { builds: [build(1, 'running')] }))).toEqual([]);
  });

  it('say in one line what goes on in them, the stuck ones first', () => {
    expect(stageWords({ ...NO_BUILDS, running: 1, held: 1, review: 2, ready: 1, idle: 3, landed: 9 })).toBe('1 stuck, 2 in review, 1 running, 1 ready to merge');
    expect(stageWords({ ...NO_BUILDS, landed: 9 })).toBe('');
  });
});
