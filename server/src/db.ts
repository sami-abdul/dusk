import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { askTextHash, sentWords } from '@dusk/shared/decisions';
import { beforeNextDraft, draftIdsOf, READ_DRAFT_PREFIX } from '@dusk/shared/drafts';
import { asCut, beforeCut, CUT_MARK, LIST_CUT } from '@dusk/shared/long-text';
import { isWhatsAppMacConversation, withoutWhatsAppMediaNote } from '@dusk/shared/whatsapp';
import {
  dedupeKeyForVaultFilename,
  deriveStoredConversationKey,
  extractSnapshotClock,
  extractVaultFileDate,
  isFromSomebodyElse,
} from './collectors/comms.js';
import { passingFingerprint } from './collectors/closing-card.js';
import { ASKED_AGAIN, shownEntry } from './activity.js';
import { chatIdentityForRow, chatTurnStateForChat, isTurnEligibleRow, mergeChatMessages } from './comms/turn-question.js';
import type { CheckedTurnReading } from './comms/turn-reading.js';
import type { FirstLookMessage } from './comms/first-look.js';
import { sameStart, sameWords } from './collectors/masked-words.js';
import {
  classifyDefaultAction, inferCardKindAndPriority, withoutClosingLines, type CardMark, type DispatchedReplyRecord, type LaterCard,
} from './collectors/t3.js';
import { dueTaskIds, withDueItems, type DueTask, type DueTaskPlace } from './collectors/tracker-triage.js';
import { stampOnlyReads, type StoredTrackerRow } from './collectors/trackers.js';
import { computeQuestionsHash, normalizeRuntimeQuestions } from './collectors/t3-runtime-requests.js';
import { classifyWorkspace } from './config.js';
import { sortDueCards } from './due-cards.js';
import { KeptRows, keepStatements } from './kept-rows.js';
import { THIS_COMPUTER_NAME, type LetInAs } from './own-devices.js';
import { latestTime } from './person-time.js';
import { APPROVAL_ANSWERED, approvalOf, changedWords } from './t3-host/approvals.js';
import { closedByThread, linkedSource } from './t3-host/linked-source.js';
import { TriedAnswers } from './t3-host/tried-answers.js';
import { allItems } from './asks/laid.js';
import { keptReading } from './asks/on-card.js';
import { AskReadings } from './asks/readings.js';
import { findDraftForMessage } from './comms/message-for-person.js';
import {
  parseStoredGroups, storedGroups, trackerItemWorkspace, trackerOwners, isScoped, type TrackerGroup,
} from './collectors/tracker-ownership.js';
import { evaluateCardWithRules, isHeldByRule } from './services/preferences.js';
import { proposedDefaultAction } from './services/decision-policy.js';
import { dueByReading, extractDecisionProgress, hashDecisionItem, plain, remainingDecisionSummary, showedAll, withTheirDays } from './services/decisions.js';
import type { LinkedReadFrom, OldLinkedCard } from './linked-accounts/types.js';
import type {
  AuditEntry,
  CardStateSnapshot,
  CardStatus,
  CommsItem,
  CommsWaitReason,
  HealthCheck,
  InboxCard,
  NeedsOperatorItem,
  OutgoingReply,
  PreferenceRule,
  Priority,
  RuntimeConfig,
  SubscriptionStatus,
  T3Project,
  TrackerItem,
  Workstream,
} from './types.js';

/** Where the data of a card says when it came back from Later. */
export const BACK_AT = 'backFromLaterAt';

function normalizeContact(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ') : '';
}

/** The ids and fingerprints of one linked account, `linked:<connector>:…`, as a range an index can answer. */
function linkedIdRange(connectorId: string): [from: string, before: string] {
  return [`linked:${connectorId}:`, `linked:${connectorId};`];
}

const newCardId = () => `card_${crypto.randomUUID().slice(0, 12)}`;

/** A stored card of due tasks without its words. */
export type DueCard = { kind: 'tracker_triage'; taskIds: string[] } & Pick<
  InboxCard, 'id' | 'fingerprint' | 'workspace' | 'groupId' | 'status' | 'channel' | 'askCreatedAt' | 'snoozedUntil' | 'resolvedAt' | 'resolutionNote'
>;

function nextCardVersion(previous: string, nowMs = Date.now()): string {
  // A sync and an answer can land in the same millisecond.
  const previousMs = Date.parse(previous);
  return new Date(previousMs >= nowMs ? previousMs + 1 : nowMs).toISOString();
}

/** Whether something happened before the person opened a card again, so that it says nothing about that card any more. */
const isBeforeReopening = (at: string, reopenedAt: string | null | undefined): boolean =>
  Boolean(reopenedAt) && !(Date.parse(at) > Date.parse(reopenedAt!));

/** What the items of a card ask, from how they are stored. */
function asksIn(itemsJson: string | null): string[] {
  try {
    const items = JSON.parse(itemsJson || '[]') as { ask?: unknown }[];
    return Array.isArray(items) ? items.flatMap((item) => (typeof item?.ask === 'string' && item.ask.trim() ? [item.ask.trim()] : [])) : [];
  } catch {
    return [];
  }
}

/** A card that opens, or that something else closes, is no longer closed by the person's words, or by what a plan read. */
const NOT_BY_WORDS = "metadata_json = json_remove(metadata_json, '$.closedByWords', '$.closedByReading')";

const hashCardBody = (body: string): string => crypto.createHash('sha256').update(body).digest('hex');
const hashPlainAsk = (ask: string): string => crypto.createHash('sha256').update(plain(ask)).digest('hex');

/** Per-question SHA-256 digest list (empty string when the card had no item list). Holds zero text. */
function itemsDigestOf(items: readonly Pick<NeedsOperatorItem, 'ask'>[]): string {
  if (!items.length) return '';
  return JSON.stringify(items.map((item) => hashPlainAsk(item.ask)));
}

/** Whether a pruned card's question digest covers every question currently parsed from the message. */
function prunedHadAll(itemsDigest: string, now: readonly Pick<NeedsOperatorItem, 'ask'>[], sameText = false): boolean {
  if (!itemsDigest) return true;
  try {
    const parsed = JSON.parse(itemsDigest);
    if (!Array.isArray(parsed) || parsed.length === 0) return true;
    const shown = new Set(parsed.filter((v): v is string => typeof v === 'string'));
    if (now.every((item) => shown.has(hashPlainAsk(item.ask)))) return true;
    return sameText && now.length <= parsed.length;
  } catch {
    return false;
  }
}

/** Fixed reason codes kept in `pruned_cards`; all freeform reply text, default text, and user notes map to null. */
const KEPT_PRUNED_NOTES = new Set<string>([
  'manual_done',
  'manual_hide',
  'pr_closed',
  'answered_in_t3',
  'answered_in_dusk',
  'all_decisions_answered',
  'confirmed_sent_in_comms',
  'draft_archived_in_comms',
  't3_request_completed',
  'archived_or_deleted',
  ASKED_AGAIN,
  'superseded_in_t3',
  'non_user_thread_filtered',
]);

const TERMINAL_PRUNED_CLOSURES = new Set<string>([
  ASKED_AGAIN,
  'answered_in_t3',
  'settled_in_t3',
  'pr_closed',
  'superseded_duplicate',
  't3_request_completed',
  'manual_done',
  'archived_or_deleted',
]);

function keepPrunedNote(note: unknown): string | null {
  if (typeof note !== 'string') return null;
  return KEPT_PRUNED_NOTES.has(note) ? note : null;
}

/** Canonical request identity shared between local history-reader requests and linked-machine requests. */
function requestIdentityOf(
  card: Pick<InboxCard, 'metadata'>
): { isRequest: boolean; requestId: string | null; turnItemId: string | null; type: string | null; questionsHash: string | null } {
  const req = card.metadata.t3RuntimeRequest as Record<string, unknown> | undefined;
  const env = linkedSource(card);
  const q = card.metadata.t3Question as { requestId?: string; turnItemId?: string; questions?: unknown } | undefined;
  const signIn = card.metadata.t3SignIn as { id?: string } | undefined;
  const isRequest = Boolean(req || env?.request);
  if (!isRequest) return { isRequest: false, requestId: null, turnItemId: null, type: null, questionsHash: null };
  const requestId =
    (typeof req?.requestId === 'string' && req.requestId) ||
    (typeof q?.requestId === 'string' && q.requestId) ||
    (env?.request && env.askId) ||
    null;
  const turnItemId =
    (typeof req?.turnItemId === 'string' && req.turnItemId) ||
    (typeof q?.turnItemId === 'string' && q.turnItemId) ||
    (typeof signIn?.id === 'string' && signIn.id) ||
    null;
  const type =
    (typeof req?.type === 'string' && req.type) ||
    (q ? 'user_input_request' : signIn ? 'secret_request' : null);
  const rawQuestions = req?.questions ?? q?.questions;
  const questionsHash =
    type === 'user_input_request'
      ? rawQuestions !== undefined
        ? computeQuestionsHash(normalizeRuntimeQuestions(rawQuestions))
        : typeof req?.questionsHash === 'string'
          ? req.questionsHash
          : null
      : null;
  return { isRequest: true, requestId, turnItemId, type, questionsHash };
}

interface PrunedCardRecord {
  fingerprint: string;
  cardId: string;
  kind: InboxCard['kind'];
  status: 'done' | 'hidden';
  threadId: string | null;
  askMessageId: string | null;
  askCreatedAt: string;
  resolvedAt: string | null;
  updatedAt: string;
  resolutionNote: string | null;
  reopenedAt: string | null;
  bodyHash: string;
  itemsDigest: string;
  isReport: boolean;
  isRead: boolean;
  said: string | null;
  requestId: string | null;
  turnItemId: string | null;
  requestType: string | null;
  questionsHash: string | null;
}

/** How a card closed that was a double, or that seemed to the rules to ask nothing. It does not say that its ask had an answer. */
const SAYS_NOTHING_OF_ASK = ['superseded_duplicate', 'no_operator_action_needed'];
/** Whether a card closed that way. Where a plan had read it, it did say something. */
export const saysNothingOfAsk = ({ status, resolutionNote, metadata }: Pick<InboxCard, 'status' | 'resolutionNote' | 'metadata'>): boolean =>
  status === 'done' && SAYS_NOTHING_OF_ASK.includes(resolutionNote ?? '') && !metadata.closedByReading;

/** The answers a card has, and beside them those its reader brings for items that nobody has touched on it. */
function withOthers(kept: ReturnType<typeof extractDecisionProgress>, input: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>) {
  const brought = extractDecisionProgress(input);
  for (const [index, answer] of Object.entries(brought.items)) {
    if (kept.items[index] || kept.revisions[index]) continue;
    kept.items[index] = answer;
    kept.revisions[index] = brought.revisions[index] ?? answer.answeredAt;
    delete kept.moved?.[index];
  }
  for (const [index, moved] of Object.entries(brought.moved ?? {})) {
    if (!kept.items[index] && !kept.revisions[index]) (kept.moved ??= {})[index] ??= moved;
  }
  return kept;
}

function normalizeCommsEventText(value: string | null | undefined): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
}

const commsShownAt = (item: CommsItem) => item.lastInboundAt ?? item.lastActivityAt;
/** When the newest message was written, by the time it has in keys. */
const commsEventAt = (item: CommsItem) => item.keyAt ?? commsShownAt(item);

/** Whether a conversation as its source has it now is an older copy of what is stored. */
function isOlderCopy(item: CommsItem, stored: CommsItem): boolean {
  const older = (at: typeof commsShownAt) => {
    const before = Date.parse(at(stored) ?? '');
    // A stored time that is still to come was a broken one. It would keep every later copy out until then.
    return before <= latestTime() && Date.parse(at(item) ?? '') < before;
  };
  if (older(commsEventAt) === older(commsShownAt)) return older(commsShownAt);
  // The person's zone moved one of the times. The messages tell: an older copy ends with one that has others behind it.
  return item.sourceMessageId !== stored.sourceMessageId &&
    Boolean(stored.messages?.some((message) => message.id === item.sourceMessageId));
}

/**
 * How a copy compares with the stored row when it became known better since who wrote a message. Their keys and times
 * say nothing then, and only a message that came since counts. Null when both agree on who wrote.
 */
function comparedByMessages(item: CommsItem, stored: CommsItem): { changed: boolean; older: boolean } | null {
  const now = item.messages ?? [];
  const here = new Set(now.map(({ id }) => id));
  // A mail that was taken for the person's own stood with the one it went to. It is in a row of its writer's now.
  const before = (stored.messages ?? []).filter(({ id, isOperator, sender }) => here.has(id) || isOperator || !isFromSomebodyElse(stored, sender));
  const marks = new Map(before.map(({ id, isOperator }) => [id, isOperator]));
  const agree = before.length === (stored.messages ?? []).length && now.every(({ id, isOperator }) => (marks.get(id) ?? isOperator) === isOperator);
  if (agree || now.length === 0) return null;
  const newer = now.slice(now.findLastIndex(({ id }) => marks.has(id)) + 1);
  return {
    changed: newer.some(({ isOperator }) => !isOperator),
    older: newer.length === 0 && now.at(-1)!.id !== before.at(-1)!.id,
  };
}

function legacyCommsEventKey(item: CommsItem): string {
  const message = item.messages?.findLast((m) => !m.isOperator);
  const id = item.sourceMessageId || message?.id;
  const latestId = message?.id && message.id !== id ? message.id : null;
  const at = commsEventAt(item) ?? (item.sourceMessageId ? null : message?.sentAt);
  const identity = id || at ? [id, latestId, at] : [item.contact, item.fullText, item.state === 'waiting'];
  return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function inboundEventTexts(item: CommsItem, keepMediaNotes = false): string[] | null {
  const msgs = item.messages ?? [];
  if (msgs.length === 0) return null;
  const allInbound = msgs.filter((m) => !m.isOperator);
  if (allInbound.length === 0) return null;
  const mac = !keepMediaNotes && isWhatsAppMacConversation(item.conversationKey);
  return allInbound.map((m) => {
    const text = m.keyText ?? m.text;
    return normalizeCommsEventText(mac ? withoutWhatsAppMediaNote(text) : text);
  });
}

/**
 * Whether a re-read of a dismissed conversation only dropped older messages from the front of the
 * read window (for example a 7-day vault cutoff or WhatsApp's 40-message limit), leaving the newest
 * incoming message and every remaining incoming text intact.
 */
function isTrimmedWindowCopy(item: CommsItem, existing: CommsItem): boolean {
  const newLast = item.messages?.findLast((m) => !m.isOperator);
  const oldLast = existing.messages?.findLast((m) => !m.isOperator);
  if (!newLast || !oldLast) return false;
  const newId = item.sourceMessageId || newLast.id || null;
  const oldId = existing.sourceMessageId || oldLast.id || null;
  if (!newId || !oldId || newId !== oldId || newLast.id !== oldLast.id) return false;
  const newAt = commsEventAt(item) ?? (item.sourceMessageId ? null : newLast.sentAt ?? null);
  const oldAt = commsEventAt(existing) ?? (existing.sourceMessageId ? null : oldLast.sentAt ?? null);
  if (!newAt || newAt !== oldAt || newLast.sentAt !== oldLast.sentAt) return false;
  const newTexts = inboundEventTexts(item);
  const oldTexts = inboundEventTexts(existing);
  if (!newTexts || !oldTexts || newTexts.length === 0 || newTexts.length >= oldTexts.length) return false;
  const offset = oldTexts.length - newTexts.length;
  return newTexts.every((text, i) => text === oldTexts[offset + i]);
}

// File timestamps change when a snapshot is copied. Use the source event, including repeated text
// and material edits to any inbound message at a stable event ID and timestamp.
export function commsEventKey(item: CommsItem, keepMediaNotes = false): string {
  const msgs = item.messages ?? [];
  const message = msgs.findLast((m) => !m.isOperator);
  const id = item.sourceMessageId || message?.id;
  // An appended transcript can be newer than the envelope copied from the previous snapshot.
  const latestId = message?.id && message.id !== id ? message.id : null;
  const at = commsEventAt(item) ?? (item.sourceMessageId ? null : message?.sentAt);
  const inboundTexts = inboundEventTexts(item, keepMediaNotes);
  // Where only the user wrote, the words of the whole conversation count, without the names behind mentions.
  const allTexts = msgs.some(({ keyText }) => keyText !== undefined) ? msgs.map((m) => `${m.sender}: ${m.keyText ?? m.text}`).join('\n') : item.fullText;
  const contentFingerprint = inboundTexts ?? [normalizeCommsEventText(allTexts)];
  // Legacy rows have no source clock. Keep their source body and attention state independent
  // of the display preview and archive flag.
  const identity = id || at
    ? [id, latestId, at, contentFingerprint]
    : [item.contact, normalizeCommsEventText(allTexts), item.state === 'waiting'];
  return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function suppressionKey(item: CommsItem): string {
  const identity = item.linkedReply ? item.id : (item.conversationKey || item.id);
  const key = JSON.stringify([item.workspace, item.channel, identity]);
  return 'comms_suppression:' + crypto.createHash('sha256').update(key).digest('hex');
}

type SuppressedWaitReason = 'resolved_by_reconciler' | 'dismissed';
const DISMISSED_SUPPRESSION_PREFIX = 'dismissed:';

/** Encodes a suppressed event key and its wait reason; plain hex remains `resolved_by_reconciler` for existing rows. */
function encodeSuppression(eventKey: string, reason: SuppressedWaitReason): string {
  return reason === 'dismissed' ? `${DISMISSED_SUPPRESSION_PREFIX}${eventKey}` : eventKey;
}

function decodeSuppression(raw: string | null): { key: string; reason: SuppressedWaitReason } | null {
  if (raw === null) return null;
  if (raw.startsWith(DISMISSED_SUPPRESSION_PREFIX)) {
    return { key: raw.slice(DISMISSED_SUPPRESSION_PREFIX.length), reason: 'dismissed' };
  }
  return { key: raw, reason: 'resolved_by_reconciler' };
}

export function normalizeCommsChannel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Unknown';
  const low = trimmed.toLowerCase();
  if (low === 'email' || low === 'mail' || low.includes('zoho') || low.includes('gmail')) {
    return 'Email';
  }
  if (low === 'whatsapp' || low.includes('whatsapp')) {
    return 'WhatsApp';
  }
  if (low === 'missive' || low.includes('missive')) {
    return 'Missive';
  }
  if (low === 'call' || low === 'calls' || low.includes('fathom')) {
    return 'Calls';
  }
  if (low === 'slack') {
    return 'Slack';
  }
  return trimmed;
}

const idsOf = (rows: Record<string, unknown>[]): string[] => rows.map((row) => String(row.id));

/** The group a stored row stands in, null when it stands in none. */
const groupOf = (row: Record<string, unknown>) => (row.group_id ? String(row.group_id) : null);

/** SQL for the rows that stand in none of these groups. What stands in no group at all is never hidden. */
const outsideOf = (groups: readonly string[]) => `(group_id IS NULL OR group_id NOT IN (${groups.map(() => '?').join(',')}))`;

/** When a card was closed, by the time that the page shows for it: `closedAt` in the web app. */
const CLOSED_AT = `COALESCE(resolved_at, CASE status WHEN 'hidden' THEN ask_created_at ELSE updated_at END)`;
/** Which of the cards that were closed in the same moment comes first. */
const CLOSED_TOGETHER = 'status, score DESC, ask_created_at DESC, rowid';

const archived = new WeakMap<InboxCard, InboxCard>();
/** A closed card as the lists show it: a very long body is cut. The same card gives the same object. */
function archivedCard(card: InboxCard): InboxCard {
  if (card.body.length <= 4000) return card;
  const cut = archived.get(card) ?? { ...card, body: card.body.slice(0, 4000) + LIST_CUT };
  archived.set(card, cut);
  return cut;
}

/**
 * Whether `dbPath` already held an inbox's tables before this start. A database with none gets
 * `key` = `value` in kv_meta in one transaction before any other table exists, so a first start
 * that stops part way through its migrations is still known as new on the next start.
 */
export function databaseHeldTables(dbPath: string, key: string, value: string): boolean {
  if (dbPath === ':memory:') return false;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 1000;');
    const held = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number };
    if (Number(held.n) > 0) return true;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE IF NOT EXISTS kv_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      db.prepare('INSERT OR IGNORE INTO kv_meta (key, value) VALUES (?, ?)').run(key, value);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The first error says what went wrong; a failed rollback must not hide it.
      }
      throw err;
    }
    return false;
  } finally {
    db.close();
  }
}

/** An alert that is on its way about a card. */
interface PushClaim {
  readonly cardId: string;
}

/** A note to an agent about one draft: that it was sent, or, with `change`, a hash of what should change. */
export interface DraftNote {
  draftId: string;
  change: string | null;
}

/** Names the drafts at hand, as in "Look at both drafts". "Shall I draft one for Kim too?" is another question. */
const THE_DRAFTS = /\b(?:the|this|these|those|both|your|my|each|all|two|three)\s(?:[\w-]+\s){0,2}drafts?\b/i;

/** Long enough to look at the thread and at the app the message goes out from. */
const DRAFT_QUESTION_HOLD_MS = 30 * 60_000;
/** Longer than a sync takes to read T3. */
const SYNC_READS_MS = 5 * 60_000;

/** The tables whose rows stand in a group. */
const GROUPED_TABLES = ['cards', 'comms_items', 'workstreams', 't3_projects', 'tracker_items', 'preference_rules'] as const;

/** What a conversation is stored with after its ID and the time it was first seen, which never change. */
const COMMS_COLUMNS = [
  'workspace', 'channel', 'direction', 'state', 'contact', 'subject', 'preview', 'full_text', 'messages_json', 'source_file',
  'thread_id', 'thread_link', 'updated_at', 'conversation_key', 'wait_reason', 'source_message_id', 'last_inbound_at',
  'last_activity_at', 'key_at', 'event_key', 'linked_reply_json', 'ask_key', 'sent_text',
];
// Every pass lists all recent conversations, and nearly all are as they were. Those are not written again.
// A draft that comes back with its machine begins in the group it stood in.
const UPSERT_COMMS = `INSERT INTO comms_items (id, created_at, group_id, ${COMMS_COLUMNS.join(', ')})
  VALUES (?, ?, ?, ${COMMS_COLUMNS.map(() => '?').join(', ')})
  ON CONFLICT(id) DO UPDATE SET ${COMMS_COLUMNS.map((column) => `${column} = excluded.${column}`).join(', ')}
  WHERE (${COMMS_COLUMNS.map((column) => `comms_items.${column}`).join(', ')})
    IS NOT (${COMMS_COLUMNS.map((column) => `excluded.${column}`).join(', ')})`;

export interface StoredTurnReading {
  workspace: string;
  chat: string;
  state: string;
  waits: boolean;
  sinceId: string | null;
  wants: string;
  why: string;
  undone: boolean;
  readAt: string;
}

/** True when a linked-account row was closed at its source (no waitReason) and must not be reopened from old text. */
export function isSettledAtLinkedSource(item: Pick<CommsItem, 'linkedReply' | 'state' | 'waitReason'>): boolean {
  return Boolean(item.linkedReply && item.state === 'waiting' && !item.waitReason);
}

/** True when a linked-account row has an outgoing reply still in flight, unsure, or returned for editing. */
export function hasPendingOutgoingReply(item: Pick<CommsItem, 'linkedReply'> | null | undefined): boolean {
  const sent = item?.linkedReply?.outgoing;
  return Boolean(sent && sent.state !== 'sent');
}

