import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getActionableHealthSummary, LIST_CUT, TEXT_GAP, type FlowReading } from '@dusk/shared';
import { CommandPalette } from '@/components/CommandPalette';
import { readFlowList } from '@/components/flow/useFlowList';
import { healthEntries } from '@/components/health/health-words';
import { toast } from '@/components/liquid-glass/glass-toast';
import { clearDraft, EMPTY_FORM, forgetPendingStart, send, writeDraft } from '@/components/new-thread/starts';
import { answer, group, place, row } from '@/lib/__tests__/work-builders';
import { cardOfThread, cardText } from '@/lib/card-search';
import { flowApi } from '@/lib/flow-api';
import { readFoundWorkstreams } from '@/lib/found-workstreams-api';
import { pr11Api } from '@/lib/pr11-api';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

vi.mock('@/lib/flow-api');
vi.mock('@/lib/found-workstreams-api');

const site = { id: 'p-site', title: 'Northwind site', workspace: 'work', defaultProvider: null, defaultModel: null };
const nothing = () => {};

type Props = Record<string, unknown> & { children?: ReactNode; item?: { id: string; group: string; label: string; sublabel: string; onSelect: () => void } };
let root: Root;
let tree: ReactNode;
let setRev: (rev: string) => void;
let setOpen: (open: boolean) => void;
/** What the window does with a key. */
let press: (key: Partial<KeyboardEvent>) => void;

const inside = (node: ReactNode): Props[] =>
  Children.toArray(node).filter(isValidElement<Props>).flatMap(({ props }) => [props, ...inside(props.children)]);
/** The lines of the list, by the ID of each. */
const shown = () => Object.fromEntries(inside(tree).flatMap(({ item }) => (item ? [[item.id, item]] : [])));
const marked = () => inside(tree).find(({ selected }) => selected)?.item?.id;
const status = () => inside(tree).find(({ role }) => role === 'status')?.children;
const typeWords = (value: string) => act(async () => {
  (inside(tree).find((props) => props.role === 'combobox')!.onChange as (e: object) => void)({ target: { value } });
});

const onSelectPoint = vi.fn();
const onSelectCard = vi.fn();
const onOpenSettings = vi.fn();
const onSelectWork = vi.fn();
const onOpenChat = vi.fn();
const card = (id: string, status: InboxCard['status'], more: Partial<InboxCard> = {}) => ({
  id, status, workspace: 'work', kind: 'decision', title: id, summary: id, body: '', items: [], metadata: {}, priority: 'normal', dueAt: null,
  sender: null, threadId: null, threadTitle: null, askMessageId: null, updatedAt: '2026-12-24T09:00:00.000Z', ...more,
}) as unknown as InboxCard;

async function open(projects: DashboardSnapshot['projects'], threads: string[] = [], more: Partial<DashboardSnapshot> = {}, dark = false, hasFlow = false) {
  const snapshot = {
    workspaces: [{ id: 'work', label: 'Work' }],
    workstreams: threads.map((title) => ({ id: title, title, workspace: 'work' })),
    projects, cards: [], comms: [], health: [], subscriptions: [], trackers: [], recentAudit: [], ...more,
  } as unknown as DashboardSnapshot;
  function Harness() {
    const [open, change] = useState(true);
    const [rev, changeRev] = useState(snapshot.flow?.rev);
    setOpen = change;
    setRev = changeRev;
    tree = CommandPalette({
      open, snapshot: snapshot.flow && rev ? { ...snapshot, flow: { ...snapshot.flow, rev } } : snapshot, onSelectPoint,
      onClose: nothing, onNavigate: nothing, onSelectCard, onSelectWork, onSelectComms: nothing,
      onSyncNow: nothing, onOpenActivity: nothing, onNewWorkstream: nothing, onOpenChat, onOpenSettings, onShowShortcuts: nothing, dark, hasFlow, onToggleTheme: nothing,
    });
    return null;
  }
  await act(async () => root.render(<Harness />));
}

const foundWork = vi.mocked(readFoundWorkstreams);

