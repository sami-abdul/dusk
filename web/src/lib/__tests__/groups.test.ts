import { afterEach, describe, expect, it } from 'vitest';
import { computeRailBadges } from '@/lib/badges';
import { buildThreads, countChannels, countTabs, listPeople, readDirectory, threadItemId, threadsIn, threadToOpen } from '@/lib/comms-people';
import { PENDING_START_KEY, clearAllScopedDrafts, clearScopedDraft, followGroups, newThreadKey, readScopedDraft, writeScopedDraft } from '@/lib/draft-store';
import { groupByNow, groupNamer, readGroups, resolveFilter, shownGroups } from '@/lib/groups';
import type { ContextVisibilityEntry, DashboardSnapshot } from '@/lib/types';
import { chat, draft, snapshotOf } from './comms-builders';

const group = (contextId: string, label: string, patch: Partial<ContextVisibilityEntry> = {}): ContextVisibilityEntry => ({
  contextId, label, description: null, workspaceIds: [], hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null, ...patch,
});
const NORTHWIND = group('group_n', 'Northwind');
const HARBOR = group('group_h', 'Harbor');
const STUDIO = group('Studio', 'Studio', { workspaceIds: ['services', 'launch'] });

/** What the server says of the groups, with the ones that went into another one. */
const saying = (contexts: ContextVisibilityEntry[], movedGroups: Record<string, string> = {}) => ({
  workspaces: [{ id: 'services', label: 'Services' }, { id: 'launch', label: 'Launch' }],
  contextVisibility: {
    contexts, movedGroups, hiddenContextIds: contexts.filter(({ hidden }) => hidden).map(({ contextId }) => contextId), hiddenWorkspaceIds: [],
  },
}) as unknown as DashboardSnapshot;

describe('the filter in the menu', () => {
  const three = saying([NORTHWIND, HARBOR, STUDIO], { group_old: 'group_h' });

  it.each([
    ['stays on its group', 'group_n', three, 'group_n'],
    ['stays on a group that has another name by now', 'group_n', saying([group('group_n', 'Northwind Traders'), HARBOR]), 'group_n'],
    ['follows a group that went into another one', 'group_old', three, 'group_h'],
    ['turns a workspace that was chosen before there were groups into its group', 'launch', three, 'Studio'],
    ['goes back to all when the group is gone', 'group_gone', three, 'all'],
    ['goes back to all when the group is hidden', 'group_h', saying([NORTHWIND, group('group_h', 'Harbor', { hidden: true }), STUDIO]), 'all'],
    ['goes back to all when its work went into a hidden group', 'group_old', saying([NORTHWIND, group('group_h', 'Harbor', { hidden: true }), STUDIO], { group_old: 'group_h' }), 'all'],
    ['is on all while there is only one group to see', 'group_n', saying([NORTHWIND, group('group_h', 'Harbor', { hidden: true })]), 'all'],
    ['is on all without any group', 'group_n', saying([]), 'all'],
    ['stays on all', 'all', three, 'all'],
  ])('%s', (_, chosen, snapshot, filter) => {
    expect(resolveFilter(chosen, snapshot)).toBe(filter);
  });

  it('keeps what was chosen until the server has answered', () => {
    expect(resolveFilter('group_n', null)).toBe('group_n');
  });

  it('goes by the workspaces of a server that knows no groups yet', () => {
    const older = { ...three, contextVisibility: undefined } as DashboardSnapshot;
    expect(shownGroups(older).map(({ contextId, label }) => [contextId, label])).toEqual([['services', 'Services'], ['launch', 'Launch']]);
    expect([resolveFilter('launch', older), resolveFilter('gone', older)]).toEqual(['launch', 'all']);
  });
});

describe('the name of a group beside a row', () => {
  const nameOf = groupNamer(saying([NORTHWIND, HARBOR, group('group_s', 'Secret client', { hidden: true })]));

  it('is the name of the group and never that of the workspace', () => {
    expect(nameOf({ workspace: 'services', groupId: 'group_n' })).toBe('Northwind');
    expect(nameOf({ workspace: 'services', groupId: null })).toBeNull();
    expect(nameOf({ workspace: 'services', groupId: 'group_s' })).toBeNull();
  });

  it('names each group once that several rows stand in, and those of the tasks a card counts', () => {
    const at = (groupId: string | null) => ({ workspace: 'services', groupId });
    expect(nameOf(at('group_h'), at('group_n'), at('group_h'), at(null))).toBe('Harbor, Northwind');
    expect(nameOf({ workspace: 'services', groupId: null, taskGroups: { a: 'group_n', b: 'group_h', c: 'group_n', d: null } })).toBe('Northwind, Harbor');
  });

  it('says nothing while there is only one', () => {
    expect(groupNamer(saying([NORTHWIND]))({ workspace: 'services', groupId: 'group_n' })).toBeNull();
  });
});

