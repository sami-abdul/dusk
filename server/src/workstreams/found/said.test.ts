import { describe, expect, it } from 'vitest';
import { askPlan, but } from '../../__tests__/made-up-plan.js';
import { apart, away, busy, machine, neighbours, NOW, pull, row, thread } from '../../__tests__/made-up-work.js';
import type { FoundWorkstream } from '../../types.js';
import { brought, dismissed, restored, sayOf } from './changes.js';
import type { KeptWorkstream } from './kept.js';
import { layOver } from './last.js';
import { listOf, looking, type FoundList, type Listed, type Sight } from './look.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import { asSaid, callsOf } from './said.js';
import { shareOut, type Share } from './shares.js';
import { atOnce } from './slices.js';
import type { StoredGroup } from './store.js';

/*
 * What the person said, laid over the rows of a look. A plan gets the list like this and goes on from it, and a later look
 * can cut the rows in another way. Neither takes anything back.
 */

type Kept = readonly KeptWorkstream[];

const sight = atOnce(looking(busy()));
const { work } = sight;
const PLATFORM = 'repository:github.com/northwind/platform';
const RETURNS = 'plane:planeProjects:shop-returns';
const titleOf = (ref: string) => work.threads.get(ref)!.title;

/** A list with what is stored of it, as it stands between two looks. */
class Standing {
  readonly kept: Kept;
  readonly groups: StoredGroup[];

  constructor(readonly list: FoundList, readonly life: Sight, groups: readonly StoredGroup[] = []) {
    const inList = new Set(list.rows.map(({ one }) => one.id));
    // The finder keeps how each one of the list is on the screen.
    this.kept = list.kept.map((one) => ({ ...one, shown: inList.has(one.id) ? ({} as FoundWorkstream) : null }));
    this.groups = [...groups, ...list.groups.filter(({ id }) => !groups.some((one) => one.id === id)).map(({ id, key, name }) => ({ id, configured: false, key, foundName: name, givenName: null, context: null }))];
  }

  /** The list after a change, and after another look when there is one. */
  then(change: (now: Standing) => Kept = ({ kept }) => kept, seen: Sight = this.life, groups = this.groups): Standing {
    return new Standing(listOf(seen, { kept: change(this), groups, rows: this.list.rows, away: away(), asked: false }), this.life, groups);
  }

  /** What a plan gets. */
  get said() {
    return asSaid(this.life, { kept: this.kept, groups: this.groups });
  }

  row = (name: string): Listed['one'] => {
    const row = this.list.rows.find(({ one }) => one.name === name);
    if (!row) throw new Error(`Nothing is called "${name}" among ${this.names.join(', ')}`);
    return row.one;
  };
  id = (name: string) => this.row(name).id;
  group = (name: string) => this.groups.find((one) => (one.givenName ?? one.foundName) === name)?.id ?? name.toLowerCase();
  get names() {
    return this.list.rows.map(({ one }) => one.name).sort();
  }
}
/** The same life with one more thread of the person's. */
const withThread = (title: string, project: string): Sight => {
  const { machines, ...rest } = busy();
  return atOnce(looking({ ...rest, machines: machines.map((one) => (one.label === 'Studio' ? machine('Studio', [...one.projects], [...one.threads, thread(project, title, { id: 'later', made: 5, moved: 0 })]) : one)) }));
};
const begin = (seen: Sight) => new Standing(listOf(seen, { kept: [], groups: [], rows: [], away: away(), asked: true }), seen);
const first = begin(sight);
const bordered = begin(atOnce(looking(apart())));

const say = (name: string, more: Parameters<typeof sayOf>[2]) => ({ kept, id }: Standing) => sayOf(kept, id(name), more);
const dismiss = (name: string, why: 'out_of_date' | 'wrong') => ({ kept, list, id, row }: Standing) => dismissed(kept, list.rows, id(name), { why, of: null, group: row(name).group });
const merge = (name: string, into: string) => ({ kept, list, id, row }: Standing) => dismissed(kept, list.rows, id(name), { why: 'duplicate', of: id(into), group: row(name).group });
const holdersOf = (place: string, { rows }: FoundList) => rows.filter(({ one }) => one.places.some(({ id }) => id === place)).map(({ one }) => one.id);
const move = (place: string, from: string, to: string) => ({ kept, list, id, row }: Standing) => brought(kept, id(to), row(from).places.find((one) => one.id === place)!, holdersOf(place, list));
const makeNew = (name: string, group: string, place: string, from: string) => ({ kept, list, row, group: groupOf }: Standing) => brought([...kept, {
  id: 'made', name, namedBy: 'rule', group: groupOf(group), threads: [], places: [], seenAt: '2026-12-24', shown: null, given: { name, group: groupOf(group), stays: true },
}], 'made', row(from).places.find((one) => one.id === place)!, holdersOf(place, list));

