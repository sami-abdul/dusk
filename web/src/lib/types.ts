export * from './pr11-types';

export type Priority = 'urgent' | 'high' | 'normal' | 'low';
export type CardStatus = 'open' | 'snoozed' | 'done' | 'hidden';
export type CardKind =
  | 'decision'
  | 'outbound_draft'
  | 'auth_grant'
  | 'pr_review'
  | 'connector_alert'
  | 'tracker_triage'
  | 'failed_run';

export interface WorkspaceDefinition {
  id: string;
  label: string;
  description?: string;
  isolated?: boolean;
}

export interface NeedsOperatorItem {
  itemNumber?: number;
  ask: string;
  context?: string | null;
  defaultAction: string;
  hasDefault?: boolean;
  reversible: boolean;
  /** Requires a human action. A plan approval must leave this item open. */
  sensitive?: boolean;
  deadlinePkt: string | null;
  deadlineAt?: string | null;
}

export interface InboxCard {
  id: string;
  fingerprint: string;
  kind: CardKind;
  workspace: string;
  priority: Priority;
  basePriority: Priority;
  score: number;
  status: CardStatus;
  title: string;
  summary: string;
  body: string;
  recommendedDefault: string | null;
  defaultDeadlinePkt: string | null;
  dueAt?: string | null;
  askMessageId?: string | null;
  reversibleDefault: boolean;
  items: NeedsOperatorItem[];
  threadId: string | null;
  threadTitle: string | null;
  threadLink: string | null;
  sourceRef: string | null;
  sender: string | null;
  channel: string | null;
  buriedTurns: number;
  askCreatedAt: string;
  snoozedUntil: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  appliedRuleIds: string[];
  metadata: Record<string, unknown>;
  updatedAt: string;
}

export interface OpenPullRequest {
  repository: string;
  number: number;
  url: string;
  state: string;
  waitingOn: string | null;
  title?: string | null;
  headBranch?: string | null;
  isDraft?: boolean;
  checksState?: 'passing' | 'failing' | 'pending' | 'unknown';
  reviewDecision?: string | null;
  mergeability?: string | null;
  additions?: number | null;
  deletions?: number | null;
  changedFiles?: number | null;
  updatedAt?: string | null;
}

export interface ActiveRunInfo {
  runId: string;
  status: 'running' | 'starting';
  startedAt: string;
  provider?: string | null;
}

export interface TimelineUpdatedEvent {
  threadIds: string[];
  dbChanged: boolean;
  updatedAt: string;
}

export interface Workstream {
  id: string;
  workspace: string;
  title: string;
  threadId: string;
  threadLink: string;
  status: 'needs_you' | 'running' | 'waiting_others' | 'idle' | 'failed';
  activeProvider: string;
  activeModel: string;
  activeEffort?: string | null;
  activeOptions?: Record<string, string>;
  activeRun?: ActiveRunInfo | null;
  lane: 'min' | 'max' | 'unknown';
  blockedOnMeCount: number;
  waitingOnOthersCount: number;
  hasActiveRun?: boolean;
  runningWorkersCount: number;
  itemCount: number;
  compactionRisk: boolean;
  openPrs: OpenPullRequest[];
  blockedOnMeSummary: string[];
  waitingOnOthersSummary: string[];
  runningSummary: string[];
  lastActivityAt: string;
}

export interface CommsMessage {
  id: string;
  sender: string;
  isOperator: boolean;
  sentAt: string | null;
  text: string;
  /** For Missive rows: true on external emails, false on internal team comments. */
  external?: boolean;
}

/** Why an inbound conversation is not waiting on the operator. */
export type CommsWaitReason =
  | 'operator_replied'
  | 'automated'
  | 'acknowledged'
  | 'call'
  | 'unparsed'
  | 'archive_backfill'
  | 'bridge_stub'
  | 'handled_by_team'
  | 'resolved_by_reconciler';

