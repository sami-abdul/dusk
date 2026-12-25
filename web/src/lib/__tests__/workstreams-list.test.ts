import { describe, expect, it } from 'vitest';
import type { FoundWorkstream, WorkGroup, WorkstreamNeed } from '@/lib/types';
import {
  contentsOf, countWork, firstToShow, groupsNamed, listWork, needsAlone, needsIn, orderOf, otherPlaces, otherWork, partShown, partsOf, partWith, pillsInOrder, placesInOrder,
  pullsWith, pullTurn, rowsInOrder, shownWork, stopsIn, takeIn, type ListedWork, type WorkSection,
} from '@/lib/workstreams-list';
import { looseLine } from '@/lib/workstreams-words';
import { group, need, NOW, piece, pill, place, pull, row, stands, task, waitsOn } from './work-builders';

const groups = [group('north', 'Northwind'), group('harbor', 'Harbor Studio'), group('old', 'Old', { hidden: true })];
const rows = [
  row('stores', 'north', { standing: 'quiet' }),
  row('prices', 'north', { standing: 'waiting', waitsOn: ['Dana'] }),
  row('shop', 'north', { standing: 'needs_you', status: 'Two reviews wait for you.' }),
  row('letter', 'harbor', { standing: 'quiet' }),
  row('archive', 'harbor', { name: 'Project archive', about: 'All buildings since 1998' }),
  row('past', 'old'),
];
const list = (more: Partial<ListedWork> = {}, of = shownWork({ groups, workstreams: rows })) => listWork(of, { tab: 'all', query: '', nowMs: NOW, ...more });
const names = (sections: WorkSection[]) => sections.map(({ id, rows: shown, quiet }) => [id, ...shown.map(({ row: one }) => one.id), ...quiet.map(({ row: one }) => `(${one.id})`)].join(' '));

describe('which workstreams stand on the page', () => {
  it('puts what needs the person first, in the group and among the groups, and folds the quiet ones', () => {
    expect(names(list())).toEqual(['north shop prices (stores)', 'harbor archive (letter)']);
  });

  it('puts what is done after what needs the person and before what moves, and it has a tab of its own', () => {
    const booked = row('booked', 'harbor', { standing: 'done', finished: [piece('flow', 'The booking flow')] });
    const with1 = shownWork({ groups, workstreams: [...rows, booked] });
    expect(names(list({}, with1))).toEqual(['north shop prices (stores)', 'harbor booked archive (letter)']);
    expect([countWork(with1, NOW).done, names(list({ tab: 'done' }, with1))]).toEqual([1, ['harbor booked']]);
  });

  it('leaves out everything of a hidden group', () => {
    const shown = shownWork({ groups, workstreams: rows });
    expect(shown.rows.map(({ id }) => id)).not.toContain('past');
    expect(countWork(shown, NOW)).toEqual({ all: 5, needs_you: 1, done: 0, moving: 1, waiting: 1 });
  });

  it('keeps to one group when the app is set to it', () => {
    expect(names(list({}, shownWork({ groups, workstreams: rows }, 'harbor')))).toEqual(['harbor archive (letter)']);
  });

  it('shows pinned ones once, above their groups, and never folds one', () => {
    const pinned = rows.map((one) => (one.id === 'letter' ? { ...one, pinned: true } : one));
    expect(names(list({}, shownWork({ groups, workstreams: pinned })))).toEqual(['pinned letter', 'north shop prices (stores)', 'harbor archive']);
  });

  it('folds nothing when the whole work rests, on a tab and in a search', () => {
    const resting = rows.map((one) => stands(one, 'quiet'));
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
    expect(firstToShow(list({}, shownWork({ groups, workstreams: pinned })), NOW)).toEqual({ kind: 'work', id: 'shop' });
    expect(firstToShow([], NOW)).toBeNull();
  });
});