beforeEach(() => {
  vi.mocked(flowApi.read).mockReset();
  foundWork.mockReset().mockResolvedValue(answer([], []));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {}, removeEventListener: nothing, addEventListener: (_: string, run: typeof press) => { press = run; },
  });
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  for (const scope of ['all', 'work']) clearDraft(scope);
  forgetPendingStart();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the command palette', () => {
  it('offers a new thread where Dusk knows a project, or a machine of which the window says why none can start', async () => {
    await open([site, { ...site, id: 'p-app' }]);
    expect(shown().act_new_workstream.sublabel).toBe('In one of your 2 T3 projects');
    const t3 = { state: 'offline', otherProfile: false, machines: [{ id: 'env-studio' }] } as unknown as DashboardSnapshot['t3'];
    await open([site], [], { t3 });
    expect(shown().act_new_workstream.sublabel).toBe('In your T3 project');
    await open([], [], { t3 });
    expect(shown().act_new_workstream.sublabel).toBe('No project to start it in right now');

    // As on a computer without T3.
    await open([]);
    expect(Object.keys(shown())).toEqual(['act_sync', 'act_history', 'act_maintenance', 'act_settings']);
    await typeWords('new thread');
    expect(shown()).toEqual({});
  });

  it('leads back to a text and to a start that are not settled, also once no machine is left', async () => {
    vi.spyOn(toast, 'warning').mockReturnValue('shown');
    const form = { ...EMPTY_FORM, projectId: 'p-site', message: 'Build the winter sale page.' };
    const line = async () => {
      await act(async () => setOpen(false));
      await act(async () => setOpen(true));
      return shown().act_new_workstream?.sublabel;
    };
    await open([]);
    expect(await line()).toBeUndefined();
    writeDraft('all', form);
    expect(await line()).toBe('Your text is still there');
    clearDraft('all');
    expect(await line()).toBeUndefined();

    let lose = (_why: Error) => {};
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockReturnValue(new Promise((_, reject) => { lose = reject; }));
    const sent = send({ id: 'ws-1', scope: 'work', form, inWorktree: false, project: 'Northwind site', machine: null, running: true }, nothing);
    // One with a worktree takes seconds.
    expect(await line()).toBe('The last one is still starting');
    lose(new TypeError('Failed to fetch'));
    await sent;
    expect(await line()).toBe('It is not known whether the last one started');
    // The window opens with that start, whatever could start now.
    await open([site]);
    expect(shown().act_new_workstream.sublabel).toBe('It is not known whether the last one started');
  });

  it.each([
    ['new thread', 'act_new_workstream'],
    ['start new thread', 'act_new_workstream'],
    ['Start a new thread', 'act_new_workstream'],
    ['launch', 'act_new_workstream'],
    ['new threads', 'act_new_workstream'],
    ['new workstream', 'act_new_workstream'],
    ['activity log', 'act_history'],
    ['activity history', 'act_history'],
    ['open recent', 'act_history'],
    ['check everything', 'act_sync'],
    ['sync', 'act_sync'],
    ['refresh now', 'act_sync'],
    ['needs you', 'screen:inbox'],
    ['inbox', 'screen:inbox'],
    ['issues', 'screen:workstreams'],
    ['comms', 'screen:comms'],
    ['health', 'screen:health'],
    ['settings', 'act_settings'],
    ['alerts', 'settings:alerts'],
    ['quiet hours', 'settings:alerts'],
    ['phone', 'settings:signed-in'],
    ['sign out', 'settings:signed-in'],
    ['groups', 'settings:groups'],
    ['workspaces', 'settings:groups'],
    ['tidying plan', 'settings:tidying'],
    ['automation & cleanup', 'settings:tidying'],
    ['reconcile', 'settings:tidying'],
    ['what your plan knows', 'settings:remembered'],
    ['remembered', 'settings:remembered'],
    ['priority & noise rules', 'settings:rules'],
    ['dictation', 'settings:voice'],
    ['machines', 'settings:connections'],
    ['connections', 'settings:connections'],
    ['tools', 'settings:connectors'],
    ['connectors', 'settings:connectors'],
    ['setup', 'settings:setup'],
    ['dark mode', 'act_theme'],
    ['shortcuts', 'act_shortcuts'],
    ['maintenance agent', 'act_maintenance'],
    ['chat', 'act_maintenance'],
    ['something is wrong', 'act_maintenance'],
  ])('finds a command by "%s"', async (words, id) => {
    await open([site]);
    await typeWords(words);
    expect(Object.keys(shown())).toEqual([id]);
  });

  // Enter takes the first line.
  it.each([
    ['thread', ['act_new_workstream', 'Repair the threads']],
    ['connectors', ['settings:connectors', 'Check the connectors']],
    ['open recent', ['act_history', 'Close or open recent tabs']],
    ['recent', ['Close or open recent tabs', 'act_history']],
    ['fix', ['Fix the sale page', 'act_maintenance']],
    ['about', ['settings:about', 'settings:remembered']],
  ])('puts a command that only mentions "%s" below what the words stand for', async (words, ids) => {
    await open([site], ['Repair the threads', 'Check the connectors', 'Close or open recent tabs', 'Fix the sale page']);
    await typeWords(words);
    expect(Object.keys(shown())).toEqual(ids);
  });

  it.each(['&', 'invoice'])('finds no command by "%s"', async (words) => {
    await open([site]);
    await typeWords(words);
    expect(shown()).toEqual({});
  });

  it('names what is behind a command in plain words', async () => {
    await open([]);
    expect(shown().act_settings).toMatchObject({ label: 'Settings', sublabel: 'Alerts, your phone, groups, and the plan that tidies your inbox' });
    expect(shown().act_history).toMatchObject({ label: 'Open recent activity', sublabel: 'What you sent, changed and closed' });
    expect(shown().act_sync).toMatchObject({ label: 'Check everything now', sublabel: 'Read T3, your trackers and your messages again' });
  });

  it('describes Workstreams without a tool that only some computers have', async () => {
    await open([]);
    await typeWords('issues');
    expect(shown()['screen:workstreams'].sublabel).toBe('What you work on, where it stands and what comes next');
  });

  it('finds a workstream by its name, its context or its repository, with its group beside it, and opens it', async () => {
    foundWork.mockResolvedValue(answer([group('north', 'Northwind'), group('lumen', 'Lumen'), group('old', 'Old', { hidden: true })], [
      row('own', 'north', { name: 'Security', status: 'One review waits for you.' }), row('other', 'lumen', { name: 'Security', status: null }),
      row('shop', 'north', { name: 'Online shop', context: 'Theo knows the tax rules.', places: [place('p1', 'northwind/security-headers')] }),
      row('hidden', 'old', { name: 'Security of old' }),
    ]));
    await open([], ['Repair the shop']);
    // All of them would leave no room for the threads
    expect(Object.values(shown()).map(({ group: kind }) => kind)).toEqual(['Action', 'Action', 'Action', 'Screen', 'Thread']);
    await typeWords('security');
    const lines = () => Object.values(shown()).map(({ id, group: kind, sublabel }) => [id, kind, sublabel]);
    expect(lines()).toEqual([
      ['own', 'Workstream', 'Northwind · One review waits for you.'], ['other', 'Workstream', 'Lumen · Nothing is open.'], ['shop', 'Workstream', 'Northwind · northwind/security-headers'],
    ]);
    await typeWords('tax rules');
    expect(lines()).toEqual([['shop', 'Workstream', 'Northwind · Theo knows the tax rules.']]);
    shown().shop.onSelect();
    expect(onSelectWork).toHaveBeenLastCalledWith('shop');
  });

  it('finds everything else also when the workstreams cannot be read', async () => {
    foundWork.mockRejectedValue(new TypeError('Failed to fetch'));
    await open([], ['Repair the shop']);
    await typeWords('shop');
    expect(Object.keys(shown())).toEqual(['Repair the shop']);
  });

  it('finds snoozed and closed cards once words are typed, says where they are, and opens them', async () => {
    const cards = [
      card('Round the tax up?', 'open'), card('Pay the tax bill', 'snoozed'), card('Tax rounding', 'done'), card('Old tax note', 'hidden'),
    ];
    await open([], [], { cards });
    expect(Object.values(shown()).map(({ group }) => group)).toEqual(['Action', 'Action', 'Action', 'Screen', 'Needs you']);
    await typeWords('tax');
    expect(Object.values(shown()).map(({ label, group }) => [label, group])).toEqual([
      ['Round the tax up?', 'Needs you'], ['Pay the tax bill', 'Later'], ['Tax rounding', 'Closed'], ['Old tax note', 'Closed'],
    ]);
    shown()['Tax rounding'].onSelect();
    expect(onSelectCard).toHaveBeenLastCalledWith('Tax rounding');
  });

  it('shows a question of Flow letter by letter', async () => {
    const odd = 'Put a <br> and `two` [three';
    await open([], [], { cards: [card('tax', 'open', { metadata: { flowAsk: 'ask-12', flowTitle: odd, flowPlace: 'A `b`' } }), card('Pay the `tax`', 'open')] });
    await typeWords('tax');
    const exactOf = (id: string) => (shown()[id] as { exact?: boolean }).exact;
    expect(shown().tax).toMatchObject({ label: odd, sublabel: expect.stringContaining('A `b`') });
    expect([exactOf('tax'), exactOf('Pay the `tax`')]).toEqual([true, false]);
  });

  it('keeps room for a closed card, a thread and a message when many open cards match, those with the word in their name first', async () => {
    const cards = [
      ...Array.from({ length: 30 }, (_, i) => card(`Open ${i}`, 'open', { body: 'The invoice of January' })),
      card('Name the page', 'done', { body: 'Under the invoice' }), card('Order paper', 'done', { body: 'Under the invoice' }),
      card('Send the invoice', 'done'),
    ];
    const comms = [{ id: 'mail', contact: 'Dana Reyes', preview: 'The invoice', channel: 'mail', workspace: 'work', state: 'open' }];
    await open([], ['Invoice of March', 'Invoice of April', 'Invoice of May'], { cards, comms: comms as unknown as DashboardSnapshot['comms'] });
    await typeWords('invoice');
    const ids = Object.keys(shown());
    expect(ids).toHaveLength(14);
    expect(ids.slice(-5)).toEqual(['Invoice of March', 'Invoice of April', 'mail', 'Send the invoice', 'Name the page']);
  });

  it('puts a thread before a card in Later that only speaks of it, and after one that has the words in its name', async () => {
    const cards = [card('Send the letter', 'snoozed', { body: 'After the checkout redesign' }), card('Pay for the checkout redesign', 'snoozed')];
    await open([], ['Checkout redesign'], { cards });
    await typeWords('checkout redesign');
    expect(Object.keys(shown())).toEqual(['Pay for the checkout redesign', 'Checkout redesign', 'Send the letter']);
  });

  it('lists the open cards as the Inbox does, and finds them by the name of their group', async () => {
    const cards = [
      card('Older', 'open', { groupId: 'group_h', askCreatedAt: '2026-12-10T09:00:00.000Z' }),
      card('High', 'open', { groupId: 'group_h', priority: 'high', askCreatedAt: '2026-12-11T09:00:00.000Z' }),
      card('Of another group', 'open'), card('Of no group', 'open', { groupId: null }),
    ];
    const contexts = [['work', 'Work'], ['group_h', 'Harbor Goods']].map(([contextId, label]) => ({ contextId, label, workspaceIds: [], hidden: false }));
    await open([], [], { cards, contextVisibility: { contexts } as unknown as DashboardSnapshot['contextVisibility'] });
    await typeWords('harbor');
    expect(Object.keys(shown())).toEqual(['High', 'Older']);
  });

  it('says how a thread stands in words, and claims nothing of one whose machine is away', async () => {
    const thread = {
      id: 'w', title: 'Tax rounding', workspace: 'work', status: 'waiting_others', activeProvider: 'claude-studio', environmentName: 'Studio',
      lastActivityAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    };
    await open([], [], { workstreams: [thread, { ...thread, id: 'away', stale: true }] as unknown as DashboardSnapshot['workstreams'] });
    await typeWords('tax');
    expect([shown().w.sublabel, shown().away.sublabel]).toEqual(['Studio · Waiting on others · 2h ago', 'Studio · Out of reach · 2h ago']);
  });

  it('names what needs a look as Health does at its top, and nothing else of Health', async () => {
    const check = { category: 'connector', state: 'broken', name: 'Linear Tracker', summary: 'request failed: 500', detail: null, lastCheckedAt: '2026-12-24T09:00:00.000Z' };
    const health = [{ ...check, id: 'connector:linear' }, { ...check, id: 'host:disk', category: 'host', state: 'degraded', name: 'Linear disk' }];
    await open([], [], { health: health as unknown as DashboardSnapshot['health'] });
    await typeWords('linear');
    const [entry] = healthEntries(getActionableHealthSummary({ health, subscriptions: [] } as unknown as DashboardSnapshot));
    expect(Object.values(shown()).filter(({ group }) => group === 'Health').map(({ label, sublabel }) => [label, sublabel])).toEqual([[entry.title, entry.line]]);
    expect(entry.line).not.toContain('500');
  });

  it('opens Settings at the part whose words were typed', async () => {
    await open([]);
    await typeWords('quiet hours');
    shown()['settings:alerts'].onSelect();
    expect(onOpenSettings).toHaveBeenLastCalledWith('alerts');
  });

  it('finds a machine and a tool by name, below what is about them, and opens the row of the tool', async () => {
    const studio = { id: 'env-studio', name: 'Studio', state: 'connected', route: 'lan', reason: null, silent: false, thisDevice: false, lastSuccessAt: null };
    const t3 = { state: 'connected', otherProfile: false, machines: [studio] } as unknown as DashboardSnapshot['t3'];
    const cards = [card('Restart the build', 'open', { body: 'On Studio, from GitHub' })];
    await open([], [], { t3, cards });
    await typeWords('studio');
    expect(Object.values(shown()).map(({ label, group, sublabel }) => [label, group, sublabel]).slice(1))
      .toEqual([['Studio', 'Machine', 'Connected · Settings, Machines']]);
    await typeWords('github');
    expect(Object.keys(shown())).toEqual(['Restart the build', 'settings:tool:github']);
    shown()['settings:tool:github'].onSelect();
    expect(onOpenSettings).toHaveBeenLastCalledWith('connectors', 'github');
  });

  it('tells what is wrong with a machine from the way to its place, so that the keyboard reaches both', async () => {
    const studio = { id: 'env-studio', name: 'Studio', state: 'refused', route: 'lan', reason: null, silent: false, thisDevice: false, lastSuccessAt: null };
    const t3 = { state: 'connected', otherProfile: false, machines: [studio] } as unknown as DashboardSnapshot['t3'];
    await open([], [], { t3 });
    await typeWords('studio');
    const lines = inside(tree).flatMap(({ item }) => (item ? [[item.group, item.id]] : []));
    expect(lines.map(([group]) => group)).toEqual(['Health', 'Machine']);
    expect(new Set(lines.map(([, id]) => id)).size).toBe(2);
  });

  it('finds Flow by its name and by its tabs, and only while it has a list', async () => {
    const found = async (hasFlow: boolean) => {
      await open([site], [], {}, false, hasFlow);
      const ids: boolean[] = [];
      for (const words of ['Flow', 'master doc', 'planned to live', 'open changes']) {
        await typeWords(words);
        ids.push('screen:flow' in shown() || Object.values(shown()).some(({ id }) => id === 'screen:flow'));
      }
      return ids;
    };
    expect(await found(false)).toEqual([false, false, false, false]);
    expect(flowApi.read).not.toHaveBeenCalled();
    expect(await found(true)).toEqual([true, true, true, true]);
  });

  const flow = (rev: string) => ({ rev, made: '2026-12-24T09:00:00.000Z', answers: [] });
  const shop = (rev: string): FlowReading => ({
    rev, unread: [], unreadCount: 0,
    list: {
      made: flow(rev).made, threads: [], groups: [], changes: [], questions: [],
      products: [{ id: 'shop', name: 'Web shop', steps: [], parts: [{ id: 'cart', name: 'Cart' }] }],
      points: [
        { id: `post-${rev}`, part: 'cart', number: '3.2', state: 'built', title: 'Postage ' + '📦'.repeat(200) },
        { id: 'label-2', part: 'cart', number: '3.2', state: 'waiting', title: 'Print postage labels', ask: { id: 'label', question: 'Print?', answers: [] } },
      ],
    },
  });
  const settled = () => act(async () => { await vi.dynamicImportSettled(); });

  it('shares a read with Flow, finds words typed while it reads and follows a new list while open', async () => {
    let finish!: (reading: FlowReading) => void;
    const read = vi.mocked(flowApi.read).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await open([], [], { flow: flow('one') }, false, true);
    await settled();
    await typeWords('3.2');
    expect(shown()).toEqual({});
    expect(status()).toBe('Reading Flow…');
    const page = readFlowList('one');
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { finish(shop('one')); await page; });
    expect(Object.keys(shown())).toEqual(['flow-point:post-one', 'flow-point:label-2']);
    await act(async () => setRev('two'));
    await settled();
    expect(Object.keys(shown())).toEqual(['flow-point:post-one', 'flow-point:label-2']);
    await act(async () => finish(shop('two')));
    expect(Object.keys(shown())).toEqual(['flow-point:post-two', 'flow-point:label-2']);
    await act(async () => setOpen(false));
    await act(async () => setOpen(true));
    await settled();
    await typeWords('POST-two');
    expect(read).toHaveBeenCalledTimes(2);
    vi.stubGlobal('document', { activeElement: null });
    press({ key: 'Enter', preventDefault: nothing });
    expect(onSelectPoint).toHaveBeenCalledWith('post-two');
  });

  it('keeps Enter on the same point while another list arrives, even if its position changes', async () => {
    let finish!: (reading: FlowReading) => void;
    vi.mocked(flowApi.read).mockResolvedValueOnce(shop('old')).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await open([], ['Thread 3.2'], { flow: flow('old') }, false, true);
    await settled();
    await typeWords('3.2');
    vi.stubGlobal('document', { activeElement: null });
    await act(async () => press({ key: 'ArrowDown', preventDefault: nothing }));
    expect(marked()).toBe('flow-point:label-2');
    await act(async () => setRev('next'));
    await settled();
    expect(marked()).toBe('flow-point:label-2');
    const next = shop('next');
    next.list.points.unshift(...Array.from({ length: 20 }, (_, i) => ({ ...next.list.points[0], id: `box-${i}` })));
    await act(async () => finish(next));
    expect(marked()).toBe('flow-point:label-2');
    press({ key: 'Enter', preventDefault: nothing });
    expect(onSelectPoint).toHaveBeenLastCalledWith('label-2');
  });

  it('ends a stalled shared read at 20 seconds so the next read can try again', async () => {
    vi.useFakeTimers();
    vi.mocked(flowApi.read).mockImplementationOnce((signal) => new Promise((_, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason));
    })).mockResolvedValueOnce(shop('slow'));
    const page = readFlowList('slow');
    expect(readFlowList('slow')).toBe(page);
    const failed = expect(page).rejects.toMatchObject({ name: 'TimeoutError' });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(vi.mocked(flowApi.read).mock.calls[0][0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    expect((await readFlowList('slow')).rev).toBe('slow');
    expect(flowApi.read).toHaveBeenCalledTimes(2);
  });

  it('reserves a row for an exact number or ID even below a full group of open cards', async () => {
    const reading = shop('full');
    reading.list.points.unshift({ id: 'label-20', number: '3.21', part: 'cart', state: 'built', title: 'Make a label' });
    vi.mocked(flowApi.read).mockResolvedValue(reading);
    const cards = Array.from({ length: 20 }, (_, i) => card(`3.2 label-2 parcel ${i}`, 'open'));
    await open([], [], { cards, flow: flow('full') }, false, true);
    await settled();
    for (const [words, id] of [['3.2', 'post-full'], ['LABEL-2', 'label-2']]) {
      await typeWords(words);
      expect(Object.values(shown()).filter(({ group }) => group === 'Needs you')).toHaveLength(14);
      expect(Object.keys(shown()).at(-1)).toBe('flow-point:' + id);
    }
  });

  it('shows up to four points ahead of busy groups and uses otherwise spare rows', async () => {
    const reading = shop('many');
    reading.list.points = Array.from({ length: 500 }, (_, i) => ({ ...reading.list.points[0], id: `post-${i}` }));
    vi.mocked(flowApi.read).mockResolvedValue(reading);
    const cards = [card('Postage', 'open'), ...Array.from({ length: 3 }, (_, i) => card(`Postage ${i}`, 'done'))];
    await open([], Array.from({ length: 8 }, (_, i) => `Postage thread ${i}`), { cards, flow: flow('many') }, false, true);
    await settled();
    await typeWords('postage');
    expect(Object.values(shown()).map(({ group }) => group)).toEqual(['Needs you', ...Array(4).fill('Flow'), ...Array(7).fill('Thread'), ...Array(2).fill('Closed')]);
    await typeWords('post-');
    expect(Object.values(shown()).map(({ group }) => group)).toEqual(Array(14).fill('Flow'));
  });

  it('keeps the other groups when a read fails and tries the list again on reopening', async () => {
    vi.mocked(flowApi.read).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(shop('retry'));
    await open([], ['Postage costs'], { flow: flow('retry') }, false, true);
    await settled();
    await typeWords('postage');
    expect(Object.keys(shown())).toEqual(['Postage costs']);
    expect(status()).toBe('Could not read Flow.');
    await act(async () => setOpen(false));
    await act(async () => setOpen(true));
    await settled();
    await typeWords('postage');
    expect(Object.keys(shown())).toEqual(['flow-point:post-retry', 'flow-point:label-2', 'Postage costs']);
  });

  it('puts points between workstreams and threads and shows a matching open question just once', async () => {
    vi.mocked(flowApi.read).mockResolvedValue(shop('three'));
    foundWork.mockResolvedValue(answer([group('north', 'Northwind')], [row('work', 'north', { name: 'Postage' })]));
    const cards = [card('Print postage labels', 'open', { metadata: { flowAsk: 'label' } })];
    await open([], ['Postage costs'], { cards, flow: flow('three') }, false, true);
    await settled();
    await typeWords('postage');
    expect(Object.keys(shown())).toEqual(['Print postage labels', 'work', 'flow-point:post-three', 'Postage costs']);
    expect(shown()['flow-point:post-three']).toMatchObject({
      group: 'Flow', label: 'Postage ' + '📦'.repeat(152), sublabel: '3.2 · Web shop, Cart · Built, not proven',
    });
    await typeWords('label-2');
    expect(Object.keys(shown())).toEqual(['flow-point:label-2']);
  });

  it('leaves every open card and workstream in place when the rows run out', async () => {
    vi.mocked(flowApi.read).mockResolvedValue(shop('four'));
    const work = Array.from({ length: 15 }, (_, i) => row(`work-${i}`, 'north', { name: 'Postage' }));
    foundWork.mockResolvedValue(answer([group('north', 'Northwind')], work));
    await open([], ['Postage costs'], { cards: [card('Postage', 'open')], flow: flow('four') }, false, true);
    await settled();
    await typeWords('postage');
    expect(Object.values(shown()).map(({ group }) => group)).toEqual(['Needs you', ...Array(12).fill('Workstream'), 'Thread']);
  });

  it('puts a place or an action before the cards only when the typed words begin its name', async () => {
    const first = async (words: string) => {
      await typeWords(words);
      return Object.values(shown())[0];
    };
    const saying = (words: string[]) => open([site], [], { cards: words.map((word) => card(`We ${word} it`, 'open')) });
    const everyday = [
      'update', 'version', 'push', 'pair', 'status', 'checks', 'usage', 'plan', 'schedule', 'accounts', 'show', 'hide', 'people', 'mail', 'issues',
      'computers', 'hours', 'keys', 'mode', 'create', 'in', 'pr',
    ];
    await saying(everyday);
    for (const word of everyday) expect([word, (await first(word)).group]).toEqual([word, 'Needs you']);
    // They still find it, below the cards.
    await typeWords('update');
    expect(Object.keys(shown())).toEqual(['We update it', 'settings:about']);

    const named = {
      inbox: 'screen:inbox', messages: 'screen:comms', health: 'screen:health', alerts: 'settings:alerts', notifications: 'settings:alerts',
      'quiet hours': 'settings:alerts', devices: 'settings:signed-in', automation: 'settings:tidying', dictation: 'settings:voice', tour: 'settings:setup',
      machines: 'settings:connections', tools: 'settings:connectors',
      'dark mode': 'act_theme', shortcuts: 'act_shortcuts', sync: 'act_sync', history: 'act_history', new: 'act_new_workstream',
      'priority & noise rules': 'settings:rules',
    };
    await saying(Object.keys(named));
    for (const [word, place] of Object.entries(named)) expect([word, (await first(word)).id]).toEqual([word, place]);
  });

  it('puts the switch of the colours first for the mode that it brings, not for the one that is on', async () => {
    const cards = [card('Try the dark mode', 'open'), card('Try the light mode', 'open')];
    for (const dark of [false, true]) {
      await open([], [], { cards }, dark);
      await typeWords('light mode');
      expect(Object.keys(shown())).toEqual(dark ? ['act_theme', 'Try the light mode'] : ['Try the light mode', 'act_theme']);
      await typeWords('dark mode');
      expect(Object.keys(shown())).toEqual(dark ? ['Try the dark mode', 'act_theme'] : ['act_theme', 'Try the dark mode']);
    }
  });

  it('finds a command by one letter only when its name begins with it', async () => {
    await open([], ['Save the drafts']);
    await typeWords('s');
    expect(Object.keys(shown())).toEqual(['act_settings', 'settings:voice', 'act_theme', 'Save the drafts', 'settings:tool:slack']);
  });

  it('says how many hits it leaves out', async () => {
    const leftOut = () => inside(tree).filter(({ role }) => role === 'status').map(({ children }) => Children.toArray(children).join(''));
    await open([], [], { cards: Array.from({ length: 40 }, (_, i) => card(`Invoice ${i}`, 'open')) });
    // It is there from the start, or a screen reader would miss its first words.
    expect(leftOut()).toEqual(['']);
    await typeWords('invoice');
    expect(Object.keys(shown())).toHaveLength(14);
    expect(leftOut()).toEqual(['26 more. Add a word to narrow it down.']);
    await typeWords('invoice 39');
    expect(leftOut()).toEqual(['']);
  });

  it('opens the first hit with Enter, but not with the Enter that ends a word in an input method', async () => {
    onSelectCard.mockClear();
    await open([], [], { cards: [card('Tax rounding', 'done')] });
    await typeWords('tax');
    vi.stubGlobal('document', { activeElement: null });
    const enter = { key: 'Enter', preventDefault: nothing };
    press({ ...enter, isComposing: true });
    // Safari ends the word first and marks the Enter only with this number.
    press({ ...enter, isComposing: false, keyCode: 229 });
    expect(onSelectCard).not.toHaveBeenCalled();
    press(enter);
    expect(onSelectCard).toHaveBeenCalledWith('Tax rounding');
  });
});

