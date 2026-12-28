import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StateLog, stateName } from '@dusk/shared/state-changes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceRoute } from '../connectors/types.js';
import { ContextService } from '../contexts/service.js';
import { ContextStore } from '../contexts/store.js';
import { Store } from '../db.js';
import { pushKey } from '../services/push.js';
import { SyncEngine } from '../sync.js';
import type { CommsItem, DashboardSnapshot, InboxCard, RuntimeConfig, TrackerItem, WorkspaceDefinition, Workstream } from '../types.js';
import type { FiledPlace, Filing } from '../workstreams/found/filing.js';

/** Everything here stands where a made-up list of workstreams puts it. The real list has its own tests. */

const HERE = 'env-studio';
const LAPTOP = 'env-laptop';
const workspace = (id: string, label: string, extra: Partial<WorkspaceDefinition> = {}): WorkspaceDefinition => ({
  id, label, threadTitlePatterns: [`^${id}`], commsFilePatterns: [], trackerSources: [], ...extra,
});
const ACME: [string, string] = ['acme', 'Acme'];
const STUDIO: [string, string] = ['Studio', 'Studio'];
const NORTHWIND: [string, string] = ['group_n', 'Northwind'];
const HARBOR: [string, string] = ['group_h', 'Harbor'];

interface Listed {
  groups?: [id: string, name: string][];
  /** The group of each thread it has, by machine and ID. */
  threads?: Record<string, string>;
  places?: Record<string, string>;
  /** Machines that sent nothing since the start. While there is one, nobody can say of an unknown place either. */
  away?: string[];
  went?: Record<string, string>;
}

let dir: string;
let store: Store;
let config: RuntimeConfig;
let contexts: ContextService;
let list: Filing;
let routes: Record<string, WorkspaceRoute>;
let asked: number;
let version: number;
let began: number;

const nameOf = (place: FiledPlace) =>
  place.kind === 'place' ? place.id : place.kind === 'repository' ? place.key : place.kind === 'task' ? `${place.tracker}:${place.key}` : `${place.environmentId}:${place.projectId}`;

/** The list as it is from now on. */
function listed({ groups = [ACME, STUDIO, NORTHWIND, HARBOR], threads = {}, places = {}, away = [], went = {} }: Listed): void {
  list = {
    version: ++version,
    groups: groups.map(([id, name]) => ({ id, name, hidden: false })),
    went,
    groupOf: (machine, id) => {
      asked += 1;
      if (away.includes(machine)) return undefined;
      const groupId = threads[`${machine}/${id}`];
      return groupId ? { groupId, workstreamId: 'work_1' } : null;
    },
    groupOfPlace: (place) => places[nameOf(place)] ?? (away.length ? undefined : null),
  };
}

const openStore = () => new Store(path.join(dir, 'inbox.sqlite'));
const start = () => {
  contexts = new ContextService(store, config, () => ({
    list: () => list, routeOf: (id) => routes[id] ?? { mode: 'all', workspaceIds: [], updatedAt: null },
  }));
};