describe('when the person is needed', () => {
  const on = (day: number, more: Partial<WorkstreamNeed> = {}) => need('File the grant', { day: `2026-12-${day}`, ...more });
  const at = (day: number, hours: number) => on(day, { at: new Date(2026, 11, day, hours).toISOString() });
  const dated = [
    row('moves', 'north'), row('undated', 'north', { nextNeeded: need('Look at it') }), row('tuesday', 'north', { nextNeeded: on(29) }), row('friday', 'harbor', { nextNeeded: on(25) }),
    row('evening', 'north', { standing: 'needs_you', nextNeeded: at(24, 20) }), row('noon', 'harbor', { standing: 'needs_you', nextNeeded: at(24, 13) }), row('late', 'harbor', { standing: 'needs_you', nextNeeded: on(21) }),
    row('ready', 'north', { standing: 'done', finished: [piece('flow', 'The booking flow')] }), row('rests', 'harbor', { standing: 'quiet', nextNeeded: on(29) }), row('sleeps', 'harbor', { standing: 'quiet' }),
  ];
  const shown = shownWork({ groups: [groups[0], { ...groups[1], nextNeeded: on(25, { what: 'Renew the certificate' }) }], workstreams: dated });
  const byDay = (more: Partial<ListedWork> = {}, of = shown) => list({ tab: 'needs_you', ...more }, of)
    .map(({ name, day, count, rows: its, groups: whole }) => {
      const lines = its.map(({ row: { id } }) => id);
      for (const { group: { id }, under } of [...whole].reverse()) lines.splice(under, 0, `+${id}`);
      return [name, day?.standing, count, ...lines].join(' ');
    });
  const withNeeds = (...its: (WorkstreamNeed | null)[]) => ({ ...shown, groups: shown.groups.map((one, index) => ({ ...one, nextNeeded: its[index] })) });

  it('puts the tab under one heading for each day, the first need first, and none of an empty day', () => {
    expect(byDay()).toEqual(['Overdue overdue 1 late', 'Today today 2 noon evening', 'Tomorrow later 2 friday +harbor', 'Tue 29 Dec later 2 tuesday rests', 'No date no_date 1 undated']);
  });

  it('puts what is in no workstream among the rows of its day, where its hour belongs, and keeps it there', () => {
    const [both, order] = [withNeeds(at(24, 9), at(24, 16)), orderOf(list({ tab: 'needs_you' }, withNeeds(null, at(24, 16))))];
    expect(byDay({}, both).slice(0, 2)).toEqual(['Overdue overdue 2 late +north', 'Today today 3 noon +harbor evening']);
    expect(byDay({ order }, withNeeds(null, at(24, 23)))[1]).toBe('Today today 3 noon +harbor evening');
  });

  it('counts in the tab only what needs them today, with what is in no workstream', () => {
    expect(countWork(shown, NOW)).toEqual({ all: 10, needs_you: 3, done: 1, moving: 4, waiting: 0 });
    expect(countWork({ ...shown, groups: [{ ...groups[1], nextNeeded: on(24) }] }, NOW).needs_you).toBe(4);
  });

  it('leaves the groups as they are, puts the first need first in each, with what is finished before a later day, and folds no row that has one', () => {
    expect(names(list({}, shown))).toEqual(['north evening ready tuesday undated moves', 'harbor late noon friday rests (sleeps)']);
  });

  it('moves up by itself at midnight, also while the list keeps its places', () => {
    const [tomorrow, order] = [{ nowMs: NOW + 86_400_000 }, orderOf(list({ tab: 'needs_you' }, shown))];
    expect(byDay(tomorrow).slice(0, 2)).toEqual(['Overdue overdue 3 late noon evening', 'Today today 2 friday +harbor']);
    expect(byDay({ ...tomorrow, order })).toEqual(byDay(tomorrow));
  });

  it('goes under an earlier day at once and keeps its place there, but stays where it is while it is dealt with or has more time', () => {
    const order = orderOf(list({ tab: 'needs_you' }, shown));
    const others = ['Overdue overdue 1 late', 'Tomorrow later 2 friday +harbor', 'No date no_date 1 undated'];
    /** Every day but those that are always the same. */
    const with1 = (nextNeeded: WorkstreamNeed | null, its = on(25, { what: 'Renew the certificate' })) => {
      const of = shownWork({ groups: [groups[0], { ...groups[1], nextNeeded: its }], workstreams: dated.map((one) => (one.id === 'tuesday' ? { ...one, nextNeeded } : one)) });
      const sections = list({ tab: 'needs_you', order }, of);
      takeIn(order, sections);
      return byDay({ order }, of).filter((line) => !others.includes(line));
    };
    const here = (count: number) => ['Today today 2 noon evening', `Tue 29 Dec later ${count} tuesday rests`];
    // The heading counts only what still belongs under it, as the line over the list and the tab do
    expect([with1(on(29)), with1(on(30)), with1(null)]).toEqual([here(2), here(1), here(1)]);
    // Its agent asks something now, and once that is answered it is not Tuesday again under the hand of the person
    const moved = (count: number) => [`Today today ${count} noon evening tuesday`, 'Tue 29 Dec later 1 rests'];
    expect([with1(need('Pick a colour', { now: true })), with1(on(29)), with1(null)]).toEqual([moved(3), moved(2), moved(2)]);
    // The line of a group goes too
    expect(with1(null, on(20))).toEqual(['Overdue overdue 2 late +harbor', ...moved(2).slice(0, 1), 'Tomorrow later 1 friday', ...moved(2).slice(1)]);
  });

  it('keeps its places in a group whatever its rows need the person for', () => {
    const order = orderOf(list({}, shown));
    const asked = { ...shown, rows: shown.rows.map((one) => (one.id === 'moves' ? { ...one, standing: 'needs_you' as const, nextNeeded: need('Pick a colour', { now: true }) } : one)) };
    expect(names(list({ order }, asked))[0]).toBe('north evening ready tuesday undated moves');
    expect(names(list({}, asked))[0]).toBe('north moves evening ready tuesday undated');
  });

  it('lists the work of a server that says nothing of it', () => {
    const before = ({ nextNeeded: _next, thenNeeded: _then, ...one }: FoundWorkstream | WorkGroup) => one;
    const old = { groups: shown.groups.map((one) => before(one) as WorkGroup), rows: [row('asks', 'north', { standing: 'needs_you' }), row('moves', 'north')].map((one) => before(one) as FoundWorkstream) };
    expect([names(list({}, old)), names(list({ tab: 'needs_you' }, old)), countWork(old, NOW).needs_you]).toEqual([['north asks moves'], ['no_date asks'], 1]);
    expect(names(list({ query: 'moves' }, old))).toEqual(['north moves']);
  });

  it('keeps the line of a group where it is once that is dealt with, also of one that came in since', () => {
    const [renew, look] = [on(25, { what: 'Renew the certificate' }), need('Look at the new colours', { now: true })];
    const order = orderOf(list({ tab: 'needs_you' }, withNeeds(null, renew)));
    const both = list({ tab: 'needs_you', order }, withNeeds(look, renew));
    takeIn(order, both);
    const lines = (...its: (WorkstreamNeed | null)[]) => byDay({ order }, withNeeds(...its)).filter((line) => line.includes('+'));
    expect([lines(look, renew), lines(null, null)]).toEqual([
      ['Today today 3 noon evening +north', 'Tomorrow later 2 friday +harbor'], ['Today today 2 noon evening +north', 'Tomorrow later 1 friday +harbor'],
    ]);
    expect(byDay({}, withNeeds(null, null)).join()).not.toContain('+');
  });

  it('lists a group that needs the person for a thread of its own, before those that do not need them today, and keeps that line too', () => {
    const three = (one: WorkstreamNeed | null) => shownWork({ groups: [...groups, group('fern', 'Fern & Field', { nextNeeded: one })], workstreams: [row('moves', 'north'), row('archive', 'harbor')] });
    const lines = (one: WorkstreamNeed | null, more: Partial<ListedWork> = {}) => list(more, three(one)).map(({ id, loose, nextNeeded }) => [id, loose && looseLine(loose), nextNeeded?.what ?? nextNeeded]);
    const [now, later] = [need('Pick a colour', { now: true }), on(29)];
    const rest = [['north', null, undefined], ['harbor', null, undefined]];
    expect([lines(now), lines(later), lines(null)]).toEqual([[['fern', '', 'Pick a colour'], ...rest], [...rest, ['fern', '', 'File the grant']], rest]);
    expect(lines(null, { order: orderOf(list({}, three(now))) })).toEqual([['fern', '', null], ...rest]);
    // A search finds it by its words, and no other tab has it
    expect([lines(now, { query: 'colour' }), lines(now, { query: 'zebra' }), lines(now, { tab: 'moving' })]).toEqual([[['fern', '', 'Pick a colour']], [], rest]);
    // Its tasks have none of those words, so the line does not count them
    const counted = shownWork({ groups: [group('fern', 'Fern & Field', { loose: { tasks: 3, pullRequests: 1 }, nextNeeded: now })], workstreams: [] });
    expect([list({}, counted), list({ query: 'colour' }, counted)].map(([{ loose }]) => looseLine(loose!))).toEqual(['3 tasks and 1 pull request', '']);
  });

  it('begins with the first one there, which by day can be what is in no workstream, and the arrow keys go through all of them', () => {
    const [late, harbor] = [{ kind: 'work', id: 'late' }, { kind: 'group', id: 'harbor' }];
    const early = withNeeds(null, on(20));
    expect([shown, early].flatMap((of) => [list({}, of), list({ tab: 'needs_you' }, of)]).map((of) => firstToShow(of, NOW))).toEqual([late, late, late, harbor]);
    // With no workstream there is nothing else to begin with
    expect(firstToShow(list({}, shownWork({ groups: early.groups, workstreams: [] })), NOW)).toEqual(harbor);
    const stops = (tab: ListedWork['tab'], unfolded: string[] = []) => stopsIn(list({ tab }, withNeeds(null, at(24, 16))), new Set(unfolded)).map(({ kind, id }) => (kind === 'group' ? `+${id}` : id)).join(' ');
    expect(stops('needs_you')).toBe('late noon +harbor evening friday tuesday rests undated');
    // There the name of the group stands over its rows, so the keys go from row to row
    expect([stops('all'), stops('all', ['harbor'])]).toEqual(['evening ready tuesday undated moves late noon friday rests', 'evening ready tuesday undated moves late noon friday rests sleeps']);
  });

  it('finds a row by what it needs the person for', () => {
    expect(byDay({ query: 'certificate' })).toEqual(['Tomorrow later 1 +harbor']);
    expect(names(list({ query: 'grant tuesday' }, shown))).toEqual(['north tuesday']);
  });

  it('begins with a line of its own what stands in no review or task, and counts that', () => {
    const wait = { on: 'you', kind: 'late' as const, text: 'Return policy page', ref: 'NW-131', since: null, url: null, about: 'task:nw-131' };
    const alone = (one: WorkstreamNeed | null, waits: (typeof wait)[] | null = [wait]) => {
      const [beside, detail] = [one ? [one] : [], waits ? { waits } : undefined];
      return [needsAlone(beside, detail)[0]?.what ?? null, needsIn({ asks: 1, beside }, detail)];
    };
    expect(alone(on(29))).toEqual(['File the grant', 3]);
    expect([alone(on(29, { about: 'task:nw-131' })), alone(null)]).toEqual([[null, 2], [null, 2]]);
    // Its task went meanwhile, so nothing else there says it. Until all of it is read, nobody knows
    expect([alone(on(29, { about: 'task:nw-131' }), []), alone(on(29, { about: 'task:nw-131' }), null)]).toEqual([['File the grant', 2], [null, 1]]);
  });
});

