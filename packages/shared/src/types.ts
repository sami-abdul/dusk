/**
 * The data the server and the web app exchange. Both sides import these types, and
 * `schemas.ts` holds a runtime schema for each one that the compiler checks against it.
 *
 * Host settings such as file paths and tokens are not here. They stay in `server/src/types.ts`.
 */

import type { AskItem, AskReading, OfferedAnswer } from './contracts/asks.js';
import type { CommsPerson } from './contracts/comms.js';
import type { ContextVisibilityState } from './contracts/contexts.js';
import type { T3Health } from './contracts/environments.js';
import type { FlowState } from './contracts/flow.js';
import type { WorkstreamsFoundEvent } from './contracts/found-workstreams.js';
import type { MaintenanceEvent } from './contracts/maintenance.js';
import type { Needed } from './contracts/needed.js';
import type { AlertRefusal, AlertSettings, T3InstallState, TidyingFault } from './contracts/onboarding.js';
import type { PageAlert } from './contracts/page-alerts.js';
import type { WorkstreamsUpdatedEvent } from './contracts/workstreams.js';
import type { StateChanges } from './state-changes.js';

export * from './contracts/access.js';
export * from './contracts/asks.js';
export * from './contracts/comms.js';
export * from './contracts/connectors.js';
export * from './contracts/environments.js';
export * from './contracts/flow.js';
export * from './contracts/found-workstreams.js';
export * from './contracts/inside-t3.js';
export * from './contracts/maintenance.js';
export * from './contracts/needed.js';
export * from './contracts/onboarding.js';
export * from './contracts/page-alerts.js';
export * from './contracts/sign-in.js';
export * from './contracts/contexts.js';
export * from './contracts/workstreams.js';

export type Priority = 'urgent' | 'high' | 'normal' | 'low';
export type CardStatus = 'open' | 'snoozed' | 'done' | 'hidden';
export type CardKind =
  | 'decision'
  | 'outbound_draft'
  | 'auth_grant'
  | 'pr_review'
  | 'connector_alert'
  | 'tracker_triage'
  | 'failed_run'
  /** An item from a linked account, such as a review request or an assigned issue. */
  | 'linked_item';

/**
 * The part of a workspace the browser needs. A snapshot also carries the host's routing patterns, which
 * nothing in the browser reads. The schema drops them.
 */
export interface WorkspaceSummary {
  id: string;
  label: string;
  description?: string;
  isolated?: boolean;
}

/** A workspace with the host's routing rules. Only the server uses the patterns. */
export interface WorkspaceDefinition extends WorkspaceSummary {
  /** Workspaces that name the same context are shown and hidden together. Unset, a workspace is its own context. */
  context?: string;
  /** The older name of `context`. Read when `context` is not set. */
  venture?: string;
  threadTitlePatterns: string[];
  commsFilePatterns: string[];
  teamMemberNames?: string[];
  trackerSources: ('linear' | 'plane')[];
  /** Takes the threads, conversations and host alerts no workspace's patterns name. Unset on every workspace, the second one does. */
  fallback?: boolean;
}

export interface NeedsOperatorItem {
  itemNumber?: number;
  /** Another item has the same number, so an answer names this one by its words too. Of an item that was read, `reading` says it. */
  sharesNumber?: true;
  ask: string;
  context?: string | null;
  /** What stands among the closing lines and belongs to none of the asks, such as a link to the work. It says nothing about this one. */
  beside?: string | null;
  defaultAction: string;
  hasDefault?: boolean;
  /** The agent's default line when it proposes no step, such as "wait". */
  defaultNote?: string | null;
  reversible: boolean;
  /** Requires a human action. A plan approval must leave this item open. */
  sensitive?: boolean;
  /**
   * Of an item that no plan has read: by its words, its default or a yes to it may reach somebody or cannot be taken
   * back, so the page asks for a second press. One that was read says so for each answer, in `reading`.
   */
  onceMore?: boolean;
  /** Without a reading, the agent takes a step after "Done" that needs a second press. */
  confirmDone?: boolean;
  /** Without a reading: the words in quotation marks that the agent asks for, each a button. Set when a card is shown, and not kept. */
  words?: Pick<OfferedAnswer, 'label' | 'says' | 'confirm' | 'recommended'>[];
  deadlinePkt: string | null;
  deadlineAt?: string | null;
  /** When the person is needed for it, where somebody read that. It goes before `deadlineAt`, which the rules found. */
  needed?: Needed | null;
  /** What the picked plan read of this item. Only on a card with `askReading`. */
  reading?: AskItem;
  /** What its answer is kept by, on an item that shows the words of a plan. It stays the same when another reading words it anew. */
  mark?: string;
  /**
   * Only the plan found it. It stands behind the item with this index in the message, or before all of them with -1, and behind
   * all items of the rules in `items`, so that these keep their places.
   */
  after?: number;
  /** Hash of the raw stored item when display fields were cleaned of masked links. */
  sourceHash?: string;
  /**
   * An earlier message of the same conversation asks for it, and the newest one does not say it again. Such items stand
   * behind those of the newest message, and the card folds them into one line.
   */
  askedBefore?: { messageId: string; at: string | null };
}

