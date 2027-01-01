import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { askedWords, quotedAsk } from '@dusk/shared/decisions';
import { DRAFT_BLOCK, draftIdsOf } from '@dusk/shared/drafts';
import { movesAway } from '@dusk/shared/moves';
import { isValidProjectId, isValidThreadId, readT3Options } from '../actions/t3-dispatch.js';
import { numberedAnswers } from '../answers/numbered.js';
import { itemsOf, ownWords, repeatsOpenItems } from '../answers/question.js';
import type { AnswerReader, OpenAsk, PersonsWords, WordsRead } from '../answers/reader.js';
import {
  classifyWorkspace, isExcludedThreadTitle, isMetaThreadTitle, NON_ROOT_THREAD_PREFIXES, threadOwner, type ThreadOrigin,
} from '../config.js';
import { shownText } from '../shown-text.js';
import { cutText, keeping, readableText, shortTitle, withoutLongBlanks } from '../long-texts.js';
import { cardResolutions, trackedPullRequests, type PullRequestState } from '../services/card-dedup.js';
import { isImplicitReferenceApproval, onlyRests, ownDefault, pointsToOtherDefaults, proposedDefaultAction, readDefaultNote } from '../services/decision-policy.js';
import { expandReplyContextLinks, formatReplyContextSummary, isQuoteOf, MAX_REPLY_LINE_CHARS, namedReply, withoutReplyContext } from '../services/reply-context.js';
import { askOfReply } from '../t3-host/reply-ids.js';
import { evaluateCardWithRules } from '../services/preferences.js';
import { normalizeCommsChannel } from '../db.js';
import { closingCard, doneByWords, isSignIn, passingFingerprint, readClosingAsk, readPlainQuestion, type ClosingAsk } from './closing-card.js';
import {
  asksNothing, asksNothingNew, behindNothing, closingRow, codeInRows, FENCED_CODE, inlineNumbered, isBareNothing, isPlace, needsNothing, readClosingPairs, type ClosingPair, type ClosingPoint,
} from './closing-lines.js';
import { endingHash, type AskReadings } from '../asks/readings.js';
import { readPlainAsk } from './plain-ask.js';
import { asksAllOf, asksInPassing, goesOnWith, isAskedIn, type Turn } from './reports.js';
import { extractDeadlineLabel, itemDeadline } from './deadlines.js';
import {
  asksAbout, collected, DRAFT_START, draftFacts, draftNames, draftsIn, holdsDraft, judgeDraft, messageKey, newerDrafts, notedBefore, takesBack,
  waitingDrafts,
  LATER_CANDIDATES, MAX_DRAFT_TEXT,
  type CheckedDraft, type DraftCheck, type LaterMessage, type NameDrafts, type NewerDrafts,
} from './thread-drafts.js';
import { READER_BOUNDS, noteHistoryRead, readerProfileKey, recordLocalHistoryCheck, runReader, t3HistoryAvailable, t3HistoryDbArgs } from '../adapters/t3-history.js';
import { outOfTime, readTogether, type Row, type T3Answer } from './t3-joined-reads.js';
import {
  addRun, addStep, broughtUpToDate, isMasked, KeptThreads, MESSAGE_CELLS, MESSAGE_COLUMNS, newsByThread, newsQuestion, RUN_CELLS, RUN_COLUMNS,
  sortCollectedMsgsAsc, STEP_CELLS, STEP_COLUMNS, T3_READ_ALL_MS, THREAD_DEEP_MSG_CEILING, THREAD_MSG_WINDOW_SIZE, threadRows,
  type KeptThread, type News, type RawCollectedMsgRow, type RawMsgRow, type RawRunMetaRow, type RawTurnItemMetaRow, type ThreadRows,
} from './t3-kept-threads.js';
import { inOrder } from '../t3-host/conversation.js';
import { asCut, beforeCut, CUT_MARK, isCut } from '@dusk/shared/long-text';
import type {
  ActiveRunInfo,
  CardKind,
  CommsItem,
  InboxCard,
  NeedsOperatorItem,
  OpenPullRequest,
  PreferenceRule,
  Priority,
  RuntimeConfig,
  T3Coverage,
  T3Project,
  ThreadMessageItem,
  UserMessageDeliveryState,
  Workstream,
} from '../types.js';

export { cardDeadline, extractDeadlineLabel, itemDeadline, parseDeadlineToIso } from './deadlines.js';

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export interface ParsedClosingBlock {
  state: 'NEEDS YOU' | 'DONE' | 'RUNNING' | 'FAILED';
  items: NeedsOperatorItem[];
  hadExplicitAskLine: boolean;
  /** All it says is that there is nothing new, so what was open before it still is. */
  leavesOpen?: boolean;
  /** In a block that asks for nothing: it says more than that, such as what the agent does next. So nobody knows whether all is over. */
  saysMore?: boolean;
}

export function classifyDefaultAction(
  rawDef: string | null | undefined,
  contextHint?: string | null
): {
  hasDefault: boolean;
  defaultAction: string;
  reversible: boolean;
} {
  const defText = proposedDefaultAction(rawDef);
  if (!defText) return { hasDefault: false, defaultAction: '', reversible: false };
  const lowerDef = defText.toLowerCase();
  // Strip optional leading agent subject/modal/politeness ("Please ", "I will ", "We should ", "Auto-")
  // before testing leading irreversible action verbs.
  const strippedLead = lowerDef
    .replace(
      /^(?:(?:please|kindly|go\s+ahead\s+and)\s+)*(?:(?:i(?:'ll|\s+will|\s+shall|\s+should|\s+must|\s+need\s+to|\s+ought\s+to|\s+can|\s+could)?|we(?:'ll|\s+will|\s+shall|\s+should|\s+must|\s+need\s+to|\s+ought\s+to|\s+can|\s+could)?|agent\s+will)\s+|auto(?:[- ]+))*(?:(?:please|kindly)\s+)*/i,
      ''
    )
    .trim();

  const nonReversibleRe =
    /^(?:send\b|email\b|whatsapp\b|message\b|reply\s+(?:to|with)\b|ask\s+\w+\b|ping\s+\w+\b|text\s+\w+\b|contact\s+\w+\b|tell\b|notify\b|inform\b|dm\b|post\b|delete\b|drop\b|wipe\b|purge\b|erase\b|destroy\b|terminate\b|remove\s+(?:all|every|the\s+old|old|stale|user|customer|prod|production|snapshot|backup)\b|permanently\s+(?:delete|erase|remove|wipe|purge|drop|destroy)\b|pay\b|buy\b|charge\b|purchase\b|refund\b|wire\b|transfer\b|upgrade\b|cancel\s+(?:the\s+|a\s+|my\s+|our\s+)?(?:subscription|plan|account|contract|service|domain|hosting|server|billing|order)\b|revoke\b|rotate\b|grant\b|publish\b|release\b|ship\b|go\s+live\b|roll\s*out\b.{0,30}\b(?:prod(?:uction)?|live)\b|merge\b|(?:squash|rebase)\s+and\s+merge\b|push\s+(?:to\s+)?(?:main|master|prod(?:uction)?|origin)\b|git\s+push\b|force[- ]push\b|overwrite\b|truncate\b|terraform\s+(?:destroy|apply)\b)|cannot be undone|waits on you|wait until|until confirmed|until approved|before sending|never send|require[sd]? (?:your )?(?:approval|confirm|sign-?in|login)|\b(?:force[- ]push|git\s+push\b.{0,40}(?:--force|-f\b|\bmain\b|\bmaster\b|\bprod(?:uction)?\b)|push\s+(?:to\s+)?(?:main|master|prod(?:uction)?)\b|reset\s+--hard|rm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\b|rm\s+(?:--recursive\s+--force|--force\s+--recursive)\b|drop\s+table|truncate\s+table|terraform\s+(?:destroy|apply)|prod(?:uction)?\s+(?:cutover|db|database|release|migration)|go\s+live\b|roll\s*out\b.{0,30}\b(?:prod(?:uction)?|live)\b|ship(?:ping)?\s+(?:to\s+)?(?:prod(?:uction)?|live)\b|(?:run|apply|execute)\b.{0,40}\bmigrat(?:ion|e)\b.{0,40}\b(?:prod(?:uction)?|live)\b|permanently\s+(?:delete|deleting|erase|erasing|remove|removing|wipe|wiping|purge|purging|drop|dropping|destroy|destroying)|(?:delete|deleting|erase|erasing|remove|removing|wipe|wiping|purge|purging|destroy|destroying|drop|dropping)\s+(?:[\w-]+\s+){0,3}(?:db|database|table|branch|repo|production|prod|records?|backups?|snapshots?|volumes?|data|files?|users?|accounts?|stack|cluster|bucket|infra|secrets?|keys?|tokens?)\b|(?:(?:squash|rebase)\s+and\s+merge|auto[- ]?merge)\b|\bmerge\s+(?:(?:the|this|that|all|our|my)\s+)?(?:#\d+|pr\b|pull\s+request\b|branch\b|into\b|to\s+(?:main|master|prod(?:uction)?))|\bmerge\s+(?:this|that|it|them)\b|(?:buy|purchase|pay|charge|refund|wire|bill|invoice)\s+(?:the\s+|a\s+)?(?:domain|subscription|plan|license|invoice|bill|order|item|product|service|paid\s+seat)\b|(?:upgrade|switch(?:ing)?)\b.{0,35}\b(?:annual|paid|pro|enterprise|business|team)\b.{0,20}\b(?:plan|tier|subscription|billing)?\b|(?:enable|turn\s+on|activate|set\s+up)\b.{0,25}\b(?:billing|autopay|auto-?pay|payment|charges?)\b|(?:automatic|auto)[- ]?billing\b|(?:\$|€|£)\s*\d+|\b\d+\s*(?:dollars?|usd)\b|\bper\s+(?:month|year|seat)\b|\bannual\s+plan\b|(?:cancel|terminate)\s+(?:the\s+|a\s+|my\s+|our\s+)?(?:subscription|plan|account|contract|service|domain|instance|hosting|server|billing|order)\b|(?:add|create|invite|make|promote|grant|give|assign)\b.{0,35}\b(?:admin(?:istrator)?|owner|superuser|sudo|root|access|permissions?|role)\b|post\b.{0,40}\b(?:tweet|customer\s+channel|public|slack|discord|social)\b|\b(?:by|via|over)\s+(?:email|whatsapp|missive|sms|text|slack|discord|phone)\b)|(?<!\b(?:do\s+not|don['’]?t|never|without|won['’]?t|not\s+to)\s+)\b(?:(?:restart(?:ing)?|reboot(?:ing)?|shut\s*down|roll(?:ing)?[- ]?back)\b.{0,40}\b(?:prod(?:uction)?|live)\b|reset(?:ting)?\b.{0,35}\b(?:db|database|schema|tables?|cluster)\b|sign(?:ing)?\b.{0,35}\b(?:contract|agreement|nda|msa|sow|dpa|offer|lease|amendment|order\s+form)\b|clos(?:e|ing)\b.{0,35}\b(?:account|subscription|contract|org(?:anization)?|tenant|billing)\b|submit(?:ting)?\b.{0,35}\b(?:proposal|application|bid|quote|rfp|claim|filing|order|payment|invoice|expense)\b|repl(?:y|ying)\s+with\b|copy(?:ing)?\b.{0,35}\b(?:api\s+key|secret|password|credentials?|(?<!design[\s-]|color[\s-]|css[\s-]|context[\s-]|input[\s-]|output[\s-]|prompt[\s-]|max[\s-])tokens?(?![\s-]+(?:bucket|limit|budget|count|window|usage|length|size|rate|cost)))\b|(?:send|email|whatsapp|missive|text|message|ask|ping|contact|reach\s+out|tell|notify|inform|dm|respond\s+to|answer(?:ing)?)\b.{0,50}\b(?:client|customer|contact|partner|external|vendor|whatsapp|email|missive|qa|her|him|them)\b)/i;

  // A subscription can cost money even when the agent leaves out "paid". A token renewal alone says nothing about spending.
  const paidChange = /\b(?:renew|extend|upgrade)\s+(?:[\w-]+\s+){0,4}(?:subscriptions?|licen[cs]es?|memberships?|domains?|hosting|seats?|tiers?|plans?)\b/i;

  const isIrreversibleDeploy = (text: string, hint: string): boolean => {
    if (!/\bdeploy(?:ing|ment)?\b/i.test(text)) return false;
    const combined = `${text} ${hint}`;
    // Any production / live / release deploy is always irreversible even if staging is also mentioned
    if (/\b(?:prod(?:uction)?|live|release)\b/i.test(combined)) return true;
    // Only explicitly scoped non-production deploys (staging/preview/sandbox/dev/local/qa) are reversible
    return !/\b(?:staging|preview|sandbox|dev(?:elopment)?|local|qa)\b/i.test(combined);
  };

  const lowerHint = (contextHint ?? '').toLowerCase();
  const compoundIrreversibleRe =
    /\b(?:(?:and|then|or)\s+(?:(?:\w+ly|please|kindly|also|just|simply|directly|immediately|automatically|silently|permanently|now|soon|later|go|ahead|i(?:'ll)?|we(?:'ll)?|will|shall|should|can|agent)\s+){0,4}(?:delete|drop|wipe|purge|erase|destroy|remove|overwrite|truncate|send|post|publish|release|ship|deploy|merge|push|email|message|whatsapp|notify|tell|pay|buy|purchase|charge|refund|cancel|revoke|rotate|grant|upgrade)\b|(?:delete|erase|wipe|purge|destroy|remove|overwrite)\s+(?:the\s+|all\s+|every\s+|this\s+|that\s+|old\s+|stale\s+|previous\s+|existing\s+)?(?:original|snapshots?|backups?|records?)\b|(?:add|provision|enable)\b.{0,32}\bpaid\s+seats?\b)/i;
  const canUndo = (text: string, stripped: string, hint: string) =>
    !paidChange.test(text) &&
    !compoundIrreversibleRe.test(text) &&
    !nonReversibleRe.test(text) &&
    !nonReversibleRe.test(stripped) &&
    !isIrreversibleDeploy(text, hint);
  let reversible = canUndo(lowerDef, strippedLead, lowerHint);

  // Explicit passive/deferring defaults ("keep it open", "stay on current account", "save draft")
  // stay reversible even if the surrounding ask mentions an irreversible alternative.
  // Any other default (including "ok", "Approve", "Ship it", "Confirmed", "Proceed") inherits
  // the irreversibility of the ask/context.
  const isExplicitlyPassiveDefault =
    /^(?:keep\b|leave\b|stay\b|save\b|draft\b|defer\b|postpone\b|reopen\b|label\b|tag\b|skip\b|snooze\b|switch\s+theme\b|set\s+priority\b|do\s+not\b|don't\b)/i.test(
      strippedLead
    );

  // "Use option A", "Pick Option 2", "Select A", or "Option A": judge the named option's own text,
  // and ask once more when that option's text is not found in the ask/context.
  const optionPick = strippedLead.match(OPTION_PICK_RE);
  if (reversible && optionPick) {
    const label = (optionPick[1] ?? optionPick[2] ?? '').toLowerCase();
    const optText = (lowerHint ? findOptionText(lowerHint, label) : null) ?? findOptionText(lowerDef, label);
    if (!optText) {
      reversible = false;
    } else {
      const strippedOpt = optText
        .replace(/^(?:(?:i(?:'ll|\s+will|\s+shall)?|we(?:'ll|\s+will)?|agent\s+will)\s+|auto(?:[- ]+))/i, '')
        .trim();
      reversible = canUndo(optText, strippedOpt, lowerDef);
    }
  } else if (reversible && lowerHint && !isExplicitlyPassiveDefault) {
    const strippedHint = lowerHint
      .replace(
        /^(?:(?:i(?:'ll|\s+will|\s+shall)?|we(?:'ll|\s+will)?|agent\s+will)\s+|auto(?:[- ]+))/i,
        ''
      )
      .trim();
    reversible = canUndo(lowerHint, strippedHint, lowerDef);
  }
  return {
    hasDefault: true,
    defaultAction: defText,
    reversible,
  };
}

const OPTION_PICK_RE =
  /^(?:(?:use|pick|select|choose|go\s+with)\s+)?(?:option|choice)\s+([a-z0-9]+)(?=$|[\s.,;:)!—–-])|^(?:use|pick|select|choose|go\s+with)\s+([a-d]|[1-9])(?=$|[.,;:)!—–-]|\s+(?:instead|please|now|for\s+now|by\b|at\b|until\b))/i;
const OPTION_MARKER_RE =
  /(?:^|[\s.;,(\n])(?:(?:option|choice)\s+([a-z0-9]+)(?:\s*[:)\-—–.]\s*|\s+\()|\(([a-d]|[1-9])\)\s*|([a-d]|[1-9])\s*[):]\s*)|(?:^|\n)\s*([1-9])\.\s+/gi;

function findOptionText(hint: string, label: string): string | null {
  const target = label.toLowerCase();
  const hits: { label: string; start: number; bodyStart: number }[] = [];
  for (const m of hint.matchAll(OPTION_MARKER_RE)) {
    const found = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').toLowerCase();
    if (!found) continue;
    hits.push({ label: found, start: m.index ?? 0, bodyStart: (m.index ?? 0) + m[0].length });
  }
  const idx = hits.findIndex((h) => h.label === target);
  if (idx < 0) return null;
  const end = idx + 1 < hits.length ? hits[idx + 1].start : hint.length;
  const raw = hint.slice(hits[idx].bodyStart, end).replace(/\s+\bor\s*$/i, '').trim();
  return raw || null;
}

/** The default line as the agent wrote it, when it proposes no step and says more than that there is none. */
function defaultNote(rawDef: string | null | undefined): Pick<NeedsOperatorItem, 'defaultNote'> {
  const text = rawDef?.trim() ?? '';
  if (proposedDefaultAction(text) || !(ownDefault({ defaultAction: '', defaultNote: text }) ?? readDefaultNote(text))) return {};
  // The mark tells `ownDefault` that a part is missing, which can hold a step.
  return { defaultNote: text.length > 500 ? `${text.slice(0, 499)}…` : text };
}

/** Whether an ask speaks of numbered questions in the message: "decisions 1 and 2 above". Never a bare "above", or "5-7". */
const namesNumberedItems = (ask: string | null) =>
  /\b(?:items?\s+\d|decisions?\s+\d|numbered\s+(?:items|decisions|options|defaults)|each\s+(?:item|decision|option|default)|(?:items|decisions|options|defaults)\s+above)\b/i.test(
    ask ?? ''
  );

/** The words that say like "none" that there is no default. */
const NO_DEFAULT = /^(?:no(?=\s*(?:[.,;:!]|$))|n\s*\/\s*a|not applicable|no default|tbd|to be (?:decided|determined)|undecided)(?![\w-])/i;
/** A default without the marks around its words. */
const plainDefault = (rawDef: string) => rawDef.replace(/[*_`"\u201c\u201d]/g, '').trim().replace(NO_DEFAULT, 'none');

/** Whether the agent does something by this default. By "none", "-", "wait" and "none, because main is red" nothing happens. In doubt it does. */
function namesStep(rawDef: string): boolean {
  const line = plainDefault(rawDef);
  return /[\p{L}\p{N}]/u.test(line) && (Boolean(proposedDefaultAction(line)) || !onlyRests(line));
}

function extractBodyNumberedDecisions(
  bodyBeforeClosing: string,
  closingSummaryAsk: string | null,
  closingDeadlinePkt: string | null,
  closingDeadlineAt: string | null,
  closingNote: string | null | undefined,
  anchorIso?: string
): NeedsOperatorItem[] | null {
  const answersBy = itemDeadline(closingSummaryAsk ?? '', null, anchorIso);
  // Scan the last ~6000 chars before NEEDS YOU for top-level numbered decision sections (1. ..., 2. ...)
  const windowText = bodyBeforeClosing.slice(-6000);
  const lines = windowText.split(/\r?\n/);

  interface RawBlock {
    num: number;
    headingLine: string;
    bodyLines: string[];
  }

  const runs: RawBlock[][] = [];
  let currentRun: RawBlock[] = [];
  let currentBlock: RawBlock | null = null;

  for (const rawLine of lines) {
    // Match top-level numbered items (`1. ...`, `**1.** ...`, `### 1. ...`) so nested sub-lists stay inside parent items
    const numMatch = rawLine.match(/^ {0,2}(?:#{1,4}\s+)?(?:\*\*)?(\d{1,2})\.(?:\*\*)?\s+(.+)$/);
    if (numMatch) {
      const num = Number(numMatch[1]);
      if (num === 1) {
        if (currentBlock) {
          currentRun.push(currentBlock);
          currentBlock = null;
        }
        if (currentRun.length > 0) {
          runs.push(currentRun);
        }
        currentRun = [];
        currentBlock = { num, headingLine: numMatch[2].trim(), bodyLines: [] };
        continue;
      }
      if (currentBlock && num === currentBlock.num + 1) {
        currentRun.push(currentBlock);
        currentBlock = { num, headingLine: numMatch[2].trim(), bodyLines: [] };
        continue;
      }
    }
    if (currentBlock) {
      // A top-level markdown heading breaks the numbered list run
      if (/^#{1,3}\s+/.test(rawLine.trim())) {
        currentRun.push(currentBlock);
        currentBlock = null;
        if (currentRun.length > 0) {
          runs.push(currentRun);
          currentRun = [];
        }
        continue;
      }
      currentBlock.bodyLines.push(rawLine);
    }
  }
  if (currentBlock) currentRun.push(currentBlock);
  if (currentRun.length > 0) runs.push(currentRun);

  const referencesNumberedItems = namesNumberedItems(closingSummaryAsk);

  // Pick the last contiguous numbered run with >= 2 items that either has explicit "Default:" lines
  // OR is explicitly referenced by numbered-item phrasing in the closing summary ask
  for (let r = runs.length - 1; r >= 0; r--) {
    const run = runs[r];
    if (run.length < 2 || run.length > 12) continue;

    let explicitDefaultCount = 0;
    let filteredInformationalCount = 0;
    const parsed: NeedsOperatorItem[] = [];

    for (const blk of run) {
      const boldLead = blk.headingLine.match(/^\*\*(.+?)\*\*\s*[:—–-]?\s*(.*)$/);
      const askRaw = boldLead
        ? boldLead[1].replace(/:$/, '').trim()
        : blk.headingLine.replace(/^\*\*|\*\*$/g, '').trim();
      const firstContext = boldLead ? boldLead[2].trim() : '';

      let rawDefault: string | null = null;
      let readingWrappedDefault = false;
      const ctxParts: string[] = [];
      if (firstContext) ctxParts.push(firstContext);

      for (const subLine of blk.bodyLines) {
        const trimmedSub = subLine.trim();
        if (!trimmedSub) {
          readingWrappedDefault = false;
          continue;
        }
        // Require an explicit colon after Default (or Default action) so ordinary prose like
        // "Default settings are unchanged." is NEVER misparsed as a proposed default.
        const defLineMatch = trimmedSub.match(
          /^(?:[-*]\s+)?(?:\*\*)?(?:Proposed\s+)?Default(?:\s+action)?(?:\*\*)?:\s*(?:\*\*)?\s*(.+)$/i
        ) ??
          trimmedSub.match(
            /^(?:[-*]\s+)?\*\*(?:Proposed\s+)?Default(?:\s+action)?:\*\*\s*(.+)$/i
          );
        if (defLineMatch && rawDefault === null && defLineMatch[1].trim().length > 0) {
          rawDefault = defLineMatch[1].replace(/^\*+|(?<!\*)\*+$/g, '').trim();
          explicitDefaultCount++;
          readingWrappedDefault = true;
          continue;
        }
        if (
          readingWrappedDefault &&
          rawDefault !== null &&
          !/^(?:[-*]\s+|#{1,3}\s+|(?:Deadline|Context|Note|Why|Risk|Impact|Option)\s*:)/i.test(trimmedSub)
        ) {
          rawDefault = `${rawDefault} ${trimmedSub.replace(/^\*+|(?<!\*)\*+$/g, '').trim()}`.trim();
          continue;
        }
        readingWrappedDefault = false;
        ctxParts.push(trimmedSub);
      }

      if (!askRaw || isBareNothing(askRaw)) continue;
      const defInfo = classifyDefaultAction(rawDefault, `${askRaw} ${ctxParts.join(' ')}`);
      // Never turn an explicitly informational numbered update (e.g. "In-progress live updates
      // (no decision needed yet)") into an actionable decision item when it has no proposed default.
      if (!defInfo.hasDefault && isInformationalOnlyAsk(askRaw)) {
        filteredInformationalCount++;
        continue;
      }
      // A sentence can go on in the next line: "approve it by" / "18:00?", "restart it now" / "or on Monday?"
      const wording = [askRaw, ...ctxParts].join('\n')
        .replace(/(?<![.!?:;])\n(?=[a-z])|(?<=\b(?:by|before|at|on|until|than|the|an?|to|of|for|and|or|with|in))\n(?![-*#])/g, ' ');
      const own = itemDeadline(wording, rawDefault, anchorIso);
      // A question that names no time takes the closing lines' one, when they speak for it: with the
      // default it takes or the note it takes over, or with a deadline for every answer.
      const takesClosing = defInfo.hasDefault || (rawDefault === null && readDefaultNote(closingNote) !== null);
      const closing = takesClosing ? { deadlinePkt: closingDeadlinePkt, deadlineAt: closingDeadlineAt } : answersBy;

      parsed.push({
        itemNumber: blk.num,
        ask: askRaw.slice(0, 260),
        context: ctxParts.length > 0 ? ctxParts.join('\n').slice(0, 500) : null,
        defaultAction: defInfo.defaultAction,
        hasDefault: defInfo.hasDefault,
        ...defaultNote(rawDefault ?? closingNote),
        reversible: defInfo.reversible,
        ...(own.deadlinePkt ? own : closing),
      });
    }

    if (
      parsed.length >= 1 &&
      (parsed.length >= 2 || filteredInformationalCount >= 1) &&
      (explicitDefaultCount >= 1 || referencesNumberedItems)
    ) {
      return parsed;
    }
  }

  return null;
}

const PARENTHETICAL_NON_DECISION_RE =
  /\(\s*(?:no\s+(?:operator\s+)?(?:decision|action|approval|input|response|reply)\s+(?:is\s+)?(?:needed|required)(?:\s+(?:yet|now|for\s+now))?|fyi(?:\s+only)?|for\s+your\s+info(?:rmation)?|info\s+only|status\s+only|update\s+only|already\s+(?:resolved|done|completed))\s*\)\s*[.!]?$/i;

const STANDALONE_INFO_SENTENCE_RE =
  /^(?:for\s+(?:your\s+)?info(?:rmation)?\s+only|fyi|info(?:rmation)?\s+only|(?:status|progress|live)\s+updates?\s+only|update\s+only)\s*[.!]?$/i;

function isInformationalSentence(sentence: string): boolean {
  const s = sentence.trim();
  if (!s) return true;
  if (/[?？]/.test(s)) return false;
  if (isBareNothing(s)) return true;
  if (STANDALONE_INFO_SENTENCE_RE.test(s)) return true;
  if (PARENTHETICAL_NON_DECISION_RE.test(s)) {
    const beforeParen = s.replace(PARENTHETICAL_NON_DECISION_RE, '').trim();
    if (
      !/\b(?:please|choose|pick|select|approve|confirm|file|sign[- ]?in|log[- ]?in|send|reply|review|override|decide)\b/i.test(
        beforeParen
      )
    ) {
      return true;
    }
  }
  return false;
}

export function isInformationalOnlyAsk(ask: string): boolean {
  const trimmed = ask.trim();
  if (!trimmed) return true;
  const sentences = trimmed
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences.length > 0 && sentences.every(isInformationalSentence);
}

const NEGATIVE_OR_UNRESOLVED_AUTH_RE =
  /\b(?:(?:not|never|nobody|no\s+one|don['’]?t|doesn['’]?t|isn['’]?t|wasn['’]?t|aren['’]?t|weren['’]?t|haven['’]?t|hasn['’]?t|didn['’]?t|won['’]?t|cannot|can['’]?t|couldn['’]?t)\b[^.!?;]{0,35}\b(?:signed|logged|done|approved|granted|requested|filed|submitted|renewed|complete(?:d)?|finished|did|re-?auth(?:ed|enticated)?|added|updated|rotated|set|saved|working|ready|able|succeeded|successful|verified|confirmed|active|live|restored|established|connected)|(?:will|shall|['’]ll)\s+(?:be\s+)?(?:all\s+)?(?:signed|logged|done|approved|granted|renewed|completed|finished|re-?auth(?:ed|enticated)?|ready|set|add|update|rotate|save|sign|log|approve|grant|renew|do|tell|let|ping|reply|confirm|look|check|handle|try|continue\s+(?:after|once|when)\b)|not\s+(?:yet|now|done)|never\s+(?:signed|logged|done|approved|granted|requested|filed|submitted|renewed|completed|finished|did)|nobody\b|no\s+one\b|don['’]?t\b|doesn['’]?t\b|isn['’]?t\b|wasn['’]?t\b|aren['’]?t\b|weren['’]?t\b|haven['’]?t|hasn['’]?t|didn['’]?t|won['’]?t|cannot|can['’]?t|couldn['’]?t|unable\s+to|still\s+(?:cannot|can['’]?t|not|broken|failing|blocked|stuck|unable|waiting|pending|need|wants?|asks?|asking|prompt(?:s|ing)?|shows?|showing|says?|saying|redirects?|redirecting|loads?|loading)|(?:wants?|asks?\s+for|asking\s+for|prompt(?:s|ing)?\s+for)\s+(?:a\s+|my\s+)?(?:password|login|sign-?in|code|otp|mfa|2fa|token|passkey)|(?:logged|signed|kicked)\s+(?:me|us|you)\s+out\b|(?:got|been|was|am|were|are)\s+(?:logged|signed|kicked)\s+out\b|who\s+(?:approved|signed|logged|granted|renewed|did)\b|you\s+said\b|it\s+said\b|wrong\s+(?:account|tenant|workspace|profile|email|org|user|role|project|env(?:ironment)?|subscription|region)|instead\s+of\b|except\b|done\s+for\s+(?:today|the\s+day|now)\b|(?:tell|ping|notify|let|get\s+back\s+to|back\s+to)\s+(?:me|you)\s+(?:know\s+)?(?:when|once)\b|(?:after|until|till|once|when)\s+(?:(?:i|we|you|it|they)(?:['’]?(?:m|re|s|ve)|\s+(?:am|are|is|have|has))?\s+)?(?:been\s+)?(?:done|signed(?:\s+in)?|logged(?:\s+in)?|ready|renewed|granted|approved|re-?auth(?:ed|enticated)?)\b|wait\s+(?:until|till)\b|going\s+to\b|about\s+to\b|do\s+(?:this|it)\s+later|later\b|tomorrow\b|blank\b|white\s+screen|empty\s+page|spinning|hangs?|hanging|freez(?:e|ing)|froze|says?\s+['"“‘]|but\s+(?:the\s+)?(?:page|screen|site|app|login|it|nothing)\b|failed|error|broken|blocked|stuck|nope|no\s+(?:luck|access|good|longer)|wait(?:ing)?\s+for|hold(?:\s+on)?\s+(?:this|that|it|off)\b|before\s+(?:approving|signing|logging|granting|renewing))\b/i;

/** What leads to somebody else's words, up to the mark that opens them. */
const REPORTED_SPEECH_RE =
  /\b(?:you|it|agent|assistant|they|he|she)\s+(?:(?:previously|earlier|already|just|originally)\s+)?(?:said|wrote|suggested|recommended|proposed|mentioned|asked|quoted)\s*[:,-]?\s*(["'“‘])/gi;

function normalizeSpaces(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return /\s{2,}|[\r\n\t]/.test(trimmed) ? trimmed.replace(/\s+/g, ' ') : trimmed;
}

function stripReportedSpeech(text: string): string {
  if (!/["'“‘]/.test(text)) return text;
  let own = '';
  let from = 0;
  // A mark that does not close once closes nothing later either, so it is looked for no more.
  const unclosed = new Set<string>();
  REPORTED_SPEECH_RE.lastIndex = 0;
  for (let lead; (lead = REPORTED_SPEECH_RE.exec(text)); ) {
    const mark = lead[1] === '“' ? '”' : lead[1] === '‘' ? '’' : lead[1];
    const end = unclosed.has(mark) ? -1 : text.indexOf(mark, REPORTED_SPEECH_RE.lastIndex);
    if (end < 0) {
      unclosed.add(mark);
      continue;
    }
    own += `${text.slice(from, lead.index)} `;
    from = end + 1;
    REPORTED_SPEECH_RE.lastIndex = from;
  }
  return own + text.slice(from);
}

const CONCRETE_DECISION_ACTION_RE =
  /\b(?:go\s+with|went\s+with|use\s+(?!this\s+to\s+explain\b)\w+|pick\s+\w+|picked\s+(?!not\b)\w+|choose\s+\w+|chose\s+(?!not\b)\w+|select\s+\w+|selected\s+(?!not\b)\w+|decided\s+on\s+(?!nothing\b|waiting\b|holding\b|deferring\b)\w+|(?:merge|deploy|approv(?:e|ed)|ship|publish|release|rebase|rollback|restart|migrate|enable|disable|confirmed?)\b|send\s+(?!me\b|us\b)(?:it|that|this|them|the\b|out\b|now\b|to\b)|do\s+(?:it|this|that)\b|go\s+ahead(?!\s+and\s+(?:wait|hold|pause|defer|skip|stop)\b)\b|proceed(?:\s+with\b|\b)|keep\s+the\b(?!\s+(?:ask|card|item|decision|issue|question|request|thread|task)\s+(?:open|pending|waiting|on\s+hold|paused)\b)|(?:option|choice)\s+[a-z0-9]\b)|\b(?:decision|item|question)\s*[a-z0-9]+\s*:\s*(?!\d\d\b)[*_`'"“‘(\[]*[a-z0-9]\w*|(?:^|[.!?\n]\s*)\d+\s*:\s*(?!\d\d\b)[*_`'"“‘(\[]*[a-z0-9]\w*/i;

const HOLD_WORD_RE = /\bhold/i;

const DEFERRED_CLAUSE_BASE_RE =
  /\b(?:(?:is|are|stays?|remains?|put(?:ting)?|placing)\s+(?:still\s+)?(?:on\s+hold|pending|paused|deferred|undecided)\b|on\s+hold\b|(?:leave|keep)\s+(?:(?![.!?;])[\w-]+\s+){0,4}(?:pending|open|on\s+hold)\b|defer(?:ring)?\b(?!\s+to\s+(?:you|your)\b)|paus(?:e|ing)\b|park(?:ing)?(?:\s+(?:the|this|that|it))?|no\s+(?:decision|choice|answer)\b|(?:more|additional|extra)\s+(?:context|info(?:rmation)?|details?)\b|(?:need|want)\s+(?:more\s+|some\s+|additional\s+|extra\s+)?(?:context|info(?:rmation)?|details?|clarity)\b|not\s+(?:yet|now|right\s+now|sure|ready(?:\s+to)?)|(?<!-)wait(?:ing)?(?![-\w])\s+(?:until|till|for\b|on\b)|before\s+(?:you|we|i|approving|merging|deploying|shipping|picking|choosing|using)|(?:if|when|whether)\s+(?:(?:we|you|i)\s+(?:should|can)|to)|do(?:n['’]?t|\s+not)|(?:can(?:['’]?t|not)|won['’]?t|will\s+not|wouldn['’]?t|would\s+not|shouldn['’]?t|should\s+not)\s+[a-z]+|never\s+[a-z]+)\b(?:(?!\b(?:but|then)\b)[^,.;!])*/gi;

const DEFERRED_CLAUSE_HOLD_RE =
  /\b(?:hold\s+off(?:\s+on)?|hold(?:ing)?\s+on(?:\s+[\w-]+)?|hold(?:ing)?\s+(?:(?:this|that)(?:\s+(?:one|ask|item|decision|card|task))?|it)(?=[.!,\s]*$|\s+(?:for\s+now|until\b|till\b|off\b|please\b))|(?:^|(?<=[.!?;,]\s+)|(?<=\b(?:and|but|please|just)\s+))hold(?:ing)?\b|hold(?:ing)?\s+(?:(?![.!?;])[\w-]+\s+){0,3}(?:until|till|for\s+now|pending|open)\b)\b(?:(?!\b(?:but|then)\b)[^,.;!])*/gi;

const DEFERRED_CLAUSE_BASE_TEST_RE = new RegExp(DEFERRED_CLAUSE_BASE_RE.source, 'i');
const DEFERRED_CLAUSE_HOLD_TEST_RE = new RegExp(DEFERRED_CLAUSE_HOLD_RE.source, 'i');

function hasDeferredClause(text: string): boolean {
  if (HOLD_WORD_RE.test(text) && DEFERRED_CLAUSE_HOLD_TEST_RE.test(text)) return true;
  return DEFERRED_CLAUSE_BASE_TEST_RE.test(text);
}

function stripDeferredClauses(text: string): string {
  let out = text.replace(DEFERRED_CLAUSE_BASE_RE, ' ');
  if (HOLD_WORD_RE.test(out)) {
    out = out.replace(DEFERRED_CLAUSE_HOLD_RE, ' ');
  }
  return out;
}

const DEFERRAL_STANDALONE_RE =
  /^(?:not\s+(?:yet|now|right\s+now|sure(?:\s+yet)?|decided(?:\s+yet)?)|hold\s+(?:off|on)|on\s+hold|(?:please\s+)?wait(?:\s+(?:a\s+(?:bit|sec|moment)|for\s+now))?|later(?:\s+today)?|tomorrow|tbd|undecided|decide\s+(?:later|tomorrow))[.!,\s]*$/i;

const DEFERRAL_HOLD_CORE_PATTERN =
  String.raw`(?:(?:put(?:ting)?|placing)\s+(?:(?![\s.!?;])[^.!?;]{1,35}\s+)?on\s+hold\b|on\s+hold(?=[.!?,;:\s]*$|\s+(?:for\s+now|until\b|till\b|please\b))|hold\s+off|hold(?:ing)?\s+on(?=[.!,\s]*$|\s+\S)|hold(?:ing)?\s+(?:(?:this|that)(?:\s+(?:one|ask|item|decision|card|task))?|it)(?=[.!,\s]*$|\s+(?:for\s+now|until\b|till\b|off\b|please\b))|(?:^|(?<=[.!?;,]\s+)|(?<=\b(?:and|but|actually|please|just|let['’]?s|let\s+us|we\s+should|i['’]?ll|we['’]?ll|will)\s+))hold(?:ing)?(?=[.!,\s]*$|\s+\S)|hold(?:ing)?\s+(?:(?![\s.!?;])[^.!?;]{1,35}\s+)?(?:until|till|for\s+now|pending|open)\b)`;

const DEFERRAL_BASE_CORE_PATTERN =
  String.raw`(?:not\s+(?:yet|now|right\s+now|sure(?:\s+yet)?|decided(?:\s+yet)?|chosen(?:\s+yet)?|ready\b)|no\s+(?:decision|choice|answer|call|verdict)(?=[.!?,;:\s]*$|\s+(?:yet|for\s+now|right\s+now|so\s+far|from\s+me|at\s+the\s+moment|on\b|for\b|about\b|regarding\b))|no\s+preference\s+(?:yet|so\s+far)\b|(?:more|additional|extra|some)\s+(?:context|info(?:rmation)?|details?|background|clarity)(?=[.!?,;:\s]*$|[,\s]+please\b|\s+(?:first|before\b))|(?:need|want)\s+(?:more\s+|some\s+|additional\s+|extra\s+)?(?:context|info(?:rmation)?|details?|background|evidence|data|clarity|explanation)\b|(?:give|send|share|provide)\s+(?:me|us)\s+(?:more\s+|some\s+|additional\s+)?(?:context|info(?:rmation)?|details?|background|evidence|data|clarity)\b|(?:have|has)\s+not\s+(?:yet\s+)?(?:decided|chosen|picked|selected|made\s+a\s+(?:choice|decision)|made\s+up\s+(?:my|our)\s+mind)\b|(?:haven['’]?t|hasn['’]?t|didn['’]?t)\s+(?:yet\s+)?(?:decided|chosen|picked|selected|decide|choose|pick|select|made\s+a\s+(?:choice|decision)|make\s+a\s+(?:choice|decision)|made\s+up\s+(?:my|our)\s+mind|make\s+up\s+(?:my|our)\s+mind)\b|(?:do\s+not|don['’]?t)\s+[a-z]+\b[^.!?;]{0,45}\byet\b|(?:is|are|stays?|remains?)\s+(?:still\s+)?(?:on\s+hold|pending|paused|deferred|undecided)\b|(?:leave|keep)\s+(?:(?![\s.!?;])[^.!?;]{1,40}\s+)?(?:pending|open|on\s+hold)\b|(?:please\s+)?paus(?:e|ing)(?=[.!,\s]*$|\s+\S)|(?:please\s+)?(?<!-)wait(?:ing)?(?![-\w])(?=[.!,\s]*$|\s+(?:a\s+(?:bit|sec(?:ond)?|min(?:ute)?|moment)|for\b|on\b|until\b|till\b))|on\s+my\s+way\b|away\s+from\s+(?:my\s+|the\s+)?(?:laptop|computer|desk|keyboard)\b|be\s+(?:right\s+)?back\s+in\b|(?:(?:i|we)(?:['’]?ll|\s+(?:will|can|gonna|going\s+to))|\bwill)\s+(?:do|handle|check|look\s+at|take\s+care\s+of|answer|reply(?:\s+to)?|review|decide(?:\s+on)?|pick|choose|select|send|merge|deploy|ship|approve|confirm)\s+(?:it|this|that|them)\s+(?:in\s+(?:a\s+(?:bit|sec(?:ond)?|min(?:ute)?|moment|few\s+(?:secs?|seconds?|mins?|minutes?|hours?))|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty)\s+(?:secs?|seconds?|mins?|minutes?|hours?|days?))|later|soon|shortly|tomorrow|tonight|next\s+week|after\b|once\b|when\b)|(?:i|we)(?:['’]?ll|\s+(?:will|can|need\s+to|want\s+to|should|have\s+to|gonna|going\s+to|am\s+going\s+to|are\s+going\s+to|'m\s+going\s+to|'re\s+going\s+to))\s+(?:(?:decide|pick|choose|select|answer|reply|approve|confirm|proceed|go\s+ahead)(?=[.!,\s]*$|\s+(?:(?:on|about|between|for)\s+[^.!?;]{1,40}\s+)?(?:later|tomorrow|tonight|soon|shortly|next\s+week|after\b|once\b|when\b|in\s+(?:a\s+|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty)\s+)|on\s+(?:mon|tue|wed|thu|fri|sat|sun)\b))|consider\b|weigh\b|mull\b|think\s+(?:about|over|through)\b|check\s+(?:in\s+)?with\b|come\s+back\s+to\b|let\s+you\s+know\b|(?:think(?:\s+about\s+(?:it|this))?|review|check|look|revisit|get\s+back\s+to\s+you)\s+(?:(?:it|this|that)\s+)?(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|after\b)|get\s+back\s+to\s+you\b)|before\s+(?:i|we)\s+(?:decide|choose|pick|select|approve|answer|commit)\b|(?:(?:please|just)\s+)?(?:explain|summarize|compare|describe|outline|list|walk\s+(?:me|us)\s+through|show(?:\s+(?:me|us))?)\s+(?:(?:the|both|all|these|those|each)\s+)?(?:options?|choices?|trade-?offs?|pros\s+and\s+cons|risks?|differences?|implications?|impact|details?|alternatives?|option\s+[a-z0-9])\b|let\s+me\s+(?:think(?:\s+about\s+(?:it|this))?|sleep\s+on\s+(?:it|this)|decide\s+(?:later|tomorrow)|check(?:\s+first|\s+with\b)?|get\s+back\s+to\s+you|(?:see|review|check|read|look\s+at)\b[^.!?;]{0,50}\bfirst\b)|(?:show|send|share|give)\s+me\b[^.!?;]{0,50}\bfirst\b|give\s+me\s+(?:a\s+(?:day|moment|minute|sec(?:ond)?|hour|bit)|some\s+time)|(?:ask|ping|remind|check\s+with)\s+me\s+(?:again\s+)?(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|in\s+\d)|(?:check|circle)\s+back\s+(?:later|tomorrow|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun))|revisit\s+(?:(?:this|it|that)\s+)?(?:later|tomorrow|tonight|next\s+week|after\b)|(?:decide|pick|choose|select)\s+(?:later|tomorrow|tonight|next\s+week)|park\s+(?:this|that|it)\s+for\s+now|need\s+(?:a\s+(?:bit|little)\s+)?more\s+time(?:\s+to\s+decide)?|need\s+(?:some\s+)?time\s+to\s+(?:decide|think|check|review|read|look|consider|discuss|compare|choose|pick)\b|need\s+to\s+(?:think|discuss)(?=[.!?,;\s]*$|\s+(?:it|this|that|first)\b)|still\s+(?:thinking|deciding)|(?:please\s+)?defer(?:ring)?(?=[.!,\s]*$|\s+(?!to\s+(?:you|your)\b)\S))`;

const DEFERRAL_BASE_RE = new RegExp(String.raw`\b${DEFERRAL_BASE_CORE_PATTERN}\b`, 'i');
const DEFERRAL_HOLD_RE = new RegExp(String.raw`\b${DEFERRAL_HOLD_CORE_PATTERN}\b`, 'i');

const DEFERRAL_PHRASE_BASE_CLAUSE_RE = new RegExp(
  String.raw`\b${DEFERRAL_BASE_CORE_PATTERN}\b(?:(?!\b(?:but|then)\b)[^,.;!])*`,
  'gi'
);
const DEFERRAL_PHRASE_HOLD_CLAUSE_RE = new RegExp(
  String.raw`\b${DEFERRAL_HOLD_CORE_PATTERN}\b(?:(?!\b(?:but|then)\b)[^,.;!])*`,
  'gi'
);

function hasDecisionDeferralCue(text: string): boolean {
  if (text.length <= 48 && DEFERRAL_STANDALONE_RE.test(text)) return true;
  if (HOLD_WORD_RE.test(text) && DEFERRAL_HOLD_RE.test(text)) return true;
  return DEFERRAL_BASE_RE.test(text);
}

function stripDeferralPhraseClauses(text: string): string {
  let out = text.replace(DEFERRAL_PHRASE_BASE_CLAUSE_RE, ' ');
  if (HOLD_WORD_RE.test(out)) {
    out = out.replace(DEFERRAL_PHRASE_HOLD_CLAUSE_RE, ' ');
  }
  return out;
}

const TRAILING_HARD_BLOCK_OR_REVERSAL_RE =
  /\b(?:actually|never\s*mind|on\s+second\s+thought|scratch\s+that|hold\b|on\s+hold\b|(?<!-)wait(?:ing)?(?![-\w])|paus(?:e|ing)\b|defer(?:ring)?\b|park(?:ing)?\b|not\s+(?:yet|now|sure|ready|decided|chosen)\b|haven['’]?t\s+(?:decided|chosen|picked)\b|have\s+not\s+(?:decided|chosen|picked)\b|no\s+(?:decision|choice|answer)\b|(?:do\s+not|don['’]?t)\s+(?:act|proceed|send|merge|deploy|ship|do|start|run)\b|(?:keep|leave)\b[^.!?;]{0,30}\b(?:open|pending|on\s+hold|paused)\b|let\s+me\s+(?:check|review|think|see|verify|confirm|decide)\b|(?:i|we)(?:['’]?ll|\s+(?:will|need\s+to|want\s+to|should|going\s+to))\s+(?:decide|choose|pick|select|approve)\b)/i;

/** A second thought that starts a sentence or a clause. */
const SECOND_THOUGHT_RE =
  /(?:[.!?;,:—–]["'”’)\]]*\s*|\s-+\s+|\n\s*|\b(?:and|but|no|oh|hmm+|sorry|wait)\s+)(?:actually|never\s*mind|on\s+second\s+thoughts?|scratch\s+that)\b[\s,.!;:—–-]*/gi;
/** Speaks of waiting and asks for none: "no need to wait for me", "never mind waiting for the tests". */
const NO_WAIT_RE =
  /\b(?:(?:no\s+(?:need|reason|point)|nothing|(?:do|does|should|will|would|need|must|can)(?:\s+not|n['’]?t)|won['’]?t|not|never)\s+(?:(?:need|have)\s+)?(?:(?:to|in)\s+)?(?:wait(?:ing)?|hold(?:ing)?|paus(?:e|ing)|defer(?:ring)?)|(?:without|instead\s+of|stop|never\s*mind(?:\s+about)?)\s+(?:waiting|holding|pausing|deferring))\b[^,.;!?]*/gi;
/**
 * Descriptive "wait"/"waiting" inside an answer that explains why the answer was chosen
 * ("Offline mode, because people wait for it", "Ship it, the team is waiting for it",
 * "Offline mode, waiting for sync annoys people", "Offline mode, because it should wait for the network")
 * or directs action on a technical target ("Fix the worker waiting for a lock", "Tell customers to wait for v2").
 * Narrow allowlist of referential pronouns and runtime technical targets so real deferrals always stay open.
 */
const TECH_WAIT_TARGET_PATTERN = String.raw`(?:(?:a|an|the)\s+)?(?:network|sync(?:ing)?|lock|mutex|semaphore|queue|spinner|loader|loading(?:\s+screen)?|cache|socket|connection|reconnect(?:ion)?|payment\s+step|checkout\s+step|login\s+screen|page\s+load|cold\s+start|timeout|disk|i\/o|bandwidth|signal|wi-?fi|database|db|server\s+response|api\s+response|stream|render(?:ing)?|hydration)`;
const DESCRIPTIVE_WAIT_OBJECT_RE = new RegExp(
  String.raw`^(?:please\s+)?(?:fix|retry|restart|kill|clear|drain|flush|unblock|prioritize)\s+(?:the\s+|all\s+|any\s+|those\s+|these\s+)?[a-z][\w-]*(?:\s+[a-z][\w-]*){0,2}\s+waiting\s+(?:for|on)\s+${TECH_WAIT_TARGET_PATTERN}[.!]*$`,
  'i'
);
const TELL_OTHER_WAIT_RE =
  /^(?:please\s+)?(?:tell|advise|remind|inform|notify)\s+(?:the\s+|our\s+|all\s+)?(?:customers|users|buyers|clients|visitors|readers|members|subscribers)\s+to\s+wait\s+(?:for|on)\s+(?:v\d[\w-]*(?:\.[\w-]+)*|(?:the\s+|a\s+|an\s+)?(?:next\s+(?:release|version|build|update)|[\w-]+\s+(?:release|version|update|launch)))[.!]*$/i;
const NON_ANSWER_PRELUDE_RE =
  /^(?:thanks|thank\s+you|thx|cheers|hi|hey|hello|morning|good\s+(?:morning|afternoon|evening)|oh|ah|uh+|um+|hmm+|well|so|no|nope|nah|ok(?:ay)?|sure|alright|right|please|got\s+it|understood|makes\s+sense|fair\s+enough|noted|cool|great|nice|awesome|perfect|sounds\s+good)\b/i;
const WAIT_LEAD_ONLY_RE =
  /^(?:it['’]s|that['’]s|there['’]s|not|checking|asking|looking|thinking|reviewing|reading|comparing|investigating|depends|need\s+to|have\s+to|gotta|will|would|should|might|may|could|better|later|tomorrow|next\s+week|(?:quick|brief|short|small|just\s+an?)\s+(?:update|heads[- ]?up|note|status)|heads[- ]?up|for\s+(?:context|reference|info)|note)\b/i;
const WAIT_ANYWHERE_DEFERRAL_RE =
  /\b(?:(?:aren|isn|haven|hasn|hadn|didn|couldn|doesn|wasn|weren|can|won|don|shouldn|wouldn|mustn)['’]t|cannot|(?:are|is|am|was|were|have|has|had|do|does|did|can|could|will|would|should|must)\s+not|i['’](?:m|ll|ve|d)|we['’](?:re|ll|ve|d)|(?:i|we)\s+(?:should|could|can|may|must|ought|need|want|might|will|would)|let['’]s|let\s+us|going\s+to|gonna|working\s+on\s+(?:it|this|that)|still\s+(?:reviewing|working|investigating|checking|looking|thinking|deciding|figuring|waiting|unsure|unclear|blocked|stuck|pending|unresolved|open)|awaiting|postpon(?:e|ed|ing)|delay(?:ed|ing)?|stall(?:ed|ing)?|hesitat(?:e|ing)|revisit(?:ing)?|shelv(?:e|ed|ing)|just\s+a\s+(?:sec(?:ond)?|min(?:ute)?|moment|bit)|one\s+(?:sec(?:ond)?|min(?:ute)?|moment|bit)|bear\s+with\s+me|stand\s+by|in\s+progress|wip|blocked|stuck|undecided|unsure|uncertain|unclear|unknown|unconfirmed|unapproved|nothing\s+(?:yet|from|new)|no\s+(?:word|idea|clue|update|news|decision|answer|call|verdict)|hard\s+to\s+say|tbd|pending|yet|(?:check|review|confirm|verify|ask|consult)\s+(?:first|with|later|tomorrow|back|in))\b/i;
const WAIT_DEFERRAL_GUARD_RE =
  /\b(?:actually|never\s*mind|on\s+second\s+thought|scratch\s+that|hold\b|on\s+hold\b|paus(?:e|ing)\b|defer(?:ring)?\b|park(?:ing)?\b|not\s+(?:yet|now|sure|ready|decided|chosen)\b|until\b|till\b|before\b|wait\s+a\s+(?:bit|sec(?:ond)?|min(?:ute)?|moment)\b|(?:for|on)\s+(?:me|us|my|our|him|her|someone|somebody|anyone|anybody|now|later|tomorrow|tonight|next\s+\w+|feedback|client|clients|vendor|vendors|budget|numbers|pricing|approval|sign[- ]?off|confirm(?:ation)?|legal|finance|review|audit|contract|permission|green\s+light)\b|(?:for|on)\s+the\s+(?:client|clients|vendor|vendors|feedback|budget|numbers|pricing|approval|sign[- ]?off|confirm(?:ation)?|legal|finance|review|audit|contract|decision|green\s+light)\b)/i;
const WAIT_PROPER_NAME_RE = /\bwait(?:ing)?\s+(?:for|on)\s+[A-Z][a-z]+\b/;
const WAIT_CLAUSE_END_RE = /(?:,(?!\d)|\.(?=\s|$)|[;!—–\r\n]|(?<!\s)\s+-\s+)/;
const WAIT_LEAD_SEP_RE = /(?<!\s)(?:\s*(?:,(?!\d)|\.(?=\s|$)|[;!—–])\s*|\s+-\s+|\s+(?=(?:because|since)\s+))/i;
/** Audience waiting on the chosen option itself: "because people wait for it", "the team is waiting for it", "users have been waiting on this since October". */
const AUDIENCE_PRONOUN_WAIT_RE =
  /^(?:(?:because|since|as)\s+)?(?:the\s+|our\s+|all\s+)?(?:people|users|customers|buyers|clients|visitors|readers|members|folks|everyone|everybody|team|teams|devs|developers|engineers|support|sales|ops)\s+(?:(?:are|is|were|was|have\s+been|has\s+been|keep|keeps)\s+(?:still\s+)?waiting|(?:still\s+)?wait(?:s)?)\s+(?:for|on)\s+(?:it|this|that|them)(?:\s+(?:since\s+(?:(?:last|early|late)\s+)?[a-z0-9][\w-]*(?:\s+[a-z0-9][\w-]*)?|for\s+(?:months?|weeks?|years?|days?|a\s+while|ages|so\s+long|\d+\s+(?:days?|weeks?|months?|years?))|already|too|as\s+well|to\s+(?:land|ship|launch|arrive|go\s+live|come\s+out)))?$/i;
/** External users or system behavior waiting on an explicit technical/UI bottleneck: "buyers keep waiting on the payment step", "customers have to wait on the spinner", "because it should wait for the network". */
const TECH_TARGET_WAIT_RE = new RegExp(
  String.raw`^(?:(?:because|since|as)\s+)?(?:(?:the\s+|our\s+|all\s+)?(?:people|users|customers|buyers|clients|visitors|readers|members|folks|everyone|everybody)\s+(?:(?:are|is|were|was|have\s+been|has\s+been|keep|keeps|have\s+to|has\s+to|need\s+to|needs\s+to)\s+)?(?:still\s+)?wait(?:ing|s)?|it\s+should\s+wait)\s+(?:for|on)\s+${TECH_WAIT_TARGET_PATTERN}$`,
  'i'
);
/** Gerund subject describing the pain of a technical wait: "waiting for sync annoys people". */
const GERUND_WAIT_RE = new RegExp(
  String.raw`^(?:(?:because|since|as)\s+)?waiting\s+(?:for|on)\s+${TECH_WAIT_TARGET_PATTERN}\s+(?:(?:annoys?|frustrates?|slows?(?:\s+down)?|hurts?|breaks?|costs?|wastes?|kills?|blocks?)(?:\s+(?:the\s+|our\s+|all\s+)?[a-z0-9][\w-]*){0,3}|(?:is|feels?)\s+(?:too\s+|very\s+|really\s+)?(?:slow|painful|annoying|bad|broken|frustrating|terrible|awful|rough|clunky))$`,
  'i'
);

function hasWaitDeferralRemainder(text: string): boolean {
  if (!text || !/[a-z]/i.test(text)) return false;
  return (
    WAIT_ANYWHERE_DEFERRAL_RE.test(text) ||
    hasDeferredClause(text) ||
    hasDecisionDeferralCue(text) ||
    TRAILING_HARD_BLOCK_OR_REVERSAL_RE.test(text)
  );
}

function isAnswerLeadForWait(lead: string): boolean {
  const cleaned = lead
    .replace(/^[\s.,;:!?*_`'"“‘()\[\]-]+|(?<![\s.,;:!?*_`'"“‘()\[\]-])[\s.,;:!?*_`'"“‘()\[\]-]+$/g, '')
    .trim();
  if (!cleaned || !/[a-z0-9]/i.test(cleaned)) return false;
  if (
    /[?？]/.test(lead) ||
    LEADING_QUESTION_RE.test(cleaned) ||
    ASKS_FIRST_RE.test(cleaned) ||
    STATUS_OR_PROGRESS_PROMPT_RE.test(cleaned)
  ) {
    return false;
  }
  if (hasReadOnlyDeferral(cleaned) || hasDecisionDeferralCue(cleaned) || hasDeferredClause(cleaned)) {
    return false;
  }
  if (
    isHousekeepingText(cleaned) ||
    NON_ANSWER_LEAD_IN_RE.test(cleaned) ||
    NON_ANSWER_PRELUDE_RE.test(cleaned) ||
    WAIT_LEAD_ONLY_RE.test(cleaned) ||
    WAIT_ANYWHERE_DEFERRAL_RE.test(cleaned)
  ) {
    return false;
  }
  return true;
}

function stripDescriptiveWait(text: string): string {
  if (!text.toLowerCase().includes('wait')) return text;
  const firstEnd = text.search(WAIT_CLAUSE_END_RE);
  const firstClause = firstEnd < 0 ? text : text.slice(0, firstEnd);
  const firstRest = firstEnd < 0 ? '' : text.slice(firstEnd);
  if (
    firstClause.toLowerCase().includes('wait') &&
    !WAIT_DEFERRAL_GUARD_RE.test(firstClause) &&
    !WAIT_PROPER_NAME_RE.test(firstClause) &&
    !hasWaitDeferralRemainder(firstRest)
  ) {
    if (DESCRIPTIVE_WAIT_OBJECT_RE.test(firstClause) || TELL_OTHER_WAIT_RE.test(firstClause)) {
      return firstClause.replace(/\bwait(?:ing)?\b/i, ' ') + firstRest;
    }
  }
  const sep = text.match(WAIT_LEAD_SEP_RE);
  if (!sep || sep.index === undefined || sep.index <= 0) return text;
  const lead = text.slice(0, sep.index).trim();
  const tail = text.slice(sep.index + sep[0].length).trim();
  if (!tail) return text;
  const tailEnd = tail.search(WAIT_CLAUSE_END_RE);
  const tailClause = tailEnd < 0 ? tail : tail.slice(0, tailEnd);
  const tailRest = tailEnd < 0 ? '' : tail.slice(tailEnd);
  if (!tailClause.toLowerCase().includes('wait')) return text;
  if (hasWaitDeferralRemainder(tailRest)) return text;
  if (!isAnswerLeadForWait(lead)) return text;
  if (WAIT_DEFERRAL_GUARD_RE.test(tailClause) || WAIT_PROPER_NAME_RE.test(tailClause)) return text;
  const waitMatch = /\bwait(?:ing)?\b/i.exec(tailClause);
  if (!waitMatch) return text;
  if (hasWaitDeferralRemainder(tailClause.slice(waitMatch.index + waitMatch[0].length))) return text;
  if (
    AUDIENCE_PRONOUN_WAIT_RE.test(tailClause) ||
    TECH_TARGET_WAIT_RE.test(tailClause) ||
    GERUND_WAIT_RE.test(tailClause)
  ) {
    return lead + sep[0] + tailClause.replace(/\bwait(?:ing)?\b/i, ' ') + tailRest;
  }
  return text;
}
/** "pause the old job" is a step of its own, and "pause it" stops what was said. */
const PAUSES_ANOTHER_RE = /\bpaus(?:e|ing)\s+(?!(?:it|this|that|for|until|till|please|now)\b)\w+[^,.;!?]*/gi;
/** A step that something is said of, such as "the deploy is broken", which decides nothing. */
const STEP_IS_RE =
  /\b(?:the|this|that|our|last)\s+(?:[\w-]+\s+)?(?:merge|deploy|release|rollback|restart|rebase)\s+(?:is|was|has|had|isn['’]?t|hasn['’]?t|did|didn['’]?t|failed|broke|looks|seems|still|keeps|went)\b/gi;

/** Whether a message starts with a decision that nothing after it takes back. */
function opensWithDecision(text: string): boolean {
  const end = text.search(/(?:(?<=[.!?;,]["'”’)\]]?)|\s[—–-]+)\s/);
  const [first, rest] = end < 0 ? [text, ''] : [text.slice(0, end), text.slice(end)];
  return isExplicitConcreteDecisionSentence(first.replace(STEP_IS_RE, ' '), true) && !TRAILING_HARD_BLOCK_OR_REVERSAL_RE.test(rest);
}

function evaluateDecisionDeferralUnquoted(message: string): {
  deferred: boolean;
  hasDeferralCue: boolean;
} {
  if (!hasDecisionDeferralCue(message)) {
    return { deferred: false, hasDeferralCue: false };
  }
  let unquoted = stripDescriptiveWait(message.replace(NO_WAIT_RE, ' '));
  if (unquoted !== message && !hasDecisionDeferralCue(unquoted)) return { deferred: false, hasDeferralCue: false };
  // What follows a second thought counts. When that neither decides nor asks to wait, what stands before it does.
  for (const { 0: thought, index } of [...unquoted.matchAll(SECOND_THOUGHT_RE)].slice(-4).reverse()) {
    if (opensWithDecision(unquoted.slice(index + thought.length))) return { deferred: false, hasDeferralCue: true };
    if (hasDecisionDeferralCue(unquoted.slice(index).replace(PAUSES_ANOTHER_RE, ' '))) return { deferred: true, hasDeferralCue: true };
    unquoted = unquoted.slice(0, index);
  }
  const firstBreak = unquoted.match(/(?<=[.!?;]["'”’)\]]{0,20})\s+|\r?\n+/);
  if (firstBreak && firstBreak.index !== undefined) {
    const firstSentence = unquoted.slice(0, firstBreak.index).trim();
    const restJoined = unquoted.slice(firstBreak.index + firstBreak[0].length).trim();
    if (firstSentence && restJoined) {
      if (
        isExplicitConcreteDecisionSentence(firstSentence, true) &&
        !TRAILING_HARD_BLOCK_OR_REVERSAL_RE.test(restJoined)
      ) {
        return { deferred: false, hasDeferralCue: true };
      }
    }
  }
  const sepMatch = unquoted.match(/(?<!\s)(?:\s*[,;—–]\s*|\s+-\s+)/);
  if (sepMatch && sepMatch.index !== undefined && sepMatch.index > 0) {
    const firstClause = unquoted.slice(0, sepMatch.index).trim();
    const restClause = unquoted.slice(sepMatch.index + sepMatch[0].length).trim();
    if (
      firstClause &&
      restClause &&
      isExplicitConcreteDecisionSentence(firstClause, true) &&
      !TRAILING_HARD_BLOCK_OR_REVERSAL_RE.test(restClause)
    ) {
      return { deferred: false, hasDeferralCue: true };
    }
  }
  if (!CONCRETE_DECISION_ACTION_RE.test(unquoted)) {
    return { deferred: true, hasDeferralCue: true };
  }
  const stripped = stripDeferralPhraseClauses(stripDeferredClauses(unquoted));
  return {
    deferred: !CONCRETE_DECISION_ACTION_RE.test(stripped),
    hasDeferralCue: true,
  };
}

function isDecisionDeferral(text: string): boolean {
  return evaluateDecisionDeferralUnquoted(stripReportedSpeech(text)).deferred;
}

const EXPLICIT_AUTH_COMPLETION_FULL_RE =
  /^(?:(?:ok(?:ay)?|yes|yep|yeah|alright|sure)[.,!\s]+)?(?:all\s+done(?:\s+(?:now|here|thanks|thank\s+you|with\s+(?:the\s+|that\s+)?(?:grant|login|sign[ -]?in|auth))|\s*[,.\-—–]+\s*(?:thanks|thank\s+you|(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on)))?|done(?:\s*:\s*(?:"[^"\n]{1,60}"|“[^”\n]{1,60}”)|\s+(?:now|here|thanks|thank\s+you|with\s+(?:the\s+|that\s+)?(?:grant|login|sign[ -]?in|auth)))?|(?:done|granted|approved|renewed)\s*[,.\-—–]+\s*(?:thanks|thank\s+you|(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on))|approved(?:\s+it)?|granted(?:\s+it)?|completed(?:\s+it)?|renewed(?:\s+it)?|all\s+set|signed\s+in|logged\s+in|re-?authenticated|re-?authed|carry\s+on|continue|proceed|go\s+ahead|resolved|fixed|try\s+(?:now|again))[.!\s]*$/i;

const EXPLICIT_AUTH_COMPLETION_PREFIX_RE =
  /^(?:all\s+done|done|granted|approved|renewed)[.,!\s\-—–]+(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on|thanks|thank\s+you)\b|^(?:ok(?:ay)?)[.,!\s\-—–]+(?:please\s+)?(?:try\s+(?:now|again)|(?:all\s+)?done)\b|^done\s*:\s*(?:"[^"\n]{1,60}"|“[^”\n]{1,60}”)(?=$|[\s.!,;])/i;

const EXPLICIT_AUTH_COMPLETION_BODY_RE =
  /\b(?:signed\s+in|logged\s+in|re-?authenticated|re-?authed|carry\s+on|(?:i(?:\s+have|['’]ve)?\s+)?(?:approved|granted|completed|finished|renewed|did)\s+(?:it|that|this|(?:the\s+|that\s+|this\s+|my\s+)?(?:aws|sso|oauth|grant|login|sign[ -]?in|auth(?:entication)?|access))|(?:i(?:\s+have|['’]ve)?\s+)?(?:filed|requested|submitted)\s+(?:the\s+|that\s+|this\s+|my\s+|today['’]s\s+)?(?:(?!not\b|never\b|yet\b|whether\b|if\b)[\w:-]+\s+){0,5}grant\b|grant\s+(?:(?:for|to|into|on|in)\s+(?:the\s+|your\s+|this\s+|my\s+|our\s+)?(?:(?!not\b|never\b|still\b|pending\b|needed\b|required\b|expired\b|failed\b|failing\b|waiting\b|blocked\b)[\w./-]+\s+){1,5})?(?:is\s+|has\s+been\s+)?(?:filed|requested|submitted)\b|(?:added|updated|set|rotated|saved)\s+(?:the\s+)?(?:api\s+)?(?:key|token|secret|credentials?)|(?:aws|sso|oauth|grant|login|sign[ -]?in|account|session|auth(?:entication)?|access)\s+(?:(?:for|to|into|on|in)\s+(?:the\s+|your\s+|this\s+|my\s+|our\s+)?(?:(?!not\b|never\b|still\b|pending\b|needed\b|required\b|expired\b|failed\b|failing\b|waiting\b|blocked\b)[\w./-]+\s+){1,5})?(?:is\s+|has\s+(?:been\s+)?)?(?:done|completed?|approved|granted|renewed|active|working|ready|fixed|resolved|succeeded|successful)|(?:it(?:['’]?s|s|\s+is)|that(?:['’]?s|s|\s+is)|i(?:['’]?m|\s+am))\s+(?:all\s+)?(?:done|signed\s+in|logged\s+in|all\s+set|re-?authenticated))\b/i;

const EXPLICIT_AUTH_BODY_PREFILTER_RE =
  /\b(?:signed|logged|re-?auth|carry\s+on|approved|granted|completed|finished|renewed|did|filed|requested|submitted|added|updated|set|rotated|saved|aws|sso|oauth|grant|login|sign[ -]?in|account|session|auth|access|done|all\s+set)\b/i;

/** What the person says in a reply that agrees with a default to wait. The agent's own words in it, such as "leave it open", are not theirs. */
const personsWords = (message: string): string =>
  normalizeSpaces(message).replace(/\bdefault is fine: .{1,4000}? Leave it so and ask again only when something changes\./gi, 'default is fine.');

export function isExplicitAuthCompletion(message: string): boolean {
  const text = personsWords(message);
  if (!text || (text.length <= 32 && /^see the attached files\.?$/i.test(text))) return false;
  const matched =
    (text.length <= 160 && EXPLICIT_AUTH_COMPLETION_FULL_RE.test(text)) ||
    EXPLICIT_AUTH_COMPLETION_PREFIX_RE.test(text.length > 120 ? text.slice(0, 120) : text) ||
    (EXPLICIT_AUTH_BODY_PREFILTER_RE.test(text) && EXPLICIT_AUTH_COMPLETION_BODY_RE.test(text));
  if (!matched) return false;
  return !isAuthFollowUp(text);
}

const LEADING_QUESTION_RE =
  /^(?:how|when|where|which|what|why|who|is|are|does|did|(?:can|could|would|will|should)\s+(?:you|we|i|they|it)|do\s+(?:you|we|i|they))\b/i;

const NON_ANSWER_LEAD_IN_RE =
  /^(?:(?:quick|one|just\s+a|small|short|follow[- ]?up|clarifying|read[- ]?only|side|unrelated|dumb|silly|tiny|brief)\s+(?:question|thing|note|check|thought|clarification|ask|query|point|favor|favour)|read[- ]?only\b|no\s+(?:decision|choice|answer|idea|clue|update|news|rush|worries|hurry|thanks|action|change|changes)\b|(?:more|additional|extra|some)\s+(?:context|info(?:rmation)?|details?|background|clarity)\b|(?:need|want)\s+(?:more\s+|some\s+|additional\s+|extra\s+)?(?:context|info(?:rmation)?|details?|background|time|clarity|help)\b|(?:please\s+)?(?:wait|hold|defer|pause|skip|park|explain|clarify|summarize|compare|describe|show\s+(?:me|us)|tell\s+(?:me|us)|advise|check)\b|context|background|fyi|btw|by\s+the\s+way|sorry|excuse\s+me|pardon|hmm+|uh+|um+|well|so|actually|hang\s+on|one\s+(?:sec|second|min|minute|moment)|give\s+me\b|first\b|never\s+mind|interesting|makes\s+sense|fair\s+enough|good\s+point|good\s+question|not\s+(?:sure|yet|now|ready|decided)|unsure|undecided|uncertain|unclear|hesitant|maybe|perhaps|tbd|pending|status|update|updates|checking\s+in|still\s+(?:no\b|unsure\b|unclear\b|checking|looking|waiting|thinking|deciding|broken|failing|blocked)|just\s+checking|before\s+(?:i|we|you)\s+\w+|let\s+me\s+\w+|i\s+(?:am|was|have|had|need|want|don['’]?t|can['’]?t|will|would|might|still)\b|we\s+(?:are|were|have|had|need|want|don['’]?t|can['’]?t|will|would|might|still)\b|it\s+(?:is|was|looks|seems|says|failed|broke|keeps|won['’]?t|doesn['’]?t)\b|this\s+(?:is|was|looks|seems)\b|that\s+(?:is|was|looks|seems)\b)/i;

const READ_ONLY_WORD_RE = /read[- ]?only/i;

const READ_ONLY_DEFERRAL_RE =
  /\bread[- ]?only\s+(?:question|query|check|request|inquiry|clarification|follow[- ]?up|discussion|exploration|chat)\b|\b(?:this|that|it)(?:['’]?s|\s+is)\s+(?:a\s+)?(?:strictly\s+|purely\s+|just\s+)?read[- ]?only\b(?!\s+(?:role|access|permissions?|scope|token|key|account|user|profile|replica|db|database|view|endpoint|mount|policy|tier|credentials?|grant|option|choice)\b)|(?:^|[.!?;]\s+)(?:(?:just|strictly|purely)\s+)?read[- ]?only(?:\s+(?:for\s+now|please|only)\b|\s*[.:;—–-]\s*(?=(?:explain|summarize|compare|describe|outline|list|walk|show|tell|check|clarify|what|how|why|which|who|where|when|can|could|would|do|does|is|are|don['’]?t|do\s+not|no\s+changes?|just\b|please\b)))|\b(?:keep\s+(?:this|that|it)|stay)\s+read[- ]?only\b/i;

function hasReadOnlyDeferral(text: string): boolean {
  return READ_ONLY_WORD_RE.test(text) && READ_ONLY_DEFERRAL_RE.test(text);
}

const EXPLICIT_YES_NO_OR_ACTION_OPENER_RE =
  /^(?:(?:please\s+)?(?:yes|yep|yeah|no(?=$|[.,!]\s*(?:$|(?:don['’]?t|do\s+not|skip|cancel|drop|reject|keep|leave|stop)\b))|approved?|go\s+ahead(?!\s+and\s+(?:wait|hold|pause|defer|skip|stop)\b)|proceed|done|confirmed?|agreed|lgtm|do\s+(?:it|this|that)|ship\s+(?:it|this|that)|send\s+(?:it|this|that)|merge\s+(?:it|this|that)|deploy\s+(?:it|this|that)|cancel\s+(?:it|this|that)|skip\s+(?:it|this|that))(?:[,.\s!]+(?:please\s+)?(?:do\s+(?:it|this|that)|go\s+ahead|proceed|send\s+(?:it|this|that)|merge\s+(?:it|this|that)|deploy\s+(?:it|this|that)|ship\s+(?:it|this|that)|cancel\s+(?:it|this|that)|thanks|thank\s+you))*|(?:yes|yep|yeah),\s+(?:please\s+)?(?:do|go|use|pick|choose|select|merge|deploy|send|approve|proceed|ship|publish|release|run|enable|disable|keep|cancel|skip|drop|delete)\b|(?:no|nope),\s+(?:please\s+)?(?:don['’]?t|do\s+not|skip|cancel|drop|reject|keep|leave|stop)\b)$/i;

const EXPLICIT_CONCRETE_OPTION_PICK_RE =
  /^(?:the\s+)?(?:(?:option|choice|plan|variant|path|route|branch|item|tier|approach)\s+[a-z0-9#_-]+|(?:first|second|third|fourth|1st|2nd|3rd|left|right|top|bottom|last|default)(?:\s+(?:one|option|choice|plan|branch))?|[a-d]|[1-9]|#[1-9]\d*|blue|red|green|amber|yellow|orange|purple|black|white|gr[ae]y|dark|light|staging|prod|production|dev|local|main|master|postgres(?:ql)?|mysql|sqlite|redis|slack|email|whatsapp|copper|paper|pearl|(?:[$€£¥]\s*)?\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|b|%|usd|eur|gbp|pkr|ms|s|secs?|mins?|hrs?|h|d|days?|weeks?|months?|gb|mb|kb|tb|px|rem|em|x|\/[a-z]+))?|(?=[a-z0-9_./#$%-]*[\d/_#$%-])[a-z0-9][a-z0-9_./#$%-]{1,40})$/i;

function isExplicitConcreteDecisionSentence(
  sentence: string,
  skipDeferralCheck = false,
  hints?: {
    wholeHasReadOnly?: boolean;
    wholeHasDeferral?: boolean;
    wholeHasDeferredClause?: boolean;
    wholeHasConcreteAction?: boolean;
  }
): boolean {
  if (/[?？]/.test(sentence)) return false;
  if (LEADING_QUESTION_RE.test(sentence)) return false;
  if ((hints?.wholeHasReadOnly ?? true) && hasReadOnlyDeferral(sentence)) return false;
  const mayHaveDeferral = (hints?.wholeHasDeferral ?? true) || sentence.length <= 48;
  const hasDeferralCue = mayHaveDeferral && hasDecisionDeferralCue(sentence);
  if (skipDeferralCheck) {
    if (hasDeferralCue) return false;
  } else if (hasDeferralCue && evaluateDecisionDeferralUnquoted(sentence).deferred) {
    return false;
  }
  const withoutDeferred =
    hints?.wholeHasDeferredClause === false ? sentence : stripDeferredClauses(sentence);
  const effective = hasDeferralCue ? stripDeferralPhraseClauses(withoutDeferred) : withoutDeferred;
  if ((hints?.wholeHasConcreteAction ?? true) || /^\d+\s*:/.test(effective)) {
    if (CONCRETE_DECISION_ACTION_RE.test(effective)) return true;
  }
  const cleaned = effective.replace(/^[\s.,;:!?*_`'"“‘()\[\]-]+|(?<![\s.,;:!?*_`'"“‘()\[\]-])[\s.,;:!?*_`'"“‘()\[\]-]+$/g, '').trim();
  if (!cleaned || !/[a-z0-9]/i.test(cleaned)) return false;
  const cleanedChoice = /(?:for\s+now|to\s+start|for\s+today)$/i.test(cleaned)
    ? cleaned.replace(/(?<!\s)\s+(?:for\s+now|to\s+start|for\s+today)$/i, '').trim()
    : '';
  const looksConcreteChoice =
    EXPLICIT_YES_NO_OR_ACTION_OPENER_RE.test(cleaned) ||
    EXPLICIT_CONCRETE_OPTION_PICK_RE.test(cleaned) ||
    (cleanedChoice.length > 0 && EXPLICIT_CONCRETE_OPTION_PICK_RE.test(cleanedChoice));
  if (!looksConcreteChoice) return false;
  if (
    isHousekeepingText(cleaned) ||
    BARE_ACK_OR_RESUME_RE.test(cleaned) ||
    NON_ANSWER_LEAD_IN_RE.test(cleaned) ||
    /^read[- ]?only$/i.test(cleaned)
  ) {
    return false;
  }
  return true;
}

function hasDeclarativeConcreteDecision(
  text: string,
  precomputed?: { unquoted: string; wholeHasDeferral: boolean }
): boolean {
  const unquoted = precomputed ? precomputed.unquoted : stripReportedSpeech(text);
  const wholeHasReadOnly = READ_ONLY_WORD_RE.test(unquoted);
  const wholeHasDeferral = precomputed
    ? precomputed.wholeHasDeferral
    : hasDecisionDeferralCue(unquoted);
  const wholeHasDeferredClause = hasDeferredClause(unquoted);
  const wholeHasConcreteAction = CONCRETE_DECISION_ACTION_RE.test(unquoted);
  const hints = {
    wholeHasReadOnly,
    wholeHasDeferral,
    wholeHasDeferredClause,
    wholeHasConcreteAction,
  };
  const sentences = unquoted
    .split(/(?<=[.!?;]["'”’)\]]{0,20})\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length > 8) {
    const seen = new Set<string>();
    for (const sentence of sentences) {
      if (seen.has(sentence)) continue;
      seen.add(sentence);
      if (isExplicitConcreteDecisionSentence(sentence, false, hints)) return true;
    }
    return false;
  }
  return sentences.some((sentence) => isExplicitConcreteDecisionSentence(sentence, false, hints));
}

const STATUS_OR_PROGRESS_PROMPT_RE =
  /\b(?:any\s+updates?|(?:status|progress)\s+(?:update|report)|(?:give|send|share|provide|drop)\s+(?:me|us)\s+(?:a\s+|an\s+|the\s+|your\s+)?(?:quick\s+|brief\s+|short\s+|current\s+|latest\s+)?(?:(?:status|progress)\s+)?(?:updates?|eta|estimate|summary|recap|status)|(?:share|provide)\s+(?:an?\s+|the\s+|your\s+)?eta|(?:tell|let)\s+(?:me|us)\s+(?:know\s+)?(?:how\s+(?:long|much\s+longer|far)\b|what(?:['’]?s|\s+is)\s+(?:left|remaining|done|happening|going\s+on)\b|where\s+(?:things|we|it|this)\s+stands?\b|(?:if|whether)\s+we(?:['’]re|\s+are)\s+(?:still\s+)?on\s+track\b|(?:the\s+|your\s+)?(?:current\s+)?(?:status|progress|eta)\b|what\s+you(?:['’]ve|\s+have)?\s+(?:done|completed|finished|accomplished|worked\s+on)(?:\s+so\s+far)?\b)|(?:want|need|would\s+like)\s+to\s+know\s+(?:if|whether|how\s+(?:long|much\s+longer|far)|when|where\s+(?:things|we)\s+stand)\b|(?:are\s+we|if\s+we(?:['’]re|\s+are)|whether\s+we(?:['’]re|\s+are))\s+(?:still\s+)?on\s+track\b|(?:summarize|summarise|recap)\s+(?:what\s+you(?:['’]ve|\s+have)?\s+(?:done|completed|finished|accomplished|worked\s+on)(?:\s+so\s+far)?|(?:the\s+|your\s+)?(?:current\s+)?(?:progress|status)(?:\s+so\s+far)?)|(?:report|outline)\s+(?:(?:on\s+)?(?:the|your)\s+)?(?:current\s+)?(?:progress|status|work\s+so\s+far)|brief\s+(?:me|us)|update\s+(?:me|us)(?:\s+on\s+(?:the\s+|your\s+)?(?:status|progress|eta|this|that|it))?(?=[.!?,;\s]*$|\s+(?:when|on|about|please|now|asap)\b)|where\s+(?:things|we)\s+stand)\b/i;

/** Asks for something before there is an answer: "Explain why we need it.", "Details, please.", "I have a question." */
const ASKS_FIRST_RE = new RegExp(
  String.raw`(?:^|[.!;,:—–]\s+)(?:(?:please|just|first|so|ok(?:ay)?|sure|thanks|hi|hey|hello|well|but|and)[,.!\s]+){0,4}(?:` +
    [
      String.raw`explain\b(?![^.!?;]*\bin\s+(?:the|a|an|our|your|its)\s)`,
      String.raw`compare\b`,
      String.raw`walk\s+(?:me|us)\s+through\b`,
      String.raw`(?:show|send)\s+(?:me|us)\b`,
      String.raw`tell\s+(?:me|us)\s+(?:more|why|what|which|about)\b`,
      String.raw`(?:i|we)(?:['’]?d|\s+would)?\s+(?:want|need|like)\s+to\s+(?:understand|know|see|hear)\b`,
      String.raw`(?:info(?:rmation)?|details?|context|background)[,\s]+please\b`,
      String.raw`(?:(?:i|we)\s+(?:(?:still|also|just)\s+)?(?:have|had|got)\s+)?(?:(?:an?|one|two|three|some|another|few|more|other|quick|small|short|last)\s+){0,4}questions?\b(?!\s*#?\d)`,
      String.raw`(?:quick\s+)?status\s+check\b(?=[.!?,;\s]*$|\s+please\b)`,
      String.raw`before\s+(?:approving|deciding|merging|deploying|shipping|sending)\b`,
    ].join('|') +
    String.raw`)|\bplease\s+(?:check|send\s+(?:me|us))\b|\b(?:i|we)\s+(?:still\s+|also\s+)?(?:need|want)\b[^.!?;]{0,30}\blinks?\b`,
  'i'
);

/**
 * Questions, clarifications, status pings, or explicit keep-open directives that apply to any
 * card kind (including ordinary decision cards) without blocking legitimate answers like
 * "Use Postgres instead of MySQL", "Don't deploy, merge only", "Use the read-only role.",
 * "Use PostgreSQL. What else do you need?", or "Use PostgreSQL. Any update on the rest?".
 */
export function isGeneralFollowUp(message: string): boolean {
  const text = personsWords(message);
  if (text.length <= 20 && /^(?:status|updates?)[.!]*$/i.test(text)) return true;
  if (
    /\b(?:clarif(?:y|ication)|without approval|still broken|(?:do not|don['’]?t) mark)\b/i.test(
      text
    ) ||
    hasReadOnlyDeferral(text)
  ) {
    return true;
  }
  const unquoted = stripReportedSpeech(text);
  // Any "Not now. Do not act on this yet." line keeps at least one question open on the card, also with the day in it.
  if (/\bnot\s+now(?:,\s+i\s+come\s+back\s+to\s+this\s+on\s+[\w ]{5,40})?\.\s+do\s+not\s+act\s+on\s+this\s+yet\b/i.test(unquoted)) return true;
  const deferral = evaluateDecisionDeferralUnquoted(unquoted);
  if (deferral.deferred) return true;
  const hasQuestionOrStatusPrompt =
    /[?？]/.test(text) || LEADING_QUESTION_RE.test(text) || STATUS_OR_PROGRESS_PROMPT_RE.test(text) || ASKS_FIRST_RE.test(text);
  if (hasQuestionOrStatusPrompt) {
    return !hasDeclarativeConcreteDecision(text, {
      unquoted,
      wholeHasDeferral: deferral.hasDeferralCue,
    });
  }
  return false;
}

export function isAuthFollowUp(message: string): boolean {
  const text = personsWords(message);
  if (isGeneralFollowUp(text)) return true;
  if (NEGATIVE_OR_UNRESOLVED_AUTH_RE.test(text)) return true;
  if (/\b(?:expir(?:ed|ing)|timed? out|no longer works?|does(?:n't| not) work)\b/i.test(text)) return true;
  const asksForLink = /\b(?:new|latest|updated|fresh|another|replacement|refresh(?:ed)?|renew|regenerate|resend|reissue|re-send|send|share|generate|retry)\b/i;
  return asksForLink.test(text) && /\b(?:links?|urls?|codes?|sign[ -]?in|log[ -]?in)\b/i.test(text);
}

const AGENT_STILL_NEEDS_AUTH_RE =
  /\b(?:still\s+(?:needs?|waiting\s+(?:for|on)|requires?|blocked\s+on|pending)|please\s+(?:sign[- ]?in|log[- ]?in|re-?auth(?:enticate)?|approve|grant|complete\s+(?:the\s+)?(?:sign[- ]?in|log[- ]?in|auth|grant))|waiting\s+(?:for|on)\s+(?:you\s+to\s+|your\s+)?(?:[\w-]+\s+){0,3}(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|re-?auth|approval)|blocked\s+until\s+(?:you(?:['’]?(?:re|ve)|\s+(?:are|have))?\s+)?(?:[\w-]+\s+){0,3}(?:sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|re-?auth(?:ed|enticated?)?|approv(?:e|ed)|grant(?:ed)?|auth(?:orized|enticated))|(?:cannot|can['’]?t|unable\s+to)\s+(?:continue|proceed|deploy|run|access|connect|fetch)\s+(?:until|without)\s+(?:you(?:['’]?(?:re|ve)|\s+(?:are|have))?\s+)?(?:[\w-]+\s+){0,3}(?:sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|re-?auth(?:ed|enticated?)?|approv(?:e|ed)|grant(?:ed)?|auth)|(?:once|after|when)\s+you\s+(?:(?:are|have)\s+(?:sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|re-?auth(?:ed|enticated?)?|approv(?:e|ed)|grant(?:ed)?)|sign[- ]?in|log[- ]?in|re-?auth(?:enticate)?|approve|complete\s+(?:the\s+)?(?:sign[- ]?in|log[- ]?in))|(?:once|after|when)\s+you['’](?:re|ve)\s+(?:signed[- ]?in|logged[- ]?in|re-?auth(?:ed|enticated)|approved|granted)|(?:session|token|login|sign[- ]?in|sso|oauth|auth(?:entication)?|credentials?)\s+(?:has\s+|is\s+)?expired\b|(?:sign[- ]?in|log[- ]?in)\s+again\b|you(?:['’]?re|\s+are)\s+not\s+(?:yet\s+)?(?:signed[- ]?in|logged[- ]?in|authenticated|authorized)\b|(?:needs?|requires?|awaiting|pending|blocked\s+on)\s+(?:you\s+to\s+|your\s+|operator\s+)?(?:[\w-]+\s+){0,3}(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|device\s+code|re-?auth|credentials?)|(?:complete|finish)\s+(?:the\s+|your\s+)?(?:aws\s+|sso\s+|oauth\s+)?(?:sign[- ]?in|log[- ]?in|re-?auth(?:entication)?|grant))\b|\b(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|device\s+code)\b[^.\n]{0,35}\b(?:(?:is|was|has|did)\s+not|(?:isn['’]?t|wasn['’]?t|hasn['’]?t|didn['’]?t)|not)\s+(?:yet\s+)?(?:been\s+)?(?:complete(?:d)?|done|finished|granted|confirmed|verified|active|live|working|succeeded|successful|restored|established|connected)\b|(?<!\bno\s+)(?<!\bno\s+[a-z0-9_-]+\s+)\b(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|device\s+code)\b(?![^.\n]{0,35}\b(?:no\s+longer|not\s+(?:needed|required))\b)[^.\n]{0,35}\bstill\s+(?:needed|required|pending|missing|open|waiting)\b|(?<!\bno\s+)(?<!\bno\s+[a-z0-9_-]+\s+)\b(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|device\s+code)\b(?![^.,;\n]{0,25}\b(?:no\s+longer|not\s+(?:needed|required))\b)[^.,;\n]{0,25}\b(?:(?:is|remains?)\s+)?(?:needed|required|pending|waiting)\b/i;

const ASSISTANT_AUTH_CONFIRMED_RE =
  /\b(?:(?:login|sign[- ]?in|auth(?:entication|orization)?|sso|oauth|grants?|access|session|token|connection|connector)\s+(?:(?:for|to|into|on|in)\s+(?:the\s+|your\s+|this\s+|my\s+|our\s+)?(?:(?!not\b|never\b|still\b|pending\b|needed\b|required\b|expired\b|failed\b|failing\b|waiting\b|blocked\b)[\w./-]+\s+){1,5})?(?:(?:is|are|was|were)\s+|(?:has|have)\s+(?:been\s+)?)?(?:still\s+)?(?:complete(?:d)?|done|verified|confirmed|active|live|working|ready|granted|approved|renewed|restored|succeeded|successful|established|connected|used|filed)|(?:verified|confirmed|completed|restored|established|renewed)\s+(?:the\s+|your\s+|this\s+)?(?:[\w-]+\s+){0,3}(?:login|sign[- ]?in|auth(?:entication|orization)?|sso|oauth|grants?|access|session|connection|connector)|(?:you(?:['’]re|\s+are)\s+|successfully\s+)(?:signed|logged)\s+in\b|(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grants?|card)\s+(?:(?:for|to|into|on|in)\s+(?:the\s+|your\s+|this\s+|my\s+|our\s+)?(?:(?!not\b|never\b|still\b|pending\b|needed\b|required\b|expired\b|failed\b|failing\b|waiting\b|blocked\b)[\w./-]+\s+){1,5})?(?:(?:is|are)\s+)?no\s+longer\s+(?:needed|required)|no\s+(?:[\w-]+\s+){0,2}(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grants?|card)\s+(?:is\s+)?(?:needed|required))\b/i;

const COUNT_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const COLLECTIVE_PLURAL_NOUNS =
  String.raw`(?:asks|items|connectors|accounts|services|labels|logins|sign[- ]?ins|grants|decisions|tasks|options|deployments|deploys|changes|requests|cards|environments|envs|targets|jobs|releases|builds|branches|patches|updates|prs|pull\s+requests)`;

const ASK_PLURAL_NOUNS =
  String.raw`(?:asks?|items?|connectors?|accounts?|services?|labels?|logins?|sign[- ]?ins?|grants?|decisions?|tasks?|options?|deployments?|deploys?|changes?|requests?|cards?|environments?|envs?|targets?|jobs?|releases?|builds?|branches?|patches?|updates?|prs?|pull\s+requests?)`;

const MULTI_ASK_EXPLICIT_BOTH_RE = new RegExp(
  String.raw`\bboth(?:\s+of\s+(?:them|these|those)|\s+(?:(?:the|these|those|my|our)\s+)?${ASK_PLURAL_NOUNS}\b)`,
  'i'
);

const MULTI_ASK_BARE_BOTH_RE =
  /\bboth(?=$|[.,!?;:\s]+(?:$|and\b|or\b|now\b|here\b|too\b|as\s+well\b|already\b|thanks\b|thank\s+you\b|please\b|are\b|were\b|have\b|had\b|will\b|should\b|can\b|worked\b|done\b|ready\b|complete(?:d)?\b|verified\b|confirmed\b|signed\b|logged\b|approved\b|granted\b|for\b|to\b|in\b|on\b|with\b|at\b|by\b|from\b))/i;

const ALL_COUNT_WORD = String.raw`(?:two|three|four|five|six|seven|eight|nine|ten|\d+)`;

const MULTI_ASK_EXPLICIT_ALL_RE = new RegExp(
  String.raw`\ball\s+(?:of\s+(?:them|these|those)|(?:(?:the|these|those|my|our)\s+)?(?:(${ALL_COUNT_WORD})(?:\s+(?:other\s+)?(?:${ASK_PLURAL_NOUNS}|pending|open)\b|(?=$|[.,!?;:\s]+(?:$|except\b|but\b|of\b|are\b|were\b|have\b|done\b|now\b|please\b|thanks\b)))|(?:other\s+)?(?:${ASK_PLURAL_NOUNS}|pending|open)\b))`,
  'i'
);

const MULTI_ASK_BARE_ALL_RE =
  /\b(?:for|to|on|with|in|approved|completed|finished|did)\s+all(?=$|[.,!?\s]+(?:of\s+(?:them|these|those)|$))/i;

const COLLECTIVE_DEFINITE_NOUN_CORE = String.raw`(?:the|these|those|my|our)\s+(?:(?:${ALL_COUNT_WORD})\s+)?(?:(?:other|pending|open)\s+)?${COLLECTIVE_PLURAL_NOUNS}`;

const ALL_QUANTIFIER_CORE_NC = String.raw`(?:all(?:\s+of\s+(?:them|these|those)|\s+(?:(?:the|these|those|my|our)\s+)?(?:${ALL_COUNT_WORD}(?:\s+(?:other\s+)?${ASK_PLURAL_NOUNS})?|(?:other\s+)?${ASK_PLURAL_NOUNS}))?|everything|${COLLECTIVE_DEFINITE_NOUN_CORE})`;

const ALL_QUANTIFIER_COUNT_RE = new RegExp(
  String.raw`\b(?:all\s+(?:(?:the|these|those|my|our)\s+)?(${ALL_COUNT_WORD})(?!-)\b|(?:the|these|those|my|our)\s+(${ALL_COUNT_WORD})(?!-)\s+(?:(?:other|pending|open)\s+)?${COLLECTIVE_PLURAL_NOUNS}\b)`,
  'i'
);

const ALL_QUANTIFIER_TAIL_RE = new RegExp(
  String.raw`\b${ALL_QUANTIFIER_CORE_NC}\s*$`,
  'i'
);

const ALL_QUANTIFIER_ANYWHERE_RE = new RegExp(
  String.raw`\b${ALL_QUANTIFIER_CORE_NC}\b`,
  'i'
);

const ALL_EXCEPT_CLAUSE_RE = new RegExp(
  String.raw`^(.*?\b${ALL_QUANTIFIER_CORE_NC}\b(?:\s+[^.!?;,]{1,40}?)?)\s*,?\s+(?:except(?:\s+for)?|apart\s+from|other\s+than|aside\s+from|excluding|besides)\s+(.+)$|^(.*?\b${ALL_QUANTIFIER_CORE_NC}\b(?:\s+[^.!?;,]{1,40}?)?)\s*,?\s+but\s+not\s+(.+)$|^(.*?\b${ALL_QUANTIFIER_CORE_NC}\b)\s+but\s+(.+)$`,
  'i'
);

function matchesPluralAllQuantifier(
  clauseText: string,
  cycleAskCount: number,
  eligibleOpenAskCount: number,
  hasMatchedKeys: boolean
): boolean {
  // Scope "both" strictly to 2-ask threads and reject unrelated nouns (e.g. "both test dashboards").
  if (cycleAskCount === 2 && eligibleOpenAskCount === 2) {
    if (MULTI_ASK_EXPLICIT_BOTH_RE.test(clauseText)) return true;
    if (!hasMatchedKeys && MULTI_ASK_BARE_BOTH_RE.test(clauseText)) return true;
  }
  const allMatch = clauseText.match(MULTI_ASK_EXPLICIT_ALL_RE);
  if (allMatch) {
    const rawCount = allMatch[1]?.toLowerCase();
    if (!rawCount) return true;
    const count = COUNT_WORDS[rawCount] ?? Number.parseInt(rawCount, 10);
    if (Number.isFinite(count) && (count === cycleAskCount || count === eligibleOpenAskCount)) {
      return true;
    }
  }
  if (!hasMatchedKeys && MULTI_ASK_BARE_ALL_RE.test(clauseText)) {
    return true;
  }
  return false;
}

const MULTI_ASK_CLARIFICATION_RE =
  /^(?:status|updates?)\s+(?:on|for|about)\b|\b(?:(?:please\s+)?(?:explain|clarify|tell\s+me\s+(?:more|about)|walk\s+me\s+through|what\s+happens|how\s+does|can\s+you\s+(?:explain|clarify|check|send|resend|share)|could\s+you\s+(?:explain|clarify|check|send|resend|share))|still\s+waiting|waiting\s+(?:on|for))\b/i;

const PURE_ACK_WORD_PATTERN =
  String.raw`(?:ok(?:ay)?|k|got\s+it|understood|noted|thanks|thank\s+you(?:\s+(?:very\s+|so\s+)much)?|ty|thx|cool|sure|alright|roger|ack|cheers|appreciate\s+it|great|nice|awesome|sounds\s+good)`;

const BARE_ACK_OR_RESUME_RE = new RegExp(
  String.raw`^(?:${PURE_ACK_WORD_PATTERN}(?:[,.\s!]+(?:${PURE_ACK_WORD_PATTERN}|for\s+(?:the\s+|sending\s+(?:the\s+)?)?(?:link|url|code|info|update|heads\s+up|note)))*|resume|continue|proceed|go\s+ahead|ping|hello|hi|hey)[.!\s]*$`,
  'i'
);

const ASK_TOPIC_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'these', 'those', 'your', 'you', 'our',
  'their', 'his', 'her', 'its', 'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'not', 'nor',
  'but', 'then', 'than', 'into', 'onto', 'over', 'under', 'about', 'after', 'before', 'until',
  'till', 'while', 'when', 'where', 'which', 'what', 'who', 'whom', 'why', 'how', 'all', 'any',
  'both', 'each', 'more', 'most', 'other', 'some', 'such', 'only', 'very', 'also', 'just',
  'now', 'here', 'there', 'still', 'yet', 'again', 'already', 'please', 'kindly', 'thanks',
  'thank', 'okay', 'yes', 'none', 'nothing', 'wait', 'waiting', 'need', 'needs', 'needed',
  'operator', 'default', 'task', 'item', 'items', 'option', 'options', 'choice', 'choose',
  'pick', 'select', 'use', 'using', 'decide', 'decision', 'confirm', 'confirmed', 'approve',
  'approved', 'grant', 'granted', 'access', 'sign', 'signed', 'signin', 'log', 'logged',
  'login', 'auth', 'authenticate', 'authenticated', 'reauth', 'connector', 'connection',
  'account', 'session', 'token', 'link', 'url', 'code', 'resume', 'continue', 'proceed',
  'complete', 'completed', 'finish', 'finished', 'done', 'ready', 'working', 'verified',
  'verify', 'check', 'checking', 'update', 'updated', 'label', 'step', 'action', 'request',
  'pending', 'blocked', 'required', 'status', 'fresh', 'new', 'another', 'want', 'wants',
  'like', 'make', 'get', 'put', 'set', 'run', 'start', 'stop', 'keep', 'let', 'try', 'see',
  'look', 'show', 'tell', 'ask', 'give', 'take', 'send', 'sent', 'reply', 'message', 'thread',
  'file', 'files', 'http', 'https', 'www', 'com', 'org', 'net', 'example', 'invalid',
]);

const SHORT_KEEP_TOKENS = new Set(['db', 'pr', 'ci', 'qa', 'ui', 's3']);

const LONG_HOUSEKEEPING_PREFIX_RE =
  /^(?:sent\s+message\s+to\s+|revise\s+the\s+draft\s+for\s+|go\s+with\s+your\s+default:)/i;

/** A question about how the whole thing stands, so the DONE that answers it speaks of the whole. */
const HOW_THINGS_STAND_RE =
  /^(?:(?:status|updates?|eta|any\s+updates?(?:\s+on\s+(?:this|that|it))?|update\s+and\s+eta|status\s+update|update\s+me(?:\s+on(?:\s+the)?\s+status)?|are\s+you\s+done|anything\s+blocked(?:\s+on\s+me)?|what\s+do\s+you\s+need(?:\s+from\s+me)?|what(?:['’]?s|\s+is)\s+left|what(?:['’]?s|\s+is)\s+(?:the\s+)?(?:current\s+)?status|how(?:['’]?s|\s+is)\s+(?:it|this|that)\s+going|where\s+are\s+we(?:\s+on\s+this)?)[.!?]*|all\s+done\s*!*\?[?!]*)$/i;

function isPureStatusOrLaneHousekeeping(txt: string): boolean {
  const trimmedRaw = txt.trim();
  if (!trimmedRaw) return false;
  if (trimmedRaw.length > 240) {
    if (!LONG_HOUSEKEEPING_PREFIX_RE.test(trimmedRaw)) return false;
    if (/^sent\s+message\s+to\s+/i.test(trimmedRaw)) {
      return trimmedRaw.endsWith('.') && trimmedRaw.length > 'Sent message to .'.length;
    }
    return true;
  }
  const trimmed = /\s{2,}|[\r\n\t]/.test(trimmedRaw) ? trimmedRaw.replace(/\s+/g, ' ') : trimmedRaw;
  return (
    HOW_THINGS_STAND_RE.test(trimmed) ||
    /^(?:(?:ping|checking\s+in|are\s+you\s+there)[.!?]*|hello[?!.,\s]*(?:are\s+you\s+there[.!?]*)?)$/i.test(trimmed) ||
    /^(?:use\s+|switch(?:\s+to)?\s+)?(?:min|max)\s+lane[.!]*$/i.test(trimmed) ||
    /^Sent message to .+\.$/i.test(trimmed) ||
    /^Revise the draft for /i.test(trimmed) ||
    /^Go with your default:/i.test(trimmed) ||
    /^Confirmed sent\.$/i.test(trimmed)
  );
}

const HOLDS_BACK_RE = /\b(?:without\s+approval|(?:do\s+not|don['’]?t)\s+mark)\b/i;

function isHousekeepingText(txt: string): boolean {
  if (isPureStatusOrLaneHousekeeping(txt)) return true;
  return HOLDS_BACK_RE.test(txt) && HOLDS_BACK_RE.test(personsWords(txt));
}

function stripReplyEnvelope(txt: string): string {
  return txt
    .replace(/\n\nAttached files:\n[\s\S]*$/i, '')
    .replace(/^(?:min|max)\s+lane\s*\n\n/i, '')
    .trim();
}

function isUnresolvedProgressFollowUp(txt: string): boolean {
  // Strip optional lane prefix and server-appended "Attached files:" block before evaluating
  // so file-only inbox replies ("See the attached files.\n\nAttached files:\n- ...") never
  // count as a substantive progress reply that closes an open sign-in card.
  const trimmed = stripReplyEnvelope(txt).replace(/\s+/g, ' ');
  return (
    !trimmed ||
    /^see the attached files\.?$/i.test(trimmed) ||
    isHousekeepingText(trimmed) ||
    isAuthFollowUp(trimmed) ||
    /^(?:ok(?:ay)?|k|got\s+it|understood|noted|thanks|thank\s+you|ty|thx|cool|sure|alright|roger|ack)(?:[,.\s!]+(?:ok(?:ay)?|thanks|thank\s+you|for\s+(?:the\s+|sending\s+(?:the\s+)?)?(?:link|url|code|info|update|heads\s+up|note)))*[.!\s]*$/i.test(
      trimmed
    ) ||
    /^(?:hold(?:\s+on)?|wait(?:\s+a\s+(?:sec(?:ond)?|min(?:ute)?|moment))?|one\s+(?:sec(?:ond)?|min(?:ute)?|moment)|give\s+me\s+a\s+(?:sec(?:ond)?|min(?:ute)?|moment)|just\s+a\s+(?:sec(?:ond)?|min(?:ute)?|moment)|on\s+it|brb)[.!,\s]*$/i.test(
      trimmed
    ) ||
    /\b(?:working\s+on\s+(?:it|this|that|signing|logging)|while\s+i\s+(?:handle|do|sign|log|finish)|hold\s+on\b|hold(?:\s+on)?\s+(?:this|that|it|off)|give\s+me\s+a\s+(?:sec(?:ond)?|min(?:ute)?|moment)|pause\s+(?:this|that|it)|skip\s+(?:this|that|it)\s+for\s+now)\b/i.test(
      trimmed
    )
  );
}

const TWO_LETTER_STOPWORDS = new Set([
  'am', 'an', 'as', 'at', 'be', 'by', 'do', 'go', 'he', 'hi', 'if', 'in', 'is', 'it',
  'me', 'my', 'no', 'of', 'oh', 'ok', 'on', 'or', 're', 'so', 'to', 'up', 'us', 'vs', 'we',
]);

function isKeepTopicToken(tok: string): boolean {
  if (!tok || ASK_TOPIC_STOPWORDS.has(tok)) return false;
  if (/^\d{1,2}$/.test(tok)) return false;
  if (tok.length >= 3) return true;
  if (SHORT_KEEP_TOKENS.has(tok)) return true;
  if (tok.length === 2 && !TWO_LETTER_STOPWORDS.has(tok)) return true;
  return /^(?:[a-z]\d|\d[a-z])$/.test(tok);
}

const LONG_TOKEN_CACHE_MAX = 256;
const longTokenCache = new Map<string, Set<string>>();

function tokenizeTopicText(text: string): Set<string> {
  if (text.length >= 256) {
    const cached = longTokenCache.get(text);
    if (cached) return cached;
  }
  const tokens = new Set<string>();
  const matches = text.toLowerCase().matchAll(/[a-z0-9]+(?:[-_./#][a-z0-9]+)*/g);
  for (const [raw] of matches) {
    if (isKeepTopicToken(raw)) tokens.add(raw);
    if (/[-_./#]/.test(raw)) {
      for (const part of raw.split(/[-_./#]+/)) {
        if (isKeepTopicToken(part)) tokens.add(part);
      }
    }
  }
  if (text.length >= 256) {
    if (longTokenCache.size >= LONG_TOKEN_CACHE_MAX) {
      const oldest = longTokenCache.keys().next().value;
      if (oldest !== undefined) longTokenCache.delete(oldest);
    }
    longTokenCache.set(text, tokens);
  }
  return tokens;
}

function cleanBodyForTokens(bodyText: string): string {
  return stripFencedCodeBlocks(bodyText)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      const plain = line.replace(/^\*\*|\*\*$/g, '').trim();
      if (/^(?:NEEDS YOU|DONE|RUNNING|FAILED)$/.test(plain)) return false;
      if (/^(?:\*\*)?Default(?::\*\*|\*\*:|:)/i.test(line)) return false;
      return true;
    })
    .map((line) => line.replace(/^(?:\*\*)?Needs operator(?::\*\*|\*\*:|:)\s*/i, ''))
    .join('\n');
}

interface DistinctiveAskRule {
  tokens: Set<string>;
  /** Compound phrases belonging to more-specific sibling asks (e.g. "copper east") that must not match the shorter prefix ask ("copper"). */
  excludePhrases: string[];
  /** Precompiled phrase-masking regexes matching `excludePhrases`. */
  excludeRegexes?: RegExp[];
}

interface AskTokenCacheEntry {
  askText: string;
  bodyText: string;
  askOnly: Set<string>;
  full: Set<string> | null;
  cleanedBody: string | null;
}

const askTokenCache = new WeakMap<object, AskTokenCacheEntry>();

function getAskTokenEntry(
  ask: { dedupKey: string; askText: string; bodyText: string }
): AskTokenCacheEntry {
  const existing = askTokenCache.get(ask);
  if (existing && existing.askText === ask.askText && existing.bodyText === ask.bodyText) {
    return existing;
  }
  const entry: AskTokenCacheEntry = {
    askText: ask.askText,
    bodyText: ask.bodyText,
    askOnly: tokenizeTopicText(ask.askText),
    full: null,
    cleanedBody: null,
  };
  askTokenCache.set(ask, entry);
  return entry;
}

function getAskOnlyTokens(
  ask: { dedupKey: string; askText: string; bodyText: string }
): Set<string> {
  return getAskTokenEntry(ask).askOnly;
}

function getAskCleanedBody(
  ask: { dedupKey: string; askText: string; bodyText: string }
): string {
  const entry = getAskTokenEntry(ask);
  if (entry.cleanedBody === null) {
    entry.cleanedBody = cleanBodyForTokens(ask.bodyText);
  }
  return entry.cleanedBody;
}

function getAskFullTokens(
  ask: { dedupKey: string; askText: string; bodyText: string }
): Set<string> {
  const entry = getAskTokenEntry(ask);
  if (entry.full === null) {
    const cleanedBody = getAskCleanedBody(ask);
    entry.full = tokenizeTopicText(`${ask.askText}\n${cleanedBody}`);
  }
  return entry.full;
}

function orderedTopicWords(text: string): string[] {
  return [...text.toLowerCase().matchAll(/[a-z0-9]+(?:[-_./#][a-z0-9]+)*/g)].map((m) => m[0]);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileExcludeRegexes(phrases: readonly string[]): RegExp[] {
  return phrases.map((phrase) => {
    const pattern = phrase
      .split(/\s+/)
      .map(escapeRegExp)
      .join('[\\s-]+');
    return new RegExp(`\\b${pattern}\\b`, 'gi');
  });
}

function adjustTokenFreq(freq: Map<string, number>, tokens: ReadonlySet<string>, delta: 1 | -1): void {
  for (const tok of tokens) {
    const next = (freq.get(tok) ?? 0) + delta;
    if (next <= 0) freq.delete(tok);
    else freq.set(tok, next);
  }
}

class CycleDistinctiveTracker {
  private readonly askOnlyByKey = new Map<string, Set<string>>();
  private readonly askTokenFreq = new Map<string, number>();
  private fullInitialized = false;
  private readonly fullByKey = new Map<string, Set<string>>();
  private readonly fullTokenFreq = new Map<string, number>();
  private dirty = true;
  private cachedMap: Map<string, DistinctiveAskRule> | null = null;

  upsert(ask: { dedupKey: string; askText: string; bodyText: string }): void {
    const prevAskOnly = this.askOnlyByKey.get(ask.dedupKey);
    if (prevAskOnly) adjustTokenFreq(this.askTokenFreq, prevAskOnly, -1);
    const nextAskOnly = getAskOnlyTokens(ask);
    this.askOnlyByKey.set(ask.dedupKey, nextAskOnly);
    adjustTokenFreq(this.askTokenFreq, nextAskOnly, 1);

    if (this.fullInitialized) {
      const prevFull = this.fullByKey.get(ask.dedupKey);
      if (prevFull) adjustTokenFreq(this.fullTokenFreq, prevFull, -1);
      const nextFull = getAskFullTokens(ask);
      this.fullByKey.set(ask.dedupKey, nextFull);
      adjustTokenFreq(this.fullTokenFreq, nextFull, 1);
    }
    this.dirty = true;
  }

  remove(dedupKey: string): void {
    const prevAskOnly = this.askOnlyByKey.get(dedupKey);
    if (prevAskOnly) {
      adjustTokenFreq(this.askTokenFreq, prevAskOnly, -1);
      this.askOnlyByKey.delete(dedupKey);
    }
    if (this.fullInitialized) {
      const prevFull = this.fullByKey.get(dedupKey);
      if (prevFull) {
        adjustTokenFreq(this.fullTokenFreq, prevFull, -1);
        this.fullByKey.delete(dedupKey);
      }
    }
    this.dirty = true;
  }

  reset(): void {
    this.askOnlyByKey.clear();
    this.askTokenFreq.clear();
    this.fullInitialized = false;
    this.fullByKey.clear();
    this.fullTokenFreq.clear();
    this.dirty = true;
    this.cachedMap = null;
  }

  private ensureFull(asks: readonly { dedupKey: string; askText: string; bodyText: string }[]): void {
    if (this.fullInitialized) return;
    this.fullInitialized = true;
    for (const ask of asks) {
      const prevFull = this.fullByKey.get(ask.dedupKey);
      if (prevFull) adjustTokenFreq(this.fullTokenFreq, prevFull, -1);
      const nextFull = getAskFullTokens(ask);
      this.fullByKey.set(ask.dedupKey, nextFull);
      adjustTokenFreq(this.fullTokenFreq, nextFull, 1);
    }
  }

  getMap(
    asks: readonly { dedupKey: string; askText: string; bodyText: string }[]
  ): Map<string, DistinctiveAskRule> {
    if (!this.dirty && this.cachedMap) return this.cachedMap;
    const uniqueDedupKeyCount = this.askOnlyByKey.size;
    const distinctive = new Map<string, DistinctiveAskRule>();
    for (const ask of asks) {
      const mineAsk = this.askOnlyByKey.get(ask.dedupKey) ?? new Set<string>();
      const uniqueAsk = new Set<string>();
      for (const tok of mineAsk) {
        if ((this.askTokenFreq.get(tok) ?? 0) === 1) uniqueAsk.add(tok);
      }
      if (uniqueAsk.size > 0) {
        distinctive.set(ask.dedupKey, { tokens: uniqueAsk, excludePhrases: [] });
        continue;
      }

      this.ensureFull(asks);
      const mineFull = this.fullByKey.get(ask.dedupKey) ?? new Set<string>();
      const uniqueFull = new Set<string>();
      for (const tok of mineFull) {
        if ((this.fullTokenFreq.get(tok) ?? 0) === 1) uniqueFull.add(tok);
      }
      if (uniqueFull.size > 0) {
        distinctive.set(ask.dedupKey, { tokens: uniqueFull, excludePhrases: [] });
        continue;
      }

      const fallbackTokens = new Set<string>();
      const excludePhrases = new Set<string>();
      for (const other of asks) {
        if (other.dedupKey === ask.dedupKey) continue;
        const otherAsk = this.askOnlyByKey.get(other.dedupKey) ?? new Set<string>();
        const isSuperset =
          mineAsk.size > 0 &&
          otherAsk.size > mineAsk.size &&
          [...mineAsk].every((tok) => otherAsk.has(tok));
        if (!isSuperset) continue;
        const extraTokens = new Set([...otherAsk].filter((tok) => !mineAsk.has(tok)));
        const words = orderedTopicWords(`${other.askText}\n${getAskCleanedBody(other)}`);
        for (let i = 0; i + 1 < words.length; i++) {
          const w1 = words[i];
          const w2 = words[i + 1];
          if (mineAsk.has(w1) && extraTokens.has(w2)) {
            fallbackTokens.add(w1);
            excludePhrases.add(`${w1} ${w2}`);
          } else if (extraTokens.has(w1) && mineAsk.has(w2)) {
            fallbackTokens.add(w2);
            excludePhrases.add(`${w1} ${w2}`);
          }
        }
      }
      if (fallbackTokens.size === 0) {
        for (const tok of mineAsk) {
          if ((this.askTokenFreq.get(tok) ?? 0) < uniqueDedupKeyCount) fallbackTokens.add(tok);
        }
      }
      const excludeList = Array.from(excludePhrases);
      distinctive.set(ask.dedupKey, {
        tokens: fallbackTokens,
        excludePhrases: excludeList,
        excludeRegexes: excludeList.length > 0 ? compileExcludeRegexes(excludeList) : undefined,
      });
    }
    this.cachedMap = distinctive;
    this.dirty = false;
    return distinctive;
  }
}

function computeDistinctiveTokens(
  asks: readonly { dedupKey: string; askText: string; bodyText: string }[]
): Map<string, DistinctiveAskRule> {
  const tracker = new CycleDistinctiveTracker();
  for (const ask of asks) tracker.upsert(ask);
  return tracker.getMap(asks);
}

interface TextClause {
  text: string;
  sentenceIdx: number;
  contrastive: boolean;
}

const CLAUSE_SPLIT_PREFILTER_RE =
  /\b(?:but|however|though|although|yet|while|whereas|not|leave|keep|hold(?:ing)?|defer(?:ring)?|paus(?:e|ing)|park(?:ing)?|skip(?:ping)?|wait(?:ing)?|don['’]?t|do\s+not|except|apart\s+from|other\s+than|aside\s+from|excluding|besides|and)\b/i;

const CLAUSE_CANDIDATE_RE =
  /(,\s+|\s+)(but|however|though|although|yet|while|whereas|not|leave|keep|hold(?:ing)?|defer(?:ring)?|paus(?:e|ing)|park(?:ing)?|skip(?:ping)?|wait(?:ing)?|don['’]?t|do\s+not|except(?:\s+for)?|apart\s+from|other\s+than|aside\s+from|excluding|besides|and)\b/gi;

const COMMA_ONLY_CLAUSE_KW_RE =
  /^(?:yet|not|leave|keep|hold(?:ing)?|defer(?:ring)?|paus(?:e|ing)|park(?:ing)?|skip(?:ping)?|wait(?:ing)?|don['’]?t|do\s+not)$/i;

const AND_SPLIT_FOLLOW_RE =
  /^and\s+(?:(?:i|we|you|it|that|this)(?:['’](?:m|re|s|ve|ll|d))?\b|still\b|not\b|don['’]?t\b|do\s+not\b|haven['’]?t\b|hasn['’]?t\b|didn['’]?t\b|can['’]?t\b|cannot\b|won['’]?t\b|hold(?:ing)?\b|defer(?:ring)?\b|paus(?:e|ing)\b|wait(?:ing)?\b|park(?:ing)?\b|skip(?:ping)?\b|leave\b|need\b|please\b|use\b|pick\b|choose\b|go\s+with\b|keep\b|approve\b|merge\b|deploy\b|ship\b|sign(?:ed)?\b|log(?:ged)?\b|what\b|how\b|why\b|can\b|could\b|would\b|should\b|(?:[a-z0-9_-]+\s+){1,2}(?:is|isn['’]?t|are|aren['’]?t|was|wasn['’]?t|has|hasn['’]?t|have|haven['’]?t|still|needs?|failed|broken)\b)/i;

function splitSentenceClauses(sentence: string): string[] {
  if (!CLAUSE_SPLIT_PREFILTER_RE.test(sentence)) return [sentence];
  const parts: string[] = [];
  let lastIdx = 0;
  CLAUSE_CANDIDATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CLAUSE_CANDIDATE_RE.exec(sentence)) !== null) {
    const sep = m[1];
    const kw = m[2];
    const hasComma = sep.includes(',');
    const splitPos = m.index;
    const afterPos = splitPos + sep.length;
    if (!hasComma && COMMA_ONLY_CLAUSE_KW_RE.test(kw)) continue;
    const remainder = sentence.slice(afterPos);
    if (kw.toLowerCase() === 'and' && !AND_SPLIT_FOLLOW_RE.test(remainder)) continue;
    const prefix = sentence.slice(lastIdx, splitPos);
    // Keep "all/everything/the <plural> ... except(?: for)/apart from/other than/but not <target>"
    // and "all/everything/the <plural> but <target>" intact so ALL_EXCEPT_CLAUSE_RE evaluates them.
    if (
      /^(?:except(?:\s+for)?|apart\s+from|other\s+than|aside\s+from|excluding|besides)\b/i.test(remainder) &&
      ALL_QUANTIFIER_ANYWHERE_RE.test(prefix)
    ) {
      continue;
    }
    if (/^but\s+not\b/i.test(remainder) && ALL_QUANTIFIER_ANYWHERE_RE.test(prefix)) {
      continue;
    }
    if (!hasComma && /^but\b/i.test(remainder) && ALL_QUANTIFIER_TAIL_RE.test(prefix)) {
      continue;
    }
    const seg = prefix.trim();
    if (seg) parts.push(seg);
    lastIdx = afterPos;
  }
  const tail = sentence.slice(lastIdx).trim();
  if (tail) parts.push(tail);
  return parts;
}

function splitIntoClauses(text: string): TextClause[] {
  const sentences = text
    .split(/(?<=[.!?;]["'”’)\]]{0,20})\s+|\r?\n+/)
    .map(normalizeSpaces)
    .filter(Boolean);
  const clauses: TextClause[] = [];
  for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
    const parts = splitSentenceClauses(sentences[sIdx]);
    for (const part of parts) {
      clauses.push({
        text: part,
        sentenceIdx: sIdx,
        contrastive: /^(?:but|however|though|although|yet|while|whereas)\b/i.test(part),
      });
    }
  }
  return clauses;
}

const distinctiveAnyTokenReCache = new WeakMap<
  ReadonlyMap<string, DistinctiveAskRule>,
  RegExp | null
>();

function getDistinctiveAnyTokenRe(
  distinctiveMap: ReadonlyMap<string, DistinctiveAskRule>
): RegExp | null {
  if (distinctiveAnyTokenReCache.has(distinctiveMap)) {
    return distinctiveAnyTokenReCache.get(distinctiveMap) ?? null;
  }
  const allTokens: string[] = [];
  for (const rule of distinctiveMap.values()) {
    for (const tok of rule.tokens) {
      allTokens.push(escapeRegExp(tok));
    }
  }
  const compiled =
    allTokens.length > 0
      ? new RegExp(`(?:^|[^a-z0-9])(?:${allTokens.join('|')})(?=$|[^a-z0-9])`, 'i')
      : null;
  distinctiveAnyTokenReCache.set(distinctiveMap, compiled);
  return compiled;
}

function matchCycleAskKeys(clauseText: string, distinctiveMap: ReadonlyMap<string, DistinctiveAskRule>): string[] {
  if (distinctiveMap.size === 0 || !clauseText) return [];
  if (clauseText.length > 160) {
    const anyRe = getDistinctiveAnyTokenRe(distinctiveMap);
    if (!anyRe || !anyRe.test(clauseText)) return [];
  }
  const clauseTokens = tokenizeTopicText(clauseText);
  if (clauseTokens.size === 0) return [];
  const matched: string[] = [];
  for (const [key, rule] of distinctiveMap.entries()) {
    if (rule.tokens.size === 0) continue;
    let effectiveTokens = clauseTokens;
    if (rule.excludePhrases.length > 0) {
      let masked = clauseText.toLowerCase();
      const regexes = rule.excludeRegexes ?? compileExcludeRegexes(rule.excludePhrases);
      for (const re of regexes) {
        re.lastIndex = 0;
        masked = masked.replace(re, ' ');
      }
      effectiveTokens = tokenizeTopicText(masked);
    }
    const [smaller, larger] =
      effectiveTokens.size <= rule.tokens.size
        ? [effectiveTokens, rule.tokens]
        : [rule.tokens, effectiveTokens];
    for (const tok of smaller) {
      if (larger.has(tok)) {
        matched.push(key);
        break;
      }
    }
  }
  return matched;
}

function matchExplicitScopedAskKeys(
  clauseText: string,
  distinctiveMap: ReadonlyMap<string, DistinctiveAskRule>
): string[] {
  const matched = new Set<string>();
  const scopeRe =
    /(?<!\bexcept\s+)\b(?:for|to|into|on|about|regarding)\s+(?:(?:both|all|the|my|our|this|that)\s+){0,2}([a-z0-9][a-z0-9_./#-]{1,40}(?:\s+(?!and\b|or\b|but\b|then\b|until\b|till\b|tomorrow\b|today\b|later\b|now\b|only\b|is\b|are\b|was\b|were\b|has\b|have\b|still\b|not\b|yet\b|please\b)[a-z0-9][a-z0-9_./#-]{1,40}){0,2}(?:\s*(?:,\s*(?:and|&)|,|and|&)\s*(?:the\s+)?[a-z0-9][a-z0-9_./#-]{1,40}(?:\s+(?!and\b|or\b|but\b|then\b|until\b|till\b|tomorrow\b|today\b|later\b|now\b|only\b|is\b|are\b|was\b|were\b|has\b|have\b|still\b|not\b|yet\b|please\b)[a-z0-9][a-z0-9_./#-]{1,40}){0,2})*)/gi;
  let m: RegExpExecArray | null;
  while ((m = scopeRe.exec(clauseText)) !== null) {
    for (const key of matchCycleAskKeys(m[1], distinctiveMap)) {
      matched.add(key);
    }
  }
  return Array.from(matched);
}

function stripLeadingConjunction(clauseText: string): string {
  return clauseText
    .replace(/^(?:and|but|however|though|although|yet|while|whereas|also|plus|so)\s+/i, '')
    .trim();
}

function isAnaphoricClause(clauseText: string): boolean {
  return /\b(?:it|its|it['’]s|that|that['’]s|this|they|them)\b/i.test(clauseText);
}

const CLAUSE_HOLD_OR_DEFER_VERB_RE =
  /^(?:(?:please|just)\s+)?(?:(?:(?:i|we)(?:['’]?ll|\s+(?:will|should|can|need\s+to|want\s+to|am\s+going\s+to|are\s+going\s+to|'m\s+going\s+to|'re\s+going\s+to))|let['’]?s|let\s+us)\s+)?(?:defer(?:ring)?|hold(?:ing)?(?:\s+off(?:\s+on)?|\s+on)?|paus(?:e|ing)|park(?:ing)?|skip(?:ping)?|wait(?:ing)?\s+(?:on|for)|(?:leave|keep)\b[^.!?;]{0,40}\b(?:pending|open|on\s+hold))\b|\b(?:is|are|stays?|remains?)\s+(?:still\s+)?(?:on\s+hold|pending|paused|deferred|undecided)\b|\b(?:put(?:ting)?|placing)\b[^.!?;]{0,30}\bon\s+hold\b/i;

const GENERIC_REMAINDER_REF_RE =
  /\b(?:the\s+)?(?:other|remaining|last|final|second|third|leftover)\s+(?:one|ones|ask|asks|item|items|decision|decisions|option|options)\b|\b(?:(?:for|on|to)\s+)?the\s+(?:other|others|remaining|last|rest)\b|\b(?:everything|anything)\s+else\b|\ball\s+others?\b/i;

const DOMAIN_REMAINDER_REF_RE =
  /\b(?:the\s+)?(?:other|remaining|last|final|second|third|leftover)\s+(label|labels|connector|connectors|account|accounts|task|tasks|deployment|deployments|service|services|pr|prs|branch|branches|env|envs|environment|environments)\b/i;

const REMAINDER_DOMAIN_STEMS: Record<string, string> = {
  label: 'label',
  labels: 'label',
  connector: 'connector',
  connectors: 'connector',
  account: 'account',
  accounts: 'account',
  task: 'task',
  tasks: 'task',
  deployment: 'deploy',
  deployments: 'deploy',
  service: 'service',
  services: 'service',
  pr: 'pr',
  prs: 'pr',
  branch: 'branch',
  branches: 'branch',
  env: 'env',
  envs: 'env',
  environment: 'env',
  environments: 'env',
};

function matchesRemainderRefForAsk(clause: string, askText: string): boolean {
  if (GENERIC_REMAINDER_REF_RE.test(clause)) {
    const leadVerb = clause.match(/^(?:please\s+)?([a-z]+)\b/i)?.[1]?.toLowerCase();
    if (
      leadVerb &&
      SOLE_ASK_GENERIC_ACTION_VERBS.has(leadVerb) &&
      !askText.toLowerCase().includes(leadVerb)
    ) {
      return false;
    }
    return true;
  }
  const domMatch = clause.match(DOMAIN_REMAINDER_REF_RE);
  if (!domMatch) return false;
  const stem = REMAINDER_DOMAIN_STEMS[domMatch[1].toLowerCase()];
  return Boolean(stem && askText.toLowerCase().includes(stem));
}

const SOLE_ASK_GENERIC_ACTION_VERBS = new Set([
  'deploy', 'merge', 'ship', 'release', 'publish', 'push', 'rebase', 'rollback', 'restart',
  'delete', 'remove', 'drop', 'create', 'add', 'build', 'enable', 'disable', 'open', 'close',
  'migrate', 'rotate', 'revoke', 'schedule', 'book', 'write', 'edit', 'fix',
]);

function evaluateMultiAskUserMessage(
  msgText: string,
  eligibleOpenAsks: readonly EvaluatedThreadAsk[],
  cycleAskCount: number,
  distinctiveMap: ReadonlyMap<string, DistinctiveAskRule>
): Set<string> {
  const cleaned = stripReplyEnvelope(msgText);
  const compact = cleaned.replace(/\s+/g, ' ');
  if (
    !compact ||
    /^see the attached files\.?$/i.test(compact) ||
    isHousekeepingText(compact) ||
    BARE_ACK_OR_RESUME_RE.test(compact)
  ) {
    return new Set();
  }

  // Fast O(1) short-circuit for long messages when >= 2 asks are open and the message mentions
  // neither any distinctive ask token nor any plural/collective quantifier — avoids tokenizing or
  // splitting huge 8KB deferrals.
  if (
    cleaned.length > 240 &&
    eligibleOpenAsks.length >= 2 &&
    !/\b(?:all|both|every(?:thing)?|each|either|neither|them|other|remaining|rest)\b/i.test(cleaned) &&
    !ALL_QUANTIFIER_ANYWHERE_RE.test(cleaned) &&
    !(getDistinctiveAnyTokenRe(distinctiveMap)?.test(cleaned) ?? false)
  ) {
    return new Set();
  }

  const hasAnyAuthAsk = eligibleOpenAsks.some((a) => a.isAuthAsk);
  const hasAnyDecisionAsk = eligibleOpenAsks.some((a) => !a.isAuthAsk);
  const authFollowCache = new Map<string, boolean>();
  const authCompCache = new Map<string, boolean>();
  const genFollowCache = new Map<string, boolean>();
  const cachedAuthFollow = (s: string) => {
    let v = authFollowCache.get(s);
    if (v === undefined) {
      v = isAuthFollowUp(s);
      authFollowCache.set(s, v);
    }
    return v;
  };
  const cachedAuthComp = (s: string) => {
    let v = authCompCache.get(s);
    if (v === undefined) {
      v = isExplicitAuthCompletion(s);
      authCompCache.set(s, v);
    }
    return v;
  };
  const cachedGenFollow = (s: string) => {
    let v = genFollowCache.get(s);
    if (v === undefined) {
      v = isGeneralFollowUp(s);
      genFollowCache.set(s, v);
    }
    return v;
  };

  const clauses = splitIntoClauses(cleaned);
  const candidates = new Map<string, number>(); // dedupKey -> sentenceIdx
  const explicitPositiveCandidates = new Set<string>();
  const vetoed = new Set<string>();
  const unscopedAuthNegatives: TextClause[] = [];
  const unscopedDecisionNegatives: TextClause[] = [];
  let hasRemainderAuthVeto = false;
  let hasRemainderDecisionVeto = false;
  const dedupeRepeatedClauses = clauses.length > 24;
  const seenRepeatedClauses = dedupeRepeatedClauses ? new Set<string>() : null;

  for (const cl of clauses) {
    if (seenRepeatedClauses) {
      const clauseSig = `${cl.contrastive ? '1' : '0'}|${cl.text}`;
      if (seenRepeatedClauses.has(clauseSig)) continue;
      seenRepeatedClauses.add(clauseSig);
    }
    const unquoted = stripReportedSpeech(cl.text).trim();
    const unquotedCore = unquoted.replace(/^[\s.,;:!?-]+|(?<![\s.,;:!?-])[\s.,;:!?-]+$/g, '');
    const originalCore = cl.text.replace(/^[\s.,;:!?-]+|(?<![\s.,;:!?-])[\s.,;:!?-]+$/g, '');
    const isPureReportedQuote = unquotedCore !== originalCore && unquotedCore.length === 0;
    if (isPureReportedQuote) {
      continue;
    }

    // Handle "all/everything/the <plural> ... except(?: for) <target>" / "... but not <target>" / "... but <target>".
    const allExceptMatch = unquoted.match(ALL_EXCEPT_CLAUSE_RE);
    if (allExceptMatch) {
      const prefixText = (allExceptMatch[1] ?? allExceptMatch[3] ?? allExceptMatch[5] ?? '').trim();
      const excludedPart = (allExceptMatch[2] ?? allExceptMatch[4] ?? allExceptMatch[6] ?? '').trim();
      const countMatch = prefixText.match(ALL_QUANTIFIER_COUNT_RE);
      const rawCount = (countMatch?.[1] ?? countMatch?.[2])?.toLowerCase();
      const excludedKeys = matchCycleAskKeys(excludedPart, distinctiveMap);
      for (const key of excludedKeys) vetoed.add(key);

      let validCount = true;
      if (rawCount) {
        const count = COUNT_WORDS[rawCount] ?? Number.parseInt(rawCount, 10);
        validCount =
          Number.isFinite(count) && (count === cycleAskCount || count === eligibleOpenAsks.length);
      }

      // If the exclusion names an unknown target or the explicit count does not match the open/cycle count,
      // stay conservative: never close everything or any excluded ask.
      if (excludedKeys.length > 0 && validCount) {
        const excludedSet = new Set(excludedKeys);
        const prefixStripped = stripLeadingConjunction(prefixText);
        const isAuthNegPrefix =
          isAuthFollowUp(prefixText) || (prefixStripped.length > 0 && isAuthFollowUp(prefixStripped));
        const isAuthPosPrefix =
          !isAuthNegPrefix &&
          (isExplicitAuthCompletion(prefixText) ||
            (prefixStripped.length > 0 && isExplicitAuthCompletion(prefixStripped)));
        const isDecisionNegPrefix =
          isGeneralFollowUp(prefixText) ||
          (prefixStripped.length > 0 && isGeneralFollowUp(prefixStripped)) ||
          (MULTI_ASK_CLARIFICATION_RE.test(prefixText) && !CONCRETE_DECISION_ACTION_RE.test(prefixText));
        const isDecisionPosPrefix =
          !isDecisionNegPrefix &&
          prefixStripped.length > 0 &&
          !isHousekeepingText(prefixStripped) &&
          !BARE_ACK_OR_RESUME_RE.test(prefixStripped);

        for (const ask of eligibleOpenAsks) {
          if (excludedSet.has(ask.dedupKey)) continue;
          if (ask.isAuthAsk) {
            if (isAuthNegPrefix) vetoed.add(ask.dedupKey);
            else if (isAuthPosPrefix) {
              candidates.set(ask.dedupKey, cl.sentenceIdx);
              explicitPositiveCandidates.add(ask.dedupKey);
            }
          } else {
            if (isDecisionNegPrefix) vetoed.add(ask.dedupKey);
            else if (isDecisionPosPrefix) {
              candidates.set(ask.dedupKey, cl.sentenceIdx);
              explicitPositiveCandidates.add(ask.dedupKey);
            }
          }
        }
      }
      continue;
    }

    const stripped = stripLeadingConjunction(unquoted);
    const strippedDiffers = stripped.length > 0 && stripped !== unquoted;
    const isExplicitExclusionClause =
      /^(?:not(?:\s+(?:for|to|into|on|about|yet))?\b|except(?:\s+for)?\b|apart\s+from\b|other\s+than\b|aside\s+from\b|excluding\b|besides\b|skip(?:ping)?\b)/i.test(
        stripped
      );
    const isExplicitHoldOrDeferClause = CLAUSE_HOLD_OR_DEFER_VERB_RE.test(stripped);
    const allMatchedCycleKeys = matchCycleAskKeys(unquoted, distinctiveMap);
    const explicitScopedKeys =
      allMatchedCycleKeys.length > 0 ? matchExplicitScopedAskKeys(unquoted, distinctiveMap) : [];
    const positiveMatchedCycleKeys =
      explicitScopedKeys.length > 0 ? explicitScopedKeys : allMatchedCycleKeys;
    const hasPluralAll =
      !isExplicitExclusionClause &&
      matchesPluralAllQuantifier(
        unquoted,
        cycleAskCount,
        eligibleOpenAsks.length,
        positiveMatchedCycleKeys.length > 0
      );

    // If >= 2 asks are open and this clause neither mentions any ask nor uses a plural quantifier,
    // only check whether it can act as a contrastive/anaphoric/same-sentence unscoped veto on an
    // existing candidate — otherwise skip all heavy deferral/auth regexes completely.
    if (
      eligibleOpenAsks.length >= 2 &&
      allMatchedCycleKeys.length === 0 &&
      !hasPluralAll &&
      candidates.size === 0 &&
      !cl.contrastive &&
      !isAnaphoricClause(unquoted)
    ) {
      continue;
    }

    const isAuthNeg = hasAnyAuthAsk
      ? isExplicitExclusionClause ||
        isExplicitHoldOrDeferClause ||
        cachedAuthFollow(unquoted) ||
        (strippedDiffers && cachedAuthFollow(stripped))
      : false;
    const isAuthPos =
      hasAnyAuthAsk &&
      !isAuthNeg &&
      (cachedAuthComp(unquoted) || (strippedDiffers && cachedAuthComp(stripped)));
    const isPureNegativeChoice = hasAnyDecisionAsk
      ? /\b(?:do\s+not|don['’]?t|never|avoid|skip)\s+[a-z]+\b/i.test(unquoted) &&
        !CONCRETE_DECISION_ACTION_RE.test(
          stripDeferralPhraseClauses(stripDeferredClauses(unquoted))
        )
      : false;
    const isDecisionDeferralOrFollowUp = hasAnyDecisionAsk
      ? isExplicitHoldOrDeferClause ||
        isPureNegativeChoice ||
        cachedGenFollow(unquoted) ||
        (strippedDiffers && cachedGenFollow(stripped)) ||
        (MULTI_ASK_CLARIFICATION_RE.test(unquoted) && !CONCRETE_DECISION_ACTION_RE.test(unquoted))
      : false;
    const isDecisionNeg = isExplicitExclusionClause || isDecisionDeferralOrFollowUp;
    const isDecisionPos =
      hasAnyDecisionAsk &&
      !isDecisionNeg &&
      stripped.length > 0 &&
      !isHousekeepingText(stripped) &&
      !BARE_ACK_OR_RESUME_RE.test(stripped);

    const positiveMatchedSet = new Set(positiveMatchedCycleKeys);
    const allMatchedSet = new Set(allMatchedCycleKeys);

    // When only a single open ask remains in a multi-ask cycle and the clause names no other ask,
    // resolve it ONLY for explicit remainder references ("the other one"), concise approvals/options
    // ("Approved, go ahead.", "Yes, go ahead.", "Do it.", "Option A."), or short replies sharing
    // meaningful domain/option tokens with the remaining ask ("Red.", "Go with Blue.") — NEVER for
    // deferrals, replies targeting an already-closed sibling, or unrelated commands/actions.
    const matchesSoleRemainingAsk = (ask: EvaluatedThreadAsk): boolean => {
      if (eligibleOpenAsks.length !== 1 || allMatchedCycleKeys.length > 0 || hasPluralAll) {
        return false;
      }
      if (matchesRemainderRefForAsk(stripped, ask.askText)) return true;
      if (ask.isAuthAsk) return false;

      const askTokens = tokenizeTopicText(ask.askText);

      // Reject replies that explicitly scope an action to an unrelated target
      // (e.g. "Use Slack for reminders.", "Pick a date for lunch.", "Put the Friday demo on the calendar.").
      const explicitTargetRe =
        /\b(?:for|on|to|into|about|regarding)\s+(?:(?:the|a|an|my|our|this|that)\s+)?([a-z0-9][a-z0-9_./#-]{1,40}(?:\s+[a-z0-9][a-z0-9_./#-]{1,40}){0,2})/gi;
      let targetMatch: RegExpExecArray | null;
      while ((targetMatch = explicitTargetRe.exec(stripped)) !== null) {
        const targetTokens = tokenizeTopicText(targetMatch[1]);
        if (targetTokens.size > 0 && ![...targetTokens].some((tok) => askTokens.has(tok))) {
          return false;
        }
      }

      // (a) Short concise confirmation / approval / option-selector replies (never pure acknowledgments)
      if (
        /^(?:(?:yes|yep|yeah|agreed|confirmed|lgtm|approved?)(?:[,.\s!]+(?:please\s+)?(?:go\s+ahead|proceed|do\s+it|continue|approved?|confirmed|thanks|thank\s+you))*|(?:ok(?:ay)?|sure|alright)[,.\s!]+(?:please\s+)?(?:go\s+ahead|proceed|do\s+it|approved?|confirmed)(?:[,.\s!]+(?:please|thanks|thank\s+you))*|(?:please\s+)?(?:do\s+it|approve(?:\s+(?:it|this|that))?|go\s+ahead(?:\s+and\s+do\s+it)?|proceed(?:\s+with\s+(?:it|this|that))?)(?:[,.\s!]+(?:please|thanks|thank\s+you))*)[.!\s]*$/i.test(
          stripped
        )
      ) {
        return true;
      }
      if (
        /^(?:(?:please\s+)?(?:use|pick|choose|select|go\s+with)\s+)?(?:option|choice)\s+[a-z0-9]+[.!\s]*$/i.test(
          stripped
        )
      ) {
        return true;
      }

      // (b) Short reply sharing meaningful domain/option tokens with the remaining ask
      const shortWords = stripped
        .replace(/^[\s.,;:!?]+|(?<![\s.,;:!?])[\s.,;:!?]+$/g, '')
        .split(/\s+/)
        .filter(Boolean);
      if (shortWords.length === 0 || shortWords.length > 6) return false;

      const replyTokens = tokenizeTopicText(stripped);
      if (replyTokens.size === 0) return false;

      const overlapping = [...replyTokens].filter((tok) => askTokens.has(tok));
      if (overlapping.length === 0) return false;

      // Reject unrelated action commands that share only a generic action verb
      // (e.g. "Deploy the website." when the remaining ask is "May I deploy Paper?").
      const nonOverlapping = [...replyTokens].filter((tok) => !askTokens.has(tok));
      const onlyVerbOverlap = overlapping.every((tok) => SOLE_ASK_GENERIC_ACTION_VERBS.has(tok));
      if (onlyVerbOverlap && nonOverlapping.length > 0) {
        return false;
      }
      return true;
    };

    // Negative / exclusion clauses veto every sibling ask named in the clause (including "not for Paper or Pearl"),
    // whereas positive clauses prefer explicit preposition scoping ("for Copper") over incidental mentions.
    let handledAnyAsk = false;
    for (const ask of eligibleOpenAsks) {
      if (ask.isAuthAsk) {
        if (isAuthNeg) {
          if (hasPluralAll || allMatchedSet.has(ask.dedupKey)) {
            vetoed.add(ask.dedupKey);
            handledAnyAsk = true;
          }
        } else if (
          isAuthPos &&
          (hasPluralAll || positiveMatchedSet.has(ask.dedupKey) || matchesSoleRemainingAsk(ask))
        ) {
          candidates.set(ask.dedupKey, cl.sentenceIdx);
          if (hasPluralAll || positiveMatchedSet.has(ask.dedupKey)) {
            explicitPositiveCandidates.add(ask.dedupKey);
          }
          handledAnyAsk = true;
        }
      } else {
        if (isDecisionNeg) {
          if (hasPluralAll || allMatchedSet.has(ask.dedupKey)) {
            vetoed.add(ask.dedupKey);
            handledAnyAsk = true;
          }
        } else if (
          isDecisionPos &&
          (hasPluralAll || positiveMatchedSet.has(ask.dedupKey) || matchesSoleRemainingAsk(ask))
        ) {
          candidates.set(ask.dedupKey, cl.sentenceIdx);
          if (hasPluralAll || positiveMatchedSet.has(ask.dedupKey)) {
            explicitPositiveCandidates.add(ask.dedupKey);
          }
          handledAnyAsk = true;
        }
      }
    }
    if (!handledAnyAsk && allMatchedCycleKeys.length === 0 && !hasPluralAll) {
      if ((isDecisionNeg || isAuthNeg) && (GENERIC_REMAINDER_REF_RE.test(stripped) || DOMAIN_REMAINDER_REF_RE.test(stripped))) {
        // Explicit remainder hold/deferral (e.g. "Deploy Copper only, leave the rest pending.")
        // vetoes every sibling NOT explicitly approved rather than cancelling the approved target.
        if (isDecisionNeg) hasRemainderDecisionVeto = true;
        if (isAuthNeg) hasRemainderAuthVeto = true;
      } else {
        // Do not treat an option-only negation like "Use Blue for Copper, not Red" as an unscoped veto
        // unless it is also a genuine deferral/question/auth-follow-up.
        if (isAuthNeg && (!isExplicitExclusionClause || isAuthFollowUp(unquoted))) {
          unscopedAuthNegatives.push(cl);
        }
        if (isDecisionDeferralOrFollowUp) {
          unscopedDecisionNegatives.push(cl);
        }
      }
    }
  }

  if (hasRemainderDecisionVeto || hasRemainderAuthVeto) {
    for (const ask of eligibleOpenAsks) {
      if (explicitPositiveCandidates.has(ask.dedupKey)) continue;
      if ((ask.isAuthAsk && hasRemainderAuthVeto) || (!ask.isAuthAsk && hasRemainderDecisionVeto)) {
        vetoed.add(ask.dedupKey);
      }
    }
  }

  const resolved = new Set<string>();
  for (const ask of eligibleOpenAsks) {
    if (!candidates.has(ask.dedupKey) || vetoed.has(ask.dedupKey)) continue;
    const candSentence = candidates.get(ask.dedupKey)!;
    const negatives = ask.isAuthAsk ? unscopedAuthNegatives : unscopedDecisionNegatives;
    const blockedByUnscoped = negatives.some(
      (neg) =>
        neg.sentenceIdx === candSentence ||
        (neg.sentenceIdx > candSentence && (neg.contrastive || isAnaphoricClause(neg.text)))
    );
    if (!blockedByUnscoped) {
      resolved.add(ask.dedupKey);
    }
  }
  return resolved;
}

function evaluateAssistantAuthConfirmation(
  msgText: string,
  parsed: ParsedClosingBlock | null,
  eligibleAuthAsks: readonly EvaluatedThreadAsk[],
  cycleAsks: readonly EvaluatedThreadAsk[],
  getDistinctiveMap: () => ReadonlyMap<string, DistinctiveAskRule>
): Set<string> {
  if (eligibleAuthAsks.length === 0) return new Set();
  const isSingleAsk = cycleAsks.length === 1;
  if (isSingleAsk && parsed && (parsed.state === 'NEEDS YOU' || parsed.state === 'FAILED')) {
    return new Set();
  }
  if (isSingleAsk && parsed && parsed.state === 'RUNNING' && parsed.items.length > 0) {
    return new Set();
  }

  // Evaluate only assistant prose lines (never closing block headers, Needs operator:, or Default: lines)
  const proseLines = stripFencedCodeBlocks(msgText)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      const plain = line.replace(/^\*\*|\*\*$/g, '').trim();
      if (/^(?:NEEDS YOU|DONE|RUNNING|FAILED)$/.test(plain)) return false;
      if (/^(?:\*\*)?(?:Needs operator|Default)(?::\*\*|\*\*:|:)/i.test(line)) return false;
      return true;
    });
  if (proseLines.length === 0) return new Set();

  const proseText = proseLines.join('\n');
  if (!ASSISTANT_AUTH_CONFIRMED_RE.test(proseText)) return new Set();

  const distinctiveMap =
    !isSingleAsk || (parsed && parsed.items.length > 0) ? getDistinctiveMap() : null;

  const vetoed = new Set<string>();
  if (parsed && parsed.items.length > 0 && distinctiveMap) {
    const itemsText = parsed.items.map((it) => it.ask).join('\n');
    for (const key of matchCycleAskKeys(itemsText, distinctiveMap)) {
      vetoed.add(key);
    }
  }

  const clauses = splitIntoClauses(proseText);
  const confirmed = new Map<string, number>();
  const unscopedNegatives: TextClause[] = [];

  const conditionalAuthClauseRe =
    /\b(?:(?:if|once|when|until|till|before|as\s+soon\s+as)\b|after\s+(?:you\s+(?:sign|log|complete|finish|approve|grant)|(?:the\s+|[\w-]+\s+){0,2}(?:login|sign[- ]?in|auth(?:entication|orization)?)\s+(?:is|completes?|finishes?))|pending|awaiting)\b/i;

  for (const cl of clauses) {
    const isNeg =
      /[?？]/.test(cl.text) ||
      conditionalAuthClauseRe.test(cl.text) ||
      AGENT_STILL_NEEDS_AUTH_RE.test(cl.text) ||
      NEGATIVE_OR_UNRESOLVED_AUTH_RE.test(cl.text);
    const isConfirm = !isNeg && ASSISTANT_AUTH_CONFIRMED_RE.test(cl.text);

    if (isSingleAsk) {
      const single = eligibleAuthAsks[0];
      if (isNeg) vetoed.add(single.dedupKey);
      else if (isConfirm) confirmed.set(single.dedupKey, cl.sentenceIdx);
      continue;
    }

    const matchedCycleKeys = matchCycleAskKeys(cl.text, distinctiveMap!);
    const hasPluralAll = matchesPluralAllQuantifier(
      cl.text,
      cycleAsks.length,
      eligibleAuthAsks.length,
      matchedCycleKeys.length > 0
    );
    const matchedSet = new Set(matchedCycleKeys);
    const clauseDate = extractGrantDateTag(cl.text, '');
    const clauseTime = extractGrantTimeTag(cl.text);
    const targetAuthAsks = (hasPluralAll
      ? eligibleAuthAsks
      : eligibleAuthAsks.filter((a) => matchedSet.has(a.dedupKey))
    ).filter((a) => {
      if (hasPluralAll) return true;
      if (clauseDate) {
        const askDate = extractGrantDateTag(a.askText, a.bodyText);
        if (askDate && askDate !== clauseDate) return false;
      }
      if (clauseTime) {
        const askTime = extractGrantTimeTag(`${a.askText}\n${a.bodyText}`);
        if (askTime && askTime !== clauseTime) return false;
      }
      return true;
    });

    if (targetAuthAsks.length > 0) {
      for (const ask of targetAuthAsks) {
        if (isNeg) vetoed.add(ask.dedupKey);
        else if (isConfirm) confirmed.set(ask.dedupKey, cl.sentenceIdx);
      }
    } else if (matchedCycleKeys.length === 0 && !hasPluralAll && isNeg) {
      unscopedNegatives.push(cl);
    }
  }

  const resolved = new Set<string>();
  for (const ask of eligibleAuthAsks) {
    if (!confirmed.has(ask.dedupKey) || vetoed.has(ask.dedupKey)) continue;
    const candSentence = confirmed.get(ask.dedupKey)!;
    const blockedByUnscoped = unscopedNegatives.some(
      (neg) =>
        neg.sentenceIdx === candSentence ||
        (neg.sentenceIdx > candSentence && (neg.contrastive || isAnaphoricClause(neg.text)))
    );
    if (!blockedByUnscoped) {
      resolved.add(ask.dedupKey);
    }
  }
  return resolved;
}

const CHOICE_ASK_RE =
  /\b(?:which\b|choose\b|pick\b|select\b|prefer\b|decide\s+between\b|should\s+we\s+use\b)/i;

const COMPLETION_OBJECT_RE =
  /^(?:(?:i|we)(?:\s+have|['’]ve)?\s+)?(?:finished|completed)\s+(?:the\s+|my\s+|our\s+|this\s+|that\s+)?([a-z0-9][a-z0-9_ -]{1,40})[.!\s]*$/i;

function isUnrelatedCompletionForChoiceAsk(askText: string, replyText: string): boolean {
  if (!CHOICE_ASK_RE.test(askText)) return false;
  const compact = stripReplyEnvelope(replyText).replace(/\s+/g, ' ');
  if (CONCRETE_DECISION_ACTION_RE.test(compact)) return false;
  const m = compact.match(COMPLETION_OBJECT_RE);
  if (!m) return false;
  const objTokens = tokenizeTopicText(m[1]);
  if (objTokens.size === 0) return false;
  const askTokens = tokenizeTopicText(askText);
  for (const tok of objTokens) {
    if (askTokens.has(tok)) return false;
  }
  return true;
}

/** So much of the start and the end of a very long reply is there whatever its line says beside the question, also where the collector cut it. */
const startAndEnd = (text: string): string => {
  const chars = Array.from(text);
  return chars.length <= 24_000 - MAX_REPLY_LINE_CHARS && !isCut(text) ? text : `${chars.slice(0, 10_000 - MAX_REPLY_LINE_CHARS).join('')} ${chars.slice(-13_500).join('')}`;
};

/** The same for a text and for what the collector shows of it, and for a reply whatever its line says beside the question. */
export function hashReplyText(text: string): string {
  const same = withoutReplyContext(text);
  return crypto.createHash('sha1').update(readableText(same === text ? text : startAndEnd(same)).trim().replace(/\s+/g, ' ')).digest('hex').slice(0, 20);
}

function stripFencedCodeBlocks(text: string): string {
  return text.replace(FENCED_CODE, '');
}

interface GrantSpecBlock {
  permissionSet: string;
  account?: string;
  length?: string;
  start?: string;
  expiry?: string;
  obsolete: boolean;
}

const OBSOLETE_BLOCK_PROSE_RE =
  /\b(?:old\s+(?:request|grant|slot|window)|previous\s+(?:request|grant|slot|window)|cancelled|canceled|obsolete|superseded|do\s+not\s+(?:use|file)|don['’]?t\s+(?:use|file)|ignore\s+(?:this|the\s+above)|no\s+longer\s+(?:needed|valid|used))\b/i;
const ACTIVE_REPLACEMENT_PROSE_RE =
  /\b(?:only\s+this\s+replacement|replacement\s+remains|use\s+this\s+(?:one|instead|replacement)|updated\s+(?:request|grant|window)|new\s+(?:request|grant|window)\s+instead)\b/i;

/** A permission set, an account or a time is a few words, and they are written into the ask that means them. */
const MAX_GRANT_FIELD = 300;

function cleanGrantFieldValue(raw: string): string {
  const value = raw
    .trim()
    .replace(/^[*_`"'“‘]+/, '')
    .replace(/(?<![*_`"'”’])[*_`"'”’]+$/, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cutText(value, MAX_GRANT_FIELD);
}

function stripClosingTailForBodyScan(text: string): string {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let closingIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const plain = trimmed.replace(/^\*\*|\*\*$/g, '').trim();
    if (plain === 'NEEDS YOU' || plain === 'DONE' || plain === 'RUNNING' || plain === 'FAILED') {
      closingIdx = i;
    }
  }
  return closingIdx >= 0 ? lines.slice(0, closingIdx).join('\n') : text;
}

function parseGrantFieldLine(
  line: string
): { key: 'account' | 'permissionSet' | 'length' | 'start' | 'expiry' | 'aux'; value: string } | null {
  const stripped = line
    .trim()
    .replace(/^(?:>\s*)+/, '')
    .replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '')
    .trim();
  if (!stripped) return null;
  const m = stripped.match(
    /^(?:[*_`]+)?(Account|Permission\s+set|Permission|Role|Length|Duration|Start(?:\s+time)?|Starts|Window|Time|Expires(?:\s+at)?|Expiry|Valid\s+until|End|Until|Justification|Reason|Ticket|Issue|Region|Profile)(?:[*_`]+)?\s*:(?:[*_`]+)?\s*([^]+)$/i
  );
  if (!m) return null;
  const label = m[1].toLowerCase().replace(/\s+/g, ' ').trim();
  const value = cleanGrantFieldValue(m[2]);
  if (!value) return null;
  if (label === 'account') return { key: 'account', value };
  if (label === 'permission set' || label === 'permission' || label === 'role') {
    return { key: 'permissionSet', value };
  }
  if (label === 'length' || label === 'duration') return { key: 'length', value };
  if (label === 'start' || label === 'starts' || label === 'start time' || label === 'window' || label === 'time') {
    return { key: 'start', value };
  }
  if (label === 'expires' || label === 'expires at' || label === 'expiry' || label === 'valid until' || label === 'end' || label === 'until') {
    return { key: 'expiry', value };
  }
  return { key: 'aux', value };
}

export function extractGrantSpecBlocks(rawText: string): GrantSpecBlock[] {
  const body = stripClosingTailForBodyScan(rawText);
  const lines = body.split(/\r?\n/);
  const blocks: GrantSpecBlock[] = [];

  type PartialBlock = {
    permissionSet?: string;
    account?: string;
    length?: string;
    start?: string;
    expiry?: string;
    hasOtherField: boolean;
    seenKeys: Set<string>;
    proseBefore: string;
    proseAfter: string;
  };

  const completed: PartialBlock[] = [];
  let current: PartialBlock | null = null;
  let proseLines: string[] = [];

  const flush = () => {
    if (!current) return;
    if (current.permissionSet) {
      completed.push(current);
    }
    current = null;
    proseLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      if (current) flush();
      continue;
    }
    if (!trimmed) {
      if (current) flush();
      continue;
    }
    const field = parseGrantFieldLine(rawLine);
    if (field) {
      if (current && field.key !== 'aux' && current.seenKeys.has(field.key)) {
        flush();
      }
      if (!current) {
        const proseChunk = proseLines.slice(-3).join(' ').trim();
        if (completed.length > 0 && proseChunk) {
          completed[completed.length - 1].proseAfter = proseChunk;
        }
        current = {
          hasOtherField: false,
          seenKeys: new Set<string>(),
          proseBefore: proseChunk,
          proseAfter: '',
        };
      }
      current.seenKeys.add(field.key);
      if (field.key === 'permissionSet') current.permissionSet = field.value;
      else if (field.key === 'account') {
        current.account = field.value;
        current.hasOtherField = true;
      } else if (field.key === 'length') {
        current.length = field.value;
        current.hasOtherField = true;
      } else if (field.key === 'start') {
        current.start = field.value;
        current.hasOtherField = true;
      } else if (field.key === 'expiry') {
        current.expiry = field.value;
        current.hasOtherField = true;
      } else {
        current.hasOtherField = true;
      }
      continue;
    }
    if (current) flush();
    proseLines.push(trimmed);
  }
  flush();
  if (completed.length > 0 && proseLines.length > 0) {
    completed[completed.length - 1].proseAfter = proseLines.slice(0, 3).join(' ').trim();
  }

  const mentionsBlock = (prose: string, blk: PartialBlock): boolean =>
    Boolean(
      (blk.account && textMentionsWholeTerm(prose, blk.account)) ||
        (blk.permissionSet && textMentionsWholeTerm(prose, blk.permissionSet))
    );
  const FORWARD_PROSE_RE = /\b(?:below|following|next|this\s+new)\b/i;
  const BACKWARD_PROSE_RE = /\b(?:above|previous|prior|earlier|that\s+(?:[\w-]+\s+)?grant|this\s+(?:[\w-]+\s+)?grant\s+(?:was|is)\s+(?:cancelled|canceled|obsolete|replaced|superseded|withdrawn|expired))\b/i;

  for (let idx = 0; idx < completed.length; idx++) {
    const blk = completed[idx];
    const prevBlk = idx > 0 ? completed[idx - 1] : null;
    const nextBlk = idx + 1 < completed.length ? completed[idx + 1] : null;

    let obsolete = false;
    // Check prose immediately BEFORE this block (belongs to this block unless it targets prevBlk!)
    if (
      blk.proseBefore &&
      OBSOLETE_BLOCK_PROSE_RE.test(blk.proseBefore) &&
      !ACTIVE_REPLACEMENT_PROSE_RE.test(blk.proseBefore)
    ) {
      const targetsPrev =
        prevBlk !== null &&
        ((mentionsBlock(blk.proseBefore, prevBlk) && !mentionsBlock(blk.proseBefore, blk)) ||
          (BACKWARD_PROSE_RE.test(blk.proseBefore) && !FORWARD_PROSE_RE.test(blk.proseBefore) && !mentionsBlock(blk.proseBefore, blk)));
      if (!targetsPrev) {
        obsolete = true;
      }
    }
    // Check prose immediately AFTER this block (belongs to this block when backward-looking or naming this block!)
    if (
      !obsolete &&
      blk.proseAfter &&
      OBSOLETE_BLOCK_PROSE_RE.test(blk.proseAfter) &&
      !ACTIVE_REPLACEMENT_PROSE_RE.test(blk.proseAfter)
    ) {
      const targetsNext =
        nextBlk !== null &&
        ((mentionsBlock(blk.proseAfter, nextBlk) && !mentionsBlock(blk.proseAfter, blk)) ||
          (FORWARD_PROSE_RE.test(blk.proseAfter) && !mentionsBlock(blk.proseAfter, blk)));
      const targetsSelf =
        mentionsBlock(blk.proseAfter, blk) ||
        (BACKWARD_PROSE_RE.test(blk.proseAfter) && !targetsNext) ||
        (!nextBlk && !targetsNext);
      if (targetsSelf) {
        obsolete = true;
      }
    }

    blocks.push({
      permissionSet: blk.permissionSet!,
      ...(blk.account ? { account: blk.account } : {}),
      ...(blk.length ? { length: blk.length } : {}),
      ...(blk.start ? { start: blk.start } : {}),
      ...(blk.expiry ? { expiry: blk.expiry } : {}),
      obsolete,
    });
  }
  return blocks;
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMentionsWholeTerm(text: string, term: string): boolean {
  const clean = term.trim();
  if (!clean) return false;
  return new RegExp(`(?:^|[^A-Za-z0-9_-])${escapeRegexLiteral(clean)}(?=$|[^A-Za-z0-9_-])`, 'i').test(text);
}

const ORDINAL_INDEX_MAP: Record<string, number> = {
  first: 0,
  '1st': 0,
  second: 1,
  '2nd': 1,
  third: 2,
  '3rd': 2,
  fourth: 3,
  '4th': 3,
};

function selectGrantSpecBlockForAsk(
  ask: string,
  ordinalWord: string | undefined,
  blocks: readonly GrantSpecBlock[]
): { status: 'matched'; block: GrantSpecBlock } | { status: 'ambiguous' | 'missing' } {
  if (blocks.length === 0) return { status: 'missing' };

  const ord = ordinalWord?.toLowerCase();
  if (ord && ord in ORDINAL_INDEX_MAP) {
    const idx = ORDINAL_INDEX_MAP[ord];
    if (idx < blocks.length && !blocks[idx].obsolete) {
      return { status: 'matched', block: blocks[idx] };
    }
    return { status: 'missing' };
  }

  let candidates = blocks.filter((b) => !b.obsolete);
  if (candidates.length === 0) return { status: 'missing' };

  if (ord && /^(?:last|latest|final|updated|new|replacement)$/.test(ord)) {
    if (candidates.length === 1) return { status: 'matched', block: candidates[0] };
    if (/^(?:last|latest|final)$/.test(ord)) {
      return { status: 'matched', block: candidates[candidates.length - 1] };
    }
  }

  const explicitAskAccount = extractGrantAccount(ask, '');
  if (explicitAskAccount) {
    const exactAcctMatches = candidates.filter(
      (b) => b.account && b.account.toLowerCase() === explicitAskAccount
    );
    if (exactAcctMatches.length === 1) return { status: 'matched', block: exactAcctMatches[0] };
    if (exactAcctMatches.length > 1) return { status: 'ambiguous' };
    return { status: 'missing' };
  }

  const acctMentioned = candidates.filter((b) => b.account && textMentionsWholeTerm(ask, b.account));
  if (acctMentioned.length > 0 && acctMentioned.length < candidates.length) {
    candidates = acctMentioned;
  }

  const permMentioned = candidates.filter((b) => textMentionsWholeTerm(ask, b.permissionSet));
  if (permMentioned.length > 0 && permMentioned.length < candidates.length) {
    candidates = permMentioned;
  }

  if (candidates.length === 1) return { status: 'matched', block: candidates[0] };
  return { status: 'ambiguous' };
}

/**
 * Replaces dangling deictic references in `Needs operator:` lines (such as "file the grant above",
 * "using the text in my last message", or "send it to X") with concrete details already present in
 * the same message body so every queue card is self-explanatory out of context.
 */
export function resolveDeicticAskText(
  ask: string,
  rawMessageText: string,
  fallbackGrantContext?: string
): string {
  let out = ask.trim();
  if (!out) return out;
  const original = out;
  let unresolvedGrantRef = false;

  // 1. Expand "the [ordinal] grant above" / "the grant using the text/details in my earlier message"
  // strictly bound to a single unambiguous grant specification block.
  const grantRefRe =
    /\b(?:the|this|that)\s+(?:(first|1st|second|2nd|third|3rd|fourth|4th|last|latest|final|updated|new|replacement)\s+)?grant(?:\s+above(?:(?:\s*,)?\s+(?:using\s+(?:the\s+(?:text|details?|justification|info(?:rmation)?|block|spec(?:ification)?)\s+(?:in|from)\s+)?my\s+(?:last|earlier|previous)\s+message))?|(?:\s*,)?\s+using\s+(?:the\s+(?:text|details?|justification|info(?:rmation)?|block|spec(?:ification)?)\s+(?:in|from)\s+)?my\s+(?:last|earlier|previous)\s+message)\b/i;
  const grantMatch = out.match(grantRefRe);
  if (grantMatch) {
    const ordinalWord = grantMatch[1];
    const referencesPriorMessage = /\bmy\s+(?:last|earlier|previous)\s+message\b/i.test(grantMatch[0]);
    const ownBlocks = extractGrantSpecBlocks(rawMessageText);
    const candidateBlocks =
      ownBlocks.length > 0
        ? ownBlocks
        : fallbackGrantContext
          ? extractGrantSpecBlocks(fallbackGrantContext)
          : [];
    const selected = selectGrantSpecBlockForAsk(out, ordinalWord, candidateBlocks);
    if (selected.status === 'matched') {
      const { block } = selected;
      const normLen = block.length
        ? block.length
            .replace(/\b(\d+)\s+hours?\b/i, '$1-hour')
            .replace(/\b(\d+)\s+mins?(?:utes?)?\b/i, '$1-minute')
        : '';
      const accountAlreadyNamed = Boolean(block.account && textMentionsWholeTerm(out, block.account));
      const askAlreadyHasDeadline = extractDeadlineLabel(out) !== null;
      const rawTiming =
        block.expiry && extractDeadlineLabel(block.expiry)
          ? block.expiry
          : block.start && extractDeadlineLabel(block.start)
            ? block.start
            : null;
      const details: string[] = [];
      if (block.account && !accountAlreadyNamed) details.push(block.account);
      if (rawTiming && !askAlreadyHasDeadline) details.push(rawTiming);
      const concrete = `the ${normLen ? `${normLen} ` : ''}${block.permissionSet} grant${details.length > 0 ? ` (${details.join(', ')})` : ''}`;
      out = readableText(out.replace(new RegExp(grantRefRe.source, 'gi'), () => concrete));
    } else {
      unresolvedGrantRef = true;
      const pointer =
        selected.status === 'ambiguous'
          ? 'the grant from the message above (multiple grants listed; see thread)'
          : referencesPriorMessage
            ? 'the grant from my previous message (see thread for details)'
            : 'the grant from the message above (see thread for details)';
      out = out.replace(new RegExp(grantRefRe.source, 'gi'), pointer);
    }
  } else if (/\bgrant\s+above\b/i.test(out)) {
    unresolvedGrantRef = true;
    out = out.replace(/\bgrant\s+above\b/gi, 'grant from the message above (see thread for details)');
  }

  // 2. Strip hollow ", using the text in my last/earlier/previous message" when the concrete subject is already named
  if (
    !unresolvedGrantRef &&
    /\b(?:productionmaintenance|deploymentmaintenance|releasemaintenance|reviewmaintenance|draft|message|update|reply)\b/i.test(
      out
    )
  ) {
    out = out.replace(
      /,?\s+using\s+the\s+(?:text|details?)\s+(?:in|from)\s+my\s+(?:last|earlier|previous)\s+message\b/gi,
      ''
    );
  }

  // 3. Strip dangling " above" after already-named message/draft/update/reply/guide nouns,
  //    NEVER stripping "above" from implicit-reference blind approval asks like "Approve the defaults from the message above."
  if (!unresolvedGrantRef && !isImplicitReferenceApproval(out)) {
    out = out.replace(
      /\b((?:ready-to-send\s+|short\s+|cleaned\s+|drafted\s+|whatsapp\s+|email\s+)?(?:reply|message|update|draft|drafts|guide|version|justification|text))\s+above\b/gi,
      '$1'
    );
  }

  // 4. Expand bare "send it to <Recipient>" using an inline draft block if available
  const sendItMatch = out.match(/^send\s+it\s+to\s+([A-Z][A-Za-z0-9' -]{1,40})([.!?\s]*)$/);
  if (sendItMatch) {
    const recipient = sendItMatch[1].trim();
    const drafts = extractDraftBlocks(rawMessageText);
    const matchedDraft = drafts.find(
      (d) => d.contact.toLowerCase().includes(recipient.toLowerCase())
    );
    const channelLabel = matchedDraft ? `${matchedDraft.channel} draft` : 'drafted message';
    out = `Send the ${channelLabel} to ${recipient}${sendItMatch[2] || '.'}`;
  }

  // Clean double spaces/punctuation and capitalize leading lowercase verb ONLY when a rewrite happened
  out = out.replace(/\s{2,}/g, ' ').replace(/(?<!\s)\s+([.,;!?])/g, '$1').trim();
  if (out !== original && /^[a-z]/.test(out)) {
    out = out.charAt(0).toUpperCase() + out.slice(1);
  }
  return out;
}

/** Whether the lines that close a message say NEEDS YOU, and no bare nothing under `Needs operator:` takes it back. */
export function saysItNeedsYou(text: string): boolean {
  const block = parseClosingBlock(text);
  return block?.state === 'NEEDS YOU' && (block.items.length > 0 || !block.hadExplicitAskLine);
}

/** The words of a default where nothing is asked. Right under "Default: none" can stand where the work is, which is no part of it. */
const withoutPlaces = ([first, ...below]: readonly string[]) => below.reduce(
  (said, line) => (/^(?:none|nothing|wait)?\W*$/i.test(plainDefault(said)) && isPlace(line) ? said : `${said} ${line}`.trim()), first);

const CLOSING_WORDS = new Set<string>(['NEEDS YOU', 'DONE', 'RUNNING', 'FAILED'] satisfies ParsedClosingBlock['state'][]);
const isClosingWord = (line: string) => CLOSING_WORDS.has(closingRow(line).text);
/** How much of the end of a message is searched for the closing word. */
const CLOSING_CHARS = 3500;
/** Many long questions below it push the word further up. */
const LONG_CLOSING_CHARS = 12_000;

export function parseClosingBlock(
  text: string,
  anchorIso?: string,
  fallbackGrantContext?: string
): ParsedClosingBlock | null {
  if (!text || !/(?:NEEDS YOU|DONE|RUNNING|FAILED)/.test(text)) return null;
  const cleaned = stripFencedCodeBlocks(text);
  const tailOffset = Math.max(0, cleaned.length - LONG_CLOSING_CHARS);
  const lines = cleaned.slice(tailOffset).split(/\r?\n/);
  const stateIdx = lines.findLastIndex(isClosingWord);
  if (stateIdx === -1) return null;
  const state = closingRow(lines[stateIdx]).text as ParsedClosingBlock['state'];
  // Under these two "none" is the usual word, in many shapes.
  const inPassing = state === 'RUNNING' || state === 'DONE';
  // An agent that waits for somebody has to say so in as many words: whatever else stands there is its question.
  const isNothing = (ask: string, said = ask) => (inPassing ? asksNothingNew(said) || asksNothing(said) : isBareNothing(ask));

  const shown = codeInRows(text).split(/\r?\n/);
  const rows = shown.slice(shown.findLastIndex(isClosingWord) + 1).map(closingRow);
  const pairs = readClosingPairs(rows, inPassing);
  const numbers = pairs.flatMap((pair) => pair.points.map((point) => point.number));
  const hadExplicitAskLine = numbers.length > 0;
  const keepsNumbers = pairs.filter((pair) => pair.points.length).length === 1 && !numbers.includes(null);

  const items: NeedsOperatorItem[] = [];
  /** Whether it asks for more than "nothing new". An agent that waits has that as its question too, since what it asked before may be closed by now. */
  let asksMore = false;
  /** What stands above the first question. The page shows the questions in place of all these lines, so no word may be lost. */
  const above: string[] = [];
  const addWords = (to: NeedsOperatorItem | undefined, lines: readonly (string | null | undefined)[]) => {
    const words = lines.filter((line) => line === '' || (line && !isBareNothing(line))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!to) above.push(words);
    else if (words) to.beside = to.beside ? `${to.beside}\n\n${words}` : words;
  };
  const addPoint = (point: ClosingPoint, { intro, defaultIntro, isChoice }: ClosingPair) => {
    if (isNothing([point.ask, ...point.more].join(' '), point.said)) {
      return addWords(items.at(-1), [...point.lines, point.rawDefault && !isBareNothing(point.rawDefault) ? `Default: ${point.rawDefault}` : null]);
    }
    // Below a bare "none" stands what is needed all the same.
    const lines = [point.ask, ...point.more];
    const at = Math.max(0, lines.findIndex((line) => !isBareNothing(line)));
    const more = lines.slice(at + 1);
    const ask = resolveDeicticAskText(behindNothing(at ? lines[at].replace(/^(?:-|\d{1,2}\.) /, '') : point.ask), text, fallbackGrantContext);
    const defInfo = classifyDefaultAction(point.rawDefault, [ask, ...more, defaultIntro ?? ''].join(' '));
    if (!defInfo.hasDefault && isInformationalOnlyAsk([ask, ...more].join('\n').replace(/^- /gm, ''))) return addWords(items.at(-1), point.lines);
    const context = [intro, ...more].filter(Boolean).join('\n');
    // A question without a time of its own has the one that stands around it. What one can choose has times of its own.
    const own = itemDeadline(ask, point.rawDefault, anchorIso);
    const around = own.deadlinePkt || !context
      ? own : itemDeadline([...(isChoice ? [] : more), intro ?? ''].join('\n'), defaultIntro, anchorIso);
    asksMore ||= !asksNothingNew(point.said);
    items.push({
      itemNumber: (keepsNumbers ? point.number : null) ?? items.length + 1,
      ask,
      ...(context ? { context } : {}),
      defaultAction: defInfo.defaultAction,
      hasDefault: defInfo.hasDefault,
      ...defaultNote(point.rawDefault),
      reversible: defInfo.reversible,
      ...(around.deadlinePkt ? around : own),
    });
    addWords(items.at(-1), [defaultIntro && `Default: ${defaultIntro}`, ...point.beside]);
  };
  const addPair = (pair: ClosingPair) => {
    const before = items.length;
    for (const point of pair.points) addPoint(point, pair);
    // What stands above a list and its defaults goes with its questions, and stays here when it has none.
    const around = items.length > before ? [] : [pair.intro, pair.defaultIntro && `Default: ${pair.defaultIntro}`];
    // Below "none" and its default an agent that waits can still say what it needs.
    const at = state === 'NEEDS YOU' && pair.points.length && !items.length ? pair.rest.findIndex((line) => !isBareNothing(line) && !isPlace(line)) : -1;
    addWords(items.at(-1), [...around, ...(at < 0 ? pair.rest : pair.rest.slice(0, at))]);
    if (at >= 0) readClosingPairs(['Needs operator:', ...pair.rest.slice(at)].map((line) => ({ depth: 0, text: line })), inPassing).forEach(addPair);
  };
  pairs.forEach(addPair);
  // The agent knows no other number than its own, so two questions with the same one keep it, and an answer names them by their words.
  for (const item of items) if (items.some((other) => other !== item && other.itemNumber === item.itemNumber)) item.sharesNumber = true;
  if (items.length && above.some(Boolean)) items[0].beside = [...above, items[0].beside].filter(Boolean).join('\n\n');
  // That far up the word can also be a heading, so it counts only with several questions below it.
  if (items.length < 2 && lines.slice(stateIdx).join('\n').length > CLOSING_CHARS) return null;

  // Upgrade single-summary closing block into granular per-decision items when body or inline text enumerates them
  if (items.length === 1 ? state !== 'FAILED' && asksMore : state === 'NEEDS YOU' && !items.length && !hadExplicitAskLine) {
    const closingAsk = items[0]?.ask ?? null;
    const closingDef = items[0]?.defaultAction ?? '';
    const closingDeadlinePkt = items[0]?.deadlinePkt ?? null;
    const closingDeadlineAt = items[0]?.deadlineAt ?? null;
    /** What stands with the closing ask goes on to the last one that is made of it. */
    const keepWords = (last: NeedsOperatorItem, more: string[] = []) => {
      if (items[0]?.context) last.context = [last.context, items[0].context].filter(Boolean).join('\n');
      addWords(last, [items[0]?.beside, ...more]);
    };
    // "Use the defaults above" says nothing about a question that has none.
    const closingNote = pointsToOtherDefaults(items[0]?.defaultNote) ? undefined : items[0]?.defaultNote;

    // 1. Check inline numbered asks like "(1) ...; (2) ..."
    const inline = closingAsk ? inlineNumbered(closingAsk) : null;
    if (inline) {
      const inlineAsks = inline.parts;
      const given = closingDef ? inlineNumbered(closingDef) : null;
      // One default is for all of them, and so is a list that has more defaults than there are questions.
      const inlineDefs = given && given.parts.length <= inlineAsks.length ? given.parts : null;
      const heading = inlineDefs ? given?.lead : null;
      const left: string[] = [];
      const commonDeadline = !inlineDefs && !inlineAsks.some((line) => itemDeadline(line, null).deadlinePkt);
      const expanded: NeedsOperatorItem[] = [];
      for (let i = 0; i < inlineAsks.length; i++) {
        const subAsk = inlineAsks[i];
        const subRawDef = inlineDefs ? (inlineDefs[i] ?? null) : closingDef || null;
        const defInfo = classifyDefaultAction(subRawDef, [subAsk, heading].filter(Boolean).join(' '));
        if (isNothing(subAsk) || (!defInfo.hasDefault && isInformationalOnlyAsk(subAsk))) {
          left.push(subAsk, inlineDefs?.[i] && !isBareNothing(inlineDefs[i]) ? `Default: ${inlineDefs[i]}` : '');
          continue;
        }
        const own = itemDeadline(subAsk, subRawDef, anchorIso);
        const inherit = !own.deadlinePkt && commonDeadline;
        expanded.push({
          itemNumber: i + 1,
          ask: subAsk,
          ...(inline.lead ? { context: inline.lead } : {}),
          defaultAction: defInfo.defaultAction,
          hasDefault: defInfo.hasDefault,
          ...defaultNote(subRawDef ?? closingNote),
          reversible: defInfo.reversible,
          deadlinePkt: inherit ? closingDeadlinePkt : own.deadlinePkt,
          deadlineAt: inherit ? closingDeadlineAt : own.deadlineAt,
        });
        addWords(expanded.at(-1), [heading && `Default: ${heading}`]);
      }
      if (expanded.length >= 2) {
        keepWords(expanded.at(-1)!, left);
        return { state, items: expanded, hadExplicitAskLine };
      }
    }

    // 2. Check numbered decision blocks in the message body before the closing block. An agent that goes on
    // often numbers what it does, so there the ask has to speak of the numbers.
    const bodyBeforeClosing = cleaned.slice(0, tailOffset) + lines.slice(0, stateIdx).join('\n');
    const bodyDecisions = inPassing && !namesNumberedItems(closingAsk) ? null : extractBodyNumberedDecisions(
      bodyBeforeClosing,
      closingAsk,
      closingDeadlinePkt,
      closingDeadlineAt,
      closingNote,
      anchorIso
    );
    if (bodyDecisions && bodyDecisions.length >= 1) {
      keepWords(bodyDecisions.at(-1)!);
      return { state, items: bodyDecisions, hadExplicitAskLine };
    }
  }

  const leavesOpen = !asksMore && pairs.some((pair) => pair.points.some((point) => asksNothingNew(point.said)));
  // The default can say what the agent does next, and what stands behind "none" can be anything.
  const saysMore = !items.length && (!needsNothing(rows) || pairs.some((pair) => pair.defaults.some((said) => namesStep(withoutPlaces(said)))));
  return { state, items, hadExplicitAskLine, ...(leavesOpen ? { leavesOpen } : {}), ...(saysMore ? { saysMore } : {}) };
}

const STATE_LINE = /^\s*(\*\*)?(?:NEEDS YOU|DONE|RUNNING|FAILED)\1\s*$/;
const ASKS_LINE = /^\s*(?:\*\*)?Needs operator(?:\*\*)?:/i;

/**
 * A draft without the lines that close the agent's message: a `Needs operator:` line, a line that is only
 * a state word with nothing or such a line below it, and all that follows. In a draft that runs to the end
 * of the message the last state word closes it whatever follows, as `parseClosingBlock` reads it. Elsewhere
 * the word can be the heading of a list the person is meant to send, so it stays.
 */
export function withoutClosingLines(draft: string, endsMessage = false): string {
  // What stands in a code block is an example, so it counts as words.
  const lines = draft.replace(FENCED_CODE, (code) => code.replace(/[^\n]/g, 'x')).split('\n');
  let end = lines.length;
  let asks = false;
  /** Nothing is written between this line and `end`. */
  let bare = true;
  for (let i = end - 1; i >= 0; i--) {
    const asksHere = ASKS_LINE.test(lines[i]);
    if (!asksHere && !(STATE_LINE.test(lines[i]) && (asks || bare || (endsMessage && end === lines.length)))) {
      bare &&= !lines[i].trim();
      continue;
    }
    asks = asksHere;
    bare = true;
    end = i;
  }
  return draft.split('\n').slice(0, end).join('\n').trim();
}

const CLOSING_LABEL = /^\s*(?:(?:[-*\u2022]|#{1,6})\s+)?(?:\*\*)?(?:Needs operator|Default)(?:\*\*)?:(?:\*\*)?/i;

/** What the agent says above its closing word, and what below it. */
export function besideClosing(text: string): string[] {
  const lines = text.split('\n');
  const seen = text.replace(FENCED_CODE, (code) => code.replace(/[^\n]/g, 'x')).split('\n');
  const at = seen.findLastIndex((line) => STATE_LINE.test(line));
  return at < 0 ? [text] : [lines.slice(0, at), lines.slice(at + 1).map((line) => line.replace(CLOSING_LABEL, ''))].map((part) => part.join('\n'));
}

/** A draft in an agent's message. `raw` still has the closing lines, as older versions stored it. One that was cut ends with the mark of that. */
export interface DraftBlock {
  contact: string;
  channel: string;
  body: string;
  raw: string;
}

export function extractDraftBlocks(text: string): DraftBlock[] {
  const results: DraftBlock[] = [];
  for (const m of text.matchAll(DRAFT_BLOCK)) {
    // What comes after a hole can be the end of another draft, whose name was in the hole.
    const start = beforeCut(m[3]);
    const upToHole = (words: string) => (start === null ? words : asCut(words));
    const body = upToHole(withoutClosingLines(start ?? m[3], start === null && m.index + m[0].length === text.length));
    if (body.length > 5) {
      results.push({
        contact: m[1].trim(),
        channel: (m[2] ?? '').trim(),
        body,
        raw: upToHole((start ?? m[3]).trim()),
      });
    }
  }
  return results;
}

/** What an agent writes when a session ran out: "Log back in", "Finish signing in". */
const SIGNS_IN_AGAIN =
  /\b(?:sign|log)\s+back\s+in(?:to)?\b|^(?:finish|complete|continue|start|try|retry|redo|repeat)\s+(?:signing|logging)\s+(?:back\s+)?in(?:to)?\b/i;

// An auth card waits for the operator to perform a step. Restore main's broad
// sign-in / SSO / OAuth / grant / credential match while subtracting PR reviews,
// login UI/page/copy/design tasks, negations, future conditionals, and credential shares.
function asksForAuthentication(text: string): boolean {
  const cleaned = withoutLongBlanks(text.replace(/[*`_]/g, ''))
    .replace(/\[\s*(?:pr|pull request)\s+#\d+[^\]]{0,300}\]/gi, '')
    .replace(/\b(?:pr|pull request)\s+#\d+\s*:\s*[^\n.!?]+/gi, '');
  const clauses = cleaned.split(
    /(?:\n|[.!?;]\s+|:\s+(?=(?:sign|log|re-?auth|run|open|use|follow|visit|click|complete|finish|approve|grant|enter|paste|submit|aws|sso|oauth))|,\s+(?:then\s+)?|\s+and\s+then\s+)/i
  );
  return clauses.some((clause) => {
    const action = clause
      .trim()
      .replace(/^(?:[-•]\s+|\d+[.)]\s*)/, '')
      .replace(
        /^(?:(?:can|could|would|will)\s+you\s+|you\s+(?:must|need to|have to|should)\s+|(?:i|we)\s+need\s+you\s+to\s+|(?:please|kindly|now|then)\s+)+/i,
        ''
      );
    if (!action) return false;
    if (/^(?:review|approve|merge)\b.*\b(?:pr|pull request)\b/i.test(action)) return false;
    if (/^(?:do\s+not|don['’]?t|never)\b/i.test(action)) return false;
    if (/^(?:once|when|after|if|until|before)\s+you\b/i.test(action)) return false;
    if (/^(?:it|this|that)\s+will\s+(?:need|require)\b/i.test(action)) return false;
    if (/^(?:and\s+)?(?:complete|approve|answer)\b[^.\n]{0,55}\b(?:when|if)\s+(?:it|one)\s+appears\b/i.test(action)) {
      return false;
    }
    if (/^(?:send|share|give|forward|dm)\b(?:(?!\.\s)[^\n]){0,85}\blog[ -]?in\b/i.test(action)) return false;
    if (
      /^(?:fix|review|test|check|build|add|design|style|write|edit|update|discuss|debug|refactor|implement|clean\s+up|cleanup|(?:may|can|could|should|shall|might)\s+(?:i|we)\s+(?:add|build|fix|test|change|update|remove|refactor|review|implement|clean\s+up|cleanup|debug|write|edit|design|style|discuss))\b/i.test(
        action
      )
    ) {
      return false;
    }
    if (
      /\b(?:sign[ -]?in|log[ -]?in|sso|oauth|mfa|2fa|auth(?:entication|orization)?|access|device[ -]code)\s+(?:page|flow|feature|screen|form|button|design|ui|ux|styling|copy|text|bug|issue|error|prompt|setup\s+page|controls?|refactor(?:ing)?|middleware|cleanup|clean[- ]?up|handlers?|modules?|controllers?|library|package|adapters?|plugin|migration|branch|commit|diff|patch|tests?|specs?|docs?|readme|endpoints?|routes?|hooks?|helpers?|utils?|wrapper|components?|implementation|codebase|source\s+code|logic|schema|types?)\b/i.test(
        action
      )
    ) {
      return false;
    }
    if (
      SIGNS_IN_AGAIN.test(action) ||
      /\b(?:sign[ -]?in(?:to)?|log[ -]?in(?:to)?|sso|oauth|reauth|re-?auth(?:enticate|entication)?|search\s+console|2fa|mfa|otp|device[ -]code|verification\s+code|productionmaintenance|deploymentmaintenance|releasemaintenance|reviewmaintenance)\b/i.test(
        action
      ) ||
      /\b[A-Z][a-z]+(?:[A-Z][a-z0-9]+)*(?:Maintenance|Access|Admin|Role|Policy)\s+grant\b/.test(action)
    ) {
      return true;
    }
    if (
      /\baws\b[^.\n]{0,40}\b(?:grant|auth(?:enticat(?:e|ion)|oriz(?:e|ation))?|console|session|credentials?|access)\b|\b(?:grant|auth(?:enticat(?:e|ion)|oriz(?:e|ation))?|console|session|credentials?|access|file)\b[^.\n]{0,40}\baws\b/i.test(
        action
      )
    ) {
      return true;
    }
    if (
      /\b(?:grant\s+(?:the\s+|my\s+|our\s+|[\w-]+\s+){0,4}(?:access|permissions?|role|approval|aws|sso)|(?:file|approve|allow|renew|extend|confirm|authorize|request|submit)\s+(?:the\s+|this\s+|a\s+|an\s+|[\w-]+\s+){0,4}(?:access(?:\s+(?:grant|request))?|grant|permissions?|role|oauth\s+consent|sso\s+request))\b/i.test(
        action
      ) ||
      /\buse\s+(?:the\s+|this\s+|an?\s+)?(?:updated|new|revised|adjusted|later|earlier)\s+(?:start\s+time|window|slot|time)\b[^.\n]{0,60}\bgrant\b/i.test(
        action
      )
    ) {
      return true;
    }
    return /\b(?:rotate|revoke|renew|refresh|expired|missing|provide|enter|paste|re-?enter|unlock|add|share|set|configure)\b[^.\n]{0,40}\b(?:api\s+key|credential|secret|password|(?<!design[\s-]|color[\s-]|css[\s-]|context[\s-]|input[\s-]|output[\s-]|prompt[\s-]|max[\s-])token(?![\s-]+(?:bucket|limit|budget|count|window|usage|length|size|rate|cost)))\b|\b(?:api\s+key|credential|secret|(?<!design[\s-]|color[\s-]|css[\s-]|context[\s-]|input[\s-]|output[\s-]|prompt[\s-]|max[\s-])token(?![\s-]+(?:bucket|limit|budget|count|window|usage|length|size|rate|cost)))\b[^.\n]{0,30}\b(?:expired|invalid|revoked|missing|required)\b/i.test(
      action
    );
  });
}

export function inferCardKindAndPriority(
  state: 'NEEDS YOU' | 'FAILED',
  askText: string,
  hasDraft: boolean
): { kind: CardKind; priority: Priority } {
  const low = askText.toLowerCase();
  const isUrgent = /\b(urgent|asap|overdue|blocked|outage|incident|revoke|expir(?:es|ing|ed))\b/.test(low.replace(/\b(?:nothing|not|no)\s+(?:is\s+)?(?:urgent|blocked)\b/g, ' '));
  if (state === 'FAILED') {
    return { kind: 'failed_run', priority: isUrgent ? 'urgent' : 'high' };
  }
  const isInternalCodeReply =
    /\breply\s+to\s+(?:the\s+)?(?:[\w-]+\s+){0,2}(?:pr\b|pull\s+request|review|comment|ci\b|issue|ticket|linear|plane|github)\b/.test(
      low
    );
  if (
    hasDraft ||
    /\b(?:send|forward|deliver|reply\s+via|shoot)\s+(?:a\s+|an\s+|the\s+|this\s+|out\s+)?(?:[\w-]+\s+){0,2}(?:draft|whatsapp|email|missive|sms|text\s+message)\b/.test(
      low
    ) ||
    /\b(?:send|forward|email|whatsapp|missive|text|message|reply\s+to)\s+(?:a\s+|an\s+|the\s+|this\s+|to\s+)?(?:[\w-]+\s+){0,2}(?:to\s+)?(?:the\s+|this\s+|a\s+)?(?:client|customer|contact|partner|vendor|prospect|lead)\b/.test(
      low
    ) ||
    /\b(?:send|reply|message|ask|ping|text|contact|notify|tell|update|confirm|check\s+with|reach\s+out|follow\s+up)\b(?:(?!\.\s)[^\n]){0,90}\bon\s+(?:whatsapp|missive|email|gmail|zoho)\b/.test(
      low
    ) ||
    (!isInternalCodeReply && /\breply\s+to\s+[a-z0-9@._-]{2,}\b/.test(low)) ||
    /\b(?:approve\s+(?:a\s+|the\s+|this\s+)?draft|review\s+and\s+send|confirm\s+sending|ready\s+to\s+send|ok\s+to\s+send)\b/.test(
      low
    )
  ) {
    return { kind: 'outbound_draft', priority: isUrgent ? 'urgent' : 'high' };
  }
  if (asksForAuthentication(askText)) {
    return { kind: 'auth_grant', priority: 'urgent' };
  }
  if (/\b(pr\b|pull request|merge|in review|manual check|staging|deploy)\b/.test(low)) {
    return { kind: 'pr_review', priority: isUrgent ? 'urgent' : 'high' };
  }
  if (isUrgent) {
    return { kind: 'decision', priority: 'urgent' };
  }
  return { kind: 'decision', priority: 'normal' };
}

export function fingerprintAsk(threadId: string, kind: string, keyText: string): string {
  const norm = keyText
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
    .replace(/\S+/g, (tok) => (/[._/#]/.test(tok) ? tok : tok.toLowerCase()));
  return crypto.createHash('sha1').update(`${threadId}|${kind}|${norm}`).digest('hex').slice(0, 20);
}

export function buildSqlExclusionClauses(config: RuntimeConfig, columnExpr: string): string {
  const clauses: string[] = [];
  for (const rawPat of config.excludeThreadTitlePatterns) {
    const trimmed = rawPat.trim();
    // Exact anchored literal: ^literal$ -> exact lowercase equality
    const exactMatch = trimmed.match(/^\^([A-Za-z0-9 _-]+)\$$/);
    if (exactMatch && exactMatch[1].length >= 2) {
      const escaped = exactMatch[1].toLowerCase().replace(/'/g, "''");
      clauses.push(`AND LOWER(COALESCE(${columnExpr}, '')) != '${escaped}'`);
      continue;
    }
    // Unanchored plain literal (no regex metacharacters) -> safe escaped substring exclusion
    if (/^[A-Za-z0-9 _-]{3,}$/.test(trimmed)) {
      const escaped = trimmed
        .toLowerCase()
        .replace(/\\/g, '\\\\')
        .replace(/%/g, '\\%')
        .replace(/_/g, '\\_')
        .replace(/'/g, "''");
      clauses.push(`AND LOWER(COALESCE(${columnExpr}, '')) NOT LIKE '%${escaped}%' ESCAPE '\\'`);
    }
    // Regex patterns with anchors/metacharacters are evaluated accurately in JS via isExcludedThreadTitle
  }
  return clauses.join('\n      ');
}

/** Marks the fingerprint read, so a log or a stand-in reader can tell it apart. */
export const T3_CHANGE_MARK_TAG = '/* t3 change mark */';

const ACTIVE_RUN_STATES = `('queued', 'preparing', 'starting', 'running', 'waiting')`;
const OPEN_ITEM_STATES = `('pending', 'running', 'waiting')`;

/** Words a published ask, draft or closing block carries. GLOB, unlike LIKE, matches case. */
const ASK_MARKERS = ['*Draft for*', '*NEEDS YOU*', '*FAILED*', '*DONE*', '*Needs operator*', '*[[]Re: *'];

/**
 * A message that may ask something of the person. Under RUNNING and DONE only the line says so, and most
 * of those say "none", "nothing" or "not needed".
 */
const MAY_ASK_SQL = `(payload_json LIKE '%NEEDS YOU%' OR payload_json LIKE '%FAILED%' OR (payload_json GLOB '*Needs operator*'${
  ['', '[*][*]'].flatMap((mark) => ['none', 'not[h ]'].map((word) => ` AND payload_json NOT GLOB '*Needs operator:${mark} [Nn]${word.slice(1)}*'`)).join('')}))`;

/** Leaves out T3's own threads for what agents hand on. They can be most of all threads, and nothing in them is an ask. */
export const listedThreadSql = (id: string) => NON_ROOT_THREAD_PREFIXES.map((prefix) => `${id} NOT LIKE '${prefix}%'`).join(' AND ');

/**
 * Rows an open, snoozed or hidden card or a pending draft rests on, read by key in the fingerprint:
 * the request items behind runtime cards and the messages behind asks and drafts.
 */
export interface T3WatchedRows {
  turnItemIds: readonly string[];
  messageIds: readonly string[];
}

/** The most rows of each kind the fingerprint reads by key. The rest wait for the five-minute read. */
export const T3_WATCHED_ROWS_MAX = 250;

/**
 * An ID as an SQL string literal. T3 IDs take many shapes, with `%` and up to hundreds of characters,
 * so none is refused for its shape: only one the reader cannot be handed, empty or with a NUL, is null.
 */
export function sqlId(id: string): string | null {
  if (id.length === 0 || id.includes('\u0000')) return null;
  return `'${id.replace(/'/g, "''")}'`;
}

/**
 * The most bytes of quoted IDs one watched list adds to the fingerprint query. The reader takes
 * the query as one argument, and Linux caps one argument at 128 KiB, so the two lists and the rest of
 * the query, about 3 KiB, stay under it: 61 IDs of 700 ASCII characters fit in one list. IDs past the
 * budget wait for the five-minute read, as IDs past the count do.
 */
export const T3_WATCHED_IDS_MAX_BYTES = 58_000;

/** The first IDs in the caller's order within the count and size budgets, sorted only so the query text is stable. */
function watchedIdList(ids: readonly string[]): string {
  const kept: string[] = [];
  let size = 0;
  for (const id of new Set(ids)) {
    if (kept.length >= T3_WATCHED_ROWS_MAX) break;
    const quoted = sqlId(id);
    if (!quoted) continue;
    const bytes = Buffer.byteLength(quoted, 'utf8') + 1;
    if (size + bytes > T3_WATCHED_IDS_MAX_BYTES) continue;
    kept.push(quoted);
    size += bytes;
  }
  return kept.sort().join(',');
}

/**
 * One row that changes whenever T3 writes something an ask, a closed ask or a running thread depends
 * on, and stays the same while threads only work: T3 bumps a thread's time and adds tool calls on
 * every step. What agents hand on to threads of T3's own counts for none of it. Its parts, each read
 * through an index T3 keeps:
 * - runs: each queued or active run and its state, so a run that starts, fails or is interrupted shows;
 * - newest_run: the newest run row;
 * - requests: each open approval, question, secret request and user message, so one answered or
 *   cancelled in T3 shows;
 * - late_final: assistant items still open after their run ended;
 * - newest_message: the newest message outside an active run;
 * - recent_runs: the newest change to a message of the last 30 runs that have ended, so a final
 *   message written or rewritten after its run ended shows;
 * - user_messages: the newest user message and their count, so a reply sent in T3 shows;
 * - threads: counts and lengths of archive, delete, settle and move fields, and checksums of the
 *   titles, so a rename shows even to a title of the same length;
 * - active_asks: assistant messages of active runs that carry an ask, a draft or a closing block,
 *   with the state of the item that publishes each, so a draft written during a run shows;
 * - watched_items and watched_messages: the rows open cards and pending drafts rest on, read by key,
 *   so one changed, finished or removed shows.
 * Row numbers stand in for T3's IDs, which the reader may mask. `length(turn_item_id)` keeps SQLite
 * on the small index of open items.
 */
export function t3ChangeMarkSql(watched?: T3WatchedRows): string {
  const items = watchedIdList(watched?.turnItemIds ?? []);
  const messages = watchedIdList(watched?.messageIds ?? []);
  const markers = ASK_MARKERS.map((glob) => `m.payload_json GLOB '${glob}'`).join(' OR ');
  return `SELECT ${T3_CHANGE_MARK_TAG}
  (SELECT COALESCE(group_concat(rowid || ' ' || status), '') FROM orchestration_v2_projection_runs
    WHERE status IN ${ACTIVE_RUN_STATES} AND ${listedThreadSql('thread_id')}) AS runs,
  COALESCE((SELECT rowid FROM orchestration_v2_projection_runs WHERE ${listedThreadSql('thread_id')}
    ORDER BY rowid DESC LIMIT 1), 0) AS newest_run,
  (SELECT COALESCE(group_concat(rowid || ' ' || status || ' ' || length(turn_item_id)), '')
    FROM orchestration_v2_projection_turn_items WHERE status IN ${OPEN_ITEM_STATES} AND ${listedThreadSql('thread_id')}
    AND +type IN ('secret_request', 'user_input_request', 'approval_request', 'user_message')) AS requests,
  (SELECT COALESCE(group_concat(i.rowid), '') FROM orchestration_v2_projection_turn_items i
    WHERE i.status IN ${OPEN_ITEM_STATES} AND +i.type = 'assistant_message' AND ${listedThreadSql('i.thread_id')}
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
      WHERE r.run_id = i.run_id AND r.status IN ${ACTIVE_RUN_STATES})) AS late_final,
  (SELECT COALESCE((SELECT m.rowid FROM orchestration_v2_projection_messages m
    WHERE ${listedThreadSql('m.thread_id')} AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
      WHERE r.run_id = m.run_id AND r.status IN ${ACTIVE_RUN_STATES})
    ORDER BY m.rowid DESC LIMIT 1), 0)) AS newest_message,
  (SELECT COALESCE(MAX(m.updated_at), '') || ' ' || COUNT(*) FROM orchestration_v2_projection_runs r
    JOIN orchestration_v2_projection_messages m ON m.run_id = r.run_id
    WHERE r.rowid IN (SELECT rowid FROM orchestration_v2_projection_runs WHERE ${listedThreadSql('thread_id')}
      ORDER BY rowid DESC LIMIT 30)
    AND r.status NOT IN ${ACTIVE_RUN_STATES}) AS recent_runs,
  (SELECT COALESCE(MAX(updated_at), '') || ' ' || COUNT(*) FROM orchestration_v2_projection_messages
    WHERE role = 'user' AND ${listedThreadSql('thread_id')}) AS user_messages,
  (SELECT COUNT(*) || ' ' || total(archived_at IS NOT NULL) || ' ' || total(deleted_at IS NOT NULL)
    || ' ' || total(length(title)) || ' ' || total(unicode(title)) || ' ' || total(unicode(substr(title, -1)))
    || ' ' || total(unicode(substr(title, length(title) / 2 + 1, 1)) * unicode(substr(thread_id, -1)))
    || ' ' || total(length(title) * unicode(substr(thread_id, -2, 1)))
    || ' ' || total(length(COALESCE(json_extract(payload_json, '$.settledAt'), '')))
    || ' ' || total(length(COALESCE(json_extract(payload_json, '$.unsettledAt'), '')))
    || ' ' || total(length(COALESCE(json_extract(payload_json, '$.settledOverride'), '')))
    || ' ' || total(json_extract(payload_json, '$.handoff.state') = 'departed')
    FROM orchestration_v2_projection_threads WHERE ${listedThreadSql('thread_id')}) AS threads,
  (SELECT COALESCE(group_concat(m.rowid || ' ' || COALESCE(m.updated_at, '') || ' ' || length(m.payload_json) || ' '
    || COALESCE((SELECT group_concat(i.status) FROM orchestration_v2_projection_turn_items i
      WHERE i.run_id = m.run_id AND +i.type = 'assistant_message'
      AND json_extract(i.payload_json, '$.messageId') = m.message_id), '-')), '')
    FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_messages m ON m.run_id = r.run_id
    WHERE r.status IN ${ACTIVE_RUN_STATES} AND ${listedThreadSql('r.thread_id')} AND m.role = 'assistant' AND (${markers})) AS active_asks,
  ${items ? `(SELECT COUNT(*) || ' ' || COALESCE(group_concat(turn_item_id || ' ' || status || ' '
    || COALESCE(updated_at, '') || ' ' || length(payload_json)), '') FROM (SELECT * FROM orchestration_v2_projection_turn_items
    WHERE turn_item_id IN (${items}) ORDER BY turn_item_id))` : `''`} AS watched_items,
  ${messages ? `(SELECT COUNT(*) || ' ' || COALESCE(group_concat(message_id || ' ' || row || ' '
    || COALESCE(updated_at, '') || ' ' || size), '') FROM (SELECT message_id, rowid AS row, updated_at,
    length(payload_json) AS size FROM orchestration_v2_projection_messages
    WHERE message_id IN (${messages}) ORDER BY message_id))` : `''`} AS watched_messages`;
}

/**
 * Whether a message row is still part of the thread: not deleted, cancelled or rolled back, itself or
 * through its run. A rollback in T3 marks the run `rolled_back` and keeps its messages. A message can
 * name its run itself, or only through its turn item or the run that it started.
 */
export const liveMessageSql = (m: string) => `(COALESCE(json_extract(${m}.payload_json, '$.deletedAt'), '') = ''
  AND COALESCE(json_extract(${m}.payload_json, '$.cancelledAt'), '') = ''
  AND COALESCE(json_extract(${m}.payload_json, '$.canceledAt'), '') = ''
  AND lower(trim(COALESCE(json_extract(${m}.payload_json, '$.status'), ''))) NOT IN ('deleted', 'rolled_back', 'cancelled', 'canceled')
  AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
    WHERE r.run_id = ${m}.run_id AND r.status = 'rolled_back')
  AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items i
    LEFT JOIN orchestration_v2_projection_runs ir ON ir.run_id = i.run_id
    WHERE i.thread_id = ${m}.thread_id AND json_extract(i.payload_json, '$.messageId') = ${m}.message_id
    AND (i.status IN ('rolled_back', 'cancelled', 'canceled') OR ir.status = 'rolled_back'))
  AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs ur
    WHERE ur.thread_id = ${m}.thread_id AND json_extract(ur.payload_json, '$.userMessageId') = ${m}.message_id
    AND ur.status = 'rolled_back'))`;

/**
 * What the reader of closing blocks drops around a line: all that `trim()` removes in JavaScript, the
 * stars of bold text and what is left of the marks of a code fence. SQLite's own trim takes spaces only.
 */
const LINE_PADDING = [
  9, 11, 12, 13, 32, 42, 96, 126, 0xa0, 0x1680, ...Array.from({ length: 11 }, (_, i) => 0x2000 + i),
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];
/**
 * A message with DONE alone on a line, as in every closing block that says it. The reader leaves code
 * blocks out, so a fence ends a line too. A sentence that only mentions the word is left out, so a
 * hundred of those cannot fill the list.
 */
const DONE_LINE_SQL = `char(10) || ${LINE_PADDING.reduce(
  (text, code) => `replace(${text}, char(${code}), '')`,
  `replace(replace(json_extract(m.payload_json, '$.text'), '\`\`\`', char(10)), '~~~', char(10))`
)} || char(10) GLOB '*' || char(10) || 'DONE' || char(10) || '*'`;

/** The newest message of the thread that holds this draft, null when none does, or undefined when T3 cannot say. */
async function findDraftSource(config: RuntimeConfig, draft: CheckedDraft): Promise<string | null | undefined> {
  if (!isValidThreadId(draft.threadId)) return null;
  const { rows, error } = await withT3KeptReads(null, () => runT3Sql<{ id: string; text: string | null }>(
    config,
    `SELECT m.message_id AS id, json_extract(m.payload_json, '$.text') AS text FROM orchestration_v2_projection_messages m
     WHERE m.thread_id = '${draft.threadId.replace(/'/g, "''")}' AND m.role = 'assistant'
     AND m.payload_json GLOB '*Draft for*' AND ${liveMessageSql('m')}
     ORDER BY m.created_at DESC, m.rowid DESC LIMIT ${LATER_CANDIDATES}`,
    LATER_CANDIDATES
  ));
  return error ? undefined : rows.find((r) => holdsDraft({ text: String(r.text ?? '') }, draft))?.id ?? null;
}

/**
 * A note this server sent or tried, looked up in T3: by the ID it was given, and by its exact words since
 * the first try while T3 has not said that it went out, because the `t3` command gives it another ID.
 * `words` is what would go out now. T3 compares those itself, because the reader masks what looks like a
 * secret, such as a long link, and the hash of masked text fits nothing. The answer has the words T3
 * holds. `live` is false for a message that was rolled back or deleted. Null: T3 does not have it.
 * Undefined: T3 cannot say.
 */
export async function findOwnT3Message(
  config: RuntimeConfig,
  threadId: string,
  note: { messageId: string | null; replyId: string | null; messageHash: string; createdAt: string; toldAt: string | null },
  words: string
): Promise<{ id: string; live: boolean; words: string } | null | undefined> {
  const ids = watchedIdList([note.messageId, note.replyId].filter((id) => id !== null));
  const byWords = !note.toldAt || !note.messageId;
  const since = Date.parse(note.createdAt);
  if (!isValidThreadId(threadId) || (byWords ? !Number.isFinite(since) : !ids)) return undefined;
  const where = [ids && `m.message_id IN (${ids})`, byWords && `m.created_at >= '${new Date(since).toISOString()}'`]
    .filter(Boolean).join(' OR ');
  type Row = { id: string | null; text: string | null; known: number | string; same: number | string; live: number | string };
  const { rows, error } = await withT3KeptReads(null, () => runT3Sql<Row>(
    config,
    // One row more always comes back, so an empty answer is a failed read, not a missing message.
    `SELECT NULL AS id, NULL AS text, 0 AS known, 0 AS same, 0 AS live UNION ALL SELECT * FROM (
       SELECT m.message_id AS id, json_extract(m.payload_json, '$.text') AS text,
         ${ids ? `m.message_id IN (${ids})` : '0'} AS known,
         json_extract(m.payload_json, '$.text') = ${sqlId(words) ?? 'NULL'} AS same, ${liveMessageSql('m')} AS live
       FROM orchestration_v2_projection_messages m
       WHERE m.thread_id = '${threadId.replace(/'/g, "''")}' AND m.role = 'user' AND (${where})
       ORDER BY known DESC, m.created_at ASC, m.rowid ASC LIMIT 200)`,
    201
  ));
  if (error || rows.length === 0) return undefined;
  const found = rows.find((r) => r.id && (Number(r.known) === 1 || (byWords &&
    (Number(r.same) === 1 || hashReplyText(String(r.text ?? '')) === note.messageHash))));
  return found
    ? { id: found.id!, live: Number(found.live) === 1, words: Number(found.same) === 1 ? words : String(found.text ?? '') }
    : null;
}

/**
 * The check right before a draft goes to T3, read by ID. It refuses only on facts: the source message
 * is missing, deleted or rolled back, its thread is archived or deleted, or the source no longer holds
 * this draft word for word. It asks when something came after the draft that might matter: a live
 * message from the user that this server did not write (`ownMessageIds`), a newer draft for the same
 * person and channel, or a DONE from the agent. It names the newest such message. Otherwise it sends.
 * A draft stored without its source gets the newest message that holds it, and sends when none does.
 * Anything T3 cannot answer is 'unreadable'. Nothing is kept, so every try reads again.
 */
export async function t3DraftCheck(
  config: RuntimeConfig,
  draft: CheckedDraft,
  ownMessageIds: readonly string[] = []
): Promise<DraftCheck> {
  const { threadId } = draft;
  const sourceMessageId = draft.sourceMessageId ?? await findDraftSource(config, draft);
  if (sourceMessageId === null) return { verdict: 'send' };
  const message = sqlId(sourceMessageId ?? '');
  if (!isValidThreadId(threadId) || !message) return { verdict: 'unreadable' };
  const thread = threadId.replace(/'/g, "''");
  // Own messages the list cannot hold are left out, so they count as the user's: the check then asks.
  const own = watchedIdList(ownMessageIds);
  const after = `(SELECT created_at AS at, rowid AS row FROM orchestration_v2_projection_messages
      WHERE message_id = ${message} AND thread_id = '${thread}')`;
  const later = (kind: string, where: string, limit: number) => `SELECT * FROM (SELECT '${kind}' AS kind, m.message_id AS id,
      json_extract(m.payload_json, '$.text') AS text, m.created_at AS at, m.rowid AS row, NULL AS live
    FROM orchestration_v2_projection_messages m, ${after} s
    WHERE m.thread_id = '${thread}' AND (m.created_at > s.at OR (m.created_at = s.at AND m.rowid > s.row))
    AND ${liveMessageSql('m')} AND ${where}
    ORDER BY m.created_at DESC, m.rowid DESC LIMIT ${limit})`;
  type Row = { kind: string; id: string | null; text: string | null; at: string | null; row: number | null; live: number | string | null };
  // The first row always comes back, so an empty answer is a failed read, not a missing source.
  const { rows, error } = await withT3KeptReads(null, () => runT3Sql<Row>(
    config,
    `SELECT 'source' AS kind, NULL AS id, src.text, src.at, src.row, src.live
      FROM (SELECT 1) LEFT JOIN (SELECT json_extract(m.payload_json, '$.text') AS text, m.created_at AS at, m.rowid AS row,
          (${liveMessageSql('m')} AND EXISTS (SELECT 1 FROM orchestration_v2_projection_threads t
            WHERE t.thread_id = m.thread_id AND t.archived_at IS NULL AND t.deleted_at IS NULL)) AS live
        FROM orchestration_v2_projection_messages m
        WHERE m.message_id = ${message} AND m.thread_id = '${thread}') src ON 1
      UNION ALL ${later('user', `m.role = 'user'${own ? ` AND m.message_id NOT IN (${own})` : ''}`, 1)}
      UNION ALL ${later('draft', `m.role = 'assistant' AND m.payload_json GLOB '*Draft for*'`, LATER_CANDIDATES + 1)}
      UNION ALL ${later('done', `m.role = 'assistant' AND m.payload_json GLOB '*DONE*' AND ${DONE_LINE_SQL}`, LATER_CANDIDATES + 1)}`,
    1 + 1 + 2 * (LATER_CANDIDATES + 1)
  ));
  const source = rows.find((r) => r.kind === 'source');
  if (error || !source) return { verdict: 'unreadable' };
  return judgeDraft(draft, { words: { text: String(source.text ?? '') }, live: Number(source.live) === 1 },
    rows.flatMap((r): LaterMessage[] => (r === source || !r.id ? [] : [{
      kind: r.kind as LaterMessage['kind'], id: r.id, text: String(r.text ?? ''), at: r.at, row: Number(r.row),
    }])));
}

/**
 * Whether an alert for a card from this device's T3 may go out now, read by ID right before the
 * push: its thread is there, not archived, deleted or settled, the person's under an allowed title,
 * as the sync's check of open threads requires before it keeps a card open. For a request card the
 * thread may be an agent's, and the request is still active. With `answered` it is the person's by
 * what they answered there from here. A read that fails is 'unreadable', and the alert waits for a
 * later check.
 */
export async function t3AlertStillDue(
  config: RuntimeConfig,
  card: { threadId: string; requestId: string | null; answered: boolean }
): Promise<'due' | 'gone' | 'unreadable'> {
  const requestId = card.requestId === null ? null : sqlId(card.requestId);
  if (!isValidThreadId(card.threadId) || (card.requestId !== null && !requestId)) return 'unreadable';
  const thread = card.threadId.replace(/'/g, "''");
  const request = requestId
    ? `(SELECT status FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = ${requestId} AND thread_id = '${thread}')`
    : 'NULL';
  // The first row always comes back, with nulls for a thread that is gone.
  const { rows, error } = await withT3KeptReads(null, () => runT3Sql<{
    title: string | null; deleted: number | null; archived: number | null; settled: number | null;
    asks: number | null; request_status: string | null;
  }>(
    config,
    `SELECT t.title, t.deleted_at IS NOT NULL AS deleted, t.archived_at IS NOT NULL AS archived,
      ${SETTLED_THREAD_SQL} AS settled, ${requestId || card.answered || config.flowThreads?.has(card.threadId) ? TOP_THREAD_SQL : OWN_THREAD_SQL} AS asks,
      ${request} AS request_status
      FROM (SELECT 1) LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = '${thread}'`,
    1
  ));
  if (error || rows.length !== 1) return 'unreadable';
  const row = rows[0];
  if (row.title === null || row.title === undefined || Number(row.deleted) === 1) return 'gone';
  if (Number(row.archived) === 1 || Number(row.settled) === 1) return 'gone';
  if (Number(row.asks) !== 1) return 'gone';
  if (isExcludedThreadTitle(config, row.title) || isMetaThreadTitle(config, row.title)) return 'gone';
  if (card.requestId && !['waiting', 'pending', 'in_progress'].includes(String(row.request_status))) return 'gone';
  return 'due';
}

/** The fingerprint with no watched rows, as the first read of a new server makes it. */
export const T3_CHANGE_MARK_SQL = t3ChangeMarkSql();

const T3_CHANGE_MARK_COLUMNS = [
  'runs', 'newest_run', 'requests', 'late_final', 'newest_message', 'recent_runs', 'user_messages', 'threads',
  'active_asks', 'watched_items', 'watched_messages',
] as const;

/** How long answers kept against an unchanged fingerprint are reused before everything is read again. */
export const T3_KEPT_READ_MAX_AGE_MS = 5 * 60_000;
/** Stands for a fingerprint that is still being read, in one start with the first of the answers. */
export const T3_MARK_TO_COME = 'to come';

/**
 * Answers of T3 history reads kept against one fingerprint. They are reused while the fingerprint
 * holds and for `T3_KEPT_READ_MAX_AGE_MS` at most from the read that started them. While T3's files
 * did not change since that read, another one would say the same, and they are reused until the
 * oldest row they go with is an hour old. Both are timed on the monotonic clock, so a wall clock
 * moved back cannot keep them. Rows are copied on their way in and out, so a caller that changes its
 * rows changes only its own. A read that failed is never kept, and drops the rest, so the next pass
 * reads everything, also when the database file did not change since.
 */
export class T3KeptReads {
  private mark: string | null = null;
  /** T3's files as they were just before these answers were read. Null when T3 was writing to them. */
  private files: string | null = null;
  /** The same for the last time the fingerprint was read and still held. */
  private markFiles: string | null = null;
  /** When the first of these answers was read. */
  startedAt = 0;
  private oldest = 0;
  private readonly answers = new Map<string, Row[]>();
  /** How often a kept answer stood for a read. */
  reused = 0;
  /** Whether a read failed or a pass threw since the last pass that started from a fingerprint. */
  owed = false;

  /**
   * Whether the answers were read under `mark` and are young enough to reuse. `files` are T3's as they
   * were just before `mark` was read.
   */
  holds(mark: string | null, files: string | null = null, now = performance.now()): boolean {
    if (mark === null || this.mark !== mark || now < this.startedAt) return false;
    if (files !== null) this.markFiles = files;
    return files !== null && files === this.files ? now - this.oldest < T3_READ_ALL_MS : now - this.startedAt < T3_KEPT_READ_MAX_AGE_MS;
  }

  /** The fingerprint of these answers, when T3 wrote nothing since it was last read: a read would say the same. */
  markWhile(files: string | null): string | null {
    return files !== null && files === this.markFiles ? this.mark : null;
  }

  /** Drops every answer and keeps new ones under `mark`, which null stops. */
  start(mark: string | null, files: string | null = null, now = performance.now()): void {
    this.mark = mark;
    this.files = this.markFiles = files;
    this.startedAt = this.oldest = now;
    this.answers.clear();
    this.owed = false;
  }

  /** The fingerprint that was to come is here. Without one these answers are good only until T3 writes something. */
  named(mark: string | null): void {
    if (mark !== null && this.mark === T3_MARK_TO_COME) this.mark = mark;
  }

  /** These answers are used with rows read at `at`, so all of them are read again when those are. */
  goWith(at: number): void {
    this.oldest = Math.min(this.oldest, at);
  }

  /** Drops every answer, so the next pass reads everything, whether or not the database changed. */
  reset(): void {
    this.start(null);
    this.owed = true;
  }

  /** A read in this pass failed: nothing it or the reads after it answer is trusted next time. */
  failed(): void {
    this.reset();
  }

  static keyOf(query: string, maxRows: number): string {
    return `${maxRows}\0${query}`;
  }

  /** Whether a kept answer will stand for this read. */
  has(key: string): boolean {
    return this.mark !== null && this.answers.has(key);
  }

  get(key: string): Row[] | undefined {
    const answer = this.mark === null ? undefined : this.answers.get(key);
    if (answer) this.reused += 1;
    return answer?.map((row) => ({ ...row }));
  }

  set(key: string, rows: readonly Row[]): void {
    if (this.mark !== null) this.answers.set(key, rows.map((row) => ({ ...row })));
  }
}

const keptReadScope = new AsyncLocalStorage<T3KeptReads | null>();
/** For a pass over T3's history: whether the reader ran out of time for a part of it, and whether it goes on all the same. */
const passScope = new AsyncLocalStorage<{ late: boolean; insists: boolean }>();

/** Runs `fn` with its T3 history reads answered from `kept` where it holds them, and kept there. */
export function withT3KeptReads<T>(kept: T3KeptReads | null, fn: () => Promise<T>): Promise<T> {
  return keptReadScope.run(kept, fn);
}

/**
 * The fingerprint of what T3's asks depend on, keyed with the reader, database file and profile it
 * was read from. Null when it cannot be read, or comes back without every part: the caller counts
 * that as a change and reads everything. `along` reads it in one start with the answers it is to stand
 * for, and gives null when that cannot be: read by itself at the same time it could be newer than they are.
 */
export async function readT3ChangeMark(config: RuntimeConfig, watched?: T3WatchedRows, along = false): Promise<string | null> {
  if (!t3HistoryAvailable(config)) return null;
  const profile = readerProfileKey(config);
  if (!profile) return null;
  const query = t3ChangeMarkSql(watched);
  const answer = along
    ? await readWithOthers(config, { query, columns: T3_CHANGE_MARK_COLUMNS, maxRows: 1, ofAll: true })
    : await withT3KeptReads(null, () => runT3SqlDetailed<Row>(config, query, 1));
  if (!answer) return null;
  const { rows, error } = answer;
  const parts = error || rows.length !== 1 ? [] : T3_CHANGE_MARK_COLUMNS.map((column) => rows[0][column])
    .filter((value) => typeof value === 'string' || typeof value === 'number');
  const worked = parts.length === T3_CHANGE_MARK_COLUMNS.length;
  noteHistoryRead(config, worked);
  return worked ? `${profile}\0${JSON.stringify(parts)}` : null;
}

/** Reads in one start with the others of the same moment. Null when this one has to go alone. */
const readWithOthers = (config: RuntimeConfig, read: Parameters<typeof readTogether>[1], ms = READER_BOUNDS.runMs) =>
  readTogether(config, read, async (query, maxRows) => {
    const answer = await startReader(config, query, maxRows, ms);
    // A reader that hangs also keeps each of them waiting now, so the next check of it does not wait for that.
    if (answer.late) noteHistoryRead(config, false);
    return answer;
  });

/**
 * Asks T3's history. A read that names the `columns` of its answer goes in one start of the reader with
 * the others of the same moment.
 */
async function runT3SqlDetailed<T>(
  config: RuntimeConfig,
  query: string,
  maxRows = 400,
  { ms = READER_BOUNDS.runMs, columns, rest, noteFailure = true }: {
    ms?: number; columns?: readonly (keyof T & string)[]; rest?: boolean; noteFailure?: boolean;
  } = {}
): Promise<T3Answer<T>> {
  const clampedMaxRows = Math.max(1, Math.min(1000, Math.floor(maxRows)));
  // A host without the reader reads T3 through its own interface. Starting a missing program on
  // every sync only fails, and an error, never an empty answer, keeps every stored card as it is.
  if (!t3HistoryAvailable(config)) return { rows: [], error: 't3-history is not installed', stderr: '' };
  const pass = passScope.getStore();
  // A pass that lacks a part changes nothing, so it asks a busy computer for nothing more.
  if (pass?.late && !pass.insists) return outOfTime();
  // Inside a watch tick or the 30-second sync, an answer read under the same fingerprint is reused.
  // The check of the reader always runs: it tests the reader, not T3.
  const kept = query === LOCAL_HISTORY_CHECK ? null : keptReadScope.getStore() ?? null;
  const keptKey = T3KeptReads.keyOf(query, clampedMaxRows);
  const keptRows = kept?.get(keptKey);
  if (keptRows) return { rows: keptRows as T[], error: null, stderr: '' };
  const together = columns && await readWithOthers(config, { query, columns, maxRows: clampedMaxRows, rest, insists: pass?.insists }, ms);
  const answer = together || await startReader(config, query, clampedMaxRows, ms);
  if (pass && answer.late) pass.late = true;
  if (answer.error === null) {
    kept?.set(keptKey, answer.rows);
  } else {
    // Nothing this pass read is trusted next time, and the next check of the reader looks for itself.
    kept?.failed();
    if (noteFailure || answer.late) noteHistoryRead(config, false);
  }
  return answer as T3Answer<T>;
}

async function startReader(config: RuntimeConfig, query: string, maxRows: number, ms: number): Promise<T3Answer<Row>> {
  const failed = (error: string, stderr = '') => ({ rows: [], error, stderr });
  // The reader's own limit ends a slow query a few seconds inside the bound that kills it.
  const seconds = Math.max(1, Math.floor(ms / 1000) - 3);
  const started = performance.now();
  const run = await runReader(
    config,
    ['sql', '--json', ...t3HistoryDbArgs(config), '--max-rows', String(maxRows), '--timeout', String(seconds), query],
    ms
  );
  if (run.failure) return run.failure === 'timeout' ? outOfTime() : failed('t3-history sql failed');
  const stderr = run.stderr.trim();
  if (run.code === 0) {
    try {
      const rows = JSON.parse(run.stdout);
      return Array.isArray(rows) ? { rows, error: null, stderr: '' } : failed('Invalid T3 history response');
    } catch {
      return failed('t3-history sql failed');
    }
  }
  // t3-history sql --json exits with code 1, empty stderr, and explicit '[]' JSON stdout when a valid SELECT returns 0 rows.
  // A silent exit 1 with empty stdout ("") is an execution error, never zero rows.
  if (run.code === 1 && !stderr && run.stdout.trim() === '[]') return { rows: [], error: null, stderr: '' };
  // At its own limit the reader ends with an error in its own words, so the clock tells.
  if (performance.now() - started >= seconds * 1000) return { ...outOfTime(), stderr };
  // Errors can include a CLI command or a fragment of the response.
  return failed('t3-history sql failed', stderr);
}

/**
 * The read a check of local history makes: one row that reads every table and column the sync's
 * thread and message queries need, and JSON. Any SQLite file answers `SELECT 1`; only T3's own
 * database answers this. The turn items table is left out, because the sync reads an older T3
 * without it.
 */
export const LOCAL_HISTORY_CHECK = `SELECT 'ok' AS reader,
  (SELECT COUNT(*) FROM (SELECT thread_id, project_id, title, provider_instance_id, default_provider, updated_at,
    payload_json, archived_at, deleted_at FROM orchestration_v2_projection_threads LIMIT 1)) AS threads,
  (SELECT COUNT(*) FROM (SELECT thread_id, role, created_at, message_id, payload_json
    FROM orchestration_v2_projection_messages LIMIT 1)) AS messages,
  (SELECT COUNT(*) FROM (SELECT thread_id, completed_at, status FROM orchestration_v2_projection_runs LIMIT 1)) AS runs,
  json_extract('{"a":1}', '$.a') AS json`;

/** The one row the check expects. An answer without every column, such as a reader that answers anything with `reader: ok`, is no read. */
function readsT3Tables(row: Record<string, unknown> | undefined): boolean {
  if (!row || row.reader !== 'ok' || row.json !== 1) return false;
  return [row.threads, row.messages, row.runs].every((count) => count === 0 || count === 1);
}

/**
 * Reads this device's T3 history once through the reader and records whether that worked. Only a
 * reader that reads T3's own tables within the check's bound counts as working: one that is
 * installed but fails, hangs, a database without T3's tables, or an answer that is not the check's
 * row, is not used for compatibility mode or a pairing's local history.
 */
export function checkLocalHistory(config: RuntimeConfig): Promise<boolean> {
  return recordLocalHistoryCheck(config, async () => {
    const { rows, error } = await runT3SqlDetailed<Row>(config, LOCAL_HISTORY_CHECK, 1, { ms: READER_BOUNDS.checkMs });
    return error === null && rows.length === 1 && readsT3Tables(rows[0]);
  });
}

export async function runT3Sql<T>(
  config: RuntimeConfig,
  query: string,
  maxRows = 400,
  columns?: readonly (keyof T & string)[]
): Promise<Omit<T3Answer<T>, 'stderr'>> {
  const { rows, error, late } = await runT3SqlDetailed<T>(config, query, maxRows, { columns });
  return { rows, error, late };
}

function isLegacyRunsSchemaError(stderr: string): boolean {
  return /no such column:\s*(?:run_id|payload_json)\b/i.test(stderr);
}

function isMissingTurnItemsTableError(stderr: string): boolean {
  return /no such table:\s*orchestration_v2_projection_turn_items\b/i.test(stderr);
}

export async function checkThreadExclusionStatus(
  config: RuntimeConfig,
  threadId: string
): Promise<'allowed' | 'excluded' | 'unavailable'> {
  if (!isValidThreadId(threadId)) return 'excluded';
  if (config.excludeThreadTitlePatterns.length === 0) return 'allowed';
  const escaped = threadId.replace(/'/g, "''");
  const res = await runT3Sql<{ title: string }>(
    config,
    `SELECT title FROM orchestration_v2_projection_threads WHERE thread_id = '${escaped}' LIMIT 1`,
    1, ['title']
  );
  // Fail closed when exclusion policy cannot be verified, while preserving the outage distinction
  if (res.error) return 'unavailable';
  if (res.rows.length === 0) return 'allowed';
  return isExcludedThreadTitle(config, res.rows[0].title ?? '') ? 'excluded' : 'allowed';
}

export async function isThreadExcludedById(
  config: RuntimeConfig,
  threadId: string
): Promise<boolean> {
  return (await checkThreadExclusionStatus(config, threadId)) !== 'allowed';
}

// All thread queries alias the projection as t. Compare instants, including ISO offsets.
export const SETTLED_THREAD_SQL = `(
  COALESCE(json_extract(t.payload_json, '$.settledOverride'), '') = 'settled'
  OR (
    NULLIF(json_extract(t.payload_json, '$.settledAt'), '') IS NOT NULL AND (
      json_extract(t.payload_json, '$.unsettledAt') IS NULL
      OR julianday(json_extract(t.payload_json, '$.unsettledAt')) < julianday(json_extract(t.payload_json, '$.settledAt'))
    )
  )
)`;

/** `threadOwner` in the reader's words, but for the titles: a thread that no other one opened a part of its work in, and that is still here. */
export const TOP_THREAD_SQL = `(
  json_extract(t.payload_json, '$.parentThreadId') IS NULL
  AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
  AND json_extract(t.payload_json, '$.delegatedFrom') IS NULL
  AND COALESCE(json_extract(t.payload_json, '$.handoff.state'), '') != 'departed'
  AND ${listedThreadSql('t.thread_id')}
)`;

/** The person opened it in T3. A scheduled task of theirs opens a thread in their name each time, and nobody was there. */
export const OPENED_IN_T3_SQL = `(json_extract(t.payload_json, '$.createdBy') IS 'user' AND t.thread_id NOT LIKE 'thread:project:%')`;
/** Or they opened it with T3's command. Then the first message has the thread's own name, and says of nobody that they sent it. */
const OPENED_SQL = `(${OPENED_IN_T3_SQL} OR EXISTS (SELECT 1 FROM orchestration_v2_projection_messages own
  WHERE own.message_id = t.thread_id AND own.thread_id = t.thread_id AND own.role = 'user'
    AND json_extract(own.payload_json, '$.senderThreadId') IS NULL
    AND json_extract(own.payload_json, '$.linkedSender') IS NULL
    AND json_extract(own.payload_json, '$.scheduledTaskId') IS NULL))`;
/**
 * The messages the person wrote in a thread. T3 writes some in their name by itself, and marks them: those of a
 * scheduled task, and the one that makes a long conversation shorter.
 */
const OWN_MESSAGES_SQL = `FROM orchestration_v2_projection_messages own
  WHERE own.thread_id = t.thread_id AND own.role = 'user'
    AND json_extract(own.payload_json, '$.createdBy') = 'user'
    AND json_extract(own.payload_json, '$.scheduledTaskId') IS NULL
    AND json_extract(own.payload_json, '$.idleCompaction') IS NULL`;
/** A thread that is the person's: they opened it, or they wrote in it. */
export const OWN_THREAD_SQL = `(${TOP_THREAD_SQL} AND (${OPENED_SQL} OR EXISTS (SELECT 1 ${OWN_MESSAGES_SQL})))`;

interface RawThreadRow {
  has_active_run: number;
  has_window_ask?: number;
  has_scoped_reply?: number;
  has_unread?: number;
  recent: number;
  thread_id: string;
  project_id: string;
  title: string;
  provider_instance_id: string | null;
  default_provider: string;
  updated_at: string;
  payload_json: string;
  archived_at?: string | null;
  deleted_at?: string | null;
  msg_count: number;
  total_threads: number;
  /** When the person first wrote in a thread that they did not open, or empty when T3 has nothing of theirs there. */
  own_since?: string | null;
  /** The number of the newest event T3 recorded for the thread. Null on a T3 without its event log. */
  last_event?: number | null;
  /** The number of the newest event of all. */
  log_end?: number | null;
  /** The number of the last change T3 made to its own tables, as an update of T3 brings. */
  tables_version?: number | null;
}
const THREAD_COLUMNS = [
  'thread_id', 'project_id', 'title', 'provider_instance_id', 'default_provider', 'updated_at', 'payload_json', 'archived_at', 'deleted_at',
  'total_threads', 'recent', 'has_active_run', 'has_window_ask', 'has_scoped_reply', 'has_unread', 'msg_count', 'own_since', 'last_event', 'log_end', 'tables_version',
] as const satisfies readonly (keyof RawThreadRow)[];

/** Rows with their text as the rules read it. Drafts that lie in a part the reader left out come later. */
function withCollectedTexts(rows: RawCollectedMsgRow[]): RawCollectedMsgRow[] {
  for (const row of rows) {
    if (typeof row?.text !== 'string') continue;
    const { text, drafts } = collected(row.text);
    row.text = text;
    if (drafts && !row.drafts_length) row.drafts = drafts;
  }
  return rows;
}

type LongRow = Pick<RawCollectedMsgRow, 'thread_id' | 'created_at' | 'message_id' | 'drafts_length' | 'text'>;
/** What tells a very long message from the others. The reader can mask its ID like theirs. */
const longKey = (row: LongRow) => `${row.thread_id} ${row.created_at} ${row.message_id} ${row.drafts_length}`;
/** The drafts in very long messages of T3's history, as long as the reader brings those messages. */
const longDraftsOf = new WeakMap<RuntimeConfig, Map<string, { says: string; drafts: readonly DraftBlock[] }>>();

/**
 * The history reader brings only the start and the end of a very long message, so its drafts are read once more
 * by where it stands. Returns how many messages could not be read again: of those only the drafts in that start and
 * end are known, and the next pass tries again.
 */
async function readLongDrafts(config: RuntimeConfig, rows: readonly RawCollectedMsgRow[]): Promise<number> {
  const long = rows.filter((row) => row.drafts_length && !row.is_streaming);
  const before = longDraftsOf.get(config);
  const known: NonNullable<typeof before> = new Map();
  longDraftsOf.set(config, known);
  /** What the drafts were read under. T3 can change a message in place. */
  const saysOf = (row: RawCollectedMsgRow) => `${row.msg_updated_at} ${row.text}`;
  const batches: { places: string[]; size: number }[] = [];
  for (const row of long) {
    const kept = before?.get(longKey(row));
    if (kept?.says === saysOf(row)) {
      known.set(longKey(row), kept);
      continue;
    }
    const place = `(${sqlId(row.thread_id)}, ${sqlId(row.created_at)})`;
    const size = Math.min(row.drafts_length!, MAX_DRAFT_TEXT);
    const last = batches.at(-1);
    if (last && last.size + size <= MAX_DRAFT_TEXT && last.places.length < 50) {
      last.places.push(place);
      last.size += size;
    } else batches.push({ places: [place], size });
  }
  // Kept as drafts, so not once more as the reader's answer. Two messages can have been written in the same moment.
  const answers = await withT3KeptReads(null, () => runWithConcurrency(batches, T3_SQL_BATCH_CONCURRENCY, ({ places }) =>
    runT3Sql<LongRow>(config, `SELECT thread_id, created_at, message_id, length(text) - instr(text, '${DRAFT_START}') + 1 AS drafts_length,
        substr(text, instr(text, '${DRAFT_START}'), ${MAX_DRAFT_TEXT + 1}) AS text
      FROM (SELECT thread_id, created_at, message_id, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
        WHERE (thread_id, created_at) IN (VALUES ${places.join(', ')}) AND role = 'assistant')
      WHERE instr(text, '${DRAFT_START}') > 0`, places.length + 10)));
  const texts = new Map(answers.flatMap((answer) => answer.rows).map((row) => [longKey(row), row.text]));
  for (const row of long) {
    const text = texts.get(longKey(row));
    if (typeof text === 'string') known.set(longKey(row), { says: saysOf(row), drafts: draftsIn(text) });
    row.drafts = known.get(longKey(row))?.drafts;
  }
  return long.filter((row) => !row.drafts).length;
}

/** A thread whose steps T3 keeps, and whether an agent's messages are among them. */
interface StepsOfThread {
  thread_id: string;
  has_assistant: number;
}

interface RawWorkerRow {
  parent_id: string;
  title: string;
  status: string;
  updated_at: string;
}

/** The project as T3 has it now, or null when T3's history cannot be read. */
export async function lookupActiveT3Project(
  config: RuntimeConfig,
  projectId: string
): Promise<{ exists: boolean; excluded: boolean; title: string | null } | null> {
  if (!isValidProjectId(projectId)) {
    return { exists: false, excluded: true, title: null };
  }
  const escaped = projectId.replace(/'/g, "''");
  const res = await runT3Sql<{ project_id: string; title: string }>(
    config,
    `SELECT project_id, title FROM projection_projects WHERE project_id = '${escaped}' AND deleted_at IS NULL AND archived_at IS NULL LIMIT 1`
  );
  if (res.error) return null;
  if (res.rows.length === 0) return { exists: false, excluded: false, title: null };
  const title = res.rows[0].title ?? '';
  return {
    exists: true,
    excluded: isExcludedThreadTitle(config, title),
    title,
  };
}

/** Whether a message can be looked up by this ID. T3's own ones carry `%3A` and run long, so no shape is asked for. */
export const isMessageId = (id: string): boolean => id.length <= 1400 && sqlId(id) !== null;

const T3_DB_CANDIDATES = [
  'statev2.sqlite',
  'statev2.sqlite-wal',
  'state.sqlite',
  'state.sqlite-wal',
  'projection.sqlite',
  'projection.sqlite-wal',
];

/** Readers see what SQLite wrote to the file a moment later, and some disks keep time in whole seconds. */
const T3_WRITE_SHOWN_MS = 2000;

function t3Files(config: RuntimeConfig): { signature: string; writtenAt: number } | null {
  if (!config.t3DataDir) return null;
  const parts: string[] = [];
  let writtenAt = 0;
  for (const name of T3_DB_CANDIDATES) {
    try {
      const st = fs.statSync(path.join(config.t3DataDir, name), { bigint: true });
      parts.push(`${name}:${st.mtimeNs.toString()}:${st.size.toString()}`);
      writtenAt = Math.max(writtenAt, Number(st.mtimeMs));
    } catch {
      // file absent or unreadable
    }
  }
  return parts.length > 0 ? { signature: parts.join('|'), writtenAt } : null;
}

/** When T3 last wrote to its database, by the clock of this computer. */
export function t3WrittenAt(config: RuntimeConfig): number | null {
  return t3Files(config)?.writtenAt ?? null;
}

/**
 * Lightweight read-only filesystem signature (mtime + size) of T3's SQLite/WAL files
 * under `config.t3DataDir`. Returns null when no known DB file exists in `t3DataDir`.
 * The `-shm` file is left out: whoever reads the database writes to it.
 */
export function getT3DbChangeSignature(config: RuntimeConfig): string | null {
  return t3Files(config)?.signature ?? null;
}

/**
 * The same, or null while T3's last write is so new that a read may not see it yet. Only what was
 * read after that counts as read from the files with this signature.
 */
export function t3FilesAtRest(config: RuntimeConfig): string | null {
  const files = t3Files(config);
  return files && Date.now() - files.writtenAt >= T3_WRITE_SHOWN_MS ? files.signature : null;
}

export interface UserMessageDeliverySignals {
  turnItem?: {
    inputIntent?: string | null;
    status?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
    queuePosition?: number | null;
    promotedToSteer?: boolean;
  } | null;
  run?: {
    status?: string | null;
    startedAt?: string | null;
    workStartedAt?: string | null;
    completedAt?: string | null;
    queuePosition?: number | null;
    queueHeld?: boolean;
  } | null;
  messagePayload?: {
    inputIntent?: string | null;
    startedAt?: string | null;
    queuePosition?: number | null;
    promotedToSteer?: boolean;
  } | null;
  threadHasActiveRun?: boolean;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

const STARTED_OR_TERMINAL_RUN_STATUSES = new Set([
  'running',
  'starting',
  'preparing',
  'waiting',
  'completed',
  'failed',
  'interrupted',
  'cancelled',
  'canceled',
  'rolled_back',
]);

/**
 * Classifies a T3 user message as `'queued'` or `'sent'`.
 *
 * IMPORTANT: In T3's `orchestration_v2_projection_turn_items`, `inputIntent = 'queued_turn'`
 * persists even AFTER the queued turn starts and completes. Never classify as `'queued'` solely
 * from `inputIntent === 'queued_turn'`: require that the turn has NOT started yet (`startedAt == null`
 * and its correlated run is not running/starting/completed) AND it has an explicit queued signal
 * (`run.status === 'queued'`, `queuePosition != null`, `queueHeld === true`, or `queued_turn`
 * waiting behind an active/starting run).
 */
export function classifyUserMessageDeliveryState(
  signals: UserMessageDeliverySignals
): UserMessageDeliveryState {
  const { turnItem, run, messagePayload, threadHasActiveRun } = signals;
  const inputIntent =
    nonEmptyString(turnItem?.inputIntent) ?? nonEmptyString(messagePayload?.inputIntent);

  if (
    turnItem?.promotedToSteer ||
    messagePayload?.promotedToSteer ||
    inputIntent === 'promoted_queued_to_steer' ||
    inputIntent === 'steer'
  ) {
    return 'sent';
  }

  const runStatus = (run?.status ?? '').trim().toLowerCase();
  const runStartedAt = nonEmptyString(run?.startedAt) ?? nonEmptyString(run?.workStartedAt);
  const runCompletedAt = nonEmptyString(run?.completedAt);

  if (
    run &&
    (runCompletedAt !== null ||
      runStartedAt !== null ||
      STARTED_OR_TERMINAL_RUN_STATUSES.has(runStatus))
  ) {
    return 'sent';
  }

  const itemStartedAt =
    nonEmptyString(turnItem?.startedAt) ??
    nonEmptyString(turnItem?.completedAt) ??
    nonEmptyString(messagePayload?.startedAt);
  if (itemStartedAt !== null) {
    return 'sent';
  }

  const queuePos =
    finiteNumber(turnItem?.queuePosition) ??
    finiteNumber(run?.queuePosition) ??
    finiteNumber(messagePayload?.queuePosition);

  if (run && runStatus === 'queued' && runCompletedAt === null) {
    return 'queued';
  }
  if (queuePos !== null) {
    return 'queued';
  }
  if (run && run.queueHeld === true && runCompletedAt === null) {
    return 'queued';
  }
  const itemStatus = (turnItem?.status ?? '').trim().toLowerCase();
  if (itemStatus === 'queued') {
    return 'queued';
  }
  if (
    (inputIntent === 'queued_turn' || itemStatus === 'pending') &&
    Boolean(threadHasActiveRun)
  ) {
    return 'queued';
  }
  return 'sent';
}

interface RawTimelineMsgRow extends RawMsgRow {
  run_id?: string | null;
  msg_updated_at?: string | null;
  is_truncated?: number;
  is_streaming?: number;
  is_by_program?: number;
  msg_started_at?: string | null;
  msg_queue_position?: number | string | null;
  msg_input_intent?: string | null;
}

const TIMELINE_COLUMNS = [
  'message_id', 'thread_id', 'run_id', 'role', 'created_by', 'created_at', 'msg_started_at', 'msg_queue_position',
  'msg_input_intent', 'msg_updated_at', 'is_streaming', 'is_by_program', 'is_truncated', 'text',
] as const satisfies readonly (keyof RawTimelineMsgRow)[];

export async function latestAssistantAt(config: RuntimeConfig, threadId: string): Promise<string | undefined> {
  if (!isValidThreadId(threadId)) return undefined;
  const { rows } = await runT3Sql<{ created_at: string }>(config,
    `SELECT created_at FROM orchestration_v2_projection_messages
     WHERE thread_id = '${threadId}' AND role = 'assistant' ORDER BY created_at DESC LIMIT 1`);
  return rows[0]?.created_at;
}

interface RawHeldRunRefRow {
  run_id: string;
  user_message_id: string | null;
  run_begun: string | null;
}
const HELD_RUN_REF_COLUMNS = [
  'run_id', 'user_message_id', 'run_begun',
] as const satisfies readonly (keyof RawHeldRunRefRow)[];

const INACTIVE_TURN_STATUSES = new Set(['deleted', 'rolled_back', 'cancelled', 'canceled']);

/** Whether T3 ended a run before its agent began: its message was taken out of the queue, or the run failed or was stopped at the start. */
function neverBegan(run: { run_id: string; status: string; started_at: string | null; work_started_at: string | null } | null | undefined,
  messages: readonly { role: string; run_id?: string | null }[]): boolean {
  return run != null && ['cancelled', 'canceled', 'deleted', 'failed', 'interrupted'].includes(run.status.trim().toLowerCase()) &&
    nonEmptyString(run.started_at) === null && nonEmptyString(run.work_started_at) === null &&
    (isMasked(run.run_id) || !messages.some((m) => m.role === 'assistant' && m.run_id === run.run_id));
}

export interface ThreadTimelineResult {
  messages: ThreadMessageItem[];
  /** Waited user messages written before this page whose run began inside it, for display only. */
  held?: ThreadMessageItem[];
  activeRun: ActiveRunInfo | null;
  /** T3's runs or steps could not be read, so it may not say that an agent works, or that a message was deleted. */
  partial?: boolean;
}

export async function collectActiveRunsByThread(config: RuntimeConfig): Promise<{
  activeRunsByThread: Map<string, ActiveRunInfo>;
  queuedRunsByThread: Map<string, string[]>;
  runsMetadataError: string | null;
}> {
  const activeRunsByThread = new Map<string, ActiveRunInfo>();
  const queuedRunsByThread = new Map<string, string[]>();
  const res = await runT3SqlDetailed<{
    run_id: string;
    thread_id: string;
    status: string;
    requested_at: string;
    provider: string | null;
    started_at: string | null;
  }>(
    config,
    `SELECT
      run_id,
      thread_id,
      status,
      requested_at,
      provider,
      COALESCE(
        json_extract(payload_json, '$.startedAt'),
        json_extract(payload_json, '$.workStartedAt'),
        requested_at
      ) AS started_at
    FROM orchestration_v2_projection_runs
    WHERE completed_at IS NULL
      AND status IN ('running', 'starting', 'queued')
    ORDER BY
      CASE status WHEN 'running' THEN 0 WHEN 'starting' THEN 1 ELSE 2 END,
      requested_at DESC
    LIMIT 250`,
    250, { columns: ['run_id', 'thread_id', 'status', 'requested_at', 'provider', 'started_at'] }
  );
  if (res.error) {
    return {
      activeRunsByThread,
      queuedRunsByThread,
      runsMetadataError: isLegacyRunsSchemaError(res.stderr) ? null : res.error,
    };
  }
  for (const r of res.rows) {
    if (
      !r ||
      typeof r.run_id !== 'string' ||
      typeof r.thread_id !== 'string' ||
      typeof r.status !== 'string'
    ) {
      continue;
    }
    if (r.status === 'running' || r.status === 'starting') {
      if (!activeRunsByThread.has(r.thread_id)) {
        const startedAt = nonEmptyString(r.started_at) ?? nonEmptyString(r.requested_at) ?? new Date().toISOString();
        activeRunsByThread.set(r.thread_id, {
          runId: r.run_id,
          status: r.status,
          startedAt,
          provider: nonEmptyString(r.provider),
        });
      }
    } else if (r.status === 'queued') {
      const list = queuedRunsByThread.get(r.thread_id) ?? [];
      list.push(r.run_id);
      queuedRunsByThread.set(r.thread_id, list);
    }
  }
  return { activeRunsByThread, queuedRunsByThread, runsMetadataError: null };
}

/** Run statuses whose completion time does not mean an agent started a queued message. */
const UNSTARTED_END_STATUSES = new Set(['failed', 'interrupted', 'rolled_back', 'deleted']);
const runBegunOf = (
  r: Pick<RawRunMetaRow, 'status' | 'started_at' | 'work_started_at' | 'completed_at' | 'payload_completed_at'>
): string | null =>
  nonEmptyString(r.started_at) ??
  nonEmptyString(r.work_started_at) ??
  (UNSTARTED_END_STATUSES.has((r.status ?? '').trim().toLowerCase())
    ? null
    : nonEmptyString(r.completed_at ?? r.payload_completed_at));

export async function getThreadTimelineMessagesWithMeta(
  config: RuntimeConfig,
  threadId: string,
  limit = 20,
  beforeIso?: string,
  beforeId?: string,
  opts?: { includeHeld?: boolean }
): Promise<ThreadTimelineResult | null> {
  if (!isValidThreadId(threadId) || (beforeId !== undefined && !isMessageId(beforeId))) return null;
  const safeLimit = Math.max(1, Math.min(40, Math.floor(limit)));
  const includeHeld = Boolean(opts?.includeHeld);
  const originalBeforeIso = beforeIso && Number.isFinite(Date.parse(beforeIso)) ? beforeIso : undefined;
  const originalBeforeId = originalBeforeIso ? beforeId : undefined;
  const messages: ThreadMessageItem[] = [];
  const heldCandidates: ThreadMessageItem[] = [];
  let activeRun: ActiveRunInfo | null | undefined;
  let partial = false;
  // Filtered projection rows do not consume a place on the page. Advance by the
  // last raw row even when an entire batch consists of deleted turns.
  while (messages.length < safeLimit) {
    const batch = await readTimelineBatch(config, threadId, safeLimit, beforeIso, beforeId, includeHeld);
    if (!batch) return null;
    if (activeRun === undefined) activeRun = batch.activeRun;
    partial ||= batch.partial;
    const take = safeLimit - messages.length;
    messages.push(...batch.messages.slice(0, take));
    if (includeHeld) {
      for (const m of batch.messages.slice(take)) {
        if (m.begunAt) heldCandidates.push(m);
      }
      if (batch.held?.length) heldCandidates.push(...batch.held);
    }
    if (messages.length === safeLimit || !batch.next) break;
    const next = batch.next;
    if (!Number.isFinite(Date.parse(next.created_at)) || !next.message_id ||
        (beforeIso === next.created_at && beforeId === next.message_id)) return null;
    beforeIso = next.created_at;
    beforeId = next.message_id;
  }
  const ordered = messages.reverse();
  if (!includeHeld || ordered.length === 0 || heldCandidates.length === 0) {
    return { messages: ordered, activeRun: activeRun ?? null, partial };
  }
  const oldest = ordered[0];
  const inPage = new Set(ordered.map((m) => m.id));
  const upper = originalBeforeIso ? { createdAt: originalBeforeIso, id: originalBeforeId ?? '' } : null;
  const heldById = new Map<string, ThreadMessageItem>();
  for (const h of heldCandidates) {
    if (inPage.has(h.id) || !h.begunAt) continue;
    if (inOrder({ createdAt: h.createdAt, id: h.id }, oldest) >= 0) continue;
    const begunPlace = { createdAt: h.begunAt, id: h.id };
    if (inOrder(begunPlace, oldest) < 0) continue;
    if (upper && (originalBeforeId ? inOrder(begunPlace, upper) >= 0 : h.begunAt >= originalBeforeIso!)) continue;
    heldById.set(h.id, h);
  }
  const held = [...heldById.values()].sort(inOrder);
  return { messages: ordered, ...(held.length ? { held } : {}), activeRun: activeRun ?? null, partial };
}

/** The threads whose runs the reader had no time for when they were read last. */
const withoutRuns = new Set<string>();
const HELD_BATCH_LIMIT = 250;
const HELD_MAX_PAGES = 20;
const HELD_MSG_CHUNK = 100;

const NOT_AUTOMATED = `message_id NOT LIKE 'scheduled-task-message:%' AND COALESCE(json_extract(payload_json, '$.scheduledTaskId'),
  json_extract(payload_json, '$.senderThreadId'), json_extract(payload_json, '$.linkedSender'),
  json_extract(payload_json, '$.idleCompaction')) IS NULL`;

/** Match before selecting a page. A receipt spent on an older reply cannot claim a later echo. */
async function dispatchedForReading(config: RuntimeConfig, thread: string, receipts: DispatchedReplyRecord[]) {
  const matched: (DispatchedReplyRecord & { at: string })[] = [];
  let pending = receipts;
  let after = '';
  while (pending.length) {
    const page = await runT3Sql<DispatchTurn>(config, `SELECT message_id, role, created_at,
        json_extract(payload_json, '$.createdBy') AS created_by, json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages WHERE thread_id = ${thread} AND role = 'user' AND ${NOT_AUTOMATED}
        AND json_extract(payload_json, '$.createdBy') = 'agent' ${after}
      ORDER BY created_at, message_id LIMIT 200`, 200, ['message_id', 'role', 'created_at', 'created_by', 'text']);
    if (page.error) throw new Error('Could not check the replies sent from the Inbox.');
    const found = matchDispatchedReplies(page.rows, pending, false);
    for (const [i, receipt] of found) matched.push({ ...receipt, messageId: page.rows[i].message_id, at: page.rows[i].created_at });
    if (page.rows.length < 200) break;
    const spent = new Set(found.values());
    pending = pending.filter((r) => !spent.has(r));
    const last = page.rows.at(-1)!;
    after = `AND (created_at, message_id) > (${sqlId(last.created_at)}, ${sqlId(last.message_id)})`;
  }
  return matched;
}

/**
 * Read just the inline tool results. Older installations have no such column. Any other failure
 * leaves a gap, so a caller must protect replies whose preceding question might be in that gap.
 */
export async function shownInThread(config: RuntimeConfig, threadId: string, recentOnly = false) {
  const lines: ThreadMessageItem[] = [];
  // A tool can finish after one started later. Date a gap by completion, and break ties by ordinal.
  const time = "COALESCE(json_extract(payload_json, '$.completedAt'), json_extract(payload_json, '$.startedAt'), updated_at)";
  const order = recentOnly ? 'finished DESC, ordinal DESC' : 'ordinal DESC';
  const limit = recentOnly ? 256 : 32_000;
  let before = '';
  for (;;) {
    // Exclude unrelated results before they cross the reader's output limit. A 4,000-character
    // text can occur twice in an MCP envelope. Only a result accepted by shownText uses a slot.
    const { rows, error, stderr } = await runT3SqlDetailed<{ payload_json: string; ordinal: number; finished: string }>(config, `
      SELECT payload_json, ordinal, ${time} AS finished FROM orchestration_v2_projection_turn_items AS step
      WHERE thread_id = ${sqlId(threadId)} AND inline_work_output >= 0 AND inline_work_output = 1
        AND type = 'dynamic_tool' AND status = 'completed' AND length(CAST(payload_json AS BLOB)) <= 49152
        AND (json_extract(payload_json, '$.toolName') = 'execute' OR instr(json_extract(payload_json, '$.toolName'), 'send_to_user') > 0)
        AND instr(payload_json, 'sentMessage') > 0
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs AS run
          WHERE run.thread_id = step.thread_id AND run.run_id = step.run_id AND run.status = 'rolled_back')
        ${before} ORDER BY ${order} LIMIT 256`, 256, { noteFailure: false });
    if (error) {
      const legacy = isMissingTurnItemsTableError(stderr) || /no such column:\s*inline_work_output\b/i.test(stderr);
      return { lines, complete: legacy };
    }
    for (const row of rows) {
      try {
        const line = shownText(JSON.parse(row.payload_json));
        if (!line) continue;
        if (lines.length === limit) return { lines, complete: false, gapUntil: line.createdAt };
        lines.push(line);
      } catch { return { lines, complete: false }; }
    }
    if (rows.length < 256) return { lines, complete: true };
    const { ordinal, finished } = rows.at(-1)!;
    if (!Number.isSafeInteger(ordinal) || (recentOnly && !finished)) return { lines, complete: false };
    const next = recentOnly ? `AND (${time}, ordinal) < (${sqlId(finished)}, ${ordinal})` : `AND ordinal < ${ordinal}`;
    if (before === next) return { lines, complete: false };
    before = next;
  }
}

/** Page back to the ask, including the middle of a long run of scheduled checks. */
export async function messagesForReading(config: RuntimeConfig, threadId: string, askId: string, recent: number, receipts: DispatchedReplyRecord[] = []) {
  if (!isValidThreadId(threadId) || !isMessageId(askId) || !Number.isSafeInteger(recent) || recent <= 0) return null;
  let messages: ThreadMessageItem[] = [];
  let cursor: RawTimelineMsgRow | undefined;
  let ask = -1;
  let activeRun: ActiveRunInfo | null = null;
  let partial = false;
  do {
    // Messages, two run lists, turn items and eleven fixed rows fit in one 1,000-row read.
    const page = await readTimelineBatch(config, threadId, 247, cursor?.created_at, cursor?.message_id, false, { wholePage: true });
    if (!page) return null;
    if (!cursor) activeRun = page.activeRun;
    partial ||= page.partial;
    const at = page.messages.findIndex(({ id }) => id === askId);
    if (at >= 0) ask = messages.length + at;
    messages.push(...page.messages);
    if (ask >= 0 && messages.length >= recent) {
      messages.length = Math.max(ask + 1, recent);
      break;
    }
    if (page.next && (!page.next.created_at || !page.next.message_id || page.next.message_id === cursor?.message_id)) return null;
    cursor = page.next;
  } while (cursor);
  const thread = sqlId(threadId)!;
  const sent = await dispatchedForReading(config, thread, receipts);
  messages = markOperatorMessages(messages.reverse(), sent);
  // A password request outside the page matters for the first three replies, including command replies.
  const cli = sent.filter(({ at }) => at < messages[0]?.createdAt).slice(-3).map((r) => sqlId(r.messageId!));
  const person = `role = 'user' AND ${NOT_AUTOMATED} AND (json_extract(payload_json, '$.createdBy') = 'user'
    ${cli.length ? `OR message_id IN (${cli.join(',')})` : ''})`;
  const shown = await shownInThread(config, threadId, true);
  const earlier = new Map<string, string[]>();
  const unknownPrevious = new Set<string>();
  let repliesAfterGap = 0;
  // Only the first replies can depend on a request outside the page.
  const replies = messages.filter((m) => m.role === 'user' && !m.byProgram && (m.createdBy === 'user' || m.sentByOperator) && isMessageId(m.id)).slice(0, 3).map(({ id }) => sqlId(id));
  if (replies.length) {
    const history = await runT3Sql<{ message_id: string; text: string | null; since: string; answered: number }>(config, `WITH previous AS (
      SELECT created_at FROM orchestration_v2_projection_messages
        WHERE thread_id = ${thread} AND ${person} AND created_at < (SELECT created_at FROM orchestration_v2_projection_messages
          WHERE thread_id = ${thread} AND message_id = ${replies[0]})
        ORDER BY created_at DESC, message_id DESC LIMIT 3
      ), boundary AS (
        SELECT COALESCE((SELECT created_at FROM previous ORDER BY created_at DESC LIMIT 1 OFFSET 2), '') AS since,
          (SELECT COUNT(*) FROM previous WHERE created_at > ${shown.gapUntil ? sqlId(shown.gapUntil) : 'NULL'}) AS answered)
      SELECT message_id, since, answered, CASE WHEN role = 'assistant' THEN COALESCE(json_extract(payload_json, '$.text'), '') END AS text
      FROM orchestration_v2_projection_messages, boundary WHERE thread_id = ${thread}
        AND (role = 'assistant' OR message_id IN (${replies.join(',')})) AND created_at >= since
        AND created_at <= (SELECT created_at FROM orchestration_v2_projection_messages
          WHERE thread_id = ${thread} AND message_id = ${replies.at(-1)})
      ORDER BY created_at DESC, message_id DESC LIMIT 256`, 256, ['message_id', 'text', 'since', 'answered']);
    let before: string[] | undefined;
    for (const { message_id, text } of history.rows) {
      if (text == null) earlier.set(message_id, before = []);
      else before?.push(text);
    }
    // Only steps before the page need carrying forward. Those on it count at their own place.
    const since = history.rows[0]?.since;
    repliesAfterGap = history.rows[0]?.answered ?? 0;
    const first = messages[0]?.writtenAt ?? messages[0]?.createdAt;
    if (since !== undefined && before) {
      for (const line of shown.lines) if (line.createdAt >= since && line.createdAt < first) before.push(line.text);
    }
    for (const { id } of messages) {
      if (replies.includes(sqlId(id)) && (!earlier.has(id) || (history.rows.length === 256 && earlier.get(id) === before))) unknownPrevious.add(id);
    }
  }
  if (!shown.complete) {
    // Earlier steps matter only until the person has replied three times after the last missing step.
    const gap = shown.gapUntil;
    let left = 3 - repliesAfterGap;
    for (const line of messages) {
      if (line.role !== 'user' || !left) continue;
      unknownPrevious.add(line.id);
      if (gap && (line.writtenAt ?? line.createdAt) > gap && !line.byProgram && (line.createdBy === 'user' || line.sentByOperator)) left--;
    }
  }
  return { messages, activeRun, partial, earlier, unknownPrevious, shown: shown.lines };
}

/** Those of these messages that the timeline of a thread shows, however old they are. Null when that cannot be read. */
export async function messagesOfThread(config: RuntimeConfig, threadId: string, ids: readonly string[]): Promise<ThreadMessageItem[] | null> {
  const only = ids.flatMap((id) => (isMessageId(id) ? [sqlId(id)] : []));
  if (!isValidThreadId(threadId) || !only.length) return [];
  const batch = await readTimelineBatch(config, threadId, only.length, undefined, undefined, false, { only: only.join(',') });
  return batch && !batch.partial ? batch.messages : null;
}

async function readTimelineBatch(
  config: RuntimeConfig, threadId: string, safeLimit: number, beforeIso?: string, beforeId?: string, includeHeld = false,
  { only, wholePage }: { only?: string; wholePage?: boolean } = {}
) {
  const fetchLimit = wholePage ? safeLimit : safeLimit + 16;
  const metadataLimit = Math.max(120, fetchLimit);
  const escaped = threadId.replace(/'/g, "''");
  const time = beforeIso && Number.isFinite(Date.parse(beforeIso)) ? beforeIso.replaceAll("'", "''") : null;
  const escapedBeforeId = beforeId ? beforeId.replaceAll("'", "''") : null;
  const beforeClause = !time ? '' : escapedBeforeId
    ? `AND (created_at < '${time}' OR (created_at = '${time}' AND message_id < '${escapedBeforeId}'))`
    : `AND created_at < '${time}'`;
  const rows = `FROM orchestration_v2_projection_messages
      WHERE thread_id = '${escaped}'
        AND COALESCE(TRIM(json_extract(payload_json, '$.text')), '') != ''
        ${beforeClause} ${only ? `AND message_id IN (${only})` : ''}
      ORDER BY created_at DESC, message_id DESC
      LIMIT ${fetchLimit}`;
  const selectMsgColumns = `SELECT
        message_id,
        thread_id,
        json_extract(payload_json, '$.runId') AS run_id,
        role,
        json_extract(payload_json, '$.createdBy') AS created_by,
        created_at,
        json_extract(payload_json, '$.startedAt') AS msg_started_at,
        json_extract(payload_json, '$.queuePosition') AS msg_queue_position,
        json_extract(payload_json, '$.inputIntent') AS msg_input_intent,
        json_extract(payload_json, '$.updatedAt') AS msg_updated_at,
        COALESCE(json_extract(payload_json, '$.streaming'), 0) AS is_streaming,
        COALESCE(json_extract(payload_json, '$.scheduledTaskId'), json_extract(payload_json, '$.senderThreadId'),
          json_extract(payload_json, '$.linkedSender'), json_extract(payload_json, '$.idleCompaction')) IS NOT NULL AS is_by_program,
        CASE
          WHEN length(COALESCE(json_extract(payload_json, '$.text'), '')) > 24000 THEN 1
          ELSE 0
        END AS is_truncated,
        CASE
          WHEN length(COALESCE(json_extract(payload_json, '$.text'), '')) > 24000
          THEN substr(json_extract(payload_json, '$.text'), 1, 10000) || char(10) || '${CUT_MARK}' || char(10) || substr(json_extract(payload_json, '$.text'), -13500)
          ELSE COALESCE(json_extract(payload_json, '$.text'), '')
        END AS text`;
  const runBegunExpr = (alias = '') => {
    const p = alias ? `${alias}.` : '';
    return `COALESCE(
        NULLIF(TRIM(json_extract(${p}payload_json, '$.startedAt')), ''),
        NULLIF(TRIM(json_extract(${p}payload_json, '$.workStartedAt')), ''),
        CASE WHEN LOWER(COALESCE(${p}status, '')) NOT IN ('failed', 'interrupted', 'rolled_back', 'deleted')
          THEN COALESCE(NULLIF(TRIM(${p}completed_at), ''), NULLIF(TRIM(json_extract(${p}payload_json, '$.completedAt')), ''))
          ELSE NULL END
      )`;
  };
  const runBegunSql = runBegunExpr();
  const heldRunBegunSql = runBegunExpr('r');
  const heldMsgIdSql = `COALESCE(NULLIF(TRIM(json_extract(r.payload_json, '$.userMessageId')), ''), hm.message_id)`;
  const heldFromSql = `FROM orchestration_v2_projection_runs r
          LEFT JOIN orchestration_v2_projection_messages hm
            ON NULLIF(TRIM(json_extract(r.payload_json, '$.userMessageId')), '') IS NULL
            AND hm.thread_id = r.thread_id
            AND hm.role = 'user'
            AND (hm.run_id = r.run_id OR json_extract(hm.payload_json, '$.runId') = r.run_id)`;
  const heldRunBeforeClause = !time ? '' : escapedBeforeId
    ? `AND (${heldRunBegunSql} < '${time}' OR (${heldRunBegunSql} = '${time}' AND ${heldMsgIdSql} < '${escapedBeforeId}'))`
    : `AND ${heldRunBegunSql} < '${time}'`;
  const runColNames = RUN_COLUMNS.join(', ');
  // Active runs, earliest eligible starts per row message, and newest row runs are separated inside one
  // UNION ALL query so a deep queue or many retries never crowd out cancellations or earliest starts.
  const [res, runsRes, turnItemsRes, presenceRes, heldRunsFirstRes] = await Promise.all([
    runT3Sql<RawTimelineMsgRow>(
      config,
      `${selectMsgColumns}
      ${rows}`,
      fetchLimit, TIMELINE_COLUMNS
    ),
    runT3Sql<RawRunMetaRow>(
      config,
      `SELECT * FROM (
        SELECT ${RUN_CELLS}
        FROM orchestration_v2_projection_runs
        WHERE thread_id = '${escaped}'
          AND completed_at IS NULL
          AND status IN ('running', 'starting')
        ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, requested_at DESC
        LIMIT 10
      )
      UNION ALL
      SELECT * FROM (
        SELECT ${runColNames} FROM (
          SELECT ${RUN_CELLS},
            ROW_NUMBER() OVER (
              PARTITION BY json_extract(payload_json, '$.userMessageId')
              ORDER BY ${runBegunSql} ASC, run_id ASC
            ) AS _rn
          FROM orchestration_v2_projection_runs
          WHERE thread_id = '${escaped}'
            AND json_extract(payload_json, '$.userMessageId') IN (SELECT message_id ${rows})
            AND ${runBegunSql} IS NOT NULL
        ) WHERE _rn = 1
      )
      UNION ALL
      SELECT * FROM (
        SELECT ${RUN_CELLS}
        FROM orchestration_v2_projection_runs
        WHERE thread_id = '${escaped}'
          AND (run_id IN (SELECT json_extract(payload_json, '$.runId') ${rows})
            OR json_extract(payload_json, '$.userMessageId') IN (SELECT message_id ${rows}))
        ORDER BY requested_at DESC
        LIMIT ${metadataLimit}
      )`,
      10 + metadataLimit + fetchLimit, RUN_COLUMNS
    ),
    runT3Sql<RawTurnItemMetaRow>(
      config,
      `SELECT ${STEP_CELLS}
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = '${escaped}'
        AND type IN ('user_message', 'assistant_message')
        AND (json_extract(payload_json, '$.messageId') IN (SELECT message_id ${rows})
          OR turn_item_id IN (SELECT message_id ${rows}))
      LIMIT ${metadataLimit}`,
      metadataLimit, STEP_COLUMNS
    ),
    runT3Sql<{ present?: number }>(
      config,
      `SELECT 1 AS present
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = '${escaped}'
        AND type IN ('user_message', 'assistant_message', 'reasoning', 'command_execution', 'checkpoint', 'dynamic_tool')
      LIMIT 1`,
      1, ['present']
    ),
    includeHeld
      ? runT3Sql<RawHeldRunRefRow>(
          config,
          `SELECT
            r.run_id,
            ${heldMsgIdSql} AS user_message_id,
            ${heldRunBegunSql} AS run_begun
          ${heldFromSql}
          WHERE r.thread_id = '${escaped}'
            AND ${heldMsgIdSql} IS NOT NULL
            AND ${heldRunBegunSql} >= (SELECT MIN(created_at) FROM (SELECT created_at ${rows}))
            ${heldRunBeforeClause}
            AND ${heldMsgIdSql} NOT IN (SELECT message_id FROM (SELECT message_id ${rows}))
          ORDER BY ${heldRunBegunSql} DESC, r.run_id DESC, ${heldMsgIdSql} DESC
          LIMIT ${HELD_BATCH_LIMIT}`,
          HELD_BATCH_LIMIT, HELD_RUN_REF_COLUMNS
        )
      : Promise.resolve(null),
  ]);
  // Without its steps a message that was taken back would show again.
  if (res.error || turnItemsRes.late || presenceRes.late) return null;
  const runsLate = Boolean(runsRes.late);
  const runsError = Boolean(runsRes.error);
  // Without its runs an agent at work would show at rest, so the thread is read again first.
  if (!runsLate) withoutRuns.delete(threadId);
  else if (!withoutRuns.has(threadId)) {
    withoutRuns.add(threadId);
    return null;
  }

  const runsByRunId = new Map<string, RawRunMetaRow>();
  const runsByUserMsgId = new Map<string, RawRunMetaRow[]>();
  const addRun = (r: RawRunMetaRow) => {
    if (!r || typeof r.run_id !== 'string' || typeof r.status !== 'string') return;
    if (!runsByRunId.has(r.run_id)) runsByRunId.set(r.run_id, r);
    const uMsgId = nonEmptyString(r.user_message_id);
    if (uMsgId) {
      const list = runsByUserMsgId.get(uMsgId) ?? [];
      if (!list.some((existing) => existing.run_id === r.run_id)) {
        list.push(r);
        runsByUserMsgId.set(uMsgId, list);
      }
    }
  };
  let activeRun: ActiveRunInfo | null = null;
  if (!runsError) {
    const activeCandidates: RawRunMetaRow[] = [];
    for (const r of runsRes.rows) {
      if (!r || typeof r.run_id !== 'string' || typeof r.status !== 'string') continue;
      addRun(r);
      if (r.completed_at == null && (r.status === 'running' || r.status === 'starting') &&
          !activeCandidates.some((c) => c.run_id === r.run_id)) {
        activeCandidates.push(r);
      }
    }
    if (activeCandidates.length > 0) {
      activeCandidates.sort((a, b) => {
        const rankA = a.status === 'running' ? 0 : 1;
        const rankB = b.status === 'running' ? 0 : 1;
        if (rankA !== rankB) return rankA - rankB;
        return Date.parse(b.requested_at) - Date.parse(a.requested_at);
      });
      const chosen = activeCandidates[0];
      activeRun = {
        runId: chosen.run_id,
        status: chosen.status as 'running' | 'starting',
        startedAt:
          nonEmptyString(chosen.started_at) ??
          nonEmptyString(chosen.work_started_at) ??
          nonEmptyString(chosen.requested_at) ??
          new Date().toISOString(),
        provider: nonEmptyString(chosen.provider),
      };
    }
  }

  const turnItemByMsgId = new Map<string, RawTurnItemMetaRow>();
  const addTurnItem = (ti: RawTurnItemMetaRow) => {
    if (
      !ti ||
      typeof ti.turn_item_id !== 'string' ||
      (ti.type !== 'user_message' && ti.type !== 'assistant_message')
    ) {
      return;
    }
    const msgKey = nonEmptyString(ti.message_id) ?? ti.turn_item_id;
    if (!turnItemByMsgId.has(msgKey)) {
      turnItemByMsgId.set(msgKey, ti);
    }
    if (!turnItemByMsgId.has(ti.turn_item_id)) {
      turnItemByMsgId.set(ti.turn_item_id, ti);
    }
  };
  if (!turnItemsRes.error) {
    for (const ti of turnItemsRes.rows) addTurnItem(ti);
  }

  const threadUsesTurnItems =
    !presenceRes.error && presenceRes.rows.some((r) => Number(r?.present) === 1);
  // A failed lookup cannot prove that every item in this page was deleted.
  if (threadUsesTurnItems && turnItemsRes.error) return null;

  const pickRunForMessage = (
    m: RawTimelineMsgRow,
    ti: RawTurnItemMetaRow | undefined
  ): RawRunMetaRow | null => {
    const directId = nonEmptyString(m.run_id);
    if (directId && runsByRunId.has(directId)) return runsByRunId.get(directId)!;
    const tiRunId = nonEmptyString(ti?.run_id);
    if (tiRunId && runsByRunId.has(tiRunId)) return runsByRunId.get(tiRunId)!;
    const tiTurnId = nonEmptyString(ti?.turn_id);
    if (tiTurnId && runsByRunId.has(tiTurnId)) return runsByRunId.get(tiTurnId)!;
    const byMsg = runsByUserMsgId.get(m.message_id);
    if (byMsg && byMsg.length > 0) {
      const preferred = byMsg.find(
        (r) => r.status !== 'cancelled' && r.status !== 'canceled' && r.status !== 'rolled_back'
      );
      return preferred ?? byMsg[0];
    }
    return null;
  };

  const buildItem = (m: RawTimelineMsgRow, withBegun: boolean): ThreadMessageItem | null => {
    const text = (m.text ?? '').trim();
    if (!text) return null;
    const role: ThreadMessageItem['role'] =
      m.role === 'user' || m.role === 'assistant' ? m.role : 'system';
    const ti = turnItemByMsgId.get(m.message_id);
    const run = pickRunForMessage(m, ti);
    const runStatus = (run?.status ?? '').trim().toLowerCase();
    const runStartedAt = nonEmptyString(run?.started_at) ?? nonEmptyString(run?.work_started_at);
    const tiStatus = (ti?.status ?? '').trim().toLowerCase();
    const tiStartedAt = nonEmptyString(ti?.started_at) ?? nonEmptyString(ti?.completed_at);

    // Exclude rolled-back runs, deleted/cancelled retained turn items, and cancelled unstarted queued messages.
    if (run && runStatus === 'rolled_back') return null;
    if (ti && INACTIVE_TURN_STATUSES.has(tiStatus)) return null;
    if (
      role === 'user' &&
      run &&
      (runStatus === 'cancelled' || runStatus === 'canceled') &&
      runStartedAt === null &&
      tiStartedAt === null
    ) {
      return null;
    }

    const deliveryState: UserMessageDeliveryState | undefined =
      role === 'user'
        ? classifyUserMessageDeliveryState({
            turnItem: ti
              ? {
                  inputIntent: ti.input_intent,
                  status: ti.status,
                  startedAt: ti.started_at,
                  completedAt: ti.completed_at,
                  queuePosition: finiteNumber(ti.queue_position),
                  promotedToSteer: Boolean(ti.promoted_to_steer) || Boolean(ti.promoted_to_steering),
                }
              : null,
            run: run
              ? {
                  status: run.status,
                  startedAt: run.started_at,
                  workStartedAt: run.work_started_at,
                  completedAt: run.completed_at ?? run.payload_completed_at,
                  queuePosition: finiteNumber(run.queue_position),
                  queueHeld: Boolean(run.queue_held),
                }
              : null,
            messagePayload: {
              inputIntent: m.msg_input_intent,
              startedAt: m.msg_started_at,
              queuePosition: finiteNumber(m.msg_queue_position),
            },
            threadHasActiveRun: activeRun !== null,
          })
        : undefined;

    // When this thread uses T3 turn_items projections, messages removed from turn_items
    // (deleted in T3) disappear immediately — while keeping active queued user messages
    // (which do not get a turn_item until started), starting runs, streaming assistant
    // turns, and agent-injected internal user notifications.
    if (threadUsesTurnItems && !ti) {
      if (role === 'user') {
        const isStartingUnprojected =
          run !== null &&
          run.completed_at == null &&
          (runStatus === 'starting' || runStatus === 'preparing');
        const isInternalAgentMsg = m.created_by === 'agent';
        if (deliveryState !== 'queued' && !isStartingUnprojected && !isInternalAgentMsg) {
          return null;
        }
      } else if (role === 'assistant') {
        if (!Boolean(m.is_streaming)) {
          return null;
        }
      }
    }

    let begunAt: string | undefined;
    if (withBegun && !runsError && role === 'user' && deliveryState !== 'queued') {
      const ownBegun = (runsByUserMsgId.get(m.message_id) ?? [])
        .flatMap((r) => runBegunOf(r) ?? [])
        .sort()[0] ?? null;
      const fallbackBegun = run && runStatus !== 'queued' ? runBegunOf(run) : null;
      const begun = ownBegun ?? fallbackBegun;
      if (begun && begun > m.created_at) begunAt = begun;
    }

    return {
      id: m.message_id,
      runId: m.run_id,
      role,
      createdBy: m.created_by,
      ...(m.created_by === 'user' && (m.is_by_program || isScheduledPrompt(m.message_id)) ? { byProgram: true as const } : {}),
      createdAt: m.created_at,
      ...(begunAt ? { begunAt } : {}),
      ...(role === 'assistant' && m.msg_updated_at ? { finishedAt: m.msg_updated_at } : {}),
      text,
      truncated: Boolean(m.is_truncated),
      ...(deliveryState ? { deliveryState } : {}),
    };
  };

  const kept: ThreadMessageItem[] = [];
  for (const m of res.rows) {
    const item = buildItem(m, includeHeld);
    if (!item) continue;
    kept.push(item);
    if (!includeHeld && kept.length >= safeLimit) break;
  }

  let held: ThreadMessageItem[] | undefined;
  let heldPartial = Boolean(heldRunsFirstRes?.error);
  if (includeHeld && !runsError && heldRunsFirstRes && !heldRunsFirstRes.error && heldRunsFirstRes.rows.length > 0 && res.rows.length > 0) {
    const inRowsIds = new Set(res.rows.map((r) => r.message_id));
    const allHeldRuns: RawHeldRunRefRow[] = [...heldRunsFirstRes.rows];
    let pageRows = heldRunsFirstRes.rows;
    const minWrittenAt = res.rows.at(-1)?.created_at;
    let pages = 1;
    // Page through every matching run by (run_begun, run_id) so a large burst of waited notes is never silently clipped.
    while (pageRows.length === HELD_BATCH_LIMIT && pages < HELD_MAX_PAGES) {
      const last = pageRows.at(-1);
      const lastBegun = nonEmptyString(last?.run_begun);
      const lastRunId = nonEmptyString(last?.run_id);
      const lastMsgId = nonEmptyString(last?.user_message_id);
      if (!minWrittenAt || !lastBegun || !lastRunId || !lastMsgId) {
        heldPartial = true;
        break;
      }
      const nextRes = await runT3Sql<RawHeldRunRefRow>(
        config,
        `SELECT
          r.run_id,
          ${heldMsgIdSql} AS user_message_id,
          ${heldRunBegunSql} AS run_begun
        ${heldFromSql}
        WHERE r.thread_id = '${escaped}'
          AND ${heldMsgIdSql} IS NOT NULL
          AND ${heldRunBegunSql} >= '${minWrittenAt.replaceAll("'", "''")}'
          ${heldRunBeforeClause}
          AND (${heldRunBegunSql} < '${lastBegun.replaceAll("'", "''")}'
            OR (${heldRunBegunSql} = '${lastBegun.replaceAll("'", "''")}' AND (r.run_id < '${lastRunId.replaceAll("'", "''")}'
              OR (r.run_id = '${lastRunId.replaceAll("'", "''")}' AND ${heldMsgIdSql} < '${lastMsgId.replaceAll("'", "''")}'))))
        ORDER BY ${heldRunBegunSql} DESC, r.run_id DESC, ${heldMsgIdSql} DESC
        LIMIT ${HELD_BATCH_LIMIT}`,
        HELD_BATCH_LIMIT, HELD_RUN_REF_COLUMNS
      );
      if (nextRes.error) {
        heldPartial = true;
        break;
      }
      allHeldRuns.push(...nextRes.rows);
      pageRows = nextRes.rows;
      pages++;
    }
    if (pageRows.length === HELD_BATCH_LIMIT) heldPartial = true;

    const heldMsgIds = [...new Set(
      allHeldRuns.map((r) => nonEmptyString(r.user_message_id)).filter((id): id is string => typeof id === 'string' && !inRowsIds.has(id))
    )];
    held = [];
    for (let offset = 0; offset < heldMsgIds.length; offset += HELD_MSG_CHUNK) {
      const chunk = heldMsgIds.slice(offset, offset + HELD_MSG_CHUNK);
      const chunkIdsSql = chunk.map((id) => `'${id.replaceAll("'", "''")}'`).join(', ');
      const chunkMetaCap = chunk.length * 4;
      const [chunkMsgsRes, chunkRunsRes, chunkTurnItemsRes] = await Promise.all([
        runT3Sql<RawTimelineMsgRow>(
          config,
          `${selectMsgColumns}
          FROM orchestration_v2_projection_messages
          WHERE thread_id = '${escaped}'
            AND role = 'user'
            AND COALESCE(TRIM(json_extract(payload_json, '$.text')), '') != ''
            ${beforeClause}
            AND message_id IN (${chunkIdsSql})
          ORDER BY created_at DESC, message_id DESC
          LIMIT ${chunk.length}`,
          chunk.length, TIMELINE_COLUMNS
        ),
        runT3Sql<RawRunMetaRow>(
          config,
          `SELECT * FROM (
            SELECT ${runColNames} FROM (
              SELECT ${RUN_CELLS},
                ROW_NUMBER() OVER (
                  PARTITION BY json_extract(payload_json, '$.userMessageId')
                  ORDER BY ${runBegunSql} ASC, run_id ASC
                ) AS _rn
              FROM orchestration_v2_projection_runs
              WHERE thread_id = '${escaped}'
                AND json_extract(payload_json, '$.userMessageId') IN (${chunkIdsSql})
                AND ${runBegunSql} IS NOT NULL
            ) WHERE _rn = 1
          )
          UNION ALL
          SELECT * FROM (
            SELECT ${RUN_CELLS}
            FROM orchestration_v2_projection_runs
            WHERE thread_id = '${escaped}'
              AND json_extract(payload_json, '$.userMessageId') IN (${chunkIdsSql})
            ORDER BY requested_at DESC
            LIMIT ${chunkMetaCap}
          )`,
          chunk.length + chunkMetaCap, RUN_COLUMNS
        ),
        threadUsesTurnItems
          ? runT3Sql<RawTurnItemMetaRow>(
              config,
              `SELECT ${STEP_CELLS}
              FROM orchestration_v2_projection_turn_items
              WHERE thread_id = '${escaped}'
                AND type = 'user_message'
                AND (json_extract(payload_json, '$.messageId') IN (${chunkIdsSql})
                  OR turn_item_id IN (${chunkIdsSql}))
              LIMIT ${chunkMetaCap}`,
              chunkMetaCap, STEP_COLUMNS
            )
          : Promise.resolve(null),
      ]);
      if (chunkMsgsRes.error || chunkRunsRes.error || (threadUsesTurnItems && chunkTurnItemsRes?.error)) {
        heldPartial = true;
        continue;
      }
      for (const r of chunkRunsRes.rows) addRun(r);
      if (chunkTurnItemsRes) {
        for (const ti of chunkTurnItemsRes.rows) addTurnItem(ti);
      }
      const missingRunIds = [...new Set(
        chunkMsgsRes.rows
          .map((m) => nonEmptyString(m.run_id))
          .filter((id): id is string => typeof id === 'string' && !runsByRunId.has(id))
      )];
      if (missingRunIds.length) {
        const missingSql = missingRunIds.map((id) => `'${id.replaceAll("'", "''")}'`).join(', ');
        const extraRunsRes = await runT3Sql<RawRunMetaRow>(
          config,
          `SELECT ${RUN_CELLS}
          FROM orchestration_v2_projection_runs
          WHERE thread_id = '${escaped}'
            AND run_id IN (${missingSql})
          LIMIT ${missingRunIds.length}`,
          missingRunIds.length, RUN_COLUMNS
        );
        if (extraRunsRes.error) {
          heldPartial = true;
          continue;
        }
        for (const r of extraRunsRes.rows) addRun(r);
      }
      for (const m of chunkMsgsRes.rows) {
        const item = buildItem(m, true);
        if (item?.begunAt) held.push(item);
      }
    }
  }

  return {
    messages: kept,
    ...(held?.length ? { held } : {}),
    activeRun,
    partial: Boolean(runsError || turnItemsRes.error || presenceRes.error || heldPartial),
    next: res.rows.length === fetchLimit ? res.rows.at(-1) : undefined,
  };
}

export async function getThreadTimelineMessages(
  config: RuntimeConfig,
  threadId: string,
  limit = 20,
  beforeIso?: string,
  beforeId?: string
): Promise<ThreadMessageItem[] | null> {
  const result = await getThreadTimelineMessagesWithMeta(config, threadId, limit, beforeIso, beforeId);
  return result ? result.messages : null;
}

/** One message with its whole text. Null when T3's history cannot be read, undefined when the thread has none with this ID. */
export async function getThreadSingleMessage(
  config: RuntimeConfig,
  threadId: string,
  messageId: string
): Promise<ThreadMessageItem | null | undefined> {
  if (!isValidThreadId(threadId) || !isMessageId(messageId)) return undefined;
  const escThread = threadId.replace(/'/g, "''");
  const escMsg = messageId.replace(/'/g, "''");
  const res = await runT3Sql<RawTimelineMsgRow>(
    config,
    `SELECT
      message_id,
      thread_id,
      json_extract(payload_json, '$.runId') AS run_id,
      role,
      json_extract(payload_json, '$.createdBy') AS created_by,
      created_at,
      CASE
        WHEN length(COALESCE(json_extract(payload_json, '$.text'), '')) > 500000 THEN 1
        ELSE 0
      END AS is_truncated,
      substr(COALESCE(json_extract(payload_json, '$.text'), ''), 1, 500000) AS text
    FROM orchestration_v2_projection_messages
    WHERE thread_id = '${escThread}'
      AND message_id = '${escMsg}'
    LIMIT 1`
  );
  if (res.error) return null;
  if (res.rows.length === 0) return undefined;
  const m = res.rows[0];
  return {
    id: m.message_id,
    runId: m.run_id,
    role: m.role === 'user' || m.role === 'assistant' ? m.role : 'system',
    createdBy: m.created_by,
    createdAt: m.created_at,
    text: (m.text ?? '').trim(),
    truncated: Boolean(m.is_truncated),
  };
}

/**
 * Validate cached IDs against T3. Only explicit settlement or an excluded origin
 * closes an ask. An absent row can also mean a partial history read. In the threads of `agents`
 * only T3 itself asks a person. Those of `answered` are the person's by what they answered there from here.
 */
export async function findInactiveThreadIds(
  config: RuntimeConfig,
  threadIds: string[],
  answered: ReadonlyMap<string, string>
): Promise<{ nonUser: Set<string>; agents: Set<string>; settled: Set<string>; settledAt?: Map<string, string> }> {
  const nonUser = new Set<string>();
  const agents = new Set<string>();
  const settled = new Set<string>();
  const settledAt = new Map<string, string>();
  // Sorted, so the same threads make the same queries and a kept answer can be reused.
  const validIds = Array.from(new Set(threadIds)).filter((id) => isValidThreadId(id)).sort();

  for (let i = 0; i < validIds.length; i += 50) {
    const chunk = validIds.slice(i, i + 50);
    const idList = chunk.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const res = await runT3Sql<{
      thread_id: string;
      title: string | null;
      top: number;
      own: number;
      archived_at: string | null;
      deleted_at: string | null;
      settled: number;
      settled_at: string | null;
    }>(
      config,
      `SELECT
        thread_id,
        title,
        ${TOP_THREAD_SQL} AS top,
        ${OWN_THREAD_SQL} AS own,
        archived_at,
        deleted_at,
        ${SETTLED_THREAD_SQL} AS settled,
        json_extract(payload_json, '$.settledAt') AS settled_at
      FROM orchestration_v2_projection_threads t
      WHERE thread_id IN (${idList})`
    );
    // A computer that has no time for one of them has none for the next.
    if (res.late) break;
    if (res.error) continue;
    for (const r of res.rows) {
      const title = r.title ?? '';
      const isArchivedOrDeleted = r.archived_at != null || r.deleted_at != null;
      if (r.settled === 1 || isArchivedOrDeleted) {
        settled.add(r.thread_id);
        const times = [r.settled === 1 ? r.settled_at : null, r.archived_at, r.deleted_at].map((at) => Date.parse(at ?? ''));
        const latest = Math.max(...times.filter(Number.isFinite));
        if (Number.isFinite(latest)) settledAt.set(r.thread_id, new Date(latest).toISOString());
      } else if (r.top !== 1 || isExcludedThreadTitle(config, title) || isMetaThreadTitle(config, title)) {
        nonUser.add(r.thread_id);
      } else if (r.own !== 1 && !answered.has(r.thread_id) && !config.flowThreads?.has(r.thread_id)) {
        agents.add(r.thread_id);
      }
    }
  }
  return { nonUser, agents, settled, settledAt };
}

/**
 * Checks which of `threadIds` have `deleted_at IS NOT NULL` (`deleted`) or are absent from
 * `orchestration_v2_projection_threads` (`missing`). `complete` is false on read error or timeout.
 */
export async function findDeletedThreadIds(
  config: RuntimeConfig,
  threadIds: readonly string[]
): Promise<{ deleted: Set<string>; missing: Set<string>; complete: boolean }> {
  const deleted = new Set<string>();
  const missing = new Set<string>();
  let complete = true;
  const validIds = Array.from(new Set(threadIds)).filter((id) => isValidThreadId(id)).sort();
  for (let i = 0; i < validIds.length; i += 50) {
    const chunk = validIds.slice(i, i + 50);
    const idList = chunk.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const res = await withT3KeptReads(null, () =>
      runT3Sql<{ thread_id: string; deleted_at: string | null }>(
        config,
        `SELECT thread_id, deleted_at FROM orchestration_v2_projection_threads WHERE thread_id IN (${idList})`
      )
    );
    if (res.late || res.error) {
      complete = false;
      break;
    }
    const present = new Map(res.rows.map((r) => [r.thread_id, r.deleted_at]));
    for (const id of chunk) {
      if (!present.has(id)) missing.add(id);
      else if (present.get(id) != null) deleted.add(id);
    }
  }
  return { deleted, missing, complete };
}

export interface LatestHumanMessageInfo {
  messageId: string;
  createdAt: string;
  text: string;
}

export interface ThreadEvalMessage {
  /** When T3 gave the agent the words, which can be later than when the person wrote them. */
  run_started_at?: string | null;
  message_id: string;
  role: string;
  created_by: string | null;
  created_at: string;
  text: string | null;
  /** The drafts in it, when `text` leaves something out and all of it was read. */
  drafts?: readonly DraftBlock[];
  /** The run T3 names on it. Words of a person and what the agent answers to them carry the same one. */
  run_id?: string | null;
  /** When an agent's message was finished, or when a person changed one of theirs that waited in T3's queue. */
  msg_updated_at?: string | null;
}

/** A question that was closed on its card, or opened again there by hand. */
export interface CardMark {
  cardId?: string;
  fingerprint: string;
  askMessageId: string | null;
  draftIds?: readonly string[];
  at: string;
  open: boolean;
  /** It closed with its pull request, at the time a sync saw that. The agent can have asked the same again before. */
  thisMessageOnly?: boolean;
  /** It closed with the person's own words, in this message. */
  said?: string;
  /** Whether this is the text of the message on its card. Left out for a card that says nothing of what became of the ask. */
  shows?: (text: string) => boolean;
  /** Whether each of these questions stood on its card. An older version may have stopped before one. Left out when a person opened it. */
  hadAll?: (items: readonly NeedsOperatorItem[]) => boolean;
  /** It was the card of what the agent asked in passing, which leaves out what another card asks. */
  isReport?: boolean;
  /** The person dismissed it, or a rule of theirs hides it, so a later message in the same words has no card either. */
  isHidden?: boolean;
}

/** A card that the person put to Later. Nothing that the agent asked up to `until` takes its place. */
export interface LaterCard {
  cardId: string;
  fingerprint: string;
  askMessageId: string | null;
  /** When it came back, in milliseconds. Infinity while it is still there. */
  until: number;
}

/** How the messages of a thread are read, beside what they say. */
export interface ThreadReadingRules {
  /** A repeat keeps its own key in Later. Only an open card can pass its key to a repeat. */
  openKey?: (threadId: string, messageId: string, includeSnoozed?: boolean) => string | undefined;
  ending?: AskReadings['ending'];
  /**
   * When this inbox first ran with the rule that a DONE closes only what it answers. A DONE from before
   * closes the whole thread, as it did then, so that no old question comes back.
   */
  doneRuleFrom?: number;
  cardMarks?: readonly CardMark[];
  laterCards?: readonly LaterCard[];
  /** T3's data on the runs could not be read, so nothing here tells what people wrote. */
  metadataUnavailable?: boolean;
  /** Tells what the person's own words settle. Where it has read them, the rules on words pass over them. */
  answers?: Pick<AnswerReader, 'from' | 'isGone' | 'isMissed' | 'isPutOff' | 'look'>;
  /** The context of the thread, which says whether a plan may read it. */
  workspace?: InboxCard['workspace'];
  /** What the person sent and T3 still holds back from the agent. `own` went out from a card of this inbox, the one of `sentFor`. */
  waiting?: readonly (PersonsWords & { own: boolean; sentFor?: string | null })[];
  /** Names the thread's drafts as this inbox keeps them. */
  nameDrafts?: NameDrafts;
  /** The rules of the person that are active. A question that one hides takes no other's place. */
  rules?: readonly PreferenceRule[];
}

export interface StoredCardForEval {
  id: string;
  fingerprint: string;
  kind: CardKind;
  priority: Priority;
  summary: string;
  body: string;
  askMessageId?: string | null;
  askCreatedAt: string;
  items: NeedsOperatorItem[];
  recommendedDefault?: string | null;
  workspace?: InboxCard['workspace'];
  metadata?: Readonly<Record<string, unknown>>;
}

export interface EvaluatedThreadAsk {
  msgIdx: number;
  messageId: string | null;
  mergedMessageIds: Set<string>;
  createdAt: string;
  createdAtMs: number;
  kind: CardKind;
  priority: Priority;
  isAuthAsk: boolean;
  dedupKey: string;
  askText: string;
  bodyText: string;
  /** The drafts in its message, when `bodyText` leaves something out and all of it was read. */
  drafts?: readonly DraftBlock[];
  /** The same by the IDs that its card has, when its message was not read. */
  draftIds?: readonly string[];
  /** The closing lines of its message, when that was read. */
  block?: ParsedClosingBlock;
  /** The word that its closing lines began with. */
  state?: ParsedClosingBlock['state'];
  items: NeedsOperatorItem[];
  cardId?: string;
  resolvedAt: string | null;
  /** It closed because the agent asked something after it. */
  askedAgain?: boolean;
  /** It was about the drafts of its message, and ended when newer ones took the last of them back. */
  endedWithDraft?: boolean;
  /** The first words that the person typed in T3 while this was the newest question and that name no other, by index. */
  typedUnder?: number;
  /** When the person opened it again on its card. */
  openedAtMs?: number;
  /** For one that is still open by the rules: what the person's own words settle of it, where they wrote any. */
  read?: WordsRead;
}

/** What an ask says, by the words of its question and its whole message. */
type Worded = Pick<EvaluatedThreadAsk, 'askText' | 'bodyText'> &
  Partial<Pick<EvaluatedThreadAsk, 'messageId' | 'block' | 'isAuthAsk' | 'drafts' | 'draftIds'>>;
/** What the asks of a thread are compared with each other by. */
export type ComparedAsk = Asked & Pick<EvaluatedThreadAsk, 'kind' | 'createdAt' | 'drafts'>;

export interface ThreadEvalInput extends Omit<ThreadReadingRules, 'nameDrafts'> {
  messages: ThreadEvalMessage[];
  dispatches: Map<number, DispatchedReplyRecord>;
  evalResult?: ThreadAskEvalResult;
  hasOlderUnscanned?: boolean;
}

export interface ThreadAskEvalResult {
  unresolvedAsks: EvaluatedThreadAsk[];
  resolvedAsks: EvaluatedThreadAsk[];
  resolvedCardIds: Map<string, string>;
  timelineMessageIds: ReadonlySet<string>;
  timelineLatestMsByDedupKey: ReadonlyMap<string, number>;
  hadMultiAskCycle: boolean;
  latestDoneAt: string | null;
  /** Drafts the operator answered and the agent then closed with a DONE. */
  finishedDraftIds: ReadonlySet<string>;
  /** Whether a DONE answered a note about a draft. */
  hadDoneToNote: boolean;
  lastHumanIdx: number;
  lastAuthConfirmIdx: number;
  latestHumanReplyAt: string | null;
  latestHumanMessage: LatestHumanMessageInfo | null;
  latestAuthConfirmAt: string | null;
  latestProgressAfterReplyAt: string | null;
  /** Every message of the thread, with what its closing lines ask. */
  talk: Turn[];
}

export interface T3CollectionResult {
  coverage: T3Coverage;
  pullRequestsByThread: Map<string, PullRequestState[]>;
  cards: (Omit<InboxCard, 'id' | 'updatedAt'> & { runMessages?: { same: readonly string[]; truncated: boolean; window: readonly string[] } })[];
  workstreams: Workstream[];
  projects: T3Project[];
  projectsOk: boolean;
  draftComms: CommsItem[];
  providerRuns24h: Map<string, { runs: number; failed: number }>;
  activeRunsByThread: Map<string, ActiveRunInfo>;
  threadVersions: Map<string, string>;
  latestHumanReplyByThread: Map<string, string>;
  latestHumanMessageByThread: Map<string, LatestHumanMessageInfo>;
  latestAuthConfirmByThread: Map<string, string>;
  /** Human reply timestamp on threads where the agent already moved past the reply into a later closing block (e.g. RUNNING). */
  latestProgressAfterReplyByThread: Map<string, string>;
  latestDoneAtByThread: Map<string, string>;
  finishedDraftIds?: Set<string>;
  threadEvalInputsByThread?: Map<string, ThreadEvalInput>;
  recoveredReplyIds?: string[];
  /** The threads longer than one read whose every open ask this read saw, in this pass or one before it. */
  readWhole?: Set<string>;
  metadataUnavailable?: boolean;
  t3Error: string | null;
  /** The reader ran out of time. Nothing is here then, except from a pass that insists. */
  late?: boolean;
}

export interface LocallyClosedCardMeta {
  status: 'done' | 'hidden' | 'snoozed';
  askCreatedAt: string;
  askMessageId?: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  isPruned?: boolean;
  isReport?: boolean;
  bodyHash?: string;
}

export interface CollectFromT3Options {
  openKey?: ThreadReadingRules['openKey'];
  ending?: AskReadings['ending'];
  reconcileCards?: boolean;
  /** Card fingerprints already closed locally (status IN ('done', 'hidden')). */
  locallyClosedAskKeys?: ReadonlySet<string>;
  /** Optional metadata for locally-closed cards so fresh re-asked episodes still reopen cleanly. */
  locallyClosedCardsByFingerprint?: ReadonlyMap<string, LocallyClosedCardMeta>;
  /** Loads pruned closed-card marks and metadata strictly for the threads scanned on this pass. */
  prunedClosedForThreads?: (threadIds: readonly string[]) => {
    locallyClosedAskKeys: ReadonlySet<string>;
    locallyClosedCardsByFingerprint: ReadonlyMap<string, LocallyClosedCardMeta>;
    cardMarksByThread: ReadonlyMap<string, readonly CardMark[]>;
  };
  /** Whether a draft is already dealt with in Comms, so that it opens no closed card again. */
  isDraftClosed?: (draftId: unknown) => boolean;
  /** The rules of the person that are active. A question that one hides does not count for the row of its thread. */
  rules?: readonly PreferenceRule[];
  /** The drafts this inbox has of a thread, so that one keeps its name however its words come. */
  storedDrafts?: (threadId: string) => readonly CommsItem[];
  /** Whether a card still waits for the answer to what a message asks. */
  isAsked?: (threadId: string, messageId: string) => boolean;
  /** The fingerprint of the card that an ask has already. An older version may have made it of other words. */
  filedAs?: (ask: Omit<InboxCard, 'id' | 'updatedAt'>) => string | null;
  doneRuleFrom?: number;
  /** What was done on the cards of each thread. */
  cardMarksByThread?: ReadonlyMap<string, readonly CardMark[]>;
  /** The cards of each thread that were put to Later. */
  laterCardsByThread?: ReadonlyMap<string, readonly LaterCard[]>;
  /** Up to when a long thread needs no second look, for each of them: it was read whole then, and no question from before that waits. */
  readUntil?: ReadonlyMap<string, number>;
  /**
   * Since when the person has written in a thread, where they answered T3's own question from here. T3 can note such an
   * answer as an agent's, so its record does not say that the thread is theirs.
   */
  answeredThreads?: ReadonlyMap<string, string>;
  /** Brings what can be read when the reader runs out of time for a part. Without this such a pass brings nothing. */
  insists?: boolean;
  /** Reads the person's own words. It also hears which of them reached the agent, and which never did. */
  answers?: Pick<AnswerReader, 'from' | 'gone' | 'isGone' | 'isMissed' | 'isPutOff' | 'look' | 'reached'>;
}

export interface DispatchedReplyRecord {
  id?: string;
  cardId?: string | null;
  askMessageId?: string | null;
  clientRequestId?: string | null;
  resolveOnEcho?: boolean;
  messageHash: string;
  messageId: string | null;
  /** The ID this app gives the reply. It is `messageId` when the reply went over the connection. */
  replyId?: string | null;
  createdAtMs: number;
  /** For a note about a draft, that it was sent or what should change: the draft. */
  draftId?: string | null;
  /** For such a note: T3 is known to have it. */
  noteTold?: boolean;
  /** For a reply that closed the Inbox card of a draft, in whatever words: that draft. */
  answeredDraftId?: string | null;
}

export type DispatchedRepliesByThread = Map<string, DispatchedReplyRecord[]>;

/** How long after a send the `t3` command's message is still looked for by its words. */
export const DISPATCH_MATCH_MS = 10 * 60_000;
const T3_SQL_FLAT_BATCH_MAX_ROWS = 1000;
// 16 threads * 60 messages = 960 flat rows <= T3_SQL_FLAT_BATCH_MAX_ROWS (1000).
const INITIAL_MSG_THREAD_BATCH_SIZE = 16;
const DEEP_BACKFILL_MAX_ROWS_PER_BATCH = 850;
const DEEP_BACKFILL_MAX_THREADS_PER_BATCH = 20;
const T3_SQL_BATCH_CONCURRENCY = 4;
const MAX_DEEP_SCAN_CACHE_ENTRIES = 500;

interface DeepThreadScanCacheEntry {
  signature: string;
  olderMessages: RawCollectedMsgRow[];
}

const deepThreadScanCache = new Map<string, DeepThreadScanCacheEntry>();

function getDeepScanCacheKey(config: RuntimeConfig, threadId: string): string {
  return `${config.t3DataDir || ''}\0${config.t3HistoryBin || ''}\0${threadId}`;
}

function getCachedDeepScan(key: string, signature: string): RawCollectedMsgRow[] | null {
  const entry = deepThreadScanCache.get(key);
  if (!entry || entry.signature !== signature) return null;
  deepThreadScanCache.delete(key);
  deepThreadScanCache.set(key, entry);
  return entry.olderMessages;
}

function setCachedDeepScan(key: string, signature: string, olderMessages: RawCollectedMsgRow[]): void {
  if (deepThreadScanCache.has(key)) {
    deepThreadScanCache.delete(key);
  } else if (deepThreadScanCache.size >= MAX_DEEP_SCAN_CACHE_ENTRIES) {
    const oldestKey = deepThreadScanCache.keys().next().value;
    if (oldestKey !== undefined) deepThreadScanCache.delete(oldestKey);
  }
  deepThreadScanCache.set(key, { signature, olderMessages });
}

/**
 * Whether these messages hold a DONE that closes the whole thread, so nothing before them matters. One
 * that answers a note about a draft does not, also when that note stands before these messages.
 */
function hasUnscopedDoneBoundary(
  msgs: RawCollectedMsgRow[],
  mayHavePreWindowScopedReply = false,
  dispatched: DispatchedReplyRecord[] = []
): boolean {
  const notes = dispatched.filter((r) => r.draftId);
  const noted = matchDispatchedReplies(msgs, notes, true);
  const firstMs = Date.parse(msgs[0]?.created_at ?? '');
  let answersDraftNote = notes.some((r) => r.createdAtMs < firstMs);
  let scopedState: 'unknown' | 'scoped' | 'unscoped' = mayHavePreWindowScopedReply
    ? 'unknown'
    : 'unscoped';
  for (const [i, m] of msgs.entries()) {
    if (m.role === 'user') {
      answersDraftNote = noted.has(i);
      scopedState = namedReply(m.text ?? '') ? 'scoped' : 'unscoped';
      continue;
    }
    if (m.role !== 'assistant' || !m.text) continue;
    const parsed = parseClosingBlock(m.text, m.created_at);
    if (!parsed) continue;
    if (parsed.state === 'DONE') {
      if (answersDraftNote) continue;
      if (scopedState === 'unscoped') return true;
      scopedState = 'unscoped';
    } else {
      if (parsed.state !== 'RUNNING') answersDraftNote = false;
      scopedState = 'unscoped';
    }
  }
  return false;
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        results[idx] = await worker(items[idx], idx);
      }
    })
  );
  return results;
}
type DispatchTurn = Omit<RawMsgRow, 'thread_id'> & Pick<RawCollectedMsgRow, 'msg_updated_at'>;

/** When a person wrote the words of a message. One that waits in T3's queue can be changed there, and T3 keeps its first time too. */
const wordedAt = ({ created_at: first, msg_updated_at: changed }: DispatchTurn): string => (Date.parse(changed ?? '') > Date.parse(first) ? changed! : first);

/**
 * One receipt per message. T3 knows a reply by its ID. Only the `t3` command leaves one without, and it
 * writes as an agent, so what a person typed in T3 is never taken for a reply of ours that says the same.
 * A note about a draft that T3 got before the first of these messages has a place below zero.
 */
export function matchDispatchedReplies(
  messages: DispatchTurn[],
  dispatched: DispatchedReplyRecord[] | undefined,
  windowFull: boolean
): Map<number, DispatchedReplyRecord> {
  const matched = new Map<number, DispatchedReplyRecord>();
  if (!dispatched?.length) return matched;
  // A second try over the connection keeps only the ID this app gave it while the first, through the `t3`
  // command, may still arrive.
  const byId = new Map(dispatched.map((r) => [r.messageId ?? r.replyId, r] as const).filter(([id]) => id));
  const earliest = windowFull ? Date.parse(messages[0]?.created_at ?? '') : NaN;
  const remaining = dispatched.filter((r) =>
    !r.messageId && (r.draftId || !(earliest > r.createdAtMs + 2 * 60_000))
  );
  for (const [i, m] of messages.entries()) {
    if (m.role !== 'user') continue;
    const exact = byId.get(m.message_id);
    if (exact) {
      matched.set(i, exact);
      byId.delete(m.message_id);
      if (remaining.includes(exact)) remaining.splice(remaining.indexOf(exact), 1);
      continue;
    }
    if (!remaining.length || m.created_by !== 'agent') continue;
    const at = Date.parse(m.created_at);
    if (!Number.isFinite(at) || !m.text?.trim()) continue;
    const hash = hashReplyText(m.text);
    // The words of a note name its draft, and a later try keeps the time of the first, so it has no end.
    const candidates = remaining.filter((r) =>
      r.messageHash === hash && at >= r.createdAtMs && (r.draftId || at <= r.createdAtMs + DISPATCH_MATCH_MS));
    // Two outstanding identical sends cannot safely verify each other, even on the same card.
    if (candidates.length !== 1) continue;
    matched.set(i, candidates[0]);
    remaining.splice(remaining.indexOf(candidates[0]), 1);
  }
  const seen = new Set(matched.values());
  const before = dispatched.filter((r) => r.draftId && r.noteTold && !seen.has(r) && earliest > r.createdAtMs + 2 * 60_000);
  for (const [i, note] of before.entries()) matched.set(i - before.length, note);
  return matched;
}

/** What the person wrote of the messages that T3 holds back, and which of it went out from a card of this inbox. */
function wordsThatWait(held: readonly DispatchTurn[], dispatched: DispatchedReplyRecord[] | undefined): NonNullable<ThreadReadingRules['waiting']> {
  const sent = matchDispatchedReplies([...held], dispatched, true);
  return held.flatMap((message, i) => {
    const { message_id: messageId, created_by, created_at, text } = message;
    if (!text?.trim() || isScheduledPrompt(messageId) || !(created_by === 'user' || sent.has(i))) return [];
    const at = wordedAt(message);
    // What was changed since is no answer from a card any more.
    const own = sent.has(i) && at === created_at;
    return [{ messageId, text, at, own, ...(own ? { sentFor: sent.get(i)!.askMessageId } : {}) }];
  });
}

export function findDispatchedMessageIndices(
  messages: DispatchTurn[],
  dispatched: DispatchedReplyRecord[] | undefined,
  windowFull = messages.length >= 30
): Set<number> {
  return new Set(matchDispatchedReplies(messages, dispatched, windowFull).keys());
}

/**
 * Shared pure per-ask resolution evaluator used by BOTH cold import (`collectFromT3`)
 * and warm sync (`SyncEngine.reconcileT3AnsweredAndDrafts` -> `Store.resolveAnsweredT3Cards`)
 * so single-ask and multi-ask threads behave 100% identically across initial import and subsequent syncs.
 */
const OPERATOR_INVENTORY_QUESTION_RE =
  /\b(?:anything\s+else\s+you\s+need(?:\s+from\s+me)?|(?:do\s+)?you\s+need\s+(?:anything(?:\s+else)?|me\s+to\s+(?:review|do|approve|decide)\s+anything)(?:\s+from\s+me)?)\b/i;

const GO_WITH_DEFAULTS_RE =
  /\b(?:go\s+with|use|accept|take|apply)\s+(?:all\s+|the\s+)?defaults?\b/i;

function extractGrantPermissionSets(askText: string, bodyText: string): Set<string> {
  const perms = new Set<string>();
  const combined = `${askText}\n${bodyText}`;
  for (const m of combined.matchAll(/\b(ProductionMaintenance|DeploymentMaintenance|ReadOnlyAccess|AdministratorAccess|PowerUserAccess)\b/gi)) {
    perms.add(m[1].toLowerCase());
  }
  for (const m of combined.matchAll(/\b([A-Z][a-z]+(?:[A-Z][a-z0-9]+)*(?:Maintenance|Access|Admin|Role|Policy))\b/g)) {
    perms.add(m[1].toLowerCase());
  }
  const explicitPerm = bodyText.match(/^\s*Permission\s+set\s*:\s*([A-Za-z0-9_-]+)/im)?.[1];
  if (explicitPerm) perms.add(explicitPerm.toLowerCase());
  return perms;
}

const extractEnvTagSet = keeping((text): ReadonlySet<string> => {
  const low = text.toLowerCase();
  const envs = new Set<string>();
  if (/\b(?:prod|production|live)\b/.test(low)) envs.add('prod');
  if (/\b(?:staging|stage|preview|sandbox|qa|dev|development|local)\b/.test(low)) envs.add('nonprod');
  return envs;
});

const extractScopeTagSet = keeping((text): ReadonlySet<string> => {
  const low = text.toLowerCase();
  const scopes = new Set<string>();
  for (const m of low.matchAll(/\b(?:us-east(?:-\d)?|us-west(?:-\d)?|east|west|north|south|central|eu-[a-z0-9-]+|ap-[a-z0-9-]+|ios|android|mobile|desktop|primary|secondary|canary)\b/g)) {
    scopes.add(m[0]);
  }
  return scopes;
});

const extractQuotedChoices = keeping((text): ReadonlySet<string> => {
  const choices = new Set<string>();
  for (const m of text.matchAll(/["“]([^"”\n]{3,40})["”]/g)) {
    const norm = m[1].trim().toLowerCase().replace(/\s+/g, ' ');
    if (
      norm.length >= 4 &&
      !/^(?:done|yes|no|ok|okay|approve|approved|resume)$/.test(norm) &&
      !/^(?:ship|hold|do|run|send|merge|keep|skip|approve|use|try|take|start|stop|deploy|release|cancel|close)\s+(?:it|this|that|now)$/.test(
        norm
      )
    ) {
      choices.add(norm);
    }
  }
  return choices;
});

const SUBJECT_STOPWORDS = new Set([
  'the', 'this', 'that', 'these', 'those', 'your', 'our', 'my', 'their', 'today', 'tomorrow',
  'yesterday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'now', 'here', 'release', 'window', 'grant', 'check', 'checks', 'reply', 'message', 'update',
  'production', 'staging', 'preview', 'deployment', 'account', 'profile', 'workspace', 'team',
]);

const extractExplicitNamedSubjects = keeping((text): ReadonlySet<string> => {
  const subjects = new Set<string>();
  for (const m of text.matchAll(
    /\b(?:for|on|in)\s+(?:the\s+)?([A-Z][A-Za-z0-9_-]{2,24})(?=\s+(?:on|in|for|account|profile|workspace|team|release|deploy|grant)\b|\s*[,.:;!?]|$)/g
  )) {
    const low = m[1].toLowerCase();
    if (!SUBJECT_STOPWORDS.has(low) && !/^[a-z]{2,10}-\d+$/i.test(m[1])) {
      subjects.add(low);
    }
  }
  return subjects;
});

function extractIssueKeysFromText(text: string): Set<string> {
  const keys = new Set<string>();
  for (const m of text.matchAll(/\b([A-Z]{2,10}-\d+)\b/g)) {
    keys.add(m[1].toUpperCase());
  }
  return keys;
}

function scopesAndEnvsCompatible(olderText: string, newerText: string): boolean {
  const oldEnvs = extractEnvTagSet(olderText);
  const newEnvs = extractEnvTagSet(newerText);
  if (oldEnvs.size > 0 && newEnvs.size > 0) {
    for (const env of oldEnvs) {
      if (!newEnvs.has(env)) return false;
    }
    for (const env of newEnvs) {
      if (!oldEnvs.has(env)) return false;
    }
  }
  const oldScopes = extractScopeTagSet(olderText);
  const newScopes = extractScopeTagSet(newerText);
  if (oldScopes.size !== newScopes.size) return false;
  for (const s of oldScopes) {
    if (!newScopes.has(s)) return false;
  }
  return true;
}

const extractArtifactKeysFromText = keeping((text): ReadonlySet<string> => {
  const keys = new Set<string>();
  for (const m of text.matchAll(/\b([a-z]{2,15}_\d{4,12})\b/gi)) {
    keys.add(m[1].toLowerCase());
  }
  return keys;
});

const GRANT_ACCOUNT_STOPWORDS = new Set([
  'the', 'this', 'that', 'my', 'your', 'our', 'new', 'updated', 'next', 'current',
  'separate', 'same', 'fresh', 'extra', 'another', 'additional', 'second', 'first',
  'third', 'early', 'late', 'morning', 'evening', 'nightly', 'daily', 'today',
  'tomorrow', 'yesterday', 'both', 'all', 'file', 'submit', 'request', 'approve',
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may',
  'jun', 'june', 'jul', 'july', 'aug', 'august', 'sep', 'sept', 'september',
  'oct', 'october', 'nov', 'november', 'dec', 'december',
  'mon', 'monday', 'tue', 'tuesday', 'wed', 'wednesday', 'thu', 'thursday',
  'fri', 'friday', 'sat', 'saturday', 'sun', 'sunday',
]);

function extractGrantAccount(askText: string, bodyText: string): string | null {
  const m = bodyText.match(/^[^\S\n\r\u2028\u2029]*(?:>[^\S\n\r\u2028\u2029]*)*(?:[-*•]\s+)?(?:[*_`]+)?Account(?:[*_`]+)?\s*:(?:[*_`]+)?\s*([^\n\r]+)/im);
  if (m) return cleanGrantFieldValue(m[1]).toLowerCase();
  const combined = `${askText}\n${bodyText}`;
  const inline = combined.match(
    /\b(?:in|for|on)\s+the\s+([A-Za-z0-9_-]{2,30})\s+(?:account|profile)\b/i
  );
  if (inline) return inline[1].trim().toLowerCase();
  const beforePerm = combined.match(
    /\b(?:for|on|in|under)\s+the\s+([A-Z][A-Za-z0-9_-]{1,24})\s+[A-Z][a-z]+(?:[A-Z][a-z0-9]+)*(?:Maintenance|Access|Admin|Role|Policy)\s+grant\b/
  );
  if (beforePerm) return beforePerm[1].trim().toLowerCase();
  const directBeforePerm = combined.match(
    /\b([A-Z][a-z][A-Za-z0-9_-]{0,23})\s+[A-Z][a-z]+(?:[A-Z][a-z0-9]+)*(?:Maintenance|Access|Admin|Role|Policy)\s+grant\b/
  );
  if (directBeforePerm) {
    const candidate = directBeforePerm[1].trim().toLowerCase();
    if (!GRANT_ACCOUNT_STOPWORDS.has(candidate)) return candidate;
  }
  return null;
}

function extractExplicitCalendarDateTag(text: string): string | null {
  const iso = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const dmy = text.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i);
  if (dmy) return `${parseInt(dmy[1], 10)} ${dmy[2].toLowerCase()}`;
  const mdy = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/i);
  if (mdy) return `${parseInt(mdy[2], 10)} ${mdy[1].toLowerCase()}`;
  return null;
}

function extractGrantDateTag(askText: string, bodyText: string): string | null {
  const startLine = bodyText.match(/^\s*Start\s*:\s*([^\n\r]+)/im)?.[1];
  if (startLine) {
    const fromStart = extractExplicitCalendarDateTag(startLine);
    if (fromStart) return fromStart;
  }
  return extractExplicitCalendarDateTag(askText);
}

function extractGrantTimeTag(text: string): string | null {
  const m = text.match(/\b(\d{1,2})(?::(\d{2}))\s*(am|pm)?\b|\b(\d{1,2})\s*(am|pm)\b/i);
  if (!m) return null;
  let hour = Number(m[1] ?? m[4]);
  const minute = Number(m[2] ?? 0);
  const ampm = (m[3] ?? m[5])?.toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** Keeps what was read in an ask and its message, because each new ask is compared with each open one of its thread. */
function perAsk<T>(read: (ask: Worded) => T): (ask: Worded) => T {
  const kept = new WeakMap<Worded, Pick<Worded, 'messageId' | 'askText' | 'bodyText' | 'drafts'> & { found: T }>();
  return (ask) => {
    const { messageId, askText, bodyText, drafts } = ask;
    const known = kept.get(ask);
    if (known && known.messageId === messageId && known.askText === askText && known.bodyText === bodyText && known.drafts === drafts) return known.found;
    const found = read(ask);
    kept.set(ask, { messageId, askText, bodyText, drafts, found });
    return found;
  };
}

const issuesOf = perAsk((ask) => extractIssueKeysFromText(`${ask.askText}\n${ask.bodyText.slice(0, 600)}`));
const grantAccountOf = perAsk((ask) => extractGrantAccount(ask.askText, ask.bodyText));
const grantDateOf = perAsk((ask) => extractGrantDateTag(ask.askText, ask.bodyText));
const grantTimeOf = perAsk((ask) => extractGrantTimeTag(`${ask.askText}\n${ask.bodyText}`));
const grantPermissionsOf = perAsk((ask) => extractGrantPermissionSets(ask.askText, ask.bodyText));
export const draftsOf = perAsk((ask) => ask.drafts ?? extractDraftBlocks(ask.bodyText));
/** Whether the message of an ask holds the text that a person is to approve. */
const hasDraft = (ask: Worded): boolean => Boolean(ask.draftIds?.length) || draftsOf(ask).length > 0;

/** Every draft in the message of an ask. None when a part of the message is missing, since another can be there. */
const allDraftsOf = perAsk((ask) => {
  const drafts = draftsOf(ask);
  return ask.drafts || ask.draftIds?.length === drafts.length || !isCut(ask.bodyText) ? drafts : [];
});

/** The drafts that an ask is about, when it is about them and nothing else. It asks no more questions than it has drafts then. */
const askedDraftsOf = perAsk((ask) => {
  const drafts = allDraftsOf(ask);
  const asks = ask.block?.items.map((item) => item.ask) ?? ask.askText.split('\n');
  const isAbout = asksAbout(drafts);
  const isAboutThem = asks.length < 2 ? isAbout(ask.askText) : asks.length <= drafts.length && asks.every(isAbout);
  return isAboutThem && !ask.isAuthAsk ? drafts : [];
});

const asksForAnotherGrant = perAsk((ask) =>
  /\b(?:separate\s+(?:[\w-]+\s+){0,3}(?:request|grant|window|slot)|another\s+(?:[\w-]+\s+){0,3}(?:request|grant|window|slot)|second\s+(?:[\w-]+\s+){0,2}(?:request|grant|window|slot)|additional\s+(?:[\w-]+\s+){0,2}(?:request|grant|window|slot)|also\s+(?:file|submit|request|need|approve|create)\b|again\s+(?:tomorrow|later|tonight|this\s+afternoon|this\s+evening))\b/i.test(
    `${ask.askText}\n${ask.bodyText}`
  ));

const replacesAGrant = perAsk((ask) =>
  /\b(?:using\s+the\s+text\s+in\s+my\s+(?:last|earlier|previous)\s+message|same\s+justification|grant\s+above|updated\s+start\s+time|instead\b|replaces?|supersedes?|rescheduled|moved\s+to|still\s+needs?\s+(?:the\s+|that\s+)?grant)\b/i.test(
    `${ask.askText}\n${ask.bodyText}`
  ));

const pointsToAnEarlierGrant = perAsk((ask) =>
  /\b(?:using\s+the\s+text\s+in\s+my\s+(?:last|earlier|previous)\s+message|same\s+justification|grant\s+above)\b/i.test(ask.bodyText));

/** Whether a newer ask takes the place of an older one, although the words of the two differ. */
export function supersedesOpenAskInThread(older: ComparedAsk, newer: ComparedAsk): boolean {
  const oldAccount = older.isAuthAsk ? grantAccountOf(older) : null;
  const newAccount = newer.isAuthAsk ? grantAccountOf(newer) : null;
  if (oldAccount && newAccount && oldAccount !== newAccount) return false;
  const oldIssues = issuesOf(older);
  const newIssues = issuesOf(newer);
  if (oldIssues.size > 0 && newIssues.size > 0 && ![...oldIssues].some((k) => newIssues.has(k))) {
    return false;
  }
  const oldSubjects = extractExplicitNamedSubjects(older.askText);
  const newSubjects = extractExplicitNamedSubjects(newer.askText);
  if (oldSubjects.size > 0 && newSubjects.size > 0 && ![...oldSubjects].some((s) => newSubjects.has(s))) {
    return false;
  }
  const sameExplicitGrantAccount = Boolean(oldAccount && newAccount && oldAccount === newAccount);
  const stripAccountParen = (text: string, acct: string | null) =>
    acct
      ? text.replace(
          new RegExp(`\\s*\\(${acct.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`, 'gi'),
          ''
        )
      : text;
  const oldScopeText = sameExplicitGrantAccount
    ? stripAccountParen(older.askText, oldAccount)
    : older.askText;
  const newScopeText = sameExplicitGrantAccount
    ? stripAccountParen(newer.askText, newAccount)
    : newer.askText;
  if (!scopesAndEnvsCompatible(oldScopeText, newScopeText)) return false;

  // 1. Same AWS/IAM permission-set grant restatement on the same thread (e.g. repeated
  // DeploymentMaintenance / ProductionMaintenance grant updates or back-reference restatements)
  if (older.isAuthAsk && newer.isAuthAsk) {
    if (asksForAnotherGrant(newer)) return false;

    const explicitReplacementCue = replacesAGrant(newer);
    const oldDate = grantDateOf(older);
    const newDate = grantDateOf(newer);
    const oldTime = grantTimeOf(older);
    const newTime = grantTimeOf(newer);
    const olderMs = Date.parse(older.createdAt);
    const newerMs = Date.parse(newer.createdAt);
    const relativeDaySplit =
      !explicitReplacementCue &&
      /\btoday\b/i.test(older.askText) &&
      /\btomorrow\b/i.test(newer.askText);
    const separateWindowWithoutReplacementCue =
      !explicitReplacementCue &&
      Boolean(oldTime && newTime && oldTime !== newTime && /\b(?:window|slot|for\s+\d{1,2}:\d{2}|at\s+\d{1,2}:\d{2})\b/i.test(newer.askText));
    const separateDayWithoutReplacementCue =
      !explicitReplacementCue &&
      (relativeDaySplit ||
        separateWindowWithoutReplacementCue ||
        (oldDate && newDate && oldDate !== newDate) ||
        (Number.isFinite(olderMs) &&
          Number.isFinite(newerMs) &&
          Math.abs(newerMs - olderMs) > 18 * 60 * 60 * 1000));

    const oldPerms = grantPermissionsOf(older);
    const newPerms = grantPermissionsOf(newer);
    if (!separateDayWithoutReplacementCue && oldPerms.size > 0 && newPerms.size > 0) {
      const samePerms =
        oldPerms.size === newPerms.size && [...oldPerms].every((p) => newPerms.has(p));
      const newSubsetOfOld = [...newPerms].every((p) => oldPerms.has(p));
      const oldSubsetOfNew = [...oldPerms].every((p) => newPerms.has(p));
      if (samePerms || newSubsetOfOld || oldSubsetOfNew) return true;
    }
    if (
      !separateDayWithoutReplacementCue &&
      /\bgrant\b/i.test(older.askText) &&
      /\bgrant\b/i.test(newer.askText) &&
      pointsToAnEarlierGrant(newer)
    ) {
      return true;
    }
    // Same-profile sign-in / login / device-code renewal (e.g. refreshed AWS sign-in URL for the
    // Amber profile while Birch remains open): supersedes ONLY when host, identity query params,
    // and non-URL ask wording agree (so distinct hosts or roles like admin vs reader stay isolated).
    const isSignInAsk = (t: string) =>
      /\b(?:otp|mfa|2fa|verification\s+code|device\s+code|sign[ -]?in|log[ -]?in|auth(?:entication)?|password|credentials?|passkey|sso|oauth)\b/i.test(
        t
      );
    if (
      sameExplicitGrantAccount &&
      isSignInAsk(older.askText) &&
      isSignInAsk(newer.askText) &&
      (oldPerms.size === 0 || newPerms.size === 0 || [...oldPerms].some((p) => newPerms.has(p)))
    ) {
      const signInUrlScope = (text: string): string[] => {
        const urls = [...text.matchAll(/https?:\/\/[^\s)]+/gi)].map((m) =>
          m[0].replace(/(?<![.,!?;:)'"`*\]>])[.,!?;:)'"`*\]>]+$/, '')
        );
        return urls
          .map((raw) => {
            try {
              const u = new URL(raw);
              const idParams = [...u.searchParams]
                .filter(([k]) =>
                  /^(?:account(?:_?id)?|tenant(?:_?id)?|org|service|provider|login_hint|email|scope|client_id|profile|role|access|permission|permissions|env|environment|region)$/i.test(
                    k
                  )
                )
                .map(([k, v]) => `${k.toLowerCase()}=${v.toLowerCase()}`)
                .sort()
                .join('&');
              return `${u.host.toLowerCase()}|${idParams}`;
            } catch {
              return raw.toLowerCase();
            }
          })
          .sort();
      };
      const signInNormWords = (text: string): string =>
        text
          .toLowerCase()
          .replace(/https?:\/\/[^\s)]+/gi, ' ')
          .replace(/\b(?:please|again|still|now|via|using|with|through|from|at|on|open|visit|follow|click|use|the|this|that|your|a|an|fresh|refreshed|updated|replacement|new|latest|link|url|page)\b/g, ' ')
          .replace(/\b(?:sign|log)[ -]?in(?:to)?\b/g, 'login')
          .replace(/[^\p{L}\p{N}]+/gu, ' ')
          .trim();
      const oldScopes = signInUrlScope(`${older.askText}\n${older.bodyText}`);
      const newScopes = signInUrlScope(`${newer.askText}\n${newer.bodyText}`);
      const scopesAgree =
        oldScopes.length > 0 &&
        oldScopes.length === newScopes.length &&
        oldScopes.every((s, idx) => s === newScopes[idx]);
      if (scopesAgree && signInNormWords(older.askText) === signInNormWords(newer.askText)) {
        return true;
      }
    }
    // Same-issue OTP/verification/login restatement (e.g. PROJ-101 OTP restated in a later rollup)
    if (
      oldIssues.size > 0 &&
      newIssues.size > 0 &&
      [...oldIssues].some((k) => newIssues.has(k)) &&
      isSignInAsk(older.askText) &&
      isSignInAsk(newer.askText)
    ) {
      const oldToks = getAskOnlyTokens(older);
      const newToks = getAskOnlyTokens(newer);
      const shared = [...oldToks].filter((t) => newToks.has(t));
      if (shared.length >= 2) return true;
    }
    return false;
  }

  // 2. Same quoted-choice decision restatement (e.g. `say "Feature Saturday" or "hold Feature"` -> `type "ship Feature" or "hold Feature"`)
  if (older.kind !== 'failed_run' && newer.kind !== 'failed_run' && older.kind !== 'outbound_draft' && newer.kind !== 'outbound_draft') {
    const oldChoices = extractQuotedChoices(older.askText);
    const newChoices = extractQuotedChoices(newer.askText);
    if (oldChoices.size > 0 && newChoices.size > 0) {
      for (const ch of oldChoices) {
        if (newChoices.has(ch)) return true;
      }
    }
    // Same unique artifact ID (e.g. `post_20261219`) restated in a newer rollup ask
    const oldArtifacts = extractArtifactKeysFromText(older.askText);
    const newArtifacts = extractArtifactKeysFromText(newer.askText);
    if (oldArtifacts.size === 1 && newArtifacts.size >= 1) {
      const [onlyArt] = oldArtifacts;
      if (newArtifacts.has(onlyArt)) return true;
    }
  }

  // 3. Same-recipient outbound_draft revision on the same thread (e.g. operator requested a shorter update)
  if (older.kind === 'outbound_draft' && newer.kind === 'outbound_draft') {
    const oldDrafts = allDraftsOf(older);
    const newDrafts = allDraftsOf(newer);
    if (oldDrafts.length === 1 && newDrafts.length === 1) {
      const sameTarget =
        oldDrafts[0].contact.trim().toLowerCase() === newDrafts[0].contact.trim().toLowerCase() &&
        oldDrafts[0].channel.trim().toLowerCase() === newDrafts[0].channel.trim().toLowerCase();
      if (sameTarget) {
        const oldIssues = extractIssueKeysFromText(older.askText);
        const newIssues = extractIssueKeysFromText(newer.askText);
        const issuesCompatible =
          oldIssues.size === 0 || newIssues.size === 0 || [...oldIssues].every((k) => newIssues.has(k));
        if (issuesCompatible) return true;
      }
    }
  }

  return false;
}

const EXPLICIT_PREVIOUS_ASK_CANCEL_RE =
  /\b(?:(?:the\s+)?(?:previous|prior|earlier|last)\s+(?:question|ask|request|decision|choice|option|prompt)\s+(?:is|was|has\s+been)\s+(?:cancelled|canceled|withdrawn|obsolete|replaced|superseded|dropped|no\s+longer\s+(?:needed|valid|applicable))|(?:ignore|disregard|skip|drop|cancel|forget)\s+(?:my\s+|the\s+)?(?:previous|prior|earlier|last)\s+(?:question|ask|request|decision|prompt)|this\s+(?:replaces|supersedes)\s+(?:my\s+|the\s+)?(?:previous|prior|earlier|last)\s+(?:question|ask|request|decision|prompt))\b/i;

function normalizeScopedMatchText(text: string, preservePathCase: boolean): string {
  const collapsed = text.trim().replaceAll('|', '/').replace(/\s+/g, ' ');
  if (!preservePathCase) return collapsed.toLowerCase();
  return collapsed.replace(/\S+/g, (tok) => (/[._/#]/.test(tok) ? tok : tok.toLowerCase()));
}

const doesScopedHeaderMatchAsk = (headerText: string, ask: Pick<EvaluatedThreadAsk, 'askText' | 'block'>): boolean =>
  doesHeaderName(headerText, [ask.askText, ...(ask.block?.items.map((it) => it.ask) ?? [])]);

/** An ask of a thread, and when the agent had written it to its end. */
export interface AskedAt {
  at: number;
  ask: OpenAsk;
  /** The agent went on after it, so words that do not say what they are for are for what it had stopped for. */
  isInPassing?: boolean;
  /** Whether the agent had stopped for it and still waited at a time. */
  waitedAt?: (ms: number) => boolean;
}

/**
 * A person's words with the ask that they had in front of them, when it is another one than the ask at hand. `others` are all other
 * asks of the thread that are known. An answer from a card is for its ask, `sentFor`, and for the same one asked once more. That is null
 * for an ask that is not known here. Nor is it known for a message that only has the line of a card above it, since several asks can have
 * the same one. Such words are for none here, and what they move stays in each ask that may be meant. All others are for what the agent
 * asked last by then. An answer from the card of another one can also be from before the agent had written the one at hand to its end.
 * That is what `isForAnother` says.
 */
export function theirAsk(words: PersonsWords, asked: AskedAt, others: readonly AskedAt[], sentFor?: string | null): PersonsWords {
  const { at, ask } = asked;
  const writtenAt = Date.parse(words.at);
  const isEarlier = writtenAt < at;
  const known = others.filter((one) => one.at <= writtenAt).sort((a, b) => a.at - b.at);
  const line = sentFor ? undefined : namedReply(words.text)?.question;
  if (sentFor === undefined && line === undefined) return withLastAsked(words, asked, known);
  const to = sentFor ? known.find((one) => one.ask.askMessageId === sentFor)?.ask : undefined;
  // An agent can ask the same once more before the inbox that sent the answer has heard of it.
  const isForIt = Boolean(sentFor) && (ask.askMessageId === sentFor || (to !== undefined && rowsOf(to) === rowsOf(ask)));
  if (isEarlier) return { ...words, ...(to ? { to } : {}), ...(sentFor === undefined || isForIt ? {} : { isForAnother: true }) };
  if (isForIt) return { ...words, isForIt };
  const isMaybe = !sentFor && movesAway(ownWords(words.text)) && (line === undefined || mayMean(line, ask));
  return { ...words, to, isElsewhere: true, ...(isMaybe ? { isMaybe } : {}) };
}

/**
 * Words that name no ask, with the one that the agent asked last by then: `to` from before the one at hand, `after` from after it.
 * What it asked in passing is that only for lines with its numbers, and `stoppedFor` tells it what else waited.
 */
function withLastAsked(words: PersonsWords, asked: AskedAt, known: readonly AskedAt[]): PersonsWords {
  const { at, isInPassing } = asked;
  const writtenAt = Date.parse(words.at);
  const hasNumbers = (one: AskedAt) => numberedAnswers(one.ask, words.text, words.at) !== null;
  const isFor = (one: AskedAt) => !one.isInPassing || hasNumbers(one);
  if (writtenAt < at) {
    const before = known.findLast(isFor) ?? known.at(-1);
    return before ? { ...words, to: before.ask } : words;
  }
  const later = known.filter((one) => one.at > at);
  const last = later.findLast(isFor) ?? (isInPassing ? later.at(-1) : undefined);
  const stopped = isInPassing ? known.findLast((one) => one.at < at && !one.isInPassing) : undefined;
  const beside = stopped?.waitedAt?.(writtenAt) ? stopped : undefined;
  // What the agent stopped for and what it asked in passing wait side by side, and lines with numbers answer one of them.
  const other = isInPassing ? (beside && !hasNumbers(asked) && hasNumbers(beside) ? beside : undefined) : last?.isInPassing ? last : undefined;
  if (other) return { ...words, to: other.ask, isElsewhere: true };
  return { ...words, ...(last ? { after: last.ask } : {}), ...(beside ? { stoppedFor: beside.ask } : {}) };
}

/** What an ask has under which number. */
const rowsOf = (ask: OpenAsk): string => itemsOf(ask).map(({ number, mark }) => `${number} ${mark}`).join();

/** Whether the line above an answer can be about this ask: what it is called, or one of its items, or how one of them begins. */
function mayMean(line: string, { summary, items }: OpenAsk): boolean {
  // One that a plan read is quoted in the agent's own words
  const asked = [summary, ...items.flatMap((item) => (item.reading ? [item.ask, askedWords(item), quotedAsk(item)] : item.ask))];
  return asked.some((one) => isQuoteOf(line, one)) || doesHeaderName(line, asked);
}

function doesHeaderName(headerText: string, candidates: readonly string[]): boolean {
  const preservePathCase = /[._/#]/.test(headerText);
  const headerNorm = normalizeScopedMatchText(headerText, preservePathCase);
  if (!headerNorm) return false;
  const headerPrefix = headerNorm.replace(/(?:\.{3}|…)$/, '').trim();
  const ellipsisParts = headerNorm
    .split(/\s*(?:\.{3}|…)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const raw of candidates) {
    const norm = normalizeScopedMatchText(raw, preservePathCase);
    if (!norm) continue;
    const expanded = normalizeScopedMatchText(expandReplyContextLinks(raw), preservePathCase);
    const formatted = normalizeScopedMatchText(formatReplyContextSummary(raw), preservePathCase);
    const matchesTarget = (target: string) => {
      if (
        target === headerNorm ||
        target.startsWith(headerNorm) ||
        headerNorm.startsWith(target) ||
        (headerPrefix.length >= 12 && target.startsWith(headerPrefix))
      ) {
        return true;
      }
      if (ellipsisParts.length >= 2 && ellipsisParts[0].length >= 10) {
        let cursor = 0;
        let allMatched = true;
        for (let idx = 0; idx < ellipsisParts.length; idx++) {
          const part = ellipsisParts[idx];
          if (idx === 0) {
            if (!target.startsWith(part)) {
              allMatched = false;
              break;
            }
            cursor = part.length;
          } else {
            const found = target.indexOf(part, cursor);
            if (found === -1) {
              allMatched = false;
              break;
            }
            cursor = found + part.length;
          }
        }
        if (allMatched && (ellipsisParts.length > 2 || headerNorm.endsWith('...') || target.endsWith(ellipsisParts[ellipsisParts.length - 1]))) {
          return true;
        }
      }
      return false;
    };
    if (formatted === headerNorm || matchesTarget(norm) || (expanded !== norm && matchesTarget(expanded))) {
      return true;
    }
  }
  return false;
}

/** Item numbers marked completed in a numbered reply ("1. Done.\n2. Done." or `1. Done: "filed"`). */
const NUMBERED_STEP_DONE_RE = /^\s*(\d+)\.\s*(?:done(?:\s*:\s*(?:"[^"\n]{1,60}"|“[^”\n]{1,60}”))?|completed|i\s+did\s+it)\.?$/i;
function completedStepNumbers(words: string): number[] {
  const done: number[] = [];
  for (const line of stripReplyEnvelope(words).split(/\r?\n/)) {
    const match = line.match(NUMBERED_STEP_DONE_RE);
    if (match) done.push(Number(match[1]));
  }
  return done;
}
/** Whether every step of a question with several was done, by the numbers that a person named. */
const isEachDone = (steps: readonly NeedsOperatorItem[] = [], done: ReadonlySet<number>): boolean =>
  steps.length > 1 && steps.every((step, i) => done.has(step.itemNumber ?? i + 1));

/** Whether an ask no longer waits for the person: each default was due by then, or it failed and asked for nothing. */
export function isOver({ kind, items = [] }: Partial<Pick<EvaluatedThreadAsk, 'kind' | 'items'>>, atMs: number): boolean {
  if (items.length === 0) return kind === 'failed_run';
  return items.every((item) =>
    item.hasDefault && (item.deadlinePkt === 'Now' || Date.parse(item.deadlineAt ?? '') <= atMs));
}

/** Whether T3's scheduler sent this prompt. T3 names the person who made the schedule as its author. */
export const isScheduledPrompt = (messageId: string): boolean => messageId.startsWith('scheduled-task-message:');

/** Whether T3 wrote this message down itself, as what a person said to a question or an approval of its own. */
export const isSaidToRequest = (messageId: string): boolean => /^(?:async-answer|approval-feedback):/.test(messageId);

/**
 * Whether a closing block asks a person for something. A report that says FAILED always does. One that says NEEDS YOU and
 * then that nothing is needed does not.
 */
export const asksForSomething = (block: Pick<ParsedClosingBlock, 'state' | 'hadExplicitAskLine' | 'items'> | null | undefined): boolean =>
  block?.state === 'FAILED' || (block?.state === 'NEEDS YOU' && !(block.hadExplicitAskLine && !block.items.length));

// Each message is compared with each question that a DONE left open, so what it is compared by is kept.
const withoutEndMark = keeping((text) => stripReplyEnvelope(text).replace(/(?<![.!])[.!]+$/, '').trim());
const topicsOfMessage = keeping((text): readonly string[] => [...tokenizeTopicText(
  stripReplyEnvelope(text).replace(/\bgo\s+ahead\b|n['’]t\b|['’](?:ve|re|ll|s|m|d)\b/gi, ''))]);

/** A question, by what words that a person typed are compared with. */
export type Asked = Pick<EvaluatedThreadAsk, 'dedupKey' | 'askText' | 'bodyText' | 'block' | 'isAuthAsk'>;

/** Whether these are the very words that the question asks for, such as in: Reply "ship it" to release. */
function isQuotedIn(ask: Asked, words: string): boolean {
  const command = withoutEndMark(words);
  return command.length >= 2 && command.length <= 40 &&
    new RegExp(`["“]${escapeRegExp(command)}["”]`, 'i').test(ask.askText);
}

/** Whether each topic word of a message is one of the question's own. */
function isAllAbout(ask: Asked, words: string): boolean {
  const topics = topicsOfMessage(words);
  if (topics.length === 0) return ask.isAuthAsk && isExplicitAuthCompletion(words);
  const own = getAskOnlyTokens(ask);
  return topics.every((t) => own.has(t)) && topics.some((t) => !SOLE_ASK_GENERIC_ACTION_VERBS.has(t));
}

/**
 * Whether words that a person types while the agent goes on, or after it is done, can be meant for what it
 * asked there. They are a new task as often as an answer. "Yes" names nothing, and "Tuesday" is in the question.
 */
export function canBeFor(ask: Asked, words: string): boolean {
  const topics = topicsOfMessage(words).filter((t) => !SOLE_ASK_GENERIC_ACTION_VERBS.has(t));
  return topics.length === 0 || topics.some((t) => getAskOnlyTokens(ask).has(t));
}

/** Whether words written for a question answer it, and ask nothing back. */
function isAnswer(ask: Asked, words: string): boolean {
  if (ask.isAuthAsk) {
    return isExplicitAuthCompletion(words) || (isEachDone(ask.block?.items, new Set(completedStepNumbers(words))) && !isAuthFollowUp(words));
  }
  return isQuotedIn(ask, words) ||
    !(isHousekeepingText(words) || isGeneralFollowUp(words) || isUnrelatedCompletionForChoiceAsk(ask.askText, words));
}

/** Whether a message says itself which question it is for. */
export const quotesAsk = (words: string): boolean => namedReply(words) !== null;

/** Whether a message is for this question by its words: it quotes it, or is all about it. */
export function isForAsk(ask: Asked, words: string): boolean {
  const header = namedReply(words);
  return header ? doesScopedHeaderMatchAsk(header.question, ask) : isAllAbout(ask, words);
}

/** Whether a message that is for this question answers it. */
export const answersAsk = (ask: Asked, words: string): boolean => isAnswer(ask, stripReplyEnvelope(namedReply(words)?.words ?? words));

/** What a person's message asks of the agent: how it all stands, something back, or nothing. `isReply`: it went out from a card. */
export function asksAgent(words: string, isReply: boolean): 'all' | 'back' | null {
  const plain = stripReplyEnvelope(namedReply(words)?.words ?? words);
  if (!isReply && HOW_THINGS_STAND_RE.test(normalizeSpaces(plain))) return 'all';
  return isGeneralFollowUp(plain) || (!isReply && isHousekeepingText(plain)) ? 'back' : null;
}

interface EvaluateT3ThreadAsksArgs extends ThreadReadingRules {
  threadId: string;
  threadTitle?: string;
  messages: readonly ThreadEvalMessage[];
  dispatches: ReadonlyMap<number, DispatchedReplyRecord>;
  storedCards?: readonly StoredCardForEval[];
}

function* evaluateT3ThreadAsksGen(args: EvaluateT3ThreadAsksArgs): Generator<void, ThreadAskEvalResult, void> {
  const {
    threadId, dispatches, storedCards, answers, waiting = [], workspace = '', doneRuleFrom = Infinity, nameDrafts = draftNames(args.threadId),
  } = args;
  const threadTitle = args.threadTitle ?? threadId;
  // What a reply is about can hold a "go" or a day, and the person said neither.
  const messages = args.messages.map((one) => (one.role === 'user' && one.text ? { ...one, text: withoutReplyContext(one.text) } : one));

  const inOneRun = (a: number, b: number): boolean =>
    !messages[a].run_id || !messages[b].run_id || messages[a].run_id === messages[b].run_id;
  /**
   * What a person said to T3's own requests. It answers what the agent asked in the same run at most, so after an ask of
   * another run it is no message to this thread.
   */
  const saidElsewhere = new Set<number>();
  if (messages.some(({ message_id }) => isSaidToRequest(message_id))) {
    const askedAt: number[] = [];
    messages.forEach(({ message_id, role, text, created_at }, i) => {
      if (role === 'assistant' && asksForSomething(parseClosingBlock(text ?? '', created_at))) askedAt.push(i);
      else if (isSaidToRequest(message_id) && Date.parse(created_at) >= doneRuleFrom && !askedAt.some((k) => inOneRun(k, i))) saidElsewhere.add(i);
    });
  }
  const operatorTurn = (i: number) =>
    messages[i].role === 'user' &&
    (messages[i].created_by === 'user' || dispatches.has(i)) &&
    !saidElsewhere.has(i) &&
    !(isScheduledPrompt(messages[i].message_id) && Date.parse(messages[i].created_at) >= doneRuleFrom);
  const operatorText = (i: number) =>
    namedReply(messages[i].text ?? '')?.words ?? messages[i].text ?? '';

  // Per-message memoization avoids re-running space normalization and regex classifiers across
  // the reverse scan, forward resolution pass, and RUNNING causal progress check on large threads.
  const normalizedCache = new Map<number, string>();
  const housekeepingCache = new Map<number, boolean>();
  const generalFollowUpCache = new Map<number, boolean>();
  const authCompletionCache = new Map<number, boolean>();
  const unresolvedProgressCache = new Map<number, boolean>();

  const normalizedMsgText = (i: number): string => {
    let cached = normalizedCache.get(i);
    if (cached === undefined) {
      cached = normalizeSpaces(messages[i].text ?? '');
      normalizedCache.set(i, cached);
    }
    return cached;
  };
  const isMsgHousekeeping = (i: number): boolean => {
    let cached = housekeepingCache.get(i);
    if (cached === undefined) {
      cached = isHousekeepingText(normalizedMsgText(i));
      housekeepingCache.set(i, cached);
    }
    return cached;
  };
  const isMsgGeneralFollowUp = (i: number): boolean => {
    let cached = generalFollowUpCache.get(i);
    if (cached === undefined) {
      cached = isGeneralFollowUp(normalizedMsgText(i));
      generalFollowUpCache.set(i, cached);
    }
    return cached;
  };
  const isMsgAuthCompletion = (i: number): boolean => {
    let cached = authCompletionCache.get(i);
    if (cached === undefined) {
      cached = isExplicitAuthCompletion(normalizedMsgText(i));
      authCompletionCache.set(i, cached);
    }
    return cached;
  };
  const isMsgUnresolvedProgress = (i: number): boolean => {
    let cached = unresolvedProgressCache.get(i);
    if (cached === undefined) {
      const raw = messages[i].text ?? '';
      const hasEnvelope =
        raw.includes('\n\nAttached files:\n') || /^(?:min|max)\s+lane\s*\n\n/i.test(raw);
      if (!hasEnvelope && (isMsgHousekeeping(i) || isMsgGeneralFollowUp(i))) {
        cached = true;
      } else {
        cached = isUnresolvedProgressFollowUp(raw);
      }
      unresolvedProgressCache.set(i, cached);
    }
    return cached;
  };

  // Preserve thread-level latest human reply / auth confirmation timestamps for single-ask APIs & draftComms
  let lastHumanIdx = -1;
  let lastAuthConfirmIdx = -1;
  let latestHumanReplyAt: string | null = null;
  let latestHumanMessage: LatestHumanMessageInfo | null = null;
  let latestAuthConfirmAt: string | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if ((i & 15) === 0) yield;
    if (!operatorTurn(i) || dispatches.has(i)) continue;
    if (lastAuthConfirmIdx === -1 && isMsgAuthCompletion(i)) {
      lastAuthConfirmIdx = i;
      latestAuthConfirmAt = messages[i].created_at;
    }
    if (lastHumanIdx === -1 && !isMsgHousekeeping(i) && !isMsgGeneralFollowUp(i)) {
      lastHumanIdx = i;
      latestHumanReplyAt = messages[i].created_at;
      latestHumanMessage = {
        messageId: messages[i].message_id,
        createdAt: messages[i].created_at,
        text: args.messages[i].text ?? '',
      };
    }
    if (lastHumanIdx !== -1 && lastAuthConfirmIdx !== -1) break;
  }

  const passingKey = passingFingerprint(threadId);
  const isPassingState = (state: EvaluatedThreadAsk['state']): boolean => state === 'RUNNING' || state === 'DONE';
  /** What the agent did not stop for: also a draft that waits for a yes while the agent goes on. */
  const isInPassing = (ask: EvaluatedThreadAsk): boolean => isPassingState(ask.state);
  /** The same without a draft. The next such message takes its place. */
  const isPassing = (ask: EvaluatedThreadAsk): boolean => isInPassing(ask) && !hasDraft(ask);
  /** The same in a message that says the agent goes on. */
  const isReport = (ask: EvaluatedThreadAsk): boolean => isPassing(ask) && ask.state === 'RUNNING';
  /** A run that failed, and a report on it that asks nothing. */
  const isFailureOnly = (ask: EvaluatedThreadAsk): boolean => ask.state === 'FAILED' && (!ask.items.length || ask.block?.leavesOpen === true);
  /** An agent that stops, and says only that there is nothing new. */
  const isNothingNew = (ask: EvaluatedThreadAsk): boolean => ask.state === 'NEEDS YOU' && ask.block?.leavesOpen === true;
  /**
   * Whether the agent can say by itself that this is dealt with. What it asked in passing can hold a sign-in among
   * other questions, which nobody answered with that.
   */
  const isSignInAlone = (ask: EvaluatedThreadAsk): boolean => ask.isAuthAsk && (!isInPassing(ask) || ask.items.every(isSignIn));
  const laterCardOf = (ask: EvaluatedThreadAsk): LaterCard | undefined => args.laterCards?.find((card) =>
    card.cardId === ask.cardId || (card.askMessageId !== null && ask.mergedMessageIds.has(card.askMessageId)));
  /** Whether the person moved this ask, or an item of it, to another day. It waits for that day then, whatever the agent does until it asks anew. */
  const isPutOff = (ask: EvaluatedThreadAsk): boolean => answers?.isPutOff({ threadId, askMessageId: ask.messageId }) === true;
  const cardOf = (said: ClosingAsk, { bodyText: text, messageId, createdAt }: EvaluatedThreadAsk) =>
    closingCard(said, { threadId, threadTitle, threadLink: null, workspace, text, messageId, createdAt, buriedTurns: 0 });
  /**
   * Whether a question that the agent stopped for shows no card: the person dismissed the same words before, or has them in Later, or
   * a rule hides it. It takes the place of nothing then, or the agent would wait and nothing in the list would say so.
   */
  const isUnseen = (ask: EvaluatedThreadAsk): boolean => {
    if (isPassing(ask)) return false;
    const isItsWords = (card: { fingerprint: string; askMessageId: string | null }) => card.fingerprint === ask.dedupKey && card.askMessageId !== ask.messageId;
    const said = saidByIdx.get(ask.msgIdx);
    return Boolean(args.cardMarks?.some((mark) => mark.isHidden && isItsWords(mark)) ||
      args.laterCards?.some((card) => !(ask.createdAtMs > card.until) && isItsWords(card)) || (said && args.rules?.length &&
        evaluateCardWithRules(cardOf(said, ask), [...args.rules]).status === 'hidden'));
  };
  /**
   * Whether a newer question leaves this one alone: the person opened it again, or had put it to Later until after that, or to another
   * day, or sees this one and not the newer one.
   */
  const isKept = (ask: EvaluatedThreadAsk, newer: EvaluatedThreadAsk): boolean => {
    const later = laterCardOf(ask);
    return ask.openedAtMs !== undefined || (later !== undefined && !(newer.createdAtMs > later.until)) || isPutOff(ask) ||
      (isUnseen(newer) && !isUnseen(ask));
  };
  /** Whether a question stood when this one was asked. A card whose message is gone from T3 can be newer than all that is read here. */
  const stoodBefore = (ask: EvaluatedThreadAsk, newer: EvaluatedThreadAsk): boolean =>
    ask.msgIdx >= 0 || !(ask.createdAtMs > newer.createdAtMs);
  /**
   * Whether a newer question takes the place of an older one. A conversation has one question that the agent stopped for
   * at a time, the newest, and beside it one that it asked in passing. A draft waits for an answer of its own.
   */
  const givesWay = (older: EvaluatedThreadAsk, newer: EvaluatedThreadAsk): boolean => !isKept(older, newer) &&
    (isFailureOnly(older) || isFailureOnly(newer) ? isFailureOnly(older) && isFailureOnly(newer)
      : !hasDraft(older) && (isInPassing(older) || !isInPassing(newer)));

  // Pre-parse timeline asks so we can match stored SQLite cards against timeline messages accurately
  const parsedByIdx = new Map<number, ParsedClosingBlock>();
  const saidByIdx = new Map<number, ClosingAsk>();
  const timelineAskByIdx = new Map<number, EvaluatedThreadAsk>();
  const talk = messages.map((msg, i): Turn => (
    { id: msg.message_id, at: msg.created_at, runId: msg.run_id ?? null, person: operatorTurn(i), asks: null }));
  const timelineMessageIds = new Set<string>();
  const timelineLatestMsByDedupKey = new Map<string, number>();

  for (let i = 0; i < messages.length; i++) {
    if ((i & 15) === 0) yield;
    const msg = messages[i];
    if (msg.role !== 'assistant' || !msg.text) continue;
    let fallbackGrantContext: string | undefined;
    if (
      /\b(?:grant\s+above|using\s+(?:the\s+(?:text|details?|justification|info(?:rmation)?|block|spec(?:ification)?)\s+(?:in|from)\s+)?my\s+(?:last|earlier|previous)\s+message)\b/i.test(
        msg.text
      ) &&
      extractGrantSpecBlocks(msg.text).length === 0
    ) {
      let seenAssistant = 0;
      for (let prevIdx = i - 1; prevIdx >= 0 && seenAssistant < 5; prevIdx--) {
        const prevMsg = messages[prevIdx];
        if (prevMsg.role !== 'assistant' || !prevMsg.text) continue;
        seenAssistant++;
        if (extractGrantSpecBlocks(prevMsg.text).length > 0) {
          fallbackGrantContext = prevMsg.text;
          break;
        }
      }
    }
    const parsed = parseClosingBlock(msg.text, msg.created_at, fallbackGrantContext);
    if (!parsed) continue;
    parsedByIdx.set(i, parsed);
    const createdAtMs = Date.parse(msg.created_at);
    const named = parsed.items.length > 0;
    const waits = parsed.state === 'FAILED' || (parsed.state === 'NEEDS YOU' && !parsed.hadExplicitAskLine);
    if (parsed.hadExplicitAskLine && !named && !parsed.leavesOpen) talk[i].asks = [];
    if (named || waits) {
      const classified = readClosingAsk(threadId, msg.text, parsed, msg.drafts);
      saidByIdx.set(i, classified);
      if (named && !parsed.leavesOpen) talk[i].asks = classified.items;
      // What stood under a DONE from before the rule for it made no card then.
      if (parsed.state === 'DONE' && !(createdAtMs >= doneRuleFrom)) continue;
      const ask: EvaluatedThreadAsk = {
        msgIdx: i,
        messageId: msg.message_id,
        mergedMessageIds: new Set(msg.message_id ? [msg.message_id] : []),
        createdAt: msg.created_at,
        createdAtMs,
        kind: classified.kind,
        priority: classified.priority,
        isAuthAsk: classified.kind === 'auth_grant',
        dedupKey: classified.fingerprint,
        askText: classified.askText,
        bodyText: msg.text,
        drafts: msg.drafts,
        block: parsed,
        state: parsed.state,
        items: classified.items,
        resolvedAt: null,
      };
      timelineAskByIdx.set(i, ask);
      if (msg.message_id) timelineMessageIds.add(msg.message_id);
      const prevMs = timelineLatestMsByDedupKey.get(classified.fingerprint) ?? -Infinity;
      if (Number.isFinite(createdAtMs) && createdAtMs > prevMs) {
        timelineLatestMsByDedupKey.set(classified.fingerprint, createdAtMs);
      }
    }
  }

  // Any stored open/snoozed SQLite card not present in the scanned message window starts as a pre-window open ask
  const preWindowAsks: EvaluatedThreadAsk[] = [];
  /** When each of them was asked last. The card of a report keeps its first time. */
  const lastAskedMs = new Map<EvaluatedThreadAsk, number>();
  const preWindowCardIds = new Set<string>();
  // A question from another agent's turn stands beside the ordinary one. Only the link sees which report replaces it.
  const beside = new Set<EvaluatedThreadAsk>();
  for (const c of storedCards ?? []) {
    const cMs = Date.parse(c.askCreatedAt);
    const inTimelineById = Boolean(c.askMessageId && timelineMessageIds.has(c.askMessageId));
    const latestFpMs = timelineLatestMsByDedupKey.get(c.fingerprint);
    const inTimelineByFp =
      latestFpMs !== undefined && (!Number.isFinite(cMs) || latestFpMs >= cMs);
    if (inTimelineById || inTimelineByFp) continue;

    preWindowCardIds.add(c.id);
    preWindowAsks.push({
      msgIdx: -1,
      messageId: c.askMessageId ?? null,
      mergedMessageIds: new Set(c.askMessageId ? [c.askMessageId] : []),
      createdAt: c.askCreatedAt,
      createdAtMs: cMs,
      kind: c.kind,
      priority: c.priority,
      isAuthAsk: c.kind === 'auth_grant',
      dedupKey: c.fingerprint,
      askText: c.items.length > 0 ? c.items.map((it) => it.ask).join('\n') : c.summary,
      bodyText: c.body,
      state: c.metadata?.closingState as EvaluatedThreadAsk['state'],
      draftIds: draftIdsOf(c.metadata),
      items: c.items,
      cardId: c.id,
      resolvedAt: null,
    });
    if (c.metadata?.agentTurn || c.metadata?.reminded) beside.add(preWindowAsks.at(-1)!);
    const { reportedAt } = c.metadata ?? {};
    lastAskedMs.set(preWindowAsks.at(-1)!, typeof reportedAt === 'string' ? Date.parse(reportedAt) : cMs);
  }

  /**
   * Questions that a DONE left open. What a person types after it is a new task as often as an answer, so
   * these take only words that are all about one of them. The others are the questions of the current talk.
   */
  const leftOpen: EvaluatedThreadAsk[] = preWindowAsks.filter((ask) => ask.createdAtMs >= doneRuleFrom || isPassing(ask));
  const openAsks: EvaluatedThreadAsk[] = preWindowAsks.filter((ask) => !leftOpen.includes(ask));
  /** What the agent asked in passing in the current talk. It stands beside what it stopped for, and changes nothing there. */
  let passing = null as EvaluatedThreadAsk | null;
  /** What takes only words that are all about it. */
  const apart = (): EvaluatedThreadAsk[] => (passing ? [...leftOpen, passing] : leftOpen);
  let cycleAsks: EvaluatedThreadAsk[] = [...openAsks];
  const distinctiveTracker = new CycleDistinctiveTracker();
  for (const ask of openAsks) distinctiveTracker.upsert(ask);
  const getDistinctiveMap = (): Map<string, DistinctiveAskRule> =>
    distinctiveTracker.getMap(cycleAsks);
  const resetCycleAsks = (): void => {
    cycleAsks = [];
    distinctiveTracker.reset();
  };
  const resolvedAsks: EvaluatedThreadAsk[] = [];
  /** What a newer message goes on with. */
  const wentOn: EvaluatedThreadAsk[] = [];
  let hadMultiAskCycle = cycleAsks.length >= 2;
  let scopedReply = false;
  let pendingInventoryQuestionIdx = -1;
  let latestDoneAt: string | null = null;
  const notedDraftIds = notedBefore(dispatches);
  /** Drafts whose Inbox card closed with a reply in other words. */
  const answeredDraftIds = new Set<string>();
  const finishedDraftIds = new Set<string>();
  let answersDraftNote = false;
  let hadDoneToNote = false;
  /** Drafts that a newer one took back. */
  const takenBackIds = new Set<string>();
  const namesOf = perAsk((ask) => nameDrafts(ask.messageId, draftsOf(ask)));
  const draftIdsIn = (ask: EvaluatedThreadAsk): readonly string[] =>
    ask.draftIds?.length ? ask.draftIds : namesOf(ask).map(({ id }) => id);
  const holdsUnansweredDraft = (ask: EvaluatedThreadAsk): boolean =>
    draftIdsIn(ask).some((id) => !notedDraftIds.has(id) && !answeredDraftIds.has(id));
  /** This draft and the others of its message. A reply on their card answers them all. */
  const withItsMessage = (draftId: string): readonly string[] =>
    [...leftOpen, ...openAsks, ...resolvedAsks].map(draftIdsIn).find((ids) => ids.includes(draftId)) ?? [draftId];
  /** Whether message `i` takes back the last draft that an ask is about, without asking the same again. */
  const endsWithDraft = (ask: EvaluatedThreadAsk, i: number, newer: NewerDrafts): boolean => {
    const drafts = askedDraftsOf(ask);
    const names = drafts.length ? namesOf(ask) : [];
    const takenBack = names.filter(({ id }, n) => takesBack(newer, { ...drafts[n], id }, notedDraftIds));
    for (const { id } of takenBack) takenBackIds.add(id);
    return takenBack.length > 0 && names.every(({ id, isClosed }) => isClosed || takenBackIds.has(id)) &&
      timelineAskByIdx.get(i)?.dedupKey !== ask.dedupKey;
  };
  let latestResolvedProgressHumanIdx = -1;
  let latestResolvedProgressRunningIdx = -1;

  const canResolve = (ask: EvaluatedThreadAsk, eventIdx: number, eventMs: number): boolean => {
    if (ask.openedAtMs !== undefined && !(eventMs > ask.openedAtMs)) return false;
    if (ask.msgIdx >= 0) return eventIdx > ask.msgIdx;
    return Number.isFinite(eventMs) && Number.isFinite(ask.createdAtMs) && eventMs > ask.createdAtMs;
  };

  const canResolveDone = (ask: EvaluatedThreadAsk, eventIdx: number, eventMs: number): boolean => {
    const eventMsgId = messages[eventIdx]?.message_id;
    if (eventMsgId && (ask.messageId === eventMsgId || ask.mergedMessageIds.has(eventMsgId))) {
      return false;
    }
    if (Number.isFinite(eventMs) && Number.isFinite(ask.createdAtMs)) {
      return eventMs > ask.createdAtMs;
    }
    return ask.msgIdx >= 0 && eventIdx > ask.msgIdx;
  };

  /** The one that the next such message takes the place of. One that is kept beside a newer one has a key of its own. */
  const openPassing = (): EvaluatedThreadAsk | undefined => apart().find((ask) => ask.dedupKey === passingKey);
  const standsApart = (ask: EvaluatedThreadAsk): void => {
    ask.dedupKey = `${passingKey}:${ask.cardId ?? laterCardOf(ask)?.cardId ?? ask.messageId}`;
  };
  /** Whether the closing lines of a message say themselves what is left of this: they ask something else, or a report's say "none". */
  const isUpTo = (i: number, ask: EvaluatedThreadAsk): boolean => {
    const { asks } = talk[i];
    return isPassing(ask) && asks !== null && (asks.length > 0 ? ask.openedAtMs === undefined : isReport(ask));
  };
  const takeOut = (ask: EvaluatedThreadAsk): boolean => {
    if (ask === passing) {
      passing = null;
      return true;
    }
    return [openAsks, leftOpen, resolvedAsks].some((list) => list.includes(ask) && list.splice(list.indexOf(ask), 1));
  };

  const leaveCycle = (ask: EvaluatedThreadAsk): void => {
    const at = cycleAsks.indexOf(ask);
    if (at === -1) return;
    cycleAsks.splice(at, 1);
    distinctiveTracker.remove(ask.dedupKey);
  };

  /** The asks that the rules leave open at the message at hand: a plan has read it for them or reads it now, or the person moved them to another day. */
  const noAsks: ReadonlySet<EvaluatedThreadAsk> = new Set();
  let leftToPlan = noAsks;
  const resolveAsk = (ask: EvaluatedThreadAsk, resolvedAt: string): void => {
    if (ask.resolvedAt !== null || leftToPlan.has(ask) || !takeOut(ask)) return;
    ask.resolvedAt = resolvedAt;
    resolvedAsks.push(ask);
  };

  const addToTalk = (ask: EvaluatedThreadAsk): void => {
    openAsks.push(ask);
    const existingCycleIdx = cycleAsks.findIndex((a) => a.dedupKey === ask.dedupKey);
    if (existingCycleIdx !== -1) {
      cycleAsks[existingCycleIdx] = ask;
    } else {
      cycleAsks.push(ask);
    }
    distinctiveTracker.upsert(ask);
    if (cycleAsks.length >= 2) hadMultiAskCycle = true;
  };

  // Of the cards whose messages are not read, too, only the newest question waits. An earlier version left more of them open.
  const byTime = preWindowAsks.filter((ask) => !beside.has(ask)).sort((a, b) => lastAskedMs.get(a)! - lastAskedMs.get(b)!);
  for (const [at, ask] of byTime.entries()) {
    const newer = byTime.slice(at + 1).find((other) => givesWay(ask, other));
    if (!newer || args.cardMarks?.some((mark) => mark.open && mark.cardId === ask.cardId)) continue;
    ask.askedAgain = !isFailureOnly(newer);
    resolveAsk(ask, newer.createdAt);
    leaveCycle(ask);
  }

  const doneStepsByAsk = new WeakMap<EvaluatedThreadAsk, Set<number>>();
  /** The person can name the steps of one question in several messages. */
  const isAuthAskAnswered = (ask: EvaluatedThreadAsk, i: number, scopedBody?: string): boolean => {
    const words = scopedBody ?? messages[i].text ?? '';
    if (scopedBody !== undefined ? isExplicitAuthCompletion(words) : isMsgAuthCompletion(i)) return true;
    const nums = completedStepNumbers(words);
    if (nums.length === 0) return false;
    let seen = doneStepsByAsk.get(ask);
    if (!seen) {
      seen = new Set<number>();
      doneStepsByAsk.set(ask, seen);
    }
    for (const n of nums) seen.add(n);
    return !isAuthFollowUp(words) && isEachDone(ask.items, seen);
  };

  /** Whether words typed for this question answer it. `scopedBody` is what stands under a `[Re: …]` header. */
  const isAnswerTo = (ask: EvaluatedThreadAsk, i: number, scopedBody?: string): boolean => {
    if (ask.isAuthAsk) return isAuthAskAnswered(ask, i, scopedBody);
    if (scopedBody !== undefined) return isAnswer(ask, scopedBody);
    const words = messages[i].text ?? '';
    return isQuotedIn(ask, words) ||
      (!isMsgHousekeeping(i) && !isMsgGeneralFollowUp(i) && !isUnrelatedCompletionForChoiceAsk(ask.askText, words));
  };

  /** Whether the agent asked nothing since this question that the message could answer as well. */
  const isLastAsked = (ask: EvaluatedThreadAsk, i: number): boolean =>
    !messages.slice(ask.msgIdx + 1, i).some((m) => m.role === 'assistant' && m.text?.includes('?'));

  /** Whether words name a question that a DONE left open, or one asked in passing, and none of the current talk. */
  const isForLeftOpen = (words: string): boolean => {
    const topics = [...tokenizeTopicText(stripReplyEnvelope(words))].filter((t) => !SOLE_ASK_GENERIC_ACTION_VERBS.has(t));
    const name = (asks: readonly EvaluatedThreadAsk[]): boolean =>
      asks.some((ask) => topics.some((t) => getAskOnlyTokens(ask).has(t)));
    return name(apart()) && !name(cycleAsks);
  };

  const cardMarks = (args.cardMarks ?? [])
    .map((mark) => ({ ...mark, atMs: Date.parse(mark.at) }))
    .filter((mark) => Number.isFinite(mark.atMs))
    .sort((a, b) => a.atMs - b.atMs);
  /** The same message with the same text is the same ask, also when an older version took other words from it. */
  const isMarkOf = (mark: CardMark, ask: EvaluatedThreadAsk): boolean => {
    const { askMessageId } = mark;
    const isIts = Boolean(askMessageId) && ask.messageId === askMessageId;
    // A later message can ask in passing what the card did not show. That card may have left its words to a newer one.
    const isAll = () => mark.hadAll?.(ask.items) ?? true;
    if (isPassing(ask)) return isIts ? Boolean(mark.isReport) || isAll() : !askMessageId && ask.dedupKey === mark.fingerprint;
    if (!askMessageId) return ask.dedupKey === mark.fingerprint;
    if (!isIts && (mark.thisMessageOnly || ask.kind === 'outbound_draft' || !ask.mergedMessageIds.has(askMessageId))) return false;
    const text = () => (isIts ? ask.bodyText : messages.find((message) => message.message_id === askMessageId)?.text ?? '').trim();
    return ask.dedupKey === mark.fingerprint || (Boolean(mark.shows?.(text())) && isAll());
  };
  /** What the person's own words closed. */
  const closedBySaid = (args.cardMarks ?? []).filter(({ said }) => said);
  /** Whether an earlier reading took this message for the answer to a card. It says nothing of what was open beside that. */
  const wasForACard = (i: number): boolean => closedBySaid.some(({ open, said }) => !open && said === messages[i].message_id) ||
    cardMarks.some(({ open, atMs }) => !open && atMs === Date.parse(messages[i].created_at));
  /** The words of the person that were for one of several questions, by index. */
  const forOne = new Set<number>();
  /** Takes in what was done on the cards before this time. */
  const readCardMarks = (beforeMs: number): void => {
    while (cardMarks.length > 0 && cardMarks[0].atMs < beforeMs) {
      const mark = cardMarks.shift()!;
      const isMarked = (ask: EvaluatedThreadAsk): boolean => isMarkOf(mark, ask);
      if (!mark.open) {
        for (const ask of [...apart(), ...openAsks].filter(isMarked)) resolveAsk(ask, mark.at);
        if (openAsks.length === 0) resetCycleAsks();
        continue;
      }
      for (const id of mark.draftIds ?? []) for (const ids of [notedDraftIds, answeredDraftIds, finishedDraftIds, takenBackIds]) ids.delete(id);
      const known = [...openAsks, ...apart(), ...resolvedAsks];
      const itself = known.filter(isMarked).at(-1);
      // Its card shows this very message, so what asked the same again has a card of its own.
      const ask = itself ?? wentOn.find(({ messageId }) => mark.askMessageId !== null && messageId === mark.askMessageId);
      if (!ask) continue;
      if (!itself) for (const { mergedMessageIds } of known) for (const id of ask.mergedMessageIds) mergedMessageIds.delete(id);
      takeOut(ask);
      doneStepsByAsk.delete(ask);
      Object.assign(ask, { resolvedAt: null, askedAgain: undefined, endedWithDraft: undefined, typedUnder: undefined, openedAtMs: mark.atMs,
        cardId: ask.cardId ?? mark.cardId });
      if (!isPassing(ask)) addToTalk(ask);
      else if (mark.fingerprint === passingKey && !openPassing()) {
        ask.dedupKey = passingKey;
        if (passing) leftOpen.push(passing);
        passing = ask;
      } else {
        if (mark.fingerprint === passingKey) standsApart(ask);
        else ask.dedupKey = mark.fingerprint;
        leftOpen.push(ask);
      }
    }
  };

  const userTurns: number[] = [];
  /** What led to a message with closing lines. */
  const ledTo = (i: number) => {
    const before = [...parsedByIdx].filter(([k, block]) => k < i && block.state !== 'RUNNING').at(-1)?.[0] ?? -1;
    const answered = userTurns.filter((j) =>
      messages[j].run_id && messages[i].run_id ? inOneRun(j, i) : j > before);
    const asked = answered.map((j) => (operatorTurn(j) ? asksAgent(messages[j].text ?? '', dispatches.has(j)) : null));
    const askedBack = asked.length > 0 && !asked.includes(null);
    return { before, answered, askedForAll: askedBack && !asked.includes('back'), askedBack };
  };
  // Where each run first shows, and where its agent first says something.
  const began = new Map<string, number>();
  const spoke = new Map<string, number>();
  for (const [i, { role, run_id: runId }] of messages.entries()) {
    if (runId && !began.has(runId)) began.set(runId, i);
    if (runId && role === 'assistant' && !spoke.has(runId)) spoke.set(runId, i);
  }
  /** Whether the agent had this message when it wrote that one: they stand in one run, or the run of the message came first. */
  const hadRead = (message: number, said: number): boolean => {
    if (inOneRun(message, said) || spoke.get(messages[message].run_id!)! < said) return true;
    // Another turn can begin while these words still wait in the queue.
    if (Date.parse(messages[message].run_started_at ?? '') >= Date.parse(messages[said].created_at)) return false;
    return !(began.get(messages[said].run_id!)! < message);
  };

  // ---- What the person's own words settle, where a plan can read them ----

  /** The person's message that closed the card of an ask, while the agent has said nothing since it had it. */
  const closedWith = (ask: EvaluatedThreadAsk): string | undefined => {
    const said = closedBySaid.find((mark) => isMarkOf(mark, ask))?.said;
    if (!said || waiting.some(({ messageId }) => messageId === said)) return said;
    const at = messages.findIndex((message) => message.message_id === said);
    return at < 0 || messages.some(({ role }, i) => i > at && role === 'assistant' && hadRead(at, i)) ? undefined : said;
  };
  /** An ask as its card shows it. */
  const asShown = (ask: EvaluatedThreadAsk): OpenAsk => {
    const more = { finishedAt: messages[ask.msgIdx]?.msg_updated_at, said: closedWith(ask) };
    const said = saidByIdx.get(ask.msgIdx);
    if (said) {
      return { ...cardOf(said, ask), ...more };
    }
    const card = storedCards?.find(({ id }) => id === ask.cardId);
    return {
      threadId, askMessageId: ask.messageId, askCreatedAt: ask.createdAt, kind: ask.kind, items: ask.items ?? [], summary: card?.summary ?? ask.askText,
      body: ask.bodyText, recommendedDefault: card?.recommendedDefault ?? null, workspace: card?.workspace ?? workspace, ...more,
    };
  };
  /** T3 may date a message by when its run began, and this inbox knows when it sent one that nobody has changed since. */
  const wordsAt = (i: number): PersonsWords => {
    const { message_id: messageId, text, created_at } = messages[i];
    const at = wordedAt(messages[i]);
    const sentMs = at === created_at ? dispatches.get(i)?.createdAtMs ?? NaN : NaN;
    return { messageId, text: text ?? '', at: sentMs < Date.parse(at) ? new Date(sentMs).toISOString() : at, t3At: created_at };
  };
  const finishedAt = (i: number): string => messages[i].msg_updated_at ?? messages[i].created_at;
  /** What a message asks in plain words. One that the agent went on after may be said to itself, so it has to be surely for the person. */
  const plainAt = (i: number): ClosingAsk | null => {
    const { role, text, drafts } = messages[i];
    if (role !== 'assistant' || !text || parsedByIdx.has(i)) return null;
    const quote = args.ending?.(threadId, messages[i].message_id, endingHash(text));
    const plain = quote ? { ask: quote, offer: false, sure: true } : readPlainAsk(text);
    const isLast = messages.slice(i + 1).find((one) => one.role === 'user' || one.role === 'assistant')?.role !== 'assistant';
    return plain && !plain.offer && (plain.sure || isLast) ? readPlainQuestion(threadId, text!, plain, drafts) : null;
  };
  /** Whether the agent had stopped for an ask that still waited for its answer at a time. */
  const waitedAt = (ask: EvaluatedThreadAsk | undefined, ms: number): boolean => ask !== undefined && !isInPassing(ask) && !isFailureOnly(ask) &&
    !hasDraft(ask) && (ask.resolvedAt === null || Date.parse(ask.resolvedAt) >= ms);
  const askedByIdx = new Map<number, AskedAt | null>();
  /** What the agent asks in a message, with closing lines or without them. */
  const askedIn = (i: number): AskedAt | null => {
    if (!askedByIdx.has(i)) {
      const said = saidByIdx.get(i) ?? plainAt(i);
      const { message_id: messageId, created_at: createdAt, text } = messages[i];
      askedByIdx.set(i, said && {
        at: Date.parse(finishedAt(i)),
        ask: { ...closingCard(said, { threadId, threadTitle, threadLink: null, workspace, text: text ?? '', messageId, createdAt, buriedTurns: 0 }), finishedAt: finishedAt(i) },
        isInPassing: isPassingState(parsedByIdx.get(i)?.state),
        waitedAt: (ms) => waitedAt([...leftOpen, ...openAsks, ...resolvedAsks].find((one) => one.msgIdx === i), ms),
      });
    }
    return askedByIdx.get(i)!;
  };
  const sentFrom = new Map<string, string | null | undefined>();
  /** The message of the agent that somebody answered on a card of another inbox, as the ID of that answer says. */
  const answeredBy = (messageId: string): string | null | undefined => {
    if (!sentFrom.has(messageId)) {
      sentFrom.set(messageId, askOfReply(messageId, [...messages.map((one) => (one.role === 'assistant' ? one.message_id : null)), ...preWindowAsks.flatMap((ask) => [...ask.mergedMessageIds])]));
    }
    return sentFrom.get(messageId);
  };
  /** These words with the ask that they are for, when it is another one than this. `ours` is the ask whose card here they were sent from. */
  const withTheirAsk = (words: PersonsWords, ask: EvaluatedThreadAsk, ours?: string | null): PersonsWords => {
    const sentFor = ours ?? answeredBy(words.messageId);
    const ms = Date.parse(words.at);
    const askedAt = (one: EvaluatedThreadAsk) => (one.msgIdx < 0 ? lastAskedMs.get(one) ?? one.createdAtMs : Date.parse(finishedAt(one.msgIdx)));
    const at = askedAt(ask);
    if (ms >= at && sentFor && ask.mergedMessageIds.has(sentFor)) return { ...words, isForIt: true };
    if (ms < at && ask.msgIdx < 0) return words;
    // One that has waited for its day for long is from before all messages here.
    const others = preWindowAsks.filter((one) => one !== ask).map((one): AskedAt => (
      { at: askedAt(one), ask: asShown(one), isInPassing: isInPassing(one), waitedAt: (then) => waitedAt(one, then) }));
    others.push(...[...saidByIdx.keys()].flatMap((i) => (i === ask.msgIdx ? [] : askedIn(i) ?? [])));
    // What it asked in plain words counts when it had stopped for nothing since.
    for (let i = messages.length - 1, plain: AskedAt | null = null; i >= 0 && !plain; i--) {
      if (!(Date.parse(finishedAt(i)) <= ms) || isPassingState(parsedByIdx.get(i)?.state)) continue;
      if (i === ask.msgIdx || saidByIdx.has(i)) break;
      plain = askedIn(i);
      if (plain) others.push(plain);
    }
    return theirAsk(words, { at, ask: asShown(ask), isInPassing: isInPassing(ask) }, others, sentFor);
  };
  /** One with several items that waits for the day it was moved to: what the agent says of one of them is nothing about the others. */
  const waitsForItsDay = (ask: EvaluatedThreadAsk): boolean => isPutOff(ask) && asShown(ask).items.length > 1;
  /** Whether a plan has read what the person typed for this ask, or reads it now. The rules on words pass over it then. */
  const isLeftToPlan = (ask: EvaluatedThreadAsk, i: number): boolean => {
    if (!answers || dispatches.has(i) || !messages[i].text?.trim()) return false;
    const how = answers.look(asShown(ask), [withTheirAsk(wordsAt(i), ask)]).words.get(messages[i].message_id);
    return how === 'read' || how === 'wait';
  };
  /**
   * The person's words that count for an ask, oldest first: those written after it, and those that the agent had not read
   * when it wrote the ask. An answer from a card is left out when it was sent after the ask, for its card knows of it, unless
   * T3 brings it to the agent after it had seemed lost, or a version that could not read it had sent it.
   */
  const wordsFor = (ask: EvaluatedThreadAsk): PersonsWords[] => {
    const isBeforeOpening = (ms: number) => ask.openedAtMs !== undefined && !(ms > ask.openedAtMs);
    // What was sent from the card of another ask is for that one.
    const isFromItsCard = (sentFor: string | null | undefined) => !sentFor || ask.mergedMessageIds.has(sentFor);
    // What a button of this version says is on the card, or comes there with the next try.
    const isMissed = (sentAtMs: number, one: PersonsWords) => sentAtMs < answers!.from && answers!.isMissed(asShown(ask), one);
    const read = (i: number) => withTheirAsk(wordsAt(i), ask, dispatches.get(i)?.askMessageId);
    const arrived = userTurns.filter((i) => {
      const ms = Date.parse(messages[i].created_at);
      if (!operatorTurn(i) || !messages[i].text?.trim() || isBeforeOpening(ms)) return false;
      // T3 may date a message by when its run began, and this inbox knows when it was sent.
      if (canResolve(ask, i, ms)) {
        const sent = dispatches.get(i);
        return !sent || sent.createdAtMs < ask.createdAtMs ||
          (isFromItsCard(sent.askMessageId) && (answers!.isGone(threadId, messages[i].message_id) || isMissed(sent.createdAtMs, read(i))));
      }
      return i < ask.msgIdx && !hadRead(i, ask.msgIdx);
    });
    const held = waiting.filter(({ at }) => !isBeforeOpening(Date.parse(at)))
      .map(({ own, sentFor, ...words }) => ({ own, sentFor, words: withTheirAsk(words, ask, sentFor) }))
      .filter(({ own, sentFor, words }) => !(own && Date.parse(words.at) > ask.createdAtMs && !(isFromItsCard(sentFor) && isMissed(Date.parse(words.at), words))));
    return [...arrived.map(read), ...held.map(({ words }) => words)].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  };

  /**
   * Closes what a DONE settles beside the questions that closed with their answer. The talk is over then. This is
   * the one place that says which questions a DONE may close. A question in plain words, once such a one is an
   * ask, belongs here too: only a DONE whose run began with the person's own message closes it.
   */
  const settle = (i: number, doneMs: number): void => {
    const { before, answered, askedForAll, askedBack } = ledTo(i);
    // What this DONE asks again stays open.
    const again = talk[i].asks ?? [];
    // A reading that begins in the middle of what led to this DONE, or lacks what people wrote, does not show who did.
    const isCut = answered.length === 0 && (args.metadataUnavailable ||
      (messages[0].run_id && messages[i].run_id ? inOneRun(0, i) : before < 0));
    const onItsOwn = !isCut && !answered.some(operatorTurn);
    for (const ask of [...apart(), ...openAsks]) {
      if (!canResolveDone(ask, i, doneMs) || asksAllOf(again, ask.items) || isUpTo(i, ask) || isPutOff(ask)) continue;
      const inOneGo = ask.msgIdx >= 0 && inOneRun(ask.msgIdx, i) &&
        !userTurns.some((j) => j > ask.msgIdx && inOneRun(j, i));
      const dealtWith = ask.typedUnder !== undefined && hadRead(ask.typedUnder, i);
      const isDoneWith = askedForAll || (!ask.openedAtMs && (inOneGo || (onItsOwn && isOver(ask, doneMs))));
      if (dealtWith || (isDoneWith && !parsedByIdx.get(i)?.leavesOpen)) {
        resolveAsk(ask, messages[i].created_at);
      }
    }
    if (askedBack) {
      if (openAsks.length === 0) resetCycleAsks();
      return;
    }
    leftOpen.push(...openAsks.splice(0), ...(passing ? [passing] : []));
    passing = null;
    resetCycleAsks();
  };

  for (let i = 0; i < messages.length; i++) {
    if ((i & 3) === 0) yield;
    const msg = messages[i];
    const msgMs = Date.parse(msg.created_at);
    leftToPlan = noAsks;
    readCardMarks(msgMs);

    if (msg.role === 'user') {
      if (saidElsewhere.has(i)) continue;
      userTurns.push(i);
      // A completion for a contextual closing reply belongs to that ask. Applying a
      // thread-wide cutoff on its immediate reply would also retire unanswered siblings.
      // Keep-open / deferral replies never block a later cycle DONE.
      const dispatchRec = dispatches.get(i);
      if (dispatchRec?.draftId) notedDraftIds.add(dispatchRec.draftId);
      if (dispatchRec?.answeredDraftId) for (const id of withItsMessage(dispatchRec.answeredDraftId)) answeredDraftIds.add(id);
      answersDraftNote = Boolean(dispatchRec?.draftId);
      const rawMsgText = msg.text ?? '';
      const scopedHeaderMatch = namedReply(rawMsgText);
      const sentFor = answeredBy(msg.message_id);
      /** Whether an answer from a card is for this ask. Its ID says that better than the line above its words. */
      const isAbout = (ask: EvaluatedThreadAsk): boolean =>
        (sentFor === undefined ? doesScopedHeaderMatchAsk(scopedHeaderMatch!.question, ask) : ask.mergedMessageIds.has(sentFor ?? ''));
      let strippedReplyBody = '';
      let isKeepOpenScopedReply = false;
      if (scopedHeaderMatch) {
        strippedReplyBody = stripReplyEnvelope(scopedHeaderMatch.words).trim();
        if (dispatchRec?.cardId || cycleAsks.length >= 2) {
          isKeepOpenScopedReply =
            !strippedReplyBody ||
            isHousekeepingText(strippedReplyBody) ||
            isGeneralFollowUp(strippedReplyBody) ||
            /\b(?:keep\s+(?:it|this|that|the\s+\w+)?\s*open|leave\s+(?:it|this|that|the\s+\w+)?\s*open|defer\s+for\s+now|not\s+now\.\s+do\s+not\s+act\s+on\s+this\s+yet)\b/i.test(
              personsWords(strippedReplyBody)
            );
        }
        scopedReply = Boolean((dispatchRec?.cardId || cycleAsks.length >= 2) && !isKeepOpenScopedReply);
      } else {
        scopedReply = false;
      }
      if (!operatorTurn(i) || dispatches.has(i)) continue;
      const msgText = rawMsgText;
      if (OPERATOR_INVENTORY_QUESTION_RE.test(scopedHeaderMatch ? strippedReplyBody : msgText)) {
        pendingInventoryQuestionIdx = i;
      } else {
        pendingInventoryQuestionIdx = -1;
      }
      if (wasForACard(i)) {
        forOne.add(i);
        readCardMarks(msgMs + 1);
        continue;
      }
      leftToPlan = new Set([...apart(), ...openAsks].filter((ask) => canResolve(ask, i, msgMs) && (isLeftToPlan(ask, i) || isPutOff(ask))));
      // Lines with the numbers of what it asked in passing last are for that, so what it stopped for waits on.
      if (passing && !scopedHeaderMatch && (sentFor === undefined || isAbout(passing)) && canResolve(passing, i, msgMs) && numberedAnswers(asShown(passing), msgText, msg.created_at)) {
        forOne.add(i);
        continue;
      }
      const named = apart().length === 0 ? [] : [...apart(), ...openAsks].filter((ask) =>
        canResolve(ask, i, msgMs) &&
        (scopedHeaderMatch || sentFor !== undefined
          ? isAbout(ask)
          : isAllAbout(ask, msgText) || (isQuotedIn(ask, msgText) && isLastAsked(ask, i))));
      if (named.length === 1 && apart().includes(named[0])) {
        forOne.add(i);
        if (isAnswerTo(named[0], i, scopedHeaderMatch ? strippedReplyBody : undefined)) {
          resolveAsk(named[0], msg.created_at);
        }
        continue;
      }
      // Words that name none are for what the agent asked last, unless it stopped for an answer.
      if (openAsks.length === 0 || (passing && !scopedHeaderMatch && named.length !== 1 && openAsks.every(isInPassing))) {
        if (passing && !scopedHeaderMatch && sentFor === undefined && canResolve(passing, i, msgMs) && canBeFor(passing, msgText) && isAnswerTo(passing, i)) {
          resolveAsk(passing, msg.created_at);
        }
        continue;
      }

      if (cycleAsks.length <= 1 && openAsks.length === 1) {
        const single = openAsks[0];
        if (canResolve(single, i, msgMs)) {
          let scopedHeaderMatchesSingle = true;
          if (scopedHeaderMatch) {
            const headerText = scopedHeaderMatch.question;
            if (isAbout(single)) {
              scopedHeaderMatchesSingle = true;
            } else if (sentFor !== undefined || resolvedAsks.some(isAbout)) {
              scopedHeaderMatchesSingle = false;
            } else {
              const headerTokens = tokenizeTopicText(headerText);
              const askTokens = getAskOnlyTokens(single);
              scopedHeaderMatchesSingle =
                headerTokens.size > 0 && [...headerTokens].every((tok) => askTokens.has(tok));
            }
            if (!scopedHeaderMatchesSingle && !isKeepOpenScopedReply) {
              scopedReply = true;
            }
          }
          if (
            scopedHeaderMatchesSingle &&
            (scopedHeaderMatch || (!isForLeftOpen(msgText) && (!isInPassing(single) || canBeFor(single, msgText)))) &&
            isAnswerTo(single, i, scopedHeaderMatch ? strippedReplyBody : undefined)
          ) {
            resolveAsk(single, msg.created_at);
          }
        }
      } else if (cycleAsks.length >= 2) {
        const eligible = openAsks.filter((a) => canResolve(a, i, msgMs));
        if (eligible.length > 0) {
          const distinctiveMap = getDistinctiveMap();
          if (scopedHeaderMatch) {
            // An explicit `[Re: <header>]` reply is strictly scoped to that named ask and must
            // NEVER fall through to close an unrelated remaining sibling ask if the header names
            // an already-closed or absent ask.
            const headerText = scopedHeaderMatch.question;
            let targetAsks = eligible.filter(isAbout);
            if (
              targetAsks.length !== 1 &&
              sentFor === undefined &&
              !resolvedAsks.some(isAbout)
            ) {
              const headerKeys = matchCycleAskKeys(headerText, distinctiveMap);
              if (headerKeys.length === 1) {
                targetAsks = eligible.filter((ask) => ask.dedupKey === headerKeys[0]);
              }
            }
            if (targetAsks.length === 1) {
              const target = targetAsks[0];
              const cleanCmd = strippedReplyBody.replace(/(?<![.!])[.!]+$/, '').trim();
              // What an ask puts in quotation marks to choose from is a few words.
              const exactQuotedCmd =
                cleanCmd.length > 0 &&
                cleanCmd.length <= 300 &&
                new RegExp(`["“]${escapeRegExp(cleanCmd)}["”]`, 'i').test(target.askText);
              const answered = target.isAuthAsk
                ? isAuthAskAnswered(target, i, strippedReplyBody)
                : exactQuotedCmd ||
                  (!isKeepOpenScopedReply &&
                    !isUnrelatedCompletionForChoiceAsk(target.askText, strippedReplyBody));
              if (answered) {
                resolveAsk(target, msg.created_at);
              }
            }
          } else {
            const evalUserText = msgText;
            const resolvedKeys = evaluateMultiAskUserMessage(
              evalUserText,
              eligible,
              cycleAsks.length,
              distinctiveMap
            );
            for (const ask of eligible) {
              if (resolvedKeys.has(ask.dedupKey)) {
                resolveAsk(ask, msg.created_at);
              }
            }
            // Fallback targeting for multi-ask HQ threads when shared vocabulary (e.g. multiple
            // grant asks or a fresh defaulted/numbered rollup) leaves `distinctiveMap` unable to isolate:
            if (resolvedKeys.size === 0 && !isHousekeepingText(evalUserText)) {
              const cleanedUserText = stripReplyEnvelope(evalUserText);
              // (a) Explicit grant filing/request resolves open grant asks ONLY when targets agree
              // (never closing unrelated accounts when another account's grant is reported complete)
              if (
                /\bgrant\b/i.test(cleanedUserText) &&
                isExplicitAuthCompletion(cleanedUserText)
              ) {
                const openGrantAsks = eligible.filter(
                  (ask) => ask.isAuthAsk && /\bgrant\b/i.test(ask.askText)
                );
                if (openGrantAsks.length > 0) {
                  const userAcct = extractGrantAccount(cleanedUserText, '');
                  const userPerms = extractGrantPermissionSets(cleanedUserText, '');
                  const userIssues = extractIssueKeysFromText(cleanedUserText);
                  const userSubjects = extractExplicitNamedSubjects(cleanedUserText);
                  const userDate = extractGrantDateTag(cleanedUserText, '');
                  const userTime = extractGrantTimeTag(cleanedUserText);
                  const hasExplicitTarget =
                    Boolean(userAcct) ||
                    userPerms.size > 0 ||
                    userIssues.size > 0 ||
                    userSubjects.size > 0 ||
                    Boolean(userDate) ||
                    Boolean(userTime);
                  const pluralGrantAll = matchesPluralAllQuantifier(
                    cleanedUserText,
                    cycleAsks.length,
                    openGrantAsks.length,
                    false
                  );
                  for (const ask of openGrantAsks) {
                    if (hasExplicitTarget) {
                      const askAcct = extractGrantAccount(ask.askText, ask.bodyText);
                      if (userAcct && askAcct !== userAcct) continue;
                      const askPerms = extractGrantPermissionSets(ask.askText, ask.bodyText);
                      if (userPerms.size > 0 && ![...userPerms].some((p) => askPerms.has(p))) continue;
                      const askIssues = extractIssueKeysFromText(`${ask.askText}\n${ask.bodyText.slice(0, 600)}`);
                      if (userIssues.size > 0 && ![...userIssues].some((k) => askIssues.has(k))) continue;
                      if (userDate) {
                        const askDate = extractGrantDateTag(ask.askText, ask.bodyText);
                        if (askDate && askDate !== userDate) continue;
                      }
                      if (userTime) {
                        const askTime = extractGrantTimeTag(ask.askText) ?? extractGrantTimeTag(ask.bodyText);
                        if (askTime && askTime !== userTime) continue;
                      }
                      const askSubjects = extractExplicitNamedSubjects(ask.askText);
                      if (
                        userSubjects.size > 0 &&
                        !userAcct &&
                        userPerms.size === 0 &&
                        userIssues.size === 0 &&
                        !userDate &&
                        !userTime &&
                        ![...userSubjects].some((s) => askSubjects.has(s) || askAcct === s)
                      ) {
                        continue;
                      }
                      resolveAsk(ask, msg.created_at);
                    } else if (pluralGrantAll || openGrantAsks.length === 1) {
                      resolveAsk(ask, msg.created_at);
                    } else {
                      // Multiple open grants and generic unscoped "I filed the grant": resolve
                      // only when all open grants target the same account (e.g. stacked same-account slots).
                      const accts = new Set(
                        openGrantAsks.map((a) => extractGrantAccount(a.askText, a.bodyText) ?? '')
                      );
                      if (accts.size <= 1) {
                        resolveAsk(ask, msg.created_at);
                      }
                    }
                  }
                }
              }
              // (b) "Go with defaults" / "use defaults" resolves the immediately preceding open defaulted ask
              if (
                GO_WITH_DEFAULTS_RE.test(cleanedUserText) &&
                !isGeneralFollowUp(cleanedUserText)
              ) {
                const defaultedEligible = eligible.filter(
                  (a) => !a.isAuthAsk && Boolean(a.block?.items.some((it) => it.hasDefault))
                );
                const latestEligible = eligible.at(-1);
                if (defaultedEligible.length === 1) {
                  resolveAsk(defaultedEligible[0], msg.created_at);
                } else if (
                  latestEligible &&
                  !latestEligible.isAuthAsk &&
                  latestEligible.block?.items.some((it) => it.hasDefault) &&
                  latestEligible.msgIdx >= 0 &&
                  i - latestEligible.msgIdx <= 3
                ) {
                  resolveAsk(latestEligible, msg.created_at);
                }
              }
              // (c) Multi-item numbered answers ("1. ... 2. ...") directly replying to an immediately preceding numbered ask
              if (
                /(?:^|\n)[^\S\n]*1\.\s/.test(cleanedUserText) &&
                /(?:^|\n)[^\S\n]*2\.\s/.test(cleanedUserText) &&
                !isGeneralFollowUp(cleanedUserText)
              ) {
                const latestEligible = eligible.at(-1);
                if (
                  latestEligible &&
                  !latestEligible.isAuthAsk &&
                  (latestEligible.block?.items.length ?? 0) >= 2 &&
                  latestEligible.msgIdx >= 0 &&
                  i - latestEligible.msgIdx <= 3
                ) {
                  resolveAsk(latestEligible, msg.created_at);
                }
              }
            }
            // Words that name none of them count for the newest question, where the talk is, once the agent
            // is done with them. A plain thanks says nothing.
            const newest = cycleAsks.reduce((a, b) => ((b.msgIdx - a.msgIdx || b.createdAtMs - a.createdAtMs) > 0 ? b : a));
            const command = stripReplyEnvelope(evalUserText);
            if (
              eligible.every((ask) => openAsks.includes(ask)) &&
              openAsks.includes(newest) &&
              matchCycleAskKeys(evalUserText, distinctiveMap).every((key) => key === newest.dedupKey) &&
              !isForLeftOpen(evalUserText) &&
              (!BARE_ACK_OR_RESUME_RE.test(command) || /^(?:resume|continue|proceed|go\s+ahead)\b/i.test(command)) &&
              isAnswerTo(newest, i) &&
              !leftToPlan.has(newest)
            ) {
              newest.typedUnder ??= i;
            }
          }
        }
      }

      if (openAsks.length === 0) {
        resetCycleAsks();
      }
      continue;
    }

    if (msg.role !== 'assistant' || !msg.text) continue;
    const parsed = parsedByIdx.get(i) ?? null;
    if (talk[i].asks?.length === 0) {
      // "None" in the answer to a question back says nothing about what was open before it.
      const { askedBack, askedForAll } = ledTo(i);
      if (askedBack && !askedForAll) talk[i].asks = null;
    }
    if (parsed && (parsed.state === 'NEEDS YOU' || parsed.state === 'FAILED' || parsed.state === 'RUNNING')) {
      scopedReply = false;
      if (parsed.state !== 'RUNNING') answersDraftNote = false;
    }

    // When the operator explicitly asked an inventory question ("Do you need anything from me?",
    // "Anything else you need from me?") and the agent replies with a complete inventory (never
    // partial/still-checking/offline/deferred), retire pre-inventory asks it did not carry over.
    if (pendingInventoryQuestionIdx !== -1) {
      const invIdx = pendingInventoryQuestionIdx;
      pendingInventoryQuestionIdx = -1;
      const isIncompleteInventory =
        /\b(?:still\s+checking|checking\s+on\s+(?:the\s+)?other|not\s+ready\s+yet|cannot\s+(?:check|tell)|can['’]?t\s+(?:check|tell)|unable\s+to\s+(?:check|tell)|(?:service|tracker|system)\s+is\s+(?:offline|unavailable|down)|\boffline\b|\bincomplete\b|partial\s+(?:list|inventory)|have\s+not\s+(?:checked|reviewed|finished\s+checking)|haven['’]?t\s+(?:checked|reviewed)|only\s+(?:reviewed|checked)\s+(?:the\s+)?(?:first|one|part|some)|only\s+(?:reviewed|checked|looked\s+at)\b[^.!?\n]{0,40}\bso\s+far\b|\bso\s+far\b[^.!?\n]{0,30}\bonly\s+(?:reviewed|checked|looked\s+at)\b|(?:remaining|other)\s+(?:decisions?|items?|tasks?|asks?)\s+(?:are\s+)?(?:still\s+)?(?:pending|open)|still\s+need\s+both|one\s+new\s+thing|first,?\s+i\s+need|before\s+checking\s+the\s+rest)\b/i.test(
          msg.text
        );
      const isAuthoritativeInventory =
        /\b(?:only\s+(?:one|this|these|the\s+following|\d+)|everything\s+else\s+(?:has\s+been|is)\s+(?:resolved|done|cleared|answered|handled|closed)|nothing\s+else\s+(?:remains?|is\s+(?:needed|pending|open|left))|all\s+other\s+(?:items?|asks?|decisions?)\s+(?:are|have\s+been)\s+(?:resolved|done|cleared)|remains?\s+for\s+you|open\s+(?:item|items|decision|decisions)\s+right\s+now|just\s+(?:one|this|\d+)\s+(?:open|remaining)?|here\s+(?:is|are)\s+(?:the\s+)?(?:only|current|remaining)|right\s+now\s*[:,—–-]|yes\s*[—–,-]\s*(?:one|two|three|just|only|\d+))\b/i.test(
          msg.text
        );
      const shouldResetInventory =
        Boolean(parsed) &&
        !isIncompleteInventory &&
        (parsed!.state === 'DONE' ||
          parsed!.state === 'NEEDS YOU' ||
          (parsed!.state === 'RUNNING' &&
            parsed!.hadExplicitAskLine &&
            parsed!.items.length === 0 &&
            isAuthoritativeInventory));
      if (shouldResetInventory) {
        for (const ask of [...apart(), ...openAsks]) {
          if (ask.msgIdx < invIdx && !isUpTo(i, ask) && !isPutOff(ask)) {
            resolveAsk(ask, msg.created_at);
            leaveCycle(ask);
          }
        }
        if (openAsks.length === 0) {
          resetCycleAsks();
        }
      }
    }

    // Explicit assistant cancellation/replacement of previous asks (e.g. "The previous question is
    // cancelled. Ignore my previous question.") retires earlier open asks immediately, whether
    // standalone or accompanied by a new question on a different topic. A newer draft does the same to
    // the ask about the draft it takes back.
    const waiting = [...apart(), ...openAsks];
    const cancelled = waiting.length > 0 && EXPLICIT_PREVIOUS_ASK_CANCEL_RE.test(msg.text)
      ? (openAsks.length > 0 ? [...openAsks, ...(passing ? [passing] : [])] : apart().slice(-1)).filter((ask) => !isUpTo(i, ask)) : [];
    const newer = newerDrafts(msg.text, waiting.length > 0 ? msg.drafts ?? extractDraftBlocks(msg.text) : []);
    if (cancelled.length > 0 || newer.whom.size > 0) {
      for (const prev of waiting) {
        const isCancelled = cancelled.includes(prev) && !isPutOff(prev);
        if (prev.msgIdx < i && (isCancelled || endsWithDraft(prev, i, newer))) {
          if (!isCancelled) prev.endedWithDraft = true;
          resolveAsk(prev, msg.created_at);
          leaveCycle(prev);
        }
      }
      if (openAsks.length === 0) {
        resetCycleAsks();
      }
    }

    if (parsed && parsed.state === 'DONE') {
      // A draft answered on its card has no card any more, so it goes with the next DONE, whatever that answers.
      for (const id of answeredDraftIds) finishedDraftIds.add(id);
      if (!scopedReply) {
        // A DONE that answers a note about one draft says nothing about a draft the operator has not
        // answered yet: that one still waits, with its ask.
        if (answersDraftNote) {
          for (const id of notedDraftIds) finishedDraftIds.add(id);
          hadDoneToNote = true;
        } else latestDoneAt = msg.created_at;
      }
      if (msgMs >= doneRuleFrom) {
        settle(i, msgMs);
      } else if (!scopedReply) {
        for (const ask of [...openAsks, ...apart().filter(isPassing)]) {
          if (canResolveDone(ask, i, msgMs) && !(answersDraftNote && holdsUnansweredDraft(ask)) && !isPutOff(ask)) {
            resolveAsk(ask, msg.created_at);
          }
        }
        if (openAsks.length === 0) {
          resetCycleAsks();
        }
      }
      scopedReply = false;
      if (!(msgMs >= doneRuleFrom)) continue;
    }

    const isConfirming = !wasForACard(i);
    for (const ask of apart().filter((one) => isPassing(one) && isSignInAlone(one) && !isUpTo(i, one) && !waitsForItsDay(one))) {
      if (
        isConfirming && canResolve(ask, i, msgMs) &&
        evaluateAssistantAuthConfirmation(msg.text, parsed, [ask], [ask], () => computeDistinctiveTokens([ask])).size > 0
      ) {
        resolveAsk(ask, msg.created_at);
      }
    }
    if (openAsks.length + leftOpen.length > 0) {
      // 1. Explicit assistant auth verification (e.g., "Copper login complete. I verified the connection.")
      const leftAuth = leftOpen.filter((a) => isSignInAlone(a) && !isPassing(a));
      const eligibleAuth = [...leftAuth, ...openAsks].filter((a) => isSignInAlone(a) && canResolve(a, i, msgMs) && !waitsForItsDay(a));
      if (isConfirming && eligibleAuth.length > 0) {
        const allAsks = [...leftAuth, ...cycleAsks];
        const confirmedKeys = evaluateAssistantAuthConfirmation(
          msg.text,
          parsed,
          eligibleAuth,
          allAsks,
          leftOpen.length > 0 ? () => computeDistinctiveTokens(allAsks) : getDistinctiveMap
        );
        for (const ask of eligibleAuth) {
          if (confirmedKeys.has(ask.dedupKey)) {
            resolveAsk(ask, msg.created_at);
          }
        }
      }

      // 2. Per-RUNNING causal progress pair (single-ask threads, or explicit `Needs operator: none`
      // after a genuine operator auth/grant completion on multi-ask HQ threads)
      const isExplicitNoOpRunning = Boolean(
        parsed &&
          parsed.state === 'RUNNING' &&
          parsed.hadExplicitAskLine &&
          parsed.items.length === 0 &&
          !AGENT_STILL_NEEDS_AUTH_RE.test(msg.text)
      );
      if (
        openAsks.length > 0 &&
        (cycleAsks.length <= 1 || isExplicitNoOpRunning) &&
        parsed &&
        parsed.state === 'RUNNING' &&
        parsed.items.length === 0 &&
        !AGENT_STILL_NEEDS_AUTH_RE.test(msg.text)
      ) {
        let priorHumanIdx = -1;
        for (let j = i - 1; j >= 0; j--) {
          if (!operatorTurn(j)) continue;
          const receipt = dispatches.get(j);
          if (receipt) {
            let needsYouBeforeJ = 0;
            if (!receipt.askMessageId && messages[j].created_by === 'user') {
              for (const [k, blk] of parsedByIdx.entries()) {
                if (k < j && blk.state === 'NEEDS YOU') needsYouBeforeJ++;
              }
            }
            if (receipt.askMessageId || messages[j].created_by !== 'user' || needsYouBeforeJ !== 1) {
              break;
            }
          }
          if (isPureStatusOrLaneHousekeeping(operatorText(j))) continue;
          if (!forOne.has(j)) priorHumanIdx = j;
          break;
        }
        if (
          priorHumanIdx !== -1 &&
          !isMsgUnresolvedProgress(priorHumanIdx) &&
          (cycleAsks.length <= 1 || isMsgAuthCompletion(priorHumanIdx))
        ) {
          if (cycleAsks.length <= 1) {
            latestResolvedProgressHumanIdx = priorHumanIdx;
            latestResolvedProgressRunningIdx = i;
          }
          const priorMs = Date.parse(messages[priorHumanIdx].created_at);
          const priorText = operatorText(priorHumanIdx);
          // What it asked in passing never held it up, so that it goes on says nothing about that.
          const openAuth = openAsks.filter((a) => a.isAuthAsk && !isInPassing(a) && canResolve(a, priorHumanIdx, priorMs) &&
            !isLeftToPlan(a, priorHumanIdx) && !isPutOff(a));
          if (cycleAsks.length <= 1) {
            for (const ask of openAuth) {
              resolveAsk(ask, messages[priorHumanIdx].created_at);
            }
          } else if (openAuth.length > 0) {
            const multiAskScopeText = `${priorText}\n${msg.text}`;
            const distinctiveMap = getDistinctiveMap();
            const matchedCycleKeys = new Set(matchCycleAskKeys(multiAskScopeText, distinctiveMap));
            const hasPluralAll = matchesPluralAllQuantifier(
              multiAskScopeText,
              cycleAsks.length,
              openAuth.length,
              matchedCycleKeys.size > 0
            );
            const scopeAcct = extractGrantAccount(priorText, msg.text);
            const scopePerms = extractGrantPermissionSets(priorText, msg.text);
            const scopeIssues = extractIssueKeysFromText(multiAskScopeText);
            const scopeDate = extractGrantDateTag(priorText, msg.text);
            const scopeTime = extractGrantTimeTag(priorText) ?? extractGrantTimeTag(msg.text);
            for (const ask of openAuth) {
              if (!hasPluralAll) {
                if (matchedCycleKeys.size > 0 && !matchedCycleKeys.has(ask.dedupKey)) {
                  continue;
                }
                const askAcct = extractGrantAccount(ask.askText, ask.bodyText);
                if (scopeAcct && askAcct && scopeAcct !== askAcct) continue;
                const askPerms = extractGrantPermissionSets(ask.askText, ask.bodyText);
                if (
                  scopePerms.size > 0 &&
                  askPerms.size > 0 &&
                  ![...scopePerms].some((p) => askPerms.has(p))
                ) {
                  continue;
                }
                const askIssues = extractIssueKeysFromText(`${ask.askText}\n${ask.bodyText.slice(0, 600)}`);
                if (
                  scopeIssues.size > 0 &&
                  askIssues.size > 0 &&
                  ![...scopeIssues].some((k) => askIssues.has(k))
                ) {
                  continue;
                }
                if (scopeDate) {
                  const askDate = extractGrantDateTag(ask.askText, ask.bodyText);
                  if (askDate && askDate !== scopeDate) continue;
                }
                if (scopeTime) {
                  const askTime = extractGrantTimeTag(`${ask.askText}\n${ask.bodyText}`);
                  if (askTime && askTime !== scopeTime) continue;
                }
              }
              resolveAsk(ask, messages[priorHumanIdx].created_at);
            }
          }
        }
      }

      if (openAsks.length === 0) {
        resetCycleAsks();
      }
    }

    const asked = timelineAskByIdx.get(i);
    if (talk[i].asks?.length === 0 || (!asked && parsed?.state === 'NEEDS YOU' && !parsed.leavesOpen)) {
      // Nothing is left of a report then. What the agent asked once it was done stays.
      for (const report of apart().filter(isReport)) if (canResolve(report, i, msgMs) && !isPutOff(report)) resolveAsk(report, msg.created_at);
    }
    if (!asked) continue;

    // A repeat written before the agent got the reply continues the same card, even with a different list.
    // Read the reply now so the next question in this read sees the new list and its day.
    if (answers && !isInPassing(asked) && !isFailureOnly(asked)) {
      const moved = [...apart(), ...openAsks].filter((ask) => stoodBefore(ask, asked) && !isInPassing(ask) && isPutOff(ask));
      const earlier = moved.length ? wordsFor(asked).filter(({ at }) => Date.parse(at) <= asked.createdAtMs) : [];
      if (earlier.length) {
        const own = asked.messageId && args.openKey?.(threadId, asked.messageId, true);
        const again = asShown(asked);
        for (const ask of moved.reverse()) {
          const key = ask.messageId && args.openKey?.(threadId, ask.messageId);
          if (!key && own !== ask.dedupKey) continue;
          const queued = earlier.filter(({ to }) => !to?.askMessageId || ask.mergedMessageIds.has(to.askMessageId));
          if (!queued.length) continue;
          const shown = asShown(ask);
          const read = answers.look(shown, queued);
          if (!read.keepsOpen || !repeatsOpenItems(shown, read.answered?.items ?? {}, again)) continue;
          // Keep an existing card on upgrade. A new item gets its own alert.
          if (own) asked.dedupKey = own;
          else if (key && repeatsOpenItems(again, {}, shown)) asked.dedupKey = key;
          answers.look(again, earlier);
          break;
        }
      }
    }
    const others = [...apart(), ...openAsks].filter((ask) => stoodBefore(ask, asked) && (isPassing(asked) || ask.dedupKey !== asked.dedupKey));
    // "Nothing new" is a question of its own only while nothing from before it waits. The next one takes its place.
    if (isNothingNew(asked) && others.some((ask) => !isFailureOnly(ask) && !isNothingNew(ask))) {
      for (const known of [timelineAskByIdx, saidByIdx, askedByIdx]) known.delete(i);
      continue;
    }
    /** What a person opened again, when the agent stops for all of it. */
    const isBack = (ask: EvaluatedThreadAsk): boolean =>
      ask.openedAtMs !== undefined && !hasDraft(ask) && !isInPassing(asked) && asksAllOf(asked.items, ask.items);
    /** What is asked again here, in whatever words. It keeps its card, unless that is left alone. */
    const before = isUnseen(asked) ? [] : others.filter((ask) => isBack(ask) || (isPassing(ask) && !isPutOff(ask) &&
      (ask.dedupKey === passingKey || !isKept(ask, asked)) && goesOnWith(asked, ask, isPassing(asked))));
    const replaced = others.filter((ask) => !before.includes(ask) && givesWay(ask, asked));
    // What stays open and asks all of it already leaves no question that would need a card of its own.
    const asking = !isPassing(asked) ? [] : others.filter((ask) => !before.includes(ask) && !replaced.includes(ask) &&
      asked.items.some((item) => isAskedIn(item, ask.items)));
    const isKnown = asking.length > 0 && asked.items.every((item) => asking.some((ask) => isAskedIn(item, ask.items)));
    for (const ask of isKnown ? [...before, ...replaced] : replaced) {
      ask.askedAgain = !isFailureOnly(asked);
      resolveAsk(ask, asked.createdAt);
      leaveCycle(ask);
    }
    if (isKnown) {
      // The question from before is what the agent asked last again.
      if (openAsks.length === 0) for (const ask of asking) if (!isPassing(ask) && takeOut(ask)) addToTalk(ask);
      continue;
    }
    for (const ask of before) {
      for (const id of ask.mergedMessageIds) asked.mergedMessageIds.add(id);
      takeOut(ask);
      leaveCycle(ask);
      wentOn.push(ask);
    }
    if (isPassing(asked)) {
      const kept = openPassing();
      if (kept) standsApart(kept);
      if (passing) leftOpen.push(passing);
      passing = asked;
      continue;
    }

    // Once the agent stops for something, words that name nothing are for that alone.
    const isAside = (ask: EvaluatedThreadAsk) => isInPassing(ask) || isFailureOnly(ask) || isKept(ask, asked);
    for (const ask of isInPassing(asked) || isFailureOnly(asked) ? [] : openAsks.filter(isAside)) {
      takeOut(ask);
      leaveCycle(ask);
      leftOpen.push(ask);
    }
    const askedAgain = leftOpen.find((a) => a.dedupKey === asked.dedupKey);
    if (askedAgain && takeOut(askedAgain)) addToTalk(askedAgain);
    const existingOpen = openAsks.find((a) => a.dedupKey === asked.dedupKey);
    if (existingOpen) {
      for (const id of asked.mergedMessageIds) existingOpen.mergedMessageIds.add(id);
      const { mergedMessageIds } = existingOpen;
      Object.assign(existingOpen, asked, { mergedMessageIds, typedUnder: undefined, openedAtMs: undefined, draftIds: undefined });
      distinctiveTracker.upsert(existingOpen);
    } else {
      // Of what stays beside it, it can still restate one: the same grant, or a newer text of the same draft. What the
      // agent did not stop for only brings a newer text.
      for (const prev of [...leftOpen, ...openAsks].filter((ask) => !isPassing(ask) && (!isInPassing(asked) || hasDraft(ask)))) {
        // Once all of one that waits for its day is asked again, `card-dedup.ts` closes it.
        if (stoodBefore(prev, asked) && !waitsForItsDay(prev) && supersedesOpenAskInThread(prev, asked)) {
          prev.askedAgain = true;
          resolveAsk(prev, asked.createdAt);
          leaveCycle(prev);
        }
      }
      addToTalk(asked);
    }
  }
  leftToPlan = noAsks;
  readCardMarks(Infinity);
  const stillOpen = [...apart(), ...openAsks];
  // One that the person's words closed is open again when they think better of it, unless the agent has asked something newer since.
  const canComeBack = (ask: EvaluatedThreadAsk): boolean => closedWith(ask) !== undefined &&
    ![...timelineAskByIdx.values()].some((newer) => newer.msgIdx > ask.msgIdx && givesWay(ask, newer));
  for (const ask of answers ? [...stillOpen, ...resolvedAsks.filter(canComeBack)] : []) {
    yield;
    const words = wordsFor(ask);
    if (words.length > 0) ask.read = answers!.look(asShown(ask), words);
  }

  const latestProgressAfterReplyAt =
    !hadMultiAskCycle &&
    latestResolvedProgressHumanIdx !== -1 &&
    latestResolvedProgressRunningIdx > latestResolvedProgressHumanIdx
      ? messages[latestResolvedProgressHumanIdx].created_at
      : null;

  // Map per-card resolutions for any stored SQLite cards passed in by warm sync
  const resolvedCardIds = new Map<string, string>();
  for (const c of storedCards ?? []) {
    if (preWindowCardIds.has(c.id)) {
      const resolvedPre = resolvedAsks.find((a) => a.cardId === c.id && a.resolvedAt);
      if (resolvedPre?.resolvedAt) {
        resolvedCardIds.set(c.id, resolvedPre.resolvedAt);
      }
      continue;
    }

    if (c.askMessageId) {
      const stillOpenById = stillOpen.some(
        (a) => a.messageId === c.askMessageId || a.mergedMessageIds.has(c.askMessageId!)
      );
      if (stillOpenById) continue;
      const resolvedById = [...resolvedAsks]
        .reverse()
        .find((a) => (a.messageId === c.askMessageId || a.mergedMessageIds.has(c.askMessageId!)) && a.resolvedAt);
      if (resolvedById?.resolvedAt) {
        resolvedCardIds.set(c.id, resolvedById.resolvedAt);
        continue;
      }
    }

    const stillOpenByFp = stillOpen.some((a) => a.dedupKey === c.fingerprint);
    if (stillOpenByFp) continue;
    const resolvedByFp = [...resolvedAsks]
      .reverse()
      .find((a) => a.dedupKey === c.fingerprint && a.resolvedAt);
    if (resolvedByFp?.resolvedAt) {
      const cMs = Date.parse(c.askCreatedAt);
      const rMs = Date.parse(resolvedByFp.resolvedAt);
      if (!Number.isFinite(cMs) || !Number.isFinite(rMs) || rMs > cMs) {
        resolvedCardIds.set(c.id, resolvedByFp.resolvedAt);
      }
    }
  }

  return {
    unresolvedAsks: stillOpen.filter((a) => a.msgIdx >= 0),
    resolvedAsks,
    resolvedCardIds,
    timelineMessageIds,
    timelineLatestMsByDedupKey,
    hadMultiAskCycle,
    latestDoneAt,
    finishedDraftIds,
    hadDoneToNote,
    lastHumanIdx,
    lastAuthConfirmIdx,
    latestHumanReplyAt,
    latestHumanMessage,
    latestAuthConfirmAt,
    latestProgressAfterReplyAt,
    talk,
  };
}

export function evaluateT3ThreadAsks(args: EvaluateT3ThreadAsksArgs): ThreadAskEvalResult {
  const gen = evaluateT3ThreadAsksGen(args);
  for (;;) {
    const step = gen.next();
    if (step.done) return step.value;
  }
}

/**
 * Cooperative async wrapper over `evaluateT3ThreadAsksGen` that yields to the Node event loop
 * every ~8ms so even pathological 500×8KB threads never stall `/api/health` or live HTTP traffic.
 */
export async function evaluateT3ThreadAsksAsync(
  args: EvaluateT3ThreadAsksArgs
): Promise<ThreadAskEvalResult> {
  const gen = evaluateT3ThreadAsksGen(args);
  let sliceStart = performance.now();
  for (;;) {
    const step = gen.next();
    if (step.done) return step.value;
    if (performance.now() - sliceStart >= 8) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      sliceStart = performance.now();
    }
  }
}

/** Whether a stored card closed at that time because its agent asked something newer. */
export const isAskedAgain = (read: ThreadAskEvalResult, card: StoredCardForEval, resolvedAt: string): boolean =>
  read.resolvedAsks.some((ask) => ask.askedAgain && ask.resolvedAt === resolvedAt &&
    (ask.cardId === card.id || ask.dedupKey === card.fingerprint || ask.mergedMessageIds.has(card.askMessageId ?? '')));

/**
 * Reuse an existing pure `evaluateT3ThreadAsks` result for warm sync when zero new mid-sync
 * dispatches arrived and every stored open/snoozed card is represented inside the scanned window.
 * Returns `null` if any stored card predates the scanned window and requires a full re-evaluation.
 */
export function resolveStoredCardsFromThreadEval(
  evalResult: ThreadAskEvalResult,
  storedCards: readonly StoredCardForEval[]
): Map<string, string> | null {
  for (const c of storedCards) {
    const cMs = Date.parse(c.askCreatedAt);
    const inTimelineById = Boolean(
      c.askMessageId && evalResult.timelineMessageIds.has(c.askMessageId)
    );
    const latestFpMs = evalResult.timelineLatestMsByDedupKey.get(c.fingerprint);
    const inTimelineByFp =
      latestFpMs !== undefined && (!Number.isFinite(cMs) || latestFpMs >= cMs);
    if (!inTimelineById && !inTimelineByFp) {
      return null;
    }
  }

  const resolvedCardIds = new Map<string, string>();
  const openAsks = evalResult.unresolvedAsks;
  const resolvedAsks = evalResult.resolvedAsks;
  for (const c of storedCards) {
    if (c.askMessageId) {
      const stillOpenById = openAsks.some(
        (a) => a.messageId === c.askMessageId || a.mergedMessageIds.has(c.askMessageId!)
      );
      if (stillOpenById) continue;
      const resolvedById = [...resolvedAsks]
        .reverse()
        .find((a) => (a.messageId === c.askMessageId || a.mergedMessageIds.has(c.askMessageId!)) && a.resolvedAt);
      if (resolvedById?.resolvedAt) {
        resolvedCardIds.set(c.id, resolvedById.resolvedAt);
        continue;
      }
    }

    const stillOpenByFp = openAsks.some((a) => a.dedupKey === c.fingerprint);
    if (stillOpenByFp) continue;
    const resolvedByFp = [...resolvedAsks]
      .reverse()
      .find((a) => a.dedupKey === c.fingerprint && a.resolvedAt);
    if (resolvedByFp?.resolvedAt) {
      const cMs = Date.parse(c.askCreatedAt);
      const rMs = Date.parse(resolvedByFp.resolvedAt);
      if (!Number.isFinite(cMs) || !Number.isFinite(rMs) || rMs > cMs) {
        resolvedCardIds.set(c.id, resolvedByFp.resolvedAt);
      }
    }
  }
  return resolvedCardIds;
}

export type LiveT3AskCheckResult =
  | { status: 'unavailable' }
  | { status: 'beyond_window' }
  | { status: 'missing_thread' }
  | { status: 'closed'; emptyThread?: boolean }
  | { status: 'open'; ask: EvaluatedThreadAsk };

/**
 * IDs in parts that each fit one query, where every ID of a part stands `times` times. The reader takes a query as
 * one argument, which Linux caps at 128 KiB, and answers with a thousand rows at most.
 */
function idsPerQuery(ids: readonly string[], times: number): string[][] {
  const parts: string[][] = [];
  let bytes = Infinity;
  for (const id of ids) {
    const size = (Buffer.byteLength(id) + 4) * times;
    if (bytes + size > 100_000 || parts.at(-1)!.length >= 150) {
      parts.push([]);
      bytes = 0;
    }
    parts.at(-1)!.push(id);
    bytes += size;
  }
  return parts;
}

/** A message as the check of an ask reads it. */
interface LiveMessage {
  message_id: string;
  is_ask: number;
  role: string;
  created_by: string | null;
  created_at: string;
  run_id: string | null;
  is_streaming: number | null;
  msg_started_at: string | null;
  msg_queue_position: number | string | null;
  msg_input_intent: string | null;
  msg_status: string | null;
  msg_deleted_at: string | null;
  msg_cancelled_at: string | null;
  msg_canceled_at: string | null;
  msg_updated_at: string | null;
  text: string | null;
}

/**
 * Messages of a thread as they are now. The ask keeps the ID that it was asked for by, also when the reader masks it.
 * Null when they cannot be read.
 */
async function readLiveMessages(
  config: RuntimeConfig,
  threadId: string,
  askMessageId: string,
  which: string,
  maxRows?: number
): Promise<LiveMessage[] | null> {
  const { rows, error } = await runT3Sql<LiveMessage>(
    config,
    `SELECT
      m.message_id,
      m.message_id = ${sqlId(askMessageId) ?? "''"} AS is_ask,
      m.role,
      json_extract(m.payload_json, '$.createdBy') AS created_by,
      m.created_at,
      json_extract(m.payload_json, '$.runId') AS run_id,
      COALESCE(json_extract(m.payload_json, '$.streaming'), 0) AS is_streaming,
      json_extract(m.payload_json, '$.startedAt') AS msg_started_at,
      json_extract(m.payload_json, '$.queuePosition') AS msg_queue_position,
      json_extract(m.payload_json, '$.inputIntent') AS msg_input_intent,
      json_extract(m.payload_json, '$.status') AS msg_status,
      json_extract(m.payload_json, '$.deletedAt') AS msg_deleted_at,
      json_extract(m.payload_json, '$.cancelledAt') AS msg_cancelled_at,
      json_extract(m.payload_json, '$.canceledAt') AS msg_canceled_at,
      json_extract(m.payload_json, '$.updatedAt') AS msg_updated_at,
      COALESCE(json_extract(m.payload_json, '$.text'), '') AS text
    FROM orchestration_v2_projection_messages m
    WHERE m.thread_id = '${threadId.replace(/'/g, "''")}' AND ${which}`,
    maxRows
  );
  return error ? null : rows.map((row) => (row.is_ask ? { ...row, message_id: askMessageId } : row));
}

/** How many of a thread's newest messages an answer always looks at. */
const LIVE_NEWEST = 120;

/**
 * A thread that can be answered, as it is now: its newest messages in their order, and the ask apart when it is older
 * than those. Or why nothing may go out to it.
 */
async function readLiveThread(
  config: RuntimeConfig,
  threadId: string,
  askMessageId: string,
  cardMarks: ThreadReadingRules['cardMarks']
): Promise<{ title: string | null; newest: LiveMessage[]; olderAsk: LiveMessage | null } | LiveT3AskCheckResult> {
  const esc = threadId.replace(/'/g, "''");
  const threadRes = await runT3Sql<{
    thread_id: string;
    title: string | null;
    archived_at: string | null;
    deleted_at: string | null;
    settled: number;
    settled_at: string | null;
  }>(
    config,
    `SELECT
      thread_id,
      title,
      archived_at,
      deleted_at,
      ${SETTLED_THREAD_SQL} AS settled,
      json_extract(t.payload_json, '$.settledAt') AS settled_at
    FROM orchestration_v2_projection_threads t
    WHERE t.thread_id = '${esc}'
    LIMIT 1`
  );
  if (threadRes.error) return { status: 'unavailable' };
  const threadRow = threadRes.rows.find((r) => r.thread_id === threadId);
  if (!threadRow) return { status: 'missing_thread' };
  // A message brings a settled thread back, so a card opened again after the thread was settled can be answered.
  const openedAgain = cardMarks?.find((mark) => mark.open && mark.askMessageId === askMessageId);
  const settled = threadRow.settled === 1 &&
    !(openedAgain && !(Date.parse(threadRow.settled_at ?? '') > Date.parse(openedAgain.at)));
  if (settled || threadRow.archived_at != null || threadRow.deleted_at != null) {
    return { status: 'closed' };
  }

  const messages = await readLiveMessages(
    config, threadId, askMessageId,
    `m.message_id IN (SELECT ${sqlId(askMessageId) ?? "''"} UNION ALL SELECT message_id FROM (
      SELECT message_id FROM orchestration_v2_projection_messages WHERE thread_id = '${esc}'
      ORDER BY created_at DESC, message_id DESC LIMIT ${LIVE_NEWEST}))
    ORDER BY m.created_at DESC, m.message_id DESC`
  );
  if (!messages) return { status: 'unavailable' };
  if (!messages.some((m) => m.message_id === askMessageId)) return { status: 'closed', emptyThread: messages.length === 0 };
  messages.reverse();
  // One more than the newest is the ask, and it stands before all of them.
  const olderAsk = messages.length > LIVE_NEWEST ? messages.shift()! : null;
  return { title: threadRow.title, newest: messages, olderAsk };
}

/** Where a message stands in its thread. Its ID alone may be one that the reader masked like others. */
const placeOf = (message: LiveMessage) => `${message.created_at} ${message.message_id}`;

/**
 * An ask that more messages followed than the `newest`, e.g. 121 neutral updates: what was said right before it, the
 * ask, and the complete range between it and those, so an intervening answer, replacement, DONE or cancellation is
 * never missed. A range too large to cover completely fails closed.
 */
async function readBackToAsk(
  config: RuntimeConfig,
  threadId: string,
  askMessageId: string,
  newest: readonly LiveMessage[]
): Promise<LiveMessage[] | LiveT3AskCheckResult> {
  const esc = threadId.replace(/'/g, "''");
  const messages = await readLiveMessages(
    config, threadId, askMessageId,
    `(m.created_at, m.message_id) <= (SELECT created_at, message_id FROM orchestration_v2_projection_messages
      WHERE thread_id = '${esc}' AND message_id = ${sqlId(askMessageId) ?? "''"})
    ORDER BY m.created_at DESC, m.message_id DESC
    LIMIT ${THREAD_MSG_WINDOW_SIZE}`
  );
  if (!messages) return { status: 'unavailable' };
  if (!messages.length) return { status: 'closed' };
  messages.reverse();
  let last: LiveMessage = messages.at(-1)!;
  const inNewest = new Set(newest.map(placeOf));
  const seen = new Set(messages.map(placeOf));
  const PAGE_SIZE = 500;
  const MAX_PAGES = 6; // Up to 3,000 intervening messages before failing closed
  for (let page = 0; page < MAX_PAGES; page++) {
    const fetchSize = page === MAX_PAGES - 1 ? PAGE_SIZE + 1 : PAGE_SIZE;
    const escCursorAt = last.created_at.replace(/'/g, "''");
    const escCursorId = last.message_id.replace(/'/g, "''");
    const next = await readLiveMessages(
      config, threadId, askMessageId,
      `(
          m.created_at > '${escCursorAt}'
          OR (m.created_at = '${escCursorAt}' AND m.message_id > '${escCursorId}')
        )
      ORDER BY m.created_at ASC, m.message_id ASC
      LIMIT ${fetchSize}`,
      fetchSize
    );
    if (!next) return { status: 'unavailable' };
    for (const row of next) {
      const place = placeOf(row);
      if (inNewest.has(place)) return messages;
      if (!seen.has(place)) messages.push(row);
      seen.add(place);
    }
    if (next.length < fetchSize) return messages;
    last = next.at(-1)!;
  }
  // Intervening range between the ask and the newest window exceeds the automatic verification bound; fail closed without suggesting a futile retry.
  return { status: 'beyond_window' };
}

/** What says of messages whether they were cancelled, rolled back or still wait: their steps and runs. Null when it cannot be read. */
async function readLiveDetails(config: RuntimeConfig, threadId: string, messages: readonly LiveMessage[]) {
  const esc = threadId.replace(/'/g, "''");
  // Check optional turn_items / projection_runs cancellation/delivery metadata scoped strictly to
  // the messages (chunked so large intervening ranges never hit SQL row caps)
  // so hundreds of reasoning/tool turn_items never push a cancelled assistant message past the cap.
  const isMissingSchemaStderr = (stderr?: string) => Boolean(stderr && /no such (?:table|column)/i.test(stderr));
  const msgIdsInScope = Array.from(new Set(messages.map((m) => m.message_id).filter(Boolean)));
  const runIdsInScope = Array.from(
    new Set(messages.map((m) => m.run_id).filter((id): id is string => Boolean(id)))
  );
  const tiRows: Array<{
    turn_item_id: string;
    type?: string | null;
    run_id: string | null;
    turn_id: string | null;
    message_id: string | null;
    user_message_id: string | null;
    status: string | null;
    input_intent: string | null;
    started_at: string | null;
    completed_at: string | null;
  }> = [];
  let turnItemsHasTypeCol = true;
  for (const chunk of idsPerQuery(msgIdsInScope, 3)) {
    const idList = chunk.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const buildTurnItemsSql = (withTypeFilter: boolean) => `SELECT
        turn_item_id,
        ${withTypeFilter ? 'type,' : ''}
        json_extract(payload_json, '$.runId') AS run_id,
        json_extract(payload_json, '$.turnId') AS turn_id,
        json_extract(payload_json, '$.messageId') AS message_id,
        json_extract(payload_json, '$.userMessageId') AS user_message_id,
        status,
        json_extract(payload_json, '$.inputIntent') AS input_intent,
        json_extract(payload_json, '$.startedAt') AS started_at,
        json_extract(payload_json, '$.completedAt') AS completed_at
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = '${esc}'
        ${withTypeFilter ? "AND COALESCE(type, '') IN ('user_message', 'assistant_message', '')" : ''}
        AND (
          json_extract(payload_json, '$.messageId') IN (${idList})
          OR json_extract(payload_json, '$.userMessageId') IN (${idList})
          OR turn_item_id IN (${idList})
        )`;
    let tiRes = await runT3SqlDetailed<(typeof tiRows)[number]>(
      config,
      buildTurnItemsSql(turnItemsHasTypeCol),
      1000
    );
    if (tiRes.error && turnItemsHasTypeCol && /no such column:\s*type\b/i.test(tiRes.stderr)) {
      turnItemsHasTypeCol = false;
      tiRes = await runT3SqlDetailed<(typeof tiRows)[number]>(
        config,
        buildTurnItemsSql(false),
        1000
      );
    }
    if (tiRes.error && !isMissingSchemaStderr(tiRes.stderr)) return null;
    if (tiRes.error && isMissingSchemaStderr(tiRes.stderr)) break;
    tiRows.push(...tiRes.rows);
    for (const ti of tiRes.rows) {
      if (ti.run_id && !runIdsInScope.includes(ti.run_id)) runIdsInScope.push(ti.run_id);
      if (ti.turn_id && !runIdsInScope.includes(ti.turn_id)) runIdsInScope.push(ti.turn_id);
    }
  }

  const runsRows: Array<{
    run_id: string;
    status: string;
    user_message_id: string | null;
    started_at: string | null;
    work_started_at: string | null;
    completed_at: string | null;
    payload_completed_at: string | null;
    queue_position: number | string | null;
    queue_held: number | boolean | null;
  }> = [];
  // One part of each goes into a query together, so each has room for half of it.
  const msgChunks = idsPerQuery(msgIdsInScope, 2);
  const runChunks = idsPerQuery(runIdsInScope, 2);
  for (let chunkIdx = 0; chunkIdx < Math.max(msgChunks.length, runChunks.length); chunkIdx++) {
    const msgChunk = msgChunks[chunkIdx] ?? [];
    const runChunk = runChunks[chunkIdx] ?? [];
    const clauses: string[] = [];
    if (runChunk.length > 0) {
      clauses.push(`run_id IN (${runChunk.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')})`);
    }
    if (msgChunk.length > 0) {
      clauses.push(
        `json_extract(payload_json, '$.userMessageId') IN (${msgChunk.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')})`
      );
    }
    if (clauses.length === 0) continue;
    const runsRes = await runT3SqlDetailed<(typeof runsRows)[number]>(
      config,
      `SELECT
        run_id,
        status,
        completed_at,
        json_extract(payload_json, '$.userMessageId') AS user_message_id,
        json_extract(payload_json, '$.startedAt') AS started_at,
        json_extract(payload_json, '$.workStartedAt') AS work_started_at,
        json_extract(payload_json, '$.completedAt') AS payload_completed_at,
        json_extract(payload_json, '$.queuePosition') AS queue_position,
        json_extract(payload_json, '$.queueHeld') AS queue_held
      FROM orchestration_v2_projection_runs
      WHERE thread_id = '${esc}'
        AND (${clauses.join(' OR ')})`,
      1000
    );
    if (runsRes.error && !isMissingSchemaStderr(runsRes.stderr)) return null;
    if (runsRes.error && isMissingSchemaStderr(runsRes.stderr)) break;
    runsRows.push(...runsRes.rows);
  }

  return { steps: tiRows, runs: runsRows };
}
type LiveDetails = NonNullable<Awaited<ReturnType<typeof readLiveDetails>>>;

/**
 * Single-thread live preflight check run right before `/decide`, `/take-default`, or `/reply`
 * dispatches to T3. Detects between-sync thread archival/deletion/settlement, human answers
 * already posted in T3, cancelled/deleted ask messages, and edited ask/default contents.
 */
export async function checkLiveT3ThreadAskState(
  config: RuntimeConfig,
  threadId: string,
  askMessageId: string,
  storedDispatches?: DispatchedReplyRecord[],
  reading: ThreadReadingRules = {}
): Promise<LiveT3AskCheckResult> {
  if (!isValidThreadId(threadId)) return { status: 'missing_thread' };
  let thread = await readLiveThread(config, threadId, askMessageId, reading.cardMarks);
  if ('status' in thread) return thread;

  // An older ask takes several more starts of the reader, one after another. So what lies further back is read first,
  // and then the thread, its newest messages and the ask once more. What came meanwhile counts as it does for a new ask.
  let back: LiveMessage[] = [];
  let backDetails: LiveDetails = { steps: [], runs: [] };
  let before: LiveMessage[] = [];
  if (thread.olderAsk) {
    const found = await readBackToAsk(config, threadId, askMessageId, thread.newest);
    if ('status' in found) return found;
    const details = await readLiveDetails(config, threadId, found);
    if (!details) return { status: 'unavailable' };
    [back, backDetails, before] = [found, details, [...found, ...thread.newest]];
    thread = await readLiveThread(config, threadId, askMessageId, reading.cardMarks);
    if ('status' in thread) return thread;
    // So much came meanwhile that some of it may be in neither look.
    if (placeOf(before.at(-1)!) < placeOf(thread.newest[0])) return { status: 'unavailable' };
  }
  const { newest, olderAsk } = thread;
  const chronological = [
    ...before.filter((m) => placeOf(m) < placeOf(newest[0])).map((m) => (m.is_ask ? olderAsk ?? m : m)),
    ...newest,
  ];
  // Of what an agent wrote back then, the steps and runs are known. An answer that waited may have gone out meanwhile.
  const known = new Set(back.filter((m) => m.role !== 'user'));
  const details = await readLiveDetails(config, threadId, chronological.filter((m) => !known.has(m)));
  if (!details) return { status: 'unavailable' };
  const tiRows = [...backDetails.steps, ...details.steps];
  const runsRows = [...backDetails.runs, ...details.runs];

  const tiByMsgId = new Map<string, (typeof tiRows)[number]>();
  const recordTurnItemForKey = (key: string, ti: (typeof tiRows)[number]) => {
    const existing = tiByMsgId.get(key);
    const existingInactive = existing ? INACTIVE_TURN_STATUSES.has((existing.status ?? '').trim().toLowerCase()) : false;
    const nextInactive = INACTIVE_TURN_STATUSES.has((ti.status ?? '').trim().toLowerCase());
    if (existing && existingInactive && !nextInactive) return;
    tiByMsgId.set(key, ti);
  };
  for (const ti of tiRows) {
    if (ti.type && ti.type !== 'user_message' && ti.type !== 'assistant_message') continue;
    if (ti.message_id) recordTurnItemForKey(ti.message_id, ti);
    if (ti.user_message_id) recordTurnItemForKey(ti.user_message_id, ti);
    if (ti.turn_item_id) recordTurnItemForKey(ti.turn_item_id, ti);
  }
  // Of a run that was read twice, the last word counts.
  const runById = new Map(runsRows.map((r) => [r.run_id, r]));
  const runsByUserMsgId = new Map<string, (typeof runsRows)[number][]>();
  for (const r of runById.values()) {
    if (r.user_message_id) {
      const list = runsByUserMsgId.get(r.user_message_id) ?? [];
      list.push(r);
      runsByUserMsgId.set(r.user_message_id, list);
    }
  }

  const activeMessages: ThreadEvalMessage[] = [];
  const heldBack: ThreadEvalMessage[] = [];
  for (const m of chronological) {
    if (!m.text || !m.text.trim()) continue;
    const ti = tiByMsgId.get(m.message_id);
    const run =
      (m.run_id ? runById.get(m.run_id) : undefined) ??
      (ti?.run_id ? runById.get(ti.run_id) : undefined) ??
      (ti?.turn_id ? runById.get(ti.turn_id) : undefined) ??
      runsByUserMsgId.get(m.message_id)?.find((r) => !INACTIVE_TURN_STATUSES.has(r.status.trim().toLowerCase())) ??
      runsByUserMsgId.get(m.message_id)?.[0];
    const msgStatus = String(m.msg_status ?? '').trim().toLowerCase();
    const tiStatus = (ti?.status ?? '').trim().toLowerCase();
    const runStatus = (run?.status ?? '').trim().toLowerCase();
    if (
      INACTIVE_TURN_STATUSES.has(msgStatus) ||
      nonEmptyString(m.msg_deleted_at) !== null ||
      nonEmptyString(m.msg_cancelled_at) !== null ||
      nonEmptyString(m.msg_canceled_at) !== null
    ) {
      continue;
    }
    if (ti && INACTIVE_TURN_STATUSES.has(tiStatus)) continue;
    if (run && (runStatus === 'rolled_back' ||
      (m.role === 'user' && (INACTIVE_TURN_STATUSES.has(runStatus) || neverBegan(run, chronological))))) {
      continue;
    }
    if (m.role === 'user') {
      const deliveryState = classifyUserMessageDeliveryState({
        turnItem: ti
          ? {
              inputIntent: ti.input_intent,
              status: ti.status,
              startedAt: ti.started_at,
              completedAt: ti.completed_at,
            }
          : null,
        run: run
          ? {
              status: run.status,
              startedAt: run.started_at,
              workStartedAt: run.work_started_at,
              completedAt: run.payload_completed_at,
              queuePosition: finiteNumber(run.queue_position),
              queueHeld: Boolean(run.queue_held),
            }
          : null,
        messagePayload: {
          inputIntent: m.msg_input_intent,
          startedAt: m.msg_started_at,
          queuePosition: finiteNumber(m.msg_queue_position),
        },
      });
      if (deliveryState === 'queued') {
        heldBack.push({ ...m, text: readableText(m.text) });
        continue;
      }
    }
    activeMessages.push({
      message_id: m.message_id,
      role: m.role,
      created_by: m.created_by,
      created_at: m.created_at,
      ...collected(m.text ?? ''),
      run_id: m.run_id,
      msg_updated_at: m.msg_updated_at,
    });
  }

  // What was sent before the first of these messages is none of them.
  const dispatches = matchDispatchedReplies(activeMessages, storedDispatches, true);
  const threadTitle = shortTitle(thread.title ?? threadId);
  const evalRes = await evaluateT3ThreadAsksAsync({
    threadId,
    threadTitle,
    messages: activeMessages,
    dispatches,
    workspace: classifyWorkspace(config, threadTitle, 'thread'),
    waiting: wordsThatWait(heldBack, storedDispatches),
    ...reading,
  });
  const liveAsk = evalRes.unresolvedAsks.find(
    (a) => a.messageId === askMessageId || a.mergedMessageIds.has(askMessageId)
  );
  if (!liveAsk || liveAsk.read?.closed) return { status: 'closed' };
  return { status: 'open', ask: liveAsk };
}

export function markOperatorMessages(
  messages: ThreadMessageItem[],
  dispatched: DispatchedReplyRecord[] | undefined,
  windowFull = false
): ThreadMessageItem[] {
  const matches = matchDispatchedReplies(messages.map((m) => ({
    message_id: m.id, role: m.role, created_by: m.createdBy, created_at: m.createdAt, text: m.text,
  })), dispatched, windowFull);
  return messages.map((message, index) => {
    const receipt = matches.get(index);
    return receipt ? {
      ...message,
      sentByOperator: true,
      dispatchedCardId: receipt.cardId,
      dispatchedAskMessageId: receipt.askMessageId,
      dispatchedRequestId: receipt.clientRequestId,
    } : message;
  });
}

function resolvePrReviewer(config: RuntimeConfig, repository: string): string | null {
  for (const rule of config.prReviewerRules) {
    try {
      if (new RegExp(rule.repoPattern, 'i').test(repository)) {
        return rule.label;
      }
    } catch {
      if (repository.toLowerCase().includes(rule.repoPattern.toLowerCase())) {
        return rule.label;
      }
    }
  }
  return null;
}

export function normalizeOpenPullRequests(
  rawPrs: Record<string, unknown>[],
  config: RuntimeConfig
): OpenPullRequest[] {
  const mapChecksState = (raw: unknown): OpenPullRequest['checksState'] => {
    const low = String(raw ?? '').toLowerCase().trim().replace(/-/g, '_');
    if (low === 'passing' || low === 'success' || low === 'passed' || low === 'neutral' || low === 'skipped') {
      return 'passing';
    }
    if (
      low === 'failing' ||
      low === 'failure' ||
      low === 'failed' ||
      low === 'error' ||
      low === 'timed_out' ||
      low === 'cancelled' ||
      low === 'canceled' ||
      low === 'action_required' ||
      low === 'startup_failure' ||
      low === 'stale'
    ) {
      return 'failing';
    }
    if (
      low === 'pending' ||
      low === 'running' ||
      low === 'queued' ||
      low === 'in_progress' ||
      low === 'waiting' ||
      low === 'requested' ||
      low === 'expected'
    ) {
      return 'pending';
    }
    return 'unknown';
  };
  const optNum = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  const optStr = (v: unknown): string | null =>
    typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;

  return rawPrs
    .filter((pr) => {
      const snap = (pr.snapshot ?? {}) as Record<string, unknown>;
      const st = String(snap.state ?? pr.state ?? '').toLowerCase();
      return st === 'open';
    })
    .map((pr) => {
      const snap = (pr.snapshot ?? {}) as Record<string, unknown>;
      const repo = String(pr.repository ?? '');
      const reviewDecisionRaw = optStr(snap.reviewDecision ?? pr.reviewDecision);
      const reviewDecisionNorm = (reviewDecisionRaw ?? '').toLowerCase().replace(/-/g, '_');
      const waitingOn =
        reviewDecisionNorm === 'changes_requested'
          ? 'Changes requested'
          : reviewDecisionNorm === 'approved'
            ? 'Approved'
            : resolvePrReviewer(config, repo);
      return {
        repository: repo,
        number: Number(pr.number ?? 0),
        url: String(pr.url ?? ''),
        state: String(snap.state ?? pr.state ?? 'open'),
        waitingOn,
        title: optStr(snap.title ?? pr.title),
        headBranch: optStr(snap.headBranch ?? pr.headBranch),
        isDraft: Boolean(snap.isDraft ?? pr.isDraft ?? false),
        checksState: mapChecksState(snap.checksState ?? pr.checksState),
        reviewDecision: reviewDecisionRaw,
        mergeability: optStr(snap.mergeability ?? pr.mergeability),
        additions: optNum(snap.additions ?? pr.additions),
        deletions: optNum(snap.deletions ?? pr.deletions),
        changedFiles: optNum(snap.changedFiles ?? pr.changedFiles),
        updatedAt: optStr(snap.updatedAt ?? pr.updatedAt),
      };
    });
}

interface FilterT3MetadataResult {
  metadataUnavailable: boolean;
  metadataUnavailableThreads: Set<string>;
  metadataError: string | null;
  /** The messages of each thread that T3 says are no part of it any more: deleted, cancelled or rolled back. */
  goneByThread: Map<string, ReadonlySet<string>>;
}

/**
 * Leaves the messages that count in `msgsByThread`. What T3 has of their steps and runs is in
 * `rowsByThread`, and what is missing there is looked up and added.
 */
async function filterInactiveAndQueuedT3Messages(
  config: RuntimeConfig,
  msgsByThread: Map<string, RawCollectedMsgRow[]>,
  activeRunsByThread: ReadonlyMap<string, ActiveRunInfo>,
  stepsOfThreads: readonly T3Answer<StepsOfThread>[],
  rowsByThread: ReadonlyMap<string, ThreadRows>,
  runsMetadataError: string | null = null
): Promise<FilterT3MetadataResult> {
  const rowsOf = (tid: string) => rowsByThread.get(tid)!;
  const threadIds = Array.from(msgsByThread.keys()).filter((tid) => (msgsByThread.get(tid)?.length ?? 0) > 0);
  if (threadIds.length === 0) {
    return {
      metadataUnavailable: Boolean(runsMetadataError),
      metadataUnavailableThreads: new Set(),
      metadataError: runsMetadataError,
      goneByThread: new Map(),
    };
  }

  let turnItemsAvailable = true;
  let turnItemsQueryFailed = false;
  let turnItemsTableMissing = false;
  let firstMetadataError: string | null = runsMetadataError;

  for (const res of stepsOfThreads) {
    if (res.error) {
      turnItemsAvailable = false;
      if (isMissingTurnItemsTableError(res.stderr)) {
        turnItemsTableMissing = true;
      } else {
        turnItemsQueryFailed = true;
        firstMetadataError ??= res.error;
      }
      break;
    }
    for (const r of res.rows) {
      const rows = rowsByThread.get(r?.thread_id);
      if (!rows) continue;
      rows.hasSteps = true;
      if (Number(r.has_assistant) === 1) rows.hasAssistantSteps = true;
    }
  }
  const threadsUsingTurnItems = threadIds.filter((tid) => rowsOf(tid).hasSteps);

  // The steps and the runs of the messages are looked up in the same moment, so both go to the reader
  // in one start. Both are flat rows (never json_group_array/json_object so t3-history secret masking
  // cannot corrupt nested JSON strings), grouped in TypeScript. A full answer is asked again for as many
  // rows as the reader prints, and one that is still full in halves.
  const rowsFor = (keys: number) => Math.min(T3_SQL_FLAT_BATCH_MAX_ROWS, keys + 10);
  interface TurnItemBatch {
    threadIds: Set<string>;
    msgIds: Set<string>;
    msgIdChars: number;
  }
  const tiBatches: TurnItemBatch[] = [];
  if (turnItemsAvailable && threadsUsingTurnItems.length > 0) {
    // The IDs appear twice in the query, which must stay inside one argument's 128 KB on Linux with
    // up to 200 thread IDs beside them.
    const TI_MSG_IDS_CHAR_BUDGET = 50_000;
    const TI_MAX_MSG_IDS_PER_BATCH = 900;
    let currentBatch: TurnItemBatch = { threadIds: new Set(), msgIds: new Set(), msgIdChars: 0 };
    for (const tid of threadsUsingTurnItems) {
      for (const m of msgsByThread.get(tid) ?? []) {
        if (!m.message_id || rowsOf(tid).stepsKnown.has(m.message_id)) continue;
        const estChars = m.message_id.length + 4;
        if (
          currentBatch.msgIds.size > 0 &&
          (currentBatch.msgIdChars + estChars > TI_MSG_IDS_CHAR_BUDGET ||
            currentBatch.msgIds.size >= TI_MAX_MSG_IDS_PER_BATCH ||
            (currentBatch.threadIds.size >= 200 && !currentBatch.threadIds.has(tid)))
        ) {
          tiBatches.push(currentBatch);
          currentBatch = { threadIds: new Set(), msgIds: new Set(), msgIdChars: 0 };
        }
        currentBatch.threadIds.add(tid);
        if (!currentBatch.msgIds.has(m.message_id)) {
          currentBatch.msgIds.add(m.message_id);
          currentBatch.msgIdChars += estChars;
        }
      }
    }
    if (currentBatch.msgIds.size > 0) tiBatches.push(currentBatch);
  }

  const fetchTurnItemsFlat = async (
    chunkThreadIds: string[],
    chunkMsgIds: string[],
    maxRows = rowsFor(chunkMsgIds.length)
  ): Promise<{ rows: RawTurnItemMetaRow[]; error: string | null }> => {
    const tIds = chunkThreadIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const mIds = chunkMsgIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const res = await runT3Sql<RawTurnItemMetaRow>(
      config,
      `SELECT ${STEP_CELLS}
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id IN (${tIds})
        AND type IN ('user_message', 'assistant_message')
        AND (
          json_extract(payload_json, '$.messageId') IN (${mIds})
          OR turn_item_id IN (${mIds})
        )
      LIMIT ${maxRows}`,
      maxRows, STEP_COLUMNS
    );
    if (res.error || res.rows.length < maxRows) return res;
    if (maxRows < T3_SQL_FLAT_BATCH_MAX_ROWS) return fetchTurnItemsFlat(chunkThreadIds, chunkMsgIds, T3_SQL_FLAT_BATCH_MAX_ROWS);
    if (chunkMsgIds.length <= 1) return res;
    const mid = Math.ceil(chunkMsgIds.length / 2);
    const left = await fetchTurnItemsFlat(chunkThreadIds, chunkMsgIds.slice(0, mid), maxRows);
    const right = await fetchTurnItemsFlat(chunkThreadIds, chunkMsgIds.slice(mid), maxRows);
    const error = left.error ?? right.error;
    return { rows: error ? [] : [...left.rows, ...right.rows], error };
  };

  interface RunLookupBatch {
    threadIds: Set<string>;
    runIds: Set<string>;
    userMsgIds: Set<string>;
    predChars: number;
  }
  /** The runs to look up, by their IDs and by the messages that started them, in batches that fit one query. */
  const runBatchesFor = (keysOf: (tid: string, m: RawCollectedMsgRow) => { runIds: unknown[]; userMsgId?: string | null }): RunLookupBatch[] => {
    const RUNS_PRED_CHAR_BUDGET = 42_000;
    const RUNS_MAX_KEYS_PER_BATCH = 600;
    const batches: RunLookupBatch[] = [];
    let currentRunBatch: RunLookupBatch = { threadIds: new Set(), runIds: new Set(), userMsgIds: new Set(), predChars: 0 };
    for (const tid of threadIds) {
      for (const m of msgsByThread.get(tid) ?? []) {
        const { runIds, userMsgId = null } = keysOf(tid, m);
        const rIds = runIds.map(nonEmptyString).filter((id): id is string => id !== null);
        if (!userMsgId && rIds.length === 0) continue;
        for (const id of rIds) rowsOf(tid).runsKnown.add(id);
        const addedChars =
          rIds.reduce((sum, id) => sum + (currentRunBatch.runIds.has(id) ? 0 : id.length + 4), 0) +
          (userMsgId && !currentRunBatch.userMsgIds.has(userMsgId) ? userMsgId.length + 4 : 0);
        const addedKeys =
          rIds.filter((id) => !currentRunBatch.runIds.has(id)).length +
          (userMsgId && !currentRunBatch.userMsgIds.has(userMsgId) ? 1 : 0);
        if (
          (currentRunBatch.runIds.size > 0 || currentRunBatch.userMsgIds.size > 0) &&
          (currentRunBatch.predChars + addedChars > RUNS_PRED_CHAR_BUDGET ||
            currentRunBatch.runIds.size + currentRunBatch.userMsgIds.size + addedKeys > RUNS_MAX_KEYS_PER_BATCH ||
            (currentRunBatch.threadIds.size >= 200 && !currentRunBatch.threadIds.has(tid)))
        ) {
          batches.push(currentRunBatch);
          currentRunBatch = { threadIds: new Set(), runIds: new Set(), userMsgIds: new Set(), predChars: 0 };
        }
        currentRunBatch.threadIds.add(tid);
        for (const id of rIds) {
          if (!currentRunBatch.runIds.has(id)) {
            currentRunBatch.runIds.add(id);
            currentRunBatch.predChars += id.length + 4;
          }
        }
        if (userMsgId && !currentRunBatch.userMsgIds.has(userMsgId)) {
          currentRunBatch.userMsgIds.add(userMsgId);
          currentRunBatch.predChars += userMsgId.length + 4;
        }
      }
    }
    if (currentRunBatch.runIds.size > 0 || currentRunBatch.userMsgIds.size > 0) batches.push(currentRunBatch);
    return batches;
  };
  const newRuns = (tid: string, ids: unknown[]) => ids.filter((id) => !rowsOf(tid).runs.has(String(id)) && !rowsOf(tid).runsKnown.has(String(id)));
  const runBatches = runBatchesFor((tid, m) => ({
    runIds: newRuns(tid, [m.run_id]),
    userMsgId: m.role === 'user' && !rowsOf(tid).runsKnown.has(m.message_id) ? m.message_id : null,
  }));

  let runsQueryFailed = Boolean(runsMetadataError);
  let legacyRunsSchema = false;

  const fetchRunsFlat = async (
    chunkThreadIds: string[],
    chunkRunIds: string[],
    chunkUserMsgIds: string[],
    maxRows = rowsFor(chunkRunIds.length + chunkUserMsgIds.length)
  ): Promise<T3Answer<RawRunMetaRow>> => {
    const predicates: string[] = [];
    if (chunkRunIds.length > 0) {
      predicates.push(`run_id IN (${chunkRunIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')})`);
    }
    if (chunkUserMsgIds.length > 0) {
      predicates.push(
        `json_extract(payload_json, '$.userMessageId') IN (${chunkUserMsgIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')})`
      );
    }
    if (chunkThreadIds.length === 0 || predicates.length === 0) {
      return { rows: [], error: null, stderr: '' };
    }
    const tIds = chunkThreadIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const res = await runT3SqlDetailed<RawRunMetaRow>(
      config,
      `SELECT ${RUN_CELLS}
      FROM orchestration_v2_projection_runs
      WHERE thread_id IN (${tIds})
        AND (${predicates.join(' OR ')})
      ORDER BY requested_at DESC
      LIMIT ${maxRows}`,
      maxRows, { columns: RUN_COLUMNS }
    );
    if (res.error || res.rows.length < maxRows) return res;
    if (maxRows < T3_SQL_FLAT_BATCH_MAX_ROWS) {
      return fetchRunsFlat(chunkThreadIds, chunkRunIds, chunkUserMsgIds, T3_SQL_FLAT_BATCH_MAX_ROWS);
    }
    if (chunkRunIds.length > 1 || chunkUserMsgIds.length > 1) {
      const midRun = Math.ceil(chunkRunIds.length / 2);
      const midMsg = Math.ceil(chunkUserMsgIds.length / 2);
      const left = await fetchRunsFlat(
        chunkThreadIds,
        chunkRunIds.slice(0, midRun),
        chunkUserMsgIds.slice(0, midMsg),
        maxRows
      );
      const right = await fetchRunsFlat(
        chunkThreadIds,
        chunkRunIds.slice(midRun),
        chunkUserMsgIds.slice(midMsg),
        maxRows
      );
      if (left.error || right.error) {
        return {
          rows: [],
          error: left.error ?? right.error,
          stderr: left.stderr || right.stderr,
        };
      }
      return { rows: [...left.rows, ...right.rows], error: null, stderr: '' };
    }
    return res;
  };

  const readRuns = (batch: RunLookupBatch) =>
    fetchRunsFlat(Array.from(batch.threadIds), Array.from(batch.runIds), Array.from(batch.userMsgIds));
  const tiResults: Awaited<ReturnType<typeof fetchTurnItemsFlat>>[] = [];
  const runResults: T3Answer<RawRunMetaRow>[] = [];
  await runWithConcurrency([
    ...tiBatches.map((batch, at) => async () => {
      tiResults[at] = await fetchTurnItemsFlat(Array.from(batch.threadIds), Array.from(batch.msgIds));
    }),
    ...runBatches.map((batch, at) => async () => { runResults[at] = await readRuns(batch); }),
  ], T3_SQL_BATCH_CONCURRENCY, (read) => read());

  const turnItemsFailedThreads = new Set<string>();
  tiResults.forEach((res, at) => {
    if (res.error) {
      for (const tid of tiBatches[at].threadIds) turnItemsFailedThreads.add(tid);
      firstMetadataError ??= res.error;
      return;
    }
    for (const ti of res.rows) {
      if (
        !ti ||
        typeof ti.turn_item_id !== 'string' ||
        typeof ti.thread_id !== 'string' ||
        (ti.type !== 'user_message' && ti.type !== 'assistant_message')
      ) {
        continue;
      }
      const rows = rowsByThread.get(ti.thread_id);
      if (rows) addStep(rows, ti);
    }
  });
  const turnItemByThreadAndMsg = new Map<string, RawTurnItemMetaRow>();
  for (const tid of threadIds) {
    // The first one counts for a message that has several, in the order T3's index has them.
    const steps = [...rowsOf(tid).steps.values()].sort((a, b) =>
      a.type !== b.type ? (a.type < b.type ? -1 : 1) : a.status !== b.status ? (a.status < b.status ? -1 : 1) : (a.place ?? 0) - (b.place ?? 0));
    for (const ti of steps) {
      const msgKey = nonEmptyString(ti.message_id) ?? ti.turn_item_id;
      const primaryKey = `${tid}\0${msgKey}`;
      if (!turnItemByThreadAndMsg.has(primaryKey)) {
        turnItemByThreadAndMsg.set(primaryKey, ti);
      }
      const idKey = `${tid}\0${ti.turn_item_id}`;
      if (!turnItemByThreadAndMsg.has(idKey)) {
        turnItemByThreadAndMsg.set(idKey, ti);
      }
    }
  }

  // A run that only a step names.
  const namedBySteps = runBatchesFor((tid, m) => {
    const ti = turnItemByThreadAndMsg.get(`${tid}\0${m.message_id}`);
    return { runIds: newRuns(tid, [ti?.run_id, ti?.turn_id]) };
  });
  runResults.push(...await runWithConcurrency(namedBySteps, T3_SQL_BATCH_CONCURRENCY, readRuns));

  for (const res of runResults) {
    if (res.error) {
      if (isLegacyRunsSchemaError(res.stderr)) {
        legacyRunsSchema = true;
      } else {
        runsQueryFailed = true;
        firstMetadataError ??= res.error;
      }
      continue;
    }
    for (const r of res.rows) {
      if (!r || typeof r.run_id !== 'string' || typeof r.thread_id !== 'string' || typeof r.status !== 'string') {
        continue;
      }
      const rows = rowsByThread.get(r.thread_id);
      if (rows) addRun(rows, r);
    }
  }
  const runsByRunId = new Map<string, RawRunMetaRow>();
  const runsByThreadAndUserMsgId = new Map<string, RawRunMetaRow[]>();
  for (const tid of threadIds) {
    for (const r of rowsOf(tid).runs.values()) {
      if (!isMasked(r.run_id)) runsByRunId.set(r.run_id, r);
      const uMsgId = nonEmptyString(r.user_message_id);
      if (uMsgId && !isMasked(uMsgId)) {
        const key = `${tid}\0${uMsgId}`;
        const list = runsByThreadAndUserMsgId.get(key) ?? [];
        list.push(r);
        runsByThreadAndUserMsgId.set(key, list);
      }
    }
    for (const m of msgsByThread.get(tid) ?? []) {
      rowsOf(tid).stepsKnown.add(m.message_id);
      rowsOf(tid).runsKnown.add(m.message_id);
    }
  }
  for (const list of runsByThreadAndUserMsgId.values()) {
    if (list.length > 1) {
      list.sort((a, b) => {
        const ra = `${a.requested_at ?? ''}\0${a.run_id}\0${String(a.place ?? 0).padStart(12, '0')}`;
        const rb = `${b.requested_at ?? ''}\0${b.run_id}\0${String(b.place ?? 0).padStart(12, '0')}`;
        return ra < rb ? 1 : ra > rb ? -1 : 0;
      });
    }
  }

  // If turn_items table was absent on a modern v2 database (whose runs table has run_id/payload_json,
  // or whose runs lookup also failed), treat turn_items metadata as unavailable rather than empty.
  if (turnItemsTableMissing) {
    if (runBatches.length === 0 && !runsQueryFailed && !legacyRunsSchema) {
      const probe = await runT3SqlDetailed<{ run_id: string }>(
        config,
        `SELECT run_id FROM orchestration_v2_projection_runs LIMIT 1`
      );
      if (probe.error && isLegacyRunsSchemaError(probe.stderr)) {
        legacyRunsSchema = true;
      }
    }
    if (!legacyRunsSchema) {
      turnItemsQueryFailed = true;
      firstMetadataError ??= 'orchestration_v2_projection_turn_items unavailable';
    }
  }

  const metadataUnavailableThreads = new Set<string>();
  const goneByThread = new Map<string, Set<string>>();
  const globalMetadataUnavailable = turnItemsQueryFailed || runsQueryFailed;

  for (const tid of threadIds) {
    const msgs = msgsByThread.get(tid);
    if (!msgs || msgs.length === 0) continue;
    const metadataUnavailableForThread = globalMetadataUnavailable || turnItemsFailedThreads.has(tid);
    if (metadataUnavailableForThread) {
      metadataUnavailableThreads.add(tid);
    }
    const threadUsesTurnItems =
      rowsOf(tid).hasSteps && !metadataUnavailableForThread;
    const threadHasAssistantTurnItems =
      rowsOf(tid).hasAssistantSteps && !metadataUnavailableForThread;
    const threadHasActiveRun = activeRunsByThread.has(tid);

    const filtered: RawCollectedMsgRow[] = [];
    const gone = new Set<string>();
    goneByThread.set(tid, gone);
    for (const m of msgs) {
      /** Sets the person's own words apart. Only what T3 says of them counts, never what a read did not show. */
      const setApart = (reach: 'waits' | 'never') => {
        if (m.role === 'user' && !metadataUnavailableForThread) filtered.push({ ...m, reach });
      };
      const ti = turnItemByThreadAndMsg.get(`${tid}\0${m.message_id}`);
      const directId = nonEmptyString(m.run_id);
      const tiRunId = nonEmptyString(ti?.run_id);
      const tiTurnId = nonEmptyString(ti?.turn_id);
      let run: RawRunMetaRow | null = null;
      if (directId && !isMasked(directId) && runsByRunId.has(directId)) run = runsByRunId.get(directId)!;
      else if (tiRunId && !isMasked(tiRunId) && runsByRunId.has(tiRunId)) run = runsByRunId.get(tiRunId)!;
      else if (tiTurnId && !isMasked(tiTurnId) && runsByRunId.has(tiTurnId)) run = runsByRunId.get(tiTurnId)!;
      else {
        const byMsg = runsByThreadAndUserMsgId.get(`${tid}\0${m.message_id}`);
        if (byMsg && byMsg.length > 0) {
          const preferred = byMsg.find((r) => !INACTIVE_TURN_STATUSES.has(r.status.trim().toLowerCase()));
          run = preferred ?? byMsg[0];
        }
      }

      const msgStatus = String(m.msg_status ?? '').trim().toLowerCase();
      const tiStatus = (ti?.status ?? '').trim().toLowerCase();
      const runStatus = (run?.status ?? '').trim().toLowerCase();

      if (
        INACTIVE_TURN_STATUSES.has(msgStatus) ||
        nonEmptyString(m.msg_deleted_at) !== null ||
        nonEmptyString(m.msg_cancelled_at) !== null ||
        nonEmptyString(m.msg_canceled_at) !== null ||
        runStatus === 'rolled_back'
      ) {
        setApart('never');
        gone.add(messageKey(m.message_id, m.created_at)!);
        continue;
      }

      if (m.role === 'user') {
        // Fail conservative when turn_items or projection_runs metadata could not be verified:
        // never let unverified cancelled/deleted/queued user replies resolve open asks.
        if (metadataUnavailableForThread) continue;
        if (neverBegan(run, msgs)) {
          setApart('never');
          continue;
        }
      }
      if (INACTIVE_TURN_STATUSES.has(tiStatus)) {
        setApart('never');
        gone.add(messageKey(m.message_id, m.created_at)!);
        continue;
      }

      if (m.role === 'user') {
        if (run && INACTIVE_TURN_STATUSES.has(runStatus)) {
          // The agent had one that it was stopped on.
          if (runStatus === 'deleted') setApart('never');
          continue;
        }
        const deliveryState = classifyUserMessageDeliveryState({
          turnItem: ti
            ? {
                inputIntent: ti.input_intent,
                status: ti.status,
                startedAt: ti.started_at,
                completedAt: ti.completed_at,
                queuePosition: finiteNumber(ti.queue_position),
                promotedToSteer: Boolean(ti.promoted_to_steer) || Boolean(ti.promoted_to_steering),
              }
            : null,
          run: run
            ? {
                status: run.status,
                startedAt: run.started_at,
                workStartedAt: run.work_started_at,
                completedAt: run.completed_at ?? run.payload_completed_at,
                queuePosition: finiteNumber(run.queue_position),
                queueHeld: Boolean(run.queue_held),
              }
            : null,
          messagePayload: {
            inputIntent: m.msg_input_intent,
            startedAt: m.msg_started_at,
            queuePosition: finiteNumber(m.msg_queue_position),
          },
          threadHasActiveRun,
        });
        if (deliveryState === 'queued') {
          // T3 can hold its queue back, after a run that failed or was stopped. Then nobody knows whether the agent ever gets it.
          setApart(runStatus === 'queued' && Boolean(run?.queue_held) ? 'never' : 'waits');
          continue;
        }
        if (threadUsesTurnItems && !ti) {
          const isStartingUnprojected =
            run !== null &&
            run.completed_at == null &&
            (runStatus === 'starting' || runStatus === 'preparing');
          const isInternalAgentMsg = m.created_by === 'agent';
          if (!isStartingUnprojected && !isInternalAgentMsg) {
            continue;
          }
        }
      } else if (m.role === 'assistant') {
        if (threadHasAssistantTurnItems && !ti && !Boolean(m.is_streaming)) {
          continue;
        }
      }

      if (m.role === 'user' && run) m.run_started_at = run.started_at ?? run.work_started_at;
      filtered.push(m);
    }
    msgsByThread.set(tid, filtered);
  }

  const metadataUnavailable = globalMetadataUnavailable || metadataUnavailableThreads.size > 0;
  return {
    metadataUnavailable,
    metadataUnavailableThreads,
    metadataError: metadataUnavailable ? (firstMetadataError ?? 'T3 metadata query failed') : null,
    goneByThread,
  };
}

/**
 * Reads T3's history through the reader. A reader whose rows lack the columns a query asked for,
 * such as one that answers every query with a row of its own, fails the read: the sync reports the
 * reader as broken and keeps every stored card, and never throws.
 */
export async function collectFromT3(...args: Parameters<typeof readT3History>): Promise<T3CollectionResult> {
  const pass = { late: false, insists: args[4]?.insists ?? false };
  try {
    const result = await passScope.run(pass, () => readT3History(...args));
    if (!pass.late) return result;
    keptReadScope.getStore()?.failed();
    // Without a part of it agents would show at rest and helpers gone, so such a pass changes nothing. The next one gets further.
    return { ...pass.insists ? result : failedRead(result.coverage, result.pullRequestsByThread, outOfTime().error!), late: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return failedRead({ incomplete: true, threadsScanned: 0, threadsOmitted: 0, messageWindowsTruncated: 0 },
      new Map(), 'the reader answered rows the sync cannot read (' + reason + ')');
  }
}

function failedRead(coverage: T3Coverage, pullRequestsByThread: Map<string, PullRequestState[]>, t3Error: string): T3CollectionResult {
  return {
    cards: [],
    workstreams: [],
    projects: [],
    projectsOk: false,
    draftComms: [],
    providerRuns24h: new Map(),
    activeRunsByThread: new Map(),
    threadVersions: new Map(),
    latestHumanReplyByThread: new Map(),
    latestHumanMessageByThread: new Map(),
    latestAuthConfirmByThread: new Map(),
    latestProgressAfterReplyByThread: new Map(),
    latestDoneAtByThread: new Map(),
    coverage, pullRequestsByThread, t3Error,
  };
}

/**
 * The start of a window that ends now, rounded down to `step`, so a query that names it reads the
 * same while kept answers are reused. The window is up to one step longer than asked.
 */
function windowStart(lengthMs: number, step = 5 * 60_000, now = Date.now()): string {
  return new Date(Math.floor((now - lengthMs) / step) * step).toISOString();
}

const keptThreadsOf = new WeakMap<RuntimeConfig, KeptThreads>();
const withEventLog = new Set<string>();
/** The next read reads the messages of every thread again, whatever T3 recorded. */
export function forgetKeptThreads(config: RuntimeConfig): void {
  keptThreadsOf.delete(config);
  deepThreadScanCache.clear();
  withEventLog.clear();
}

/**
 * Whether T3 numbers its changes in the log this reads, can look the newest one of a thread up by its
 * index, and numbers the changes of its own tables. A T3 with that index also has the table that says how
 * far it trimmed the log, because one update brought both. A yes counts until a read of the threads fails,
 * a no only as long as the other answers of a pass, because an update of T3 can bring the log.
 */
async function hasEventLog(config: RuntimeConfig): Promise<boolean> {
  const profile = readerProfileKey(config);
  if (!profile) return false;
  if (withEventLog.has(profile)) return true;
  const { rows } = await runT3Sql<{ n: number }>(
    config, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('idx_orchestration_events_agent_stream_sequence', 'effect_sql_migrations')", 1
  );
  if (rows[0]?.n !== 2) return false;
  withEventLog.add(profile);
  return true;
}

/**
 * The newest change of a thread, as T3 itself asks for it, the newest of all, and that of T3's tables.
 * Its events of version 1 are from before these tables.
 */
const T3_NUMBERS = `(SELECT MAX(e.sequence) FROM orchestration_events e WHERE e.application_event_version = 2
        AND e.aggregate_kind = 'thread' AND e.stream_id = t.thread_id) AS last_event,
      (SELECT MAX(sequence) FROM orchestration_events) AS log_end,
      (SELECT MAX(migration_id) FROM effect_sql_migrations) AS tables_version`;
const NO_T3_NUMBERS = 'NULL AS last_event, NULL AS log_end, NULL AS tables_version';

/**
 * What T3 wrote to the kept threads since they were read, by thread. The question goes to the reader along
 * with the list. An answer that is too long is asked for again, in parts if need be. Null when T3 did not
 * say it, and then the threads that changed are read whole.
 */
async function readNews(config: RuntimeConfig, kept: KeptThreads): Promise<Map<string, News> | null> {
  return withT3KeptReads(null, async () => {
    const news = new Map<string, News>();
    let parts = [[...kept.threads.keys()]];
    for (let along = true; parts.length > 0; along = false) {
      const answers = await runWithConcurrency(parts, T3_SQL_BATCH_CONCURRENCY, async (part) => {
        const question = newsQuestion(kept.through, part);
        const { rows, error } = await runT3SqlDetailed<Row>(
          config,
          question.query,
          question.maxRows,
          along ? { columns: question.columns, rest: true, noteFailure: false } : { noteFailure: false }
        );
        return { part, error, full: rows.length >= question.maxRows, byThread: () => newsByThread(rows, question, kept.through, part) };
      });
      if (answers.some(({ error }) => error !== null)) return null;
      for (const { full, byThread } of answers) {
        if (!full) for (const [id, one] of byThread()) news.set(id, { ...one, messages: withCollectedTexts(one.messages) });
      }
      parts = answers.filter(({ part, full }) => full && part.length > 1)
        .flatMap(({ part }) => [part.slice(0, Math.ceil(part.length / 2)), part.slice(Math.ceil(part.length / 2))]);
    }
    return news;
  });
}

/**
 * What counts in a thread that the person did not open: all from their first word there on, whichever of these times that
 * is, and what the agent was still writing then. What was asked before that was not for them.
 */
function forThePerson(messages: RawCollectedMsgRow[], ...firstWords: (string | undefined)[]): RawCollectedMsgRow[] {
  const since = Math.min(...firstWords.map((at) => Date.parse(at ?? '')).filter(Number.isFinite));
  return messages.filter((m) => !(Date.parse((m.role === 'assistant' && m.msg_updated_at) || m.created_at) < since));
}

/** What the log said that it could not be read. The same is read again every few seconds. */
const toldUnread = new Set<string>();
/** So many things are named at most. A rule can fail on every message, and a linked machine names those itself. */
export const MOST_TOLD = 1000;
/** Says once in the log that a rule failed on something of T3's: which one it is and how it failed, and no word of it. */
export function tellUnread(what: string, error: unknown): void {
  if (toldUnread.has(what) || toldUnread.size >= MOST_TOLD) return;
  toldUnread.add(what);
  console.warn(`[t3] ${what} could not be read:`, (error as Error).name);
  if (toldUnread.size === MOST_TOLD) console.warn('[t3] Whatever else could not be read is not named here before the next start.');
}

async function readT3History(
  config: RuntimeConfig,
  dispatchedRepliesByThread: DispatchedRepliesByThread = new Map(),
  requestedThreadIds: ReadonlySet<string> | Promise<ReadonlySet<string>> = new Set(),
  openThreadIds: readonly string[] = [],
  options?: CollectFromT3Options
): Promise<T3CollectionResult> {
  const since14d = windowStart(14 * 24 * 3600 * 1000, 3600 * 1000);
  const since24h = windowStart(24 * 3600 * 1000);
  const titleExclSql = buildSqlExclusionClauses(config, 't.title');
  const parentTitleExclSql = buildSqlExclusionClauses(config, 'pt.title');

  const coverage: T3Coverage = {
    incomplete: true, threadsScanned: 0, threadsOmitted: 0, messageWindowsTruncated: 0,
  };
  const pullRequestsByThread = new Map<string, PullRequestState[]>();
  const openThreadSet = new Set(openThreadIds.filter(isValidThreadId));
  // Sorted after the cut, so the same threads make the same query and a kept answer is reused.
  const quoted = (ids: Iterable<string>, most = 200) =>
    [...ids].filter(isValidThreadId).slice(0, most).sort().map((id) => "'" + id + "'").join(',') || 'NULL';
  const priorityIds = quoted(openThreadSet);
  const { answeredThreads = new Map<string, string>() } = options ?? {};
  // The person's own threads are among these too, so there can be many. This many of the longest IDs still fit in one query.
  const answeredIds = quoted(answeredThreads.keys(), 500);
  // A long list would exceed the reader's command line. Then check membership as the rows come in.
  const flow = config.flowThreads;
  const longList = flow && flow.size > 200;
  const ownIds = flow?.size && !longList ? answeredIds + ',' + quoted(flow.ids()) : answeredIds;
  const eligible = longList ? TOP_THREAD_SQL : `(${OWN_THREAD_SQL} OR (${TOP_THREAD_SQL} AND t.thread_id IN (${ownIds})))`;

  // Page all eligible metadata for Workstreams. Only recent threads need a message scan.
  const pageSize = 200;
  const threadQuery = (numbers: string) => `SELECT
      t.thread_id,
      t.project_id,
      t.title,
      t.provider_instance_id,
      t.default_provider,
      t.updated_at,
      t.payload_json,
      t.archived_at,
      t.deleted_at,
      COUNT(*) OVER () AS total_threads,
      t.updated_at >= '${since14d}' AS recent,
      t.thread_id IN (SELECT r.thread_id FROM orchestration_v2_projection_runs r
        WHERE r.completed_at IS NULL AND r.status IN ('running', 'starting')) AS has_active_run,
      EXISTS (SELECT 1 FROM (
        SELECT m.payload_json FROM orchestration_v2_projection_messages m
        WHERE m.thread_id = t.thread_id AND m.role = 'assistant'
        ORDER BY m.created_at DESC, m.message_id DESC LIMIT ${THREAD_DEEP_MSG_CEILING}
      ) WHERE ${MAY_ASK_SQL}) AS has_window_ask,
      EXISTS (SELECT 1 FROM (
        SELECT m.payload_json FROM orchestration_v2_projection_messages m
        WHERE m.thread_id = t.thread_id AND m.role = 'user'
        ORDER BY m.created_at DESC, m.message_id DESC LIMIT ${THREAD_DEEP_MSG_CEILING}
      ) WHERE payload_json LIKE '%[Re: %') AS has_scoped_reply,
      (
        COALESCE(json_extract(t.payload_json, '$.unread'), 0) = 1
        OR COALESCE(json_extract(t.payload_json, '$.unreadCount'), 0) > 0
        OR COALESCE(json_extract(t.payload_json, '$.pendingRequestCount'), 0) > 0
      ) AS has_unread,
      (SELECT COUNT(*) FROM orchestration_v2_projection_messages m WHERE m.thread_id = t.thread_id) AS msg_count,
      CASE WHEN NOT ${OPENED_SQL} THEN COALESCE((SELECT MIN(own.created_at) ${OWN_MESSAGES_SQL}), '') END AS own_since,
      ${numbers}
    FROM orchestration_v2_projection_threads t
    WHERE t.deleted_at IS NULL
      AND t.archived_at IS NULL
      AND NOT ${SETTLED_THREAD_SQL}
      AND ${eligible}
      ${titleExclSql}
    ORDER BY CASE
      WHEN t.updated_at < '${since14d}' THEN 4
      WHEN t.thread_id IN (${priorityIds}) OR json_extract(t.payload_json, '$.pendingRequestCount') > 0 THEN 0
      WHEN EXISTS (SELECT 1 FROM (
          SELECT m.payload_json FROM orchestration_v2_projection_messages m
          WHERE m.thread_id = t.thread_id AND m.role = 'assistant' ORDER BY m.created_at DESC, m.message_id DESC LIMIT ${THREAD_DEEP_MSG_CEILING}
        ) WHERE ${MAY_ASK_SQL}) THEN 1
      WHEN json_extract(t.payload_json, '$.pinned') OR json_extract(t.payload_json, '$.openPullRequestCount') > 0 THEN 2
      ELSE 3 END, t.updated_at DESC, t.thread_id
    LIMIT ${pageSize}`;
  const pageQuery = (numbers: string, offset = 0) => `${threadQuery(numbers)} OFFSET ${offset}`;
  const threads = new Map<string, RawThreadRow>();
  /** Reads every page, or says what stopped it. */
  const readThreads = async (numbers: string) => {
    threads.clear();
    for (let offset = 0; ; offset += pageSize) {
      const page = await runT3SqlDetailed<RawThreadRow>(config, pageQuery(numbers, offset), pageSize, { columns: THREAD_COLUMNS });
      if (page.error) return page;
      for (const row of page.rows) {
        if (longList && row.own_since === '' && !flow.has(row.thread_id) && !answeredThreads.has(row.thread_id)) continue;
        threads.set(row.thread_id, { ...row, title: shortTitle(row.title ?? '') });
      }
      if (page.rows.length < pageSize || offset + pageSize >= page.rows[0].total_threads) return null;
    }
  };
  const numbered = await hasEventLog(config);
  const keptThreads = keptThreadsOf.get(config) ?? new KeptThreads();
  keptThreadsOf.set(config, keptThreads);
  const keptReads = keptReadScope.getStore();
  const readFrom = keptReads?.startedAt ?? performance.now();
  // A list from an earlier pass names no change the kept threads do not have.
  const listIsKept = keptReads?.has(T3KeptReads.keyOf(pageQuery(T3_NUMBERS), pageSize));
  const asksForNews = numbered && !listIsKept && keptThreads.asksForNews(readFrom);
  const projectTitleExclSql = buildSqlExclusionClauses(config, 'p.title');
  // All of these go to the reader in one start.
  const [unread, projectsRes, workersRes, runsRes, liveRuns, runtimeThreadIds, news] = await Promise.all([
    readThreads(numbered ? T3_NUMBERS : NO_T3_NUMBERS),
    runT3Sql<{ project_id: string; title: string; default_model_selection_json: string | null }>(
      config,
      `SELECT
        p.project_id,
        p.title,
        p.default_model_selection_json
      FROM projection_projects p
      WHERE p.deleted_at IS NULL
        AND p.archived_at IS NULL
        ${projectTitleExclSql}
      ORDER BY p.title COLLATE NOCASE ASC
      LIMIT 100`,
      100, ['project_id', 'title', 'default_model_selection_json']
    ),
    runT3Sql<RawWorkerRow>(
      config,
      `SELECT
        s.thread_id AS parent_id,
        COALESCE(json_extract(s.payload_json, '$.title'), s.subagent_id) AS title,
        COALESCE(s.status, 'idle') AS status,
        s.updated_at
      FROM orchestration_v2_projection_subagents s
      JOIN orchestration_v2_projection_threads pt ON pt.thread_id = s.thread_id
      WHERE s.updated_at >= '${since24h}'
        AND pt.deleted_at IS NULL
        AND pt.archived_at IS NULL
        ${parentTitleExclSql}
      ORDER BY s.updated_at DESC
      LIMIT 200`,
      200, ['parent_id', 'title', 'status', 'updated_at']
    ),
    runT3Sql<{ acct: string; runs: number; failed: number }>(
      config,
      `SELECT
        COALESCE(provider_instance_id, provider) AS acct,
        COUNT(*) AS runs,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
      FROM orchestration_v2_projection_runs
      WHERE requested_at >= '${since24h}'
      GROUP BY 1
      ORDER BY 2 DESC`,
      50, ['acct', 'runs', 'failed']
    ),
    collectActiveRunsByThread(config),
    requestedThreadIds,
    asksForNews ? readNews(config, keptThreads) : null,
  ]);
  let failure = unread;
  if (failure) {
    // A computer that was only busy still has the same T3. One that never gets to the end may have a T3 that lost its index.
    if (!failure.late || options?.insists) withEventLog.clear();
    // T3 updated itself and has other tables now. The threads can still be read without the numbers.
    if (numbered && /no such (?:table|column)/i.test(failure.stderr)) failure = await readThreads(NO_T3_NUMBERS);
  }
  if (failure) return failedRead(coverage, pullRequestsByThread, failure.error!);
  if (asksForNews) keptThreads.gotNews(news !== null);
  // What is read from here on is as new as the numbers in the list, unless a kept answer stands for it.
  const reusedBefore = keptReads?.reused;
  const readAfterList = () => keptReads?.reused === reusedBefore;

  const projects: T3Project[] = projectsRes.rows
    .filter((p) => isValidProjectId(p.project_id) && !isExcludedThreadTitle(config, p.title))
    .map((p) => {
      let defaultProvider: string | null = null;
      let defaultModel: string | null = null;
      if (p.default_model_selection_json) {
        try {
          const sel = JSON.parse(p.default_model_selection_json) as Record<string, unknown>;
          if (typeof sel.instanceId === 'string') defaultProvider = sel.instanceId;
          else if (typeof sel.provider === 'string') defaultProvider = sel.provider;
          if (typeof sel.model === 'string') defaultModel = sel.model;
        } catch {
          // ignore malformed JSON
        }
      }
      return {
        id: p.project_id,
        title: p.title,
        workspace: classifyWorkspace(config, p.title, 'thread'),
        defaultProvider,
        defaultModel,
      };
    });

  const activeThreads = [...threads.values()].filter((t) => {
    if (!isValidThreadId(t.thread_id)) return false;
    if (t.archived_at != null || t.deleted_at != null) return false;
    try {
      // The query says that it is the person's. Paired machines apply the same rule to the threads they stream.
      const payload = JSON.parse(t.payload_json) as Record<string, unknown>;
      const lineage = payload.lineage && typeof payload.lineage === 'object'
        ? (payload.lineage as ThreadOrigin['lineage']) : null;
      return threadOwner(config, {
        id: t.thread_id, title: t.title ?? '', lineage, delegatedFrom: payload.delegatedFrom,
        parentThreadId: payload.parentThreadId ? String(payload.parentThreadId) : null,
      }) !== null;
    } catch {
      return false;
    }
  });

  const workersByParent = new Map<string, RawWorkerRow[]>();
  for (const w of workersRes.rows) {
    if (!w.parent_id) continue;
    const arr = workersByParent.get(w.parent_id) ?? [];
    arr.push(w);
    workersByParent.set(w.parent_id, arr);
  }

  const providerRuns24h = new Map<string, { runs: number; failed: number }>();
  for (const r of runsRes.rows) {
    providerRuns24h.set(r.acct, { runs: Number(r.runs), failed: Number(r.failed) });
  }

  const recentThreads = activeThreads.filter((thread) => thread.recent !== 0 && isValidThreadId(thread.thread_id));
  const requested = (thread: RawThreadRow) => Number(runtimeThreadIds.has(thread.thread_id));
  const topThreads = recentThreads.sort((a, b) => requested(b) - requested(a)).slice(0, 200);
  const scannedIds = new Set(topThreads.map((thread) => thread.thread_id));
  const allowedThreadIds = new Set(activeThreads.filter((t) => isValidThreadId(t.thread_id)).map((t) => t.thread_id));
  const activeRunsByThread = new Map<string, ActiveRunInfo>();
  for (const [tid, runInfo] of liveRuns.activeRunsByThread.entries()) {
    if (allowedThreadIds.has(tid)) {
      activeRunsByThread.set(tid, runInfo);
    }
  }
  const threadVersions = new Map<string, string>();
  coverage.threadsScanned = topThreads.length;
  coverage.threadsOmitted = recentThreads.length - topThreads.length;
  const cards: Omit<InboxCard, 'id' | 'updatedAt'>[] = [];
  const workstreams: Workstream[] = [];
  const draftComms: CommsItem[] = [];
  const recoveredReplyIds: string[] = [];
  const latestHumanReplyByThread = new Map<string, string>();
  const latestHumanMessageByThread = new Map<string, LatestHumanMessageInfo>();
  const latestAuthConfirmByThread = new Map<string, string>();
  const latestProgressAfterReplyByThread = new Map<string, string>();
  const latestDoneAtByThread = new Map<string, string>();
  const finishedDraftIds = new Set<string>();
  const threadEvalInputsByThread = new Map<string, ThreadEvalInput>();

  if (activeThreads.length === 0) {
    coverage.incomplete = coverage.threadsOmitted > 0;
    return {
      cards,
      workstreams,
      projects,
      projectsOk: !projectsRes.error,
      draftComms,
      providerRuns24h,
      activeRunsByThread,
      threadVersions,
      latestHumanReplyByThread,
      latestHumanMessageByThread,
      latestAuthConfirmByThread,
      latestProgressAfterReplyByThread,
      latestDoneAtByThread,
      coverage, pullRequestsByThread, t3Error: null,
    };
  }

  const msgsByThread = new Map<string, RawCollectedMsgRow[]>();
  const rawScannedCountByThread = new Map<string, number>();
  // Only what T3 wrote since the last look is read, and a thread whole when that is not known.
  if (keptThreads.startOver(`${readerProfileKey(config)}\0${topThreads[0]?.tables_version}`, readFrom)) {
    deepThreadScanCache.clear();
  }
  const unchanged = new Map<string, KeptThread>();
  const rowsByThread = new Map<string, ThreadRows>();
  const threadKeys = new Map<string, string>();
  const changed = topThreads.filter((thread) => {
    if (thread.msg_count === 0) return false;
    if (typeof thread.last_event !== 'number') return true;
    const id = thread.thread_id;
    const replies = dispatchedRepliesByThread.get(id);
    // Beside T3's own number, what decides how far back a thread is read and which rows count.
    const key = JSON.stringify([
      thread.last_event, thread.updated_at, thread.msg_count, thread.has_active_run, thread.has_window_ask, thread.has_scoped_reply, thread.has_unread,
      openThreadSet.has(id) || runtimeThreadIds.has(id), Boolean(replies), Boolean(replies?.some((reply) => reply.cardId)),
      activeRunsByThread.has(id),
    ]);
    const kept = keptThreads.threads.get(id);
    if (kept?.key === key) {
      unchanged.set(id, kept);
      return false;
    }
    threadKeys.set(id, key);
    const rows = kept && broughtUpToDate(kept, thread, news?.get(id));
    if (rows) rowsByThread.set(id, rows);
    return true;
  });
  if (unchanged.size + rowsByThread.size > 0) keptReads?.goWith(keptThreads.since);
  const readAnew = changed.filter((thread) => !rowsByThread.has(thread.thread_id));
  const msgFlatSelectList = MESSAGE_COLUMNS.join(', ');

  const initialBatches: RawThreadRow[][] = [];
  for (let b = 0; b < readAnew.length; b += INITIAL_MSG_THREAD_BATCH_SIZE) {
    initialBatches.push(readAnew.slice(b, b + INITIAL_MSG_THREAD_BATCH_SIZE));
  }

  const initialBatchResults = await runWithConcurrency(
    initialBatches,
    T3_SQL_BATCH_CONCURRENCY,
    async (batch) => {
      const idList = batch.map((t) => `'${t.thread_id.replace(/'/g, "''")}'`).join(',');
      const messages = runT3Sql<RawCollectedMsgRow>(
        config,
        `WITH ranked AS (
          SELECT
            ${MESSAGE_CELLS},
            ROW_NUMBER() OVER (PARTITION BY m.thread_id ORDER BY m.created_at DESC, m.message_id DESC) AS rn
          FROM orchestration_v2_projection_messages m
          WHERE m.thread_id IN (${idList})
        )
        SELECT
          ${msgFlatSelectList}
        FROM ranked
        WHERE rn <= ${THREAD_MSG_WINDOW_SIZE}
        ORDER BY thread_id, rn DESC`,
        batch.length * THREAD_MSG_WINDOW_SIZE, MESSAGE_COLUMNS
      );
      const steps = runT3SqlDetailed<StepsOfThread>(
        config,
        `SELECT
          thread_id,
          MAX(CASE WHEN type = 'assistant_message' THEN 1 ELSE 0 END) AS has_assistant
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id IN (${idList})
          AND type IN ('user_message', 'assistant_message', 'reasoning', 'command_execution', 'checkpoint', 'dynamic_tool')
        GROUP BY thread_id`,
        batch.length, { columns: ['thread_id', 'has_assistant'] }
      );
      const batchRes = await messages;
      withCollectedTexts(batchRes.rows);
      return { batch, batchRes, stepsRes: await steps };
    }
  );

  for (const { batch, batchRes } of initialBatchResults) {
    if (batchRes.error) {
      return {
        cards: [],
        workstreams: [],
        projects,
        projectsOk: !projectsRes.error,
        draftComms: [],
        providerRuns24h,
        activeRunsByThread,
        threadVersions,
        latestHumanReplyByThread,
        latestHumanMessageByThread,
        latestAuthConfirmByThread,
        latestProgressAfterReplyByThread,
        latestDoneAtByThread,
        coverage, pullRequestsByThread, t3Error: batchRes.error,
      };
    }

    const batchIds = new Set(batch.map((t) => t.thread_id));
    for (const m of batchRes.rows) {
      if (!m || typeof m.message_id !== 'string' || typeof m.thread_id !== 'string') continue;
      if (!batchIds.has(m.thread_id)) continue;
      const arr = msgsByThread.get(m.thread_id) ?? [];
      arr.push(m);
      msgsByThread.set(m.thread_id, arr);
    }
  }

  for (const [id, rows] of rowsByThread) msgsByThread.set(id, rows.messages.slice(-THREAD_MSG_WINDOW_SIZE).map((m) => ({ ...m })));
  for (const [tid, list] of msgsByThread.entries()) {
    sortCollectedMsgsAsc(list);
    rawScannedCountByThread.set(tid, list.length);
  }

  // Busy-thread reconnect coverage: only page back beyond the initial 60 messages when the
  // initial 60-message window is full, has no unscoped DONE boundary, and the thread has open
  // asks/activity requiring backfill. Reuse cached older messages when unchanged; otherwise fetch
  // the remaining messages up to THREAD_DEEP_MSG_CEILING in batched single queries (never per-page loops).
  // A DONE that closes only what it answers is no such boundary, unless an earlier sync read what is older and
  // no question waits there.
  const { doneRuleFrom = Infinity, readUntil } = options ?? {};
  const readWhole = new Set<string>();
  const deepCandidates = changed.filter((th) => {
    const initialCount = rawScannedCountByThread.get(th.thread_id) ?? 0;
    if (initialCount < THREAD_MSG_WINDOW_SIZE || th.msg_count <= initialCount) return false;
    const existing = msgsByThread.get(th.thread_id) ?? [];
    const mayHavePreWindowScopedReply =
      th.has_scoped_reply === 1 ||
      Boolean(dispatchedRepliesByThread.get(th.thread_id)?.some((r) => Boolean(r.cardId)));
    const bounding = Date.parse(existing[0].created_at) <= (readUntil?.get(th.thread_id) ?? -Infinity)
      ? existing
      : existing.filter((m) => !(Date.parse(m.created_at) >= doneRuleFrom));
    let endsWithDone = false;
    try {
      endsWithDone = hasUnscopedDoneBoundary(bounding, mayHavePreWindowScopedReply, dispatchedRepliesByThread.get(th.thread_id));
    } catch {
      // Something in it cannot be read. The pass over all threads below says so.
    }
    if (endsWithDone) {
      deepThreadScanCache.delete(getDeepScanCacheKey(config, th.thread_id));
      readWhole.add(th.thread_id);
      return false;
    }
    return (
      openThreadSet.has(th.thread_id) ||
      runtimeThreadIds.has(th.thread_id) ||
      dispatchedRepliesByThread.has(th.thread_id) ||
      th.has_window_ask === 1 ||
      th.has_unread === 1 ||
      th.has_active_run === 1
    );
  });

  interface UncachedDeepCandidate {
    th: RawThreadRow;
    cacheKey: string;
    sig: string;
    expectedOlder: number;
  }
  const uncachedDeepCandidates: UncachedDeepCandidate[] = [];

  const deepOverlapStart = Math.max(0, THREAD_MSG_WINDOW_SIZE - 5);
  for (const th of deepCandidates) {
    const known = rowsByThread.get(th.thread_id)?.messages ?? [];
    if (known.length >= Math.min(th.msg_count, THREAD_DEEP_MSG_CEILING)) {
      msgsByThread.set(th.thread_id, known.map((m) => ({ ...m })));
      rawScannedCountByThread.set(th.thread_id, known.length);
      readWhole.add(th.thread_id);
      continue;
    }
    const existing = msgsByThread.get(th.thread_id) ?? [];
    const oldestInitial = existing[0];
    const latestInitial = existing[existing.length - 1];
    const cacheKey = getDeepScanCacheKey(config, th.thread_id);
    const sig = `${th.last_event}|${th.updated_at}|${th.msg_count}|${latestInitial?.message_id ?? ''}|${latestInitial?.created_at ?? ''}|${oldestInitial?.message_id ?? ''}`;
    const cachedOlder = getCachedDeepScan(cacheKey, sig);
    if (cachedOlder) {
      const seenMsgIds = new Set(existing.map((m) => m.message_id));
      const freshOlder = cachedOlder.filter((row) => !seenMsgIds.has(row.message_id));
      const combined = sortCollectedMsgsAsc([...freshOlder, ...existing]);
      msgsByThread.set(th.thread_id, combined);
      rawScannedCountByThread.set(th.thread_id, combined.length);
      readWhole.add(th.thread_id);
      continue;
    }
    uncachedDeepCandidates.push({
      th,
      cacheKey,
      sig,
      expectedOlder: Math.max(1, Math.min(th.msg_count, THREAD_DEEP_MSG_CEILING) - deepOverlapStart),
    });
  }

  const deepBatches: UncachedDeepCandidate[][] = [];
  let curDeepBatch: UncachedDeepCandidate[] = [];
  let curDeepRows = 0;
  for (const cand of uncachedDeepCandidates) {
    if (
      curDeepBatch.length > 0 &&
      (curDeepBatch.length >= DEEP_BACKFILL_MAX_THREADS_PER_BATCH ||
        curDeepRows + cand.expectedOlder > DEEP_BACKFILL_MAX_ROWS_PER_BATCH)
    ) {
      deepBatches.push(curDeepBatch);
      curDeepBatch = [];
      curDeepRows = 0;
    }
    curDeepBatch.push(cand);
    curDeepRows += cand.expectedOlder;
  }
  if (curDeepBatch.length > 0) deepBatches.push(curDeepBatch);

  const fetchDeepBatchFlat = async (
    batch: UncachedDeepCandidate[]
  ): Promise<{ rows: RawCollectedMsgRow[]; error: string | null }> => {
    const idList = batch.map((c) => `'${c.th.thread_id.replace(/'/g, "''")}'`).join(',');
    const res = await runT3Sql<RawCollectedMsgRow>(
      config,
      `WITH ranked AS (
        SELECT
          ${MESSAGE_CELLS},
          ROW_NUMBER() OVER (PARTITION BY m.thread_id ORDER BY m.created_at DESC, m.message_id DESC) AS rn
        FROM orchestration_v2_projection_messages m
        WHERE m.thread_id IN (${idList})
      )
      SELECT
        ${msgFlatSelectList}
      FROM ranked
      WHERE rn > ${deepOverlapStart} AND rn <= ${THREAD_DEEP_MSG_CEILING}
      ORDER BY thread_id, rn DESC
      LIMIT ${T3_SQL_FLAT_BATCH_MAX_ROWS}`,
      T3_SQL_FLAT_BATCH_MAX_ROWS
    );
    if (res.error) return { rows: [], error: res.error };
    if (res.rows.length >= T3_SQL_FLAT_BATCH_MAX_ROWS && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      const left = await fetchDeepBatchFlat(batch.slice(0, mid));
      const right = await fetchDeepBatchFlat(batch.slice(mid));
      if (left.error || right.error) {
        return { rows: [], error: left.error ?? right.error };
      }
      return { rows: [...left.rows, ...right.rows], error: null };
    }
    return { rows: withCollectedTexts(res.rows), error: null };
  };

  const deepBatchResults = await runWithConcurrency(
    deepBatches,
    T3_SQL_BATCH_CONCURRENCY,
    async (batch) => {
      const res = await fetchDeepBatchFlat(batch);
      return { batch, res };
    }
  );

  let deepReadFailed = false;
  for (const { batch, res } of deepBatchResults) {
    if (res.error) {
      deepReadFailed = true;
      continue;
    }
    const olderByThread = new Map<string, RawCollectedMsgRow[]>();
    for (const m of res.rows) {
      if (!m || typeof m.message_id !== 'string' || typeof m.thread_id !== 'string') continue;
      const arr = olderByThread.get(m.thread_id) ?? [];
      arr.push(m);
      olderByThread.set(m.thread_id, arr);
    }
    for (const cand of batch) {
      const existing = msgsByThread.get(cand.th.thread_id) ?? [];
      const seenMsgIds = new Set(existing.map((m) => m.message_id));
      const fetched = olderByThread.get(cand.th.thread_id) ?? [];
      const freshOlder: RawCollectedMsgRow[] = [];
      for (const row of fetched) {
        if (seenMsgIds.has(row.message_id)) continue;
        seenMsgIds.add(row.message_id);
        freshOlder.push(row);
      }
      sortCollectedMsgsAsc(freshOlder);
      const combined = sortCollectedMsgsAsc([...freshOlder, ...existing]);
      msgsByThread.set(cand.th.thread_id, combined);
      rawScannedCountByThread.set(cand.th.thread_id, combined.length);
      readWhole.add(cand.th.thread_id);
      if (readAfterList()) setCachedDeepScan(cand.cacheKey, cand.sig, freshOlder);
    }
  }

  for (const [id, messages] of msgsByThread) {
    const rows = rowsByThread.get(id);
    if (!rows) rowsByThread.set(id, threadRows(messages));
    // A long thread that was read further back than before.
    else if (messages.length > rows.messages.length) rows.messages = messages.map((m) => ({ ...m }));
  }
  const filterMeta = await filterInactiveAndQueuedT3Messages(
    config,
    msgsByThread,
    activeRunsByThread,
    initialBatchResults.map(({ stepsRes }) => stepsRes),
    rowsByThread,
    liveRuns.runsMetadataError
  );
  // What follows only works through what was read.
  if (passScope.getStore()?.late && !options?.insists) return failedRead(coverage, pullRequestsByThread, outOfTime().error!);
  if (filterMeta.metadataUnavailable) {
    console.warn(
      '[t3] turn_items/projection_runs metadata unavailable; withholding unverified user replies:',
      filterMeta.metadataError
    );
  }
  if (!filterMeta.metadataUnavailable && !deepReadFailed && readAfterList()) {
    const kept = new Map(unchanged);
    for (const { thread_id: id, last_event, updated_at, msg_count } of changed) {
      const key = threadKeys.get(id);
      const rows = rowsByThread.get(id);
      if (key === undefined || !rows) continue;
      kept.set(id, {
        key,
        listed: { thread_id: id, last_event, updated_at, msg_count },
        rows,
        counted: (msgsByThread.get(id) ?? []).map((m) => ({ ...m })),
        scanned: rawScannedCountByThread.get(id) ?? 0,
        gone: filterMeta.goneByThread.get(id) ?? new Set(),
      });
    }
    // A page of the list that came later may name a newer event, and what the threads of this pass hold is as new as the first page.
    const through = [...threads.values()].reduce(
      (end, { log_end }) => Math.min(end, typeof log_end === 'number' ? log_end : NaN),
      Infinity
    );
    keptThreads.keep(through, kept);
  }
  for (const [id, { counted, scanned, gone }] of unchanged) {
    msgsByThread.set(id, counted.map((m) => ({ ...m })));
    rawScannedCountByThread.set(id, scanned);
    filterMeta.goneByThread.set(id, gone);
  }
  // What the agent does not have is no part of the talk, and still says something about the person's own words.
  const setApart = new Map<string, RawCollectedMsgRow[]>();
  for (const [id, rows] of msgsByThread) {
    const apart = rows.filter((row) => row.reach);
    if (!apart.length) continue;
    setApart.set(id, apart);
    msgsByThread.set(id, rows.filter((row) => !row.reach));
  }
  const draftsUnread = await readLongDrafts(config, [...msgsByThread.values()].flat());
  if (draftsUnread) coverage.draftsUnread = draftsUnread;
  const prunedClosed = options?.prunedClosedForThreads?.(activeThreads.map((th) => th.thread_id));

  const readThread = async (th: RawThreadRow, threadMsgs: RawCollectedMsgRow[]): Promise<void> => {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(th.payload_json) as Record<string, unknown>;
    } catch {
      // ignore
    }
    const workspace = classifyWorkspace(config, th.title, 'thread');
    const threadLink = `t3-thread://v2/${config.t3EnvironmentId}/${th.thread_id}`;

    const modelSelection = (payload.modelSelection ?? {}) as Record<string, unknown>;
    const activeProvider = String(
      th.provider_instance_id ?? modelSelection.instanceId ?? th.default_provider ?? 'unknown'
    );
    const activeModel = String(modelSelection.model ?? 'unknown');
    const activeOptions = readT3Options(modelSelection.options);

    // Open PRs from thread payload (T3 stores state and CI/review details under pr.snapshot)
    const rawPrs = (Array.isArray(payload.pullRequests) ? payload.pullRequests : [])
      .filter((pr): pr is Record<string, unknown> => Boolean(pr) && typeof pr === 'object');
    const openPrs: OpenPullRequest[] = normalizeOpenPullRequests(rawPrs, config);
    const tracked = trackedPullRequests(rawPrs);
    pullRequestsByThread.set(th.thread_id, tracked);

    const rawScannedCount = rawScannedCountByThread.get(th.thread_id) ?? 0;
    const hasOlderUnscanned = scannedIds.has(th.thread_id) && th.msg_count > rawScannedCount;
    const dispatches = matchDispatchedReplies(
      threadMsgs, dispatchedRepliesByThread.get(th.thread_id), hasOlderUnscanned
    );
    for (const receipt of dispatches.values()) {
      if (receipt.resolveOnEcho && receipt.id) recoveredReplyIds.push(receipt.id);
    }
    const operatorTurn = (i: number) => threadMsgs[i].role === 'user' &&
      (threadMsgs[i].created_by === 'user' || dispatches.has(i));
    const operatorText = (i: number) =>
      namedReply(threadMsgs[i].text ?? '')?.words ?? threadMsgs[i].text ?? '';

    // Detect lane strictly from operator user directives (never assistant quotes of docs/rulebooks)
    let lane: Workstream['lane'] = 'unknown';
    for (let i = threadMsgs.length - 1; i >= 0; i--) {
      if (!operatorTurn(i)) continue;
      const txt = operatorText(i).trim();
      if (/^(?:use\s+|switch(?:\s+to)?\s+)?max\s+lane\b/i.test(txt)) {
        lane = 'max';
        break;
      }
      if (/^(?:use\s+|switch(?:\s+to)?\s+)?min\s+lane\b/i.test(txt)) {
        lane = 'min';
        break;
      }
    }

    // Yield to the event loop between threads and cooperatively within large threads so syncs
    // never starve `/api/health`.
    await new Promise<void>((resolve) => setImmediate(resolve));
    // Evaluate per-ask resolution using the shared pure evaluator so cold import and warm sync
    // produce identical results for both single-ask and multi-ask threads.
    const apart = setApart.get(th.thread_id) ?? [];
    // A card that such words had closed is open again, and was marked as closed before this.
    const openAgain = new Set(apart.flatMap(({ reach, message_id: id }) => (reach === 'never' ? options?.answers?.gone(th.thread_id, id) ?? [] : [])));
    options?.answers?.reached(th.thread_id, [...threadMsgs, ...apart].flatMap(({ role, reach, message_id: id }) => (role === 'user' && reach !== 'never' ? [id] : [])));
    const nameDrafts = draftNames(th.thread_id, options?.storedDrafts);
    const liveMarks = options?.cardMarksByThread?.get(th.thread_id) ?? [];
    const prunedMarks = prunedClosed?.cardMarksByThread.get(th.thread_id) ?? [];
    const combinedMarks = prunedMarks.length ? [...liveMarks, ...prunedMarks] : liveMarks;
    const reading = {
      openKey: options?.openKey,
      doneRuleFrom,
      cardMarks: combinedMarks.length
        ? combinedMarks.filter(({ open, askMessageId }) => open || !openAgain.has(askMessageId ?? ''))
        : undefined,
      laterCards: options?.laterCardsByThread?.get(th.thread_id),
      metadataUnavailable: filterMeta.metadataUnavailable || filterMeta.metadataUnavailableThreads.has(th.thread_id),
      answers: options?.answers,
      ending: options?.ending,
      workspace,
      waiting: wordsThatWait(apart.filter(({ reach }) => reach === 'waits'), dispatchedRepliesByThread.get(th.thread_id)),
      rules: options?.rules,
    };
    const evalResult = await evaluateT3ThreadAsksAsync({
      threadId: th.thread_id,
      threadTitle: th.title,
      messages: threadMsgs,
      dispatches,
      nameDrafts,
      ...reading,
    });
    if (scannedIds.has(th.thread_id)) {
      threadEvalInputsByThread.set(th.thread_id, {
        messages: threadMsgs,
        dispatches,
        ...reading,
        evalResult,
        hasOlderUnscanned,
      });
    }
    if (evalResult.latestHumanReplyAt && evalResult.latestHumanMessage) {
      latestHumanReplyByThread.set(th.thread_id, evalResult.latestHumanReplyAt);
      latestHumanMessageByThread.set(th.thread_id, evalResult.latestHumanMessage);
    }
    if (evalResult.latestAuthConfirmAt) {
      latestAuthConfirmByThread.set(th.thread_id, evalResult.latestAuthConfirmAt);
    }
    if (evalResult.latestDoneAt) {
      latestDoneAtByThread.set(th.thread_id, evalResult.latestDoneAt);
    }
    if (evalResult.latestProgressAfterReplyAt) {
      latestProgressAfterReplyByThread.set(th.thread_id, evalResult.latestProgressAfterReplyAt);
    }

    // Only flag a truncated message window when older messages were cut off WITHOUT a closing DONE
    // boundary inside the scanned window, so finished long threads do not cause false warnings.
    if (hasOlderUnscanned && !latestDoneAtByThread.has(th.thread_id) && !evalResult.hadDoneToNote) {
      coverage.messageWindowsTruncated++;
    }

    const unresolvedAsks: { idx: number; block: ParsedClosingBlock; fingerprint: string; read?: WordsRead }[] = evalResult.unresolvedAsks
      .filter((a): a is EvaluatedThreadAsk & { block: ParsedClosingBlock } => a.msgIdx >= 0 && Boolean(a.block))
      .map((a) => ({ idx: a.msgIdx, block: a.block, fingerprint: a.dedupKey, read: a.read }));
    draftComms.push(...waitingDrafts({ threadId: th.thread_id, threadLink, workspace }, threadMsgs, dispatches, evalResult, { nameDrafts, doneRuleFrom }, {
      waiting: () => (options?.storedDrafts?.(th.thread_id) ?? []).filter((draft) => draft.state === 'pending_review' && draft.sourceMessageId),
      isGone: (draft) => filterMeta.goneByThread.get(th.thread_id)?.has(messageKey(draft.sourceMessageId, draft.createdAt)!) ?? false,
      isAsked: (messageId) => options?.isAsked?.(th.thread_id, messageId) ?? false,
    }));

    const blockedOnMeSummary: string[] = [];
    const waitingOnOthersSummary: string[] = [];
    const runningSummary: string[] = [];
    const seenFingerprints = new Set<string>();

    // Count distinct actionable asks after resolving duplicates and terminal PRs.
    const candidates: T3CollectionResult['cards'] = [];
    for (const entry of unresolvedAsks.reverse()) {
      const askMsg = threadMsgs[entry.idx];
      let buriedTurns = 0;
      for (let j = entry.idx + 1; j < threadMsgs.length; j++) {
        if (threadMsgs[j].role === 'assistant') buriedTurns++;
      }

      const ask = { ...readClosingAsk(th.thread_id, askMsg.text ?? '', entry.block, askMsg.drafts), fingerprint: entry.fingerprint };
      if (seenFingerprints.has(ask.fingerprint)) continue;
      seenFingerprints.add(ask.fingerprint);

      candidates.push({
        ...closingCard(ask, {
          threadId: th.thread_id,
          threadTitle: th.title,
          threadLink,
          workspace,
          text: askMsg.text ?? '',
          messageId: askMsg.message_id,
          createdAt: askMsg.created_at,
          buriedTurns,
        }),
        ...(entry.block.state === 'FAILED' && askMsg.run_id && {
          runMessages: {
            same: threadMsgs.filter((m) => m.run_id === askMsg.run_id).map((m) => m.message_id),
            truncated: hasOlderUnscanned,
            window: hasOlderUnscanned ? threadMsgs.map((m) => m.message_id) : [],
          },
        }),
        metadata: {
          activeProvider,
          activeModel,
          lane,
          closingState: entry.block.state,
          ...(typeof th.own_since === 'string' && flow?.quietPast(th.thread_id, Date.parse(askMsg.created_at),
            Math.min(Date.parse(th.own_since) || Infinity, Date.parse(answeredThreads.get(th.thread_id) ?? '') || Infinity))),
          // Tells a report that a run repeats from the same words of a later run.
          ...(entry.block.state === 'FAILED' && askMsg.run_id && { runId: askMsg.run_id }),
          openPrCount: openPrs.length,
          pullRequests: tracked,
          ...draftFacts(askMsg.message_id, ask.drafts, nameDrafts),
          ...(entry.read?.answered && { answeredDecisions: entry.read.answered, ...(entry.read.askReading && { askReading: entry.read.askReading }) }),
          ...(entry.read?.closed && { closedByWords: entry.read.closed }),
        },
      });
    }

    const closures =
      options?.reconcileCards === false
        ? new Map<(typeof candidates)[number], 'superseded_duplicate' | 'pr_merged' | 'pr_closed'>()
        : cardResolutions(candidates, pullRequestsByThread);
    const openCandidates: (typeof candidates)[number][] = [];
    for (const card of candidates) {
      const settled = doneByWords(card);
      if (settled) {
        cards.push({ ...card, ...settled });
        continue;
      }
      const reason = closures.get(card);
      if (reason) {
        cards.push({ ...card, status: 'done', resolutionNote: reason, resolutionReason: reason,
          resolvedAt: new Date().toISOString() });
        continue;
      }
      openCandidates.push(card);
    }

    // Exclude asks already closed locally (done/hidden or actively snoozed in Command Inbox,
    // unless a fresher re-asked episode should reopen a done card).
    const filedAs = new Map(openCandidates.map((card) => [card, options?.filedAs?.(card) ?? card.fingerprint]));
    const isLocallyClosedCandidate = (card: (typeof openCandidates)[number]): boolean => {
      const key = filedAs.get(card)!;
      const meta = options?.locallyClosedCardsByFingerprint?.get(key) ?? prunedClosed?.locallyClosedCardsByFingerprint.get(key);
      if (meta) {
        const inputAskMs = Date.parse(card.askCreatedAt);
        const existingAskMs = Date.parse(meta.askCreatedAt);
        const sameAskMessage = card.askMessageId === (meta.askMessageId ?? null);
        const sameBody = !meta.bodyHash || crypto.createHash('sha256').update(card.body).digest('hex') === meta.bodyHash;
        const hasNewPendingDraft =
          Boolean(card.metadata.draftId) &&
          draftIdsOf(card.metadata).some((id) => !options?.isDraftClosed?.(id)) &&
          Boolean(card.askMessageId) &&
          ((!sameAskMessage && Number.isFinite(inputAskMs) && Number.isFinite(existingAskMs) && inputAskMs > existingAskMs) ||
            (sameAskMessage && !sameBody));
        if (meta.isPruned) {
          if (meta.isReport && (!sameAskMessage || !sameBody)) return false;
          if (hasNewPendingDraft) return false;
        }
        if (meta.status === 'hidden' || meta.status === 'snoozed') return true;
        if (meta.resolutionNote === 'settled_in_t3') return false;
        const resolvedMs = meta.resolvedAt ? Date.parse(meta.resolvedAt) : NaN;
        // The same rule as in `upsertCard`: a later draft that still waits is an ask of its own.
        const isFreshEpisode =
          Number.isFinite(inputAskMs) &&
          (meta.resolutionNote === 'pr_closed' || (card.metadata.draftId && draftIdsOf(card.metadata).some((id) => !options?.isDraftClosed?.(id)))
            ? Boolean(card.askMessageId) &&
              card.askMessageId !== (meta.askMessageId ?? null) &&
              Number.isFinite(existingAskMs) &&
              inputAskMs > existingAskMs
            : Number.isFinite(resolvedMs) &&
              inputAskMs > resolvedMs &&
              (!Number.isFinite(existingAskMs) || inputAskMs > existingAskMs));
        return !isFreshEpisode;
      }
      return Boolean(options?.locallyClosedAskKeys?.has(key) || prunedClosed?.locallyClosedAskKeys.has(key));
    };

    const activeOpenCandidates = openCandidates.filter((card) => {
      if (!isLocallyClosedCandidate(card)) return true;
      // A later message can ask in passing what its closed or snoozed card does not show.
      if (asksInPassing(card)) cards.push(card);
      return false;
    });

    // The rules are read here only for what the thread's row says. What a rule hides is no wait of the person.
    const rules = options?.rules ? [...options.rules] : [];
    for (const card of activeOpenCandidates) {
      cards.push(card);
      if (rules.length > 0 && evaluateCardWithRules(card, rules).status === 'hidden') continue;
      for (const ask of card.items.length ? card.items.map((it) => it.ask) : [card.summary]) {
        if (!blockedOnMeSummary.includes(ask)) blockedOnMeSummary.push(ask);
      }
    }

    const hasActiveRun = th.has_active_run === 1;
    const childWorkers = hasActiveRun ? workersByParent.get(th.thread_id) ?? [] : [];
    const activeWorkers = childWorkers.filter(
      (w) => w.status === 'running' || w.status === 'starting' || w.status === 'queued'
    );
    const activeRun = activeRunsByThread.get(th.thread_id) ?? null;
    const queuedRunIds = liveRuns.queuedRunsByThread.get(th.thread_id) ?? [];
    const latestMsg = threadMsgs[threadMsgs.length - 1];
    threadVersions.set(
      th.thread_id,
      [
        th.updated_at,
        Number(th.msg_count),
        latestMsg?.message_id ?? '',
        latestMsg?.created_at ?? '',
        activeRun ? `${activeRun.runId}:${activeRun.status}` : '',
        queuedRunIds.slice().sort().join(','),
        filterMeta.metadataUnavailableThreads.has(th.thread_id) ? 'meta_unavailable' : '',
      ].join('|')
    );

    for (const w of activeWorkers) {
      runningSummary.push(w.title);
    }
    const effectiveHasActiveRun = Boolean(hasActiveRun || activeRun);
    if (activeRun && runningSummary.length === 0) {
      runningSummary.push(activeRun.status === 'starting' ? 'Turn starting' : 'Agent working');
    } else if (effectiveHasActiveRun && runningSummary.length === 0) {
      runningSummary.push('Background turn running');
    }
    for (const pr of openPrs) {
      waitingOnOthersSummary.push(
        `${pr.repository}#${pr.number}${pr.waitingOn ? ` (${pr.waitingOn})` : ''}`
      );
    }

    const hasFailedAsk = unresolvedAsks.some((u) => u.block.state === 'FAILED' && !u.read?.closed);
    const wsStatus: Workstream['status'] = hasFailedAsk
      ? 'failed'
      : blockedOnMeSummary.length > 0
        ? 'needs_you'
        : effectiveHasActiveRun
          ? 'running'
          : waitingOnOthersSummary.length > 0
            ? 'waiting_others'
            : 'idle';

    // Only now that the whole thread was read: these drafts close, with their cards.
    for (const id of evalResult.finishedDraftIds) finishedDraftIds.add(id);
    workstreams.push({
      id: `ws_${th.thread_id}`,
      workspace,
      title: th.title,
      threadId: th.thread_id,
      threadLink,
      status: wsStatus,
      hasActiveRun: effectiveHasActiveRun,
      activeProvider,
      activeModel,
      activeOptions,
      activeRun,
      lane,
      blockedOnMeCount: blockedOnMeSummary.length,
      waitingOnOthersCount: waitingOnOthersSummary.length,
      runningWorkersCount: activeWorkers.length,
      itemCount: Number(th.msg_count),
      compactionRisk: Number(th.msg_count) >= 2000,
      openPrs,
      blockedOnMeSummary,
      waitingOnOthersSummary,
      runningSummary,
      lastActivityAt: th.updated_at ?? new Date(0).toISOString(),
    });
  };

  /** What counts in a thread: all of one that the person opened or named, and in another what came once they had a word there. */
  const messagesOf = ({ thread_id: id, own_since: since }: RawThreadRow) => {
    const messages = msgsByThread.get(id) ?? [];
    return typeof since === 'string' && !config.flowThreads?.has(id) ? forThePerson(messages, since, answeredThreads.get(id)) : messages;
  };
  for (const [index, th] of activeThreads.entries()) {
    if (index > 0) await yieldToEventLoop();
    const id = th.thread_id;
    const before = { cards: cards.length, drafts: draftComms.length, replies: recoveredReplyIds.length, coverage: { ...coverage } };
    try {
      await readThread(th, messagesOf(th));
    } catch (error) {
      // Something in this thread cannot be read, which must not keep the others away. Nothing is said about its asks,
      // so their cards stay as they are, and its row shows what T3's list says.
      tellUnread(`thread ${id}`, error);
      cards.length = before.cards;
      draftComms.length = before.drafts;
      recoveredReplyIds.length = before.replies;
      Object.assign(coverage, before.coverage, { threadsUnread: (coverage.threadsUnread ?? 0) + 1 });
      for (const found of [
        threadEvalInputsByThread, latestHumanReplyByThread, latestHumanMessageByThread, latestAuthConfirmByThread, latestDoneAtByThread,
        latestProgressAfterReplyByThread,
      ]) found.delete(id);
      scannedIds.delete(id);
      readWhole.delete(id);
      await readThread(th, []).catch(() => {});
    }
  }

  coverage.incomplete =
    filterMeta.metadataUnavailable ||
    coverage.threadsOmitted > 0 ||
    coverage.messageWindowsTruncated > 0 ||
    draftsUnread > 0 ||
    Boolean(coverage.threadsUnread);
  return {
    cards,
    workstreams,
    projects,
    projectsOk: !projectsRes.error,
    draftComms,
    providerRuns24h,
    activeRunsByThread,
    threadVersions,
    latestHumanReplyByThread,
    latestHumanMessageByThread,
    latestAuthConfirmByThread,
    latestProgressAfterReplyByThread,
    latestDoneAtByThread,
    finishedDraftIds,
    threadEvalInputsByThread,
    recoveredReplyIds,
    readWhole,
    metadataUnavailable: filterMeta.metadataUnavailable,
    coverage, pullRequestsByThread, t3Error: null,
  };
}
