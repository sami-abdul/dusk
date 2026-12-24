import { act, Children, isValidElement, useState, type ComponentProps, type ElementType, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { BRAND } from '@dusk/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/components/liquid-glass/glass-toast';
import { MenuItem } from '@/components/ui/menu-item';
import { FluidProvider } from '@/lib/fluid-provider';
import { notifyWorkstreamsUpdated } from '@/lib/live-events';
import type { ContextVisibilityEntry } from '@/lib/types';
import { fetchWorkstreams, type TrackerIssue, type TrackerPullRequest, type TrackerSnapshot, type TrackerWorkstream } from '@/lib/workstreams-api';
import { WorkstreamsBoard, WorkstreamsView } from '../WorkstreamsView';
import { ContextPicker } from './ContextPicker';
import { filterWorkstreams, summarize, withoutSources, type WorkstreamFilters } from './filters';
import { IssueRow, WorkstreamList } from './WorkstreamRow';

const pull: TrackerPullRequest = {
  title: 'Add search', number: 41, repository: 'studio/core', url: 'https://github.com/studio/core/pull/41',
  reviewers: ['Casey'], pills: [{ kind: 'review_by_you', label: 'PR open · Review by you' }],
};
const other: TrackerPullRequest = {
  ...pull, title: 'New index', number: 42, url: 'https://github.com/studio/core/pull/42',
  reviewers: ['Morgan'], pills: [{ kind: 'blocked_on_reviewer', label: 'PR open · Code review blocked on Morgan' }],
};
const issue: TrackerIssue = {
  id: '1', issueKey: 'PAY-4', title: 'Add customer search', priority: 'High', stateName: 'In Review',
  stateGroup: 'started', stateColor: '#1188cc', url: 'https://linear.example.test/issue/PAY-4',
  assigneeName: 'Dana', labels: ['Search'], updatedAt: '2026-06-01T12:00:00Z', dueDate: null, pullRequests: [pull],
};
const row: TrackerWorkstream = {
  id: 'one:linear:payments', workspaceId: 'one', workspaceLabel: 'Studio', contextId: 'one', contextLabel: 'Studio',
  tracker: 'linear', title: 'Payments', parent: 'Billing',
  issues: [issue, {
    ...issue, id: '2', issueKey: 'PAY-42', title: 'Test refunds', stateName: 'Released', stateGroup: 'completed',
    assigneeName: null, pullRequests: [],
  }],
  unmatchedPrs: [other],
};
const sibling: TrackerWorkstream = {
  ...row, id: 'two:plane:tickets', workspaceId: 'two', workspaceLabel: 'Help desk', contextId: 'care', contextLabel: 'Care',
  tracker: 'plane', title: 'Tickets', parent: null, issues: [{ ...issue, title: 'Fix uploads', pullRequests: [] }], unmatchedPrs: [],
};
const data: TrackerSnapshot = {
  configured: ['plane', 'linear'], unavailable: [], workstreams: [row, sibling], syncedAt: '2026-06-01T12:00:00Z',
};
/** With GitHub as the only connected tool, a repository is a row of its own. */
const onlyGitHub: TrackerSnapshot = {
  ...data, configured: ['github'],
  workstreams: [{ ...row, id: 'one:github:repository:studio/core', tracker: 'github', title: 'studio/core', parent: null, issues: [], unmatchedPrs: [pull] }],
};
const filter = (props: Partial<WorkstreamFilters>) => filterWorkstreams(data.workstreams,
  { focus: 'active', tracker: 'all', query: '', ...props });
const render = (node: ReactNode) => renderToStaticMarkup(<FluidProvider>{node}</FluidProvider>);
const board = { data, refresh: vi.fn(), assign: vi.fn(), busy: false, failed: false };

/** Studio is one workspace. Care is two, the help desk and the portal. */
const contextsHiding = (...hidden: string[]): ContextVisibilityEntry[] => [
  { contextId: 'one', label: 'Studio', workspaceIds: ['one'] },
  { contextId: 'care', label: 'Care', workspaceIds: ['two', 'portal'] },
].map(context => ({
  ...context, hidden: hidden.includes(context.contextId), description: null, backgroundSyncActive: true,
  activeItemCount: 0, updatedAt: null,
}));
const contexts = contextsHiding();

let root: Root | undefined;
/**
 * The suite runs under Node. React owns state and effects on a root with no host children, and the
 * element a component returns is kept to press and to render.
 */
async function mount(App: () => ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, setInterval, clearInterval }));
  root = createRoot({
    nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
  } as unknown as HTMLElement);
  await act(async () => root!.render(<App />));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('workstream filters and summaries', () => {
  it('leaves hidden contexts out before the workspace, tracker and search filters', () => {
    const studioHidden = { contexts: contextsHiding('one') };
    expect(filter({ contexts: contextsHiding('one', 'care') })).toEqual([]);
    expect(filter({ ...studioHidden, workspaceFilter: 'one' })).toEqual([]);
    expect(filter({ ...studioHidden, tracker: 'linear' })).toEqual([]);
    expect(filter({ ...studioHidden, tracker: 'plane' })).toEqual([sibling]);
    expect(filter({ ...studioHidden, query: 'MORGAN' })).toEqual([]);
  });

  it('follows the context of a workstream, which may not be its workspace’s', () => {
    const moved = { ...row, contextId: 'care', contextLabel: 'Care' };
    const titles = (props: Partial<WorkstreamFilters>) =>
      filterWorkstreams([moved, sibling], { focus: 'active', tracker: 'all', query: '', contexts, ...props }).map(r => r.title);
    expect(titles({ contexts: contextsHiding('one') })).toEqual(['Payments', 'Tickets']);
    expect(titles({ contexts: contextsHiding('care') })).toEqual([]);
    // Its old workspace stops listing it. Every workspace of the new context does, next to their own.
    expect(titles({ workspaceFilter: 'one' })).toEqual([]);
    expect(titles({ workspaceFilter: 'two' })).toEqual(['Payments', 'Tickets']);
    expect(titles({ workspaceFilter: 'portal' })).toEqual(['Payments']);
    expect(titles({ query: 'care' })).toEqual(['Payments', 'Tickets']);
  });

  it.each(['payments', 'PAY-4', 'CUSTOMER', 'dana', 'casey', 'In Review', 'studio/core#41'])('matches %s', query => {
    const results = filter({ query, workspaceFilter: 'one' });
    expect(results[0].issues).toEqual([issue]);
  });

  it('finds review blockers even without an issue, with separate completed and active views', () => {
    expect(filter({ query: 'Morgan' })).toMatchObject([{ issues: [], unmatchedPrs: [other] }]);
    expect(filter({ focus: 'blocked' })).toMatchObject([{ issues: [], unmatchedPrs: [other] }]);
    expect(filter({ focus: 'mine' })).toMatchObject([{ issues: [issue], unmatchedPrs: [] }]);
    expect(filter({ focus: 'all' })).toEqual(data.workstreams);
    expect(filter({ focus: 'active' })[0].issues).toEqual([issue]);
    const closed = { ...issue, stateGroup: 'cancelled' as const };
    expect(filterWorkstreams([{ ...row, issues: [closed] }], { query: '', tracker: 'all', focus: 'active' })[0].issues).toEqual([closed]);
  });

  it('shows GitHub’s pull requests under the issues of the other tools too, and only the issues that have one', () => {
    expect(filter({ tracker: 'github', focus: 'all' })).toEqual([{ ...row, issues: [issue] }]);
    expect(filter({ tracker: 'github', focus: 'blocked' })).toEqual([{ ...row, issues: [] }]);
  });

  it('counts each open PR once while counting both issues', () => {
    const summary = summarize({ ...row, issues: [issue, { ...issue, id: '3' }] });
    expect(summary.states).toEqual([['In Review', { count: 2, color: '#1188cc' }]]);
    expect(summary.reviews.map(p => [p.kind, p.count])).toEqual([['review_by_you', 1], ['blocked_on_reviewer', 1]]);
  });
});

