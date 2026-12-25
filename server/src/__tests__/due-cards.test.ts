import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inGroup } from '@dusk/shared/groups';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import { personToday, setPersonTimeZone } from '../person-time.js';
import { pushKey, PushService } from '../services/push.js';
import type { DashboardSnapshot, InboxCard, TrackerItem } from '../types.js';
import { FoundWorkstreams } from '../workstreams/found/service.js';

/** Two trackers and three groups on a computer without a settings file, where every tracker stands in the one workspace. */

type Answer = { items: TrackerItem[]; error: string | null };
const trackers = vi.hoisted(() => ({ linear: { items: [], error: null } as Answer, plane: { items: [], error: null } as Answer }));
vi.mock('../collectors/trackers.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../collectors/trackers.js')>()),
  collectLinearTrackers: async () => trackers.linear,
  collectPlaneTrackers: async () => trackers.plane,
}));
vi.mock('../collectors/health.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../collectors/health.js')>()),
  collectHealthAndUsage: async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] }),
}));

const ACME = 'group_acme';
const NORTHWIND = 'group_northwind';
const HARBOR = 'group_harbor';
const NAMES: Record<string, string> = { [ACME]: 'Acme', [NORTHWIND]: 'Northwind', [HARBOR]: 'Harbor' };
/** Noon, so that it is the same day in every zone this runs in. */
const NOON = Date.parse('2026-12-24T12:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let dir: string;
let server: Awaited<ReturnType<typeof createApp>>;
let version: number;
const file = (name: string) => path.join(dir, name);

/** The list as it is from now on: the group of each tracker project, which is what stands before the number of a task. */
let list: ReturnType<FoundWorkstreams['filing']>;
function listed(projects: Record<string, string>, { groups = [ACME, NORTHWIND, HARBOR], went = {} }: { groups?: string[]; went?: Record<string, string> } = {}): void {
  list = {
    version: ++version, went, groups: groups.map((id) => ({ id, name: NAMES[id]!, hidden: false })), groupOf: () => null,
    groupOfPlace: (place) => (place.kind === 'task' ? projects[place.key.split('-')[0]!] ?? null : null),
  };
}
const PROJECTS = { OPS: NORTHWIND, PAY: ACME, WEB: ACME };

const start = async () => {
  const none = file('none');
  server = await createApp({
    dbPath: file('inbox.sqlite'), uploadsDir: file('uploads'), disableTimer: true,
    configOverride: {
      t3EnvironmentId: 'local', t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
      vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none, operatorNames: ['Operator'],
    },
  });
};
const restart = async () => {
  await server.app.close();
  await start();
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-due-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
  version = 100;
  listed(PROJECTS);
  vi.spyOn(FoundWorkstreams.prototype, 'filing').mockImplementation(() => list);
  await start();
});
afterEach(async () => {
  await server.app.close();
  setPersonTimeZone(null);
  trackers.linear = trackers.plane = { items: [], error: null };
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A task of a project in one of the trackers. It was due the day before it is made. */
const task = (source: TrackerItem['source'], issueKey: string, extra: Partial<TrackerItem> = {}): TrackerItem => ({
  id: `${source}:${issueKey}`, source, workspace: 'work', issueKey, title: `${issueKey} title`, stateName: 'Todo', stateGroup: 'unstarted',
  priority: 'normal', assigneeName: 'Operator', ownerBucket: 'me', dueDate: personToday(new Date(NOON - DAY)), isOverdue: true, isDueToday: false,
  url: null, projectName: null, updatedAt: new Date(NOON - DAY).toISOString(), ...extra,
});
const plane = (...keys: string[]) => { trackers.plane = { items: keys.map((key) => task('plane', key)), error: null }; };
const linear = (...keys: string[]) => { trackers.linear = { items: keys.map((key) => task('linear', key)), error: null }; };

const isDue = (card: InboxCard) => card.kind === 'tracker_triage';
const tasksOf = (card: InboxCard) => (card.metadata.trackerItemIds as string[]).map((id) => id.split(':')[1]);
/** What the page shows of the cards of due tasks: who from, the group, what became of it, and the tasks. */
const shown = ({ cards }: Pick<DashboardSnapshot, 'cards'>) =>
  cards.filter(isDue).map((card) => [card.sender, card.groupId && NAMES[card.groupId], card.status, tasksOf(card).sort()]).sort((a, b) => String(a).localeCompare(String(b)));
const snapshot = async () => (await server.app.inject('/api/snapshot')).json() as DashboardSnapshot;
const read = () => server.sync.syncNow(false);
const post = async (url: string, payload: object) => {
  const res = await server.app.inject({ method: 'POST', url, payload });
  expect(res.statusCode).toBe(200);
  return res.json() as { snapshot: DashboardSnapshot };
};
const cardOf = async (sender: string, groupId: string | null, status = 'open') =>
  (await snapshot()).cards.find((card) => isDue(card) && card.sender === sender && card.groupId === groupId && card.status === status)!;
/** What a person can do to a card so that it leaves Open. */
const away = {
  done: (id: string) => post(`/api/cards/${id}/status`, { status: 'done', note: 'manual_done' }),
  hidden: (id: string) => post(`/api/cards/${id}/status`, { status: 'hidden' }),
  snoozed: (id: string) => post(`/api/cards/${id}/status`, { status: 'snoozed', snoozedUntil: new Date(Date.now() + HOUR).toISOString() }),
} as const;
const AWAY = ['done', 'hidden', 'snoozed'] as const;

describe('a card of due tasks', () => {
  it('is there for each tracker and each group, and All shows every one', async () => {
    plane('OPS-1', 'OPS-2', 'OPS-3');
    linear('WEB-1', 'WEB-2');
    const { cards } = await read();
    expect(shown({ cards })).toEqual([['Linear', 'Acme', 'open', ['WEB-1', 'WEB-2']], ['Plane', 'Northwind', 'open', ['OPS-1', 'OPS-2', 'OPS-3']]]);
    const under = (filter: string) => shown({ cards: cards.filter((card) => inGroup(card, filter)) }).map(([sender]) => sender);
    expect([under('all'), under(ACME), under(NORTHWIND), under(HARBOR)]).toEqual([['Linear', 'Plane'], ['Linear'], ['Plane'], []]);
    expect((await cardOf('Plane', NORTHWIND)).title).toBe('3 tracker items due (3 overdue)');
    const { contextVisibility } = await snapshot();
    expect(contextVisibility!.contexts.map(({ label, activeItemCount }) => [label, activeItemCount])).toEqual([['Acme', 1], ['Northwind', 1], ['Harbor', 0]]);
  });

  it('is there twice for a tracker with tasks of two groups, and once for its tasks in no group', async () => {
    plane('OPS-1', 'PAY-1', 'OLD-1', 'OLD-2');
    linear('WEB-1', 'OWN-1');
    expect(shown(await read())).toEqual([
      ['Linear', null, 'open', ['OWN-1']], ['Linear', 'Acme', 'open', ['WEB-1']],
      ['Plane', null, 'open', ['OLD-1', 'OLD-2']], ['Plane', 'Acme', 'open', ['PAY-1']], ['Plane', 'Northwind', 'open', ['OPS-1']],
    ]);
  });

  it('has a new task at once that the list of groups knows only the project of', async () => {
    const { groupOfPlace } = list;
    list = { ...list, version: ++version, groupOfPlace: (place) => groupOfPlace(place) ?? (place.kind === 'task' && place.project === 'Portal' ? NORTHWIND : null) };
    trackers.plane = { items: [task('plane', 'OPS-1'), task('plane', 'NEW-1', { projectName: 'Portal' }), task('plane', 'NEW-2')], error: null };
    expect(shown(await read())).toEqual([['Plane', null, 'open', ['NEW-2']], ['Plane', 'Northwind', 'open', ['NEW-1', 'OPS-1']]]);
  });

  it('stays the same card over a read, a day has its own, and the one of the day before closes', async () => {
    plane('OPS-1', 'PAY-1');
    await read();
    const before = (await snapshot()).cards;
    expect((await read()).cards).toEqual(before);
    vi.setSystemTime(NOON + DAY);
    const { cards } = await read();
    expect(shown({ cards })).toEqual([
      ['Plane', 'Acme', 'done', ['PAY-1']], ['Plane', 'Acme', 'open', ['PAY-1']], ['Plane', 'Northwind', 'done', ['OPS-1']], ['Plane', 'Northwind', 'open', ['OPS-1']],
    ]);
    expect(cards.filter(({ status }) => status === 'done').map(({ id, resolutionNote }) => [before.some((card) => card.id === id), resolutionNote]))
      .toEqual([[true, 'all_due_items_cleared'], [true, 'all_due_items_cleared']]);
  });

  it('waits for a tracker that cannot be read, while the other one goes on', async () => {
    plane('OPS-1');
    linear('WEB-1', 'WEB-2');
    await read();
    trackers.plane = { items: [], error: 'Plane API error 429' };
    linear('WEB-2');
    expect(shown(await read())).toEqual([['Linear', 'Acme', 'open', ['WEB-2']], ['Plane', 'Northwind', 'open', ['OPS-1']]]);
    linear();
    expect(shown(await read())).toEqual([['Linear', 'Acme', 'done', ['WEB-2']], ['Plane', 'Northwind', 'open', ['OPS-1']]]);
  });

  it('opens again when it closed by itself and something is due once more', async () => {
    plane('OPS-1');
    await read();
    const { id } = await cardOf('Plane', NORTHWIND);
    plane();
    expect(shown(await read())).toEqual([['Plane', 'Northwind', 'done', ['OPS-1']]]);
    plane('OPS-2');
    expect(shown(await read())).toEqual([['Plane', 'Northwind', 'open', ['OPS-2']]]);
    expect((await cardOf('Plane', NORTHWIND)).id).toBe(id);
  });
});

describe('what the person does to a card of due tasks', () => {
  it.each(AWAY)('holds for the tasks on it, and what falls due later comes up without them, when it is %s', async (how) => {
    plane('OPS-1', 'OPS-2', 'PAY-1');
    await read();
    await away[how]((await cardOf('Plane', NORTHWIND)).id);
    const [acme, northwind] = [['Plane', 'Acme', 'open', ['PAY-1']], ['Plane', 'Northwind', how, ['OPS-1', 'OPS-2']]];
    expect(shown(await read())).toEqual([acme, northwind]);

    plane('OPS-1', 'OPS-2', 'OPS-3', 'PAY-1');
    const three = ['Plane', 'Northwind', 'open', ['OPS-3']];
    expect(shown(await read())).toEqual([acme, northwind, three].sort((a, b) => String(a).localeCompare(String(b))));
    await restart();
    expect(shown(await read())).toEqual([acme, northwind, three].sort((a, b) => String(a).localeCompare(String(b))));

    await away.done((await cardOf('Plane', NORTHWIND)).id);
    plane('OPS-1', 'OPS-2', 'OPS-3', 'OPS-4', 'PAY-1');
    expect(shown(await read()).filter(([, group, status]) => group === 'Northwind' && status === 'open')).toEqual([['Plane', 'Northwind', 'open', ['OPS-4']]]);
  });

  it('keeps a closed card closed when a task on it is renamed, goes on or is done', async () => {
    plane('OPS-1', 'OPS-2');
    await read();
    await away.done((await cardOf('Plane', NORTHWIND)).id);
    trackers.plane = { items: [task('plane', 'OPS-2', { title: 'Another title', stateName: 'In Progress' })], error: null };
    expect(shown(await read())).toMatchObject([['Plane', 'Northwind', 'done', expect.arrayContaining(['OPS-2'])]]);
  });

  it('becomes one open card again once one that was put off is back', async () => {
    plane('OPS-1', 'OPS-2');
    await read();
    const { id } = await cardOf('Plane', NORTHWIND);
    await away.snoozed(id);
    plane('OPS-1', 'OPS-2', 'OPS-3');
    expect(shown(await read())).toHaveLength(2);
    vi.setSystemTime(NOON + HOUR + 60_000);
    expect(shown(await read())).toEqual([['Plane', 'Northwind', 'open', ['OPS-1', 'OPS-2', 'OPS-3']]]);
    expect((await cardOf('Plane', NORTHWIND)).id).toBe(id);
  });

  it('keeps a manual priority override from a joined card and conflicts when a stale tab acts on it', async () => {
    plane('OPS-1');
    await read();
    const { id: firstId } = await cardOf('Plane', NORTHWIND);
    await away.snoozed(firstId);
    plane('OPS-1', 'OPS-2');
    await read();
    const second = await cardOf('Plane', NORTHWIND);
    await post(`/api/cards/${second.id}/priority`, { priority: 'urgent', remember: false });
    vi.setSystemTime(NOON + HOUR + 60_000);
    await read();
    const merged = await cardOf('Plane', NORTHWIND);
    expect(merged).toMatchObject({ id: firstId, priority: 'urgent', manualPriorityOverride: true });
    // A stale tab that still shows the joined card gets a conflict so it refreshes.
    const guard = { expectedStatus: second.status, expectedUpdatedAt: second.updatedAt, expectedAskMessageId: null };
    expect((await server.app.inject({ method: 'POST', url: `/api/cards/${second.id}/status`, payload: { status: 'done', ...guard } })).statusCode).toBe(409);
    expect((await server.app.inject({ method: 'POST', url: `/api/cards/${second.id}/priority`, payload: { priority: 'low', remember: false, ...guard } })).statusCode).toBe(409);
    expect((await server.app.inject({ method: 'POST', url: `/api/cards/${second.id}/status`, payload: { status: 'done' } })).statusCode).toBe(404);
  });

  it('keeps a card of one group put off over several days while other groups stay open', async () => {
    plane('OPS-1', 'OPS-2', 'PAY-1');
    linear('WEB-1');
    await read();
    const { id: northwindId } = await cardOf('Plane', NORTHWIND);
    await post(`/api/cards/${northwindId}/status`, { status: 'snoozed', snoozedUntil: new Date(NOON + 3 * DAY).toISOString() });

    // On day 2, Northwind stays put off while Acme gets its cards for the new day.
    vi.setSystemTime(NOON + DAY);
    expect(shown(await read())).toEqual([
      ['Linear', 'Acme', 'done', ['WEB-1']], ['Linear', 'Acme', 'open', ['WEB-1']],
      ['Plane', 'Acme', 'done', ['PAY-1']], ['Plane', 'Acme', 'open', ['PAY-1']],
      ['Plane', 'Northwind', 'snoozed', ['OPS-1', 'OPS-2']],
    ]);

    // On day 3, OPS-1 is done and OPS-3 falls due in Northwind; only OPS-3 comes up, and OPS-2 stays put off.
    vi.setSystemTime(NOON + 2 * DAY);
    plane('OPS-2', 'OPS-3', 'PAY-1');
    const day3 = shown(await read()).filter(([, , status]) => status !== 'done');
    expect(day3).toEqual([
      ['Linear', 'Acme', 'open', ['WEB-1']], ['Plane', 'Acme', 'open', ['PAY-1']],
      ['Plane', 'Northwind', 'open', ['OPS-3']], ['Plane', 'Northwind', 'snoozed', ['OPS-2']],
    ]);

    // On day 4 once the snooze is over, OPS-2 joins OPS-3 on Northwind's card of day 4 without mixing into Acme.
    vi.setSystemTime(NOON + 3 * DAY + 60_000);
    const day4 = shown(await read()).filter(([, , status]) => status !== 'done');
    expect(day4).toEqual([
      ['Linear', 'Acme', 'open', ['WEB-1']], ['Plane', 'Acme', 'open', ['PAY-1']],
      ['Plane', 'Northwind', 'open', ['OPS-2', 'OPS-3']],
    ]);
    expect(server.store.getCardById(northwindId)?.status).toBe('done');
  });

  it('becomes one open card again after Undo', async () => {
    plane('OPS-1');
    await read();
    const { id } = await cardOf('Plane', NORTHWIND);
    await away.done(id);
    plane('OPS-1', 'OPS-2');
    await read();
    const { snapshot: back } = await post(`/api/cards/${id}/status`, { status: 'open' });
    expect(back.cards.find((card) => card.id === id)?.status).toBe('open');
    expect(shown(await read())).toEqual([['Plane', 'Northwind', 'open', ['OPS-1', 'OPS-2']]]);
    expect((await cardOf('Plane', NORTHWIND)).id).toBe(id);
  });

  it('keeps a priority to the card of that tracker and that group, also tomorrow', async () => {
    plane('OPS-1', 'PAY-1', 'OLD-1');
    linear('OPS-9');
    await read();
    const priorities = async () => Object.fromEntries((await snapshot()).cards.filter((card) => isDue(card) && card.status === 'open')
      .map((card) => [`${card.sender} ${card.groupId && NAMES[card.groupId]}`, card.priority]));
    expect(await priorities()).toEqual({ 'Plane Acme': 'high', 'Plane Northwind': 'high', 'Plane null': 'high', 'Linear Northwind': 'high' });
    await post(`/api/cards/${(await cardOf('Plane', NORTHWIND)).id}/priority`, { priority: 'low', remember: true });
    await post(`/api/cards/${(await cardOf('Plane', null)).id}/priority`, { priority: 'normal', remember: true });
    const after = { 'Plane Acme': 'high', 'Plane Northwind': 'low', 'Plane null': 'normal', 'Linear Northwind': 'high' };
    expect(await priorities()).toEqual(after);
    vi.setSystemTime(NOON + DAY);
    await read();
    expect(await priorities()).toEqual(after);
    // A newer choice takes the place of the one before, for that card alone.
    await post(`/api/cards/${(await cardOf('Plane', NORTHWIND)).id}/priority`, { priority: 'urgent', remember: true });
    expect(await priorities()).toEqual({ ...after, 'Plane Northwind': 'urgent' });
    expect((await snapshot()).rules).toHaveLength(2);
  });

  const hide = (groupId: string | null) => ({ ruleType: 'suppress', matchField: 'due_tasks', matchValue: 'Plane', matchName: 'Plane', groupId });

  it('hides later cards of that tracker in that group and no others', async () => {
    plane('OPS-1', 'PAY-1', 'OLD-1');
    linear('OPS-9');
    await read();
    const { snapshot: after } = await post('/api/rules', hide(NORTHWIND));
    expect(after.rules).toMatchObject([{ matchField: 'due_tasks', matchValue: 'Plane', groupId: NORTHWIND }]);
    expect(shown(after)).toEqual([
      ['Linear', 'Northwind', 'open', ['OPS-9']], ['Plane', null, 'open', ['OLD-1']], ['Plane', 'Acme', 'open', ['PAY-1']], ['Plane', 'Northwind', 'hidden', ['OPS-1']],
    ]);
    // The same words for another group are another rule.
    expect((await post('/api/rules', hide(null))).snapshot.rules).toHaveLength(2);
    expect((await post('/api/rules', hide(null))).snapshot.rules).toHaveLength(2);
    vi.setSystemTime(NOON + DAY);
    const open = shown(await read()).filter(([, , status]) => status === 'open');
    expect(open).toEqual([['Linear', 'Northwind', 'open', ['OPS-9']], ['Plane', 'Acme', 'open', ['PAY-1']]]);
  });

  it('has one card for what such a rule holds back, which is back as one when the rule goes', async () => {
    plane('OPS-1');
    await read();
    const { snapshot: { rules } } = await post('/api/rules', hide(NORTHWIND));
    plane('OPS-1', 'OPS-2');
    expect(shown(await read())).toEqual([['Plane', 'Northwind', 'hidden', ['OPS-1', 'OPS-2']]]);
    const { snapshot: after } = (await server.app.inject({ method: 'DELETE', url: `/api/rules/${rules[0]!.id}` })).json() as { snapshot: DashboardSnapshot };
    expect(shown(after)).toEqual([['Plane', 'Northwind', 'open', ['OPS-1', 'OPS-2']]]);
  });

  it('brings nothing back when all tasks on a card held by a rule are done before the rule goes', async () => {
    plane('OPS-1');
    await read();
    const { snapshot: { rules } } = await post('/api/rules', hide(NORTHWIND));
    plane();
    await read();
    const { snapshot: after } = (await server.app.inject({ method: 'DELETE', url: `/api/rules/${rules[0]!.id}` })).json() as { snapshot: DashboardSnapshot };
    expect(shown(after).filter(([, , status]) => status === 'open')).toEqual([]);
  });

  it('brings back the card of today alone when such a rule goes after some days', async () => {
    plane('OPS-1');
    await read();
    const { snapshot: { rules } } = await post('/api/rules', hide(NORTHWIND));
    vi.setSystemTime(NOON + DAY);
    plane('OPS-1', 'OPS-2');
    await read();
    vi.setSystemTime(NOON + 2 * DAY);
    await read();
    const { snapshot: after } = (await server.app.inject({ method: 'DELETE', url: `/api/rules/${rules[0]!.id}` })).json() as { snapshot: DashboardSnapshot };
    const expected = [['Plane', 'Northwind', 'hidden', ['OPS-1']], ['Plane', 'Northwind', 'hidden', ['OPS-1', 'OPS-2']], ['Plane', 'Northwind', 'open', ['OPS-1', 'OPS-2']]];
    expect(shown(after)).toEqual(expected);
    expect(shown(await read())).toEqual(expected);
  });

  it('leaves a rule from before the update as it was', async () => {
    plane('OPS-1', 'PAY-1');
    linear('OPS-9');
    await read();
    await post('/api/rules', { ruleType: 'suppress', matchField: 'sender', matchValue: 'Plane', matchName: 'Plane', workspace: 'work', groupId: ACME });
    expect(shown(await read())).toEqual([['Linear', 'Northwind', 'open', ['OPS-9']], ['Plane', 'Acme', 'hidden', ['PAY-1']], ['Plane', 'Northwind', 'hidden', ['OPS-1']]]);
  });

  it('reuses the same card across reads while a rule holds today’s card', async () => {
    plane('OPS-1');
    await read();
    await post('/api/rules', hide(NORTHWIND));
    const held = await cardOf('Plane', NORTHWIND, 'hidden');
    const deletes = vi.spyOn(server.store, 'deleteDueCard');
    const upserts = vi.spyOn(server.store, 'upsertCard');
    await read();
    const afterSame = await cardOf('Plane', NORTHWIND, 'hidden');
    expect(afterSame).toMatchObject({ id: held.id, fingerprint: held.fingerprint, updatedAt: held.updatedAt });
    expect(deletes).not.toHaveBeenCalled();
    expect(upserts.mock.results.length).toBeGreaterThan(0);
    expect(upserts.mock.results.every(({ value }) => !(value as { changed?: boolean })?.changed)).toBe(true);
    plane('OPS-1', 'OPS-2');
    await read();
    const afterAdd = await cardOf('Plane', NORTHWIND, 'hidden');
    expect(afterAdd).toMatchObject({ id: held.id, fingerprint: held.fingerprint });
    expect(deletes).not.toHaveBeenCalled();
    expect(tasksOf(afterAdd)).toEqual(['OPS-1', 'OPS-2']);
  });

  it('does not count yesterday’s rule-hidden card as put away by hand', async () => {
    linear('WEB-1');
    await read();
    vi.setSystemTime(NOON + DAY);
    const { snapshot: { rules } } = await post('/api/rules', { ruleType: 'suppress', matchField: 'due_tasks', matchValue: 'Linear', matchName: 'Linear', groupId: ACME });
    expect(shown(await snapshot())).toEqual([['Linear', 'Acme', 'hidden', ['WEB-1']]]);
    await server.app.inject({ method: 'DELETE', url: `/api/rules/${rules[0]!.id}` });
    expect(shown(await read()).filter(([, , status]) => status === 'open')).toEqual([['Linear', 'Acme', 'open', ['WEB-1']]]);
  });
});

describe('due tasks that go to another group', () => {
  const MOVED = { ...PROJECTS, PAY: NORTHWIND };

  it('are on the card there at once, without an alert and without looking new', async () => {
    plane('OPS-1', 'PAY-1', 'PAY-2');
    linear('WEB-1');
    await read();
    const { id, askCreatedAt } = await cardOf('Plane', NORTHWIND);
    const alerts = vi.spyOn(PushService.prototype, 'notifyForCard');
    vi.setSystemTime(NOON + HOUR);
    listed(MOVED);
    expect(shown(await snapshot())).toEqual([['Linear', 'Acme', 'open', ['WEB-1']], ['Plane', 'Northwind', 'open', ['OPS-1', 'PAY-1', 'PAY-2']]]);
    expect(await cardOf('Plane', NORTHWIND)).toMatchObject({ id, askCreatedAt, title: '3 tracker items due (3 overdue)' });
    const after = await snapshot();
    expect((await read()).cards.filter(isDue).map((card) => [card.id, card.askCreatedAt])).toEqual(after.cards.filter(isDue).map((card) => [card.id, card.askCreatedAt]));
    expect(alerts).not.toHaveBeenCalled();
  });

  it('go by the rules of the group they are in now', async () => {
    plane('OPS-1', 'PAY-1', 'WEB-1');
    await read();
    await post('/api/rules', { ruleType: 'suppress', matchField: 'due_tasks', matchValue: 'Plane', matchName: 'Plane', groupId: NORTHWIND });
    expect(shown(await snapshot())).toEqual([['Plane', 'Acme', 'open', ['PAY-1', 'WEB-1']], ['Plane', 'Northwind', 'hidden', ['OPS-1']]]);
    // One comes to where such cards are always hidden, and one leaves.
    listed({ OPS: HARBOR, PAY: NORTHWIND, WEB: ACME });
    const expected = [['Plane', 'Acme', 'open', ['WEB-1']], ['Plane', 'Harbor', 'open', ['OPS-1']], ['Plane', 'Northwind', 'hidden', ['PAY-1']]];
    expect(shown(await snapshot())).toEqual(expected);
    expect(shown(await read())).toEqual(expected);
  });

  it('take no rule along into another group, which would hide the tasks that were there', async () => {
    plane('OPS-1', 'PAY-1');
    await read();
    await post('/api/rules', { ruleType: 'suppress', matchField: 'due_tasks', matchValue: 'Plane', matchName: 'Plane', groupId: ACME });
    expect(shown(await snapshot())).toEqual([['Plane', 'Acme', 'hidden', ['PAY-1']], ['Plane', 'Northwind', 'open', ['OPS-1']]]);
    const alerts = vi.spyOn(PushService.prototype, 'notifyForCard');
    listed({ OPS: NORTHWIND, PAY: NORTHWIND }, { groups: [NORTHWIND, HARBOR], went: { [ACME]: NORTHWIND } });
    const expected = [['Plane', 'Northwind', 'open', ['OPS-1', 'PAY-1']]];
    expect(shown(await snapshot())).toEqual(expected);
    expect(shown(await read())).toEqual(expected);
    expect((await snapshot()).rules).toMatchObject([{ matchField: 'due_tasks', groupId: ACME }]);
    expect(alerts).not.toHaveBeenCalled();
  });

  it('take their card along when there is none yet', async () => {
    plane('PAY-1');
    await read();
    const { id, askCreatedAt } = await cardOf('Plane', ACME);
    vi.setSystemTime(NOON + HOUR);
    listed({ ...PROJECTS, PAY: HARBOR });
    expect((await snapshot()).cards.filter(isDue)).toMatchObject([{ id, askCreatedAt, groupId: HARBOR, status: 'open' }]);
  });

  it.each(AWAY)('come up alone where the card of the day is %s', async (how) => {
    plane('OPS-1', 'PAY-1');
    await read();
    await away[how]((await cardOf('Plane', NORTHWIND)).id);
    listed(MOVED);
    const expected = [['Plane', 'Northwind', how, ['OPS-1']], ['Plane', 'Northwind', 'open', ['PAY-1']]].sort((a, b) => String(a).localeCompare(String(b)));
    expect(shown(await snapshot())).toEqual(expected);
    expect(shown(await read())).toEqual(expected);
  });

  it.each(AWAY)('stay %s when their card was, and are not on the open one there', async (how) => {
    plane('OPS-1', 'PAY-1');
    await read();
    await away[how]((await cardOf('Plane', ACME)).id);
    listed(MOVED);
    const expected = [['Plane', 'Northwind', how, ['PAY-1']], ['Plane', 'Northwind', 'open', ['OPS-1']]].sort((a, b) => String(a).localeCompare(String(b)));
    expect(shown(await snapshot())).toEqual(expected);
    expect(shown(await read())).toEqual(expected);
  });

  it('are named nowhere from then on when that group is hidden, on closed cards neither', async () => {
    plane('OPS-1', 'PAY-1', 'WEB-1');
    await read();
    await away.done((await cardOf('Plane', ACME)).id);
    linear('PAY-9', 'WEB-9');
    await read();
    await server.app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: HARBOR, hidden: true } });
    listed({ ...PROJECTS, PAY: HARBOR });
    const now = await snapshot();
    expect(shown(now)).toEqual([['Linear', 'Acme', 'open', ['WEB-9']], ['Plane', 'Acme', 'done', ['WEB-1']], ['Plane', 'Northwind', 'open', ['OPS-1']]]);
    expect(JSON.stringify([now.cards, now.trackers])).not.toContain('PAY-');
    await server.app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: HARBOR, hidden: false } });
    expect(shown(await snapshot())).toContainEqual(['Linear', 'Harbor', 'open', ['PAY-9']]);
  });

  it('follow a group that goes into another one, those that have left the tracker too', async () => {
    plane('OPS-1', 'PAY-1', 'PAY-2');
    await read();
    await away.done((await cardOf('Plane', ACME)).id);
    plane('OPS-1', 'PAY-2');
    await read();
    listed({ OPS: NORTHWIND, PAY: NORTHWIND }, { groups: [NORTHWIND, HARBOR], went: { [ACME]: NORTHWIND } });
    expect(shown(await snapshot())).toEqual([['Plane', 'Northwind', 'done', ['PAY-1', 'PAY-2']], ['Plane', 'Northwind', 'open', ['OPS-1']]]);
  });

  it('keep the words of a closed card for each of its tasks, also of one that has left the tracker', async () => {
    trackers.plane = { items: [
      task('plane', 'PAY-1', { title: 'Send (the) invoice', stateName: 'Waits for the bank' }), task('plane', 'WEB-1', { dueDate: personToday(new Date(NOON)), isOverdue: false, isDueToday: true }),
      task('plane', 'WEB-2'),
    ], error: null };
    await read();
    await away.done((await cardOf('Plane', ACME)).id);
    trackers.plane = { items: [task('plane', 'PAY-1', { title: 'Send (the) invoice', stateName: 'Done soon' })], error: null };
    await read();
    listed({ ...PROJECTS, PAY: HARBOR });
    const [web, pay] = [await cardOf('Plane', ACME, 'done'), await cardOf('Plane', HARBOR, 'done')];
    expect(pay).toMatchObject({ title: '1 tracker item due (1 overdue)', summary: 'PAY-1: Send (the) invoice', items: [{ ask: 'PAY-1: Send (the) invoice (Waits for the bank)' }] });
    expect(pay.body).toBe(`- [PAY-1] Send (the) invoice (Waits for the bank, due ${personToday(new Date(NOON - DAY))})`);
    expect(web).toMatchObject({ title: '2 tracker items due (1 overdue)', resolvedAt: pay.resolvedAt, resolutionNote: 'manual_done' });
    expect(tasksOf(web).sort()).toEqual(['WEB-1', 'WEB-2']);
  });

  it('does not carry an urgent task priority onto another part of a split closed card', async () => {
    trackers.plane = { items: [
      task('plane', 'WEB-1', { priority: 'urgent' }),
      task('plane', 'PAY-1', { priority: 'normal', dueDate: personToday(new Date(NOON)), isOverdue: false, isDueToday: true }),
    ], error: null };
    await read();
    await away.done((await cardOf('Plane', ACME)).id);
    // PAY-1 leaves the store, then WEB-1's project moves to Harbor so the closed card splits.
    trackers.plane = { items: [task('plane', 'WEB-1', { priority: 'urgent' })], error: null };
    await read();
    listed({ ...PROJECTS, WEB: HARBOR });
    expect(await cardOf('Plane', ACME, 'done')).toMatchObject({ basePriority: 'normal', priority: 'normal', score: 55 });
  });

  it('does not carry a hide rule onto sibling copies when splitting a waiting card from yesterday', async () => {
    plane('PAY-1', 'WEB-1');
    await read();
    await post('/api/rules', { ruleType: 'suppress', matchField: 'due_tasks', matchValue: 'Plane', matchName: 'Plane', groupId: NORTHWIND });
    // Yesterday's open card in Acme still waits on Plane, which has not answered today.
    vi.setSystemTime(NOON + DAY);
    listed({ OPS: NORTHWIND, PAY: NORTHWIND, WEB: HARBOR });
    expect(shown(await snapshot())).toEqual([
      ['Plane', 'Harbor', 'open', ['WEB-1']], ['Plane', 'Northwind', 'hidden', ['PAY-1']],
    ]);
  });

  it('marks a split-off card as already told so its new fingerprint carries no fresh alert', async () => {
    plane('PAY-1', 'WEB-1');
    await read();
    listed({ ...PROJECTS, WEB: HARBOR });
    const split = await cardOf('Plane', HARBOR);
    expect(server.store.hasPushBeenSent(pushKey(split))).toBe(true);
  });
});

