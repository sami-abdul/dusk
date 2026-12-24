import Fastify from 'fastify';
import { workGroupDetailSchema, workstreamsAnswerSchema, workstreamsChangedSchema } from '@dusk/shared/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { away, busy, neighbours, NOW, row, source, thread } from '../../__tests__/made-up-work.js';
import { ContextStore } from '../../contexts/store.js';
import { Store } from '../../db.js';
import type { WorkThread } from '../../t3-host/work-list.js';
import type { WorkspaceDefinition, WorkstreamsAnswer, WorkstreamsChanged, WorkstreamsFoundEvent } from '../../types.js';
import type { WorkFacts } from './facts.js';
import { registerFoundWorkstreamsRoutes } from './routes.js';
import { FoundWorkstreams } from './service.js';

/*
 * What the person changes in the list, over the calls that the page sends. All of it has to stand at every later look
 * and after a restart, whatever the machines and the trackers say by then, and one press takes the last change back.
 */

type Press = readonly [method: 'POST' | 'PATCH', url: string, payload?: object];

const DAY = 86_400_000;
const noTools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
/** What the machines and the trackers say now. */
let life: WorkFacts;
let from: ReturnType<typeof source>;
let store: Store;
let found: FoundWorkstreams;
let app: ReturnType<typeof Fastify>;
let told: WorkstreamsFoundEvent[];

function start() {
  found = new FoundWorkstreams({
    store, config: { workspaces: life.workspaces }, machines: () => [], tools: noTools, source: from, announce: (event) => told.push(event),
  });
  app = Fastify();
  registerFoundWorkstreamsRoutes(app, found);
}
async function stop() {
  found.stop();
  await app.close();
}
/** The server starts again on what it stored. */
async function restart() {
  await stop();
  start();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  life = busy();
  from = source(life);
  store = new Store(':memory:');
  told = [];
  start();
  await look();
});
afterEach(async () => {
  vi.useRealTimers();
  await stop();
});

/** What holds for every list, whatever was changed. */
function right<A extends WorkstreamsAnswer>(answer: A): A {
  const { groups, workstreams, dismissed } = answer;
  const all = [...workstreams, ...dismissed];
  const twice = (keys: string[]) => keys.filter((key, i) => keys.indexOf(key) !== i);
  expect(twice(all.map(({ id }) => id))).toEqual([]);
  expect(twice(workstreams.map(({ groupId, name }) => `${groupId}: ${name.toLowerCase()}`))).toEqual([]);
  expect(all.filter(({ groupId }) => !groups.some(({ id }) => id === groupId))).toEqual([]);
  return answer;
}
/** The list as a window that opens now has it. */
const list = async () => right(workstreamsAnswerSchema.strict().parse((await app.inject('/api/workstreams')).json()));
/** The person has the list found again. */
async function look() {
  await app.inject({ method: 'POST', url: '/api/workstreams/find' });
  await vi.waitFor(() => expect(found.answer().finding.state).toMatch(/done|failed/));
  const answer = await list();
  expect(answer.finding.state).toBe('done');
  return answer;
}
const call = async (...[method, url, payload = {}]: Press) => {
  const response = await app.inject({ method, url: `/api/workstreams${url}`, payload });
  return { status: response.statusCode, body: response.json() };
};
/** Sends a change, which every window hears of and sees. */
async function send(...press: Press): Promise<WorkstreamsChanged> {
  const heard = told.length;
  const { status, body } = await call(...press);
  expect([status, body.message]).toEqual([200, undefined]);
  const answer = right(workstreamsChangedSchema.strict().parse(body));
  expect(shown(await list())).toEqual(shown(answer));
  expect(told.length).toBeGreaterThan(heard);
  if (press[1] !== '/undo') expect(answer.undo).toEqual(expect.any(String));
  return answer;
}
/** The status of a change that is refused in words, of which no window hears and nothing is kept. */
async function refused(...press: Press) {
  const [before, heard] = [shown(await list()), told.length];
  const { status, body } = await call(...press);
  expect(body.message).toMatch(/^[A-Z].+\.$/);
  expect([shown(await list()), told.length]).toEqual([before, heard]);
  return status;
}

const shown = ({ groups, workstreams, dismissed }: WorkstreamsAnswer) => ({ groups, workstreams, dismissed });
/** What the person knows a list by. The rest of it says how the work stands. */
const known = ({ groups, workstreams, dismissed }: WorkstreamsAnswer) => ({
  groups: groups.map(({ loose: _loose, ...group }) => group),
  workstreams: workstreams.map(({ id, groupId, name, namedBy, context, pinned, counts }) => ({ id, groupId, name, namedBy, context, pinned, counts })),
  dismissed,
});
function called(answer: WorkstreamsAnswer, name: string) {
  const one = answer.workstreams.find((row) => row.name === name);
  if (!one) throw new Error(`Nothing is called "${name}" among ${answer.workstreams.map((row) => row.name).join(', ')}`);
  return one;
}
const group = (answer: WorkstreamsAnswer, name: string) => answer.groups.find((one) => one.name === name)!;
const ids = ({ workstreams }: WorkstreamsAnswer) => workstreams.map(({ id }) => id).sort();
const placesOf = (answer: WorkstreamsAnswer, name: string) => called(answer, name).places.map(({ id }) => id);
const at = (place: string) => `/places/${encodeURIComponent(place)}`;
/** Billing, Reports, Exports and the Staff portal share it. */
const PLATFORM = 'repository:github.com/northwind/platform';
/** One of three projects of the Shop. */
const RETURNS = 'plane:planeProjects:shop-returns';
/** The tasks of a project that begin with "Billing". */
const INVOICES = 'linear:linearProjects:platform#start:billing';

/** Lets some days pass, and has the moment after them. */
function later(days = 1) {
  vi.setSystemTime(Date.now() + days * DAY);
  return new Date().toISOString();
}
function news(more: Partial<WorkFacts>) {
  life = { ...life, ...more, now: Date.now() };
  from.now(life);
}
const begin = (label: string, one: WorkThread) =>
  news({ machines: life.machines.map((all) => (all.environmentId === label ? { ...all, threads: [...all.threads, one] } : all)) });
const goOn = (title: string, more: Partial<WorkThread>) =>
  news({ machines: life.machines.map((all) => ({ ...all, threads: all.threads.map((one) => (one.title === title ? { ...one, ...more } : one)) })) });
const addTask = (project: string, key: string, title: string) =>
  news({ board: life.board.map((one) => (one.title === project ? { ...one, issues: [...one.issues, ...row('linear:linearProjects', project, null, [[key, title]]).issues] } : one)) });
const threadOf = (title: string) => life.machines[0].threads.find((one) => one.title === title)!.id;

