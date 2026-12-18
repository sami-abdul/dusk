import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { isValidProjectId, isValidThreadId } from '../actions/t3-dispatch.js';
import { classifyWorkspace, isExcludedThreadTitle, isMetaThreadTitle } from '../config.js';
import { normalizeCommsChannel } from '../db.js';
import type {
  CardKind,
  CommsItem,
  InboxCard,
  NeedsOperatorItem,
  OpenPullRequest,
  Priority,
  RuntimeConfig,
  T3Project,
  ThreadMessageItem,
  Workstream,
} from '../types.js';

const execFileAsync = promisify(execFile);

export interface ParsedClosingBlock {
  state: 'NEEDS YOU' | 'DONE' | 'RUNNING' | 'FAILED';
  items: NeedsOperatorItem[];
  hadExplicitAskLine: boolean;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const PKT_OFFSET_MS = 5 * 3600 * 1000;

function pktWallToUtcIso(year: number, month0: number, day: number, hour: number, minute: number): string | null {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || day < 1 || day > 31) return null;
  const utcMs = Date.UTC(year, month0, day, hour, minute, 0, 0) - PKT_OFFSET_MS;
  if (!Number.isFinite(utcMs)) return null;
  return new Date(utcMs).toISOString();
}

export function extractDeadlineLabel(text: string): string | null {
  if (!text) return null;
  const m = text.match(
    /\b((?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?(?:'s)?\s+)?(?:\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+)?\d{1,2}:\d{2}\s*PKT|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?(?:'s)?\s+\d{1,2}:\d{2}|(?:due|by|before)\s+(?:today|tomorrow|\d{4}-\d{2}-\d{2})|\d{4}-\d{2}-\d{2})\b/i
  );
  return m ? m[1].trim() : null;
}

export function parseDeadlineToIso(
  text: string | null | undefined,
  anchorIso?: string
): string | null {
  if (!text || !text.trim()) return null;
  const anchorMs = anchorIso && Number.isFinite(Date.parse(anchorIso)) ? Date.parse(anchorIso) : Date.now();
  const anchorPkt = new Date(anchorMs + PKT_OFFSET_MS);
  const aYear = anchorPkt.getUTCFullYear();
  const aMonth = anchorPkt.getUTCMonth();
  const aDay = anchorPkt.getUTCDate();
  const aDow = anchorPkt.getUTCDay();

  // 1. Explicit ISO date YYYY-MM-DD with optional HH:MM
  const isoMatch = text.match(/\b(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(\d{1,2}):(\d{2})(?:\s*PKT)?)?\b/i);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const mo = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    const h = isoMatch[4] !== undefined ? Number(isoMatch[4]) : 23;
    const mi = isoMatch[5] !== undefined ? Number(isoMatch[5]) : 59;
    return pktWallToUtcIso(y, mo, d, h, mi);
  }

  // 2. Explicit Day + Month (+ optional Year + optional HH:MM PKT)
  const dmMatch = text.match(
    /\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+(\d{4}))?(?:[,\s]+(?:at\s+)?(\d{1,2}):(\d{2})(?:\s*PKT)?)?\b/i
  );
  if (dmMatch) {
    const day = Number(dmMatch[1]);
    const month0 = MONTH_INDEX[dmMatch[2].toLowerCase()];
    let year = dmMatch[3] ? Number(dmMatch[3]) : aYear;
    const hour = dmMatch[4] !== undefined ? Number(dmMatch[4]) : 23;
    const minute = dmMatch[5] !== undefined ? Number(dmMatch[5]) : 59;
    if (month0 !== undefined) {
      let candidate = pktWallToUtcIso(year, month0, day, hour, minute);
      if (candidate && !dmMatch[3] && Date.parse(candidate) < anchorMs - 180 * 24 * 3600 * 1000) {
        year += 1;
        candidate = pktWallToUtcIso(year, month0, day, hour, minute);
      }
      return candidate;
    }
  }

  // 3. Weekday + optional HH:MM (e.g. "Saturday's 11:00 PKT", "Mon 09:30 PKT", "by Friday")
  const dowMatch = text.match(
    /\b(Sun(?:day)?|Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?)(?:'s)?(?:\s+(?:at\s+)?(\d{1,2}):(\d{2})(?:\s*PKT)?)?\b/i
  );
  if (dowMatch && (dowMatch[2] !== undefined || /\b(?:by|before|on|until|due)\s+/i.test(text))) {
    const targetDow = WEEKDAY_INDEX[dowMatch[1].toLowerCase()];
    if (targetDow !== undefined) {
      const hour = dowMatch[2] !== undefined ? Number(dowMatch[2]) : 18;
      const minute = dowMatch[3] !== undefined ? Number(dowMatch[3]) : 0;
      let deltaDays = (targetDow - aDow + 7) % 7;
      let iso = pktWallToUtcIso(aYear, aMonth, aDay + deltaDays, hour, minute);
      if (iso && deltaDays === 0 && Date.parse(iso) < anchorMs - 30 * 60_000) {
        deltaDays = 7;
        iso = pktWallToUtcIso(aYear, aMonth, aDay + deltaDays, hour, minute);
      }
      return iso;
    }
  }

  // 4. Tomorrow / Today with optional HH:MM
  const relDayMatch = text.match(/\b(today|tomorrow)(?:\s+(?:at|by|before)?\s*(\d{1,2}):(\d{2})(?:\s*PKT)?)?\b/i);
  if (relDayMatch && (relDayMatch[2] !== undefined || /\b(?:due|by|before|until)\s+(?:today|tomorrow)\b/i.test(text))) {
    const offsetDays = relDayMatch[1].toLowerCase() === 'tomorrow' ? 1 : 0;
    const hour = relDayMatch[2] !== undefined ? Number(relDayMatch[2]) : 23;
    const minute = relDayMatch[3] !== undefined ? Number(relDayMatch[3]) : 59;
    return pktWallToUtcIso(aYear, aMonth, aDay + offsetDays, hour, minute);
  }

  // 5. Bare HH:MM PKT
  const timeMatch = text.match(/\b(\d{1,2}):(\d{2})\s*PKT\b/i);
  if (timeMatch) {
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    let iso = pktWallToUtcIso(aYear, aMonth, aDay, hour, minute);
    if (iso && Date.parse(iso) < anchorMs - 30 * 60_000) {
      iso = pktWallToUtcIso(aYear, aMonth, aDay + 1, hour, minute);
    }
    return iso;
  }

  return null;
}