describe('tracker tab', () => {
  type Action = {
    children?: ReactNode; 'aria-label'?: string; onClick?: () => void; onToggle?: (id: string) => void;
    onChange?: (event: { target: { value: string } }) => void;
  };
  function find(value: string, node: ReactNode): Action | undefined {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<Action>(child)) continue;
      if ([child.props.children, child.props['aria-label']].includes(value) || (value === 'list' && child.type === WorkstreamList)) return child.props;
      if (child.props.children) {
        const match = find(value, child.props.children);
        if (match) return match;
      }
    }
  }
  async function open(props: Partial<ComponentProps<typeof WorkstreamsBoard>> = {}) {
    let view: ReactNode;
    let receive: (props: Partial<ComponentProps<typeof WorkstreamsBoard>>) => void;
    await mount(() => {
      const [current, setCurrent] = useState(props);
      receive = setCurrent;
      view = WorkstreamsBoard({ ...board, ...current });
      return null;
    });
    return {
      html: () => render(view),
      press: (label: string) => act(async () => find(label, view)!.onClick!()),
      pick: (label: string, value: string) => act(async () => find(label, view)!.onChange!({ target: { value } })),
      toggle: (id: string) => act(async () => find('list', view)!.onToggle!(id)),
      change: (next: Partial<ComponentProps<typeof WorkstreamsBoard>>) => act(async () => receive(next)),
    };
  }

  it('renders exact state, priority, assignee, timestamp and safe external links', () => {
    const html = render(<IssueRow issue={issue} />);
    expect(html).toContain('PAY-4');
    expect(html).toContain('In Review');
    expect(html).toContain('background-color:#1188cc');
    expect(html).toContain('aria-label="High priority"');
    expect(html).toContain('Dana');
    expect(html).toContain('<time');
    for (const url of [pull.url, issue.url]) expect(html).toContain('href="' + url + '" target="_blank" rel="noopener noreferrer"');
    const unsafe = render(<IssueRow issue={{ ...issue, url: 't3-thread://invalid', pullRequests: [{ ...pull, url: 'javascript:bad' }] }} />);
    expect(unsafe).not.toMatch(/href=|t3-thread:|javascript:/);
  });

  it('distinguishes setup, unavailable sources and empty filters', () => {
    const empty = render(<WorkstreamsBoard {...board} contexts={contextsHiding('one', 'care')} />);
    expect(empty).toContain('No matching workstreams');
    expect(empty).not.toMatch(/Payments|Tickets|Morgan|Connectors/);
    const first = render(<WorkstreamsBoard {...board} onOpenConnectors={vi.fn()} data={{ ...data, configured: [], workstreams: [] }} />);
    expect(first).toContain('Connect GitHub, Linear or Plane, and they show up here.');
    expect(first).toContain('Connect a tool</');
    const partial = render(<WorkstreamsBoard {...board} data={{ ...data, unavailable: ['github'] }} />);
    expect(partial).toContain('Could not refresh GitHub. Some results may be out of date or missing. Try refreshing again.');
    expect(partial).toContain('Payments');
    expect(partial).not.toMatch(/t3-thread:|Settle|workers running|Open in T3|New workstream/i);
  });

  it('says what to do for a tracker that waits for a new sign-in, which a refresh cannot help', () => {
    const waits = (over: Partial<TrackerSnapshot>, shown = contexts) =>
      render(<WorkstreamsBoard {...board} contexts={shown} data={{ ...data, unavailable: ['linear'], signedOut: ['linear'], ...over }} />);
    const words = `${BRAND.name} can no longer read Linear. Connect it again in Settings, Connectors.`;
    const kept = waits({});
    expect(kept).toContain(`${words} Its issues here may be out of date.`);
    expect(kept).toContain('Payments');
    // As after a restart, when nothing of it is kept.
    const none = waits({ workstreams: [] });
    expect(none).toContain(words);
    for (const page of [kept, none]) expect(page).not.toMatch(/Could not refresh|Try refreshing|No issue tracker|No active issues/);
    expect(none).not.toContain('out of date');
    expect(waits({ workstreams: [sibling] })).not.toContain('Its issues here');
    expect(waits({ unavailable: ['linear', 'github'] })).toContain('Could not refresh GitHub.');
    expect(waits({ ...onlyGitHub, unavailable: ['github'], signedOut: ['github'] }))
      .toContain(`${BRAND.name} can no longer read GitHub. Connect it again in Settings, Connectors. Its pull requests here may be out of date.`);
    // They stand under the issues of the other tools too.
    const github = (workstream: TrackerWorkstream) => waits({ unavailable: ['github'], signedOut: ['github'], workstreams: [workstream] });
    for (const workstream of [{ ...row, unmatchedPrs: [] }, { ...sibling, unmatchedPrs: [other] }]) {
      expect(github(workstream)).toContain('Its pull requests here may be out of date.');
    }
    expect(github(sibling)).not.toContain('out of date');
    expect(waits({}, contextsHiding('one', 'care'))).toContain('No matching workstreams');
    // Disconnecting it takes the line off at once, before the next read.
    expect(waits(withoutSources({ ...data, unavailable: ['linear'], signedOut: ['linear'] }, ['linear']))).not.toMatch(/can no longer read|Payments/);
  });

  it('says how many issues of a tracker could not be read', async () => {
    const lacks = (unreadable: TrackerSnapshot['unreadable']) => render(<WorkstreamsBoard {...board} data={{ ...data, unreadable }} />);
    expect(lacks(undefined)).not.toContain('could not be read');
    const one = lacks({ linear: 1 });
    expect(one).toContain('1 open issue from Linear could not be read. Open Linear to see it.');
    expect(one).toContain('Payments');
    expect(one).not.toMatch(/Could not refresh|from Plane/);
    const both = lacks({ linear: 2, plane: 3 });
    expect(both).toContain('2 open issues from Linear could not be read. Open Linear to see them.');
    expect(both).toContain('3 open issues from Plane could not be read. Open Plane to see them.');
    // Disconnecting one takes its line off at once, before the next read.
    const without = render(<WorkstreamsBoard {...board} data={withoutSources({ ...data, unreadable: { linear: 2, plane: 3 } }, ['linear'])} />);
    expect(without).toContain('3 open issues from Plane');
    expect(without).not.toContain('from Linear');
    // Someone who looks at one tool alone reads nothing about the other.
    const { html, pick } = await open({ data: { ...data, unreadable: { linear: 2, plane: 3 } } });
    expect(html()).toMatch(/3 open issues from Plane.*2 open issues from Linear/s);
    await pick('Tool', 'linear');
    expect(html()).toContain('2 open issues from Linear');
    expect(html()).not.toContain('from Plane');
  });

  it('expands a single row and toggles all from the board controls', async () => {
    const { html, press, toggle } = await open();
    expect(html()).toContain('Blocked on Morgan');
    expect(html()).toContain('Review by you');
    expect(html()).not.toContain('Add customer search');
    await toggle(row.id);
    expect(html()).toContain('PR open · Review by you');
    expect(html()).toContain('PR open · Code review blocked on Morgan');
    expect(html()).toContain('Open PRs');
    expect(html()).not.toContain('Fix uploads');
    await press('Expand all');
    expect(html().match(/aria-expanded="true"/g)).toHaveLength(2);
    await press('Collapse all');
    expect(html().match(/aria-expanded="false"/g)).toHaveLength(2);
  });

  it('opens a repository’s row at once when GitHub is the only connected tool', async () => {
    const { html, press, toggle } = await open({ data: onlyGitHub, onOpenConnectors: vi.fn() });
    expect(html()).toContain('aria-expanded="true"');
    // The row already names the repository, and there is no second tool to choose.
    expect(html()).toContain('>#41</span>');
    expect(html()).not.toMatch(/Open PRs|aria-label="Tool"|Connect a tool/);
    await toggle(onlyGitHub.workstreams[0].id);
    expect(html()).toContain('aria-expanded="false"');
    await press('Expand all');
    expect(html()).toContain('aria-expanded="true"');
    await press('Collapse all');
    expect(html()).toContain('aria-expanded="false"');
  });

  it('leaves a row as the person left it when another tool is connected', async () => {
    const [first] = onlyGitHub.workstreams;
    const one = { ...onlyGitHub, workstreams: [first, { ...first, id: 'one:github:repository:studio/site', title: 'studio/site' }] };
    const { html, toggle, press, pick, change } = await open({ data: one });
    const rows = () => [...html().matchAll(/aria-expanded="(true|false)"/g)].map(match => match[1]);
    await toggle(first.id);
    expect(rows()).toEqual(['false', 'true']);
    // A search that hides it changes nothing about it either.
    await pick('Search workstreams', 'site');
    await press('Collapse all');
    await press('Expand all');
    await pick('Search workstreams', '');
    expect(rows()).toEqual(['false', 'true']);
    await change({ data: { ...one, configured: ['linear', 'github'] } });
    expect(rows()).toEqual(['false', 'true']);
    await toggle(first.id);
    await change({ data: one });
    expect(rows()).toEqual(['true', 'true']);
  });

  it('says that no pull request waits when GitHub is the only connected tool', () => {
    const empty = { ...onlyGitHub, workstreams: [] };
    const html = render(<WorkstreamsBoard {...board} onOpenConnectors={vi.fn()} data={empty} />);
    expect(html).toContain('No pull request waits on you');
    expect(html).toContain('For issues, connect Linear or Plane.');
    expect(html).not.toContain('Connect a tool');
  });

  it('offers the tools whose rows it holds', () => {
    const tools = (snapshot: TrackerSnapshot) =>
      [...render(<WorkstreamsBoard {...board} data={snapshot} />).matchAll(/<option value="(all|plane|linear|github)"[^>]*>(?:All tools|Plane|Linear|GitHub)</g)].map(match => match[1]);
    expect(tools(data)).toEqual(['all', 'plane', 'linear']);
    expect(tools({ ...data, configured: ['linear', 'github'], workstreams: [row, ...onlyGitHub.workstreams] })).toEqual(['all', 'linear', 'github']);
  });

  it('shows every row again when the tool that was picked is disconnected', async () => {
    const all: TrackerSnapshot = { ...data, configured: ['plane', 'linear', 'github'], workstreams: [...data.workstreams, ...onlyGitHub.workstreams] };
    const { html, pick, change } = await open({ data: all });
    await pick('Tool', 'github');
    expect(html()).toContain('studio/core');
    expect(html()).not.toContain('Tickets');
    await change({ data: withoutSources(all, ['github']) });
    expect(html()).toContain('Payments');
    expect(html()).toContain('Tickets');
  });

  it('uses authenticated API paths for read and refresh and rejects malformed snapshots', async () => {
    const http = vi.fn().mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(Response.json(data))
      .mockResolvedValueOnce(Response.json({ workstreams: [] }));
    vi.stubGlobal('fetch', http);
    expect(await fetchWorkstreams()).toEqual(data);
    expect(await fetchWorkstreams(true)).toEqual(data);
    expect(http).toHaveBeenCalledWith('/api/workstreams/tracker', expect.objectContaining({ credentials: 'same-origin' }));
    expect(http).toHaveBeenCalledWith('/api/workstreams/tracker/refresh', expect.objectContaining({ method: 'POST' }));
    await expect(fetchWorkstreams()).rejects.toThrow('Incomplete tracker response');
  });
});