const idsOf = ({ threads, tasks, pulls }: Share) => [threads.map(({ ref }) => ref).sort(), tasks.map(({ id }) => id).sort(), pulls.map(({ id }) => id).sort()];
/** All that somebody can see of a list, whoever sorted it. */
const seen = ({ list }: Standing) => ({
  rows: list.rows.map(({ one, share }) => ({
    ...one, namedBy: null, shown: null, threads: [...one.threads].sort(), places: one.places.map((place) => JSON.stringify([place.id, place.part, place.main ?? false, [...place.tasks ?? []].sort()])).sort(),
    share: idsOf(share!),
  })).sort((a, b) => a.name.localeCompare(b.name)),
  loose: [...list.loose].map(([id, { tasks, pulls }]) => [id, tasks.map((one) => one.id).sort(), pulls.map((one) => one.id).sort()]).sort(),
  heads: [...list.heads].sort(), dismissed: [...list.dismissed].sort(),
});

const CHANGES: [string, (now: Standing) => Kept][] = [
  ['nothing', ({ kept }) => kept],
  ['a name', say('Billing', { name: 'Money in' })],
  ['another group', ({ kept, id, group }) => sayOf(kept, id('Data cleanup'), { group: group('Contoso') })],
  ['a context that names a repository', say('Data cleanup', { context: 'The scripts are in northwind/platform.' })],
  ['a context that names a project', say('Website relaunch', { context: 'The project Shop – Returns is part of it.' })],
  ['a project in another one', move(RETURNS, 'Shop', 'Website relaunch')],
  ['a part of a project in another one', move('linear:linearProjects:platform', 'Billing', 'Reports')],
  ['a shared repository for one alone', move(PLATFORM, 'Billing', 'Billing')],
  ['a new one made of a project', makeNew('Returns', 'Contoso', RETURNS, 'Shop')],
  ['a duplicate', merge('Staff portal', 'Billing')],
  ['a duplicate in another group', merge('Data cleanup', 'Shop')],
  ['one out of date', dismiss('Billing', 'out_of_date')],
  ['the only one of a machine out of date', dismiss('Patient app', 'out_of_date')],
  ['one that is wrong', dismiss('Lisbon trip', 'wrong')],
  ['one brought back', (now) => restored(dismiss('Billing', 'wrong')(now), now.id('Billing'))],
];

const CUTS = 'repository:github.com/abc-laboratories/recorder';
/** What the person puts across the border of a client that is kept apart. */
const ACROSS: typeof CHANGES = [
  ['one that goes to another group', say('Intake', { group: 'globex' })],
  ['one that comes from another group', say('Invoices', { group: 'abc' })],
  ['a duplicate', merge('Intake', 'Invoices')],
  ['a repository', move(CUTS, 'Recorder', 'Invoices')],
  ['a new one made of a repository', makeNew('Cuts', 'Globex', CUTS, 'Recorder')],
  ['a project', move('plane:planeProjects:recorder', 'Recorder', 'Invoices')],
  ['a context that names a project', say('Invoices', { context: 'The project Recorder is part of it.' })],
];