function classifyDefaultAction(rawDef: string | null | undefined): {
  hasDefault: boolean;
  defaultAction: string;
  reversible: boolean;
} {
  const defText = (rawDef ?? '').trim();
  const lowerDef = defText.toLowerCase();
  if (
    !defText ||
    /^(?:none(?:\s+needed|\s+proposed)?|n\/a|no\s+default)\.?$/i.test(lowerDef)
  ) {
    return { hasDefault: false, defaultAction: '', reversible: false };
  }
  // Explicit "wait" / "hold" / "do nothing" means the agent will not act autonomously
  if (/^(?:wait|hold|pause|do\s+nothing)\.?$/i.test(lowerDef)) {
    return { hasDefault: false, defaultAction: '', reversible: false };
  }
  if (/^(?:wait\b|hold\b|pause\b|stop\b|do\s+nothing\b|none\b)/i.test(lowerDef)) {
    return { hasDefault: false, defaultAction: defText, reversible: false };
  }
  const nonReversibleRe =
    /^(send\b|email\b|whatsapp\b|message\b|reply\s+to\b|ask\s+\w+\b|ping\s+\w+\b|text\s+\w+\b|contact\s+\w+\b)|cannot be undone|waits on you|wait until|until confirmed|until approved|before sending|never send|require[sd]? (your )?(approval|confirm|sign-?in|login)|\b(?:send|email|whatsapp|missive|text|message|ask|ping|contact|reach\s+out)\b.*\b(?:client|customer|contact|partner|external|whatsapp|email|missive|her|him|them)\b/i;
  return {
    hasDefault: true,
    defaultAction: defText,
    reversible: !nonReversibleRe.test(lowerDef),
  };
}

function splitInlineNumbered(text: string): string[] | null {
  const trimmed = text.trim();
  const matches = [...trimmed.matchAll(/(?:^|[;\s])(?:\((\d{1,2})\)|(\d{1,2})\))\s+/g)];
  if (matches.length < 2) return null;
  // Require sequential 1, 2, ...
  for (let i = 0; i < matches.length; i++) {
    const num = Number(matches[i][1] ?? matches[i][2]);
    if (num !== i + 1) return null;
  }
  const parts: string[] = [];
  for (let i = 0; i < matches.length; i++) {
    const start = (matches[i].index ?? 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? trimmed.length) : trimmed.length;
    const seg = trimmed.slice(start, end).replace(/[;\s]+$/, '').trim();
    if (seg) parts.push(seg);
  }
  return parts.length >= 2 ? parts : null;
}

function extractBodyNumberedDecisions(
  bodyBeforeClosing: string,
  closingSummaryAsk: string | null,
  closingDeadlinePkt: string | null,
  closingDeadlineAt: string | null,
  anchorIso?: string
): NeedsOperatorItem[] | null {
  // Scan the last ~6000 chars before NEEDS YOU for numbered decision sections (1. ..., 2. ...)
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
    const numMatch = rawLine.match(/^\s*(\d{1,2})\.\s+(.+)$/);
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

  const referencesNumberedItems = Boolean(
    closingSummaryAsk &&
      /\b(?:items?\s+\d|#\d|\d\s*(?:and|&|[-–])\s*\d|above|numbered|each\s+(?:item|decision|option))\b/i.test(
        closingSummaryAsk
      )
  );

  // Pick the last contiguous numbered run with >= 2 items that either has explicit Default lines
  // OR is explicitly referenced by the closing summary ask
  for (let r = runs.length - 1; r >= 0; r--) {
    const run = runs[r];
    if (run.length < 2 || run.length > 12) continue;

    let explicitDefaultCount = 0;
    const parsed: NeedsOperatorItem[] = [];

    for (const blk of run) {
      const boldLead = blk.headingLine.match(/^\*\*(.+?)\*\*\s*[:—–-]?\s*(.*)$/);
      const askRaw = boldLead
        ? boldLead[1].replace(/:$/, '').trim()
        : blk.headingLine.replace(/^\*\*|\*\*$/g, '').trim();
      const firstContext = boldLead ? boldLead[2].trim() : '';

      let rawDefault: string | null = null;
      const ctxParts: string[] = [];
      if (firstContext) ctxParts.push(firstContext);

      for (const subLine of blk.bodyLines) {
        const trimmedSub = subLine.trim();
        if (!trimmedSub) continue;
        const defLineMatch = trimmedSub.match(
          /^(?:[-*]\s+)?(?:\*\*)?(?:Proposed\s+)?Default(?:\s+action)?(?:\*\*)?\s*:?\s*(?:\*\*)?\s*(.+)$/i
        );
        if (defLineMatch && rawDefault === null) {
          rawDefault = defLineMatch[1].replace(/^\*+|\*+$/g, '').trim();
          explicitDefaultCount++;
          continue;
        }
        ctxParts.push(trimmedSub);
      }

      if (!askRaw || isNoOpAsk(askRaw)) continue;
      const defInfo = classifyDefaultAction(rawDefault);
      const itemDeadlinePkt =
        extractDeadlineLabel(`${askRaw} ${defInfo.defaultAction} ${ctxParts.join(' ')}`) ??
        (defInfo.hasDefault ? closingDeadlinePkt : null);
      const itemDeadlineAt =
        parseDeadlineToIso(
          itemDeadlinePkt ?? `${askRaw} ${defInfo.defaultAction}`,
          anchorIso
        ) ?? (defInfo.hasDefault ? closingDeadlineAt : null);

      parsed.push({
        ask: askRaw.slice(0, 260),
        context: ctxParts.length > 0 ? ctxParts.join('\n').slice(0, 500) : null,
        defaultAction: defInfo.defaultAction,
        hasDefault: defInfo.hasDefault,
        reversible: defInfo.reversible,
        deadlinePkt: itemDeadlinePkt,
        deadlineAt: itemDeadlineAt,
      });
    }

    if (parsed.length >= 2 && (explicitDefaultCount >= 1 || referencesNumberedItems)) {
      return parsed;
    }
  }

  return null;
}