const restart = () => {
  store.close();
  store = openStore();
  start();
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-groups-'));
  store = openStore();
  config = {
    t3EnvironmentId: HERE, operatorNames: [], quietHours: { enabled: false },
    workspaces: [workspace('acme', 'Acme'), workspace('services', 'Services', { context: 'Studio' }), workspace('launch', 'Launch', { context: 'Studio' })],
  } as unknown as RuntimeConfig;
  routes = {};
  [asked, version, began] = [0, 0, Date.now()];
  listed({});
  start();
});
afterEach(() => {
  store.close();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Counted from the start of each test, so rows of the same minute keep the order they were written in. */
const minutesAgo = (minutes: number) => new Date(began - minutes * 60_000).toISOString();
/** A stored card. The key and the link of a thread are as each reader writes them. */
function addCard(id: string, extra: Partial<InboxCard> = {}): InboxCard {
  return store.upsertCard({
    id, fingerprint: id, kind: 'decision', workspace: 'services', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
    title: id, summary: id, body: id, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: [],
    threadId: null, threadTitle: null, threadLink: null, sourceRef: null, sender: null, channel: null, buriedTurns: 0,
    askCreatedAt: minutesAgo(30), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {}, ...extra,
  }).card;
}
const here = (id: string) => ({ threadId: id, threadLink: `t3-thread://v2/${HERE}/${id}` });
const onLaptop = (id: string) => ({ threadId: `@${LAPTOP}/${id}`, threadLink: `t3-thread://v2/${LAPTOP}/${id}` });
function addComms(id: string, extra: Partial<CommsItem> = {}): void {
  store.upsertCommsItem({
    id, workspace: 'services', channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply', contact: id, subject: id, preview: id,
    fullText: 'Does Thursday work?', sourceFile: null, threadId: null, threadLink: null, createdAt: minutesAgo(30), updatedAt: minutesAgo(30), ...extra,
  });
}
const stream = (id: string, extra: Partial<Workstream> = {}): Workstream => ({
  id, workspace: 'services', title: id, threadId: id, threadLink: `t3-thread://v2/${HERE}/${id}`, status: 'idle', activeProvider: '', activeModel: '',
  lane: 'unknown', blockedOnMeCount: 0, waitingOnOthersCount: 0, runningWorkersCount: 0, itemCount: 0, compactionRisk: false, openPrs: [],
  blockedOnMeSummary: [], waitingOnOthersSummary: [], runningSummary: [], lastActivityAt: minutesAgo(5), ...extra,
});
const task = (issueKey: string, extra: Partial<TrackerItem> = {}): TrackerItem => ({
  id: `task-${issueKey}`, source: 'linear', workspace: 'services', issueKey, title: `${issueKey} title`, stateName: 'Todo', stateGroup: 'unstarted',
  priority: 'normal', assigneeName: null, ownerBucket: 'me', dueDate: '2026-01-01', isOverdue: true, isDueToday: false, url: null, projectName: null,
  updatedAt: minutesAgo(30), ...extra,
});

function engine(): SyncEngine {
  const push = { getPublicKey: () => null, notifyForCard: async () => false };
  const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: '' }) };
  return new SyncEngine(store, config, push as never, voice as never, undefined, contexts);
}

/** Has everything filed by the list as it is, as any read does. */
const look = () => contexts.getState();
const cardGroup = (id: string) => store.getCardById(id)?.groupId;
const cardGroups = (...ids: string[]) => ids.map(cardGroup);
const commsGroup = (id: string) => store.getCommsById(id)?.groupId;

describe('the group that something stands in', () => {
  it('is that of its thread, on this computer and on a linked one', () => {
    listed({ threads: { [`${HERE}/t-1`]: 'group_n', [`${LAPTOP}/t-1`]: 'group_h' } });
    look();
    addCard('here', here('t-1'));
    // Before T3 has written its ID, a link says `local` for this computer.
    addCard('local', { threadId: 't-1', threadLink: 't3-thread://v2/local/t-1' });
    addCard('no-link', { threadId: 't-1' });
    addCard('laptop', onLaptop('t-1'));
    addComms('draft', { ...onLaptop('t-1'), direction: 'outbound_draft', state: 'pending_review' });
    store.replaceWorkstreams([stream('t-1'), stream('t-2')]);
    expect(cardGroups('here', 'local', 'no-link', 'laptop')).toEqual(['group_n', 'group_n', 'group_n', 'group_h']);
    expect(commsGroup('draft')).toBe('group_h');
    expect(store.listWorkstreams().map(({ id, groupId }) => [id, groupId])).toEqual([['t-1', 'group_n'], ['t-2', 'Studio']]);
    // Threads that a machine has at the moment and nothing stores.
    const groupOf = contexts.groupOf();
    expect([groupOf('services', { machine: LAPTOP, id: 't-1' }), groupOf('services', { machine: LAPTOP, id: 't-9' }), groupOf('gone')]).toEqual(['group_h', 'Studio', null]);
  });

  it('is that of its repository, its task or its project when it has no thread', () => {
    listed({ places: { 'github.com/acme/web': 'group_n', 'linear:APP-1': 'group_h', [`${HERE}:p-site`]: 'group_n' } });
    look();
    addCard('linked:github:Acme/Web/pull/12', { kind: 'linked_item' });
    addCard('linked:github:acme/other/pull/3', { kind: 'linked_item' });
    store.replaceTrackerItems('linear', [task('APP-1'), task('APP-2')]);
    store.replaceProjects(['p-site', 'p-none'].map((id) => ({ id, title: id, workspace: 'acme', defaultProvider: null, defaultModel: null })));
    expect(cardGroups('linked:github:Acme/Web/pull/12', 'linked:github:acme/other/pull/3')).toEqual(['group_n', 'Studio']);
    expect(store.listTrackerItems().map(({ issueKey, groupId }) => [issueKey, groupId])).toEqual([['APP-1', 'group_h'], ['APP-2', 'Studio']]);
    expect(store.listProjects().map(({ id, groupId }) => [id, groupId])).toEqual([['p-none', 'acme'], ['p-site', 'group_n']]);
  });

  it('is the one the settings file files it in while the list has it nowhere, and none when that left the list', () => {
    listed({ groups: [ACME, NORTHWIND] });
    look();
    addCard('acme-ask', { ...here('t-1'), workspace: 'acme' });
    addCard('studio-ask', here('t-2'));
    addComms('chat');
    expect([...cardGroups('acme-ask', 'studio-ask'), commsGroup('chat')]).toEqual(['acme', null, null]);
  });

  it('is found again as soon as a thread begins to answer to another title', () => {
    listed({});
    look();
    store.replaceWorkstreams([stream('t-1')]);
    store.replaceWorkstreams([stream('t-1', { workspace: 'acme' })]);
    expect(store.listWorkstreams()[0]!.groupId).toBe('acme');
  });
});