const CHANGES: [string, (now: WorkstreamsAnswer) => Press][] = [
  ['a name', (now) => ['PATCH', `/${called(now, 'Billing').id}`, { name: 'Money in' }]],
  ['a pin', (now) => ['PATCH', `/${called(now, 'Data cleanup').id}`, { pinned: true }]],
  ['a context', (now) => ['PATCH', `/${called(now, 'Billing').id}`, { context: 'Invoices.\nAnd reminders.', contextWas: null }]],
  ['another group', (now) => ['PATCH', `/${called(now, 'Data cleanup').id}`, { groupId: group(now, 'Contoso').id }]],
  ['a new group for one', (now) => ['PATCH', `/${called(now, 'Data cleanup').id}`, { newGroup: 'Side projects' }]],
  ['a project in another one', (now) => ['PATCH', at(RETURNS), { workstreamId: called(now, 'Website relaunch').id }]],
  ['a part of a project in another one', (now) => ['PATCH', at(INVOICES), { workstreamId: called(now, 'Reports').id }]],
  ['a shared repository for one alone', (now) => ['PATCH', at(PLATFORM), { workstreamId: called(now, 'Billing').id }]],
  ['a project of its own', (now) => ['PATCH', at(RETURNS), { newName: 'Returns', groupId: group(now, 'Contoso').id }]],
  ['a project of its own in a new group', () => ['PATCH', at(RETURNS), { newName: 'Returns', newGroup: 'Side projects' }]],
  ['a merge', (now) => ['POST', `/${called(now, 'Staff portal').id}/merge`, { into: called(now, 'Billing').id }]],
  ['a duplicate', (now) => ['POST', `/${called(now, 'Staff portal').id}/dismiss`, { why: 'duplicate', of: called(now, 'Billing').id }]],
  ['one that is out of date', (now) => ['POST', `/${called(now, 'Billing').id}/dismiss`, { why: 'out_of_date' }]],
  ['one that is wrong', (now) => ['POST', `/${called(now, 'Data cleanup').id}/dismiss`, { why: 'wrong' }]],
  ['a new group', () => ['POST', '/groups', { name: 'Side projects' }]],
  ['the name of a group', (now) => ['PATCH', `/groups/${group(now, 'Contoso').id}`, { name: 'Fabrikam' }]],
  ['the context of a group', (now) => ['PATCH', `/groups/${group(now, 'Contoso').id}`, { context: 'All for the shop.', contextWas: null }]],
  ['a hidden group', (now) => ['PATCH', `/groups/${group(now, 'Contoso').id}`, { hidden: true }]],
];

describe('every change of the person', () => {
  it.each(CHANGES)('stands at every later look, after a restart and without a machine: %s', async (_name, make) => {
    const before = await list();
    const changed = known(await send(...make(before)));
    expect(changed).not.toEqual(known(before));
    expect(known(await look())).toEqual(changed);
    await restart();
    expect(known(await list())).toEqual(changed);
    expect(known(await look())).toEqual(changed);

    await stop();
    const { machines } = life;
    news({ machines: machines.map((one) => (one.environmentId === 'Studio' ? { ...one, projects: [], threads: [] } : one)) });
    Object.assign(from, { away: () => away({ machines: new Set(['Studio']) }) });
    start();
    expect(known(await look())).toEqual(changed);
    Object.assign(from, { away: () => away() });
    news({ machines });
    expect(known(await look())).toEqual(changed);
  });

  it.each(CHANGES)('is taken back at once and after a look: %s', async (_name, make) => {
    const before = await list();
    const first = await send(...make(before));
    expect(shown(await send('POST', '/undo', { undo: first.undo }))).toEqual(shown(before));
    expect(await refused('POST', '/undo', { undo: first.undo })).toBe(404);

    // The note with Undo stands for a while, and the list is looked at again meanwhile.
    const { undo } = await send(...make(before));
    await look();
    expect(shown(await send('POST', '/undo', { undo }))).toEqual(shown(before));
    expect(shown(await look())).toEqual(shown(before));
    await restart();
    expect(shown(await look())).toEqual(shown(before));
  });

  it.each(CHANGES)('can come twice, when the page did not get the answer, and is taken back as one: %s', async (_name, make) => {
    const before = await list();
    const press = make(before);
    const { made, undo, ...first } = await send(...press);
    await look();
    const { status, body } = await call(...press);
    expect([status, body.made, body.undo, known(body)]).toEqual([200, made, undo, known(first)]);
    expect(shown(await send('POST', '/undo', { undo }))).toEqual(shown(before));
    // After that it is a new one.
    expect((await send(...press)).undo).not.toBe(undo);
  });

  it('can come twice also when a machine gives its threads in another order by then', async () => {
    const now = await list();
    for (const name of ['Billing', 'Lisbon trip', 'Shop']) await send('PATCH', `/${called(now, name).id}`, { pinned: true });
    const press: Press = ['POST', `/${called(now, 'Staff portal').id}/merge`, { into: called(now, 'Billing').id }];
    const { undo } = await send(...press);
    news({ machines: life.machines.map((one) => ({ ...one, threads: one.threads.toReversed() })) });
    await look();
    expect((await call(...press)).body.undo).toBe(undo);
  });

  it('is still taken back after a press that changes nothing', async () => {
    const now = await list();
    const [billing, shop] = [called(now, 'Billing').id, called(now, 'Shop').id];
    await send('PATCH', `/${shop}`, { pinned: true });
    const { undo } = await send('PATCH', `/${billing}`, { name: 'Money in' });
    const heard = told.length;
    for (const press of [['PATCH', `/${shop}`, { pinned: true }], ['POST', `/${shop}/restore`], ['PATCH', `/groups/${group(now, 'Contoso').id}`, { hidden: false }]] as Press[]) {
      const { status, body } = await call(...press);
      expect([status, body.undo, told.length]).toEqual([200, undefined, heard]);
    }
    expect(called(await send('POST', '/undo', { undo }), 'Billing').id).toBe(billing);
  });

  it('is taken back only until the next one, whichever window made that', async () => {
    const now = await list();
    const first = await send('PATCH', `/${called(now, 'Billing').id}`, { name: 'Money in' });
    const second = await send('PATCH', `/${called(now, 'Shop').id}`, { pinned: true });
    expect(await refused('POST', '/undo', { undo: first.undo })).toBe(404);
    expect(shown(await send('POST', '/undo', { undo: second.undo }))).toEqual(shown(first));
  });

  it('is taken back without showing a group again that was hidden in Settings since', async () => {
    const { undo } = await send('PATCH', `/${called(await list(), 'Billing').id}`, { name: 'Money in' });
    new ContextStore(store).write(new Map([['personal', true]]));
    const back = await send('POST', '/undo', { undo });
    expect([called(back, 'Billing').namedBy, back.groups.find(({ id }) => id === 'personal')?.hidden]).toEqual(['rule', true]);
  });
});