export function isNoOpAsk(ask: string): boolean {
  const trimmed = ask.trim();
  if (!trimmed) return true;
  // Require a clause boundary (end of string or punctuation) right after the no-op phrase
  // so real asks like "None of the migrations applied; pick rollback" or "Nothing builds..." are never dropped.
  const noOpLeadRe =
    /^(?:none(?:\s+(?:right\s+now|for\s+now|yet|pending|needed|required|on\s+your\s+side|from\s+you))?|nothing(?:\s+(?:right\s+now|now|for\s+now|yet|pending|needed|required|to\s+do|on\s+your\s+side|from\s+you))?|no\s+(?:operator\s+)?action(?:\s+(?:needed|required))?(?:\s+(?:right\s+now|for\s+now|yet))?|n\/a)(?:$|\s*[.,;:—–\-(/])/i;
  const leadMatch = trimmed.match(noOpLeadRe);
  if (!leadMatch) return false;

  const remainder = trimmed.slice(leadMatch[0].length).trim();
  if (!remainder) return true;

  // Never treat a trailing contrast, command, URL, or concrete operator action as a no-op
  if (/`[^`]+`|https?:\/\//i.test(remainder)) return false;
  if (/\b(?:but|except|however|unless|if|until|only)\b/i.test(remainder)) return false;
  if (
    /\b(?:confirm|approve|override|reply|decide|choose|pick|select|press\s+\w+|run|login|log\s+in|sign\s+in|grant|auth(?:orize|enticate)?|reauth|oauth|sso|token|credential|send|review|merge|deploy|restart|fix|share|provide|upload|click|accept|enable|disable|rotate|revoke)\b/i.test(
      remainder
    )
  ) {
    return false;
  }
  return true;
}

export function hashReplyText(text: string): string {
  return crypto.createHash('sha1').update(text.trim().replace(/\s+/g, ' ')).digest('hex').slice(0, 20);
}

function stripFencedCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '');
}

export function parseClosingBlock(text: string, anchorIso?: string): ParsedClosingBlock | null {
  if (!text) return null;
  const cleaned = stripFencedCodeBlocks(text);
  const tailOffset = Math.max(0, cleaned.length - 3500);
  const tail = cleaned.slice(tailOffset);
  const lines = tail.split(/\r?\n/).map((l) => l.trim());
  let stateIdx = -1;
  let state: ParsedClosingBlock['state'] | null = null;

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line === 'NEEDS YOU' || line === 'DONE' || line === 'RUNNING' || line === 'FAILED') {
      stateIdx = i;
      state = line;
      break;
    }
  }
  if (!state || stateIdx === -1) return null;

  const items: NeedsOperatorItem[] = [];
  let currentAsk: string | null = null;
  let hadExplicitAskLine = false;

  const pushAskWithDefault = (ask: string, rawDef: string | null) => {
    const defInfo = classifyDefaultAction(rawDef);
    const deadlinePkt = extractDeadlineLabel(`${defInfo.defaultAction} ${ask}`);
    const deadlineAt = parseDeadlineToIso(deadlinePkt ?? `${defInfo.defaultAction} ${ask}`, anchorIso);
    items.push({
      ask,
      defaultAction: defInfo.defaultAction,
      hasDefault: defInfo.hasDefault,
      reversible: defInfo.reversible,
      deadlinePkt,
      deadlineAt,
    });
  };

  for (let i = stateIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const askMatch = line.match(/^Needs operator:\s*(.+)$/i);
    if (askMatch) {
      hadExplicitAskLine = true;
      if (currentAsk && !isNoOpAsk(currentAsk)) {
        pushAskWithDefault(currentAsk, null);
      }
      currentAsk = askMatch[1].trim();
      continue;
    }
    const defMatch = line.match(/^Default:\s*(.+)$/i);
    if (defMatch) {
      const defText = defMatch[1].trim();
      if (currentAsk && !isNoOpAsk(currentAsk)) {
        pushAskWithDefault(currentAsk, defText);
        currentAsk = null;
      } else if (currentAsk) {
        currentAsk = null;
      }
    }
  }
  if (currentAsk && !isNoOpAsk(currentAsk)) {
    pushAskWithDefault(currentAsk, null);
  }

  // Upgrade single-summary closing block into granular per-decision items when body or inline text enumerates them
  if (state === 'NEEDS YOU' && items.length <= 1 && !(hadExplicitAskLine && items.length === 0)) {
    const closingAsk = items[0]?.ask ?? null;
    const closingDef = items[0]?.defaultAction ?? '';
    const closingDeadlinePkt = items[0]?.deadlinePkt ?? null;
    const closingDeadlineAt = items[0]?.deadlineAt ?? null;

    // 1. Check inline numbered asks like "(1) ...; (2) ..."
    if (closingAsk) {
      const inlineAsks = splitInlineNumbered(closingAsk);
      if (inlineAsks && inlineAsks.length >= 2) {
        const inlineDefs = closingDef ? splitInlineNumbered(closingDef) : null;
        const expanded: NeedsOperatorItem[] = [];
        for (let i = 0; i < inlineAsks.length; i++) {
          const subAsk = inlineAsks[i];
          if (isNoOpAsk(subAsk)) continue;
          const subRawDef = inlineDefs ? (inlineDefs[i] ?? null) : null;
          const defInfo = classifyDefaultAction(subRawDef);
          const dlPkt = extractDeadlineLabel(`${defInfo.defaultAction} ${subAsk}`) ?? closingDeadlinePkt;
          const dlIso = parseDeadlineToIso(dlPkt ?? `${defInfo.defaultAction} ${subAsk}`, anchorIso) ?? closingDeadlineAt;
          expanded.push({
            ask: subAsk,
            defaultAction: defInfo.defaultAction,
            hasDefault: defInfo.hasDefault,
            reversible: defInfo.reversible,
            deadlinePkt: dlPkt,
            deadlineAt: dlIso,
          });
        }
        if (expanded.length >= 2) {
          return { state, items: expanded, hadExplicitAskLine };
        }
      }
    }

    // 2. Check numbered decision blocks in the message body before the closing block
    const beforeLines = tail.split(/\r?\n/).slice(0, stateIdx).join('\n');
    const bodyBeforeClosing = cleaned.slice(0, tailOffset) + beforeLines;
    const bodyDecisions = extractBodyNumberedDecisions(
      bodyBeforeClosing,
      closingAsk,
      closingDeadlinePkt,
      closingDeadlineAt,
      anchorIso
    );
    if (bodyDecisions && bodyDecisions.length >= 2) {
      return { state, items: bodyDecisions, hadExplicitAskLine };
    }
  }

  return { state, items, hadExplicitAskLine };
}

export function extractDraftBlocks(text: string): {
  contact: string;
  channel: string;
  body: string;
}[] {
  const results: { contact: string; channel: string; body: string }[] = [];
  const regex =
    /\*\*Draft for ([^,\n*]+),\s*([^*\n]+)\*\*\s*\n+([\s\S]*?)(?=\n(?:Used:|Assumed:|NEEDS YOU|DONE|\*\*Draft for)|$)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const body = m[3].trim();
    if (body.length > 5) {
      results.push({
        contact: m[1].trim(),
        channel: m[2].trim(),
        body,
      });
    }
  }
  return results;
}

export function inferCardKindAndPriority(
  state: 'NEEDS YOU' | 'FAILED',
  askText: string,
  hasDraft: boolean
): { kind: CardKind; priority: Priority } {
  const low = askText.toLowerCase();
  if (state === 'FAILED') {
    return { kind: 'failed_run', priority: 'high' };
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
    /\b(?:send|reply|message|ask|ping|text|contact|notify|tell|update|confirm|check\s+with|reach\s+out|follow\s+up)\b[^.\n]{0,60}\bon\s+(?:whatsapp|missive|email|gmail|zoho)\b/.test(
      low
    ) ||
    (!isInternalCodeReply && /\breply\s+to\s+[a-z0-9@._-]{2,}\b/.test(low)) ||
    /\b(?:approve\s+(?:a\s+|the\s+|this\s+)?draft|review\s+and\s+send|confirm\s+sending|ready\s+to\s+send|ok\s+to\s+send)\b/.test(
      low
    )
  ) {
    return { kind: 'outbound_draft', priority: 'high' };
  }
  if (
    /\b(sign ?in|login|grant|sso|aws|oauth|token|credential|api key|revoke|reauth|search console|2fa|otp)\b/.test(
      low
    )
  ) {
    return { kind: 'auth_grant', priority: 'urgent' };
  }
  if (/\b(pr\b|pull request|merge|in review|manual check|staging|deploy)\b/.test(low)) {
    return { kind: 'pr_review', priority: 'high' };
  }
  if (/\b(urgent|asap|overdue|blocked|outage|incident|revoke|expir(?:es|ing|ed))\b/.test(low)) {
    return { kind: 'decision', priority: 'urgent' };
  }
  return { kind: 'decision', priority: 'normal' };
}

export function fingerprintAsk(threadId: string, kind: string, keyText: string): string {
  const norm = keyText.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 140);
  return crypto.createHash('sha1').update(`${threadId}|${kind}|${norm}`).digest('hex').slice(0, 20);
}

function buildSqlExclusionClauses(config: RuntimeConfig, columnExpr: string): string {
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

async function runT3Sql<T>(
  config: RuntimeConfig,
  query: string
): Promise<{ rows: T[]; error: string | null }> {
  try {
    const { stdout } = await execFileAsync(
      config.t3HistoryBin,
      ['sql', '--json', '--max-rows', '400', '--timeout', '15', query],
      { maxBuffer: 12 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout);
    return { rows: Array.isArray(parsed) ? (parsed as T[]) : [], error: null };
  } catch (err: unknown) {
    const e = err as { code?: number; stderr?: string; stdout?: string; message?: string };
    const stderr = (e.stderr ?? '').trim();
    const stdout = (e.stdout ?? '').trim();
    // t3-history sql exits with code 1 and empty stderr when a valid SELECT returns 0 rows
    if (e.code === 1 && !stderr && (!stdout || stdout === '[]')) {
      return { rows: [], error: null };
    }
    const msg = stderr || e.message || 't3-history sql failed';
    console.warn('[t3-collector] t3-history sql failed:', msg);
    return { rows: [], error: msg };
  }
}

export async function isThreadExcludedById(
  config: RuntimeConfig,
  threadId: string
): Promise<boolean> {
  if (!isValidThreadId(threadId)) return true;
  if (config.excludeThreadTitlePatterns.length === 0) return false;
  const escaped = threadId.replace(/'/g, "''");
  const res = await runT3Sql<{ title: string }>(
    config,
    `SELECT title FROM orchestration_v2_projection_threads WHERE thread_id = '${escaped}' LIMIT 1`
  );
  // Fail closed when exclusion policy cannot be verified
  if (res.error) return true;
  if (res.rows.length === 0) return false;
  return isExcludedThreadTitle(config, res.rows[0].title ?? '');
}

interface RawThreadRow {
  thread_id: string;
  project_id: string;
  title: string;
  provider_instance_id: string | null;
  default_provider: string;
  updated_at: string;
  payload_json: string;
  msg_count: number;
}

interface RawMsgRow {
  message_id: string;
  thread_id: string;
  role: string;
  created_by: string | null;
  created_at: string;
  text: string | null;
}

interface RawWorkerRow {
  parent_id: string;
  title: string;
  status: string;
  updated_at: string;
}

export async function lookupActiveT3Project(
  config: RuntimeConfig,
  projectId: string
): Promise<{ exists: boolean; excluded: boolean; title: string | null }> {
  if (!isValidProjectId(projectId)) {
    return { exists: false, excluded: true, title: null };
  }
  const escaped = projectId.replace(/'/g, "''");
  const res = await runT3Sql<{ project_id: string; title: string }>(
    config,
    `SELECT project_id, title FROM projection_projects WHERE project_id = '${escaped}' AND deleted_at IS NULL AND archived_at IS NULL LIMIT 1`
  );
  // Fail closed if T3 SQL cannot be read
  if (res.error) return { exists: false, excluded: true, title: null };
  if (res.rows.length === 0) return { exists: false, excluded: false, title: null };
  const title = res.rows[0].title ?? '';
  return {
    exists: true,
    excluded: isExcludedThreadTitle(config, title),
    title,
  };
}

export function isValidMessageId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/.test(id);
}

interface RawTimelineMsgRow extends RawMsgRow {
  is_truncated?: number;
}

export async function getThreadTimelineMessages(
  config: RuntimeConfig,
  threadId: string,
  limit = 20,
  beforeIso?: string
): Promise<ThreadMessageItem[] | null> {
  if (!isValidThreadId(threadId)) return null;
  const safeLimit = Math.max(1, Math.min(40, Math.floor(limit)));
  const escaped = threadId.replace(/'/g, "''");
  const beforeClause =
    beforeIso && Number.isFinite(Date.parse(beforeIso))
      ? `AND created_at < '${beforeIso.replace(/'/g, "''")}'`
      : '';
  const res = await runT3Sql<RawTimelineMsgRow>(
    config,
    `SELECT
      message_id,
      thread_id,
      role,
      json_extract(payload_json, '$.createdBy') AS created_by,
      created_at,
      CASE
        WHEN length(COALESCE(json_extract(payload_json, '$.text'), '')) > 24000 THEN 1
        ELSE 0
      END AS is_truncated,
      CASE
        WHEN length(COALESCE(json_extract(payload_json, '$.text'), '')) > 24000
        THEN substr(json_extract(payload_json, '$.text'), 1, 10000) || char(10) || '...[truncated]...' || char(10) || substr(json_extract(payload_json, '$.text'), -13500)
        ELSE COALESCE(json_extract(payload_json, '$.text'), '')
      END AS text
    FROM orchestration_v2_projection_messages
    WHERE thread_id = '${escaped}'
      AND COALESCE(TRIM(json_extract(payload_json, '$.text')), '') != ''
      ${beforeClause}
    ORDER BY created_at DESC
    LIMIT ${safeLimit}`
  );
  if (res.error) return null;
  return res.rows
    .slice()
    .reverse()
    .map((m) => ({
      id: m.message_id,
      role: m.role === 'user' || m.role === 'assistant' ? m.role : 'system',
      createdBy: m.created_by,
      createdAt: m.created_at,
      text: (m.text ?? '').trim(),
      truncated: Boolean(m.is_truncated),
    }));
}

