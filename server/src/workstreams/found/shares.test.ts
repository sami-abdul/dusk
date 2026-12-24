import { describe, expect, it } from 'vitest';
import { facts, machine, project, pull, reviews, row, thread } from '../../__tests__/made-up-work.js';
import { gather } from './facts.js';
import { shareOut, type PlaceShare } from './shares.js';

const SHOP = 'repository:github.com/northwind/shop';
const PLATFORM = 'linear:linearProjects:platform';
const holder = (name: string, places: PlaceShare[], threads: string[] = []) => ({ name, places, threads });
const part = (by: 'start' | 'name', text: string) => ({ by, text });

/** Who has each task and each pull request of one project and one repository. */
function owners(holders: ReturnType<typeof holder>[]) {
  const work = gather(facts({
    machines: [machine('Studio', [project('s', 'shop', 'northwind/shop')], [
      thread('s', 'Returns', { id: 'returns', pulls: [['northwind/shop', 3, 'Print the labels'], ['northwind/shop', 1, 'NW-1 Send the bill']] }),
      thread('s', 'Move page', { id: 'page', by: 'agent', pulls: [['northwind/shop', 2, 'Move page', 'boiler-shop/move-page']] }),
    ])],
    board: [
      row('linear:linearProjects', 'Platform', null, [
        ['NW-1', 'Billing: send the bill', { pulls: [pull('northwind/shop', 1, 'NW-1 Send the bill')] }], ['NW-2', 'Speed up the portal'],
        ['NW-3', 'Show shifts in the staff portal'], ['NW-4', 'Print the labels'], ['NW-5', 'Move the servers'],
      ]),
      reviews([pull('northwind/shop', 9, 'Bump the build tools')]),
    ],
  }));
  const { of, loose } = shareOut(work, holders, new Map([[SHOP, 'Group'], [PLATFORM, 'Group']]));
  const who = (kind: 'tasks' | 'pulls', id: string) => [...[...of].map(([{ name }, share]) => [name, share] as const), ...loose]
    .filter(([, share]) => share[kind].some((one) => one.id.endsWith(id))).map(([name]) => name);
  return {
    tasks: Object.fromEntries(['NW-1', 'NW-2', 'NW-3', 'NW-4', 'NW-5'].map((key) => [key, who('tasks', key)])),
    pulls: Object.fromEntries([1, 2, 3, 9].map((number) => [number, who('pulls', `/${number}`)])),
  };
}

describe('sharing a place out', () => {
  const several = [
    holder('Billing', [{ id: PLATFORM, part: part('start', 'Billing') }]), holder('Portal', [{ id: PLATFORM, part: part('name', 'Portal') }]),
    holder('Staff portal', [{ id: PLATFORM, part: part('name', 'Staff portal') }]),
    holder('Returns', [{ id: PLATFORM, part: { by: 'chosen', text: null }, tasks: ['linear:NW-4', 'linear:NW-1'] }, { id: SHOP, part: null }], ['Studio:returns']),
    holder('Boiler shop', [{ id: SHOP, part: null, starts: ['boiler shop'] }]),
  ];

  it('goes by what a task says first, then by who picked it, and leaves the rest to the group', () => {
    expect(owners(several).tasks).toEqual({ 'NW-1': ['Billing'], 'NW-2': ['Portal'], 'NW-3': ['Staff portal'], 'NW-4': ['Returns'], 'NW-5': ['Group'] });
  });

  it('gives what nobody else has to the one that has the whole project', () => {
    expect(owners([...several, holder('Platform', [{ id: PLATFORM, part: null }])]).tasks).toMatchObject({ 'NW-4': ['Returns'], 'NW-5': ['Platform'] });
  });

  it('gives a task once to the one that lives in two parts of its project', () => {
    const both = holder('Bills & portal', [{ id: PLATFORM, part: part('start', 'Billing') }, { id: PLATFORM, part: part('name', 'Bill') }, { id: PLATFORM, part: null }, { id: PLATFORM, part: null }]);
    expect(owners([both]).tasks).toMatchObject({ 'NW-1': ['Bills & portal'], 'NW-5': ['Bills & portal'] });
    const { of } = shareOut(gather(facts({ board: [row('linear:linearProjects', 'Platform', null, [['NW-1', 'Billing: send the bill'], ['NW-5', 'Move the servers']])] })), [both], new Map());
    expect(of.get(both)!.tasks).toHaveLength(2);
  });

  it('gives a pull request to its task, then to its branch, then to the thread that opened it', () => {
    expect(owners(several).pulls).toEqual({ 1: ['Billing'], 2: ['Boiler shop'], 3: ['Returns'], 9: ['Group'] });
  });

  it('gives the others to the one whose repository it is, and to nobody when two say so', () => {
    const main = (name: string) => holder(name, [{ id: SHOP, part: null, main: true }]);
    expect(owners([...several, main('Shop')]).pulls).toMatchObject({ 1: ['Billing'], 3: ['Returns'], 9: ['Shop'] });
    expect(owners([...several, main('Shop'), main('Store')]).pulls).toMatchObject({ 9: ['Group'] });
  });
});
