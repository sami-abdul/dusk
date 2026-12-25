import crypto from 'node:crypto';
import { RUN_STOPPED } from '@dusk/shared/types';
import type { ClosedByWords } from '@dusk/shared/decisions';
import { keeping } from '../long-texts.js';
import { extractDecisionProgress } from '../services/decisions.js';
import type { CardKind, InboxCard, NeedsOperatorItem, Priority } from '../types.js';
import { itemDeadline } from './deadlines.js';
import type { PlainAsk } from './plain-ask.js';
import {
  cardDeadline,
  classifyDefaultAction,
  extractDraftBlocks,
  fingerprintAsk,
  inferCardKindAndPriority,
  type DraftBlock,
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

const inFull = (item: NeedsOperatorItem) => [item.ask, item.context, item.defaultAction].filter(Boolean).join('\n');

const asksToSignIn = keeping((text) => inferCardKindAndPriority('NEEDS YOU', text, false).kind === 'auth_grant');
/** Whether a question asks the person to sign in or to grant something. */
export const isSignIn = (item: NeedsOperatorItem): boolean => asksToSignIn(inFull(item));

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
  drafts: readonly DraftBlock[];
}

/** The first words above a message's closing lines. The lines themselves, such as "Needs operator: none", say nothing. */
function firstWords(text: string): string | undefined {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const closing = lines.findIndex((line) => /^\**(?:Needs operator|Default)\**:/i.test(line));
  // A line such as "**NEEDS YOU**" is too short to be more than how the agent ended.
  return lines.slice(0, closing < 0 ? undefined : closing).find((line) => line.replaceAll('*', '').length > 12)?.slice(0, 160);
}

/**
 * Names what an agent asks in passing: while it goes on, or once it is done. A thread has one card for that, which
 * shows the newest such message, because an agent that reports every hour words its questions anew each time.
 */
export const passingFingerprint = (threadId: string) => fingerprintAsk(threadId, 'report', '');

/**
 * The words that decide what kind each ask is and how urgent. A default that stands for several of them is shown with
 * each, and says nothing of the one.
 */
export function ownWords(items: readonly Pick<NeedsOperatorItem, 'ask' | 'context' | 'defaultAction'>[]): string[] {
  const uses = new Map<string, number>();
  for (const { defaultAction } of items) uses.set(defaultAction, (uses.get(defaultAction) ?? 0) + 1);
  return items.map((item) => [item.ask, item.context, uses.get(item.defaultAction) === 1 ? item.defaultAction : ''].filter(Boolean).join('\n'));
}

/** What stands above a list of defaults, which each ask has beside it. It can say what one press does with them, as in "I send these by email:". */
export const headingOfDefault = ({ beside }: Pick<NeedsOperatorItem, 'beside'>): string => beside?.match(/^Default: .+$/gm)?.join('\n') ?? '';
export function readClosingAsk(
  threadId: string,
  text: string,
  block: ParsedClosingBlock,
  /** Those of the whole message, when `text` leaves something out. */
  drafts: readonly DraftBlock[] = extractDraftBlocks(text)
): ClosingAsk {
  const state = block.state === 'FAILED' ? 'FAILED' : 'NEEDS YOU';
  // The name of the thread is no part of it: a person can change that, and the ask stays the same.
  const summary = block.items[0]?.ask ?? firstWords(text) ?? (state === 'FAILED' ? RUN_STOPPED : 'Reply requested');
  let { kind, priority } = inferCardKindAndPriority(state, summary, drafts.length > 0);

  // Classify EVERY item (not just the first) so a sensitive secondary item (auth_grant / outbound_draft)
  // can NEVER pass as reversible or be authorized by one press.
  const own = ownWords(block.items);
  const items = block.items.map((item, idx): NeedsOperatorItem => {
    const itemClass = inferCardKindAndPriority(state, own[idx], false);
    if (KIND_SEVERITY[itemClass.kind] > KIND_SEVERITY[kind]) kind = itemClass.kind;
    if (PRIORITY_SEVERITY[itemClass.priority] > PRIORITY_SEVERITY[priority]) priority = itemClass.priority;
    // One press would send the default, so here its words count, whatever it stands for.
    const words = [item.ask, item.context, headingOfDefault(item), item.defaultAction].filter(Boolean).join('\n');
    // A failed run asks for the same things as any other, and its card keeps the name of a failed run, also with a draft.
    const asksFor = inferCardKindAndPriority('NEEDS YOU', words, false).kind;
    const sensitive = asksFor === 'auth_grant' || asksFor === 'outbound_draft' || (state === 'FAILED' && drafts.length > 0);
    return { ...item, itemNumber: item.itemNumber ?? idx + 1, reversible: sensitive ? false : item.reversible };
  });

  priority = calmPriority(block.state, kind, priority);

  const askText = items.length > 1 ? items.map((item) => item.ask).join('\n') : summary;
  // A draft waits for an answer of its own, whatever the agent does meanwhile.
  const isPassing = (block.state === 'RUNNING' || block.state === 'DONE') && !drafts.length;
  const fingerprint = isPassing ? passingFingerprint(threadId) : fingerprintAsk(
    threadId,
    kind,
    askText.length > 140 ? crypto.createHash('sha256').update(askText).digest('hex') : askText
  );
  return { state: block.state, kind, priority, summary, askText, fingerprint, items, drafts };
}