export interface InboxCard {
  id: string;
  fingerprint: string;
  kind: CardKind;
  workspace: string;
  /**
   * The group it stands in, as on the Workstreams page. Null when it stands in none, so that only All shows
   * it. Only a server from before the groups leaves it out.
   */
  groupId?: string | null;
  priority: Priority;
  basePriority: Priority;
  manualPriorityOverride?: boolean;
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
  resolutionReason?: 'superseded_duplicate' | 'pr_merged' | 'pr_closed' | 'recovered_automatically' | 'settled_in_t3';
  source?: 'health' | 't3';
  remainingCount?: number;
  appliedRuleIds: string[];
  metadata: Record<string, unknown>;
  updatedAt: string;
  /** When the person opened this card again by hand. Only what came later closes it. */
  reopenedAt?: string;
  /** What the person asked for here, on a card that had no thread. Its thread is the card's from then on. */
  request?: CardRequest;
  /** Where words on this card start an agent. Null while no machine starts threads. Left out where no agent takes them. */
  start?: RequestPlace | null;
  /** The picked plan reads right now which of the items the person's own words settle, for about ten seconds at most. */
  reading?: { since: string };
  /**
   * Words of the person that move something, when nobody could read what, or to which day. The card stays open for them until the
   * person says that they move nothing, with `POST /api/cards/:id/undo-move` and this message.
   */
  keptBy?: { messageId: string; quote: string };
  /** What the picked plan read in the message behind this card. Without it, the card is as the rules made it. */
  askReading?: AskReading;
  /** Since when the picked plan reads that message. The buttons wait for it for `ASK_READ_WAIT_MS` at most. */
  askReadSince?: string;
}

/**
 * How the agent stands that a card went to. `starting`: T3 has not said yet that it made the thread. `asks`: it waits for
 * the person. `answered`: it stopped and may have more to say in the conversation. `away`: its machine is not there.
 */
export type CardRequestState = 'starting' | 'working' | 'asks' | 'answered' | 'failed' | 'away';

export interface CardRequest {
  /** The person's own words. The agent got the card along with them. */
  words: string;
  askedAt: string;
  /** What the browser called the press that sent them. */
  press: string;
  /** What T3 calls the message with these words. */
  messageId: string;
  machine: string;
  project: string;
  state: CardRequestState;
  /** What the thread asks now. It has no place of its own in the list while this card is open. */
  ask?: InboxCard;
  /** The newest ask of this thread that a plan closed, kept here when absent from the capped list or a hidden group. */
  closedAsk?: InboxCard;
}

/** A machine whose T3 starts the thread, and the project there, or null when the person has to pick one. */
export interface RequestPlace {
  environmentId: string;
  projectId: string | null;
}

/** A plan of T3's with a model and its choices, such as the effort. */
export interface PlanChoice {
  provider: string;
  model: string;
  options?: Record<string, string>;
}

/** Why the run of a card failed, as T3 says it. The server puts it in `metadata.failure`. */
export interface RunFailure {
  /** In T3's own words, or null when it gives none. */
  reason: string | null;
  /** When the limit of the plan that stopped the run is over. */
  limitEndsAt?: string;
  /** T3 has the agent go on by itself then. */
  goesOn?: boolean;
}
/** How the card of a failed run begins when its agent left no word on it. */
export const RUN_STOPPED = 'The run stopped';
/** How the server calls a card whose questions all have an answer. */
export const ALL_ANSWERED = 'All decisions answered';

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
  /** The group it stands in, as on `InboxCard`. */
  groupId?: string | null;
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

/** The state of a thread in words. */
export const THREAD_STATES: Readonly<Record<Workstream['status'], string>> = {
  needs_you: 'Needs you', running: 'Running', waiting_others: 'Waiting on others', failed: 'Failed', idle: 'Quiet',
};