export async function getThreadSingleMessage(
  config: RuntimeConfig,
  threadId: string,
  messageId: string
): Promise<ThreadMessageItem | null> {
  if (!isValidThreadId(threadId) || !isValidMessageId(messageId)) return null;
  const escThread = threadId.replace(/'/g, "''");
  const escMsg = messageId.replace(/'/g, "''");
  const res = await runT3Sql<RawMsgRow>(
    config,
    `SELECT
      message_id,
      thread_id,
      role,
      json_extract(payload_json, '$.createdBy') AS created_by,
      created_at,
      substr(COALESCE(json_extract(payload_json, '$.text'), ''), 1, 500000) AS text
    FROM orchestration_v2_projection_messages
    WHERE thread_id = '${escThread}'
      AND message_id = '${escMsg}'
    LIMIT 1`
  );
  if (res.error || res.rows.length === 0) return null;
  const m = res.rows[0];
  return {
    id: m.message_id,
    role: m.role === 'user' || m.role === 'assistant' ? m.role : 'system',
    createdBy: m.created_by,
    createdAt: m.created_at,
    text: (m.text ?? '').trim(),
    truncated: false,
  };
}

export interface T3CollectionResult {
  cards: Omit<InboxCard, 'id' | 'updatedAt'>[];
  workstreams: Workstream[];
  projects: T3Project[];
  projectsOk: boolean;
  draftComms: CommsItem[];
  providerRuns24h: Map<string, { runs: number; failed: number }>;
  latestHumanReplyByThread: Map<string, string>;
  latestDoneAtByThread: Map<string, string>;
  activeUserThreadIds: Set<string>;
  userThreadFilterOk: boolean;
  t3Error: string | null;
}

export interface DispatchedReplyRecord {
  messageHash: string;
  messageId: string | null;
  createdAtMs: number;
}

export type DispatchedRepliesByThread = Map<string, DispatchedReplyRecord[]>;

const DISPATCH_MATCH_BACKWARD_MS = 15_000;
const DISPATCH_MATCH_FORWARD_MS = 10 * 60_000;
const THREAD_MSG_WINDOW_SIZE = 30;

export function findDispatchedMessageIndices(
  messages: { message_id: string; role: string; created_by: string | null; created_at: string; text: string | null }[],
  dispatched: DispatchedReplyRecord[] | undefined
): Set<number> {
  const matched = new Set<number>();
  if (!dispatched || dispatched.length === 0) return matched;

  const remaining = dispatched
    .slice()
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  // Pass 1: exact message_id matching (unconditional, handles arbitrarily delayed turns)
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'user' || m.created_by !== 'user') continue;
    const idIdx = remaining.findIndex((r) => r.messageId !== null && r.messageId === m.message_id);
    if (idIdx !== -1) {
      matched.add(i);
      remaining.splice(idIdx, 1);
    }
  }

  // If the fetched window is full (>=30 rows), any dispatch older than the earliest message in the window
  // already scrolled off; skip it in Pass 2 so a later direct T3 message with identical text is never swallowed.
  const earliestWindowMs =
    messages.length >= THREAD_MSG_WINDOW_SIZE ? Date.parse(messages[0]?.created_at ?? '') : NaN;

  // Pass 2: chronological 1-to-1 hash + time-window matching [-15s, +10m]
  // Chronological order ensures an inbox echo consumes its dispatch before any later direct human reply with the same text.
  for (let i = 0; i < messages.length; i++) {
    if (matched.has(i)) continue;
    const m = messages[i];
    if (m.role !== 'user' || m.created_by !== 'user') continue;
    const msgMs = Date.parse(m.created_at);
    if (!Number.isFinite(msgMs)) continue;
    const hash = hashReplyText(m.text ?? '');
    const idx = remaining.findIndex((r) => {
      if (r.messageHash !== hash) return false;
      if (Number.isFinite(earliestWindowMs) && earliestWindowMs > r.createdAtMs + 2 * 60_000) {
        return false;
      }
      return (
        msgMs >= r.createdAtMs - DISPATCH_MATCH_BACKWARD_MS &&
        msgMs <= r.createdAtMs + DISPATCH_MATCH_FORWARD_MS
      );
    });
    if (idx !== -1) {
      matched.add(i);
      remaining.splice(idx, 1);
    }
  }

  return matched;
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

export async function collectFromT3(
  config: RuntimeConfig,
  dispatchedRepliesByThread: DispatchedRepliesByThread = new Map()
): Promise<T3CollectionResult> {
  const since14d = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
  const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const titleExclSql = buildSqlExclusionClauses(config, 't.title');
  const parentTitleExclSql = buildSqlExclusionClauses(config, 'pt.title');

  // 1. Active operator-opened root threads from last 14 days (never agent-opened or scheduled project threads)
  const threadsRes = await runT3Sql<RawThreadRow>(
    config,
    `SELECT
      t.thread_id,
      t.project_id,
      t.title,
      t.provider_instance_id,
      t.default_provider,
      t.updated_at,
      t.payload_json,
      (SELECT COUNT(*) FROM orchestration_v2_projection_messages m WHERE m.thread_id = t.thread_id) AS msg_count
    FROM orchestration_v2_projection_threads t
    WHERE t.deleted_at IS NULL
      AND t.archived_at IS NULL
      AND json_extract(t.payload_json, '$.createdBy') = 'user'
      AND json_extract(t.payload_json, '$.parentThreadId') IS NULL
      AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
      AND t.thread_id NOT LIKE 'thread:project:%'
      AND t.thread_id NOT LIKE 'thread:delegated-task:%'
      AND t.thread_id NOT LIKE 'thread:subagent:%'
      AND t.updated_at >= '${since14d}'
      ${titleExclSql}
    ORDER BY t.updated_at DESC
    LIMIT 100`
  );

  if (threadsRes.error) {
    return {
      cards: [],
      workstreams: [],
      projects: [],
      projectsOk: false,
      draftComms: [],
      providerRuns24h: new Map(),
      latestHumanReplyByThread: new Map(),
      latestDoneAtByThread: new Map(),
      activeUserThreadIds: new Set(),
      userThreadFilterOk: false,
      t3Error: threadsRes.error,
    };
  }

  // 1a. Complete set of non-archived operator-opened root thread IDs (for safely pruning legacy non-user cards)
  const allUserIdsRes = await runT3Sql<{ thread_id: string; title: string }>(
    config,
    `SELECT t.thread_id, t.title
    FROM orchestration_v2_projection_threads t
    WHERE t.deleted_at IS NULL
      AND t.archived_at IS NULL
      AND json_extract(t.payload_json, '$.createdBy') = 'user'
      AND json_extract(t.payload_json, '$.parentThreadId') IS NULL
      AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
      AND t.thread_id NOT LIKE 'thread:project:%'
      AND t.thread_id NOT LIKE 'thread:delegated-task:%'
      AND t.thread_id NOT LIKE 'thread:subagent:%'
      ${titleExclSql}
    LIMIT 400`
  );
  const activeUserThreadIds = new Set<string>();
  const userThreadFilterOk = !allUserIdsRes.error && allUserIdsRes.rows.length < 400;
  if (!allUserIdsRes.error) {
    for (const r of allUserIdsRes.rows) {
      if (!isExcludedThreadTitle(config, r.title) && !isMetaThreadTitle(config, r.title)) {
        activeUserThreadIds.add(r.thread_id);
      }
    }
  }

  // 1b. Active non-excluded T3 projects for direct New Workstream launch
  const projectTitleExclSql = buildSqlExclusionClauses(config, 'p.title');
  const projectsRes = await runT3Sql<{
    project_id: string;
    title: string;
    default_model_selection_json: string | null;
  }>(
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
    LIMIT 100`
  );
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

  const activeThreads = threadsRes.rows.filter((t) => {
    if (isExcludedThreadTitle(config, t.title)) return false;
    if (isMetaThreadTitle(config, t.title)) return false;
    if (t.thread_id.startsWith('thread:project:')) return false;
    try {
      const payload = JSON.parse(t.payload_json) as Record<string, unknown>;
      if (payload.createdBy !== 'user') return false;
      const lineage = payload.lineage as Record<string, unknown> | undefined;
      if (payload.parentThreadId || lineage?.parentThreadId) return false;
    } catch {
      return false;
    }
    return true;
  });

  // 2. Fetch recent subagent workers (last 24h) from subagents projection
  const workersRes = await runT3Sql<RawWorkerRow>(
    config,
    `SELECT
      s.thread_id AS parent_id,
      COALESCE(json_extract(s.payload_json, '$.title'), s.subagent_id) AS title,
      COALESCE(s.status, 'idle') AS status,
      s.updated_at
    FROM orchestration_v2_projection_subagents s
    JOIN orchestration_v2_projection_threads pt ON pt.thread_id = s.thread_id
    WHERE s.updated_at >= '${since24h}'
      ${parentTitleExclSql}
    ORDER BY s.updated_at DESC
    LIMIT 200`
  );

  const workersByParent = new Map<string, RawWorkerRow[]>();
  for (const w of workersRes.rows) {
    if (!w.parent_id) continue;
    const arr = workersByParent.get(w.parent_id) ?? [];
    arr.push(w);
    workersByParent.set(w.parent_id, arr);
  }

  // 3. Provider run counts in last 24h
  const runsRes = await runT3Sql<{ acct: string; runs: number; failed: number }>(
    config,
    `SELECT
      COALESCE(provider_instance_id, provider) AS acct,
      COUNT(*) AS runs,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
    FROM orchestration_v2_projection_runs
    WHERE requested_at >= '${since24h}'
    GROUP BY 1`
  );
  const providerRuns24h = new Map<string, { runs: number; failed: number }>();
  for (const r of runsRes.rows) {
    providerRuns24h.set(r.acct, { runs: Number(r.runs), failed: Number(r.failed) });
  }

  // 4. For the top 40 most active user-opened threads, inspect recent messages (head+tail preserved so closing blocks are never truncated)
  const topThreads = activeThreads.slice(0, 40).filter((t) => isValidThreadId(t.thread_id));
  const cards: Omit<InboxCard, 'id' | 'updatedAt'>[] = [];
  const workstreams: Workstream[] = [];
  const draftComms: CommsItem[] = [];
  const latestHumanReplyByThread = new Map<string, string>();
  const latestDoneAtByThread = new Map<string, string>();

  if (topThreads.length === 0) {
    return {
      cards,
      workstreams,
      projects,
      projectsOk: !projectsRes.error,
      draftComms,
      providerRuns24h,
      latestHumanReplyByThread,
      latestDoneAtByThread,
      activeUserThreadIds,
      userThreadFilterOk,
      t3Error: null,
    };
  }

  const idList = topThreads.map((t) => `'${t.thread_id.replace(/'/g, "''")}'`).join(',');
  const msgsRes = await runT3Sql<RawMsgRow>(
    config,
    `WITH ranked AS (
      SELECT
        m.message_id,
        m.thread_id,
        m.role,
        json_extract(m.payload_json, '$.createdBy') AS created_by,
        m.created_at,
        CASE
          WHEN length(COALESCE(json_extract(m.payload_json, '$.text'), '')) > 24000
          THEN substr(json_extract(m.payload_json, '$.text'), 1, 10000) || char(10) || '...[truncated]...' || char(10) || substr(json_extract(m.payload_json, '$.text'), -13500)
          ELSE COALESCE(json_extract(m.payload_json, '$.text'), '')
        END AS text,
        ROW_NUMBER() OVER (PARTITION BY m.thread_id ORDER BY m.created_at DESC) AS rn
      FROM orchestration_v2_projection_messages m
      WHERE m.thread_id IN (${idList})
    )
    SELECT message_id, thread_id, role, created_by, created_at, text
    FROM ranked
    WHERE rn <= 30
    ORDER BY thread_id, created_at ASC`
  );

  if (msgsRes.error) {
    return {
      cards: [],
      workstreams: [],
      projects,
      projectsOk: !projectsRes.error,
      draftComms: [],
      providerRuns24h,
      latestHumanReplyByThread,
      latestDoneAtByThread,
      activeUserThreadIds,
      userThreadFilterOk: false,
      t3Error: msgsRes.error,
    };
  }

  const msgsByThread = new Map<string, RawMsgRow[]>();
  for (const m of msgsRes.rows) {
    const arr = msgsByThread.get(m.thread_id) ?? [];
    arr.push(m);
    msgsByThread.set(m.thread_id, arr);
  }

  for (const th of topThreads) {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(th.payload_json) as Record<string, unknown>;
    } catch {
      // ignore
    }
    const workspace = classifyWorkspace(config, th.title, 'thread');
    const threadLink = `t3-thread://v2/${config.t3EnvironmentId}/${th.thread_id}`;
    const threadMsgs = msgsByThread.get(th.thread_id) ?? [];

    const modelSelection = (payload.modelSelection ?? {}) as Record<string, unknown>;
    const activeProvider = String(
      th.provider_instance_id ?? modelSelection.instanceId ?? th.default_provider ?? 'unknown'
    );
    const activeModel = String(modelSelection.model ?? 'unknown');

    // Open PRs from thread payload (T3 stores state and CI/review details under pr.snapshot)
    const rawPrs = Array.isArray(payload.pullRequests)
      ? (payload.pullRequests as Record<string, unknown>[])
      : [];
    const openPrs: OpenPullRequest[] = normalizeOpenPullRequests(rawPrs, config);

    // Detect lane strictly from operator user directives (never assistant quotes of docs/rulebooks)
    let lane: Workstream['lane'] = 'unknown';
    for (let i = threadMsgs.length - 1; i >= 0; i--) {
      if (threadMsgs[i].role !== 'user' || threadMsgs[i].created_by !== 'user') continue;
      const txt = (threadMsgs[i].text ?? '').trim();
      if (/^(?:use\s+|switch(?:\s+to)?\s+)?max\s+lane\b/i.test(txt)) {
        lane = 'max';
        break;
      }
      if (/^(?:use\s+|switch(?:\s+to)?\s+)?min\s+lane\b/i.test(txt)) {
        lane = 'min';
        break;
      }
    }

    // Find newest substantive human reply directly in T3 (ignoring housekeeping and matched single-card inbox dispatches)
    const dispatchedIndices = findDispatchedMessageIndices(
      threadMsgs,
      dispatchedRepliesByThread.get(th.thread_id)
    );
    const isHousekeepingText = (txt: string): boolean => {
      const trimmed = txt.trim();
      return (
        /^(?:min|max)\s+lane$/i.test(trimmed) ||
        /^Sent message to .+\.$/i.test(trimmed) ||
        /^Revise the draft for /i.test(trimmed) ||
        /^Go with your default:/i.test(trimmed) ||
        /^Confirmed sent\.$/i.test(trimmed)
      );
    };

    let lastHumanIdx = -1;
    for (let i = threadMsgs.length - 1; i >= 0; i--) {
      if (
        threadMsgs[i].role === 'user' &&
        threadMsgs[i].created_by === 'user' &&
        !dispatchedIndices.has(i) &&
        !isHousekeepingText(threadMsgs[i].text ?? '')
      ) {
        lastHumanIdx = i;
        latestHumanReplyByThread.set(th.thread_id, threadMsgs[i].created_at);
        break;
      }
    }

    // Track the latest explicit DONE closing block across the entire fetched message window
    // so completed earlier cycles in long-running threads resolve cleanly even after a new turn starts.
    for (let i = 0; i < threadMsgs.length; i++) {
      const msg = threadMsgs[i];
      if (msg.role !== 'assistant' || !msg.text) continue;
      const parsed = parseClosingBlock(msg.text);
      if (parsed?.state === 'DONE') {
        latestDoneAtByThread.set(th.thread_id, msg.created_at);
      }
    }
    const latestDoneMs = latestDoneAtByThread.has(th.thread_id)
      ? Date.parse(latestDoneAtByThread.get(th.thread_id)!)
      : NaN;

    // Scan assistant messages after the last human reply (anti-burial, retaining all distinct asks)
    const unresolvedAsks: { idx: number; block: ParsedClosingBlock }[] = [];
    let latestAsstBlock: ParsedClosingBlock | null = null;
    const latestDraftByContact = new Map<string, CommsItem>();

    for (let i = lastHumanIdx + 1; i < threadMsgs.length; i++) {
      const msg = threadMsgs[i];
      if (msg.role !== 'assistant' || !msg.text) continue;
      const msgMs = Date.parse(msg.created_at);
      const completedByDone =
        Number.isFinite(latestDoneMs) && Number.isFinite(msgMs) && latestDoneMs > msgMs;

      const parsed = parseClosingBlock(msg.text, msg.created_at);
      if (parsed) {
        latestAsstBlock = parsed;
        if (
          !completedByDone &&
          (parsed.state === 'FAILED' ||
            (parsed.state === 'NEEDS YOU' &&
              !(parsed.hadExplicitAskLine && parsed.items.length === 0)))
        ) {
          unresolvedAsks.push({ idx: i, block: parsed });
        }
      }

      // Always extract explicit **Draft for X, channel** blocks (never skipped by no-op NEEDS YOU lines),
      // keeping only the latest revision per contact
      if (!completedByDone) {
        const drafts = extractDraftBlocks(msg.text);
        for (const dr of drafts) {
          const contactKey = dr.contact.toLowerCase();
          const commId = `draft_${fingerprintAsk(th.thread_id, 'draft', `${dr.contact}|${dr.body.slice(0, 80)}`)}`;
          latestDraftByContact.set(contactKey, {
            id: commId,
            workspace,
            channel: normalizeCommsChannel(dr.channel),
            direction: 'outbound_draft',
            state: 'pending_review',
            contact: dr.contact,
            subject: `Draft reply for ${dr.contact}`,
            preview: dr.body.slice(0, 220),
            fullText: dr.body,
            sourceFile: null,
            threadId: th.thread_id,
            threadLink,
            createdAt: msg.created_at,
            updatedAt: msg.created_at,
          });
        }
      }
    }
    for (const draftItem of latestDraftByContact.values()) {
      draftComms.push(draftItem);
    }

    const blockedOnMeSummary: string[] = [];
    const waitingOnOthersSummary: string[] = [];
    const runningSummary: string[] = [];
    const seenFingerprints = new Set<string>();

    // Emit cards for distinct unresolved asks (newest first, up to 3 per thread)
    for (const entry of unresolvedAsks.slice(-3).reverse()) {
      const askMsg = threadMsgs[entry.idx];
      let buriedTurns = 0;
      for (let j = entry.idx + 1; j < threadMsgs.length; j++) {
        if (threadMsgs[j].role === 'assistant') buriedTurns++;
      }

      const items = entry.block.items;
      const primaryAsk =
        items[0]?.ask ??
        askMsg.text?.split(/\r?\n/).find((l) => l.trim().length > 12)?.trim().slice(0, 160) ??
        `${th.title} needs your input`;
      const defaultItems = items.filter((it) => it.hasDefault && it.defaultAction.trim().length > 0);
      const primaryDefault =
        items.length === 1
          ? (defaultItems[0]?.defaultAction ?? null)
          : defaultItems.length > 0
            ? defaultItems.map((it, idx) => `${idx + 1}. ${it.defaultAction}`).join(' | ')
            : null;
      const deadlinePkt = items.find((it) => it.deadlinePkt)?.deadlinePkt ?? null;
      const dueAt =
        items
          .map((it) => it.deadlineAt)
          .filter((d): d is string => Boolean(d) && Number.isFinite(Date.parse(d!)))
          .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
      const extractedDrafts = extractDraftBlocks(askMsg.text ?? '');
      const hasDraft = extractedDrafts.length > 0;
      const primaryDraft = extractedDrafts[0] ?? null;

      const { kind, priority } = inferCardKindAndPriority(
        entry.block.state as 'NEEDS YOU' | 'FAILED',
        primaryAsk,
        hasDraft
      );

      // Outbound drafts & auth grants are never eligible for one-tap Take Default;
      // multi-item cards are only one-tap reversible when EVERY item has a real reversible default.
      const reversibleDefault =
        kind !== 'outbound_draft' &&
        kind !== 'auth_grant' &&
        items.length > 0 &&
        items.every((it) => Boolean(it.hasDefault) && Boolean(it.reversible) && it.defaultAction.trim().length > 0);

      const fp = fingerprintAsk(th.thread_id, kind, primaryAsk);
      if (seenFingerprints.has(fp)) continue;
      seenFingerprints.add(fp);

      for (const it of items) {
        if (!blockedOnMeSummary.includes(it.ask)) blockedOnMeSummary.push(it.ask);
      }
      if (items.length === 0 && !blockedOnMeSummary.includes(primaryAsk)) {
        blockedOnMeSummary.push(primaryAsk);
      }

      cards.push({
        fingerprint: fp,
        kind,
        workspace,
        priority,
        basePriority: priority,
        score: 50,
        status: 'open',
        title: `${th.title}: ${primaryAsk.slice(0, 90)}`,
        summary: primaryAsk,
        body: (askMsg.text ?? '').trim(),
        recommendedDefault: primaryDefault,
        defaultDeadlinePkt: deadlinePkt,
        dueAt,
        askMessageId: askMsg.message_id,
        reversibleDefault,
        items,
        threadId: th.thread_id,
        threadTitle: th.title,
        threadLink,
        sourceRef: `t3:${th.thread_id}`,
        sender: th.title,
        channel: 'T3 Thread',
        buriedTurns,
        askCreatedAt: askMsg.created_at,
        snoozedUntil: null,
        resolvedAt: null,
        resolutionNote: null,
        appliedRuleIds: [],
        metadata: {
          activeProvider,
          activeModel,
          lane,
          closingState: entry.block.state,
          openPrCount: openPrs.length,
          ...(primaryDraft
            ? {
                draftBody: primaryDraft.body,
                draftContact: primaryDraft.contact,
                draftChannel: primaryDraft.channel,
              }
            : {}),
        },
      });
    }

    const childWorkers = workersByParent.get(th.thread_id) ?? [];
    const activeWorkers = childWorkers.filter(
      (w) => w.status === 'running' || w.status === 'starting' || w.status === 'queued'
    );
    for (const w of activeWorkers) {
      runningSummary.push(w.title);
    }
    if (latestAsstBlock?.state === 'RUNNING' && runningSummary.length === 0) {
      runningSummary.push('Background turn running');
    }
    for (const pr of openPrs) {
      waitingOnOthersSummary.push(
        `${pr.repository}#${pr.number}${pr.waitingOn ? ` (${pr.waitingOn})` : ''}`
      );
    }

    const hasFailedAsk = unresolvedAsks.some((u) => u.block.state === 'FAILED');
    const wsStatus: Workstream['status'] = hasFailedAsk
      ? 'failed'
      : blockedOnMeSummary.length > 0
        ? 'needs_you'
        : activeWorkers.length > 0 || latestAsstBlock?.state === 'RUNNING'
          ? 'running'
          : waitingOnOthersSummary.length > 0
            ? 'waiting_others'
            : 'idle';

    const isImportant =
      payload.pinned === true ||
      blockedOnMeSummary.length > 0 ||
      openPrs.length > 0 ||
      activeWorkers.length > 0 ||
      Number(th.msg_count) >= 10;

    if (isImportant) {
      workstreams.push({
        id: `ws_${th.thread_id}`,
        workspace,
        title: th.title,
        threadId: th.thread_id,
        threadLink,
        status: wsStatus,
        activeProvider,
        activeModel,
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
        lastActivityAt: th.updated_at,
      });
    }
  }

  return {
    cards,
    workstreams,
    projects,
    projectsOk: !projectsRes.error,
    draftComms,
    providerRuns24h,
    latestHumanReplyByThread,
    latestDoneAtByThread,
    activeUserThreadIds,
    userThreadFilterOk,
    t3Error: null,
  };
}