describe('the list that a plan gets', () => {
  it.each(CHANGES)('is the one on the page, and knows the row of the look under each: %s', (name, change) => {
    const { said: { sorted, was }, list: { ids, rows } } = first.then(change);
    const line = (one: Pick<SortedWorkstream, 'name' | 'group' | 'threads' | 'places'>) => [one.name, ids.get(one.group) ?? one.group, one.threads.filter((ref) => work.threads.get(ref)!.own).sort(), [...new Set(one.places.map(({ id }) => id))].sort()] as const;
    const listed = (all: readonly Parameters<typeof line>[0][]) => all.map(line).sort(([a], [b]) => a.localeCompare(b));
    expect(listed(sorted.workstreams)).toEqual(listed(rows.map(({ one }) => one)));
    const isFound = (row: SortedWorkstream) => sight.sorted.workstreams.includes(was(row)!);
    expect(sorted.workstreams.filter((row) => !isFound(row)).map((one) => one.name)).toEqual(name === 'a new one made of a project' ? ['Returns'] : []);
  });

  /** A plan that changes nothing leaves everything where it was, and has read of each row what is on the screen. */
  const stands = async (now: Standing) => {
    const { life, list, said: { sorted: sent } } = now;
    const read = [...shareOut(life.work, sent.workstreams, sent.homes).of].map(([{ name }, share]) => [name, idsOf(share)] as const);
    expect(Object.fromEntries(read)).toEqual(Object.fromEntries(list.rows.map(({ one, share }) => [one.name, idsOf(share!)])));
    const theirs = { hidden: new Set<string>(), called: callsOf(life, now) };
    const { result: { last } } = await askPlan(life.facts, (ids) => ids.same(), { ...theirs, saying: (sorted) => asSaid({ ...life, sorted }, now) });
    const later: Sight = { ...life, sorted: atOnce(layOver(life.facts, life.work, { ...theirs, sorted: life.sorted }, last!)).sorted };
    const again = now.then(undefined, later);
    for (const all of [again, again.then(undefined, later)]) expect(seen(all)).toEqual(seen(now));
  };

  it.each(CHANGES)('comes to the same list when a plan changes nothing: %s', (_name, change) => stands(first.then(change)));

  it.each(ACROSS)('does so when the person puts something across the border of a client that is kept apart: %s', async (_name, change) => {
    const now = bordered.then(change);
    expect(seen(now)).not.toEqual(seen(bordered));
    await stands(now);
    // It can go on from there, too.
    await stands(now.then(say('Lab orders', { group: 'globex' })));
  });

  it('keeps all of a row that the person put across such a border, and of one that a plan puts into that', async () => {
    const { life, list, ...now } = bordered.then(say('Intake', { group: 'globex' }));
    const { result: { sorted: { workstreams, homes } } } = await askPlan(life.facts, (ids) => but(ids, [{ name: 'Front desk', group: ids.group('Globex'), has: ids.rows('Intake', 'Invoices') }]), {
      saying: (sorted) => asSaid({ ...life, sorted }, now),
    });
    const its = new Map([...shareOut(life.work, workstreams, homes).of].map(([{ name, group }, share]) => [name, [group, ...idsOf(share)]]));
    for (const name of ['Intake', 'Invoices']) expect([name, its.get(name)]).toEqual([name, ['globex', ...idsOf(list.rows.find(({ one }) => one.name === name)!.share!)]]);
    expect(its.has('Front desk')).toBe(false);
  });

  it.each([['threads', 'repository:github.com/orbit-tools/cli', 71], ['tasks', 'linear:linearProjects:orbit-tools', 72]])('has what they opened for a client that is kept apart when the person moves a place with its %s', async (_what, place, number) => {
    const { machines: [one], board, ...rest } = apart();
    const at = 'abc-laboratories/abc-api';
    const life = begin(atOnce(looking({
      ...rest, machines: [{ ...one, threads: [...one.threads, thread('cli', 'Share the flag', { by: 'agent', pulls: [[at, 71, 'Share the flag']] })] }],
      board: [...board.filter(({ title }) => title !== 'Orbit tools'), row('linear:linearProjects', 'Orbit tools', null, [['GLO-7', 'Name the release', { pulls: [pull(at, 72, 'Name the release')] }]], 'globex')],
    })));
    const from = life.list.rows.find(({ one: its }) => its.places.some(({ id }) => id === place))!.one.name;
    const now = life.then(move(place, from, 'Invoices'));
    expect(now.list.rows.find(({ one: { name } }) => name === 'Invoices')!.share!.pulls.map(({ shown }) => `${shown.repository} ${shown.number}`)).toContain(`${at} ${number}`);
    await stands(now);
  });

  it('has two groups whose names differ in a number alone, when the person made one of them', async () => {
    const groups: StoredGroup[] = [...first.groups, ...['Contoso 2', 'Contoso 3'].map((givenName, i) => ({ id: `made${i}`, configured: false, key: null, foundName: null, givenName, context: null }))];
    const now = first.then(say('Data cleanup', { group: 'made0' }), sight, groups).then(say('Lisbon trip', { group: 'made1' }));
    const { sorted } = now.said;
    const groupOf = (name: string) => sorted.groups.filter(({ key }) => sorted.workstreams.some((row) => row.name === name && row.group === key)).map((one) => one.name);
    expect(['Shop', 'Data cleanup', 'Lisbon trip'].map(groupOf)).toEqual([['Contoso'], ['Contoso 2'], ['Contoso 3']]);
    await stands(now);
  });

  it('is the one of the rules as long as the person said nothing', () => {
    const { sorted, settled, dismissed: gone, context } = first.said;
    const plain = ({ groups, workstreams, homes }: Sorted) => ({
      groups: groups.filter(({ key }) => workstreams.some(({ group }) => group === key) || !['work', 'personal'].includes(key)).map(({ key, name, threads }) => ({ key, name, threads: threads.toSorted() })).toSorted((a, b) => a.key.localeCompare(b.key)),
      workstreams: workstreams.map((row) => ({ ...row, places: row.places.map(({ id, part }) => ({ id, part })) })), homes: [...homes].sort(),
    });
    expect(plain(sorted)).toEqual(plain(sight.sorted));
    expect([gone, sorted.workstreams.filter((row) => settled(row) || context(row))]).toEqual([[], []]);
  });

  it('has the names and the texts of the person, and says what of each row they settled', () => {
    const groups = first.groups.map((one) => (one.foundName === 'Contoso' ? { ...one, givenName: 'Fabrikam', context: 'All for the shop.' } : one));
    const now = first.then(say('Billing', { name: 'Money in', context: 'Invoices.' }), sight, groups).then(move(RETURNS, 'Shop', 'Website relaunch')).then(merge('Exports', 'Reports'))
      .then((all) => sayOf(all.kept, all.id('Data cleanup'), { group: all.group('Fabrikam') })).then((all) => restored(dismiss('Lisbon trip', 'wrong')(all), all.id('Lisbon trip')));
    const { sorted, settled, context, groupContext } = now.said;
    const settledOf = Object.fromEntries(sorted.workstreams.flatMap((row) => {
      const all = Object.entries(settled(row) ?? {}).filter(([, yes]) => yes).map(([what]) => what);
      return all.length ? [[row.name, all]] : [];
    }));
    // Of a move, both the one that got the place and each one that it left.
    expect(settledOf).toEqual({ 'Money in': ['name'], Reports: ['parts'], Shop: ['parts'], 'Website relaunch': ['parts'], 'Data cleanup': ['group'], 'Lisbon trip': ['parts'] });
    const [money] = sorted.workstreams.filter(({ name }) => name === 'Money in');
    expect([money.others, context(money), sorted.workstreams.filter((row) => context(row)).length]).toEqual([['Billing'], 'Invoices.', 1]);
    const contoso = sorted.groups.find(({ name }) => name === 'Fabrikam')!;
    expect([contoso.key, groupContext(contoso.key), groupContext('personal')]).toEqual(['found:contoso', 'All for the shop.', null]);
    expect(sorted.workstreams.filter(({ group }) => group === contoso.key).map(({ name }) => name).sort()).toEqual(['Data cleanup', 'Shop', 'Website relaunch']);
    // The answer that a plan gives is kept with the names that it knows, so it has to know which ones are the person's.
    expect([...callsOf(sight, { groups: now.groups })]).toEqual([['found:contoso', 'Fabrikam']]);
  });

  it('tells what the person dismissed, the newest first, and has what was wrong loose in its group', () => {
    const now = first.then(dismiss('Billing', 'out_of_date')).then((all) => dismiss('Marathon training', 'wrong')(all).map((one) => (one.name === 'Marathon training' ? { ...one, given: { ...one.given, dismissed: { ...one.given!.dismissed!, at: new Date(NOW + 1e12).toISOString() } } } : one)))
      .then(merge('Exports', 'Reports'));
    const { sorted, dismissed: gone } = now.said;
    expect(gone.map(({ name, why, group, threads, places }) => [name, why, group, threads.map(titleOf), places.map(({ id }) => id).sort()])).toEqual([
      ['Marathon training', 'wrong', 'personal', ['Marathon training'], ['t3_project:Studio:home']],
      ['Billing', 'out_of_date', 'found:northwind', ['Northwind: Billing'], ['linear:linearProjects:platform', PLATFORM]],
    ]);
    const names = sorted.workstreams.map(({ name }) => name);
    expect(names.filter((name) => ['Billing', 'Marathon training', 'Exports'].includes(name))).toEqual([]);
    expect(sorted.groups.find(({ key }) => key === 'personal')!.threads.map(titleOf)).toContain('Marathon training');
    expect(sorted.groups.flatMap(({ threads }) => threads).map(titleOf)).not.toContain('Northwind: Billing');
  });

  it('goes by no words about a group that the settings file lacks by now', () => {
    const gone: StoredGroup = { id: 'gone', configured: true, key: null, foundName: null, givenName: null, context: 'The project Data cleanup, and northwind/platform.' };
    const now = first.then(undefined, sight, [gone, ...first.groups]);
    expect(seen(now)).toEqual(seen(first.then()));
    const { sorted, groupContext } = now.said;
    expect(sorted.groups.filter(({ key }) => groupContext(key) !== null)).toEqual([]);
  });

  it('has one that the person described also when nothing is in it yet', () => {
    const made: KeptWorkstream = { id: 'made', name: 'Winter sale', namedBy: 'rule', group: first.group('Contoso'), threads: [], places: [], seenAt: '2026-12-24', shown: null, given: { name: 'Winter sale', group: first.group('Contoso'), stays: true } };
    const bare = first.then(({ kept }) => [...kept, made]);
    expect([bare.names.includes('Winter sale'), bare.said.sorted.workstreams.some(({ name }) => name === 'Winter sale')]).toEqual([true, false]);
    const { sorted, settled, context } = bare.then(say('Winter sale', { context: 'Banners and mails for January.' })).said;
    const row = sorted.workstreams.find(({ name }) => name === 'Winter sale')!;
    expect([row.threads, row.places, context(row), settled(row)]).toEqual([[], [], 'Banners and mails for January.', { name: true, group: true, parts: false }]);
  });
});

