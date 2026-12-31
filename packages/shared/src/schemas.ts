/**
 * Runtime schemas for the shared contracts. They drop fields they do not know, so a record that
 * picks up a token by mistake loses it when it is parsed.
 *
 * This file loads Zod. The browser should import it only where it validates something.
 */

import { z } from 'zod';
import { askItemSchema, askReadingSchema } from './contracts/asks.schema.js';
import { commsPersonSchema } from './contracts/comms.schema.js';
import { contextVisibilityStateSchema } from './contracts/contexts.schema.js';
import { environmentIdSchema, t3HealthSchema } from './contracts/environments.schema.js';
import { flowStateSchema } from './contracts/flow.schema.js';
import { workstreamsFoundEventSchema } from './contracts/found-workstreams.schema.js';
import { isZone, maintenanceEventSchema } from './contracts/maintenance.schema.js';
import { neededSchema } from './contracts/needed.schema.js';
import { alertRefusalSchema, alertSettingsSchema, tidyingFaultSchema } from './contracts/onboarding.schema.js';
import { pageAlertSchema } from './contracts/page-alerts.schema.js';
import { workstreamsUpdatedEventSchema } from './contracts/workstreams.schema.js';
import { MAX_DRAFT_WORDS } from './drafts.js';
import type { StateChanges } from './state-changes.js';
import { APPROVAL_DECISIONS } from './t3-approvals.js';
import {
  HOST_CAPABILITY_NAMES, LONGEST_BROUGHT, REPLY_MAX_CHARS,
  type ActiveRunInfo, type AuditEntry, type AutomationRunRecord, type AutomationSettingsState,
  type AutomationTaskConfig, type CardRequest, type CardStateSnapshot, type CommsItem, type CommsMessage, type CommsReaction, type DashboardSnapshot,
  type HealthCheck,
  type HealthResponse, type HostCapabilities, type InboxCard, type LiveEventMap, type LiveEventName,
  type NeedsOperatorItem, type OpenPullRequest, type PlanChoice, type PreferenceRule, type SubscriptionStatus,
  type T3Coverage, type T3Project, type ThreadMessageItem, type TimelineUpdatedEvent, type TrackerItem,
  type WorkspaceDefinition, type WorkspaceSummary, type Workstream,
} from './types.js';

export * from './contracts/access.schema.js';
export * from './contracts/asks.schema.js';
export * from './contracts/comms.schema.js';
export * from './contracts/environments.schema.js';
export * from './contracts/flow.schema.js';
export * from './contracts/found-workstreams.schema.js';
export * from './contracts/inside-t3.schema.js';
export * from './contracts/maintenance.schema.js';
export * from './contracts/needed.schema.js';
export * from './contracts/onboarding.schema.js';
export * from './contracts/page-alerts.schema.js';
export * from './contracts/contexts.schema.js';
export * from './contracts/workstreams.schema.js';

// ---- Building blocks ----

const priority = z.enum(['urgent', 'high', 'normal', 'low']);
const cardStatus = z.enum(['open', 'snoozed', 'done', 'hidden']);
const cardKind = z.enum([
  'decision', 'outbound_draft', 'auth_grant', 'pr_review', 'connector_alert', 'tracker_triage', 'failed_run',
  'linked_item',
]);
const nullableText = z.string().nullable();
const nullableNumber = z.number().nullable();
const count = z.number().int().min(0);

// ---- Workspaces ----

/** Drops the host's routing rules, which the browser does not need. */
export const workspaceSummarySchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  isolated: z.boolean().optional(),
}) satisfies z.ZodType<WorkspaceSummary>;

export const workspaceDefinitionSchema = workspaceSummarySchema.extend({
  context: z.string().optional(),
  venture: z.string().optional(),
  threadTitlePatterns: z.array(z.string()),
  commsFilePatterns: z.array(z.string()),
  teamMemberNames: z.array(z.string()).optional(),
  trackerSources: z.array(z.enum(['linear', 'plane'])),
  fallback: z.boolean().optional(),
}) satisfies z.ZodType<WorkspaceDefinition>;

// ---- Inbox ----

export const needsOperatorItemSchema = z.object({
  itemNumber: z.number().optional(),
  sharesNumber: z.literal(true).optional(),
  ask: z.string(),
  context: nullableText.optional(),
  beside: nullableText.optional(),
  defaultAction: z.string(),
  hasDefault: z.boolean().optional(),
  defaultNote: nullableText.optional(),
  reversible: z.boolean(),
  sensitive: z.boolean().optional(),
  onceMore: z.boolean().optional(),
  confirmDone: z.boolean().optional(),
  words: z.array(z.object({ label: z.string(), says: z.string(), confirm: z.boolean(), recommended: z.literal(true).optional() })).optional(),
  deadlinePkt: nullableText,
  deadlineAt: nullableText.optional(),
  needed: neededSchema.nullish(),
  reading: askItemSchema.optional(),
  mark: z.string().optional(),
  after: z.number().optional(),
  sourceHash: z.string().optional(),
  askedBefore: z.object({ messageId: z.string(), at: nullableText }).optional(),
}) satisfies z.ZodType<NeedsOperatorItem>;

