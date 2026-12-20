import { act, Children, isValidElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FluidProvider } from '@/lib/fluid-provider';
import { fetchWorkstreams, type TrackerIssue, type TrackerPullRequest, type TrackerSnapshot, type TrackerWorkstream } from '@/lib/workstreams-api';
import { WorkstreamsBoard } from '../WorkstreamsView';
import { filterWorkstreams, summarize, type WorkstreamFilters } from './filters';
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
  assigneeName: 'Dana', labels: ['Search'], updatedAt: '2026-06-01T12:00:00Z', pullRequests: [pull],
};
const row: TrackerWorkstream = {
  id: 'payments', workspaceId: 'one', workspaceLabel: 'Studio', ventureId: 'one',
  tracker: 'linear', title: 'Payments', parent: 'Billing',
  issues: [issue, {
    ...issue, id: '2', issueKey: 'PAY-42', title: 'Test refunds', stateName: 'Released', stateGroup: 'completed',
    assigneeName: null, pullRequests: [],
  }],
  unmatchedPrs: [other],
};
const sibling: TrackerWorkstream = {
  ...row, id: 'support', workspaceId: 'two', ventureId: 'two', workspaceLabel: 'Support', tracker: 'plane',
  title: 'Tickets', parent: null, issues: [{ ...issue, title: 'Fix uploads', pullRequests: [] }], unmatchedPrs: [],
};
const data: TrackerSnapshot = {
  configured: ['plane', 'linear'], unavailable: [], workstreams: [row, sibling], syncedAt: '2026-06-01T12:00:00Z',
};
const filter = (props: Partial<WorkstreamFilters>) => filterWorkstreams(data.workstreams,
  { focus: 'active', tracker: 'all', query: '', ...props });
const render = (node: ReactNode) => renderToStaticMarkup(<FluidProvider>{node}</FluidProvider>);
const refresh = vi.fn();
const board = { data, refresh, busy: false, failed: false };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('workstream filters and summaries', () => {
  it('applies the venture allowlist before workspace, tracker and search filters', () => {
    expect(filter({ visibleWorkspaceIds: [] })).toEqual([]);
    expect(filter({ workspaceFilter: 'two', visibleWorkspaceIds: new Set(['one']) })).toEqual([]);
    expect(filter({ tracker: 'linear', visibleWorkspaceIds: ['two'] })).toEqual([]);
    expect(filter({ tracker: 'plane', visibleWorkspaceIds: ['two'] })).toEqual([sibling]);
    expect(filter({ query: 'MORGAN', visibleWorkspaceIds: ['two'] })).toEqual([]);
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

  it('counts each open PR once while counting both issues', () => {
    const summary = summarize({ ...row, issues: [issue, { ...issue, id: '3' }] });
    expect(summary.states).toEqual([['In Review', { count: 2, color: '#1188cc' }]]);
    expect(summary.reviews.map(p => [p.kind, p.count])).toEqual([['review_by_you', 1], ['blocked_on_reviewer', 1]]);
  });
});

describe('tracker tab', () => {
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
    const empty = render(<WorkstreamsBoard {...board} visibleWorkspaceIds={[]} />);
    expect(empty).toContain('No matching workstreams');
    expect(empty).not.toMatch(/Payments|Tickets|Morgan|Connectors/);
    const first = render(<WorkstreamsBoard {...board} data={{ ...data, configured: [], workstreams: [] }} onOpenSettings={vi.fn()} />);
    expect(first).toContain('Set up Plane or Linear in Settings under Connectors');
    expect(first).toContain('Open Settings');
    const partial = render(<WorkstreamsBoard {...board} data={{ ...data, unavailable: ['github'] }} />);
    expect(partial).toContain('Could not refresh GitHub');
    expect(partial).toContain('Payments');
    expect(partial).not.toMatch(/t3-thread:|Settle|workers running|Open in T3|New workstream/i);
  });

  it('expands a single row and toggles all from the board controls', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }));
    const root = createRoot({
      nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
    } as unknown as HTMLElement);
    let view: ReactNode;
    function Capture() {
      view = WorkstreamsBoard(board);
      return null;
    }
    type Action = { children?: ReactNode; onClick?: () => void; onToggle?: (id: string) => void };
    function find(value: string, node = view): Action | undefined {
      for (const child of Children.toArray(node)) {
        if (!isValidElement<Action>(child)) continue;
        if (child.props.children === value || (value === 'list' && child.type === WorkstreamList)) return child.props;
        if (child.props.children) {
          const match = find(value, child.props.children);
          if (match) return match;
        }
      }
    }
    try {
      await act(async () => root.render(<Capture />));
      const collapsed = render(view);
      expect(collapsed).toContain('Blocked on Morgan');
      expect(collapsed).toContain('Review by you');
      expect(collapsed).not.toContain('Add customer search');
      await act(async () => find('list')!.onToggle!('payments'));
      const expanded = render(view);
      expect(expanded).toContain('PR open · Review by you');
      expect(expanded).toContain('PR open · Code review blocked on Morgan');
      expect(expanded).toContain('Open PRs');
      expect(expanded).not.toContain('Fix uploads');
      await act(async () => find('Expand all')!.onClick!());
      expect(render(view).match(/aria-expanded="true"/g)).toHaveLength(2);
      await act(async () => find('Collapse all')!.onClick!());
      expect(render(view).match(/aria-expanded="false"/g)).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
    }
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