export interface CommsItem {
  id: string;
  workspace: string;
  channel: string;
  direction: 'inbound' | 'outbound_draft' | 'waiting_external';
  state: 'needs_reply' | 'pending_review' | 'approved' | 'waiting' | 'archived';
  conversationKey?: string | null;
  sourceMessageId?: string | null;
  lastInboundAt?: string | null;
  lastActivityAt?: string | null;
  waitReason?: CommsWaitReason | null;
  contact: string;
  subject: string;
  preview: string;
  fullText: string;
  messages?: CommsMessage[];
  sourceFile: string | null;
  threadId: string | null;
  threadLink: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HealthCheck {
  id: string;
  category: 'connector' | 'host' | 'watch' | 't3';
  name: string;
  state: 'ok' | 'degraded' | 'broken' | 'unknown';
  summary: string;
  detail: string | null;
  repairHint: string | null;
  lastCheckedAt: string;
  lastSuccessAt: string | null;
}

export interface SubscriptionStatus {
  id: string;
  name: string;
  provider: string;
  providerId: string;
  state: 'can_serve' | 'limited' | 'signed_out' | 'unknown';
  canServe: boolean;
  quotaExhausted?: boolean;
  fiveHourPct: number | null;
  sevenDayPct: number | null;
  fiveHourResetsAt: string | null;
  sevenDayResetsAt: string | null;
  runs24h: number;
  failedRuns24h: number;
  routingOrder: number | null;
  isLastResort: boolean;
  updatedAt: string;
}

export interface TrackerItem {
  id: string;
  source: 'linear' | 'plane';
  workspace: string;
  issueKey: string;
  title: string;
  stateName: string;
  stateGroup: string;
  priority: Priority;
  assigneeName: string | null;
  ownerBucket: 'me' | 'others' | 'unassigned';
  dueDate: string | null;
  isOverdue: boolean;
  isDueToday: boolean;
  url: string | null;
  projectName: string | null;
  updatedAt: string;
}

export interface PreferenceRule {
  id: string;
  ruleType: 'boost' | 'demote' | 'suppress';
  matchField: 'thread_id' | 'source' | 'sender' | 'keyword' | 'kind';
  matchValue: string;
  priorityOverride: Priority | null;
  reason: string;
  active: boolean;
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  detail: string | null;
  createdAt: string;
}

export type UserMessageDeliveryState = 'queued' | 'sent';

export interface ThreadMessageItem {
  id: string;
  role: 'user' | 'assistant' | 'system';
  createdBy: string | null;
  /** Only present for a user turn matched to a Command Inbox dispatch. */
  sentByOperator?: boolean;
  dispatchedCardId?: string | null;
  dispatchedAskMessageId?: string | null;
  dispatchedRequestId?: string | null;
  createdAt: string;
  text: string;
  truncated?: boolean;
  deliveryState?: UserMessageDeliveryState;
}

export interface T3Project {
  id: string;
  title: string;
  workspace: string;
  defaultProvider: string | null;
  defaultModel: string | null;
}

export interface T3Coverage {
  incomplete: boolean;
  threadsScanned: number;
  threadsOmitted: number;
  messageWindowsTruncated: number;
  asksOmitted: number;
}

/** One venture from the server's workspaces.json: a workspace, or several grouped under a name. */
export interface VentureVisibilityEntry {
  ventureId: string;
  label: string;
  description: string | null;
  workspaceIds: string[];
  hidden: boolean;
  backgroundSyncActive: true;
  /** Open cards and conversations waiting on a reply. */
  activeItemCount: number;
  updatedAt: string | null;
}

export interface VentureVisibilityState {
  ventures: VentureVisibilityEntry[];
  hiddenVentureIds: string[];
  hiddenWorkspaceIds: string[];
}

export interface DashboardSnapshot {
  t3Coverage?: T3Coverage;
  activeRunsByThread?: Record<string, ActiveRunInfo>;
  syncedAt: string;
  snapshotSeq?: number;
  serverBootId?: string;
  hostName: string;
  tailscaleUrl: string;
  workspaces: WorkspaceDefinition[];
  /** Lists hidden ventures too. The server leaves their rows out of everything else here. */
  ventureVisibility?: VentureVisibilityState;
  counts: {
    needsYou: number;
    urgent: number;
    buried: number;
    brokenHealth: number;
    healthIssues: number;
    pendingDrafts: number;
    commsActionableByWorkspace?: Record<string, number>;
    dueTrackerMe: number;
    waitingOnOthers: number;
  };
  cards: InboxCard[];
  workstreams: Workstream[];
  projects: T3Project[];
  comms: CommsItem[];
  health: HealthCheck[];
  subscriptions: SubscriptionStatus[];
  trackers: TrackerItem[];
  rules: PreferenceRule[];
  recentAudit: AuditEntry[];
  pushStatus: {
    enabled: boolean;
    subscriptionCount: number;
    vapidPublicKey: string | null;
    quietHoursPkt: { start: number; end: number };
  };
  voiceStatus: {
    available: boolean;
    model: string;
    warm?: boolean;
  };
}
