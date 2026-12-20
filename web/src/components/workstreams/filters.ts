import type { ReviewPill, Tracker, TrackerPullRequest, TrackerWorkstream } from '@/lib/workstreams-api';

export type Focus = 'active' | 'mine' | 'blocked' | 'all';
export interface WorkstreamFilters {
  workspaceFilter?: string;
  visibleWorkspaceIds?: ReadonlySet<string> | readonly string[];
  query: string;
  tracker: Tracker | 'all';
  focus: Focus;
}

export function filterWorkstreams(rows: TrackerWorkstream[], filters: WorkstreamFilters) {
  const { tracker, focus, workspaceFilter, visibleWorkspaceIds } = filters;
  const visible = visibleWorkspaceIds && new Set(visibleWorkspaceIds);
  const q = filters.query.trim().toLowerCase();
  const matches = (...values: (string | null)[]) => values.some(v => v?.toLowerCase().includes(q));
  const matchesPr = (pr: TrackerPullRequest) =>
    matches(pr.title, pr.repository + '#' + pr.number, ...pr.reviewers, ...pr.pills.map(p => p.label));
  function inFocus(pr: TrackerPullRequest) {
    if (focus === 'mine') return pr.pills.some(p => p.kind === 'review_by_you');
    if (focus === 'blocked') return pr.pills.some(p => p.kind === 'blocked_on_reviewer' || p.kind === 'review_required');
    return true;
  }
  return rows.flatMap(row => {
    if (visible && !visible.has(row.workspaceId)) return [];
    if (workspaceFilter && workspaceFilter !== 'all' && row.workspaceId !== workspaceFilter) return [];
    if (tracker !== 'all' && row.tracker !== tracker) return [];
    const whole = !q || matches(row.title, row.parent, row.workspaceLabel);
    const unmatchedPrs = row.unmatchedPrs.filter(p => inFocus(p) && (whole || matchesPr(p)));
    const issues = row.issues.filter(i => {
      if ((focus === 'mine' || focus === 'blocked') && !i.pullRequests.some(inFocus)) return false;
      // Keep an outstanding review visible even when its issue was closed early.
      if (focus === 'active' && ['completed', 'cancelled'].includes(i.stateGroup) && !i.pullRequests.length) return false;
      return whole || matches(i.issueKey, i.title, i.assigneeName, i.stateName, ...i.labels) || i.pullRequests.some(matchesPr);
    });
    return issues.length || unmatchedPrs.length ? [{ ...row, issues, unmatchedPrs }] : [];
  });
}

const order: ReviewPill['kind'][] = [
  'review_by_you', 'blocked_on_reviewer', 'review_required', 'changes_requested',
  'checks_failing', 'ready_to_merge', 'approved', 'draft', 'open',
];

export function summarize(row: TrackerWorkstream) {
  const states = new Map<string, { count: number; color: string | null }>();
  const reviews = new Map<string, ReviewPill & { count: number }>();
  const seen = new Set<string>();
  function include(pr: TrackerPullRequest) {
    if (seen.has(pr.url)) return;
    seen.add(pr.url);
    for (const pill of pr.pills) {
      const prev = reviews.get(pill.label);
      if (prev) prev.count++;
      else reviews.set(pill.label, { ...pill, count: 1 });
    }
  }
  for (const issue of row.issues) {
    const prev = states.get(issue.stateName);
    if (prev) prev.count++;
    else states.set(issue.stateName, { count: 1, color: issue.stateColor });
    issue.pullRequests.forEach(include);
  }
  row.unmatchedPrs.forEach(include);
  return {
    states: [...states],
    reviews: [...reviews.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
  };
}

export function toggleStream(ids: ReadonlySet<string>, id: string) {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}
