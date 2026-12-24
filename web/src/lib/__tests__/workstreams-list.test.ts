import { describe, expect, it } from 'vitest';
import {
  contentsOf, countWork, firstToShow, listWork, pickedGroup, pillsInOrder, placesInOrder, rowsInOrder, shownWork, type ListedWork, type WorkSection,
} from '@/lib/workstreams-list';
import { group, pill, place, pull, row, task, waitsOn } from './work-builders';

const groups = [group('north', 'Northwind'), group('harbor', 'Harbor Studio'), group('old', 'Old', { hidden: true })];
const rows = [
  row('stores', 'north', { standing: 'quiet' }),
  row('prices', 'north', { standing: 'waiting', waitsOn: ['Dana'] }),
  row('shop', 'north', { standing: 'needs_you', status: 'Two reviews wait for you.' }),
  row('letter', 'harbor', { standing: 'quiet' }),
  row('archive', 'harbor', { name: 'Project archive', about: 'All buildings since 1998' }),
  row('gone', 'harbor', { hidden: true }),
  row('past', 'old'),
];
const list = (more: Partial<ListedWork> = {}, of = shownWork({ groups, workstreams: rows })) => listWork(of, { tab: 'all', query: '', ...more });
const names = (sections: WorkSection[]) => sections.map(({ id, rows: shown, quiet }) => [id, ...shown.map(({ row: one }) => one.id), ...quiet.map(({ row: one }) => `(${one.id})`)].join(' '));

describe('which workstreams stand on the page', () => {
  it('puts what needs the person first, in the group and among the groups, and folds the quiet ones', () => {
    expect(names(list())).toEqual(['north shop prices (stores)', 'harbor archive (letter)']);
  });

  it('leaves out what is hidden, and everything of a hidden group', () => {
    const shown = shownWork({ groups, workstreams: rows });
    expect(shown.rows.map(({ id }) => id)).not.toContain('gone');
    expect(shown.rows.map(({ id }) => id)).not.toContain('past');
    expect(countWork(shown.rows)).toEqual({ all: 5, needs_you: 1, moving: 1, waiting: 1 });
  });

  it('keeps to one group when the app is set to it, by the ID of the context or by one of its workspaces', () => {
    const contexts = [{ contextId: 'north', label: 'Northwind', workspaceIds: ['north-shop'], visibility: 'visible' }] as never;
    expect(pickedGroup('all', contexts)).toBeNull();
    expect(pickedGroup('north-shop', contexts)).toBe('north');
    expect(pickedGroup('made-1', contexts)).toBe('made-1');
    expect(names(list({}, shownWork({ groups, workstreams: rows }, 'harbor')))).toEqual(['harbor archive (letter)']);
  });

  it('shows pinned ones once, above their groups, and never folds one', () => {
    const pinned = rows.map((one) => (one.id === 'letter' ? { ...one, pinned: true } : one));
    expect(names(list({}, shownWork({ groups, workstreams: pinned })))).toEqual(['pinned letter', 'north shop prices (stores)', 'harbor archive']);
  });

  it('folds nothing when the whole work rests, on a tab and in a search', () => {
    const resting = rows.map((one) => ({ ...one, standing: 'quiet' as const }));
    expect(names(list({}, shownWork({ groups, workstreams: resting })))).toEqual(['north stores prices shop', 'harbor letter archive']);
    expect(names(list({ tab: 'waiting' }))).toEqual(['north prices']);
    expect(names(list({ query: 'stores' }))).toEqual(['north stores']);
  });

  it('shows a group that holds only what belongs to no workstream, and not on a tab or in a search', () => {
    const many = [group('big', 'Big', { loose: { tasks: 120, pullRequests: 125 } }), group('empty', 'Empty')];
    const [only, ...rest] = list({}, shownWork({ groups: many, workstreams: [] }));
    expect(only).toMatchObject({ id: 'big', count: 0, rows: [], loose: { tasks: 120, pullRequests: 125 } });
    expect(rest).toEqual([]);
    expect(list({ tab: 'moving' }, shownWork({ groups: many, workstreams: [] }))).toEqual([]);
    expect(list({ query: 'big' }, shownWork({ groups: many, workstreams: [] }))).toEqual([]);
  });

  it('goes through the rows as they stand, with the quiet ones of an open fold', () => {
    expect(rowsInOrder(list(), new Set()).map(({ id }) => id)).toEqual(['shop', 'prices', 'archive']);
    expect(rowsInOrder(list(), new Set(['harbor'])).map(({ id }) => id)).toEqual(['shop', 'prices', 'archive', 'letter']);
  });

  it('shows the first that needs the person, also when a pinned one stands above it', () => {
    const pinned = rows.map((one) => (one.id === 'archive' ? { ...one, pinned: true } : one));
    expect(firstToShow(list({}, shownWork({ groups, workstreams: pinned })))).toBe('shop');
    expect(firstToShow([])).toBeNull();
  });
});