export interface CommsReaction {
  emoji: string;
  by: 'you' | 'other';
  name?: string;
  at: string | null;
}

export interface CommsMessage {
  id: string;
  sender: string;
  isOperator: boolean;
  sentAt: string | null;
  text: string;
  /** For Missive rows: true on external emails, false on internal teammate comments. */
  external?: boolean;
  /** True when the untruncated source body carried bulk-mail/automated markers. */
  automatedEvidence?: boolean;
  /** True when the stored message text was truncated at the collector cap. */
  truncated?: boolean;
  /** True when `id` was synthesized locally rather than read from an explicit source event ID. */
  syntheticId?: boolean;
  /** The address a mail in a shared inbox came from. Elsewhere it stands in `sender`. */
  address?: string;
  /** With `isOperator`: the tool did not say that the person wrote it. They were known by this, and it is looked at again when more is known. */
  knownBy?: 'name' | 'address';
  /** The text it has in keys. Set when names stand in `text` for the numbers that WhatsApp writes in a mention. */
  keyText?: string;
  /** Whom somebody else's message in a group speaks to by a mention. Not set when that is everybody, or nobody can tell. */
  speaksTo?: 'you' | 'others';
  /** Standing emoji reactions on this message, oldest first. Taken-back reactions are omitted. */
  reactions?: CommsReaction[];
  /** For email messages: whether the person is a direct recipient (`to`) or only in copy (`cc`), computed locally without storing addresses. */
  recipientRole?: 'to' | 'cc';
  /** For a mail from somebody else: whether the person ever wrote to its sender, as the mailbox says. Left out when it cannot say. */
  youWrote?: boolean;
}

/**
 * Why an item is not waiting on the operator. `null` on items that need a reply and on
 * outbound drafts. Stored so the UI can explain why something is not counted.
 */
export type CommsWaitReason =
  | 'operator_replied' | 'operator_reacted' | 'automated' | 'acknowledged' | 'call' | 'unparsed'
  | 'archive_backfill' | 'bridge_stub' | 'handled_by_team' | 'resolved_by_reconciler' | 'for_someone_else'
  | 'dismissed';

/**
 * A reply that the person sent from here, and what became of it. The server keeps it for a moment, so that they can
 * take it back, and then sends it once, also when their page is closed by then.
 */
export interface OutgoingReply {
  /** Made with the press that sent it. */
  id: string;
  /** Empty once `answer` has the words. */
  text: string;
  at: string;
  /** Until when it can be taken back. Once it is on its way to the service, when it left. */
  goesAt: string;
  /** `unsure`: the service did not say whether it has it. `back`: nothing went out. */
  state: 'waiting' | 'going' | 'sent' | 'unsure' | 'back';
  /** Why nothing went out, in words for the person. */
  why?: string;
  /** An agent wrote the words. In the box they are read over again. */
  byAgent?: boolean;
}

/** What the server says when a reply is taken back: it does not go out, or it is too late for that. */
export type ReplyFate = 'undone' | 'going' | 'sent' | 'unsure';

/** The answer to an Undo. After `undone` with the words, when the server had them: another window may have written them. */
export interface ReplyUndone {
  fate: ReplyFate;
  text?: string;
  byAgent?: boolean;
}

