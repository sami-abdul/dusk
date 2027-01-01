import crypto from 'node:crypto';
import { T3_ASKS } from './t3-host/adapter.js';
import { ANOTHER_ON_ITS_WAY, NO_WORD } from './t3-host/answer-request.js';
import { ASKS_ANEW } from './t3-host/answer-sign-in.js';
import { APPROVAL_ANSWERED, approvalOf, changedWords, type KeptApproval } from './t3-host/approvals.js';
import { lastSaid, REWORDED } from './t3-host/asks.js';
import { scoped, whyClosed } from './t3-host/linked-cards.js';
import { closedByThread, linkedSource, type LinkedSource } from './t3-host/linked-source.js';
import { canStart, refusalOf, type NewThread } from './t3-host/new-thread.js';
import { unread, type T3ProviderLimits } from './t3-host/provider-limits.js';
import { asksTheSame, choicesFor, choseTheSame, howItEnded, maskIn, questionOf, told, type KeptQuestion } from './t3-host/questions.js';
import { askOfReply, forAsk, isSameReply, replyIds, startIds, type ReplyIds } from './t3-host/reply-ids.js';
import { HostError, NoLongerAsked, textHash, threadId as t3Id, UnknownOutcome } from './t3-host/types.js';
import { withTypedAnswers } from './answers/numbered.js';
import { AnswerReader, closedByWords, isClosedByWords, type WordsOnTheirWay } from './answers/reader.js';
import { answerPrompt, answerSchema, answerValidator, type ReadAnswer } from './answers/question.js';
import { allItems, laidOn, whatSays } from './asks/laid.js';
import { goneFrom, rowNow, withAnswersAsSeen } from './asks/as-seen.js';
import { withReading } from './asks/on-card.js';
import { personTimeZone } from './person-time.js';
import { ANSWER_SCHEMA, answerValidator as askValidator, asWritten, type ThreadMessage } from './asks/question.js';
import { endingSchema, endingValidator, type ReadEnding } from './asks/endings.js';
import { asksForAccessBefore } from './asks/reading.js';
import { settlementSchema, settlementValidator } from './asks/settlement.js';
import { AskReader, type ReadAskWithPlan } from './asks/reader.js';
import { taskPlaces } from './look/tasks/index.js';
import { threadAt } from './contexts/grouping.js';
import { agreedPlaces, type PlacesFor } from './look/places.js';
import { chatPlaces, whoseIs } from './look/chats/index.js';
import { linkedThread } from './look/linked-thread.js';
import { localThread } from './look/local-thread.js';
import type { LookDeps } from './look/looker.js';
import { stepSchema, stepValidator } from './look/question.js';
import { threadPlace, type ThreadSource } from './look/thread.js';
import { PlanAtOnce, type NotAsked } from './services/ask-at-once.js';
import { InsideT3, type InsideT3Deps } from './inside-t3/index.js';
import { commandOf as insideT3Command } from './inside-t3/command.js';
import { registerInsideT3Routes } from './inside-t3/routes.js';
import { registerEnvironmentRoutes } from './t3-host/routes.js';
import { SIGN_IN_ANSWERS } from './t3-host/sign-ins.js';
import type { ThreadRead } from './t3-host/thread-read.js';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { canCheckAgain, isHostAlert, onlyClosesByItself } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import { isMessageCard, takesRequest } from '@dusk/shared/card-requests';
import { askTextHash, matchesDraftBodyHash, normalizeDraftReceiptBodyHash, shownNumber } from '@dusk/shared/decisions';
import { DRAFT_BLOCK, draftIdsOf, READ_DRAFT_PREFIX } from '@dusk/shared/drafts';
import type { DraftCheckAnswer } from '@dusk/shared/later-activity';
import { groupOf } from '@dusk/shared/groups';
import { isCut } from '@dusk/shared/long-text';
import { isOnItsWay } from '@dusk/shared/sorting';
import { answersFor, answersMark, readQuestions, type T3Answers, type T3Drafts, type ToldAnswer } from '@dusk/shared/t3-asks';
import { signInOf } from '@dusk/shared/t3-sign-ins';
import { consentFor, KEEP_NOTHING_HEADER, T3_WINDOW, type ReplyFailure } from '@dusk/shared/types';
import {
  batchCardRestoreRequestSchema,
  batchCardStatusRequestSchema,
  cardAnswerRequestSchema,
  cardApprovalRequestSchema,
  cardDecideRequestSchema,
  cardPriorityRequestSchema,
  cardReplyRequestSchema,
  cardSignInRequestSchema,
  cardStatusRequestSchema,
  commsActionRequestSchema,
  environmentIdSchema,
  finishedReplyRequestSchema,
  flowAnswerRequestSchema,
  LATER_ACTIVITY_CODE,
  MAX_CARD_ID_LENGTH,
  takeDefaultRequestSchema,
  closeQuestionsRequestSchema,
  undoMoveRequestSchema,
  type CardExpectations,
} from '@dusk/shared/schemas';
import { maintenanceExamples } from '@dusk/shared/maintenance-examples';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError, z } from 'zod';
import {
  configureT3Thread,
  dispatchToT3Thread,
  isValidProjectId,
  isValidProviderOrModel,
  isValidT3Options,
  isValidThreadId,
  parseStartedThreadOutput,
  settleT3Thread,
  startT3Thread,
  type T3Dispatch,
} from './actions/t3-dispatch.js';
import { createHostAdapters, VoiceUnavailableError, type VoiceServiceOptions } from './adapters/index.js';
import type { MacOs } from './adapters/macos.js';
import { isFlowCard } from '@dusk/shared/flow';
import { answerInFlow, canMove, watchFlowCards } from './flow/cards.js';
import { createFlowAnswers, NOT_TAKEN, UNCERTAIN, type Delivery, type FlowDelivery } from './flow/answers.js';
import { FlowFile } from './adapters/flow.js';
import { createWhatsAppMacAdapter, type WhatsAppMacOptions } from './adapters/whatsapp-mac.js';
import { CLOSE_LIMIT_MS, createRestarter, registerRestartRoutes, type RestartProcess } from './restart.js';
import { WhatsAppIntake } from './whatsapp/intake.js';
import { registerWhatsAppRoutes } from './whatsapp/routes.js';
import { localHistoryState, stopReaders, t3HistoryAvailable } from './adapters/t3-history.js';
import { t3AppInstalled, t3InstallState, t3StartLine, withoutT3 } from './adapters/t3-install.js';
import {
  DISPATCH_MATCH_MS,
  checkLiveT3ThreadAskState,
  checkThreadExclusionStatus,
  draftsOf,
  t3DraftCheck,
  type DispatchedReplyRecord,
  extractDraftBlocks,
  findOwnT3Message,
  getT3DbChangeSignature,
  getThreadSingleMessage,
  getThreadTimelineMessages,
  getThreadTimelineMessagesWithMeta, messagesForReading,
  hashReplyText,
  isAuthFollowUp,
  isExplicitAuthCompletion,
  isGeneralFollowUp,
  isMessageId,
  latestAssistantAt,
  lookupActiveT3Project,
  markOperatorMessages,
  parseClosingBlock,
  runT3Sql,
  tellUnread,
} from './collectors/t3.js';
import { asksInPassing } from './collectors/reports.js';
import {
  computeQuestionsHash,
  isValidRuntimeRequestId,
  lookupT3RuntimeRequest,
  matchesPendingQuestion,
  normalizeRuntimeQuestions,
} from './collectors/t3-runtime-requests.js';
import { hasMaskedLink, matchesCleanedMaskedText, restoreTimelineLinks, stripMaskedMarkdownLinks } from './collectors/t3-sign-in-links.js';
import { inOrder } from './t3-host/conversation.js';
import { isShown } from './shown-text.js';
import { unsortable } from './collectors/signed-in-trackers.js';
import { draftNames, hasWords, type DraftCheck } from './collectors/thread-drafts.js';
import { mutateLinearIssue, mutatePlaneIssue } from './collectors/trackers.js';
import { applyStartingWorkspaces, fallbackWorkspaceId, STARTING_WORKSPACES_KEY, isExcludedThreadTitle, loadConfig, matchWorkspace, t3ProfileOnDisk, t3ProfileProblem } from './config.js';
import { registerTrackerWorkstreamsRoutes } from './workstreams/routes.js';
import { pickedSorter } from './workstreams/found/ask-plan.js';
import { Finished } from './workstreams/finished/finished.js';
import { registerWorkMessagesRoutes } from './workstreams/messages/routes.js';
import { WorkMessages } from './workstreams/messages/service.js';
import { registerFoundWorkstreamsRoutes } from './workstreams/found/routes.js';
import { FoundWorkstreams } from './workstreams/found/service.js';
import { workSource } from './workstreams/found/source.js';
import { CACHE_MS as WORKSTREAMS_REFRESH_MS, type TrackerDependencies } from './workstreams/service.js';
import { databaseHeldTables, type DraftNote, normalizeCommsChannel, Store } from './db.js';
import { keepTasks } from './due-cards.js';
import { readableText } from './long-texts.js';
import { showNewestPutAway } from './services/asked-again.js';
import { AutomationService, automationSettingsPatch, isAutomationTask, PickProfileChangedError, touchesPlan } from './services/automation.js';
import { askVersions, carryAlong, tidyingProblem } from './services/automation-llm.js';
import { isImplicitReferenceApproval, ownDefault } from './services/decision-policy.js';
import { effortChoice, listTidyingPlans, MaintenancePlanner, roomsIn } from './services/maintenance-plans.js';
import {
  extractDecisionProgress,
  extractValidAnsweredDecisions,
  hashDecisionItem,
  mergeDecisionProgress,
  isPressedAfter,
  type NamedAnswer,
  staleDecisionError,
  validateAndComposeDecisions,
  withOlderLabels,
} from './services/decisions.js';
import {
  extractAttachmentThreadIdCandidate,
  openSafeMediaFile,
  pruneExpiredUploads,
  resolveUploadedAttachmentPath,
  saveUploadedFile,
  UPLOAD_RETENTION_DAYS,
} from './services/media.js';
import { answerFor, askerStillIn } from './access/asker.js';
import { OwnAddress } from './access/own-address.js';
import { sameText } from './access/phone-code.js';
import { registerAccessRoutes } from './access/routes.js';
import { SignIns } from './access/sign-ins.js';
import { isHere } from './access/where-from.js';
import { WrongTries } from './access/wrong-tries.js';
import { alwaysHides, cardCount, dayWords, planWords, pressed, sentFrom, youAsked } from './activity.js';
import { OwnDevices, type LetInAs } from './own-devices.js';
import {
  askAnswered, draftNote, namedReply, namesItsAsk, needsReplyContext, quotesOf, withoutReplyContext, withReplyContext,
} from './services/reply-context.js';
import { PRIORITY_RANK, ruleTargets } from './services/preferences.js';
import { MaintenanceAgent } from './maintenance/agent.js';
import { CardsHand } from './maintenance/cards.js';
import type { Hand } from './maintenance/hand.js';
import { isNamedIn } from './person-words.js';
import { ItselfHand } from './maintenance/itself.js';
import { maintenancePlan } from './maintenance/plan.js';
import { readingSchema, readingValidator, type Reading } from './maintenance/question.js';
import { Remembered } from './maintenance/remembered.js';
import { registerMaintenanceRoutes } from './maintenance/routes.js';
import { ToolAgents } from './maintenance/tool-agents.js';
import { WorkstreamsHand } from './workstreams/found/hand.js';
import { CardOrders, type KeptOrder } from './requests/orders.js';
import { CardRequests, HIDDEN_CARD, TASKS_CHANGED, type Refused } from './requests/service.js';
import type { KeptRequest } from './requests/store.js';
import {
  machineCatalog,
  ProviderCatalogService,
  t3SettingsUnread,
  type ProviderCatalogEntry,
  validateOptionsAgainstCatalog,
} from './services/provider-catalog.js';
import { readEnvValue, readTrackerFileKey } from './collectors/tracker-credentials.js';
import {
  applyPersonZone,
  maintenanceToAutomationPatch,
  OnboardingAwarePushService,
  OnboardingScanner,
  OnboardingStore,
  registerOnboardingRoutes,
} from './onboarding/index.js';
import { inspectT3Result, pendingRequestIdentity, T3McpClient, type T3McpTransport } from './services/t3-mcp.js';
import { sortingPlan, watchSorter } from './services/sorting-plan.js';
import { VoiceBusyError, VoiceService } from './services/voice.js';
import { LivePages } from './live-pages.js';
import { KnownPulls } from './pulls/known-pulls.js';
import { PullStore } from './pulls/store.js';
import {
  createConnectorRuntime,
  oauthCorrelationCookieName,
  registerConnectorRoutes,
  type CreateConnectorRuntimeOptions,
} from './connectors/index.js';
import { registerSignInRoutes, SIGN_IN_OPEN_ROUTE, SIGN_IN_RETURN_ROUTE } from './connectors/sign-in/index.js';
import {
  createLinkedAccountsProvider, linkedItemWorkspace, ToolReads, type LinkedAccountsOptions, type LinkedAccountsProvider,
} from './linked-accounts/index.js';
import { createOutgoingReplies } from './linked-accounts/outgoing.js';
import { createReplyDelivery } from './linked-accounts/reply.js';
import { DATA_DIR, forgetRunning, localUrl, noteRunning, startParent, StartProblem } from './start-checks.js';
import { SyncEngine } from './sync.js';
import { askedWords, isGitName, quotedAsk, type AboutResponse } from '@dusk/shared';
import type {
  AuditEntry, CardStateSnapshot, CardStatus, CommsItem, HealthResponse, InboxCard, NeedsOperatorItem, PlanChoice, PreferenceRule, Priority, RuntimeConfig,
  ThreadMessageItem, WorkstreamSource,
} from './types.js';
import { registerAlertRoutes } from './alert-routes.js';
import { commandOf, folderOf, isBeingUpdated, readBuildId, readVersion } from './build-info.js';
import { LinkedWork } from './comms/linked-work.js';
import { WhoIsMe } from './comms/me.js';
import { findDraftForMessage } from './comms/message-for-person.js';
import { namesOf } from './comms/own-messages.js';
import { registerCommsPeopleRoutes, registerMyNamesRoute } from './comms/routes.js';
import { CommsSummaries } from './comms/summaries.js';
import { CommsTurns, type CommsTurnsDeps } from './comms/turns.js';
import { compressAnswers } from './compress-answers.js';
import { registerContextRoutes } from './contexts/routes.js';
import type { GroupSources } from './contexts/grouping.js';
import { cardsForView, ContextService, isHidden, listContexts } from './contexts/service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MAX_SSE_CLIENTS = 20;
/** The longest a press on "Check again" waits for its answer. */
const CHECK_WAIT_MS = 20_000;
const FAST_T3_WATCH_INTERVAL_MS = 2500;
const modelOptions = z.custom<Record<string, string>>(isValidT3Options, 'Invalid model options').optional();

function matchesCardExpectations(card: InboxCard, expected: CardExpectations): boolean {
  return (expected.expectedStatus === undefined || card.status === expected.expectedStatus) &&
    (expected.expectedUpdatedAt === undefined || card.updatedAt === expected.expectedUpdatedAt) &&
    (expected.expectedAskMessageId === undefined || (card.askMessageId ?? null) === expected.expectedAskMessageId);
}

/** Whether the history reader filed this card for a question or an approval that T3 itself waits on. */
function isAnsweredInPlace(card: InboxCard): boolean {
  const request = card.metadata.t3RuntimeRequest as Record<string, unknown> | undefined;
  return ['user_input_request', 'approval_request'].includes(String(request?.type ?? request?.kind));
}

/** What a page from before an update gets when it answers T3 as pages did then. */
const olderPage = {
  error: 'This has a form of its own now. Nothing was sent. Load this page again to answer it.', dispatchFailedBeforeDelivery: true,
};

const hashesOf = (items: readonly Parameters<typeof hashDecisionItem>[0][]): string[] => items.map((item) => hashDecisionItem(item));
/** With what only a plan found, as everywhere where an answer names its item by its place. */
const cardItemsMatch = (card: InboxCard, hashes: readonly string[]): boolean => isDeepStrictEqual(hashesOf(allItems(card)), hashes);

/**
 * Whether an answer to the default of these items is for the one the person saw. The words of a default that names no
 * step are not in `hashDecisionItem`, by which older answers are kept.
 */
const sameOwnDefaults = (now: readonly NeedsOperatorItem[], seen: readonly NeedsOperatorItem[], taken: readonly number[]): boolean =>
  taken.every((index) => now[index] && ownDefault(now[index])?.text === ownDefault(seen[index])?.text);

export { isAuthFollowUp } from './collectors/t3.js';

function directActionType(part: Record<string, unknown>): 'secret_request' | 'approval_request' | null {
  for (const key of ['type', 'kind', 'requestType', 'requestKind']) {
    const type = String(part[key] ?? '').trim().toLowerCase();
    if (type === 'secret_request' || type === 'secret') return 'secret_request';
    if (['approval_request', 'approval', 'permission_request', 'permission'].includes(type)) return 'approval_request';
  }
  return null;
}

const LIST_ENVELOPE_OK_STATUSES = new Set(['ok', 'success', 'waiting', 'pending', 'in_progress']);
const LIST_REQUEST_WAITING_STATUSES = new Set(['waiting', 'pending', 'in_progress']);

function isStrictValidQuestions(questions: unknown): questions is unknown[] {
  if (!Array.isArray(questions) || questions.length === 0) return false;
  for (const entry of questions) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    const q = item.question ?? item.prompt ?? item.title;
    if (typeof q !== 'string' || !q.trim()) return false;
    if ('multiSelect' in item && item.multiSelect !== undefined && typeof item.multiSelect !== 'boolean') {
      return false;
    }
    if (
      'is_multi_select' in item &&
      item.is_multi_select !== undefined &&
      typeof item.is_multi_select !== 'boolean'
    ) {
      return false;
    }
    if ('options' in item && item.options !== undefined) {
      if (!Array.isArray(item.options)) return false;
      for (const opt of item.options) {
        if (typeof opt === 'string') {
          if (!opt.trim()) return false;
        } else if (opt && typeof opt === 'object' && !Array.isArray(opt)) {
          const o = opt as Record<string, unknown>;
          if ('label' in o && o.label !== undefined && (typeof o.label !== 'string' || !o.label.trim())) {
            return false;
          }
          if ('value' in o && o.value !== undefined && (typeof o.value !== 'string' || !o.value.trim())) {
            return false;
          }
          const lbl = o.label ?? o.value;
          if (typeof lbl !== 'string' || !lbl.trim()) return false;
          if ('description' in o && o.description !== undefined && typeof o.description !== 'string') {
            return false;
          }
        } else {
          return false;
        }
      }
    }
  }
  return normalizeRuntimeQuestions(questions).length === questions.length;
}

function listedRequestState(
  result: unknown, threadId: string, requestId: string, turnItemId: string | undefined, questionsHash: string
): 'absent' | 'pending' | 'unknown' {
  const { failed, malformed } = inspectT3Result(result);
  if (failed || malformed) return 'unknown';

  const expectedHash = questionsHash.toLowerCase();
  let listed: boolean | undefined;
  let referenced = false;

  const queue: { value: unknown; ownerRequestId: string | null }[] = [{ value: result, ownerRequestId: null }];
  while (queue.length > 0) {
    const frame = queue.shift()!;
    const { value } = frame;
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (entry && typeof entry === 'object') {
          queue.push({ value: entry, ownerRequestId: frame.ownerRequestId });
        }
      }
      continue;
    }
    if (!value || typeof value !== 'object') continue;
    const part = value as Record<string, unknown>;
    const ownRequestId = typeof part.requestId === 'string' && part.requestId ? part.requestId : null;
    const ownerRequestId = ownRequestId ?? frame.ownerRequestId;
    const isTarget = ownerRequestId === requestId;
    const isOtherRequest = ownerRequestId !== null && ownerRequestId !== requestId;

    if ('threadId' in part && part.threadId !== threadId) return 'unknown';
    if ('questions' in part && !isStrictValidQuestions(part.questions)) return 'unknown';

    if ('status' in part && !isOtherRequest) {
      const rawStatus = typeof part.status === 'string' ? part.status.trim().toLowerCase() : '';
      if (isTarget) {
        if (!LIST_REQUEST_WAITING_STATUSES.has(rawStatus)) return 'unknown';
      } else if (!LIST_ENVELOPE_OK_STATUSES.has(rawStatus)) {
        return 'unknown';
      }
    }

    if (isTarget) {
      referenced = true;
      if (
        directActionType(part) ||
        (turnItemId && 'turnItemId' in part && part.turnItemId !== turnItemId) ||
        ('questionsHash' in part &&
          (typeof part.questionsHash !== 'string' || part.questionsHash.toLowerCase() !== expectedHash)) ||
        ('questions' in part &&
          computeQuestionsHash(normalizeRuntimeQuestions(part.questions)) !== expectedHash) ||
        ('payload' in part &&
          (!part.payload || typeof part.payload !== 'object' || Array.isArray(part.payload) ||
            Object.keys(part.payload as Record<string, unknown>).length === 0))
      ) {
        return 'unknown';
      }
    } else if (!isOtherRequest) {
      if (
        ('turnItemId' in part && (turnItemId ? part.turnItemId === turnItemId : !ownRequestId)) ||
        ('questionsHash' in part &&
          (typeof part.questionsHash !== 'string' || part.questionsHash.toLowerCase() !== expectedHash)) ||
        ('questions' in part &&
          computeQuestionsHash(normalizeRuntimeQuestions(part.questions)) !== expectedHash)
      ) {
        return 'unknown';
      }
    }

    for (const key of ['requestIds', 'items', 'requests']) {
      if (!(key in part)) continue;
      const items = part[key];
      if (!Array.isArray(items)) return 'unknown';
      let contains = false;
      for (const item of items) {
        const id = key === 'requestIds' ? item : (item as Record<string, unknown> | null)?.requestId;
        const turnFallback = key === 'requestIds' ? undefined : (item as Record<string, unknown> | null)?.turnItemId;
        if (!isValidRuntimeRequestId(id ?? turnFallback)) return 'unknown';
        if (id === requestId) contains = true;
      }
      // Structured and text representations must agree before either outcome is safe.
      if (listed !== undefined && listed !== contains) return 'unknown';
      listed = contains;
    }

    for (const [key, child] of Object.entries(part)) {
      if (key === 'questions' || key === 'options' || key === 'requestIds') continue;
      if (key === 'content') {
        if (!Array.isArray(child)) return 'unknown';
        for (const block of child) {
          if (!block || typeof block !== 'object') return 'unknown';
          const text = (block as Record<string, unknown>).text;
          if (typeof text !== 'string') return 'unknown';
          try {
            const parsed: unknown = JSON.parse(text);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              queue.push({ value: parsed, ownerRequestId });
            }
          } catch {
            // inspectT3Result already handled malformed text payloads
          }
        }
        continue;
      }
      if (child && typeof child === 'object') {
        const childOwner = Array.isArray(child) && (key === 'items' || key === 'requests') ? null : ownerRequestId;
        queue.push({ value: child, ownerRequestId: childOwner });
      }
    }
  }

  if (listed) return 'pending';
  return listed === false && !referenced ? 'absent' : 'unknown';
}

function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

function extractHostnameFromHostHeader(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return null;
  // IPv6 literal like [::1]:8470
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    if (end <= 1) return null;
    return trimmed.slice(1, end);
  }
  const colonIdx = trimmed.indexOf(':');
  return colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = val;
  }
  return out;
}

/**
 * The routes that answer without the access token, by method and registered pattern. The check in
 * front of the API compares them with the route the server matched, so a request can only ever run a
 * route it was let through to, and a route added later needs the token.
 */
const OPEN_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/health',
  'HEAD /api/health',
  // Takes a phone's one-time code or the access token, and limits wrong ones. Its answer names neither.
  'POST /api/auth/session',
  // A browser opens these two by itself: from an app on a phone, whose browser holds no session, and
  // on the way back from a company's page, which sends none. Each checks a secret of its own.
  `GET ${SIGN_IN_OPEN_ROUTE}`,
  `GET ${SIGN_IN_RETURN_ROUTE}`,
]);
const OAUTH_CALLBACK_ROUTE = '/api/connectors/:id/oauth/callback';
/** A browser shows an answer with these in no frame of another page, unless its policy names that page, and loads it there as no picture or script. */
const NOT_FOR_OTHER_PAGES = { 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin' };

declare module 'fastify' {
  interface FastifyRequest {
    /** Who the check in front of the API let in. Null on a route that is open to everybody. */
    letInAs: LetInAs | null;
  }
}

/** Whether a browser brings the cookie that the access token opened before there were sign-ins. It opens nothing now. */
function bringsOldCookie(cookieHeader: string | undefined, apiToken: string): boolean {
  const old = crypto.createHmac('sha256', apiToken).update('command-inbox-session-v1').digest('hex');
  return sameText(parseCookieHeader(cookieHeader).command_inbox_session ?? '', old);
}

function extractDispatchedMessageId(stdout: string): string | null {
  if (!stdout) return null;
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    const direct = parsed.messageId ?? parsed.message_id;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    const msg = parsed.message as Record<string, unknown> | undefined;
    if (msg && typeof msg.id === 'string' && msg.id.trim()) return msg.id.trim();
  } catch {
    // non-JSON output
  }
  return null;
}

/** Says which messages on a page the person sent from here. Calls `missing` when earlier ones it needs cannot be read. */
async function attributeTimelinePage(
  config: RuntimeConfig, threadId: string, page: ThreadMessageItem[], limit: number, receipts: DispatchedReplyRecord[],
  missing: () => void
): Promise<ThreadMessageItem[]> {
  if (!receipts.length || page.length < limit) return markOperatorMessages(page, receipts);
  const exactIds = new Set(receipts.map((r) => r.messageId).filter(Boolean));
  const hashes = new Set(page.filter((m) => m.role === 'user' && m.createdBy === 'agent' && !exactIds.has(m.id))
    .map((m) => hashReplyText(m.text)));
  const firstMs = Date.parse(page[0].createdAt);
  const lastMs = Date.parse(page.at(-1)!.createdAt);

  // Include earlier messages from every overlapping match window, so a legacy
  // receipt spent on a preceding page cannot claim the first echo on this one.
  // These bounds mirror matchDispatchedReplies. The store orders receipts oldest first.
  let floor = Infinity;
  for (let i = receipts.length - 1; i >= 0; i--) {
    const r = receipts[i];
    if (r.messageId || !hashes.has(r.messageHash)) continue;
    const from = r.createdAtMs;
    const to = r.draftId ? Infinity : r.createdAtMs + DISPATCH_MATCH_MS;
    if (from <= lastMs && to >= Math.min(firstMs, floor)) floor = Math.min(floor, from);
  }

  const history = [...page];
  while (Date.parse(history[0].createdAt) >= floor) {
    const { createdAt, id } = history[0];
    const batch = await getThreadTimelineMessagesWithMeta(config, threadId, 40, createdAt, id);
    if (!batch || batch.partial) missing();
    if (!batch || batch.messages.some((m) => m.id === id)) {
      // An incomplete window still permits exact-ID attribution.
      return markOperatorMessages(page, receipts.filter((r) => r.messageId));
    }
    history.unshift(...batch.messages);
    if (batch.messages.length < 40) break;
  }
  return markOperatorMessages(history, receipts).slice(-page.length);
}

/** Labels held messages that waited before this page by their written time, merging overlapping receipt windows so each is walked once. */
async function attributeHeldMessages(
  config: RuntimeConfig, threadId: string, held: ThreadMessageItem[], receipts: DispatchedReplyRecord[],
  missing: () => void
): Promise<ThreadMessageItem[]> {
  if (!receipts.length || !held.length) return held;
  const exactReceipts = receipts.filter((r) => r.messageId);
  const exactIds = new Set(exactReceipts.map((r) => r.messageId!));
  const legacyReceipts = receipts.filter((r) => !r.messageId);
  const resolved = new Map<string, ThreadMessageItem>();
  const pending: { item: ThreadMessageItem; ms: number; floor: number }[] = [];

  for (const item of held) {
    if (item.role !== 'user' || item.createdBy !== 'agent' || exactIds.has(item.id) || !legacyReceipts.length) {
      resolved.set(item.id, markOperatorMessages([item], exactReceipts)[0]);
      continue;
    }
    const ms = Date.parse(item.createdAt);
    const hash = hashReplyText(item.text);
    if (!Number.isFinite(ms)) {
      resolved.set(item.id, item);
      continue;
    }
    let floor = Infinity;
    for (let i = legacyReceipts.length - 1; i >= 0; i--) {
      const r = legacyReceipts[i];
      if (r.messageHash !== hash) continue;
      const from = r.createdAtMs;
      const to = r.draftId ? Infinity : r.createdAtMs + DISPATCH_MATCH_MS;
      if (from <= ms && to >= Math.min(ms, floor)) floor = Math.min(floor, from);
    }
    if (!Number.isFinite(floor)) {
      resolved.set(item.id, item);
      continue;
    }
    pending.push({ item, ms, floor });
  }

  if (pending.length) {
    // Walk newest-first so nearby echoes reuse already-fetched 40-row history batches even when their
    // individual receipt windows do not overlap, then match non-failed segments in written order.
    pending.sort((a, b) => inOrder(b.item, a.item));
    const segments: { history: ThreadMessageItem[]; items: ThreadMessageItem[]; failed: boolean; reachedStart: boolean }[] = [];
    for (const entry of pending) {
      let seg = segments.at(-1);
      if (!seg || seg.failed || inOrder(entry.item, seg.history[0]) < 0) {
        seg = { history: [entry.item], items: [entry.item], failed: false, reachedStart: false };
        segments.push(seg);
      } else {
        seg.items.push(entry.item);
      }
      while (!seg.failed && !seg.reachedStart && Date.parse(seg.history[0].createdAt) >= entry.floor) {
        const { createdAt, id } = seg.history[0];
        const batch = await getThreadTimelineMessagesWithMeta(config, threadId, 40, createdAt, id);
        if (!batch || batch.partial) missing();
        if (!batch || batch.messages.some((m) => m.id === id)) {
          seg.failed = true;
          break;
        }
        seg.history.unshift(...batch.messages);
        if (batch.messages.length < 40) seg.reachedStart = true;
      }
    }
    const orderedSegments = segments.reverse();
    const okHistory: ThreadMessageItem[] = [];
    const seen = new Set<string>();
    for (const seg of orderedSegments) {
      if (seg.failed) continue;
      for (const m of seg.history) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          okHistory.push(m);
        }
      }
    }
    okHistory.sort(inOrder);
    const byId = new Map(markOperatorMessages(okHistory, receipts).map((m) => [m.id, m]));
    for (const seg of orderedSegments) {
      if (seg.failed) {
        for (const item of seg.items) resolved.set(item.id, markOperatorMessages([item], exactReceipts)[0]);
        continue;
      }
      for (const item of seg.items) {
        const matched = byId.get(item.id);
        resolved.set(
          item.id,
          matched
            ? {
                ...item,
                ...(matched.sentByOperator ? { sentByOperator: true } : {}),
                ...(matched.dispatchedCardId !== undefined ? { dispatchedCardId: matched.dispatchedCardId } : {}),
                ...(matched.dispatchedAskMessageId !== undefined ? { dispatchedAskMessageId: matched.dispatchedAskMessageId } : {}),
                ...(matched.dispatchedRequestId !== undefined ? { dispatchedRequestId: matched.dispatchedRequestId } : {}),
              }
            : markOperatorMessages([item], exactReceipts)[0]
        );
      }
    }
  }

  return held.map((item) => resolved.get(item.id) ?? item);
}

class ClientRequestStorageError extends Error {}

function clientRequestKey(clientRequestId: string | undefined, ...scope: string[]): string | null {
  if (!clientRequestId) return null;
  // Escape delimiters in the scope. Client IDs can contain arbitrary punctuation.
  return [...scope.map(encodeURIComponent), clientRequestId].join(':');
}

function cardDraft({ metadata }: InboxCard) {
  const { draftId, commsId, draftContact, recipient, contact, draftChannel, draftBody, draftText } = metadata;
  return {
    id: typeof draftId === 'string' && draftId ? draftId : typeof commsId === 'string' && commsId ? commsId : null,
    contact: typeof draftContact === 'string' ? draftContact : typeof recipient === 'string' ? recipient :
      typeof contact === 'string' ? contact : null,
    channel: typeof draftChannel === 'string' ? draftChannel : null,
    body: typeof draftBody === 'string' ? draftBody : typeof draftText === 'string' ? draftText : null,
  };
}

const isClosed = (status: InboxCard['status']) => status === 'done' || status === 'hidden';
/** Whether a plan closed the card because nothing on it waits any more, after all that was written since. */
const isClosedByReading = (card: InboxCard) => card.status === 'done' && card.metadata.closedByReading !== undefined;
/** Whether a plan closed the card, by the person's own words or by all that was written since. Who is at it can go on all the same. */
const isClosedByPlan = (card: InboxCard) => isClosedByWords(card) || isClosedByReading(card);
/** The tab that lists a card, as the page names it. */
const CARD_TAB: Record<InboxCard['status'], string> = { open: 'Open', snoozed: 'Later', done: 'Closed', hidden: 'Closed' };

function draftContactKey(contact: string | null) {
  return contact?.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') ?? null;
}

function draftChannelKey(channel: string | null) {
  return channel === null ? null : normalizeCommsChannel(channel).toLowerCase();
}

function matchesDraftRecipient(
  draft: { contact: string | null; channel: string | null },
  expectedContact?: string | null, expectedChannel?: string | null
): boolean {
  return (expectedContact === undefined || draftContactKey(draft.contact) === draftContactKey(expectedContact)) &&
    (expectedChannel === undefined || draftChannelKey(draft.channel) === draftChannelKey(expectedChannel));
}

/** When a reply went out by the browser's clock: not before the message it answers, and not in the future. */
const replySentAt = (at: string, item: CommsItem) =>
  new Date(Math.min(Date.now(), Math.max(Date.parse(at), Date.parse(item.lastInboundAt ?? '') || 0))).toISOString();

/**
 * What a person reads when T3's own tool takes no answer from this computer, such as for a thread with full access.
 * `onlyReads`: this device is connected, but not to answer.
 */
const onlyInT3 = (onlyReads: boolean) =>
  `T3 takes no answer to this from here. Answer it in T3, or ${onlyReads ? 'allow answers' : 'connect this device'} in Machines.`;
/** What a person reads when T3 on this computer is off or slow, before anything went out. */
const T3_SILENT = 'T3 does not answer right now, so nothing was sent. Try again in a moment, or answer in T3.';
/** What a person reads when T3 on this computer does not accept the sign-in that its own command gave. */
const T3_REFUSES = 'T3 did not let this device in, so nothing was sent. Connect it in Machines, or answer in T3.';

const uncertainConfirm = {
  error:
    'Previous T3 confirmation for this draft had an uncertain outcome. Check the thread, then use Retry T3 confirmation if the agent was not notified.',
  uncertainConfirmation: true,
};

const changedDraft = {
  error: 'This draft recipient, channel, or content changed. Review the latest version before confirming.',
  dispatchFailedBeforeDelivery: true,
};

const cutDraft = {
  error: 'Only the beginning of this draft is here, because its message is very long. Nothing was sent to T3. Open the thread in T3 to read all of it.',
  dispatchFailedBeforeDelivery: true,
};

function buildCardConfirmReceiptKeys(
  card: InboxCard,
  requestKey: string | null,
  includeLegacyContentKey: boolean
): string[] {
  const keys: string[] = [];
  if (requestKey) keys.push(`req:${requestKey}`);
  const { id: draftId, contact, channel } = cardDraft(card);
  const draftBody =
    typeof card.metadata.draftBody === 'string' && card.metadata.draftBody.trim()
      ? card.metadata.draftBody
      : typeof card.metadata.draftText === 'string' && card.metadata.draftText.trim()
        ? card.metadata.draftText
        : null;
  const bodyHash = draftBody ? normalizeDraftReceiptBodyHash(draftBody) : null;
  const contactKey = draftContactKey(contact);
  const channelKey = channel && draftChannelKey(channel);

  if (draftId) {
    // Cards with an explicit draftId scope receipts strictly to that draftId (and exact source ask)
    // so two separate asks with identical draft bodies never share a receipt.
    keys.push(bodyHash ? `draft-id:${draftId}::${bodyHash}` : `draft-id:${draftId}::ask:${card.askMessageId ?? 'none'}`);
    if (card.threadId && contactKey && channelKey && bodyHash && card.askMessageId) {
      keys.push(`draft-src:${card.threadId}::${contactKey}::${channelKey}::${card.askMessageId}::${bodyHash}`);
    }
  } else if (card.threadId && contactKey && channelKey && bodyHash) {
    // Legacy card without draftId: when askMessageId is present, ALWAYS emit the source-scoped
    // draft-src key so it pairs cleanly with any Comms draft carrying matching sourceMessageId.
    // Emit legacy-draft-content ONLY when there is an unscoped Comms item (sourceMessageId == null)
    // or the card itself has no askMessageId.
    if (card.askMessageId) {
      keys.push(`draft-src:${card.threadId}::${contactKey}::${channelKey}::${card.askMessageId}::${bodyHash}`);
      if (includeLegacyContentKey) {
        keys.push(`legacy-draft-content:${card.threadId}::${contactKey}::${channelKey}::${bodyHash}`);
      }
    } else {
      keys.push(`legacy-draft-content:${card.threadId}::${contactKey}::${channelKey}::${bodyHash}`);
    }
  } else {
    keys.push(`card-confirm:${card.id}::${card.askMessageId ?? 'none'}`);
  }
  return keys;
}

function buildCommsConfirmReceiptKeys(
  item: CommsItem,
  requestKey: string | null,
  includeLegacyContentKey: boolean
): string[] {
  const keys: string[] = [];
  if (requestKey) keys.push(`req:${requestKey}`);
  const bodyHash = normalizeDraftReceiptBodyHash(item.fullText);
  keys.push(`draft-id:${item.id}::${bodyHash}`);
  const contactKey = item.contact.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  const channelKey = normalizeCommsChannel(item.channel).toLowerCase();
  if (item.threadId && contactKey && channelKey) {
    if (item.sourceMessageId) {
      keys.push(`draft-src:${item.threadId}::${contactKey}::${channelKey}::${item.sourceMessageId}::${bodyHash}`);
    } else if (includeLegacyContentKey) {
      keys.push(`legacy-draft-content:${item.threadId}::${contactKey}::${channelKey}::${bodyHash}`);
    }
  }
  return keys;
}

/** The longest a setup preview waits for a machine paired a moment ago to send its first thread list. */
const MACHINE_SETTLE_MS = 4_000;
/** How many messages of a thread are looked at for what its agent asks. */
const MOST_TO_READ = 24;
/** T3 can hold on to a run that is long over. An agent that has written nothing for so long is done with its newest message. */
const STANDS_STILL_MS = 10 * 60_000;
/** How long after startup an install with no tidying plan waits before picking one. */
const UPGRADE_PICK_DELAY_MS = 30_000;

export async function createApp(opts?: {
  /** The settings to run with, when the caller has read them already. */
  config?: RuntimeConfig;
  dbPath?: string;
  uploadsDir?: string;
  webDistDir?: string;
  disableTimer?: boolean;
  fastWatchIntervalMs?: number;
  voiceOptions?: VoiceServiceOptions;
  configOverride?: Partial<RuntimeConfig>;
  trackerDeps?: Omit<TrackerDependencies, 'config'>;
  mcpTransport?: T3McpTransport;
  catalogTtlMs?: number;
  /** Open onboarding on load for a brand-new install. Fixtures that seed data after startup pass false. */
  onboardingAutoStart?: boolean;
  connectors?: Partial<
    Pick<
      CreateConnectorRuntimeOptions,
      'vaultDir' | 'masterKey' | 'oauthTransport' | 'probeTransport' | 'signIn' | 'env' | 'now'
    >
  > & {
    /** Stand-ins for the scan's GitHub CLI and agent app files, and for this computer's name, for tests. */
    setup?: Pick<NonNullable<CreateConnectorRuntimeOptions['setup']>, 'ghSignIn' | 'ghAccount' | 'readAgentFiles' | 'computer'>;
    /** Whether a connect starts a sync. On with the timer. Tests that fake every outside service turn it on. */
    syncOnConnect?: boolean;
  };
  /** WhatsApp on the Mac. Tests name a fixture database and the system it pretends to run on. */
  whatsapp?: WhatsAppMacOptions & { macos?: MacOs };
  /** Tests can hold a read open as a network folder does. */
  flowOpen?: () => Promise<import('node:fs/promises').FileHandle>;
  /** The process a restart from the page starts again. Tests replace parts of it. */
  restart?: { root?: string; process?: Partial<RestartProcess> };
  /** Stands in for the command that puts Dusk into T3's window, and for T3's app. */
  insideT3?: Partial<InsideT3Deps>;
  linkedAccounts?: LinkedAccountsOptions;
  /** Reads what the person writes to an agent, in place of the picked plan. */
  readAnswer?: ReadAnswer;
  /** Answers the maintenance agent's questions in place of a plan. */
  readMaintenance?: (prompt: string, signal: AbortSignal) => Promise<{ data: Reading } | NotAsked>;
  /** Reads what an agent asks, in place of the picked plan. */
  readAsk?: ReadAskWithPlan;
  readEnding?: ReadEnding;
  /** Takes the steps of a look for what an ask leaves out, in place of the picked plan. */
  lookStep?: LookDeps['ask'];
  /** Says whose turn it is in Comms, in place of the picked plan. */
  readTurns?: Pick<CommsTurnsDeps, 'askAtOnce' | 'debounceMs'>;
}) {
  const config = opts?.config ?? loadConfig(undefined, undefined, undefined, opts?.configOverride);
  // Off this machine the Host and Origin checks prove nothing, so a token is the only gate.
  if (!isLoopbackHost(config.host) && !config.apiToken) {
    throw new StartProblem(
      `Refusing to listen on ${config.host} without an access token. Set COMMAND_INBOX_API_TOKEN or apiToken in workspaces.json, or listen on 127.0.0.1.`,
    );
  }
  const dbPath = opts?.dbPath ?? path.join(DATA_DIR, 'command-inbox.sqlite');
  const dataDir = dbPath === ':memory:' ? DATA_DIR : path.dirname(dbPath);
  const uploadsDir = opts?.uploadsDir ?? path.join(dataDir, 'uploads');
  const databaseExisted = databaseHeldTables(dbPath, STARTING_WORKSPACES_KEY, 'work-personal');
  const store = new Store(dbPath);
  // Before anything reads the workspaces: an inbox made before Work and Personal keeps its own.
  applyStartingWorkspaces(config, store, databaseExisted);
  // Before any sync writes, so a database that already held live usage is recognised as existing.
  const onboarding = new OnboardingStore(store, { autoStartFreshInstall: opts?.onboardingAutoStart ?? true });
  applyPersonZone(onboarding.committedPreferences());
  // After the person's time zone is known, so cards of two days in their zone are not merged as one.
  store.dealOutOldDueCards();
  const ownDevices = new OwnDevices(config.tailscaleUsers ?? []);
  /** What everybody is let in as who brings the access token. It is stored, so the hash is a slow one, no help in guessing. */
  const withToken: LetInAs | null = config.apiToken
    ? { kind: 'token', value: crypto.scryptSync(config.apiToken, 'command-inbox-alerts-v1', 32).toString('hex') } : null;
  const signIns = new SignIns(store, withToken?.value ?? '');
  /** Whether a browser that `letInAs` let in would still be. Null while Tailscale was not asked yet. */
  const stillLetIn = ({ kind, value }: LetInAs): boolean | null => {
    if (kind === 'session') return signIns.has(value);
    if (withToken) return kind === withToken.kind && value === withToken.value;
    return kind === 'computer' || (kind === 'tailscale' && !signIns.keepsOut(value) && ownDevices.still(value));
  };
  // Before the alerts look at what is open.
  showNewestPutAway(store);
  const push = new OnboardingAwarePushService(store, config, dbPath === ':memory:' ? null : dataDir, {
    still: stillLetIn,
    recheck: async () => {
      if (!config.apiToken) await ownDevices.recheck();
    },
  }, onboarding);
  const voice = new VoiceService(REPO_ROOT, opts?.voiceOptions);
  const hostAdapters = createHostAdapters(config, voice);
  let groupSources: GroupSources | null = null;
  const contexts = new ContextService(store, config, () => groupSources);
  const sync = new SyncEngine(store, config, push, voice, hostAdapters, contexts);
  const stopFlowCards = watchFlowCards(sync, store, !!config.flowFile);
  /** Asks the plan of tidying one question at once. Null until tidying is there, further down. */
  let planAtOnce: PlanAtOnce | null = null;
  const answers = new AnswerReader({
    store,
    canRead: () => Boolean(opts?.readAnswer) || (planAtOnce !== null && automation.mayAskAtOnce),
    read: async (question, signal, about) => {
      if (opts?.readAnswer) return opts.readAnswer(question, signal);
      const answer = await planAtOnce?.ask({
        ...about, prompt: answerPrompt(question), schema: answerSchema(question), validator: answerValidator(question), first: true, quick: true, signal,
      });
      return answer && 'data' in answer ? answer.data : null;
    },
    isBusy: (cardId) => inFlightCardMutations.has(cardId),
    asksBack: ({ kind }, words) => (kind === 'auth_grant' ? isAuthFollowUp(words) : isGeneralFollowUp(words)),
    answered: (card) => {
      const source = linkedSource(card);
      if (source) environments.answered(source);
    },
    changed: (threadId) => {
      sync.reconcileBroughtDrafts();
      sync.announce();
      // On this computer the link files what the history reader leaves out.
      environments.heard(threadId);
      if (!threadId.startsWith('@')) sync.weighAgain();
    },
  });
  sync.answers = answers;
  const whatsapp = new WhatsAppIntake(store, config, createWhatsAppMacAdapter(opts?.whatsapp), opts?.whatsapp?.macos);
  // Where a look for what a request leaves out can search beside the thread. Each connected tool adds one line here.
  const connectedPlaces: PlacesFor[] = [
    ...chatPlaces({ whatsapp, vault: hostAdapters.vault, reading: (id) => sync.linkedAccounts?.reading(id) ?? null }, whoseIs(config, contexts)),
  ];
  const connected = agreedPlaces(connectedPlaces, () => automation.mayLook);
  const asks = new AskReader({
    store,
    endings: {
      candidates: () => environments.endings(),
      found: (threadId, id, text) => {
        environments.heard(threadId, { id, text });
        if (!threadId.startsWith('@')) sync.weighAgain();
      },
      canRead: () => Boolean(opts?.readEnding) || (planAtOnce !== null && automation.mayDiscover),
      mayRead: () => automation.mayRead(),
      read: opts?.readEnding ?? ((prompt, about) => planAtOnce!.ask({ ...about, prompt, schema: endingSchema, validator: endingValidator, quick: true, quiet: true })),
    },
    canRead: () => Boolean(opts?.readAsk) || (planAtOnce !== null && automation.mayAskAtOnce),
    mayRead: () => (planAtOnce ? automation.mayRead() : () => false),
    read: (question, about) => (opts?.readAsk ? opts.readAsk(question, about)
      : planAtOnce!.ask({ ...about, prompt: question.prompt, schema: ANSWER_SCHEMA, validator: askValidator, quick: true })),
    verify: opts?.readAsk || !planAtOnce ? undefined : (prompt, about) =>
      planAtOnce!.ask({ ...about, prompt, schema: settlementSchema, validator: settlementValidator, quick: true }),
    conversation: (threadId, askMessageId) => conversationToRead(threadId, askMessageId),
    // A stand-in for the plan reads the asks and knows nothing of looks, unless a test brings one for them too.
    looks: opts?.readAsk && !opts.lookStep ? undefined : {
      thread: ({ threadId }) => threadPlace(threadToSearch(threadId)),
      connected,
      isAgreed: () => automation.mayLook,
      ask: opts?.lookStep ?? ((prompt, about) => (planAtOnce
        ? planAtOnce.ask({ ...about, prompt, schema: stepSchema, validator: stepValidator, quick: true, quiet: true, ofLook: true })
        : Promise.resolve({ none: 'no-plan', why: 'No plan can be asked yet.' }))),
    },
    // The link says at once what the history reader finds with its next pass.
    activity: (threadIds) => new Map([...store.threadActivity(threadIds), ...environments.activityOf(threadIds)]),
    isBusy: (card) => inFlightCardMutations.has(card.id) || answers.readingOf(card) !== undefined,
    answers,
    isForOther: (card, messageId) => {
      const answered = store.replyByMessage(card.threadId ?? '', messageId)?.askMessageId ?? askOfReply(messageId, [card.askMessageId]);
      // Null is an ask that nobody here can name, and of most messages nobody can say which one they answer.
      return answered !== undefined && answered !== card.askMessageId;
    },
    changed: (card, closed) => {
      if (closed) environments.cardsMoved();
      sync.askRead(card);
    },
  });
  sync.asks = asks;
  sync.subscribe(() => asks.noticed());
  sync.whatsapp = whatsapp;
  // Someone already using the app, or who finished setup, has agreed to this server reaching T3. A
  // new install waits until the operator finishes setup.
  const t3Consented = () => {
    const state = onboarding.read();
    return state.installKind === 'existing' || state.status === 'completed';
  };
  /** Whether nobody goes through a first setup any more, which can be left with Skip too. */
  const setupOver = () => t3Consented() || onboarding.read().status === 'skipped';
  const mcpClient = new T3McpClient(config, opts?.mcpTransport);
  // A T3 that nobody has opened has no plans to name, and asking for them would run it.
  const catalogService = new ProviderCatalogService(config, mcpClient, opts?.catalogTtlMs, () => t3Consented() && !withoutT3(config));

  // A configured reader can serve an external projection. Even on cold start
  // a missing or inaccessible reader must fail the live check before sending.
  function hasHistorySource(): boolean {
    return Boolean(config.t3HistoryBin || getT3DbChangeSignature(config) !== null || store.getMeta('t3_coverage'));
  }
  let historySeen = hasHistorySource();

  const inFlightPendingRequestResponses = new Set<string>();
  const pendingRequestReceiptKey = (parts: (string | null)[]) =>
    'pending-req:' + crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  const hasInFlightPendingRequestForThread = (threadId: string) => {
    const prefix = `${threadId}::`;
    for (const key of inFlightPendingRequestResponses) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  };

  // T3 treats a thread message as the answer to a waiting question. Local
  // Done and a missed sync are both possible while T3 is still waiting.
  async function livePromptState(threadId: string): Promise<'none' | 'waiting' | 'unavailable'> {
    historySeen ||= hasHistorySource();
    if (!historySeen && !store.db.prepare(
      `SELECT 1 FROM cards WHERE thread_id = ? AND status = 'done'
         AND json_type(metadata_json, '$.t3RuntimeRequest') = 'object' LIMIT 1`
    ).get(threadId)) return 'none';
    const result = await runT3Sql<{ turn_item_id: string }>(config, `
      SELECT turn_item_id FROM orchestration_v2_projection_turn_items
      WHERE thread_id = '${threadId.replaceAll("'", "''")}' AND type = 'user_input_request'
        AND status IN ('waiting', 'pending', 'in_progress')
      LIMIT 1`);
    if (result.error) return 'unavailable';
    return result.rows.length ? 'waiting' : 'none';
  }

  /** Notes the ID of a message this server just wrote into a thread, when the CLI reported one. */
  function recordOwnMessage(threadId: string, stdout: string): void {
    try {
      store.recordOwnT3Message(threadId, extractDispatchedMessageId(stdout));
    } catch (err) {
      console.warn('[t3] could not note an own message:', err);
    }
  }

  /**
   * Notes that a person answers T3's own question in this thread. From then on the thread is theirs. Call it before
   * the answer leaves, because T3 may have it without saying so.
   */
  function noteAnswered(threadId: string, answeredAt: string): void {
    try {
      store.noteAnsweredThread(threadId, answeredAt);
    } catch (err) {
      console.warn('[t3] could not note an answered thread:', err);
    }
  }

  type ThreadDraft = {
    /** Null for a card of an older version, which does not name its draft. */
    id: string | null; threadId: string; sourceMessageId: string | null; contact: string; channel: string; fullText: string;
    createdAt: string;
  };

  /** A draft an agent wrote in a thread of T3, or null for any other conversation. */
  function threadDraft(item: CommsItem): ThreadDraft | null {
    const { id, threadId, direction, sourceMessageId, contact, channel, fullText, createdAt } = item;
    return threadId && direction === 'outbound_draft'
      ? { id, threadId, sourceMessageId: sourceMessageId ?? null, contact, channel, fullText, createdAt } : null;
  }

  /** Whether T3's connection is what shows this thread: it is another machine's, or nothing reads this device's history. */
  const shownByLink = (threadId: string) =>
    threadId.startsWith('@') || (localHistoryState(config) === 'unreadable' && environments.localPaired());

  type ThreadRefusal = { status: number; error: string; detail?: string };
  const refuseThread = (reply: FastifyReply, { status, ...why }: ThreadRefusal) =>
    reply.code(status).send({ ...why, dispatchFailedBeforeDelivery: true });

  /**
   * Whether notes may go into the thread of a draft, by the policy. `live` is what T3's own connection says of
   * the thread now, for all the questions of this request. It is null where the history reader answers them.
   * With `toSend` a machine that takes no note now is a reason against it too.
   */
  async function openDraftThread(threadId: string, toSend: boolean): Promise<{ live: ThreadRead | null } | ThreadRefusal> {
    const excluded = { status: 403, error: 'Thread is excluded by policy' };
    if (shownByLink(threadId)) {
      try {
        const live = await environments.read(threadId, { toSend });
        return isExcludedThreadTitle(config, live.title) ? excluded : { live };
      } catch (error) {
        if (!(error instanceof HostError)) throw error;
        return { status: error.status, error: error.message };
      }
    }
    try {
      const policy = await checkThreadExclusionStatus(config, threadId);
      if (policy === 'allowed') return { live: null };
      return policy === 'excluded' ? excluded : {
        status: 503,
        error: 'Could not verify thread policy right now because T3 history is unavailable. Nothing was sent to T3; retry shortly.',
      };
    } catch (err) {
      return {
        status: 503,
        error: 'Could not verify thread policy right now. Nothing was sent to T3; retry once storage recovers.',
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** What the agent is told: that this draft was sent, or, with `change`, what should change in it. */
  const noteWords = (draft: ThreadDraft, opts: { change?: string; newer?: boolean } = {}) =>
    draftNote({ ...draft, body: draft.fullText }, { ...opts, others: store.otherDraftTexts(draft) });

  /**
   * Holds a draft against its thread as T3 has it now. `seen` is a message of this server to count as
   * later activity all the same: the request for a change that is asked for once more.
   */
  async function checkDraft(draft: ThreadDraft, live: ThreadRead | null, seen?: string): Promise<DraftCheck> {
    if (!live && !t3HistoryAvailable(config)) return { verdict: 'send' };
    let own: string[];
    try {
      own = store.ownT3MessageIds(draft.threadId).filter((messageId) => messageId !== seen);
    } catch {
      own = [];
    }
    return live ? live.check(draft, own) : t3DraftCheck(config, draft, own).catch(() => ({ verdict: 'unreadable' as const }));
  }

  const unreadableT3 = {
    error: 'Could not read T3 right now. Nothing was sent to T3; retry shortly.',
    dispatchFailedBeforeDelivery: true,
  };

  /**
   * The check right before a draft is confirmed or sent back for revision, from Comms or the Inbox.
   * It refuses only on facts, asks when something came after the draft in its thread, and sends
   * otherwise. The person answers an ask with I sent this one or Ask for the change anyway, which
   * repeats the request with the ID of the newest later message they saw; it goes to T3 only while
   * that is still the newest. Nothing is kept but the time to answer.
   * Returns 'answered' when it answered the request, and 'older' when the person chose this draft over a newer one.
   */
  async function askOrRefuseDraft(
    reply: FastifyReply, draft: ThreadDraft, sendAnyway: string | undefined, live: ThreadRead | null, seen?: string
  ): Promise<'answered' | 'send' | 'older'> {
    const check = await checkDraft(draft, live, seen);
    if (check.verdict === 'send') return 'send';
    if (check.verdict === 'ask') {
      if (sendAnyway !== undefined && sendAnyway === check.later.messageId) {
        return check.later.reason === 'draft' ? 'older' : 'send';
      }
      if (draft.id) store.holdDraft(draft.id);
      reply.code(409).send({
        error: 'Something happened in this thread after this draft. Nothing was sent to T3.',
        code: LATER_ACTIVITY_CODE,
        laterActivity: check.later,
        dispatchFailedBeforeDelivery: true,
      });
    } else if (check.verdict === 'refuse') {
      reply.code(409).send({
        error: 'This draft was changed or removed in T3. Nothing was sent to T3. Open the thread to see the latest version.',
        dispatchFailedBeforeDelivery: true,
      });
    } else reply.code(503).send(unreadableT3);
    return 'answered';
  }

  type NoteTry = ReturnType<Store['draftNotes']>[number];

  /**
   * An earlier note about a draft, from Comms or from its card. `sent`: T3 has it, so another one
   * would be a repeat, `words` is what it says, `sentAt` when it first went out, and `told` whether the
   * operator heard that. `missing`: a try ended without an answer and T3 does not have it. `open` is that
   * try. A `sent` note has one too when the operator asked for it once more since. Null: none was tried,
   * or T3 rolled it back.
   */
  type EarlierNote =
    | { state: 'sent'; id: string; messageId: string; words: string; sentAt: string; told: boolean; open: NoteTry | null }
    | { state: 'missing'; open: NoteTry }
    | { state: 'unreadable' };

  /** Whether T3 can be asked what a thread holds. Without that the operator is asked to look there. */
  const canLookUp = (threadId: string) => shownByLink(threadId) || t3HistoryAvailable(config);

  /** The note of a try, as T3 has it now. Undefined while T3 cannot say. */
  async function findNote(threadId: string, note: NoteTry, words: string, live: ThreadRead | null = null) {
    if (live) return live.note(note, words);
    if (!shownByLink(threadId)) return findOwnT3Message(config, threadId, note, words);
    return environments.read(threadId).then((read) => read.note(note, words), () => undefined);
  }

  async function earlierNote(
    threadId: string, note: DraftNote, words: string, live: ThreadRead | null
  ): Promise<EarlierNote | null> {
    let open: NoteTry | null = null;
    for (const row of store.draftNotes(note)) {
      const found = await findNote(threadId, row, words, live);
      if (found?.live) {
        return {
          state: 'sent', id: row.id, messageId: found.id, words: found.words, sentAt: row.createdAt, told: row.toldAt !== null, open,
        };
      }
      if (found === undefined && canLookUp(threadId)) return { state: 'unreadable' };
      if (!found && !row.toldAt) open = row;
    }
    return open && { state: 'missing', open };
  }

  const openTry = (earlier: EarlierNote | null) => earlier && 'open' in earlier ? earlier.open : null;
  /** Whether a try went out under the ID of its record. A `t3` command that failed may have named another one. */
  const underOurId = (note: NoteTry) => note.messageId !== null && note.messageId === note.replyId;
  /** T3 knows that try by its ID, so a second one is the same message, and nobody has to look for the first. */
  const safeToRepeat = (earlier: EarlierNote | null) => {
    const open = openTry(earlier);
    return open !== null && underOurId(open);
  };

  /** T3 has this note, and the operator hears so now. */
  function keepNote({ id, messageId }: { id: string; messageId: string | null }): void {
    try {
      store.finishDraftNote(id, messageId);
    } catch (err) {
      console.warn('[comms] could not finish the record of a note T3 has:', err);
    }
  }

  /** What became of a send. While an earlier try of it may still arrive, that stays open. `words` are those of one found in T3. */
  function outcomeOf(res: T3Dispatch & { words?: string }, open: NoteTry | null = null) {
    const messageId = extractDispatchedMessageId(res.stdout);
    const sentNothing = res.failedBeforeDelivery === true && !res.timedOut && !messageId;
    return { ...res, messageId, sentNothing, preDelivery: sentNothing && !open };
  }

  /** 504: no answer came, so the note may have gone out. */
  const noteFailure = ({ repeat, preDelivery, timedOut }: ReturnType<typeof outcomeOf>) =>
    timedOut || (repeat && !preDelivery) ? 504 : 502;

  /**
   * The ask that a note about a draft answers. That it went out answers the one with that draft when nothing else there waits,
   * and a wish for a change only one that asks for nothing else.
   */
  const askOfDraft = ({ id, threadId, sourceMessageId }: ThreadDraft, isChange: boolean): string | null => {
    const card = sourceMessageId ? store.getCardByAsk(threadId, sourceMessageId) : null;
    return card?.kind === 'outbound_draft' && card.askMessageId === sourceMessageId && store.isLastOfCard(card, id, isChange) ? sourceMessageId : null;
  };

  /**
   * Posts a note about a draft. Its record names the message, so each try over the connection is the same
   * one to T3, which takes it once. The `t3` command takes over when there is no connection, or when that
   * sent nothing, such as for a thread it cannot read in time. A try of `open`, an earlier one without an
   * answer, goes another way than that one only after T3 answered and still did not have it: a T3 that
   * hangs finishes later what it was sent. Only the connection reaches another machine. `askId` is the ask that the
   * note answers, which its ID says to other computers. Null when it answers none, and then the ID names none that there is.
   */
  async function postNote(threadId: string, words: string, record: string, open: NoteTry | null, askId: string | null,
    flowCheck?: { current: () => boolean; ready: () => Promise<boolean> }) {
    const current = flowCheck?.current;
    const plain = replyIds('note', record);
    const first = open?.replyId;
    const ids = first && isSameReply(first, plain.messageId) ? { ...plain, messageId: first } : forAsk(plain, askId ?? record);
    const elsewhere = threadId.startsWith('@');
    // The record keeps the ID only while no try without it may still arrive.
    const named = open && !elsewhere && !underOurId(open) ? null : ids.messageId;
    let attempted = false;
    const keep = (messageId: string | null, hash?: string) => {
      const remember = () => store.repeatDispatchedReply(record, ids.messageId, messageId, hash);
      if (!current) { remember(); return true; }
      // A second server can take over a stalled Flow send. Check and mark the attempt together.
      attempted = store.transaction(() => {
        if (!current()) return false;
        remember();
        return true;
      });
      return attempted;
    };
    const notSent = (stderr: string, repeat = false) =>
      outcomeOf({ ok: false, stdout: '', stderr, failedBeforeDelivery: true, repeat }, open);
    const notYet = (why: string) => notSent(`${why} right now${open
      ? ', so it is not known yet whether the first try arrived' : '. Nothing was sent'}. Wait a moment, then try again.`, true);
    const lookAgain = async () => {
      if (await environments.hangs()) return notYet('T3 does not answer');
      const landed = open && await findNote(threadId, open, words);
      if (landed === undefined && canLookUp(threadId)) return notYet('Could not read T3');
      return landed?.live
        ? outcomeOf({ ok: true, stdout: JSON.stringify({ messageId: landed.id }), stderr: '', words: landed.words }) : null;
    };
    try {
      // Whatever a note says, the question of its thread waits until the agent has answered it.
      store.leavesAskOpen(record, environments.openAsk(threadId));
      if (elsewhere || environments.namesReplies()) {
        const known = named ? null : await lookAgain();
        if (known) return known;
        if (flowCheck && !await flowCheck.ready()) return notSent('This answer has changed.');
        if (!keep(named)) return notSent('This answer has changed.');
        const res = elsewhere ? await environments.note(threadId, words, ids)
          : await environments.localReply(threadId, words, { ids, settled: true });
        if (res.ok && open) {
          // T3 takes the message once, so it can hold the words of the first try.
          const held = await findNote(threadId, { ...open, messageId: ids.messageId, toldAt: open.createdAt }, words).catch(() => null);
          return outcomeOf({ ...res, words: held?.words }, open);
        }
        if (res.ok || !res.failedBeforeDelivery || res.refused || elsewhere) return outcomeOf(res, open);
      }
      if (current && open) return notYet('T3 did not confirm this answer');
      const known = await lookAgain();
      if (known) return known;
      // The command gives no ID, so the next look needs the words of this try, which can differ from the first.
      if (flowCheck && !await flowCheck.ready()) return notSent('This answer has changed.');
      if (!keep(null, hashReplyText(words))) return notSent('This answer has changed.');
      const res = outcomeOf(await environments.localReply(threadId, words), open);
      if (res.sentNothing) keep(named, open?.messageHash);
      return res;
    } catch (err) {
      if (attempted) throw err; // Flow must look for the message before trying again.
      // Only the record can fail, and never after its message went out.
      console.warn('[comms] could not write the record of a note:', err);
      return notSent('Local storage is unavailable or read-only. Nothing was sent to T3.');
    }
  }

  /**
   * Posts a note about a draft from Comms. Its record comes first, so a later try can look for this one
   * in T3 whatever happens in between. When the record cannot be made, nothing is posted.
   */
  async function postDraftNote(
    draft: ThreadDraft, words: string, note: DraftNote, open: NoteTry | null, clientRequestId?: string
  ) {
    const { threadId } = draft;
    let record: string;
    try {
      record = open?.id ?? store.recordDispatchedReply(
        threadId, null, hashReplyText(words), new Date().toISOString(), null, null, clientRequestId ?? null, null, note
      );
    } catch (err) {
      console.warn('[comms] could not make the record of a note:', err);
      return outcomeOf({
        ok: false, stdout: '', stderr: 'Local storage is unavailable or read-only. Nothing was sent to T3.', failedBeforeDelivery: true,
      });
    }
    const res = await postNote(threadId, words, record, open, askOfDraft(draft, note.change !== null));
    if (res.ok) keepNote({ id: record, messageId: res.messageId });
    else if (res.preDelivery) {
      try {
        store.deleteDispatchedReply(record);
      } catch (err) {
        console.warn('[comms] could not drop the record of a note that did not go out:', err);
      }
    }
    return res;
  }

  /** The check also runs when there is no longer a web request, after a Flow answer's Undo time. */
  async function noteRefusal(threadId: string, live: ThreadRead | null): Promise<ThreadRefusal | null> {
    if (live) return live.waits ? { status: 409, error: T3_ASKS } : null;
    if (hasInFlightPendingRequestForThread(threadId)) {
      return { status: 409, error: 'A response to the pending T3 prompt on this thread is already in flight. Wait for it to finish before sending another message.' };
    }
    const cached = () => store.hasWaitingNativePrompt(threadId);
    if (!cached()) {
      const state = await livePromptState(threadId);
      if (state === 'unavailable') {
        return { status: 503, error: 'Could not verify whether a native T3 prompt is waiting because T3 history is temporarily locked or unavailable. Nothing was sent; retry shortly.' };
      }
      if (state === 'none' && !cached() && !hasInFlightPendingRequestForThread(threadId)) return null;
    }
    return { status: 409, error: 'A native T3 prompt is waiting on this thread. Answer it before sending another message to this thread.' };
  }

  async function blockNote(reply: FastifyReply, threadId: string, live: ThreadRead | null): Promise<boolean> {
    const refusal = await noteRefusal(threadId, live);
    if (refusal) refuseThread(reply, refusal);
    return !!refusal;
  }

  function blockWaitingPrompt(reply: FastifyReply, threadId: string) {
    return blockNote(reply, threadId, null);
  }

  async function deliverFlow({ thread, words, record, uncertain, refresh, current }: FlowDelivery): Promise<Delivery> {
    if (!isValidThreadId(thread)) return { why: 'The thread ID is not valid.' };
    const later = { why: uncertain ? UNCERTAIN : NOT_TAKEN, retry: true };
    const refused = { why: uncertain ? UNCERTAIN : 'This thread cannot take an answer. Check it in T3.' };
    const opened = await openDraftThread(thread, true);
    if ('error' in opened) return opened.status === 503 ? later : refused;
    const { live } = opened;
    let prior: NoteTry | null = null;
    if (uncertain) {
      prior = store.db.prepare(`SELECT id, message_id AS messageId, reply_id AS replyId, message_hash AS messageHash,
        created_at AS createdAt, draft_told_at AS toldAt FROM dispatched_replies WHERE id = ?`).get(record) as NoteTry;
      if (!prior) return later;
      if (prior.toldAt) return 'sent';
      const found = await findNote(thread, prior, words, live);
      if (found?.live) {
        keepNote({ id: record, messageId: found.id });
        return 'sent';
      }
      // The command picks an ID itself. Only a named message over the link can safely go out again.
      if (!underOurId(prior) || !environments.namesReplies()) return later;
    }
    if (!live && t3HistoryAvailable(config)) {
      // The command can reopen a settled thread, but an archived or deleted one must stay closed.
      const result = await runT3Sql<{ closed: number; waits: number }>(config, `
        SELECT archived_at IS NOT NULL OR deleted_at IS NOT NULL AS closed,
          EXISTS(SELECT 1 FROM orchestration_v2_projection_turn_items WHERE thread_id = '${thread}'
            AND type IN ('approval_request', 'secret_request', 'user_input_request') AND status IN ('waiting', 'pending', 'running', 'in_progress')) AS waits
        FROM orchestration_v2_projection_threads WHERE thread_id = '${thread}' LIMIT 1`, 1);
      if (result.error) return later;
      if (!result.rows.length || result.rows[0].closed) return refused;
      if (result.rows[0].waits) return { why: uncertain ? UNCERTAIN : T3_ASKS };
    }
    const blocked = await noteRefusal(thread, live);
    if (blocked) return blocked.status === 503 ? later : { why: uncertain ? UNCERTAIN : T3_ASKS };
    // Even the command fallback can wait for T3. Check after that wait, before either transport.
    let stopped: Delivery | undefined;
    const ready = async () => {
      const problem = await refresh();
      if (problem) stopped = { why: uncertain ? UNCERTAIN : problem, retry: true };
      else if (!current()) stopped = { why: uncertain ? UNCERTAIN : 'This has changed since you answered. Look at it again.' };
      return !stopped;
    };
    const res = await postNote(thread, words, record, prior, null, { current, ready });
    if (stopped) return stopped;
    if (res.ok) {
      keepNote({ id: record, messageId: res.messageId });
      return 'sent';
    }
    if (!res.preDelivery) return { why: UNCERTAIN, retry: true };
    return res.refused ? refused : later;
  }

  // Fresh T3 source verification right before dispatching `/decide`, `/take-default`, or `/reply`
  // so edits, archival, settlement, cancellation, or human replies that arrived in T3 between syncs
  // are rejected with 409 instead of sending a stale answer.
  async function blockStaleLiveT3Ask(
    reply: FastifyReply,
    card: InboxCard,
    opts: {
      selectedIndices?: number[];
      /** Those of them whose default the answer takes or approves. */
      defaultsTaken?: number[];
      checkAllItems?: boolean;
      rejectAppendedItems?: boolean;
      confirmSent?: boolean;
      /** The places of the items whose answer goes by what a plan read of them. The message still has to say that. */
      read?: number[];
      /** An answer found its question by the agent's words, so it is for this very text of the message. */
      onlyThisText?: boolean;
    }
  ): Promise<boolean> {
    if (!card.threadId || !card.askMessageId || card.sourceRef !== `t3:${card.threadId}`) {
      return false;
    }
    if (card.metadata.t3RuntimeRequest) return false;
    historySeen ||= hasHistorySource();
    if (!historySeen) return false;
    const storedDispatches = store.getRecentDispatchedReplies(14).get(card.threadId);
    const rules = {
      doneRuleFrom: store.doneRuleFrom(),
      cardMarks: store.cardMarks(store.listClosedT3Asks(card.threadId)).get(card.threadId),
      laterCards: store.laterCards(card.threadId).get(card.threadId),
      answers,
      nameDrafts: draftNames(card.threadId, (threadId) => store.threadDrafts(threadId)),
      rules: store.listRules(),
    };
    let live: Awaited<ReturnType<typeof checkLiveT3ThreadAskState>>;
    try {
      live = await checkLiveT3ThreadAskState(config, card.threadId, card.askMessageId, storedDispatches, rules);
    } catch (error) {
      tellUnread(`thread ${card.threadId}`, error);
      reply.code(409).send({
        error: `${BRAND.name} cannot read this thread any more, so it cannot tell whether the question still waits. Nothing was sent. Answer it in T3.`,
        dispatchFailedBeforeDelivery: true,
        retryable: false,
      });
      return true;
    }
    // A plan closed the card, and the person goes on with it.
    if (live.status === 'closed' && isClosedByPlan(card)) return false;
    if (live.status === 'unavailable') {
      reply.code(503).send({
        error:
          'Could not verify the current ask in T3 right now because T3 history is temporarily locked or unavailable. Nothing was sent; retry shortly.',
        dispatchFailedBeforeDelivery: true,
      });
      return true;
    }
    if (live.status === 'beyond_window') {
      reply.code(409).send({
        error:
          'This ask is too far back in thread history to verify automatically. Open the original thread in T3 to check whether it is still open before replying. Nothing was sent.',
        dispatchFailedBeforeDelivery: true,
        retryable: false,
      });
      return true;
    }
    if (live.status === 'missing_thread') {
      if (!store.getMeta('t3_coverage')) return false;
      reply.code(409).send({
        error: 'This thread is no longer in T3. Nothing was sent.',
        dispatchFailedBeforeDelivery: true,
      });
      return true;
    }
    if (live.status === 'closed') {
      if (live.emptyThread && !store.getMeta('t3_coverage')) return false;
      reply.code(409).send({
        error: 'This question changed or was closed meanwhile. Look at it again before you send.',
        dispatchFailedBeforeDelivery: true,
      });
      return true;
    }
    if (opts.confirmSent || card.kind === 'outbound_draft') {
      const draft = cardDraft(card);
      const expectedDraftBody = (draft.body ?? '').trim();
      const expectedDraftContact = (draft.contact ?? '').trim().toLowerCase();
      const expectedDraftChannel = draft.channel
        ? normalizeCommsChannel(draft.channel).toLowerCase()
        : '';
      if (expectedDraftBody) {
        const matchingDraft = draftsOf(live.ask).find(
          (d) =>
            hasWords(d, expectedDraftBody) &&
            (!expectedDraftContact || d.contact.trim().toLowerCase() === expectedDraftContact) &&
            (!expectedDraftChannel || normalizeCommsChannel(d.channel).toLowerCase() === expectedDraftChannel)
        );
        if (!matchingDraft) {
          reply.code(409).send({
            error: 'The agent changed this draft meanwhile. Look at it again before you confirm.',
            dispatchFailedBeforeDelivery: true,
          });
          return true;
        }
      }
    }
    const liveItems = live.ask.block?.items ?? [];
    const { bodyText } = live.ask;
    const says = whatSays(bodyText);
    const asked = allItems(card);
    const gone = bodyText === card.body ? undefined : opts.read?.find((index) => !says(asked[index]));
    if (bodyText !== card.body && opts.onlyThisText) {
      reply.code(409).send({ error: 'The agent changed its questions meanwhile. Look at them again before you send.', dispatchFailedBeforeDelivery: true });
      return true;
    }
    if (gone !== undefined) {
      reply.code(409).send({
        error: `Question ${shownNumber(asked[gone], gone) ?? gone + 1} changed meanwhile. Look at it again before you send.`,
        dispatchFailedBeforeDelivery: true,
      });
      return true;
    }
    // Of what only a plan found the rules know nothing.
    const selectedIndices = opts.selectedIndices?.filter((idx) => idx < card.items.length);
    if (asksInPassing(card)) {
      // It shows what is left of a message that can ask more, and what is new gets a card with the next reading.
      const asked = new Set(hashesOf(liveItems));
      const answered = opts.selectedIndices?.length ? selectedIndices!.map((idx) => card.items[idx]) : card.items;
      if (answered.every((item) => asked.has(hashDecisionItem(item)))) return false;
      reply.code(409).send({
        error: 'The agent worded this question anew. Refresh and read it again before sending.',
        dispatchFailedBeforeDelivery: true,
      });
      return true;
    }
    if (opts.rejectAppendedItems && card.items.length > 0 && liveItems.length !== card.items.length) {
      reply.code(409).send({
        error: 'The agent changed its questions meanwhile. Look at them again before you send.',
        dispatchFailedBeforeDelivery: true,
      });
      return true;
    }
    if (opts.selectedIndices && opts.selectedIndices.length > 0) {
      for (const idx of selectedIndices!) {
        const expected = card.items[idx];
        const current = liveItems[idx];
        if (!current || hashDecisionItem(current) !== hashDecisionItem(expected) ||
            (opts.defaultsTaken?.includes(idx) && !sameOwnDefaults(liveItems, card.items, [idx]))) {
          const itemNum = shownNumber(expected, idx) ?? idx + 1;
          reply.code(409).send({
            error: `Question ${itemNum} changed meanwhile. Look at it again before you send.`,
            dispatchFailedBeforeDelivery: true,
          });
          return true;
        }
      }
    } else if (opts.checkAllItems && card.items.length > 0) {
      if (
        card.items.length !== liveItems.length ||
        card.items.some((expected, idx) => !liveItems[idx] || hashDecisionItem(liveItems[idx]) !== hashDecisionItem(expected))
      ) {
        reply.code(409).send({
          error: 'The agent changed its questions meanwhile. Look at them again before you send.',
          dispatchFailedBeforeDelivery: true,
        });
        return true;
      }
    }
    return false;
  }

  /** What an answer quotes: the ask, or the first of the questions it answers. `siblings` are the asks it must be told from. */
  function quotable(card: InboxCard, selectedIndices: number[], named: readonly NamedAnswer[] = []) {
    const answered = extractValidAnsweredDecisions(card);
    const pending = new Set(selectedIndices);
    const items = allItems(card);
    items.forEach((_, index) => { if (!answered[index]) pending.add(index); });
    const others = card.threadId ? store.listOtherOpenAskSummaries(card.threadId, card.id) : [];
    const first = selectedIndices.length ? Math.min(...selectedIndices) : -1;
    // An answer that names the agent's words itself is known by these.
    const asked = named.find(({ settles }) => first < 0 || settles.includes(first))?.asked;
    const shown = withReading(card);
    // Beside other answers, what the whole card is about says more.
    const isOnly = named.length === 1 && selectedIndices.every((index) => named[0].settles.includes(index));
    const askedBy = (one: NeedsOperatorItem) => askAnswered({ ...shown, items: isOnly ? [one] : [one, ...shown.items] }, isOnly ? [0] : [0, 1]);
    return {
      ask: asked ? askedBy(asked) : askAnswered(shown, selectedIndices),
      otherOpen: pending.size > 1 || others.length > 0,
      siblings: [...others, ...items.filter((_, idx) => idx !== first).map(quotedAsk)],
    };
  }

  /**
   * How the same answer may have gone out in another try: with a quote of its ask and without, and with the one from before a plan read
   * the card. `older` is how the answer itself was worded then. A try from before an update can have the shorter quote of that version.
   */
  function wordingsOf(card: InboxCard, message: string, selectedIndices: number[], { older = [], asked: before = [], named }: {
    /** How the answer itself was worded then. */
    older?: readonly string[];
    /** The agent's words behind the question that the page had. */
    asked?: readonly string[];
    named?: readonly NamedAnswer[];
  } = {}): string[] {
    const { ask, siblings } = quotable(card, selectedIndices, named);
    const others = card.threadId ? store.listOtherOpenAskSummaries(card.threadId, card.id) : [];
    const chosen = selectedIndices.length ? Math.min(...selectedIndices) : -1;
    const items = allItems(card);
    const first = card.items[chosen];
    // As it is asked now, as an earlier version read it, and as the rules found it.
    const quotes = new Set([quotedAsk, askedWords, ({ ask: words }: { ask: string }) => words].flatMap((wordsOf, at) => {
      const asked = items[chosen] ? (at < 2 ? wordsOf(items[chosen]) : first?.ask ?? '') : card.summary;
      return quotesOf(asked.trim() || card.title.trim(), [...others, ...items.filter((_, index) => index !== chosen).map(wordsOf)]);
    }).concat(before.flatMap((words) => quotesOf(words, siblings))));
    return [...older, message].flatMap((text) =>
      [text, ...[...quotes].map((quote) => `[Re: ${quote}]\n\n${text}`), withReplyContext(ask, text, true, siblings, { timeZone: personTimeZone() })]);
  }

  /** The questions that words typed on one row of a card are about: those of the row that are still open. */
  function askedThere(card: InboxCard, questions: readonly number[] = []): number[] {
    const answered = extractValidAnsweredDecisions(card);
    const there = questions.filter((index) => index >= 0 && index < allItems(card).length);
    const open = there.filter((index) => !answered[index]);
    return open.length ? open : there;
  }
  /** Every other question of the card, as one that such words leave alone. */
  const leftAlone = (card: InboxCard, questions: readonly number[] | undefined): Record<number, null> =>
    Object.fromEntries(questions?.length ? allItems(card).flatMap((_, index) => (questions.includes(index) ? [] : [[index, null]])) : []);


  /**
   * An answer to the card of a paired link, as it goes out: with a quote of its ask when the agent needs one. `bare`: it does not say
   * what it is for.
   */
  function linkedAnswer(
    card: InboxCard, message: string, selectedIndices: number[] = [], { timeZone = personTimeZone(), named }: { timeZone?: string | null; named?: readonly NamedAnswer[] } = {}
  ) {
    const { ask, otherOpen, siblings } = quotable(card, selectedIndices, named);
    // The history here is this computer's. The link counts what the agent wrote after the ask.
    const needed = isClosedByPlan(card) || needsReplyContext(card, otherOpen, undefined);
    const words = withReplyContext(ask, message, needed, siblings, { timeZone });
    return { words, bare: words === message && !namesItsAsk(ask, words, siblings) };
  }

  async function contextualReply(
    card: InboxCard, message: string, selectedIndices: number[] = [], { timeZone = personTimeZone(), named }: { timeZone?: string | null; named?: readonly NamedAnswer[] } = {}
  ): Promise<string> {
    if (!card.threadId || message === 'Confirmed sent.') return message;
    const { ask, otherOpen, siblings } = quotable(card, selectedIndices, named);
    const latest = otherOpen || card.buriedTurns > 0 ? undefined : await latestAssistantAt(config, card.threadId);
    return withReplyContext(ask, message, needsReplyContext(card, otherOpen, latest), siblings, { timeZone });
  }
  // Fail closed: only `pnpm dev` sets this, so any other start trusts its own pages alone.
  const devOrigins = process.env.COMMAND_INBOX_DEV_ORIGINS === '1' ? ['http://127.0.0.1:8475', 'http://localhost:8475'] : [];
  const ownAddress = new OwnAddress(config.port, config.tailscaleUrl, devOrigins);
  const visitor = (req: FastifyRequest) => {
    const asked = extractHostnameFromHostHeader(req.headers.host);
    return ownDevices.visitor(req.headers, asked !== null && isLoopbackHost(asked));
  };
  /** Whom a request would be let in as without a sign-in, on a copy that has no access token. */
  const withoutSignIn = async (req: FastifyRequest): Promise<LetInAs | null> => (config.apiToken ? null : (await visitor(req)).as);
  /** Signing a phone out keeps its Tailscale device out too, so the server has to know which one it is. */
  const noteDevice = async (req: FastifyRequest, signIn: string): Promise<void> => {
    const as = await withoutSignIn(req);
    if (as?.kind === 'tailscale') signIns.usedFrom(signIn, as.value);
  };
  const wrongTokens = new WrongTries(false);
  /**
   * Who a request is let in as, or null. That is a browser that signed in, then with an access token
   * whoever brings it, and without one this computer and the owner's own devices.
   */
  const letInAs = async (req: FastifyRequest): Promise<LetInAs | null> => {
    const signIn = signIns.accepts(req);
    if (signIn) return { kind: 'session', value: signIn };
    if (!config.apiToken) {
      const as = await withoutSignIn(req);
      return as?.kind === 'tailscale' && signIns.keepsOut(as.value, req) ? null : as;
    }
    const authHeader = req.headers.authorization ?? '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!bearerToken || wrongTokens.closed(req)) return null;
    if (sameText(bearerToken, config.apiToken)) return withToken;
    wrongTokens.add(req, bearerToken);
    return null;
  };
  /**
   * What a refusal says besides. Most tell the page to drop what it holds. It keeps typed text when
   * nobody signed it out and it is no stranger: Tailscale does not answer now, the browser was signed
   * in before there were sign-ins, or it is on this computer and another access token was set.
   */
  const refusalHeader = async (req: FastifyRequest): Promise<[name: string, value: string] | null> => {
    if (!signIns.wasSignedOut(req)) {
      if (config.apiToken) {
        if (isHere(req) || bringsOldCookie(req.headers.cookie, config.apiToken)) return null;
      } else if ((await visitor(req)).unsure) return ['Retry-After', '5'];
    }
    return [KEEP_NOTHING_HEADER, '1'];
  };
  const refuse = async (req: FastifyRequest, reply: FastifyReply) => {
    const header = await refusalHeader(req);
    if (header) reply.header(...header);
    return reply.code(401).send({ error: 'Not signed in' });
  };

  const app = Fastify({
    logger: { level: 'warn' }, routerOptions: { maxParamLength: MAX_CARD_ID_LENGTH },
    // How long a request may take to arrive, also a voice note on a weak line. Node's own limit, which Fastify turns off.
    requestTimeout: 5 * 60_000,
  });
  await app.register(cors, {
    origin: (origin, cb) => {
      // Allow same-origin / non-browser requests with no Origin header, or explicit allowlist
      if (!origin || ownAddress.origins.has(origin)) {
        cb(null, true);
      } else {
        cb(null, false);
      }
    },
  });
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024 } });

  // Pages of other sites show nothing of this one: in a frame, a press meant for them would be a press
  // here. Only T3's desktop app may show the page itself, in its own window. A browser that knows
  // `frame-ancestors` goes by that and not by X-Frame-Options. `frame-src` keeps previews (including
  // srcdoc frames with Run scripts enabled) from navigating to localhost, tailnet, or remote URLs.
  app.addHook('onSend', async (req, reply, payload) => {
    const policy = String(reply.getHeader('content-security-policy') ?? "frame-src 'none'");
    const isPage = !req.routeOptions.url?.startsWith('/api') && String(reply.getHeader('content-type')).startsWith('text/html');
    // "Not modified" names no type, and the browser goes on with what the page came with.
    if (reply.statusCode !== 304 && !policy.includes('frame-ancestors')) reply.header('Content-Security-Policy', `${policy}; frame-ancestors ${isPage ? T3_WINDOW : "'none'"}`);
    reply.headers(NOT_FOR_OTHER_PAGES);
    return payload;
  });
  compressAnswers(app);

  // Set once the connectors runtime exists. Until then no OAuth callback can pass the token gate.
  let oauthCallbackCorrelated: (connectorId: string, state: string | undefined, cookie: string | undefined) => boolean =
    () => false;

  app.decorateRequest('letInAs', null);
  // Strict origin / cross-site fetch guard, and who is let in, on all /api/* endpoints
  app.addHook('onRequest', async (req, reply) => {
    const rawPath = req.url.split('?')[0] ?? '';
    let decodedPath: string;
    try {
      decodedPath = path.posix.normalize(decodeURIComponent(rawPath));
    } catch {
      return reply.code(400).send({ error: 'Malformed request path' });
    }
    const route = req.routeOptions.url;
    const isApiRoute =
      decodedPath === '/api' ||
      decodedPath.startsWith('/api/') ||
      rawPath.startsWith('/api/') ||
      Boolean(route?.startsWith('/api/'));

    if (!isApiRoute) return;
    // A browser keeps no answer, so that nothing stays on a phone that is signed out.
    reply.header('Cache-Control', 'private, no-store');

    // Defeat DNS rebinding by validating the Host header hostname on all /api/* routes
    const reqHostname = extractHostnameFromHostHeader(req.headers.host);
    if (reqHostname && !(await ownAddress.answersTo(reqHostname))) {
      return reply.code(403).send({ error: 'Host not allowed' });
    }

    const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
    const oauthCallbackId =
      req.method === 'GET' && route === OAUTH_CALLBACK_ROUTE ? (req.params as { id: string }).id : null;
    const isOAuthNavigateCallback =
      (oauthCallbackId !== null || (req.method === 'GET' && route === SIGN_IN_RETURN_ROUTE)) &&
      String(req.headers['sec-fetch-mode'] ?? '').toLowerCase() === 'navigate';
    // A page on another port of this computer, or on another device of the tailnet, is of the same site.
    if (['cross-site', 'same-site'].includes(secFetchSite) && !isOAuthNavigateCallback) {
      return reply.code(403).send({ error: 'Cross-site API request rejected' });
    }
    const origin = req.headers.origin;
    if (origin && !(await ownAddress.isOwnPage(origin))) {
      return reply.code(403).send({ error: 'Origin not allowed' });
    }
    if (OPEN_ROUTES.has(`${req.method} ${route}`)) return;
    req.letInAs = await letInAs(req);
    if (req.letInAs) {
      const { kind, value } = req.letInAs;
      if (kind === 'session') void noteDevice(req, value).catch(() => {});
      // The live stream writes its own headers, so it leaves a cookie to the next request.
      if (route === '/api/events') return;
      // Who got in without a sign-in may still bring the cookie of one that has ended. It would make a
      // refusal later look like a signing out.
      const cookies = kind !== 'session' ? signIns.drop(req) : signIns.isDue(value) ? signIns.renew(value, req) : [];
      if (cookies.length) reply.header('Set-Cookie', cookies);
      return;
    }
    // The provider's redirect back is a cross-site navigation, so the SameSite=Strict session
    // cookie is not sent. The callback passes only with the HttpOnly correlation cookie that the
    // authenticated start route set for this exact pending state.
    const { state } = req.query as { state?: unknown };
    const correlated =
      oauthCallbackId !== null &&
      oauthCallbackCorrelated(
        oauthCallbackId,
        typeof state === 'string' ? state : undefined,
        parseCookieHeader(req.headers.cookie)[oauthCorrelationCookieName(oauthCallbackId)]
      );
    if (!correlated) return refuse(req, reply);
  });

  // The rule is asked again once the whole request is here, and then by whatever sends or hands out
  // something, right before it does.
  app.addHook('preHandler', (req, reply, done) => {
    const mark = req.letInAs;
    if (!mark) return done();
    const stillIn = () => stillLetIn(mark) !== false;
    if (!stillIn()) void refuse(req, reply).catch(done);
    // The live stream ends by itself, and what it started for everybody goes on.
    else if (req.method === 'GET' || req.method === 'HEAD') done();
    // So does what is left running once the answer is out, such as a connection to another machine.
    else answerFor(() => reply.raw.writableEnded || stillIn(), done);
  });

  /** What a fault says that nobody foresaw. */
  const FAULT = 'Internal server error';
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ClientRequestStorageError) {
      return reply.code(503).send({
        error: 'Local storage could not save the request reservation. Nothing was sent to T3.',
        dispatchFailedBeforeDelivery: true,
      });
    }
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      const field = (issue.path.join('.') || 'body').replace(/^./, (s) => s.toUpperCase());
      const error = issue.code === 'too_big' && issue.type === 'string'
        ? field + ' exceeds the ' + Number(issue.maximum).toLocaleString('en-US') + ' character limit'
        : field + ': ' + issue.message;
      return reply.code(400).send({
        error,
        issues: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`),
      });
    }
    if (err instanceof VoiceBusyError) {
      return reply.code(429).send({ error: err.message });
    }
    if (err instanceof HostError) return reply.code(err.status).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: (err as Error).message });
    }
    return reply.code(500).send({ error: FAULT });
  });

  // The open pages, which hear of each change, and per-card in-flight decision locks for clean concurrency
  const pages: LivePages = new LivePages(() => {
    const state = sync.buildSnapshot();
    // Settings shows how many browsers get alerts. While a page is open, that is found out again once it is old.
    void push.recheck?.()
      .then(() => { if (push.deviceCount !== state.pushStatus.subscriptionCount) pages.changed(); })
      .catch(() => {});
    return state;
  });
  sync.subscribe(() => pages.changed());
  push.openPages?.follow(pages);
  // A page that says which state it has gets what changed since, in every answer that holds the state.
  app.addHook('preSerialization', async (req, _reply, payload) => {
    const has = req.headers['x-state'];
    return has === undefined ? payload : pages.answer(payload, has);
  });
  sync.subscribeTimeline((event) => pages.send('timeline_updated', event));
  const knownPulls: KnownPulls = new KnownPulls({
    config, store: new PullStore(store),
    follows: (environmentId, id) => environments.followsPull(environmentId, id),
    account: () => {
      const accounts = sync.linkedAccounts;
      // One whose sign-in ran out for a moment is still connected.
      return accounts?.trackerAccess().github ?? (accounts?.linked('github') === false ? null : undefined);
    },
    logins: () => trackerWorkstreams.logins(),
    listening: () => pages.size > 0,
    // Who brings a GitHub CLI for the board, as tests do, has no other one run beside it.
    ghApi: opts?.trackerDeps?.runGh && (async () => null),
    warn: (details) => app.log.warn(details, 'GitHub did not say how pull requests stand'),
  });
  const environments = registerEnvironmentRoutes(app, {
    config, dbPath, store, sync, disableTimer: opts?.disableTimer, listening: () => pages.size > 0,
    autoRegister: t3Consented, setupOver, answers, noticeAsks: () => asks.noticed(), pulls: knownPulls, disconnected: (id) => finished.forget(id),
  });
  // Each list names the T3 profile it was read under, so a page knows when its plans are out of date.
  const broadcastCatalog = (providers: ProviderCatalogEntry[]) => {
    pages.send('catalog', { providers, profile: providers[0]?.profile ?? t3ProfileOnDisk(config) });
  };
  let fastWatchInterval: NodeJS.Timeout | null = null;
  const fastWatchEnabled = !opts?.disableTimer || opts?.fastWatchIntervalMs !== undefined;
  const fastWatchMs = Math.max(50, Math.floor(opts?.fastWatchIntervalMs ?? FAST_T3_WATCH_INTERVAL_MS));
  const updateFastWatchLoop = () => {
    if (!fastWatchEnabled) return;
    sync.lookEveryMs = pages.size > 0 ? fastWatchMs : null;
    if (pages.size > 0) {
      if (!fastWatchInterval) {
        fastWatchInterval = setInterval(() => {
          void sync.syncT3Fast().catch((err) => console.warn('[sync] fast T3 watch failed:', err));
        }, fastWatchMs);
        fastWatchInterval.unref();
      }
    } else if (fastWatchInterval) {
      clearInterval(fastWatchInterval);
      fastWatchInterval = null;
    }
  };
  pages.onCount = updateFastWatchLoop;
  /** The cards with an answer on its way. A card takes one at a time, whichever way it goes. */
  const inFlightCardMutations = new Set<string>();
  /** The questions of these cards that a press answers. The other questions can be closed meanwhile. */
  const answersOnTheirWay = new Map<string, number[]>();
  const inFlightCommsMutations = new Set<string>();
  const inFlightDraftConfirmKeys = new Set<string>();
  const inFlightSettleThreads = new Set<string>();
  const inFlightThreadStartRequests = new Set<string>();
  const unpersistedSuccesses = new Set<string>();
  function reserveRequest(
    key: string | null,
    { retryUncertain, retryInterrupted, retryReceipts, repeatable }: {
      retryUncertain?: boolean;
      retryInterrupted?: boolean;
      retryReceipts?: readonly string[];
      repeatable?: boolean;
    } = {}
  ): boolean {
    try {
      if (!key) return true;
      if (unpersistedSuccesses.has(key)) return false;
      if (!retryReceipts) {
        return store.reserveClientRequest(key, repeatable ? 'repeatable' : retryUncertain ? 'uncertain' : retryInterrupted ? 'interrupted' : undefined);
      }
      // A draft can share receipts across views. Replace a reservation only
      // for this uncertain client ID and draft version, without a gap on disk.
      return store.transaction(() => {
        const request = retryReceipts.find((k) => k.startsWith('req:'));
        const draft = retryReceipts.filter((k) => k !== request);
        if (request && store.getT3ConfirmReceiptInfo([request])?.status === 'uncertain' &&
            store.getT3ConfirmReceiptInfo(draft)?.status === 'uncertain') {
          return store.reserveClientRequest(key, 'draft');
        }
        return store.reserveClientRequest(key);
      });
    } catch {
      throw new ClientRequestStorageError();
    }
  }

  /** Whether this very request went out before and its client was told so. */
  function wentOut(key: string | null): boolean {
    try {
      return key !== null && (unpersistedSuccesses.has(key) || store.isClientRequestConfirmed(key));
    } catch {
      throw new ClientRequestStorageError();
    }
  }

  /** Whether this very request was sent before, however that ended. One that surely reached nobody leaves no note. */
  function isNoted(key: string | null): boolean {
    try {
      return key !== null && store.hasClientRequest(key);
    } catch {
      throw new ClientRequestStorageError();
    }
  }

  function releaseUndelivered(key: string | null): void {
    try {
      if (key) store.releaseClientRequest(key);
    } catch {
      throw new ClientRequestStorageError();
    }
  }

  function recordOutcome(key: string | null, status: 'confirmed' | 'uncertain'): void {
    if (!key) return;
    try {
      store.finishClientRequest(key, status);
    } catch {
      // A successful send must not look like an interrupted one if the disk
      // becomes unwritable while the CLI is running.
      if (status === 'confirmed') unpersistedSuccesses.add(key);
      console.warn('[dispatch] Could not save the request outcome. Check T3 before retrying.');
    }
  }

  function recordFailedAttempt(key: string | null, preDelivery: boolean) {
    if (preDelivery) releaseUndelivered(key);
    else recordOutcome(key, 'uncertain');
  }

  /** Requests with an earlier try that T3 may have, or may still write when it is slow. */
  const unclearTries = new WeakSet<FastifyRequest>();
  /** What the person reads when only they can find out what became of it. */
  const MAY_BE_THERE = 'An earlier try may already have reached the agent. Check the thread before you send it again.';

  /** Adds to a failed reply or decision what its sender can do with it. */
  async function sayOutcome(req: FastifyRequest, reply: FastifyReply, payload: unknown) {
    if (reply.statusCode < 400 || !payload || typeof payload !== 'object') return payload;
    const failure = payload as ReplyFailure & { dispatchFailedBeforeDelivery?: boolean };
    // That this try brought nothing to T3 says nothing about the one before it. A crash says nothing at all.
    // The same request sent again looks first, when it has a name to look for.
    const crashed = reply.statusCode === 500;
    const unclear = failure.dispatchFailedBeforeDelivery === false || crashed || unclearTries.has(req);
    const named = req.routeOptions.url?.endsWith('/take-default') || Boolean((req.body as { clientRequestId?: string } | null)?.clientRequestId);
    return {
      ...failure,
      ...(failure.error === FAULT && { error: 'Something went wrong here before the result was saved.' }),
      ...((crashed || reply.statusCode === 503) && (named || !unclear) && { repeat: true }),
      ...(unclear && { mayHaveArrived: true, dispatchFailedBeforeDelivery: false }),
    } satisfies ReplyFailure;
  }

  type SentReply = NonNullable<ReturnType<Store['getDispatchedReply']>>;
  type Attempt = {
    kind: 'reply' | 'decide' | 'default';
    /** What it answers: a card, or finished work. */
    cardId: string;
    clientRequestId?: string; messageId: string;
    /** The person did not find an earlier try in the thread, and sends it again. */
    looked: boolean;
  };

  /**
   * Puts the ask that an answer is for into the ID of its message. That is the one the person saw, as their page says, or else the
   * one that the card shows. A repeat keeps the ID of its first try, which a version before this one may have sent without the ask,
   * so T3 has it once and it is found again.
   */
  function namingAsk(ids: ReplyIds, cardId: string, clientRequestId: string | undefined, seen: string | null | undefined): ReplyIds {
    const first = clientRequestId ? store.getDispatchedReply(cardId, clientRequestId)?.replyId : null;
    if (first && isSameReply(first, ids.messageId)) return { ...ids, messageId: first };
    const askId = seen === undefined ? store.getCardById(cardId)?.askMessageId : seen;
    return askId ? forAsk(ids, askId) : ids;
  }

  /**
   * Looks up an earlier try of this very reply or decision. It comes before every check of the card,
   * because the agent may have answered it since. 'recorded': its sender only missed the answer.
   * 'arrived' and 'absent' are what T3 says now. An absent one can go out again under the same ID, but
   * a slow T3 may still write it, so a refusal after it says that it may have arrived. Null: there was no
   * earlier try, or one that only the person can look for, such as one through the `t3` command, which T3
   * has under an ID of its own.
   */
  async function earlierTry(req: FastifyRequest, reply: FastifyReply, attempt: Attempt): Promise<
    { state: 'recorded'; sent: SentReply | null } | { state: 'arrived' | 'absent'; sent: SentReply } | null | 'answered'
  > {
    const { kind, cardId, clientRequestId, messageId, looked } = attempt;
    const sent = clientRequestId ? store.getDispatchedReply(cardId, clientRequestId) : null;
    // The ID names the words too. Other words under the same request are another message. A record from
    // before replies had an ID names none.
    if (sent?.replyId && sent.replyId !== messageId) return null;
    if (wentOut(clientRequestKey(clientRequestId, kind, cardId))) return { state: 'recorded', sent };
    if (!sent) return null;
    unclearTries.add(req);
    if (sent.messageId !== messageId) return null;
    let held: boolean | null;
    try {
      held = await environments.holds(sent.threadId, messageId);
    } catch (error) {
      if (!(error instanceof HostError)) throw error;
      // T3 cannot say. After the person's own look its history is read instead, which works without the connection.
      if (looked) return null;
      reply.code(error.status).send({ error: error.message });
      return 'answered';
    }
    return held === null ? null : { state: held ? 'arrived' : 'absent', sent };
  }

  /**
   * Whether a try goes over T3's connection, under our ID. After one that went out over it, the next does
   * so too, or not at all: only the person, who looked in the thread, may send it another way.
   */
  const goesByName = (earlier: object | null, { looked }: Attempt) =>
    (earlier !== null && !looked) || environments.namesReplies();

  /** The answer for a reply or a decision that T3 has from an earlier try, which may close its card or not. */
  function alreadySent(
    { kind, cardId, clientRequestId, messageId }: Attempt, sent: SentReply | null, message: string,
    { closes = false, itemsChanged = false, note = message, about }: {
      closes?: boolean; itemsChanged?: boolean; note?: string;
      /** How the history names what it answered, when that is no card. */
      about?: Pick<AuditEntry, 'targetType' | 'targetId' | 'summary'>;
    } = {}
  ) {
    const key = clientRequestKey(clientRequestId, kind, cardId);
    const before = store.getCardById(cardId);
    if (sent && closes && before && (before.askMessageId ?? null) === sent.askMessageId) finish(before, note, sent.sentAt);
    if (sent) store.finalizeDispatchedReply(sent.id, null);
    const card = store.getCardById(cardId);
    const keptOpen = card?.status === 'open';
    const askSuperseded = Boolean(card && sent && (itemsChanged || (card.askMessageId ?? null) !== sent.askMessageId));
    if (!wentOut(key) && reserveRequest(key, { retryUncertain: true })) {
      recordOutcome(key, 'confirmed');
      // The earlier try never heard that T3 took it, so nothing has told of it yet.
      store.recordAudit({
        action: { reply: 't3_reply', decide: 'card_decide', default: 'take_default' }[kind], targetType: 'card', targetId: cardId,
        // A card that is open or shows another ask by now has the title of that one, which nobody answered.
        summary: sentFrom[askSuperseded || keptOpen ? 'reply' : kind](card),
        ...about,
        detail: card?.kind === 'auth_grant' ? null : withoutReplyContext(message).slice(0, 240),
      });
      if (sent) sync.emitTimelineUpdated({ threadIds: [sent.threadId], dbChanged: true, updatedAt: new Date().toISOString() });
    }
    return {
      ok: true,
      keptOpen,
      allResolved: !keptOpen,
      askSuperseded,
      dispatchedMessage: message,
      messageId: sent?.messageId ?? messageId,
      snapshot: sync.emitSnapshot(),
    };
  }

  /**
   * What the confirmation of a draft, or a default, is for: the ask the person saw, named by its message.
   * Two windows that give it send one message, and the same question asked again takes one of its own.
   * So does the same question after they wrote something else to it, such as a question back.
   * A card with items sums up the defaults that are left, so its own default is gone once it is answered.
   */
  const askOf = (card: InboxCard, seen = card.askMessageId ?? null) => JSON.stringify([seen ?? card.askCreatedAt,
    card.items.length ? hashesOf(card.items) : card.recommendedDefault, cardDraft(card).body,
    store.repliesInOwnWords(card.id, seen)]);

  const takesAnswer = (card: InboxCard) => card.status === 'open' || isClosedByPlan(card);
  const closedMeanwhile = (card: InboxCard) => ({
    error: `This card closed ${isClosedByWords(card) ? `with what you wrote: “${closedByWords(card)!.words.slice(0, 80)}”`
      : 'because nothing on it waits for you any more'}. Look at it again before you send this.`,
    dispatchFailedBeforeDelivery: true,
  });
  /**
   * When the person pressed, by this computer's clock. Read as soon as a request is there, since what follows takes its time.
   * An age of more than a year comes from a clock that stood wrong.
   */
  const pressedAt = ({ waitedMs = 0 }: { waitedMs?: number }) => Date.now() - Math.min(waitedMs, 366 * 24 * 60 * 60_000);
  /** How long an answer goes out whatever the person wrote meanwhile, because its page may not have shown that yet. */
  const PRESS_IS_NEW_MS = 60_000;
  /** What a slow line can add to the age of an answer. Two answers of one page keep their order by themselves. */
  const SLOW_LINE_MS = 10_000;
  /**
   * Why an answer that waited for a connection does not go out any more, or null. The person wrote to the agent about the same
   * ask since, so the older words must not get there last.
   */
  function overtaken(card: InboxCard, { waitedMs = 0 }: { waitedMs?: number }, pressMs: number, { presses }: { presses: boolean }) {
    const words = waitedMs > PRESS_IS_NEW_MS ? answers.writtenSince(card, pressMs + SLOW_LINE_MS, presses) : null;
    return words === null ? null : {
      error: `You wrote ${words ? `“${words.slice(0, 80)}”` : 'to this agent'} meanwhile. Look at it again before you send this.`,
      dispatchFailedBeforeDelivery: true,
    };
  }

  /** Whether a card still shows an ask, as it was before its answer went out. The link may close it for that very answer. */
  function stillShows(fresh: InboxCard | null, asked: InboxCard): fresh is InboxCard {
    const ask = asked.askMessageId ?? null;
    const items = hashesOf(allItems(asked));
    return cardAskStillMatches(fresh, ask, items) || Boolean(fresh && linkedSource(fresh) && closedByThread(fresh) &&
      (fresh.askMessageId ?? null) === ask && cardItemsMatch(fresh, items));
  }

  /** The agent knows about the drafts of this card now, also when a sync closed the card meanwhile or gave it another draft. */
  const draftAnswered = (card: InboxCard, sentAt: string | undefined) => {
    const { id } = cardDraft(card);
    if (card.kind !== 'outbound_draft' || !id || !sentAt) return;
    store.answerDraft(id, card.id, sentAt);
    store.releaseDraftsOf(card);
  };

  /** Why the card of a paired link takes no answer from here, whatever its machine is doing, or null. */
  function refuseLinked(card: InboxCard, source: LinkedSource, { attachments, expectedTextHash }: {
    attachments?: readonly unknown[]; expectedTextHash?: string;
  } = {}) {
    const refused = (error: string, more = {}) => ({ error, dispatchFailedBeforeDelivery: true, ...more });
    if (closedByThread(card)) return refused(whyClosed(card.resolutionNote, source.environmentName));
    if (source.request) return refused(T3_ASKS, { requiresT3Action: true, threadLink: card.threadLink });
    // The agent can change its question in place, and a page may not have heard of it.
    if (expectedTextHash !== undefined && askTextHash(card) !== expectedTextHash) return refused(whyClosed(REWORDED, source.environmentName));
    if (attachments?.length && source.environmentId !== config.t3EnvironmentId) return refused(filesStayHere(source.environmentName));
    return null;
  }
  const filesStayHere = (machine: string) => `Files stay on this computer. Send your answer to ${machine} without them.`;

  /**
   * Claims a try and writes down what its message is, in one step and before T3 can have it. So Dusk can stop at
   * any moment, and the next try either finds the message or sends it. Null: an earlier one may have arrived, and
   * only the person can look for it. `again`: it was looked for. `named`: T3 gets the message under our ID.
   */
  function noteTry({ kind, cardId, clientRequestId, looked }: Attempt, ids: ReplyIds, to: Pick<InboxCard, 'threadId' | 'askMessageId'>, words: string,
    { again, named = true, openAsk = null }: { again: boolean; named?: boolean; openAsk?: string | null }
  ): { id: string; sentAt: string } | null {
    const name = named ? ids.messageId : null;
    try {
      return store.transaction(() => {
        if (!reserveRequest(clientRequestKey(clientRequestId, kind, cardId), { retryUncertain: again || looked })) return null;
        const prior = clientRequestId ? store.getDispatchedReply(cardId, clientRequestId) : null;
        const same = prior?.replyId === ids.messageId ? prior : null;
        if (same) store.repeatDispatchedReply(same.id, ids.messageId, name, hashReplyText(words));
        const sentAt = same?.sentAt ?? new Date().toISOString();
        const id = same?.id ?? store.recordDispatchedReply(to.threadId!, cardId, hashReplyText(words), sentAt,
          name, to.askMessageId ?? null, clientRequestId, ids.messageId);
        store.leavesAskOpen(id, openAsk);
        return { id, sentAt };
      });
    } catch {
      throw new ClientRequestStorageError();
    }
  }

  /**
   * Sends words to a thread over its machine's connection alone and under our own ID, so T3 has them once however often
   * they go out. `openAsk`: the ask that still waits after them. `deliver` returns what T3 calls the message. Returns that
   * and when it first went out, or null once `reply` says why it did not.
   */
  async function sendNamed(req: FastifyRequest, reply: FastifyReply, { card, attempt, ids, earlier, words, openAsk }: {
    card: Pick<InboxCard, 'threadId' | 'askMessageId'>; attempt: Attempt; ids: ReplyIds; earlier: { sent: SentReply | null } | null; words: string; openAsk: string | null;
  }, deliver: () => Promise<string>): Promise<{ sentAt: string; messageId: string } | null> {
    const fail = (error: HostError) => {
      const dispatchFailedBeforeDelivery = !(error instanceof UnknownOutcome);
      reply.code(error.status).send({ error: error.message, dispatchFailedBeforeDelivery });
      return null;
    };
    const { kind, cardId, clientRequestId } = attempt;
    const key = clientRequestKey(clientRequestId, kind, cardId);
    const record = noteTry(attempt, ids, card, words, { again: earlier !== null, openAsk });
    if (!record) return fail(new HostError(MAY_BE_THERE, 409));
    // Only the person's own look at the thread settles that the earlier try did not arrive.
    if (!earlier) unclearTries.delete(req);
    let messageId: string;
    try {
      messageId = await deliver();
      // Another window sent the same words, and the record of that message says all there is to say, unless T3
      // may still write an earlier try of this one.
      if (messageId !== ids.messageId && !earlier) store.deleteDispatchedReply(record.id);
    } catch (error) {
      if (!(error instanceof HostError)) throw error;
      // The next try still looks for one that went out.
      const forget = !(error instanceof UnknownOutcome) && !earlier;
      if (forget) store.deleteDispatchedReply(record.id);
      recordFailedAttempt(key, forget);
      return fail(error);
    }
    recordOutcome(key, 'confirmed');
    return { sentAt: record.sentAt, messageId };
  }

  /**
   * Sends an answer to a card of a paired link. `leavesOpen`: its ask still waits after it. `bare`: it approves or takes
   * a default, or its words do not say what they answer. `alike`: how another window may have worded it, which has an ID
   * of its own. `late`: why it comes too late, asked again right before it goes out.
   */
  async function sendOverLink(req: FastifyRequest, reply: FastifyReply, { source, leavesOpen, bare, alike = [], late, ...sending }: {
    card: InboxCard; source: LinkedSource; attempt: Attempt; ids: ReplyIds;
    earlier: { sent: SentReply | null } | null; words: string; leavesOpen: boolean; bare: boolean; alike?: string[]; late?: () => string | null;
  }): Promise<{ sentAt: string; messageId: string } | null> {
    const more = isClosedByPlan(sending.card);
    const refused = environments.keepsBack(source, more);
    if (refused) {
      reply.code(refused.status).send({ error: refused.message, dispatchFailedBeforeDelivery: true });
      return null;
    }
    const { words, ids } = sending;
    return sendNamed(req, reply, { ...sending, openAsk: leavesOpen ? source.askId : null }, () => environments.answer(source, words, ids, { bare, alike, more, late }));
  }

  /** Whether a card carries at least one plan-read brought message. */
  const hasBroughtMessage = (card: InboxCard): boolean =>
    allItems(card).some((item) => item.reading?.brings.some((b) => b.what === 'message'));

  /** Closes a card with what a person answered. Returns whether it still showed that ask. */
  function finish(asked: InboxCard, note: string, resolvedAt: string): boolean {
    const fresh = store.getCardById(asked.id);
    const shows = stillShows(fresh, asked);
    if (shows) {
      store.transaction(() => {
        store.updateCardStatus(asked.id, 'done', {
          resolutionNote: asked.kind === 'auth_grant' ? 'operator_confirmed' : note.slice(0, 140), resolvedAt,
        });
        store.reconcileWorkstreamsFromOpenCards();
      });
      if (hasBroughtMessage(asked)) sync.reconcileBroughtDrafts();
    }
    // The card says it in the person's words, so it closes before its ask on the link does.
    const source = linkedSource(asked);
    if (source) environments.answered(source);
    return shows;
  }

  /** The draft of a card as Comms has it. */
  function draftOf(card: InboxCard): CommsItem | null {
    const { id } = cardDraft(card);
    const item = id ? store.getCommsById(id) : null;
    return item?.direction === 'outbound_draft' && item.threadId === card.threadId ? item : null;
  }

  type CardReply = z.infer<typeof cardReplyRequestSchema>;

  /** Whether a reply leaves its card open: its sender says so, more than one question waits, or its words ask something back. */
  function leavesOpen(card: InboxCard, { message, markDone, confirmSent, questions }: CardReply): boolean {
    // Native T3 runtime requests (secret_request / user_input_request / approval_request) stay
    // open across plain chat replies and resolve only when T3 records a terminal item state.
    if (card.metadata?.t3RuntimeRequest || !markDone) return true;
    // Words on one row of a card never settle what another row asks.
    if (!confirmSent && questions?.length) {
      const answered = extractValidAnsweredDecisions(card);
      if (allItems(card).some((_, index) => !answered[index] && !questions.includes(index))) return true;
    }
    // One reply in words does not settle several questions.
    if (!confirmSent && store.asksSeveral(card)) return true;
    const all = allItems(card).length;
    const pending = all - Object.keys(extractValidAnsweredDecisions(card)).length;
    const unresolved =
      card.kind === 'auth_grant' ||
      card.kind === 'outbound_draft' ||
      all === 0 ||
      pending > 0;
    return unresolved && !confirmSent && (card.kind === 'auth_grant'
      ? isAuthFollowUp(message) || !isExplicitAuthCompletion(message)
      : isGeneralFollowUp(message));
  }

  /**
   * Has a plan read the words of a reply that goes out now, where one can. `closes` is what the word rules say, and `note` is
   * what the card closes with then. Null for a draft that went out, since that is a button.
   */
  const readWords = (card: InboxCard, { message, confirmSent, questions }: CardReply, pressMs: number, closes: boolean, note: string) => (confirmSent ? null
    : answers.begin(card, message, new Date(pressMs).toISOString(), {
      closes,
      close: (messageId, at) => {
        store.replyLeavesOpen(card.threadId!, messageId, null);
        finish(card, note, at);
      },
    }, questions?.length ? { toRead: questions, mayMove: false, wordsAlone: true, row: questions, pressed: leftAlone(card, questions) } : null));

  /** Whether a card still shows the items its sender saw, as the rules found them. In which words a plan has read them is all the same here. */
  const showsSameItems = (card: InboxCard, { expectedItems, expectedItemHashes }: Pick<CardReply, 'expectedItems' | 'expectedItemHashes'>) =>
    (!expectedItems || (card.items.length === expectedItems.length && card.items.every((item, idx) => {
      const seen = expectedItems[idx];
      return hashDecisionItem(item) === hashDecisionItem(seen) || (
        matchesCleanedMaskedText(item.ask, seen.ask) &&
        matchesCleanedMaskedText(item.context ?? '', seen.context ?? '') &&
        matchesCleanedMaskedText(item.defaultAction, seen.defaultAction) &&
        (item.deadlinePkt ?? null) === (seen.deadlinePkt ?? null)
      );
    }))) &&
    (!expectedItemHashes || isDeepStrictEqual(expectedItemHashes, hashesOf(card.items)));

  type CardRetry = { id: string; message: string; messageId: string | null; sentAt: string };

  // Verification in the composer can race a late CLI echo. Inspect the original
  // dispatch again before claiming its reservation, including after a restart.
  async function checkCardRetry(
    reply: FastifyReply, card: InboxCard, clientRequestId: string | undefined,
    message: string, unquotedMessage: string, others: string[] = []
  ): Promise<CardRetry | 'blocked' | undefined> {
    const threadId = card.threadId;
    if (!threadId) return;
    const receipts = () => store.getRecentDispatchedReplies(null, threadId).get(threadId) ?? [];
    // An assistant turn after the original send can add a new context prefix, and a plan that read the card since other labels.
    const variants = new Map([...others, message, unquotedMessage].map((text) => [hashReplyText(text), text]));
    const attempts = receipts().filter((r) =>
      r.cardId === card.id && r.clientRequestId === (clientRequestId ?? null) &&
      (clientRequestId || (r.askMessageId === (card.askMessageId ?? null) && variants.has(r.messageHash)))
    );
    if (!attempts.length) return;
    const block = () => {
      reply.code(409).send({
        error: 'Could not verify the previous delivery unambiguously. Check the thread in T3 before retrying.',
      });
      return 'blocked' as const;
    };
    const [prior] = attempts;
    if (attempts.length !== 1 || prior.askMessageId !== (card.askMessageId ?? null)) return block();
    const original = variants.get(prior.messageHash);
    if (!original) return block();

    const history: ThreadMessageItem[] = [];
    const limit = 40;
    let before: ThreadMessageItem | undefined;
    do {
      const page = await getThreadTimelineMessages(config, threadId, limit, before?.createdAt, before?.id);
      if (!page || page.some((m) => m.id === before?.id || !Number.isFinite(Date.parse(m.createdAt)))) return block();
      const turns = page.filter((m) => m.role === 'user');
      for (const turn of turns) {
        if (!turn.truncated || Date.parse(turn.createdAt) < prior.createdAtMs) continue;
        const full = await getThreadSingleMessage(config, threadId, turn.id);
        if (!full || full.truncated || full.id !== turn.id || full.role !== 'user') return block();
        turn.text = full.text;
      }
      history.unshift(...turns);
      before = page.length === limit ? page[0] : undefined;
    } while (before && Date.parse(before.createdAt) >= prior.createdAtMs);

    // Use the same one-receipt-per-turn attribution as the timeline. An exact
    // sibling ID belongs to that sibling. Competing unbound receipts are unsafe.
    const current = receipts();
    const foreignIds = new Set(current.filter((r) => r.id !== prior.id && r.messageId).map((r) => r.messageId));
    const echoes = markOperatorMessages(history, current).filter((m) =>
      !foreignIds.has(m.id) && Date.parse(m.createdAt) >= prior.createdAtMs &&
      hashReplyText(m.text) === prior.messageHash
    );
    // An ID of ours was written down before the send, so it says nothing about whether T3 has the message.
    const known = prior.messageId !== null && prior.messageId !== prior.replyId;
    const sentAt = new Date(prior.createdAtMs).toISOString();
    if (!echoes.length && !known) return { id: prior.id, message: original, messageId: null, sentAt };
    const [echo] = echoes;
    if (echoes.length !== 1 || !echo.id || !echo.sentByOperator || echo.dispatchedCardId !== card.id ||
        echo.dispatchedAskMessageId !== prior.askMessageId || echo.dispatchedRequestId !== prior.clientRequestId ||
        (prior.messageId && prior.messageId !== echo.id)) return block();
    return { id: prior.id, message: original, messageId: echo.id, sentAt };
  }

  function reserveCardRequest(
    key: string | null, retryInterrupted: boolean, retry?: CardRetry, retryReceipts?: readonly string[]
  ): boolean {
    const reserve = () => reserveRequest(key, { retryUncertain: Boolean(retry), retryInterrupted, retryReceipts });
    if (!retry?.messageId) return reserve();
    // Either both the client ID and the echo are final, or the retry remains uncertain.
    return store.transaction(() => {
      if (!reserve()) return false;
      store.finalizeDispatchedReply(retry.id, retry.messageId);
      if (key) store.finishClientRequest(key, 'confirmed');
      return true;
    });
  }

  /**
   * Tracks draft-version confirmation receipts whose T3 notification succeeded ('confirmed') or is
   * in flight / uncertain ('uncertain'). Both remain tied to the pending draft version until
   * reconciled (verified in T3 history, saved locally, or explicitly retried with confirmNotDelivered).
   * Confirmed entries are never evicted by newer uncertain entries.
   */
  const t3NotifiedReceipts = new Map<string, { status: 'confirmed' | 'uncertain'; createdAtMs: number }>();

  const getConfirmReceiptInfo = (
    keys: readonly string[]
  ): { status: 'confirmed' | 'uncertain'; createdAtMs: number } | null => {
    let inMemUncertain: number | null = null;
    for (const k of keys) {
      const entry = t3NotifiedReceipts.get(k);
      if (!entry) continue;
      if (entry.status === 'confirmed') return entry;
      inMemUncertain = inMemUncertain === null ? entry.createdAtMs : Math.min(inMemUncertain, entry.createdAtMs);
    }
    const dbInfo = store.getT3ConfirmReceiptInfo(keys);
    if (dbInfo?.status === 'confirmed') return dbInfo;
    if (inMemUncertain !== null || dbInfo?.status === 'uncertain') {
      const createdAtMs =
        inMemUncertain !== null && dbInfo?.status === 'uncertain'
          ? Math.min(inMemUncertain, dbInfo.createdAtMs)
          : (inMemUncertain ?? dbInfo!.createdAtMs);
      return { status: 'uncertain', createdAtMs };
    }
    return null;
  };
  const recordConfirmReceipts = (
    keys: readonly string[],
    status: 'confirmed' | 'uncertain' = 'confirmed'
  ): boolean => {
    const nowMs = Date.now();
    for (const k of keys) {
      const prev = t3NotifiedReceipts.get(k);
      if (prev?.status === 'confirmed' && status === 'uncertain') continue;
      if (!prev && t3NotifiedReceipts.size >= 4096) {
        // Evict only the oldest uncertain entry first; never drop an outstanding confirmed receipt
        // to make room for an uncertain one.
        let victimKey: string | undefined;
        for (const [ek, ev] of t3NotifiedReceipts) {
          if (ev.status !== 'confirmed') {
            victimKey = ek;
            break;
          }
        }
        if (victimKey !== undefined) {
          t3NotifiedReceipts.delete(victimKey);
        } else if (status === 'confirmed') {
          const oldest = t3NotifiedReceipts.keys().next().value;
          if (oldest !== undefined) t3NotifiedReceipts.delete(oldest);
        }
      }
      t3NotifiedReceipts.set(k, {
        status,
        createdAtMs: prev ? Math.min(prev.createdAtMs, nowMs) : nowMs,
      });
    }
    return store.recordT3ConfirmReceipts(keys, status);
  };
  const clearInMemoryConfirmReceipts = (keys: readonly string[]): void => {
    for (const k of keys) t3NotifiedReceipts.delete(k);
  };
  const reconcileUncertainConfirmInThread = async (
    threadId: string,
    expectedMessages: readonly string[],
    minTimestampMs: number,
    scope: {
      excludeCardIds: readonly string[];
      excludeCommsIds: readonly string[];
      excludeReceiptKeys: readonly string[];
      sourceMessageId: string | null;
      askFloorMs: number;
      contact: string | null;
      channel: string | null;
      fullText: string | null;
    }
  ): Promise<boolean> => {
    if (!Number.isFinite(minTimestampMs)) return false;
    const sinceIso = new Date(minTimestampMs).toISOString();
    // Refuse to auto-reconcile from generic confirmation text if ANY sibling draft or other
    // outbound-draft card on the same thread had confirmation/dispatch activity since reservation.
    if (
      store.hasOtherConfirmActivityOnThread(
        threadId,
        scope.excludeCardIds,
        scope.excludeCommsIds,
        sinceIso,
        scope.excludeReceiptKeys
      )
    ) {
      return false;
    }
    const ambiguity = store.getThreadDraftAmbiguity(threadId, {
      excludeCardIds: scope.excludeCardIds,
      excludeCommsIds: scope.excludeCommsIds,
      sinceIso,
      sourceMessageId: scope.sourceMessageId,
      contact: scope.contact,
      channel: scope.channel,
      fullText: scope.fullText,
    });
    const filteredExpected = expectedMessages.filter((msg) => {
      const norm = msg.trim().replace(/\s+/g, ' ').toLowerCase();
      if (!norm) return false;
      // Generic "Confirmed sent." cannot distinguish multiple drafts on the same thread.
      if (ambiguity.hasAnySibling && norm === 'confirmed sent.') return false;
      // Contact-only "Sent message to <contact>." cannot distinguish two drafts to the same contact.
      if (ambiguity.hasSameContactSibling && /^sent message to .+\.$/.test(norm)) return false;
      return true;
    });
    if (filteredExpected.length === 0) return false;
    try {
      const TIMELINE_LIMIT = 20;
      const timeline = (await getThreadTimelineMessages(config, threadId, TIMELINE_LIMIT))
        ?.map((m) => ({ ...m, text: readableText(m.text) }));
      if (!timeline || timeline.length === 0) return false;
      const expectedNorms = new Set(
        filteredExpected.map((m) => readableText(m).trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean)
      );
      const isDraftLikeAssistant = (text: string): boolean => {
        if (extractDraftBlocks(text).length > 0) return true;
        const parsed = parseClosingBlock(text);
        if (parsed && parsed.state === 'NEEDS YOU') {
          return /\b(?:draft|outbound|copy\s+and\s+send|ready\s+to\s+send|confirm\s+send(?:ing)?|send\s+(?:(?:this|the|a|an)\s*)?(?:message|email|whatsapp|reply|note|draft)|(?:email|whatsapp|message)\s+to\s+[a-z])\b/i.test(
            text
          );
        }
        const plain = text.replace(/[*_>#`]/g, '');
        return (
          /^---\s*draft\b/im.test(text) ||
          /^\s*draft(?:\s+(?:for|to|message|email|reply|whatsapp))?\s*[:,-]/im.test(plain) ||
          /\b(?:draft\s+(?:for|to)\s+[^:\n]{1,60}[:,]|outbound\s+draft\b|copy\s+and\s+send\b|ready\s+to\s+send\b)/i.test(
            plain
          )
        );
      };
      const extractDraftContacts = (text: string): string[] => {
        const contacts: string[] = [];
        let remaining = '';
        let lastIdx = 0;
        for (const m of text.matchAll(DRAFT_BLOCK)) {
          const body = m[3].trim();
          if (body.length > 5) {
            const c = m[1].trim().toLowerCase();
            if (c) contacts.push(c);
            const headerEnd = text.indexOf('**', m.index + 2) + 2;
            remaining += text.slice(lastIdx, m.index) + '\n';
            lastIdx = headerEnd > m.index ? headerEnd : m.index + m[0].length;
          }
        }
        remaining += text.slice(lastIdx);
        const plain = remaining.replace(/[*_>#`]/g, '');
        for (const pm of plain.matchAll(
          /\bdraft(?:\s+(?:email|whatsapp|message|reply|note))?\s+(?:for|to)\s+(?=\S)([^,\n:]{2,60}?)(?=\s*\((?:via\s+)?(?:email|whatsapp|slack|missive|sms|linkedin|teams|message|chat)\)|[,\n:]|$)/gi
        )) {
          const c = pm[1].trim().toLowerCase();
          if (c) contacts.push(c);
        }
        return contacts;
      };
      const matchesContactBoundary = (haystack: string, needle: string): boolean => {
        const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?<![a-z0-9@._-])${escaped}(?![a-z0-9@._-])`, 'i').test(haystack);
      };
      const doesUserMessageResolvePriorDraft = (
        betweenText: string,
        priorDraftText: string
      ): boolean => {
        const norm = betweenText.trim().replace(/\s+/g, ' ').toLowerCase();
        if (!norm) return false;
        const priorContacts = extractDraftContacts(priorDraftText);
        if (norm === 'confirmed sent.') {
          // A single unscoped confirmation cannot resolve a multi-contact draft message.
          return priorContacts.length <= 1;
        }
        const priorNorm = priorDraftText.replace(/[*_>#`]/g, '').toLowerCase();
        const sentTo = norm.match(/^sent message to (.+)\.$/);
        if (sentTo) {
          const target = sentTo[1].trim();
          if (!target) return false;
          if (priorContacts.length > 0) {
            return priorContacts.length === 1 && priorContacts[0] === target;
          }
          return matchesContactBoundary(priorNorm, target);
        }
        if (/^revise the draft\b|\brevise\s+(?:the\s+|that\s+|this\s+)?draft\b/i.test(norm)) {
          const revTarget = norm.match(
            /\brevise\s+(?:the\s+|that\s+|this\s+)?draft(?:\s+(?:email|whatsapp|message|reply|note))?\s+(?:for|to)\s+([^:\n,]+?)(?=(?:\s*[:,\n]|\.\s|\.$|$))/i
          );
          if (revTarget) {
            const target = revTarget[1].trim();
            if (!target) return false;
            if (priorContacts.length > 0) {
              return priorContacts.length === 1 && priorContacts[0] === target;
            }
            return matchesContactBoundary(priorNorm, target);
          }
          return priorContacts.length <= 1;
        }
        return false;
      };
      const targetSnippet = (scope.fullText ?? '').trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 60);

      // Detect any unsynced sibling draft ask directly in the live T3 timeline so a draft created
      // and confirmed in T3 before sync runs can never falsely approve an earlier timed-out draft.
      const ordered = timeline
        .map((msg, idx) => ({ msg, idx, ms: Date.parse(msg.createdAt) }))
        .sort((a, b) => {
          const aOk = Number.isFinite(a.ms);
          const bOk = Number.isFinite(b.ms);
          if (aOk && bOk && a.ms !== b.ms) return a.ms - b.ms;
          if (aOk && bOk && a.ms === b.ms && a.msg.role !== b.msg.role) {
            return a.msg.role === 'assistant' ? -1 : 1;
          }
          return a.idx - b.idx;
        });

      // If the 20-message page was truncated after the reservation (or after the original ask
      // without including the ask itself), earlier intervening drafts could have been dropped.
      if (timeline.length >= TIMELINE_LIMIT) {
        const oldestMs = ordered[0]?.ms ?? NaN;
        if (!Number.isFinite(oldestMs) || oldestMs >= minTimestampMs) return false;
        if (
          scope.sourceMessageId &&
          !ordered.some((o) => o.msg.id === scope.sourceMessageId) &&
          Number.isFinite(scope.askFloorMs) &&
          oldestMs > scope.askFloorMs
        ) {
          return false;
        }
      }

      for (let i = 0; i < ordered.length; i++) {
        const { msg, ms: echoMs } = ordered[i];
        if (msg.role !== 'user') continue;
        if (!Number.isFinite(echoMs) || echoMs < minTimestampMs) continue;
        const norm = (msg.text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
        if (!expectedNorms.has(norm)) continue;
        const echoHash = hashReplyText(msg.text ?? '');
        const priorMatchingEchoes: { id: string; ms: number }[] = [];
        for (let p = 0; p < i; p++) {
          const pm = ordered[p];
          if (pm.msg.role !== 'user' || !Number.isFinite(pm.ms)) continue;
          if (hashReplyText(pm.msg.text ?? '') === echoHash) {
            priorMatchingEchoes.push({ id: pm.msg.id, ms: pm.ms });
          }
        }
        if (
          store.isMessageDispatchedByOtherCard(threadId, msg.id, scope.excludeCardIds, {
            messageHash: echoHash,
            minTimestampMs,
            echoMs,
            priorMatchingEchoes,
          })
        ) {
          continue;
        }

        // 1. Any intervening turn between reservation and this echo indicates newer thread activity
        //    (such as a new draft created before sync) rather than an isolated echo of our retry.
        let hasInterveningTurn = false;
        for (let j = 0; j < i; j++) {
          const prior = ordered[j];
          if (!Number.isFinite(prior.ms) || prior.ms < minTimestampMs) continue;
          if (scope.sourceMessageId && prior.msg.id === scope.sourceMessageId) continue;
          hasInterveningTurn = true;
          break;
        }
        if (hasInterveningTurn) continue;

        // 2. Check for any other unconfirmed draft-like assistant message earlier in the timeline
        //    (created directly in T3 before sync, even slightly before reservation).
        let unconfirmedOtherDrafts = 0;
        for (let j = 0; j < i; j++) {
          const prior = ordered[j];
          if (prior.msg.role !== 'assistant') continue;
          if (scope.sourceMessageId && prior.msg.id === scope.sourceMessageId) continue;
          const text = prior.msg.text ?? '';
          if (!isDraftLikeAssistant(text)) continue;
          if (
            !scope.sourceMessageId &&
            targetSnippet.length >= 12 &&
            text.trim().replace(/\s+/g, ' ').toLowerCase().includes(targetSnippet)
          ) {
            continue;
          }
          // Ignore historical drafts already locally completed/archived before reservation.
          if (store.isMessageLocallyResolvedBefore(threadId, prior.msg.id, sinceIso)) {
            continue;
          }
          // Ignore historical drafts already followed by a confirmation, revision request, or DONE
          // before reservation.
          let resolvedBeforeReserve = false;
          for (let k = j + 1; k < i; k++) {
            const between = ordered[k];
            if (!Number.isFinite(between.ms) || between.ms >= minTimestampMs) break;
            if (
              between.msg.role === 'user' &&
              doesUserMessageResolvePriorDraft(namedReply(between.msg.text ?? '')?.words ?? between.msg.text ?? '', text)
            ) {
              resolvedBeforeReserve = true;
              break;
            }
            if (between.msg.role === 'assistant' && /^\s*DONE\b/m.test(between.msg.text ?? '')) {
              resolvedBeforeReserve = true;
              break;
            }
          }
          if (!resolvedBeforeReserve) unconfirmedOtherDrafts++;
        }
        if (unconfirmedOtherDrafts > 0) continue;

        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const cardAskStillMatches = (
    fresh: ReturnType<typeof store.getCardById>,
    expectedAskMessageId: string | null,
    expectedItemHashes: string[],
    allowSnoozed = false
  ): boolean => {
    if (!fresh) return false;
    if (!takesAnswer(fresh) && !(allowSnoozed && fresh.status === 'snoozed')) return false;
    if ((fresh.askMessageId ?? null) !== expectedAskMessageId) return false;
    return cardItemsMatch(fresh, expectedItemHashes);
  };

  // Health probe
  const build = readBuildId();
  // Read once, because a new build writes over the file while this one still runs.
  const version = readVersion(undefined, REPO_ROOT);
  app.get('/api/health', async (req): Promise<HealthResponse> => {
    // For the page of somebody who is not let in. It names nobody but the visitor, and only one whom
    // Tailscale does not let in: a phone of the owner's that was signed out needs a code.
    const { as, login } = config.apiToken ? { as: null, login: null } : await visitor(req);
    return {
      ok: true,
      syncedAt: sync.syncedAt,
      authRequired: Boolean(config.apiToken),
      ...(login && !as ? { tailscaleLogin: login } : {}),
      capabilities: hostAdapters.capabilities(),
      ...(build ? { build } : {}),
    };
  });

  app.get('/api/about', async (_req, reply): Promise<AboutResponse> => {
    reply.header('Cache-Control', 'private, no-store');
    return { version, updateCommand: commandOf(folderOf(REPO_ROOT), 'update.sh') };
  });

  registerRestartRoutes(app, createRestarter({ close: () => app.close(), root: REPO_ROOT, ...opts?.restart }));

  const insideCommand = insideT3Command(REPO_ROOT, config);
  const insideT3 = new InsideT3({
    run: insideCommand.run, hasApp: () => t3AppInstalled(), t3DataDir: config.t3DataDir, store, timers: !opts?.disableTimer, ...opts?.insideT3,
  });
  registerInsideT3Routes(app, insideT3);
  app.addHook('onReady', async () => insideT3.start());

  const trackerWorkstreams = registerTrackerWorkstreamsRoutes(app, {
    config, contexts, workspaceForRepo: repo => matchWorkspace(config, repo),
    workspaceForAccount: (repo, route) => linkedItemWorkspace(config, route, { title: repo, where: null }),
    // Set once the connector store is up, further down. Settings files still win.
    linkedAccess: () => sync.linkedAccounts?.trackerAccess() ?? null,
    broadcast: (event) => pages.send('workstreams_updated', event),
    listening: () => pages.size > 0,
    refreshMs: opts?.disableTimer ? 0 : WORKSTREAMS_REFRESH_MS,
    onRead: (isOver) => foundWorkstreams.noticed(isOver),
    onPulls: (open) => knownPulls.takeBoard(open),
    ...opts?.trackerDeps,
  });
  const finished = new Finished({
    store, here: () => config.t3EnvironmentId, threads: environments, changed: () => foundWorkstreams.noticed(),
    warn: (err) => app.log.warn({ err }, 'The finished work could not be read'),
  });
  const foundWorkstreams = new FoundWorkstreams({
    store, config, finished,
    machines: () => environments.threadLists(),
    tools: trackerWorkstreams,
    source: workSource({ config, store, contexts, pulls: knownPulls, tools: trackerWorkstreams, machines: environments }),
    settled: (ms) => environments.settled(ms),
    // The plans and the settings of tidying are up further down. Nothing asks before that.
    sorter: pickedSorter({
      config, sorter: () => sortingPlan({ config, onboarding, automation }), planner: { candidates: (options) => maintenancePlanner.candidates(options) },
      byItself: () => automation.settings.intervalMinutes > 0,
    }),
    announce: (event) => pages.send('workstreams_found', event),
    workChanged: () => workMessages.noticed(),
    listening: () => pages.size > 0,
    refiled: () => sync.announce(),
    counted: () => sync.announce(),
    visibilityChanged: () => sync.emitSnapshot(),
    warn: (err) => app.log.warn({ err }, 'The workstreams could not be sorted'),
  });
  registerFoundWorkstreamsRoutes(app, foundWorkstreams);
  const workMessages = new WorkMessages({
    store, found: foundWorkstreams, people: sync.people, device: () => config.t3EnvironmentId, hiddenGroups: () => contexts.hiddenGroups(),
    workspaceOf: (group) => listContexts(config.workspaces).find(({ id }) => id === group)?.workspaceIds[0] ?? fallbackWorkspaceId(config),
    changed: () => foundWorkstreams.announce(),
    wrote: () => sync.emitSnapshot(),
    warn: (err) => app.log.warn({ err }, 'The messages about the workstreams could not be read'),
  });
  registerWorkMessagesRoutes(app, workMessages);
  sync.subscribe(() => foundWorkstreams.noticed());
  knownPulls.onNews = () => foundWorkstreams.pullsMoved();
  environments.onWork(() => { if (pages.size > 0) foundWorkstreams.noticed(); });
  sync.workDone = () => foundWorkstreams.done;

  const flow = config.flowFile ? new FlowFile(config.flowFile, () => {
    if (sync.flow?.list) sync.nameFlowThreads(sync.flow.list.threads);
    sync.announce();
  }, opts?.flowOpen) : undefined;
  if (flow) {
    sync.flow = flow;
    app.addHook('onReady', async () => { void flow.start(!opts?.disableTimer); });
    app.addHook('preClose', async () => flow.close());
  }
  app.get('/api/flow', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (!flow?.body) return reply.code(404).send({ error: 'Flow has no list yet.' });
    return reply.type('application/json; charset=utf-8').send(flow.body);
  });

  const flowAnswers = flow && createFlowAnswers({
    store, list: () => flow.list, refresh: () => flow.latest(), changed: () => sync.announce(), deliver: deliverFlow,
  });
  if (flowAnswers) {
    sync.flowAnswers = flowAnswers.snapshot;
    app.addHook('onReady', async () => flowAnswers.resume());
    app.addHook('preClose', async () => flowAnswers.stop());
  }

  app.post('/api/flow/answers', async (req, reply) => {
    if (!flowAnswers) return reply.code(404).send({ error: 'Flow has no list yet.' });
    const press = flowAnswerRequestSchema.safeParse(req.body);
    if (!press.success) return reply.code(400).send({ error: 'Choose a question and an answer or write your own.' });
    const result = flowAnswers.take(press.data);
    return 'error' in result ? reply.code(409).send(result) : result;
  });

  const flowUndo = z.object({ id: z.string().min(1).max(100) });
  app.post('/api/flow/answers/undo', async (req, reply) => {
    if (!flowAnswers) return reply.code(404).send({ error: 'Flow has no list yet.' });
    const press = flowUndo.safeParse(req.body);
    if (!press.success) return reply.code(400).send({ error: 'Choose an answer to take back.' });
    return { fate: flowAnswers.undo(press.data.id) };
  });

  // Full live snapshot. `?includeHidden=1` returns the rows of hidden groups too.
  app.get('/api/snapshot', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { includeHidden } = req.query as { includeHidden?: string };
    if (includeHidden !== '1' && includeHidden !== 'true') return sync.buildSnapshot();
    // Without a name, because no page shows these rows and nothing may lead on from here
    return { ...sync.buildSnapshot({ includeHidden: true }), snapshotSeq: undefined };
  });

  /**
   * Cards that a page does not have, such as one that closed long ago while words for it wait in the browser, as the
   * snapshot would show them. `gone` are those that Dusk has no more. One of a hidden group is in neither.
   */
  app.get('/api/cards/closed', async (req) => {
    const id = z.string().min(1).max(MAX_CARD_ID_LENGTH);
    const { id: asked } = z.object({ id: z.union([id.transform((one) => [one]), z.array(id).max(100)]) }).strict().parse(req.query);
    // Asked before a card is read, because that brings the group of each up to date.
    const hidden = contexts.hiddenGroups();
    const found = store.listCardsForPage([...new Set(asked)]).filter(card => flow || !isFlowCard(card));
    const there = new Set(found.map((card) => card.id));
    return {
      cards: cardsForView(found, hidden).map((card) => environments.asShown(sync.asShown(card))),
      gone: [...new Set(asked)].filter((one) => !there.has(one)),
    };
  });

  registerContextRoutes(app, { contexts, sync, changed: () => foundWorkstreams.announce() });
  registerWhatsAppRoutes(app, { whatsapp, sync });
  const comms = {
    store, people: sync.people, summaries: new CommsSummaries(store), linkedWork: new LinkedWork(store, environments.liveThreads), config,
    hiddenGroups: () => contexts.hiddenGroups(),
  };
  registerCommsPeopleRoutes(app, comms);

  // One planner for setup's list and the runs, so the plan setup recommends is the one a run would try first.
  const maintenancePlanner = new MaintenancePlanner({
    profile: () => t3ProfileOnDisk(config),
    getCatalog: async (fresh, t3) => {
      // T3's own answer over the paired connection names every plan, the ones it has by itself too.
      if (t3?.length) return { providers: catalogService.fromT3(store, t3), live: true };
      const { providers, changed, source } = await catalogService.getCatalog(store, { forceRefresh: fresh });
      if (changed) broadcastCatalog(providers);
      return { providers, live: source === 'live' };
    },
    t3Limits: () => environments.localProviderLimits(),
    t3Sent: () => environments.localLimitsSent(),
    t3Connected: () => environments.localConnected(),
    settingsUnread: () => t3SettingsUnread(config),
    listSubscriptions: () => store.listSubscriptions(),
    problem: (id) => tidyingProblem(config, id),
    look: (ids, fresh) => askVersions(config, ids, fresh),
    profileProblem: () => t3ProfileProblem(config),
    withoutT3: () => withoutT3(config),
  });
  const automation = new AutomationService(store, config, () => sync.announce(), maintenancePlanner, comms);
  automation.declinedPlan = () => {
    const { status, preferences, committedPreferences } = onboarding.read();
    return committedPreferences?.declinedPlan === true || (status === 'skipped' && preferences.declinedPlan === true);
  };
  automation.canLook = () => connectedPlaces.some((places) => places.isConnected?.() ?? true);
  planAtOnce = new PlanAtOnce({ config, store, automation });
  const commsTurns = new CommsTurns({
    store,
    config,
    askAtOnce: planAtOnce.ask,
    ...opts?.readTurns,
    hasPlan: () => Boolean(opts?.readTurns) || automation.mayAskAtOnce,
    mayRead: (row) => config.workspaces.some(({ id }) => id === row.workspace) && !isHidden(row, contexts.hiddenGroups()),
    isEnabled: () => automation.settings.enabled && automation.settings.tasks.some((t) => t.id === 'reconcile_comms' && t.enabled),
    onChanged: () => sync.mailsJudged(),
  });
  automation.setCommsTurns(commsTurns);
  sync.setCommsTurns(commsTurns);
  sync.tidyingFault = (subscriptions) => maintenancePlanner.fault(automation, subscriptions);
  sync.tidyingUpdatedAt = () => automation.updatedAt;
  sync.tidies = () => automation.busy;
  const planSaved = watchSorter({ config, onboarding, automation }, () => foundWorkstreams.sorterChanged());
  /** Asks in Needs You for the plan that tidying waits for. Whoever turned it off, or runs it by hand alone, is asked by their press. */
  const askForPlan = () => {
    // The first pairing can end after the server did, and what is stored cannot be read then.
    if (automation.isStopping) return;
    const { enabled, intervalMinutes, provider } = automation.settings;
    if (enabled && intervalMinutes > 0 && !provider) void automation.choosePlan().then(() => sync.announce()).catch(() => {});
  };
  // An install with no tidying plan, such as one upgraded from the rules-only choice, is asked to pick
  // one in Needs You once this device's T3 has had time to report its quota. Nothing is saved for it,
  // and nothing goes to a model until the person picks. A new install waits for setup.
  if (t3Consented() && !opts?.disableTimer) setTimeout(askForPlan, UPGRADE_PICK_DELAY_MS).unref();
  // Setup without a T3 has no step for the plan. Once this computer's first T3 is connected and has looked at its plans,
  // Needs You asks for one. Somebody who just got T3 signs in there later, so what is offered follows each list T3 sends.
  environments.onFirstPlans((plans) => {
    if (setupOver() && !plans.some(unread)) askForPlan();
  });
  let automationInterval: NodeJS.Timeout | undefined;
  let scheduledRun: Promise<void> | undefined;
  function configureAutomationTimer() {
    clearInterval(automationInterval);
    const { enabled, intervalMinutes } = automation.settings;
    if (opts?.disableTimer || !enabled || !intervalMinutes) return;
    automationInterval = setInterval(() => {
      if (scheduledRun) return;
      scheduledRun = automation.run(undefined, true).then(() => {}, () => {
        app.log.warn('Scheduled automation failed');
      }).finally(() => { scheduledRun = undefined; });
    }, intervalMinutes * 60_000);
    automationInterval.unref();
  }

  // The plans of the T3 on this computer and the room they have, for Health. `?fresh=1` asks T3 again.
  app.get('/api/plans', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return maintenancePlanner.plans({ fresh: (req.query as { fresh?: string }).fresh === '1' });
  });

  app.get('/api/automation/settings', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { settings: automation.settings };
  });

  // The plans tidying can run on, best first, as setup's tidying step lists them. `fresh=1` asks T3 again.
  app.get('/api/automation/plans', async (req, reply) => {
    const { fresh } = z.object({ fresh: z.string().max(5).optional() }).parse(req.query);
    reply.header('Cache-Control', 'private, no-store');
    return {
      plans: await listTidyingPlans(
        maintenancePlanner,
        { profile: () => t3ProfileOnDisk(config), inUse: () => automation.planInUse() },
        { fresh: fresh === '1' }
      ),
    };
  });

  app.patch('/api/automation/settings', async (req, reply) => {
    // Any change to the plan names the T3 profile the page listed it under, and is saved only while
    // that is still the profile on disk. `sorting` says that the page named what sorting the work sends.
    const { profile, sorting, discovery, looking, ...patch } = automationSettingsPatch
      .extend({
        profile: z.string().min(1).max(200).optional(),
        sorting: z.literal(true).optional(),
        discovery: z.literal(true).optional(),
        looking: z.literal(true).optional(),
      }).parse(req.body);
    if (touchesPlan(patch) && !profile) {
      return reply.code(400).send({ ok: false, error: 'Reload Settings and pick the plan again: this request did not say which T3 profile its plans came from.' });
    }
    try {
      const settings = automation.update(patch, { profile, sorting, discovery, looking });
      if (!settings.enabled || !automation.planInUse()) asks.forget();
      if (!commsTurns.mayRead()) commsTurns.releaseUnasked();
      if (touchesPlan(patch)) {
        const plan = automation.planInUse();
        onboarding.planPicked(plan && { plan, profile: settings.profile, ...(settings.sorting && { sorting: true }), ...(settings.discovery && { discovery: true }), ...(settings.looking && { looking: true }) });
        if (plan) commsTurns.look();
      }
      configureAutomationTimer();
      planSaved();
      sync.announce();
      return { ok: true, settings };
    } catch (error) {
      if (!(error instanceof PickProfileChangedError)) throw error;
      // The page's plans are out of date: offer again from the profile T3 uses now, before replying,
      // so the page's next read of the settings carries that offer.
      await automation.choosePlan().catch(() => {});
      sync.announce();
      return reply.code(409).send({ ok: false, error: error.message, settings: automation.settings });
    }
  });

  app.post('/api/automation/run', async (req) => {
    const { taskId } = z.object({
      taskId: z.string().refine(isAutomationTask, 'Unknown automation task').optional(),
    }).strict().parse(req.body ?? {});
    const result = await automation.run(taskId);
    // Cards of hidden groups are tidied too, but the page has none of them, so it could neither show nor undo that.
    // Asked before a card is read, because that brings the group of each up to date.
    const hidden = contexts.hiddenGroups();
    const closed = result.closed.filter(({ id }) => {
      const card = store.getCardById(id);
      return card !== null && cardsForView([card], hidden).length > 0;
    });
    return { ...result, closed, snapshot: sync.buildSnapshot() };
  });

  registerOnboardingRoutes(app, {
    store: onboarding,
    scanner: new OnboardingScanner({
      config,
      store,
      machineThreads: () => environments.threadLists(),
      machinesSettled: () => environments.settled(MACHINE_SETTLE_MS),
      getCatalog: async () => {
        const { providers, changed } = await catalogService.getCatalog(store);
        if (changed) broadcastCatalog(providers);
        return providers;
      },
      planner: maintenancePlanner,
      tidyingPlanInUse: () => automation.planInUse(),
    }),
    config,
    onCommit: async (preferences) => {
      applyPersonZone(preferences);
      push.choicesChanged();
      // Finishing setup is the operator's consent to add this device. It runs in the background:
      // T3 may still be starting, and the next tries wait for it.
      const registering = environments.registerLocal();
      // Only a plan the person agreed to on the tidying step becomes their pick, and only while the
      // T3 profile it was read under is still the one on disk. Otherwise tidying waits and Needs You asks.
      const consent = consentFor(preferences.maintenanceConsent, preferences.maintenanceModel);
      const maintenance = consent && consent.profile === t3ProfileOnDisk(config) ? maintenanceToAutomationPatch(consent.plan) : null;
      if (maintenance) {
        // Recorded under the profile just checked, not one read from disk a moment later.
        automation.update(automationSettingsPatch.parse(maintenance), { profile: consent!.profile, sorting: consent!.sorting, discovery: consent!.discovery, looking: consent!.looking });
        configureAutomationTimer();
        commsTurns.look();
      } else {
        // A finish whose reply was lost may already have started a plan. Clear it as Settings does.
        if (preferences.declinedPlan && automation.planInUse()) {
          automation.update({ provider: '', model: '', effort: null }, { profile: t3ProfileOnDisk(config) });
          asks.forget();
          if (!commsTurns.mayRead()) commsTurns.releaseUnasked();
          configureAutomationTimer();
        }
        // No pick: ask in Needs You once this device's first pairing try is over, so the card can
        // read T3's quota, rather than at the next scheduled run.
        void registering.catch(() => {}).then(askForPlan);
      }
      sync.announce();
    },
    onSaved: planSaved,
  });

  // Manual sync trigger
  app.post('/api/sync', async (req) => {
    const { everything } = z.object({ everything: z.boolean().optional() }).parse(req.body ?? {});
    catalogService.invalidate();
    const snap = await sync.syncNow(false, { everything });
    return snap;
  });

  // Live SSE stream
  app.get('/api/events', (req, reply) => {
    if (pages.size >= MAX_SSE_CLIENTS) {
      return reply.code(429).send({ error: 'Too many active event streams' });
    }
    reply.hijack();
    // No hook sees this answer.
    for (const [name, value] of Object.entries(NOT_FOR_OTHER_PAGES)) reply.raw.setHeader(name, value);
    // A page from before an update of the server names nothing and gets whole states, as it knows them.
    const { changes, since, open } = req.query as { changes?: unknown; since?: unknown; open?: unknown };
    const { letInAs: mark } = req;
    pages.open(req.raw, reply.raw, { changes: changes === '1', since, open }, () => mark !== null && stillLetIn(mark) !== false);
    // A browser that connects or reconnects gets T3 read again, not answers kept from earlier.
    // A pass already running refuses the forced read, so what is kept is dropped first and the next
    // tick reads everything.
    // While no page was open, nobody heard what the machines sent.
    foundWorkstreams.noticed();
    if (fastWatchEnabled) {
      sync.forgetKeptT3Reads();
      void sync.syncT3Fast({ force: true }).catch((err) => console.warn('[sync] T3 read on connect failed:', err));
    }
  });

  // ---- Card Actions ----

  const asksNothing = { error: 'This card asks no question, so there is nothing to answer.', dispatchFailedBeforeDelivery: true };
  const staysOpen = { error: 'This card closes by itself once its cause is gone. Snooze it to deal with it later.' };

  /**
   * An agent that knows no lanes is told none, also when a page from before an update still sends one. The IDs of
   * a try are made from the lane the page sent, so one from before the kit went is still found when it is repeated.
   */
  const withKnownLane = <T extends { lane?: 'min' | 'max' | null }>(body: T): T =>
    hostAdapters.lanes.isAvailable() ? body : { ...body, lane: null };

  /** Starts the agent of a request, which its card shows from then on. */
  async function startFor(request: KeptRequest, isQuiet = false): Promise<StartAnswer> {
    const { environmentId, projectId, plan, worktree, text } = request;
    const got = await startOnMachine(environmentId, request.press, {
      projectId, message: text, ...(plan && { plan }), ...(worktree && { worktree: 'HEAD' }),
    }, request.words, isQuiet);
    if (got.code === 200) cardRequests.kept.started(request);
    // T3 made no thread of it, so the card is as before. While nobody knows, it stays with this request.
    else if (!(got.answer as ReplyFailure).mayHaveArrived) cardRequests.kept.drop(request);
    return got;
  }

  const NOT_UPLOADED = { error: 'Attachment path must be a valid uploaded file' };
  /** Puts the lane before a message and names its files after it. Null when one of them was not uploaded here. */
  function partsAround({ lane, attachments }: Pick<CardReply, 'lane' | 'attachments'>): ((text: string) => string) | null {
    const files = attachments.map(({ path }) => resolveUploadedAttachmentPath(path, uploadsDir));
    if (files.includes(null)) return null;
    return (text) => [
      ...(lane ? [`${lane} lane`] : []), text, ...(files.length > 0 ? [`Attached files:\n${files.map((path) => `- ${path}`).join('\n')}`] : []),
    ].join('\n\n');
  }

  /**
   * Words on a card that no thread waits behind. What they want done with the card itself, such as to put it off, the app
   * does. For the rest the first ones start an agent, and later ones go to its thread. Each try of a press is the same to the
   * app and to T3, so it moves the card once and starts one agent, whatever gets lost on the way.
   */
  async function replyWithoutThread(req: FastifyRequest, reply: FastifyReply, card: InboxCard, body: CardReply, sentLane: CardReply['lane']) {
    const { message, start, tasks, clientRequestId: press = crypto.randomUUID() } = body;
    /** Whether nothing of this press went out before. Known once the tries before this one were looked up. */
    let isFirst = false;
    const refuse = (error: string, { code = 409, needsEdit }: { code?: number; needsEdit?: true } = {}) => reply.code(code).send({
      error, dispatchFailedBeforeDelivery: true, ...(isFirst && { mayHaveArrived: false }), ...(needsEdit && { needsEdit }),
    });
    const sent = (messageId: string) => ({
      ok: true, keptOpen: true, allResolved: false, askSuperseded: false, dispatchedMessage: message, messageId, snapshot: sync.emitSnapshot(),
    });
    /** Null once `reply` says why no agent starts. */
    const begin = async (request: KeptRequest) => {
      const { code, answer } = await startFor(request);
      if (code === 200) return sent(request.messageId);
      reply.code(code).send(answer);
      return null;
    };

    let order = cardOrders.of(card.id, press, message);
    /** The answer once the app did its part. That comes last, so without an agent for the rest nothing of it is done. */
    const carriedOut = (one: KeptOrder, answer: object = { ok: true, allResolved: false, askSuperseded: false, dispatchedMessage: message, messageId: null }) => {
      const already = one.moved !== null;
      const moved = cardOrders.carryOut(one, card.id, message, tasks);
      if (!already && moved.back) environments.cardsMoved();
      return { ...answer, keptOpen: store.getCardById(card.id)?.status === 'open', moved, snapshot: sync.emitSnapshot() };
    };
    const withOrder = (answer: object | null) => (!answer ? reply : order ? carriedOut(order, answer) : answer);
    /** What nobody else has to do. Words about tasks that are gone are for none of those that stand there now. */
    const byItself = (one: KeptOrder) => {
      if (!one.moved && isHidden(card, contexts.hiddenGroups())) return refuse(HIDDEN_CARD);
      if (!one.moved && cardRequests.areGone(card, tasks)) return refuse(TASKS_CHANGED, { needsEdit: true });
      return carriedOut(one);
    };
    if (order && !order.order.needsAgent) return byItself(order);

    const words = [...(body.lane ? [`${body.lane} lane`] : []), message].join('\n\n');
    const same = cardRequests.kept.pressed(press, words);
    if (same?.startedAt) return withOrder(sent(same.messageId));
    if (same) {
      const isOthers = (cardRequests.agentOf(card) ?? same).threadId !== same.threadId;
      const kept: Refused | null = isOthers
        ? { refused: 'Another agent works on this card by now. Edit your words to send them to that one.', needsEdit: true }
        : cardRequests.outOfSight(card, same);
      if (!kept) return withOrder(await begin(same));
      // T3 may have them, and then another agent would do again what they ask for.
      unclearTries.add(req);
      return refuse(kept.refused, kept);
    }
    const ids = replyIds('reply', card.id, press, message, sentLane ?? '', ...body.attachments.map((att) => att.path));
    const attempt: Attempt = { kind: 'reply', cardId: card.id, clientRequestId: press, messageId: ids.messageId, looked: body.confirmNotDelivered };
    const earlier = await earlierTry(req, reply, attempt);
    if (earlier === 'answered') return reply;
    if (earlier && earlier.state !== 'absent') {
      if (earlier.sent) cardRequests.heard(earlier.sent.threadId, card, tasks);
      return withOrder(alreadySent(attempt, earlier.sent, message));
    }
    isFirst = !unclearTries.has(req);
    if (card.status !== 'open') return refuse('This card is no longer open');
    if (isMessageCard(card)) return refuse('Nothing was sent. This is somebody\'s message, and you answer it in Comms.');
    if (isHidden(card, contexts.hiddenGroups())) return refuse(HIDDEN_CARD);

    let readUnavailable = false;
    // Files are for an agent, and nobody has to read the words that go with them first.
    if (!order && !body.attachments.length && readsCardWords()) {
      const read = await cardOrders.read(press, message, { card, tasks: cardRequests.tasksOn(card, tasks), groupId: card.groupId ?? null, writtenAt: pressedAt(body) });
      const now = store.getCardById(card.id);
      if (now?.status !== 'open') return refuse('This card is no longer open');
      if (isHidden(now, contexts.hiddenGroups())) return refuse(HIDDEN_CARD);
      card = now;
      if (read.status === 'order') {
        order = read.kept;
        if (!order.order.needsAgent) return byItself(order);
      } else if (read.status === 'unavailable') {
        readUnavailable = true;
      }
    }
    const appDoes = order !== null;

    const agent = cardRequests.agentOf(card);
    // The next agent starts where the last one did, unless the page says otherwise.
    const last = agent ?? cardRequests.lastOf(card);
    const where = !agent && start ? start : last && { environmentId: last.environmentId, projectId: last.projectId, plan: last.plan ?? undefined };
    if (body.attachments.length && where?.environmentId !== config.t3EnvironmentId) return refuse('Files stay on this computer. Send your words without them.', { needsEdit: true });
    const files = body.attachments.map((att) => resolveUploadedAttachmentPath(att.path, uploadsDir));
    if (files.includes(null)) return refuse('Attachment path must be a valid uploaded file', { code: 400, needsEdit: true });
    const all = [words, ...(files.length ? [`Attached files:\n${files.map((path) => `- ${path}`).join('\n')}`] : [])].join('\n\n');

    if (agent) {
      if (cardRequests.isUnclear(agent)) return refuse(`${agent.machine} has not said yet whether the words before these started an agent.`, { code: 503 });
      // What it asks has a card of its own here, and the page sends an answer to that one.
      if (cardRequests.asksOf(agent).length) return refuse('The agent asked something meanwhile. Look at it, then send again.');
      const text = cardRequests.more(agent, card, { words: all, appDoes }, tasks);
      const threadId = cardRequests.keyOf(agent);
      const done = await sendNamed(req, reply, { card: { ...card, threadId }, attempt, ids, earlier, words: text, openAsk: null },
        () => environments.tell(agent.environmentId, agent.threadId, text, ids));
      if (!done) return reply;
      cardRequests.heard(threadId, card, tasks);
      store.recordAudit({ action: 't3_reply', targetType: 'card', targetId: card.id, summary: sentFrom.reply(card), detail: message.slice(0, 240) });
      sync.emitTimelineUpdated({ threadIds: [threadId], dbChanged: true, updatedAt: new Date().toISOString() });
      return withOrder(sent(done.messageId));
    }

    if (!where) {
      if (readUnavailable) {
        return refuse('The tidying plan did not answer in time. Try again in a moment.', { code: 503 });
      }
      return refuse(!environments.starters().length ? 'This needs an agent, and no computer can start one now.'
        : readsCardWords() ? 'This needs an agent. Edit your words, pick the computer and the project for it, then send them again.'
          : 'No agent works on this card. Edit your words and send them again to start one.', { needsEdit: true });
    }
    try {
      store.assertWritable();
    } catch {
      throw new ClientRequestStorageError();
    }
    const next = cardRequests.begin(card, press, { words, all, appDoes }, where, tasks);
    return 'refused' in next ? refuse(next.refused, next) : withOrder(await begin(next));
  }

  // Every single-card action except a snooze has its own answer in Flow.
  app.addHook('preHandler', async (req, reply) => {
    const route = req.routeOptions.url;
    if (req.method !== 'POST' || !route?.startsWith('/api/cards/:id/') || route === '/api/cards/:id/status') return;
    const card = store.getCardById((req.params as { id: string }).id);
    if (card && isFlowCard(card)) return reply.code(422).send(answerInFlow);
  });

  app.post('/api/cards/:id/reply', { preSerialization: sayOutcome }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const sentByPage = cardReplyRequestSchema.parse(req.body);
    let body: CardReply & { named?: readonly NamedAnswer[] } = withKnownLane(sentByPage);
    const pressMs = pressedAt(body);

    if (inFlightCardMutations.has(id)) {
      return reply.code(409).send({ error: 'Another reply or decision is already in flight for this card', repeat: true });
    }
    inFlightCardMutations.add(id);
    const heldDraftConfirmKeys: string[] = [];
    let words: WordsOnTheirWay | null = null;
    try {
      const own = store.getCardById(id);
      if (own && !body.confirmSent && (takesRequest(own) || isMessageCard(own))) return await replyWithoutThread(req, reply, own, body, sentByPage.lane);
      // The draft of a linked card is confirmed the way Comms does it, by the record that both share. There a try
      // finds the one before it, from whichever window and place that came, and the person is asked about what the
      // thread says since.
      const asInComms = (one: InboxCard) =>
        body.confirmSent && body.message.trim() === 'Confirmed sent.' && linkedSource(one) ? draftOf(one) : null;
      // One that Comms does not have is confirmed once too, in however many windows.
      const confirmed = body.confirmSent ? store.getCardById(id) : null;
      const asked = confirmed && linkedSource(confirmed) && !asInComms(confirmed) ? askOf(confirmed, body.expectedAskMessageId) : null;
      const consent = asked === null ? null : replyIds('confirm', id, asked, body.message.trim());
      // A sync can change what a card asks or proposes under the same ask ID, also while T3 is asked.
      const showsSame = (current: InboxCard) => showsSameItems(current, body) &&
        (asked === null || askOf(current, body.expectedAskMessageId) === asked);
      const clientRequestId = consent?.messageId ?? body.clientRequestId;
      const ids = namingAsk(consent ?? replyIds('reply', id, body.clientRequestId ?? crypto.randomUUID(),
        body.message.trim(), sentByPage.lane ?? '', ...body.attachments.map((att) => att.path)), id, clientRequestId, body.expectedAskMessageId);
      const attempt: Attempt = { kind: 'reply', cardId: id, clientRequestId, messageId: ids.messageId, looked: body.confirmNotDelivered };
      // A confirmed draft of this computer has receipts and checks of its own.
      const earlier = body.confirmSent && !consent ? null : await earlierTry(req, reply, attempt);
      if (earlier === 'answered') return reply;
      const card = store.getCardById(id);
      if (card && body.questions?.length) {
        const row = rowNow(card, body.questions, body.questionsQuoted);
        body = { ...body, questions: row, named: goneFrom(card, row, body.questionsQuoted) };
      }
      if (earlier && earlier.state !== 'absent') {
        const itemsChanged = card !== null && !showsSame(card);
        const { sent } = earlier;
        const name = sent?.messageId ?? attempt.messageId;
        // What a plan has read has settled what it settles.
        const isRead = card !== null && answers.hasRead(card, name);
        // A reply that T3 has closes its card, whichever try brought it there, for what it answered alone.
        const closes = card !== null && !isClosedByPlan(card) && !itemsChanged && !isRead && !leavesOpen(card, body);
        if (card?.status === 'open' && sent && !itemsChanged && !isRead && (card.askMessageId ?? null) === sent.askMessageId) {
          words = readWords(card, body, pressMs, closes, body.message);
        }
        const answer = alreadySent(attempt, sent, body.message, { closes: closes && !words?.keepsOpen, itemsChanged });
        if (sent) words?.sent(name, sent.sentAt);
        return answer;
      }
      const source = card && linkedSource(card);
      const refused = source && refuseLinked(card, source, body);
      if (refused) return reply.code(409).send(refused);
      // A message says nowhere which question of T3 it is for, so the card has a form that answers it.
      if (card?.status === 'open' && (isAnsweredInPlace(card) || body.expectedQuestionsHash)) return reply.code(409).send(olderPage);

      // A sync can replace a draft or a proposal in place without changing
      // the ask message ID. Check the client's version again after each read.
      const checkRecipient = body.expectedDraftId !== undefined || body.expectedDraftContact !== undefined ||
        body.expectedDraftChannel !== undefined;
      const matchesExpectedDraft = (current: InboxCard) => {
        if (!checkRecipient && body.expectedBodyHash === undefined && body.expectedDraftBody === undefined) return true;
        const draft = cardDraft(current);
        const text = draft.body ?? current.body;
        const bodyHashMatched = body.expectedBodyHash !== undefined && (
          matchesDraftBodyHash(text, body.expectedBodyHash) ||
          (hasMaskedLink(text) && matchesDraftBodyHash(stripMaskedMarkdownLinks(text), body.expectedBodyHash))
        );
        return (body.expectedDraftId === undefined || body.expectedDraftId === draft.id) &&
          matchesDraftRecipient(draft, body.expectedDraftContact, body.expectedDraftChannel) &&
          (body.expectedBodyHash === undefined || bodyHashMatched) &&
          ((bodyHashMatched && hasMaskedLink(text)) || body.expectedDraftBody === undefined || matchesCleanedMaskedText(text, body.expectedDraftBody));
      };
      const rejectStaleReply = (current: InboxCard | null) => {
        if (current && !matchesExpectedDraft(current)) {
          reply.code(409).send(checkRecipient ? changedDraft : {
            error: 'This draft changed. Review the latest version before confirming.',
            dispatchFailedBeforeDelivery: true,
          });
          return true;
        }
        if (current && !showsSame(current)) {
          reply.code(409).send({
            error: 'This question changed meanwhile. Look at it again before you send.',
            dispatchFailedBeforeDelivery: true,
          });
          return true;
        }
        return false;
      };
      if (rejectStaleReply(card)) return reply;
      if (!card) return reply.code(404).send({ error: 'Card not found' });
      if (body.confirmSent && draftIdsOf(card.metadata).length > 1) {
        return reply.code(409).send({
          error: 'This card has more than one draft. Confirm each of them by itself.', dispatchFailedBeforeDelivery: true,
        });
      }
      if (body.confirmSent && isCut(cardDraft(card).body ?? '')) return reply.code(409).send(cutDraft);
      const inComms = asInComms(card);
      const confirmedInComms = (words: string) => ({
        ok: true, keptOpen: store.getCardById(id)?.status === 'open', askSuperseded: false, dispatchedMessage: words,
        messageId: null, snapshot: sync.emitSnapshot(),
      });
      if (inComms?.state === 'approved') return confirmedInComms(noteWords(threadDraft(inComms)!));
      if (!takesAnswer(card)) return reply.code(409).send({ error: 'This card is no longer open' });
      // That a message went out stays true, whatever the person wrote since.
      const isOvertaken = (now: InboxCard) => {
        const refusal = body.confirmSent ? null : overtaken(now, body, pressMs, { presses: true });
        if (refusal) reply.code(409).send(refusal);
        return refusal !== null;
      };
      if (isOvertaken(card)) return reply;
      const isMore = isClosedByPlan(card);
      if (
        body.expectedAskMessageId !== undefined &&
        (card.askMessageId ?? null) !== (body.expectedAskMessageId ?? null)
      ) {
        return reply
          .code(409)
          .send({ error: 'The agent asks something new on this card. Look at it before you send.' });
      }

      if (inComms) {
        const { clientRequestId, confirmNotDelivered, sendAnyway } = body;
        if (body.lane || body.attachments.length) {
          return reply.code(400).send({
            error: 'The note that a draft was sent takes no files and no lane. Nothing was sent.', dispatchFailedBeforeDelivery: true,
          });
        }
        const sent = await actOnComms(inComms.id, { action: 'approved_sent', clientRequestId, confirmNotDelivered, sendAnyway }, reply, 'Confirmed sent.');
        // What it refused, it has answered itself.
        return reply.sent ? reply : confirmedInComms('ok' in sent && sent.dispatchedMessage || '');
      }
      if (!card.threadId) return reply.code(400).send({ error: 'No T3 thread is linked to this card', dispatchFailedBeforeDelivery: true });
      const { id: draftId, contact: cardDraftContact, channel: cardDraftChannel, body: cardDraftBody } = cardDraft(card);
      if (body.confirmSent && card.kind === 'outbound_draft') {
        const contactKey = draftContactKey(cardDraftContact);
        const channelKey = cardDraftChannel && draftChannelKey(cardDraftChannel);
        const keysToAcquire: string[] = [];
        if (draftId) keysToAcquire.push(`draft:${draftId}`);
        if (contactKey) {
          if (channelKey) {
            keysToAcquire.push(`draft:${card.threadId}::${contactKey}::${channelKey}`);
          }
          keysToAcquire.push(`draft:${card.threadId}::${contactKey}`);
        }
        if (keysToAcquire.some((k) => inFlightDraftConfirmKeys.has(k))) {
          return reply.code(409).send({ error: 'Confirmation for this draft is already in progress' });
        }
        for (const k of keysToAcquire) {
          inFlightDraftConfirmKeys.add(k);
          heldDraftConfirmKeys.push(k);
        }
      }
      const expectedAskMsgId = card.askMessageId ?? null;
      const expectedItemHashes = hashesOf(allItems(card));

      const withParts = partsAround(body);
      if (!withParts) return reply.code(400).send(NOT_UPLOADED);
      const unquotedMessage = withParts(body.message.trim());
      let finalMessage = unquotedMessage;
      const draft: ThreadDraft | null = card.kind === 'outbound_draft' && cardDraftContact && cardDraftChannel && cardDraftBody
        ? {
            id: draftId, threadId: card.threadId, sourceMessageId: card.askMessageId ?? null,
            contact: cardDraftContact, channel: cardDraftChannel, fullText: cardDraftBody, createdAt: card.askCreatedAt,
          }
        : null;
      // I sent this one tells the agent which draft, in the same words as from Comms, and shares the record.
      const aboutSent: DraftNote | null = body.confirmSent && draft?.id ? { draftId: draft.id, change: null } : null;
      const sentWords = (newer = false) => draft && body.confirmSent && body.message.trim() === 'Confirmed sent.'
        ? withParts(noteWords(draft, { newer })) : finalMessage;
      finalMessage = sentWords();
      // Of a row with several questions an earlier try named the one that was the first open one then.
      const alike = [...new Set([[], ...(body.questions ?? []).map((index) => [index])].flatMap((places) => wordingsOf(card, unquotedMessage, places)))];
      if (source) {
        const closes = !isMore && !leavesOpen(card, body);
        if (!environments.keepsBack(source, isMore)) words = readWords(card, body, pressMs, closes, unquotedMessage);
        const keptOpen = !isMore && (!closes || Boolean(words?.keepsOpen));
        const answer = body.confirmSent ? { words: finalMessage, bare: finalMessage === unquotedMessage } : linkedAnswer(card, finalMessage, askedThere(card, body.questions), body);
        finalMessage = answer.words;
        const sent = await sendOverLink(req, reply, {
          card, source, attempt, ids, earlier, ...answer, alike: body.confirmSent ? [] : alike, leavesOpen: keptOpen || isMore,
          late: () => (body.confirmSent ? null : overtaken(card, body, pressMs, { presses: true })?.error ?? null),
        });
        if (!sent) return reply;
        store.releaseDraftsOf(card);
        const shown = keptOpen || isMore ? stillShows(store.getCardById(id), card) : finish(card, unquotedMessage, sent.sentAt);
        words?.sent(sent.messageId, sent.sentAt);
        store.recordAudit({
          action: 't3_reply', targetType: 'card', targetId: id, summary: sentFrom.reply(card),
          detail: card.kind === 'auth_grant' ? null : withoutReplyContext(finalMessage).slice(0, 240),
        });
        const snapshot = sync.emitSnapshot();
        sync.emitTimelineUpdated({ threadIds: [card.threadId], dbChanged: true, updatedAt: new Date().toISOString() });
        return { ok: true, keptOpen, askSuperseded: !shown, dispatchedMessage: finalMessage, messageId: sent.messageId, snapshot };
      }

      const requestKey = clientRequestKey(body.clientRequestId, 'reply', id);
      // Keep the original draft receipt keys so earlier confirmations still reconcile.
      const draftRequestKey = body.clientRequestId ? JSON.stringify([id, body.clientRequestId]) : null;
      const hasLegacyCommsPartner =
        body.confirmSent &&
        card.kind === 'outbound_draft' &&
        !(card.metadata.draftId || card.metadata.commsId) &&
        Boolean(card.askMessageId) &&
        store.hasUnscopedPendingDraftComms(
          card.threadId,
          cardDraftContact,
          cardDraftChannel,
          cardDraftBody
        );
      const confirmReceiptKeys = body.confirmSent
        ? buildCardConfirmReceiptKeys(card, draftRequestKey, hasLegacyCommsPartner)
        : [];
      // Validate exclusion policy and live card state BEFORE touching or clearing any uncertain
      // confirmation receipt so a rejected 403/409/503 request can never delete duplicate protection.
      let cardExclusionStatus: 'allowed' | 'excluded' | 'unavailable' = 'allowed';
      try {
        cardExclusionStatus = await checkThreadExclusionStatus(config, card.threadId);
      } catch (err) {
        return reply.code(503).send({
          error:
            'Could not verify thread policy right now. Nothing was sent to T3; retry once storage recovers.',
          dispatchFailedBeforeDelivery: true,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      if (cardExclusionStatus === 'unavailable') {
        return reply.code(503).send({
          error:
            'Could not verify thread policy right now because T3 history is unavailable. Nothing was sent to T3; retry shortly.',
          dispatchFailedBeforeDelivery: true,
        });
      }
      if (cardExclusionStatus === 'excluded') {
        return reply.code(403).send({ error: 'Thread is excluded by policy' });
      }
      if (!body.confirmSent && body.message !== 'Confirmed sent.') {
        finalMessage = await contextualReply(card, finalMessage, askedThere(card, body.questions), body);
      }
      const preDispatchCard = store.getCardById(id);
      if (rejectStaleReply(preDispatchCard)) return reply;
      if (!cardAskStillMatches(preDispatchCard, expectedAskMsgId, expectedItemHashes)) {
        return reply.code(409).send({ error: 'This question changed or was closed meanwhile. Look at it again before you send.' });
      }
      const pairedCommsIds = store.findPairedOutboundDraftCommsIds(card);
      let confirmReceiptInfo: { status: 'confirmed' | 'uncertain'; createdAtMs: number } | null = null;
      if (body.confirmSent) {
        try {
          confirmReceiptInfo = getConfirmReceiptInfo(confirmReceiptKeys);
        } catch (err) {
          return reply.code(503).send({
            error:
              'Could not verify prior confirmation status right now. Nothing was sent to T3; retry once storage recovers.',
            dispatchFailedBeforeDelivery: true,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
      const prior = aboutSent && confirmReceiptInfo?.status !== 'confirmed'
        ? await earlierNote(card.threadId, aboutSent, finalMessage, null) : null;
      if (prior?.state === 'unreadable') return reply.code(503).send(unreadableT3);
      const retry = earlier ? { id: earlier.sent.id, message: finalMessage, messageId: null, sentAt: earlier.sent.sentAt }
        : !prior && body.confirmNotDelivered && (!body.confirmSent || confirmReceiptInfo?.status === 'uncertain')
          ? await checkCardRetry(reply, card, body.clientRequestId, finalMessage, unquotedMessage, alike)
          : undefined;
      if (retry === 'blocked') return reply;
      if (retry) {
        finalMessage = retry.message;
        // Only the person's own look at the thread settles that the earlier try did not arrive.
        if (!earlier) unclearTries.delete(req);
      }
      let hadPriorUncertainReceipt = false;
      if (prior?.state === 'sent') {
        keepNote(prior);
        finalMessage = prior.words;
        confirmReceiptInfo = { status: 'confirmed', createdAtMs: Date.parse(prior.sentAt) };
      } else if (prior || confirmReceiptInfo?.status === 'uncertain') {
        // Generic draft text also needs the existing sibling and draft-version checks.
        if (safeToRepeat(prior) || (body.confirmNotDelivered && !retry?.messageId)) {
          try {
            store.assertWritable();
          } catch (err) {
            return reply.code(503).send({
              error:
                'Local storage is unavailable or read-only. Nothing was sent to T3; retry once storage recovers.',
              dispatchFailedBeforeDelivery: true,
              detail: err instanceof Error ? err.message : String(err),
            });
          }
          // Keep the durable 'uncertain' receipt in place until dispatch resolves so a storage
          // failure or crash mid-retry can never leave an unprotected window for blind duplicates.
          hadPriorUncertainReceipt = true;
          confirmReceiptInfo = null;
        } else if (prior || !confirmReceiptInfo) {
          return reply.code(409).send(uncertainConfirm);
        } else {
          // A confirm from before notes kept a record of their own.
          const expectedThreadMsgs = [
            unquotedMessage,
            ...(cardDraftContact ? [`Sent message to ${cardDraftContact}.`] : []),
          ];
          const askFloorMs = Date.parse(card.askCreatedAt);
          const minConfirmMs = Number.isFinite(askFloorMs)
            ? Math.max(confirmReceiptInfo.createdAtMs, askFloorMs)
            : confirmReceiptInfo.createdAtMs;
          const foundInThread = await reconcileUncertainConfirmInThread(
            card.threadId,
            expectedThreadMsgs,
            minConfirmMs,
            {
              excludeCardIds: [card.id],
              excludeCommsIds: pairedCommsIds,
              excludeReceiptKeys: confirmReceiptKeys,
              sourceMessageId: card.askMessageId ?? null,
              askFloorMs,
              contact: cardDraftContact,
              channel: cardDraftChannel,
              fullText: cardDraftBody,
            }
          );
          if (foundInThread) {
            if (retry?.messageId) store.finalizeDispatchedReply(retry.id, retry.messageId);
            recordConfirmReceipts(confirmReceiptKeys, 'confirmed');
            confirmReceiptInfo = { status: 'confirmed', createdAtMs: confirmReceiptInfo.createdAtMs };
          } else {
            return reply.code(409).send(uncertainConfirm);
          }
        }
      }
      const alreadyNotifiedT3 = confirmReceiptInfo?.status === 'confirmed';
      let sentAt = alreadyNotifiedT3 ? new Date(confirmReceiptInfo!.createdAtMs).toISOString()
        : retry?.sentAt ?? openTry(prior)?.createdAt;
      const isNativeRuntimeReq = Boolean(card.metadata?.t3RuntimeRequest);
      const closes = !isMore && !leavesOpen(card, body);
      // The plan reads the words while T3 is looked at once more and gets them.
      words = readWords(card, body, pressMs, closes, unquotedMessage);
      const keptOpen = !isMore && (!closes || Boolean(words?.keepsOpen));
      let messageId = retry?.messageId ?? null;
      let dispatchId: string | null = null;
      let confirmReceiptPersisted = false;
      if (alreadyNotifiedT3) {
        if (store.getT3ConfirmReceiptStatus(confirmReceiptKeys) === 'confirmed') {
          confirmReceiptPersisted = true;
        } else {
          confirmReceiptPersisted = store.recordT3ConfirmReceipts(confirmReceiptKeys, 'confirmed');
        }
      }
      if (!alreadyNotifiedT3) {
        if (!messageId && await blockWaitingPrompt(reply, card.threadId)) return reply;
        // A draft confirmed or revised from the Inbox gets the same check by ID as one from Comms, in
        // place of the ask check: it refuses on facts and asks about later activity, which the person
        // can answer with I sent this one. A card the collector filed without a parsed draft keeps the ask check.
        const checksDraft = Boolean(draft && card.askMessageId) && t3HistoryAvailable(config) &&
          !card.threadId.startsWith('@');
        if (!messageId && draft && checksDraft) {
          const check = await askOrRefuseDraft(reply, draft, body.sendAnyway, null);
          if (check === 'answered') return reply;
          if (!retry) finalMessage = sentWords(check === 'older');
        }
        if (
          !messageId &&
          !checksDraft &&
          !isNativeRuntimeReq &&
          (await blockStaleLiveT3Ask(reply, card, {
            checkAllItems: true,
            confirmSent: Boolean(body.confirmSent),
          }))
        ) {
          return reply;
        }
        const latest = store.getCardById(id);
        if (rejectStaleReply(latest)) return reply;
        if (latest?.threadId !== card.threadId || !cardAskStillMatches(latest, expectedAskMsgId, expectedItemHashes)) {
          return reply.code(409).send({ error: 'This question changed or was closed meanwhile. Look at it again before you send.' });
        }
        if (!messageId && isOvertaken(latest!)) return reply;
        if (!(prior ? reserveRequest(requestKey, { retryUncertain: true }) : reserveCardRequest(
          requestKey, body.confirmNotDelivered, retry, hadPriorUncertainReceipt ? confirmReceiptKeys : undefined
        ))) {
          return reply.code(409).send({ error: 'This reply was already dispatched. Check the thread before retrying.' });
        }
      }
      if (!alreadyNotifiedT3 && !messageId) {
        const named = goesByName(earlier, attempt);
        sentAt ??= new Date().toISOString();
        // Reserve BOTH dispatch echo AND (for confirmSent) a durable pre-dispatch 'uncertain' receipt
        // BEFORE spawning t3 so mid-dispatch storage failures or crashes never lose restart protection
        // across views.
        let newRecord: string | null = null;
        try {
          const messageName = named ? ids.messageId : null;
          if (retry) store.repeatDispatchedReply(retry.id, ids.messageId, messageName, hashReplyText(finalMessage));
          // A note about a draft gets its IDs from this record, right before it goes out.
          dispatchId = retry?.id ?? openTry(prior)?.id ?? (newRecord = store.recordDispatchedReply(
            card.threadId,
            card.id,
            hashReplyText(finalMessage),
            sentAt,
            aboutSent ? null : messageName,
            expectedAskMsgId,
            body.clientRequestId,
            aboutSent ? null : ids.messageId,
            aboutSent ?? undefined
          ));
          store.leavesAskOpen(dispatchId, (keptOpen || isMore) && !isNativeRuntimeReq ? expectedAskMsgId : null);
          if (body.confirmSent && confirmReceiptKeys.length > 0) {
            const reserved = recordConfirmReceipts(confirmReceiptKeys, 'uncertain');
            if (!reserved) {
              throw new Error('Failed to persist confirmation reservation');
            }
          }
        } catch (err) {
          // Nothing went out, so no record may say that something did.
          if (newRecord) {
            try {
              store.deleteDispatchedReply(newRecord);
            } catch {
              // ignore cleanup error
            }
          }
          releaseUndelivered(requestKey);
          if (confirmReceiptKeys.length > 0 && !hadPriorUncertainReceipt) {
            clearInMemoryConfirmReceipts(confirmReceiptKeys);
          }
          return reply.code(503).send({
            error:
              'Local storage is unavailable or read-only. Nothing was sent to T3; retry once storage recovers.',
            dispatchFailedBeforeDelivery: true,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
        if (isNativeRuntimeReq) noteAnswered(card.threadId, sentAt);
        const res = aboutSent
          ? await postNote(card.threadId, finalMessage, dispatchId, openTry(prior), draft && askOfDraft(draft, false))
          : outcomeOf(await environments.localReply(card.threadId, finalMessage, named ? { ids } : {}));
        messageId = res.messageId;
        finalMessage = res.words ?? finalMessage;
        const { preDelivery } = res;
        if (res.ok && aboutSent) keepNote({ id: dispatchId, messageId });
        try {
          const recover = !res.ok && !keptOpen && !isMore && !body.confirmSent && card.kind !== 'outbound_draft';
          store.finalizeDispatchedReply(dispatchId, messageId, recover);
        } catch (err) {
          console.warn('[reply] finalizeDispatchedReply failed after T3 delivery:', err);
        }
        if (!res.ok) {
          // The try before this one went out, so the next still looks for it.
          const forget = preDelivery && !earlier;
          if (forget) {
            try {
              store.deleteDispatchedReply(dispatchId);
            } catch {
              // ignore cleanup error
            }
          }
          recordFailedAttempt(requestKey, forget);
          store.holdDraftsOf(card);
          if (body.confirmSent && preDelivery) {
            if (confirmReceiptKeys.length > 0 && !hadPriorUncertainReceipt) {
              try {
                store.clearT3ConfirmReceipts(confirmReceiptKeys);
              } catch {
                // ignore cleanup error
              }
              clearInMemoryConfirmReceipts(confirmReceiptKeys);
            }
          }
          // The receipts of a confirmed draft refuse a repeat once it may have arrived. The person looks then.
          const repeat = res.repeat && (preDelivery || !body.confirmSent);
          return reply
            .code(repeat ? 503 : res.repeat || res.timedOut ? 504 : 502)
            .send({
              error: res.stderr || 'Failed to dispatch to T3 thread',
              messageId,
              dispatchFailedBeforeDelivery: preDelivery,
            });
        }
        recordOutcome(requestKey, 'confirmed');
      }
      if (!alreadyNotifiedT3 && body.confirmSent && confirmReceiptKeys.length > 0) {
        confirmReceiptPersisted = recordConfirmReceipts(confirmReceiptKeys, 'confirmed');
      }
      try {
        store.recordAudit({
          action: 't3_reply',
          targetType: 'card',
          targetId: card.id,
          summary: sentFrom.reply(card),
          detail: card.kind === 'auth_grant' ? null : withoutReplyContext(finalMessage).slice(0, 240),
        });
      } catch (err) {
        console.warn('[reply] recordAudit failed after T3 delivery:', err);
      }

      const freshCard = store.getCardById(card.id);
      // For explicit slide-to-confirm sends, allow completing even if another tab snoozed the card
      // while T3 notification was in flight so the card and paired Comms draft never desync.
      const stillSameAsk = freshCard !== null && matchesExpectedDraft(freshCard) && cardAskStillMatches(
        freshCard,
        expectedAskMsgId,
        expectedItemHashes,
        body.confirmSent
      );
      store.releaseDraftsOf(card);
      if (!keptOpen && !isMore && (stillSameAsk || draft?.id)) {
        try {
          store.transaction(() => {
            if (stillSameAsk) {
              store.updateCardStatus(card.id, 'done', {
                resolutionNote: card.kind === 'auth_grant' ? 'operator_confirmed' : unquotedMessage.slice(0, 140),
                resolvedAt: sentAt,
              });
            } else {
              draftAnswered(card, sentAt);
            }
            // Only approve the exact matching draft when explicitly confirmed via slide-to-confirm
            if (body.confirmSent && card.kind === 'outbound_draft' && card.threadId) {
              store.approvePendingDraftCommsForThread(card.threadId, cardDraftContact, {
                draftId,
                channel: cardDraftChannel,
                createdAtCeiling: card.askCreatedAt,
                expectedBody: cardDraftBody,
                sourceMessageId: card.askMessageId ?? null,
              });
            }
            store.reconcileWorkstreamsFromOpenCards();
            if (confirmReceiptKeys.length > 0) {
              store.clearT3ConfirmReceipts(confirmReceiptKeys);
            }
          });
        } catch (err) {
          return reply.code(500).send({
            error: confirmReceiptPersisted || (body.clientRequestId && !body.confirmSent)
              ? 'The agent has it, but this card could not be saved. Send it again to close the card. The agent gets it only once.'
              : 'The agent has it, but this card could not be saved. Look in the thread before you send it again.',
            t3Notified: true,
            receiptPersisted: confirmReceiptPersisted,
            dispatchFailedBeforeDelivery: false,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (confirmReceiptKeys.length > 0) {
        if (!keptOpen && stillSameAsk) {
          clearInMemoryConfirmReceipts(confirmReceiptKeys);
        } else if (!store.hasPendingDraftCommsForCard(card)) {
          try {
            store.clearT3ConfirmReceipts(confirmReceiptKeys);
          } catch {
            // ignore cleanup error
          }
          clearInMemoryConfirmReceipts(confirmReceiptKeys);
        }
      }
      const name = messageId ?? dispatchId;
      if (name) words?.sent(name, sentAt!);
      if (!keptOpen && !isMore && hasBroughtMessage(card)) sync.reconcileBroughtDrafts();
      const snapshot = sync.emitSnapshot();
      if (card.threadId) {
        sync.emitTimelineUpdated({
          threadIds: [card.threadId],
          dbChanged: true,
          updatedAt: new Date().toISOString(),
        });
      }
      return {
        ok: true,
        keptOpen,
        askSuperseded: !stillSameAsk,
        dispatchedMessage: finalMessage,
        messageId,
        snapshot,
      };
    } finally {
      words?.over();
      for (const k of heldDraftConfirmKeys) inFlightDraftConfirmKeys.delete(k);
      inFlightCardMutations.delete(id);
    }
  });

  /** What to change about finished work. It goes to the agent of that work, into the same thread and over its link alone. */
  app.post('/api/workstreams/finished/:id/reply', { preSerialization: sayOutcome }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const sentByPage = finishedReplyRequestSchema.parse(req.body);
    const body = withKnownLane(sentByPage);
    if (inFlightCardMutations.has(id)) return reply.code(409).send({ error: 'Another answer to this is on its way already.', repeat: true });
    inFlightCardMutations.add(id);
    try {
      const { clientRequestId, message, attachments } = body;
      const ids = replyIds('finished', id, clientRequestId ?? crypto.randomUUID(), message, sentByPage.lane ?? '', ...attachments.map((att) => att.path));
      const attempt: Attempt = { kind: 'reply', cardId: id, clientRequestId, messageId: ids.messageId, looked: body.confirmNotDelivered };
      const earlier = await earlierTry(req, reply, attempt);
      if (earlier === 'answered') return reply;
      const found = finished.find(id);
      const about = {
        targetType: 'thread', targetId: found?.thread ?? earlier?.sent?.threadId ?? id, summary: sentFrom.reply(found && { threadTitle: found.piece.thread, title: found.piece.what }),
      } as const;
      const end = () => {
        finished.end(id);
        foundWorkstreams.announce();
      };
      // The agent has it, also when its machine was disconnected since and took the finished work along.
      if (earlier && earlier.state !== 'absent') {
        end();
        return alreadySent(attempt, earlier.sent, message, { about });
      }
      if (!found) return reply.code(404).send({ error: unclearTries.has(req) ? MAY_BE_THERE : 'This finished work is no longer here, so nothing was sent. Reload to see what is.' });
      const { piece, thread } = found;
      if (attachments.length && piece.environmentId !== config.t3EnvironmentId) {
        return reply.code(409).send({ error: filesStayHere(piece.machine), dispatchFailedBeforeDelivery: true });
      }
      const withParts = partsAround(body);
      if (!withParts) return reply.code(400).send(NOT_UPLOADED);
      // This answers no question of the same thread, so one still waits after it. Whatever the person writes sends a failed run on.
      const waiting = environments.openAsks().find(({ environmentId, threadId, card }) =>
        environmentId === piece.environmentId && threadId === piece.threadId && card.kind !== 'failed_run')?.card;
      const source = waiting ? linkedSource(waiting) : null;
      const openAsk = source?.askId ?? waiting?.askMessageId ?? null;
      // One that T3 itself waits for is answered as a question alone, and no message takes the place of that.
      const comesFirst = source?.request || waiting?.metadata.t3RuntimeRequest
        ? new HostError('The agent waits for your answer to something else there first. Answer that, then send this again.', 409) : null;
      const words = withReplyContext({ title: piece.thread, summary: piece.what, askCreatedAt: piece.at, askedAt: piece.at, buriedTurns: 0 }, withParts(message),
        openAsk !== null, undefined, { timeZone: personTimeZone() });
      const refused = environments.machineKeepsBack(piece.environmentId, piece.machine) ?? comesFirst;
      if (refused) return reply.code(refused.status).send({ error: refused.message, dispatchFailedBeforeDelivery: true });
      const sent = await sendNamed(req, reply, { card: { threadId: thread, askMessageId: null }, attempt, ids, earlier, words, openAsk }, () =>
        environments.write(piece, words, ids, (marks) => {
          finished.look();
          if (finished.hasNewer(piece, lastSaid(marks))) return new HostError('The agent has finished something newer there. Nothing was sent. Look at that first.', 409);
          // What they wrote there ended this piece, also when it was these words from another device.
          return marks.some(({ human, at }) => human && at > Date.parse(piece.at)) ? new HostError('You have written there since. Nothing was sent.', 409) : null;
        }));
      if (!sent) return reply;
      end();
      store.recordAudit({ action: 't3_reply', ...about, detail: withoutReplyContext(words).slice(0, 240) });
      const snapshot = sync.emitSnapshot();
      sync.emitTimelineUpdated({ threadIds: [thread], dbChanged: true, updatedAt: new Date().toISOString() });
      return { ok: true, keptOpen: false, askSuperseded: false, dispatchedMessage: words, messageId: sent.messageId, snapshot };
    } finally {
      inFlightCardMutations.delete(id);
    }
  });

  app.post('/api/cards/:id/decide', { preSerialization: sayOutcome }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const sentByPage = cardDecideRequestSchema.parse(req.body);
    const pressed = withKnownLane(sentByPage);
    const pressMs = pressedAt(pressed);

    const rejectNativeDecision = (current: InboxCard) => reply.code(409).send({
      error: 'Native T3 requests cannot be answered through /decide. Use the prompt controls above or open the thread in T3.',
      requiresT3Action: true,
      threadLink: current.threadId ? `t3-thread://v2/${config.t3EnvironmentId}/${current.threadId}` : current.threadLink,
      dispatchFailedBeforeDelivery: true,
    });
    if (inFlightCardMutations.has(id)) {
      return reply.code(409).send({ error: 'Another decision is already in flight for this card', repeat: true });
    }
    inFlightCardMutations.add(id);
    answersOnTheirWay.set(id, (pressed.decisions ?? []).map(({ index }) => index));
    const heldDraftConfirmKeys: string[] = [];
    let words: ReturnType<typeof answers.begin> | null = null;
    try {
      const ids = namingAsk(replyIds('decide', id, pressed.clientRequestId ?? crypto.randomUUID(),
        JSON.stringify([pressed.decisions, pressed.note, sentByPage.lane, pressed.attachments])), id, pressed.clientRequestId, pressed.expectedAskMessageId);
      const attempt: Attempt = {
        kind: 'decide', cardId: id, clientRequestId: pressed.clientRequestId, messageId: ids.messageId, looked: pressed.confirmNotDelivered,
      };
      const earlier = await earlierTry(req, reply, attempt);
      if (earlier === 'answered') return reply;
      const card = store.getCardById(id);
      if (!card) return reply.code(404).send({ error: 'Card not found' });
      if (isHostAlert(card)) return reply.code(409).send(asksNothing);
      const all = allItems(card);
      /** What was pressed, for the questions that the card has. */
      const bodyFor = (now: InboxCard) => {
        const placed = withAnswersAsSeen(now, pressed);
        // A question of the row can stand at another place in a newer reading, or be several.
        const at = [...Object.keys(placed.seenAt ?? {}).map(Number), ...placed.named?.flatMap(({ settles, touches }) => [...settles, ...touches]) ?? []];
        const row = !pressed.questions?.length ? pressed.questions
          : [...new Set([...rowNow(now, pressed.questions, pressed.questionsQuoted)!.filter((index) => index >= 0 || at.length === 0), ...at])];
        const typed = withTypedAnswers(now, { ...placed, questions: row });
        /** What the note says is for the questions of its row alone. */
        const isOfRow = (index: number) => !row?.length || row.includes(index);
        const { items: answered } = extractDecisionProgress(now);
        // A line of the note with the number of a question counts more than what was typed on it, also where that names the agent's words.
        const isLeft = (index: number) => !typed.typed?.includes(index) && typed.decisions.some((one) => one.index === index);
        const left = typed.named?.filter(({ settles }) => settles.length === 0 || settles.some(isLeft));
        const named = left?.length ? left : undefined;
        // What was typed for a part of a question can answer all of it. Only a plan can tell.
        const partly = (named ?? []).flatMap(({ choice, touches }) => (choice === 'override' ? touches : []))
          .filter((index) => !answered[index] && !typed.decisions.some((one) => one.index === index));
        return { ...typed, named, toRead: [...new Set([...typed.toRead?.filter(isOfRow) ?? [], ...partly])], mayMove: typed.mayMove === true && answers.waitsForMove(now) };
      };
      const body = bodyFor(card);
      const source = linkedSource(card);
      const expectedAskMsgId = card.askMessageId ?? null;
      const tried = earlier?.sent ?? null;
      const arrived = earlier !== null && earlier.state !== 'absent';
      const finished = () => alreadySent(attempt, tried, body.note ?? '');
      // An answer that T3 has is still marked on the card below, unless that was done or the card has moved on from its ask.
      if (arrived && (!tried || !takesAnswer(card) || tried.askMessageId !== expectedAskMsgId)) return finished();
      const refused = source && !arrived && refuseLinked(card, source, body);
      if (refused) return reply.code(409).send(refused);
      if (card.metadata.t3RuntimeRequest) return arrived ? finished() : rejectNativeDecision(card);
      if (!takesAnswer(card)) {
        return reply.code(409).send({ error: `Card is already ${card.status}` });
      }
      // What somebody typed there goes out. A button is for what the card showed before.
      if (!arrived && isClosedByReading(card) && pressed.decisions.some(({ choice, quoted }) => choice !== 'override' || quoted)) {
        return reply.code(409).send(closedMeanwhile(card));
      }
      const decideRequestKey = clientRequestKey(body.clientRequestId, 'decide', id);
      const expectedItemHashes = hashesOf(all);
      const read = body.decisions.flatMap(({ index, choice, quoted }) => ((choice === 'offered' || quoted || index >= card.items.length) && all[index] ? [index] : []));
      // One's own words and "Not now" go out whatever a plan reads meanwhile. A button, also one for a quoted word, is for what was on the screen.
      const isTyped = pressed.decisions.length > 0 && pressed.decisions.every(({ choice, quoted }) => (choice === 'override' && !quoted) || choice === 'hold');
      const hasOtherReading = (now: InboxCard | null) => !now || laidOn(now)?.id !== laidOn(card)?.id;
      const isReadAnew = (now: InboxCard | null) => !isTyped && read.length > 0 && hasOtherReading(now);
      const isSameAsk = (now: InboxCard | null): now is InboxCard => isTyped && now !== null && (now.askMessageId ?? null) === expectedAskMsgId &&
        askTextHash(now) === askTextHash(card) && isDeepStrictEqual(hashesOf(now.items), hashesOf(card.items));
      const defaultsTaken = body.decisions
        .filter(({ choice, awaitOperator, expectedDefaultAction }) => choice === 'default' || (awaitOperator && expectedDefaultAction))
        .map(({ index }) => index);
      const late = arrived ? null : overtaken(card, body, pressMs, { presses: false });
      if (late) return reply.code(409).send(late);
      // A page from before this says nothing of its age, and its press wins over nothing.
      const known = body.waitedMs === undefined ? null : pressMs;
      const composed = validateAndComposeDecisions(withReading(card), body, uploadsDir, known);
      if (!composed.ok) {
        return arrived ? finished() : reply.code(composed.status).send({ error: composed.error });
      }

      // Resolve any shared Comms drafts for "I sent it" offered answers lazily so plain questions
      // never scan thread draft history, and lock pending drafts against concurrent Comms confirmation.
      const sentBroughtDrafts: CommsItem[] = [];
      const sentDraftOverrides = new Map<string, string>();
      const seenSentDraftIds = new Set<string>();
      let threadDraftsForCard: CommsItem[] | null = null;
      for (const decision of body.decisions) {
        if (decision.choice !== 'offered' || typeof decision.offered !== 'number') continue;
        const cardItem = all[decision.index];
        if (!cardItem?.reading?.answers[decision.offered]?.sent) continue;
        const messageBrings = cardItem.reading.brings.filter((b) => b.what === 'message');
        const override = decision.overrideText?.trim() ?? '';
        for (const brought of messageBrings) {
          let draft = brought.draftId ? store.getCommsById(brought.draftId) : null;
          if (!draft && card.threadId) {
            threadDraftsForCard ??= store.threadDrafts(card.threadId);
            draft = findDraftForMessage(card, brought, threadDraftsForCard);
          }
          if (draft && draft.direction === 'outbound_draft') {
            if (!seenSentDraftIds.has(draft.id)) {
              seenSentDraftIds.add(draft.id);
              sentBroughtDrafts.push(draft);
            }
            if (override && messageBrings.length === 1 && override !== draft.fullText.trim()) {
              sentDraftOverrides.set(draft.id, override);
            }
          }
        }
      }
      const pendingSentDrafts = sentBroughtDrafts.filter((draft) => draft.state !== 'approved');
      if (!arrived && pendingSentDrafts.length > 0) {
        const keysToAcquire = pendingSentDrafts.map((draft) => `draft:${draft.id}`);
        if (keysToAcquire.some((k) => inFlightDraftConfirmKeys.has(k))) {
          return reply.code(409).send({
            error: 'Confirmation for this draft is already in progress',
            repeat: true,
            dispatchFailedBeforeDelivery: true,
          });
        }
        for (const k of keysToAcquire) {
          inFlightDraftConfirmKeys.add(k);
          heldDraftConfirmKeys.push(k);
        }
      }

      const chosen = body.decisions.map(({ index }) => index);
      const [firstSeen] = pressed.decisions.slice().sort((a, b) => a.index - b.index);
      const alike = wordingsOf(card, composed.message, chosen, {
        older: [withOlderLabels(composed.message, withReading(card).items, card.items, chosen), composed.asSeen],
        asked: [firstSeen?.expectedQuote ?? card.items[firstSeen?.index]?.ask ?? []].flat(), named: body.named,
      });
      // The card closes with these words, without the quote that the agent may need before them.
      const note = composed.message.slice(0, 140);
      const validated = extractDecisionProgress(card);
      const progressFor = (latest: InboxCard) => {
        // The message names what it answers, so only the questions that it settles are others by now.
        if (isTyped && hasOtherReading(latest)) return validateAndComposeDecisions(withReading(latest), bodyFor(latest), uploadsDir, known);
        const current = extractDecisionProgress(latest);
        for (const { index } of body.decisions) {
          if (current.revisions[index] !== validated.revisions[index] && !isPressedAfter(current.items[index], known)) {
            return staleDecisionError(shownNumber(all[index], index) ?? index + 1, current.items[index]);
          }
        }
        return {
          ok: true as const,
          ...mergeDecisionProgress(latest, body, current, composed.nextAnsweredDecisions),
        };
      };

      let messageId: string | null = null;
      let sentAt: string | undefined;
      let retry: CardRetry | undefined = tried
        ? { id: tried.id, message: composed.message, messageId: arrived ? tried.messageId ?? ids.messageId : null, sentAt: tried.sentAt } : undefined;
      if (card.threadId && !arrived && !source) {
        const decideExclusion = await checkThreadExclusionStatus(config, card.threadId);
        if (decideExclusion === 'unavailable') {
          return reply.code(503).send({
            error:
              'Could not verify thread policy right now because T3 history is unavailable. Nothing was sent to T3; retry shortly.',
            dispatchFailedBeforeDelivery: true,
          });
        }
        if (decideExclusion === 'excluded') {
          return reply.code(403).send({ error: 'Thread is excluded by policy' });
        }
        const unquotedMessage = composed.message;
        composed.message = await contextualReply(card, unquotedMessage, chosen, body);
        if (body.confirmNotDelivered && !earlier) {
          const checked = await checkCardRetry(reply, card, body.clientRequestId, composed.message, unquotedMessage, alike);
          if (checked === 'blocked') return reply;
          retry = checked;
          if (retry) {
            composed.message = retry.message;
            unclearTries.delete(req);
          }
        }
        if (!retry?.messageId && await blockWaitingPrompt(reply, card.threadId)) return reply;
        if (
          !retry?.messageId &&
          (await blockStaleLiveT3Ask(reply, card, {
            selectedIndices: body.decisions.map(({ index }) => index),
            defaultsTaken,
            read,
            onlyThisText: body.onlyThisText,
            checkAllItems: body.decisions.length === 0 && !body.named,
            rejectAppendedItems: composed.allResolved || body.mayMove,
          }))
        ) {
          return reply;
        }
        // Recheck the ask after all asynchronous history reads.
        const beforeDispatch = store.getCardById(id);
        if (beforeDispatch?.metadata.t3RuntimeRequest) return rejectNativeDecision(beforeDispatch);
        if (
          beforeDispatch?.threadId !== card.threadId ||
          !(cardAskStillMatches(beforeDispatch, expectedAskMsgId, expectedItemHashes) || (isSameAsk(beforeDispatch) && takesAnswer(beforeDispatch))) ||
          !sameOwnDefaults(beforeDispatch.items, card.items, defaultsTaken) || isReadAnew(beforeDispatch)
        ) {
          return reply.code(409).send({ error: 'This question changed or was closed meanwhile. Look at it again before you send.' });
        }
        const lateNow = retry?.messageId ? null : overtaken(beforeDispatch!, body, pressMs, { presses: false });
        if (lateNow) return reply.code(409).send(lateNow);
        const progress = progressFor(beforeDispatch);
        if (!progress.ok) return reply.code(progress.status).send({ error: progress.error });
        composed.allResolved = progress.allResolved;
      }
      // What the person typed beside their buttons is read for the items that nothing else answers, and for all of them when it may
      // move something. When T3 had the first try and the connection broke, nobody has read it yet.
      if ((body.toRead?.length || body.mayMove) && !(arrived && answers.hasRead(card, retry?.messageId ?? ids.messageId))) {
        const answered = composed.nextAnsweredDecisions.items;
        words = answers.begin(card, composed.message, new Date(pressMs).toISOString(), {
          // Without a plan the button has answered the only item.
          closes: body.mayMove && body.markDone !== false && all.length === 1,
          close: (messageId, at) => {
            store.replyLeavesOpen(card.threadId!, messageId, null);
            finish(card, note, at);
          },
        }, {
          toRead: body.toRead ?? [], mayMove: body.mayMove, movesOne: (body.moved?.length ?? 0) > 0, row: body.questions,
          pressed: { ...leftAlone(card, body.questions), ...Object.fromEntries(body.decisions.map(({ index }) => [index, answered[index]?.text ?? null])) },
        });
      }
      if (source && !arrived) {
        const { words: message, bare } = linkedAnswer(card, composed.message, chosen, body);
        composed.message = message;
        const sent = await sendOverLink(req, reply, {
          card, source, attempt, ids, earlier, words: message, alike, leavesOpen: !composed.allResolved,
          bare: bare || body.decisions.some(({ choice }) => choice === 'approve' || choice === 'default' || choice === 'offered'),
          late: () => (isReadAnew(store.getCardById(id)) ? 'This question changed meanwhile. Look at it again before you send.'
            : overtaken(card, body, pressMs, { presses: false })?.error ?? null),
        });
        if (!sent) return reply;
        ({ sentAt, messageId } = sent);
      } else {
        if (earlier?.state !== 'recorded' && !reserveCardRequest(decideRequestKey, body.confirmNotDelivered, retry)) {
          return reply.code(409).send({ error: 'This decision was already dispatched. Check the thread before retrying.' });
        }
        messageId = retry?.messageId ?? null;
        sentAt = retry?.sentAt;
      }
      if (card.threadId && !messageId) {
        const named = goesByName(earlier, attempt);
        sentAt ??= new Date().toISOString();
        let dispatchId: string;
        try {
          const messageName = named ? ids.messageId : null;
          if (retry) store.repeatDispatchedReply(retry.id, ids.messageId, messageName, hashReplyText(composed.message));
          dispatchId = retry?.id ?? store.recordDispatchedReply(
            card.threadId,
            card.id,
            hashReplyText(composed.message),
            sentAt,
            messageName,
            expectedAskMsgId,
            body.clientRequestId,
            ids.messageId
          );
          store.leavesAskOpen(dispatchId, composed.allResolved ? null : expectedAskMsgId);
        } catch (err) {
          releaseUndelivered(decideRequestKey);
          return reply.code(503).send({
            error:
              'Local storage is unavailable or read-only. Nothing was sent to T3; retry once storage recovers.',
            dispatchFailedBeforeDelivery: true,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
        const res = await environments.localReply(card.threadId, composed.message, named ? { ids } : {});
        messageId = extractDispatchedMessageId(res.stdout);
        const preDelivery = res.failedBeforeDelivery === true && !res.timedOut && !messageId;
        try {
          const recover = !res.ok && composed.allResolved && card.kind !== 'outbound_draft';
          store.finalizeDispatchedReply(dispatchId, messageId, recover);
        } catch (err) {
          console.warn('[decide] finalizeDispatchedReply failed after T3 delivery:', err);
        }
        if (!res.ok) {
          // The try before this one went out, so the next still looks for it.
          const forget = preDelivery && !earlier;
          if (forget) {
            store.deleteDispatchedReply(dispatchId);
          }
          recordFailedAttempt(decideRequestKey, forget);
          return reply
            .code(res.repeat ? 503 : res.timedOut ? 504 : 502)
            .send({
              error: res.stderr || 'Failed to dispatch decisions to T3 thread',
              messageId,
              dispatchFailedBeforeDelivery: preDelivery,
            });
        }
      }

      if (!retry?.messageId) recordOutcome(decideRequestKey, 'confirmed');
      // Guard post-dispatch state update: only record progress or close if the same ask is still active
      // and the card is not a live native T3 runtime request.
      const freshCard = store.getCardById(card.id);
      const stands = freshCard && (stillShows(freshCard, card) || (isSameAsk(freshCard) && (takesAnswer(freshCard) || closedByThread(freshCard))));
      const progress = stands && !freshCard.metadata.t3RuntimeRequest &&
        sameOwnDefaults(freshCard.items, card.items, defaultsTaken) ? progressFor(freshCard) : null;
      const stillSameAsk = progress?.ok === true;
      const closedBySharedDraft = new Set<string>();
      const approveSentBroughtDrafts = () => {
        for (const draft of sentBroughtDrafts) {
          const latest = store.getCommsById(draft.id);
          if (latest && latest.direction === 'outbound_draft' && latest.state !== 'approved') {
            store.releaseDraft(latest.id);
            const sentText = sentDraftOverrides.get(latest.id);
            store.updateCommsState(latest.id, 'approved', sentText ? { sentText } : undefined);
            for (const pairedId of store.findPairedOutboundDraftCardIds(latest)) closedBySharedDraft.add(pairedId);
            store.closeDraftCards(latest, note, { resolvedAt: sentAt });
            for (const otherId of store.settleBroughtDraftOnCards(latest, 'approved_sent', note, { resolvedAt: sentAt })) {
              closedBySharedDraft.add(otherId);
            }
          }
        }
      };
      let resolvedNow = false;
      if (freshCard && stillSameAsk) {
        store.transaction(() => {
          store.updateCardMetadata(card.id, {
            ...freshCard.metadata,
            answeredDecisions: progress.nextAnsweredDecisions,
          });
          if (progress.allResolved) {
            store.updateCardStatus(card.id, 'done', {
              resolutionNote: note,
              resolvedAt: sentAt,
            });
            // The person closed the other questions while this answer went out, so it was the last one after all.
            if (!composed.allResolved && card.threadId && messageId) store.replyLeavesOpen(card.threadId, messageId, null);
            resolvedNow = true;
          }
          approveSentBroughtDrafts();
          store.reconcileWorkstreamsFromOpenCards();
        });
      } else {
        store.transaction(() => {
          if (composed.allResolved) draftAnswered(card, sentAt);
          approveSentBroughtDrafts();
        });
      }
      for (const otherId of closedBySharedDraft) {
        if (otherId === card.id) continue;
        const other = store.getCardById(otherId);
        const otherSource = other?.status === 'done' ? linkedSource(other) : null;
        if (otherSource) environments.answered(otherSource);
      }
      const [on, sent] = freshCard && stillSameAsk && isTyped && hasOtherReading(freshCard) ? [freshCard, bodyFor(freshCard)] : [card, body];
      answers.notePress(on, messageId, composed.message, new Date(pressMs).toISOString(), sent.decisions.map(({ index }) => index),
        new Map(sent.decisions.flatMap(({ index, choice, until }) => (choice === 'hold' && until ? [[index, until] as const] : []))));
      if (messageId) words?.sent(messageId, sentAt ?? new Date(pressMs).toISOString());
      if (messageId && !words) answers.noteRow(on, { messageId, text: composed.message, at: new Date(pressMs).toISOString() }, sent.questions);
      if (source && (composed.allResolved || resolvedNow)) environments.answered(source);

      store.recordAudit({
        action: 'card_decide',
        targetType: 'card',
        targetId: card.id,
        summary: resolvedNow || (!stillSameAsk && composed.allResolved) ? sentFrom.decide(card) : `Answered in part: ${card.title}`,
        detail: withoutReplyContext(composed.message).slice(0, 280),
      });

      if (all.some((item) => item.reading?.brings.some((b) => b.what === 'message'))) {
        sync.reconcileBroughtDrafts();
      }
      const snapshot = sync.emitSnapshot();
      if (card.threadId) {
        sync.emitTimelineUpdated({
          threadIds: [card.threadId],
          dbChanged: true,
          updatedAt: new Date().toISOString(),
        });
      }
      return {
        ok: true,
        allResolved: resolvedNow,
        askSuperseded: !stillSameAsk,
        dispatchedMessage: composed.message,
        messageId,
        snapshot,
      };
    } finally {
      words?.over();
      for (const k of heldDraftConfirmKeys) inFlightDraftConfirmKeys.delete(k);
      answersOnTheirWay.delete(id);
      inFlightCardMutations.delete(id);
    }
  });

  app.post('/api/cards/:id/take-default', { preSerialization: sayOutcome }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = takeDefaultRequestSchema.parse(req.body ?? {});
    if (inFlightCardMutations.has(id)) {
      return reply.code(409).send({ error: 'Another decision is already in flight for this card', repeat: true });
    }
    inFlightCardMutations.add(id);
    try {
      const first = store.getCardById(id);
      if (!first) return reply.code(404).send({ error: 'Card not found' });
      // An ask has one default, however often and in however many windows it is taken.
      const asked = askOf(first, body?.expectedAskMessageId);
      const taken = replyIds('default', id, asked);
      const clientRequestId = taken.messageId;
      const ids = namingAsk(taken, id, clientRequestId, body?.expectedAskMessageId);
      const looked = body?.confirmNotDelivered === true;
      const attempt: Attempt = { kind: 'default', cardId: id, clientRequestId, messageId: ids.messageId, looked };
      /** Whether a sync changed what is proposed since the press, while something else was waited for. */
      const changed = () => {
        const now = store.getCardById(id);
        return now !== null && askOf(now, body?.expectedAskMessageId) !== asked;
      };
      const arrived = (sent: SentReply | null) => {
        const words = first.recommendedDefault ?? 'Go with your default.';
        const itemsChanged = changed();
        return alreadySent(attempt, sent, words, { closes: !itemsChanged, itemsChanged, note: `default: ${words}` });
      };
      const earlier = await earlierTry(req, reply, attempt);
      if (earlier === 'answered') return reply;
      const card = store.getCardById(id);
      if (!card) return reply.code(404).send({ error: 'Card not found' });
      if (isHostAlert(card)) return reply.code(409).send(asksNothing);
      if (earlier && earlier.state !== 'absent') return arrived(earlier.sent);
      if (changed()) return reply.code(409).send({ error: 'This question changed or was closed meanwhile. Look at it again before you send.' });
      const source = linkedSource(card);
      const refused = source && refuseLinked(card, source, body);
      if (refused) return reply.code(409).send(refused);
      if (card.status !== 'open') {
        return reply.code(409).send(isClosedByPlan(card) ? closedMeanwhile(card) : { error: `Card is already ${card.status}` });
      }
      if (
        body?.expectedAskMessageId !== undefined &&
        (card.askMessageId ?? null) !== (body.expectedAskMessageId ?? null)
      ) {
        return reply
          .code(409)
          .send({ error: 'The agent asks something new on this card. Look at it before you send.' });
      }
      if (card.kind === 'outbound_draft' || card.kind === 'auth_grant' || Boolean(card.metadata?.t3RuntimeRequest)) {
        return reply
          .code(400)
          .send({ error: 'Outbound drafts, auth grants, and native T3 requests require explicit operator action.' });
      }

      // The words on the card are those of a plan by now, and it says at each answer what that sets off.
      const read = allItems(card).findIndex(({ reading }) => reading);
      if (read >= 0) {
        return reply.code(400).send({ error: `Item ${shownNumber(allItems(card)[read], read) ?? read + 1} needs a press of its own. Open the card to answer it.` });
      }

      const expectedAskMsgId = card.askMessageId ?? null;
      const expectedItemHashes = hashesOf(card.items);

      if (card.threadId && !source) {
        if (await blockWaitingPrompt(reply, card.threadId)) return reply;
      }

      let dispatchMsg: string;
      let sentAt: string | undefined;
      let nextAnswered: unknown = null;
      const initialProgress = extractDecisionProgress(card);
      const sameRevisions = (latest: InboxCard) => {
        const { revisions } = extractDecisionProgress(latest);
        return card.items.every((_, index) => revisions[index] === initialProgress.revisions[index]);
      };
      if (card.items.length > 0) {
        // Preserve previously answered items and dispatch defaults ONLY for remaining pending items
        const pendingIndices = card.items
          .map((_it, idx) => idx)
          .filter((idx) => !initialProgress.items[idx]);
        if (pendingIndices.length === 0) {
          return reply.code(400).send({ error: 'Every question on this card is answered already.' });
        }
        const expectedByIdx = new Map(
          (body?.expectedItems ?? []).map((entry) => [entry.index, entry])
        );
        const changedItemIndices = Array.isArray(card.metadata?.changedItemIndices)
          ? (card.metadata.changedItemIndices as unknown[]).filter(
              (n): n is number => typeof n === 'number' && Number.isInteger(n)
            )
          : [];
        for (const idx of pendingIndices) {
          const item = card.items[idx];
          const itemNum = shownNumber(item, idx) ?? idx + 1;
          // This route takes every default at once and need not say which words the person saw. The card does.
          if (ownDefault(item) || isImplicitReferenceApproval(item.ask)) {
            return reply.code(400).send({ error: `Item ${itemNum} needs a press of its own. Open the card to answer it.` });
          }
          const exp = expectedByIdx.get(idx);
          const hasCompleteExpectedSnapshot = Boolean(
            exp &&
              (exp.expectedItemHash !== undefined ||
                (exp.expectedAsk !== undefined &&
                  exp.expectedDefaultAction !== undefined &&
                  (!(item.context ?? '').trim() || exp.expectedContext !== undefined)))
          );
          if (changedItemIndices.includes(idx) && !hasCompleteExpectedSnapshot) {
            return reply.code(409).send({
              error: `Question ${itemNum} changed meanwhile. Look at it again before you send.`,
            });
          }
          if (exp) {
            if (exp.expectedItemHash !== undefined && exp.expectedItemHash !== hashDecisionItem(item)) {
              return reply.code(409).send({
                error: `Question ${itemNum} changed meanwhile. Look at it again before you send.`,
              });
            }
            if (exp.expectedAsk !== undefined && !matchesCleanedMaskedText(item.ask, exp.expectedAsk)) {
              return reply.code(409).send({
                error: `Question ${itemNum} changed meanwhile. Look at it again before you send.`,
              });
            }
            if (
              exp.expectedContext !== undefined &&
              !matchesCleanedMaskedText(item.context ?? '', exp.expectedContext ?? '')
            ) {
              return reply.code(409).send({
                error: `Question ${itemNum} changed meanwhile. Look at it again before you send.`,
              });
            }
            if (
              exp.expectedDefaultAction !== undefined &&
              !matchesCleanedMaskedText(item.defaultAction, exp.expectedDefaultAction)
            ) {
              return reply.code(409).send({
                error: `The default of question ${itemNum} changed meanwhile. Look at it again before you send.`,
              });
            }
          }
        }
        const composed = validateAndComposeDecisions(
          card,
          {
            decisions: pendingIndices.map((idx) => {
              const exp = expectedByIdx.get(idx);
              return {
                index: idx,
                choice: 'default' as const,
                expectedAsk: exp?.expectedAsk ?? card.items[idx].ask,
                ...(exp?.expectedContext !== undefined ? { expectedContext: exp.expectedContext } : {}),
                ...(exp?.expectedDefaultAction !== undefined
                  ? { expectedDefaultAction: exp.expectedDefaultAction }
                  : {}),
                ...(exp?.expectedItemHash !== undefined ? { expectedItemHash: exp.expectedItemHash } : {}),
              };
            }),
            markDone: true,
          },
          uploadsDir
        );
        if (!composed.ok) {
          return reply.code(composed.status).send({ error: composed.error });
        }
        dispatchMsg = composed.message;
        nextAnswered = composed.nextAnsweredDecisions;
      } else {
        if (!card.recommendedDefault || !card.reversibleDefault) {
          return reply
            .code(400)
            .send({ error: 'This card has no reversible default; send an explicit reply instead.' });
        }
        dispatchMsg = `Go with your default: ${card.recommendedDefault}`;
      }

      if (source) {
        dispatchMsg = linkedAnswer(card, dispatchMsg).words;
        const sent = await sendOverLink(req, reply, {
          card, source, attempt, ids, earlier, words: dispatchMsg, leavesOpen: false, bare: true,
        });
        if (!sent) return reply;
        sentAt = sent.sentAt;
      } else if (card.threadId) {
        const defaultExclusion = await checkThreadExclusionStatus(config, card.threadId);
        if (defaultExclusion === 'unavailable') {
          return reply.code(503).send({
            error:
              'Could not verify thread policy right now because T3 history is unavailable. Nothing was sent to T3; retry shortly.',
            dispatchFailedBeforeDelivery: true,
          });
        }
        if (defaultExclusion === 'excluded') {
          return reply.code(403).send({ error: 'Thread is excluded by policy' });
        }
        const plain = dispatchMsg;
        dispatchMsg = await contextualReply(card, plain);
        if (looked && !earlier) {
          const retry = await checkCardRetry(reply, card, clientRequestId, dispatchMsg, plain);
          if (retry === 'blocked') return reply;
          if (retry) {
            unclearTries.delete(req);
            dispatchMsg = retry.message;
          }
          if (retry?.messageId) {
            store.finalizeDispatchedReply(retry.id, retry.messageId);
            return arrived(store.getDispatchedReply(id, clientRequestId));
          }
        }
        if (await blockWaitingPrompt(reply, card.threadId)) return reply;
        if (
          await blockStaleLiveT3Ask(reply, card, {
            selectedIndices: card.items.map((_it, idx) => idx).filter((idx) => !initialProgress.items[idx]),
            checkAllItems: card.items.length === 0,
            rejectAppendedItems: true,
          })
        ) {
          return reply;
        }
        const beforeDispatch = store.getCardById(id);
        if (
          beforeDispatch?.threadId !== card.threadId ||
          beforeDispatch.status !== 'open' ||
          !cardAskStillMatches(beforeDispatch, expectedAskMsgId, expectedItemHashes) ||
          !sameRevisions(beforeDispatch) ||
          changed()
        ) {
          return reply.code(409).send({ error: 'This question changed or was closed meanwhile. Look at it again before you send.' });
        }
        const requestKey = clientRequestKey(clientRequestId, 'default', id);
        const named = goesByName(earlier, attempt);
        const noted = noteTry(attempt, ids, card, dispatchMsg, { again: earlier !== null, named });
        if (!noted) {
          unclearTries.add(req);
          return reply.code(409).send({ error: MAY_BE_THERE });
        }
        const dispatchId = noted.id;
        sentAt = noted.sentAt;
        const res = await environments.localReply(card.threadId, dispatchMsg, named ? { ids } : {});
        const messageId = extractDispatchedMessageId(res.stdout);
        const preDelivery = res.failedBeforeDelivery === true && !res.timedOut && !messageId;
        if (!res.ok) {
          // The next try looks for one that went out.
          const forget = preDelivery && !earlier;
          if (forget) store.deleteDispatchedReply(dispatchId);
          recordFailedAttempt(requestKey, forget);
          return reply
            .code(res.repeat ? 503 : res.timedOut ? 504 : 502)
            .send({
              error: res.stderr || 'Failed to dispatch default to T3',
              dispatchFailedBeforeDelivery: preDelivery,
            });
        }
        recordOutcome(requestKey, 'confirmed');
        try {
          store.finalizeDispatchedReply(dispatchId, messageId);
        } catch (err) {
          console.warn('[take-default] finalizeDispatchedReply failed after T3 delivery:', err);
        }
      }

      const freshCard = store.getCardById(card.id);
      const stillSameAsk = stillShows(freshCard, card) && sameRevisions(freshCard);
      if (freshCard && stillSameAsk) {
        if (nextAnswered) {
          store.updateCardMetadata(card.id, {
            ...freshCard.metadata,
            answeredDecisions: nextAnswered,
          });
        }
        store.updateCardStatus(card.id, 'done', {
          resolutionNote: `default: ${(card.recommendedDefault ?? dispatchMsg).slice(0, 140)}`,
          resolvedAt: sentAt,
        });
        store.reconcileWorkstreamsFromOpenCards();
        if (hasBroughtMessage(card)) sync.reconcileBroughtDrafts();
      }
      if (source) environments.answered(source);
      store.recordAudit({
        action: 'take_default',
        targetType: 'card',
        targetId: card.id,
        summary: sentFrom.default(card),
        detail: dispatchMsg.slice(0, 280),
      });
      const snapshot = sync.emitSnapshot();
      if (card.threadId) {
        sync.emitTimelineUpdated({
          threadIds: [card.threadId],
          dbChanged: true,
          updatedAt: new Date().toISOString(),
        });
      }
      return {
        ok: true,
        askSuperseded: !stillSameAsk,
        dispatchedMessage: dispatchMsg,
        snapshot,
      };
    } finally {
      inFlightCardMutations.delete(id);
    }
  });

  app.post('/api/cards/:id/status', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = cardStatusRequestSchema.parse(req.body);

    const card = store.getCardById(id);
    if (!card) {
      const hadGuard = body.expectedStatus !== undefined || body.expectedUpdatedAt !== undefined ||
        body.expectedAskMessageId !== undefined || body.expectedResolutionNote !== undefined || body.expectedSnoozedUntil !== undefined;
      return reply.code(hadGuard ? 409 : 404).send({
        error: hadGuard ? 'This card changed. Refresh before updating its status.' : 'Card not found',
      });
    }

    if (!canMove(card, body.status, body.snoozedUntil)) return reply.code(422).send(answerInFlow);
    // Undo and Reopen have nothing left to do for a card that is back by itself, such as with a newer ask.
    if (body.status === 'open' && card.status === 'open') return { ok: true, snapshot: sync.emitSnapshot() };
    if (!matchesCardExpectations(card, body) ||
        (body.expectedResolutionNote !== undefined && card.resolutionNote !== body.expectedResolutionNote) ||
        (body.expectedSnoozedUntil !== undefined && card.snoozedUntil !== body.expectedSnoozedUntil)) {
      return reply.code(409).send({ error: 'This card changed. Refresh before updating its status.' });
    }
    if (isClosed(body.status) && onlyClosesByItself(card)) return reply.code(409).send(staysOpen);

    store.updateCardStatus(card.id, body.status, {
      snoozedUntil: body.status === 'snoozed' ? (body.snoozedUntil ?? null) : null,
      resolutionNote: body.note ?? null,
    });
    if (isClosed(card.status) !== isClosed(body.status)) {
      store.movedByHand([card.id]);
      if (isClosed(card.status)) answers.takenBack(card);
      environments.cardsMoved();
    }
    store.reconcileWorkstreamsFromOpenCards();

    store.recordAudit({
      action: `card_${body.status}`,
      targetType: 'card',
      targetId: card.id,
      summary: pressed(body.status, card.title),
      detail: body.snoozedUntil ?? body.note ?? null,
    });

    return { ok: true, snapshot: sync.emitSnapshot() };
  });

  /**
   * The person takes back the day that they gave an item, or says that words which keep the card open move nothing. The agent has
   * heard of it already.
   */
  app.post('/api/cards/:id/undo-move', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { index, day, messageId } = undoMoveRequestSchema.parse(req.body);
    const card = store.getCardById(id);
    if (!card) return reply.code(404).send({ error: 'Card not found' });
    if (index === undefined) {
      if (inFlightCardMutations.has(id)) return reply.code(409).send({ error: 'An answer to this card is on its way. Try again in a moment.' });
      if (!messageId || !answers.movedNothing(card, messageId)) return reply.code(409).send({ error: 'These words do not keep the card open any more.' });
      store.recordAudit({ action: 'undo_move', targetType: 'card', targetId: id, summary: `You moved nothing: ${card.title}`, detail: null });
      return { ok: true, snapshot: sync.emitSnapshot() };
    }
    const needed = withReading(card).items[index]?.needed;
    if (needed?.saidBy !== 'person' || needed.day !== day || needed.messageId !== messageId) {
      return reply.code(409).send({ error: 'This item changed. Refresh before you take the day off it.' });
    }
    answers.undoMove(card, index);
    asks.takeDayOff(id, index, day);
    store.reconcileWorkstreamsFromOpenCards();
    store.recordAudit({ action: 'undo_move', targetType: 'card', targetId: id, summary: `Back to its own date: ${card.title}`, detail: null });
    return { ok: true, snapshot: sync.emitSnapshot() };
  });

  /** The person closes the questions of one day and not the card. The agent hears nothing of it, as when they close a card. */
  app.post('/api/cards/:id/close-questions', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { questions, undo, expectedAskMessageId, expectedItems, expectedItemHashes } = closeQuestionsRequestSchema.parse(req.body);
    const card = store.getCardById(id);
    if (!card) return reply.code(404).send({ error: 'Card not found' });
    if (questions.some(({ index }) => answersOnTheirWay.get(id)?.includes(index))) {
      return reply.code(409).send({ error: 'An answer to this question is on its way. Try again in a moment.' });
    }
    const all = allItems(card);
    const progress = extractDecisionProgress(card);
    const { items, revisions } = progress;
    const isAsShown = card.status === 'open' && (card.askMessageId ?? null) === (expectedAskMessageId ?? null) &&
      showsSameItems(card, { expectedItems, expectedItemHashes }) && questions.every(({ index, revision }) =>
        all[index] && (revisions[index] ?? null) === revision && (undo ? Boolean(items[index]?.closed) : !items[index]));
    if (!isAsShown) return reply.code(409).send({ error: 'This card changed meanwhile. Look at it again.' });
    const chosen = new Set(questions.map(({ index }) => index));
    if (!undo && all.every((_, index) => items[index] || chosen.has(index))) {
      return reply.code(409).send({ error: 'Nothing else is open on this card any more. Close the card itself.' });
    }
    const at = new Date().toISOString();
    const held = { ...progress.held };
    const moved = { ...progress.moved };
    for (const index of chosen) {
      if (undo) {
        const { closed } = items[index]!;
        if (closed?.held) held[index] = at;
        if (closed?.moved) moved[index] = closed.moved;
        delete items[index];
      } else {
        items[index] = {
          choice: 'done', text: 'Closed without an answer', answeredAt: at, itemHash: hashDecisionItem(all[index]),
          itemNumber: shownNumber(all[index], index) ?? index + 1, closed: { held: held[index], moved: moved[index] },
        };
        delete held[index];
        delete moved[index];
      }
      revisions[index] = at;
    }
    store.updateCardMetadata(id, { ...card.metadata, answeredDecisions: { ...progress, items, revisions, held, moved } });
    store.reconcileWorkstreamsFromOpenCards();
    store.recordAudit({
      action: 'card_status_change', targetType: 'card', targetId: id,
      summary: undo ? `Opened again in part: ${card.title}` : `Closed in part: ${card.title}`, detail: null,
    });
    environments.cardsMoved();
    return { ok: true, snapshot: sync.emitSnapshot() };
  });

  /** Looks again at what an alert is about, for a person who has just put it right. */
  app.post('/api/cards/:id/check', async (req, reply) => {
    const { id } = req.params as { id: string };
    const card = store.getCardById(id);
    if (!card) return reply.code(404).send({ error: 'Card not found' });
    if (!canCheckAgain(card)) return reply.code(409).send({ error: 'There is nothing to check again on this card.' });

    const checkId = String(card.metadata.checkId);
    const looked = sync.checkAgain(checkId).then(() => true);
    // A tool can take minutes to answer. The page then says that the check goes on, and hears how it ended.
    looked.catch((err) => console.warn(`[alerts] ${checkId} could not be checked:`, err instanceof HostError ? err.message : err));
    let timer: NodeJS.Timeout | undefined;
    const ended = await Promise.race([
      // A machine that is not connected says so in words for the person.
      looked.catch((err) => (err instanceof HostError ? err : Promise.reject(err))),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), CHECK_WAIT_MS); }),
    ]).finally(() => clearTimeout(timer));
    if (ended instanceof HostError) return reply.code(ended.status).send({ error: ended.message });
    const works = store.getCardById(id)?.resolutionNote === 'recovered_automatically';
    return {
      state: works ? 'works' : ended ? 'same' : 'checking',
      checkedAt: store.listHealthChecks().find((check) => check.id === checkId)?.lastCheckedAt ?? null,
      snapshot: sync.emitSnapshot(),
    };
  });

  /** Moves cards as a person wants it, and says what brings them back. To call within a transaction, with `cardsMoved` after it. */
  function moveCards(ids: string[], to: CardStatus, snoozedUntil: string | null, note: string) {
    const updated = store.batchUpdateCardStatus(ids, to, { snoozedUntil: to === 'snoozed' ? snoozedUntil : null, resolutionNote: note });
    store.movedByHand(updated.previousStates.filter((p) => isClosed(p.status) !== isClosed(to)).map((p) => p.id));
    return updated;
  }

  /** Brings cards back as they were before a move. One that changed since stays as it is. */
  function putBack(entries: CardStateSnapshot[]) {
    const closedCards = () => new Map(entries.flatMap(({ id }) => {
      const card = store.getCardById(id);
      return card !== null && isClosed(card.status) ? [[id, card] as const] : [];
    }));
    const closedBefore = closedCards();
    const counts = store.restoreCardStates(entries);
    // Undoing a snooze neither closes nor opens a card, so its draft stays as it is.
    const closedNow = closedCards();
    store.movedByHand(entries.map(({ id }) => id).filter((id) => closedBefore.has(id) !== closedNow.has(id)));
    for (const [id, card] of closedBefore) if (!closedNow.has(id)) answers.takenBack(card);
    environments.cardsMoved();
    return counts;
  }

  /** Gives one card a priority that no rule changes any more. */
  function prioritize(card: InboxCard, priority: Priority) {
    store.updateCardPriorityAndScore(card.id, priority, { urgent: 110, high: 85, normal: 55, low: 25 }[priority], card.appliedRuleIds, true);
  }

  app.post('/api/cards/batch-status', async (req, reply) => {
    const body = batchCardStatusRequestSchema.parse(req.body);

    if (body.status === 'snoozed' && !body.snoozedUntil) {
      return reply.code(400).send({ error: 'snoozedUntil is required when batch-snoozing cards' });
    }

    // Leave Flow questions to Flow and open alerts to the machine that raised them.
    let questions = 0;
    const ids = body.ids.filter((id) => {
      const card = store.getCardById(id);
      if (card && isFlowCard(card)) {
        questions++;
        return false;
      }
      return !card || !isClosed(body.status) || !onlyClosesByItself(card);
    });
    if (ids.length === 0 && body.ids.length > 0) {
      if (questions === body.ids.length) return reply.code(422).send(answerInFlow);
      return reply.code(409).send(staysOpen);
    }

    const reopened = isClosed(body.status) ? []
      : ids.flatMap((id) => store.getCardById(id) ?? []).filter((card) => isClosed(card.status));
    const res = store.transaction(() => {
      for (const id of ids) {
        const state = body.expectedCardStates && Object.hasOwn(body.expectedCardStates, id)
          ? body.expectedCardStates[id] : undefined;
        const legacyAsk = body.expectedAskMessageIds && Object.hasOwn(body.expectedAskMessageIds, id)
          ? body.expectedAskMessageIds[id] : body.expectedAskMessageId;
        if (!state && legacyAsk === undefined) continue;
        const current = store.getCardById(id);
        if (!current || (legacyAsk !== undefined && (current.askMessageId ?? null) !== legacyAsk) ||
            !matchesCardExpectations(current, {
              expectedStatus: state?.status,
              expectedUpdatedAt: state?.updatedAt,
              expectedAskMessageId: state?.askMessageId,
            })) return null;
      }
      return moveCards(ids, body.status, body.snoozedUntil ?? null, body.note ?? `batch_${body.status}_in_inbox`);
    });
    if (!res) {
      return reply.code(409).send({ error: 'One or more cards changed. Refresh before updating the batch.' });
    }
    for (const card of reopened) answers.takenBack(card);
    environments.cardsMoved();

    if (res.updatedIds.length === 0) {
      return reply.code(404).send({ error: 'No matching cards found' });
    }

    store.recordAudit({
      action: `batch_card_${body.status}`,
      targetType: 'card',
      targetId: res.updatedIds[0],
      summary: pressed(body.status, cardCount(res.updatedIds.length)),
      detail: body.snoozedUntil ?? body.note ?? null,
    });

    return {
      ok: true,
      updatedCount: res.updatedIds.length,
      updatedIds: res.updatedIds,
      previousStates: res.previousStates,
      snapshot: sync.emitSnapshot(),
    };
  });

  app.post('/api/cards/batch-restore', async (req, reply) => {
    const body = batchCardRestoreRequestSchema.parse(req.body);
    // Undo of a single snooze also comes through here.
    const entries = body.entries.filter(e => {
      const card = store.getCardById(e.id);
      return body.entries.length === 1 ? canMove(card, e.status, e.snoozedUntil) : !card || !isFlowCard(card);
    });
    if (!entries.length) return reply.code(422).send(answerInFlow);

    const { restoredCount, skippedCount } = putBack(entries.map((e) => ({
      id: e.id,
      status: e.status,
      snoozedUntil: e.snoozedUntil ?? null,
      resolvedAt: e.resolvedAt ?? null,
      resolutionNote: e.resolutionNote ?? null,
      expectedStatus: e.expectedStatus,
      expectedSnoozedUntil: e.expectedSnoozedUntil,
      expectedResolutionNote: e.expectedResolutionNote,
      expectedAskMessageId: e.expectedAskMessageId,
    })));

    if (restoredCount === 0 && skippedCount === 0) {
      return reply.code(404).send({ error: 'No matching cards found to restore' });
    }

    if (restoredCount > 0) {
      store.recordAudit({
        action: entries.length === 1 ? 'card_undo' : 'batch_card_undo',
        targetType: 'card',
        targetId: entries[0].id,
        summary: entries.length === 1
          ? `Back in ${CARD_TAB[entries[0].status]}: ${store.getCardById(entries[0].id)?.title}`
          : `Put ${cardCount(restoredCount)} back where ${restoredCount === 1 ? 'it was' : 'they were'}`,
        detail: skippedCount > 0 ? `${skippedCount} had changed since and stayed as ${skippedCount === 1 ? 'it was' : 'they were'}` : null,
      });
    }

    return { ok: true, restoredCount, skippedCount, snapshot: sync.emitSnapshot() };
  });

  app.post('/api/cards/:id/priority', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = cardPriorityRequestSchema.parse(req.body);

    const card = store.getCardById(id);
    if (!card) {
      const hadGuard = body.expectedStatus !== undefined || body.expectedUpdatedAt !== undefined || body.expectedAskMessageId !== undefined;
      return reply.code(hadGuard ? 409 : 404).send({
        error: hadGuard ? 'This card changed. Refresh before updating its priority.' : 'Card not found',
      });
    }

    if (!matchesCardExpectations(card, body)) {
      return reply.code(409).send({ error: 'This card changed. Refresh before updating its priority.' });
    }

    const remembered = Boolean(body.remember && (card.threadId || card.sender));
    if (remembered) {
      const matchField = card.threadId ? 'thread_id' : card.kind === 'tracker_triage' ? 'due_tasks' : 'sender';
      const matchValue = card.threadId ?? card.sender ?? card.title;
      const isBoost = PRIORITY_RANK[body.priority] >= PRIORITY_RANK[card.basePriority];
      // Replace any prior boost/demote rule for this same target so the latest operator choice wins
      for (const name of ruleTargets(matchValue)) store.deletePriorityRulesForTarget(matchField, name, card.groupId ?? null);
      store.addRule({
        ruleType: isBoost ? 'boost' : 'demote',
        matchField,
        matchValue,
        matchName: card.threadId ? card.threadTitle : card.sender,
        workspace: card.threadId && card.workspace,
        groupId: card.groupId,
        priorityOverride: body.priority,
        reason: '',
        active: true,
      });
      sync.reapplyRules();
    } else {
      prioritize(card, body.priority);
    }
    if (PRIORITY_RANK[body.priority] > PRIORITY_RANK[card.priority]) push.markTold(card);

    store.recordAudit({
      action: 'priority_change',
      targetType: 'card',
      targetId: card.id,
      summary: `Priority set to ${body.priority}: ${card.title}`,
      detail: remembered ? 'Remembered for future asks from this source.' : null,
    });

    return { ok: true, snapshot: sync.emitSnapshot() };
  });

  // ---- Thread Start, Inspect, Configure (Subscription/Model switch) & Lane ----

  /** What Recent activity calls a thread. */
  const threadName = (threadId: string) => store.listWorkstreams().find((w) => w.threadId === threadId)?.title ?? 'a thread';

  /** The machine a list of plans is asked for, or null for this computer as its files and its `t3` command describe it. */
  function planMachine(query: unknown) {
    const { environment } = z.object({ environment: environmentIdSchema.optional() }).parse(query);
    if (!environment) return null;
    const machine = environments.machinePlans(environment);
    if (!machine) throw Object.assign(new Error('That machine is no longer in Machines.'), { statusCode: 404 });
    return { ...machine, environment };
  }

  /** The plans of a machine as the page lists them. What this computer's T3 is set to show of its own counts there too, wherever the list came from. */
  const plansOn = (environmentId: string, plans: readonly T3ProviderLimits[]) =>
    environmentId === config.t3EnvironmentId ? catalogService.fromT3(store, plans) : machineCatalog(plans);

  /** The models of a list of plans, looked up once for each list that a T3 sends. */
  const modelsOf = new WeakMap<readonly T3ProviderLimits[], ReturnType<typeof plansOn>>();
  /** The plan picked for tidying, by the machines where a thread can start with it now. */
  function tidyingPlans(environmentIds: readonly string[]): Record<string, PlanChoice> {
    const pick = automation.planInUse();
    return Object.fromEntries(!pick ? [] : environmentIds.flatMap((environmentId) => {
      const plans = environments.machinePlans(environmentId)?.plans ?? [];
      if (!canStart(plans.find(({ instanceId }) => instanceId === pick.providerInstanceId), Date.now())) return [];
      const listed = modelsOf.get(plans) ?? plansOn(environmentId, plans);
      modelsOf.set(plans, listed);
      const model = listed.find(({ providerInstanceId }) => providerInstanceId === pick.providerInstanceId)?.models.find(({ id }) => id === pick.model);
      return model ? [[environmentId, { provider: pick.providerInstanceId, model: pick.model, ...effortChoice(model, pick.effort) }]] : [];
    }));
  }

  /** Whether the picked plan reads first what a person types on a card that no thread waits behind. */
  const readsCardWords = () => Boolean(opts?.readMaintenance) || automation.mayAskAtOnce;
  const cardRequests = new CardRequests({
    store, config, machines: environments,
    hiddenGroups: () => contexts.hiddenGroups(),
    threadsFor: (taskKeys) => foundWorkstreams.threadsFor(taskKeys),
    plansFor: tidyingPlans,
    readsWords: readsCardWords,
    readsHistory: () => localHistoryState(config) === 'readable',
    readAgain: (connectorId) => sync.accountChanged(connectorId),
    asShown: (card) => environments.asShown(sync.asShown(card)),
  });
  sync.requests = cardRequests;
  sync.subscribe(() => cardRequests.noticed());

  app.get('/api/providers/catalog', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const machine = planMachine(req.query);
    if (machine) return { ok: true, providers: plansOn(machine.environment, machine.plans) };
    const { providers, changed } = await catalogService.getCatalog(store);
    if (changed) {
      broadcastCatalog(providers);
    }
    return { ok: true, providers, profile: providers[0]?.profile ?? t3ProfileOnDisk(config) };
  });

  // How much is left in each plan now, for the list where a person picks one.
  app.get('/api/providers/room', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const machine = planMachine(req.query);
    // Nobody knows how much is left while the machine is away.
    if (machine) return { rooms: machine.now ? roomsIn(machine.plans, Date.now()) : {} };
    return { rooms: await maintenancePlanner.rooms() };
  });

  type StartAnswer = { code: number; answer: object };
  /** The starts that are on their way over a connection. A page that asks for one again, such as after a reload, waits for the same answer. */
  const startsUnderWay = new Map<string, Promise<StartAnswer>>();

  /** What one press of "Start thread" is called over a connection, and where its outcome is noted. */
  function overConnection(environmentId: string, press: string, { projectId, message }: Pick<NewThread, 'projectId' | 'message'>) {
    const ids = startIds(environmentId, projectId, press, message);
    return { ids, key: clientRequestKey(ids.commandId, 'machine-start') };
  }

  const startedOn = (environmentId: string, threadId: string): StartAnswer => ({ code: 200, answer: {
    ok: true, threadId, threadLink: `t3-thread://v2/${environmentId}/${threadId}`, snapshot: sync.emitSnapshot(),
  } });

  /**
   * What is known of a press that went over the connection to this computer's T3 before. The `t3` command knows no IDs
   * and would make a second thread of it, so it runs only when this is null. `looked` says that the person has looked in
   * T3, and the thread is not there.
   */
  async function earlierStart(press: string, asked: Pick<NewThread, 'projectId' | 'message'>, looked: boolean): Promise<StartAnswer | null> {
    const { ids, key } = overConnection(config.t3EnvironmentId, press, asked);
    const running = startsUnderWay.get(ids.commandId);
    if (running) return running;
    if (wentOut(key)) return startedOn(config.t3EnvironmentId, ids.threadId);
    if (looked || !isNoted(key)) return null;
    return { code: 409, answer: { error: 'An earlier try may have started it already.', mayHaveArrived: true } satisfies ReplyFailure };
  }

  /**
   * Starts a thread on a paired machine, over its connection alone. The IDs are made from the press, so a further
   * try is the same start to T3, which never makes a second thread of it. `words` are the person's own, when the first
   * message holds more than those. With `isQuiet` Recent activity says where it started and not what for: the words can
   * name a group that is hidden, now or later, and are no part of the thread that would hide the line.
   */
  function startOnMachine(environmentId: string, press: string, asked: NewThread, words = asked.message, isQuiet = false): Promise<StartAnswer> {
    const { ids, key } = overConnection(environmentId, press, { projectId: asked.projectId, message: words });
    const failed = (error: string, code: number, unclear: boolean): StartAnswer => ({ code, answer: {
      error, ...(code === 503 && { repeat: true }), ...(unclear ? { mayHaveArrived: true } : { dispatchFailedBeforeDelivery: true }),
    } satisfies ReplyFailure & { dispatchFailedBeforeDelivery?: boolean } });

    async function start(): Promise<StartAnswer> {
      if (wentOut(key)) return startedOn(environmentId, ids.threadId);
      const first = reserveRequest(key);
      // Nothing of this process is on its way for it. T3 takes a command once, whoever sent it before.
      if (!first) reserveRequest(key, { repeatable: true });
      const { provider, model, options } = asked.plan ?? {};
      try {
        const { threadId, project, machine } = await environments.startThread(environmentId, asked, ids,
          (plans) => validateOptionsAgainstCatalog(plansOn(environmentId, plans), provider, model, options).ok);
        recordOutcome(key, 'confirmed');
        try {
          store.recordAudit({
            action: 'start_workstream', targetType: 'thread', targetId: scoped(environmentId, threadId),
            summary: `Started a thread in ${project} on ${machine}${asked.title && !isQuiet ? `: ${asked.title}` : ''}`, detail: isQuiet ? null : words.slice(0, 240),
          });
        } catch (err) {
          console.warn('[threads/start] recordAudit failed after start:', err);
        }
        return startedOn(environmentId, threadId);
      } catch (error) {
        if (!(error instanceof HostError)) {
          recordFailedAttempt(key, first);
          throw error;
        }
        // T3 answers a start it has made with the thread. So its refusal says of an earlier try too that it made none.
        const unclear = error instanceof UnknownOutcome || (!first && error.status !== 502);
        recordFailedAttempt(key, !unclear);
        return failed(error.message, error.status, unclear);
      }
    }

    const running = startsUnderWay.get(ids.commandId) ?? start().finally(() => startsUnderWay.delete(ids.commandId));
    startsUnderWay.set(ids.commandId, running);
    return running;
  }

  app.post('/api/threads/start', async (req, reply) => {
    const emptyToUndefined = (v: unknown) =>
      typeof v === 'string' && v.trim() === '' ? undefined : v;
    const body = z
      .object({
        environmentId: environmentIdSchema.optional(),
        projectId: z.string().refine((id) => t3Id.safeParse(id).success, 'Invalid project identifier'),
        message: z.string().trim().min(1).max(12000),
        title: z.preprocess(emptyToUndefined, z.string().trim().max(160).optional()),
        provider: z.preprocess(
          emptyToUndefined,
          z.string().trim().refine(isValidProviderOrModel, 'Invalid provider identifier').optional()
        ),
        model: z.preprocess(
          emptyToUndefined,
          z.string().trim().refine(isValidProviderOrModel, 'Invalid model identifier').optional()
        ),
        options: modelOptions,
        worktree: z.preprocess(
          emptyToUndefined,
          z.string().trim().refine(isGitName, 'Invalid worktree base ref').optional()
        ),
        branch: z.preprocess(
          emptyToUndefined,
          z.string().trim().refine(isGitName, 'Invalid branch name').optional()
        ),
        clientRequestId: z.preprocess(
          emptyToUndefined,
          z.string().trim().min(1).max(200).optional()
        ),
        confirmNotDelivered: z.boolean().optional().default(false),
      })
      .superRefine((val, ctx) => {
        if (!val.environmentId && !isValidProjectId(val.projectId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['projectId'],
            message: 'Invalid project identifier',
          });
        }
        if (Boolean(val.provider) !== Boolean(val.model)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['provider'],
            message: 'Provider and model must be specified together',
          });
        }
        if (val.options && Object.keys(val.options).length && (!val.provider || !val.model)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['options'],
            message: 'Model options require a provider and model',
          });
        }
        if (val.branch && !val.worktree) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['branch'],
            message: 'Branch requires a worktree base ref',
          });
        }
      })
      .parse(req.body);

    if (body.title && isExcludedThreadTitle(config, body.title)) {
      return reply.code(403).send({ error: `${BRAND.name} is set to leave out threads with this title. Pick another one.`, dispatchFailedBeforeDelivery: true });
    }
    if (body.environmentId) {
      const { environmentId, projectId, message, title, provider, model, options, worktree, branch } = body;
      try {
        store.assertWritable();
      } catch {
        throw new ClientRequestStorageError();
      }
      const { code, answer } = await startOnMachine(environmentId, body.clientRequestId ?? crypto.randomUUID(), {
        projectId, message, title, worktree, branch, ...(provider && model ? { plan: { provider, model, options } } : {}),
      });
      return reply.code(code).send(answer);
    }

    const earlier = body.clientRequestId ? await earlierStart(body.clientRequestId, body, body.confirmNotDelivered) : null;
    if (earlier) return reply.code(earlier.code).send(earlier.answer);

    const project = await lookupActiveT3Project(config, body.projectId);
    if (!project) {
      return reply.code(503).send({
        error: 'T3\'s projects cannot be read right now. Nothing was sent to T3; try again shortly.',
        dispatchFailedBeforeDelivery: true,
      });
    }
    if (project.excluded || !project.exists) {
      return reply.code(project.excluded ? 403 : 404).send({ error: 'T3 no longer has that project. Pick another one.', dispatchFailedBeforeDelivery: true });
    }
    const startOptsCheck = await catalogService.validateOptions(
      store,
      body.provider || undefined,
      body.model || undefined,
      body.options
    );
    if (!startOptsCheck.ok) {
      return reply.code(400).send({ error: startOptsCheck.error });
    }
    try {
      store.assertWritable();
    } catch (err) {
      return reply.code(503).send({
        error:
          'Local storage is unavailable or read-only. Nothing was sent to T3; retry once storage recovers.',
        dispatchFailedBeforeDelivery: true,
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    const startRequestKey = clientRequestKey(body.clientRequestId, 'thread-start');
    if (startRequestKey) {
      if (inFlightThreadStartRequests.has(startRequestKey) ||
          !reserveRequest(startRequestKey, { retryUncertain: body.confirmNotDelivered })) {
        return reply.code(409).send({
          error: 'This start went out already.',
        });
      }
      inFlightThreadStartRequests.add(startRequestKey);
    }

    let res: Awaited<ReturnType<typeof startT3Thread>>;
    try {
      res = await startT3Thread(config, {
        projectId: body.projectId,
        message: body.message,
        title: body.title || undefined,
        providerInstanceId: body.provider || undefined,
        model: body.model || undefined,
        options: body.options,
        worktree: body.worktree || undefined,
        branch: body.branch || undefined,
      });
    } finally {
      if (startRequestKey) inFlightThreadStartRequests.delete(startRequestKey);
    }
    if (!res.ok || !res.threadId) {
      const refusal = refusalOf(res.stderr, body, project.title ?? 'that project');
      const preDelivery = (res.failedBeforeDelivery === true || refusal !== null) && !res.timedOut &&
        !res.threadId && !extractDispatchedMessageId(res.stdout) && !parseStartedThreadOutput(res.stdout).threadId;
      recordFailedAttempt(startRequestKey, preDelivery);
      return reply
        .code(res.timedOut ? 504 : 502)
        .send({
          error: refusal ?? (res.stderr || 'T3 did not say which thread it started.'),
          ...(preDelivery ? { dispatchFailedBeforeDelivery: true } : {}),
        });
    }

    recordOutcome(startRequestKey, 'confirmed');
    const threadLink = `t3-thread://v2/${config.t3EnvironmentId}/${res.threadId}`;

    try {
      store.recordAudit({
        action: 'start_workstream',
        targetType: 'thread',
        targetId: res.threadId ?? body.projectId,
        summary: `Started a thread in ${project.title ?? body.projectId}${body.title ? `: ${body.title}` : ''}`,
        detail: body.message.slice(0, 240),
      });
    } catch (err) {
      console.warn('[threads/start] recordAudit failed after start:', err);
    }

    let snapshot;
    try {
      snapshot = await sync.syncNow(false, { accounts: false });
    } catch {
      snapshot = sync.emitSnapshot();
    }

    return { ok: true, threadId: res.threadId, threadLink, snapshot };
  });

  type HistoryRefusal = 'excluded' | 'unavailable' | 'failed';
  /** Both reads in one start of the history reader. Nothing of the thread leaves before the policy is known. */
  const ifAllowed = async <T>(threadId: string, read: () => Promise<T | null>): Promise<T | HistoryRefusal> => {
    const [policy, answer] = await Promise.all([checkThreadExclusionStatus(config, threadId), read()]);
    return policy !== 'allowed' ? policy : answer === null ? 'failed' : answer;
  };
  /**
   * What T3's history on this computer has of a thread. Null when the paired link has to say it: for every other
   * machine's thread, and for this one's while nothing here reads T3's history. A read is often the first to find that
   * the reader stopped. The link has the same conversation, and its own check.
   */
  const fromHistory = async <T>(threadId: string, read: () => Promise<T | HistoryRefusal>): Promise<T | null> => {
    if (threadId.startsWith('@') || (localHistoryState(config) === 'unreadable' && environments.localConnected())) return null;
    if (!isValidThreadId(threadId)) throw new HostError('Invalid thread identifier', 400);
    const answer = await read();
    if (answer === 'excluded') throw new HostError('Thread is excluded by policy', 403);
    if (answer !== 'unavailable' && answer !== 'failed') return answer;
    if (environments.localConnected()) return null;
    throw answer === 'failed'
      // The CLI does not redact credentials. Never use its full text as a timeline fallback.
      ? new HostError('Failed to load thread messages', 502)
      : new HostError('Could not verify thread policy right now because T3 history is unavailable. Retry shortly.', 503);
  };

  /** The newest messages of a thread with the one that asks, for the plan that reads it. What waits in T3's queue has not reached the agent. */
  const conversationToRead = async (threadId: string, askMessageId: string) => {
    const receipts = store.getRecentDispatchedReplies(null, threadId).get(threadId) ?? [];
    const read = () => messagesForReading(config, threadId, askMessageId, MOST_TO_READ, receipts);
    const local = await fromHistory(threadId, () => ifAllowed(threadId, read));
    const linked = local ? null : environments.conversation(threadId);
    const linkedPage = linked ? await linked.forReading(MOST_TO_READ, askMessageId) : null;
    const page = local ?? linkedPage!;
    const unknownWritten = linkedPage?.unknownWritten;
    const receiptAtById = new Map(
      receipts.filter((r) => r.messageId).map((r) => [r.messageId!, new Date(r.createdAtMs).toISOString()])
    );
    const named = local ? local.messages
      : markOperatorMessages(page.messages, receipts.filter((receipt) => receipt.messageId));
    const asked = named.some(({ id }) => id === askMessageId) ? null
      : linked ? null : await getThreadSingleMessage(config, threadId, askMessageId);
    const unknownPrevious = new Set<string>(local?.unknownPrevious ?? linkedPage?.unknownPrevious);
    if (linked) {
      const seen = new Set(named.map(({ id }) => id));
      const replies = answers.readFor(threadId, askMessageId).filter(({ messageId }) => !seen.has(messageId));
      const missing = [...(seen.has(askMessageId) ? [] : [askMessageId]), ...replies.map(({ messageId }) => messageId)];
      if (missing.length) {
        const { texts } = await linked.messagesByIds(missing, 700, true);
        const known = new Map(replies.map(({ messageId, writtenAt }) => [messageId, writtenAt]));
        for (const [id, { role, text }] of texts) {
          const at = known.get(id) ?? store.getCardByAsk(threadId, id)?.askCreatedAt;
          if (!at || (id === askMessageId ? role !== 'assistant' : role !== 'user')) continue;
          named.push({ id, role, text, createdAt: at, createdBy: role === 'user' ? 'user' : 'agent' });
          unknownPrevious.add(id);
        }
      }
    }
    const raw = [...(asked ? [asked] : []), ...named].filter(({ role, text, deliveryState }) => role !== 'system' && text.trim() && deliveryState !== 'queued');
    const messages = [...raw].sort((a, b) =>
      inOrder({ createdAt: a.writtenAt ?? a.createdAt, id: a.id }, { createdAt: b.writtenAt ?? b.createdAt, id: b.id })
    );
    const newest = messages.at(-1);
    const isRunning = Boolean(page.activeRun) && Date.now() - Date.parse(newest ? (newest.writtenAt ?? newest.createdAt) : '') < STANDS_STILL_MS;
    // The agent may still be writing its newest one, and a message that was read is not read again.
    const isCut = isRunning && newest?.role === 'assistant' && newest.id !== askMessageId;
    if (isCut) messages.pop();
    // A shown text can give context, but never decides which message is newest or still being written.
    const written = asWritten(messages, askMessageId);
    if (page.messages.length >= MOST_TO_READ || linkedPage?.more) {
      for (const message of written) {
        if (message.role === 'assistant' && !unknownPrevious.has(message.id) && message !== asked) break;
        unknownPrevious.add(message.id);
      }
    }
    const shown = local?.shown ?? linkedPage?.shown ?? [];
    const first = written[0]?.writtenAt ?? written[0]?.createdAt;
    const steps = shown.filter((one) => !local || page.messages.length < MOST_TO_READ || one.createdAt >= first).sort(inOrder);
    // Preserve the order of queued replies that asWritten put before the ask.
    let next = 0;
    const context = written.flatMap((message) => {
      const start = next;
      while (next < steps.length && steps[next].createdAt <= (message.writtenAt ?? message.createdAt)) next++;
      return [...steps.slice(start, next), message];
    });
    context.push(...steps.slice(next));
    return {
      messages: context.map(({ id, runId, role, createdBy, byProgram, sentByOperator, text, createdAt, writtenAt }): ThreadMessage => ({
        id, runId, unknownPrevious: unknownPrevious.has(id), askedForSecret: asksForAccessBefore(isShown(id) ? [text] : local?.earlier.get(id) ?? []),
        by: role === 'assistant' ? 'agent' : sentByOperator || (createdBy === 'user' && !byProgram) ? 'person' : 'other',
        // What a reply is about is none of the person's words.
        text: role === 'user' ? withoutReplyContext(text) : text,
        at: role === 'user' && unknownWritten?.has(id) ? (receiptAtById.get(id) ?? null) : (writtenAt ?? createdAt),
      })),
      isRunning, isCut,
    };
  };

  /** All of a thread, to search it: with T3's history on this computer, else over the link. */
  const threadToSearch = (threadId: string): ThreadSource => {
    const receipts = store.getRecentDispatchedReplies(null, threadId).get(threadId) ?? [];
    let linked: ThreadSource | undefined;
    const local = threadId.startsWith('@') ? null : localThread(config, threadId, receipts);
    // The history reader can stop in the middle of a look, and come back.
    const now = () => (local && !(localHistoryState(config) === 'unreadable' && environments.localConnected()) ? local
      : linked ??= linkedThread({ ...environments.threadReader(threadId), marked: (lines) => markOperatorMessages(lines, receipts.filter((one) => one.messageId)) }));
    return {
      prepare: async (signal) => (await now().prepare?.(signal)) ?? (() => {}),
      find: (...asked) => now().find(...asked), read: (...asked) => now().read(...asked), before: (...asked) => now().before(...asked),
    };
  };

  // An idle page does not poll. Tell it once when a failed link lookup can try again, even if T3 stays quiet.
  const linkRetries = new Map<string, { at: number; timer: NodeJS.Timeout }>();
  const retryLinks = (threadId: string, at: number) => {
    const last = linkRetries.get(threadId);
    if (last && last.at <= at) return;
    clearTimeout(last?.timer);
    const timer = setTimeout(() => {
      linkRetries.delete(threadId);
      sync.emitTimelineUpdated({ threadIds: [threadId], dbChanged: false, updatedAt: new Date().toISOString() });
    }, Math.ceil(at - performance.now())).unref();
    linkRetries.set(threadId, { at, timer });
  };
  app.addHook('onClose', async () => {
    for (const { timer } of linkRetries.values()) clearTimeout(timer);
    linkRetries.clear();
  });

  app.get('/api/threads/:threadId/messages', async (req, reply) => {
    const { threadId } = req.params as { threadId: string };
    const query = req.query as { limit?: string; before?: string; beforeId?: string; retry?: string } | undefined;
    const rawLimit = Number(query?.limit ?? 20);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(40, Math.floor(rawLimit))) : 20;
    const beforeMs = typeof query?.before === 'string' ? Date.parse(query.before) : NaN;
    const beforeId = query?.beforeId;
    // A paired cursor must compare against the exact timestamp stored in SQLite,
    // including fractional seconds that Date.toISOString() would discard.
    const beforeIso = !Number.isFinite(beforeMs) ? undefined
      : beforeId === undefined ? new Date(beforeMs).toISOString() : query?.before;
    if (beforeId !== undefined && (!beforeIso || typeof beforeId !== 'string' || !isMessageId(beforeId))) {
      return reply.code(400).send({ error: 'Invalid thread history cursor' });
    }
    // Answers to a thread of this computer are kept under its own ID, whichever way the page names it.
    const own = '@' + config.t3EnvironmentId + '/';
    const stored = threadId.startsWith(own) ? threadId.slice(own.length) : threadId;
    const receipts = store.getRecentDispatchedReplies(null, stored).get(stored) ?? [];
    const which = JSON.stringify([limit, beforeIso, beforeId, receipts]);
    const conversation = await fromHistory(threadId, () => sync.conversations.get(threadId, which, async (missing) => {
      const timeline = await ifAllowed(threadId, () =>
        getThreadTimelineMessagesWithMeta(config, threadId, limit, beforeIso, beforeId, { includeHeld: true })
      );
      if (typeof timeline === 'string') return timeline;
      const { activeRun, partial, messages, held } = timeline;
      if (partial) missing();
      const attributed = await attributeTimelinePage(config, threadId, messages, limit, receipts, missing);
      const missingLink = (retryAt?: number) => {
        missing();
        if (retryAt !== undefined) retryLinks(threadId, retryAt);
      };
      const restored = await restoreTimelineLinks(config, threadId, attributed, missingLink, environments.localLinks);
      if (!held?.length) return { messages: restored, activeRun };
      const attributedHeld = await attributeHeldMessages(config, threadId, held, receipts, missing);
      const restoredHeld = await restoreTimelineLinks(config, threadId, attributedHeld, missingLink, environments.localLinks);
      return { messages: restored, held: restoredHeld, activeRun };
    }));
    reply.header('Cache-Control', 'private, no-store');
    if (conversation) return { ok: true, threadId, ...conversation };
    const { messages, ...page } = await environments.conversation(threadId)
      .page(limit, beforeIso ? { createdAt: beforeIso, id: beforeId ?? '' } : undefined, receipts.at(-1)?.id, query?.retry === '1');
    return { ok: true, threadId, messages: markOperatorMessages(messages, receipts.filter((r) => r.messageId)), ...page };
  });

  app.get('/api/threads/:threadId/messages/:messageId', async (req, reply) => {
    const { threadId, messageId } = req.params as { threadId: string; messageId: string };
    if (!isMessageId(messageId)) return reply.code(400).send({ error: 'Invalid message identifier' });
    const read = await fromHistory(threadId, () => ifAllowed(threadId, () => getThreadSingleMessage(config, threadId, messageId)));
    const message = read === null
      ? await environments.conversation(threadId).message(messageId)
      : read && (await restoreTimelineLinks(config, threadId, [read], undefined, environments.localLinks, 'single'))[0];
    if (!message) {
      return reply.code(404).send({ error: 'Message not found' });
    }
    reply.header('Cache-Control', 'private, no-store');
    return { ok: true, threadId, message: { textHash: textHash(read?.text ?? message.text), ...message } };
  });

  app.post('/api/threads/:threadId/settle', async (req, reply) => {
    const { threadId } = req.params as { threadId: string };
    if (!isValidThreadId(threadId)) return reply.code(400).send({ error: 'Invalid thread identifier' });
    if (inFlightSettleThreads.has(threadId)) {
      return reply.code(409).send({ error: 'Settlement is already in progress for this thread.' });
    }
    inFlightSettleThreads.add(threadId);
    try {
      const policy = await checkThreadExclusionStatus(config, threadId);
      if (policy === 'excluded') return reply.code(403).send({ error: 'Thread is excluded by policy' });
      if (policy === 'unavailable') {
        return reply.code(503).send({ error: t3ProfileProblem(config) ?? 'Cannot verify thread policy with T3.' });
      }
      try {
        store.assertWritable();
      } catch {
        return reply.code(503).send({ error: 'Local storage is unavailable. No settlement request was sent.' });
      }

      const result = await settleT3Thread(mcpClient, threadId);
      if (!result.ok && result.requiresT3Action) {
        return reply.code(403).send({
          error: result.error, requiresT3Action: true, threadLink: `t3-thread://v2/${config.t3EnvironmentId}/${threadId}`,
        });
      }
      if (!result.ok) return reply.code(result.timedOut ? 504 : 502).send({ error: result.error });
      try {
        store.recordAudit({
          action: 'settle_thread', targetType: 'thread', targetId: threadId, summary: `Settled in T3: ${threadName(threadId)}`, detail: null,
        });
      } catch {
        console.warn('[threads/settle] Could not record settlement in the audit log');
      }
      try {
        return { ok: true, snapshot: sync.settleThread(threadId) };
      } catch {
        return reply.code(503).send({ error: 'T3 settled the thread. Refresh to update the local inbox.' });
      }
    } finally {
      inFlightSettleThreads.delete(threadId);
    }
  });

  /** A paired machine takes answers from here, and what its threads run on is set in its own T3. */
  const setInItsT3 = (reply: FastifyReply, threadId: string, what: string) => threadId.startsWith('@') &&
    reply.code(409).send({ error: `${what} set in T3, on the computer that runs it. Nothing was changed.` });

  app.post('/api/threads/:threadId/configure', async (req, reply) => {
    const { threadId } = req.params as { threadId: string };
    if (setInItsT3(reply, threadId, 'The plan and model of this thread are')) return reply;
    if (!isValidThreadId(threadId)) {
      return reply.code(400).send({ error: 'Invalid thread identifier' });
    }
    const cfgExclusion = await checkThreadExclusionStatus(config, threadId);
    if (cfgExclusion === 'unavailable') {
      return reply.code(503).send({
        error:
          'Could not verify thread policy right now because T3 history is unavailable. Nothing was sent to T3; retry shortly.',
        dispatchFailedBeforeDelivery: true,
      });
    }
    if (cfgExclusion === 'excluded') {
      return reply.code(403).send({ error: 'Thread is excluded by policy' });
    }
    const body = z
      .object({
        provider: z.string().refine(isValidProviderOrModel, 'Invalid provider identifier'),
        model: z.string().refine(isValidProviderOrModel, 'Invalid model identifier'),
        options: modelOptions,
        skipSync: z.boolean().optional().default(false),
      })
      .parse(req.body);

    const cfgOptsCheck = await catalogService.validateOptions(
      store,
      body.provider,
      body.model,
      body.options
    );
    if (!cfgOptsCheck.ok) {
      return reply.code(400).send({ error: cfgOptsCheck.error });
    }

    const res = await configureT3Thread(config, threadId, body.provider, body.model, body.options);
    if (!res.ok) {
      return reply.code(502).send({ error: res.stderr || 'Failed to configure thread' });
    }
    store.updateWorkstreamProvider(threadId, body.provider, body.model, body.options);
    store.recordAudit({
      action: 'switch_subscription',
      targetType: 'thread',
      targetId: threadId,
      summary: `Model set for ${threadName(threadId)}`,
      detail: planWords(catalogService.getCachedCatalog(store), body),
    });
    const snapshot = body.skipSync ? sync.emitSnapshot() : await sync.syncNow(false, { accounts: false });
    return { ok: true, snapshot };
  });

  app.post('/api/threads/:threadId/lane', async (req, reply) => {
    const { threadId } = req.params as { threadId: string };
    if (setInItsT3(reply, threadId, 'The lane of this thread is')) return reply;
    if (!isValidThreadId(threadId)) {
      return reply.code(400).send({ error: 'Invalid thread identifier' });
    }
    const laneExclusion = await checkThreadExclusionStatus(config, threadId);
    if (laneExclusion === 'unavailable') {
      return reply.code(503).send({
        error:
          'Could not verify thread policy right now because T3 history is unavailable. Nothing was sent to T3; retry shortly.',
        dispatchFailedBeforeDelivery: true,
      });
    }
    if (laneExclusion === 'excluded') {
      return reply.code(403).send({ error: 'Thread is excluded by policy' });
    }
    const body = z.object({ lane: z.enum(['min', 'max']) }).parse(req.body);
    if (!hostAdapters.lanes.isAvailable()) {
      return reply.code(409).send({ error: 'The agents on this computer know no lanes. Nothing was sent to T3.' });
    }
    try {
      store.assertWritable();
    } catch (err) {
      return reply.code(503).send({
        error:
          'Local storage is unavailable or read-only. Nothing was sent to T3; retry once storage recovers.',
        dispatchFailedBeforeDelivery: true,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    if (await blockWaitingPrompt(reply, threadId)) return reply;
    const res = await dispatchToT3Thread(config, threadId, `${body.lane} lane`);
    if (!res.ok) {
      return reply
        .code(res.timedOut ? 504 : 502)
        .send({ error: res.stderr || 'Failed to switch lane' });
    }
    recordOwnMessage(threadId, res.stdout);
    store.recordAudit({
      action: 'switch_lane',
      targetType: 'thread',
      targetId: threadId,
      summary: `Lane set to ${body.lane} for ${threadName(threadId)}`,
      detail: null,
    });
    const snapshot = await sync.syncNow(false, { accounts: false });
    return { ok: true, snapshot };
  });

  type HereResult = { status: number; payload: { error?: string; dispatchFailedBeforeDelivery?: boolean; [more: string]: unknown } };

  /**
   * Answers a question that T3 on this computer waits on, through T3's own tools. `answersTo` gives what T3 gets for the
   * questions it has now, or null when these are others than the person answered. `beforeSending` can still hold the
   * answer back. `again`: the very same answer set out before, and nobody knows whether it arrived.
   */
  async function respondHere({ threadId, requestId, expectedHash, answersTo, beforeSending, again }: {
    threadId: string; requestId: string; expectedHash: string;
    answersTo(questions: unknown[]): T3Answers | null; beforeSending(answers: T3Answers): HereResult | null; again: boolean;
  }): Promise<HereResult> {
    const result = (status: number, payload: HereResult['payload']): HereResult => ({ status, payload });
    const threadLink = `t3-thread://v2/${config.t3EnvironmentId}/${threadId}`;
    let exclusionStatus: 'allowed' | 'excluded' | 'unavailable' = 'allowed';
    try {
      exclusionStatus = await checkThreadExclusionStatus(config, threadId);
    } catch (err) {
      return result(503, {
        error:
          'Could not verify thread policy right now. Nothing was submitted to T3; retry once storage recovers.',
        dispatchFailedBeforeDelivery: true,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    if (exclusionStatus === 'unavailable') {
      return result(503, {
        error:
          'Could not verify thread policy right now because T3 history is unavailable. Nothing was submitted to T3; retry shortly.',
        dispatchFailedBeforeDelivery: true,
      });
    }
    if (exclusionStatus === 'excluded') {
      return result(403, { error: 'Thread is excluded by policy' });
    }

    const lockKey = `${threadId}::${requestId}`;
    if (inFlightPendingRequestResponses.has(lockKey)) {
      return result(409, { error: 'A response for this pending request is already in flight' });
    }
    inFlightPendingRequestResponses.add(lockKey);
    const heldLockKeys = [lockKey];
    try {
      const receiptKey = pendingRequestReceiptKey([threadId, requestId, expectedHash]);
      try {
        if (!again && store.getT3ConfirmReceiptInfo([receiptKey])) {
          return result(409, { error: 'This response was already attempted. Check the pending request in T3.' });
        }
      } catch {
        return result(503, {
          error: 'Could not verify prior delivery. No answer was submitted.',
          dispatchFailedBeforeDelivery: true,
        });
      }

      const matchingCard = [...store.listCards('open'), ...store.listCards('snoozed')].find((c) => {
        if (c.threadId !== threadId) return false;
        const reqMeta =
          c.metadata?.t3RuntimeRequest && typeof c.metadata.t3RuntimeRequest === 'object'
            ? (c.metadata.t3RuntimeRequest as Record<string, unknown>)
            : null;
        if (!reqMeta) return false;
        return reqMeta.requestId === requestId || reqMeta.turnItemId === requestId || reqMeta.id === requestId;
      });
      const localReqMeta =
        matchingCard?.metadata?.t3RuntimeRequest &&
        typeof matchingCard.metadata.t3RuntimeRequest === 'object'
          ? (matchingCard.metadata.t3RuntimeRequest as Record<string, unknown>)
          : null;
      const localReqType = localReqMeta && directActionType(localReqMeta);
      if (localReqType === 'approval_request' || localReqType === 'secret_request') {
        return result(400, {
          error:
            localReqType === 'approval_request'
              ? 'Permission approvals require direct action in T3; open the thread in T3 to approve or deny.'
              : 'Secret requests require direct action in T3; open the thread in T3 to enter credentials securely.',
          requiresT3Action: true,
          requestType: localReqType,
          threadLink,
        });
      }

      const sqliteLookup = await lookupT3RuntimeRequest(config, threadId, requestId);
      if (sqliteLookup.found && (sqliteLookup.type === 'approval_request' || sqliteLookup.type === 'secret_request')) {
        return result(400, {
          error:
            sqliteLookup.type === 'approval_request'
              ? 'Permission approvals require direct action in T3; open the thread in T3 to approve or deny.'
              : 'Secret requests require direct action in T3; open the thread in T3 to enter credentials securely.',
          requiresT3Action: true,
          requestType: sqliteLookup.type,
          threadLink,
        });
      }
      if (sqliteLookup.found && sqliteLookup.terminal) {
        return result(409, { error: 'This pending request is already resolved in T3.' });
      }
      const cardTurnId = typeof localReqMeta?.turnItemId === 'string' ? localReqMeta.turnItemId : undefined;
      const sqliteTurnId = sqliteLookup.found ? sqliteLookup.turnItemId : undefined;
      if ((cardTurnId && sqliteTurnId && cardTurnId !== sqliteTurnId) ||
          (localReqMeta?.requestId && localReqMeta.requestId !== requestId) ||
          (sqliteLookup.found && sqliteLookup.requestId && sqliteLookup.requestId !== requestId)) {
        return result(409, { error: 'The pending request changed. Refresh before answering.', staleQuestions: true });
      }
      const expectedTurnItemId = sqliteTurnId || cardTurnId || undefined;
      const extraLockKey = expectedTurnItemId && expectedTurnItemId !== requestId
        ? `${threadId}::${expectedTurnItemId}`
        : null;
      if (extraLockKey) {
        if (inFlightPendingRequestResponses.has(extraLockKey)) {
          return result(409, { error: 'A response for this pending request is already in flight' });
        }
        inFlightPendingRequestResponses.add(extraLockKey);
        heldLockKeys.push(extraLockKey);
      }
      const receiptKeys = expectedTurnItemId && expectedTurnItemId !== requestId
        ? [receiptKey, pendingRequestReceiptKey([threadId, expectedTurnItemId, expectedHash])]
        : [receiptKey];
      if (receiptKeys.length > 1) {
        try {
          if (!again && store.getT3ConfirmReceiptInfo(receiptKeys)) {
            return result(409, { error: 'This response was already attempted. Check the pending request in T3.' });
          }
        } catch {
          return result(503, {
            error: 'Could not verify prior delivery. No answer was submitted.',
            dispatchFailedBeforeDelivery: true,
          });
        }
      }
      // T3's own tool takes the answer or nothing does. A message in its place would say nowhere which question it is for.
      const refusedByT3 = () => result(403, { error: onlyInT3(environments.onlyReads()), requiresT3Action: true, threadLink, dispatchFailedBeforeDelivery: true });

      // Inspect the current live pending request via documented MCP `t3_pending_request` (read)
      // BEFORE submitting answers, rejecting stale questions with 409 Conflict.
      const readRes = await mcpClient.callTool<Record<string, unknown>>(
        't3_pending_request',
        { action: 'read', threadId, requestId },
        { timeoutMs: 8_000, rawResult: true }
      );
      if (!readRes.ok) {
        if (readRes.runtimeModeEscalationDenied) return refusedByT3();
        if (readRes.unavailable) {
          return result(503, {
            error: readRes.unreachable ? readRes.error : readRes.rejected ? T3_REFUSES : T3_SILENT,
            requiresT3Action: true,
            threadLink,
            dispatchFailedBeforeDelivery: true,
          });
        }
        if (/\b(?:approval|permission|secret)\b/i.test(readRes.error)) {
          return result(400, {
            error: 'Permission approvals and secret requests require direct action in T3.',
            requiresT3Action: true,
            threadLink,
          });
        }
        if (/\b(?:not found|no pending|already|resolved|closed|expired|completed|cancelled|canceled)\b/i.test(readRes.error)) {
          return result(409, { error: 'This pending question is no longer active in T3.' });
        }
        return result(502, {
          error: readRes.error || 'Could not inspect pending request in T3',
          dispatchFailedBeforeDelivery: true,
        });
      }

      const inspected = inspectT3Result(readRes.data);
      const { parts, failed, malformed } = inspected;
      const directAction = parts.map(directActionType).find(Boolean);
      if (directAction) {
        return result(400, {
          error: 'Permission approvals and secret requests require direct action in T3.',
          requiresT3Action: true, requestType: directAction, threadLink,
        });
      }
      if (failed || malformed || parts.some((part) => 'payload' in part &&
          (!part.payload || typeof part.payload !== 'object' || Object.keys(part.payload).length === 0))) {
        return result(502, {
          error: 'T3 did not return a valid pending request.', dispatchFailedBeforeDelivery: true,
        });
      }
      if (parts.some((part) => 'threadId' in part && part.threadId !== threadId)) {
        return result(409, {
          error: 'T3 returned a question for a different thread. Refresh before answering.',
          staleQuestions: true,
        });
      }
      if (pendingRequestIdentity(inspected, requestId, expectedTurnItemId) !== 'match') {
        return result(409, {
          error: 'T3 did not return the requested question. Refresh before answering.',
          staleQuestions: true,
        });
      }

      // A stored hash cannot attest to what the live endpoint will answer.
      const questions = parts.filter((part) => 'questions' in part);
      const [answers = null, ...others] = questions.map((part) => (
        Array.isArray(part.questions) && part.questions.length ? answersTo(part.questions) : null));
      const stale = !answers || others.includes(null) || parts.some((part) => 'questionsHash' in part &&
        (typeof part.questionsHash !== 'string' || part.questionsHash.toLowerCase() !== expectedHash));
      const localCardHash =
        typeof localReqMeta?.questionsHash === 'string' && /^[a-f0-9]{64}$/i.test(localReqMeta.questionsHash)
          ? localReqMeta.questionsHash
          : localReqMeta && Array.isArray(localReqMeta.questions)
            ? computeQuestionsHash(normalizeRuntimeQuestions(localReqMeta.questions))
            : null;
      if (stale || (sqliteLookup.found && sqliteLookup.questionsHash && sqliteLookup.questionsHash !== expectedHash) ||
          (localCardHash && localCardHash.toLowerCase() !== expectedHash)) {
        return result(409, {
          error: 'The pending question changed in T3. Refresh to review the updated question before answering.',
          staleQuestions: true,
        });
      }

      // Claimed after the asynchronous reads, so that a second instance sharing SQLite cannot answer too.
      try {
        // It still waits, so the same answer from before did not reach it. T3 takes one answer to a question.
        if (again) store.clearT3ConfirmReceipts(receiptKeys);
        if (!store.claimT3ConfirmReceipts(receiptKeys)) {
          return result(409, {
            error: 'This response was already attempted. Check the pending request in T3.',
            dispatchFailedBeforeDelivery: true,
          });
        }
      } catch (err) {
        return result(503, {
          error:
            'Local storage is unavailable or read-only. Nothing was submitted to T3; retry once storage recovers.',
          dispatchFailedBeforeDelivery: true,
          detail: err instanceof Error ? err.message : String(err),
        });
      }

      const releaseClaim = () => {
        try {
          store.clearT3ConfirmReceipts(receiptKeys);
        } catch {
          console.warn('[requests/respond] Kept the pre-delivery answer reservation');
        }
      };
      const held = beforeSending(answers);
      if (held) {
        releaseClaim();
        return held;
      }
      noteAnswered(threadId, new Date().toISOString());
      const respondRes = await mcpClient.callTool<Record<string, unknown>>(
        't3_pending_request',
        { action: 'respond', threadId, requestId, answers },
        { timeoutMs: 12_000, expectedQuestionsHash: expectedHash, expectedTurnItemId }
      );
      if (!respondRes.ok) {
        if (respondRes.rejected) releaseClaim();
        if (respondRes.runtimeModeEscalationDenied) return refusedByT3();
        if (respondRes.unavailable) {
          return result(503, {
            error: respondRes.rejected ? T3_REFUSES : NO_WORD,
            dispatchFailedBeforeDelivery: respondRes.rejected === true,
            requiresT3Action: true,
            threadLink,
          });
        }
        const dispatchFailedBeforeDelivery = respondRes.rejected === true;
        if (/\b(?:approval|permission|secret)\b/i.test(respondRes.error)) {
          return result(400, {
            error: 'Permission approvals and secret requests require direct action in T3.',
            requiresT3Action: true,
            threadLink,
            dispatchFailedBeforeDelivery,
          });
        }
        if (/\b(?:not found|no pending|already|resolved|closed|expired|conflict)\b/i.test(respondRes.error)) {
          return result(409, {
            error: respondRes.error || 'Pending question was already resolved or superseded in T3.',
            dispatchFailedBeforeDelivery,
          });
        }
        return result(502, {
          error: respondRes.error || 'Failed to submit answer to T3 pending request',
          dispatchFailedBeforeDelivery,
        });
      }

      try {
        store.recordT3ConfirmReceipts(receiptKeys, 'confirmed');
      } catch {
        // The claim from before stays in place if storage is momentarily read-only.
      }

      // Check whether T3 still lists the request as pending; keep native card open until T3 marks it resolved.
      const listRes = await mcpClient.callTool(
        't3_pending_request',
        { action: 'list', threadId },
        { timeoutMs: 5_000, rawResult: true }
      );
      const listed = listRes.ok
        ? listedRequestState(listRes.data, threadId, requestId, expectedTurnItemId, expectedHash)
        : 'unknown';
      let stillPending = listed !== 'absent';
      const afterLookup = await lookupT3RuntimeRequest(config, threadId, requestId);
      if (afterLookup.found &&
          (afterLookup.requestId !== requestId || afterLookup.questionsHash !== expectedHash ||
           (expectedTurnItemId && afterLookup.turnItemId && afterLookup.turnItemId !== expectedTurnItemId))) {
        stillPending = true;
      }

      if (!stillPending && matchingCard) {
        const fresh = store.getCardById(matchingCard.id);
        if (fresh && matchesPendingQuestion(fresh, threadId, requestId, expectedHash)) {
          store.updateCardMetadata(fresh.id, {
            ...fresh.metadata,
            t3RuntimeRequest: { ...fresh.metadata.t3RuntimeRequest as Record<string, unknown>, status: 'completed' },
          });
          store.updateCardStatus(fresh.id, 'done', { resolutionNote: 't3_request_completed' });
          store.reconcileWorkstreamsFromOpenCards();
        } else if (fresh?.status === 'open' || fresh?.status === 'snoozed') {
          stillPending = true;
        }
      }

      return result(200, {
        ok: true,
        resolved: !stillPending,
        stillPending,
        snapshot: sync.emitSnapshot(),
      });
    } finally {
      for (const k of heldLockKeys) inFlightPendingRequestResponses.delete(k);
    }
  }

  /**
   * Answers the question of a card of this computer where no link can take it, with T3's own tool. Returns what the agent
   * got, null when T3 took that and is not done with the question yet, or why nothing came of it.
   */
  async function answerHere(card: InboxCard, question: KeptQuestion, chosen: T3Drafts): Promise<{ told: ToldAnswer[] | null } | HereResult> {
    const threadId = card.threadId!;
    const { requestId } = question;
    const earlier = store.answers.get(threadId, requestId);
    /** What a person gets instead when T3 says that the question is over. */
    const over = async (): Promise<{ told: ToldAnswer[] } | HereResult | null> => {
      const now = await lookupT3RuntimeRequest(config, threadId, requestId);
      if (!now.terminal) return null;
      const note = howItEnded(now, earlier, question.questions);
      // Another page may have sent the answer that T3 has, and the person chose something else here.
      return now.answers && note === 'answered_in_dusk' && earlier && choseTheSame(question, earlier, chosen)
        ? { told: told(question.questions, now.answers) }
        : { status: 409, payload: { error: whyClosed(note, 'This device'), dispatchFailedBeforeDelivery: true } };
    };
    const before = earlier && await over();
    if (before) return before;
    let sent = null as { isNew: boolean } | null;
    let got: ToldAnswer[] = [];
    const { status, payload } = await respondHere({
      threadId, requestId, expectedHash: String((card.metadata.t3RuntimeRequest as { questionsHash?: unknown } | undefined)?.questionsHash), again: earlier !== null,
      answersTo: (raw) => {
        const questions = readQuestions(raw);
        const answers = questions && asksTheSame(question, questions, true) ? answersFor(questions, choicesFor(question.questions, questions, chosen)) : null;
        if (questions && answers) got = told(questions, answers, question.questions);
        return answers;
      },
      beforeSending: (answers) => {
        sent = store.answers.note(threadId, question, chosen, answersMark(answers));
        return sent ? null : { status: 409, payload: { error: ANOTHER_ON_ITS_WAY, dispatchFailedBeforeDelivery: true } };
      },
    });
    if (status === 200) {
      if (!payload.stillPending) return { told: got };
      // The card stays open with this answer alone. The history reader closes it once T3 is done with the question.
      store.answers.take(threadId, requestId);
      return { told: null };
    }
    if (sent && payload.dispatchFailedBeforeDelivery !== true) return { status, payload: { error: NO_WORD, dispatchFailedBeforeDelivery: false } };
    if (sent?.isNew) store.answers.forget(threadId, requestId);
    if (payload.staleQuestions) return { status: 409, payload: { ...payload, error: whyClosed(REWORDED, 'This device') } };
    // A T3 that is off or slow, or lets nobody in, says so itself.
    const isLeftToT3 = payload.requiresT3Action && status !== 503;
    return await over() ?? { status, payload: isLeftToT3 ? { ...payload, error: onlyInT3(environments.onlyReads()) } : payload };
  }

  /** What T3 took. `isWritten`: T3 also writes it down as a message of the person, as it does with all but a plain yes or no. */
  interface Taken { note: string; shows?: Record<string, unknown>; isWritten?: boolean }

  /** What T3 waits on and a person answers with a card, in one of its two kinds. */
  interface Answering<Asked extends { requestId: string }> {
    asked(card: InboxCard): Asked | null;
    /** What keeps this answer back, as far as the card tells. */
    refuse(asked: Asked, machine: string): { status: number; error: string } | null;
    /** Brings it to T3, and says how the card closes, and with what on it. Null while T3 took it and is not done with it yet. */
    send(card: InboxCard, asked: Asked, isLinked: boolean): Promise<Taken | HereResult | null>;
    /** Whether the card still shows what this answer was for. */
    isSame(card: InboxCard, asked: Asked): boolean;
    /** What Recent activity files it under. It says nothing of what was answered. */
    action: string;
  }

  /** Answers what T3 waits on with a card, and closes the card once T3 took that. */
  async function answerT3<Asked extends { requestId: string }>(req: FastifyRequest, reply: FastifyReply, answering: Answering<Asked>) {
    const { id } = req.params as { id: string };
    const refuse = (status: number, error: string, isOut = false) => reply.code(status).send({ error, dispatchFailedBeforeDelivery: !isOut });
    if (inFlightCardMutations.has(id)) return reply.code(409).send({ error: 'Another answer to this card is on its way.', repeat: true });
    inFlightCardMutations.add(id);
    try {
      const card = store.getCardById(id);
      const asked = card && answering.asked(card);
      if (!card?.threadId || !asked) return refuse(404, 'This card asks nothing that can be answered here.');
      const { requestId } = asked;
      const source = linkedSource(card);
      const machine = source?.environmentName ?? 'This device';
      if (card.status === 'done') {
        const isOver = closedByThread(card) !== null || /^(?:t3_request_|answered_in_)/.test(card.resolutionNote ?? '') ||
          APPROVAL_ANSWERED.test(card.resolutionNote ?? '');
        return refuse(409, isOver ? whyClosed(card.resolutionNote, machine)
          : questionOf(card)?.told ? 'This was already answered.' : 'This card is closed. Open it again to answer.');
      }
      const refused = answering.refuse(asked, machine);
      if (refused) return refuse(refused.status, refused.error);
      const kept = source && environments.keepsBack(source);
      if (kept) return refuse(kept.status, kept.message);
      // The agent can ask again before T3 has said yes to this. What it asks from here on is another ask.
      const resolvedAt = new Date().toISOString();
      let sent: Taken | null;
      try {
        const result = await answering.send(card, asked, source !== null || environments.namesReplies());
        if (result && 'status' in result) {
          if (result.payload.dispatchFailedBeforeDelivery === false) sync.emitSnapshot();
          return reply.code(result.status).send(result.payload);
        }
        sent = result;
      } catch (error) {
        if (!(error instanceof HostError)) throw error;
        // Every page then offers this answer alone.
        const isOut = error instanceof UnknownOutcome;
        if (isOut) sync.emitSnapshot();
        return refuse(error.status, error.message, isOut);
      }
      const noted = (detail: string | null) => {
        try {
          store.recordAudit({ action: answering.action, targetType: 'card', targetId: id, summary: sentFrom.decide(card), detail });
        } catch (err) {
          console.warn('[cards/answer] recordAudit failed after the answer went out:', err);
        }
      };
      if (!sent) {
        noted('T3 still shows the question.');
        return { ok: true, snapshot: sync.emitSnapshot() };
      }
      const { note, shows, isWritten = true } = sent;
      const { environmentId, threadId } = source ?? { environmentId: config.t3EnvironmentId, threadId: card.threadId };
      store.answers.settle(card.threadId, requestId);
      const fresh = store.getCardById(id);
      // The agent can change its words right before T3 takes the answer, and it can ask again before the yes of T3 is here,
      // also in the same words. The card is that one's by now, and closes by what T3 says of it.
      const [then, since] = [source?.askAt, fresh && linkedSource(fresh)?.askAt];
      const isSame = !fresh || (answering.isSame(fresh, asked) && !(then && since && then !== since));
      if (fresh && isSame) {
        store.transaction(() => {
          if (shows) store.updateCardMetadata(id, { ...fresh.metadata, ...shows });
          store.updateCardStatus(id, 'done', { resolutionNote: note, resolvedAt });
          store.reconcileWorkstreamsFromOpenCards();
        });
      }
      if (isSame) environments.answered({ environmentId, threadId, askId: requestId }, isWritten ? undefined : note);
      noted(null);
      sync.emitTimelineUpdated({ threadIds: [card.threadId], dbChanged: true, updatedAt: new Date().toISOString() });
      return { ok: true, snapshot: sync.emitSnapshot() };
    } finally {
      inFlightCardMutations.delete(id);
    }
  }

  /**
   * Answers the questions of a card that T3 itself waits on. The page names the choices by their places, and what the
   * agent gets for them comes from the words that T3 has right before the answer goes out.
   */
  app.post('/api/cards/:id/answer', { preSerialization: sayOutcome }, (req, reply) => {
    const { requestId, mark, answers } = cardAnswerRequestSchema.parse(req.body);
    return answerT3<KeptQuestion>(req, reply, {
      asked: questionOf,
      refuse(question, machine) {
        if (question.requestId !== requestId || question.mark !== mark) return { status: 409, error: whyClosed(REWORDED, machine) };
        if (!answersFor(question.questions, answers)) return { status: 400, error: 'A question still needs an answer.' };
        const mask = maskIn(question.questions, answers);
        return mask ? { status: 400, error: `Your answer says ${mask}, which stands for something that is hidden here. Write it out, or answer in T3.` } : null;
      },
      async send(card, question, isLinked) {
        const sent = isLinked ? { told: await environments.answerQuestion(card, question, answers) } : await answerHere(card, question, answers);
        if ('status' in sent || sent.told === null) return 'status' in sent ? sent : null;
        const { told } = sent;
        return { note: told.flatMap(({ answer }) => answer).join(', ').slice(0, 140) || 'answered_in_dusk', shows: { t3Question: { ...question, told } } };
      },
      isSame: (card, question) => questionOf(card)?.mark === question.mark,
      action: 't3_question_answered',
    });
  });

  /** What an agent asks leave for, as T3 has it now. A page reads it when a person looks, and nothing here keeps it. */
  app.get('/api/cards/:id/approval', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const card = store.getCardById((req.params as { id: string }).id);
    const approval = card?.threadId ? approvalOf(card) : null;
    if (!card || !approval) return reply.code(404).send({ error: 'This card asks for no approval.' });
    try {
      return await environments.approval(card, approval);
    } catch (error) {
      if (!(error instanceof HostError)) throw error;
      return reply.code(error.status).send({ error: error.message });
    }
  });

  /**
   * Brings what a person said to an approval to T3. That takes a press on the card itself, and nothing else calls it: no
   * rule, no default, no deadline and no list. `mark` names all that their page showed.
   */
  app.post('/api/cards/:id/approval', { preSerialization: sayOutcome }, (req, reply) => {
    const { requestId, mark, ...answer } = cardApprovalRequestSchema.parse(req.body);
    return answerT3<KeptApproval>(req, reply, {
      asked: approvalOf,
      refuse: (approval, machine) => (approval.requestId === requestId ? null : { status: 409, error: whyClosed(REWORDED, machine) }),
      send: async (card, approval) => (linkedSource(card) || environments.mayAnswer()
        ? { note: await environments.answerApproval(card, approval, mark, answer), isWritten: answer.feedback !== undefined }
        : { status: 409, payload: { error: onlyInT3(environments.onlyReads()), dispatchFailedBeforeDelivery: true } }),
      isSame: (card, approval) => !changedWords(approvalOf(card), approval),
      action: 't3_approval_answered',
    });
  });

  /**
   * Hands T3 what a person typed for the sign-in on a card, or that they decline. It goes from this request over the link to
   * the machine that asks, and nowhere else: no store, log or answer has it, and no error repeats a word of it.
   */
  app.post('/api/cards/:id/sign-in', {
    preSerialization: sayOutcome, bodyLimit: 128 * 1024,
    // A fault can quote the text that it could not read, so only its number is passed on.
    errorHandler: ({ statusCode = 500 }, _req, reply) => {
      const isTheirs = statusCode >= 400 && statusCode < 500;
      const why = statusCode === 413 ? 'This is too long to send from here. Open the thread in T3 and answer there.' : 'This could not be read, so nothing was sent.';
      void reply.code(isTheirs ? statusCode : 500).send(isTheirs ? { error: why, dispatchFailedBeforeDelivery: true } : { error: FAULT });
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const refuse = (status: number, error: string, { isOut = false, isOver = false } = {}) =>
      reply.code(status).send({ error, dispatchFailedBeforeDelivery: !isOut, ...(isOver && { isOver }) });
    const asked = cardSignInRequestSchema.safeParse(req.body).data;
    if (!asked) return refuse(400, 'This could not be read, so nothing was sent.');
    if (inFlightCardMutations.has(id)) return reply.code(409).send({ error: 'Another answer to this card is on its way.', repeat: true });
    inFlightCardMutations.add(id);
    try {
      const card = store.getCardById(id);
      const signIn = card && signInOf(card);
      if (!card?.threadId || signIn?.kind !== 'secret') return refuse(404, 'This card asks for nothing that can be given here.');
      const source = linkedSource(card);
      const machine = source?.environmentName ?? 'This device';
      if (card.status === 'done') {
        const isOver = closedByThread(card) !== null || /^(?:t3_request_|(?:saved|declined)_in_)/.test(card.resolutionNote ?? '');
        return refuse(409, isOver ? whyClosed(card.resolutionNote, machine) : 'This card is closed. Open it again to answer.', { isOver });
      }
      if (signIn.id !== asked.signInId) return refuse(409, ASKS_ANEW, { isOver: true });
      // Only the link says word for word what T3 asks for, and T3 has no command that takes the answer.
      if (!source && !environments.mayAnswer()) return refuse(409, onlyInT3(environments.onlyReads()));
      const kept = source && environments.keepsBack(source);
      if (kept) return refuse(kept.status, kept.message, { isOver: kept instanceof NoLongerAsked });
      try {
        await environments.answerSignIn(card, asked);
      } catch (error) {
        if (!(error instanceof HostError)) throw error;
        return refuse(error.status, error.message, { isOut: error instanceof UnknownOutcome, isOver: error instanceof NoLongerAsked });
      }
      const { type } = asked.answer;
      if (store.getCardById(id)) {
        store.transaction(() => {
          store.updateCardStatus(id, 'done', { resolutionNote: SIGN_IN_ANSWERS[type] });
          store.reconcileWorkstreamsFromOpenCards();
        });
      }
      environments.answered(source ?? { environmentId: config.t3EnvironmentId, threadId: card.threadId, askId: signIn.id }, SIGN_IN_ANSWERS[type]);
      try {
        store.recordAudit({ action: 't3_sign_in_answered', targetType: 'card', targetId: id, summary: sentFrom.signIn(card, type === 'save'), detail: null });
      } catch (err) {
        console.warn('[cards/sign-in] recordAudit failed after T3 took the answer:', err);
      }
      sync.emitTimelineUpdated({ threadIds: [card.threadId], dbChanged: true, updatedAt: new Date().toISOString() });
      return { ok: true, snapshot: sync.emitSnapshot() };
    } finally {
      inFlightCardMutations.delete(id);
    }
  });

  // Pages from before an update answer a question of T3 here.
  app.post('/api/threads/:threadId/requests/:requestId/respond', (_req, reply) => reply.code(410).send(olderPage));

  // ---- Comms Human-Confirm Gate (NEVER auto-sends externally) ----

  const handleCommsAction = (req: FastifyRequest, reply: FastifyReply) =>
    actOnComms((req.params as { id: string }).id, commsActionRequestSchema.parse(req.body), reply);

  /**
   * Confirms or archives a conversation, or asks for a change in its draft. `confirmedNote` is what the card of a
   * confirmed draft says. Returns `reply` once that says why not.
   */
  async function actOnComms(
    id: string, body: z.infer<typeof commsActionRequestSchema>, reply: FastifyReply, confirmedNote = 'confirmed_sent_in_comms'
  ) {
    if (inFlightCommsMutations.has(id)) {
      return reply.code(409).send({ error: 'Another action is already in flight for this conversation' });
    }
    inFlightCommsMutations.add(id);
    const heldDraftConfirmKeys: string[] = [];
    try {
      const item = store.getCommsById(id);
      if (!item) return reply.code(404).send({ error: 'Comms item not found' });
      if (body.action === 'archive' && isOnItsWay(item.linkedReply?.outgoing)) {
        return reply.code(409).send({ error: 'Your reply is on its way there. Take it back first, or wait until it is out.', dispatchFailedBeforeDelivery: true });
      }

      const isDraft = item.direction === 'outbound_draft';
      if (body.action === 'dismiss' || body.action === 'undismiss') {
        if (item.direction !== 'inbound') {
          return reply.code(409).send({
            error: body.action === 'dismiss'
              ? 'Only incoming conversations can be dismissed.'
              : 'This conversation cannot be put back.',
          });
        }
      }
      // A draft that a sync or the operator archived can still go out. One the agent knows was sent cannot.
      const refuseClosed = (): boolean => {
        if (isDraft ? item.state !== 'approved' : item.state === 'pending_review') return false;
        reply.code(409).send({
          error: isDraft ? 'This draft is already confirmed. Nothing was sent to T3.' : `Draft is already ${item.state}`,
          dispatchFailedBeforeDelivery: true,
        });
        return true;
      };
      if (body.action === 'approved_sent') {
        if (refuseClosed()) return reply;
        const contactKey = item.contact.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
        const channelKey = normalizeCommsChannel(item.channel).toLowerCase();
        const keysToAcquire = [
          `draft:${item.id}`,
          ...(item.threadId
            ? [
                `draft:${item.threadId}::${contactKey}::${channelKey}`,
                `draft:${item.threadId}::${contactKey}`,
              ]
            : []),
        ];
        if (keysToAcquire.some((k) => inFlightDraftConfirmKeys.has(k))) {
          return reply.code(409).send({ error: 'Confirmation for this draft is already in progress' });
        }
        for (const k of keysToAcquire) {
          inFlightDraftConfirmKeys.add(k);
          heldDraftConfirmKeys.push(k);
        }
      }

      const draft = threadDraft(item);
      // Nobody can have sent it from here, or say what should change in words that they do not see.
      if (draft && body.action !== 'archive' && isCut(draft.fullText)) return reply.code(409).send(cutDraft);
      const inboundChanged = (current: CommsItem) =>
        body.expectedLastInboundAt !== undefined &&
        (current.lastInboundAt ?? current.lastActivityAt ?? current.createdAt ?? null) !== body.expectedLastInboundAt;
      const draftChanged = () => {
        const cur = store.getCommsById(id);
        // Archived and waiting are the same draft: a sync or the operator can switch it at any time.
        const moved = cur?.state !== item.state && (!isDraft || cur?.state === 'approved');
        return !cur || cur.fullText !== item.fullText || moved ||
          cur.threadId !== item.threadId || cur.sourceMessageId !== item.sourceMessageId ||
          cur.contact !== item.contact || cur.channel !== item.channel || inboundChanged(cur);
      };
      // Validate expected version hashes and event timestamps BEFORE inspecting or clearing
      // any uncertain confirmation reservation so a stale/rejected 409 can never clear a receipt.
      if (!matchesDraftRecipient(item, body.expectedContact, body.expectedChannel)) {
        return reply.code(409).send(changedDraft);
      }
      if (
        body.expectedBodyHash !== undefined &&
        !matchesDraftBodyHash(item.fullText, body.expectedBodyHash) &&
        !(hasMaskedLink(item.fullText) && matchesDraftBodyHash(stripMaskedMarkdownLinks(item.fullText), body.expectedBodyHash))
      ) {
        return reply.code(409).send({ error: 'This conversation changed. Review the latest version.' });
      }
      if (inboundChanged(item) || (body.expectedEventId !== undefined &&
          (item.sourceMessageId ?? null) !== body.expectedEventId)) {
        return reply.code(409).send({ error: 'A newer message arrived. Review the conversation first.' });
      }
      if (body.action === 'dismiss' || body.action === 'undismiss') {
        if (body.action === 'dismiss' && item.state !== 'needs_reply') {
          return reply.code(409).send({ error: 'This conversation is no longer waiting on you.' });
        }
        if (body.action === 'undismiss' && (item.state !== 'waiting' || (item.waitReason !== 'dismissed' && item.waitReason !== 'resolved_by_reconciler'))) {
          return reply.code(409).send({ error: 'This conversation changed and could not be put back.' });
        }
        let changed = false;
        try {
          changed = body.action === 'dismiss'
            ? store.resolveCommsEvent(item, 'dismissed')
            : store.restoreDismissedCommsEvent(item);
        } catch (err) {
          return reply.code(500).send({
            error: 'Failed to save conversation state.',
            detail: err instanceof Error ? err.message : String(err),
          });
        }
        if (!changed) {
          return reply.code(409).send({ error: 'This conversation changed. Review the latest version.' });
        }
        try {
          store.recordAudit({
            action: `comms_${body.action}`,
            targetType: 'comms',
            targetId: item.id,
            summary: `${body.action === 'dismiss' ? 'Dismissed' : 'Back in Waiting on you'}: ${item.contact}`,
            detail: item.channel,
          });
        } catch (err) {
          console.warn('[comms/confirm] recordAudit warning:', err);
        }
        return { ok: true, snapshot: sync.emitSnapshot() };
      }
      // Enforce exclusion policy BEFORE inspecting or touching any uncertain confirmation receipt
      // so an excluded thread or policy lookup failure can never clear duplicate protection.
      let live: ThreadRead | null = null;
      if (body.action === 'approved_sent' && item.threadId) {
        const thread = await openDraftThread(item.threadId, true);
        if ('error' in thread) return refuseThread(reply, thread);
        live = thread.live;
      }

      const commsRequestKey = clientRequestKey(body.clientRequestId, 'comms', id, body.action);
      const draftRequestKey = body.clientRequestId
        ? JSON.stringify(['comms', id, body.action, body.clientRequestId])
        : null;
      const confirmReceiptKeys =
        body.action === 'approved_sent'
          ? buildCommsConfirmReceiptKeys(
              item,
              draftRequestKey,
              !item.sourceMessageId && store.hasLegacyOutboundDraftCard(item)
            )
          : [];
      const pairedCardIds =
        body.action === 'approved_sent' ? store.findPairedOutboundDraftCardIds(item) : [];
      let confirmReceiptInfo: { status: 'confirmed' | 'uncertain'; createdAtMs: number } | null = null;
      if (body.action === 'approved_sent') {
        try {
          confirmReceiptInfo = getConfirmReceiptInfo(confirmReceiptKeys);
        } catch (err) {
          return reply.code(503).send({
            error:
              'Could not verify prior confirmation status right now. Nothing was sent to T3; retry once storage recovers.',
            dispatchFailedBeforeDelivery: true,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
      const aboutSent: DraftNote = { draftId: item.id, change: null };
      let words = draft ? noteWords(draft) : '';
      const prior = body.action === 'approved_sent' && draft && confirmReceiptInfo?.status !== 'confirmed'
        ? await earlierNote(draft.threadId, aboutSent, words, live) : null;
      if (prior?.state === 'unreadable') return reply.code(503).send(unreadableT3);
      let hadPriorUncertainReceipt = false;
      if (prior?.state === 'sent') {
        keepNote(prior);
        words = prior.words;
        confirmReceiptInfo = { status: 'confirmed', createdAtMs: Date.parse(prior.sentAt) };
      } else if (prior || confirmReceiptInfo?.status === 'uncertain') {
        if (body.confirmNotDelivered || safeToRepeat(prior)) {
          if (draftChanged()) {
            return reply.code(409).send({ error: 'The draft changed. Review the latest version.' });
          }
          try {
            store.assertWritable();
          } catch (err) {
            return reply.code(503).send({
              error:
                'Local storage is unavailable or read-only. Nothing was sent to T3; retry once storage recovers.',
              dispatchFailedBeforeDelivery: true,
              detail: err instanceof Error ? err.message : String(err),
            });
          }
          // Preserve the durable 'uncertain' receipt in place until dispatch resolves so a
          // storage outage or error during retry never deletes duplicate protection.
          hadPriorUncertainReceipt = true;
          confirmReceiptInfo = null;
        } else if (!prior && confirmReceiptInfo && item.threadId) {
          // A confirm from before notes kept a record of their own.
          const itemFloorMs = Date.parse(item.createdAt);
          const minConfirmMs = Number.isFinite(itemFloorMs)
            ? Math.max(confirmReceiptInfo.createdAtMs, itemFloorMs)
            : confirmReceiptInfo.createdAtMs;
          const foundInThread = await reconcileUncertainConfirmInThread(
            item.threadId,
            [`Sent message to ${item.contact}.`, 'Confirmed sent.'],
            minConfirmMs,
            {
              excludeCardIds: pairedCardIds,
              excludeCommsIds: [item.id],
              excludeReceiptKeys: confirmReceiptKeys,
              sourceMessageId: item.sourceMessageId ?? null,
              askFloorMs: itemFloorMs,
              contact: item.contact,
              channel: item.channel,
              fullText: item.fullText,
            }
          );
          if (foundInThread) {
            recordConfirmReceipts(confirmReceiptKeys, 'confirmed');
            confirmReceiptInfo = { status: 'confirmed', createdAtMs: confirmReceiptInfo.createdAtMs };
          } else {
            return reply.code(409).send(uncertainConfirm);
          }
        } else {
          return reply.code(409).send(uncertainConfirm);
        }
      }
      const alreadyNotifiedT3 = confirmReceiptInfo?.status === 'confirmed';
      let sentAt = alreadyNotifiedT3 ? new Date(confirmReceiptInfo!.createdAtMs).toISOString() : openTry(prior)?.createdAt;
      if (body.action === 'request_revision') {
        const note = body.revisionNote?.trim() ?? '';
        if (!draft || !note) {
          return reply
            .code(400)
            .send({ error: 'Revision requests require a linked T3 thread and a non-empty note' });
        }
        const thread = await openDraftThread(draft.threadId, true);
        if ('error' in thread) return refuseThread(reply, thread);
        live = thread.live;
        if (refuseClosed()) return reply;
        const alreadyDispatched = { error: 'This revision request was already dispatched.' };
        if (wentOut(commsRequestKey)) return reply.code(409).send(alreadyDispatched);
        const aboutChange: DraftNote = { draftId: item.id, change: hashReplyText(note) };
        words = noteWords(draft, { change: note });
        const asked = await earlierNote(draft.threadId, aboutChange, words, live);
        if (asked?.state === 'unreadable') return reply.code(503).send(unreadableT3);
        // An earlier try went out although it looked as if it had not. Nothing is left to post.
        const landed = asked?.state === 'sent' && !asked.told ? asked : null;
        const told = asked?.state === 'sent' && asked.told ? asked.messageId : undefined;
        if (!landed) {
          // A try through the `t3` command may still arrive, whichever page it came from, so the operator looks first.
          if (openTry(asked) && !safeToRepeat(asked) && !body.confirmNotDelivered) {
            return reply.code(409).send(alreadyDispatched);
          }
          if (await blockNote(reply, draft.threadId, live)) return reply;
          const check = await askOrRefuseDraft(reply, draft, body.sendAnyway, live, told);
          if (check === 'answered') return reply;
          words = noteWords(draft, { change: note, newer: check === 'older' });
          if (draftChanged()) return reply.code(409).send({ error: 'The draft changed. Review the latest version.' });
        }
        try {
          store.assertWritable();
        } catch (err) {
          return reply.code(503).send({
            error:
              'Local storage is unavailable or read-only. Nothing was sent to T3; retry once storage recovers.',
            dispatchFailedBeforeDelivery: !landed,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
        const reserved = reserveRequest(commsRequestKey, {
          retryUncertain: body.confirmNotDelivered || Boolean(landed) || safeToRepeat(asked),
        });
        if (landed) {
          keepNote(landed);
          words = landed.words;
        } else {
          if (!reserved) return reply.code(409).send(alreadyDispatched);
          const res = await postDraftNote(draft, words, aboutChange, openTry(asked), body.clientRequestId);
          if (!res.ok) {
            recordFailedAttempt(commsRequestKey, res.preDelivery);
            store.holdDraft(item.id);
            return reply.code(noteFailure(res)).send({
              error: res.stderr || 'Failed to dispatch revision request',
              dispatchFailedBeforeDelivery: res.preDelivery,
              ...(res.repeat && { repeat: true }),
            });
          }
          words = res.words ?? words;
        }
        recordOutcome(commsRequestKey, 'confirmed');
        store.releaseDraft(item.id);
        try {
          store.recordAudit(
            {
              action: 'draft_revision',
              targetType: 'comms',
              targetId: item.id,
              summary: `Asked for changes to the draft for ${item.contact}`,
              detail: note,
            },
            item.id.startsWith(READ_DRAFT_PREFIX) && item.groupId ? [`group:${item.groupId}`] : undefined
          );
        } catch (err) {
          console.warn('[comms/confirm] recordAudit failed after revision dispatch:', err);
        }
        return { ok: true, dispatchedMessage: words, snapshot: sync.emitSnapshot() };
      }

      let confirmReceiptPersisted = false;
      if (alreadyNotifiedT3) {
        if (store.getT3ConfirmReceiptStatus(confirmReceiptKeys) === 'confirmed') {
          confirmReceiptPersisted = true;
        } else {
          confirmReceiptPersisted = store.recordT3ConfirmReceipts(confirmReceiptKeys, 'confirmed');
        }
      }
      if (body.action === 'approved_sent' && item.threadId && !alreadyNotifiedT3 &&
          await blockNote(reply, item.threadId, live)) return reply;
      // Checked before the request is reserved, so a refusal leaves no reservation behind.
      if (body.action === 'approved_sent' && draft && !alreadyNotifiedT3) {
        const check = await askOrRefuseDraft(reply, draft, body.sendAnyway, live);
        if (check === 'answered') return reply;
        words = noteWords(draft, { newer: check === 'older' });
      }
      // Once T3 has the note, nothing here can take it back.
      if (!alreadyNotifiedT3 && draftChanged()) {
        return reply.code(409).send({ error: 'The draft changed. Review the latest version.' });
      }
      if (!alreadyNotifiedT3 && !reserveRequest(commsRequestKey, prior ? { retryUncertain: true } : {
        retryInterrupted: body.confirmNotDelivered,
        retryReceipts: hadPriorUncertainReceipt ? confirmReceiptKeys : undefined,
      })) {
        return reply.code(409).send({ error: 'This comms action was already submitted. Check the thread before retrying.' });
      }
      if (body.action === 'approved_sent' && draft && !alreadyNotifiedT3) {
        // Durably reserve an 'uncertain' receipt BEFORE spawning t3 so mid-dispatch storage
        // failures or crashes still block blind duplicates across views and restarts.
        const reserved =
          confirmReceiptKeys.length > 0
            ? recordConfirmReceipts(confirmReceiptKeys, 'uncertain')
            : (() => {
                try {
                  store.assertWritable();
                  return true;
                } catch {
                  return false;
                }
              })();
        if (!reserved) {
          releaseUndelivered(commsRequestKey);
          if (confirmReceiptKeys.length > 0 && !hadPriorUncertainReceipt) {
            clearInMemoryConfirmReceipts(confirmReceiptKeys);
          }
          return reply.code(503).send({
            error:
              'Local storage is unavailable or read-only. Nothing was sent to T3; retry once storage recovers.',
            dispatchFailedBeforeDelivery: true,
          });
        }
        sentAt ??= new Date().toISOString();
        const res = await postDraftNote(draft, words, aboutSent, openTry(prior), body.clientRequestId);
        if (!res.ok) {
          const { preDelivery } = res;
          recordFailedAttempt(commsRequestKey, preDelivery);
          store.holdDraft(item.id);
          if (preDelivery) {
            if (confirmReceiptKeys.length > 0 && !hadPriorUncertainReceipt) {
              try {
                store.clearT3ConfirmReceipts(confirmReceiptKeys);
              } catch {
                // ignore cleanup error
              }
              clearInMemoryConfirmReceipts(confirmReceiptKeys);
            }
          }
          return reply.code(noteFailure(res)).send({
            error: res.stderr || 'Failed to notify thread of confirmed send',
            dispatchFailedBeforeDelivery: preDelivery,
            ...(res.repeat && { repeat: true }),
          });
        }
        words = res.words ?? words;
        if (confirmReceiptKeys.length > 0) {
          confirmReceiptPersisted = recordConfirmReceipts(confirmReceiptKeys, 'confirmed');
        }
      }
      if (!alreadyNotifiedT3) recordOutcome(commsRequestKey, 'confirmed');
      store.releaseDraft(item.id);

      const nextState = body.action === 'approved_sent' ? 'approved' : 'archived';
      const arrived = body.action === 'archive' && item.linkedReply ? body.arrivedReply : undefined;
      let settledBroughtCardIds: string[] = [];
      try {
        store.transaction(() => {
          if (arrived) {
            // Closed meanwhile, by the account or from another tab: nobody asked to put it away,
            // though an unsure reply the person just confirmed arrived still clears.
            if (item.state === 'needs_reply') store.markReplySent(item.id, arrived.text, replySentAt(arrived.at, item));
            else if (item.linkedReply?.outgoing?.state === 'unsure') {
              store.replaceOutgoingReply(item.id, item.linkedReply.outgoing, { ...item.linkedReply.outgoing, text: '', state: 'sent' });
            }
          } else {
            store.updateCommsState(item.id, nextState);
          }
          if (body.action === 'approved_sent') {
            store.closeDraftCards(item, confirmedNote, { resolvedAt: sentAt });
            settledBroughtCardIds = store.settleBroughtDraftOnCards(item, 'approved_sent', confirmedNote, { resolvedAt: sentAt });
          } else {
            store.closeDraftCards(item, 'draft_archived_in_comms', { onlyAsk: true });
            settledBroughtCardIds = store.settleBroughtDraftOnCards(item, 'archive', 'draft_archived_in_comms', { onlyAsk: true });
          }
          if (confirmReceiptKeys.length > 0) {
            store.clearT3ConfirmReceipts(confirmReceiptKeys);
          }
        });
      } catch (err) {
        return reply.code(500).send({
          error:
            body.action === 'approved_sent' && item.threadId
              ? confirmReceiptPersisted
                ? 'Notified thread, but failed to save local draft state. Retry to finish saving without resending.'
                : 'Notified thread, but local storage failed to save the confirmation receipt or draft state. Check the thread before retrying.'
              : 'Failed to save conversation state.',
          t3Notified: body.action === 'approved_sent' && Boolean(item.threadId),
          receiptPersisted: body.action === 'approved_sent' ? confirmReceiptPersisted : false,
          dispatchFailedBeforeDelivery: body.action !== 'approved_sent',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      if (confirmReceiptKeys.length > 0) {
        clearInMemoryConfirmReceipts(confirmReceiptKeys);
      }
      // A linked thread waits on the ask of its card no longer.
      const doneCardIds = new Set([...pairedCardIds, ...settledBroughtCardIds]);
      for (const card of [...doneCardIds].map((cardId) => store.getCardById(cardId))) {
        const source = card?.status === 'done' ? linkedSource(card) : null;
        if (source) environments.answered(source);
      }
      try {
        store.recordAudit(
          {
            action: `comms_${body.action}`,
            targetType: 'comms',
            targetId: item.id,
            summary: `${body.action === 'approved_sent' ? 'Marked sent' : arrived ? 'Answered' : 'Archived'}: ${item.contact}`,
            detail: item.channel,
          },
          item.id.startsWith(READ_DRAFT_PREFIX) && item.groupId ? [`group:${item.groupId}`] : undefined
        );
      } catch (err) {
        console.warn('[comms/confirm] recordAudit warning:', err);
      }

      return {
        ok: true,
        ...(body.action === 'approved_sent' && draft && { dispatchedMessage: words }),
        snapshot: sync.emitSnapshot(),
      };
    } finally {
      for (const k of heldDraftConfirmKeys) inFlightDraftConfirmKeys.delete(k);
      inFlightCommsMutations.delete(id);
    }
  }
  app.post('/api/comms/:id/confirm', handleCommsAction);
  app.post('/api/comms/:id/action', handleCommsAction);

  /**
   * The check a confirm makes, for the screen to ask before the person copies the draft. Sends nothing.
   * The screen looks again with every sync, so a look alone does not keep a draft the agent has finished.
   * `asked` says that the question now stands in front of the person, who gets the same time to answer.
   */
  app.get('/api/comms/:id/later-activity', async (req, reply): Promise<DraftCheckAnswer | FastifyReply> => {
    const { id } = req.params as { id: string };
    const { asked } = req.query as { asked?: string };
    const item = store.getCommsById(id);
    if (!item) return reply.code(404).send({ error: 'Comms item not found' });
    if (item.state === 'approved') return { state: 'sent', laterActivity: null };
    const draft = threadDraft(item);
    if (!draft) return { state: 'clear', laterActivity: null };
    const thread = await openDraftThread(draft.threadId, false);
    if ('error' in thread) return thread.status === 403 ? refuseThread(reply, thread) : { state: 'unknown', laterActivity: null };
    const { live } = thread;
    const earlier = await earlierNote(draft.threadId, { draftId: id, change: null }, noteWords(draft), live);
    if (earlier?.state === 'sent') return { state: 'sent', laterActivity: null };
    const check = earlier?.state === 'unreadable' ? { verdict: 'unreadable' as const } : await checkDraft(draft, live);
    if (check.verdict === 'ask') {
      if (asked) store.holdDraft(id);
      return { state: 'later', laterActivity: check.later };
    }
    // After a try through the `t3` command that got no answer, a confirm asks to look in the thread first.
    const free = !earlier || safeToRepeat(earlier) ? 'clear' : 'unknown';
    const state = { send: free, refuse: 'gone', unreadable: 'unknown' } as const;
    return { state: state[check.verdict], laterActivity: null };
  });

  // ---- Tracker Triage Mutations ----

  app.post('/api/trackers/:id/mutate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        close: z.boolean().optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .refine((v) => v.close || v.dueDate !== undefined, {
        message: 'Must provide close or dueDate',
      })
      .parse(req.body);

    const item = store.getTrackerItemById(id);
    if (!item) return reply.code(404).send({ error: 'Tracker item not found' });
    const closed = sync.linkedAccounts?.closed();
    if (closed?.ids.includes(item.source) && !readTrackerFileKey(config, item.source)) throw closed.error;

    // An item read with a linked account's key is changed with that key too.
    let linkedTrackers: ReturnType<LinkedAccountsProvider['trackerAccess']> | null = null;
    try {
      linkedTrackers = sync.linkedAccounts?.trackerAccess() ?? null;
    } catch {
      linkedTrackers = null;
    }
    // The change goes out only with the account the item was read with.
    const readWith = store.getTrackerItemReadAccount(item.id);
    if (readWith === undefined) return reply.code(404).send({ error: 'Tracker item not found' });
    const res =
      item.source === 'linear'
        ? await mutateLinearIssue(config, item.id, body, linkedTrackers?.linear, readWith)
        : await mutatePlaneIssue(config, item.id, body, linkedTrackers?.plane, readWith);

    if (res.changed) {
      // A read with the account now in use replaces the item, so the next try can go through.
      void sync.checkAgain(`linked:${item.source}`);
      return reply.code(409).send({ error: res.detail });
    }
    if (!res.ok) {
      return reply.code(502).send({ error: res.detail });
    }
    store.recordAudit({
      action: body.close ? 'tracker_close' : 'tracker_reschedule',
      targetType: 'tracker',
      targetId: item.issueKey,
      summary: `${body.dueDate && !body.close ? `Due ${dayWords(body.dueDate)}` : 'Closed'}: ${item.issueKey} ${item.title}`,
      detail: null,
    });
    return { ok: true, snapshot: sync.trackerItemChanged(item, body) };
  });

  // ---- Preference Rules ----

  /** Keeps a rule and applies it. `same` is the one that there was already. */
  function keepRule(body: Omit<PreferenceRule, 'id' | 'createdAt'> & { createdAt?: string }) {
    // The same request sent again, because the first answer got lost, makes no second rule. One by a part of a
    // sender's name, from an earlier version, hides more than one by the whole name, so it is another rule.
    const same = store.listRules().find((rule) =>
      rule.ruleType === body.ruleType && rule.matchField === body.matchField &&
      rule.matchValue.toLowerCase() === body.matchValue.toLowerCase() &&
      (body.matchField !== 'sender' || Boolean(rule.matchName) === Boolean(body.matchName)) &&
      (body.matchField !== 'due_tasks' || (rule.groupId ?? null) === body.groupId) &&
      (body.matchField === 'thread_id' || (rule.workspace ?? null) === body.workspace) && rule.priorityOverride === body.priorityOverride);
    // It may turn that rule on, and never off.
    const rule = !same ? store.addRule(body) : body.active ? store.toggleRule(same.id, true) : same;
    sync.reapplyRules();
    if (rule?.active && rule.ruleType === 'suppress' && !same?.active) {
      store.recordAudit({
        action: 'rule_hidden', targetType: 'rule', targetId: rule.id, summary: alwaysHides(rule),
        detail: 'Cards like it are hidden from now on. The rule is in Settings.',
      });
    }
    return { rule, same };
  }

  app.post('/api/rules', async (req) => {
    const body = z
      .object({
        ruleType: z.enum(['boost', 'demote', 'suppress']),
        workspace: z.string().max(200).nullable().default(null),
        /** The group that the person saw the card in, or the one a deleted rule stood in. */
        groupId: z.string().max(200).nullable().default(null),
        matchField: z.enum(['thread_id', 'source', 'sender', 'keyword', 'kind', 'due_tasks']),
        matchValue: z.string().trim().min(1).max(1000),
        matchName: z.string().max(1000).nullable().default(null),
        priorityOverride: z.enum(['urgent', 'high', 'normal', 'low']).nullable().default(null),
        /** Earlier versions wrote the name of the thread or the sender into it, and such a rule has to come back too. */
        reason: z.string().max(1100).default(''),
        active: z.boolean().default(true),
        /** Sent for a deleted rule that comes back, which keeps its place among the others. */
        createdAt: z.string().datetime().optional(),
      })
      .parse(req.body);
    const { rule } = keepRule(body);
    return { ok: true, rule, snapshot: sync.emitSnapshot() };
  });

  app.patch('/api/rules/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = z.object({ active: z.boolean() }).parse(req.body);
    store.toggleRule(id, body.active);
    sync.reapplyRules();
    return { ok: true, snapshot: sync.emitSnapshot() };
  });

  app.delete('/api/rules/:id', async (req) => {
    const { id } = req.params as { id: string };
    store.deleteRule(id);
    sync.reapplyRules();
    return { ok: true, snapshot: sync.emitSnapshot() };
  });

  registerAlertRoutes(app, { store, config, onboarding, push, letInAs, sync });

  // ---- The maintenance agent ----

  const toldMaintenance = (revision: number) => pages.send('maintenance', { revision });
  const remembered = new Remembered(store, () => maintenance.shownChanged());
  const namesHidden = () => {
    const names = contexts.getState().contexts.filter(({ hidden }) => hidden).map(({ label }) => label);
    return (text: string) => names.some((name) => isNamedIn(name, text));
  };
  carryAlong(config, () => {
    const isHidden = namesHidden();
    return remembered.all().map(({ text }) => text).filter((text) => !isHidden(text));
  });
  const noteAsked = (action: string, summary: string, detail: string | null, targetType = 'maintenance', targetId = 'maintenance', also?: readonly string[]) =>
    store.recordAudit({ action, targetType, targetId, summary, detail }, also);
  /** The thread of a card as the workstreams name it. */
  const threadRefOf = ({ threadId }: InboxCard) => (threadId ? (threadId.startsWith('@') ? threadId.slice(1).replace('/', ':') : `${config.t3EnvironmentId}:${threadId}`) : null);
  const tidyCards = () => sync.buildSnapshot().cards.filter(card => !isFlowCard(card));
  const cardsHand = new CardsHand({
    cards: tidyCards,
    hidden: () => {
      const hidden = contexts.hiddenGroups();
      return (id) => {
        const card = store.getCardById(id);
        return card !== null && !cardsForView([card], hidden).length;
      };
    },
    places: () => {
      const { threads, tasks } = foundWorkstreams.names();
      const groups = new Map(contexts.getState().contexts.map(({ contextId, label }) => [contextId, label]));
      return (card, seen) => ({
        group: groups.get(groupOf(card) ?? '') ?? null,
        workstream: threads.get(threadRefOf(card) ?? '') ?? (seen ?? cardRequests.tasksOn(card)).map(({ source, issueKey }) => tasks.get(`${source}:${issueKey}`)).find(Boolean) ?? null,
      });
    },
    move: (cardId, to, until) => {
      const before = store.getCardById(cardId)!;
      const { previousStates: [back] } = moveCards([cardId], to, until, to === 'hidden' ? 'hidden_by_operator' : 'marked_done_in_inbox');
      if (to === 'open' && isClosed(before.status)) answers.takenBack(before);
      environments.cardsMoved();
      const now = store.getCardById(cardId)!;
      return { ...back, expectedStatus: now.status, expectedSnoozedUntil: now.snoozedUntil, expectedResolutionNote: now.resolutionNote };
    },
    putBack: (state) => putBack([state]).restoredCount > 0,
    prioritize: (card, priority) => {
      prioritize(card, priority);
      if (PRIORITY_RANK[priority] > PRIORITY_RANK[card.priority]) push.markTold(card);
    },
    unprioritize: ({ id, priority, score, appliedRuleIds, manual, to }) => {
      if (store.getCardById(id)?.priority !== to) return false;
      store.updateCardPriorityAndScore(id, priority, score, appliedRuleIds, manual);
      return true;
    },
    hideAlways: (target) => {
      const { rule, same } = keepRule({ ruleType: 'suppress', priorityOverride: null, reason: '', active: true, ...target });
      return { id: rule!.id, was: !same ? 'new' : same.active ? 'on' : 'off' };
    },
    dropRule: ({ id, was }) => {
      if (was === 'new') store.deleteRule(id);
      else if (was === 'off') store.toggleRule(id, false);
      sync.reapplyRules();
    },
    note: (action, card, summary, detail) => noteAsked(action, summary, detail, 'card', card.id),
  });
  const cardOrders = new CardOrders({
    store,
    cards: cardsHand,
    read: async (prompt, about, signal) => {
      const answer = opts?.readMaintenance
        ? await opts.readMaintenance(prompt, signal)
        : await planAtOnce!.ask({
            ...about, prompt, schema: readingSchema, validator: readingValidator, first: true, quick: true, signal,
          });
      return 'data' in answer ? answer.data : null;
    },
    move: (cardId, { to, until, priority }, words, seen) => {
      const card = store.getCardById(cardId);
      // It closed or hid meanwhile, it has other tasks by now, or the words waited for a connection until their time was over.
      if (card?.status !== 'open' || isFlowCard(card) || isHidden(card, contexts.hiddenGroups()) || cardRequests.areGone(card, seen) || (until && Date.parse(until) <= Date.now())) {
        return { back: null, priority: null };
      }
      const group = groupOf(card);
      const also = group ? [`group:${group}`] : undefined;
      const note = (what: Exclude<CardStatus, 'open'> | Priority, action: string, detail = words.slice(0, 240)) =>
        store.recordAudit({ action, targetType: 'card', targetId: cardId, summary: youAsked(what, card.title), detail }, also);
      if (priority) {
        prioritize(card, priority);
        if (PRIORITY_RANK[priority] > PRIORITY_RANK[card.priority]) push.markTold(card);
        note(priority, 'priority_change');
      }
      if (!to) return { back: null, priority };
      // Nobody meant the tasks that came later. They get a card of their own.
      if (seen && card.kind === 'tracker_triage') keepTasks(store, cardId, cardRequests.tasksOn(card, seen).map(({ id }) => id));
      const { previousStates: [back] } = moveCards([cardId], to, until, to === 'hidden' ? 'hidden_by_operator' : 'marked_done_in_inbox');
      note(to, `card_${to}`, until ?? undefined);
      return { back, priority };
    },
  });
  const toolAgents = new ToolAgents({
    store,
    placeFor: (about) => {
      const state = sync.buildSnapshot();
      const card = about?.kind === 'card' ? state.cards.find(({ id }) => id === about.id) : undefined;
      const thread = card && threadRefOf(card);
      if (card && !thread) return cardRequests.placeFor(state, [], card);
      return cardRequests.placeFor(state, thread ? [thread] : about ? foundWorkstreams.threadsOf(about.kind === 'workstream' ? about.id : about.within ?? '') : []);
    },
    planOn: (environmentId) => tidyingPlans([environmentId])[environmentId],
    start: async (environmentId, press, asked, words) => {
      const { code, answer } = await startOnMachine(environmentId, press, asked, words, true);
      const { error, mayHaveArrived } = answer as Partial<ReplyFailure>;
      return { code, error, unclear: mayHaveArrived };
    },
    onCard: ({ id }, press, words, task) => {
      const card = store.getCardById(id);
      if (!card || !takesRequest(card)) return null;
      return (async () => {
        const agent = cardRequests.agentOf(card);
        if (agent && agent.press !== press) return { code: 409, refused: 'An agent works on this card already. Write to it there.' };
        const place = cardRequests.placeFor(sync.buildSnapshot(), [], card);
        if (!place?.projectId) return { code: 409, refused: 'Pick the computer and the project for it on the card.' };
        const next = agent ?? cardRequests.begin(card, press, { words, all: words, left: task },
          { environmentId: place.environmentId, projectId: place.projectId, plan: tidyingPlans([place.environmentId])[place.environmentId] });
        if ('refused' in next) return { code: 409, refused: next.refused };
        const { code, answer } = await startFor(next, true);
        const { error, mayHaveArrived } = answer as Partial<ReplyFailure>;
        return { code, error, unclear: mayHaveArrived };
      })();
    },
    thread: (environmentId, threadId) => environments.startedThread(environmentId, threadId),
    cardOf: (environmentId, threadId) => cardRequests.asksOf({ environmentId, threadId })[0],
    card: (cardId) => tidyCards().find(({ id }) => id === cardId),
    shown: (about) => maintenanceHands.map((hand) => hand.more({ ...about, name: '' }, () => '')).find((more) => typeof more === 'object' && more !== null) ?? null,
  });
  const maintenanceHands: Hand[] = [
    cardsHand,
    new WorkstreamsHand({
      found: foundWorkstreams,
      card: (id) => tidyCards().find((one) => one.id === id),
      threadRefOf,
      tasksOn: (card) => cardRequests.tasksOn(card),
      note: (action, summary, detail, targetType, targetId, also) => noteAsked(action, summary, detail, targetType, targetId, also),
    }),
    new ItselfHand({
      remembered, namesHidden,
      tidy: () => {
        if (automation.busy) return 'It tidies already.';
        void automation.run().catch((err) => console.warn('[maintenance] Could not tidy:', err));
        return null;
      },
      find: () => { foundWorkstreams.find(); },
      note: (action, summary, detail) => noteAsked(action, summary, detail),
    }),
  ];
  const maintenance: MaintenanceAgent = new MaintenanceAgent({
    store, hands: maintenanceHands,
    ask: ({ key, prompt, signal, isRight }) => (opts?.readMaintenance ? opts.readMaintenance(prompt, signal) : planAtOnce!.ask({
      key, workspace: null, prompt, schema: readingSchema, validator: readingValidator, first: true, signal, stillWanted: isRight,
    })),
    plan: () => {
      const subs = store.listSubscriptions();
      const { provider } = automation.settings;
      const problem = opts?.readMaintenance || !provider ? null : maintenancePlanner.problem(provider);
      return maintenancePlan({
        settings: automation.settings, mayAsk: Boolean(opts?.readMaintenance) || automation.mayAskAtOnce, refused: t3ProfileProblem(config),
        problem, covered: problem ? maintenancePlanner.hasFallback(provider, subs) : false,
        fault: maintenancePlanner.fault(automation, subs), plans: catalogService.getCachedCatalog(store),
      });
    },
    hidden: () => [...contexts.hiddenGroups()].sort(),
    examples: () => {
      const { groups, workstreams } = foundWorkstreams.answer();
      const cards = tidyCards().filter(({ status }) => status === 'open').map(({ title }) => title);
      const shown = groups.filter(({ hidden }) => !hidden);
      return maintenanceExamples({ cards, groups: shown, workstreams: workstreams.filter(({ groupId }) => shown.some(({ id }) => id === groupId)) });
    },
    start: (request) => toolAgents.start(request),
    started: (answerId) => toolAgents.of(answerId),
    forget: (answerIds) => toolAgents.forget(answerIds),
    changed: () => {
      sync.emitSnapshot();
      foundWorkstreams.announce();
    },
    told: toldMaintenance,
    log: (error) => console.warn('[maintenance] Something went wrong:', error),
  });
  registerMaintenanceRoutes(app, { agent: maintenance, remembered });
  // A stop of the server in the middle of a message left the rest of it for now.
  app.addHook('onReady', async () => maintenance.start());
  sync.subscribe(() => maintenance.noticed());

  // ---- Authenticated Uploads & Safe Local Media / Artifacts ----

  app.post('/api/uploads', async (req, reply) => {
    const part = await req.file();
    if (!part) return reply.code(400).send({ error: 'No file uploaded' });
    const buf = await part.toBuffer();
    if (!askerStillIn()) return refuse(req, reply);
    const saved = saveUploadedFile(uploadsDir, part.filename || 'attachment.bin', buf);
    if (!saved.ok) {
      return reply.code(saved.status).send({ error: saved.error });
    }
    const route = saved.isBinary ? '/api/media' : '/api/media/text';
    return {
      ok: true,
      path: saved.path,
      name: saved.name,
      mime: saved.mime,
      size: saved.size,
      isImage: saved.isImage,
      url: `${route}?path=${encodeURIComponent(saved.path)}`,
    };
  });

  app.get('/api/media', async (req, reply) => {
    const query = req.query as { path?: string } | undefined;
    const rawPath = typeof query?.path === 'string' ? query.path : '';
    const resolved = openSafeMediaFile(rawPath, config, [uploadsDir], 'binary');
    if (!resolved.ok) {
      return reply.code(resolved.status).send({ error: resolved.error });
    }
    const attThreadId = extractAttachmentThreadIdCandidate(resolved.realPath);
    if (attThreadId) {
      const attExclusion = await checkThreadExclusionStatus(config, attThreadId);
      if (attExclusion !== 'allowed') {
        try {
          fs.closeSync(resolved.fd);
        } catch {
          // ignore
        }
        return attExclusion === 'unavailable'
          ? reply.code(503).send({
              error: 'Could not verify attachment policy right now because T3 history is unavailable. Retry shortly.',
            })
          : reply.code(403).send({ error: 'Attachment belongs to an excluded thread' });
      }
    }
    reply.header('Content-Type', resolved.mime);
    reply.header('X-Content-Type-Options', 'nosniff');
    if (resolved.isSvg) {
      reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }
    try {
      const stream = fs.createReadStream('', { fd: resolved.fd, autoClose: true });
      return reply.send(stream);
    } catch {
      try {
        fs.closeSync(resolved.fd);
      } catch {
        // ignore
      }
      return reply.code(500).send({ error: 'Failed to stream media file' });
    }
  });

  app.get('/api/media/text', async (req, reply) => {
    const query = req.query as { path?: string } | undefined;
    const rawPath = typeof query?.path === 'string' ? query.path : '';
    const resolved = openSafeMediaFile(rawPath, config, [uploadsDir], 'text');
    if (!resolved.ok) {
      return reply.code(resolved.status).send({ error: resolved.error });
    }
    try {
      const attThreadId = extractAttachmentThreadIdCandidate(resolved.realPath);
      if (attThreadId) {
        const attExclusion = await checkThreadExclusionStatus(config, attThreadId);
        if (attExclusion === 'unavailable') {
          return reply.code(503).send({
            error: 'Could not verify attachment policy right now because T3 history is unavailable. Retry shortly.',
          });
        }
        if (attExclusion === 'excluded') {
          return reply.code(403).send({ error: 'Attachment belongs to an excluded thread' });
        }
      }
      const content = fs.readFileSync(resolved.fd, 'utf8');
      reply.header('X-Content-Type-Options', 'nosniff');
      return {
        ok: true,
        path: resolved.realPath,
        name: path.basename(resolved.realPath),
        ext: resolved.ext,
        mime: resolved.mime,
        size: resolved.size,
        content,
      };
    } finally {
      try {
        fs.closeSync(resolved.fd);
      } catch {
        // ignore
      }
    }
  });

  // ---- Local Voice Transcription (faster-whisper) ----

  app.post('/api/voice/transcribe', async (req, reply) => {
    const part = await req.file();
    if (!part) return reply.code(400).send({ error: 'No audio file uploaded' });
    const buf = await part.toBuffer();
    if (!askerStillIn()) return refuse(req, reply);
    if (buf.length < 128) {
      return reply.code(400).send({ error: 'Audio recording is empty' });
    }
    const ext = part.mimetype.includes('ogg')
      ? 'ogg'
      : part.mimetype.includes('wav')
        ? 'wav'
        : part.mimetype.includes('mp4')
          ? 'mp4'
          : 'webm';
    try {
      const result = await hostAdapters.voice.transcribe(buf, ext);
      return { ok: true, ...result };
    } catch (err) {
      if (err instanceof VoiceUnavailableError) {
        return reply.code(503).send({ error: err.message, capability: 'voice' });
      }
      if (err instanceof VoiceBusyError) {
        return reply.code(429).send({ error: err.message });
      }
      return reply.code(500).send({ error: 'Voice transcription failed' });
    }
  });

  // ---- Consent-First Connectors Platform (Phase 4) ----

  let connectorDefaultOrigin = `http://${config.host}:${config.port}`;
  try {
    connectorDefaultOrigin = new URL(config.tailscaleUrl).origin;
  } catch {
    // fallback to loopback host/port origin
  }
  const inWorkstreams = (id: string): id is WorkstreamSource => ['linear', 'plane', 'github'].includes(id);
  const refreshWorkstreams = (disconnected?: WorkstreamSource) => {
    knownPulls.accountChanged();
    trackerWorkstreams.refreshNow(disconnected).catch((err) => app.log.warn({ err }, 'Workstreams read after an account change failed'));
  };
  // What the person does with an account is followed by a read of it at once, not at the next timed one.
  const readsAtOnce = opts?.connectors?.syncOnConnect ?? !opts?.disableTimer;
  const toolReads = new ToolReads({
    generation: (id) => connectorRuntime.connectorStore.getGeneration(id),
    openFingerprints: (prefix) => store.listOpenFingerprints(prefix),
    isJudging: (id) => sync.isJudging(id),
    trackerItems: () => store.listTrackerItems(),
  });
  const connectorRuntime = createConnectorRuntime({
    db: store.db,
    vaultDir:
      opts?.connectors?.vaultDir !== undefined
        ? opts.connectors.vaultDir
        : dbPath === ':memory:'
          ? null
          : path.join(dataDir, 'connectors'),
    allowedOrigins: ownAddress.origins,
    defaultOrigin: connectorDefaultOrigin,
    localOrigin: `http://127.0.0.1:${config.port}`,
    masterKey: opts?.connectors?.masterKey,
    oauthTransport: opts?.connectors?.oauthTransport,
    probeTransport: opts?.connectors?.probeTransport,
    signIn: opts?.connectors?.signIn,
    env: opts?.connectors?.env,
    now: opts?.connectors?.now,
    defaultWorkspaceId: () => fallbackWorkspaceId(config),
    // What a disconnected account brought in leaves the inbox and Workstreams now, not at the next read.
    onDisconnected: (connectorId) => {
      void sync.accountChanged(connectorId);
      if (inWorkstreams(connectorId)) refreshWorkstreams(connectorId);
      sync.announce();
    },
    onConnected: (connectorId) => {
      // An Inbox that said that nothing is connected says so no more, before the first read is in.
      sync.announce();
      if (!readsAtOnce) return;
      void sync.accountChanged(connectorId);
      // The account may take over from another one, whose rows must not stay in open windows.
      if (inWorkstreams(connectorId)) refreshWorkstreams();
    },
    // Messages move by themselves. Its other items move with the read, which files each where it fits.
    onRouted: (connectorId) => {
      try {
        sync.accountRouted(connectorId);
      } catch (err) {
        app.log.warn({ err }, 'The messages of an account could not move to the group chosen for it. Its next read moves them');
      }
      if (readsAtOnce) void sync.accountChanged(connectorId);
    },
    onChecked: (connectorId) => {
      if (!readsAtOnce) return;
      toolReads.again(connectorId);
      void sync.checkAgain(`linked:${connectorId}`);
    },
    // Every tool in the old file now asks to be connected again, so all are looked at together.
    onNewFile: () => {
      if (readsAtOnce) sync.syncInBackground('after a new file for keys and sign-ins');
    },
    setup: {
      read: (id) => toolReads.of(id),
      noSignIn: (id) => unsortable(config, id),
      // Whether the file has a key, never the key: the connector keeps reading it from the file.
      settingsFileHasKey: (id) =>
        id === 'linear'
          ? Boolean(readEnvValue(config.linearEnvFile, [config.linearEnvVar, 'LINEAR_API_KEY']))
          : Boolean(readEnvValue(config.planeEnvFile, ['PLANE_API_KEY'])),
      // Plane's address and workspace are in the settings, not in plane.env. Without them the key reads nothing.
      settingsFileUsable: (id) => id === 'linear' || Boolean(config.planeBaseUrl && config.planeWorkspaceSlug),
      ...opts?.connectors?.setup,
    },
  });
  // From here on everything stands in the groups of Workstreams, and what comes in from an account in the one chosen for it.
  groupSources = {
    list: () => foundWorkstreams.filing(),
    routeOf: (id) => connectorRuntime.connectorStore.getWorkspaceRoute(id),
  };
  sync.whoIsMe = new WhoIsMe(store, config, () => connectorRuntime.connectorStore.listConnectors());
  registerMyNamesRoute(app, sync.whoIsMe, sync, () => commsTurns.look());
  // Disconnect on Linear or Plane stops every reader and writer from using its settings-file key.
  config.trackerFileKeyIgnored = (tracker) => connectorRuntime.connectorStore.isFileKeyIgnored(tracker);
  // An account that waits for a new sign-in keeps its items, as after any other failed read.
  config.trackerAccountLinked = (tracker) =>
    !['disconnected', 'disabled'].includes(connectorRuntime.connectorStore.getConnector(tracker)?.status ?? 'disconnected');
  // Every connect and Disconnect moves this on; a tracker read or change checks it before each request.
  config.trackerAccessGeneration = (tracker) => connectorRuntime.connectorStore.getGeneration(tracker);
  config.trackerDisconnects = (tracker) => connectorRuntime.connectorStore.getDisconnectCount(tracker);
  // The tracker account stored with each item is hashed with a key from the connector vault, so a copy
  // of the database cannot confirm a guessed tracker key. The vault key is created if missing. Only if
  // it cannot be read does the running process make one, and items are then read again before a change.
  // A key that could not be had is asked for again on the next stamp; meanwhile one stand-in is used.
  let accountHashKey: Buffer | undefined;
  const standInKey = crypto.randomBytes(32);
  let warned = false;
  config.trackerAccountHash = (value) => {
    if (!accountHashKey) {
      try {
        accountHashKey = connectorRuntime.tokenStore.derivedHashKey('tracker-account-stamp:v2') ?? undefined;
      } catch (err) {
        if (!warned) app.log.warn({ err }, 'The connector vault key could not be read or created; tracker items are read again before a change');
        warned = true;
      }
    }
    return crypto.createHmac('sha256', accountHashKey ?? standInKey).update(value).digest('hex').slice(0, 32);
  };
  oauthCallbackCorrelated = (connectorId, state, cookie) =>
    connectorRuntime.oauthManager.matchesCorrelation(connectorId, state, cookie);
  const delivery = createReplyDelivery(store, connectorRuntime, opts?.linkedAccounts?.http);
  connectorRuntime.deliverReply = delivery.deliver;
  const outgoing = createOutgoingReplies({
    store, delivery, changed: () => sync.emitSnapshot(), undoMs: opts?.linkedAccounts?.undoMs,
  });
  connectorRuntime.outgoing = outgoing;
  // Only once the page can reach the server, so that an Undo from before a restart is in time. A server that cannot
  // listen, because another one runs here, leaves that one's replies alone.
  app.addHook('onListen', async () => outgoing.resume());
  registerConnectorRoutes(app, connectorRuntime);
  registerSignInRoutes(app, connectorRuntime.signIn);
  registerAccessRoutes(app, {
    signIns, address: ownAddress, apiToken: config.apiToken, withoutSignIn, refuse, push, store, onboarding, pages, tools: connectorRuntime, sync,
  });
  sync.toolReads = toolReads;
  sync.unconnected = () => {
    if (whatsapp.connected || connectorRuntime.setup.anyConnected()) return null;
    const t3 = t3InstallState(config);
    return t3 === 'ready' ? null : t3;
  };
  // Linked accounts feed Needs You on each sync. Tests pass fake services; nothing else does.
  sync.linkedAccounts = createLinkedAccountsProvider(connectorRuntime, {
    ...opts?.linkedAccounts,
    openMessages: () => store.listComms(),
    storedMail: { stored: () => store.listLinkedMails('zoho-mail'), item: (id) => store.getCommsById(id) },
    now: opts?.connectors?.now,
    ownIdentity: () => ({
      addresses: [
        ...(config.operatorEmail ? [config.operatorEmail] : []),
        ...(config.me?.addresses ?? []),
      ],
      names: namesOf(config),
    }),
  });

  connectedPlaces.push(taskPlaces({
    ...opts?.linkedAccounts, config, runtime: connectorRuntime,
    filing: () => foundWorkstreams.filing(), hidden: () => contexts.hiddenGroups(),
    repository: (card) => card.threadId ? environments.threadNow(...threadAt(card.threadId, card.threadLink, config.t3EnvironmentId))?.project?.repository?.key ?? null : null,
    busy: (id) => sync.readingAccount(id),
    refused: (id, generation) => sync.linkedAccounts!.reportRefused(id, generation),
  }));

  // Serve built frontend when web/dist exists
  const webDist = path.resolve(opts?.webDistDir ?? path.join(REPO_ROOT, 'web', 'dist'));
  if (fs.existsSync(webDist)) {
    const HTML_NO_STORE = 'no-cache, no-store, must-revalidate';
    const IMMUTABLE_ASSET_CACHE = 'public, max-age=31536000, immutable';
    const STATIC_PUBLIC_CACHE = 'public, max-age=300';
    const assetsRoot = path.join(webDist, 'assets') + path.sep;
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      cacheControl: false,
      // The build writes compressed copies beside its files, see web/vite/compressed-copies.ts.
      preCompressed: true,
      setHeaders: (res, filePath) => {
        const resolved = path.resolve(filePath).replace(/\.(?:br|gz)$/, '');
        if (resolved.endsWith('.html')) {
          res.setHeader('Cache-Control', HTML_NO_STORE);
          res.setHeader('Pragma', 'no-cache');
        } else if (resolved.startsWith(assetsRoot)) {
          res.setHeader('Cache-Control', IMMUTABLE_ASSET_CACHE);
        } else if (path.basename(resolved) === 'sw.js') {
          res.setHeader('Cache-Control', 'no-cache');
        } else {
          res.setHeader('Cache-Control', STATIC_PUBLIC_CACHE);
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      const urlPath = req.url.split('?')[0] ?? '';
      if (urlPath.startsWith('/api/') || urlPath.startsWith('/assets/')) {
        reply.header('Cache-Control', 'no-store');
        return reply.code(404).send({ error: 'Not found' });
      }
      reply.header('Cache-Control', HTML_NO_STORE);
      reply.header('Pragma', 'no-cache');
      return reply.sendFile('index.html');
    });
  }

  configureAutomationTimer();
  let syncInterval: NodeJS.Timeout | null = null;
  let lastUploadPruneMs = 0;
  if (!opts?.disableTimer) {
    pruneExpiredUploads(uploadsDir, UPLOAD_RETENTION_DAYS);
    lastUploadPruneMs = Date.now();
    sync.syncInBackground('at start');
    foundWorkstreams.start();
    syncInterval = setInterval(() => {
      if (Date.now() - lastUploadPruneMs >= 3600_000) {
        pruneExpiredUploads(uploadsDir, UPLOAD_RETENTION_DAYS);
        lastUploadPruneMs = Date.now();
      }
      void sync.syncNow(true, { cached: true }).catch((err) => console.warn('[sync] periodic sync failed:', err));
    }, 30000);
  }

  // Fastify waits for open connections before onClose, including hijacked SSE streams.
  app.addHook('preClose', async () => {
    stopFlowCards?.();
    automation.canLook = () => false;
    outgoing.stop();
    push.stop?.();
    answers.close();
    asks.close();
    // The pass running ends after its T3 read, and every history reader this server started stops now.
    sync.halt();
    workMessages.stop();
    foundWorkstreams.stop();
    cardRequests.stop();
    maintenance.close();
    knownPulls.close();
    stopReaders(config);
    pages.close({ updating: isBeingUpdated(folderOf(REPO_ROOT)) });
    // A press that waits for Tailscale holds its connection open.
    ownAddress.close();
    insideT3.close();
    await insideCommand.close();
    if (syncInterval) clearInterval(syncInterval);
    if (fastWatchInterval) {
      clearInterval(fastWatchInterval);
      fastWatchInterval = null;
    }
    clearInterval(automationInterval);
  });

  app.addHook('onClose', async () => {
    commsTurns.stop();
    automation.close();
    await scheduledRun;
    await Promise.all([outgoing.settled(), flowAnswers?.settled(), push.settled?.()]);
    await sync.close();
    await connectorRuntime.signIn.sessions.close();
    voice.close();
    await mcpClient.close();
    store.close();
  });

  return { app, store, sync, push, config, environments, pulls: knownPulls };
}

/** How long the process may live on after an orderly close before it ends itself. */
const STOP_LIMIT_MS = 3_000;

export function installShutdownHandlers(app: { close(): Promise<void> }, closeLimitMs = CLOSE_LIMIT_MS): void {
  let closing = false;
  let closed = false;
  // It waits twice, since a computer that sleeps or stalls can use up one wait without this process running.
  const after = (ms: number, then: () => void) => {
    setTimeout(() => setTimeout(then, ms / 2).unref(), ms / 2).unref();
  };
  const end = () => process.kill(process.pid, 'SIGKILL');
  const shutdown = async () => {
    // A second signal is no sign of impatience: `start.mjs` hands on the Ctrl+C that this process got as well.
    if (closing) return;
    closing = true;
    // What it waits for may never come. The inbox is whole either way, since each change is stored in one step.
    after(closeLimitMs, () => {
      if (closed) return;
      console.error(`${BRAND.name} took too long to close, so it was ended.`);
      end();
    });
    try {
      await app.close();
    } catch {
      console.error(`${BRAND.name} shutdown failed`);
      process.exitCode = 1;
    } finally {
      closed = true;
      process.off('SIGTERM', shutdown);
      process.off('SIGINT', shutdown);
      process.off('SIGHUP', shutdown);
      // Node.js ends only once every file open has returned, and macOS can hold one for as long as its
      // own question about it stays on the screen. Everything is closed and stored by now.
      after(STOP_LIMIT_MS, end);
    }
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  // A terminal that closes sends this to the server too, not only to the parent that `start.sh` runs.
  process.on('SIGHUP', shutdown);
}

/** Starts the server with the settings from this machine, as `start.sh` does. */
export async function startServer(config: RuntimeConfig = loadConfig()): Promise<void> {
  const { app, store } = await createApp({ config });
  // The note goes last. A hook added here would run before the one that closes the inbox.
  installShutdownHandlers({
    close: async () => {
      await app.close();
      forgetRunning(DATA_DIR);
    },
  });
  await app.listen({ port: config.port, host: config.host });
  const { port } = app.server.address() as AddressInfo;
  const url = localUrl({ host: config.host, port });
  await noteRunning(DATA_DIR, { pid: process.pid, url, build: readBuildId(), parent: startParent() });
  console.log(`${BRAND.name} is running. Open ${url} in your browser.`);
  const t3 = t3InstallState(config);
  const linked = store.db.prepare("SELECT 1 FROM t3_environments WHERE id <> 'local' LIMIT 1").get();
  if (t3 !== 'ready' && !linked) console.log(t3StartLine(t3));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await startServer();