describe('context picker', () => {
  function all<T extends ElementType>(type: T, node: ReactNode): ComponentProps<T>[] {
    return Children.toArray(node).flatMap(child => {
      if (!isValidElement<{ children?: ReactNode }>(child)) return [];
      return [...(child.type === type ? [child.props as ComponentProps<T>] : []), ...all(type, child.props.children)];
    });
  }
  const onAssign = vi.fn();
  async function open(shown = row, list = contexts) {
    let view: ReactNode;
    onAssign.mockReset();
    await mount(() => {
      view = ContextPicker({ row: shown, contexts: list, onAssign });
      return null;
    });
    return {
      html: () => render(view),
      items: () => all(MenuItem, view).map(item => [item.label, item.checked]),
      pick: (label: string) => act(async () => all(MenuItem, view).find(item => item.label.startsWith(label))!.onSelect!()),
      element: () => view as ReactElement<{ onClick: (e: unknown) => void }>,
    };
  }

  it('shows the context and lists every one, with the default and hidden ones marked', async () => {
    const picker = await open(row, contextsHiding('care'));
    expect(picker.html()).toContain('aria-label="Context: Studio"');
    expect(picker.items()).toEqual([['Studio (default)', true], ['Care (hidden)', false]]);
  });

  it('shows the choice while it is saved, then whatever the server kept', async () => {
    const picker = await open();
    let finish!: () => void;
    onAssign.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    await picker.pick('Care');
    expect(onAssign).toHaveBeenCalledWith(row, 'care');
    expect(picker.html()).toContain('aria-label="Context: Care" aria-busy="true"');
    await picker.pick('Studio');
    expect(onAssign).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(picker.html()).toContain('aria-label="Context: Studio"');
    expect(picker.html()).not.toContain('aria-busy');
  });

  it('goes back to the default with null, and skips the context it already has', async () => {
    const picker = await open({ ...row, contextId: 'care', contextLabel: 'Care' });
    expect(picker.items()).toEqual([['Studio (default)', false], ['Care', true]]);
    await picker.pick('Care');
    expect(onAssign).not.toHaveBeenCalled();
    await picker.pick('Studio');
    expect(onAssign).toHaveBeenCalledWith(expect.objectContaining({ id: row.id }), null);
  });

  it('keeps its clicks from the row, and is a plain label when there is nothing to pick', async () => {
    const stopPropagation = vi.fn();
    (await open()).element().props.onClick({ stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
    await act(async () => root!.unmount());
    const only = await open(row, contexts.slice(0, 1));
    expect(only.html()).toContain('Studio');
    expect(only.html()).not.toContain('<button');
  });
});

describe('contexts in the Workstreams tab', () => {
  type Board = ReactElement<ComponentProps<typeof WorkstreamsBoard>>;
  const url = '/api/workstreams/tracker';
  const http = vi.fn<typeof fetch>();
  /** The rows as the server has them. */
  let saved: TrackerWorkstream[];
  let view: ReactNode;
  /** A change to the contexts, as a live update from the server brings it. */
  let receive: (contexts: ContextVisibilityEntry[]) => void;

  const labels = new Map(contexts.map(context => [context.contextId, context.label]));
  /** When the server last read the trackers. Each scheduled read moves it on. */
  let readAt = data.syncedAt;
  const respond: typeof fetch = async (path, init) => {
    if (init?.method !== 'PATCH') return Response.json({ ...data, syncedAt: readAt, workstreams: saved });
    const { contextId } = JSON.parse(String(init.body)) as { contextId: string | null };
    const target = saved.find(r => path === `${url}/${encodeURIComponent(r.id)}/context`)!;
    const next = contextId ?? 'one';
    saved = saved.map(r => r === target ? { ...r, contextId: next, contextLabel: labels.get(next)! } : r);
    return Response.json({ id: target.id, contextId: next, contextLabel: labels.get(next) });
  };
  const requests = () => http.mock.calls.map(([path, init]) => (init?.method ?? 'GET') + ' ' + path);

  async function open() {
    saved = [row, sibling];
    readAt = data.syncedAt;
    http.mockReset().mockImplementation(respond);
    vi.useFakeTimers();
    vi.stubGlobal('fetch', http);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.spyOn(toast, 'info').mockReturnValue('info');
    vi.spyOn(toast, 'error').mockReturnValue('error');
    await mount(() => {
      const [current, setCurrent] = useState(contexts);
      receive = setCurrent;
      view = WorkstreamsView({ contexts: current });
      return null;
    });
  }
  const hide = (...ids: string[]) => act(async () => receive(contextsHiding(...ids)));
  /** The server reads the trackers on its schedule and says so on the live stream. */
  const poll = () => act(async () => {
    readAt = new Date(Date.parse(readAt!) + 120_000).toISOString();
    notifyWorkstreamsUpdated({ changed: [], syncedAt: readAt });
    await vi.advanceTimersByTimeAsync(0);
  });
  const move = (contextId: string | null, target = saved[0]) => act(async () => (view as Board).props.assign(target, contextId));
  /** The titles on screen, each with its context. */
  const shown = () => {
    const html = render(view);
    const titles = [...html.matchAll(/data-workstream-title[^>]*>([^<]+)/g)].map(match => match[1]);
    const badges = [...html.matchAll(/aria-label="Context: ([^"]+)"/g)].map(match => match[1]);
    return titles.map((title, i) => `${title} in ${badges[i]}`);
  };

  it('takes a hidden context’s workstreams out at once, follows the server’s reads, and shows them again at once', async () => {
    await open();
    expect(shown()).toEqual(['Payments in Studio', 'Tickets in Care']);
    await hide('one');
    expect(shown()).toEqual(['Tickets in Care']);
    expect(requests()).toEqual(['GET ' + url]);

    saved = [{ ...row, title: 'Payments and refunds' }, sibling];
    await poll();
    expect(requests()).toEqual(Array(2).fill('GET ' + url));
    expect(shown()).toEqual(['Tickets in Care']);
    // What arrived while it was hidden is already there. Showing it asks the server for nothing.
    await hide();
    expect(shown()).toEqual(['Payments and refunds in Studio', 'Tickets in Care']);
    expect(requests()).toHaveLength(2);
  });

  it('reads again when a tracker was disconnected, even though the read time stayed the same', async () => {
    await open();
    saved = [sibling];
    await act(async () => {
      notifyWorkstreamsUpdated({ changed: [], syncedAt: readAt, reload: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(requests()).toEqual(Array(2).fill('GET ' + url));
    expect(shown()).toEqual(['Tickets in Care']);
  });

  it('reads again after a load that was out when the tracker was disconnected', async () => {
    await open();
    let release!: () => void;
    http.mockImplementationOnce(async (...args) => { const old = await respond(...args); await new Promise<void>((r) => (release = r)); return old; });
    await poll();
    // The server sends the event after the Disconnect, so it already holds the new rows.
    saved = [sibling];
    await act(async () => {
      notifyWorkstreamsUpdated({ changed: [], syncedAt: readAt, reload: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(shown()).toEqual(['Tickets in Care']);
    // The answer asked for before the Disconnect lands later and is not shown.
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    expect(requests()).toEqual(Array(3).fill('GET ' + url));
    expect(shown()).toEqual(['Tickets in Care']);
  });

  it('takes what a disconnected GitHub account brought off at once', async () => {
    const disconnect = () => act(async () => {
      notifyWorkstreamsUpdated({ changed: [], syncedAt: null, disconnected: ['github'] });
      await vi.advanceTimersByTimeAsync(0);
    });
    await open();
    saved = [row, ...onlyGitHub.workstreams];
    await poll();
    expect(shown()).toEqual(['Payments in Studio', 'studio/core in Studio']);
    expect(render(view)).toContain('Blocked on Morgan');
    await disconnect();
    expect(shown()).toEqual(['Payments in Studio']);
    expect(render(view)).not.toContain('Blocked on Morgan');

    http.mockImplementationOnce(async () => Response.json(onlyGitHub));
    await poll();
    expect(shown()).toEqual(['studio/core in Studio']);
    await disconnect();
    expect(render(view)).toContain('Connect GitHub, Linear or Plane, and they show up here.');
  });

  it('takes the disconnected tracker\'s rows off at once, even when the read after it fails', async () => {
    await open();
    http.mockImplementationOnce(async () => new Response('down', { status: 503 }));
    await act(async () => {
      notifyWorkstreamsUpdated({ changed: [], syncedAt: readAt, reload: true, disconnected: ['linear'] });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(requests()).toEqual(Array(2).fill('GET ' + url));
    expect(shown()).toEqual(['Tickets in Care']);
  });

  it('an answer asked for before a Disconnect lands between its two events and puts no rows back', async () => {
    await open();
    let release!: () => void;
    http.mockImplementationOnce(async (...args) => { const old = await respond(...args); await new Promise<void>((r) => (release = r)); return old; });
    await poll();
    saved = [sibling];
    await act(async () => {
      notifyWorkstreamsUpdated({ changed: [], syncedAt: null, disconnected: ['linear'] });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(shown()).toEqual(['Tickets in Care']);
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    expect(shown()).toEqual(['Tickets in Care']);
  });

  it('reads again on its own when the reload after a Disconnect never arrives', async () => {
    await open();
    let release!: () => void;
    http.mockImplementationOnce(async (...args) => { const old = await respond(...args); await new Promise<void>((r) => (release = r)); return old; });
    await poll();
    saved = [sibling];
    await act(async () => {
      notifyWorkstreamsUpdated({ changed: [], syncedAt: null, disconnected: ['linear'] });
      await vi.advanceTimersByTimeAsync(0);
    });
    release();
    expect(requests()).toEqual(Array(2).fill('GET ' + url));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(requests()).toEqual(Array(3).fill('GET ' + url));
    expect(shown()).toEqual(['Tickets in Care']);
  });

  it('a hidden window keeps a Disconnect for when it shows, and drops the answer it was waiting for', async () => {
    await open();
    let release!: () => void;
    http.mockImplementationOnce(async (...args) => { const old = await respond(...args); await new Promise<void>((r) => (release = r)); return old; });
    await poll();
    vi.stubGlobal('document', Object.assign(document, { hidden: true }));
    await act(async () => {
      notifyWorkstreamsUpdated({ changed: [], syncedAt: readAt, reload: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    saved = [sibling];
    await act(async () => {
      Object.assign(document, { hidden: false });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    expect(shown()).toEqual(['Tickets in Care']);
  });

  it('a hidden window drops an answer that lands after a Disconnect, before it shows', async () => {
    await open();
    let release!: () => void;
    http.mockImplementationOnce(async (...args) => { const old = await respond(...args); await new Promise<void>((r) => (release = r)); return old; });
    saved = [{ ...row, title: 'Payments and refunds' }, sibling];
    await poll();
    vi.stubGlobal('document', Object.assign(document, { hidden: true }));
    await act(async () => {
      notifyWorkstreamsUpdated({ changed: [], syncedAt: readAt, reload: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    // The fresh read is still out when the window shows, so only the rows from before stay.
    let answer!: (res: Response) => void;
    http.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await act(async () => {
      Object.assign(document, { hidden: false });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(shown()).toEqual(['Payments in Studio', 'Tickets in Care']);
    await act(async () => answer(Response.json({ ...data, workstreams: [sibling] })));
    expect(shown()).toEqual(['Tickets in Care']);
  });

  it('hides and shows a moved workstream with its new context', async () => {
    await open();
    await move('care');
    expect(requests()).toEqual(['GET ' + url, `PATCH ${url}/one%3Alinear%3Apayments/context`]);
    expect(shown()).toEqual(['Payments in Care', 'Tickets in Care']);
    await hide('one');
    expect(shown()).toEqual(['Payments in Care', 'Tickets in Care']);
    await hide('care');
    expect(shown()).toEqual([]);
    await poll();
    expect(shown()).toEqual([]);
    await hide();
    expect(shown()).toEqual(['Payments in Care', 'Tickets in Care']);
    await move(null);
    expect(shown()).toEqual(['Payments in Studio', 'Tickets in Care']);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says where a workstream went when its new context is hidden', async () => {
    await open();
    await hide('care');
    await move('care');
    expect(shown()).toEqual([]);
    expect(toast.info).toHaveBeenCalledWith('Payments moved to Care', expect.objectContaining({
      description: expect.stringContaining('Settings'),
    }));
  });

  it('is not undone by a read that began before the move', async () => {
    await open();
    let answer!: (res: Response) => void;
    http.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await poll();
    const before = Response.json({ ...data, workstreams: saved });
    await move('care');
    await act(async () => answer(before));
    expect(shown()).toEqual(['Payments in Care', 'Tickets in Care']);
    expect(requests().slice(1)).toEqual(['GET ' + url, expect.stringContaining('PATCH'), 'GET ' + url]);
  });

  it('asks for nothing on a timer, and moves a row another window moved without a read', async () => {
    await open();
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 120_000); });
    expect(requests()).toEqual(['GET ' + url]);
    await act(async () => {
      notifyWorkstreamsUpdated({ changed: [{ id: row.id, contextId: 'care', contextLabel: 'Care' }], syncedAt: readAt });
    });
    expect(shown()).toEqual(['Payments in Care', 'Tickets in Care']);
    expect(requests()).toEqual(['GET ' + url]);
    // A malformed event moves nothing.
    await act(async () => notifyWorkstreamsUpdated({ changed: [{ id: row.id, contextId: 7 }], syncedAt: readAt }));
    expect(shown()).toEqual(['Payments in Care', 'Tickets in Care']);
  });

  it('leaves a workstream where it was when the save is refused', async () => {
    await open();
    http.mockResolvedValueOnce(Response.json({ error: 'Unknown context: care' }, { status: 400 }));
    await move('care');
    expect(shown()).toEqual(['Payments in Studio', 'Tickets in Care']);
    expect(toast.error).toHaveBeenCalledWith('Could not move Payments. Unknown context: care');
  });
});