describe('another list', () => {
  const seed = () => {
    listed({ threads: { [`${HERE}/t-1`]: 'group_n', [`${LAPTOP}/t-1`]: 'group_n' } });
    look();
    addCard('first', { ...here('t-1'), askCreatedAt: minutesAgo(50) });
    addCard('second', { ...onLaptop('t-1'), askCreatedAt: minutesAgo(40) });
    addCard('later', { ...here('t-1'), status: 'snoozed', snoozedUntil: minutesAgo(-60) });
    addCard('done', { ...here('t-1'), status: 'done', resolvedAt: minutesAgo(5) });
    addCard('other', { askCreatedAt: minutesAgo(45) });
    addComms('draft', { ...here('t-1'), direction: 'outbound_draft', state: 'pending_review' });
  };

  it('moves open and closed cards and drafts with their workstream, and changes nothing else of them', () => {
    seed();
    const rows = () => store.listSnapshotCards().map(({ groupId: _group, ...rest }) => rest);
    const before = rows();
    listed({ threads: { [`${HERE}/t-1`]: 'group_h', [`${LAPTOP}/t-1`]: 'group_h' } });
    look();
    expect(cardGroups('first', 'second', 'later', 'done', 'other')).toEqual(['group_h', 'group_h', 'group_h', 'group_h', 'Studio']);
    expect(commsGroup('draft')).toBe('group_h');
    // The state, the version, the times and the order: with these a page would show a card as new.
    expect(rows()).toEqual(before);
  });

  it('keeps the order of what was closed or written in the same moment', () => {
    listed({ threads: { [`${HERE}/t-0`]: 'group_n', [`${HERE}/t-1`]: 'acme', [`${HERE}/t-2`]: 'group_h' } });
    look();
    const all = [0, 1, 2];
    for (const i of all) {
      addCard(`card-${i}`, here(`t-${i}`));
      addComms(`draft-${i}`, { ...here(`t-${i}`), direction: 'outbound_draft', state: 'pending_review', updatedAt: minutesAgo(5) });
    }
    store.batchUpdateCardStatus(all.map((i) => `card-${i}`), 'done');
    const order = () => [store.listSnapshotCards(), store.listCards('done'), store.listComms()].map((rows) => rows.map(({ id }) => id.split('-')[1]));
    expect(order()).toEqual([['0', '1', '2'], ['0', '1', '2'], ['0', '1', '2']]);
    listed({ threads: { [`${HERE}/t-0`]: 'group_h', [`${HERE}/t-1`]: 'group_n', [`${HERE}/t-2`]: 'acme' } });
    look();
    expect(cardGroups('card-0', 'card-1', 'card-2')).toEqual(['group_h', 'group_n', 'acme']);
    expect(order()).toEqual([['0', '1', '2'], ['0', '1', '2'], ['0', '1', '2']]);
  });

  it('is asked once, not once for each card and read', () => {
    seed();
    listed({ threads: { [`${HERE}/t-1`]: 'group_h' } });
    asked = 0;
    look();
    const once = asked;
    for (let i = 0; i < 20; i += 1) [look(), contexts.hiddenGroups(), contexts.pushFilter(), contexts.groupOf()];
    expect([once, asked]).toEqual([5, 5]);
  });

  it('is read for the lists without the long texts of each row', () => {
    const { db } = store;
    const prepare = vi.spyOn(db, 'prepare');
    store.listSnapshotCards(60, ['group_h']);
    store.listComms(['group_h']);
    const lists = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.startsWith('SELECT id FROM'));
    prepare.mockRestore();
    expect(lists).toHaveLength(4);
    for (const sql of lists) expect(JSON.stringify(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...sql.match(/\?/g)!.map(() => 1)))).toContain('COVERING INDEX');
  });

  it('leaves everything of a machine that is away where it stood, also over a restart', () => {
    seed();
    store.replaceWorkstreams([stream('t-1')]);
    listed({ threads: { [`${HERE}/t-1`]: 'group_h' }, away: [HERE, LAPTOP] });
    restart();
    look();
    expect(cardGroups('first', 'second', 'done')).toEqual(['group_n', 'group_n', 'group_n']);
    // The rows of threads are written anew with each read.
    store.replaceWorkstreams([stream('t-1', { title: 'Another title' }), stream('t-2')]);
    expect(store.listWorkstreams().map(({ id, groupId }) => [id, groupId])).toEqual([['t-1', 'group_n'], ['t-2', 'Studio']]);
    // A new ask of a thread stands where its others stand.
    addCard('new', { ...onLaptop('t-1'), workspace: 'acme' });
    expect(cardGroup('new')).toBe('group_n');

    listed({ threads: { [`${HERE}/t-1`]: 'group_h' } });
    look();
    expect(cardGroups('first', 'second', 'new')).toEqual(['group_h', 'Studio', 'acme']);
  });

  it('leaves a thread that a machine has at the moment where its stored rows stand, while nobody can say', () => {
    listed({ threads: { [`${HERE}/t-1`]: 'group_h', [`${LAPTOP}/t-2`]: 'group_h' } });
    look();
    contexts.update({ contextId: 'group_h', hidden: true });
    // The reader of T3's history gives its rows an ID of their own.
    store.replaceWorkstreams([stream('t-1', { id: 'ws_t-1' })]);
    addCard('laptop', onLaptop('t-2'));
    listed({ away: [HERE, LAPTOP] });
    restart();
    const groupOf = contexts.groupOf();
    const at = (machine: string, id: string) => groupOf('services', { machine, id });
    expect([at(HERE, 't-1'), at(LAPTOP, 't-2'), at(HERE, 't-2'), at(LAPTOP, 't-1')]).toEqual(['group_h', 'group_h', 'Studio', 'Studio']);

    listed({ threads: { [`${HERE}/t-1`]: 'group_n' } });
    expect([contexts.groupOf()('services', { machine: HERE, id: 't-1' }), contexts.groupOf()('services', { machine: LAPTOP, id: 't-2' })]).toEqual(['group_n', 'Studio']);
  });

  it('brings the drafts of a machine that was turned off back where they stood, while nobody can say', () => {
    listed({ threads: { [`${LAPTOP}/t-1`]: 'group_n' } });
    look();
    const waits = { ...onLaptop('t-1'), direction: 'outbound_draft', state: 'pending_review' } as const;
    addComms('draft', waits);
    store.takeDraftsAway(LAPTOP);
    listed({ away: [LAPTOP] });
    look();
    store.bringDraftsBack(LAPTOP);
    // The next draft of a thread stands with its others, and so does the thread itself.
    addComms('next', waits);
    expect([commsGroup('draft'), commsGroup('next'), contexts.groupOf()('services', { machine: LAPTOP, id: 't-1' })]).toEqual(['group_n', 'group_n', 'group_n']);

    store.takeDraftsAway(LAPTOP);
    listed({ threads: { [`${LAPTOP}/t-1`]: 'group_h' } });
    look();
    store.bringDraftsBack(LAPTOP);
    expect([commsGroup('draft'), commsGroup('next')]).toEqual(['group_h', 'group_h']);
  });

  it('leaves nothing behind that only its workspace had put somewhere, while nobody can say', () => {
    listed({ threads: { [`${HERE}/t-9`]: 'group_n' } });
    look();
    addCard('found', { ...here('t-9'), workspace: 'launch' });
    addCard('closed', { ...here('t-1'), status: 'done', resolvedAt: minutesAgo(5) });
    listed({ away: [HERE] });
    look();
    const filed = (workspaceId: string) => {
      store.replaceWorkstreams([stream('t-1', { workspace: workspaceId })]);
      store.replaceTrackerItems('linear', [task('APP-1', { workspace: workspaceId })]);
      addCard(`ask-${workspaceId}`, { ...here('t-1'), workspace: workspaceId });
      return [store.listWorkstreams()[0]!.groupId, store.listTrackerItems()[0]!.groupId, cardGroup(`ask-${workspaceId}`)];
    };
    expect(filed('launch')).toEqual(['Studio', 'Studio', 'Studio']);
    // The person gives the thread a title that names another workspace, and the task goes to a project of that one.
    expect(filed('acme')).toEqual(['acme', 'acme', 'acme']);

    // After a restart the settings file has that workspace in a context of its own.
    config.workspaces = config.workspaces.map((one) => (one.id === 'launch' ? workspace('launch', 'Launch') : one));
    listed({ groups: [ACME, STUDIO, ['launch', 'Launch'], NORTHWIND], away: [HERE] });
    restart();
    look();
    expect(cardGroups('ask-launch', 'ask-acme', 'closed', 'found')).toEqual(['launch', 'acme', 'Studio', 'group_n']);
  });

  it('follows a group into the one it went to, over several steps, while nobody can say more', () => {
    seed();
    listed({ groups: [ACME, STUDIO, HARBOR], went: { group_n: 'group_x', group_x: 'group_h', a: 'b', b: 'a' }, away: [HERE, LAPTOP] });
    expect(look().movedGroups).toEqual({ group_n: 'group_h', group_x: 'group_h' });
    expect(cardGroups('first', 'second')).toEqual(['group_h', 'group_h']);
  });

  it('that cannot be read leaves everything where it stood, and is tried again with the next look', () => {
    seed();
    const warned = vi.spyOn(console, 'warn').mockReturnValue();
    listed({ threads: { [`${HERE}/t-1`]: 'group_h' } });
    const { groupOf } = list;
    list = { ...list, groupOf: (machine, id) => { if (machine === LAPTOP) throw new Error('gone'); return groupOf(machine, id); } };
    expect(look().contexts.map(({ contextId }) => contextId)).toEqual(['acme', 'Studio', 'group_n', 'group_h']);
    expect(cardGroups('first', 'second')).toEqual(['group_n', 'group_n']);
    expect(warned).toHaveBeenCalled();
    list = { ...list, groupOf };
    look();
    expect(cardGroups('first', 'second')).toEqual(['group_h', 'Studio']);
  });

  it('reaches an open page as a change of the rows that moved', () => {
    seed();
    const sync = engine();
    const pages = new StateLog<DashboardSnapshot>();
    const has = stateName(pages.settle(sync.buildSnapshot()));
    listed({ threads: { [`${HERE}/t-1`]: 'group_h', [`${LAPTOP}/t-1`]: 'group_n' } });
    pages.settle(sync.buildSnapshot());
    const { cards, comms } = pages.since(has)!.lists!;
    expect(cards!.put.map(([, row]) => [(row as InboxCard).id, (row as InboxCard).groupId]).sort())
      .toEqual([['done', 'group_h'], ['first', 'group_h'], ['later', 'group_h']]);
    expect(comms!.put).toMatchObject([[0, { id: 'draft', groupId: 'group_h' }]]);
    // Nothing changed places.
    expect([cards!.order, comms!.order, cards!.gone]).toEqual([undefined, undefined, undefined]);
  });
});

