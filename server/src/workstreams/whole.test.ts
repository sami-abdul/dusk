import { describe, expect, it } from 'vitest';
import type { SourceIssue } from './sources.js';
import { AccountGoneError, AGAIN_MS, createWholeTasks, MODULE_MS, SectionRefusedError, TRACKER_REST_MS, type Changes, type PlacedTask, type TaskReader } from './whole.js';

/** What is kept of whole projects, with a stand-in for the tracker. `__tests__/whole-projects.test.ts` has the real ones. */

const MINUTE = 60_000;
const place = (project: string) => `linear:linearProjects:${project}`;
const task = (id: string, project: string, stateGroup = 'completed', rest: Partial<PlacedTask> = {}): PlacedTask =>
  ({ task: { id, issueKey: id, stateGroup, milestone: null } as unknown as SourceIssue, places: [place(project)], section: place(project), archived: false, ...rest });

function setUp() {
  let clock = Date.parse('2026-12-24T12:00:00Z');
  const tracker = {
    tasks: [task('A1', 'a'), task('A2', 'a', 'started'), task('B1', 'b')],
    /** What the next list of changes says beside the newest change. */
    changes: {} as Partial<Changes> | null,
    newest: '2026-12-24T11:00:00.000Z' as string | null,
    asked: [] as string[],
    /** What happens to a request before it is answered. */
    before: async (_request: string): Promise<void> => undefined,
    isWatched: true, news: 0, failures: [] as unknown[], restMs: 0,
  };
  const ask = async (request: string) => {
    tracker.asked.push(request);
    await tracker.before(request);
  };
  const reader: TaskReader = {
    sectionOf: (one) => one,
    async all(section) {
      await ask(`all ${section.slice(-1)}`);
      return tracker.tasks.filter((one) => one.section === section);
    },
    async changes(since) {
      await ask(`since ${since}`);
      return since && !tracker.changes ? null : { tasks: [], gone: [], odd: [], newest: tracker.newest, ...tracker.changes };
    },
  };
  const store = createWholeTasks({
    now: () => clock, isWatched: () => tracker.isWatched, changed: () => { tracker.news++; }, restFor: () => tracker.restMs,
    failed: (_tracker, err) => { tracker.failures.push(err); },
  });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
  return {
    store, tracker, reader, settled,
    /** What was asked since the last time. */
    asked: () => tracker.asked.splice(0),
    /** The projects that were read whole since the last time. */
    read: () => tracker.asked.splice(0).filter((one) => one.startsWith('all')).map((one) => one.slice(4)).join(''),
    ids: (project: string) => store.whole([place(project)]).get(place(project))?.map(({ id }) => id),
    /** The board was read, some time later. */
    async round(ms = 2 * MINUTE, account = 'studio') {
      clock += ms;
      store.follow('linear', account, reader);
      await settled();
    },
    wish: async (projects: string) => {
      store.whole([...projects].map(place));
      await settled();
    },
  };
}