describe('the first start after the update', () => {
  const PLANE_KEYS = ['OPS-1', 'OPS-2', 'OPS-3'];
  /** The card of today as the version before left it: all due tasks, in no group, with the group of each beside it. */
  async function before(status: string, note: string | null, extra: { snoozedUntil?: string; groups?: string; lines?: string[] } = {}): Promise<string> {
    plane(...PLANE_KEYS);
    linear('WEB-1');
    await read();
    const { store } = server;
    const [keep, ...rest] = store.listCards().filter(isDue);
    const ids = [...PLANE_KEYS.map((key) => `plane:${key}`), 'linear:WEB-1', 'plane:PAY-7'];
    const names = extra.lines ?? [...PLANE_KEYS, 'WEB-1', 'PAY-7'];
    for (const { id } of rest) store.db.prepare('DELETE FROM cards WHERE id = ?').run(id);
    store.db.exec('ALTER TABLE cards ADD COLUMN task_groups_json TEXT');
    store.db.prepare(
      `UPDATE cards SET group_id = NULL, status = ?, resolution_note = ?, resolved_at = ?, snoozed_until = ?, title = ?, body = ?, items_json = ?, metadata_json = ?, task_groups_json = ? WHERE id = ?`
    ).run(
      status, note, status === 'done' ? new Date(NOON).toISOString() : null, extra.snoozedUntil ?? null, '5 tracker items due (5 overdue)',
      names.map((name) => `- [${name}] ${name} title (Todo, due 2026-12-23)`).join('\n'),
      JSON.stringify(names.map((name) => ({ ask: `${name}: ${name} title (Todo)`, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: '2026-12-23' }))),
      JSON.stringify({ trackerItemIds: ids }),
      extra.groups ?? JSON.stringify(Object.fromEntries(ids.map((id) => [id, id.includes('OPS') ? NORTHWIND : ACME]))), keep!.id,
    );
    return keep!.id;
  }
  const until = new Date(NOON + 3 * HOUR).toISOString();

  it.each([['open', null], ['done', 'manual_done'], ['hidden', null], ['snoozed', null]] as const)('deals out a card that is %s, each part as it was', async (status, note) => {
    const id = await before(status, note, status === 'snoozed' ? { snoozedUntil: until } : {});
    await restart();
    const now = await snapshot();
    const parts = [['Linear', 'Acme', status, ['WEB-1']], ['Plane', 'Acme', status, ['PAY-7']], ['Plane', 'Northwind', status, PLANE_KEYS]];
    expect(shown(now)).toEqual(parts);
    expect(now.cards.find((card) => card.id === id)).toMatchObject({ sender: 'Plane', groupId: NORTHWIND });
    for (const card of now.cards.filter(isDue)) {
      expect(card).toMatchObject({ resolutionNote: note, snoozedUntil: status === 'snoozed' ? until : null, askCreatedAt: new Date(NOON).toISOString() });
      expect(card.items.map(({ ask }) => ask)).toEqual(tasksOf(card).map((key) => `${key}: ${key} title (Todo)`));
    }
    expect(server.store.db.prepare('PRAGMA table_info(cards)').all().map(({ name }) => name)).not.toContain('task_groups_json');

    // The next reads find it all as it is. A task that is done leaves a card that waits, and stays on a closed one.
    const after = shown(await read());
    expect(after.filter(([, , now]) => now === 'open')).toEqual(status === 'open' ? [parts[0], parts[2]] : []);
    expect(shown(await read())).toEqual(after);
    await restart();
    expect(shown(await read())).toEqual(after);
  });

  it('names no task of a hidden group, not even one that has left the tracker', async () => {
    await before('done', 'manual_done');
    await server.app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: ACME, hidden: true } });
    await restart();
    const now = await snapshot();
    expect(shown(now)).toEqual([['Plane', 'Northwind', 'done', PLANE_KEYS]]);
    expect(JSON.stringify(now.cards)).not.toMatch(/PAY-7|WEB-1/);
  });

  it('gives no task the words of another when the card has not a line for each', async () => {
    await before('done', 'manual_done', { lines: [...PLANE_KEYS, 'WEB-1'] });
    server.store.db.exec(`UPDATE cards SET metadata_json = '{"trackerItemIds":["plane:PAY-7","plane:OPS-1","plane:OPS-2","plane:OPS-3","linear:WEB-1"]}' WHERE kind = 'tracker_triage'`);
    await restart();
    const said = Object.fromEntries((await snapshot()).cards.filter(isDue).map((card) => [`${card.sender} ${NAMES[card.groupId!]}`, card.items.map(({ ask }) => ask.split(':')[0])]));
    expect(said).toEqual({ 'Plane Acme': [], 'Plane Northwind': PLANE_KEYS, 'Linear Acme': ['WEB-1'] });
  });

  it('starts also when the groups of a card cannot be read', async () => {
    await before('open', null, { groups: '{"plane:OPS-1":' });
    await restart();
    expect(shown(await read()).filter(([, , status]) => status === 'open')).toEqual([['Linear', 'Acme', 'open', ['WEB-1']], ['Plane', 'Northwind', 'open', PLANE_KEYS]]);
  });

  it('keeps a done task with null in task_groups_json in no group instead of the card group', async () => {
    const id = await before('done', 'manual_done', {
      groups: JSON.stringify({ 'plane:OPS-1': NORTHWIND, 'plane:OPS-2': NORTHWIND, 'plane:OPS-3': NORTHWIND, 'linear:WEB-1': ACME, 'plane:PAY-7': null }),
    });
    // Under the version before, the card itself could hold a workspace group while a gone task had null in task_groups_json.
    server.store.db.prepare('UPDATE cards SET group_id = ? WHERE id = ?').run(ACME, id);
    await restart();
    const now = await snapshot();
    expect(shown(now)).toEqual([
      ['Linear', 'Acme', 'done', ['WEB-1']], ['Plane', null, 'done', ['PAY-7']], ['Plane', 'Northwind', 'done', PLANE_KEYS],
    ]);
  });

  it('splits old due cards in the person’s saved time zone rather than the server’s own', async () => {
    // 10:30Z and 12:00Z on Dec 24 are the same day in UTC and PKT, but Dec 24 and Dec 25 in Auckland (+13).
    const res = await server.app.inject({ method: 'PATCH', url: '/api/alerts', payload: { quietHours: { timezone: 'Pacific/Auckland' } } });
    expect(res.statusCode).toBe(200);
    const id = await before('open', null);
    const { store } = server;
    const second = store.copyDueCard(id);
    store.db.prepare('UPDATE cards SET ask_created_at = ? WHERE id = ?').run('2026-12-24T10:30:00.000Z', id);
    store.db.prepare('UPDATE cards SET ask_created_at = ? WHERE id = ?').run('2026-12-24T12:00:00.000Z', second);
    // Simulate a fresh process start before applyPersonZone runs.
    setPersonTimeZone(null);
    await restart();
    const open = (await snapshot()).cards.filter((card) => isDue(card) && card.status === 'open');
    expect(open.map((card) => [card.sender, NAMES[card.groupId!], card.askCreatedAt]).sort()).toEqual([
      ['Linear', 'Acme', '2026-12-24T10:30:00.000Z'],
      ['Linear', 'Acme', '2026-12-24T12:00:00.000Z'],
      ['Plane', 'Acme', '2026-12-24T10:30:00.000Z'],
      ['Plane', 'Acme', '2026-12-24T12:00:00.000Z'],
      ['Plane', 'Northwind', '2026-12-24T10:30:00.000Z'],
      ['Plane', 'Northwind', '2026-12-24T12:00:00.000Z'],
    ]);
  });
});