describe('the places that the list keeps while a person is at work in it', () => {
  const kept = (more: Partial<ListedWork> = {}) => orderOf(list(more));
  const after = (changed: Record<string, Partial<FoundWorkstream>>, more: Partial<ListedWork> = {}, joined: FoundWorkstream[] = []) =>
    names(list(more, shownWork({ groups, workstreams: [...joined, ...rows].map((one) => ({ ...stands(one, changed[one.id]?.standing ?? one.standing), ...changed[one.id] })) })));

  it('leaves a row and its group where they are once the last question in it is answered', () => {
    expect(after({ shop: { standing: 'quiet' } })).toEqual(['harbor archive (letter)', 'north prices (stores) (shop)']);
    expect(after({ shop: { standing: 'quiet' } }, { order: kept() })).toEqual(['north shop prices (stores)', 'harbor archive (letter)']);
  });

  it('keeps it on the tab that it was answered on, and folds nothing away', () => {
    expect(after({ shop: { standing: 'moving' } }, { tab: 'needs_you', order: kept({ tab: 'needs_you' }) })).toEqual(['today shop']);
    const resting = { shop: { standing: 'quiet' }, prices: { standing: 'quiet' }, archive: { standing: 'quiet' } } as const;
    expect(after(resting, { order: kept() })).toEqual(['north shop prices (stores)', 'harbor archive (letter)']);
  });

  it('goes by the places and not by the time, when the server names them in another order', () => {
    const turned = shownWork({ groups: [...groups].reverse(), workstreams: [row('late', 'north', { standing: 'waiting' }), ...[...rows].reverse()] });
    expect(names(list({ order: kept() }, turned))).toEqual(['north shop prices late (stores)', 'harbor archive (letter)']);
  });

  it('brings a new one in after its equals, and a quiet one out of its fold once it is not quiet', () => {
    const order = kept();
    expect(after({}, { order }, [row('gifts', 'north', { standing: 'needs_you' })])).toEqual(['north shop gifts prices (stores)', 'harbor archive (letter)']);
    expect(after({ letter: { standing: 'needs_you' } }, { order })).toEqual(['north shop prices (stores)', 'harbor letter archive']);
    expect(after({ prices: { standing: 'needs_you' } }, { order: kept({ tab: 'needs_you' }), tab: 'needs_you' })).toEqual(['today shop prices']);
  });

  it('keeps the place of what came in since, once that is answered too', () => {
    const order = kept();
    const gifts = (standing: FoundWorkstream['standing']) => [row('gifts', 'north', { standing })];
    const came = shownWork({ groups, workstreams: [...gifts('needs_you'), ...rows].map((one) => (one.id === 'letter' ? stands(one, 'needs_you') : one)) });
    takeIn(order, list({ order }, came));
    const places = ['north shop gifts prices (stores)', 'harbor letter archive'];
    expect(names(list({ order }, came))).toEqual(places);
    expect(after({}, { order }, gifts('moving'))).toEqual(places);
  });

  it('gives a row that may go a place where it belongs, and keeps that one too', () => {
    const order = kept();
    const freed = { ...order, rows: new Map([...order.rows].filter(([id]) => id !== 'shop')) };
    const rests = shownWork({ groups, workstreams: rows.map((one) => (one.id === 'shop' ? stands(one, 'waiting') : one)) });
    const places = ['north prices shop (stores)', 'harbor archive (letter)'];
    expect(names(list({ order: freed }, rests))).toEqual(places);
    takeIn(freed, list({ order: freed }, rests));
    expect(after({ shop: { standing: 'needs_you' } }, { order: freed })).toEqual(places);
  });

  it('follows what the person moves, pins or dismisses', () => {
    const order = kept();
    expect(after({ shop: { groupId: 'harbor' } }, { order })).toEqual(['north prices (stores)', 'harbor shop archive (letter)']);
    expect(after({ prices: { pinned: true } }, { order })).toEqual(['pinned prices', 'north shop (stores)', 'harbor archive (letter)']);
    expect(names(list({ order }, shownWork({ groups, workstreams: rows.filter(({ id }) => id !== 'shop') })))).toEqual(['north prices (stores)', 'harbor archive (letter)']);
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
    const marked = (id: string) => (id === 'shop' ? {
      tasks: [task('NW-132', 'Show **the** *new* `price` list')],
      pullRequests: [pull(215, 'See [the **plan**](https://plan.northwind.example) for *May*')],
    } : undefined);
    expect(list({ query: 'new price', inside: marked }).flatMap(({ rows: hits }) => hits.map((h) => [h.row.id, h.found?.ref]))).toEqual([['shop', 'NW-132']]);
    expect(list({ query: 'plan may', inside: marked }).flatMap(({ rows: hits }) => hits.map((h) => [h.row.id, h.found?.ref]))).toEqual([['shop', '#215']]);
    expect(list({ query: 'plan.northwind.example', inside: marked }).flatMap(({ rows: hits }) => hits.map((h) => [h.row.id, h.found?.ref]))).toEqual([['shop', '#215']]);
  });

  it('finds somebody who has something to do there, and says what, whether the row names them or not', () => {
    const wait = { on: 'Theo', kind: 'review' as const, text: 'Checkout in one step', ref: '#214', since: null, url: null, about: null };
    const holds = (id: string) => (id === 'shop' ? { ...inside(id)!, waits: [{ ...wait, on: 'you' }, wait, { ...wait, kind: 'late' as const, text: 'Return policy page', ref: 'NW-131' }] } : undefined);
    const by = (query: string, waitsOn: string[] = [], name = 'Online shop') => list({ query, inside: holds }, shownWork({ groups, workstreams: rows.map((one) => (one.id === 'shop' ? { ...one, waitsOn, name } : one)) }))
      .flatMap(({ rows: hits }) => hits.map((hit) => hit.found));
    const review = { kind: 'pull_request', ref: '#214', text: 'Theo: Checkout in one step' };
    expect([by('theo'), by('theo', ['Theo']), by('theo shop', ['Theo', 'Mira']), by('mira theo', ['Theo', 'Mira'])]).toEqual([[review], [review], [review], [review]]);
    expect(by('policy theo')).toEqual([{ kind: 'task', ref: 'NW-131', text: 'Theo: Return policy page' }]);
    // The name of the work says enough
    expect(by('theo', [], 'Texts by Theo')).toEqual([null]);
    // The thing itself, once nobody is asked for
    expect(by('checkout')).toEqual([{ kind: 'pull_request', ref: '#214', text: 'Checkout in one step' }]);
  });

  it('names of several things the one with the other words too, and none where the row says all of them already', () => {
    const wait = (on: string, text: string) => ({ on, kind: 'late' as const, text, ref: 'NW-1', since: null, url: null, about: null });
    const waits = [wait('Theo', 'Return policy page'), wait('Theo', 'Checkout in one step'), wait("O'Brien", 'Gift cards'), wait('Mira', 'Pictures')];
    const by = (query: string, only = waits, next = 'Review the checkout') => {
      const shop = row('shop', 'north', { name: 'Online shop', next: { text: next, url: null }, places: [] });
      return list({ query, inside: () => ({ tasks: [], pullRequests: [], waits: only }) }, shownWork({ groups, workstreams: [shop] })).flatMap(({ rows: hits }) => hits.map((hit) => hit.found?.text ?? null));
    };
    expect([by('theo checkout'), by('the checkout'), by("o'brien"), by('brien gift')]).toEqual([['Theo: Checkout in one step'], ['Theo: Checkout in one step'], ["O'Brien: Gift cards"], ["O'Brien: Gift cards"]]);
    expect(by('the checkout', waits.slice(0, 1))).toEqual([null]);
    // One thing for each of them, so the first has to do
    expect(by('theo mira')).toEqual(['Theo: Return policy page']);
    // Letters from the middle of a name are not somebody
    expect(by('heo')).toEqual([]);
  });

  it('finds what an agent finished by its name, how to look at it and its conversation, and shows a line only for what the row does not', () => {
    const booked = row('booked', 'north', {
      standing: 'done', status: 'It is ready.', next: { text: 'Ship it', url: null },
      finished: [piece('flow', 'The booking flow', { look: 'Open it on a phone', thread: 'Calendar' }), piece('list', 'The price list', { look: 'Read the first page' })],
    });
    const by = (query: string) => list({ query }, shownWork({ groups, workstreams: [booked] })).flatMap(({ rows: hits }) => hits.map(({ found: line }) => line && [line.kind, line.text]));
    expect([by('booking'), by('on a phone')]).toEqual([[null], [null]]);
    expect([by('calendar'), by('price list'), by('first page')]).toEqual([[['finished', 'Calendar']], [['finished', 'The price list']], [['finished', 'Read the first page']]]);
    // The row says what is finished in place of these two
    expect([by('ready'), by('ship')]).toEqual([[], []]);
  });

  it('finds a workstream by what it is about without a line for it, and nothing for other words', () => {
    expect(found('1998')).toEqual([['archive', null]]);
    expect(found('zebra')).toEqual([]);
  });

  it('shows the words that the person wrote about a workstream, before a task that holds them too', () => {
    const written = rows.map((one) => (one.id === 'shop' ? { ...one, context: 'The new shop.\nEverything about the return of a parcel belongs here, and Mira writes the texts.' } : one));
    const hits = list({ query: 'shop return', inside }, shownWork({ groups, workstreams: written })).flatMap(({ rows: shown }) => shown);
    expect(hits.map(({ row: { id }, found: by }) => [id, by])).toEqual([['shop', { kind: 'context', ref: null, text: '… shop. Everything about the return of a parcel belongs here, and Mira writes the texts.' }]]);
  });

  it('shows a group by what the person wrote about it, with none of its workstreams', () => {
    const told = [group('north', 'Northwind', { context: 'The coffee roasters' }), groups[1]];
    const sections = list({ query: 'roasters' }, shownWork({ groups: told, workstreams: rows }));
    expect(sections.map(({ id, count, found: by }) => [id, count, by])).toEqual([['north', 0, 'The coffee roasters']]);
    expect(list({ query: 'roasters', tab: 'moving' }, shownWork({ groups: told, workstreams: rows }))).toEqual([]);
  });

  it('finds what belongs to no workstream, names the newest of it, and counts only what has the words', () => {
    const big = [group('north', 'Northwind', { loose: { tasks: 3, pullRequests: 1 } }), groups[1]];
    const without = (id: string) => (id === 'north' ? {
      tasks: [task('NW-140', 'Renew the certificate'), task('NW-90', 'Old certificate'), task('NW-12', 'Clean up')], pullRequests: [pull(41, 'Certificate from a file')],
    } : undefined);
    const looseOf = (query: string, tab: ListedWork['tab'] = 'all') => list({ query, without, tab }, shownWork({ groups: big, workstreams: rows }))
      .filter(({ loose }) => loose).map(({ id, loose, looseFound }) => [id, loose, looseFound]);
    const first = { kind: 'task', ref: 'NW-140', text: 'Renew the certificate' };
    expect(looseOf('certificate')).toEqual([['north', { tasks: 2, pullRequests: 1 }, { first, words: 'certificate' }]]);
    expect(looseOf('certificate', 'moving')).toEqual([]);
  });

  it('finds a pull request by the name that the page gives to its reviewer, and not only by the one of GitHub', () => {
    const cards = { ...pull(209, 'Gift cards'), reviewers: ['tlindqvist'] };
    const waits = [{ on: 'Theo', kind: 'review' as const, text: cards.title, ref: '#209', since: null, url: cards.url, about: null }];
    expect([pullsWith('theo', [cards, pull(1, 'x')], waits), pullsWith('lindqvist', [cards], waits), pullsWith('theo', [cards])]).toEqual([[cards], [cards], []]);
    const loose = list({ query: 'theo', without: () => ({ tasks: [], pullRequests: [cards], waits }) }, shownWork({ groups: [group('north', 'Northwind', { loose: { tasks: 0, pullRequests: 1 } })], workstreams: [] }));
    expect(loose.map(({ looseFound }) => looseFound?.first.ref)).toEqual(['#209']);
  });

  it('lets the name of a group narrow down what belongs to no workstream, and finds by that name only what has it too', () => {
    const big = [groups[0], group('harbor', 'Harbor Studio', { loose: { tasks: 2, pullRequests: 0 } })];
    const without = (id: string) => (id === 'harbor' ? { tasks: [task('HS-3', 'Studio lights'), task('HS-4', 'Door sign')], pullRequests: [] } : undefined);
    const looseOf = (query: string, all = big) => list({ query, without }, shownWork({ groups: all, workstreams: rows })).flatMap(({ looseFound }) => (looseFound ? [[looseFound.first.ref, looseFound.words]] : []));
    expect(looseOf('harbor sign')).toEqual([['HS-4', 'sign']]);
    expect(looseOf('stud')).toEqual([['HS-3', 'stud']]);
    expect(looseOf('harbor')).toEqual([]);
    // All of it went to workstreams since it was read
    expect(looseOf('sign', groups)).toEqual([]);
    // Letters from the middle of the name are no word of it, and a hyphen parts two of them
    expect([looseOf('tudi sign'), looseOf('stud sign')]).toEqual([[], [['HS-4', 'sign']]]);
    expect(looseOf('studio sign', [groups[0], { ...big[1], name: 'Harbor-Studio' }])).toEqual([['HS-4', 'sign']]);
  });

  it('cuts a long text before the words that it was found by, whatever their accents', () => {
    expect(partWith(['cafe'], 'Alles über das Café')).toBe('Alles über das Café');
    expect(partWith(['billing'], 'One two three four five six seven eight nine billing and the rest')).toBe('… five six seven eight nine billing and the rest');
    expect(partWith(['nowhere'], 'Short')).toBe('Short');
  });
});