describe('a name', () => {
  it('goes back to the one that was found last', async () => {
    const { id } = called(await list(), 'Lisbon trip');
    expect(called(await send('PATCH', `/${id}`, { name: 'Holidays' }), 'Holidays')).toMatchObject({ id, namedBy: 'person' });
    expect(called(await send('PATCH', `/${id}`, { name: null }), 'Lisbon trip')).toMatchObject({ id, namedBy: 'rule' });
    await send('PATCH', `/${id}`, { name: 'Holidays' });
    goOn('Lisbon trip', { title: 'Porto trip' });
    expect(called(await look(), 'Holidays').id).toBe(id);
    expect(called(await send('PATCH', `/${id}`, { name: null }), 'Porto trip')).toMatchObject({ id, namedBy: 'rule' });
  });

  it('is only once in a group', async () => {
    const now = await list();
    const [exports, cleanup] = [called(now, 'Exports'), called(now, 'Data cleanup')];
    expect(await refused('PATCH', `/${exports.id}`, { name: 'billing' })).toBe(409);
    expect(await refused('PATCH', at(RETURNS), { newName: 'Shop', groupId: group(now, 'Contoso').id })).toBe(409);
    // Its own one, written in another way.
    await send('PATCH', `/${exports.id}`, { name: 'exports' });
    // In another group it means something else, until it moves there.
    await send('PATCH', `/${cleanup.id}`, { name: 'Shop' });
    expect(await refused('PATCH', `/${cleanup.id}`, { groupId: group(now, 'Contoso').id })).toBe(409);
    expect(await refused('PATCH', `/${cleanup.id}`, { newGroup: 'contoso' })).toBe(409);
    // Without that name it can.
    const moved = await send('PATCH', `/${cleanup.id}`, { name: null, groupId: group(now, 'Contoso').id });
    expect(called(moved, 'Data cleanup')).toMatchObject({ id: cleanup.id, groupId: group(now, 'Contoso').id, namedBy: 'rule' });
  });

  it('can differ from another one in a number alone', async () => {
    const now = await list();
    const { id, groupId } = called(now, 'Website relaunch');
    await send('PATCH', `/${id}`, { name: 'Release 1' });
    const { made, ...both } = await send('PATCH', at(RETURNS), { newName: 'Release 2', groupId });
    for (const answer of [both, await look()]) expect([called(answer, 'Release 1').id, called(answer, 'Release 2').id]).toEqual([id, made]);
  });
});

describe('a pin', () => {
  it('puts one first in its group, and goes when it is dismissed', async () => {
    const now = await list();
    const { id, groupId } = called(now, 'Data cleanup');
    const first = ({ workstreams }: WorkstreamsAnswer) => workstreams.find((one) => one.groupId === groupId)!.id;
    expect(first(now)).not.toBe(id);
    expect(first(await send('PATCH', `/${id}`, { pinned: true }))).toBe(id);
    expect(first(await look())).toBe(id);
    await send('POST', `/${id}/dismiss`, { why: 'out_of_date' });
    const back = await send('POST', `/${id}/restore`);
    expect([first(back), called(back, 'Data cleanup')]).toEqual([first(now), expect.objectContaining({ id, pinned: false, backSince: null })]);
  });

  it('keeps one in the list when its work is over', async () => {
    const { id } = called(await list(), 'Lisbon trip');
    await send('PATCH', `/${id}`, { pinned: true });
    goOn('Lisbon trip', { settled: true });
    expect(called(await look(), 'Lisbon trip')).toMatchObject({ id, pinned: true, counts: { threads: 0, tasks: 0, pullRequests: 0 } });
    await restart();
    expect(ids(await look())).toContain(id);
    await send('PATCH', `/${id}`, { pinned: false });
    expect(ids(await look())).not.toContain(id);
  });
});