const planChoiceSchema = z.object({
  provider: z.string(), model: z.string(), options: z.record(z.string()).optional(),
}) satisfies z.ZodType<PlanChoice>;

const cardRequestSchema: z.ZodType<CardRequest> = z.object({
  words: z.string(),
  askedAt: z.string(),
  press: z.string(),
  messageId: z.string(),
  machine: z.string(),
  project: z.string(),
  state: z.enum(['starting', 'working', 'asks', 'answered', 'failed', 'away']),
  ask: z.lazy(() => inboxCardSchema).optional(),
  closedAsk: z.lazy(() => inboxCardSchema).optional(),
});

export const inboxCardSchema = z.object({
  id: z.string(),
  fingerprint: z.string(),
  kind: cardKind,
  workspace: z.string(),
  groupId: nullableText.optional(),
  priority,
  basePriority: priority,
  manualPriorityOverride: z.boolean().optional(),
  score: z.number(),
  status: cardStatus,
  title: z.string(),
  summary: z.string(),
  body: z.string(),
  recommendedDefault: nullableText,
  defaultDeadlinePkt: nullableText,
  dueAt: nullableText.optional(),
  askMessageId: nullableText.optional(),
  reversibleDefault: z.boolean(),
  items: z.array(needsOperatorItemSchema),
  threadId: nullableText,
  threadTitle: nullableText,
  threadLink: nullableText,
  sourceRef: nullableText,
  sender: nullableText,
  channel: nullableText,
  buriedTurns: z.number(),
  askCreatedAt: z.string(),
  snoozedUntil: nullableText,
  resolvedAt: nullableText,
  resolutionNote: nullableText,
  resolutionReason: z.enum([
    'superseded_duplicate', 'pr_merged', 'pr_closed', 'recovered_automatically', 'settled_in_t3',
  ]).optional(),
  source: z.enum(['health', 't3']).optional(),
  remainingCount: z.number().optional(),
  appliedRuleIds: z.array(z.string()),
  metadata: z.record(z.unknown()),
  updatedAt: z.string(),
  reopenedAt: z.string().optional(),
  request: cardRequestSchema.optional(),
  start: z.object({ environmentId: z.string(), projectId: nullableText }).nullable().optional(),
  reading: z.object({ since: z.string() }).optional(),
  keptBy: z.object({ messageId: z.string(), quote: z.string() }).optional(),
  askReading: askReadingSchema.optional(),
  askReadSince: z.string().optional(),
}) satisfies z.ZodType<InboxCard>;

// ---- Workstreams ----

export const openPullRequestSchema = z.object({
  repository: z.string(),
  number: z.number(),
  url: z.string(),
  state: z.string(),
  waitingOn: nullableText,
  title: nullableText.optional(),
  headBranch: nullableText.optional(),
  isDraft: z.boolean().optional(),
  checksState: z.enum(['passing', 'failing', 'pending', 'unknown']).optional(),
  reviewDecision: nullableText.optional(),
  mergeability: nullableText.optional(),
  additions: nullableNumber.optional(),
  deletions: nullableNumber.optional(),
  changedFiles: nullableNumber.optional(),
  updatedAt: nullableText.optional(),
}) satisfies z.ZodType<OpenPullRequest>;

export const activeRunInfoSchema = z.object({
  runId: z.string(),
  status: z.enum(['running', 'starting']),
  startedAt: z.string(),
  provider: nullableText.optional(),
}) satisfies z.ZodType<ActiveRunInfo>;

export const workstreamSchema = z.object({
  id: z.string(),
  workspace: z.string(),
  groupId: nullableText.optional(),
  title: z.string(),
  threadId: z.string(),
  threadLink: z.string(),
  status: z.enum(['needs_you', 'running', 'waiting_others', 'idle', 'failed']),
  activeProvider: z.string(),
  activeModel: z.string(),
  activeEffort: nullableText.optional(),
  activeOptions: z.record(z.string()).optional(),
  activeRun: activeRunInfoSchema.nullable().optional(),
  lane: z.enum(['min', 'max', 'unknown']),
  blockedOnMeCount: count,
  waitingOnOthersCount: count,
  hasActiveRun: z.boolean().optional(),
  runningWorkersCount: count,
  itemCount: count,
  compactionRisk: z.boolean(),
  openPrs: z.array(openPullRequestSchema),
  blockedOnMeSummary: z.array(z.string()),
  waitingOnOthersSummary: z.array(z.string()),
  runningSummary: z.array(z.string()),
  lastActivityAt: z.string(),
}) satisfies z.ZodType<Workstream>;