/** The closing lines that a question in plain words stands for. */
export function plainLines(
  plain: string | Pick<PlainAsk, 'ask' | 'items'>,
  anchorIso?: string
): ParsedClosingBlock {
  const rawItems = typeof plain === 'string'
    ? [{ ask: plain }]
    : plain.items?.length ? plain.items : [{ ask: plain.ask }];
  const items = rawItems.map((entry, idx): NeedsOperatorItem => {
    const def = entry.defaultAction ? classifyDefaultAction(entry.defaultAction, entry.ask) : null;
    // Defense in depth: an unless-you-object default never lets a leading passive verb skip checking the full sentence.
    const reversible = Boolean(def?.hasDefault && def.reversible && classifyDefaultAction(entry.ask).reversible);
    const due = itemDeadline(entry.ask, def?.hasDefault ? def.defaultAction : null, anchorIso);
    return {
      itemNumber: entry.itemNumber ?? idx + 1,
      ask: entry.ask,
      ...(entry.context ? { context: entry.context } : {}),
      defaultAction: def?.defaultAction ?? '',
      hasDefault: def?.hasDefault ?? false,
      reversible,
      deadlinePkt: due.deadlinePkt,
      deadlineAt: due.deadlineAt,
    };
  });
  return { state: 'NEEDS YOU', hadExplicitAskLine: true, items };
}

/** The same for a question in plain words. An offer of more work gets the priority that never alerts. */
export function readPlainQuestion(
  threadId: string,
  text: string,
  plain: Pick<PlainAsk, 'ask' | 'offer' | 'items'>,
  drafts?: readonly DraftBlock[],
  anchorIso?: string
): ClosingAsk {
  const said = readClosingAsk(threadId, text, plainLines(plain, anchorIso), drafts);
  return {
    ...said,
    // It speaks of a message to somebody, and hands over no draft that could be sent from the card.
    kind: said.kind === 'outbound_draft' && !said.drafts.length ? 'decision' : said.kind,
    priority: plain.offer ? 'low' : said.priority,
  };
}

/** The card with some of its questions, once the person dealt with the others. What they said about one of these stays with it. */
export function withItems<T extends Omit<InboxCard, 'id' | 'updatedAt'>>(card: T, items: NeedsOperatorItem[]): T {
  if (items.length === card.items.length) return card;
  const { threadId, threadTitle, threadLink, workspace, body, buriedTurns, metadata } = card;
  const state = card.metadata.closingState as ParsedClosingBlock['state'];
  const ask = readClosingAsk(threadId!, body, { state, items, hadExplicitAskLine: true });
  const { fingerprint: _, ...rest } = closingCard(ask, {
    threadId: threadId!, threadTitle: threadTitle!, threadLink, workspace, text: body, messageId: card.askMessageId ?? null, createdAt: card.askCreatedAt, buriedTurns,
  });
  const answeredDecisions = metadata.answeredDecisions && extractDecisionProgress({ askMessageId: card.askMessageId, items, metadata }, card.items);
  return { ...card, ...rest, ...(answeredDecisions ? { metadata: { ...metadata, answeredDecisions } } : {}) };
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

/** The open card of an ask. The reader adds `metadata`: the `draftFacts`, and what only that reader knows. */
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
  // Outbound drafts & auth grants are never eligible for one press;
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

/** How a card is filed whose every item the person's own words settled before it was one: done, with those words. Null for any other. */
export function doneByWords({ kind, metadata }: Pick<InboxCard, 'kind' | 'metadata'>): Pick<InboxCard, 'status' | 'resolutionNote' | 'resolvedAt'> | null {
  const closed = metadata.closedByWords as ClosedByWords | undefined;
  return closed ? {
    status: 'done', resolutionNote: kind === 'auth_grant' ? 'operator_confirmed' : closed.words.slice(0, 140), resolvedAt: closed.at,
  } : null;
}