describe('a group', () => {
  it('gets one with all that is in it, and its threads in the Inbox too', async () => {
    const now = await list();
    const { id, counts, places } = called(now, 'Shop');
    const moved = await send('PATCH', `/${id}`, { groupId: 'personal' });
    expect(called(moved, 'Shop')).toMatchObject({ id, groupId: 'personal', counts, places });
    expect(found.filing().groupOf('Studio', 'shop')).toEqual({ groupId: 'personal', workstreamId: id });
    // What comes later goes there as well.
    addTask('Shop', 'SHOP-2', 'Write the return policy');
    expect(called(await look(), 'Shop')).toMatchObject({ id, groupId: 'personal', counts: { ...counts, tasks: counts.tasks + 1 } });
  });

  it('is made once for a name, and is the one that has the name already', async () => {
    const now = await list();
    const move = (name: string, newGroup: string) => send('PATCH', `/${called(now, name).id}`, { newGroup });
    const { made, ...added } = await move('Data cleanup', 'Side projects');
    expect(added.groups.find(({ id }) => id === made)).toMatchObject({ name: 'Side projects', hidden: false });
    expect(called(added, 'Data cleanup').groupId).toBe(made);
    const again = await move('Lisbon trip', ' side  projects ');
    expect([again.made, called(again, 'Lisbon trip').groupId, again.groups.length]).toEqual([undefined, made, added.groups.length]);
    const there = await move('Lisbon trip', 'contoso');
    expect([there.made, called(there, 'Lisbon trip').groupId]).toEqual([undefined, group(now, 'Contoso').id]);
  });

  it('leaves another one what it has when their names differ in a number alone', async () => {
    const now = await list();
    const groupsOf = ({ workstreams }: WorkstreamsAnswer) => Object.fromEntries(workstreams.map(({ name, groupId }) => [name, groupId]));
    const { made, ...both } = await send('PATCH', `/${called(now, 'Data cleanup').id}`, { newGroup: 'Contoso 2' });
    for (const answer of [both, await look()]) {
      expect([group(answer, 'Contoso').id, group(answer, 'Contoso 2').id]).toEqual([group(now, 'Contoso').id, made]);
      expect(groupsOf(answer)).toEqual({ ...groupsOf(now), 'Data cleanup': made });
    }
  });

  it.each([
    ['titles', (title: string) => thread('home', `Fabrikam: ${title}`, { made: 1 })],
    // The look reads that before all titles.
    ['a group in T3', (title: string) => thread('home', title, { made: 1, group: 'Fabrikam' })],
  ])('has what comes under the name that the person gave it, beside what comes under the one from before: %s', async (_what, made) => {
    const { id } = group(await list(), 'Contoso');
    await send('PATCH', `/groups/${id}`, { name: 'Fabrikam' });
    for (const title of ['Gift cards', 'Lamps']) begin('Studio', made(title));
    for (let i = 0; i < 2; i++) {
      const after = await look();
      expect(after.groups.map(({ name }) => name).sort()).toEqual(['Fabrikam', 'Northwind', 'Personal']);
      expect(['Shop', 'Website relaunch', 'Gift cards', 'Lamps'].map((name) => called(after, name).groupId)).toEqual([id, id, id, id]);
      expect(store.db.prepare('SELECT found_name FROM work_groups WHERE id = ?').get(id)).toEqual({ found_name: 'Contoso' });
      await restart();
    }
    // Without that name these are two.
    await send('PATCH', `/groups/${id}`, { name: 'Contoso' });
    const apart = await look();
    expect(['Shop', 'Gift cards'].map((name) => called(apart, name).groupId)).toEqual([id, group(apart, 'Fabrikam').id]);
  });

  /** The work without anything that says "Contoso". */
  const withoutContoso = () => {
    const isTheirs = (project: string | null) => ['web', 'sw', 'sa'].includes(project ?? '');
    return {
      machines: life.machines.map((one) => ({ ...one, projects: one.projects.filter((project) => !isTheirs(project.id)), threads: one.threads.filter(({ projectId }) => !isTheirs(projectId)) })),
      board: life.board.filter(({ title }) => !/^(Shop|Website)/.test(title)),
    };
  };

  it('has what comes again under the name from before when for a while only the one that the person gave stood there', async () => {
    const { id } = group(await list(), 'Contoso');
    await send('PATCH', `/groups/${id}`, { name: 'Fabrikam' });
    for (const title of ['Gift cards', 'Lamps']) begin('Studio', thread('home', `Fabrikam: ${title}`, { made: 1 }));
    const { machines, board } = life;
    news(withoutContoso());
    expect(called(await look(), 'Lamps').groupId).toBe(id);
    await restart();
    news({ machines, board });
    for (let i = 0; i < 2; i++) {
      const after = await look();
      expect(after.groups.map(({ name }) => name).sort()).toEqual(['Fabrikam', 'Northwind', 'Personal']);
      expect(['Shop', 'Lamps'].map((name) => called(after, name).groupId)).toEqual([id, id]);
      await restart();
    }
  });

  it('has what is found again of one whose name the person gave it when that one had left the list', async () => {
    const [{ machines, board }, { id }] = [life, group(await list(), 'Northwind')];
    news(withoutContoso());
    expect((await look()).groups.map(({ name }) => name)).not.toContain('Contoso');
    await send('PATCH', `/groups/${id}`, { name: 'Contoso' });
    news({ machines, board });
    for (let i = 0; i < 2; i++) {
      const after = await look();
      expect(after.groups.filter(({ name }) => name === 'Contoso').map((one) => one.id)).toEqual([id]);
      expect(['Billing', 'Shop'].map((name) => called(after, name).groupId)).toEqual([id, id]);
      await restart();
    }
  });

  it('takes nothing in while it is hidden, whether the person picks it or types its name', async () => {
    const now = await list();
    const { id } = group(now, 'Contoso');
    await send('PATCH', `/groups/${id}`, { hidden: true });
    for (const to of [{ groupId: id }, { newGroup: 'Contoso' }]) {
      expect(await refused('PATCH', `/${called(now, 'Data cleanup').id}`, to)).toBe(409);
      expect(await refused('PATCH', at(PLATFORM), { newName: 'Servers', ...to })).toBe(409);
    }
    const [cleanup, shop, relaunch] = ['Data cleanup', 'Shop', 'Website relaunch'].map((name) => called(now, name).id);
    expect(await refused('POST', `/${cleanup}/merge`, { into: shop })).toBe(409);
    expect(await refused('PATCH', at(PLATFORM), { workstreamId: shop })).toBe(409);
    // What is in there already can still be put together.
    await send('POST', `/${relaunch}/merge`, { into: shop });
  });

  it('gets no name that another one has, also not one that is not in the list now', async () => {
    const now = await list();
    const { id } = group(now, 'Contoso');
    expect([now.groups.map(({ name }) => name), await refused('PATCH', '/groups/personal', { name: 'contoso' })]).toEqual([['Northwind', 'Contoso', 'Personal'], 409]);
    expect(await refused('PATCH', `/groups/${id}`, { name: 'Northwind' })).toBe(409);
    expect(await refused('PATCH', `/groups/${id}`, { name: 'Work' })).toBe(409);
    // Its own one, written in another way.
    await send('PATCH', `/groups/${id}`, { name: 'CONTOSO' });
  });

  it('is a new one for the name that one of the settings file had before the person gave it another', async () => {
    await send('PATCH', '/groups/personal', { name: 'Home' });
    const { made, ...moved } = await send('PATCH', `/${called(await list(), 'Data cleanup').id}`, { newGroup: 'Personal' });
    expect([made === 'personal', group(moved, 'Personal').id, called(moved, 'Data cleanup').groupId]).toEqual([false, made, made]);
  });
});

describe('a repository or project', () => {
  it('goes into another one with all that is in it', async () => {
    const now = await list();
    const { id } = called(now, 'Website relaunch');
    const moved = await send('PATCH', at(RETURNS), { workstreamId: id });
    expect(moved.made).toBeUndefined();
    for (const answer of [moved, await look()]) {
      expect([placesOf(answer, 'Shop').includes(RETURNS), placesOf(answer, 'Website relaunch').includes(RETURNS)]).toEqual([false, true]);
      expect([called(answer, 'Shop').counts.tasks, called(answer, 'Website relaunch').counts.tasks]).toEqual([2, 3]);
    }
  });

  it('belongs to one alone from then on, also when several shared it', async () => {
    const { id } = called(await list(), 'Billing');
    const moved = await send('PATCH', at(PLATFORM), { workstreamId: id });
    for (const answer of [moved, await look()]) {
      expect(answer.workstreams.filter(({ places }) => places.some((place) => place.id === PLATFORM)).map(({ name }) => name)).toEqual(['Billing']);
      expect(called(answer, 'Billing').places.find((place) => place.id === PLATFORM)).toMatchObject({ part: null, shared: false });
      // The pull request that nobody had is in it now, and the others keep their tasks and their threads.
      expect([called(answer, 'Billing').counts, group(answer, 'Northwind').loose]).toEqual([{ threads: 1, tasks: 2, pullRequests: 2 }, { tasks: 1, pullRequests: 0 }]);
      expect(called(answer, 'Staff portal').counts).toEqual({ threads: 1, tasks: 2, pullRequests: 0 });
    }
  });

  it('takes the threads along that name nothing, and leaves those that name the one it was in', async () => {
    begin('Studio', thread('sw', 'Why is the cart empty?', { id: 'cart' }));
    const now = await look();
    const [shop, trip] = ['Shop', 'Lisbon trip'].map((name) => called(now, name).id);
    expect(found.filing().groupOf('Studio', 'cart')).toMatchObject({ workstreamId: shop });
    await send('PATCH', at('repository:github.com/contoso/shop-web'), { workstreamId: trip });
    for (const answer of [await list(), await look()]) {
      expect([called(answer, 'Shop').counts.threads, called(answer, 'Lisbon trip').counts.threads]).toEqual([1, 2]);
      expect(['shop', 'cart'].map((id) => found.filing().groupOf('Studio', id)?.workstreamId)).toEqual([shop, trip]);
    }
    // They stay there, whatever becomes of the one that they were in.
    for (const why of ['wrong', 'out_of_date']) {
      const { undo } = await send('POST', `/${shop}/dismiss`, { why });
      for (const answer of [await list(), await look()]) {
        expect([why, called(answer, 'Lisbon trip').counts.threads, found.filing().groupOf('Studio', 'cart')?.workstreamId]).toEqual([why, 2, trip]);
      }
      await send('POST', '/undo', { undo });
    }
  });

  it.each([
    ['of a group that is there', (now: WorkstreamsAnswer) => ({ groupId: group(now, 'Northwind').id }), 'Northwind'],
    ['of a new group', () => ({ newGroup: 'Side projects' }), 'Side projects'],
  ])('becomes one of its own %s', async (_name, to, groupName) => {
    const now = await list();
    const { made, ...moved } = await send('PATCH', at(RETURNS), { newName: 'Returns', ...to(now) });
    expect(now.workstreams.some(({ id }) => id === made)).toBe(false);
    for (const answer of [moved, await look()]) {
      expect(called(answer, 'Returns')).toMatchObject({
        id: made, groupId: group(answer, groupName).id, namedBy: 'person', places: [{ id: RETURNS, shared: false }], counts: { threads: 0, tasks: 1, pullRequests: 0 },
      });
      expect(called(answer, 'Shop').counts.tasks).toBe(2);
    }
  });
});