export const threadMessageItemSchema = z.object({
  id: z.string(),
  runId: nullableText.optional(),
  role: z.enum(['user', 'assistant', 'system']),
  createdBy: nullableText,
  byProgram: z.literal(true).optional(),
  sentByOperator: z.boolean().optional(),
  dispatchedCardId: nullableText.optional(),
  dispatchedAskMessageId: nullableText.optional(),
  dispatchedRequestId: nullableText.optional(),
  createdAt: z.string(),
  begunAt: z.string().optional(),
  writtenAt: z.string().optional(),
  finishedAt: z.string().optional(),
  text: z.string(),
  truncated: z.boolean().optional(),
  textHash: z.string().optional(),
  deliveryState: z.enum(['queued', 'sent']).optional(),
}) satisfies z.ZodType<ThreadMessageItem>;

export const t3ProjectSchema = z.object({
  id: z.string(),
  title: z.string(),
  workspace: z.string(),
  groupId: nullableText.optional(),
  defaultProvider: nullableText,
  defaultModel: nullableText,
  defaultOptions: z.record(z.string(), z.string()).optional(),
  environmentId: z.string().optional(),
  worktree: z.boolean().optional(),
}) satisfies z.ZodType<T3Project>;

export const t3CoverageSchema = z.object({
  incomplete: z.boolean(),
  threadsScanned: count,
  threadsOmitted: count,
  messageWindowsTruncated: count,
  draftsUnread: count.optional(),
  threadsUnread: count.optional(),
}) satisfies z.ZodType<T3Coverage>;

// ---- Messages ----

export const commsReactionSchema = z.object({
  emoji: z.string().min(1),
  by: z.enum(['you', 'other']),
  name: z.string().optional(),
  at: nullableText,
}) satisfies z.ZodType<CommsReaction>;

export const commsMessageSchema = z.object({
  id: z.string(),
  sender: z.string(),
  isOperator: z.boolean(),
  sentAt: nullableText,
  text: z.string(),
  external: z.boolean().optional(),
  automatedEvidence: z.boolean().optional(),
  truncated: z.boolean().optional(),
  syntheticId: z.boolean().optional(),
  address: z.string().optional(),
  knownBy: z.enum(['name', 'address']).optional(),
  keyText: z.string().optional(),
  speaksTo: z.enum(['you', 'others']).optional(),
  reactions: z.array(commsReactionSchema).optional(),
  recipientRole: z.enum(['to', 'cc']).optional(),
  youWrote: z.boolean().optional(),
}) satisfies z.ZodType<CommsMessage>;

export const commsItemSchema = z.object({
  linkedReply: z.object({
    connectorId: z.enum(['slack', 'missive', 'outlook-zoho', 'zoho-mail']),
    generation: z.number().int(),
    draftSaved: z.boolean().optional(),
    slackThreadTs: z.string().regex(/^\d+\.\d+$/).optional(),
    recipient: z.string(),
    subject: z.string(),
    from: z.string().optional(),
    firstLines: z.boolean().optional(),
    noted: z.boolean().optional(),
    unjudgedUntil: z.string().optional(),
    answer: z.object({ text: z.string(), at: z.string() }).optional(),
    outgoing: z.object({
      id: z.string(),
      text: z.string(),
      at: z.string(),
      goesAt: z.string(),
      state: z.enum(['waiting', 'going', 'sent', 'unsure', 'back']),
      why: z.string().optional(),
      byAgent: z.boolean().optional(),
    }).optional(),
  }).optional(),
  id: z.string(),
  workspace: z.string(),
  groupId: nullableText.optional(),
  channel: z.string(),
  direction: z.enum(['inbound', 'outbound_draft', 'waiting_external']),
  state: z.enum(['needs_reply', 'pending_review', 'approved', 'waiting', 'archived']),
  conversationKey: nullableText.optional(),
  sourceMessageId: nullableText.optional(),
  askKey: z.string().optional(),
  lastInboundAt: nullableText.optional(),
  lastActivityAt: nullableText.optional(),
  keyAt: z.string().optional(),
  waitReason: z.enum([
    'operator_replied', 'operator_reacted', 'automated', 'acknowledged', 'call', 'unparsed',
    'archive_backfill', 'bridge_stub', 'handled_by_team', 'resolved_by_reconciler', 'for_someone_else',
    'dismissed',
  ]).nullable().optional(),
  contact: z.string(),
  subject: z.string(),
  preview: z.string(),
  fullText: z.string(),
  sentText: z.string().nullable().optional(),
  sourceBodyHash: z.string().optional(),
  missingLinks: z.boolean().optional(),
  messages: z.array(commsMessageSchema).optional(),
  sourceFile: nullableText,
  threadId: nullableText,
  threadLink: nullableText,
  createdAt: z.string(),
  updatedAt: z.string(),
}) satisfies z.ZodType<CommsItem>;