export interface CommsItem {
  /** Set only for messages read from a linked account. The server owns the reply destination. */
  linkedReply?: {
    connectorId: 'slack' | 'missive' | 'outlook-zoho' | 'zoho-mail';
    generation: number;
    draftSaved?: boolean;
    slackThreadTs?: string;
    recipient: string;
    subject: string;
    from?: string;
    /** Only the first lines of this mail are here. Its whole text would have marked it as read, or did not come. */
    firstLines?: boolean;
    /** The person's notes hold this mail too, so it stands in the workspace of the note. */
    noted?: boolean;
    /** Nobody judged this mail yet. Its card waits for the plan to say that somebody waits, until this moment at the latest. */
    unjudgedUntil?: string;
    /** What the operator answered from here, and when it went out. `text` is empty when nobody has the words any more. */
    answer?: { text: string; at: string };
    /** The newest reply that was sent from here with one press. */
    outgoing?: OutgoingReply;
  };
  id: string;
  workspace: string;
  /** The group it stands in, as on `InboxCard`. */
  groupId?: string | null;
  channel: string;
  direction: 'inbound' | 'outbound_draft' | 'waiting_external';
  state: 'needs_reply' | 'pending_review' | 'approved' | 'waiting' | 'archived';
  /** Stable identity of the conversation across dated snapshot files. */
  conversationKey?: string | null;
  sourceMessageId?: string | null;
  /** Stands for the question at the end of a draft's message. Two versions of a draft that ask the same share it. */
  askKey?: string;
  lastInboundAt?: string | null;
  lastActivityAt?: string | null;
  /**
   * The time the newest message has in keys. Set when the source names no zone and earlier versions
   * read another time, so the conversation stays the same one when the person's zone moves its times.
   */
  keyAt?: string;
  waitReason?: CommsWaitReason | null;
  contact: string;
  subject: string;
  preview: string;
  fullText: string;
  /** Words the person actually sent when they edited a draft before confirming. */
  sentText?: string | null;
  /** Hash of the raw stored fullText when display text was cleaned of masked links. */
  sourceBodyHash?: string;
  /** True when at least one masked link in this draft could not be safely restored here. */
  missingLinks?: boolean;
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
  /** The group it stands in, as on `InboxCard`. */
  groupId?: string | null;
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
  /** Read with a sign-in that may only read, so the person changes it at the tracker. */
  readOnly?: boolean;
}

export interface PreferenceRule {
  id: string;
  /** The one context it holds in. One about a thread holds wherever that is, and is left out with this one. */
  workspace?: string | null;
  /** The group of the card that it was made from. A hidden group's rule is hidden too, since it can name what it is about. */
  groupId?: string | null;
  ruleType: 'boost' | 'demote' | 'suppress';
  /** One about due tasks goes by the tracker, and keeps to the cards that stand in its group, or in none when it has none. */
  matchField: 'thread_id' | 'source' | 'sender' | 'keyword' | 'kind' | 'due_tasks';
  matchValue: string;
  /** What the thread or the sender was called. A rule of an earlier version may have none and go by a part of the sender. */
  matchName?: string | null;
  priorityOverride: Priority | null;
  /** What a person wrote about it, or empty. */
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
  /** The cards that closed by themselves with this and still are, as they were, for "Undo". */
  closed?: CardStateSnapshot[];
}

export type UserMessageDeliveryState = 'queued' | 'sent';

export interface ThreadMessageItem {
  id: string;
  runId?: string | null;
  role: 'user' | 'assistant' | 'system';
  createdBy: string | null;
  /** T3 names the person, and a scheduled task, another agent or T3 itself wrote it in their name. */
  byProgram?: true;
  /** Only present for a user turn matched to a reply sent from the inbox. */
  sentByOperator?: boolean;
  dispatchedCardId?: string | null;
  dispatchedAskMessageId?: string | null;
  dispatchedRequestId?: string | null;
  createdAt: string;
  /** When the agent began with a message the person wrote earlier, where the page shows it. */
  begunAt?: string;
  /** When the person wrote it, where the agent began with it only later, at `createdAt`. */
  writtenAt?: string;
  /** When the agent had written it to its end, as far as T3 says so. */
  finishedAt?: string;
  text: string;
  truncated?: boolean;
  /** Only for one message with its whole text: a hash of it, to tell whether a card's question has the same words. */
  textHash?: string;
  deliveryState?: UserMessageDeliveryState;
}

/** A project a thread can start in. */
export interface T3Project {
  id: string;
  title: string;
  workspace: string;
  /** The group it stands in, as on `InboxCard`. */
  groupId?: string | null;
  /** The plan and the model T3 would pick for a new thread, or null when that is not known. */
  defaultProvider: string | null;
  defaultModel: string | null;
  /** The choices that go with them, such as the effort. */
  defaultOptions?: Record<string, string>;
  /**
   * The machine whose T3 has it, when a thread starts there over the connection. Left out for a project of
   * the history reader, where one starts through this computer's `t3` command.
   */
  environmentId?: string;
  /** T3 is set to give a new thread here a worktree of its own. */
  worktree?: boolean;
}

export type AutomationRunStatus = 'ok' | 'running' | 'error' | 'skipped' | 'idle';

export interface AutomationTaskConfig {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: AutomationRunStatus;
  lastSummary: string | null;
  lastError: string | null;
  lastDurationMs: number | null;
  /** Set while it can do nothing: what it waits for, in words that stand where a result would. It is not run until then. */
  waitsFor?: string;
}

