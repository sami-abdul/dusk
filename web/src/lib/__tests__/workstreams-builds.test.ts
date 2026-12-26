import { describe, expect, it } from 'vitest';
import { NO_BUILDS } from '@dusk/shared';
import type { WorkBuild } from '@/lib/types';
import {
  agentWords, buildsInOrder, buildWords, heldSince, modulesOf, noBarWords, progressWords, repositoryNames, seenWords, turnOf,
} from '@/lib/workstreams-builds';
import { ago, agent, build, detailOf, hold, module, NOW, place, review, row } from './work-builders';

const numbers = (builds: readonly WorkBuild[]) => builds.map(({ pull }) => pull!.number);

describe('how far a workstream is', () => {
  it('says what is done, and names a review and a task at work only where there is one', () => {
    expect(progressWords({ all: 12, done: 7, review: 2, moving: 1 })).toBe('7 of 12 done, 2 in review, 1 in progress');
    expect(progressWords({ all: 3, done: 3, review: 0, moving: 0 })).toBe('3 of 3 done');
  });

  it('says how many tasks are open where only a part of them is known, and never how far that is', () => {
    const some = (tasks: number, ...kinds: ('linear' | 'plane' | 'repository')[]) =>
      noBarWords({ places: kinds.map((kind, at) => place(`p${at}`, 'Shop 2.0', { kind })), stages: { ...NO_BUILDS, review: 2 }, counts: { threads: 0, tasks, pullRequests: 2 } });
    expect(some(12, 'repository', 'linear')).toEqual({ short: '12 open tasks', long: '12 tasks are open. Linear did not give every task, so nobody can say how far it is.' });
    // It takes its tasks from two tools, or from the project of another one
    for (const kinds of [['linear', 'plane'], ['repository']] as const) {
      expect(some(1, ...kinds)).toEqual({ short: '1 open task', long: 'One task is open. Not every task of it is known, so nobody can say how far it is.' });
    }
  });

  it('counts what is open and merged where there is no task, and says nothing where there is neither', () => {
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
});

describe('the words of a pull request', () => {
  const words = (stage: WorkBuild['stage'], more: Partial<WorkBuild> = {}) => buildWords(build(1, stage, more), NOW);
  const seen = (stage: WorkBuild['stage'], more: Partial<WorkBuild> = {}) => seenWords(build(1, stage, more), NOW);

  it.each([
    ['review', [hold('review', 'you')], 'Waiting on your review since Monday'],
    ['review', [hold('review', 'Theo')], "Waiting on Theo's review since Monday"],
    ['review', [hold('review')], 'Needs a review, and nobody is asked yet'],
    ['held', [hold('ask', 'you', { since: null })], 'Waiting for your answer'],
    ['held', [hold('checks', null, { since: ago(1) })], 'Tests failing since 11:00'],
    ['held', [hold('conflict')], 'Merge conflict since Monday'],
    ['held', [hold('changes', 'Priya')], 'Changes asked for since Monday'],
    ['idle', [hold('task', 'Dana')], 'Waiting on Dana since Monday'],
    ['idle', [hold('task')], 'Its task is held up since Monday'],
  ] as const)('say what holds it back: %s %j', (stage, holds, said) => {
    expect(words(stage, { holds: [...holds] })).toBe(said);
  });

  it('name all that holds it back, what the person has to do first, and each reviewer once', () => {
    const holds = [hold('checks', null, { since: null }), hold('review', 'Theo'), hold('review', 'Dana', { since: ago(90) }), hold('review', 'you', { since: ago(2) })];
    expect(words('held', { holds })).toBe("Waiting on your review since 10:00, tests failing, waiting on Theo's review since Monday, waiting on Dana's review since Sunday");
    expect(words('held', { holds: holds.slice(0, 2) })).toBe("Tests failing, waiting on Theo's review since Monday");
  });

  it('say who asked for changes, in place of that somebody did', () => {
    const asked = { holds: [hold('changes', 'Priya')], reviews: [review('Theo', 'changes')] };
    expect(words('held', asked)).toBe('Theo asked for changes on Monday');
    expect(seen('held', asked)).toBeNull();
    // They were asked to look again, so now it waits on them, and what they said before stands behind that
    const again = { holds: [hold('review', 'Theo', { since: ago(20) })], reviews: asked.reviews, checks: 'passing' as const };
    expect([words('review', again), seen('review', again)]).toEqual(["Waiting on Theo's review since yesterday", 'Theo asked for changes on Monday, tests pass']);
  });

  it('say since when somebody works on it, and what holds it back all the same', () => {
    const agents = [agent('Shop: pay', { ranAt: null }), agent('Shop: emails', { running: true, ranAt: ago(1) })];
    expect(words('running', { agents })).toBe('At work since 11:00');
    expect(words('running', { agents, holds: [hold('checks', null, { since: null })] })).toBe('At work since 11:00, tests failing');
    expect(words('running', { agents, holds: [hold('review', 'you')] })).toBe('Waiting on your review since Monday, at work since 11:00');
  });

  it('say that it can land, that nobody is on it, and when it was merged', () => {
    expect(words('ready')).toBe('Ready to merge, last moved on Monday');
    expect(words('ready', { holds: [hold('task')] })).toBe('Ready to merge, its task is held up since Monday');
    expect([words('idle'), words('idle', { movedAt: null })]).toEqual(['Nobody on it since Monday', 'Nobody is on it']);
    expect(words('landed', { holds: [hold('review', 'you')] })).toBe('Merged on Monday');
  });

  it('say who looked at it and when, and the tests only where nothing before says them', () => {
    const rounds = review('Review agent', 'rounds', { agent: true, rounds: { count: 3, found: 12, fixed: 11 } });
    const reviews = [review('Dana', 'approved'), review('Theo', 'approved', { at: ago(90) }), review('Dana', 'approved', { at: ago(95) }), rounds];
    expect(seen('ready', { reviews, checks: 'passing' })).toBe('Approved by Dana and Theo on Monday, tests pass, reviewed by an agent in 3 rounds');
    expect(seen('held', { checks: 'failing', holds: [hold('checks')] })).toBeNull();
    expect(seen('running', { checks: 'running' })).toBe('Tests are running');
    // It landed, so its tests are over and what somebody wanted changed is changed
    expect(seen('landed', { checks: 'passing', reviews: [review('Theo', 'changes'), review('Dana', 'approved', { at: null })] })).toBe('Approved by Dana');
    expect(seen('landed', { reviews: [review('Bot', 'approved', { agent: true }), review('Kofi', 'commented')] })).toMatch(/^Kofi commented/);
  });

  it('say which model on which machine', () => {
    expect(agentWords(agent('Shop'), NOW)).toBe('Opus 5.6 on Studio Mac, last at work on Monday');
    expect(agentWords(agent('Shop', { model: null, running: true, ranAt: null }), NOW)).toBe('Studio Mac, at work');
  });

  it('say since when it waits on the person, for a line that names it elsewhere', () => {
    const mine = build(1, 'review', { holds: [hold('review', 'Theo', { since: ago(90) }), hold('review', 'you')] });
    expect(heldSince([build(2, 'idle'), mine], mine.pull!.url)).toBe(ago(66));
    expect([heldSince([mine], null), heldSince([mine], 'https://example.com/else'), heldSince([build(2, 'idle')], build(2, 'idle').pull!.url)]).toEqual([null, null, null]);
  });
});

describe('the repositories of one list', () => {
  it('are named only where there is more than one, with the owner where two are called alike', () => {
    const [shop, api, alike] = [build(1, 'idle'), build(2, 'idle', {}, 'northwind/shop-api'), build(3, 'idle', {}, 'harbor/shop-web')];
    expect(repositoryNames([shop, build(9, 'landed'), build(4, 'running', { pull: null })]).size).toBe(0);
    expect([...repositoryNames([shop, api]).values()]).toEqual(['shop-web', 'shop-api']);
    expect([...repositoryNames([shop, api, alike]).values()]).toEqual(['northwind/shop-web', 'shop-api', 'harbor/shop-web']);
  });
});

describe('the modules', () => {
  const names = (lines: ReturnType<typeof modulesOf>) => lines.map(({ name, builds }) => `${name}: ${numbers(builds).join(' ')}`);

  it('hold their pull requests in order, the one with something to do first, and include modules without builds', () => {
    const detail = detailOf(row('shop', 'north', { progress: { all: 9, done: 4, review: 0, moving: 0 } }), {
      modules: [module('mail', 2, 1), module('pay', 5, 2), module('photos', 2, 1)],
      builds: [build(1, 'landed', { module: 'pay' }), build(3, 'idle', { module: 'mail' }), build(2, 'running', { module: 'pay' })],
    });
    expect(names(modulesOf(detail))).toEqual(['pay: 2 1', 'mail: 3', 'photos: ']);
  });

  it('add up: what is in none of them has the rest of the bar, and what names no task stands at the end', () => {
    const detail = detailOf(row('shop', 'north', { progress: { all: 9, done: 4, review: 1, moving: 1 } }), {
      modules: [module('pay', 5, 3), module('mail', 2, 1)],
      builds: [build(2, 'held', { holds: [hold('review', 'you')] }), build(1, 'review', { taskId: 'nw-1' }), build(5, 'idle', { taskId: 'nw-5', module: 'gone' }), build(4, 'landed', { module: 'pay' })],
    });
    const lines = modulesOf(detail);
    expect(names(lines)).toEqual(['pay: 4', 'mail: ', 'Other tasks: 1 5', 'No task named: 2']);
    expect(lines.map(({ progress }) => progress)).toEqual([{ all: 5, done: 3, review: 0, moving: 0 }, { all: 2, done: 1, review: 0, moving: 0 }, { all: 2, done: 0, review: 1, moving: 1 }, null]);
  });

  it('keeps unnamed builds separate in a partial project even without any modules', () => {
    const detail = detailOf(row('shop', 'north', { places: [place('abc', 'App', { kind: 'linear' })] }), {
      builds: [build(7, 'held'), build(4, 'running', { taskId: 'abc-1' })],
    });
    expect(names(modulesOf(detail))).toEqual(['Other tasks: 4', 'No task named: 7']);
  });

  it('are none where the workstream has none', () => {
    expect(modulesOf(detailOf(row('shop', 'north'), { builds: [build(1, 'running')] }))).toEqual([]);
  });
});