describe('what a card is found by', () => {
  it('is what it says, who asks, its machine and group, and the issues it is about', () => {
    const issue = { id: 'i1', issueKey: 'PAY-42', title: 'Retry the payment' } as DashboardSnapshot['trackers'][number];
    const text = cardText(card('Tax rounding', 'done', {
      body: 'Up or down?', sender: 'Dana Reyes', threadTitle: 'Checkout', items: [{ ask: 'Which way?', defaultAction: '', reversible: true, deadlinePkt: null }],
      metadata: { environment: { environmentName: 'Studio' }, trackerItemIds: ['i1', 'gone'] },
    }), new Map([['i1', issue]]), 'Work');
    for (const word of ['tax rounding', 'up or down', 'dana', 'checkout', 'which way', 'studio', 'work', 'pay-42 retry']) expect(text).toContain(word);
    // The server writes the name of this computer on the card itself.
    expect(cardText({ ...card('Tax rounding', 'done'), environmentName: 'Laptop' } as InboxCard, new Map())).toContain('laptop');
  });

  it('leads from a thread to the card that waits, then to Later, then to the one closed last', () => {
    const at = (day: number) => `2026-12-${day}T09:00:00.000Z`;
    const of = (id: string, status: InboxCard['status'], day: number, change: Partial<InboxCard> = {}) => card(id, status, { threadId: 't', updatedAt: at(day), ...change });
    // The old one has changed since it was closed.
    const cards = [of('old', 'done', 21, { resolvedAt: at(10) }), of('newest', 'hidden', 20, { resolvedAt: at(20) }),
      // A rule hid it as it came in, and another rule has written to it since.
      of('ruled', 'hidden', 22, { askCreatedAt: at(12) }),
      of('later', 'snoozed', 11, { snoozedUntil: at(27) }), of('sooner', 'snoozed', 10, { snoozedUntil: at(26) }), of('waits', 'open', 12), card('other', 'open', { threadId: 'x' })];
    const first = (...ids: string[]) => cardOfThread(cards.filter(({ id }) => ids.includes(id)), 't')?.id;
    expect([first('old', 'newest', 'later', 'waits', 'other'), first('old', 'newest', 'later'), first('later', 'sooner'), first('old', 'newest', 'ruled'), first('other')])
      .toEqual(['waits', 'later', 'sooner', 'newest', undefined]);
  });

  it('leads from a thread to the card that waits at the top of the list, not to the first of the server or the one that changed last', () => {
    const cards = [
      card('older', 'open', { threadId: 't', askCreatedAt: '2026-12-10T09:00:00.000Z' }),
      card('high', 'open', { threadId: 't', priority: 'high', askCreatedAt: '2026-12-11T09:00:00.000Z' }),
      card('touched', 'open', { threadId: 't', askCreatedAt: '2026-12-12T09:00:00.000Z', updatedAt: '2026-12-25T09:00:00.000Z' }),
    ];
    expect(cardOfThread(cards, 't')?.id).toBe('high');
  });

  it('is not the group that an alert is filed under, because an alert names none', () => {
    expect(cardText(card('Linear does not work', 'open', { source: 'health' }), new Map(), 'Studio')).not.toContain('studio');
  });

  it('is not what the server writes where it cut a long text, and finds words that stand in marks', () => {
    const text = cardText(card('Tax rounding', 'done', { body: `Look at this.${TEXT_GAP}Up or down?${LIST_CUT}` }), new Map());
    expect(text).toContain('look at this. up or down?');
    expect(text).not.toContain('truncated');
    const marked = cardText(card('Approve **the** *new* `price` list', 'open', {
      body: 'See [the **plan**](https://plan.northwind.example/pull/42) for ~~April~~ **May**',
      items: [{ ask: 'Confirm **the** *price*?', defaultAction: '', reversible: true, deadlinePkt: null }],
    }), new Map());
    expect(marked).toContain('approve the new price list');
    expect(marked).toContain('see the plan for april may');
    expect(marked).toContain('plan.northwind.example/pull/42');
    expect(marked).toContain('confirm the price?');
  });
});