export interface AutomationRunRecord {
  id: string;
  taskId: string;
  taskLabel: string;
  trigger: 'manual' | 'scheduled' | 'run_all';
  startedAt: string;
  finishedAt: string | null;
  status: AutomationRunStatus;
  summary: string | null;
  error: string | null;
  durationMs: number | null;
  provider: string | null;
  model: string | null;
  effort: string | null;
}

/** A card as it was, and how it has to stand now for that to come back. */
export interface CardStateSnapshot {
  id: string;
  status: CardStatus;
  snoozedUntil: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  expectedStatus?: CardStatus;
  expectedSnoozedUntil?: string | null;
  expectedResolutionNote?: string | null;
  expectedAskMessageId?: string | null;
}

/** What the app did with a card itself, because the person's words on it asked for that. */
export interface CardMoved {
  /** What puts the card back as it was, or null when only its priority changed or it could not move. */
  back: CardStateSnapshot | null;
  /** Its new priority, when the words asked for one. */
  priority: Priority | null;
}

/**
 * What keeps tidying from doing all it could: it is paused or off, no plan is picked, none of the plans has
 * room, or every part of it is turned off.
 */
export type TidyingHold = 'pause' | 'off' | 'pick' | 'room' | 'parts';

/** What came of a run of everything, as the notice after "Tidy now" says it. */
export interface TidyingOutcome {
  /** The cards it closed, as they were, for "Undo". */
  closed: CardStateSnapshot[];
  /** What else it did, in sentences. Empty when that was nothing. */
  did: string;
  /** Why a part did not get to its end, in sentences. Empty when all did. */
  unfinished: string;
  /** Null as well on a computer without T3: it has no plan to pick. */
  hold: TidyingHold | null;
  /** Tidying ran already, so this run did nothing. */
  already?: true;
}

export interface AutomationSettingsState {
  enabled: boolean;
  provider: string;
  model: string;
  effort: string | null;
  intervalMinutes: number;
  tasks: AutomationTaskConfig[];
  recentRuns: AutomationRunRecord[];
  updatedAt: string | null;
  /**
   * Why tidying uses the subscription it does, in plain words, when Dusk chose it rather than the
   * operator: picked on upgrade, moved to another plan, or no plan can serve. Null after the operator picks.
   */
  providerNote: string | null;
  /**
   * The plan with the most room while no plan is saved, which the Needs You card names. Nothing is
   * sent to a model until the person picks; null once a plan is saved or none can serve.
   */
  suggestedPlan: AutomationSuggestedPlan | null;
  /** The T3 profile on disk when these settings were read. A pick made from this page names it back. */
  profile: string;
  /** The person agreed that the plan in use also sorts their work: see `MaintenanceConsent.sorting`. */
  sorting: boolean;
  discovery?: boolean;
  /** Whether they agreed that it searches the tools they connected. Left out while none of them can be searched. */
  looking?: boolean;
}

export interface AutomationSuggestedPlan {
  provider: string;
  model: string;
  effort: string | null;
  displayName: string;
  /** The T3 profile the offer was made under. It is withdrawn while the folder names another. */
  profile: string;
}

export interface T3Coverage {
  incomplete: boolean;
  threadsScanned: number;
  threadsOmitted: number;
  messageWindowsTruncated: number;
  /** Very long messages of which not every draft could be read. Missing on servers from before those are read whole. */
  draftsUnread?: number;
  /** Threads that hold something that cannot be read. Their cards stay as they were. */
  threadsUnread?: number;
}

