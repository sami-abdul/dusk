/**
 * The Workstreams tab: Plane and Linear issues with the GitHub reviews that match them, and the pull
 * requests that wait on the person. It carries no T3 thread. Threads that wait on a person are in the inbox.
 */

export type Tracker = 'plane' | 'linear';
export type WorkstreamSource = Tracker | 'github';
export type StateGroup = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled';

export interface ReviewPill {
  kind: 'review_by_you' | 'blocked_on_reviewer' | 'changes_requested' | 'checks_failing' | 'conflicts'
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
  /** The day it is due, as `2026-12-24`, or null when it has none. */
  dueDate: string | null;
  pullRequests: TrackerPullRequest[];
  /** The `id` of the task that this one is a step of. This and the next four are left out where nobody asked the tracker for them. */
  parent?: string | null;
  /** Linear's milestone or Plane's module that it is in. */
  milestone?: { id: string; name: string } | null;
  createdAt?: string | null;
  /** When work on it began. Plane does not say it. */
  startedAt?: string | null;
  /** When it was done. Null for one that was cancelled. */
  doneAt?: string | null;
}

export interface TrackerWorkstream {
  id: string;
  title: string;
  parent: string | null;
  tracker: WorkstreamSource;
  workspaceId: string;
  workspaceLabel: string;
  /** The context picked for this workstream, or else its workspace's. One from Settings either way. */
  contextId: string;
  contextLabel: string;
  issues: TrackerIssue[];
  unmatchedPrs: TrackerPullRequest[];
}

/** What the tools said at their last read. */
export interface TrackerReading {
  /** What is connected. GitHub is here as an account of the person, not when it only adds reviews to issues. */
  configured: WorkstreamSource[];
  syncedAt: string | null;
  unavailable: WorkstreamSource[];
  /** Those of `unavailable` that stay so until the person connects them again. Left out when there are none. */
  signedOut?: WorkstreamSource[];
  /** Those whose first read takes longer than the others, so nothing of them is here yet. Left out when there are none. */
  reading?: WorkstreamSource[];
  /** How many open issues of a tracker came without something the tab needs and are missing here. Left out when there are none. */
  unreadable?: Partial<Record<Tracker, number>>;
}

/** `GET /api/workstreams/tracker` */
export interface TrackerSnapshot extends TrackerReading {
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
   * True after every read, and after a tracker was disconnected: open windows read again even when `syncedAt` is the
   * same. It names the oldest read of all, so it can stay while another tool has news.
   */
  reload?: boolean;
  /** What the person disconnected. Open windows take its rows off at once. */
  disconnected?: WorkstreamSource[];
}