describe('what a change of groups alerts', () => {
  const mayAlert = (id: string) => {
    const card = store.getCardById(id)!;
    return contexts.pushFilter()(card) && !store.hasPushBeenSent(pushKey(card));
  };
  const hide = (contextId: string, hidden = true) => contexts.update({ contextId, hidden });

  it('is nothing for what comes out of a hidden group, except an ask that the list has only now seen', () => {
    listed({ threads: { [`${HERE}/t-1`]: 'group_h', [`${HERE}/t-2`]: 'group_h' } });
    hide('group_h');
    addCard('old', here('t-1'));
    addCard('of-now', { ...here('t-2'), askCreatedAt: new Date().toISOString() });
    addCard('elsewhere', here('t-3'));
    expect(['old', 'of-now', 'elsewhere'].map(mayAlert)).toEqual([false, false, true]);
    listed({ threads: { [`${HERE}/t-1`]: 'group_n', [`${HERE}/t-2`]: 'group_n' } });
    look();
    expect(cardGroups('old', 'of-now')).toEqual(['group_n', 'group_n']);
    expect(['old', 'of-now', 'elsewhere'].map(mayAlert)).toEqual([false, true, true]);
  });

  it('is nothing at the first start after the update, when nothing stored had a group yet', () => {
    // As the version before left it: a context that was hidden, and rows that nobody filed under a group.
    store.close();
    store = openStore();
    new ContextStore(store).write(new Map([['Studio', true]]));
    addCard('hidden-ask', here('t-1'));
    addCard('shown-ask', { ...here('t-2'), workspace: 'acme' });
    expect(cardGroups('hidden-ask', 'shown-ask')).toEqual([null, null]);
    const versions = store.listCards().map(({ id, updatedAt }) => [id, updatedAt]);

    listed({ threads: { [`${HERE}/t-1`]: 'group_n' } });
    start();
    look();
    expect(cardGroups('hidden-ask', 'shown-ask')).toEqual(['group_n', 'acme']);
    expect(['hidden-ask', 'shown-ask'].map(mayAlert)).toEqual([false, true]);
    expect(store.listCards().map(({ id, updatedAt }) => [id, updatedAt])).toEqual(versions);
    // The one that is hidden stays hidden under its name.
    expect(look().hiddenContextIds).toEqual(['Studio']);
  });
});