describe('a duplicate', () => {
  it.each([
    ['Merge', (id: string, into: string): Press => ['POST', `/${id}/merge`, { into }]],
    ['Dismiss', (id: string, of: string): Press => ['POST', `/${id}/dismiss`, { why: 'duplicate', of }]],
  ])('is in the other one with all that it had and gets later, by %s', async (_name, press) => {
    const now = await list();
    const [{ id, groupId }, into] = [called(now, 'Staff portal'), called(now, 'Billing')];
    const own = { name: 'Money in', pinned: true, context: 'Invoices.' };
    await send('PATCH', `/${into.id}`, { ...own, contextWas: null });
    await send('PATCH', `/${id}`, { context: 'Shifts.', contextWas: null });
    const merged = await send(...press(id, into.id));
    expect(merged.dismissed).toEqual([{ id, name: 'Staff portal', groupId, why: 'duplicate', of: into.id, at: expect.any(String) }]);
    for (const answer of [merged, await look()]) {
      expect(called(answer, 'Money in')).toMatchObject({ ...own, id: into.id, counts: { threads: 2, tasks: 4, pullRequests: 1 } });
      expect(ids(answer)).toEqual(ids(now).filter((one) => one !== id));
    }

    goOn('Northwind: Staff portal', { saidAt: later(), wrote: true });
    addTask('Platform', 'NW-38', 'Staff portal: print the shifts');
    const after = await look();
    expect([called(after, 'Money in').counts.tasks, after.dismissed]).toEqual([5, merged.dismissed]);
    expect(found.filing().groupOf('Studio', threadOf('Northwind: Staff portal'))).toEqual({ groupId, workstreamId: into.id });
  });

  it('takes along what the text about it brought in', async () => {
    const now = await list();
    const [{ id }, reports] = [called(now, 'Staff portal'), called(now, 'Reports')];
    const written = await send('PATCH', `/${id}`, { context: 'NW-32 and NW-37 are for this.', contextWas: null });
    const tasks = called(written, 'Staff portal').counts.tasks + reports.counts.tasks;
    const merged = await send('POST', `/${id}/merge`, { into: reports.id });
    for (const answer of [merged, await look()]) expect([called(answer, 'Reports').counts.tasks, called(answer, 'Billing').counts]).toEqual([tasks, called(written, 'Billing').counts]);
  });

  it('is never of itself', async () => {
    const { id } = called(await list(), 'Billing');
    expect(await refused('POST', `/${id}/merge`, { into: id })).toBe(400);
    expect(await refused('POST', `/${id}/dismiss`, { why: 'duplicate', of: id })).toBe(400);
  });
});

