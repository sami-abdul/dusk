import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineHealth, T3Project } from '@dusk/shared';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import {
  findTarget, firstTarget, HERE, keepLastStart, lastStart, projectOn, shownTarget, startPlaces, t3Plan, type StartPlace,
} from '../places';

const machine = (id: string, more: Partial<MachineHealth> = {}): MachineHealth => ({
  id, name: id === 'env-laptop' ? 'Laptop' : 'Studio', kind: 'local', thisDevice: id === 'env-laptop', state: 'connected',
  route: 'local', reason: null, silent: false, lastSuccessAt: '2026-12-24T08:00:00.000Z', ...more,
} as MachineHealth);
const project = (id: string, title: string, environmentId?: string, more: Partial<T3Project> = {}): T3Project => ({
  id, title, workspace: 'work', defaultProvider: null, defaultModel: null, ...(environmentId ? { environmentId } : {}), ...more,
});
const t3 = (...machines: MachineHealth[]) => ({ state: 'connected' as const, otherProfile: false, machines });
const place = (id: string, projects: T3Project[], closed: StartPlace['closed'] = null): StartPlace => ({ id, name: id, projects, closed });

const site = project('p-site', 'Northwind site', 'env-laptop');
const app = project('p-app', 'Northwind app', 'env-studio');

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('window', {
    location: { hostname: 'localhost' },
    localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('where a thread can start', () => {
  it('lists every machine with its own projects', () => {
    const places = startPlaces({ projects: [app, site], t3: t3(machine('env-laptop'), machine('env-studio')) });
    expect(places.map(({ id, name, closed, projects }) => [id, name, closed, projects.map(({ title }) => title)])).toEqual([
      ['env-laptop', 'Laptop', null, ['Northwind site']],
      ['env-studio', 'Studio', null, ['Northwind app']],
    ]);
  });

  it('names a computer that is not in Connections, for which the t3 command starts the thread', () => {
    const own = project('p-own', 'Orchard');
    const state = { projects: [own, app], t3: t3(machine('env-studio')) };
    expect(startPlaces(state)[0]).toEqual({ id: HERE, name: 'This computer', projects: [own], closed: null });
    expect(startPlaces({ projects: [own] })).toHaveLength(1);
    vi.stubGlobal('window', { location: { hostname: 'dusk.example.ts.net' } });
    expect(startPlaces(state)[0].name).toBe('The computer Dusk runs on');
  });

  it('starts through the t3 command also while the connection to this computer is down', () => {
    const own = project('p-own', 'Orchard');
    const [here] = startPlaces({ projects: [own], t3: t3(machine('env-laptop', { state: 'history', silent: true })) });
    expect(here).toMatchObject({ id: 'env-laptop', projects: [own], closed: null });
  });

  it.each<[string, Partial<MachineHealth>, string, string]>([
    ['can only be read', { state: 'read_only' }, 'Read only', 'Dusk can read Studio, but not start threads there. Allow replies for it in Settings, Connections.'],
    ['is turned off', { state: 'off' }, 'Turned off', 'Studio is turned off. Turn it on in Settings, Connections.'],
    ['ended the connection', { state: 'refused' }, 'Connect again', 'Connect Studio again in Settings, Connections.'],
    ['was just lost', { state: 'asleep' }, 'Connecting', 'Dusk is connecting to Studio.'],
    ['is away', { state: 'asleep', silent: true, lastSuccessAt: null }, 'Offline', 'Studio is offline. Your text stays here until it is back.'],
    ['has no project', {}, 'No project yet', 'T3 on Studio has no project yet. Add one there, and it shows here.'],
  ])('says why nothing can start on a machine that %s', (_name, more, state, line) => {
    const projects = more.state ? [app] : [];
    expect(startPlaces({ projects, t3: t3(machine('env-studio', more)) })[0].closed).toEqual({ state, line });
  });

  it('does not say that a machine has no project while a group is hidden', () => {
    const state = { projects: [], t3: t3(machine('env-studio')), contextVisibility: { contexts: [], hiddenContextIds: ['group_h'], hiddenWorkspaceIds: [] } };
    expect(startPlaces(state)[0].closed).toEqual({
      state: 'No project to show', line: 'T3 on Studio has no project in the groups you show. Show a hidden one in Settings, or add a project there.',
    });
  });

  it('says so of this computer in its own words', () => {
    const silent = machine('env-laptop', { state: 'asleep', silent: true });
    expect(startPlaces({ projects: [], t3: t3(silent) })[0].closed?.line).toBe('T3 does not answer on Laptop. Open it there.');
    expect(startPlaces({ projects: [], t3: { ...t3(silent), otherProfile: true } })[0].closed).toEqual({
      state: 'Another T3 runs here', line: 'Dusk was set up with another T3. Open that one again to start threads on Laptop.',
    });
  });

  it('keeps the projects of a machine that is away, and of no other', () => {
    const before = startPlaces({ projects: [app], t3: t3(machine('env-studio')) });
    const away = machine('env-studio', { state: 'asleep', silent: true });
    expect(startPlaces({ projects: [], t3: t3(away) }, before)[0].projects).toEqual([app]);
    expect(startPlaces({ projects: [], t3: t3(machine('env-studio')) }, before)[0].projects).toEqual([]);
    const inHarbor = [{ ...before[0], projects: [{ ...app, groupId: 'group_h' }] }];
    const contextVisibility = { contexts: [], hiddenContextIds: ['group_h'], hiddenWorkspaceIds: [] };
    expect(startPlaces({ projects: [], t3: t3(away), contextVisibility }, inHarbor)[0].projects).toEqual([]);
    const own = startPlaces({ projects: [project('p-own', 'Orchard')] });
    expect(startPlaces({ projects: [] }, own)).toEqual(own);
  });
});

describe('the project the window shows', () => {
  const places = [place('env-laptop', [site]), place('env-studio', [app, project('p-none', 'No project', 'env-studio')])];

  it('is found by its ID alone, because a computer gets its own once it is connected', () => {
    expect(findTarget(places, { machineId: HERE, projectId: 'p-site' })).toEqual({ place: places[0], project: site });
    expect(findTarget(places, { machineId: 'env-studio', projectId: 'p-site' })).toEqual({ place: places[1], project: null });
    expect(findTarget(places, { machineId: '', projectId: '' })).toEqual({ place: null, project: null });
    const here = place(HERE, [site]);
    expect(findTarget([here, places[1]], { machineId: 'env-laptop', projectId: 'p-site' })).toEqual({ place: here, project: site });
    // A copy of the project on another machine is another project.
    expect(findTarget(places, { machineId: 'env-attic', projectId: 'p-site' })).toEqual({ place: null, project: null });
  });

  it('is the only one there is, or that of the last start, and otherwise none', () => {
    expect(firstTarget([places[0]], 'all', null)).toEqual({ machineId: 'env-laptop', projectId: 'p-site' });
    expect(firstTarget([places[1]], 'all', null)).toEqual({ machineId: 'env-studio', projectId: 'p-app' });
    expect(firstTarget(places, 'all', null)).toEqual({ machineId: 'env-laptop', projectId: '' });
    expect(firstTarget(places, 'all', { machineId: 'env-studio', projectId: 'p-app' })).toEqual({ machineId: 'env-studio', projectId: 'p-app' });
    expect(firstTarget(places, 'all', { machineId: 'env-studio', projectId: 'p-gone' })).toEqual({ machineId: 'env-studio', projectId: '' });
    expect(firstTarget([], 'all', null)).toEqual({ machineId: '', projectId: '' });
  });

  it('is never one of another group, nor on a machine where nothing can start', () => {
    const home = place('env-studio', [project('p-home', 'Garden', 'env-studio', { groupId: 'group_h' })]);
    expect(firstTarget([places[0], home], 'group_h', { machineId: 'env-laptop', projectId: 'p-site' })).toEqual({ machineId: 'env-studio', projectId: 'p-home' });
    expect(firstTarget([places[0], home], 'group_g', null)).toEqual({ machineId: 'env-laptop', projectId: '' });
    const closed = { ...places[0], closed: { state: 'Offline', line: '' } };
    expect(firstTarget([closed, home], 'all', { machineId: 'env-laptop', projectId: 'p-site' })).toEqual({ machineId: 'env-studio', projectId: 'p-home' });
  });

  it('stays as picked while it is there, and also when it is gone once something was typed for it', () => {
    const gone = { machineId: 'env-laptop', projectId: 'p-gone' };
    expect(shownTarget(places, { machineId: 'env-studio', projectId: 'p-app' }, 'all', false)).toEqual({ machineId: 'env-studio', projectId: 'p-app' });
    expect(shownTarget(places, { machineId: 'env-studio', projectId: '' }, 'all', false)).toEqual({ machineId: 'env-studio', projectId: '' });
    expect(shownTarget([places[0]], gone, 'all', true)).toEqual(gone);
    expect(shownTarget([places[0]], gone, 'all', false)).toEqual({ machineId: 'env-laptop', projectId: 'p-site' });
    keepLastStart({ machineId: 'env-studio', projectId: 'p-app' });
    expect(shownTarget(places, { machineId: '', projectId: '' }, 'all', false)).toEqual({ machineId: 'env-studio', projectId: 'p-app' });
  });

  it('is the one of the same name on another machine, or its only one', () => {
    const copy = project('p-copy', 'Northwind site', 'env-studio');
    expect(projectOn(place('env-studio', [app, copy]), 'Northwind site')).toBe('p-copy');
    expect(projectOn(place('env-studio', [app, copy]), 'Orchard')).toBe('');
    expect(projectOn(place('env-studio', [app]), 'Orchard')).toBe('p-app');
  });
});

describe('the plan T3 picks', () => {
  const plans: ProviderCatalogEntry[] = [{
    providerId: 'claude_work', label: 'Claude Work', provider: 'claude', status: 'ok', defaultModel: 'claude-opus-5-5',
    models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', options: [{ id: 'effort', label: 'Effort', defaultValue: 'high', choices: [{ value: 'high', label: 'High' }, { value: 'max', label: 'Max' }] }] }],
  }];
  const set = project('p-site', 'Northwind site', 'env-laptop', {
    defaultProvider: 'claude_work', defaultModel: 'claude-opus-5-5', defaultOptions: { effort: 'max' },
  });

  it('is known for a project on a connected machine', () => {
    expect(t3Plan(set, plans)).toEqual({ providerId: 'claude_work', model: 'claude-opus-5-5', effort: 'max', effortOptionId: 'effort' });
    expect(t3Plan({ ...set, defaultOptions: undefined }, plans)).toMatchObject({ model: 'claude-opus-5-5', effort: null });
  });

  it('is not known for the t3 command, nor when the machine does not list it', () => {
    expect(t3Plan({ ...set, environmentId: undefined }, plans)).toBeNull();
    expect(t3Plan(set, [])).toBeNull();
    expect(t3Plan(null, plans)).toBeNull();
    expect(t3Plan(project('p-site', 'Northwind site', 'env-laptop'), plans)).toBeNull();
  });
});

describe('the last start', () => {
  it('is kept in this browser', () => {
    expect(lastStart()).toBeNull();
    keepLastStart({ machineId: 'env-studio', projectId: 'p-app' });
    expect(lastStart()).toEqual({ machineId: 'env-studio', projectId: 'p-app' });
    window.localStorage.setItem('ci.last-start', '{"machineId":3}');
    expect(lastStart()).toBeNull();
    window.localStorage.setItem('ci.last-start', 'no');
    expect(lastStart()).toBeNull();
  });

  it('is left out where the browser keeps nothing', () => {
    vi.stubGlobal('window', { get localStorage() { throw new Error('denied'); } });
    expect(() => keepLastStart({ machineId: 'env-studio', projectId: 'p-app' })).not.toThrow();
    expect(lastStart()).toBeNull();
  });
});
