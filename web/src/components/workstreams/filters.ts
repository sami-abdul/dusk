import type { ContextVisibilityEntry } from '@/lib/types';
import type { ReviewPill, TrackerPullRequest, TrackerSnapshot, TrackerWorkstream, WorkstreamSource } from '@/lib/workstreams-api';

export type Focus = 'active' | 'mine' | 'blocked' | 'all';
export interface WorkstreamFilters {
  /** A workspace ID, or `all`. */
  workspaceFilter?: string;
  /** Every configured context, hidden ones too. */
  contexts?: readonly ContextVisibilityEntry[];
  query: string;
  tracker: WorkstreamSource | 'all';
  focus: Focus;
}

/** Whether the sidebar's choice and the hidden contexts leave a workstream in view. Its own context decides. */
function inScope({ workspaceId, contextId }: TrackerWorkstream, { workspaceFilter, contexts = [] }: WorkstreamFilters) {
  if (contexts.some(context => context.hidden && context.contextId === contextId)) return false;
  if (!workspaceFilter || workspaceFilter === 'all') return true;
  const chosen = contexts.find(context => context.workspaceIds.includes(workspaceFilter));
  if (!chosen) return workspaceId === workspaceFilter;
  // One moved in from elsewhere belongs to no single workspace here, so each of them lists it.
  return contextId === chosen.contextId && (workspaceId === workspaceFilter || !chosen.workspaceIds.includes(workspaceId));
}

export function filterWorkstreams(rows: TrackerWorkstream[], filters: WorkstreamFilters) {
  const { tracker, focus } = filters;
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
    if (!inScope(row, filters)) return [];
    // GitHub's pull requests also stand under the issues of the other tools.
    if (tracker !== 'all' && tracker !== 'github' && row.tracker !== tracker) return [];
    const whole = !q || matches(row.title, row.parent, row.workspaceLabel, row.contextLabel);
    const unmatchedPrs = row.unmatchedPrs.filter(p => inFocus(p) && (whole || matchesPr(p)));
    const issues = row.issues.filter(i => {
      if ((focus === 'mine' || focus === 'blocked' || tracker === 'github') && !i.pullRequests.some(inFocus)) return false;
      // Keep an outstanding review visible even when its issue was closed early.
      if (focus === 'active' && ['completed', 'cancelled'].includes(i.stateGroup) && !i.pullRequests.length) return false;
      return whole || matches(i.issueKey, i.title, i.assigneeName, i.stateName, ...i.labels) || i.pullRequests.some(matchesPr);
    });
    return issues.length || unmatchedPrs.length ? [{ ...row, issues, unmatchedPrs }] : [];
  });
}

const order: ReviewPill['kind'][] = [
  'review_by_you', 'blocked_on_reviewer', 'review_required', 'changes_requested',
  'checks_failing', 'conflicts', 'ready_to_merge', 'approved', 'draft', 'open',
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

/**
 * The tab without what these accounts brought. With GitHub every pull request goes, also one that the
 * settings files name: which is which is not known here, and the next read brings those back.
 */
export function withoutSources(snapshot: TrackerSnapshot, gone: readonly WorkstreamSource[]): TrackerSnapshot {
  const stays = (source: WorkstreamSource) => !gone.includes(source);
  const kept = (prs: TrackerPullRequest[]) => stays('github') ? prs : [];
  return {
    ...snapshot,
    configured: snapshot.configured.filter(stays),
    unavailable: snapshot.unavailable.filter(stays),
    signedOut: snapshot.signedOut?.filter(stays),
    unreadable: Object.fromEntries(Object.entries(snapshot.unreadable ?? {}).filter(([source]) => stays(source as WorkstreamSource))),
    workstreams: snapshot.workstreams.filter(row => stays(row.tracker)).map(row => ({
      ...row, unmatchedPrs: kept(row.unmatchedPrs), issues: row.issues.map(issue => ({ ...issue, pullRequests: kept(issue.pullRequests) })),
    })),
  };
}
