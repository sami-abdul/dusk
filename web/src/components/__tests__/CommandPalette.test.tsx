import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from '@/components/CommandPalette';
import { clearDraft, EMPTY_FORM, forgetPendingStart, send, writeDraft } from '@/components/new-thread/starts';
import { toast } from '@/components/liquid-glass/glass-toast';
import { pr11Api } from '@/lib/pr11-api';
import type { DashboardSnapshot } from '@/lib/types';

const site = { id: 'p-site', title: 'Northwind site', workspace: 'work', defaultProvider: null, defaultModel: null };
const nothing = () => {};

type Props = Record<string, unknown> & { children?: ReactNode; item?: { id: string; label: string; sublabel: string } };
let root: Root;
let tree: ReactNode;
let setOpen: (open: boolean) => void;

const inside = (node: ReactNode): Props[] =>
  Children.toArray(node).filter(isValidElement<Props>).flatMap(({ props }) => [props, ...inside(props.children)]);
/** The lines of the list, by the ID of each. */
const shown = () => Object.fromEntries(inside(tree).flatMap(({ item }) => (item ? [[item.id, item]] : [])));
const typeWords = (value: string) => act(async () => {
  (inside(tree).find((props) => props.role === 'combobox')!.onChange as (e: object) => void)({ target: { value } });
});

async function open(projects: DashboardSnapshot['projects'], threads: string[] = [], machines: string[] = []) {
  const snapshot = {
    workspaces: [{ id: 'work', label: 'Work' }],
    workstreams: threads.map((title) => ({ id: title, title, workspace: 'work' })),
    projects, cards: [], comms: [], health: [], trackers: [], recentAudit: [],
    t3: { state: machines.length ? 'offline' : 'missing', otherProfile: false, machines: machines.map((id) => ({ id })) },
  } as unknown as DashboardSnapshot;
  function Harness() {
    const [open, change] = useState(true);
    setOpen = change;
    tree = CommandPalette({
      open, snapshot, onClose: nothing, onNavigate: nothing, onSelectCard: nothing, onSelectComms: nothing,
      onSyncNow: nothing, onOpenActivity: nothing, onNewWorkstream: nothing,
    });
    return null;
  }
  await act(async () => root.render(<Harness />));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {}, addEventListener: nothing, removeEventListener: nothing });
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  for (const scope of ['all', 'work']) clearDraft(scope);
  forgetPendingStart();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the command palette', () => {
  it('offers a new thread where Dusk knows a project, or a machine of which the window says why none can start', async () => {
    await open([site, { ...site, id: 'p-app' }]);
    expect(shown().act_new_workstream.sublabel).toBe('In one of your 2 T3 projects');
    await open([site], [], ['env-studio']);
    expect(shown().act_new_workstream.sublabel).toBe('In your T3 project');
    await open([], [], ['env-studio']);
    expect(shown().act_new_workstream.sublabel).toBe('No project to start it in right now');

    // As on a computer without T3.
    await open([]);
    expect(Object.keys(shown())).toEqual(['act_sync', 'act_history', 'act_settings']);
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
    ['automation cleanup', 'act_settings'],
    ['automation & cleanup', 'act_settings'],
    ['reconcile', 'act_settings'],
    ['priority & noise rules', 'act_settings'],
    ['settings', 'act_settings'],
    ['alerts', 'act_settings'],
    ['quiet hours', 'act_settings'],
    ['phone', 'act_settings'],
    ['sign out', 'act_settings'],
    ['workspaces', 'act_settings'],
    ['tidying plan', 'act_settings'],
    ['issues', 'nav_workstreams'],
    ['connectors', 'act_settings'],
    ['machines', 'act_settings'],
  ])('finds a command by "%s"', async (words, id) => {
    await open([site]);
    await typeWords(words);
    expect(Object.keys(shown())).toEqual([id]);
  });

  // Enter takes the first line.
  it.each([
    ['thread', ['act_new_workstream', 'Repair the threads']],
    ['connectors', ['act_settings', 'Check the connectors']],
    ['open recent', ['act_history', 'Close or open recent tabs']],
    ['recent', ['Close or open recent tabs', 'act_history']],
  ])('puts a command that only mentions "%s" below what the words stand for', async (words, ids) => {
    await open([site], ['Repair the threads', 'Check the connectors', 'Close or open recent tabs']);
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
    expect(shown().act_settings).toMatchObject({ label: 'Settings', sublabel: 'Alerts, your phone, workspaces, and the plan that tidies your inbox' });
    expect(shown().act_history).toMatchObject({ label: 'Open recent activity', sublabel: 'What you sent, changed and closed' });
    expect(shown().act_sync).toMatchObject({ label: 'Check everything now', sublabel: 'Read T3, your trackers and your messages again' });
  });

  it('describes Workstreams without a tool that only some computers have', async () => {
    await open([]);
    await typeWords('issues');
    expect(shown().nav_workstreams.sublabel).toBe('Browse issues from your trackers and pull request reviews');
  });
});