// ---- Health, quota, trackers, rules ----

export const healthCheckSchema = z.object({
  id: z.string(),
  category: z.enum(['connector', 'host', 'watch', 't3']),
  name: z.string(),
  state: z.enum(['ok', 'degraded', 'broken', 'unknown']),
  summary: z.string(),
  detail: nullableText,
  repairHint: nullableText,
  lastCheckedAt: z.string(),
  lastSuccessAt: nullableText,
}) satisfies z.ZodType<HealthCheck>;

export const subscriptionStatusSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  providerId: z.string(),
  state: z.enum(['can_serve', 'limited', 'signed_out', 'unknown']),
  canServe: z.boolean(),
  quotaExhausted: z.boolean().optional(),
  fiveHourPct: nullableNumber,
  sevenDayPct: nullableNumber,
  fiveHourResetsAt: nullableText,
  sevenDayResetsAt: nullableText,
  runs24h: z.number(),
  failedRuns24h: z.number(),
  routingOrder: nullableNumber,
  isLastResort: z.boolean(),
  updatedAt: z.string(),
}) satisfies z.ZodType<SubscriptionStatus>;

export const trackerItemSchema = z.object({
  id: z.string(),
  source: z.enum(['linear', 'plane']),
  workspace: z.string(),
  groupId: nullableText.optional(),
  issueKey: z.string(),
  title: z.string(),
  stateName: z.string(),
  stateGroup: z.string(),
  priority,
  assigneeName: nullableText,
  ownerBucket: z.enum(['me', 'others', 'unassigned']),
  dueDate: nullableText,
  isOverdue: z.boolean(),
  isDueToday: z.boolean(),
  url: nullableText,
  projectName: nullableText,
  updatedAt: z.string(),
  readOnly: z.boolean().optional(),
}) satisfies z.ZodType<TrackerItem>;

export const preferenceRuleSchema = z.object({
  id: z.string(),
  workspace: nullableText.optional(),
  groupId: nullableText.optional(),
  ruleType: z.enum(['boost', 'demote', 'suppress']),
  matchField: z.enum(['thread_id', 'source', 'sender', 'keyword', 'kind', 'due_tasks']),
  matchValue: z.string(),
  matchName: nullableText.optional(),
  priorityOverride: priority.nullable(),
  reason: z.string(),
  active: z.boolean(),
  createdAt: z.string(),
}) satisfies z.ZodType<PreferenceRule>;

const cardStateSnapshotSchema = z.object({
  id: z.string(),
  status: cardStatus,
  snoozedUntil: nullableText,
  resolvedAt: nullableText,
  resolutionNote: nullableText,
  expectedStatus: cardStatus.optional(),
  expectedSnoozedUntil: nullableText.optional(),
  expectedResolutionNote: nullableText.optional(),
  expectedAskMessageId: nullableText.optional(),
}) satisfies z.ZodType<CardStateSnapshot>;

export const auditEntrySchema = z.object({
  id: z.string(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  summary: z.string(),
  detail: nullableText,
  createdAt: z.string(),
  closed: z.array(cardStateSnapshotSchema).optional(),
}) satisfies z.ZodType<AuditEntry>;

// ---- Automation ----

const automationRunStatus = z.enum(['ok', 'running', 'error', 'skipped', 'idle']);

export const automationTaskConfigSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  lastRunAt: nullableText,
  lastStatus: automationRunStatus,
  lastSummary: nullableText,
  lastError: nullableText,
  lastDurationMs: nullableNumber,
  waitsFor: z.string().optional(),
}) satisfies z.ZodType<AutomationTaskConfig>;

export const automationRunRecordSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  taskLabel: z.string(),
  trigger: z.enum(['manual', 'scheduled', 'run_all']),
  startedAt: z.string(),
  finishedAt: nullableText,
  status: automationRunStatus,
  summary: nullableText,
  error: nullableText,
  durationMs: nullableNumber,
  provider: nullableText,
  model: nullableText,
  effort: nullableText,
}) satisfies z.ZodType<AutomationRunRecord>;