describe('one that is out of date', () => {
  it('is gone with all that is in it, and nothing that others do there brings it back', async () => {
    const now = await list();
    const { id, name, groupId } = called(now, 'Billing');
    const gone = await send('POST', `/${id}/dismiss`, { why: 'out_of_date' });
    const stays = async (answer: WorkstreamsAnswer) => {
      expect([ids(answer), answer.groups]).toEqual([ids(now).filter((one) => one !== id), now.groups]);
      expect(answer.dismissed).toEqual([{ id, name, groupId, why: 'out_of_date', of: null, at: expect.stringMatching(/^2026-12-24T09:00/) }]);
      // What is asked there comes to the Inbox as before.
      expect(found.filing().groupOf('Studio', 'billing')).toMatchObject({ groupId });
    };
    await stays(gone);

    goOn('Northwind: Billing', { ranAt: later(), running: true });
    begin('Studio', thread('pf', 'Write the letters', {
      by: 'agent', from: 'Studio:billing', made: -1, moved: -1, pulls: [['northwind/platform', 91, 'NW-38 Send letters', 'feat/nw-38-letters']],
    }));
    addTask('Platform', 'NW-38', 'Billing: send letters');
    await stays(await look());
    // A schedule wrote there in the person's name.
    goOn('Northwind: Billing', { saidAt: later(), wrote: false });
    await stays(await look());
    goOn('Northwind: Billing', { title: 'Northwind: Invoices' });
    await stays(await look());
    await restart();
    for (const answer of [await list(), await look()]) await stays(answer);
  });

  it('comes back as it was when the person writes in one of its threads, and says since when', async () => {
    const { id, groupId } = called(await list(), 'Billing');
    await send('PATCH', `/${id}`, { name: 'Money in', context: 'Invoices.', contextWas: null });
    await send('POST', `/${id}/dismiss`, { why: 'out_of_date' });
    await look();
    const when = later();
    goOn('Northwind: Billing', { saidAt: when, wrote: true });
    const back = await look();
    const { backSince, ...one } = called(back, 'Money in');
    expect(one).toMatchObject({ id, groupId, namedBy: 'person', context: 'Invoices.', counts: { threads: 1, tasks: 2, pullRequests: 1 } });
    expect(back.dismissed).toEqual([]);
    expect(Date.parse(backSince!)).toBeGreaterThanOrEqual(Date.parse(when));
    // The page says so once for each time.
    await restart();
    for (const answer of [await list(), await look()]) expect(called(answer, 'Money in')).toMatchObject({ id, backSince });
    // What the person wrote before is no reason to come back a second time.
    const { dismissed } = await send('POST', `/${id}/dismiss`, { why: 'out_of_date' });
    expect((await look()).dismissed).toEqual(dismissed);
  });

  it('comes back when the person writes in one of its threads on another machine', async () => {
    const { id } = called(await list(), 'Patient app');
    await send('POST', `/${id}/dismiss`, { why: 'out_of_date' });
    await look();
    goOn('Patient app / iOS', { saidAt: later(), wrote: true });
    const back = await look();
    expect([called(back, 'Patient app'), back.dismissed]).toEqual([expect.objectContaining({ id, backSince: expect.any(String) }), []]);
  });

  it('leaves a thread that it shared with the other one', async () => {
    const now = await list();
    const [exports, reports] = ['Exports', 'Reports'].map((name) => called(now, name));
    await send('POST', `/${exports.id}/dismiss`, { why: 'out_of_date' });
    const after = await look();
    expect([called(after, 'Reports').counts, ids(after).includes(exports.id)]).toEqual([reports.counts, false]);
    expect(found.filing().groupOf('Studio', threadOf('Northwind: Reports & Exports'))).toEqual({ groupId: reports.groupId, workstreamId: reports.id });
  });

  it('comes back for a new thread of the person where it lives, and not for one about something else', async () => {
    const now = await list();
    const [patient, billing] = ['Patient app', 'Billing'].map((name) => called(now, name).id);
    for (const id of [patient, billing]) await send('POST', `/${id}/dismiss`, { why: 'out_of_date' });
    later();
    begin('Laptop', thread('ios', 'Fix the login', { by: 'agent', made: -1, moved: -1 }));
    // Several share the repository of Billing, and this is another piece of work in it.
    begin('Studio', thread('pf', 'Northwind: Price list', { made: -1, moved: -1 }));
    const other = await look();
    expect([other.dismissed.map(({ id }) => id), called(other, 'Price list').backSince]).toEqual([[billing, patient], null]);
    begin('Laptop', thread('ios', 'The login hangs', { made: -1, moved: -1 }));
    const back = await look();
    expect(back.dismissed.map(({ id }) => id)).toEqual([billing]);
    expect(called(back, 'Patient app')).toMatchObject({ id: patient, backSince: expect.any(String) });
  });
});

describe('one that is wrong', () => {
  it.each([
    ['Billing', 'Northwind: Billing'], ['Lisbon trip', 'Lisbon trip'], ['Data cleanup', null],
  ])('is never made again of the same things: %s', async (name, title) => {
    const now = await list();
    const { id, groupId } = called(now, name);
    const { dismissed } = await send('POST', `/${id}/dismiss`, { why: 'wrong' });
    expect(dismissed).toEqual([{ id, name, groupId, why: 'wrong', of: null, at: expect.any(String) }]);
    const stays = (answer: WorkstreamsAnswer) => expect([ids(answer), answer.dismissed]).toEqual([ids(now).filter((one) => one !== id), dismissed]);
    stays(await look());
    if (title) goOn(title, { saidAt: later(), wrote: true });
    stays(await look());
    await restart();
    stays(await look());
    if (title) expect(found.filing().groupOf('Studio', threadOf(title))).toMatchObject({ groupId });
  });

  it('leaves its tasks to its group', async () => {
    const now = await list();
    const { id, groupId } = called(now, 'Data cleanup');
    expect(group(now, 'Northwind').loose).toEqual({ tasks: 1, pullRequests: 1 });
    await send('POST', `/${id}/dismiss`, { why: 'wrong' });
    expect(group(await look(), 'Northwind').loose).toEqual({ tasks: 2, pullRequests: 1 });
    const { tasks } = workGroupDetailSchema.strict().parse((await app.inject(`/api/workstreams/groups/${groupId}`)).json());
    expect(tasks.map(({ issueKey }) => issueKey).sort()).toEqual(['NW-37', 'NW-5']);
  });
});

describe('the one beside it', () => {
  it.each(['wrong', 'duplicate', 'out_of_date'] as const)('stays with all that it has when the other one is dismissed as %s', async (why) => {
    news(neighbours());
    const now = await look();
    const [orders, rota, prices] = ['Order desk', 'Staff rota', 'Price list'].map((name) => called(now, name));
    const autumn = { id: expect.stringMatching(/autumn#chosen/), part: { by: 'chosen', text: null } };
    expect(orders.places).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'linear:linearProjects:order-desk', part: null }), expect.objectContaining(autumn), expect.objectContaining({ id: expect.stringMatching(/first-release#chosen/) }),
      ...['platform', 'api', 'site'].map((name) => expect.objectContaining({ id: `repository:github.com/northwind/${name}`, shared: true })),
    ]));
    expect(rota.places).toEqual([expect.objectContaining({ id: PLATFORM, shared: true }), expect.objectContaining(autumn)]);

    const gone = await send('POST', `/${orders.id}/dismiss`, why === 'duplicate' ? { why, of: prices.id } : { why });
    const stays = (answer: WorkstreamsAnswer) => {
      expect(ids(answer)).toEqual(ids(now).filter((id) => id !== orders.id));
      const { places: _places, ...one } = rota;
      expect(called(answer, 'Staff rota')).toMatchObject(one);
      expect(found.filing().groupOf('Studio', 'rota')).toEqual({ groupId: rota.groupId, workstreamId: rota.id });
    };
    stays(gone);
    for (let i = 0; i < 2; i++) stays(await look());
    await restart();
    for (const answer of [await list(), await look()]) stays(answer);
  });
});