describe('the text of a new thread', () => {
  afterEach(clearAllScopedDrafts);
  const type = (filter: string, text: string) => writeScopedDraft(newThreadKey(filter), text, 'v1');
  const kept = (filter: string) => readScopedDraft(newThreadKey(filter), 'v1')?.value ?? null;

  it('goes along with a group that went into another one, and to all when its group is gone', () => {
    type('group_old', 'Build the winter sale page.');
    type('group_gone', 'Paint the fence.');
    followGroups(saying([NORTHWIND, HARBOR], { group_old: 'group_h' }));
    expect(['group_old', 'group_h', 'group_gone', 'all'].map(kept)).toEqual([null, 'Build the winter sale page.', null, 'Paint the fence.']);
  });

  it('never writes over a text that waits already, and follows once that one is gone', () => {
    const now = saying([NORTHWIND, HARBOR], { group_old: 'group_h' });
    type('group_old', 'Build the winter sale page.');
    type('group_h', 'Fix the footer.');
    followGroups(now);
    expect(['group_old', 'group_h'].map(kept)).toEqual(['Build the winter sale page.', 'Fix the footer.']);
    writeScopedDraft(newThreadKey('group_h'), '', 'v1');
    followGroups(now);
    expect(['group_old', 'group_h'].map(kept)).toEqual([null, 'Build the winter sale page.']);
  });

  it.each([
    ['the start of its thread', { id: 'ws-1', scope: 'group_old', form: {} }],
    ['a start from before the update', { clientRequestId: 'ws-1', status: 'pending', payload: { workspace: 'group_old' } }],
  ])('stays with %s until T3 has answered, since the start deletes it where it was typed', (_name, start) => {
    const now = saying([NORTHWIND, HARBOR], { group_old: 'group_h' });
    type('group_old', 'Build the winter sale page.');
    writeScopedDraft(PENDING_START_KEY, JSON.stringify(start), 'v1');
    followGroups(now);
    expect(['group_old', 'group_h'].map(kept)).toEqual(['Build the winter sale page.', null]);
    // T3 refused it, so the text is unsent again.
    clearScopedDraft(PENDING_START_KEY);
    followGroups(now);
    expect(['group_old', 'group_h'].map(kept)).toEqual([null, 'Build the winter sale page.']);
  });

  it('waits in a hidden group until that is shown again', () => {
    type('group_h', 'Build the winter sale page.');
    followGroups(saying([NORTHWIND, STUDIO, group('group_h', 'Harbor', { hidden: true })]));
    expect(['group_h', 'all'].map(kept)).toEqual(['Build the winter sale page.', null]);
  });
});

describe('people under a group', () => {
  const comms = [
    chat({ id: 'dana-chat', contact: 'Dana Reyes', groupId: 'group_h', lines: [[30, 'them', 'Does Thursday work?']] }),
    draft({ id: 'dana-draft', contact: 'Dana Reyes', channel: 'Outlook', groupId: 'group_n' }),
    chat({ id: 'tom-chat', contact: 'Tom Becker', groupId: null, lines: [[90, 'them', 'Any news?']] }),
  ];
  const snapshot = { ...snapshotOf(comms), ...saying([NORTHWIND, HARBOR]) } as DashboardSnapshot;
  const names = (filter: string, tab: 'waiting_on_you' | 'drafts' | 'all') =>
    listPeople(readDirectory(snapshot, filter), { tab, channel: 'all', query: '', sort: 'newest' }).map(({ person }) => person.name);

  it('stand under each group of their conversations, and wait only where the question is', () => {
    expect(['all', 'group_h', 'group_n'].map((filter) => names(filter, 'all'))).toEqual([['Dana Reyes', 'Tom Becker'], ['Dana Reyes'], ['Dana Reyes']]);
    expect(['all', 'group_h', 'group_n'].map((filter) => names(filter, 'waiting_on_you'))).toEqual([['Dana Reyes', 'Tom Becker'], ['Dana Reyes'], []]);
    expect(['all', 'group_h', 'group_n'].map((filter) => names(filter, 'drafts'))).toEqual([['Dana Reyes'], [], ['Dana Reyes']]);
  });

  it('are counted the same in the tabs, in the menu and per channel', () => {
    for (const filter of ['all', 'group_h', 'group_n', 'Studio']) {
      const directory = readDirectory(snapshot, filter);
      const counts = countTabs(directory);
      expect(counts).toEqual({ waiting_on_you: names(filter, 'waiting_on_you').length, drafts: names(filter, 'drafts').length, all: names(filter, 'all').length });
      expect(computeRailBadges(snapshot, filter).comms.count).toBe(counts.waiting_on_you);
    }
    const channels = countChannels(readDirectory(snapshot, 'group_h'), 'all').filter(({ count }) => count > 0);
    expect(channels).toEqual([{ channel: 'WhatsApp', count: 1 }]);
  });

  it('open with a conversation of the chosen group, and show all of theirs', () => {
    const dana = readDirectory(snapshot, 'all').people.find(({ name }) => name === 'Dana Reyes')!;
    const threads = buildThreads(dana, new Map(comms.map((item) => [item.id, item])));
    const opens = (filter: string) => threadItemId(threadToOpen(threadsIn(filter, dana, threads), 'all')!);
    expect(threads).toHaveLength(2);
    expect(['all', 'group_h', 'group_n'].map(opens)).toEqual(['dana-chat', 'dana-chat', 'dana-draft']);
    // Someone who is open already stays readable when the filter leaves them out.
    expect(threadsIn('Studio', dana, threads)).toEqual(threads);
  });
});

it('finds the group that a stored ID stands for', () => {
  const groups = readGroups(saying([NORTHWIND, STUDIO], { group_old: 'group_n' }));
  expect(['group_n', 'group_old', 'services', 'gone'].map((id) => groupByNow(groups, id)?.label)).toEqual(['Northwind', 'Northwind', 'Studio', undefined]);
});