export const automationSettingsStateSchema = z.object({
  enabled: z.boolean(),
  provider: z.string(),
  model: z.string(),
  effort: nullableText,
  intervalMinutes: z.number(),
  tasks: z.array(automationTaskConfigSchema),
  recentRuns: z.array(automationRunRecordSchema),
  updatedAt: nullableText,
  providerNote: nullableText,
  suggestedPlan: z.object({
    provider: z.string(), model: z.string(), effort: nullableText, displayName: z.string(), profile: z.string(),
  }).nullable(),
  profile: z.string(),
  sorting: z.boolean(),
  discovery: z.boolean().optional(),
  looking: z.boolean().optional(),
}) satisfies z.ZodType<AutomationSettingsState>;

// ---- Snapshot and live events ----

const quietHours = z.object({ start: z.number(), end: z.number() });

export const dashboardSnapshotSchema = z.object({
  t3Coverage: t3CoverageSchema.optional(),
  activeRunsByThread: z.record(activeRunInfoSchema).optional(),
  syncedAt: z.string(),
  snapshotSeq: z.number().optional(),
  serverBootId: z.string().optional(),
  hostName: z.string(),
  tailscaleUrl: z.string(),
  workspaces: z.array(workspaceSummarySchema),
  contextVisibility: contextVisibilityStateSchema.optional(),
  counts: z.object({
    needsYou: count,
    urgent: count,
    buried: count,
    brokenHealth: count,
    healthIssues: count,
    pendingDrafts: count,
    commsActionableByWorkspace: z.record(count).optional(),
    dueTrackerMe: count,
    waitingOnOthers: count,
  }),
  cards: z.array(inboxCardSchema),
  workstreams: z.array(workstreamSchema),
  projects: z.array(t3ProjectSchema),
  comms: z.array(commsItemSchema),
  people: z.array(commsPersonSchema).optional(),
  health: z.array(healthCheckSchema),
  flow: flowStateSchema.optional(),
  t3: t3HealthSchema.optional(),
  unconnected: z.enum(['not_opened', 'not_installed']).optional(),
  tidyingFault: tidyingFaultSchema.optional(),
  tidyingUpdatedAt: nullableText.optional(),
  tidying: z.literal(true).optional(),
  workDone: count.optional(),
  cardPlans: z.record(planChoiceSchema).optional(),
  readsCardWords: z.literal(true).optional(),
  subscriptions: z.array(subscriptionStatusSchema),
  trackers: z.array(trackerItemSchema),
  rules: z.array(preferenceRuleSchema),
  recentAudit: z.array(auditEntrySchema),
  pushStatus: z.object({
    enabled: z.boolean(),
    subscriptionCount: count,
    vapidPublicKey: nullableText,
    quietHoursPkt: quietHours,
    settings: alertSettingsSchema.optional(),
    refusal: alertRefusalSchema.nullable().optional(),
  }),
  voiceStatus: z.object({
    available: z.boolean(),
    model: z.string(),
    warm: z.boolean().optional(),
  }),
  lanes: z.boolean().optional(),
}) satisfies z.ZodType<DashboardSnapshot>;

export const timelineUpdatedEventSchema = z.object({
  threadIds: z.array(z.string()),
  dbChanged: z.boolean(),
  updatedAt: z.string(),
}) satisfies z.ZodType<TimelineUpdatedEvent>;

export const stateChangesSchema = z.object({
  from: z.string(),
  to: z.string(),
  fields: z.record(z.string(), z.unknown()).optional(),
  gone: z.array(z.string()).optional(),
  lists: z.record(z.string(), z.object({
    put: z.array(z.tuple([z.number(), z.unknown()])),
    gone: z.array(z.string()).optional(),
    order: z.array(z.string()).optional(),
  })).optional(),
}) satisfies z.ZodType<StateChanges>;

/** One schema per server-sent event on `GET /api/events`. */
export const liveEventSchemas = {
  snapshot: dashboardSnapshotSchema,
  changes: stateChangesSchema,
  timeline_updated: timelineUpdatedEventSchema,
  workstreams_updated: workstreamsUpdatedEventSchema,
  workstreams_found: workstreamsFoundEventSchema,
  maintenance: maintenanceEventSchema,
  alert: pageAlertSchema,
  catalog: z.object({ providers: z.array(z.unknown()) }),
  heartbeat: z.object({ ts: z.string() }),
} satisfies { [Name in LiveEventName]: z.ZodType<LiveEventMap[Name]> };

// ---- Host capabilities ----

const capability = z.boolean();

export const hostCapabilitiesSchema = z.object({
  quota: capability,
  watch: capability,
  vault: capability,
  voice: capability,
  lanes: capability,
} satisfies Record<(typeof HOST_CAPABILITY_NAMES)[number], z.ZodBoolean>) satisfies z.ZodType<HostCapabilities>;