describe('bringing one back', () => {
  it.each(['out_of_date', 'duplicate', 'wrong'] as const)('has everything as it was before it was dismissed as %s', async (why) => {
    const { id } = called(await list(), 'Staff portal');
    const before = await send('PATCH', `/${id}`, { name: 'Portal', context: 'Shifts and sign-on.', contextWas: null });
    await send('POST', `/${id}/dismiss`, why === 'duplicate' ? { why, of: called(before, 'Billing').id } : { why });
    await look();
    await restart();
    await look();
    const back = await send('POST', `/${id}/restore`);
    expect(known(back)).toEqual(known(before));
    expect(called(back, 'Portal').backSince).toBeNull();
    expect(shown(await look())).toEqual(shown(before));
    // Another window brings it back a moment later.
    expect(await call('POST', `/${id}/restore`)).toMatchObject({ status: 200, body: { dismissed: [] } });
  });

  it('is possible after months, and until then none of them is made again', async () => {
    const now = await list();
    const [billing, trip] = ['Billing', 'Lisbon trip'].map((name) => called(now, name).id);
    await send('POST', `/${billing}/dismiss`, { why: 'out_of_date' });
    const { dismissed } = await send('POST', `/${trip}/dismiss`, { why: 'wrong' });
    for (let i = 0; i < 4; i++) {
      later(30);
      news({});
      const answer = await look();
      expect([answer.dismissed, ids(answer).filter((id) => !ids(now).includes(id))]).toEqual([dismissed, []]);
    }
    await send('POST', `/${billing}/restore`);
    await send('POST', `/${trip}/restore`);
    const back = await look();
    expect([called(back, 'Billing').id, called(back, 'Lisbon trip').id, back.dismissed]).toEqual([billing, trip, []]);
  });

  it.each([
    ['the person brings it back', (id: string) => send('POST', `/${id}/restore`)],
    ['they write in it again', () => { goOn('Lisbon trip', { saidAt: later(), wrote: true }); return look(); }],
  ])('goes by the name that was found when %s and another one has the one that it had', async (_name, bring) => {
    const now = await list();
    const [trip, training] = ['Lisbon trip', 'Marathon training'].map((name) => called(now, name).id);
    await send('PATCH', `/${trip}`, { name: 'Holidays', context: 'Flights.', contextWas: null });
    await send('POST', `/${trip}/dismiss`, { why: 'out_of_date' });
    await send('PATCH', `/${training}`, { name: 'Holidays' });
    for (const answer of [await bring(trip), await look()]) {
      expect(called(answer, 'Holidays').id).toBe(training);
      expect(called(answer, 'Lisbon trip')).toMatchObject({ id: trip, namedBy: 'rule', context: 'Flights.' });
    }
  });

  it('gives no name twice before the first look after a start, or when two come back in one look', async () => {
    const now = await list();
    const [trip, training] = ['Lisbon trip', 'Marathon training'].map((name) => called(now, name).id);
    const both = (answer: WorkstreamsAnswer) => [trip, training].map((id) => answer.workstreams.find((one) => one.id === id)!.name);
    await send('PATCH', `/${trip}`, { name: 'Holidays' });
    await send('POST', `/${trip}/dismiss`, { why: 'out_of_date' });
    await send('PATCH', `/${training}`, { name: 'Holidays' });
    await restart();
    const { undo } = await send('POST', `/${trip}/restore`);
    for (const answer of [await list(), await look()]) expect(both(answer)).toEqual(['Lisbon trip', 'Holidays']);

    await send('POST', '/undo', { undo });
    await send('POST', `/${training}/dismiss`, { why: 'out_of_date' });
    const saidAt = later();
    for (const title of ['Lisbon trip', 'Marathon training']) goOn(title, { saidAt, wrote: true });
    const back = both(await look());
    expect([back.includes('Holidays'), new Set(back).size]).toEqual([true, 2]);
  });

  it('shows it at once, also before the first look after a start, like one that is made then', async () => {
    const now = await list();
    const { id } = called(now, 'Billing');
    await send('POST', `/${id}/dismiss`, { why: 'out_of_date' });
    await restart();
    const back = await send('POST', `/${id}/restore`);
    expect([ids(back), called(back, 'Billing')]).toEqual([ids(now), expect.objectContaining({ id, status: null, places: [] })]);
    const { made, ...moved } = await send('PATCH', at(RETURNS), { newName: 'Returns', groupId: group(now, 'Contoso').id });
    expect(called(moved, 'Returns').id).toBe(made);
    const after = await look();
    expect([ids(after), called(after, 'Returns').counts.tasks]).toEqual([[...ids(now), made].sort(), 1]);
    expect(called(after, 'Billing')).toEqual(called(now, 'Billing'));
  });

  it('is taken back like every other change', async () => {
    const { id } = called(await list(), 'Billing');
    const gone = await send('POST', `/${id}/dismiss`, { why: 'wrong' });
    const { undo } = await send('POST', `/${id}/restore`);
    expect(known(await send('POST', '/undo', { undo }))).toEqual(known(gone));
  });

  it.each([
    ['has another name and another group', (id: string, now: WorkstreamsAnswer): Press => ['PATCH', `/${id}`, { name: 'Money in', groupId: group(now, 'Contoso').id }]],
    ['is out of date itself', (id: string): Press => ['POST', `/${id}/dismiss`, { why: 'out_of_date' }]],
    ['is wrong', (id: string): Press => ['POST', `/${id}/dismiss`, { why: 'wrong' }]],
    ['went into a third one', (id: string, now: WorkstreamsAnswer): Press => ['POST', `/${id}/merge`, { into: called(now, 'Reports').id }]],
  ])('takes a duplicate out of the other one, also when that %s', async (_name, press) => {
    const now = await list();
    const [{ id, groupId, counts, places }, into] = [called(now, 'Staff portal'), called(now, 'Billing').id];
    await send('POST', `/${id}/merge`, { into });
    await send(...press(into, now));
    await look();
    const back = await send('POST', `/${id}/restore`);
    expect(called(back, 'Staff portal')).toMatchObject({ id, groupId });
    expect(back.dismissed.some((one) => one.id === id)).toBe(false);
    expect(called(await look(), 'Staff portal')).toMatchObject({ id, groupId, counts, places });
  });
});

describe('a context', () => {
  it('is never written over by another window', async () => {
    const { id } = called(await list(), 'Billing');
    const text = 'Invoices and reminders.\nOmar is in it.';
    await send('PATCH', `/${id}`, { context: text, contextWas: null });
    // This one still shows none.
    expect(await refused('PATCH', `/${id}`, { context: 'All about money.', contextWas: null, name: 'Money in' })).toBe(409);
    // The answer got lost, and the page sends the same again.
    expect(called((await call('PATCH', `/${id}`, { context: text, contextWas: null })).body, 'Billing').context).toBe(text);
    expect(called(await send('PATCH', `/${id}`, { context: 'All about money.', contextWas: text }), 'Billing').context).toBe('All about money.');
    expect(called(await send('PATCH', `/${id}`, { context: '  ', contextWas: 'All about money.' }), 'Billing').context).toBeNull();
  });
});