export interface DashboardSnapshot {
  t3Coverage?: T3Coverage;
  activeRunsByThread?: Record<string, ActiveRunInfo>;
  syncedAt: string;
  /** Monotonic per-process sequence number so late HTTP responses never overwrite newer SSE state. */
  snapshotSeq?: number;
  serverBootId?: string;
  hostName: string;
  tailscaleUrl: string;
  workspaces: WorkspaceSummary[];
  /**
   * Every configured context, hidden ones too. Rows and counts in the rest of the snapshot leave hidden
   * contexts out. Missing on servers older than this setting.
   */
  contextVisibility?: ContextVisibilityState;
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
  /**
   * Everyone in Comms: all who wait or have a draft, and the newest others. It names conversations
   * that `comms` leaves out. Missing on servers older than this list.
   */
  people?: CommsPerson[];
  health: HealthCheck[];
  flow?: FlowState;
  /** How T3 stands. Missing on servers older than this field. */
  t3?: T3Health;
  /** Set while neither a T3 nor a tool is connected, so nothing can come in: how far T3 is on this computer. */
  unconnected?: Exclude<T3InstallState, 'ready'>;
  /** Set while the plan picked for tidying cannot run. */
  tidyingFault?: TidyingFault;
  /** When tidying last ran or was changed. A page with older settings of it reads them again. */
  tidyingUpdatedAt?: string | null;
  /** Set while tidying runs, whoever started it: this window, another one or the clock. */
  tidying?: true;
  /**
   * How many workstreams stand as done, without those of hidden groups. The sidebar has a dot for them. Missing on servers
   * older than this field.
   */
  workDone?: number;
  /**
   * The plan picked for tidying, by the machines where a thread can start with it now. The agent that a card goes to
   * starts with it. Elsewhere T3 picks, as for any new thread. Left out while no card takes words for an agent.
   */
  cardPlans?: Record<string, PlanChoice>;
  /**
   * The picked plan reads first what a person types on a card without a thread, so words about the card itself need no
   * agent. Left out while no card takes words, or when no plan can read them.
   */
  readsCardWords?: true;
  subscriptions: SubscriptionStatus[];
  trackers: TrackerItem[];
  rules: PreferenceRule[];
  recentAudit: AuditEntry[];
  pushStatus: {
    enabled: boolean;
    subscriptionCount: number;
    vapidPublicKey: string | null;
    /** The quiet window in hours of Pakistan time, for a page an earlier build left open. */
    quietHoursPkt: { start: number; end: number };
    /** What is in force now. Absent from an older server. */
    settings?: AlertSettings;
    /** The last alert that was refused, until one gets through. */
    refusal?: AlertRefusal | null;
  };
  voiceStatus: {
    available: boolean;
    model: string;
    warm?: boolean;
  };
  /** The agents of this computer know lanes. Missing where they do not. */
  lanes?: boolean;
}

// ---- Replies and decisions ----

/** The longest reply the server takes. T3 takes 64,000 characters, and the ask it quotes for the agent goes in front. */
export const REPLY_MAX_CHARS = 60_000;

/** How a reply or a decision that did not go through answers, besides its status. */
export interface ReplyFailure {
  error: string;
  /** Nothing is wrong with the reply itself. The same request, sent again a little later, may go through. */
  repeat?: boolean;
  /**
   * The message went out and T3 did not say whether it has it. False: neither this try nor one before it went out.
   * When a repeat leaves this out, nothing new is known about the tries before it.
   */
  mayHaveArrived?: boolean;
  /** The same message would be refused again. The person has to change it first. */
  needsEdit?: boolean;
  /** Nobody waits for it any more: what it answers is over, or asks for something else by now. */
  isOver?: boolean;
}

// ---- Live events (GET /api/events) ----

/** Payload of each server-sent event, keyed by event name. */
export interface LiveEventMap {
  snapshot: DashboardSnapshot;
  /** What changed in it since, for a page that connects with `?changes=1`. */
  changes: StateChanges;
  timeline_updated: TimelineUpdatedEvent;
  workstreams_updated: WorkstreamsUpdatedEvent;
  workstreams_found: WorkstreamsFoundEvent;
  maintenance: MaintenanceEvent;
  alert: PageAlert;
  catalog: { providers: unknown[] };
  heartbeat: { ts: string };
}

export type LiveEventName = keyof LiveEventMap;

export const LIVE_EVENT_NAMES = [
  'snapshot', 'changes', 'timeline_updated', 'workstreams_updated', 'workstreams_found', 'maintenance', 'alert', 'catalog', 'heartbeat',
] as const satisfies readonly LiveEventName[];

// ---- Optional host integrations (GET /api/health) ----

export const HOST_CAPABILITY_NAMES = ['quota', 'watch', 'vault', 'voice', 'lanes'] as const;
export type HostCapabilityName = (typeof HOST_CAPABILITY_NAMES)[number];

/** Which optional tools this host has. Booleans only: the endpoint needs no sign-in. */
export type HostCapabilities = Record<HostCapabilityName, boolean>;

export interface HealthResponse {
  ok: boolean;
  syncedAt: string;
  /** Whether an access token is set. A 401 without one means this device is not one of the owner's. */
  authRequired: boolean;
  /** The Tailscale login this very request came with, for the page of somebody who is not let in. */
  tailscaleLogin?: string;
  /** Missing on servers older than the shared package. */
  capabilities?: HostCapabilities;
  /** A random id, new for every build, so an update can tell that the new version answers. */
  build?: string;
}