/** `GET /api/health`. */
export const healthResponseSchema = z.object({
  ok: z.boolean(),
  syncedAt: z.string(),
  authRequired: z.boolean(),
  tailscaleLogin: z.string().optional(),
  capabilities: hostCapabilitiesSchema.optional(),
  build: z.string().optional(),
}) satisfies z.ZodType<HealthResponse>;

// ---- Requests that act on cards and drafts ----

/** An ID that T3 made. It names a message by the agent and the turn that wrote it, and is known to reach 574 characters. */
const t3Id = z.string().max(4096);
const askMessageId = t3Id.nullable();
/** A paired machine's card is named by its machine, its thread and its ask, with T3's ID of each. */
export const MAX_CARD_ID_LENGTH = 1400;
const cardId = z.string().min(1).max(MAX_CARD_ID_LENGTH);

/** What the client last saw of a card. A mismatch is refused instead of overwriting newer state. */
const expectedCardState = z.object({
  status: cardStatus.optional(),
  updatedAt: z.string().nullable().optional(),
  askMessageId: askMessageId.optional(),
});
const cardExpectations = z.object({
  expectedStatus: expectedCardState.shape.status,
  expectedUpdatedAt: expectedCardState.shape.updatedAt,
  expectedAskMessageId: expectedCardState.shape.askMessageId,
});
export type CardExpectations = z.output<typeof cardExpectations>;

/**
 * What an answer to a linked machine's card is for: the SHA-256 of the card's `body` as the person read it. The
 * agent can change its question in place, under the same ask ID and with the same items.
 */
const expectedTextHash = z.string().length(64).optional();

/**
 * How long ago the person pressed, since an answer can wait for a connection. No time of day, because the page's clock may
 * stand wrong. What they pressed wins over what they wrote before it, and over nothing they wrote later.
 */
const waitedMs = z.number().int().min(0).optional();
/** The questions of the row that the words were typed on, by their places on the card. The others are not what they are for. */
const questions = z.array(z.number().int().min(0).max(63)).max(64).optional();
/** The agent's words behind each of these questions, as the page has them. By then a plan can have read the card anew and given them other places. */
const questionsQuoted = z.array(z.string().max(4000)).max(64).optional();

/** The zone of the preview, for the time in the line above a reply. The person's own stands in for one that is not known here. */
const timeZone = z.string().max(100).refine(isZone).optional().catch(undefined);

/** `POST /api/cards/:id/reply`. */
export const cardReplyRequestSchema = z.object({
  message: z.string().max(REPLY_MAX_CHARS).trim().min(1),
  questions,
  questionsQuoted,
  timeZone,
  waitedMs,
  clientRequestId: z.string().trim().min(1).max(200).optional(),
  markDone: z.boolean().optional().default(true),
  confirmSent: z.boolean().optional().default(false),
  confirmNotDelivered: z.boolean().optional().default(false),
  /** After a `later_activity` answer: the ID of the newest later message the person saw. */
  sendAnyway: t3Id.min(1).optional(),
  lane: z.enum(['min', 'max']).nullable().optional(),
  expectedAskMessageId: askMessageId.optional(),
  expectedTextHash,
  expectedQuestionsHash: z.string().min(1).max(128).nullable().optional(),
  expectedBodyHash: z.string().min(1).max(128).optional(),
  expectedDraftBody: z.string().max(MAX_DRAFT_WORDS).optional(),
  expectedDraftId: z.string().max(256).nullable().optional(),
  expectedDraftContact: z.string().max(256).nullable().optional(),
  expectedDraftChannel: z.string().max(128).nullable().optional(),
  expectedItems: z.array(z.object({
    ask: z.string(),
    context: z.string().nullable().optional(),
    defaultAction: z.string().optional().default(''),
    deadlinePkt: z.string().nullable().optional(),
    /** Of an item that the page showed in the words of a plan. */
    mark: z.string().max(64).optional(),
  })).max(64).optional(),
  expectedItemHashes: z.array(z.string()).max(64).optional(),
  attachments: z
    .array(z.object({ path: z.string().min(1).max(512) }))
    .max(10)
    .optional()
    .default([]),
  /**
   * On a card that no thread waits behind: where these words start an agent, as the box said. Without a plan T3 picks the
   * one it takes for new threads.
   */
  start: z.object({
    environmentId: environmentIdSchema,
    projectId: t3Id.min(1),
    plan: z.object({ provider: t3Id.min(1), model: t3Id.min(1), options: z.record(z.string().max(200), z.string().max(200)).optional() }).optional(),
  }).optional(),
  /** The tasks that the person saw on a card of tasks when they pressed Send, by ID. */
  tasks: z.array(z.string().max(4096)).max(1000).optional(),
});