describe('what a person picks one from', () => {
  it('finds a group by a part of its name, never a hidden one, and knows a name that is there already', () => {
    const named = (query: string) => { const { found, same } = groupsNamed(groups, query); return [found.map(({ id }) => id), same]; };
    expect(named('')).toEqual([['north', 'harbor'], false]);
    expect(named('studio')).toEqual([['harbor'], false]);
    expect(named(' HARBOR studio ')).toEqual([['harbor'], true]);
    // One that is hidden cannot be picked, so its name makes a new one
    expect(named('old')).toEqual([[], false]);
  });

  it('puts those with a like name first, then those of the same group, and leaves out itself and what is hidden', () => {
    const all = [
      row('texts', 'harbor', { name: 'Texts' }), row('own', 'north', { name: 'Online shop' }), row('near', 'north', { name: 'Billing' }),
      row('like', 'harbor', { name: 'Shop for partners' }), row('hidden', 'old', { name: 'Online shop' }),
    ];
    expect(otherWork(all[1], all, groups).map(({ row: { id }, groupName }) => [id, groupName])).toEqual([['like', 'Harbor Studio'], ['near', 'Northwind'], ['texts', 'Harbor Studio']]);
    expect(otherWork(all[1], all, groups, 'harbor te').map(({ row: { id } }) => id)).toEqual(['texts']);
    // Enter takes the first one, so the one that is called just that stands before a longer name
    const billing = [row('own', 'north', { name: 'Bill reader' }), row('long', 'north', { name: 'Billing app' }), row('exact', 'harbor', { name: 'Billing' })];
    expect(otherWork(billing[0], billing, groups, 'billing').map(({ row: { id } }) => id)).toEqual(['exact', 'long']);
    expect(groupsNamed([group('labs', 'Lumen Labs'), group('lumen', 'Lumen')], 'lumen').found.map(({ id }) => id)).toEqual(['lumen', 'labs']);
  });

  it('shows a repository or project of others once, those of the same group first, and none that is there already or hidden', () => {
    const shared = place('api', 'northwind/api', { shared: true });
    const all = [
      row('texts', 'harbor', { name: 'Texts', places: [place('board', 'Texts', { kind: 'plane' }), place('web', 'harbor/web')] }),
      row('own', 'north', { places: [place('shop', 'northwind/shop')] }),
      row('near', 'north', { name: 'Billing', places: [shared, place('shop', 'northwind/shop'), place('app', 'northwind/web-app')] }),
      row('next', 'north', { places: [shared] }), row('past', 'old'),
    ];
    const found = (query?: string) => otherPlaces(all[1], all, groups, query).map(({ place: { id }, holder }) => `${id} of ${holder.id}`);
    expect(found()).toEqual(['api of near', 'app of near', 'web of texts', 'board of texts']);
    expect(found('harbor texts')).toEqual(['web of texts', 'board of texts']);
    // Enter takes the first one, so the one that is called just that stands before a longer name
    expect(found('web')).toEqual(['web of texts', 'app of near']);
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
      pullRequests: [],
    }, today);
    expect(tasks.map(({ issueKey }) => issueKey)).toEqual(['A-3', 'A-4', 'A-2', 'A-1']);
    expect(done.map(({ issueKey }) => issueKey)).toEqual(['A-5', 'A-6']);
  });

  it('begins the panel with the first part that has something in it, and takes a part that was asked for while there is one', () => {
    const at = (more: Partial<FoundWorkstream>, on: string | null = null) => {
      const one = row('shop', 'north', more);
      return partsOf({ ...one, beside: one.nextNeeded ? [one.nextNeeded] : [] }, on === null ? undefined : { waits: [{ on, kind: 'late', text: 'x', ref: null, since: null, url: null, about: null }] });
    };
    const pulls = { counts: { threads: 1, tasks: 0, pullRequests: 2 } };
    expect([at({ asks: 1, ...pulls }), at(pulls, 'you'), at(pulls, 'Theo'), at({}, 'Theo')]).toEqual([['needs', 'pulls', 'about'], ['needs', 'pulls', 'about'], ['pulls', 'about'], ['about']]);
    // Before it is read, the row is all that is known. What needs the person and stands in no list has a line of its own
    expect([at({ standing: 'needs_you' }), at({ standing: 'needs_you' }, 'Theo'), at({ nextNeeded: need('File the grant', { day: '2026-12-29' }) })]).toEqual([['needs', 'about'], ['needs', 'about'], ['needs', 'about']]);
    expect([partShown(['pulls', 'about'], null), partShown(['pulls', 'about'], 'about'), partShown(['pulls', 'about'], 'needs')]).toEqual(['pulls', 'about', 'pulls']);
    // What is finished comes after a question and before the rest
    const finished = [piece('flow', 'The booking flow')];
    expect([at({ finished, asks: 1, ...pulls }), at({ finished, ...pulls })]).toEqual([['needs', 'done', 'pulls', 'about'], ['done', 'pulls', 'about']]);
    // A question that has time stands after it, as in the list
    expect(at({ finished, standing: 'done', asks: 1, ...pulls })).toEqual(['done', 'needs', 'pulls', 'about']);
  });

  it('puts the pull requests that need something first, also those of a task', () => {
    const [mine, sketch] = [pull(7, 'Review me', [waitsOn('Theo'), pill('review_by_you')]), pull(8, 'A first sketch', [pill('draft')])];
    const { pullRequests } = contentsOf({
      tasks: [task('A-4', 'Under review', { pullRequests: [mine] })],
      pullRequests: [
        sketch, pull(9, 'Nothing said'), pull(10, 'Good to go', [pill('ready_to_merge')]), pull(11, 'With somebody', [waitsOn('Theo')]),
        pull(12, 'Broken', [waitsOn('Theo'), pill('checks_failing')]), mine,
      ],
    }, today);
    expect(pullRequests.map(({ number }) => number)).toEqual([7, 12, 11, 10, 9, 8]);
    expect([pullTurn(mine), pullTurn(sketch), pullTurn({ pills: [] })]).toEqual(['you', 'idle', 'open']);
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