describe('the tasks of whole projects', () => {
  it('go on from the newest change, a little before it, and a project without any is known too', async () => {
    const { store, tracker, asked, ids, round, wish, settled } = setUp();
    await round();
    expect(asked()).toEqual([]);
    await wish('ac');
    expect(asked()).toEqual(['since null', 'all a', 'all c']);
    expect([ids('a'), ids('c')]).toEqual([['A1', 'A2'], []]);
    tracker.newest = '2026-12-24T12:01:00.000Z';
    await round();
    await round();
    expect(asked()).toEqual(['since 2026-12-24T10:57:00.000Z', 'since 2026-12-24T11:58:00.000Z']);
    // Asking about a project is what makes it known, without a wait for the next read of the board.
    expect(ids('b')).toBeUndefined();
    await settled();
    expect([asked(), ids('b')]).toEqual([['since 2026-12-24T11:58:00.000Z', 'all b'], ['B1']]);
    const [a, c] = [place('a'), place('c')];
    expect(store.whole([a, c]).get(a)).toBe(store.whole([a, c]).get(a));
    expect(store.whole([c]).get(c)).toBe(store.whole([c]).get(c));
  });

  it('are read whole again when too much changed, when one came without what a count needs, or when the tracker counts another number', async () => {
    const { tracker, read, asked, ids, round, wish } = setUp();
    await round();
    // The tracker counts one more than it gives. Only a change of that says something.
    let count = 3;
    tracker.changes = { counts: (section) => (section === place('a') ? count : undefined) };
    await wish('ab');
    expect(read()).toBe('ab');
    await round();
    expect(read()).toBe('');
    count = 2;
    tracker.tasks = tracker.tasks.filter((one) => one.task.id !== 'A1');
    await round();
    expect([read(), ids('a')]).toEqual(['a', ['A2']]);

    tracker.changes = { odd: [place('b')] };
    await round();
    expect(read()).toBe('b');
    tracker.changes = { odd: [null] };
    await round();
    expect(read()).toBe('ab');
    // One that does not say where it is comes again each time, and says no more than before until something else changes.
    await round();
    expect(read()).toBe('');
    tracker.newest = '2026-12-24T12:15:00.000Z';
    await round();
    expect(read()).toBe('ab');
    tracker.changes = null;
    await round();
    expect(asked()).toEqual(['since 2026-12-24T12:12:00.000Z', 'since null', 'all a', 'all b']);
  });

  it('of an account that has none yet are not read whole at each read of the board', async () => {
    const { tracker, asked, ids, round, wish } = setUp();
    [tracker.tasks, tracker.newest] = [[], null];
    await round();
    await wish('a');
    expect(asked()).toEqual(['since null', 'all a']);
    tracker.changes = { tasks: [task('A1', 'a')] };
    await round();
    expect([asked(), ids('a')]).toEqual([['since 1969-12-31T23:57:00.000Z'], ['A1']]);
  });

  it('are looked at once when an open one is not on the board any more', async () => {
    const { tracker, read, ids, round, wish } = setUp();
    await round();
    await wish('ab');
    read();
    tracker.changes = { open: new Set(['Z9']) };
    await round();
    expect([read(), ids('a')]).toEqual(['a', ['A1', 'A2']]);
    // The tracker still has it, so the board is what is short of it.
    await round();
    expect(read()).toBe('');
  });

  it('are read whole again after some hours, one project at a time, and only where somebody still asks', async () => {
    const { read, round, wish } = setUp();
    await round();
    await wish('a');
    await round(MINUTE);
    await wish('b');
    expect(read()).toBe('ab');
    await round(AGAIN_MS);
    await wish('b');
    expect(read()).toBe('a');
    await round();
    expect(read()).toBe('b');
    await round(24 * 60 * MINUTE - 3 * MINUTE);
    expect(read()).toBe('b');
  });

  it('leave a tracker alone that fails, longer each time, and as long as it asks', async () => {
    const { store, tracker, asked, round, wish } = setUp();
    tracker.before = async () => { throw new Error('no'); };
    await round();
    await wish('a');
    expect(asked()).toEqual(['since null']);
    await round(TRACKER_REST_MS - 1);
    store.whole([place('a')]);
    expect(asked()).toEqual([]);
    await round(1);
    expect(asked()).toHaveLength(1);
    await round(TRACKER_REST_MS);
    expect(asked()).toEqual([]);
    tracker.restMs = 20 * MINUTE;
    await round(TRACKER_REST_MS);
    expect(asked()).toHaveLength(1);
    tracker.before = async () => undefined;
    await round(20 * MINUTE - 1);
    expect(asked()).toEqual([]);
    await round(1);
    expect(asked()).toEqual(['since null', 'all a']);
    expect(tracker.failures).toHaveLength(3);
    // No tracker is left alone for a day because it says so.
    [tracker.restMs, tracker.before] = [24 * 60 * MINUTE, async () => { throw new Error('no'); }];
    await round();
    asked();
    await round(60 * MINUTE);
    expect(asked()).toHaveLength(1);
  });

  it('go on without a project that does not come, and wait when three in a row do not', async () => {
    const { tracker, read, ids, round, wish } = setUp();
    let refused = 'a';
    tracker.before = async (request) => { if (refused.includes(request.slice(-1)) && request.startsWith('all')) throw new SectionRefusedError(); };
    await round();
    await wish('abc');
    expect([read(), ids('a'), ids('b'), ids('c')]).toEqual(['abc', undefined, ['B1'], []]);
    refused = 'defg';
    await wish('defgh');
    expect(read()).toBe('def');
    await wish('defgh');
    expect(read()).toBe('');
    await round();
    expect(read()).toBe('gh');
    expect(tracker.failures).toEqual([]);
    refused = '';
    await round(8 * MINUTE - 1);
    expect(read()).toBe('');
    await round(1);
    expect(read()).toBe('adef');
  });

  it('stop at once with their account, also in the middle of a read, and when nobody looks any more', async () => {
    const { store, tracker, asked, ids, round, wish, settled } = setUp();
    let answer = () => {};
    const slowly = (which: string) => async (request: string) => { if (request === which) await new Promise<void>((resolve) => { answer = resolve; }); };
    await round();
    tracker.before = slowly('all a');
    await wish('ab');
    expect(asked()).toEqual(['since null', 'all a']);
    store.keep(new Map([['linear', 'another']]));
    answer();
    await settled();
    expect([asked(), ids('a'), tracker.news]).toEqual([[], undefined, 0]);

    // Another account under the same tracker starts from nothing.
    await round(MINUTE, 'another');
    await wish('ab');
    tracker.isWatched = false;
    answer();
    await settled();
    expect([asked(), ids('a'), ids('b')]).toEqual([['since null', 'all a'], ['A1', 'A2'], undefined]);
    tracker.isWatched = true;
    tracker.before = async () => { throw new AccountGoneError(); };
    await round(MINUTE, 'another');
    await round(60 * MINUTE, 'another');
    expect([asked().length, tracker.failures]).toEqual([1, []]);

    // The one that was gone can be there again under the same name.
    tracker.before = async () => undefined;
    await wish('b');
    expect(ids('b')).toEqual(['B1']);
    await round(MINUTE, 'a third one');
    await wish('a');
    expect(ids('a')).toEqual(['A1', 'A2']);
    store.stop();
    asked();
    await round(MINUTE, 'a third one');
    expect([asked(), ids('a')]).toEqual([[], undefined]);
  });

  it('are told of once at the start and once at the end, however many projects come in between', async () => {
    const { tracker, round, wish } = setUp();
    await round();
    await wish('abcdefgh');
    expect(tracker.news).toBe(2);
    await round();
    expect(tracker.news).toBe(2);
    // One that moved to a project that nobody asks about leaves the one it was in.
    tracker.changes = { tasks: [task('A1', 'z')] };
    await round();
    expect(tracker.news).toBe(3);
  });

  it('keep the module of a task when a list of changes does not say it, and learn that of a new one some minutes later', async () => {
    const { store, tracker, read, round, wish } = setUp();
    const inModule = (one: PlacedTask, name?: string): PlacedTask => ({ ...one, task: { ...one.task, milestone: name ? { id: name, name } : undefined } });
    const known = (project: string) => store.whole([place(project)]).get(place(project))?.map(({ id, stateGroup, milestone }) => [id, stateGroup, milestone?.name ?? null]);
    tracker.tasks = [inModule(task('A1', 'a'), 'Beta')];
    await round();
    await wish('ab');
    expect(read()).toBe('ab');
    tracker.changes = { tasks: [inModule(task('A1', 'a', 'started'))], gone: ['Z9'] };
    await round();
    expect(known('a')).toEqual([['A1', 'started', 'Beta']]);
    await round(MODULE_MS);
    expect(read()).toBe('');

    // In another project it is a new one, and not in the module that it was in before.
    tracker.tasks = [inModule(task('A1', 'b', 'started'), 'Print')];
    tracker.changes = { tasks: [inModule(task('A1', 'b', 'started'))] };
    await round();
    expect([known('a'), known('b')]).toEqual([[], [['A1', 'started', null]]]);
    await round(MODULE_MS - 1);
    expect(read()).toBe('');
    await round(1);
    expect([read(), known('b')]).toEqual(['b', [['A1', 'started', 'Print']]]);
    // Modules that do not come are asked for once more, and not again and again.
    tracker.tasks = [inModule(task('A1', 'b', 'started')), inModule(task('C1', 'c'))];
    await wish('c');
    expect([read(), known('c')]).toEqual(['c', [['C1', 'completed', null]]]);
    await round(MODULE_MS);
    await round(MODULE_MS);
    expect([read(), known('b')]).toEqual(['c', [['A1', 'started', 'Print']]]);
  });
});