/** `POST /api/workstreams/finished/:id/reply`: what a reply to a card takes, without what is about its ask. */
export const finishedReplyRequestSchema = cardReplyRequestSchema.pick({
  message: true, clientRequestId: true, confirmNotDelivered: true, lane: true, attachments: true,
});

/** `POST /api/cards/:id/answer`: what a person chose in T3's own form, for the request and the words their page showed. */
export const cardAnswerRequestSchema = z.object({
  requestId: z.string().min(1).max(500),
  mark: z.string().regex(/^[a-f0-9]{64}$/),
  // Some agents name a question by all its words.
  answers: z.record(z.string().min(1).max(60_000), z.object({
    picks: z.array(z.number().int().min(0)).max(500),
    own: z.string().max(REPLY_MAX_CHARS).nullable(),
  }).strict()),
}).strict();

/** `POST /api/cards/:id/approval`: what a person said to the approval that their page showed. */
export const cardApprovalRequestSchema = z.object({
  requestId: z.string().min(1).max(512),
  mark: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(APPROVAL_DECISIONS),
  feedback: z.string().trim().min(1).max(REPLY_MAX_CHARS).optional(),
}).strict().refine(({ decision, feedback }) => !feedback || decision === 'decline', 'A reason goes out only with a no.');

/**
 * `POST /api/cards/:id/sign-in`: what a person gives for the sign-in that their page showed. It holds what they typed, so it
 * is read without a word of it in an error.
 */
export const cardSignInRequestSchema = z.object({
  signInId: z.string().min(1).max(512),
  mark: z.string().regex(/^[a-f0-9]{64}$/),
  answer: z.union([
    z.object({ type: z.literal('save'), secret: z.string() }).strict(),
    z.object({ type: z.literal('save'), values: z.record(z.string()) }).strict(),
    z.object({ type: z.literal('decline') }).strict(),
  ]),
}).strict();

/** `POST /api/cards/:id/decide`. */
export const cardDecideRequestSchema = z.object({
  decisions: z
    .array(
      z.object({
        index: z.number().int().min(0).max(50),
        choice: z.enum(['default', 'approve', 'override', 'hold', 'defer', 'done', 'offered'])
          .transform((choice) => choice === 'defer' ? 'hold' as const : choice),
        awaitOperator: z.boolean().optional(),
        until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        overrideText: z.string().max(LONGEST_BROUGHT + 2_000).optional(),
        offered: z.union([z.number().int().min(0).max(20), z.enum(['default', 'missing'])]).optional(),
        reading: z.string().max(64).optional(),
        confirmed: z.boolean().optional(),
        quoted: z.boolean().optional(),
        expectedDefaultAction: z.string().max(4000).optional(),
        expectedAsk: z.string().max(4000).optional(),
        expectedContext: z.string().max(4000).nullable().optional(),
        expectedQuote: z.string().max(4000).optional(),
        expectedPlace: z.number().int().min(0).optional(),
        expectedApart: z.string().max(64).optional(),
        expectedLabel: z.string().max(400).optional(),
        expectedItemHash: z.string().max(64).optional(),
        expectedPriorAnsweredAt: z.string().max(128).nullable().optional(),
      })
    )
    .max(50)
    .default([]),
  questions,
  questionsQuoted,
  note: z.string().max(8000).optional(),
  timeZone,
  lane: z.enum(['min', 'max']).nullable().optional(),
  expectedAskMessageId: askMessageId.optional(),
  expectedTextHash,
  attachments: z
    .array(z.object({ path: z.string().min(1).max(512) }))
    .max(10)
    .optional()
    .default([]),
  markDone: z.boolean().optional(),
  waitedMs,
  clientRequestId: z.string().min(1).max(128).optional(),
  confirmNotDelivered: z.boolean().optional().default(false),
});

/** `POST /api/cards/:id/take-default`. The body is optional. */
export const takeDefaultRequestSchema = z.object({
  /** The person looked in the thread and did not find an earlier try. */
  confirmNotDelivered: z.boolean().optional(),
  expectedAskMessageId: askMessageId.optional(),
  expectedTextHash,
  expectedItems: z
    .array(
      z.object({
        index: z.number().int().min(0).max(50),
        expectedAsk: z.string().max(4000).optional(),
        expectedContext: z.string().max(4000).nullable().optional(),
        expectedDefaultAction: z.string().max(4000).optional(),
        expectedItemHash: z.string().max(64).optional(),
      })
    )
    .max(50)
    .optional(),
})
.optional();

/**
 * `POST /api/cards/:id/undo-move`. It names the move that the person saw, by the day and the message of its `needed`, or the message
 * alone for the words of `keptBy`.
 */
