/**
 * The Workstreams tab: Plane and Linear issues with the GitHub reviews that match them. It carries no
 * T3 thread. Threads that wait on a person are in the inbox.
 */

export type Tracker = 'plane' | 'linear';
export type StateGroup = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled';

export interface ReviewPill {
  kind: 'review_by_you' | 'blocked_on_reviewer' | 'changes_requested' | 'checks_failing'
    | 'review_required' | 'approved' | 'draft' | 'ready_to_merge' | 'open';
  label: string;
}

export interface TrackerPullRequest {
  repository: string;
  number: number;
  title: string;
  url: string;
  reviewers: string[];
  pills: ReviewPill[];
}

export interface TrackerIssue {
  id: string;
  issueKey: string;
  title: string;
  url: string;
  stateName: string;
  stateGroup: StateGroup;
  stateColor: string | null;
  priority: string;
  assigneeName: string | null;
  labels: string[];
  updatedAt: string | null;
  pullRequests: TrackerPullRequest[];
}

export interface TrackerWorkstream {
  id: string;
  title: string;
  parent: string | null;
  tracker: Tracker | 'github';
  workspaceId: string;
  workspaceLabel: string;
  /** The venture as Settings lists it. Every venture is sent, hidden ones too. The tab filters them. */
  ventureId: string;
  issues: TrackerIssue[];
  unmatchedPrs: TrackerPullRequest[];
}

/** `GET /api/workstreams/tracker` */
export interface TrackerSnapshot {
  configured: Tracker[];
  syncedAt: string | null;
  unavailable: (Tracker | 'github')[];
  workstreams: TrackerWorkstream[];
}