export class Store {
  private readonly heldDrafts = new Map<string, number>();
  /** Held drafts that a newer one replaced, with their thread. They close when their time is over, also if that one is finished by then. */
  private readonly replacedDrafts = new Map<string, string>();
  readonly db: DatabaseSync;
  /** Answers to questions of T3 that set out, until T3 says what became of them. */
  readonly answers: TriedAnswers;
  /** What the picked plan read in the conversations behind the cards. */
  readonly asksRead: AskReadings;
  private txDepth = 0;
  private readonly keptCards: KeptRows<InboxCard>;
  private readonly keptComms: KeptRows<CommsItem>;
  /** Conversations written since `takeChangedComms` last ran. */
  private readonly changedComms = new Set<string>();
  /** Counts what other processes wrote to the database file. */
  private commsDataVersion: number | null = null;
  /** Hears of a card right before it gets other questions from the same text of the agent, as the rules read it now. */
  whenReadAnew: ((before: InboxCard, now: Pick<InboxCard, 'askMessageId' | 'items' | 'summary' | 'recommendedDefault'>) => void) | null = null;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(dbPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(dir, 0o700);
      } catch {
        // ignore
      }
    }
    this.db = new DatabaseSync(dbPath);
    // Let a concurrent inbox worker finish a short write before checking its receipts.
    this.db.exec('PRAGMA busy_timeout = 1000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.migrate();
    this.answers = new TriedAnswers(this.db);
    this.asksRead = new AskReadings(this.db);
    keepStatements(this.db);
    this.keptCards = new KeptRows(this.db, 'cards', (row) => this.rowToCard(row));
    this.keptComms = new KeptRows(this.db, 'comms_items', (row) => this.rowToComms(row));
    this.watchComms();
    if (dbPath !== ':memory:') {
      for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
        try {
          if (fs.existsSync(f)) fs.chmodSync(f, 0o600);
        } catch {
          // ignore
        }
      }
    }
  }

  transaction<T>(fn: () => T): T {
    const nested = this.txDepth > 0;
    const savepoint = nested ? `sp_${this.txDepth}` : null;
    this.db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
    this.txDepth++;
    try {
      const result = fn();
      this.db.exec(nested ? `RELEASE SAVEPOINT ${savepoint}` : 'COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec(
          nested ? `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}` : 'ROLLBACK'
        );
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      this.txDepth = Math.max(0, this.txDepth - 1);
    }
  }

  private runInTransaction(fn: () => void): void {
    this.transaction(fn);
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cards (
        id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        workspace TEXT NOT NULL,
        priority TEXT NOT NULL,
        base_priority TEXT NOT NULL,
        manual_priority_override INTEGER NOT NULL DEFAULT 0,
        score INTEGER NOT NULL DEFAULT 50,
        status TEXT NOT NULL DEFAULT 'open',
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        body TEXT NOT NULL,
        recommended_default TEXT,
        default_deadline_pkt TEXT,
        reversible_default INTEGER NOT NULL DEFAULT 0,
        items_json TEXT NOT NULL DEFAULT '[]',
        thread_id TEXT,
        thread_title TEXT,
        thread_link TEXT,
        source_ref TEXT,
        sender TEXT,
        channel TEXT,
        buried_turns INTEGER NOT NULL DEFAULT 0,
        ask_created_at TEXT NOT NULL,
        snoozed_until TEXT,
        resolved_at TEXT,
        resolution_note TEXT,
        applied_rule_ids_json TEXT NOT NULL DEFAULT '[]',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_cards_status_score ON cards(status, score DESC, ask_created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_cards_thread ON cards(thread_id);

      CREATE TABLE IF NOT EXISTS workstreams (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        title TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        thread_link TEXT NOT NULL,
        status TEXT NOT NULL,
        active_provider TEXT NOT NULL,
        active_model TEXT NOT NULL,
        active_options_json TEXT,
        active_run_json TEXT,
        lane TEXT NOT NULL,
        blocked_on_me_count INTEGER NOT NULL DEFAULT 0,
        waiting_on_others_count INTEGER NOT NULL DEFAULT 0,
        has_active_run INTEGER NOT NULL DEFAULT 0,
        running_workers_count INTEGER NOT NULL DEFAULT 0,
        item_count INTEGER NOT NULL DEFAULT 0,
        compaction_risk INTEGER NOT NULL DEFAULT 0,
        open_prs_json TEXT NOT NULL DEFAULT '[]',
        blocked_on_me_summary_json TEXT NOT NULL DEFAULT '[]',
        waiting_on_others_summary_json TEXT NOT NULL DEFAULT '[]',
        running_summary_json TEXT NOT NULL DEFAULT '[]',
        last_activity_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS comms_items (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        channel TEXT NOT NULL,
        direction TEXT NOT NULL,
        state TEXT NOT NULL,
        contact TEXT NOT NULL,
        subject TEXT NOT NULL,
        preview TEXT NOT NULL,
        full_text TEXT NOT NULL,
        source_file TEXT,
        thread_id TEXT,
        thread_link TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS comms_turns (
        workspace TEXT NOT NULL,
        chat TEXT NOT NULL,
        state TEXT NOT NULL,
        waits INTEGER NOT NULL,
        since_id TEXT,
        wants TEXT NOT NULL,
        why TEXT NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0,
        read_at TEXT NOT NULL,
        PRIMARY KEY (workspace, chat)
      );

      -- Waiting drafts of machines that are turned off or not in Connections, as they were in comms_items.
      CREATE TABLE IF NOT EXISTS away_drafts (
        id TEXT PRIMARY KEY,
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        item_json TEXT NOT NULL,
        away_since TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS health_checks (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        name TEXT NOT NULL,
        state TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail TEXT,
        repair_hint TEXT,
        last_checked_at TEXT NOT NULL,
        last_success_at TEXT
      );

      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        state TEXT NOT NULL,
        can_serve INTEGER NOT NULL DEFAULT 0,
        quota_exhausted INTEGER NOT NULL DEFAULT 0,
        five_hour_pct REAL,
        seven_day_pct REAL,
        five_hour_resets_at TEXT,
        seven_day_resets_at TEXT,
        runs_24h INTEGER NOT NULL DEFAULT 0,
        failed_runs_24h INTEGER NOT NULL DEFAULT 0,
        routing_order INTEGER,
        is_last_resort INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tracker_items (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        workspace TEXT NOT NULL,
        issue_key TEXT NOT NULL,
        title TEXT NOT NULL,
        state_name TEXT NOT NULL,
        state_group TEXT NOT NULL,
        priority TEXT NOT NULL,
        assignee_name TEXT,
        owner_bucket TEXT NOT NULL,
        due_date TEXT,
        is_overdue INTEGER NOT NULL DEFAULT 0,
        is_due_today INTEGER NOT NULL DEFAULT 0,
        url TEXT,
        project_name TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS preference_rules (
        id TEXT PRIMARY KEY,
        rule_type TEXT NOT NULL,
        match_field TEXT NOT NULL,
        match_value TEXT NOT NULL,
        priority_override TEXT,
        reason TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent TEXT,
        created_at TEXT NOT NULL,
        let_in_kind TEXT,
        let_in_value TEXT,
        sound INTEGER NOT NULL DEFAULT 0,
        computer TEXT
      );

      CREATE TABLE IF NOT EXISTS push_sent_log (
        dedupe_key TEXT PRIMARY KEY,
        card_id TEXT NOT NULL,
        sent_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail TEXT,
        also_targets TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS t3_projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        workspace TEXT NOT NULL,
        default_provider TEXT,
        default_model TEXT
      );

      CREATE TABLE IF NOT EXISTS dispatched_replies (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        card_id TEXT,
        message_hash TEXT NOT NULL,
        -- What the message is called in T3: reply_id when it went over the connection, T3's own ID or
        -- none when it went through the t3 command.
        message_id TEXT,
        -- The ID this app gives the reply. It names the card, the request and the words.
        reply_id TEXT,
        ask_message_id TEXT,
        client_request_id TEXT,
        resolve_on_echo INTEGER NOT NULL DEFAULT 0,
        -- The ask of a paired link that still waits after this message, such as after a question back, and
        -- when T3 wrote such a message, once T3 has shown it.
        open_ask TEXT,
        written_at TEXT,
        created_at TEXT NOT NULL,
        -- For a note about a draft: the draft, for a change request a hash of what was asked, and when
        -- the operator heard that it went out. Its reply_id names this record.
        draft_id TEXT,
        draft_change TEXT,
        draft_told_at TEXT,
        -- For a reply that closed the Inbox card of a draft, in whatever words: that draft.
        answered_draft_id TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_dispatched_replies_thread ON dispatched_replies(thread_id, created_at DESC);

      -- Messages this server wrote into a T3 thread that are not card replies: draft confirmations,
      -- revision requests, lane switches and request answers. The check before a draft is sent tells
      -- them from the operator's own words by ID, never by wording.
      CREATE TABLE IF NOT EXISTS own_t3_messages (
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (thread_id, message_id)
      );

      -- Threads of this device's T3 in which a person answered T3's own question from here, and when first and last.
      -- T3 notes an answer that its tool or its command brings as an agent's, so only this says whose it was.
      CREATE TABLE IF NOT EXISTS answered_t3_threads (
        thread_id TEXT PRIMARY KEY,
        first_at TEXT NOT NULL,
        last_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS client_request_reservations (
        request_key TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'reserved',
        created_at TEXT NOT NULL,
        owner_pid INTEGER
      );

      CREATE TABLE IF NOT EXISTS t3_confirm_receipts (
        receipt_key TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'confirmed',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- Minimal identifying records kept when old resolved T3 cards are pruned, so an ask marked
      -- Done or Hidden long ago does not reappear when its thread is touched again. Holds no text.
      CREATE TABLE IF NOT EXISTS pruned_cards (
        fingerprint TEXT PRIMARY KEY,
        card_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        thread_id TEXT,
        ask_message_id TEXT,
        ask_created_at TEXT NOT NULL,
        resolved_at TEXT,
        updated_at TEXT NOT NULL,
        resolution_note TEXT,
        reopened_at TEXT,
        body_hash TEXT NOT NULL,
        items_digest TEXT NOT NULL DEFAULT '',
        is_report INTEGER NOT NULL DEFAULT 0,
        is_read INTEGER NOT NULL DEFAULT 0,
        said TEXT,
        request_id TEXT,
        turn_item_id TEXT,
        request_type TEXT,
        questions_hash TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pruned_cards_thread ON pruned_cards(thread_id, ask_message_id);
    `);

    const prunedCols = this.db.prepare('PRAGMA table_info(pruned_cards)').all() as { name: string }[];
    for (const [col, def] of [
      ['items_digest', "TEXT NOT NULL DEFAULT ''"],
      ['turn_item_id', 'TEXT'],
      ['request_type', 'TEXT'],
      ['questions_hash', 'TEXT'],
    ] as const) {
      if (!prunedCols.some((c) => c.name === col)) {
        this.db.exec(`ALTER TABLE pruned_cards ADD COLUMN ${col} ${def}`);
      }
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pruned_cards_request ON pruned_cards(thread_id, request_id)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pruned_cards_turn_item ON pruned_cards(thread_id, turn_item_id)');

    // Backfill newer columns on existing SQLite files
    const reservationCols = this.db.prepare('PRAGMA table_info(client_request_reservations)').all();
    if (!reservationCols.some((c) => c.name === 'owner_pid')) {
      this.db.exec('ALTER TABLE client_request_reservations ADD COLUMN owner_pid INTEGER');
    }
    const receiptCols = this.db.prepare('PRAGMA table_info(t3_confirm_receipts)').all() as { name: string }[];
    if (!receiptCols.some((c) => c.name === 'status')) {
      this.db.exec(`ALTER TABLE t3_confirm_receipts ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed'`);
    }
    const wsCols = this.db.prepare('PRAGMA table_info(workstreams)').all() as { name: string }[];
    if (!wsCols.some((c) => c.name === 'has_active_run')) {
      // Older snapshots inferred running from prose. Wait for the first verified run.
      this.db.exec(`ALTER TABLE workstreams ADD COLUMN has_active_run INTEGER NOT NULL DEFAULT 0;
        UPDATE workstreams SET status = CASE WHEN waiting_on_others_count > 0 THEN 'waiting_others' ELSE 'idle' END
        WHERE status = 'running'`);
    }
    if (!wsCols.some((c) => c.name === 'active_options_json')) {
      this.db.exec('ALTER TABLE workstreams ADD COLUMN active_options_json TEXT');
    }
    if (!wsCols.some((c) => c.name === 'active_run_json')) {
      this.db.exec('ALTER TABLE workstreams ADD COLUMN active_run_json TEXT');
    }
    const cols = this.db.prepare('PRAGMA table_info(cards)').all() as { name: string }[];
    if (!cols.some((c) => c.name === 'manual_priority_override')) {
      this.db.exec('ALTER TABLE cards ADD COLUMN manual_priority_override INTEGER NOT NULL DEFAULT 0');
    }
    if (!cols.some((c) => c.name === 'due_at')) {
      this.db.exec('ALTER TABLE cards ADD COLUMN due_at TEXT');
    }
    if (!cols.some((c) => c.name === 'ask_message_id')) {
      this.db.exec('ALTER TABLE cards ADD COLUMN ask_message_id TEXT');
    }
    if (!cols.some((c) => c.name === 'reopened_at')) {
      this.db.exec('ALTER TABLE cards ADD COLUMN reopened_at TEXT');
    }
    const commsCols = this.db.prepare('PRAGMA table_info(comms_items)').all() as { name: string }[];
    for (const column of ['source_message_id', 'last_inbound_at', 'last_activity_at', 'key_at', 'event_key', 'linked_reply_json', 'ask_key', 'sent_text']) {
      if (!commsCols.some((c) => c.name === column)) {
        this.db.exec('ALTER TABLE comms_items ADD COLUMN ' + column + ' TEXT');
      }
    }
    const ruleCols = this.db.prepare('PRAGMA table_info(preference_rules)').all() as { name: string }[];
    if (!ruleCols.some((c) => c.name === 'workspace')) {
      this.db.exec('ALTER TABLE preference_rules ADD COLUMN workspace TEXT');
    }
    if (!ruleCols.some((c) => c.name === 'match_name')) {
      this.db.exec('ALTER TABLE preference_rules ADD COLUMN match_name TEXT');
      this.db.exec(`
        UPDATE preference_rules SET match_name = (
          SELECT thread_title FROM cards WHERE LOWER(thread_id) = LOWER(match_value) AND thread_title IS NOT NULL
          ORDER BY updated_at DESC LIMIT 1
        ) WHERE match_field = 'thread_id';
        UPDATE preference_rules SET workspace = (
          SELECT cards.workspace FROM cards WHERE LOWER(thread_id) = LOWER(match_value) ORDER BY updated_at DESC LIMIT 1
        ) WHERE match_field = 'thread_id' AND workspace IS NULL;
      `);
    }
    if (!commsCols.some((c) => c.name === 'messages_json')) {
      this.db.exec(`ALTER TABLE comms_items ADD COLUMN messages_json TEXT NOT NULL DEFAULT '[]'`);
    }
    if (!commsCols.some((c) => c.name === 'wait_reason')) {
      this.db.exec('ALTER TABLE comms_items ADD COLUMN wait_reason TEXT');
      // A call summary never waits on the operator, whatever an older build stored.
      this.db.exec(`
        UPDATE comms_items SET state = 'waiting' WHERE LOWER(channel) IN ('call', 'calls') AND state = 'needs_reply';
        UPDATE comms_items SET wait_reason = 'call' WHERE LOWER(channel) IN ('call', 'calls') AND state = 'waiting';
        UPDATE comms_items SET wait_reason = 'operator_replied' WHERE direction = 'waiting_external' AND state = 'waiting';
      `);
    }
    if (!commsCols.some((c) => c.name === 'conversation_key')) {
      this.db.exec('ALTER TABLE comms_items ADD COLUMN conversation_key TEXT');
      // Rows written before conversations had an identity get the key their file name implies, so
      // per-day rows of one chat collapse on the next sync. Email threads need the parsed subject
      // and stay without a key until the collector writes them again.
      const legacy = this.db
        .prepare('SELECT id, channel, source_file FROM comms_items WHERE source_file IS NOT NULL AND thread_id IS NULL')
        .all() as { id: string; channel: string; source_file: string }[];
      const setKey = this.db.prepare('UPDATE comms_items SET conversation_key = ? WHERE id = ?');
      for (const row of legacy) {
        const key = deriveStoredConversationKey(normalizeCommsChannel(row.channel), row.source_file);
        if (key) setKey.run(key, row.id);
      }
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_comms_conversation_key ON comms_items (conversation_key)');
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_comms_draft_thread ON comms_items (thread_id) WHERE direction = 'outbound_draft'");
    const trackerCols = this.db.prepare('PRAGMA table_info(tracker_items)').all() as { name: string }[];
    if (!trackerCols.some((c) => c.name === 'owner_scopes_json')) {
      // The groups an item's workspace was worked out from. Rows from older builds have none.
      this.db.exec('ALTER TABLE tracker_items ADD COLUMN owner_scopes_json TEXT');
    }
    if (!trackerCols.some((c) => c.name === 'read_account')) {
      // Which account read the item. Rows from older builds have none, and a change to one is refused
      // until the next read stores it.
      this.db.exec('ALTER TABLE tracker_items ADD COLUMN read_account TEXT');
    }
    // A stamp from before stamps were keyed held a plain hash of the key. It goes, and its item is
    // read again before a change.
    this.db.exec("UPDATE tracker_items SET read_account = NULL WHERE read_account IS NOT NULL AND read_account NOT LIKE 'v2:%'");
    const pushCols = this.db.prepare('PRAGMA table_info(push_subscriptions)').all() as { name: string }[];
    for (const column of ['let_in_kind', 'let_in_value', 'computer']) {
      if (!pushCols.some((c) => c.name === column)) this.db.exec(`ALTER TABLE push_subscriptions ADD COLUMN ${column} TEXT`);
    }
    if (!pushCols.some((c) => c.name === 'sound')) this.db.exec('ALTER TABLE push_subscriptions ADD COLUMN sound INTEGER NOT NULL DEFAULT 0');
    const subCols = this.db.prepare('PRAGMA table_info(subscriptions)').all() as { name: string }[];
    if (!subCols.some((c) => c.name === 'quota_exhausted')) {
      this.db.exec('ALTER TABLE subscriptions ADD COLUMN quota_exhausted INTEGER NOT NULL DEFAULT 0');
    }
    const drCols = this.db.prepare('PRAGMA table_info(dispatched_replies)').all() as { name: string }[];
    const replyColumns = ['message_id', 'reply_id', 'ask_message_id', 'client_request_id', 'open_ask', 'written_at', 'draft_id', 'draft_change',
      'draft_told_at', 'answered_draft_id'];
    for (const column of replyColumns) {
      if (!drCols.some((c) => c.name === column)) {
        this.db.exec(`ALTER TABLE dispatched_replies ADD COLUMN ${column} TEXT`);
      }
    }

    if (!drCols.some((c) => c.name === 'resolve_on_echo')) {
      this.db.exec('ALTER TABLE dispatched_replies ADD COLUMN resolve_on_echo INTEGER NOT NULL DEFAULT 0');
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_dispatched_replies_draft ON dispatched_replies(draft_id) WHERE draft_id IS NOT NULL');

    // The cards that an entry of Recent activity can open again, and extra target keys for hidden-group filtering.
    const auditCols = this.db.prepare('PRAGMA table_info(audit_log)').all() as { name: string }[];
    if (!auditCols.some((c) => c.name === 'also_targets')) this.db.exec('ALTER TABLE audit_log ADD COLUMN also_targets TEXT');
    if (!auditCols.some((c) => c.name === 'closed_json')) this.db.exec('ALTER TABLE audit_log ADD COLUMN closed_json TEXT');

    // The group of the Workstreams page that a row stands in. Only `contexts/grouping.ts` writes it, and for a card of
    // due tasks `due-cards.ts`.
    for (const table of GROUPED_TABLES) {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all();
      if (!columns.some((c) => c.name === 'group_id')) this.db.exec(`ALTER TABLE ${table} ADD COLUMN group_id TEXT`);
    }
    // What each snapshot reads of every row. The group stands behind the long texts of a row, and reading past those takes long.
    this.db.exec(`
      DROP INDEX IF EXISTS idx_cards_listed;
      CREATE INDEX IF NOT EXISTS idx_cards_in_lists
        ON cards(status, updated_at, resolved_at, group_id, source_ref, resolution_note, priority, score, due_at, ask_created_at, thread_id, id);
      CREATE INDEX IF NOT EXISTS idx_workstreams_thread ON workstreams(thread_id);
      CREATE INDEX IF NOT EXISTS idx_comms_listed ON comms_items(direction, state, updated_at, group_id, workspace, id);
      CREATE INDEX IF NOT EXISTS idx_audit_log_action_created ON audit_log(action, target_type, created_at DESC);
    `);

    // Normalize legacy lowercase channel labels in comms_items
    this.db.exec(`
      UPDATE comms_items SET channel = 'Email' WHERE LOWER(channel) IN ('email', 'mail');
      UPDATE comms_items SET channel = 'WhatsApp' WHERE LOWER(channel) = 'whatsapp' AND channel != 'WhatsApp';
      UPDATE comms_items SET channel = 'Missive' WHERE LOWER(channel) = 'missive' AND channel != 'Missive';
      UPDATE comms_items SET channel = 'Calls' WHERE LOWER(channel) IN ('call', 'calls') AND channel != 'Calls';
    `);

    // Outlook was once called "Outlook / Zoho Mail". Its sign-in card, and the row in Health the card is
    // made from, take the new name here, so one marked done is not taken for a new ask and opened again.
    this.db.exec(`
      UPDATE cards SET
        title = REPLACE(title, 'Outlook / Zoho Mail', 'Outlook'),
        summary = REPLACE(summary, 'Outlook / Zoho Mail', 'Outlook'),
        body = REPLACE(body, 'Outlook / Zoho Mail', 'Outlook'),
        sender = REPLACE(sender, 'Outlook / Zoho Mail', 'Outlook'),
        items_json = REPLACE(items_json, 'Outlook / Zoho Mail', 'Outlook')
      WHERE fingerprint = 'auto-health:linked:outlook-zoho';
      UPDATE health_checks SET
        name = REPLACE(name, 'Outlook / Zoho Mail', 'Outlook'),
        summary = REPLACE(summary, 'Outlook / Zoho Mail', 'Outlook')
      WHERE id = 'linked:outlook-zoho';
    `);
    this.keepDraftsToTheirWords();
  }

  /**
   * Older versions kept the lines that close the agent's message in a draft after RUNNING and FAILED. Of a very
   * long message they took what came after the part that they left out for more of the draft before it, whoever
   * that was for, and so they did with the next draft when a number or other words stood before its name. A name
   * with no words below it got those of the next one, and such a draft is none.
   */
  private keepDraftsToTheirWords(): void {
    const cut = (select: string, update: string, drop?: string) => {
      // Values with names, because Node before 24.7 refuses numbered ones. A test looks for them: older-node.test.ts.
      const write = this.db.prepare(update);
      for (const { id, text } of this.db.prepare(select).all() as { id: string; text: string }[]) {
        const own = beforeNextDraft(text);
        const start = beforeCut(own);
        const words = start === null ? withoutClosingLines(own) : asCut(withoutClosingLines(start));
        if (words && words !== text) write.run({ words, id });
        else if (!words && drop) this.db.prepare(drop).run({ id });
      }
    };
    const older = (text: string) => `(${text} GLOB '*RUNNING*' OR ${text} GLOB '*FAILED*' OR ${text} LIKE '%Needs operator%'
      OR instr(${text}, '**Draft for ') > 0 OR instr(${text}, '${CUT_MARK}') > 0)`;
    cut(`SELECT id, full_text AS text FROM comms_items WHERE direction = 'outbound_draft' AND ${older('full_text')}`,
      `UPDATE comms_items SET full_text = $words, preview = substr(rtrim(replace($words, '${CUT_MARK}', ''), char(10)), 1, 220) WHERE id = $id`,
      `UPDATE comms_items SET state = 'archived' WHERE id = $id AND state = 'pending_review'`);
    cut(`SELECT id, json_extract(metadata_json, '$.draftBody') AS text FROM cards
      WHERE metadata_json LIKE '%"draftBody":"%' AND ${older('metadata_json')}`,
      `UPDATE cards SET metadata_json = json_set(metadata_json, '$.draftBody', $words) WHERE id = $id`);
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv_meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? String(row.value) : null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO kv_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE value IS NOT excluded.value`
      )
      .run(key, value);
  }

  deleteMeta(key: string): void {
    this.db.prepare('DELETE FROM kv_meta WHERE key = ?').run(key);
  }

  close(): void {
    this.db.close();
  }

  /** Reclassify only retired IDs, including cached rows beyond the snapshot limits. */
  remapRetiredWorkspaces(config: RuntimeConfig): void {
    const ids = config.workspaces.map((ws) => ws.id);
    if (!ids.length) return;
    const retired = `workspace NOT IN (${ids.map(() => '?').join(',')})`;
    this.runInTransaction(() => {
      for (const table of ['workstreams', 't3_projects']) {
        const rows = this.db.prepare(`SELECT id, title FROM ${table} WHERE ${retired}`).all(...ids);
        const update = this.db.prepare(`UPDATE ${table} SET workspace = ? WHERE id = ?`);
        for (const row of rows) update.run(classifyWorkspace(config, String(row.title)), row.id);
      }
      // A tracker row moves by the same owner rule the collectors use. One that no workspace owns now,
      // or that an older build stored without its groups while selectors are in use, is dropped until
      // the next tracker read files it again, so it never lands in a context that does not claim it.
      const trackers = this.db.prepare(`SELECT id, source, owner_scopes_json FROM tracker_items WHERE ${retired}`).all(...ids);
      const moveTracker = this.db.prepare('UPDATE tracker_items SET workspace = ? WHERE id = ?');
      const dropTracker = this.db.prepare('DELETE FROM tracker_items WHERE id = ?');
      for (const row of trackers) {
        const source = row.source === 'plane' ? 'plane' : 'linear';
        const scoped = trackerOwners(config.workspaces, source).some((ws) => isScoped(ws, source));
        const groups = parseStoredGroups(row.owner_scopes_json) ?? (scoped ? null : []);
        const workspace = groups ? trackerItemWorkspace(config, source, groups) : null;
        if (workspace) moveTracker.run(workspace, row.id);
        else dropTracker.run(row.id);
      }

      const cards = this.db.prepare(`SELECT id, kind, status, thread_title, title, channel, metadata_json, snoozed_until FROM cards
        WHERE status IN ('open', 'snoozed') AND ${retired}`).all(...ids);
      const moveCard = this.db.prepare('UPDATE cards SET workspace = ? WHERE id = ?');
      for (const row of cards) {
        if (row.kind !== 'tracker_triage') {
          moveCard.run(classifyWorkspace(config, String(row.thread_title || row.title)), row.id);
          continue;
        }

        // It goes with its tasks. A card none of whose tasks has an owner any more is closed, not handed to another context.
        const [first] = dueTaskIds({ metadata: JSON.parse(String(row.metadata_json)) }).flatMap((id) => this.getTrackerItemById(id) ?? []);
        if (first) this.updateCardColumns(String(row.id), { workspace: first.workspace, source_ref: `tracker:${first.workspace}` });
        else this.updateCardStatus(String(row.id), 'done', { resolutionNote: 'all_due_items_cleared' });
      }

      // A rule about a thread follows the name of the thread like its cards, so it stays out with a hidden context.
      const rules = this.db.prepare(`SELECT id, match_name FROM preference_rules
        WHERE match_field = 'thread_id' AND match_name IS NOT NULL AND ${retired}`).all(...ids);
      const moveRule = this.db.prepare('UPDATE preference_rules SET workspace = ? WHERE id = ?');
      for (const row of rules) moveRule.run(classifyWorkspace(config, String(row.match_name)), row.id);

      const comms = this.db.prepare(`SELECT * FROM comms_items WHERE ${retired}`).all(...ids);
      const linked = this.db.prepare(`SELECT workspace FROM workstreams WHERE thread_id = ?
        UNION ALL SELECT workspace FROM cards WHERE thread_id = ? AND status IN ('open', 'snoozed') LIMIT 1`);
      for (const row of comms) {
        const thread = row.thread_id && linked.get(row.thread_id, row.thread_id);
        const hint = row.source_file || [row.channel, row.contact, row.subject].join(' ');
        this.moveCommsRow(row, thread ? String(thread.workspace) : classifyWorkspace(config, String(hint), 'comms'));
      }
    });
  }

  /** Files one stored conversation under another workspace. One that was settled does not come up again there. */
  private moveCommsRow(row: Record<string, unknown>, workspace: string): void {
    const item = this.rowToComms(row);
    const settled = this.getMeta(suppressionKey(item));
    if (settled !== null) this.setMeta(suppressionKey({ ...item, workspace }), settled);
    this.db.prepare('UPDATE comms_items SET workspace = ? WHERE id = ?').run(workspace, item.id);
  }

  // ---- Cards ----

  getCardByFingerprint(fingerprint: string): InboxCard | null {
    const row = this.db
      .prepare('SELECT * FROM cards WHERE fingerprint = ?')
      .get(fingerprint) as Record<string, unknown> | undefined;
    return row ? this.rowToCard(row) : null;
  }

  getCardById(id: string): InboxCard | null {
    const row = this.db
      .prepare('SELECT * FROM cards WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToCard(row) : null;
  }

  /** The card that still waits for the answer to what a message asks, or null. */
  getWaitingCard(threadId: string, messageId: string): InboxCard | null {
    const card = this.getCardByAsk(threadId, messageId);
    return card?.status === 'open' || card?.status === 'snoozed' ? card : null;
  }

  /**
   * The card filed for one ask of a T3 thread, whichever reader filed it: the message or the request the
   * ask came from names it. Of several, the one that still waits, and then the newest.
   */
  getCardByAsk(threadId: string, askId: string): InboxCard | null {
    const row = this.db
      .prepare(
        `SELECT * FROM cards WHERE thread_id = ? AND (ask_message_id = ?
             OR json_extract(metadata_json, '$.environment.askId') = ?
             OR json_extract(metadata_json, '$.t3RuntimeRequest.requestId') = ?
             OR json_extract(metadata_json, '$.t3RuntimeRequest.turnItemId') = ?)
           ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'snoozed' THEN 1 WHEN 'hidden' THEN 2 ELSE 3 END, updated_at DESC LIMIT 1`
      )
      .get(threadId, askId, askId, askId, askId) as Record<string, unknown> | undefined;
    return row ? this.rowToCard(row) : null;
  }

  /**
   * Every card that waits, and those that were closed last.
   * Hidden groups are left out in SQL, ahead of the cap, so they never use up visible rows.
   * Host alerts are kept whatever group they are filed under. Which group a card is in never
   * decides its place, so the order says what comes first of the same moment.
   */
  listSnapshotCards(resolvedLimit = 60, hiddenGroups: readonly string[] = [], includeFlow = true): InboxCard[] {
    // Keep the list query on its covering index. Only Flow fingerprints need the extra lookup.
    const flow = "SELECT id FROM cards WHERE fingerprint GLOB 'flow:*'";
    const shown = `(${outsideOf(hiddenGroups)} OR source_ref LIKE 'health:%')` + (includeFlow ? '' : ` AND id NOT IN (${flow})`);
    const gone = includeFlow ? ` AND id NOT IN (${flow} AND json_extract(metadata_json, '$.flowGone') IS 1)` : '';
    const active = this.db
      .prepare(
        `SELECT id FROM cards
         WHERE status IN ('open', 'snoozed') AND ${shown}
         ORDER BY
           CASE status WHEN 'open' THEN 0 ELSE 1 END,
           CASE priority WHEN 'urgent' THEN 0 ELSE 1 END,
           COALESCE(due_at, '9999-12-31T23:59:59Z') ASC,
           ask_created_at ASC,
           id ASC`
      )
      .all(...hiddenGroups);
    const resolved = this.db
      .prepare(
        `SELECT id FROM cards
         WHERE status IN ('done', 'hidden') AND ${shown}${gone}
         ORDER BY ${CLOSED_AT} DESC, ${CLOSED_TOGETHER} LIMIT ?`
      )
      .all(...hiddenGroups, resolvedLimit);
    return [
      ...this.keptCards.list(idsOf(active)),
      ...this.keptCards.list(idsOf(resolved)).map(archivedCard),
    ];
  }

  /** Those of these cards that are there, as a snapshot has them, however long ago they closed. */
  listCardsForPage(ids: readonly string[]): InboxCard[] {
    return ids.flatMap((id) => {
      const card = this.getCardById(id);
      return card && !card.metadata.flowGone ? [card.status === 'open' || card.status === 'snoozed' ? card : archivedCard(card)] : [];
    });
  }

  /** The newest asks of these threads that a plan closed (by words or reading), also outside the 60-card cap or hidden groups. */
  listPlanClosedAsks(threadIds: readonly string[], limit = 10): InboxCard[] {
    if (!threadIds.length) return [];
    const placeholders = threadIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT id FROM cards
         WHERE status = 'done'
           AND thread_id IN (${placeholders})
           AND (json_extract(metadata_json, '$.closedByWords') IS NOT NULL
             OR json_extract(metadata_json, '$.closedByReading') IS NOT NULL)
         ORDER BY ${CLOSED_AT} DESC, ask_created_at DESC, id DESC
         LIMIT ?`
      )
      .all(...threadIds, limit) as { id: string }[];
    return this.keptCards.list(idsOf(rows));
  }

  /**
   * Deletes the cards that were closed long ago. The card of a connected account's item stays until the
   * item has been missing for as long, as the next read that lists it would file it anew. A list that
   * comes in parts says only that a message no longer waits. Just its first read with another connection
   * says of the others that they are missing.
   */
  pruneOldResolvedCards(retentionDays = 30): number {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000).toISOString();
    const eligible = `status IN ('done', 'hidden') AND updated_at < :cutoff AND (kind != 'linked_item'
      OR json_extract(metadata_json, '$.linkedMissingSince') < :cutoff
      OR (json_extract(metadata_json, '$.linkedMissingSince') IS NULL
        AND EXISTS (SELECT 1 FROM comms_items WHERE comms_items.id = cards.fingerprint AND state != 'needs_reply')))`;
    const deleted = this.transaction(() => {
      // Remember just enough of pruned T3 cards (IDs, timestamps, fixed reason codes, and hashes of
      // the body, shown questions, and runtime questions, never card text, items, or notes) so an old
      // closed ask stays closed if its thread wakes up.
      const toRemember = this.db
        .prepare(
          `SELECT id, fingerprint, kind, status, thread_id, ask_message_id, ask_created_at, resolved_at, updated_at,
                  resolution_note, reopened_at, body, items_json, metadata_json,
                  CASE WHEN status = 'done' AND instr(metadata_json, '"closedByWords"') > 0
                    THEN json_extract(metadata_json, '$.closedByWords.said') END AS said,
                  status = 'done' AND instr(metadata_json, '"closedByReading"') > 0 AS is_read,
                  instr(metadata_json, '"reportedAt"') > 0 AS is_report
           FROM cards
           WHERE ${eligible}
             AND COALESCE(thread_id, '') != ''
             AND kind NOT IN ('linked_item', 'connector_alert', 'tracker_triage')
             AND NOT (status = 'hidden' AND COALESCE(resolution_note, '') = 'suppressed_by_rule')
             AND NOT (status = 'done' AND COALESCE(resolution_note, '') IN ('settled_in_t3', 't3_request_removed', 't3_request_archived'))
             AND NOT (status = 'done' AND COALESCE(resolution_note, '') IN ('superseded_duplicate', 'no_operator_action_needed')
               AND instr(metadata_json, '"closedByReading"') = 0)
             AND (instr(metadata_json, '"closedByThread"') = 0
               OR NOT (status = 'done' AND json_extract(metadata_json, '$.closedByThread.note') IS resolution_note))`
        )
        .all({ cutoff }) as Record<string, unknown>[];
      if (toRemember.length > 0) {
        const remember = this.db.prepare(
          `INSERT OR REPLACE INTO pruned_cards (
             fingerprint, card_id, kind, status, thread_id, ask_message_id, ask_created_at, resolved_at,
             updated_at, resolution_note, reopened_at, body_hash, items_digest, is_report, is_read, said,
             request_id, turn_item_id, request_type, questions_hash
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of toRemember) {
          let metadata: Record<string, unknown> = {};
          try {
            metadata = JSON.parse(String(r.metadata_json ?? '{}')) as Record<string, unknown>;
          } catch {
            // ignore malformed metadata
          }
          let items: NeedsOperatorItem[] = [];
          try {
            const parsed = JSON.parse(String(r.items_json ?? '[]'));
            if (Array.isArray(parsed)) items = parsed as NeedsOperatorItem[];
          } catch {
            // ignore malformed items
          }
          const req = requestIdentityOf({ metadata });
          const body = String(r.body ?? '');
          const envAskAt = req.isRequest ? linkedSource({ metadata })?.askAt : undefined;
          const storedAskAt = String(r.ask_created_at);
          const askCreatedAt =
            envAskAt && Number.isFinite(Date.parse(envAskAt)) &&
            (!Number.isFinite(Date.parse(storedAskAt)) || Date.parse(envAskAt) > Date.parse(storedAskAt))
              ? envAskAt
              : storedAskAt;
          const resolvedAt = r.resolved_at ? String(r.resolved_at) : String(r.updated_at);
          remember.run(
            String(r.fingerprint),
            String(r.id),
            String(r.kind),
            String(r.status),
            r.thread_id ? String(r.thread_id) : null,
            r.ask_message_id ? String(r.ask_message_id) : null,
            askCreatedAt,
            resolvedAt,
            String(r.updated_at),
            keepPrunedNote(r.resolution_note),
            r.reopened_at ? String(r.reopened_at) : null,
            askTextHash({ body, metadata }),
            itemsDigestOf(items),
            r.is_report ? 1 : 0,
            r.is_read ? 1 : 0,
            r.said ? String(r.said) : null,
            req.requestId,
            req.turnItemId,
            req.type,
            req.questionsHash
          );
        }
      }
      const res = this.db.prepare(`DELETE FROM cards WHERE ${eligible}`).run({ cutoff });
      return Number(res.changes);
    });
    this.answers.prune(retentionDays);
    this.asksRead.prune(retentionDays);
    // The thread history remains pageable after card archival. Keep its attribution receipts.
    return deleted;
  }

  hasOtherOpenAsk(threadId: string, cardId: string): boolean {
    return Boolean(this.db.prepare(
      "SELECT 1 FROM cards WHERE thread_id = ? AND id != ? AND status = 'open' LIMIT 1"
    ).get(threadId, cardId));
  }

  listOtherOpenAskSummaries(threadId: string, cardId: string): string[] {
    const rows = this.db.prepare(
      "SELECT summary, title, items_json FROM cards WHERE thread_id = ? AND id != ? AND status = 'open'"
    ).all(threadId, cardId) as Array<{ summary: string; title: string; items_json: string }>;
    return rows.flatMap((row) => [(row.summary || row.title || '').trim(), ...asksIn(row.items_json)].filter(Boolean));
  }

  /**
   * What the agent of a card asked after it and still waits for, or did when the person wrote, the last of it first. What it asked
   * in passing takes nothing from a question that it had stopped for.
   */
  asksAfter({ id, threadId, askCreatedAt, metadata }: Pick<InboxCard, 'id' | 'threadId' | 'askCreatedAt' | 'metadata'>, writtenAt: string): string[] {
    const isInPassing = metadata.closingState === 'RUNNING' || metadata.closingState === 'DONE';
    const rows = this.db.prepare(
      `SELECT summary, title, items_json, status, coalesce(json_extract(metadata_json, '$.reportedAt'), ask_created_at) AS asked_at, resolved_at FROM cards
       WHERE thread_id = ? AND id != ? AND json_extract(metadata_json, '$.t3RuntimeRequest') IS NULL
         ${isInPassing ? '' : "AND coalesce(json_extract(metadata_json, '$.closingState'), '') NOT IN ('RUNNING', 'DONE')"}
       ORDER BY asked_at DESC LIMIT 20`
    ).all(threadId, id) as { summary: string; title: string; items_json: string; status: string; asked_at: string; resolved_at: string | null }[];
    const [from, to] = [Date.parse(typeof metadata.reportedAt === 'string' ? metadata.reportedAt : askCreatedAt), Date.parse(writtenAt)];
    return rows.filter((row) => {
      const at = Date.parse(row.asked_at);
      return at > from && at <= to && (row.status === 'open' || row.status === 'snoozed' || Date.parse(row.resolved_at ?? '') >= to);
    }).map((row) => asksIn(row.items_json).join(' / ') || (row.summary || row.title || '').trim()).filter(Boolean);
  }

  hasWaitingNativePrompt(threadId: string): boolean {
    return Boolean(this.db.prepare(
      `SELECT 1 FROM cards WHERE thread_id = ? AND status IN ('open', 'snoozed', 'hidden')
         AND COALESCE(json_extract(metadata_json, '$.t3RuntimeRequest.type'),
                      json_extract(metadata_json, '$.t3RuntimeRequest.kind')) = 'user_input_request'
       LIMIT 1`
    ).get(threadId));
  }

  // The route holds its in-memory lock. Check a different worker's liveness
  // before reclaiming its reservation, then compare the owner in the same write.
  // After a restart of the computer another program may have the worker's number,
  // so 'repeatable' does not ask: its receiver does the same request only once.
  reserveClientRequest(key: string, retry?: 'interrupted' | 'uncertain' | 'draft' | 'repeatable'): boolean {
    const owner = retry ? this.db.prepare(
      "SELECT owner_pid FROM client_request_reservations WHERE request_key = ? AND status = 'in_flight'"
    ).get(key)?.owner_pid ?? null : null;
    if (owner !== null && owner !== process.pid && retry !== 'repeatable') {
      if (typeof owner !== 'number' || owner <= 0) return false;
      try {
        process.kill(owner, 0); // Existence check only. No signal is sent.
        return false;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') return false;
      }
    }
    // Legacy 'reserved' rows also represent successful sends. Only matching
    // uncertain draft receipts can prove one of those rows is retryable.
    const result = this.db.prepare(
      `INSERT INTO client_request_reservations (request_key, status, created_at, owner_pid)
       VALUES (@key, 'in_flight', @now, @pid) ON CONFLICT(request_key) DO UPDATE
       SET status = 'in_flight', created_at = excluded.created_at, owner_pid = excluded.owner_pid
       WHERE (@retry IS NOT NULL AND status = 'in_flight' AND owner_pid IS @owner)
          OR (@retry IN ('uncertain', 'draft', 'repeatable') AND status = 'uncertain')
          OR (@retry = 'draft' AND status = 'reserved')`
    ).run({ key, now: new Date().toISOString(), pid: process.pid, owner, retry: retry ?? null });
    return result.changes === 1;
  }

  finishClientRequest(key: string, status: 'confirmed' | 'uncertain'): void {
    this.db.prepare(
      `UPDATE client_request_reservations SET status = ?, owner_pid = NULL
       WHERE request_key = ? AND status = 'in_flight' AND owner_pid = ?`
    ).run(status, key, process.pid);
  }

  /** Whether the request with this key went out and the client was told so. */
  isClientRequestConfirmed(key: string): boolean {
    return this.db.prepare("SELECT 1 FROM client_request_reservations WHERE request_key = ? AND status = 'confirmed'")
      .get(key) !== undefined;
  }

  /** Whether anything is on record of the request with this key: it is on its way, went out, or may have. */
  hasClientRequest(key: string): boolean {
    return this.db.prepare('SELECT 1 FROM client_request_reservations WHERE request_key = ?').get(key) !== undefined;
  }

  releaseClientRequest(key: string): void {
    this.db.prepare(
      "DELETE FROM client_request_reservations WHERE request_key = ? AND status = 'in_flight' AND owner_pid = ?"
    ).run(key, process.pid);
  }

  recordDispatchedReply(
    threadId: string,
    cardId: string | null,
    messageHash: string,
    dispatchedAt: string = new Date().toISOString(),
    messageId: string | null = null,
    askMessageId: string | null = null,
    clientRequestId: string | null = null,
    replyId: string | null = null,
    note?: DraftNote
  ): string {
    const id = `dr_${crypto.randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        `INSERT INTO dispatched_replies (id, thread_id, card_id, message_hash, message_id, created_at, ask_message_id, client_request_id,
           reply_id, draft_id, draft_change)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, threadId, cardId, messageHash, messageId, dispatchedAt, askMessageId, clientRequestId, replyId,
        note?.draftId ?? null, note?.change ?? null);
    return id;
  }

  /**
   * Another try of a reply is about to go out. `messageId` says which way, as it does on the first.
   * `messageHash` is for a try with other words than the one before it.
   */
  repeatDispatchedReply(id: string, replyId: string, messageId: string | null, messageHash: string | null = null): void {
    this.db.prepare('UPDATE dispatched_replies SET reply_id = ?, message_id = ?, message_hash = COALESCE(?, message_hash) WHERE id = ?')
      .run(replyId, messageId, messageHash, id);
  }

  /** The notes sent or tried about a draft, newest first. */
  draftNotes({ draftId, change }: DraftNote): {
    id: string; messageId: string | null; replyId: string | null; messageHash: string; createdAt: string;
    /** When the operator heard that the note went out. Null: what became of it is not known. */
    toldAt: string | null;
  }[] {
    return this.db.prepare(
      `SELECT id, message_id AS messageId, reply_id AS replyId, message_hash AS messageHash, created_at AS createdAt,
         draft_told_at AS toldAt
       FROM dispatched_replies WHERE draft_id = ? AND draft_change IS ? ORDER BY created_at DESC, rowid DESC`
    ).all(draftId, change) as ReturnType<Store['draftNotes']>;
  }

  /** T3 has this note, and the operator hears so now. */
  finishDraftNote(id: string, messageId: string | null): void {
    this.db.prepare('UPDATE dispatched_replies SET message_id = COALESCE(?, message_id), draft_told_at = ? WHERE id = ?')
      .run(messageId, new Date().toISOString(), id);
  }

  /**
   * The operator was asked whether to go on with this draft, their note about it did not go out, or they
   * took back their answer to it. Until they had time to answer, a sync leaves the draft and its card alone.
   * With `forMs` it does so for at least that long.
   */
  holdDraft(draftId: string, forMs = DRAFT_QUESTION_HOLD_MS): void {
    for (const [id, until] of this.heldDrafts) if (until <= Date.now()) this.heldDrafts.delete(id);
    this.heldDrafts.set(draftId, Math.max(this.heldDrafts.get(draftId) ?? 0, Date.now() + forMs));
  }

  releaseDraft(draftId: string): void {
    this.heldDrafts.delete(draftId);
  }

  isDraftHeld(draftId: unknown): boolean {
    return typeof draftId === 'string' && (this.heldDrafts.get(draftId) ?? 0) > Date.now();
  }

  private cardDraftIds(
    card: Pick<InboxCard, 'kind' | 'metadata'> & Partial<Pick<InboxCard, 'threadId' | 'askMessageId' | 'askCreatedAt' | 'items'>>,
    { onlyUnansweredBrought = false }: { onlyUnansweredBrought?: boolean } = {}
  ): string[] {
    // Only outbound_draft cards own metadata draft IDs; other cards (e.g. failed_run, decision)
    // move or hold only drafts explicitly linked by an unanswered plan reading.
    const linked = new Set<string>(card.kind === 'outbound_draft' ? draftIdsOf(card.metadata) : []);
    const items = allItems({ items: card.items ?? [], askMessageId: card.askMessageId, metadata: card.metadata });
    if (items.length) {
      const progress = onlyUnansweredBrought
        ? extractDecisionProgress({ askMessageId: card.askMessageId ?? null, items: card.items ?? [], metadata: card.metadata })
        : null;
      let drafts: CommsItem[] | null = null;
      for (let i = 0; i < items.length; i += 1) {
        if (progress?.items[i]) continue;
        for (const brought of items[i]?.reading?.brings ?? []) {
          if (brought.what !== 'message') continue;
          if (brought.draftId) {
            linked.add(brought.draftId);
          } else if (card.threadId) {
            drafts ??= this.threadDrafts(card.threadId);
            const found = findDraftForMessage(
              { threadId: card.threadId, askMessageId: card.askMessageId, askCreatedAt: card.askCreatedAt },
              brought,
              drafts
            );
            if (found) linked.add(found.id);
          }
        }
      }
    }
    return [...linked];
  }

  /** Whether one of the drafts that a card shows is held. */
  holdsDraftOf(
    card: Pick<InboxCard, 'kind' | 'metadata'> & Partial<Pick<InboxCard, 'threadId' | 'askMessageId' | 'askCreatedAt' | 'items'>>
  ): boolean {
    if (this.heldDrafts.size === 0) return false;
    return this.cardDraftIds(card).some((id) => this.isDraftHeld(id));
  }

  /** The same for every draft that a card shows: a reply on the card is about them all. */
  holdDraftsOf(
    card: Pick<InboxCard, 'kind' | 'metadata'> & Partial<Pick<InboxCard, 'threadId' | 'askMessageId' | 'askCreatedAt' | 'items'>>,
    forMs?: number
  ): void {
    for (const id of this.cardDraftIds(card)) this.holdDraft(id, forMs);
  }

  releaseDraftsOf(
    card: Pick<InboxCard, 'kind' | 'metadata'> & Partial<Pick<InboxCard, 'threadId' | 'askMessageId' | 'askCreatedAt' | 'items'>>
  ): void {
    for (const id of this.cardDraftIds(card)) this.releaseDraft(id);
  }

  /** Whether this draft is currently tucked away for a paired machine that is turned off. */
  isDraftAway(draftId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM away_drafts WHERE id = ?').get(draftId));
  }

  /**
   * Notes, before a reply goes out, the ask that still waits after it, or none. To T3 every reply is a
   * person's message, so a paired link would otherwise take a question back for the answer.
   */
  leavesAskOpen(id: string, askId: string | null): void {
    this.db.prepare('UPDATE dispatched_replies SET open_ask = ? WHERE id = ?').run(askId, id);
  }

  /** The same for a reply that T3 has, once it is known whether it settled its ask. One that Dusk did not send is not noted. */
  replyLeavesOpen(threadId: string, messageId: string, askId: string | null): void {
    this.db.prepare('UPDATE dispatched_replies SET open_ask = ? WHERE thread_id = ? AND message_id = ?').run(askId, threadId, messageId);
  }

  /** The reply that T3 has under this ID: which card it answered, what that asked then, and when it went out. */
  replyByMessage(threadId: string, messageId: string): { cardId: string | null; askMessageId: string | null; sentAt: string } | null {
    return (this.db.prepare(
      `SELECT card_id AS cardId, ask_message_id AS askMessageId, created_at AS sentAt FROM dispatched_replies
       WHERE thread_id = ? AND message_id = ? ORDER BY rowid DESC LIMIT 1`
    ).get(threadId, messageId) ?? null) as ReturnType<Store['replyByMessage']>;
  }

  /** Whether this ask had replies from here, and each of them left it open. */
  everyReplyLeftOpen(threadId: string, askId: string): boolean {
    const row = this.db.prepare(
      'SELECT COUNT(*) AS n, COUNT(open_ask) AS open FROM dispatched_replies WHERE thread_id = ? AND ask_message_id = ?'
    ).get(threadId, askId) as { n: number; open: number };
    return row.n > 0 && row.n === row.open;
  }

  /** The replies on a thread that left their ask open, by their ID in T3, each with that ask. */
  repliesLeavingAskOpen(threadId: string): { id: string; askId: string; writtenAt: string | null }[] {
    return this.db.prepare(
      `SELECT message_id AS id, open_ask AS askId, written_at AS writtenAt FROM dispatched_replies
       WHERE thread_id = ? AND open_ask IS NOT NULL AND message_id IS NOT NULL ORDER BY rowid`
    ).all(threadId) as { id: string; askId: string; writtenAt: string | null }[];
  }

  /**
   * The replies on a thread since then that do not answer what this card asks now, by their ID in T3: they
   * went to another card, or out before a person opened this one again.
   */
  repliesNotFor(cardId: string, threadId: string, since: string): { id: string; writtenAt: string | null }[] {
    return this.db.prepare(
      `SELECT message_id AS id, written_at AS writtenAt FROM dispatched_replies
       WHERE thread_id = ? AND created_at >= ? AND message_id IS NOT NULL
         AND (card_id != ? OR created_at < (SELECT reopened_at FROM cards WHERE id = card_id)) ORDER BY rowid`
    ).all(threadId, since, cardId) as { id: string; writtenAt: string | null }[];
  }

  /** Every reply on a thread by its ID in T3, with the message whose ask it is for. */
  repliesSentTo(threadId: string): Map<string, string | null> {
    return new Map((this.db.prepare(
      'SELECT message_id AS id, ask_message_id AS askId FROM dispatched_replies WHERE thread_id = ? AND message_id IS NOT NULL'
    ).all(threadId) as { id: string; askId: string | null }[]).map(({ id, askId }) => [id, askId]));
  }

  /** The replies on a thread that T3 has not shown yet, by their ID there. */
  repliesNotShown(threadId: string): string[] {
    return (this.db.prepare(
      'SELECT message_id AS id FROM dispatched_replies WHERE thread_id = ? AND message_id IS NOT NULL AND written_at IS NULL'
    ).all(threadId) as { id: string }[]).map((row) => row.id);
  }

  /** Whether a reply went out since then to a thread that goes by any of these IDs, as far as nobody heard that it did not. */
  repliedSince(threadIds: readonly string[], since: string): boolean {
    const last = this.db.prepare('SELECT MAX(created_at) AS at FROM dispatched_replies WHERE thread_id = ?');
    return threadIds.some((id) => ((last.get(id) as { at: string | null }).at ?? '') >= since);
  }

  /** Notes when T3 wrote one of them. */
  noteReplyWritten(messageId: string, writtenAt: string): void {
    this.db.prepare('UPDATE dispatched_replies SET written_at = ? WHERE message_id = ?').run(writtenAt, messageId);
  }

  /**
   * How many answers in a person's own words or choices an ask had. A default and a confirmed draft name their own request, by the ID of
   * the reply as it was before it named its ask. Both begin alike.
   */
  repliesInOwnWords(cardId: string, askMessageId: string | null): number {
    const row = this.db.prepare(
      `SELECT COUNT(*) AS n FROM dispatched_replies
       WHERE card_id = ? AND ask_message_id IS ? AND substr(client_request_id, 1, 19) IS NOT substr(reply_id, 1, 19)`
    ).get(cardId, askMessageId) as { n: number };
    return row.n;
  }

  /**
   * The reply on this card that went out at `sentAt` answered the draft the card showed then. That is kept
   * with the reply, because the card can show another draft by now, or later.
   */
  answerDraft(draftId: string, cardId: string, sentAt: string): void {
    this.db.prepare('UPDATE dispatched_replies SET answered_draft_id = ? WHERE card_id = ? AND created_at = ?')
      .run(draftId, cardId, sentAt);
    this.releaseDraft(draftId);
  }

  /** Whether this draft was confirmed or archived in Comms. One that has no row there still waits. */
  isDraftClosed(draftId: unknown): boolean {
    return typeof draftId === 'string' &&
      this.db.prepare("SELECT 1 FROM comms_items WHERE id = ? AND state != 'pending_review'").get(draftId) !== undefined;
  }

  private isDraftWaiting(draftId: string): boolean {
    return this.db.prepare("SELECT 1 FROM comms_items WHERE id = ? AND state = 'pending_review'").get(draftId) !== undefined;
  }

  /** Records a message this server wrote into a T3 thread outside a card reply. */
  recordOwnT3Message(threadId: string, messageId: string | null): void {
    if (!messageId) return;
    this.db.prepare('INSERT OR IGNORE INTO own_t3_messages (thread_id, message_id, created_at) VALUES (?, ?, ?)')
      .run(threadId, messageId, new Date().toISOString());
  }

  /** A person sent T3 an answer to its own question in this thread from here. */
  noteAnsweredThread(threadId: string, answeredAt: string): void {
    this.db.prepare(`INSERT INTO answered_t3_threads (thread_id, first_at, last_at) VALUES (?, ?, ?)
      ON CONFLICT (thread_id) DO UPDATE SET last_at = excluded.last_at`).run(threadId, answeredAt, answeredAt);
  }

  /** The threads of this device's T3 in which a person did that, the last one first, each with its first time. */
  answeredThreads(): Map<string, string> {
    const rows = this.db.prepare('SELECT thread_id, first_at FROM answered_t3_threads ORDER BY last_at DESC')
      .all() as { thread_id: string; first_at: string }[];
    return new Map(rows.map((row) => [row.thread_id, row.first_at]));
  }

  /** The IDs of every message this server is known to have written into a thread, newest first. */
  ownT3MessageIds(threadId: string): string[] {
    const rows = this.db.prepare(
      `SELECT message_id, created_at FROM own_t3_messages WHERE thread_id = ?
       UNION SELECT COALESCE(message_id, reply_id), created_at FROM dispatched_replies
         WHERE thread_id = ? AND COALESCE(message_id, reply_id) IS NOT NULL
       ORDER BY created_at DESC`
    ).all(threadId, threadId) as { message_id: string }[];
    return [...new Set(rows.map((r) => r.message_id))];
  }

  /** The newest try of the reply that a browser gave this ID. */
  getDispatchedReply(cardId: string, clientRequestId: string): {
    id: string; threadId: string; messageId: string | null; replyId: string | null; askMessageId: string | null; sentAt: string;
  } | null {
    return (this.db.prepare(
      `SELECT id, thread_id AS threadId, message_id AS messageId, reply_id AS replyId, ask_message_id AS askMessageId, created_at AS sentAt
       FROM dispatched_replies WHERE card_id = ? AND client_request_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`
    ).get(cardId, clientRequestId) ?? null) as ReturnType<Store['getDispatchedReply']>;
  }

  finalizeDispatchedReply(id: string, messageId: string | null, resolveOnEcho = false): void {
    // A reply that went out under an ID of our own keeps it, whatever became of the try.
    this.db.prepare('UPDATE dispatched_replies SET message_id = COALESCE(?, message_id), resolve_on_echo = ? WHERE id = ?')
      .run(messageId, resolveOnEcho ? 1 : 0, id);
  }

  /** A timed-out CLI can still deliver. Consume that evidence once, only for its original ask. */
  resolveDispatchedReply(id: string): void {
    this.runInTransaction(() => {
      const row = this.db.prepare(
        `UPDATE dispatched_replies SET resolve_on_echo = 0 WHERE id = ? AND resolve_on_echo = 1
         RETURNING card_id, thread_id, ask_message_id, created_at`
      ).get(id) as { card_id: string; thread_id: string; ask_message_id: string | null; created_at: string } | undefined;
      if (!row?.card_id || !row.ask_message_id) return;
      const card = this.getCardById(row.card_id);
      if (card?.status === 'open' && card.threadId === row.thread_id && !isBeforeReopening(row.created_at, card.reopenedAt) &&
          card.askMessageId === row.ask_message_id && !card.metadata.t3RuntimeRequest) {
        this.updateCardStatus(card.id, 'done', { resolutionNote: 'answered_in_t3', resolvedAt: row.created_at });
      }
    });
  }

  deleteDispatchedReply(id: string): void {
    this.db.prepare(`DELETE FROM dispatched_replies WHERE id = ?`).run(id);
  }

  /**
   * The replies of the last days. While a draft still waits in a thread, also every note and answer about
   * its other drafts: what the DONE after them closes does not change with time.
   */
  getRecentDispatchedReplies(
    days: number | null = 14, threadId?: string
  ): Map<string, (DispatchedReplyRecord & { id: string })[]> {
    const cutoff = days === null ? '' : new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, card_id, ask_message_id, client_request_id, resolve_on_echo, message_hash, message_id, reply_id, created_at, draft_id, draft_told_at, answered_draft_id
         FROM dispatched_replies WHERE (created_at >= ? OR (COALESCE(draft_id, answered_draft_id) IS NOT NULL AND thread_id IN (
           SELECT thread_id FROM comms_items WHERE state = 'pending_review' AND thread_id IS NOT NULL)))
           ${threadId ? 'AND thread_id = ?' : ''}
         ORDER BY created_at ASC, id ASC`
      )
      .all(...(threadId ? [cutoff, threadId] : [cutoff])) as {
      id: string;
      thread_id: string;
      card_id: string | null;
      ask_message_id: string | null;
      client_request_id: string | null;
      resolve_on_echo: number;
      message_hash: string;
      message_id: string | null;
      reply_id: string | null;
      created_at: string;
      draft_id: string | null;
      draft_told_at: string | null;
      answered_draft_id: string | null;
    }[];
    const map = new Map<string, (DispatchedReplyRecord & { id: string })[]>();
    for (const r of rows) {
      const ts = Date.parse(r.created_at);
      if (!Number.isFinite(ts)) continue;
      const list = map.get(r.thread_id) ?? [];
      list.push({
        id: String(r.id),
        cardId: r.card_id,
        askMessageId: r.ask_message_id,
        clientRequestId: r.client_request_id,
        resolveOnEcho: Boolean(r.resolve_on_echo),
        messageHash: r.message_hash,
        messageId: r.message_id ? String(r.message_id) : null,
        replyId: r.reply_id,
        createdAtMs: ts,
        draftId: r.draft_id,
        noteTold: r.draft_told_at !== null,
        answeredDraftId: r.answered_draft_id,
      });
      map.set(r.thread_id, list);
    }
    return map;
  }

  /** What an agent asks in passing is left out. There a rule of its own says which line asks nothing. */
  resolveNoOpOpenT3Cards(isNoOp: (summary: string) => boolean): number {
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, summary FROM cards WHERE thread_id IS NOT NULL AND kind NOT IN ('failed_run', 'auth_grant', 'outbound_draft')
          AND status = 'open' AND reopened_at IS NULL AND json_type(metadata_json, '$.t3RuntimeRequest') IS NULL
          AND COALESCE(json_extract(metadata_json, '$.closingState'), '') NOT IN ('RUNNING', 'DONE')`
      )
      .all() as { id: string; summary: string }[];
    let cleared = 0;
    for (const row of rows) {
      if (isNoOp(row.summary)) {
        this.db
          .prepare(
            `UPDATE cards SET status = 'done', resolved_at = ?, resolution_note = 'no_operator_action_needed', updated_at = ? WHERE id = ?`
          )
          .run(now, now, row.id);
        cleared++;
      }
    }
    return cleared;
  }

  /** Fingerprints of the open cards that start with `prefix`, such as every card of one linked account. */
  listOpenFingerprints(prefix: string): string[] {
    const rows = this.db
      .prepare("SELECT fingerprint FROM cards WHERE status = 'open' AND substr(fingerprint, 1, ?) = ?")
      .all(prefix.length, prefix) as { fingerprint: string }[];
    return rows.map((row) => row.fingerprint);
  }

  /**
   * Cards in the order the inbox shows them. The ones still waiting are read on every pass, so they
   * come from the rows kept in memory, which nobody changes in place.
   */
  listCards(status?: CardStatus): InboxCard[] {
    if (status && status !== 'done') {
      const rows = this.db.prepare(
        status === 'hidden'
          ? `SELECT id FROM cards WHERE status = ? ORDER BY updated_at DESC, ask_created_at DESC, ${CLOSED_TOGETHER}`
          : `SELECT id FROM cards WHERE status = ?
             ORDER BY
               CASE priority WHEN 'urgent' THEN 0 ELSE 1 END,
               COALESCE(due_at, '9999-12-31T23:59:59Z') ASC,
               ask_created_at ASC,
               id ASC`
      ).all(status);
      return this.keptCards.list(idsOf(rows));
    }
    const rows = status
      ? this.db.prepare(`SELECT * FROM cards WHERE status = ? ORDER BY updated_at DESC, ask_created_at DESC, ${CLOSED_TOGETHER}`).all(status)
      : this.db.prepare(
          `SELECT * FROM cards
           ORDER BY
             CASE status WHEN 'open' THEN 0 WHEN 'snoozed' THEN 1 WHEN 'done' THEN 2 ELSE 3 END,
             CASE priority WHEN 'urgent' THEN 0 ELSE 1 END,
             COALESCE(due_at, '9999-12-31T23:59:59Z') ASC,
             ask_created_at ASC,
             id ASC`
        ).all();
    return rows.map((r) => this.rowToCard(r));
  }

  /** The cards of a thread that wait, on the list or in Later, or all of them, also those that were closed. */
  listThreadCards(threadId: string, which: 'waiting' | 'all' = 'all'): InboxCard[] {
    return this.keptCards.list(idsOf(this.db.prepare(
      `SELECT id FROM cards WHERE thread_id = ? ${which === 'waiting' ? "AND status IN ('open', 'snoozed')" : ''} ORDER BY updated_at DESC, id`
    ).all(threadId)));
  }

  /** A closed card got no answer. Its agent asked something newer then, which took its place. */
  countAsAskedAgain(id: string, at: string): void {
    this.db.prepare('UPDATE cards SET resolution_note = ?, resolved_at = ? WHERE id = ?').run(ASKED_AGAIN, at, id);
  }

  /** A closed card leaves its words to the one that asks them now. */
  giveUpFingerprint(id: string): void {
    this.db.prepare("UPDATE cards SET fingerprint = fingerprint || ':' || id WHERE id = ?").run(id);
  }

  /**
   * The asks of T3 threads that were closed, dismissed or snoozed here, as a read of T3 needs them.
   * There are thousands after a month, so only these columns are read. Requests and asks closed because
   * their thread was settled are left out. So are those that a paired link closed by what T3 showed: if
   * the thread waits after all, its card shows again.
   */
  listClosedT3Asks(threadId?: string): {
    id: string;
    fingerprint: string;
    threadId: string;
    /** When the card was closed. */
    closedAt: string;
    status: 'done' | 'hidden' | 'snoozed';
    askCreatedAt: string;
    askMessageId: string | null;
    resolvedAt: string | null;
    resolutionNote: string | null;
    snoozedUntil: string | null;
    /** When a person had opened it again before that. */
    reopenedAt: string | null;
    /** The message of the person that closed it with their own words. */
    said: string | null;
    /** Whether a plan closed it, which had read that nothing on it waits. */
    isRead: boolean;
    /** Whether it was the card of what the agent asked in passing. */
    isReport: boolean;
    /** Present for pruned cards remembered without their body text. */
    bodyHash?: string;
    /** Present for pruned cards remembered with a per-question digest. */
    itemsDigest?: string;
  }[] {
    const rows = this.db.prepare(
      `SELECT id, fingerprint, thread_id, status, ask_created_at, ask_message_id, resolved_at, resolution_note, snoozed_until, reopened_at, updated_at,
         CASE WHEN status = 'done' AND instr(metadata_json, '"closedByWords"') > 0 THEN json_extract(metadata_json, '$.closedByWords.said') END AS said,
         status = 'done' AND instr(metadata_json, '"closedByReading"') > 0 AS is_read, instr(metadata_json, '"reportedAt"') > 0 AS is_report
       FROM cards WHERE status IN ('done', 'hidden', 'snoozed') AND ${threadId ? 'thread_id = ?' : "COALESCE(thread_id, '') != ''"}
         AND NOT (status = 'done' AND COALESCE(resolution_note, '') = 'settled_in_t3')
         AND (instr(metadata_json, '"t3RuntimeRequest"') = 0
           OR COALESCE(json_type(metadata_json, '$.t3RuntimeRequest'), 'null') = 'null')
         AND (instr(metadata_json, '"closedByThread"') = 0
           OR NOT (status = 'done' AND json_extract(metadata_json, '$.closedByThread.note') IS resolution_note))`
    ).all(...(threadId ? [threadId] : []));
    const text = (value: unknown) => (value ? String(value) : null);
    const live: {
      id: string;
      fingerprint: string;
      threadId: string;
      closedAt: string;
      status: 'done' | 'hidden' | 'snoozed';
      askCreatedAt: string;
      askMessageId: string | null;
      resolvedAt: string | null;
      resolutionNote: string | null;
      snoozedUntil: string | null;
      reopenedAt: string | null;
      said: string | null;
      isRead: boolean;
      isReport: boolean;
      bodyHash?: string;
      itemsDigest?: string;
    }[] = rows.map((r) => ({
      id: String(r.id),
      fingerprint: String(r.fingerprint),
      threadId: String(r.thread_id),
      closedAt: String(r.resolved_at || r.updated_at),
      status: r.status as 'done' | 'hidden' | 'snoozed',
      askCreatedAt: String(r.ask_created_at),
      askMessageId: text(r.ask_message_id),
      resolvedAt: text(r.resolved_at),
      resolutionNote: text(r.resolution_note),
      snoozedUntil: text(r.snoozed_until),
      reopenedAt: text(r.reopened_at),
      said: text(r.said),
      isRead: Boolean(r.is_read),
      isReport: Boolean(r.is_report),
    }));
    // Full sync omits threadId and loads pruned records on demand only for scanned threads.
    if (threadId) {
      const seenFingerprints = new Set(live.map((entry) => entry.fingerprint));
      for (const entry of this.listPrunedClosedT3Asks([threadId])) {
        if (!seenFingerprints.has(entry.fingerprint)) live.push(entry);
      }
    }
    return live;
  }

  /** Pruned non-request closed T3 asks loaded strictly for the given scanned thread IDs. */
  listPrunedClosedT3Asks(threadIds: readonly string[]): {
    id: string;
    fingerprint: string;
    threadId: string;
    closedAt: string;
    status: 'done' | 'hidden';
    askCreatedAt: string;
    askMessageId: string | null;
    resolvedAt: string;
    resolutionNote: string | null;
    snoozedUntil: null;
    reopenedAt: string | null;
    said: string | null;
    isRead: boolean;
    isReport: boolean;
    bodyHash: string;
    itemsDigest: string;
  }[] {
    const unique = [...new Set(threadIds.filter(Boolean))];
    if (unique.length === 0) return [];
    const text = (value: unknown) => (value ? String(value) : null);
    const out: {
      id: string;
      fingerprint: string;
      threadId: string;
      closedAt: string;
      status: 'done' | 'hidden';
      askCreatedAt: string;
      askMessageId: string | null;
      resolvedAt: string;
      resolutionNote: string | null;
      snoozedUntil: null;
      reopenedAt: string | null;
      said: string | null;
      isRead: boolean;
      isReport: boolean;
      bodyHash: string;
      itemsDigest: string;
    }[] = [];
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db.prepare(
        `SELECT card_id, fingerprint, thread_id, status, ask_created_at, ask_message_id, resolved_at, resolution_note,
                reopened_at, updated_at, said, is_read, is_report, body_hash, items_digest
         FROM pruned_cards
         WHERE request_id IS NULL AND turn_item_id IS NULL
           AND thread_id IN (${placeholders})
           AND NOT (status = 'done' AND COALESCE(resolution_note, '') = 'settled_in_t3')`
      ).all(...chunk) as Record<string, unknown>[];
      for (const r of rows) {
        const closedAt = String(r.resolved_at || r.updated_at);
        out.push({
          id: String(r.card_id),
          fingerprint: String(r.fingerprint),
          threadId: String(r.thread_id),
          closedAt,
          status: r.status as 'done' | 'hidden',
          askCreatedAt: String(r.ask_created_at),
          askMessageId: text(r.ask_message_id),
          resolvedAt: closedAt,
          resolutionNote: text(r.resolution_note),
          snoozedUntil: null,
          reopenedAt: text(r.reopened_at),
          said: text(r.said),
          isRead: Boolean(r.is_read),
          isReport: Boolean(r.is_report),
          bodyHash: String(r.body_hash),
          itemsDigest: String(r.items_digest ?? ''),
        });
      }
    }
    return out;
  }

  /** Local (unprefixed) thread IDs currently remembered in `pruned_cards`. */
  listPrunedLocalThreadIds(): string[] {
    return (this.db.prepare(
      "SELECT DISTINCT thread_id FROM pruned_cards WHERE thread_id IS NOT NULL AND thread_id != '' AND thread_id NOT LIKE '@%'"
    ).all() as { thread_id: string }[]).map((row) => row.thread_id);
  }

  /** Drops pruned-card records for a removed machine prefix (e.g. `@studio/`). */
  forgetPrunedThreads(prefix: string): number {
    if (!prefix) return 0;
    return Number(this.db.prepare('DELETE FROM pruned_cards WHERE substr(thread_id, 1, length(?)) = ?').run(prefix, prefix).changes);
  }

  /** Drops pruned-card records for threads permanently deleted from T3 history. */
  forgetPrunedThreadIds(threadIds: Iterable<string>): number {
    const ids = [...new Set([...threadIds].filter(Boolean))];
    if (ids.length === 0) return 0;
    let removed = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const placeholders = chunk.map(() => '?').join(', ');
      removed += Number(this.db.prepare(`DELETE FROM pruned_cards WHERE thread_id IN (${placeholders})`).run(...chunk).changes);
    }
    return removed;
  }

  private rowToPrunedCard(r: Record<string, unknown>): PrunedCardRecord {
    const text = (value: unknown) => (value ? String(value) : null);
    return {
      fingerprint: String(r.fingerprint),
      cardId: String(r.card_id),
      kind: String(r.kind) as InboxCard['kind'],
      status: r.status as 'done' | 'hidden',
      threadId: text(r.thread_id),
      askMessageId: text(r.ask_message_id),
      askCreatedAt: String(r.ask_created_at),
      resolvedAt: text(r.resolved_at),
      updatedAt: String(r.updated_at),
      resolutionNote: text(r.resolution_note),
      reopenedAt: text(r.reopened_at),
      bodyHash: String(r.body_hash),
      itemsDigest: String(r.items_digest ?? ''),
      isReport: Boolean(r.is_report),
      isRead: Boolean(r.is_read),
      said: text(r.said),
      requestId: text(r.request_id),
      turnItemId: text(r.turn_item_id),
      requestType: text(r.request_type),
      questionsHash: text(r.questions_hash),
    };
  }

  private prunedCardOfAsk(
    ask: Pick<InboxCard, 'fingerprint' | 'threadId' | 'askMessageId' | 'body' | 'metadata'> & Partial<Pick<InboxCard, 'kind'>>
  ): PrunedCardRecord | null {
    const req = requestIdentityOf(ask);
    const reqFilter = req.isRequest
      ? '(request_id IS NOT NULL OR turn_item_id IS NOT NULL)'
      : 'request_id IS NULL AND turn_item_id IS NULL';
    const byFpRow = this.db
      .prepare(`SELECT * FROM pruned_cards WHERE fingerprint = ? AND ${reqFilter}`)
      .get(ask.fingerprint) as Record<string, unknown> | undefined;
    const byFp = byFpRow ? this.rowToPrunedCard(byFpRow) : null;
    if (req.isRequest) {
      if (byFp) return byFp;
      const env = linkedSource(ask);
      const threadCandidates = [...new Set([ask.threadId, env?.threadId].filter((id): id is string => Boolean(id)))];
      const idCandidates = [...new Set([req.requestId, req.turnItemId].filter((id): id is string => Boolean(id)))];
      if (!threadCandidates.length || !idCandidates.length) return null;
      const tPlaceholders = threadCandidates.map(() => '?').join(', ');
      const idPlaceholders = idCandidates.map(() => '?').join(', ');
      const byReqRow = this.db
        .prepare(
          `SELECT * FROM pruned_cards
           WHERE thread_id IN (${tPlaceholders})
             AND (request_id IN (${idPlaceholders}) OR turn_item_id IN (${idPlaceholders}))
           ORDER BY CASE status WHEN 'hidden' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`
        )
        .get(...threadCandidates, ...idCandidates, ...idCandidates) as Record<string, unknown> | undefined;
      return byReqRow ? this.rowToPrunedCard(byReqRow) : null;
    }
    if (!ask.threadId || !ask.askMessageId || byFp?.askMessageId === ask.askMessageId) return byFp;
    const ignoreNotes = SAYS_NOTHING_OF_ASK.map((note) => `'${note}'`).join(', ');
    const textHash = askTextHash(ask);
    const bodyHash = hashCardBody(ask.body);
    const byBodyRow = this.db
      .prepare(
        `SELECT * FROM pruned_cards
         WHERE thread_id = ? AND ask_message_id = ? AND body_hash IN (?, ?)
           AND request_id IS NULL AND turn_item_id IS NULL
           AND NOT (status = 'done' AND COALESCE(resolution_note, '') IN (${ignoreNotes}) AND is_read = 0)
         ORDER BY CASE status WHEN 'hidden' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`
      )
      .get(ask.threadId, ask.askMessageId, textHash, bodyHash) as Record<string, unknown> | undefined;
    return byBodyRow ? this.rowToPrunedCard(byBodyRow) : byFp;
  }

  /**
   * Decides whether an incoming ask matches a pruned Done/Hidden record that should keep it closed.
   * Returns `{ pruned, stayClosed }` when a pruned record exists for the ask, or null when none does.
   */
  private evaluatePrunedMatch(
    input: Pick<InboxCard, 'fingerprint' | 'kind' | 'status' | 'threadId' | 'askMessageId' | 'askCreatedAt' | 'body' | 'items' | 'metadata'>
  ): { pruned: PrunedCardRecord; stayClosed: boolean } | null {
    if (!input.threadId) return null;
    const pruned = this.prunedCardOfAsk(input);
    if (!pruned) return null;
    const req = requestIdentityOf(input);
    const textHash = askTextHash(input);
    const sameBody = pruned.bodyHash === textHash || pruned.bodyHash === hashCardBody(input.body);
    if (req.isRequest) {
      const isLinkedPlaceholder = Boolean(linkedSource(input)?.request && !req.type);
      const isSignInRequest =
        req.type === 'secret_request' || pruned.requestType === 'secret_request' || Boolean(input.metadata.t3SignIn);
      const inputReqAt = linkedSource(input)?.askAt ?? input.askCreatedAt;
      const inputReqMs = Date.parse(inputReqAt);
      const prunedReqMs = Date.parse(pruned.askCreatedAt);
      const isNewerDoneRequest =
        !isSignInRequest &&
        input.status === 'open' &&
        pruned.status === 'done' &&
        Number.isFinite(inputReqMs) &&
        Number.isFinite(prunedReqMs) &&
        inputReqMs > prunedReqMs;
      const sameType = !req.type || !pruned.requestType || req.type === pruned.requestType;
      const sameContent =
        req.type === 'user_input_request'
          ? Boolean(req.questionsHash && pruned.questionsHash && req.questionsHash === pruned.questionsHash)
          : isLinkedPlaceholder && (pruned.requestType === 'approval_request' || (pruned.requestType === 'user_input_request' && pruned.status === 'hidden'))
            ? true
            : pruned.requestType === 'user_input_request'
              ? Boolean(req.questionsHash && pruned.questionsHash && req.questionsHash === pruned.questionsHash)
              // The body of an approval says only of which kind it is, and a version before had the command there.
              : req.type === 'approval_request' || sameBody;
      const stayClosed = Boolean(
        !isNewerDoneRequest &&
        sameType &&
        sameContent &&
        !/^t3_request_(removed|archived)$/.test(pruned.resolutionNote ?? '')
      );
      return { pruned, stayClosed };
    }
    const inputAskMs = Date.parse(input.askCreatedAt);
    const prunedAskMs = Date.parse(pruned.askCreatedAt);
    const resolvedMs = Date.parse(pruned.resolvedAt ?? pruned.updatedAt);
    const sameAskMessage = Boolean(input.askMessageId && pruned.askMessageId && input.askMessageId === pruned.askMessageId);
    const isEditedLinkedAsk = Boolean(linkedSource(input) && sameAskMessage && !sameBody);
    const isPassingReport = pruned.isReport || input.fingerprint === passingFingerprint(input.threadId);
    const isNewPassingReport = isPassingReport && (!sameAskMessage || !sameBody);
    const hasPendingDraft =
      (pruned.kind === 'outbound_draft' || input.kind === 'outbound_draft') &&
      Boolean(input.metadata.draftId) &&
      draftIdsOf(input.metadata).some((draft) => !this.isDraftClosed(draft));
    const isNewPendingDraft =
      hasPendingDraft &&
      ((!sameAskMessage && Number.isFinite(inputAskMs) && (!Number.isFinite(prunedAskMs) || inputAskMs > prunedAskMs)) ||
        (sameAskMessage && !sameBody));
    const hasNewItemsOnSameAsk =
      input.status === 'open' &&
      pruned.status === 'done' &&
      sameAskMessage &&
      !pruned.isReport &&
      !TERMINAL_PRUNED_CLOSURES.has(pruned.resolutionNote ?? '') &&
      input.items.length > 0 &&
      !prunedHadAll(pruned.itemsDigest, input.items, sameAskMessage && sameBody);
    const isFreshT3 =
      !sameAskMessage &&
      input.status === 'open' &&
      pruned.status === 'done' &&
      Number.isFinite(inputAskMs) &&
      (pruned.resolutionNote === 'pr_closed'
        ? Boolean(input.askMessageId) && inputAskMs > prunedAskMs
        : Number.isFinite(resolvedMs) &&
          inputAskMs > resolvedMs &&
          (!Number.isFinite(prunedAskMs) || inputAskMs > prunedAskMs));
    const stayClosed =
      !isEditedLinkedAsk &&
      !isNewPassingReport &&
      !isNewPendingDraft &&
      !hasNewItemsOnSameAsk &&
      !isFreshT3 &&
      pruned.resolutionNote !== 'settled_in_t3';
    return { pruned, stayClosed };
  }

  /** Whether a linked ask without a live card is currently suppressed by a matching pruned Done/Hidden record. */
  isPrunedAskPutAway(
    input: Pick<InboxCard, 'fingerprint' | 'kind' | 'status' | 'threadId' | 'askMessageId' | 'askCreatedAt' | 'body' | 'items' | 'metadata'>
  ): boolean {
    return Boolean(this.evaluatePrunedMatch(input)?.stayClosed);
  }

  /**
   * The card that an ask of a T3 thread has. Its fingerprint is made of the words that the rules take from the message, and an older
   * version may have taken others. The same message with the same text is the same ask all the same, and goes before another message that
   * asks it in the words of today. A card that closed as a double, or because it seemed to the rules to ask nothing, says nothing of it.
   */
  private cardOfAsk({ fingerprint, threadId, askMessageId, body, metadata }: Pick<InboxCard, 'fingerprint' | 'threadId' | 'askMessageId' | 'body' | 'metadata'>): InboxCard | null {
    const worded = this.getCardByFingerprint(fingerprint);
    if (!threadId || !askMessageId || metadata.t3RuntimeRequest || worded?.askMessageId === askMessageId) return worded;
    const row = this.db.prepare(
      `SELECT * FROM cards WHERE thread_id = ? AND ask_message_id = ? AND body = ? AND json_type(metadata_json, '$.t3RuntimeRequest') IS NULL
         AND NOT (status = 'done' AND COALESCE(resolution_note, '') IN (${SAYS_NOTHING_OF_ASK.map((note) => `'${note}'`).join(', ')})
           AND instr(metadata_json, '"closedByReading"') = 0)
       ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'snoozed' THEN 1 WHEN 'hidden' THEN 2 ELSE 3 END, updated_at DESC LIMIT 1`
    ).get(threadId, askMessageId, body) as Record<string, unknown> | undefined;
    return row ? this.rowToCard(row) : worded;
  }

  /** The fingerprint of the card that an ask has, or null without one. One that was done before it showed all that the ask has is none. */
  filedAs(ask: Pick<InboxCard, 'fingerprint' | 'threadId' | 'askMessageId' | 'body' | 'metadata' | 'items'>): string | null {
    const card = this.cardOfAsk(ask);
    if (card) {
      return card.status !== 'done' || card.fingerprint === ask.fingerprint || showedAll(card.items, ask.items) ? card.fingerprint : null;
    }
    const pruned = this.prunedCardOfAsk(ask);
    if (!pruned) return null;
    const sameText = Boolean(ask.askMessageId && pruned.askMessageId && ask.askMessageId === pruned.askMessageId) &&
      (pruned.bodyHash === askTextHash(ask) || pruned.bodyHash === hashCardBody(ask.body));
    return pruned.status !== 'done' || pruned.isReport || prunedHadAll(pruned.itemsDigest, ask.items, sameText) ||
      (pruned.fingerprint === ask.fingerprint && TERMINAL_PRUNED_CLOSURES.has(pruned.resolutionNote ?? ''))
      ? pruned.fingerprint
      : null;
  }

  /**
   * What the reading of each T3 thread has to know of its cards: the asks that were closed on them, and
   * those the person opened again, also when they were closed since.
   */
  cardMarks(closed = this.listClosedT3Asks(), { includeReopenedLive = true }: { includeReopenedLive?: boolean } = {}): Map<string, CardMark[]> {
    const marks = new Map<string, CardMark[]>();
    const note = (threadId: string, mark: CardMark) => {
      const ofThread = marks.get(threadId);
      if (ofThread) ofThread.push(mark);
      else marks.set(threadId, [mark]);
    };
    for (const { id, threadId, status, fingerprint, askMessageId, closedAt, resolutionNote, reopenedAt, said, isRead, isReport, bodyHash, itemsDigest } of closed) {
      if (status === 'snoozed') continue;
      // The texts of all closed cards are long, and few are asked for. Pruned cards match by body hash.
      const shows = bodyHash !== undefined
        ? (text: string) => hashCardBody(text) === bodyHash
        : (text: string) => this.db.prepare('SELECT 1 FROM cards WHERE id = ? AND body = ?').get(id, text) !== undefined;
      const its = { cardId: id, fingerprint, askMessageId, ...(SAYS_NOTHING_OF_ASK.includes(resolutionNote ?? '') && !isRead ? {} : { shows }) };
      const hadAll = bodyHash !== undefined
        ? (items: readonly NeedsOperatorItem[]) => prunedHadAll(itemsDigest ?? '', items, true)
        : (items: readonly NeedsOperatorItem[]) => showedAll(this.getCardById(id)?.items ?? [], items);
      if (reopenedAt) note(threadId, { ...its, at: reopenedAt, open: true });
      note(threadId, { ...its, at: closedAt, open: false, thisMessageOnly: resolutionNote === 'pr_closed', isHidden: status === 'hidden', isReport, hadAll,
        ...(said ? { said } : {}) });
    }
    if (!includeReopenedLive) return marks;
    for (const card of [...this.listCards('open'), ...this.listCards('snoozed')]) {
      if (!card.threadId || !card.reopenedAt) continue;
      note(card.threadId, {
        cardId: card.id, fingerprint: card.fingerprint, askMessageId: card.askMessageId ?? null, at: card.reopenedAt, open: true,
        draftIds: draftIdsOf(card.metadata), shows: (text) => card.body === text,
      });
    }
    return marks;
  }

  /** The cards of each T3 thread that are in Later, and those that came back from there and still show the same message. */
  laterCards(threadId?: string): Map<string, LaterCard[]> {
    const rows = this.db.prepare(
      `SELECT id, thread_id, fingerprint, ask_message_id, status, snoozed_until, json_extract(metadata_json, '$.${BACK_AT}') AS back_at
       FROM cards WHERE ${threadId ? 'thread_id = ?' : "COALESCE(thread_id, '') != ''"}
         AND (status = 'snoozed' OR (status = 'open' AND instr(metadata_json, '"${BACK_AT}"') > 0))`
    ).all(...(threadId ? [threadId] : [])) as Record<string, string | null>[];
    const now = Date.now();
    const later = new Map<string, LaterCard[]>();
    for (const row of rows) {
      const back = Date.parse((row.status === 'snoozed' ? row.snoozed_until : row.back_at) ?? '');
      const card = { cardId: row.id!, fingerprint: row.fingerprint!, askMessageId: row.ask_message_id, until: back <= now ? back : Infinity };
      later.set(row.thread_id!, [...(later.get(row.thread_id!) ?? []), card]);
    }
    return later;
  }

  /**
   * Opens the cards whose time in Later is over. Each keeps when that was, so that nothing asked up to then takes its place.
   * Due tasks wait for `alignDueCards`.
   */
  wakeSnoozedCards(includeFlow = true): void {
    const now = Date.now();
    for (const { id, kind, snoozedUntil, metadata } of this.listCards('snoozed')) {
      if (!includeFlow && metadata.flowAsk) continue;
      if (kind === 'tracker_triage' || !(Date.parse(snoozedUntil ?? '') <= now)) continue;
      this.updateCardStatus(id, 'open');
      this.db.prepare(`UPDATE cards SET metadata_json = json_set(metadata_json, '$.${BACK_AT}', ?) WHERE id = ?`).run(snoozedUntil, id);
    }
  }

  /** What the person moved to a day, by the fingerprints of its cards, also once the card is back from there. */
  listMovedToADay(): Set<string> {
    const rows = this.db.prepare(
      `SELECT fingerprint FROM cards WHERE status = 'snoozed' OR (status = 'open' AND json_extract(metadata_json, '$.${BACK_AT}') IS NOT NULL)`
    ).all() as { fingerprint: string }[];
    return new Set(rows.map(({ fingerprint }) => fingerprint));
  }

  /** When this inbox first ran with the rule that a DONE closes only what it answers. */
  doneRuleFrom(): number {
    if (!this.getMeta('done_rule_from')) this.setMeta('done_rule_from', new Date().toISOString());
    return Date.parse(this.getMeta('done_rule_from')!);
  }

  /**
   * The rows the T3 fingerprint reads by key, newest first by when each draft or ask was made, which a
   * pass does not rewrite: source messages of drafts waiting for review, then the ask messages and
   * request items of open cards ahead of snoozed and hidden ones. Up to `limit` of each query.
   */
  listT3WatchedRows(limit: number): { turnItemIds: string[]; messageIds: string[] } {
    const order = `ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, ask_created_at DESC, id`;
    const live = `thread_id IS NOT NULL AND thread_id NOT LIKE '@%' AND status IN ('open', 'snoozed', 'hidden')`;
    const drafts = this.db.prepare(
      `SELECT source_message_id AS id FROM comms_items WHERE state = 'pending_review' AND thread_id NOT LIKE '@%'
         AND source_message_id IS NOT NULL ORDER BY created_at DESC, id LIMIT ?`
    ).all(limit) as { id: string }[];
    const asks = this.db.prepare(
      `SELECT ask_message_id AS id FROM cards WHERE ${live} AND ask_message_id IS NOT NULL ${order} LIMIT ?`
    ).all(limit) as { id: string }[];
    const items = this.db.prepare(
      `SELECT json_extract(metadata_json, '$.t3RuntimeRequest.turnItemId') AS id FROM cards
         WHERE ${live} AND json_type(metadata_json, '$.t3RuntimeRequest.turnItemId') = 'text' ${order} LIMIT ?`
    ).all(limit) as { id: string }[];
    return {
      turnItemIds: items.map((row) => String(row.id)),
      messageIds: [...drafts, ...asks].map((row) => String(row.id)),
    };
  }

  /** This computer's threads of drafts waiting for review, so a read of T3 scans them first and files them again. */
  listPendingDraftThreadIds(): string[] {
    const rows = this.db
      .prepare(`SELECT DISTINCT thread_id FROM comms_items WHERE state = 'pending_review' AND thread_id NOT LIKE '@%'`)
      .all() as { thread_id: string }[];
    return rows.map((r) => String(r.thread_id));
  }

  /** The threads of this computer that have an open or snoozed card. The history reader knows no thread of another machine. */
  listOpenT3ThreadIds(): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT thread_id FROM cards WHERE thread_id IS NOT NULL AND thread_id NOT LIKE '@%' AND status IN ('open', 'snoozed')`
      )
      .all() as { thread_id: string }[];
    return rows.map((r) => String(r.thread_id));
  }

  /**
   * When the oldest question of each T3 thread that still waits was asked, in milliseconds. One that every report
   * names again was asked with the last of them.
   */
  oldestOpenT3Asks(): Map<string, number> {
    const rows = this.db.prepare(
      `SELECT thread_id, MIN(COALESCE(json_extract(metadata_json, '$.reportedAt'), ask_created_at)) AS asked_at FROM cards
         WHERE thread_id IS NOT NULL AND thread_id NOT LIKE '@%'
           AND status IN ('open', 'snoozed')
         GROUP BY thread_id`
    ).all() as { thread_id: string; asked_at: string }[];
    return new Map(rows.map((row) => [row.thread_id, Date.parse(row.asked_at)]));
  }

  /**
   * Closes the open cards of threads that ended in T3 or no longer count here. `settledAt` is when T3 closed each
   * thread. Without it that is now. A card opened again after that stays open. With `keepRequests` what T3 itself waits
   * for in them stays too, and the thread with it.
   */
  pruneCardsForThreadIds(
    threadIds: ReadonlySet<string>,
    reason: 'non_user_thread_filtered' | 'settled_in_t3' = 'non_user_thread_filtered',
    settledAt?: ReadonlyMap<string, string>,
    keepRequests = false
  ): number {
    if (!threadIds.size) return 0;
    const now = new Date().toISOString();
    return this.transaction(() => {
      const close = this.db.prepare(`UPDATE cards SET status = 'done', resolved_at = ?, resolution_note = ?,
        snoozed_until = NULL, updated_at = ? WHERE thread_id = ? AND status IN ('open', 'snoozed')
        AND COALESCE(reopened_at, '') <= ?${keepRequests
    ? " AND json_extract(metadata_json, '$.t3RuntimeRequest') IS NULL AND json_extract(metadata_json, '$.environment.request') IS NOT 1" : ''}`);
      const remove = this.db.prepare('DELETE FROM workstreams WHERE thread_id = ?');
      let pruned = 0;
      for (const threadId of threadIds) {
        pruned += Number(close.run(now, reason, now, threadId, settledAt ? settledAt.get(threadId) ?? '' : now).changes);
        if (!keepRequests) remove.run(threadId);
      }
      return pruned;
    });
  }

  private decisionSummaryColumns(card: InboxCard) {
    if (card.status !== 'open' || !card.metadata.answeredDecisions) return null;
    const fields = remainingDecisionSummary(card);
    if (!fields) return null;
    const evaluated = evaluateCardWithRules({ ...card, ...fields }, this.listRules());
    return {
      ...(fields.summary !== undefined && { title: fields.title, summary: fields.summary, recommended_default: fields.recommendedDefault }),
      due_at: fields.dueAt, default_deadline_pkt: fields.defaultDeadlinePkt,
      base_priority: fields.basePriority,
      priority: card.manualPriorityOverride ? card.priority : evaluated.priority,
      score: card.manualPriorityOverride ? card.score : evaluated.score,
      metadata_json: JSON.stringify({ ...card.metadata, remainingCount: fields.remainingCount }),
    };
  }

  private updateCardColumns(id: string, columns: Record<string, string | number | null>): void {
    // Column names come only from the fixed mappings here. Bind all input values.
    const assignments = Object.keys(columns).map((name) => name + ' = ?').join(', ');
    this.db.prepare(`UPDATE cards SET ${assignments} WHERE id = ?`).run(...Object.values(columns), id);
  }

  /** Says the same ask in other words. All else about the card stays, also what the person did to it. */
  rewordCard(id: string, words: (text: string) => string): void {
    const card = this.getCardById(id);
    if (!card) return;
    // As they are stored, without the days that the person gave them.
    const { items_json: stored } = this.db.prepare('SELECT items_json FROM cards WHERE id = ?').get(id) as { items_json: string };
    const items = (JSON.parse(stored) as InboxCard['items']).map((item) => ({ ...item, ask: words(item.ask) }));
    const next = { title: words(card.title), summary: words(card.summary), body: words(card.body), items_json: JSON.stringify(items) };
    if (next.body === card.body && next.title === card.title && next.summary === card.summary) return;
    this.updateCardColumns(id, { ...next, updated_at: nextCardVersion(card.updatedAt) });
  }

  /** The items of a card and its time as its reader filed them, without the days that a plan or the person gave them. */
  asFiled(id: string): Pick<InboxCard, 'items' | 'dueAt' | 'defaultDeadlinePkt'> {
    const row = this.db.prepare('SELECT * FROM cards WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    const { items = [], dueAt = null, defaultDeadlinePkt = null } = row ? this.rowToCard({ ...row, metadata_json: '{}' }) : {};
    return { items, dueAt, defaultDeadlinePkt };
  }

  updateCardMetadata(id: string, metadata: Record<string, unknown>): InboxCard | null {
    const row = this.db.prepare('SELECT * FROM cards WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    // The days that the person gave its items are in there, and say when the card is due.
    const card = this.rowToCard({ ...row, metadata_json: JSON.stringify(metadata) });
    this.updateCardColumns(id, {
      metadata_json: JSON.stringify(metadata),
      updated_at: nextCardVersion(card.updatedAt),
      ...this.decisionSummaryColumns(card),
    });
    return this.getCardById(id);
  }

  /**
   * Files a card, or brings the stored one up to date and keeps what the person did to it. `link` is for
   * an ask read over a paired link, which knows which card is its own and whether the question was
   * asked again. Every other reader finds its card here. `linkedAccount` stands for the connected
   * account that lists the item, and is not stored.
   */
  upsertCard(
    input: Omit<InboxCard, 'id' | 'updatedAt'> & {
      id?: string;
      linkedAccount?: string;
      runMessages?: { same: readonly string[]; truncated: boolean; window: readonly string[] };
    },
    link?: { card: InboxCard | null; askedAgain: boolean }
  ): { card: InboxCard; isNew: boolean; changed: boolean; pruned?: boolean } {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    let existing = link ? link.card : this.cardOfAsk(input);
    if (!existing && !link && input.threadId) {
      // The paired link filed this ask while the history reader was away, and may have worded it another way.
      const request = input.metadata.t3RuntimeRequest as { requestId?: string; turnItemId?: string } | undefined;
      for (const askId of [input.askMessageId, request?.requestId, request?.turnItemId]) {
        const filed = askId ? this.getCardByAsk(input.threadId, askId) : null;
        if (filed && linkedSource(filed)) existing ??= filed;
      }
    }
    if (!existing && !link && input.threadId && !input.metadata.t3RuntimeRequest) {
      // Seamless classifier migration: if same thread + exact ask timestamp + summary already exists
      // under an older kind fingerprint, update it in place instead of creating a duplicate card.
      const migratedRow = this.db
        .prepare(
          `SELECT * FROM cards WHERE thread_id = ? AND ask_created_at = ? AND summary = ?
             AND json_type(metadata_json, '$.t3RuntimeRequest') IS NULL LIMIT 1`
        )
        .get(input.threadId, input.askCreatedAt, input.summary) as Record<string, unknown> | undefined;
      if (migratedRow) existing = this.rowToCard(migratedRow);
      if (!existing && input.askMessageId) {
        // Seamless item-list migration (e.g. removing an informational FYI row on upgrade):
        // match an existing card for the exact same (thread_id, ask_message_id) ONLY when
        // at least one item has an identical (ask, defaultAction) hash, or when neither lists any:
        // such a card is named by the first words of its message, or by the state of its thread.
        const inputHashes = new Set(input.items.map((item) => hashDecisionItem(item)));
        const candidateRows = this.db
          .prepare(
            `SELECT * FROM cards WHERE thread_id = ? AND ask_message_id = ?
               AND json_type(metadata_json, '$.t3RuntimeRequest') IS NULL
               AND NOT (status = 'done' AND resolution_note = 'superseded_duplicate')
             ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'snoozed' THEN 1 ELSE 2 END, updated_at DESC`
          )
          .all(input.threadId, input.askMessageId) as Record<string, unknown>[];
        for (const row of candidateRows) {
          const cand = this.rowToCard(row);
          const sameClosing = Boolean(input.metadata.closingState) && cand.metadata.closingState === input.metadata.closingState;
          const listsNone = !input.items.length && !cand.items.length && !linkedSource(cand) && (cand.kind === input.kind || sameClosing);
          if (listsNone || cand.items.some((item) => inputHashes.has(hashDecisionItem(item)))) {
            existing = cand;
            break;
          }
        }
      }
    }
    if (existing?.metadata.linkedMissingSince) {
      this.noteListed(existing.id);
      existing = this.getCardById(existing.id)!;
    }
    if (!existing && !link?.askedAgain && input.threadId) {
      const match = this.evaluatePrunedMatch(input);
      if (match) {
        const { pruned, stayClosed } = match;
        if (stayClosed) {
          return {
            card: {
              ...input,
              id: pruned.cardId,
              fingerprint: pruned.fingerprint,
              status: pruned.status,
              askMessageId: pruned.askMessageId,
              askCreatedAt: pruned.askCreatedAt,
              snoozedUntil: null,
              resolvedAt: pruned.resolvedAt,
              resolutionNote: pruned.resolutionNote,
              ...(pruned.reopenedAt ? { reopenedAt: pruned.reopenedAt } : {}),
              updatedAt: pruned.updatedAt,
            },
            isNew: false,
            changed: false,
            pruned: true,
          };
        }
        this.db.prepare('DELETE FROM pruned_cards WHERE fingerprint = ?').run(pruned.fingerprint);
      }
    }
    let isNew = !existing;
    let reopenedAt: string | null = null;
    // Flow supplies the exact status and snooze of its question, even after a change of words.
    if (existing && !input.metadata.flowAsk) {
      // Detect recurring outage or fresh ask episode after an earlier automatic/manual resolution
      const isRecurringConnectorAlert =
        (input.kind === 'connector_alert' || input.id?.startsWith('auto-health:')) &&
        input.status === 'open' &&
        existing.status === 'done' &&
        existing.resolutionNote === 'recovered_automatically';

      const inputAskMs = Date.parse(input.askCreatedAt);
      const existingAskMs = Date.parse(existing.askCreatedAt);
      const resolvedMs = existing.resolvedAt ? Date.parse(existing.resolvedAt) : NaN;
      const previousRequest = existing.metadata.t3RuntimeRequest as Record<string, unknown> | undefined;
      const nextRequest = input.metadata.t3RuntimeRequest as Record<string, unknown> | undefined;
      const closedRequest = existing.status === 'done' && previousRequest && nextRequest;
      // T3 goes on to the next step of an approval under the same ID. The card has none of its words, and only names them.
      // The link and the history reader each name the words in their own way, as the reader hides what looks like a key.
      const isOneReader = Boolean(linkedSource(existing)) === Boolean(linkedSource(input));
      const isNextStep = closedRequest && nextRequest.type === 'approval_request' && ((isOneReader && changedWords(approvalOf(existing), approvalOf(input))) ||
        // In the same words, T3 wrote down that it waits after somebody answered.
        (APPROVAL_ANSWERED.test(existing.resolutionNote ?? '') && inputAskMs > resolvedMs));
      const requestDiffers = closedRequest && (
        previousRequest.type !== nextRequest.type || previousRequest.requestId !== nextRequest.requestId ||
        (nextRequest.type === 'approval_request' ? isNextStep :
          previousRequest.questionsHash !== nextRequest.questionsHash ||
          // The line for a list is cut from the words of a question, which are compared whole below.
          (nextRequest.type !== 'user_input_request' && existing.summary !== input.summary) || existing.body !== input.body ||
          existing.items.length !== input.items.length ||
          input.items.some((item, index) => item.ask !== existing.items[index].ask) ||
          computeQuestionsHash(normalizeRuntimeQuestions(previousRequest.questions)) !==
            computeQuestionsHash(normalizeRuntimeQuestions(nextRequest.questions)))
      );
      // A request closed because its row was gone or its thread archived comes back when T3 lists it as
      // active again. One whose row was gone comes back as the person left it: hidden, or snoozed while
      // its time has not come. What a rule hid is for the rules of today, which the input went through.
      const wasGone = closedRequest && /^t3_request_(removed|archived)$/.test(existing.resolutionNote ?? '');
      const replacedRequest = input.status === 'open' ? requestDiffers || wasGone : wasGone && input.status === 'hidden';
      // What a linked account lists again after its item was gone there, such as a second review request,
      // is a new ask. Until then a card the person closed stays closed, and one that went by itself,
      // as with a disconnect, comes back as it was.
      const { linkedGoneFor, linkedSnoozedUntil } = existing.metadata;
      const askedAnew = Array.isArray(linkedGoneFor) && linkedGoneFor.includes(input.linkedAccount);
      const isFreshLinkedEpisode =
        input.kind === 'linked_item' &&
        input.status === 'open' &&
        existing.status === 'done' &&
        (existing.resolutionNote === 'cleared_at_source' || askedAnew);
      const before: { status?: CardStatus; snoozedUntil?: string | null; note?: string | null } | undefined =
        wasGone && !requestDiffers ? previousRequest.before as typeof before
        : isFreshLinkedEpisode && !askedAnew && typeof linkedSnoozedUntil === 'string' ? { status: 'snoozed', snoozedUntil: linkedSnoozedUntil }
        : undefined;
      const restored = (before?.status === 'hidden' && before.note !== 'suppressed_by_rule') ||
        (before?.status === 'snoozed' && !(Date.parse(before.snoozedUntil ?? '') <= nowMs)) ? before : undefined;
      // A later run that fails in the same words as an open card is news too, as it is over the link. Only a
      // FAILED report names its run. When an older card carries no runId yet, runMessages tells whether its
      // message belonged to this same run (or dropped out of a truncated scan window) so a repeat stays quiet
      // while a proven newer run still alerts.
      const nextRunId = input.metadata.runId;
      const prevRunId = linkedSource(existing)?.runId ?? existing.metadata.runId;
      const sameRun = typeof prevRunId === 'string'
        ? nextRunId === prevRunId
        : !existing.askMessageId || !input.runMessages
          || input.runMessages.same.includes(existing.askMessageId)
          || (input.runMessages.truncated && !input.runMessages.window.includes(existing.askMessageId));
      const isFailedAnew = existing.status === 'open' && input.status === 'open' &&
        typeof nextRunId === 'string' && !sameRun &&
        input.askMessageId !== existing.askMessageId && inputAskMs > existingAskMs;
      const isFreshT3AskEpisode = link ? link.askedAgain : isFailedAnew || (
        !input.metadata.t3RuntimeRequest &&
        input.status === 'open' &&
        existing.status === 'done' &&
        Boolean(input.threadId) &&
        Number.isFinite(inputAskMs) &&
        // PR closure is stamped at sync time. A later ask can predate that local stamp.
        // So can a later draft: while it waits it is an ask of its own, whatever was said about the one before.
        (existing.resolutionNote === 'pr_closed' || (input.metadata.draftId && draftIdsOf(input.metadata).some((draft) => !this.isDraftClosed(draft)))
          ? Boolean(input.askMessageId) && input.askMessageId !== existing.askMessageId && inputAskMs > existingAskMs
          : Number.isFinite(resolvedMs) && inputAskMs > resolvedMs &&
            (!Number.isFinite(existingAskMs) || inputAskMs > existingAskMs)));

      // A card of due tasks is only filed here to be open (or held by a rule of today). What the person closed stays out, see `due-cards.ts`.
      const isFreshTrackerEpisode = input.kind === 'tracker_triage' && input.status === 'open' && (existing.status === 'done' || isHeldByRule(existing));

      const sameAskMessageEarly = (existing.askMessageId ?? null) === (input.askMessageId ?? null);
      /** Nothing in the message is new. Only the rules may take other words from it than those of an older version did. */
      const isSameText = sameAskMessageEarly && Boolean(input.askMessageId) && existing.body === input.body;
      // The answers that this one brings for what only a plan found go by the same reading.
      const { askReading: _, ...facts } = input.metadata;
      const askReading = sameAskMessageEarly ? keptReading(existing, input) : undefined;
      input = { ...input, metadata: { ...facts, ...(askReading && { askReading }) } };
      const existingItemHashes = existing.items.map((it) => hashDecisionItem(it));
      const nextItemHashes = input.items.map((it) => hashDecisionItem(it));
      const isReadAnew = isSameText && !isDeepStrictEqual(existingItemHashes, nextItemHashes);
      if (isReadAnew) this.whenReadAnew?.(existing, input);
      const preservedForReopenCheck =
        sameAskMessageEarly
          ? extractDecisionProgress({
              askMessageId: input.askMessageId ?? null,
              items: input.items,
              metadata: { ...existing.metadata, askReading },
            }, existing.items, isSameText)
          : null;
      const terminalExternalClosures = new Set([
        ASKED_AGAIN,
        'answered_in_t3',
        'settled_in_t3',
        'pr_closed',
        'superseded_duplicate',
        't3_request_completed',
        'manual_done',
        'archived_or_deleted',
      ]);
      // The words of a default that names no step are not in the hash. Who agreed with other ones has not answered these.
      const agreedWithOtherWords = Object.entries(extractDecisionProgress(existing).items).some(([idx, { choice }]) =>
        choice === 'default' && nextItemHashes[Number(idx)] === existingItemHashes[Number(idx)] && !preservedForReopenCheck?.items[idx]);
      const hasAddedOrUpdatedUnansweredItems =
        !input.metadata.t3RuntimeRequest &&
        // A linked item reopens only when it came back at its service. A new title or reason, such
        // as Due turning Overdue, does not reopen one the user closed.
        input.kind !== 'linked_item' &&
        // An alert reopens only when its cause comes back, not when a version words it another way.
        input.source !== 'health' &&
        input.status === 'open' &&
        existing.status === 'done' &&
        sameAskMessageEarly && !(isSameText && showedAll(existing.items, input.items)) &&
        !terminalExternalClosures.has(existing.resolutionNote ?? '') &&
        input.items.length > 0 &&
        (input.items.length > existing.items.length || agreedWithOtherWords ||
          nextItemHashes.some((h, idx) => existingItemHashes[idx] !== h)) &&
        (!preservedForReopenCheck ||
          input.items.some((_, idx) => !preservedForReopenCheck.items[String(idx)]));

      const isReopenedEpisode =
        isRecurringConnectorAlert || isFreshT3AskEpisode || isFreshTrackerEpisode || isFreshLinkedEpisode || replacedRequest ||
        hasAddedOrUpdatedUnansweredItems ||
        // The link closed it by what T3 showed, and this reader finds it still open.
        (input.status === 'open' && !link && closedByThread(existing) !== null) ||
        (input.status === 'open' && Boolean(input.threadId) && existing.resolutionNote === 'settled_in_t3');

      const snoozeExpired =
        existing.status === 'snoozed' &&
        existing.snoozedUntil !== null &&
        Number.isFinite(Date.parse(existing.snoozedUntil)) &&
        Date.parse(existing.snoozedUntil) <= nowMs;

      const keepStatus =
        !isReopenedEpisode &&
        !snoozeExpired &&
        (existing.status === 'done' || existing.status === 'hidden' || existing.status === 'snoozed');

      if (!isReopenedEpisode || isFailedAnew) reopenedAt = existing.reopenedAt ?? null;
      // A rule, a merged pull request or a newer card like it is nothing new about a card the person opened again.
      const nextStatus: CardStatus = keepStatus ? existing.status : reopenedAt ? 'open' : restored?.status ?? input.status;

      // Preserve both priority AND ranking score when one-off manual_priority_override is set
      const nextPriority: Priority = existing.manualPriorityOverride
        ? existing.priority
        : input.priority;
      const nextScore = existing.manualPriorityOverride ? existing.score : input.score;

      // Preserve resolution_note for BOTH done and hidden cards (e.g. 'suppressed_by_rule')
      const nextResolutionNote =
        nextStatus === 'done' || nextStatus === 'hidden'
          ? keepStatus ? existing.resolutionNote ?? input.resolutionNote : restored ? restored.note ?? null : input.resolutionNote
          : null;
      const nextResolvedAt = keepStatus ? existing.resolvedAt
        // The person's own words closed it, when they wrote them.
        : nextStatus === 'done' && input.metadata.closedByWords ? input.resolvedAt ?? now
        : nextStatus === 'done' || (nextStatus === 'hidden' && !restored) ? now : null;
      const nextSnoozedUntil =
        nextStatus === 'snoozed' ? (restored ?? existing).snoozedUntil ?? null : null;

      const sameAskMessage = sameAskMessageEarly;
      const preserved =
        (!isReopenedEpisode || hasAddedOrUpdatedUnansweredItems) && sameAskMessage
          ? preservedForReopenCheck
          : null;
      const allPreservedAnswered = Boolean(
        !isReopenedEpisode &&
          !reopenedAt &&
          sameAskMessage &&
          nextStatus !== 'done' &&
          nextStatus !== 'hidden' &&
          preserved &&
          allItems(input).length > 0 &&
          allItems(input).every((_, idx) => Boolean(preserved.items[String(idx)]))
      );
      const finalStatus: CardStatus = allPreservedAnswered ? 'done' : nextStatus;
      const finalResolutionNote = allPreservedAnswered ? 'all_decisions_answered' : nextResolutionNote;
      const latestPreservedMs =
        allPreservedAnswered && preserved
          ? Math.max(
              nowMs,
              ...Object.values(preserved.items).map((entry) => {
                const ms = Date.parse(entry.answeredAt);
                return Number.isFinite(ms) ? ms : 0;
              })
            )
          : nowMs;
      const finalResolvedAt = allPreservedAnswered
        ? new Date(latestPreservedMs).toISOString()
        : nextResolvedAt;
      const finalSnoozedUntil = allPreservedAnswered ? null : nextSnoozedUntil;

      const prevChangedIndices =
        sameAskMessage && !isReadAnew && (!isReopenedEpisode || hasAddedOrUpdatedUnansweredItems) && Array.isArray(existing.metadata.changedItemIndices)
          ? (existing.metadata.changedItemIndices as unknown[]).filter(
              (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0
            )
          : [];
      const changedIndexSet = new Set<number>(prevChangedIndices);
      if (sameAskMessage && !isReadAnew && (!isReopenedEpisode || hasAddedOrUpdatedUnansweredItems) && existingItemHashes.length > 0) {
        const maxLen = Math.max(existingItemHashes.length, nextItemHashes.length);
        for (let idx = 0; idx < maxLen; idx++) {
          if (existingItemHashes[idx] !== nextItemHashes[idx]) {
            changedIndexSet.add(idx);
          }
        }
      }
      const changedItemIndices =
        changedIndexSet.size > 0 ? [...changedIndexSet].sort((a, b) => a - b) : undefined;

      const mergedMetadata: Record<string, unknown> = {
        ...input.metadata,
        ...(keepStatus && linkedGoneFor ? { linkedGoneFor } : {}),
        ...(sameAskMessage && !isReopenedEpisode && (snoozeExpired || existing.metadata[BACK_AT])
          ? { [BACK_AT]: snoozeExpired ? existing.snoozedUntil : existing.metadata[BACK_AT] } : {}),
        ...(preserved && (Object.keys(preserved.items).length || Object.keys(preserved.revisions).length || preserved.moved)
          ? { answeredDecisions: withOthers(preserved, input) }
          : {}),
        ...(keepStatus && existing.metadata.closedByWords ? { closedByWords: existing.metadata.closedByWords } : {}),
        ...(keepStatus && existing.metadata.closedByReading ? { closedByReading: existing.metadata.closedByReading } : {}),
        ...(sameAskMessage && existing.metadata.askRead ? { askRead: existing.metadata.askRead } : {}),
        ...(changedItemIndices ? { changedItemIndices } : {}),
      };
      if (finalStatus === 'done') {
        delete mergedMetadata.remainingCount;
        // It says what was answered, which a reader that still lists the question does not know.
        if (existing.metadata.t3Question) mergedMetadata.t3Question = existing.metadata.t3Question;
      }

      const nextAskCreatedAt = isReopenedEpisode
        ? isRecurringConnectorAlert
          ? input.askCreatedAt && Number.isFinite(Date.parse(input.askCreatedAt))
            ? input.askCreatedAt
            : now
          : input.askCreatedAt
        : existing.askCreatedAt;

      isNew = isReopenedEpisode && !restored;
      if (isNew && isNextStep) this.forgetPushes(existing.id);
      // Keep the closed ask's ID and time together until the PR snapshot catches up.
      const heldByPr = keepStatus && existing.status === 'done' && existing.resolutionNote === 'pr_closed';
      input = {
        ...input, priority: nextPriority, score: nextScore, status: finalStatus,
        askMessageId: heldByPr ? existing.askMessageId : input.askMessageId,
        askCreatedAt: nextAskCreatedAt, snoozedUntil: finalSnoozedUntil,
        resolvedAt: finalResolvedAt, resolutionNote: finalResolutionNote, metadata: mergedMetadata,
      };
    }

    const id = existing?.id ?? input.id ?? newCardId();
    // Two cards never share their words' fingerprint. One that is worded like another keeps its own.
    const taken = existing && existing.fingerprint !== input.fingerprint && this.getCardByFingerprint(input.fingerprint);
    const columns = {
      fingerprint: taken ? existing!.fingerprint : input.fingerprint, kind: input.kind, workspace: input.workspace,
      priority: input.priority, base_priority: input.basePriority, score: input.score, status: input.status,
      title: input.title, summary: input.summary, body: input.body,
      recommended_default: input.recommendedDefault, default_deadline_pkt: input.defaultDeadlinePkt,
      due_at: input.dueAt ?? null, ask_message_id: input.askMessageId ?? null,
      reversible_default: input.reversibleDefault ? 1 : 0, items_json: JSON.stringify(input.items),
      thread_id: input.threadId, thread_title: input.threadTitle, thread_link: input.threadLink,
      source_ref: input.sourceRef, sender: input.sender, channel: input.channel,
      buried_turns: input.buriedTurns, ask_created_at: input.askCreatedAt,
      snoozed_until: input.snoozedUntil, resolved_at: input.resolvedAt, resolution_note: input.resolutionNote,
      applied_rule_ids_json: JSON.stringify(input.appliedRuleIds), metadata_json: JSON.stringify(input.metadata),
      reopened_at: reopenedAt, updated_at: existing?.updatedAt ?? now,
    };
    // Compare the final card as it would be read, including normalized legacy
    // items and the summary of any decisions the operator has yet to answer.
    const asCard = () => this.rowToCard({
      ...columns, id, manual_priority_override: existing?.manualPriorityOverride, group_id: existing?.groupId,
    });
    if (input.metadata.answeredDecisions) Object.assign(columns, this.decisionSummaryColumns(asCard()));
    if (existing) {
      if (isDeepStrictEqual(existing, asCard())) return { card: existing, isNew: false, changed: false };
      columns.updated_at = nextCardVersion(existing.updatedAt, nowMs);
      this.updateCardColumns(id, columns);
    } else {
      this.insertCard({ id, ...columns, group_id: input.groupId ?? null });
    }
    return { card: this.getCardById(id)!, isNew, changed: true };
  }

  private insertCard(row: Record<string, SQLInputValue>): void {
    const names = Object.keys(row);
    this.db.prepare(`INSERT INTO cards (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...Object.values(row));
    if (typeof row.fingerprint === 'string') {
      this.db.prepare('DELETE FROM pruned_cards WHERE fingerprint = ?').run(row.fingerprint);
    }
  }

  /**
   * `resolvedAt` is when a card was dealt with, if that was before now: for an answered one, when its
   * answer went out. The agent may ask the same again before the answer is written down, and that is new.
   */
  updateCardStatus(
    id: string,
    status: CardStatus,
    opts?: { resolutionNote?: string | null; snoozedUntil?: string | null; resolvedAt?: string }
  ): InboxCard | null {
    const now = new Date().toISOString();
    const resolvedAt = status === 'done' ? opts?.resolvedAt ?? now : status === 'hidden' ? now : null;
    this.db
      .prepare(
        `UPDATE cards SET status = ?, resolved_at = ?, resolution_note = ?, snoozed_until = ?, updated_at = ?, ${NOT_BY_WORDS} WHERE id = ?`
      )
      .run(
        status,
        resolvedAt,
        opts?.resolutionNote ?? null,
        opts?.snoozedUntil ?? null,
        now,
        id
      );
    const card = this.getCardById(id);
    if (status === 'done' && opts?.resolvedAt && card?.kind === 'outbound_draft' && typeof card.metadata.draftId === 'string') {
      this.answerDraft(card.metadata.draftId, id, opts.resolvedAt);
      this.releaseDraftsOf(card);
    }
    return card;
  }

  batchUpdateCardStatus(
    ids: string[],
    status: CardStatus,
    opts?: { snoozedUntil?: string | null; resolutionNote?: string | null }
  ): { updatedIds: string[]; previousStates: CardStateSnapshot[] } {
    const uniqueIds = Array.from(new Set(ids));
    const now = new Date().toISOString();
    const resolvedAt = status === 'done' || status === 'hidden' ? now : null;
    const snoozedUntil = status === 'snoozed' ? (opts?.snoozedUntil ?? null) : null;
    // Match upsertCard invariant: only done/hidden retain resolution_note across 30s sync passes
    const resolutionNote =
      status === 'done' || status === 'hidden' ? (opts?.resolutionNote ?? null) : null;
    const updatedIds: string[] = [];
    const previousStates: CardStateSnapshot[] = [];

    this.runInTransaction(() => {
      const sel = this.db.prepare(
        'SELECT id, status, snoozed_until, resolved_at, resolution_note, ask_message_id FROM cards WHERE id = ?'
      );
      const upd = this.db.prepare(
        `UPDATE cards SET status = ?, resolved_at = ?, resolution_note = ?, snoozed_until = ?, updated_at = ?, ${NOT_BY_WORDS} WHERE id = ?`
      );
      for (const id of uniqueIds) {
        const existing = sel.get(id) as
          | {
              id: string;
              status: string;
              snoozed_until: string | null;
              resolved_at: string | null;
              resolution_note: string | null;
              ask_message_id: string | null;
            }
          | undefined;
        if (!existing) continue;
        previousStates.push({
          id: String(existing.id),
          status: existing.status as CardStatus,
          snoozedUntil: existing.snoozed_until ? String(existing.snoozed_until) : null,
          resolvedAt: existing.resolved_at ? String(existing.resolved_at) : null,
          resolutionNote: existing.resolution_note ? String(existing.resolution_note) : null,
          expectedStatus: status,
          expectedSnoozedUntil: snoozedUntil,
          expectedResolutionNote: resolutionNote,
          // A reopened card that gets a newer ask looks the same in all of these.
          ...(status === 'open' && { expectedAskMessageId: existing.ask_message_id }),
        });
        upd.run(status, resolvedAt, resolutionNote, snoozedUntil, now, id);
        updatedIds.push(id);
      }
    });

    if (updatedIds.length > 0) {
      this.reconcileWorkstreamsFromOpenCards();
    }
    return { updatedIds, previousStates };
  }

  restoreCardStates(entries: CardStateSnapshot[]): { restoredCount: number; skippedCount: number } {
    const deduped = new Map<string, CardStateSnapshot>();
    for (const entry of entries) {
      if (!deduped.has(entry.id)) deduped.set(entry.id, entry);
    }
    const now = new Date().toISOString();
    let restoredCount = 0;
    let skippedCount = 0;
    this.runInTransaction(() => {
      // Lock against state-bearing columns (status, snoozed_until, resolution_note, the ask) rather than updated_at
      // so routine 30s background sync re-upserts do not break Undo while real status/decision changes are preserved.
      const updGuarded = this.db.prepare(
        `UPDATE cards
         SET status = ?, snoozed_until = ?, resolved_at = ?, resolution_note = ?, updated_at = ?, ${NOT_BY_WORDS}
         WHERE id = ?
           AND (? IS NULL OR status = ?)
           AND (? = 0 OR COALESCE(snoozed_until, '') = COALESCE(?, ''))
           AND (? = 0 OR COALESCE(resolution_note, '') = COALESCE(?, ''))
           AND (? = 0 OR COALESCE(ask_message_id, '') = COALESCE(?, ''))`
      );
      for (const entry of deduped.values()) {
        const expStatus = entry.expectedStatus ?? null;
        const checkSnooze = entry.expectedSnoozedUntil !== undefined ? 1 : 0;
        const expSnooze = entry.expectedSnoozedUntil ?? null;
        const checkNote = entry.expectedResolutionNote !== undefined ? 1 : 0;
        const expNote = entry.expectedResolutionNote ?? null;
        const checkAsk = entry.expectedAskMessageId !== undefined ? 1 : 0;
        const res = updGuarded.run(
          entry.status,
          entry.snoozedUntil ?? null,
          entry.resolvedAt ?? null,
          entry.resolutionNote ?? null,
          now,
          entry.id,
          expStatus,
          expStatus,
          checkSnooze,
          expSnooze,
          checkNote,
          expNote,
          checkAsk,
          entry.expectedAskMessageId ?? null
        );
        if (Number(res.changes) > 0) {
          restoredCount++;
        } else {
          skippedCount++;
        }
      }
    });
    if (restoredCount > 0) {
      this.reconcileWorkstreamsFromOpenCards();
    }
    return { restoredCount, skippedCount };
  }

  reconcileWorkstreamsFromOpenCards(): void {
    const workstreams = this.listWorkstreams();
    if (workstreams.length === 0) return;
    const openByThread = new Map<string, InboxCard[]>();
    for (const c of this.listCards('open')) {
      if (!c.threadId) continue;
      const arr = openByThread.get(c.threadId) ?? [];
      arr.push(c);
      openByThread.set(c.threadId, arr);
    }
    this.runInTransaction(() => {
      const upd = this.db.prepare(
        `UPDATE workstreams SET status = ?, blocked_on_me_count = ?, blocked_on_me_summary_json = ? WHERE id = ?`
      );
      for (const w of workstreams) {
        const openCards = openByThread.get(w.threadId) ?? [];
        const blockedSummary = openCards.map((c) => c.summary);
        const hasFailed = openCards.some((c) => c.kind === 'failed_run');
        const nextStatus: Workstream['status'] = hasFailed
          ? 'failed'
          : blockedSummary.length > 0
            ? 'needs_you'
            : w.hasActiveRun || Boolean(w.activeRun)
              ? 'running'
              : w.waitingOnOthersCount > 0
                ? 'waiting_others'
                : 'idle';
        upd.run(nextStatus, blockedSummary.length, JSON.stringify(blockedSummary), w.id);
      }
    });
  }

  updateCardPriorityAndScore(
    id: string,
    priority: Priority,
    score: number,
    appliedRuleIds: string[],
    manualOverride?: boolean
  ): InboxCard | null {
    const now = new Date().toISOString();
    if (manualOverride !== undefined) {
      this.db
        .prepare(
          `UPDATE cards SET priority = ?, score = ?, applied_rule_ids_json = ?, manual_priority_override = ?, updated_at = ? WHERE id = ?`
        )
        .run(priority, score, JSON.stringify(appliedRuleIds), manualOverride ? 1 : 0, now, id);
    } else {
      this.db
        .prepare(
          `UPDATE cards SET priority = ?, score = ?, applied_rule_ids_json = ?, updated_at = ? WHERE id = ?`
        )
        .run(priority, score, JSON.stringify(appliedRuleIds), now, id);
    }
    return this.getCardById(id);
  }

  resolveStaleConnectorAlerts(
    activeFingerprints: Set<string>,
    failedSourcePrefixes: string[] = []
  ): void {
    const now = new Date().toISOString();
    // Transition both open alerts AND manually dismissed done alerts to recovered_automatically
    // once the outage clears, skipping alerts whose collector source failed to read this tick.
    const rows = this.db
      .prepare(
        `SELECT id, fingerprint, status, resolution_note, source_ref FROM cards WHERE kind = 'connector_alert' AND status IN ('open', 'done')`
      )
      .all() as {
      id: string;
      fingerprint: string;
      status: string;
      resolution_note: string | null;
      source_ref: string | null;
    }[];
    for (const row of rows) {
      // Automation requires a positive recovery signal. A missing or degraded check is insufficient.
      if (row.id.startsWith('auto-health:') || activeFingerprints.has(row.fingerprint)) continue;
      const src = row.source_ref ?? '';
      if (failedSourcePrefixes.some((p) => src.startsWith(p))) continue;
      if (row.status === 'open' || row.resolution_note !== 'recovered_automatically') {
        this.db
          .prepare(
            `UPDATE cards SET status = 'done', resolved_at = COALESCE(resolved_at, ?), resolution_note = 'recovered_automatically', updated_at = ? WHERE id = ?`
          )
          .run(now, now, row.id);
      }
    }
  }

  hasUnscopedPendingDraftComms(
    threadId: string,
    contact: string | null,
    channel: string | null,
    expectedBody: string | null
  ): boolean {
    const recipient = normalizeContact(contact);
    if (!threadId || !recipient) return false;
    const expectedChannel = channel ? normalizeCommsChannel(channel).toLowerCase() : null;
    const expectedNorm = expectedBody ? expectedBody.trim().replace(/\s+/g, ' ') : null;
    const rows = this.db
      .prepare(
        `SELECT contact, channel, full_text FROM comms_items
         WHERE thread_id = ? AND direction = 'outbound_draft'
           AND state = 'pending_review' AND source_message_id IS NULL`
      )
      .all(threadId) as { contact: string; channel: string; full_text: string }[];
    for (const row of rows) {
      if (normalizeContact(row.contact) !== recipient) continue;
      if (expectedChannel && normalizeCommsChannel(String(row.channel ?? '')).toLowerCase() !== expectedChannel) {
        continue;
      }
      if (expectedNorm && String(row.full_text ?? '').trim().replace(/\s+/g, ' ') !== expectedNorm) {
        continue;
      }
      return true;
    }
    return false;
  }

  hasPendingDraftCommsForCard(card: InboxCard): boolean {
    if (!card.threadId || card.kind !== 'outbound_draft') return false;
    const draftIds = draftIdsOf(card.metadata);
    if (draftIds.length) return draftIds.some((id) => this.isDraftWaiting(id));
    const contact =
      typeof card.metadata.draftContact === 'string'
        ? card.metadata.draftContact
        : typeof card.metadata.recipient === 'string'
          ? card.metadata.recipient
          : typeof card.metadata.contact === 'string'
            ? card.metadata.contact
            : null;
    const channel = typeof card.metadata.draftChannel === 'string' ? card.metadata.draftChannel : null;
    const body =
      typeof card.metadata.draftBody === 'string'
        ? card.metadata.draftBody
        : typeof card.metadata.draftText === 'string'
          ? card.metadata.draftText
          : null;
    const recipient = normalizeContact(contact);
    if (!recipient) return false;
    const expectedChannel = channel ? normalizeCommsChannel(channel).toLowerCase() : null;
    const expectedNorm = body ? body.trim().replace(/\s+/g, ' ') : null;
    const rows = this.db
      .prepare(
        `SELECT contact, channel, full_text, source_message_id FROM comms_items
         WHERE thread_id = ? AND direction = 'outbound_draft' AND state = 'pending_review'`
      )
      .all(card.threadId) as {
      contact: string;
      channel: string;
      full_text: string;
      source_message_id: string | null;
    }[];
    for (const row of rows) {
      if (normalizeContact(row.contact) !== recipient) continue;
      if (expectedChannel && normalizeCommsChannel(String(row.channel ?? '')).toLowerCase() !== expectedChannel) {
        continue;
      }
      if (card.askMessageId && row.source_message_id && String(row.source_message_id) !== card.askMessageId) {
        continue;
      }
      if (expectedNorm && String(row.full_text ?? '').trim().replace(/\s+/g, ' ') !== expectedNorm) {
        continue;
      }
      return true;
    }
    return false;
  }

  hasLegacyOutboundDraftCard(item: CommsItem): boolean {
    if (!item.threadId || item.direction !== 'outbound_draft') return false;
    const rows = this.db
      .prepare(
        `SELECT * FROM cards WHERE thread_id = ? AND kind = 'outbound_draft'
         AND workspace = ? AND status IN ('open', 'snoozed')`
      )
      .all(item.threadId, item.workspace);
    const itemContact = normalizeContact(item.contact);
    const itemChannel = normalizeCommsChannel(item.channel).toLowerCase();
    const itemBodyNorm = item.fullText.trim().replace(/\s+/g, ' ');
    for (const row of rows) {
      const card = this.rowToCard(row);
      const linkedId = card.metadata.commsId ?? card.metadata.draftId;
      if (linkedId) continue;
      const recipient = normalizeContact(
        card.metadata.draftContact ?? card.metadata.recipient ?? card.metadata.contact
      );
      if (!recipient || recipient !== itemContact) continue;
      const cardChannelRaw =
        typeof card.metadata.draftChannel === 'string'
          ? normalizeCommsChannel(card.metadata.draftChannel).toLowerCase()
          : null;
      if (cardChannelRaw && cardChannelRaw !== itemChannel) continue;
      const cardBodyRaw =
        typeof card.metadata.draftBody === 'string'
          ? card.metadata.draftBody
          : typeof card.metadata.draftText === 'string'
            ? card.metadata.draftText
            : null;
      if (cardBodyRaw && cardBodyRaw.trim().replace(/\s+/g, ' ') !== itemBodyNorm) continue;
      return true;
    }
    return false;
  }

  /**
   * The drafts of a thread this inbox has, those that wait first. One a person confirmed or put away is
   * among them, and so is one whose machine is away.
   */
  threadDrafts(threadId: string): CommsItem[] {
    const here = this.db.prepare(
      `SELECT * FROM comms_items WHERE direction = 'outbound_draft' AND thread_id = ? ORDER BY state = 'pending_review' DESC, created_at DESC, id`
    ).all(threadId) as Record<string, unknown>[];
    return [...this.awayDrafts('thread_id', threadId), ...here.map((row) => this.rowToComms(row))];
  }

  private awayDrafts(column: 'thread_id' | 'environment_id', value: string): CommsItem[] {
    const rows = this.db.prepare(`SELECT thread_id AS threadId, item_json AS item FROM away_drafts WHERE ${column} = ?`).all(value);
    return (rows as { threadId: string; item: string }[]).map(({ threadId, item }) => ({ ...JSON.parse(item), threadId }));
  }

  /** Puts the waiting drafts of a machine's threads aside, where no list or count sees them. Returns how many. */
  takeDraftsAway(environmentId: string): number {
    const link = `t3-thread://v2/${environmentId}/`;
    const rows = this.db.prepare(
      `SELECT id FROM comms_items WHERE direction = 'outbound_draft' AND state = 'pending_review' AND substr(thread_link, 1, ?) = ?`
    ).all(link.length, link) as { id: string }[];
    if (rows.length) {
      this.transaction(() => {
        const keep = this.db.prepare('INSERT OR REPLACE INTO away_drafts (id, environment_id, thread_id, item_json, away_since) VALUES (?, ?, ?, ?, ?)');
        const take = this.db.prepare('DELETE FROM comms_items WHERE id = ?');
        const now = new Date().toISOString();
        for (const { id } of rows) {
          const item = this.getCommsById(id)!;
          keep.run(id, environmentId, item.threadId, JSON.stringify(item), now);
          take.run(id);
        }
      });
    }
    return rows.length;
  }

  /** Puts them back into Comms as they were, except those a person closed meanwhile. Returns how many. */
  bringDraftsBack(environmentId: string): number {
    const items = this.awayDrafts('environment_id', environmentId);
    if (items.length) {
      this.transaction(() => {
        for (const item of items) this.upsertCommsItem(item);
        this.db.prepare('DELETE FROM away_drafts WHERE environment_id = ?').run(environmentId);
      });
    }
    return items.length;
  }

  /** Forgets the drafts of machines that have been away for so many days. */
  pruneAwayDrafts(retentionDays: number): void {
    this.db.prepare('DELETE FROM away_drafts WHERE away_since < ?').run(new Date(Date.now() - retentionDays * 86_400_000).toISOString());
  }

  /**
   * This computer's threads go by T3's own ID. What was filed under `prefix`, before that machine turned
   * out to be this computer, goes by it too, so a draft keeps its row and the notes sent about it.
   */
  renameThreads(prefix: string): void {
    for (const table of ['comms_items', 'away_drafts', 'dispatched_replies', 'own_t3_messages']) {
      this.db.prepare(`UPDATE OR IGNORE ${table} SET thread_id = substr(thread_id, ?) WHERE substr(thread_id, 1, ?) = ?`)
        .run(prefix.length + 1, prefix.length, prefix);
    }
  }

  /** What the thread's other drafts for the same person and channel say, also those already closed. */
  otherDraftTexts(draft: { id: string | null; threadId: string; contact: string; channel: string }): string[] {
    const rows = this.db.prepare(
      `SELECT id, contact, channel, full_text FROM comms_items WHERE thread_id = ? AND direction = 'outbound_draft'`
    ).all(draft.threadId) as { id: string; contact: string; channel: string; full_text: string }[];
    const to = (d: { contact: string; channel: string }) =>
      `${normalizeContact(d.contact)}::${normalizeCommsChannel(d.channel).toLowerCase()}`;
    return rows.filter((r) => r.id !== draft.id && to(r) === to(draft)).map((r) => r.full_text);
  }

  /** What nobody answered on a card: all of it, what says it is about a draft, and how the drafts of its message stand. */
  private unanswered(card: InboxCard): { all: number; left: number; aboutDrafts: number; drafts: number; waiting: number } {
    const { items: answered } = extractDecisionProgress(card);
    const items = allItems(card);
    const left = items.filter((_, i) => !answered[i]);
    const aboutDrafts = left.filter(({ ask }) =>
      THE_DRAFTS.test(ask) || inferCardKindAndPriority('NEEDS YOU', ask.replace(/\bdrafts\b/gi, 'draft'), false).kind === 'outbound_draft');
    const { drafts, waiting } = this.db.prepare(
      `SELECT count(*) AS drafts, count(CASE WHEN state = 'pending_review' THEN 1 END) AS waiting FROM comms_items
       WHERE thread_id = ? AND source_message_id = ? AND direction = 'outbound_draft'`
    ).get(card.threadId ?? null, card.askMessageId ?? null) as { drafts: number; waiting: number };
    return { all: items.length, left: left.length, aboutDrafts: aboutDrafts.length, drafts, waiting };
  }

  /**
   * Whether a card asks for more than the drafts of its message: something that nobody answered and that does
   * not say it is about a draft, or more that do than there are drafts.
   */
  private asksBesideDrafts(card: InboxCard): boolean {
    const { left, aboutDrafts, drafts } = this.unanswered(card);
    return aboutDrafts < left || aboutDrafts > drafts;
  }

  /**
   * Whether more than one question of a card still waits. The one about a draft does not once that draft was
   * confirmed, sent back or put away in Comms.
   */
  asksSeveral(card: InboxCard): boolean {
    const { all, left, aboutDrafts, drafts, waiting } = this.unanswered(card);
    // A card that shows a draft asks about it, also when no question says so.
    const asked = aboutDrafts || (card.kind === 'outbound_draft' && left === all ? 1 : 0);
    return left - Math.max(0, Math.min(asked, drafts) - waiting) > 1;
  }

  /** Whether nothing else on a card waits once this draft of it is dealt with. With `onlyAsk` it has to ask for one thing alone. */
  isLastOfCard(card: InboxCard, draftId: string | null, onlyAsk: boolean): boolean {
    return !draftIdsOf(card.metadata).some((id) => id !== draftId && this.isDraftWaiting(id)) &&
      !(allItems(card).length > 1 && (onlyAsk || this.asksBesideDrafts(card)));
  }

  /**
   * Closes the Inbox card that shows this draft, once none of the others on it waits. One that asks for more than
   * the drafts of its message stays open: nobody answered the rest. With `onlyAsk` it has to ask for one thing
   * alone. `resolvedAt` is when the agent was told, if that was before now.
   */
  closeDraftCards(
    item: CommsItem, resolutionNote: string, { onlyAsk = false, resolvedAt }: { onlyAsk?: boolean; resolvedAt?: string } = {}
  ): void {
    if (!item.threadId || item.direction !== 'outbound_draft') return;
    const rows = this.db.prepare(
      `SELECT * FROM cards WHERE thread_id = ? AND kind = 'outbound_draft'
       AND workspace = ? AND status IN ('open', 'snoozed')`
    ).all(item.threadId, item.workspace);
    const itemBodyNorm = item.fullText.trim().replace(/\s+/g, ' ');
    const itemChannelNorm = item.channel.trim().toLowerCase();
    for (const row of rows) {
      const card = this.rowToCard(row);
      const draftIds = draftIdsOf(card.metadata);
      const recipient = normalizeContact(card.metadata.draftContact ?? card.metadata.recipient ?? card.metadata.contact);
      const cardBodyRaw =
        typeof card.metadata.draftBody === 'string'
          ? card.metadata.draftBody
          : typeof card.metadata.draftText === 'string'
            ? card.metadata.draftText
            : null;
      const cardChannelRaw =
        typeof card.metadata.draftChannel === 'string' ? card.metadata.draftChannel.trim().toLowerCase() : null;
      if (draftIds.length) {
        if (!draftIds.includes(item.id)) continue;
        // The card keeps the words of the first. One of the two can have masked words, when the history reader and
        // the link both brought the draft, or only its beginning.
        const first = draftIds[0] === item.id;
        if (first && cardBodyRaw && !sameWords(cardBodyRaw, item.fullText) && !sameStart(cardBodyRaw, item.fullText)) continue;
        if (first && cardChannelRaw && cardChannelRaw !== itemChannelNorm) continue;
      } else {
        if (!recipient || recipient !== normalizeContact(item.contact)) continue;
        if (cardChannelRaw && cardChannelRaw !== itemChannelNorm) continue;
        if (cardBodyRaw && cardBodyRaw.trim().replace(/\s+/g, ' ') !== itemBodyNorm) continue;
        if (item.sourceMessageId && card.askMessageId && item.sourceMessageId !== card.askMessageId) continue;
      }
      if (!this.isLastOfCard(card, item.id, onlyAsk)) continue;
      this.updateCardStatus(card.id, 'done', { resolutionNote, resolvedAt });
    }
    this.reconcileWorkstreamsFromOpenCards();
  }

  /**
   * Settles any open or snoozed card item whose plan-read brought message shares this Comms draft.
   * On confirmation (`approved_sent`), marks the matching item answered and closes the card once no
   * other item waits. On archive (`onlyAsk`), closes the card only when that draft is its sole open item.
   * Returns the IDs of cards closed to `done` by this call.
   */
  settleBroughtDraftOnCards(
    item: CommsItem,
    action: 'approved_sent' | 'archive',
    resolutionNote: string,
    { onlyAsk = false, resolvedAt }: { onlyAsk?: boolean; resolvedAt?: string } = {}
  ): string[] {
    if (!item.threadId || item.direction !== 'outbound_draft') return [];
    const rows = this.db.prepare(
      `SELECT * FROM cards WHERE thread_id = ? AND workspace = ? AND status IN ('open', 'snoozed')`
    ).all(item.threadId, item.workspace);
    let threadDrafts: CommsItem[] | null = null;
    let matchableDrafts: CommsItem[] | null = null;
    const getThreadDrafts = (): CommsItem[] => (threadDrafts ??= this.threadDrafts(item.threadId!));
    const getMatchableDrafts = (): CommsItem[] =>
      (matchableDrafts ??= getThreadDrafts().map((d) =>
        d.id === item.id && d.state === 'approved' ? { ...d, state: 'pending_review' as const } : d
      ));
    const nowIso = resolvedAt ?? new Date().toISOString();
    let changed = false;
    const closedCardIds: string[] = [];
    for (const row of rows) {
      const card = this.rowToCard(row);
      const items = allItems(card);
      if (!items.some((entry) => entry.reading?.brings.some((b) => b.what === 'message'))) continue;
      const progress = extractDecisionProgress(card);
      const matchesBrought = (brought: NonNullable<InboxCard['items'][number]['reading']>['brings'][number]): boolean => {
        if (brought.what !== 'message') return false;
        if (brought.draftId) return brought.draftId === item.id;
        return card.threadId ? findDraftForMessage(card, brought, getMatchableDrafts())?.id === item.id : false;
      };
      const matched: number[] = [];
      for (let i = 0; i < items.length; i += 1) {
        if (progress.items[i]) continue;
        const messageBrings = items[i]?.reading?.brings.filter((b) => b.what === 'message') ?? [];
        if (messageBrings.length === 0 || !messageBrings.some(matchesBrought)) continue;
        // When an item brings several messages, do not mark the whole item sent or archived while another message on it still waits.
        const othersSettled = messageBrings.every((brought) => {
          if (matchesBrought(brought)) return true;
          const otherDraft =
            (brought.draftId ? this.getCommsById(brought.draftId) : null) ??
            findDraftForMessage(card, brought, getThreadDrafts());
          return action === 'approved_sent'
            ? otherDraft?.state === 'approved'
            : !otherDraft || otherDraft.state !== 'pending_review';
        });
        if (othersSettled) matched.push(i);
      }
      if (matched.length === 0) continue;
      const openIndices = items.map((_, index) => index).filter((index) => !progress.items[index]);
      if (action === 'archive') {
        if (onlyAsk && openIndices.some((index) => !matched.includes(index))) continue;
        this.updateCardStatus(card.id, 'done', { resolutionNote, resolvedAt: nowIso });
        closedCardIds.push(card.id);
        changed = true;
        continue;
      }
      for (const index of matched) {
        const cardItem = items[index]!;
        const msgs = cardItem.reading?.brings.filter((b) => b.what === 'message') ?? [];
        progress.items[index] = {
          choice: 'offered',
          text: msgs.length > 0 ? msgs.map((msg) => sentWords(msg.to, msg.text)).join('\n') : 'Confirmed sent.',
          answeredAt: nowIso,
          itemHash: hashDecisionItem(cardItem),
          itemNumber: cardItem.itemNumber ?? index + 1,
        };
        progress.revisions[index] = nowIso;
        if (progress.moved) delete progress.moved[index];
        if (progress.held) delete progress.held[index];
      }
      this.updateCardMetadata(card.id, { ...card.metadata, answeredDecisions: progress });
      const stillOpen = items.some((_, index) => !progress.items[index]);
      if (!stillOpen) {
        this.updateCardStatus(card.id, 'done', { resolutionNote, resolvedAt: nowIso });
        closedCardIds.push(card.id);
      }
      changed = true;
    }
    if (changed) this.reconcileWorkstreamsFromOpenCards();
    return closedCardIds;
  }

  /**
   * These cards were closed or opened again. The drafts a card shows go with it: closed with a closed
   * card, waiting again with an open one, whatever answered them before. A confirmed draft stays confirmed.
   * Never archives a draft still referenced by another open or snoozed card in the same thread, and a
   * non-draft card never archives an unrelated earlier formatted draft block.
   */
  moveDraftsWithCards(cardIds: readonly string[]): void {
    const forgetAnswer = this.db.prepare('UPDATE dispatched_replies SET answered_draft_id = NULL WHERE answered_draft_id = ?');
    const movedSet = new Set(cardIds);
    for (const id of cardIds) {
      const card = this.getCardById(id);
      if (!card) continue;
      const linked = this.cardDraftIds(card, { onlyUnansweredBrought: true });
      if (linked.length === 0) continue;
      const closed = card.status === 'done' || card.status === 'hidden';
      let otherActiveDraftIds: Set<string> | null = null;
      const isNeededByAnotherCard = (draftId: string): boolean => {
        if (!card.threadId) return false;
        if (!otherActiveDraftIds) {
          otherActiveDraftIds = new Set<string>();
          const others = this.db
            .prepare(`SELECT * FROM cards WHERE thread_id = ? AND status IN ('open', 'snoozed')`)
            .all(card.threadId) as Record<string, unknown>[];
          for (const row of others) {
            if (movedSet.has(String(row.id))) continue;
            const other = this.rowToCard(row);
            for (const otherDraftId of this.cardDraftIds(other, { onlyUnansweredBrought: true })) {
              otherActiveDraftIds.add(otherDraftId);
            }
          }
        }
        return otherActiveDraftIds.has(draftId);
      };
      let answered = false;
      for (const draftId of linked) {
        const draft = this.getCommsById(draftId);
        if (draft?.direction !== 'outbound_draft') continue;
        // A non-draft card only owns draft_read_ rows or a formatted draft from its own ask message that its reading linked.
        if (
          card.kind !== 'outbound_draft' &&
          !draft.id.startsWith(READ_DRAFT_PREFIX) &&
          draft.sourceMessageId !== card.askMessageId
        ) {
          continue;
        }
        if (closed && isNeededByAnotherCard(draftId)) continue;
        if (draft.state === (closed ? 'pending_review' : 'archived')) {
          this.updateCommsState(draftId, closed ? 'archived' : 'pending_review');
        }
        if (!closed && forgetAnswer.run(draftId).changes) answered = true;
      }
      // A sync that is reading now still knows the answer, so the drafts are held.
      if (answered) this.holdDraftsOf(card);
    }
  }

  /**
   * The person closed or reopened these cards by hand. Their drafts go with them. What is open again keeps
   * the time: from now on only an answer or something newer from the agent closes it, so each step of a
   * sync that closes a card looks at this time. `since` is an earlier one, for words that turned out to leave it open.
   */
  movedByHand(cardIds: readonly string[], since = new Date().toISOString()): void {
    this.moveDraftsWithCards(cardIds);
    const note = this.db.prepare("UPDATE cards SET reopened_at = MAX(COALESCE(reopened_at, ''), ?) WHERE id = ? AND status IN ('open', 'snoozed')");
    // A sync that is reading now does not know of it yet.
    for (const id of cardIds) if (note.run(since, id).changes) this.holdDraftsOf(this.getCardById(id)!, SYNC_READS_MS);
  }

  findPairedOutboundDraftCardIds(item: {
    id: string;
    threadId: string | null;
    contact: string;
    channel: string;
    fullText: string;
    sourceMessageId?: string | null;
  }): string[] {
    if (!item.threadId) return [];
    const targetContact = normalizeContact(item.contact);
    const targetChannel = normalizeCommsChannel(item.channel).toLowerCase();
    const targetBody = item.fullText.trim().replace(/\s+/g, ' ');
    const rows = this.db
      .prepare(
        `SELECT id, ask_message_id, metadata_json FROM cards
         WHERE thread_id = ? AND kind = 'outbound_draft'`
      )
      .all(item.threadId) as { id: string; ask_message_id: string | null; metadata_json: string }[];
    const ids: string[] = [];
    for (const row of rows) {
      let meta: Record<string, unknown> = {};
      try {
        meta = JSON.parse(row.metadata_json || '{}');
      } catch {
        meta = {};
      }
      const draftIds = draftIdsOf(meta);
      if (draftIds.length) {
        if (draftIds.includes(item.id)) ids.push(row.id);
        continue;
      }
      if (item.sourceMessageId && row.ask_message_id && row.ask_message_id !== item.sourceMessageId) continue;
      const metaContact =
        typeof meta.draftContact === 'string'
          ? meta.draftContact
          : typeof meta.recipient === 'string'
            ? meta.recipient
            : typeof meta.contact === 'string'
              ? meta.contact
              : '';
      const metaChannel = typeof meta.draftChannel === 'string' ? meta.draftChannel : '';
      const metaBody =
        typeof meta.draftBody === 'string'
          ? meta.draftBody
          : typeof meta.draftText === 'string'
            ? meta.draftText
            : '';
      if (
        normalizeContact(metaContact) === targetContact &&
        (!metaChannel || normalizeCommsChannel(metaChannel).toLowerCase() === targetChannel) &&
        metaBody.trim().replace(/\s+/g, ' ') === targetBody &&
        ((item.sourceMessageId && row.ask_message_id === item.sourceMessageId) ||
          (!item.sourceMessageId && !row.ask_message_id))
      ) {
        ids.push(row.id);
      }
    }
    return ids;
  }

  findPairedOutboundDraftCommsIds(card: {
    threadId: string | null;
    askMessageId?: string | null;
    metadata: Record<string, unknown>;
  }): string[] {
    if (!card.threadId) return [];
    const draftIds = draftIdsOf(card.metadata);
    if (draftIds.length) return draftIds;
    const metaContact =
      typeof card.metadata.draftContact === 'string'
        ? card.metadata.draftContact
        : typeof card.metadata.recipient === 'string'
          ? card.metadata.recipient
          : typeof card.metadata.contact === 'string'
            ? card.metadata.contact
            : '';
    const metaChannel = typeof card.metadata.draftChannel === 'string' ? card.metadata.draftChannel : '';
    const metaBody =
      typeof card.metadata.draftBody === 'string'
        ? card.metadata.draftBody
        : typeof card.metadata.draftText === 'string'
          ? card.metadata.draftText
          : '';
    const targetContact = normalizeContact(metaContact);
    const targetChannel = metaChannel ? normalizeCommsChannel(metaChannel).toLowerCase() : null;
    const targetBody = metaBody.trim().replace(/\s+/g, ' ');
    if (!targetContact || !targetBody) return [];
    const rows = this.db
      .prepare(
        `SELECT id, contact, channel, full_text, source_message_id FROM comms_items
         WHERE thread_id = ? AND direction = 'outbound_draft'`
      )
      .all(card.threadId) as {
      id: string;
      contact: string;
      channel: string;
      full_text: string;
      source_message_id: string | null;
    }[];
    const ids: string[] = [];
    for (const row of rows) {
      if (card.askMessageId && row.source_message_id && row.source_message_id !== card.askMessageId) continue;
      if (normalizeContact(row.contact) !== targetContact) continue;
      if (targetChannel && normalizeCommsChannel(row.channel).toLowerCase() !== targetChannel) continue;
      if (row.full_text.trim().replace(/\s+/g, ' ') !== targetBody) continue;
      if (
        (card.askMessageId && row.source_message_id === card.askMessageId) ||
        (!card.askMessageId && !row.source_message_id)
      ) {
        ids.push(row.id);
      }
    }
    return ids;
  }

  isMessageDispatchedByOtherCard(
    threadId: string,
    messageId: string,
    excludeCardIds: readonly string[],
    opts?: {
      messageHash?: string;
      minTimestampMs?: number;
      echoMs?: number;
      priorMatchingEchoes?: readonly { id: string; ms: number }[];
    }
  ): boolean {
    const excluded = new Set(excludeCardIds.filter(Boolean));
    if (messageId) {
      const byId = this.db
        .prepare(`SELECT card_id FROM dispatched_replies WHERE thread_id = ? AND message_id = ?`)
        .all(threadId, messageId) as { card_id: string | null }[];
      if (byId.some((r) => !r.card_id || !excluded.has(r.card_id))) {
        return true;
      }
    }
    if (opts?.messageHash) {
      const byHash = this.db
        .prepare(
          `SELECT card_id, created_at FROM dispatched_replies
           WHERE thread_id = ? AND message_id IS NULL AND message_hash = ?`
        )
        .all(threadId, opts.messageHash) as { card_id: string | null; created_at: string }[];
      const otherDispTimes: number[] = [];
      for (const r of byHash) {
        if (r.card_id && excluded.has(r.card_id)) continue;
        const ms = Date.parse(r.created_at);
        if (!Number.isFinite(ms)) continue;
        const ceilOk =
          opts.echoMs === undefined ||
          !Number.isFinite(opts.echoMs) ||
          ms <= opts.echoMs + 5_000;
        if (ceilOk) otherDispTimes.push(ms);
      }
      if (otherDispTimes.length > 0) {
        otherDispTimes.sort((a, b) => a - b);
        const knownIdRows = this.db
          .prepare(
            `SELECT message_id FROM dispatched_replies
             WHERE thread_id = ? AND message_id IS NOT NULL`
          )
          .all(threadId) as { message_id: string }[];
        const knownMessageIds = new Set(knownIdRows.map((r) => r.message_id));
        // Never allow an echo already owned by an exact message_id dispatch to consume a separate null-ID dispatch.
        const priorEchoes = [...(opts.priorMatchingEchoes ?? [])]
          .filter((e) => Number.isFinite(e.ms) && (!e.id || !knownMessageIds.has(e.id)))
          .map((e) => e.ms)
          .sort((a, b) => a - b);
        let echoCursor = 0;
        for (const dispMs of otherDispTimes) {
          while (echoCursor < priorEchoes.length && priorEchoes[echoCursor] < dispMs - 5_000) {
            echoCursor++;
          }
          if (echoCursor < priorEchoes.length) {
            // This older null-ID dispatch already appeared as an earlier echo in the timeline.
            echoCursor++;
          } else {
            return true;
          }
        }
      }
    }
    return false;
  }

  hasOtherConfirmActivityOnThread(
    threadId: string,
    excludeCardIds: readonly string[],
    excludeCommsIds: readonly string[],
    sinceIso: string,
    excludeReceiptKeys: readonly string[] = []
  ): boolean {
    const sinceMs = Date.parse(sinceIso);
    if (!Number.isFinite(sinceMs)) return true;
    const excludedCards = new Set(excludeCardIds.filter(Boolean));
    const excludedComms = new Set(excludeCommsIds.filter(Boolean));
    try {
      // Count only outbound-draft confirmation dispatches so answering an unrelated decision card
      // on the same thread never blocks reconciling a draft confirmation.
      const dispatches = this.db
        .prepare(
          `SELECT d.card_id, d.created_at, c.kind FROM dispatched_replies d
           LEFT JOIN cards c ON c.id = d.card_id
           WHERE d.thread_id = ?`
        )
        .all(threadId) as { card_id: string | null; created_at: string; kind: string | null }[];
      for (const r of dispatches) {
        if (r.kind && r.kind !== 'outbound_draft') continue;
        if (r.card_id && excludedCards.has(r.card_id)) continue;
        const ms = Date.parse(r.created_at);
        if (Number.isFinite(ms) && ms >= sinceMs) return true;
      }
      const threadComms = this.db
        .prepare(
          `SELECT id, state, updated_at FROM comms_items
           WHERE thread_id = ? AND direction = 'outbound_draft'`
        )
        .all(threadId) as { id: string; state: string; updated_at: string }[];
      const siblingCommsIds = new Set<string>();
      for (const r of threadComms) {
        if (excludedComms.has(r.id)) continue;
        siblingCommsIds.add(r.id);
        if (r.state === 'approved') {
          const ms = Date.parse(r.updated_at);
          if (Number.isFinite(ms) && ms >= sinceMs) return true;
        }
      }
      const threadCards = this.db
        .prepare(
          `SELECT id, status, resolved_at, updated_at FROM cards
           WHERE thread_id = ? AND kind = 'outbound_draft'`
        )
        .all(threadId) as { id: string; status: string; resolved_at: string | null; updated_at: string }[];
      const siblingCardIds = new Set<string>();
      for (const r of threadCards) {
        if (excludedCards.has(r.id)) continue;
        siblingCardIds.add(r.id);
        if (r.status === 'done') {
          const ms = Date.parse(r.resolved_at ?? r.updated_at);
          if (Number.isFinite(ms) && ms >= sinceMs) return true;
        }
      }
      const excludedKeys = new Set(excludeReceiptKeys);
      const receipts = this.db
        .prepare(`SELECT receipt_key, created_at FROM t3_confirm_receipts`)
        .all() as { receipt_key: string; created_at: string }[];
      for (const r of receipts) {
        if (excludedKeys.has(r.receipt_key)) continue;
        const ms = Date.parse(r.created_at);
        if (!Number.isFinite(ms) || ms < sinceMs) continue;
        if (
          r.receipt_key.startsWith(`draft-src:${threadId}::`) ||
          r.receipt_key.startsWith(`legacy-draft-content:${threadId}::`)
        ) {
          return true;
        }
        if (r.receipt_key.startsWith('draft-id:')) {
          const draftId = r.receipt_key.slice('draft-id:'.length).split('::')[0];
          if (siblingCommsIds.has(draftId)) return true;
        }
        if (r.receipt_key.startsWith('card-confirm:')) {
          const cardId = r.receipt_key.slice('card-confirm:'.length).split('::')[0];
          if (siblingCardIds.has(cardId)) return true;
        }
      }
    } catch {
      return true;
    }
    return false;
  }

  getThreadDraftAmbiguity(
    threadId: string,
    target: {
      excludeCardIds: readonly string[];
      excludeCommsIds: readonly string[];
      sinceIso: string;
      sourceMessageId: string | null;
      contact: string | null;
      channel: string | null;
      fullText: string | null;
    }
  ): { hasAnySibling: boolean; hasSameContactSibling: boolean } {
    const sinceMs = Date.parse(target.sinceIso);
    const excludedCards = new Set(target.excludeCardIds.filter(Boolean));
    const excludedComms = new Set(target.excludeCommsIds.filter(Boolean));
    const targetContact = normalizeContact(target.contact);
    const targetChannel = target.channel ? normalizeCommsChannel(target.channel).toLowerCase() : null;
    const targetBody = target.fullText?.trim().replace(/\s+/g, ' ') ?? null;
    let hasAnySibling = false;
    let hasSameContactSibling = false;

    const isSameDraft = (candidate: {
      contact: string | null;
      channel: string | null;
      body: string | null;
      sourceMessageId: string | null;
    }): boolean => {
      if (target.sourceMessageId && candidate.sourceMessageId) {
        if (target.sourceMessageId !== candidate.sourceMessageId) return false;
      }
      const candContact = normalizeContact(candidate.contact);
      if (targetContact && candContact && targetContact !== candContact) return false;
      const candChannel = candidate.channel ? normalizeCommsChannel(candidate.channel).toLowerCase() : null;
      if (targetChannel && candChannel && targetChannel !== candChannel) return false;
      const candBody = candidate.body?.trim().replace(/\s+/g, ' ') ?? null;
      if (targetBody && candBody && targetBody !== candBody) return false;
      return Boolean(
        (target.sourceMessageId && candidate.sourceMessageId === target.sourceMessageId) ||
          (targetContact && candContact === targetContact && targetBody && candBody === targetBody)
      );
    };

    try {
      const commsRows = this.db
        .prepare(
          `SELECT id, state, updated_at, contact, channel, full_text, source_message_id FROM comms_items
           WHERE thread_id = ? AND direction = 'outbound_draft'`
        )
        .all(threadId) as {
        id: string;
        state: string;
        updated_at: string;
        contact: string;
        channel: string;
        full_text: string;
        source_message_id: string | null;
      }[];
      for (const row of commsRows) {
        if (excludedComms.has(row.id)) continue;
        // Ignore historical drafts already resolved before the current reservation timestamp.
        const rowUpdatedMs = Date.parse(row.updated_at);
        if (row.state !== 'pending_review' && Number.isFinite(sinceMs) && Number.isFinite(rowUpdatedMs) && rowUpdatedMs < sinceMs) {
          continue;
        }
        if (
          isSameDraft({
            contact: row.contact,
            channel: row.channel,
            body: row.full_text,
            sourceMessageId: row.source_message_id,
          })
        ) {
          continue;
        }
        hasAnySibling = true;
        if (targetContact && normalizeContact(row.contact) === targetContact) {
          hasSameContactSibling = true;
        }
      }

      const cardRows = this.db
        .prepare(
          `SELECT id, status, resolved_at, updated_at, ask_message_id, metadata_json FROM cards
           WHERE thread_id = ? AND kind = 'outbound_draft' AND status != 'hidden'`
        )
        .all(threadId) as {
        id: string;
        status: string;
        resolved_at: string | null;
        updated_at: string;
        ask_message_id: string | null;
        metadata_json: string;
      }[];
      for (const row of cardRows) {
        if (excludedCards.has(row.id)) continue;
        // Ignore historical draft cards already closed before the current reservation timestamp.
        const rowActivityMs = Date.parse(row.resolved_at ?? row.updated_at);
        if (
          row.status !== 'open' &&
          row.status !== 'snoozed' &&
          Number.isFinite(sinceMs) &&
          Number.isFinite(rowActivityMs) &&
          rowActivityMs < sinceMs
        ) {
          continue;
        }
        let meta: Record<string, unknown> = {};
        try {
          meta = JSON.parse(row.metadata_json || '{}');
        } catch {
          meta = {};
        }
        if (draftIdsOf(meta).some((id) => excludedComms.has(id))) continue;
        const metaContact =
          typeof meta.draftContact === 'string'
            ? meta.draftContact
            : typeof meta.recipient === 'string'
              ? meta.recipient
              : typeof meta.contact === 'string'
                ? meta.contact
                : null;
        const metaChannel = typeof meta.draftChannel === 'string' ? meta.draftChannel : null;
        const metaBody =
          typeof meta.draftBody === 'string'
            ? meta.draftBody
            : typeof meta.draftText === 'string'
              ? meta.draftText
              : null;
        if (
          isSameDraft({
            contact: metaContact,
            channel: metaChannel,
            body: metaBody,
            sourceMessageId: row.ask_message_id,
          })
        ) {
          continue;
        }
        hasAnySibling = true;
        if (targetContact && normalizeContact(metaContact) === targetContact) {
          hasSameContactSibling = true;
        }
      }
    } catch {
      return { hasAnySibling: true, hasSameContactSibling: true };
    }
    return { hasAnySibling, hasSameContactSibling };
  }

  approvePendingDraftCommsForThread(
    threadId: string,
    contact?: string | null,
    opts?: {
      draftId?: string | null;
      channel?: string | null;
      createdAtCeiling?: string | null;
      expectedBody?: string | null;
      sourceMessageId?: string | null;
    }
  ): void {
    const recipient = normalizeContact(contact);
    if (!recipient) return;
    const ceilingMs = opts?.createdAtCeiling ? Date.parse(opts.createdAtCeiling) : NaN;
    const expectedBody = opts?.expectedBody?.trim() || null;
    const expectedChannel = opts?.channel ? normalizeCommsChannel(opts.channel).toLowerCase() : null;
    // The draft the card names is confirmed also when it was archived in the meantime.
    const pending = this.db.prepare(
      `SELECT id, contact, channel, created_at, full_text, source_message_id FROM comms_items WHERE thread_id = ?
       AND direction = 'outbound_draft' AND (state = 'pending_review' OR (state = 'archived' AND id = ?))`
    ).all(threadId, opts?.draftId ?? null) as {
      id: string;
      contact: string;
      channel: string;
      created_at: string;
      full_text: string;
      source_message_id: string | null;
    }[];
    const candidates = pending.filter((row) => {
      if (normalizeContact(row.contact) !== recipient) return false;
      if (expectedChannel && normalizeCommsChannel(String(row.channel ?? '')).toLowerCase() !== expectedChannel) {
        return false;
      }
      if (opts?.draftId && String(row.id) !== opts.draftId) return false;
      if (opts?.sourceMessageId && row.source_message_id && String(row.source_message_id) !== opts.sourceMessageId) {
        return false;
      }
      if (expectedBody) {
        if (!sameWords(String(row.full_text ?? ''), expectedBody)) return false;
      } else if (!opts?.draftId && Number.isFinite(ceilingMs)) {
        const rowMs = Date.parse(row.created_at);
        if (Number.isFinite(rowMs) && rowMs > ceilingMs) return false;
      }
      return true;
    });
    // When sourceMessageId is provided and at least one candidate carries that exact source_message_id,
    // approve ONLY the exact source-matched row(s) so an unrelated unscoped (null) identical-body row
    // is never approved alongside it.
    const exactSourceMatches =
      opts?.sourceMessageId && !opts?.draftId
        ? candidates.filter((r) => r.source_message_id === opts.sourceMessageId)
        : [];
    const targets = exactSourceMatches.length > 0 ? exactSourceMatches : candidates;
    for (const row of targets) {
      this.updateCommsState(String(row.id), 'approved');
    }
  }

  retireSupersededThreadDrafts(
    activeDrafts: {
      id: string;
      threadId: string | null;
      contact: string;
      channel?: string;
      createdAt?: string;
      fullText?: string;
      sourceMessageId?: string | null;
    }[],
    latestDoneAtByThread: Map<string, string>,
    /** Drafts the operator answered and the agent then closed with DONE. */
    finishedDraftIds: ReadonlySet<string> = new Set(),
    /** The one thread that was read. Without it, every thread's drafts are looked at. */
    threadId: string | null = null
  ): void {
    const activeIds = new Set(activeDrafts.map((d) => d.id));
    const latestActiveMsByKey = new Map<string, number>();
    const activeBodyKeys = new Set<string>();
    const activeSourceKeys = new Set<string>();
    for (const d of activeDrafts) {
      if (!d.threadId) continue;
      const ch = d.channel ? normalizeCommsChannel(d.channel).toLowerCase() : '*';
      const contactLow = normalizeContact(d.contact);
      const key = `${d.threadId}::${contactLow}::${ch}`;
      const ms = d.createdAt ? Date.parse(d.createdAt) : NaN;
      const prev = latestActiveMsByKey.get(key) ?? -Infinity;
      if (!Number.isFinite(ms)) {
        if (!latestActiveMsByKey.has(key)) latestActiveMsByKey.set(key, Infinity);
      } else if (ms > prev) {
        latestActiveMsByKey.set(key, ms);
      }
      if (d.fullText) {
        const normBody = d.fullText.trim().replace(/\s+/g, ' ');
        activeBodyKeys.add(`${d.threadId}::${contactLow}::${ch}::${normBody}`);
      }
      if (d.sourceMessageId) {
        activeSourceKeys.add(`${d.threadId}::${contactLow}::${ch}::${d.sourceMessageId}`);
      }
    }
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, contact, channel, created_at, full_text, source_message_id
         FROM comms_items WHERE direction = 'outbound_draft' AND state = 'pending_review' AND thread_id ${threadId ? '= ?' : 'IS NOT NULL'}`
      )
      .all(...(threadId ? [threadId] : [])) as {
      id: string;
      thread_id: string;
      contact: string;
      channel: string;
      created_at: string;
      full_text: string;
      source_message_id: string | null;
    }[];
    const replaced = new Set<string>();
    for (const [id, thread] of this.replacedDrafts) {
      if (threadId === null || thread === threadId) replaced.add(id);
    }
    for (const id of replaced) this.replacedDrafts.delete(id);
    // A draft waits as long as the card of its message does.
    const waiting = new Map([...this.listCards('open'), ...this.listCards('snoozed')].map((c) => [c.askMessageId, c]));
    for (const row of rows) {
      if (row.id.startsWith(READ_DRAFT_PREFIX)) continue;
      const held = this.isDraftHeld(row.id);
      if (finishedDraftIds.has(row.id) && !held) {
        this.updateCommsState(row.id, 'archived');
        this.closeDraftCards(this.getCommsById(row.id)!, 'answered_in_t3');
        continue;
      }
      if (activeIds.has(row.id)) continue;
      const contactLow = normalizeContact(row.contact);
      const chLow = normalizeCommsChannel(String(row.channel ?? '')).toLowerCase();
      const exactKey = `${row.thread_id}::${contactLow}::${chLow}`;
      const wildcardKey = `${row.thread_id}::${contactLow}::*`;
      const newestMs = latestActiveMsByKey.get(exactKey) ?? latestActiveMsByKey.get(wildcardKey);
      const rowMs = Date.parse(row.created_at);
      const card = row.source_message_id ? waiting.get(row.source_message_id) : undefined;
      const supersededByNewRevision = !card?.reopenedAt && (replaced.has(row.id) ||
        (newestMs !== undefined && (newestMs === Infinity || (Number.isFinite(rowMs) && rowMs < newestMs))));
      const rowBodyNorm = String(row.full_text ?? '').trim().replace(/\s+/g, ' ');
      // Only match legacy unscoped rows (source_message_id IS NULL) by identical body so a
      // distinct newer ask with its own source_message_id is never archived during a temporary gap.
      const duplicatesActiveDraft =
        (!row.source_message_id && activeBodyKeys.has(`${exactKey}::${rowBodyNorm}`)) ||
        Boolean(row.source_message_id && activeSourceKeys.has(`${exactKey}::${row.source_message_id}`));
      const doneAt = latestDoneAtByThread.get(row.thread_id);
      const threadFinishedAfterDraft =
        !card &&
        Boolean(doneAt) &&
        Number.isFinite(Date.parse(doneAt!)) &&
        Number.isFinite(rowMs) &&
        Date.parse(doneAt!) > rowMs;
      if (duplicatesActiveDraft || ((supersededByNewRevision || threadFinishedAfterDraft) && !held)) {
        this.db.prepare(`UPDATE comms_items SET state = 'archived' WHERE id = ?`).run(row.id);
      } else if (supersededByNewRevision) {
        this.replacedDrafts.set(row.id, row.thread_id);
      }
    }
  }

  /**
   * Archives plan-read Comms drafts (`draft_read_*`) that are no longer referenced by any open or
   * snoozed card item, while leaving held drafts untouched until the operator finishes with them.
   */
  retireUnreferencedReadDrafts(activeIds: ReadonlySet<string>): number {
    const upperBound =
      READ_DRAFT_PREFIX.slice(0, -1) +
      String.fromCharCode(READ_DRAFT_PREFIX.charCodeAt(READ_DRAFT_PREFIX.length - 1) + 1);
    const rows = this.db
      .prepare(
        `SELECT id FROM comms_items
         WHERE direction = 'outbound_draft' AND state = 'pending_review' AND id >= ? AND id < ?`
      )
      .all(READ_DRAFT_PREFIX, upperBound) as { id: string }[];
    let archived = 0;
    for (const { id } of rows) {
      if (activeIds.has(id) || this.isDraftHeld(id)) continue;
      this.updateCommsState(id, 'archived');
      archived += 1;
    }
    return archived;
  }

  /**
   * Moves cards kept under an id an earlier version gave a linked item to the id it has now, so a
   * card the user closed stays closed after the upgrade. A card moves only when its link is the
   * item's link, or when neither has one and the title is the same, so a card from another site with
   * the same key never does, and never when the current id already has a card. `legacy` maps each
   * current fingerprint to its old ones.
   */
  adoptLegacyLinkedCards(legacy: ReadonlyMap<string, OldLinkedCard>): number {
    const move = this.db.prepare(
      `UPDATE cards SET fingerprint = :current, source_ref = :current
       WHERE kind = 'linked_item' AND fingerprint = :old AND thread_link IS :url AND (:url IS NOT NULL OR title = :title)
         AND NOT EXISTS (SELECT 1 FROM cards WHERE fingerprint = :current)`
    );
    let moved = 0;
    for (const [current, { fingerprints, url, title }] of legacy) {
      // The first old id that has this item's card gives it up.
      for (const old of fingerprints) {
        const changes = Number(move.run({ current, old, url, title }).changes);
        moved += changes;
        if (changes) break;
      }
    }
    return moved;
  }

  /**
   * Closes the cards of linked-account items that are gone from their service. Only connectors in
   * `connectorIds` are touched: those read whole this pass, or no longer linked at all. A connector
   * that failed to read keeps its cards as they are. `readFrom` says for each one read whole which
   * account and sites that read listed. Each card notes since when its item is missing, and the
   * accounts it is gone for: to those it can only come back as a new ask.
   */
  resolveStaleLinkedItems(
    activeFingerprints: ReadonlySet<string>,
    connectorIds: ReadonlySet<string>,
    readFrom: ReadonlyMap<string, LinkedReadFrom> = new Map()
  ): number {
    const now = new Date().toISOString();
    const ofAccount = this.db.prepare(
      `SELECT id, fingerprint, status, json_extract(metadata_json, '$.linkedMissingSince') AS missing_since,
         json_extract(metadata_json, '$.linkedGoneFor') AS gone_for
       FROM cards WHERE fingerprint >= ? AND fingerprint < ? AND kind = 'linked_item'`
    );
    const rows = [...connectorIds].flatMap((id) =>
      (ofAccount.all(...linkedIdRange(id)) as {
        id: string; fingerprint: string; status: string; missing_since: string | null; gone_for: string | null;
      }[]).map((row) => ({ ...row, connectorId: id }))
    );
    const close = this.db.prepare(
      `UPDATE cards SET status = 'done', snoozed_until = NULL, resolved_at = ?, resolution_note = 'cleared_at_source', updated_at = ?,
         metadata_json = json_set(metadata_json, '$.linkedSnoozedUntil', snoozed_until) WHERE id = ?`
    );
    // The notes leave a card's time alone, by which the closed ones are listed.
    const noteMissing = this.db.prepare(
      `UPDATE cards SET metadata_json = json_set(metadata_json, '$.linkedMissingSince', ?, '$.linkedGoneFor', json(?)) WHERE id = ?`
    );
    let closed = 0;
    for (const row of rows) {
      if (activeFingerprints.has(row.fingerprint)) {
        if (row.missing_since) this.noteListed(row.id);
        continue;
      }
      const { connectorId } = row;
      const read = readFrom.get(connectorId);
      const scope = read?.scope;
      const sites = typeof scope === 'string' ? { whole: [scope], unread: [] } : scope;
      const rest = row.fingerprint.slice(`linked:${connectorId}:`.length);
      // An id from before ids named the site has no slash, and goes as before.
      const site = rest.includes('/') ? rest.slice(0, rest.lastIndexOf('/') + 1) : null;
      if (site && (sites?.unread.includes(site) || (sites?.more && !sites.whole.includes(site)))) continue;
      if (row.status === 'open' || row.status === 'snoozed') {
        close.run(now, now, row.id);
        closed++;
      }
      // A disconnect and a visit to another site do not say that the item is gone.
      const goneFor: string[] = JSON.parse(row.gone_for ?? '[]');
      const isGone = read && !(site && sites && !sites.whole.includes(site)) && !goneFor.includes(read.account);
      if (isGone) goneFor.push(read.account);
      if (isGone || !row.missing_since) noteMissing.run(row.missing_since ?? now, JSON.stringify(goneFor), row.id);
    }
    return closed;
  }

  /** The item of a linked account's card is listed again. */
  private noteListed(id: string): void {
    this.db.prepare(`UPDATE cards SET metadata_json = json_remove(metadata_json, '$.linkedMissingSince') WHERE id = ?`).run(id);
  }

  // ---- Cards of due tasks. Which card a task is on, and what it says: `due-cards.ts` ----

  /** Those in this state, or all of them, in the order they were made. Without their words, because nearly all are closed ones. */
  listDueCards(status: CardStatus | null = null): DueCard[] {
    const rows = this.db.prepare(
      `SELECT id, fingerprint, workspace, group_id, status, channel, ask_created_at, snoozed_until, resolved_at, resolution_note, metadata_json
         FROM cards WHERE kind = 'tracker_triage' AND (? IS NULL OR status = ?) ORDER BY rowid`
    ).all(status, status);
    return rows.map((row) => ({
      kind: 'tracker_triage',
      id: String(row.id),
      fingerprint: String(row.fingerprint),
      workspace: String(row.workspace),
      groupId: groupOf(row),
      status: row.status as CardStatus,
      channel: row.channel ? String(row.channel) : null,
      askCreatedAt: String(row.ask_created_at),
      snoozedUntil: row.snoozed_until ? String(row.snoozed_until) : null,
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
      resolutionNote: row.resolution_note ? String(row.resolution_note) : null,
      taskIds: dueTaskIds({ metadata: JSON.parse(String(row.metadata_json)) }),
    }));
  }

  /**
   * Has a card list the tasks with these IDs and no others, described by `tasks`, and stand where they do. What the
   * person did to it stays, and the rules are looked at for where it stands now. That place is no change to the card
   * itself, so it alone makes no new version.
   */
  listDueTasks(id: string, place: DueTaskPlace, ids: readonly string[], tasks: readonly DueTask[]): void {
    const row = this.db.prepare('SELECT * FROM cards WHERE id = ?').get(id);
    if (!row) return;
    const card = this.rowToCard(row);
    const next = withDueItems(card, place, ids, tasks, this.listRules());
    const columns = {
      title: next.title, summary: next.summary, sender: next.sender, channel: next.channel, body: next.body,
      items_json: JSON.stringify(next.items), default_deadline_pkt: next.defaultDeadlinePkt, due_at: next.dueAt ?? null,
      base_priority: next.basePriority, priority: next.priority, score: next.score,
      applied_rule_ids_json: JSON.stringify(next.appliedRuleIds), metadata_json: JSON.stringify(next.metadata),
    };
    const saysTheSame = isDeepStrictEqual(card, this.rowToCard({ ...row, ...columns }));
    if (!saysTheSame || next.groupId !== card.groupId) {
      // One that was closed long ago is no younger for it.
      this.updateCardColumns(id, { group_id: next.groupId ?? null, ...(saysTheSame ? {} : { ...columns, updated_at: nextCardVersion(card.updatedAt, 0) }) });
    }
    if (next.status !== card.status) {
      this.updateCardStatus(id, next.status, { resolutionNote: next.status === 'hidden' ? 'suppressed_by_rule' : null });
    }
  }

  /** A second card like this one in all that it is, for a part of its tasks. Returns its ID. */
  copyDueCard(id: string): string {
    const row = this.db.prepare('SELECT * FROM cards WHERE id = ?').get(id)!;
    const copy = { ...row, id: newCardId(), fingerprint: `due_${crypto.randomUUID()}` };
    this.insertCard(copy);
    // A split or move is no news of its own, also if due cards ever alert.
    if (row.status !== 'done') this.markPushSent(`${copy.fingerprint}:${String(row.ask_created_at)}`, copy.id);
    return copy.id;
  }

  /** For a card whose tasks are all on another one now. */
  deleteDueCard(id: string): void {
    this.db.prepare("DELETE FROM cards WHERE id = ? AND kind = 'tracker_triage'").run(id);
  }

  /**
   * An earlier version had one card for all due tasks of a workspace, with the group of each task in a column of its own.
   * That is the only place that still knows the group of a task that has left its tracker. Called once the person's time
   * zone is in place, so each day stays its own.
   */
  dealOutOldDueCards(): void {
    if (!this.db.prepare('PRAGMA table_info(cards)').all().some((column) => column.name === 'task_groups_json')) return;
    this.runInTransaction(() => {
      const groups = new Map(this.db.prepare('SELECT id, task_groups_json FROM cards WHERE task_groups_json IS NOT NULL').all().map((row) => {
        try {
          return [String(row.id), JSON.parse(String(row.task_groups_json)) as Record<string, string | null> | null];
        } catch {
          return [String(row.id), null];
        }
      }));
      sortDueCards(this, ({ id }, taskId) => groups.get(id)?.[taskId]);
      this.db.exec('ALTER TABLE cards DROP COLUMN task_groups_json');
    });
  }

  resolveAnsweredT3Cards(
    latestHumanReplyByThread: Map<string, string>,
    latestDoneAtByThread: Map<string, string> = new Map(),
    latestAuthConfirmByThread: Map<string, string> = new Map(),
    latestProgressAfterReplyByThread: Map<string, string> = new Map(),
    options?: {
      resolvedCardIds?: ReadonlyMap<string, string>;
      managedThreadIds?: ReadonlySet<string>;
      /** Those that the agent closed, and no words of a person. */
      closedByAgent?: ReadonlySet<string>;
      /** Those whose agent asked something newer, which took their place. */
      askedAgain?: ReadonlySet<string>;
      /** Whether the person has put something of an ask off to another day. */
      isPutOff?: (ask: { threadId: string; askMessageId: string | null }) => boolean;
    }
  ): void {
    const hasPerCardResolutions = Boolean(options?.resolvedCardIds && options.resolvedCardIds.size > 0);
    if (
      latestHumanReplyByThread.size === 0 &&
      latestDoneAtByThread.size === 0 &&
      latestAuthConfirmByThread.size === 0 &&
      latestProgressAfterReplyByThread.size === 0 &&
      !hasPerCardResolutions
    ) {
      return;
    }
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, kind, thread_id, ask_created_at, json_type(metadata_json, '$.t3RuntimeRequest') AS runtime,
           json_extract(metadata_json, '$.draftId') AS draft_id, json_extract(metadata_json, '$.draftIds') AS draft_ids, reopened_at, ask_message_id
         FROM cards WHERE thread_id IS NOT NULL AND status IN ('open', 'snoozed')`
      )
      .all() as {
        id: string; kind: string; thread_id: string; ask_created_at: string; runtime: string | null; draft_id: string | null;
        draft_ids: string | null; reopened_at: string | null; ask_message_id: string | null;
      }[];

    const openCountByThread = new Map<string, number>();
    for (const r of rows) {
      openCountByThread.set(r.thread_id, (openCountByThread.get(r.thread_id) ?? 0) + 1);
    }

    for (const row of rows) {
      if (
        row.runtime ||
        (this.heldDrafts.size > 0 &&
          this.holdsDraftOf(
            this.getCardById(row.id) ?? {
              kind: row.kind as InboxCard['kind'],
              metadata: { draftId: row.draft_id, draftIds: JSON.parse(row.draft_ids ?? '[]') },
            }
          ))
      ) {
        continue;
      }
      if (options?.managedThreadIds?.has(row.thread_id)) {
        const perCardResolvedAt = options.resolvedCardIds?.get(row.id);
        if (perCardResolvedAt && !isBeforeReopening(perCardResolvedAt, row.reopened_at)) {
          this.db
            .prepare(
              `UPDATE cards SET status = 'done', resolved_at = ?, resolution_note = ?, snoozed_until = NULL, updated_at = ? WHERE id = ?`
            )
            .run(perCardResolvedAt, options.askedAgain?.has(row.id) ? ASKED_AGAIN
              : options.closedByAgent?.has(row.id) ? 'superseded_in_t3' : 'answered_in_t3', now, row.id);
        }
        continue;
      }
      const askMs = Date.parse(row.ask_created_at);
      // What the person moved to another day waits for that day.
      if (!Number.isFinite(askMs) || options?.isPutOff?.({ threadId: row.thread_id, askMessageId: row.ask_message_id })) continue;

      const doneAt = latestDoneAtByThread.get(row.thread_id);
      const openCount = openCountByThread.get(row.thread_id) ?? 1;

      const doneMs = doneAt ? Date.parse(doneAt) : NaN;
      if (Number.isFinite(doneMs) && doneMs > askMs && !isBeforeReopening(doneAt!, row.reopened_at)) {
        // Agent explicitly signaled DONE after this ask
        this.db
          .prepare(
            `UPDATE cards SET status = 'done', resolved_at = ?, resolution_note = 'superseded_in_t3', snoozed_until = NULL, updated_at = ? WHERE id = ?`
          )
          .run(doneAt!, now, row.id);
        continue;
      }

      // Sign-in / auth_grant cards require an explicit affirmative completion reply OR proof that
      // the agent already moved past the operator's reply into a later closing block (e.g. RUNNING).
      let replyAt: string | undefined;
      let authProgressedPastAsk = false;
      if (row.kind === 'auth_grant') {
        const confirmAt = latestAuthConfirmByThread.get(row.thread_id);
        const progressAt = latestProgressAfterReplyByThread.get(row.thread_id);
        if (progressAt && Number.isFinite(Date.parse(progressAt)) && Date.parse(progressAt) > askMs) {
          authProgressedPastAsk = true;
        }
        if (confirmAt && progressAt) {
          replyAt = Date.parse(confirmAt) >= Date.parse(progressAt) ? confirmAt : progressAt;
        } else {
          replyAt = confirmAt ?? progressAt;
        }
      } else {
        replyAt = latestHumanReplyByThread.get(row.thread_id);
      }
      const replyMs = replyAt ? Date.parse(replyAt) : NaN;
      if ((openCount === 1 || authProgressedPastAsk) && Number.isFinite(replyMs) && replyMs > askMs &&
          !isBeforeReopening(replyAt!, row.reopened_at)) {
        // Stamp resolved_at with replyAt (not wall-clock sync time) so any quick repeat ask after replyAt still reopens
        this.db
          .prepare(
            `UPDATE cards SET status = 'done', resolved_at = ?, resolution_note = 'answered_in_t3', snoozed_until = NULL, updated_at = ? WHERE id = ?`
          )
          .run(replyAt!, now, row.id);
      }
    }
  }

  private rowToCard(r: Record<string, unknown>): InboxCard {
    const rawItems = JSON.parse(String(r.items_json || '[]')) as InboxCard['items'];
    const normalizedItems = Array.isArray(rawItems)
      ? rawItems.map((it, idx) => {
          const classified = classifyDefaultAction(
            String(it.defaultAction ?? ''),
            `${it.ask ?? ''} ${it.context ?? ''}`
          );
          if (typeof it.hasDefault === 'boolean') {
            return {
              ...it,
              itemNumber: it.itemNumber ?? idx + 1,
              defaultAction: classified.defaultAction,
              hasDefault: it.hasDefault && classified.hasDefault,
              reversible:
                Boolean(it.reversible) &&
                it.hasDefault &&
                classified.hasDefault &&
                classified.reversible,
              deadlineAt: it.deadlineAt ?? null,
            };
          }
          // Share the exact current default classifier for legacy SQLite rows lacking hasDefault
          return {
            ...it,
            itemNumber: it.itemNumber ?? idx + 1,
            defaultAction: classified.defaultAction,
            hasDefault: classified.hasDefault,
            reversible: Boolean(it.reversible) && classified.hasDefault && classified.reversible,
            deadlineAt: it.deadlineAt ?? null,
          };
        })
      : [];
    const metadata = JSON.parse(String(r.metadata_json || '{}'));
    const askMessageId = r.ask_message_id ? String(r.ask_message_id) : null;
    const resolutionNote = r.resolution_note ? String(r.resolution_note) : null;
    const reason = ['superseded_duplicate', 'pr_merged', 'pr_closed', 'recovered_automatically', 'settled_in_t3'].find((value) => value === resolutionNote);
    const recommendedDefault = proposedDefaultAction(String(r.recommended_default ?? '')) || null;
    const rawReversibleDefault = Boolean(r.reversible_default);
    const effectiveReversibleDefault =
      rawReversibleDefault &&
      (normalizedItems.length > 0
        ? normalizedItems.every((i) => i.hasDefault && i.reversible)
        : classifyDefaultAction(recommendedDefault).reversible);
    const card: InboxCard = {
      id: String(r.id),
      fingerprint: String(r.fingerprint),
      kind: r.kind as InboxCard['kind'],
      workspace: String(r.workspace),
      groupId: groupOf(r),
      priority: r.priority as Priority,
      basePriority: r.base_priority as Priority,
      manualPriorityOverride: Boolean(r.manual_priority_override),
      score: Number(r.score),
      status: r.status as CardStatus,
      title: String(r.title),
      summary: String(r.summary),
      body: String(r.body),
      recommendedDefault,
      defaultDeadlinePkt: r.default_deadline_pkt ? String(r.default_deadline_pkt) : null,
      dueAt: r.due_at ? String(r.due_at) : null,
      askMessageId,
      reversibleDefault: effectiveReversibleDefault,
      items: withTheirDays({ askMessageId, items: normalizedItems, metadata }),
      threadId: r.thread_id ? String(r.thread_id) : null,
      threadTitle: r.thread_title ? String(r.thread_title) : null,
      threadLink: r.thread_link ? String(r.thread_link) : null,
      sourceRef: r.source_ref ? String(r.source_ref) : null,
      sender: r.sender ? String(r.sender) : null,
      channel: r.channel ? String(r.channel) : null,
      buriedTurns: Number(r.buried_turns || 0),
      askCreatedAt: String(r.ask_created_at),
      snoozedUntil: r.snoozed_until ? String(r.snoozed_until) : null,
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
      resolutionNote,
      ...(reason ? { resolutionReason: reason as InboxCard['resolutionReason'] } : {}),
      ...(String(r.source_ref).startsWith('health:') ? { source: 'health' as const }
        : r.thread_id ? { source: 't3' as const } : {}),
      ...(typeof metadata.remainingCount === 'number' ? { remainingCount: metadata.remainingCount } : {}),
      appliedRuleIds: JSON.parse(String(r.applied_rule_ids_json || '[]')),
      ...(r.reopened_at && (r.status === 'open' || r.status === 'snoozed') ? { reopenedAt: String(r.reopened_at) } : {}),
      metadata,
      updatedAt: String(r.updated_at),
    };
    return { ...card, ...dueByReading(card) };
  }

  // ---- Workstreams ----

  /** Files the threads as they are now. Most passes find every one as it was, and then write nothing. */
  replaceWorkstreams(items: Workstream[]): void {
    const columns = [
      'id', 'workspace', 'title', 'thread_id', 'thread_link', 'status', 'active_provider', 'active_model',
      'active_options_json', 'active_run_json', 'lane', 'blocked_on_me_count', 'waiting_on_others_count', 'has_active_run',
      'running_workers_count', 'item_count', 'compaction_risk', 'open_prs_json', 'blocked_on_me_summary_json',
      'waiting_on_others_summary_json', 'running_summary_json', 'last_activity_at',
    ];
    const rows = items.map((w) => [
      w.id,
      w.workspace,
      w.title,
      w.threadId,
      w.threadLink,
      w.status,
      w.activeProvider,
      w.activeModel,
      w.activeOptions ? JSON.stringify(w.activeOptions) : null,
      w.activeRun ? JSON.stringify(w.activeRun) : null,
      w.lane,
      w.blockedOnMeCount,
      w.waitingOnOthersCount,
      w.hasActiveRun ? 1 : 0,
      w.runningWorkersCount,
      w.itemCount,
      w.compactionRisk ? 1 : 0,
      JSON.stringify(w.openPrs),
      JSON.stringify(w.blockedOnMeSummary),
      JSON.stringify(w.waitingOnOthersSummary),
      JSON.stringify(w.runningSummary),
      w.lastActivityAt,
    ]);
    const stored = this.db.prepare(`SELECT ${columns.join(', ')} FROM workstreams ORDER BY rowid`).all();
    if (stored.length === rows.length && JSON.stringify(stored.map((row) => Object.values(row))) === JSON.stringify(rows)) return;
    this.runInTransaction(() => {
      const stood = this.groupsIn('workstreams');
      this.db.exec('DELETE FROM workstreams');
      const insert = this.db.prepare(
        `INSERT INTO workstreams (${columns.join(', ')}, group_id) VALUES (${columns.map(() => '?').join(', ')}, ?)`
      );
      for (const row of rows) insert.run(...row, stood(String(row[0]), String(row[1])));
    });
  }

  /** When a thread of this computer last changed, as the history reader found it, in milliseconds. NaN for one that it did not read. */
  lastActivityOf(threadId: string): number {
    const row = this.db.prepare('SELECT MAX(last_activity_at) AS at FROM workstreams WHERE thread_id = ?').get(threadId) as { at: string | null };
    return Date.parse(row.at ?? '');
  }

  /** When something happened last in each of these threads of this computer, and whether its agent works, by the last read. */
  threadActivity(threadIds: ReadonlySet<string>): Map<string, { at: string; isRunning: boolean }> {
    const rows = this.db.prepare('SELECT thread_id, last_activity_at, has_active_run FROM workstreams WHERE thread_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify([...threadIds])) as { thread_id: string; last_activity_at: string; has_active_run: number }[];
    return new Map(rows.map((row) => [row.thread_id, { at: row.last_activity_at, isRunning: Boolean(row.has_active_run) }]));
  }

  listWorkstreams(): Workstream[] {
    const rows = this.db
      .prepare('SELECT * FROM workstreams ORDER BY blocked_on_me_count DESC, last_activity_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      workspace: String(r.workspace),
      groupId: groupOf(r),
      title: String(r.title),
      threadId: String(r.thread_id),
      threadLink: String(r.thread_link),
      status: r.status as Workstream['status'],
      activeProvider: String(r.active_provider),
      activeModel: String(r.active_model),
      activeOptions: r.active_options_json ? JSON.parse(String(r.active_options_json)) : undefined,
      activeRun: r.active_run_json ? JSON.parse(String(r.active_run_json)) : null,
      lane: r.lane as Workstream['lane'],
      blockedOnMeCount: Number(r.blocked_on_me_count),
      waitingOnOthersCount: Number(r.waiting_on_others_count),
      hasActiveRun: Boolean(r.has_active_run),
      runningWorkersCount: Number(r.running_workers_count),
      itemCount: Number(r.item_count),
      compactionRisk: Boolean(r.compaction_risk),
      openPrs: JSON.parse(String(r.open_prs_json || '[]')),
      blockedOnMeSummary: JSON.parse(String(r.blocked_on_me_summary_json || '[]')),
      waitingOnOthersSummary: JSON.parse(String(r.waiting_on_others_summary_json || '[]')),
      runningSummary: JSON.parse(String(r.running_summary_json || '[]')),
      lastActivityAt: String(r.last_activity_at),
    }));
  }

  /**
   * The group that a row stood in, for a table whose rows are written anew. Without it, those of a machine that is
   * away would leave their group with each read. One that has another workspace now is filed from the start.
   */
  private groupsIn(table: (typeof GROUPED_TABLES)[number]): (id: string, workspace: string) => string | null {
    const rows = new Map(this.db.prepare(`SELECT id, workspace, group_id FROM ${table}`).all().map((row) => [String(row.id), row]));
    return (id, workspace) => {
      const row = rows.get(id);
      return row?.workspace === workspace ? groupOf(row) : null;
    };
  }

  updateWorkstreamProvider(
    threadId: string, provider: string, model: string, options?: Record<string, string>
  ): void {
    this.db
      .prepare('UPDATE workstreams SET active_provider = ?, active_model = ?, active_options_json = ? WHERE thread_id = ?')
      .run(provider, model, options ? JSON.stringify(options) : null, threadId);
  }

  // ---- T3 Projects ----

  replaceProjects(items: T3Project[]): void {
    this.runInTransaction(() => {
      const stood = this.groupsIn('t3_projects');
      this.db.exec('DELETE FROM t3_projects');
      const stmt = this.db.prepare(
        `INSERT INTO t3_projects (id, title, workspace, default_provider, default_model, group_id)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const p of items) {
        stmt.run(p.id, p.title, p.workspace, p.defaultProvider, p.defaultModel, stood(p.id, p.workspace));
      }
    });
  }

  listProjects(): T3Project[] {
    const rows = this.db
      .prepare('SELECT * FROM t3_projects ORDER BY title COLLATE NOCASE ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      workspace: String(r.workspace),
      groupId: groupOf(r),
      defaultProvider: r.default_provider ? String(r.default_provider) : null,
      defaultModel: r.default_model ? String(r.default_model) : null,
    }));
  }

  // ---- Comms ----

  /** Triggers see every write, so no path that changes a conversation can forget to say so. */
  private watchComms(): void {
    this.db.function('comms_changed', (id) => {
      this.changedComms.add(String(id));
      return null;
    });
    const shown = ['workspace', 'group_id', 'channel', 'direction', 'state', 'contact', 'subject', 'preview', 'full_text', 'messages_json',
      'updated_at', 'conversation_key', 'wait_reason', 'last_inbound_at', 'last_activity_at', 'linked_reply_json', 'source_file'];
    const all = (row: string) => shown.map((column) => `${row}.${column}`).join(', ');
    this.db.exec(`
      CREATE TEMP TRIGGER comms_added AFTER INSERT ON main.comms_items BEGIN SELECT comms_changed(NEW.id); END;
      CREATE TEMP TRIGGER comms_edited AFTER UPDATE ON main.comms_items WHEN (${all('OLD')}) IS NOT (${all('NEW')})
        BEGIN SELECT comms_changed(NEW.id); END;
      CREATE TEMP TRIGGER comms_removed AFTER DELETE ON main.comms_items BEGIN SELECT comms_changed(OLD.id); END;
    `);
  }

  /** The conversations that changed since the last call. `all` the first time, and after another process wrote. */
  takeChangedComms(): ReadonlySet<string> | 'all' {
    const { data_version: version } = this.db.prepare('PRAGMA data_version').get() as { data_version: number };
    const changed = new Set(this.changedComms);
    // Inside a transaction they stay noted: a rollback takes the rows back without a trigger.
    if (this.txDepth === 0) this.changedComms.clear();
    if (version === this.commsDataVersion) return changed;
    this.commsDataVersion = version;
    return 'all';
  }

  /** Changes with every write to the database, from here or from another process. */
  writeMark(): string {
    const { here, elsewhere } = this.db.prepare('SELECT total_changes() AS here, data_version AS elsewhere FROM pragma_data_version').get() as { here: number; elsewhere: number };
    return `${here}/${elsewhere}`;
  }

  /** Each conversation with its place in the order they were stored, which no later write changes. */
  *readCommsInOrder(ids: ReadonlySet<string> | 'all'): Generator<{ order: number; item: CommsItem }> {
    const row = (r: Record<string, unknown>) => ({ order: Number(r.stored_order), item: this.rowToComms(r) });
    if (ids === 'all') {
      for (const r of this.db.prepare('SELECT rowid AS stored_order, * FROM comms_items').iterate()) yield row(r);
      return;
    }
    const one = this.db.prepare('SELECT rowid AS stored_order, * FROM comms_items WHERE id = ?');
    for (const id of ids) {
      const r = one.get(id);
      if (r) yield row(r);
    }
  }

  getCommsById(id: string): CommsItem | null {
    const r = this.db.prepare('SELECT * FROM comms_items WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToComms(r) : null;
  }

  upsertCommsItem(item: CommsItem): void {
    const normalizedChannel = normalizeCommsChannel(item.channel);
    type Prior = { id: string; event_key: string | null };
    let prior = this.db.prepare('SELECT id, event_key FROM comms_items WHERE id = ?').get(item.id) as Prior | undefined;

    const isVaultItem = Boolean(item.sourceFile) && !item.threadId;
    const conversationKey = isVaultItem
      ? (item.conversationKey ?? deriveStoredConversationKey(normalizedChannel, item.sourceFile!))
      : item.conversationKey ?? null;

    // Seamless upgrade migration: when a vault item's ID changed (hourly snapshot dedup, then
    // conversation identity), inherit archived/approved state ONLY from a prior row matching the
    // exact file, the same conversation, or the exact logical dedupe key.
    if (!prior && isVaultItem) {
      const byFile = this.db
        .prepare(
          `SELECT id, event_key FROM comms_items
           WHERE source_file = ? AND thread_id IS NULL LIMIT 1`
        )
        .get(item.sourceFile!) as Prior | undefined;
      const byConversation =
        !byFile && conversationKey
          ? (this.db
              .prepare(
                `SELECT id, event_key FROM comms_items
                 WHERE conversation_key = ? AND thread_id IS NULL AND id != ?
                 ORDER BY updated_at DESC LIMIT 1`
              )
              .get(conversationKey, item.id) as Prior | undefined)
          : undefined;
      if (byFile) {
        prior = byFile;
      } else if (byConversation) {
        prior = byConversation;
      } else if (normalizedChannel !== 'Email') {
        const targetKey = dedupeKeyForVaultFilename(item.sourceFile!);
        if (targetKey !== item.sourceFile!.toLowerCase()) {
          const escapedPrefix = `${targetKey}-`.replace(/[\\%_]/g, (m) => `\\${m}`);
          const candidates = this.db
            .prepare(
              `SELECT source_file, id, event_key, conversation_key FROM comms_items
               WHERE thread_id IS NULL AND LOWER(source_file) LIKE ? ESCAPE '\\'
               ORDER BY updated_at DESC`
            )
            .all(`${escapedPrefix}%`) as (Prior & { source_file: string; conversation_key: string | null })[];
          const exactMatch = candidates.find(
            (c) =>
              dedupeKeyForVaultFilename(c.source_file) === targetKey &&
              (!c.conversation_key || !conversationKey || c.conversation_key === conversationKey)
          );
          if (exactMatch) {
            prior = exactMatch;
          }
        }
      }
    }

    const existing = prior && this.getCommsById(prior.id);
    const eventKey = commsEventKey(item);
    const inbound = item.direction === 'inbound' && item.state === 'needs_reply' && normalizedChannel !== 'Calls';
    // Treat rows saved before content hashing upgraded as equivalent when their stored key matches
    // the legacy formula, so upgrades preserve archived/suppressed rows unless content actually changed.
    // Mac WhatsApp rows saved between the caption note and the key that drops it also match.
    const notedKey = existing && isWhatsAppMacConversation(existing.conversationKey) ? commsEventKey(existing, true) : null;
    const existingEventKey = existing
      ? (prior?.event_key && prior.event_key !== legacyCommsEventKey(existing) && prior.event_key !== notedKey
          ? prior.event_key
          : commsEventKey(existing))
      : null;
    const compared = existing ? comparedByMessages(item, existing) : null;
    const rawChanged = compared?.changed ?? Boolean(existing && existingEventKey !== eventKey &&
      // A row whose messages were marked again does not know what time its newest one has in keys.
      (existing.keyAt || existingEventKey !== commsEventKey({ ...item, keyAt: undefined })));
    const changed = rawChanged && !(
      existing?.state === 'waiting' && existing.waitReason === 'dismissed' && isTrimmedWindowCopy(item, existing)
    );
    if (compared?.older ?? (changed && existing && isOlderCopy(item, existing))) return;

    const suppression = suppressionKey({ ...item, channel: normalizedChannel, conversationKey });
    let storedSuppression = decodeSuppression(this.getMeta(suppression));
    if (!changed && storedSuppression !== null && storedSuppression.key === existingEventKey && storedSuppression.key !== eventKey) {
      // The same messages under another key: what was settled stays settled.
      this.setMeta(suppression, encodeSuppression(eventKey, storedSuppression.reason));
      storedSuppression = { key: eventKey, reason: storedSuppression.reason };
    }
    const suppressedByMeta = Boolean(
      inbound &&
      storedSuppression !== null &&
      (storedSuppression.key === eventKey ||
        (existing &&
          (storedSuppression.key === legacyCommsEventKey(existing) || storedSuppression.key === notedKey) &&
          commsEventKey(existing) === eventKey))
    );
    // Linked connectors store one row per message sharing one conversationKey, so kv_meta alone
    // only holds one event per channel (and older reconciler rows used conversationKey).
    // An unchanged row already settled by Dismiss or tidying stays settled with its reason.
    const sameSettledReason: SuppressedWaitReason | null =
      inbound &&
      !changed &&
      existing?.state === 'waiting' &&
      (existing.waitReason === 'dismissed' || existing.waitReason === 'resolved_by_reconciler')
        ? existing.waitReason
        : null;
    const suppressed = suppressedByMeta || sameSettledReason !== null;
    if (changed && !suppressed) this.db.prepare('DELETE FROM kv_meta WHERE key = ?').run(suppression);

    // A draft's ID is made of its words, so a new version is another draft and a closed one stays closed.
    const rawState = existing && (existing.state === 'approved' ||
      (existing.state === 'archived' && !(inbound && changed)))
      ? existing.state
      : suppressed ? 'waiting' : item.state;
    const suppressedReason: SuppressedWaitReason | null = sameSettledReason
      ?? (suppressedByMeta ? storedSuppression!.reason : null);
    const rawWaitReason: CommsWaitReason | null = rawState !== 'waiting' ? null
      : suppressedReason ?? item.waitReason ?? null;
    const turned = this.applyStoredTurn({
      ...item,
      channel: normalizedChannel,
      conversationKey,
      direction: item.direction,
      state: rawState,
      waitReason: rawWaitReason,
    }, existing);
    const direction = turned.direction;
    const state = turned.state;
    const waitReason = turned.waitReason;
    const effectiveUpdatedAt =
      existing &&
      (existing.state === 'approved' || existing.state === 'archived') &&
      state === existing.state &&
      Number.isFinite(Date.parse(existing.updatedAt)) &&
      // The moment says what closed the row, an answer or Archive, also when the account's clock is ahead
      ((!changed && existing.linkedReply) ||
        !Number.isFinite(Date.parse(item.updatedAt)) ||
        Date.parse(existing.updatedAt) > Date.parse(item.updatedAt))
        ? existing.updatedAt
        : item.updatedAt;
    const messagesJson = JSON.stringify(item.messages ?? []);
    let outgoing = existing?.linkedReply?.outgoing;
    // Once it is answered in the account itself, a reply that came back is no longer needed; an unsure one keeps its text until dropped.
    if (state !== 'needs_reply' && outgoing?.state === 'back') outgoing = undefined;
    this.db
      .prepare(UPSERT_COMMS)
      .run(
        item.id,
        item.createdAt,
        item.groupId ?? null,
        item.workspace,
        normalizedChannel,
        direction,
        state,
        item.contact,
        item.subject,
        item.preview,
        item.fullText,
        messagesJson,
        item.sourceFile,
        item.threadId,
        item.threadLink,
        effectiveUpdatedAt,
        conversationKey,
        waitReason,
        item.sourceMessageId ?? null,
        item.lastInboundAt ?? null,
        item.lastActivityAt ?? null,
        item.keyAt ?? null,
        eventKey,
        item.linkedReply ? JSON.stringify({
          ...item.linkedReply, draftSaved: existing?.linkedReply?.draftSaved || item.linkedReply.draftSaved,
          // They wrote again, so the answer from here is no longer the last word.
          answer: changed ? undefined : existing?.linkedReply?.answer,
          outgoing,
          // Set as a mail comes in, and gone for good once it was judged.
          unjudgedUntil: existing ? existing.linkedReply?.unjudgedUntil : item.linkedReply.unjudgedUntil,
        }) : null,
        item.askKey ?? null,
        item.sentText ?? existing?.sentText ?? null
      );
  }

  /**
   * Deletes stored conversations whose key starts with `prefix`, except the keys in `keep`. Used
   * when the user takes a chat out of what a local reader may read, or withdraws their permission.
   * Also deletes associated plan turn readings, suppression markers, and identifying activity entries.
   */
  deleteCommsByConversationPrefix(prefix: string, keep: ReadonlySet<string>): number {
    let removed = 0;
    const toDelete = this.commsByConversationPrefix(prefix).filter(
      (item) => typeof item.conversationKey === 'string' && !keep.has(item.conversationKey)
    );
    const affectedChats = new Map<string, { workspace: string; chatKey: string }>();
    this.runInTransaction(() => {
      for (const item of toDelete) {
        const { chatKey } = chatIdentityForRow(item);
        affectedChats.set(`${item.workspace}\n${chatKey}`, { workspace: item.workspace, chatKey });
        this.db.prepare('DELETE FROM comms_items WHERE id = ?').run(item.id);
        this.db.prepare("DELETE FROM audit_log WHERE target_type = 'comms' AND target_id = ?").run(item.id);
        this.db.prepare('DELETE FROM kv_meta WHERE key = ?').run(suppressionKey(item));
        this.changedComms.add(item.id);
        removed++;
      }
      for (const { workspace, chatKey } of affectedChats.values()) {
        const stillExists = this.listCommsInWorkspace(workspace).some(
          (row) => chatIdentityForRow(row).chatKey === chatKey
        );
        if (!stillExists) {
          this.db.prepare('DELETE FROM comms_turns WHERE workspace = ? AND chat = ?').run(workspace, chatKey);
        }
      }
      if (keep.size === 0) {
        const escaped = prefix.replace(/[\\%_]/g, (m) => `\\${m}`);
        this.db.prepare(`DELETE FROM comms_turns WHERE chat LIKE ? ESCAPE '\\'`).run(`%${escaped}%`);
      }
    });
    return removed;
  }

  commsByConversationPrefix(prefix: string): CommsItem[] {
    const escaped = prefix.replace(/[\\%_]/g, (m) => `\\${m}`);
    const rows = this.db.prepare(`SELECT * FROM comms_items WHERE conversation_key LIKE ? ESCAPE '\\'`).all(`${escaped}%`) as Record<string, unknown>[];
    return rows.map((row) => this.rowToComms(row));
  }

  /**
   * Up to `limit` stored WhatsApp chats without a message since `before` that wait on the operator or carry
   * an own reaction: chats that still wait come first (newest first), then older reacted ones. Chats with a
   * newer message are read anyway, so they take none of these places.
   */
  listWhatsAppReactionWatch(
    prefix: string, before: string, limit = 30
  ): { chatId: string; hasOwnReaction: boolean; needsReply: boolean }[] {
    const escaped = prefix.replace(/[\\%_]/g, (m) => `\\${m}`);
    const rows = this.db
      .prepare(
        `SELECT conversation_key, state, wait_reason,
                (wait_reason = 'operator_reacted' OR messages_json LIKE '%"by":"you"%') AS has_own
         FROM comms_items
         WHERE conversation_key LIKE ? ESCAPE '\\'
           AND COALESCE(last_activity_at, updated_at) < ?
           AND (state = 'needs_reply' OR wait_reason = 'operator_reacted' OR messages_json LIKE '%"by":"you"%')
         ORDER BY (state = 'needs_reply') DESC, COALESCE(last_activity_at, updated_at) DESC, updated_at DESC
         LIMIT ?`
      )
      .all(`${escaped}%`, before, limit) as { conversation_key: string; state: string; wait_reason: string | null; has_own: number }[];
    return rows.map((row) => ({
      chatId: row.conversation_key.slice(prefix.length),
      hasOwnReaction: Boolean(row.has_own),
      needsReply: row.state === 'needs_reply',
    }));
  }

  /** Gives a stored conversation the names that its people have now. Its state, its times and its key stay. */
  renameCommsPeople(item: Pick<CommsItem, 'id' | 'contact' | 'subject' | 'preview' | 'fullText' | 'messages'>): void {
    this.db.prepare('UPDATE comms_items SET contact = ?, subject = ?, preview = ?, full_text = ?, messages_json = ? WHERE id = ?')
      .run(item.contact, item.subject, item.preview, item.fullText, JSON.stringify(item.messages ?? []), item.id);
  }

  markOutlookDraftSaved(id: string): void {
    // A draft is not a sent reply. Keep the original ask and prevent duplicate drafts.
    this.db.prepare(`UPDATE comms_items SET linked_reply_json = json_set(linked_reply_json, '$.draftSaved', json('true'))
      WHERE id = ? AND linked_reply_json IS NOT NULL`).run(id);
  }

  /**
   * Closes a conversation that was answered from here, and keeps the answer: it is the last word now.
   * The row gets the moment of the answer, which tells it apart from one that was put away.
   */
  markReplySent(id: string, text: string, at = new Date().toISOString()): void {
    const reply = this.updateCommsState(id, 'archived')?.linkedReply;
    if (!reply) return;
    // A page knows a reply by its ID, so that one stays. One that came back never went out.
    const outgoing: OutgoingReply | undefined = reply.outgoing && reply.outgoing.state !== 'back'
      ? { ...reply.outgoing, text: '', state: 'sent' } : undefined;
    this.db.prepare('UPDATE comms_items SET updated_at = ?, linked_reply_json = ? WHERE id = ?')
      .run(at, JSON.stringify({ ...reply, answer: { text, at }, outgoing }), id);
  }

  /**
   * Puts `next` in the place of `now`, the reply from here as somebody read it. Null is no reply. Returns false and
   * stores nothing when another one stands there by now, or the same in another state: two servers can have this
   * database open, and only one of them may send it or take it back.
   */
  replaceOutgoingReply(id: string, now: Pick<OutgoingReply, 'id' | 'state'> | null, next: OutgoingReply | null): boolean {
    const written = next ? `json_set(linked_reply_json, '$.outgoing', json(?))` : `json_remove(linked_reply_json, '$.outgoing')`;
    const { changes } = this.db.prepare(`UPDATE comms_items SET linked_reply_json = ${written} WHERE id = ? AND linked_reply_json IS NOT NULL
        AND json_extract(linked_reply_json, '$.outgoing.id') IS ? AND json_extract(linked_reply_json, '$.outgoing.state') IS ?`)
      .run(...(next ? [JSON.stringify(next)] : []), id, now?.id ?? null, now?.state ?? null);
    return Number(changes) === 1;
  }

  /** The conversations with a reply that waits to go out, or that was going out when the server stopped, in the order they were written. */
  commsOnTheirWay(): CommsItem[] {
    const rows = this.db.prepare(`SELECT * FROM comms_items WHERE json_extract(linked_reply_json, '$.outgoing.state') IN ('waiting', 'going')
      ORDER BY json_extract(linked_reply_json, '$.outgoing.at')`).all() as Record<string, unknown>[];
    return rows.map((row) => this.rowToComms(row));
  }

  /** Every stored message of one conversation in a linked account. */
  commsInLinkedConversation(connectorId: string, conversationKey: string): CommsItem[] {
    const rows = this.db.prepare('SELECT * FROM comms_items WHERE conversation_key = ? AND id >= ? AND id < ?')
      .all(conversationKey, ...linkedIdRange(connectorId)) as Record<string, unknown>[];
    return rows.map((row) => this.rowToComms(row));
  }

  private closeLinkedCommsCard(id: string): void {
    const card = this.getCardByFingerprint(id);
    if (card?.kind === 'linked_item' && (card.status === 'open' || card.status === 'snoozed')) {
      const priorSnoozedUntil = card.status === 'snoozed' ? card.snoozedUntil : null;
      this.updateCardStatus(card.id, 'done', { resolutionNote: 'comms_closed' });
      if (priorSnoozedUntil) {
        this.db.prepare(`UPDATE cards SET metadata_json = json_set(metadata_json, '$.linkedSnoozedUntil', ?) WHERE id = ?`)
          .run(priorSnoozedUntil, card.id);
      } else {
        this.db.prepare(`UPDATE cards SET metadata_json = json_remove(metadata_json, '$.linkedSnoozedUntil') WHERE id = ?`)
          .run(card.id);
      }
    }
  }

  resolveCommsEvent(item: CommsItem, reason: CommsWaitReason): boolean {
    const current = this.getCommsById(item.id);
    if (!current || current.direction !== 'inbound' || current.state !== 'needs_reply' ||
        current.workspace !== item.workspace || commsEventKey(current) !== commsEventKey(item)) return false;
    // The person's own reply is on its way there, or they have to look what became of it.
    const sent = current.linkedReply?.outgoing;
    if (sent && sent.state !== 'sent') return false;
    this.runInTransaction(() => {
      if (reason === 'resolved_by_reconciler' || reason === 'dismissed') {
        this.setMeta(suppressionKey(current), encodeSuppression(commsEventKey(current), reason));
      }
      this.db.prepare("UPDATE comms_items SET state = 'waiting', wait_reason = ? WHERE id = ?")
        .run(reason, item.id);
      if (current.linkedReply) this.closeLinkedCommsCard(item.id);
    });
    return true;
  }

  /** Puts a dismissed or plan-cleared conversation back under "Waiting on you" when nothing newer has arrived. */
  restoreDismissedCommsEvent(item: CommsItem): boolean {
    const current = this.getCommsById(item.id);
    if (!current || current.direction !== 'inbound' || current.state !== 'waiting' ||
        (current.waitReason !== 'dismissed' && current.waitReason !== 'resolved_by_reconciler') ||
        current.workspace !== item.workspace ||
        commsEventKey(current) !== commsEventKey(item)) return false;
    const card = current.linkedReply ? this.getCardByFingerprint(item.id) : null;
    if (card?.kind === 'linked_item' && typeof card.metadata.linkedMissingSince === 'string' && card.metadata.linkedMissingSince.length > 0) {
      return false;
    }
    const wasPlanCleared = current.waitReason === 'resolved_by_reconciler';
    const { chatKey } = chatIdentityForRow(current);
    const restoreRow = (row: CommsItem) => {
      const suppression = suppressionKey(row);
      if (decodeSuppression(this.getMeta(suppression))?.key === commsEventKey(row)) {
        this.db.prepare('DELETE FROM kv_meta WHERE key = ?').run(suppression);
      }
      this.db.prepare("UPDATE comms_items SET state = 'needs_reply', wait_reason = NULL WHERE id = ?")
        .run(row.id);
      const rowCard = row.linkedReply ? this.getCardByFingerprint(row.id) : null;
      if (rowCard?.kind === 'linked_item' && rowCard.status === 'done' && rowCard.resolutionNote === 'comms_closed') {
        const priorSnoozedUntil = typeof rowCard.metadata.linkedSnoozedUntil === 'string' ? rowCard.metadata.linkedSnoozedUntil : null;
        if (priorSnoozedUntil && Date.parse(priorSnoozedUntil) > Date.now()) {
          this.updateCardStatus(rowCard.id, 'snoozed', { snoozedUntil: priorSnoozedUntil });
        } else {
          this.updateCardStatus(rowCard.id, 'open');
        }
        this.db.prepare(`UPDATE cards SET metadata_json = json_remove(metadata_json, '$.linkedSnoozedUntil') WHERE id = ?`)
          .run(rowCard.id);
      }
      this.changedComms.add(row.id);
    };
    this.runInTransaction(() => {
      restoreRow(current);
      if (wasPlanCleared) {
        for (const sibling of this.listCommsInWorkspace(current.workspace)) {
          if (sibling.id === current.id || sibling.state !== 'waiting' || sibling.waitReason !== 'resolved_by_reconciler') continue;
          if (chatIdentityForRow(sibling).chatKey !== chatKey) continue;
          restoreRow(sibling);
        }
        this.markCommsTurnUndone(current.workspace, chatKey);
      }
    });
    return true;
  }

  getCommsTurn(workspace: string, chat: string): StoredTurnReading | null {
    const row = this.db.prepare(
      'SELECT workspace, chat, state, waits, since_id, wants, why, undone, read_at FROM comms_turns WHERE workspace = ? AND chat = ?'
    ).get(workspace, chat) as {
      workspace: string; chat: string; state: string; waits: number; since_id: string | null;
      wants: string; why: string; undone: number; read_at: string;
    } | undefined;
    if (!row) return null;
    return {
      workspace: row.workspace,
      chat: row.chat,
      state: row.state,
      waits: row.waits === 1,
      sinceId: row.since_id,
      wants: row.wants,
      why: row.why,
      undone: row.undone === 1,
      readAt: row.read_at,
    };
  }

  listCommsTurns(workspace?: string): StoredTurnReading[] {
    const rows = (workspace
      ? this.db.prepare('SELECT workspace, chat, state, waits, since_id, wants, why, undone, read_at FROM comms_turns WHERE workspace = ?').all(workspace)
      : this.db.prepare('SELECT workspace, chat, state, waits, since_id, wants, why, undone, read_at FROM comms_turns').all()
    ) as {
      workspace: string; chat: string; state: string; waits: number; since_id: string | null;
      wants: string; why: string; undone: number; read_at: string;
    }[];
    return rows.map((row) => ({
      workspace: row.workspace,
      chat: row.chat,
      state: row.state,
      waits: row.waits === 1,
      sinceId: row.since_id,
      wants: row.wants,
      why: row.why,
      undone: row.undone === 1,
      readAt: row.read_at,
    }));
  }

  saveCommsTurn(reading: {
    workspace: string; chat: string; state: string; waits: boolean; sinceId: string | null;
    wants: string; why: string; undone?: boolean; readAt?: string;
  }): void {
    this.db.prepare(`INSERT OR REPLACE INTO comms_turns (workspace, chat, state, waits, since_id, wants, why, undone, read_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      reading.workspace,
      reading.chat,
      reading.state,
      reading.waits ? 1 : 0,
      reading.sinceId,
      reading.wants,
      reading.why,
      reading.undone ? 1 : 0,
      reading.readAt ?? new Date().toISOString()
    );
  }

  markCommsTurnUndone(workspace: string, chat: string): void {
    this.db.prepare('UPDATE comms_turns SET undone = 1 WHERE workspace = ? AND chat = ?').run(workspace, chat);
  }

  /**
   * Re-applies a matching stored clear reading so subsequent syncs, vault reclassifications, and
   * own-message repairs keep a cleared chat resting for the exact same messages. Clear-only: never
   * puts a non-waiting row back onto "Waiting on you". Dismissed, archived, approved, source-settled
   * linked rows, and rows with an outgoing reply in flight/returned always win.
   */
  applyStoredTurn(
    item: CommsItem,
    existing?: CommsItem | null
  ): { direction: CommsItem['direction']; state: CommsItem['state']; waitReason: CommsWaitReason | null } {
    const base = { direction: item.direction, state: item.state, waitReason: item.waitReason ?? null };
    if (
      item.direction !== 'inbound' ||
      item.state !== 'needs_reply' ||
      item.channel === 'Calls' ||
      isSettledAtLinkedSource(item) ||
      hasPendingOutgoingReply(item) ||
      hasPendingOutgoingReply(existing)
    ) {
      return base;
    }
    const { chatKey, isGroup, subject } = chatIdentityForRow(item);
    const turn = this.getCommsTurn(item.workspace, chatKey);
    if (!turn || turn.undone || turn.waits) return base;
    const singleHash = chatTurnStateForChat((item.messages ?? []) as FirstLookMessage[], item.channel, subject, isGroup);
    let matches = singleHash === turn.state;
    if (!matches && item.linkedReply) {
      const siblings = this.listCommsInWorkspace(item.workspace).filter((row) => {
        if (row.id === item.id || !isTurnEligibleRow(row)) return false;
        const identity = chatIdentityForRow(row);
        return identity.kind === 'chat' && identity.chatKey === chatKey;
      });
      if (siblings.length > 0) {
        const merged = mergeChatMessages([...siblings, item]);
        matches = chatTurnStateForChat(merged, item.channel, subject, isGroup) === turn.state;
      }
    }
    if (!matches) return base;
    return { direction: 'inbound', state: 'waiting', waitReason: 'resolved_by_reconciler' };
  }

  /**
   * Atomically persists a validated plan reading and clears waiting rows when the plan confirms
   * nobody waits and the chat still holds the exact `state` hash that was read. Clear-only: never
   * reopens non-waiting rows, never overrides dismissed/archived/source-settled rows, never saves
   * or applies a clear while an outgoing reply is pending or returned, and never re-clears an
   * undone reading for these exact messages.
   */
  applyCommsTurnReading(input: {
    workspace: string;
    chatKey: string;
    rowIds: readonly string[];
    contact: string;
    channel: string;
    reading: CheckedTurnReading;
    verifyState: () => string | null;
    nowIso?: string;
  }): { applied: boolean; cleared: number } {
    let outcome = { applied: false, cleared: 0 };
    this.runInTransaction(() => {
      const liveState = input.verifyState();
      if (!liveState || liveState !== input.reading.state) return;
      const prev = this.getCommsTurn(input.workspace, input.chatKey);
      if (prev && prev.state === input.reading.state && prev.undone && !input.reading.waits) return;

      const rows = input.rowIds.map((id) => this.getCommsById(id)).filter((r): r is CommsItem => r !== null);
      // Do not save or apply a clear while a linked reply is on its way or returned for editing.
      if (!input.reading.waits && rows.some((row) => hasPendingOutgoingReply(row))) return;

      this.saveCommsTurn({
        workspace: input.workspace,
        chat: input.chatKey,
        state: input.reading.state,
        waits: input.reading.waits,
        sinceId: input.reading.sinceId,
        wants: input.reading.wants,
        why: input.reading.why,
        undone: false,
        readAt: input.nowIso,
      });
      for (const id of input.rowIds) this.changedComms.add(id);
      this.endWaitForPlan(input.rowIds);

      let cleared = 0;
      if (!input.reading.waits) {
        const clearedRows: CommsItem[] = [];
        for (const row of rows) {
          if (row.direction === 'inbound' && row.state === 'needs_reply') {
            if (this.resolveCommsEvent(row, 'resolved_by_reconciler')) {
              cleared += 1;
              clearedRows.push(row);
            }
          }
        }
        if (clearedRows.length > 0) {
          this.recordAudit({
            action: 'comms_turn_cleared',
            targetType: 'comms',
            targetId: clearedRows[0].id,
            summary: input.reading.why ? `${input.contact}: ${input.reading.why}` : `${input.contact}: Nobody waits for you.`,
            detail: input.channel,
          });
        }
      }
      outcome = { applied: true, cleared };
    });
    return outcome;
  }

  /** These mails were judged, or no plan can judge them now, so nothing holds their cards any more. Returns whether anything did. */
  endWaitForPlan(ids: readonly string[]): boolean {
    const end = this.db.prepare(`UPDATE comms_items SET linked_reply_json = json_remove(linked_reply_json, '$.unjudgedUntil')
      WHERE id = ? AND json_extract(linked_reply_json, '$.unjudgedUntil') IS NOT NULL`);
    return ids.filter((id) => Number(end.run(id).changes) > 0).length > 0;
  }

  /** The mails whose cards still wait for the plan. */
  listUnjudgedComms(): string[] {
    return (this.db.prepare("SELECT id FROM comms_items WHERE json_extract(linked_reply_json, '$.unjudgedUntil') IS NOT NULL").all() as { id: string }[]).map(({ id }) => id);
  }

  updateCommsState(id: string, state: CommsItem['state'], options?: { sentText?: string | null }): CommsItem | null {
    const now = new Date().toISOString();
    const hasSent = options?.sentText !== undefined;
    this.db
      .prepare(
        `UPDATE comms_items
         SET state = ?,
             sent_text = CASE WHEN ? THEN ? ELSE sent_text END,
             wait_reason = CASE WHEN ? = 'waiting' THEN wait_reason ELSE NULL END,
             updated_at = CASE WHEN ? IN ('approved', 'archived') THEN ? ELSE updated_at END
         WHERE id = ?`
      )
      .run(state, hasSent ? 1 : 0, options?.sentText ?? null, state, state, now, id);
    const updated = this.getCommsById(id);
    // The machine of a draft can be turned off while its note goes out. The draft comes back as it is by then.
    if (!updated) {
      this.db
        .prepare(
          hasSent
            ? `UPDATE away_drafts SET item_json = json_set(item_json, '$.state', ?, '$.updatedAt', ?, '$.sentText', ?) WHERE id = ?`
            : `UPDATE away_drafts SET item_json = json_set(item_json, '$.state', ?, '$.updatedAt', ?) WHERE id = ?`
        )
        .run(...(hasSent ? [state, now, options!.sentText ?? null, id] : [state, now, id]));
    }
    if (updated?.linkedReply && state !== 'needs_reply') this.closeLinkedCommsCard(id);
    return updated;
  }

  /**
   * Removes vault rows that another row of the same conversation has replaced, so one
   * conversation is one row. A conversation outside the current scan is never deleted outright:
   * when several stored rows share one conversation, only the newest is kept.
   */
  pruneSupersededVaultSnapshots(
    activeItems: { id: string; sourceFile: string | null }[],
    supersededFiles: string[] = []
  ): number {
    const activeIds = new Set(activeItems.map((i) => i.id));
    const activeFiles = new Set(
      activeItems.filter((i) => i.sourceFile).map((i) => i.sourceFile!.toLowerCase())
    );
    const activeLegacyKeys = new Set(
      activeItems.filter((i) => i.sourceFile).map((i) => dedupeKeyForVaultFilename(i.sourceFile!))
    );
    const superseded = new Set(supersededFiles.map((f) => f.toLowerCase()));

    const rows = (
      this.db
        .prepare(
          `SELECT id, channel, source_file, conversation_key, updated_at FROM comms_items
           WHERE source_file IS NOT NULL AND thread_id IS NULL`
        )
        .all() as {
        id: string;
        channel: string;
        source_file: string;
        conversation_key: string | null;
        updated_at: string;
      }[]
    ).map((row) => ({
      ...row,
      key: row.conversation_key ?? deriveStoredConversationKey(row.channel, row.source_file),
    }));
    const activeConversationKeys = new Set(
      rows.filter((row) => activeIds.has(row.id) && row.key).map((row) => row.key!)
    );

    const remove = this.db.prepare('DELETE FROM comms_items WHERE id = ?');
    let removed = 0;
    const leftovers = new Map<string, typeof rows>();
    for (const row of rows) {
      if (activeIds.has(row.id)) continue;
      const file = row.source_file.toLowerCase();
      if (
        superseded.has(file) ||
        activeFiles.has(file) ||
        (row.key === null && activeLegacyKeys.has(dedupeKeyForVaultFilename(row.source_file))) ||
        (row.key !== null && activeConversationKeys.has(row.key))
      ) {
        remove.run(row.id);
        removed++;
        continue;
      }
      if (row.key) {
        const group = leftovers.get(row.key);
        if (group) group.push(row);
        else leftovers.set(row.key, [row]);
      }
    }

    // Older rows the scan no longer reaches: per-day rows of one chat collapse to the newest day.
    for (const group of leftovers.values()) {
      if (group.length < 2) continue;
      group.sort(
        (a, b) =>
          extractVaultFileDate(b.source_file) - extractVaultFileDate(a.source_file) ||
          extractSnapshotClock(b.source_file) - extractSnapshotClock(a.source_file) ||
          b.updated_at.localeCompare(a.updated_at)
      );
      for (const stale of group.slice(1)) {
        remove.run(stale.id);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Re-applies the attention rules to stored vault rows the current scan did not refresh.
   * It only ever lowers a row from `needs_reply` to `waiting`, so an older bot email or a
   * closing "thanks" stops counting without the row being deleted.
   */
  reclassifyStoredVaultComms(
    refreshedIds: Set<string>,
    classify: (item: CommsItem) => { state: CommsItem['state']; waitReason: CommsWaitReason | null }
  ): number {
    const rows = this.db
      .prepare(
        `SELECT * FROM comms_items
         WHERE direction = 'inbound' AND state = 'needs_reply' AND source_file IS NOT NULL AND thread_id IS NULL`
      )
      .all() as Record<string, unknown>[];
    let changed = 0;
    for (const raw of rows) {
      const item = this.rowToComms(raw);
      if (refreshedIds.has(item.id)) continue;
      const verdict = classify(item);
      const effective = this.applyStoredTurn({ ...item, state: verdict.state, waitReason: verdict.waitReason });
      if (effective.state !== 'waiting') continue;
      this.db
        .prepare(`UPDATE comms_items SET state = 'waiting', wait_reason = ? WHERE id = ?`)
        .run(effective.waitReason, item.id);
      changed++;
    }
    return changed;
  }

  /**
   * Goes through every stored conversation after it became known better who the person is. `repaired` returns the
   * same object for one that stays as it is. What was put away or settled stays so.
   */
  repairOwnMessages(repaired: (item: CommsItem) => CommsItem): void {
    const rows = this.db.prepare(`SELECT id FROM comms_items WHERE direction <> 'outbound_draft' AND messages_json LIKE '%"isOperator":%'`).all();
    const write = this.db.prepare(`UPDATE comms_items SET messages_json = ?, direction = ?, state = ?, wait_reason = ?,
      source_message_id = ?, last_inbound_at = ?, key_at = ?, event_key = ? WHERE id = ?`);
    for (const id of idsOf(rows)) {
      const before = this.getCommsById(id)!;
      const item = repaired(before);
      if (item === before) continue;
      // A message from an account that it no longer lists waits for nothing, and gives no reason.
      const settled = before.state === 'archived' || before.state === 'approved' ||
        before.waitReason === 'resolved_by_reconciler' || before.waitReason === 'dismissed' ||
        Boolean(before.linkedReply && before.state === 'waiting' && !before.waitReason);
      const { direction, state, waitReason } = settled ? before : this.applyStoredTurn(item);
      // Without this the next read would take it for a new message, and bring back what was put away.
      const key = commsEventKey(item);
      const suppression = suppressionKey(before);
      const priorSuppression = decodeSuppression(this.getMeta(suppression));
      if (priorSuppression?.key === commsEventKey(before)) {
        this.setMeta(suppression, encodeSuppression(key, priorSuppression.reason));
      }
      write.run(JSON.stringify(item.messages), direction, state, waitReason ?? null, item.sourceMessageId ?? null, item.lastInboundAt ?? null,
        item.keyAt ?? null, key, id);
      if (!item.linkedReply || state === before.state) continue;
      const card = this.getCardByFingerprint(id);
      if (state !== 'needs_reply') this.closeLinkedCommsCard(id);
      else if (card?.resolutionNote === 'comms_closed') this.updateCardStatus(card.id, 'open');
    }
  }

  /** All conversations stored in one workspace, newest first. */
  listCommsInWorkspace(workspace: string): CommsItem[] {
    const rows = this.db
      .prepare('SELECT id FROM comms_items WHERE workspace = ? ORDER BY updated_at DESC, rowid')
      .all(workspace);
    return this.keptComms.list(idsOf(rows))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Every conversation waiting on the operator, plus the 80 most recent others. The waiting rows
   * are never cut off, so the list always holds exactly what the Comms badge counts.
   */
  listComms(hiddenGroups: readonly string[] = []): CommsItem[] {
    const shown = outsideOf(hiddenGroups);
    const active = this.db
      .prepare(
        `SELECT id FROM comms_items
         WHERE ((direction = 'inbound' AND state = 'needs_reply')
            OR (direction = 'outbound_draft' AND state = 'pending_review')) AND ${shown}
         ORDER BY updated_at DESC, rowid`
      )
      .all(...hiddenGroups);
    const others = this.db
      .prepare(
        `SELECT id FROM comms_items
         WHERE NOT (
           (direction = 'inbound' AND state = 'needs_reply')
           OR (direction = 'outbound_draft' AND state = 'pending_review')
         ) AND ${shown}
         ORDER BY updated_at DESC, rowid LIMIT 80`
      )
      .all(...hiddenGroups);
    // Keep recent undoable plan-cleared rows in the snapshot even when >80 newer resting rows exist,
    // without adding a non-covering scan over comms_items.
    const auditCleared = this.db
      .prepare(
        `SELECT target_id FROM audit_log
         WHERE action = 'comms_turn_cleared' AND target_type = 'comms'
         ORDER BY created_at DESC, rowid DESC LIMIT 30`
      )
      .all() as { target_id: string }[];
    const baseIds = [...new Set([...idsOf(active), ...idsOf(others)])];
    const baseSet = new Set(baseIds);
    const extraUndoIds = [...new Set(auditCleared.map((r) => String(r.target_id)).filter((id) => !baseSet.has(id)))];
    const items = [...this.keptComms.list(baseIds)];
    if (extraUndoIds.length > 0) {
      const hiddenSet = new Set(hiddenGroups);
      for (const item of this.keptComms.list(extraUndoIds)) {
        if (
          item.direction === 'inbound' &&
          item.state === 'waiting' &&
          item.waitReason === 'resolved_by_reconciler' &&
          !(item.groupId && hiddenSet.has(item.groupId))
        ) {
          items.push(item);
        }
      }
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Files everything stored of an account's conversations, and the cards that stand for them, under
   * another workspace. Returns whether there was anything to move.
   */
  moveLinkedComms(connectorId: string, workspace: string): boolean {
    const elsewhere = [...linkedIdRange(connectorId), workspace];
    // A mail that the person's notes hold too stands where the note stands.
    const isNoted = `json_extract(linked_reply_json, '$.noted') IS NOT NULL`;
    const rows = this.db.prepare(`SELECT * FROM comms_items WHERE id >= ? AND id < ? AND workspace <> ? AND NOT (${isNoted})`).all(...elsewhere);
    return this.transaction(() => {
      for (const row of rows) this.moveCommsRow(row, workspace);
      // A card can stand elsewhere than its message, as after the workspace of both was removed.
      const cards = this.db.prepare(`UPDATE cards SET workspace = ? WHERE fingerprint >= ? AND fingerprint < ? AND workspace <> ?
          AND NOT EXISTS (SELECT 1 FROM comms_items WHERE id = fingerprint AND ${isNoted})`)
        .run(workspace, ...elsewhere).changes;
      return rows.length > 0 || cards > 0;
    });
  }

  /** Every stored mail of one linked account, without its text. */
  listLinkedMails(connectorId: string): (Pick<CommsItem, 'id' | 'workspace' | 'conversationKey' | 'sourceMessageId' | 'state' | 'lastInboundAt' | 'linkedReply'> & { sender: string })[] {
    const rows = this.db.prepare(`SELECT id, workspace, conversation_key, source_message_id, state, last_inbound_at, linked_reply_json,
        COALESCE(json_extract(messages_json, '$[0].sender'), contact) AS sender
      FROM comms_items WHERE id >= ? AND id < ? AND linked_reply_json IS NOT NULL`).all(...linkedIdRange(connectorId)) as Record<string, string | null>[];
    return rows.map((row) => ({
      id: row.id!, workspace: row.workspace!, conversationKey: row.conversation_key ?? undefined, sourceMessageId: row.source_message_id,
      state: row.state as CommsItem['state'], lastInboundAt: row.last_inbound_at, linkedReply: JSON.parse(row.linked_reply_json!), sender: row.sender ?? '',
    }));
  }

  /** Files a mail of a linked account, and its card, under the workspace of the note that holds it too. */
  placeNotedMail(id: string, workspace: string): void {
    const row = this.db.prepare('SELECT * FROM comms_items WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row || (row.workspace === workspace && this.rowToComms(row).linkedReply?.noted)) return;
    // First, because its group follows the workspace only once the row says so.
    this.db.prepare(`UPDATE comms_items SET linked_reply_json = json_set(linked_reply_json, '$.noted', json('true')) WHERE id = ?`).run(id);
    this.moveCommsRow(row, workspace);
    this.db.prepare('UPDATE cards SET workspace = ? WHERE fingerprint = ? AND workspace <> ?').run(workspace, id, workspace);
  }

  deleteComms(id: string): void {
    this.db.prepare('DELETE FROM comms_items WHERE id = ?').run(id);
    this.changedComms.add(id);
  }

  /** One linked account's conversations that wait on the operator. */
  listWaitingLinkedComms(connectorId: string): CommsItem[] {
    const rows = this.db
      .prepare(`SELECT id FROM comms_items WHERE id >= ? AND id < ? AND state = 'needs_reply' AND linked_reply_json IS NOT NULL`)
      .all(...linkedIdRange(connectorId));
    return this.keptComms.list(idsOf(rows));
  }

  /**
   * Everything one account puts on the screen, as text: its cards, conversations, tracker items and
   * Health rows, without the time of the last check. Two equal texts mean a read changed nothing.
   */
  linkedAccountState(connectorId: string): string {
    const range = linkedIdRange(connectorId);
    const ids = [`linked:${connectorId}`, `connector:${connectorId}`, 'linked:collection'];
    const tracker = connectorId === 'linear' || connectorId === 'plane';
    return JSON.stringify([
      this.db.prepare('SELECT id, status, workspace, updated_at FROM cards WHERE fingerprint >= ? AND fingerprint < ? ORDER BY id').all(...range),
      this.db.prepare('SELECT id, status, updated_at FROM cards WHERE id IN (?, ?) ORDER BY id').all(...ids.slice(0, 2).map((id) => `auto-health:${id}`)),
      // Whether the person ever wrote to a sender can come later than the mail, and asks the plan anew.
      this.db.prepare("SELECT id, state, workspace, event_key, updated_at, json_extract(messages_json, '$[#-1].youWrote') AS wrote FROM comms_items WHERE id >= ? AND id < ? ORDER BY id").all(...range),
      this.db.prepare('SELECT id, state, summary FROM health_checks WHERE id IN (?, ?, ?) ORDER BY id').all(...ids),
      tracker ? this.db.prepare('SELECT * FROM tracker_items WHERE source = ? ORDER BY id').all(connectorId) : [],
      tracker ? this.db.prepare("SELECT id, status, updated_at FROM cards WHERE kind = 'tracker_triage' ORDER BY id").all() : [],
    ]);
  }

  /** Every draft with its state, as one text that differs once a draft was added, changed or decided. */
  draftsMark(): string {
    return JSON.stringify(this.db.prepare(
      "SELECT id, state, updated_at FROM comms_items WHERE direction = 'outbound_draft' ORDER BY id"
    ).all());
  }

  /**
   * The Comms badge: conversations where a person is waiting for the operator, and nothing else.
   * Drafts, call summaries, bot mail, closing acknowledgments, conversations the operator
   * answered last, and archived rows are never counted. The web fallback and the default
   * `Waiting on you` tab apply the same rule.
   */
  countActionableCommsByWorkspace(hiddenGroups: readonly string[] = []): Record<string, number> {
    const rows = this.db
      .prepare(
        `SELECT workspace, COUNT(*) AS n FROM comms_items
         WHERE direction = 'inbound' AND state = 'needs_reply' AND ${outsideOf(hiddenGroups)} GROUP BY workspace`
      )
      .all(...hiddenGroups) as { workspace: string; n: number }[];
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.workspace] = Number(r.n);
    return counts;
  }

  private rowToComms(r: Record<string, unknown>): CommsItem {
    let parsedMessages: CommsItem['messages'] = [];
    try {
      const raw = JSON.parse(String(r.messages_json || '[]'));
      if (Array.isArray(raw)) parsedMessages = raw;
    } catch {
      parsedMessages = [];
    }
    return {
      id: String(r.id),
      workspace: String(r.workspace),
      groupId: groupOf(r),
      channel: String(r.channel),
      direction: r.direction as CommsItem['direction'],
      state: r.state as CommsItem['state'],
      contact: String(r.contact),
      subject: String(r.subject),
      preview: String(r.preview),
      fullText: String(r.full_text),
      ...(r.sent_text ? { sentText: String(r.sent_text) } : {}),
      messages: parsedMessages,
      ...(r.linked_reply_json ? { linkedReply: JSON.parse(String(r.linked_reply_json)) } : {}),
      sourceMessageId: r.source_message_id ? String(r.source_message_id) : null,
      ...(r.ask_key ? { askKey: String(r.ask_key) } : {}),
      lastInboundAt: r.last_inbound_at ? String(r.last_inbound_at) : null,
      lastActivityAt: r.last_activity_at ? String(r.last_activity_at) : null,
      ...(r.key_at ? { keyAt: String(r.key_at) } : {}),
      conversationKey: r.conversation_key ? String(r.conversation_key) : null,
      waitReason: r.wait_reason ? (String(r.wait_reason) as CommsWaitReason) : null,
      sourceFile: r.source_file ? String(r.source_file) : null,
      threadId: r.thread_id ? String(r.thread_id) : null,
      threadLink: r.thread_link ? String(r.thread_link) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // ---- Health & Subscriptions ----

  replaceHealthChecks(items: HealthCheck[]): void {
    this.runInTransaction(() => {
      this.db.exec('DELETE FROM health_checks');
      this.insertHealthChecks(items);
    });
  }

  /** Puts `items` in place of the stored checks named in `ids`. Every other check stays as it is. */
  putHealthChecks(ids: readonly string[], items: readonly HealthCheck[]): void {
    this.runInTransaction(() => {
      const del = this.db.prepare('DELETE FROM health_checks WHERE id = ?');
      for (const id of ids) del.run(id);
      this.insertHealthChecks(items);
    });
  }

  private insertHealthChecks(items: readonly HealthCheck[]): void {
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO health_checks (id, category, name, state, summary, detail, repair_hint, last_checked_at, last_success_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const nowIso = new Date().toISOString();
    for (const h of items) {
      stmt.run(
        String(h.id ?? ''),
        String(h.category ?? 'host'),
        String(h.name ?? h.id ?? 'Check'),
        String(h.state ?? 'unknown'),
        typeof h.summary === 'string' ? h.summary : '',
        typeof h.detail === 'string' ? h.detail : null,
        typeof h.repairHint === 'string' ? h.repairHint : null,
        typeof h.lastCheckedAt === 'string' && h.lastCheckedAt ? h.lastCheckedAt : nowIso,
        typeof h.lastSuccessAt === 'string' && h.lastSuccessAt ? h.lastSuccessAt : null
      );
    }
  }

  listHealthChecks(): HealthCheck[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM health_checks ORDER BY CASE state WHEN 'broken' THEN 0 WHEN 'degraded' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END, category, name`
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      category: r.category as HealthCheck['category'],
      name: String(r.name),
      state: r.state as HealthCheck['state'],
      summary: String(r.summary),
      detail: r.detail ? String(r.detail) : null,
      repairHint: r.repair_hint ? String(r.repair_hint) : null,
      lastCheckedAt: String(r.last_checked_at),
      lastSuccessAt: r.last_success_at ? String(r.last_success_at) : null,
    }));
  }

  replaceSubscriptions(items: SubscriptionStatus[]): void {
    this.runInTransaction(() => {
      this.db.exec('DELETE FROM subscriptions');
      const stmt = this.db.prepare(
        `INSERT INTO subscriptions (
          id, name, provider, provider_id, state, can_serve, quota_exhausted, five_hour_pct, seven_day_pct,
          five_hour_resets_at, seven_day_resets_at, runs_24h, failed_runs_24h, routing_order, is_last_resort, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const s of items) {
        stmt.run(
          s.id,
          s.name,
          s.provider,
          s.providerId,
          s.state,
          s.canServe ? 1 : 0,
          s.quotaExhausted ? 1 : 0,
          s.fiveHourPct ?? null,
          s.sevenDayPct ?? null,
          s.fiveHourResetsAt ?? null,
          s.sevenDayResetsAt ?? null,
          s.runs24h ?? 0,
          s.failedRuns24h ?? 0,
          s.routingOrder ?? null,
          s.isLastResort ? 1 : 0,
          s.updatedAt ?? new Date().toISOString()
        );
      }
    });
  }

  listSubscriptions(): SubscriptionStatus[] {
    const rows = this.db
      .prepare('SELECT * FROM subscriptions ORDER BY COALESCE(routing_order, 99), name')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      provider: String(r.provider),
      providerId: String(r.provider_id),
      state: r.state as SubscriptionStatus['state'],
      canServe: Boolean(r.can_serve),
      quotaExhausted: Boolean(r.quota_exhausted),
      fiveHourPct: r.five_hour_pct === null ? null : Number(r.five_hour_pct),
      sevenDayPct: r.seven_day_pct === null ? null : Number(r.seven_day_pct),
      fiveHourResetsAt: r.five_hour_resets_at ? String(r.five_hour_resets_at) : null,
      sevenDayResetsAt: r.seven_day_resets_at ? String(r.seven_day_resets_at) : null,
      runs24h: Number(r.runs_24h),
      failedRuns24h: Number(r.failed_runs_24h),
      routingOrder: r.routing_order === null ? null : Number(r.routing_order),
      isLastResort: Boolean(r.is_last_resort),
      updatedAt: String(r.updated_at),
    }));
  }

  // ---- Trackers ----

  getTrackerItemById(id: string): TrackerItem | null {
    const r = this.db.prepare('SELECT * FROM tracker_items WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToTracker(r) : null;
  }

  /** The account the item was read with, null for a row an older build stored, undefined when it is gone. */
  getTrackerItemReadAccount(id: string): string | null | undefined {
    const r = this.db.prepare('SELECT read_account FROM tracker_items WHERE id = ?').get(id) as { read_account?: string | null } | undefined;
    return r ? (r.read_account ?? null) : undefined;
  }

  /** Each stored row of a tracker. An older build stored no account. */
  listTrackerRowAccounts(source: 'linear' | 'plane'): StoredTrackerRow[] {
    return (this.db.prepare('SELECT id, issue_key, owner_bucket, read_account FROM tracker_items WHERE source = ?').all(source) as {
      id: string;
      issue_key: string;
      owner_bucket: string;
      read_account?: string | null;
    }[]).map((r) => ({ id: r.id, issueKey: r.issue_key, mine: r.owner_bucket === 'me', account: r.read_account ?? null }));
  }

  replaceTrackerItems(
    source: 'linear' | 'plane',
    items: (TrackerItem & { ownerScopes?: readonly TrackerGroup[] })[],
    keepIds: readonly string[] = [],
    todayPkt?: string,
    account: string | null = null
  ): void {
    this.runInTransaction(() => {
      const stood = this.groupsIn('tracker_items');
      // A row in `keepIds` stays as it was: its item was listed, but its new answer was malformed.
      // Only its due state moves on with the day. A row with no account takes the one of the read that
      // listed it; a row read with another account keeps its own, so a change to it is still refused.
      const keep = new Set(keepIds);
      const del = this.db.prepare('DELETE FROM tracker_items WHERE id = ?');
      const redate = this.db.prepare(
        `UPDATE tracker_items SET is_overdue = (due_date IS NOT NULL AND due_date < ?), is_due_today = (due_date IS NOT NULL AND due_date = ?) WHERE id = ?`
      );
      const restamp = this.db.prepare('UPDATE tracker_items SET read_account = ? WHERE id = ? AND (read_account IS NULL OR read_account = ?)');
      for (const row of this.db.prepare('SELECT id FROM tracker_items WHERE source = ?').all(source) as { id: string }[]) {
        if (!keep.has(row.id)) del.run(row.id);
        else {
          if (todayPkt) redate.run(todayPkt, todayPkt, row.id);
          if (account) restamp.run(account, row.id, account);
        }
      }
      const stmt = this.db.prepare(
        `INSERT INTO tracker_items (
          id, source, workspace, issue_key, title, state_name, state_group, priority,
          assignee_name, owner_bucket, due_date, is_overdue, is_due_today, url, project_name, updated_at,
          owner_scopes_json, read_account, group_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const t of items) {
        stmt.run(
          t.id,
          t.source,
          t.workspace,
          t.issueKey,
          t.title,
          t.stateName,
          t.stateGroup,
          t.priority,
          t.assigneeName,
          t.ownerBucket,
          t.dueDate,
          t.isOverdue ? 1 : 0,
          t.isDueToday ? 1 : 0,
          t.url,
          t.projectName,
          t.updatedAt,
          t.ownerScopes ? storedGroups(t.ownerScopes) : null,
          account,
          stood(t.id, t.workspace)
        );
      }
    });
  }

  /** Brings every stored item's overdue and due-today marks in line with `todayPkt`, for days that pass between two reads. */
  redateTrackerItems(todayPkt: string): void {
    this.db
      .prepare(
        `UPDATE tracker_items SET is_overdue = due_date < @today, is_due_today = due_date = @today
         WHERE due_date IS NOT NULL AND (is_overdue != (due_date < @today) OR is_due_today != (due_date = @today))`
      )
      .run({ today: todayPkt });
  }

  /** Files a change the tracker accepted, so the item shows it before the next read. */
  applyTrackerChange(id: string, change: { close?: boolean; dueDate?: string }, todayPkt: string): void {
    if (change.close) {
      this.db.prepare('DELETE FROM tracker_items WHERE id = ?').run(id);
    } else if (change.dueDate) {
      this.db
        .prepare('UPDATE tracker_items SET due_date = @due, is_overdue = @due < @today, is_due_today = @due = @today WHERE id = @id')
        .run({ due: change.dueDate, today: todayPkt, id });
    }
  }

  listTrackerItems(): TrackerItem[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM tracker_items ORDER BY is_overdue DESC, is_due_today DESC, COALESCE(due_date, '9999-12-31') ASC, updated_at DESC, id`
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToTracker(r));
  }

  private rowToTracker(r: Record<string, unknown>): TrackerItem {
    return {
      id: String(r.id),
      source: r.source as 'linear' | 'plane',
      workspace: String(r.workspace),
      groupId: groupOf(r),
      issueKey: String(r.issue_key),
      title: String(r.title),
      stateName: String(r.state_name),
      stateGroup: String(r.state_group),
      priority: r.priority as Priority,
      assigneeName: r.assignee_name ? String(r.assignee_name) : null,
      ownerBucket: r.owner_bucket as TrackerItem['ownerBucket'],
      dueDate: r.due_date ? String(r.due_date) : null,
      isOverdue: Boolean(r.is_overdue),
      isDueToday: Boolean(r.is_due_today),
      url: r.url ? String(r.url) : null,
      projectName: r.project_name ? String(r.project_name) : null,
      updatedAt: String(r.updated_at),
      ...(stampOnlyReads(r.read_account as string | null) ? { readOnly: true } : {}),
    };
  }

  // ---- Preference rules ----

  /** A rule that comes back brings the time it was made: of two rules for one card, the later one wins. Returns it as stored. */
  addRule(input: Omit<PreferenceRule, 'id' | 'createdAt'> & { createdAt?: string }): PreferenceRule {
    const id = `rule_${crypto.randomUUID().slice(0, 10)}`;
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO preference_rules (id, rule_type, match_field, match_value, priority_override, reason, active, created_at, workspace, group_id, match_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.ruleType,
        input.matchField,
        input.matchValue,
        input.priorityOverride,
        input.reason,
        input.active ? 1 : 0,
        createdAt,
        input.workspace ?? null,
        input.groupId ?? null,
        input.matchName ?? null
      );
    return this.listRules().find((rule) => rule.id === id)!;
  }

  listRules(): PreferenceRule[] {
    const rows = this.db
      .prepare('SELECT * FROM preference_rules ORDER BY created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      workspace: r.workspace == null ? null : String(r.workspace),
      groupId: groupOf(r),
      ruleType: r.rule_type as PreferenceRule['ruleType'],
      matchField: r.match_field as PreferenceRule['matchField'],
      matchValue: String(r.match_value),
      matchName: r.match_name == null ? null : String(r.match_name),
      priorityOverride: r.priority_override ? (r.priority_override as Priority) : null,
      reason: String(r.reason),
      active: Boolean(r.active),
      createdAt: String(r.created_at),
    }));
  }

  toggleRule(id: string, active: boolean): PreferenceRule | null {
    this.db
      .prepare('UPDATE preference_rules SET active = ? WHERE id = ?')
      .run(active ? 1 : 0, id);
    return this.listRules().find((r) => r.id === id) ?? null;
  }

  /** One about due tasks is for a single group, so only that of `groupId` goes. */
  deletePriorityRulesForTarget(
    matchField: PreferenceRule['matchField'],
    matchValue: string,
    groupId: string | null
  ): void {
    this.db
      .prepare(
        `DELETE FROM preference_rules WHERE rule_type IN ('boost', 'demote') AND match_field = ? AND LOWER(match_value) = LOWER(?)
           AND (match_field != 'due_tasks' OR group_id IS ?)`
      )
      .run(matchField, matchValue, groupId);
  }

  deleteRule(id: string): boolean {
    const res = this.db.prepare('DELETE FROM preference_rules WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  // ---- Push ----

  /** Returns whether anything changed: a browser gives its subscription again each time it opens the page. */
  savePushSubscription(sub: {
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent?: string | null;
    /** Asked about again before each alert. */
    letInAs: LetInAs | null;
    /** The computer it is on: see `computerOf`. Null where nobody can say. */
    computer?: string | null;
    /** Whether alerts may ring there. Left out, that stays as it was, and a new browser is silent. */
    sound?: boolean;
  }): boolean {
    const res = this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, created_at, let_in_kind, let_in_value, sound, computer)
         VALUES ($endpoint, $p256dh, $auth, $userAgent, $createdAt, $letInKind, $letInValue, COALESCE($sound, 0), $computer)
         ON CONFLICT(endpoint) DO UPDATE
           SET p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent,
             let_in_kind = excluded.let_in_kind, let_in_value = excluded.let_in_value, sound = COALESCE($sound, sound), computer = excluded.computer
           WHERE (p256dh, auth, user_agent, let_in_kind, let_in_value, sound, computer)
             IS NOT (excluded.p256dh, excluded.auth, excluded.user_agent, excluded.let_in_kind, excluded.let_in_value, COALESCE($sound, sound), excluded.computer)`
      )
      .run({
        endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, userAgent: sub.userAgent ?? null, createdAt: new Date().toISOString(),
        letInKind: sub.letInAs?.kind ?? null, letInValue: sub.letInAs?.value ?? null, sound: sub.sound === undefined ? null : Number(sub.sound),
        computer: sub.computer ?? null,
      });
    return Number(res.changes) > 0;
  }

  deletePushSubscription(endpoint: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }

  /** Every subscription. `letInAs` and `computer` are null for one from before that was kept. */
  listPushSubscriptions(): {
    endpoint: string; keys: { p256dh: string; auth: string }; createdAt: string; letInAs: LetInAs | null; sound: boolean; computer: string | null;
  }[] {
    const rows = this.db
      .prepare('SELECT endpoint, p256dh, auth, created_at, let_in_kind, let_in_value, sound, computer FROM push_subscriptions')
      .all() as {
        endpoint: string; p256dh: string; auth: string; created_at: string;
        let_in_kind: LetInAs['kind'] | null; let_in_value: string | null; sound: number; computer: string | null;
      }[];
    return rows.map((r) => ({
      endpoint: r.endpoint,
      keys: { p256dh: r.p256dh, auth: r.auth },
      createdAt: r.created_at,
      letInAs: r.let_in_kind && { kind: r.let_in_kind, value: r.let_in_value ?? '' },
      sound: r.sound === 1,
      // One that this computer let in was on it, also before that was kept.
      computer: r.computer ?? (r.let_in_kind === 'computer' ? THIS_COMPUTER_NAME : null),
    }));
  }

  /** Whether an alert has told of this, or is on its way. */
  hasPushBeenSent(dedupeKey: string): boolean {
    return this.pushClaims.has(dedupeKey) || this.isPushNoted(dedupeKey);
  }

  private isPushNoted(dedupeKey: string): boolean {
    const r = this.db
      .prepare('SELECT 1 FROM push_sent_log WHERE dedupe_key = ?')
      .get(dedupeKey);
    return Boolean(r);
  }

  markPushSent(dedupeKey: string, cardId: string): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO push_sent_log (dedupe_key, card_id, sent_at) VALUES (?, ?, ?)'
      )
      .run(dedupeKey, cardId, new Date().toISOString());
  }

  /**
   * What the alerts on their way tell of, by key. The database hears of it only once somebody was told: when the
   * server stops before that, the alert goes after its next start. It can then come twice, but never not at all.
   */
  private readonly pushClaims = new Map<string, PushClaim>();

  /**
   * Takes every key for one alert at once, before any delivery starts, or none if one is taken. Two
   * paths that bring the same ask at the same moment cannot both pass, since nothing else runs in between.
   */
  claimPush(keys: readonly string[], cardId: string): PushClaim | null {
    if (keys.some((key) => this.hasPushBeenSent(key))) return null;
    const claim = { cardId };
    for (const key of keys) this.pushClaims.set(key, claim);
    return claim;
  }

  /** Forgets that a card alerted, as T3 waits for another answer to what it shows. */
  forgetPushes(cardId: string): void {
    this.db.prepare('DELETE FROM push_sent_log WHERE card_id = ?').run(cardId);
  }

  /** Ends a claim. It is noted for good when its alert told somebody. Else a later pass can try again. */
  settlePush(claim: PushClaim, told: boolean): void {
    const keys = [...this.pushClaims].filter(([, one]) => one === claim).map(([key]) => key);
    if (told) this.transaction(() => { for (const key of keys) this.markPushSent(key, claim.cardId); });
    for (const key of keys) this.pushClaims.delete(key);
  }

  /** A card that goes on under another key told of it when an alert told of one from before. One that is on its way decides for both. */
  carryPush(before: readonly string[], key: string, cardId: string): void {
    const claim = before.map((one) => this.pushClaims.get(one)).find((one) => one);
    if (before.some((one) => this.isPushNoted(one))) this.markPushSent(key, cardId);
    else if (claim) this.pushClaims.set(key, claim);
  }

  /** Forgets that an alert told of this, so that it can alert again. */
  releasePush(keys: readonly string[], cardId: string): void {
    const remove = this.db.prepare('DELETE FROM push_sent_log WHERE dedupe_key = ? AND card_id = ?');
    for (const key of keys) {
      remove.run(key, cardId);
      if (this.pushClaims.get(key)?.cardId === cardId) this.pushClaims.delete(key);
    }
  }

  // ---- Persistent T3 Confirmation Receipts ----

  assertWritable(): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO kv_meta (key, value) VALUES ('__write_probe', ?)`)
      .run(new Date(Date.now()).toISOString());
  }

  isMessageLocallyResolvedBefore(
    threadId: string,
    messageId: string,
    beforeIso: string
  ): boolean {
    const beforeMs = Date.parse(beforeIso);
    if (!Number.isFinite(beforeMs) || !messageId) return false;
    try {
      const commsRows = this.db
        .prepare(
          `SELECT state, updated_at FROM comms_items
           WHERE thread_id = ? AND source_message_id = ? AND direction = 'outbound_draft'`
        )
        .all(threadId, messageId) as { state: string; updated_at: string }[];
      const cardRows = this.db
        .prepare(
          `SELECT status, resolved_at, updated_at FROM cards
           WHERE thread_id = ? AND ask_message_id = ? AND kind = 'outbound_draft'`
        )
        .all(threadId, messageId) as { status: string; resolved_at: string | null; updated_at: string }[];
      if (commsRows.length === 0 && cardRows.length === 0) return false;
      const commsClosed = commsRows.every((r) => {
        if (r.state !== 'approved' && r.state !== 'archived') return false;
        const ms = Date.parse(r.updated_at);
        return Number.isFinite(ms) && ms < beforeMs;
      });
      const cardsClosed = cardRows.every((r) => {
        if (r.status !== 'done' && r.status !== 'hidden') return false;
        const ms = Date.parse(r.resolved_at ?? r.updated_at);
        return Number.isFinite(ms) && ms < beforeMs;
      });
      return commsClosed && cardsClosed;
    } catch {
      return false;
    }
  }

  getT3ConfirmReceiptInfo(
    keys: readonly string[]
  ): { status: 'confirmed' | 'uncertain'; createdAtMs: number } | null {
    if (keys.length === 0) return null;
    let earliestUncertain: number | null = null;
    // Do NOT swallow SQLite read failures here: callers fail closed (503) rather than treating
    // a transient storage lookup failure after restart as "no prior receipt" and double-sending.
    const stmt = this.db.prepare(
      'SELECT status, created_at FROM t3_confirm_receipts WHERE receipt_key = ? LIMIT 1'
    );
    for (const key of keys) {
      const row = stmt.get(key) as { status?: string; created_at?: string } | undefined;
      if (!row) continue;
      const createdMs = row.created_at ? Date.parse(row.created_at) : Date.now();
      const safeMs = Number.isFinite(createdMs) ? createdMs : Date.now();
      if (row.status === 'confirmed' || !row.status) {
        return { status: 'confirmed', createdAtMs: safeMs };
      }
      if (row.status === 'uncertain') {
        earliestUncertain =
          earliestUncertain === null ? safeMs : Math.min(earliestUncertain, safeMs);
      }
    }
    return earliestUncertain !== null ? { status: 'uncertain', createdAtMs: earliestUncertain } : null;
  }

  getT3ConfirmReceiptStatus(keys: readonly string[]): 'confirmed' | 'uncertain' | null {
    try {
      return this.getT3ConfirmReceiptInfo(keys)?.status ?? null;
    } catch {
      return null;
    }
  }

  hasT3ConfirmReceipt(keys: readonly string[]): boolean {
    return this.getT3ConfirmReceiptStatus(keys) === 'confirmed';
  }

  /** Claim all aliases under one BEGIN IMMEDIATE. Only a competing receipt returns false. */
  claimT3ConfirmReceipts(keys: readonly string[], status: 'uncertain' = 'uncertain'): boolean {
    if (!keys.length) return true;
    const conflict = new Error('A T3 receipt already exists');
    try {
      return this.transaction(() => {
        const exists = this.db.prepare('SELECT 1 FROM t3_confirm_receipts WHERE receipt_key = ?');
        if (keys.some((key) => exists.get(key))) throw conflict;
        if (!this.recordT3ConfirmReceipts(keys, status)) throw new Error('Could not persist T3 receipts');
        return true;
      });
    } catch (err) {
      if (err === conflict) return false;
      throw err;
    }
  }

  recordT3ConfirmReceipts(
    keys: readonly string[],
    status: 'confirmed' | 'uncertain' = 'confirmed'
  ): boolean {
    if (keys.length === 0) return true;
    const now = new Date(Date.now()).toISOString();
    try {
      this.transaction(() => {
        const stmt = this.db.prepare(
          `INSERT INTO t3_confirm_receipts (receipt_key, status, created_at)
           VALUES (?, ?, ?)
           ON CONFLICT(receipt_key) DO UPDATE SET
             status = CASE WHEN excluded.status = 'confirmed' THEN 'confirmed' ELSE t3_confirm_receipts.status END,
             created_at = CASE
               WHEN t3_confirm_receipts.status = 'confirmed' THEN t3_confirm_receipts.created_at
               WHEN t3_confirm_receipts.status = 'uncertain' AND excluded.status = 'uncertain'
                 THEN MIN(t3_confirm_receipts.created_at, excluded.created_at)
               ELSE excluded.created_at
             END`
        );
        for (const key of keys) {
          stmt.run(key, status, now);
        }
        // Cap only uncertain draft receipts. A pending request can remain live
        // indefinitely, so draft churn must never release its answer reservation.
        this.db.exec(
          `DELETE FROM t3_confirm_receipts
           WHERE status != 'confirmed' AND receipt_key NOT LIKE 'pending-req:%'
             AND receipt_key NOT IN (
               SELECT receipt_key FROM t3_confirm_receipts
               WHERE status != 'confirmed' AND receipt_key NOT LIKE 'pending-req:%'
               ORDER BY created_at DESC LIMIT 4096
             )`
        );
      });
      return true;
    } catch {
      // best-effort persistence; in-memory receipts still protect active process
      return false;
    }
  }

  clearT3ConfirmReceipts(keys: readonly string[]): void {
    if (keys.length === 0) return;
    const stmt = this.db.prepare('DELETE FROM t3_confirm_receipts WHERE receipt_key = ?');
    for (const key of keys) {
      stmt.run(key);
    }
  }

  // ---- Audit ----

  recordAudit(entry: Omit<AuditEntry, 'id' | 'createdAt'>, also?: readonly string[]): AuditEntry {
    const id = `aud_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const extra = also?.length ? JSON.stringify([...new Set(also)]) : null;
    this.db
      .prepare(
        `INSERT INTO audit_log (id, action, target_type, target_id, summary, detail, also_targets, created_at, closed_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, entry.action, entry.targetType, entry.targetId, entry.summary, entry.detail, extra, now, entry.closed ? JSON.stringify(entry.closed) : null);
    return { ...entry, id, createdAt: now };
  }

  /**
   * Newest first, also of what happened in the same millisecond.
   * Leaves out entries about a hidden group's rows. Once such a row is gone, its entries show, but not those of a rule,
   * which name what it went by. One about a thread stands where the thread does, or else where it stood last.
   * The hidden targets are one list of plain keys, which SQLite builds once and can look up fast.
   */
  listRecentAudit(limit = 30, hiddenGroups: readonly string[] = []): AuditEntry[] {
    const hidden = hiddenGroups.map(() => '(?)').join(',');
    const hiddenFoundWorkstreams: string[] = [];
    if (hiddenGroups.length) {
      const hiddenSet = new Set(hiddenGroups);
      try {
        const row = this.db.prepare('SELECT list FROM work_list WHERE id = 1').get() as { list: string } | undefined;
        type SavedWs = { id: string; group: string; shown?: { groupId?: string } | null; given?: { group?: string; dismissed?: { group?: string; of?: string } } };
        const parsed = row ? JSON.parse(row.list) as { workstreams?: SavedWs[] } : null;
        const list = parsed?.workstreams ?? [];
        const byId = new Map(list.map((ws) => [ws.id, ws]));
        const isHiddenWs = (ws: SavedWs): boolean => {
          const seen = new Set<string>();
          for (let cur: SavedWs | undefined = ws; cur && !seen.has(cur.id); cur = cur.given?.dismissed?.of ? byId.get(cur.given.dismissed.of) : undefined) {
            seen.add(cur.id);
            const currentGroup = cur.given?.group ?? cur.shown?.groupId ?? cur.group;
            if (hiddenSet.has(currentGroup)) return true;
            if (cur.given?.dismissed?.group && hiddenSet.has(cur.given.dismissed.group)) return true;
          }
          return false;
        };
        for (const ws of list) if (isHiddenWs(ws)) hiddenFoundWorkstreams.push(ws.id);
      } catch {
        // work_list is created by FoundStore on first use; ignore when absent.
      }
    }
    const hiddenWsCte = hiddenFoundWorkstreams.length
      ? `, hidden_ws(id) AS (VALUES ${hiddenFoundWorkstreams.map(() => '(?)').join(',')})`
      : '';
    const hiddenWsUnion = hiddenFoundWorkstreams.length
      ? `UNION ALL SELECT 'workstream:' || id FROM hidden_ws`
      : '';
    const rows = this.db
      .prepare(
        hidden
          ? `WITH hidden(id) AS (VALUES ${hidden})${hiddenWsCte},
             hidden_targets(key) AS (
               SELECT 'card:' || id FROM cards
                 WHERE group_id IN hidden AND COALESCE(source_ref, '') NOT LIKE 'health:%'
               UNION ALL SELECT 'comms:' || id FROM comms_items WHERE group_id IN hidden
               UNION ALL SELECT 'tracker:' || id FROM tracker_items WHERE group_id IN hidden
               UNION ALL SELECT 'group:' || id FROM hidden
               UNION ALL SELECT 'workstream:' || id FROM workstreams WHERE group_id IN hidden
               ${hiddenWsUnion}
               UNION ALL SELECT 'thread:' || thread_id FROM workstreams WHERE group_id IN hidden
               UNION ALL SELECT 'thread:' || thread_id FROM cards
                 WHERE group_id IN hidden AND thread_id IS NOT NULL
                   AND thread_id NOT IN (SELECT thread_id FROM workstreams)
             )
             SELECT * FROM audit_log
             WHERE target_type || ':' || target_id NOT IN (SELECT key FROM hidden_targets)
               AND (also_targets IS NULL OR NOT EXISTS (
                 SELECT 1 FROM json_each(also_targets) WHERE value IN (SELECT key FROM hidden_targets)
               ))
               AND (target_type <> 'rule' OR target_id IN (
                 SELECT id FROM preference_rules AS rule WHERE COALESCE(
                   (SELECT group_id FROM workstreams WHERE match_field = 'thread_id' AND thread_id = match_value),
                   (SELECT group_id FROM cards WHERE match_field = 'thread_id' AND thread_id = match_value
                     ORDER BY updated_at DESC LIMIT 1),
                   rule.group_id, ''
                 ) NOT IN hidden
               ))
             ORDER BY created_at DESC, rowid DESC LIMIT ?`
          : 'SELECT * FROM audit_log ORDER BY created_at DESC, rowid DESC LIMIT ?'
      )
      .all(...hiddenGroups, ...hiddenFoundWorkstreams, limit) as Record<string, unknown>[];
    return rows.map((r) => {
      const closed = r.closed_json ? this.stillClosed(JSON.parse(String(r.closed_json)) as CardStateSnapshot[]) : [];
      return shownEntry({
        id: String(r.id),
        action: String(r.action),
        targetType: String(r.target_type),
        targetId: String(r.target_id),
        summary: String(r.summary),
        detail: r.detail ? String(r.detail) : null,
        createdAt: String(r.created_at),
        ...(closed.length ? { closed } : {}),
      });
    });
  }

  /** Those of them that nothing has changed since, so that they can go back to how they were. */
  private stillClosed(states: readonly CardStateSnapshot[]): CardStateSnapshot[] {
    const read = this.db.prepare('SELECT status, resolution_note AS note FROM cards WHERE id = ?');
    return states.filter(({ id, expectedStatus, expectedResolutionNote }) => {
      const now = read.get(id) as { status: string; note: string | null } | undefined;
      return now?.status === expectedStatus && now?.note === expectedResolutionNote;
    });
  }
}
