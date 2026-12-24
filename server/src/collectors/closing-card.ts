import crypto from 'node:crypto';
import { RUN_STOPPED } from '@dusk/shared/types';
import { normalizeCommsChannel } from '../db.js';
import type { CardKind, InboxCard, NeedsOperatorItem, Priority } from '../types.js';
import type { PlainAsk } from './plain-ask.js';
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

/** The first words above a message's closing lines. The lines themselves, such as "Needs operator: none", say nothing. */
function firstWords(text: string): string | undefined {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const closing = lines.findIndex((line) => /^\**(?:Needs operator|Default)\**:/i.test(line));
  // A line such as "**NEEDS YOU**" is too short to be more than how the agent ended.
  return lines.slice(0, closing < 0 ? undefined : closing).find((line) => line.replaceAll('*', '').length > 12)?.slice(0, 160);
}

export function readClosingAsk(threadId: string, text: string, block: ParsedClosingBlock): ClosingAsk {
  const state = block.state as 'NEEDS YOU' | 'FAILED';
  // The name of the thread is no part of it: a person can change that, and the ask stays the same.
  const summary = block.items[0]?.ask ?? firstWords(text) ?? (state === 'FAILED' ? RUN_STOPPED : 'Reply requested');
  const drafts = extractDraftBlocks(text);
  let { kind, priority } = inferCardKindAndPriority(state, summary, drafts.length > 0);

  // Classify EVERY item (not just the first) so a sensitive secondary item (auth_grant / outbound_draft)
  // can NEVER pass as reversible or be authorized by one-tap Take Default.
  const items = block.items.map((item, idx): NeedsOperatorItem => {
    const words = [item.ask, item.context, item.defaultAction].filter(Boolean).join('\n');
    const itemClass = inferCardKindAndPriority(state, words, false);
    if (KIND_SEVERITY[itemClass.kind] > KIND_SEVERITY[kind]) kind = itemClass.kind;
    if (PRIORITY_SEVERITY[itemClass.priority] > PRIORITY_SEVERITY[priority]) priority = itemClass.priority;
    // A failed run asks for the same things as any other, and its card keeps the name of a failed run, also with a draft.
    const asksFor = inferCardKindAndPriority('NEEDS YOU', words, false).kind;
    const sensitive = asksFor === 'auth_grant' || asksFor === 'outbound_draft' || (state === 'FAILED' && drafts.length > 0);
    return { ...item, itemNumber: item.itemNumber ?? idx + 1, reversible: sensitive ? false : item.reversible };
  });

  const askText = items.length > 1 ? items.map((item) => item.ask).join('\n') : summary;
  const fingerprint = fingerprintAsk(
    threadId,
    kind,
    askText.length > 140 ? crypto.createHash('sha256').update(askText).digest('hex') : askText
  );
  return { state: block.state, kind, priority, summary, askText, fingerprint, items, drafts };
}

/**
 * The same for a question in plain words, as if its closing lines had held that one ask without a default.
 * An offer of more work gets the priority that never alerts.
 */
export function readPlainQuestion(threadId: string, text: string, { ask, offer }: Pick<PlainAsk, 'ask' | 'offer'>): ClosingAsk {
  const said = readClosingAsk(threadId, text, {
    state: 'NEEDS YOU', hadExplicitAskLine: true,
    items: [{ itemNumber: 1, ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, deadlineAt: null }],
  });
  return {
    ...said,
    // It speaks of a message to somebody, and hands over no draft that could be sent from the card.
    kind: said.kind === 'outbound_draft' && !said.drafts.length ? 'decision' : said.kind,
    priority: offer ? 'low' : said.priority,
  };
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