describe('a context that names something word for word', () => {
  const describeOne = (now: WorkstreamsAnswer, name: string, context: string | null) => {
    const { id, context: contextWas } = called(now, name);
    return send('PATCH', `/${id}`, { context, contextWas });
  };

  it.each([
    ['a repository', 'Data cleanup', 'Doubled patients.\nThe scripts are in northwind/platform.', { tasks: 1, pullRequests: 2 }, ['Billing', { tasks: 2, pullRequests: 0 }]],
    ['a project', 'Website relaunch', 'The project "Shop - Returns" is part of it.', { tasks: 3, pullRequests: 1 }, ['Shop', { tasks: 2 }]],
    ['a task', 'Staff portal', 'NW-32 and NW-37 are for this.', { tasks: 4 }, ['Billing', { tasks: 1 }]],
  ] as const)('brings in %s, and gives it back with the words', async (_name, name, text, counts, [other, left]) => {
    const before = await list();
    const written = await describeOne(before, name, text);
    for (const answer of [written, await look()]) {
      expect(called(answer, name)).toMatchObject({ id: called(before, name).id, context: text, counts });
      expect(called(answer, other).counts).toMatchObject(left);
      // Threads that name their own work stay in it.
      expect(answer.workstreams.map((one) => [one.name, one.counts.threads])).toEqual(expect.arrayContaining(before.workstreams.map((one) => [one.name, one.counts.threads])));
    }
    expect(known(await describeOne(await list(), name, null))).toEqual(known(before));
    expect(known(await look())).toEqual(known(before));
  });

  it.each([
    ['a project', 'Website relaunch', 'The project "Shop - Returns" is part of it.'],
    ['a task', 'Staff portal', 'NW-32 and NW-37 are for this.'],
  ])('gives back %s with the words also when it was away meanwhile', async (_name, name, text) => {
    const before = await list();
    const { id } = called(before, name);
    const written = await describeOne(before, name, text);
    await send('POST', `/${id}/dismiss`, { why: 'out_of_date' });
    await look();
    expect(known(await send('POST', `/${id}/restore`))).toEqual(known(written));
    expect(known(await look())).toEqual(known(written));
    expect(known(await describeOne(written, name, null))).toEqual(known(before));
    expect(known(await look())).toEqual(known(before));
  });

  it('changes nothing when another one names the same, or when it only says what does not belong there', async () => {
    const before = await list();
    await describeOne(before, 'Billing', 'All of northwind/platform.');
    await describeOne(before, 'Staff portal', 'northwind/platform, and NW-33.');
    await describeOne(before, 'Website relaunch', 'Not the project Shop - Returns.');
    const after = await look();
    expect(after.workstreams.map(({ name, places, counts }) => [name, places, counts])).toEqual(before.workstreams.map(({ name, places, counts }) => [name, places, counts]));
  });

  it('counts less than what the person moved by hand', async () => {
    const now = await list();
    await send('PATCH', at(RETURNS), { workstreamId: called(now, 'Website relaunch').id });
    const written = await describeOne(now, 'Data cleanup', 'The project Shop - Returns.');
    for (const answer of [written, await look()]) expect([called(answer, 'Website relaunch').counts.tasks, called(answer, 'Data cleanup').counts.tasks]).toEqual([3, 1]);
  });

  it('counts less than what the settings file names', async () => {
    const agency = { id: 'agency', label: 'Agency', description: '', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [], isolated: false, githubRepos: ['contoso/shop-api'] } as WorkspaceDefinition;
    await stop();
    life = { ...life, workspaces: [...life.workspaces, agency], ownWorkspaces: true };
    from.now(life);
    start();
    const now = await look();
    const holders = (answer: WorkstreamsAnswer) => answer.workstreams.filter(({ places }) => places.some(({ id }) => id === 'repository:github.com/contoso/shop-api')).map(({ name }) => name);
    const text = 'All of contoso/shop-api and contoso/shop-web.';
    const written = await describeOne(now, 'Data cleanup', text);
    for (const answer of [written, await look()]) {
      expect(holders(answer)).toEqual(holders(now));
      expect(placesOf(answer, 'Data cleanup')).toContain('repository:github.com/contoso/shop-web');
    }
  });

  it('takes what it names into a group when it is that of a group', async () => {
    const before = await list();
    const { id } = group(before, 'Contoso');
    const written = await send('PATCH', `/groups/${id}`, { context: 'Data cleanup is for them, and so is northwind/platform.', contextWas: null });
    for (const answer of [written, await look()]) {
      expect([called(answer, 'Data cleanup').groupId, called(answer, 'Billing').groupId]).toEqual([id, group(before, 'Northwind').id]);
      // The pull request that no workstream has goes with its repository.
      expect([group(answer, 'Contoso').loose, group(answer, 'Northwind').loose]).toEqual([{ tasks: 0, pullRequests: 1 }, { tasks: 1, pullRequests: 0 }]);
    }
    await send('PATCH', `/groups/${id}`, { context: '', contextWas: group(written, 'Contoso').context });
    expect(known(await look())).toEqual(known(before));
  });
});

describe('a change that cannot be written down', () => {
  it('is not on the screen either, and no later write keeps it', async () => {
    const before = await list();
    const press: Press = ['PATCH', `/${called(before, 'Billing').id}`, { name: 'Money in', newGroup: 'Side projects' }];
    const isFull = (yes: boolean) =>
      store.db.exec(yes ? "CREATE TRIGGER no_room BEFORE UPDATE ON work_list BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END" : 'DROP TRIGGER no_room');
    isFull(true);
    expect((await call(...press)).status).toBe(500);
    expect(shown(await list())).toEqual(shown(before));
    isFull(false);
    expect(shown(await look())).toEqual(shown(before));
    await restart();
    expect(shown(await look())).toEqual(shown(before));

    const { undo, ...changed } = await send(...press);
    isFull(true);
    expect((await call('POST', '/undo', { undo })).status).toBe(500);
    expect(shown(await list())).toEqual(shown(changed));
    isFull(false);
    expect(shown(await send('POST', '/undo', { undo }))).toEqual(shown(before));
  });
});

describe('one that another window took out a moment ago', () => {
  it('can be dismissed once more, and is gone for all else', async () => {
    const now = await list();
    const [{ id }, other] = [called(now, 'Billing'), called(now, 'Shop').id];
    const { dismissed } = await send('POST', `/${id}/dismiss`, { why: 'wrong' });
    expect(await call('POST', `/${id}/dismiss`, { why: 'out_of_date' })).toMatchObject({ status: 200, body: { dismissed } });
    const presses: Press[] = [
      ['PATCH', `/${id}`, { name: 'Money in' }], ['PATCH', `/${id}`, { pinned: true }], ['PATCH', `/${id}`, { context: 'Invoices.', contextWas: null }],
      ['POST', `/${id}/merge`, { into: other }], ['POST', `/${other}/merge`, { into: id }], ['POST', `/${other}/dismiss`, { why: 'duplicate', of: id }],
      ['PATCH', at(RETURNS), { workstreamId: id }], ['PATCH', at('repository:github.com/northwind/gone'), { workstreamId: other }],
      ['PATCH', `/${other}`, { groupId: 'gone' }], ['PATCH', at(RETURNS), { newName: 'Returns', groupId: 'gone' }],
    ];
    for (const press of presses) expect([press, await refused(...press)]).toEqual([press, 404]);
    expect((await app.inject(`/api/workstreams/${id}`)).statusCode).toBe(404);
  });
});