export const undoMoveRequestSchema = z.object({
  index: z.number().int().min(0).optional(),
  day: z.string().optional(),
  messageId: nullableText,
});

/**
 * `POST /api/cards/:id/close-questions`: closes some questions of a card without a word to the agent, or takes that back.
 * `revision` is when each was last answered, put off or closed, as the page shows it.
 */
export const closeQuestionsRequestSchema = cardReplyRequestSchema.pick({
  expectedAskMessageId: true, expectedItems: true, expectedItemHashes: true,
}).extend({
  questions: z.array(z.object({ index: z.number().int().min(0).max(63), revision: z.string().max(128).nullable() })).min(1).max(64),
  undo: z.boolean().optional().default(false),
});

/** `POST /api/cards/:id/status`. */
export const cardStatusRequestSchema = cardExpectations.extend({
  status: cardStatus,
  expectedResolutionNote: z.string().nullable().optional(),
  expectedSnoozedUntil: z.string().max(128).nullable().optional(),
  snoozedUntil: z.string().datetime().nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
});

/** `POST /api/cards/batch-status`. */
export const batchCardStatusRequestSchema = z.object({
  ids: z.array(cardId).min(1).max(200),
  expectedCardStates: z.record(expectedCardState).optional(),
  expectedAskMessageIds: z.record(askMessageId).optional(),
  status: cardStatus,
  expectedAskMessageId: expectedCardState.shape.askMessageId,
  snoozedUntil: z.string().datetime().nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

/** `POST /api/cards/batch-restore`. */
export const batchCardRestoreRequestSchema = z.object({
  entries: z
    .array(
      z.object({
        id: cardId,
        status: z.enum(['open', 'snoozed', 'done', 'hidden']),
        snoozedUntil: z.string().max(128).nullable().optional(),
        resolvedAt: z.string().max(128).nullable().optional(),
        resolutionNote: z.string().max(16000).nullable().optional(),
        expectedStatus: z.enum(['open', 'snoozed', 'done', 'hidden']).optional(),
        expectedSnoozedUntil: z.string().max(128).nullable().optional(),
        expectedResolutionNote: z.string().max(16000).nullable().optional(),
        expectedAskMessageId: askMessageId.optional(),
      })
    )
    .min(1)
    .max(200),
});

/** `POST /api/cards/:id/priority`. */
export const cardPriorityRequestSchema = cardExpectations.extend({
  priority: z.enum(['urgent', 'high', 'normal', 'low']),
  remember: z.boolean().optional().default(true),
});

/** `POST /api/comms/:id/action`. Records what the operator did. It never sends anything. */
export const commsActionRequestSchema = z.object({
  action: z.enum(['approved_sent', 'archive', 'request_revision', 'dismiss', 'undismiss']),
  revisionNote: z.string().max(4000).optional(),
  expectedBodyHash: z.string().min(1).max(128).optional(),
  expectedContact: z.string().max(256).nullable().optional(),
  expectedChannel: z.string().max(128).nullable().optional(),
  expectedEventId: t3Id.nullable().optional(),
  expectedLastInboundAt: z.string().max(128).nullable().optional(),
  clientRequestId: z.string().min(1).max(128).optional(),
  confirmNotDelivered: z.boolean().optional().default(false),
  /** After a `later_activity` answer: the ID of the newest later message the person saw. */
  sendAnyway: t3Id.min(1).optional(),
  /**
   * With `archive`: a reply the person found in the conversation by hand. That one was answered, not put
   * away. `text` is empty when the browser no longer has the words.
   */
  arrivedReply: z.object({ text: z.string().max(50_000), at: z.string().datetime() }).optional(),
});

export { LATER_ACTIVITY_CODE } from './later-activity.js';

export type CardReplyRequest = z.output<typeof cardReplyRequestSchema>;
export type CardAnswerRequest = z.output<typeof cardAnswerRequestSchema>;
export type CardApprovalRequest = z.output<typeof cardApprovalRequestSchema>;
export type CardSignInRequest = z.output<typeof cardSignInRequestSchema>;
export type CardDecideRequest = z.output<typeof cardDecideRequestSchema>;
export type TakeDefaultRequest = z.output<typeof takeDefaultRequestSchema>;
export type CardStatusRequest = z.output<typeof cardStatusRequestSchema>;
export type BatchCardStatusRequest = z.output<typeof batchCardStatusRequestSchema>;
export type BatchCardRestoreRequest = z.output<typeof batchCardRestoreRequestSchema>;
export type CardPriorityRequest = z.output<typeof cardPriorityRequestSchema>;
export type CommsActionRequest = z.output<typeof commsActionRequestSchema>;