describe('a new install', () => {
  it('leaves Work and Personal with the first groups, and loses nothing that stood there', () => {
    config.workspaces = [workspace('work', 'Work'), workspace('personal', 'Personal')];
    listed({ groups: [['work', 'Work'], ['personal', 'Personal']] });
    look();
    addCard('ask', { ...here('t-1'), workspace: 'work' });
    addCard('no-thread', { workspace: 'work' });
    addComms('chat', { workspace: 'work' });
    expect([...cardGroups('ask', 'no-thread'), commsGroup('chat')]).toEqual(['work', 'work', 'work']);

    listed({ groups: [NORTHWIND, HARBOR], threads: { [`${HERE}/t-1`]: 'group_n' } });
    expect(look().contexts.map(({ label }) => label)).toEqual(['Northwind', 'Harbor']);
    expect([...cardGroups('ask', 'no-thread'), commsGroup('chat')]).toEqual(['group_n', null, null]);
    expect(store.listSnapshotCards(60, ['group_n', 'group_h']).map(({ id }) => id)).toEqual(['no-thread']);
    expect(store.listComms(['group_n', 'group_h']).map(({ id }) => id)).toEqual(['chat']);
  });
});

describe('what comes in from an account', () => {
  const send = (connector: string, ...workspaceIds: string[]) => {
    routes[connector] = { mode: workspaceIds.length ? 'selected' : 'all', workspaceIds, updatedAt: null };
    contexts.rerouted();
  };

  it('stands in the group the person chose, and follows that one when it goes into another', () => {
    listed({ places: { 'github.com/acme/web': 'group_n' } });
    look();
    addCard('linked:github:acme/web/pull/1', { kind: 'linked_item' });
    addComms('linked:slack:C1');
    send('slack', 'group_h');
    send('github', 'group_h', 'group_n');
    // Of several, a pull request goes to the one it belongs to.
    expect([cardGroup('linked:github:acme/web/pull/1'), commsGroup('linked:slack:C1')]).toEqual(['group_n', 'group_h']);
    send('github', 'group_h');
    expect(cardGroup('linked:github:acme/web/pull/1')).toBe('group_h');
    addComms('linked:slack:C2');
    expect(commsGroup('linked:slack:C2')).toBe('group_h');

    listed({ groups: [ACME, STUDIO, NORTHWIND], went: { group_h: 'group_n' } });
    look();
    expect([cardGroup('linked:github:acme/web/pull/1'), commsGroup('linked:slack:C2')]).toEqual(['group_n', 'group_n']);
    send('slack');
    expect(commsGroup('linked:slack:C2')).toBe('Studio');
  });

  it('stays with its workspace when it is a mail that the notes hold too, whatever was chosen for the account', () => {
    addComms('linked:zoho-mail:1-1');
    addComms('linked:zoho-mail:1-2');
    store.db.prepare(`UPDATE comms_items SET linked_reply_json = '{"noted":true}' WHERE id = 'linked:zoho-mail:1-1'`).run();
    listed({});
    send('zoho-mail', 'group_h');
    look();
    expect([commsGroup('linked:zoho-mail:1-1'), commsGroup('linked:zoho-mail:1-2')]).toEqual(['Studio', 'group_h']);
  });

  it('counts a workspace that was chosen before there were groups as its group', () => {
    addComms('linked:slack:C1', { workspace: 'acme' });
    send('slack', 'launch');
    expect(commsGroup('linked:slack:C1')).toBe('Studio');
    send('slack', 'gone');
    expect(commsGroup('linked:slack:C1')).toBe('acme');
  });
});

