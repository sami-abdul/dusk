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
  /** The context picked for this workstream, or else its workspace's. One from Settings either way. */
  contextId: string;
  contextLabel: string;
  issues: TrackerIssue[];
  unmatchedPrs: TrackerPullRequest[];
}

/** `GET /api/workstreams/tracker` */
export interface TrackerSnapshot {
  configured: Tracker[];
  syncedAt: string | null;
  unavailable: (Tracker | 'github')[];
  /** Those of `unavailable` that stay so until the person connects them again. Left out when there are none. */
  signedOut?: Tracker[];
  /** Those of hidden contexts too. The tab leaves them out, so they are ready when shown again. */
  workstreams: TrackerWorkstream[];
}

/** `PATCH /api/workstreams/tracker/:workstreamId/context`. Null goes back to the workspace's context. */
export interface WorkstreamContextUpdate {
  contextId: string | null;
}

export type WorkstreamContext = Pick<TrackerWorkstream, 'id' | 'contextId' | 'contextLabel'>;

/**
 * `workstreams_updated` on the live stream. Sent when a workstream is moved to another context, and
 * after each read the server makes of the trackers on its own schedule.
 */
export interface WorkstreamsUpdatedEvent {
  /** Workstreams whose context changed. Empty after a scheduled read. */
  changed: WorkstreamContext[];
  /** When the trackers were last read, as `GET /api/workstreams/tracker` reports it. */
  syncedAt: string | null;
  /**
   * True after a tracker was disconnected, or began to wait for a new sign-in or key: open windows read
   * again even when `syncedAt` is the same, as it is when nothing newer could be read.
   */
  reload?: boolean;
  /** The trackers the person disconnected. Open windows take their rows off at once. */
  disconnected?: Tracker[];
}