describe('a look that cuts the rows in another way', () => {
  const named = (sorted: Sorted, name: string) => sorted.workstreams.find((row) => row.name === name)!;
  /** As the rules sorted it, with these rows in place of the ones of these names. */
  const cutIn = (seen: Sight, gone: string[], ...rows: SortedWorkstream[]): Sight => ({ ...seen, sorted: { ...seen.sorted, workstreams: [...seen.sorted.workstreams.filter(({ name }) => !gone.includes(name)), ...rows] } });
  const otherwise = (gone: string[], ...rows: SortedWorkstream[]) => cutIn(sight, gone, ...rows);
  const joinedIn = (seen: Sight, name: string, ...names: string[]): Sight => {
    const rows = names.map((one) => named(seen.sorted, one));
    return cutIn(seen, names, { ...rows[0], name, others: names, threads: [...new Set(rows.flatMap(({ threads }) => threads))], places: rows.flatMap(({ places }) => places).filter(({ id, part }, i, all) => all.findIndex((one) => one.id === id && one.part?.text === part?.text) === i) });
  };
  const joined = (name: string, ...names: string[]) => joinedIn(sight, name, ...names);

  it('keeps the ID and all that the person said when it only has another name', () => {
    const now = first.then(say('Billing', { name: 'Money in', context: 'Invoices.', pinned: true }));
    const later = now.then(undefined, otherwise(['Billing'], { ...named(sight.sorted, 'Billing'), name: 'Accounts', others: [] }));
    expect(later.row('Money in')).toMatchObject({ id: now.id('Money in'), context: 'Invoices.', pinned: true, namedBy: 'person' });
    expect(later.names).toEqual(now.names);
  });

  it('leaves what the person changed a row of its own when it makes one of it and another', () => {
    const now = first.then(say('Staff portal', { name: 'Shifts' })).then(say('Billing', { pinned: true }));
    const one = joined('Platform', 'Billing', 'Staff portal');
    const later = now.then(undefined, one);
    for (const all of [later, later.then(undefined, one).then(undefined, one)]) {
      expect(all.names).toEqual(now.names);
      for (const name of ['Billing', 'Shifts']) expect([name, all.row(name).id, all.row(name).threads.map(titleOf)]).toEqual([name, now.id(name), now.row(name).threads.map(titleOf)]);
    }
    // What nobody changed becomes one, as the look has it.
    const free = first.then(undefined, one);
    expect([free.names.length, free.row('Billing').threads.map(titleOf).sort()]).toEqual([first.names.length - 1, ['Northwind: Billing', 'Northwind: Staff portal']]);
  });

  it.each<[string, (now: Standing) => Kept]>([['changed', say('Exports', { pinned: true })], ['put something into', merge('Marathon training', 'Exports')]])('gives a row to the one that the person %s, also when more of it is another one', (_what, change) => {
    const now = first.then(change);
    const one = joined('Health', 'Patient app', 'Exports');
    for (const later of [now.then(undefined, one), now.then(undefined, one).then(undefined, one)]) {
      expect(later.names).toEqual(now.names.filter((name) => name !== 'Patient app'));
      expect(later.row('Exports')).toMatchObject({ id: now.id('Exports'), pinned: now.row('Exports').pinned, threads: expect.arrayContaining([...now.row('Exports').threads, ...now.row('Patient app').threads]) });
    }
  });

  it('shows a repository that the person gave to one alone in no other one, also when it makes one row of the two', () => {
    const now = [move(PLATFORM, 'Billing', 'Reports'), say('Billing', { pinned: true })].reduce((all, step) => all.then(step), first);
    const holders = ({ list: { rows } }: Standing) => rows.filter(({ one }) => one.places.some(({ id }) => id === PLATFORM)).map(({ one }) => one.name);
    expect(holders(now)).toEqual(['Reports']);
    const one = joined('Platform', 'Reports', 'Billing');
    for (const later of [now.then(undefined, one), now.then(undefined, one).then(undefined, one)]) expect([later.names, holders(later)]).toEqual([now.names, ['Reports']]);
  });

  it('gives a duplicate to the one that it went into, also when both are one row now', () => {
    const now = first.then(merge('Staff portal', 'Billing'));
    const later = now.then(undefined, joined('Platform', 'Staff portal', 'Billing'));
    expect(later.names).toEqual(now.names);
    expect(later.row('Billing')).toMatchObject({ id: now.id('Billing'), threads: expect.arrayContaining(now.row('Billing').threads) });
    // It comes back with what it had.
    const back = later.then((all) => restored(all.kept, first.id('Staff portal')));
    expect([back.names, back.row('Staff portal').threads]).toEqual([first.names, first.row('Staff portal').threads]);
  });

  it('builds none again that the person dismissed, under whatever name', () => {
    for (const why of ['out_of_date', 'wrong'] as const) {
      const now = first.then(dismiss('Billing', why));
      for (const later of [
        now.then(undefined, otherwise(['Billing'], { ...named(sight.sorted, 'Billing'), name: 'Accounts', others: [] })),
        now.then(undefined, joined('Accounts', 'Billing', 'Staff portal')),
      ]) {
        const all = later.list.rows.flatMap(({ one }) => one.threads).map(titleOf);
        expect([why, all.includes('Northwind: Billing'), all.includes('Northwind: Staff portal')]).toEqual([why, false, true]);
      }
    }
  });

  it('leaves a neighbour what is its own when it makes one row of that and a wrong one', () => {
    const now = first.then(dismiss('Billing', 'wrong'));
    const later = now.then(undefined, joined('Accounts', 'Billing', 'Staff portal'));
    expect(later.names).toEqual(now.names);
    // What agents do for the wrong one is no work of the neighbour.
    for (const { list } of [now, later]) {
      const { one, share } = list.rows.find(({ one: { name } }) => name === 'Staff portal')!;
      expect([one.id, one.threads.map(titleOf), share!.threads.map(({ title }) => title), share!.tasks.map(({ id }) => id).sort()]).toEqual([
        first.id('Staff portal'), ['Northwind: Staff portal'], ['Northwind: Staff portal'], ['linear:NW-33', 'linear:NW-34'],
      ]);
    }
  });

  it('keeps one that the person moved something into, also when it has no row for it any more', () => {
    const now = first.then(move(RETURNS, 'Shop', 'Data cleanup'));
    const later = now.then(undefined, otherwise(['Data cleanup']));
    expect(later.row('Data cleanup')).toMatchObject({ id: now.id('Data cleanup'), places: expect.arrayContaining([expect.objectContaining({ id: RETURNS })]) });
    expect(later.row('Shop').places.map(({ id }) => id)).not.toContain(RETURNS);
  });

  it('leaves a thread where it went with its repository, also when it has no row for the one that had it', () => {
    const hangs = withThread('Why does it hang?', 'pa');
    const steps = [say('Shop', { name: 'Store' }), say('Patient app', { pinned: true }), move('repository:github.com/northwind/patient-app', 'Patient app', 'Lisbon trip')];
    const now = steps.reduce((all, step) => all.then(step, hangs), begin(hangs));
    const threads = (all: Standing) => ['Lisbon trip', 'Patient app'].map((name) => all.row(name).threads.map((ref) => hangs.work.threads.get(ref)!.title).sort());
    expect(threads(now)).toEqual([['Lisbon trip', 'Why does it hang?'], ['HQ: Northwind Patient app', 'Patient app / iOS']]);
    const later = now.then(undefined, joinedIn(hangs, 'Everything', 'Shop', 'Patient app'));
    expect([later.names, threads(later), threads(later.then(undefined, hangs))]).toEqual([now.names, threads(now), threads(now)]);
  });
});