describe('a card of due tasks', () => {
  /** A card of the days when one had the tasks of all groups. */
  const mixed = (...keys: string[]) => addCard('due', {
    kind: 'tracker_triage', groupId: 'Studio', channel: 'Linear', title: `${keys.length} tracker items due (${keys.length} overdue)`, body: keys.join(' and '),
    items: keys.map((key) => ({ ask: `${key}: ${key} title (Todo)`, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: '2026-01-01' })),
    metadata: { trackerItemIds: keys.map((key) => `task-${key}`) },
  });
  const due = () => store.listCards().filter(({ kind }) => kind === 'tracker_triage')
    .map(({ groupId, status, metadata }) => [groupId, status, metadata.trackerItemIds]);

  it('stands with the tasks of one group in that group, and nothing names those of a hidden one', () => {
    store.replaceTrackerItems('linear', [task('APP-1'), task('SHOP-1')]);
    mixed('APP-1', 'SHOP-1');
    listed({ places: { 'linear:APP-1': 'group_n', 'linear:SHOP-1': 'group_h' } });
    expect(contexts.getState().contexts.map(({ contextId, activeItemCount }) => [contextId, activeItemCount]))
      .toEqual([['acme', 0], ['Studio', 0], ['group_n', 1], ['group_h', 1]]);
    expect(due()).toEqual(expect.arrayContaining([['group_n', 'open', ['task-APP-1']], ['group_h', 'open', ['task-SHOP-1']]]));

    contexts.update({ contextId: 'group_h', hidden: true });
    const shown = engine().buildSnapshot();
    expect(shown.cards).toMatchObject([{ id: 'due', title: '1 tracker item due (1 overdue)', metadata: { trackerItemIds: ['task-APP-1'] } }]);
    expect(JSON.stringify([shown.cards, shown.trackers])).not.toContain('SHOP-1');
    contexts.update({ contextId: 'group_n', hidden: true });
    expect(engine().buildSnapshot().cards).toEqual([]);
    // Hiding is only for the eye.
    expect(due()).toHaveLength(2);
  });

  it('keeps to its group once its tasks are done and have left the tracker, also over a restart and a merge', () => {
    store.replaceTrackerItems('linear', [task('APP-1'), task('SHOP-1')]);
    mixed('APP-1', 'SHOP-1', 'OLD-1');
    store.updateCardStatus('due', 'done');
    listed({ places: { 'linear:APP-1': 'group_n', 'linear:SHOP-1': 'group_h' } });
    look();
    contexts.update({ contextId: 'group_h', hidden: true });
    const closed = () => engine().buildSnapshot().cards;

    store.replaceTrackerItems('linear', [task('APP-1')]);
    listed({ groups: [ACME, STUDIO, NORTHWIND], places: { 'linear:APP-1': 'group_n' } });
    restart();
    // Nobody knows whose OLD-1 was. It counts where the card stood.
    expect(closed()).toEqual(expect.arrayContaining([
      expect.objectContaining({ groupId: 'Studio', status: 'done', body: expect.stringContaining('OLD-1') }),
      expect.objectContaining({ groupId: 'group_n', status: 'done', body: expect.stringContaining('APP-1') }),
    ]));
    expect(closed()).toHaveLength(2);
    expect(JSON.stringify(closed())).not.toContain('SHOP-1');

    // Its group goes into one that is shown.
    listed({ groups: [ACME, STUDIO, NORTHWIND], places: { 'linear:APP-1': 'group_n' }, went: { group_h: 'group_n' } });
    expect(closed().map(({ groupId, status, title }) => [groupId, status, title]).sort()).toEqual([
      ['Studio', 'done', '1 tracker item due (1 overdue)'], ['group_n', 'done', '1 tracker item due (1 overdue)'], ['group_n', 'done', '1 tracker item due (1 overdue)'],
    ]);
  });

  it('is not written again while its tasks stay where they are', () => {
    store.replaceTrackerItems('linear', [task('APP-1')]);
    mixed('APP-1');
    const versions = [1, 2, 3].map(() => {
      listed({ places: { 'linear:APP-1': 'group_n' } });
      look();
      return store.getCardById('due')?.updatedAt;
    });
    expect(new Set(versions).size).toBe(1);
  });

  it('goes with its tasks to another group', () => {
    store.replaceTrackerItems('linear', [task('APP-1'), task('APP-2')]);
    mixed('APP-1', 'APP-2');
    for (const group of ['group_n', 'group_h']) {
      listed({ places: { 'linear:APP-1': group, 'linear:APP-2': group } });
      look();
      expect(due()).toEqual([[group, 'open', ['task-APP-1', 'task-APP-2']]]);
    }
  });

  it('keeps a due card with no group out of its workspace context when written and refiled', () => {
    listed({ groups: [ACME, STUDIO, NORTHWIND] });
    look();
    addCard('ungrouped', { kind: 'tracker_triage', workspace: 'services', groupId: null, channel: 'Plane', metadata: { trackerItemIds: ['plane:FREE-1'] } });
    expect(store.getCardById('ungrouped')?.groupId).toBeNull();
    // Refiling for a new version of the list leaves it in no group too.
    listed({ groups: [ACME, STUDIO, NORTHWIND] });
    look();
    expect(store.getCardById('ungrouped')?.groupId).toBeNull();
  });
});

