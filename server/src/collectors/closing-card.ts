import crypto from 'node:crypto';
import { normalizeCommsChannel } from '../db.js';
import type { CardKind, InboxCard, NeedsOperatorItem, Priority } from '../types.js';
import {
  cardDeadline,
  extractDraftBlocks,
  fingerprintAsk,
  inferCardKindAndPriority,
  type ParsedClosingBlock,
} from './t3.js';

/**
 * The card that an agent's closing lines make. Every reader of a thread words its cards here, so the
 * same parsed lines give the same kind, choices, default, deadline and fingerprint. What
 * `parseClosingBlock` reads also depends on the message before and on the time a reader gives it, so
 * one ask read in two ways is matched by its message first.
 */

const KIND_SEVERITY: Record<CardKind, number> = {
  auth_grant: 6,
  outbound_draft: 5,
  failed_run: 4,
  connector_alert: 4,
  pr_review: 3,
  decision: 2,
  tracker_triage: 1,
  linked_item: 1,
};

const PRIORITY_SEVERITY: Record<Priority, number> = {
  urgent: 4,
  high: 3,
  normal: 2,
  low: 1,
};

/** An agent that goes on waits only for a sign-in. One that is done waits for nothing. */
export function calmPriority(state: ParsedClosingBlock['state'] | undefined, kind: CardKind, priority: Priority): Priority {
  if (state === 'DONE') return 'low';
  return state === 'RUNNING' && kind !== 'auth_grant' && PRIORITY_SEVERITY[priority] > PRIORITY_SEVERITY.normal ? 'normal' : priority;
}

/** The kind and the priority of one question by itself. */
const classOf = (item: NeedsOperatorItem, state: 'NEEDS YOU' | 'FAILED' = 'NEEDS YOU') =>
  inferCardKindAndPriority(state, [item.ask, item.context, item.defaultAction].filter(Boolean).join('\n'), false);

/** Whether a question asks the person to sign in or to grant something. */
export const isSignIn = (item: NeedsOperatorItem): boolean => classOf(item).kind === 'auth_grant';

/** What a message asks of the person. */
export interface ClosingAsk {
  state: ParsedClosingBlock['state'];
  kind: CardKind;
  priority: Priority;
  /** The first ask, which heads the card. */
  summary: string;
  /** Every ask, one on each line. */
  askText: string;
  /** Names the ask: the same words in the same thread give the same fingerprint. */
  fingerprint: string;
  items: NeedsOperatorItem[];
  drafts: ReturnType<typeof extractDraftBlocks>;
}

/**
 * Names what an agent asks while it goes on. All that such messages of a thread ask stands on one card,
 * because an agent that reports every hour words its questions anew each time.
 */
export const reportFingerprint = (threadId: string) => fingerprintAsk(threadId, 'report', '');

export function readClosingAsk(
  threadId: string,
  threadTitle: string,
  text: string,
  block: ParsedClosingBlock
): ClosingAsk {
  const state = block.state === 'FAILED' ? 'FAILED' : 'NEEDS YOU';
  const summary =
    block.items[0]?.ask ??
    text.split(/\r?\n/).find((line) => line.trim().length > 12)?.trim().slice(0, 160) ??
    `${threadTitle} needs your input`;
  const drafts = extractDraftBlocks(text);
  let { kind, priority } = inferCardKindAndPriority(state, summary, drafts.length > 0);

  // Classify EVERY item (not just the first) so a sensitive secondary item (auth_grant / outbound_draft)
  // can NEVER pass as reversible or be authorized by one-tap Take Default.
  const items = block.items.map((item, idx): NeedsOperatorItem => {
    const itemClass = classOf(item, state);
    if (KIND_SEVERITY[itemClass.kind] > KIND_SEVERITY[kind]) kind = itemClass.kind;
    if (PRIORITY_SEVERITY[itemClass.priority] > PRIORITY_SEVERITY[priority]) priority = itemClass.priority;
    const sensitive = itemClass.kind === 'auth_grant' || itemClass.kind === 'outbound_draft';
    return { ...item, itemNumber: item.itemNumber ?? idx + 1, reversible: sensitive ? false : item.reversible };
  });

  priority = calmPriority(block.state, kind, priority);

  const askText = items.length > 1 ? items.map((item) => item.ask).join('\n') : summary;
  // A draft waits for an answer of its own, whatever the agent does meanwhile.
  const fingerprint = block.state === 'RUNNING' && !drafts.length ? reportFingerprint(threadId) : fingerprintAsk(
    threadId,
    kind,
    askText.length > 140 ? crypto.createHash('sha256').update(askText).digest('hex') : askText
  );
  return { state: block.state, kind, priority, summary, askText, fingerprint, items, drafts };
}

/** What the card of a draft keeps of it: the words, and who gets them where. */
export function draftLines({ drafts: [draft] }: Pick<ClosingAsk, 'drafts'>) {
  return draft ? { draftBody: draft.body, draftContact: draft.contact, draftChannel: normalizeCommsChannel(draft.channel) } : {};
}

/** Where the ask was read. */
export interface ClosingAskSource {
  threadId: string;
  threadTitle: string;
  threadLink: string | null;
  workspace: InboxCard['workspace'];
  text: string;
  messageId: string | null;
  createdAt: string;
  /** How many messages the agent wrote after the ask. */
  buriedTurns: number;
}

/** The open card of an ask. The reader adds `metadata`: the `draftLines`, and what only that reader knows. */
export function closingCard(
  ask: ClosingAsk,
  source: ClosingAskSource
): Omit<InboxCard, 'id' | 'updatedAt' | 'metadata'> {
  const defaults = ask.items
    .map((item, idx) => ({ num: item.itemNumber ?? idx + 1, item }))
    .filter(({ item }) => item.hasDefault && item.defaultAction.trim().length > 0);
  const recommendedDefault =
    ask.items.length === 1
      ? (defaults[0]?.item.defaultAction ?? null)
      : defaults.length > 0
        ? defaults.map(({ num, item }) => `${num}. ${item.defaultAction}`).join(' | ')
        : null;
  // Outbound drafts & auth grants are never eligible for one-tap Take Default;
  // multi-item cards are only one-tap reversible when EVERY item has a real reversible default.
  const reversibleDefault =
    ask.kind !== 'outbound_draft' &&
    ask.kind !== 'auth_grant' &&
    ask.items.length > 0 &&
    ask.items.every((item) => Boolean(item.hasDefault) && Boolean(item.reversible) && item.defaultAction.trim().length > 0);

  return {
    fingerprint: ask.fingerprint,
    kind: ask.kind,
    workspace: source.workspace,
    priority: ask.priority,
    basePriority: ask.priority,
    score: 50,
    status: 'open',
    title: `${source.threadTitle}: ${ask.summary.slice(0, 90)}`,
    summary: ask.summary,
    body: source.text.trim(),
    recommendedDefault,
    ...cardDeadline(ask.items),
    askMessageId: source.messageId,
    reversibleDefault,
    items: ask.items,
    threadId: source.threadId,
    threadTitle: source.threadTitle,
    threadLink: source.threadLink,
    sourceRef: `t3:${source.threadId}`,
    sender: source.threadTitle,
    channel: 'T3 Thread',
    buriedTurns: source.buriedTurns,
    askCreatedAt: source.createdAt,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
  };
}