describe('two that each have some tasks of one project', () => {
  const beside = atOnce(looking(neighbours()));
  const start = begin(beside);
  const AUTUMN = 'linear:linearProjects:autumn';
  const tasksOf = ({ list }: Standing, name: string) => list.rows.find(({ one }) => one.name === name)!.share!.tasks.map(({ id }) => id).sort();
  /** The same look without the row of the rota, whose tasks nobody has then, and with one for the servers. */
  const cut: Sight = {
    ...beside, sorted: {
      ...beside.sorted, workstreams: [...beside.sorted.workstreams.filter(({ name }) => name !== 'Staff rota'), {
        name: 'Servers', namedBy: 'rule', others: [], group: beside.sorted.workstreams.find(({ name }) => name === 'Staff rota')!.group, threads: [],
        places: [{ id: AUTUMN, part: { by: 'chosen', text: null }, tasks: ['linear:NW-5'] }, { id: PLATFORM, part: null }],
      }],
    },
  };

  it('are two things, whatever becomes of one of them', () => {
    expect([tasksOf(start, 'Order desk'), tasksOf(start, 'Staff rota')]).toEqual([['linear:NW-1', 'linear:NW-2', 'linear:OD-1', 'linear:OD-2', 'plane:REL-1'], ['linear:NW-3', 'linear:NW-4']]);
    const later = start.then(undefined, cut);
    expect([later.names.includes('Staff rota'), later.id('Servers') === start.id('Staff rota')]).toEqual([false, false]);
    // One that is out of date does not take the work of today along either.
    const gone = start.then(dismiss('Staff rota', 'out_of_date'), beside).then(undefined, cut);
    expect(tasksOf(gone, 'Servers')).toEqual(['linear:NW-5']);
  });

  it('keep their own when the person changed one that a look has no row for any more', () => {
    const later = start.then(say('Staff rota', { name: 'Shifts' }), beside).then(undefined, cut);
    expect([later.id('Shifts'), tasksOf(later, 'Shifts'), tasksOf(later, 'Servers'), tasksOf(later, 'Order desk')]).toEqual([
      start.id('Staff rota'), ['linear:NW-3', 'linear:NW-4'], ['linear:NW-5'], tasksOf(start, 'Order desk'),
    ]);
  });
});

describe('new work after one that was wrong', () => {
  const now = first.then(dismiss('Billing', 'wrong'));

  it('is a workstream when its title says the name, without anything of the old one', () => {
    const seen = withThread('Northwind: Billing for the kitchen', 'pf');
    let later = now.then(undefined, seen);
    for (let i = 0; i < 3; i++, later = later.then(undefined, seen)) {
      expect(later.names.filter((name) => !now.names.includes(name))).toEqual(['Billing']);
      const { one, share } = later.list.rows.find(({ one: { name } }) => name === 'Billing')!;
      expect([one.threads, one.places.map(({ id }) => id), share!.tasks, share!.pulls, one.id === first.id('Billing')]).toEqual([['Studio:later'], [PLATFORM], [], [], false]);
    }
  });
});