describe('a rule that hides cards', () => {
  const hiding = (matchValue: string, card: InboxCard) => store.addRule({
    ruleType: 'suppress', workspace: card.workspace, groupId: card.groupId, matchField: 'keyword', matchValue, priorityOverride: null, reason: matchValue, active: true,
  });
  const inSettings = () => engine().buildSnapshot().rules.map(({ matchValue }) => matchValue).sort();

  it('stands in Settings for as long as the group of its card is shown, whatever its workspace', () => {
    // The settings file files both under Acme. One is work for Northwind.
    listed({ threads: { [`${HERE}/t-1`]: 'group_n' } });
    look();
    contexts.update({ contextId: 'acme', hidden: true });
    const northwind = hiding('northwind-report', addCard('report', { ...here('t-1'), workspace: 'acme' }));
    hiding('acme-invoice', addCard('invoice', { ...here('t-2'), workspace: 'acme' }));
    hiding('of-all', { workspace: null } as unknown as InboxCard);
    expect(inSettings()).toEqual(['northwind-report', 'of-all']);
    // One that is switched off reaches no card any more, and has to be there to be switched on again.
    store.toggleRule(northwind.id, false);
    expect(inSettings()).toEqual(['northwind-report', 'of-all']);
    contexts.update({ contextId: 'group_n', hidden: true });
    expect(inSettings()).toEqual(['of-all']);
    // Its group goes into one that is shown.
    listed({ groups: [ACME, STUDIO, HARBOR], went: { group_n: 'group_h' } });
    expect(inSettings()).toEqual(['northwind-report', 'of-all']);
  });

  it('about a thread goes where the thread goes, with its line in Recent activity, and stays where it stood last', () => {
    const [northwind, harbor] = ['group_n', 'group_h'].map((group) => ({ threads: { [`${HERE}/t-1`]: group } }));
    listed(northwind);
    look();
    const { groupId } = addCard('digest', here('t-1'));
    const { id } = store.addRule({
      ruleType: 'suppress', workspace: 'services', groupId, matchField: 'thread_id', matchValue: 't-1', matchName: 'Nightly digest',
      priorityOverride: null, reason: '', active: true,
    });
    store.recordAudit({ action: 'rule_hidden', targetType: 'rule', targetId: id, summary: 'Always hide: Nightly digest', detail: null });
    const shown = () => {
      const { rules, recentAudit } = engine().buildSnapshot();
      return [rules.length, recentAudit.length];
    };
    listed(harbor);
    contexts.update({ contextId: 'group_n', hidden: true });
    expect(shown()).toEqual([1, 1]);
    contexts.update({ hiddenContextIds: ['group_h'] });
    expect(shown()).toEqual([0, 0]);
    // Only the rule is left of the thread.
    store.db.exec('DELETE FROM cards');
    expect(shown()).toEqual([1, 1]);
    contexts.update({ contextId: 'group_n', hidden: true });
    expect(shown()).toEqual([0, 0]);
  });

  it('from before there were groups goes by its workspace', () => {
    store.db.exec("DROP TRIGGER temp.preference_rules_filed");
    hiding('acme-invoice', { workspace: 'acme' } as InboxCard);
    hiding('launch-plan', { workspace: 'launch' } as InboxCard);
    restart();
    contexts.update({ contextId: 'acme', hidden: true });
    expect(inSettings()).toEqual(['launch-plan']);
  });
});

it('files 5,000 threads and 500 cards again with one question for each', () => {
  const threads = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`${i % 2 ? HERE : LAPTOP}/t-${i}`, i % 3 ? 'group_n' : 'group_h']));
  listed({ threads });
  look();
  store.transaction(() => {
    for (let i = 0; i < 500; i += 1) addCard(`card-${i}`, { ...(i % 2 ? here : onLaptop)(`t-${i}`), status: i % 5 ? 'done' : 'open', body: 'Which region goes first? '.repeat(40) });
  });
  store.replaceWorkstreams(Array.from({ length: 2500 }, (_, i) => stream(`t-${2 * i + 1}`)));
  listed({ threads: Object.fromEntries(Object.entries(threads).map(([id, group]) => [id, group === 'group_n' ? 'group_h' : 'group_n'])) });
  asked = 0;
  const from = performance.now();
  look();
  const took = performance.now() - from;
  expect(asked).toBe(3000);
  expect(cardGroups('card-1', 'card-3')).toEqual(['group_h', 'group_n']);
  // Far above what it takes, so that a busy computer passes too.
  expect(took).toBeLessThan(5000);
});