describe('a search', () => {
  const inside = (id: string) => (id === 'shop' ? { tasks: [task('NW-131', 'Return policy page')], pullRequests: [pull(214, 'Checkout in one step')] } : undefined);
  const found = (query: string) => list({ query, inside }).flatMap(({ rows: hits }) => hits.map((hit) => [hit.row.id, hit.found?.ref ?? hit.found?.text ?? null]));

  it('looks at the name, the group, the status and the people', () => {
    expect(found('ARCHIVE')).toEqual([['archive', null]]);
    expect(found('harbor').map(([id]) => id)).toEqual(['archive', 'letter']);
    expect(found('dana')).toEqual([['prices', null]]);
  });

  it('says which task, pull request or place it found, and takes the words in any order', () => {
    expect(found('policy return')).toEqual([['shop', 'NW-131']]);
    expect(found('214')).toEqual([['shop', '#214']]);
    expect(found('shop checkout')).toEqual([['shop', '#214']]);
    expect(found('northwind/prices')).toEqual([['prices', 'northwind/prices']]);
  });

  it('finds a workstream by what it is about without a line for it, and nothing for other words', () => {
    expect(found('1998')).toEqual([['archive', null]]);
    expect(found('zebra')).toEqual([]);
  });
});

describe('what a workstream holds', () => {
  const today = '2026-12-24';

  it('puts the own review before the one of somebody else', () => {
    expect(pillsInOrder([waitsOn('Theo'), pill('review_by_you')]).map(({ kind }) => kind)).toEqual(['review_by_you', 'blocked_on_reviewer']);
  });

  it('puts the reviews and due tasks of the person first, then what moves, then the rest', () => {
    const { tasks, done, pullRequests } = contentsOf({
      tasks: [
        task('A-1', 'Later', { stateGroup: 'backlog' }), task('A-2', 'Moves', { stateGroup: 'started' }),
        task('A-3', 'Mine and late', { mine: true, dueDate: '2026-12-22' }),
        task('A-4', 'Under review', { pullRequests: [pull(7, 'Review me', [pill('review_by_you')])] }),
        task('A-5', 'Done', { stateGroup: 'completed' }),
        task('A-6', 'Done, and its pull request is open', { stateGroup: 'completed', pullRequests: [pull(8, 'Last change')] }),
      ],
      pullRequests: [pull(7, 'Review me', [pill('review_by_you')]), pull(8, 'Last change'), pull(9, 'On its own'), pull(10, 'Mine', [pill('review_by_you')])],
    }, today);
    expect(tasks.map(({ issueKey }) => issueKey)).toEqual(['A-3', 'A-4', 'A-2', 'A-6', 'A-1']);
    expect(done.map(({ issueKey }) => issueKey)).toEqual(['A-5']);
    expect(pullRequests.map(({ number }) => number)).toEqual([10, 9]);
  });

  it('keeps the order of the server for a list that is by time', () => {
    const { tasks, pullRequests } = contentsOf({
      tasks: [task('A-1', 'Newest'), task('A-2', 'Mine and late', { mine: true, dueDate: '2026-12-22' })],
      pullRequests: [pull(9, 'Newest'), pull(10, 'Mine', [pill('review_by_you')])],
    }, today, 'newest');
    expect([tasks.map(({ issueKey }) => issueKey), pullRequests.map(({ number }) => number)]).toEqual([['A-1', 'A-2'], [9, 10]]);
  });

  it('keeps a pull request of a task in the list that is by time, which names none beside its task', () => {
    const under = pull(9, 'Renew the certificate');
    const { pullRequests } = contentsOf({ tasks: [task('A-1', 'Renew the certificate', { pullRequests: [under] })], pullRequests: [under] }, today, 'newest');
    expect(pullRequests).toEqual([under]);
  });

  it('shows repositories first, and no more than a few of each kind when asked', () => {
    const places = [
      ...Array.from({ length: 15 }, (_, at) => place(`l${at}`, `Project ${at}`, { kind: 'linear' })), place('r1', 'northwind/shop'), place('t1', 'shop', { kind: 't3_project' }),
    ];
    expect(placesInOrder(places)).toHaveLength(17);
    expect(placesInOrder(places, 3).map(({ id }) => id)).toEqual(['r1', 'l0', 'l1', 'l2', 't1']);
  });
});
