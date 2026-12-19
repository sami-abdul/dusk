import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { isValidProjectId, isValidThreadId, readT3Options } from '../actions/t3-dispatch.js';
import { classifyWorkspace, isExcludedThreadTitle, isMetaThreadTitle } from '../config.js';
import { cardResolutions, trackedPullRequests, type PullRequestState } from '../services/card-dedup.js';
import { normalizeCommsChannel } from '../db.js';
import type {
  CardKind,
  CommsItem,
  InboxCard,
  NeedsOperatorItem,
  OpenPullRequest,
  Priority,
  RuntimeConfig,
  T3Coverage,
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

function isValidExplicitCalendarDate(year: number, month0: number, day: number): boolean {
  if (day < 1 || day > 31 || month0 < 0 || month0 > 11) return false;
  const dt = new Date(Date.UTC(year, month0, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month0 && dt.getUTCDate() === day;
}

export function extractDeadlineLabel(text: string): string | null {
  if (!text) return null;
  // 1. Explicit ISO date + optional time
  const isoM = text.match(
    /\b(?:(?:due|by|before|until)\s+)?(\d{4}-\d{2}-\d{2}(?:\s+(?:at\s+)?\d{1,2}(?::\d{2}(?:\s*[AaPp][Mm])?|\s*[AaPp][Mm])\s*(?:PKT|UTC))?)\b/i
  );
  if (isoM && (isoM[0].toLowerCase() !== isoM[1].toLowerCase() || isoM[1].includes(':') || /^\d{4}-\d{2}-\d{2}$/.test(text.trim()))) {
    return isoM[1].trim();
  }
  // 2. Relative day + time or cue
  const relM = text.match(
    /\b((?:today|tomorrow)\s+(?:at\s+)?\d{1,2}(?::\d{2}(?:\s*[AaPp][Mm])?|\s*[AaPp][Mm])\s*(?:PKT|UTC)|(?:due|by|before|until)\s+(?:today|tomorrow)(?:\s+(?:at\s+)?\d{1,2}(?::\d{2}(?:\s*[AaPp][Mm])?|\s*[AaPp][Mm])(?:\s*(?:PKT|UTC))?)?)\b/i
  );
  if (relM) return relM[1].trim();
  // 3. Weekday + time (case-sensitive on 3-letter abbreviations to avoid matching "sat on staging")
  const dowTimeM = text.match(
    /\b((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sun)(?:'s)?\s+(?:at\s+)?\d{1,2}(?::\d{2}(?:\s*[AaPp][Mm])?|\s*[AaPp][Mm])\s*(?:PKT|UTC)|(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(?:'s)?\s+(?:at\s+)?\d{1,2}(?::\d{2}(?:\s*[AaPp][Mm])?|\s*[AaPp][Mm]))\b/
  );
  if (dowTimeM) return dowTimeM[1].trim();
  // 4. Day + capitalized Month (+ optional time)
  const dmM = text.match(
    /\b(\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{4})?(?:[,\s]+(?:at\s+)?\d{1,2}(?::\d{2}(?:\s*[AaPp][Mm])?|\s*[AaPp][Mm])\s*(?:PKT|UTC))?)\b/
  );
  if (dmM) return dmM[1].trim();
  // 5. Bare HH:MM PKT
  const pktM = text.match(/\b(\d{1,2}(?::\d{2}(?:\s*[AaPp][Mm])?|\s*[AaPp][Mm])\s*(?:PKT|UTC))\b/i);
  if (pktM) return pktM[1].trim();
  // 6. Cue + full weekday name
  const cueDowM = text.match(
    /\b((?:due|by|before|until)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday))\b/i
  );
  if (cueDowM) return cueDowM[1].trim();
  return null;
}

export function parseDeadlineToIso(
  text: string | null | undefined,
  anchorIso?: string
): string | null {
  if (!text || !text.trim()) return null;
  // Interpret the date, weekday and rollover in the same timezone as the clock.
  const utc = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*UTC\b/i.test(text);
  const offset = utc ? 0 : PKT_OFFSET_MS;
  const wallToUtcIso = (year: number, month: number, day: number, hour: number, minute: number) => {
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return new Date(Date.UTC(year, month, day, hour, minute) - offset).toISOString();
  };
  const trimmed = text.trim().replace(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/gi,
    (_, hour, minutes, period) => {
      const h = Number(hour);
      const hour24 = h < 1 || h > 12 ? 99 : h % 12 + (period.toLowerCase() === 'pm' ? 12 : 0);
      return String(hour24) + ':' + (minutes ?? '00');
    });
  const anchorMs = anchorIso && Number.isFinite(Date.parse(anchorIso)) ? Date.parse(anchorIso) : Date.now();
  const anchorDate = new Date(anchorMs + offset);
  const aYear = anchorDate.getUTCFullYear();
  const aMonth = anchorDate.getUTCMonth();
  const aDay = anchorDate.getUTCDate();
  const aDow = anchorDate.getUTCDay();

  // 1. Explicit ISO date YYYY-MM-DD (+ optional HH:MM PKT), requiring a deadline cue, time, or bare date string
  const isoMatch = trimmed.match(
    /(?:^|\b(?:due|by|before|until|deadline(?:\s*:)?|at)\s+)(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(?:at\s+)?(\d{1,2}):(\d{2})(?:\s*(?:PKT|UTC))?)?\b/i
  ) ?? trimmed.match(/\b(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{1,2}):(\d{2})\s*(?:PKT|UTC)\b/i);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const mo = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    if (isValidExplicitCalendarDate(y, mo, d)) {
      const h = isoMatch[4] !== undefined ? Number(isoMatch[4]) : 23;
      const mi = isoMatch[5] !== undefined ? Number(isoMatch[5]) : 59;
      return wallToUtcIso(y, mo, d, h, mi);
    }
  }

  // 2. Explicit Day + Capitalized Month (+ optional Year + optional HH:MM PKT)
  //    Require explicit time, year+cue, or an adjacent deadline cue ("by 19 Dec", "due 19 Dec")
  //    so phrases like "Reviewed by Alex, merged 12 Dec" or "3 may be 4" never become due dates.
  const dmMatch = trimmed.match(
    /(?:(\b(?:due|by|before|until|deadline(?:\s*:)?)\s+(?:on\s+)?))?\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+(\d{4}))?(?:[,\s]+(?:at\s+)?(\d{1,2}):(\d{2})(?:\s*(?:PKT|UTC))?)?\b/
  );
  if (dmMatch) {
    const adjacentCue = Boolean(dmMatch[1]);
    const day = Number(dmMatch[2]);
    const month0 = MONTH_INDEX[dmMatch[3].toLowerCase()];
    let year = dmMatch[4] ? Number(dmMatch[4]) : aYear;
    const hasTime = dmMatch[5] !== undefined;
    if (month0 !== undefined && (adjacentCue || hasTime) && isValidExplicitCalendarDate(year, month0, day)) {
      const hour = hasTime ? Number(dmMatch[5]) : 23;
      const minute = hasTime ? Number(dmMatch[6]) : 59;
      let candidate = wallToUtcIso(year, month0, day, hour, minute);
      if (candidate && !dmMatch[4] && Date.parse(candidate) < anchorMs - 180 * 24 * 3600 * 1000) {
        year += 1;
        candidate = wallToUtcIso(year, month0, day, hour, minute);
      }
      return candidate;
    }
  }

  // 3. Relative day (today / tomorrow) + optional HH:MM PKT (checked BEFORE bare HH:MM PKT)
  const relDayMatch = trimmed.match(
    /\b(today|tomorrow)(?:\s+(?:at|by|before)?\s*(\d{1,2}):(\d{2})(?:\s*(?:PKT|UTC))?)?\b/i
  );
  if (
    relDayMatch &&
    (relDayMatch[2] !== undefined ||
      /\b(?:due|by|before|until)\s+(?:today|tomorrow)\b/i.test(trimmed))
  ) {
    const offsetDays = relDayMatch[1].toLowerCase() === 'tomorrow' ? 1 : 0;
    const hour = relDayMatch[2] !== undefined ? Number(relDayMatch[2]) : 23;
    const minute = relDayMatch[3] !== undefined ? Number(relDayMatch[3]) : 59;
    return wallToUtcIso(aYear, aMonth, aDay + offsetDays, hour, minute);
  }

  // 4. Weekday + optional HH:MM PKT (case-sensitive for 3-letter forms so "sat on staging" never matches)
  const dowMatch = trimmed.match(
    /\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)(?:'s)?(?:\s+(?:at\s+)?(\d{1,2}):(\d{2})(?:\s*(?:PKT|UTC))?)?\b/
  );
  if (dowMatch) {
    const matchedWord = dowMatch[1];
    const hasTime = dowMatch[2] !== undefined;
    const isFullName = matchedWord.length > 4;
    const hasCue = new RegExp(`\\b(?:due|by|before|until)\\s+${matchedWord}\\b`, 'i').test(trimmed);
    if (hasTime || (isFullName && hasCue)) {
      const targetDow = WEEKDAY_INDEX[matchedWord.toLowerCase()];
      if (targetDow !== undefined) {
        const hour = hasTime ? Number(dowMatch[2]) : 18;
        const minute = hasTime ? Number(dowMatch[3]) : 0;
        let deltaDays = (targetDow - aDow + 7) % 7;
        let iso = wallToUtcIso(aYear, aMonth, aDay + deltaDays, hour, minute);
        if (iso && deltaDays === 0 && Date.parse(iso) < anchorMs - 30 * 60_000) {
          deltaDays = 7;
          iso = wallToUtcIso(aYear, aMonth, aDay + deltaDays, hour, minute);
        }
        return iso;
      }
    }
  }

  // 5. Bare HH:MM PKT (rolls over calendar day cleanly across month/year boundaries)
  const timeMatch = trimmed.match(/\b(\d{1,2}):(\d{2})\s*(?:PKT|UTC)\b/i);
  if (timeMatch) {
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    let iso = wallToUtcIso(aYear, aMonth, aDay, hour, minute);
    if (iso && Date.parse(iso) < anchorMs - 30 * 60_000) {
      iso = wallToUtcIso(aYear, aMonth, aDay + 1, hour, minute);
    }
    return iso;
  }

  return null;
}

export function classifyDefaultAction(
  rawDef: string | null | undefined,
  contextHint?: string | null
): {
  hasDefault: boolean;
  defaultAction: string;
  reversible: boolean;
} {
  const defText = (rawDef ?? '').trim();
  const lowerDef = defText.toLowerCase();
  if (
    !defText ||
    /^(?:none(?:\s+needed|\s+proposed)?|n\/a|no\s+default|(?:use|take|follow|apply|do|go\s+with|pick|choose|select)\s+(?:the\s+)?(?:stated\s+|listed\s+|recommended\s+|proposed\s+)?(?:defaults?|both|all(?:\s+of\s+them)?|above|below|table\s+above|options?\s+above|(?:option|choice|plan|variant|approach|item)\s+[a-z0-9#]+(?:\s+(?:from|in|per)\s+(?:the\s+\w+\s+)?above|\s+above)?)(?:\s+above|\s+below)?|see\s+(?:the\s+)?(?:\w+\s+){0,3}(?:above|below)|as\s+(?:noted|stated|described|shown|listed|above|below)(?:\s+(?:above|below))?|same\s+as\s+above)\.?$/i.test(lowerDef)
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
  // Strip optional leading agent subject/modal/politeness ("Please ", "I will ", "We should ", "Auto-")
  // before testing leading irreversible action verbs.
  const strippedLead = lowerDef
    .replace(
      /^(?:(?:please|kindly|go\s+ahead\s+and)\s+)*(?:(?:i(?:'ll|\s+will|\s+shall|\s+should|\s+must|\s+need\s+to|\s+ought\s+to|\s+can|\s+could)?|we(?:'ll|\s+will|\s+shall|\s+should|\s+must|\s+need\s+to|\s+ought\s+to|\s+can|\s+could)?|agent\s+will)\s+|auto(?:[- ]+))*(?:(?:please|kindly)\s+)*/i,
      ''
    )
    .trim();

  const nonReversibleRe =
    /^(?:send\b|email\b|whatsapp\b|message\b|reply\s+to\b|ask\s+\w+\b|ping\s+\w+\b|text\s+\w+\b|contact\s+\w+\b|tell\b|notify\b|inform\b|dm\b|post\b|delete\b|drop\b|wipe\b|purge\b|erase\b|destroy\b|terminate\b|remove\s+(?:all|every|the\s+old|old|stale|user|customer|prod|production|snapshot|backup)\b|permanently\s+(?:delete|erase|remove|wipe|purge|drop|destroy)\b|pay\b|buy\b|charge\b|purchase\b|refund\b|wire\b|transfer\b|upgrade\b|cancel\s+(?:the\s+|a\s+|my\s+|our\s+)?(?:subscription|plan|account|contract|service|domain|hosting|server|billing|order)\b|revoke\b|rotate\b|grant\b|publish\b|release\b|ship\b|go\s+live\b|roll\s*out\b.{0,30}\b(?:prod(?:uction)?|live)\b|merge\b|(?:squash|rebase)\s+and\s+merge\b|push\s+(?:to\s+)?(?:main|master|prod(?:uction)?|origin)\b|git\s+push\b|force[- ]push\b|overwrite\b|truncate\b|terraform\s+(?:destroy|apply)\b)|cannot be undone|waits on you|wait until|until confirmed|until approved|before sending|never send|require[sd]? (?:your )?(?:approval|confirm|sign-?in|login)|\b(?:force[- ]push|git\s+push\b.{0,40}(?:--force|-f\b|\bmain\b|\bmaster\b|\bprod(?:uction)?\b)|push\s+(?:to\s+)?(?:main|master|prod(?:uction)?)\b|reset\s+--hard|drop\s+table|truncate\s+table|terraform\s+(?:destroy|apply)|prod(?:uction)?\s+(?:cutover|db|database|release|migration)|go\s+live\b|roll\s*out\b.{0,30}\b(?:prod(?:uction)?|live)\b|ship(?:ping)?\s+(?:to\s+)?(?:prod(?:uction)?|live)\b|(?:run|apply|execute)\b.{0,40}\bmigrat(?:ion|e)\b.{0,40}\b(?:prod(?:uction)?|live)\b|permanently\s+(?:delete|deleting|erase|erasing|remove|removing|wipe|wiping|purge|purging|drop|dropping|destroy|destroying)|(?:delete|deleting|erase|erasing|remove|removing|wipe|wiping|purge|purging|destroy|destroying|drop|dropping)\s+(?:[\w-]+\s+){0,3}(?:db|database|table|branch|repo|production|prod|records?|backups?|snapshots?|volumes?|data|files?|users?|accounts?|stack|cluster|bucket|infra|secrets?|keys?|tokens?)\b|(?:(?:squash|rebase)\s+and\s+merge|auto[- ]?merge)\b|\bmerge\s+(?:(?:the|this|that|all|our|my)\s+)?(?:#\d+|pr\b|pull\s+request\b|branch\b|into\b|to\s+(?:main|master|prod(?:uction)?))|\bmerge\s+(?:this|that|it|them)\b|(?:buy|purchase|pay|charge|refund|wire|bill|invoice)\s+(?:the\s+|a\s+)?(?:domain|subscription|plan|license|invoice|bill|order|item|product|service|paid\s+seat)\b|(?:upgrade|switch(?:ing)?)\b.{0,35}\b(?:annual|paid|pro|enterprise|business|team)\b.{0,20}\b(?:plan|tier|subscription|billing)?\b|(?:enable|turn\s+on|activate|set\s+up)\b.{0,25}\b(?:billing|autopay|auto-?pay|payment|charges?)\b|(?:automatic|auto)[- ]?billing\b|(?:\$|€|£)\s*\d+|\b\d+\s*(?:dollars?|usd)\b|\bper\s+(?:month|year|seat)\b|\bannual\s+plan\b|(?:cancel|terminate)\s+(?:the\s+|a\s+|my\s+|our\s+)?(?:subscription|plan|account|contract|service|domain|instance|hosting|server|billing|order)\b|(?:add|create|invite|make|promote|grant|give|assign)\b.{0,35}\b(?:admin(?:istrator)?|owner|superuser|sudo|root|access|permissions?|role)\b|post\b.{0,40}\b(?:tweet|customer\s+channel|public|slack|discord|social)\b|\b(?:by|via|over)\s+(?:email|whatsapp|missive|sms|text|slack|discord|phone)\b)|\b(?:send|email|whatsapp|missive|text|message|ask|ping|contact|reach\s+out|tell|notify|inform|dm|respond\s+to)\b.{0,50}\b(?:client|customer|contact|partner|external|vendor|whatsapp|email|missive|qa|her|him|them)\b/i;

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
  let reversible =
    !compoundIrreversibleRe.test(lowerDef) &&
    !nonReversibleRe.test(lowerDef) &&
    !nonReversibleRe.test(strippedLead) &&
    !isIrreversibleDeploy(lowerDef, lowerHint);

  // Explicit passive/deferring defaults ("keep it open", "stay on current account", "save draft")
  // stay reversible even if the surrounding ask mentions an irreversible alternative.
  // Any other default (including "ok", "Approve", "Ship it", "Confirmed", "Proceed") inherits
  // the irreversibility of the ask/context.
  const isExplicitlyPassiveDefault =
    /^(?:keep\b|leave\b|stay\b|save\b|draft\b|defer\b|postpone\b|reopen\b|label\b|tag\b|skip\b|snooze\b|use\s+option\b|pick\b|select\b|switch\s+theme\b|set\s+priority\b|do\s+not\b|don't\b)/i.test(
      strippedLead
    );

  if (reversible && lowerHint && !isExplicitlyPassiveDefault) {
    const strippedHint = lowerHint
      .replace(
        /^(?:(?:i(?:'ll|\s+will|\s+shall)?|we(?:'ll|\s+will)?|agent\s+will)\s+|auto(?:[- ]+))/i,
        ''
      )
      .trim();
    reversible =
      !compoundIrreversibleRe.test(lowerHint) &&
      !nonReversibleRe.test(lowerHint) &&
      !nonReversibleRe.test(strippedHint) &&
      !isIrreversibleDeploy(lowerHint, lowerDef);
  }
  return {
    hasDefault: true,
    defaultAction: defText,
    reversible,
  };
}

function splitInlineNumbered(text: string): string[] | null {
  const trimmed = text.trim();
  // Never split a single-choice question like "Pick (1) rollback or (2) forward fix"
  if (
    /\b(?:pick|choose|select|prefer|either|between|decide\s+between)\b[^.\n]{0,40}(?:\(1\)|1\))/i.test(
      trimmed
    ) &&
    /\bor\b/i.test(trimmed)
  ) {
    return null;
  }
  const matches = [...trimmed.matchAll(/(?:^|[;\s])(?:\((\d{1,2})\)|(\d{1,2})[.)])\s+/g)];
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
  // If any intermediate segment ends with "or" / "vs", this is a single-question choice list, not N decisions
  if (parts.slice(0, -1).some((p) => /\b(?:or|vs\.?)$/i.test(p))) {
    return null;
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
    // Only match top-level numbered items (0-2 leading spaces) so nested sub-lists stay inside parent items
    const numMatch = rawLine.match(/^ {0,2}(\d{1,2})\.\s+(.+)$/);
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

  // Require an explicit reference to numbered items/decisions (never bare "above" or PR ranges like "5-7")
  const referencesNumberedItems = Boolean(
    closingSummaryAsk &&
      /\b(?:items?\s+\d|decisions?\s+\d|numbered\s+(?:items|decisions|options)|each\s+(?:item|decision|option)|(?:items|decisions|options)\s+above)\b/i.test(
        closingSummaryAsk
      )
  );

  // Pick the last contiguous numbered run with >= 2 items that either has explicit "Default:" lines
  // OR is explicitly referenced by numbered-item phrasing in the closing summary ask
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
          rawDefault = defLineMatch[1].replace(/^\*+|\*+$/g, '').trim();
          explicitDefaultCount++;
          readingWrappedDefault = true;
          continue;
        }
        if (
          readingWrappedDefault &&
          rawDefault !== null &&
          !/^(?:[-*]\s+|#{1,3}\s+|(?:Deadline|Context|Note|Why|Risk|Impact|Option)\s*:)/i.test(trimmedSub)
        ) {
          rawDefault = `${rawDefault} ${trimmedSub.replace(/^\*+|\*+$/g, '').trim()}`.trim();
          continue;
        }
        readingWrappedDefault = false;
        ctxParts.push(trimmedSub);
      }

      if (!askRaw || isNoOpAsk(askRaw)) continue;
      const defInfo = classifyDefaultAction(rawDefault, `${askRaw} ${ctxParts.join(' ')}`);
      const itemFullText = `${defInfo.defaultAction} ${askRaw} ${ctxParts.join(' ')}`;
      const ownDeadlineAt = parseDeadlineToIso(itemFullText, anchorIso);
      const ownDeadlinePkt = extractDeadlineLabel(itemFullText);
      const itemDeadlineAt = ownDeadlineAt ?? (defInfo.hasDefault ? closingDeadlineAt : null);
      const itemDeadlinePkt = ownDeadlinePkt ?? (defInfo.hasDefault ? closingDeadlinePkt : null);

      parsed.push({
        itemNumber: blk.num,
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

const NEGATIVE_OR_UNRESOLVED_AUTH_RE =
  /\b(?:(?:not|never|nobody|no\s+one|don['’]?t|doesn['’]?t|isn['’]?t|wasn['’]?t|aren['’]?t|weren['’]?t|haven['’]?t|hasn['’]?t|didn['’]?t|won['’]?t|cannot|can['’]?t|couldn['’]?t)\b[^.!?;]{0,35}\b(?:signed|logged|done|approved|granted|renewed|completed|finished|did|re-?auth(?:ed|enticated)?|added|updated|rotated|set|saved|working|ready|able)|(?:will|shall|['’]ll)\s+(?:be\s+)?(?:all\s+)?(?:signed|logged|done|approved|granted|renewed|completed|finished|re-?auth(?:ed|enticated)?|ready|set|add|update|rotate|save|sign|log|approve|grant|renew|do|tell|let|ping|reply|confirm|look|check|handle|try|continue\s+(?:after|once|when)\b)|not\s+(?:yet|now|done)|never\s+(?:signed|logged|done|approved|granted|renewed|completed|finished|did)|nobody\b|no\s+one\b|don['’]?t\b|doesn['’]?t\b|isn['’]?t\b|wasn['’]?t\b|aren['’]?t\b|weren['’]?t\b|haven['’]?t|hasn['’]?t|didn['’]?t|won['’]?t|cannot|can['’]?t|couldn['’]?t|unable\s+to|still\s+(?:cannot|can['’]?t|not|broken|failing|blocked|stuck|unable|waiting|need|wants?|asks?|asking|prompt(?:s|ing)?|shows?|showing|says?|saying|redirects?|redirecting|loads?|loading)|(?:wants?|asks?\s+for|asking\s+for|prompt(?:s|ing)?\s+for)\s+(?:a\s+|my\s+)?(?:password|login|sign-?in|code|otp|mfa|2fa|token|passkey)|(?:logged|signed|kicked)\s+(?:me|us|you)\s+out\b|(?:got|been|was|am|were|are)\s+(?:logged|signed|kicked)\s+out\b|who\s+(?:approved|signed|logged|granted|renewed|did)\b|you\s+said\b|it\s+said\b|wrong\s+(?:account|tenant|workspace|profile|email|org|user|role|project|env(?:ironment)?|subscription|region)|instead\s+of\b|except\b|done\s+for\s+(?:today|the\s+day|now)\b|(?:tell|ping|notify|let|get\s+back\s+to|back\s+to)\s+(?:me|you)\s+(?:know\s+)?(?:when|once)\b|(?:after|until|till|once|when)\s+(?:(?:i|we|you|it|they)(?:['’]?(?:m|re|s|ve)|\s+(?:am|are|is|have|has))?\s+)?(?:been\s+)?(?:done|signed(?:\s+in)?|logged(?:\s+in)?|ready|renewed|granted|approved|re-?auth(?:ed|enticated)?)\b|wait\s+(?:until|till)\b|going\s+to\b|about\s+to\b|do\s+(?:this|it)\s+later|later\b|tomorrow\b|blank\b|white\s+screen|empty\s+page|spinning|hangs?|hanging|freez(?:e|ing)|froze|says?\s+['"“‘]|but\s+(?:the\s+)?(?:page|screen|site|app|login|it|nothing)\b|failed|error|broken|blocked|stuck|nope|no\s+(?:luck|access|good|longer)|wait(?:ing)?\s+for|hold(?:\s+on)?\s+(?:this|that|it|off)\b|before\s+(?:approving|signing|logging|granting|renewing))\b/i;

const CONCRETE_DECISION_ACTION_RE =
  /\b(?:go\s+with|use\s+\w+|pick\s+\w+|choose\s+\w+|(?:merge|deploy|approve|ship)\b|keep\s+the\b|option\s+[a-z0-9])\b|\b(?:decision|item|question)\s*[a-z0-9]+\s*:\s*(?!\d\d\b)[*_`'"“‘(\[]*[a-z0-9]\w*|(?:^|[.!?\n]\s*)\d+\s*:\s*(?!\d\d\b)[*_`'"“‘(\[]*[a-z0-9]\w*/i;

const DEFERRED_CLAUSE_RE =
  /\b(?:hold\s+off(?:\s+on)?|defer(?:\s+(?:the|this|that|it))?|park(?:\s+(?:the|this|that|it))?|not\s+(?:yet|sure|ready(?:\s+to)?)|wait\s+(?:until|till)|before\s+(?:you|we|i|approving|merging|deploying|shipping|picking|choosing|using)|(?:if|when|whether)\s+(?:(?:we|you|i)\s+(?:should|can)|to)|do(?:n['’]?t|\s+not))\b(?:(?!\b(?:but|then)\b)[^,.;!])*/gi;

const DECISION_DEFERRAL_RE =
  /^(?:not\s+(?:yet|now|right\s+now|sure(?:\s+yet)?|decided(?:\s+yet)?)|hold\s+(?:off|on)|wait(?:\s+(?:a\s+(?:bit|sec|moment)|for\s+now))?|later(?:\s+today)?|tomorrow|tbd|undecided|decide\s+(?:later|tomorrow))[.!,\s]*$|\b(?:not\s+(?:yet|sure\s+yet|decided\s+yet|ready\b)|hold\s+off|wait\s+(?:until|till)\b|(?:i|we)(?:['’]?ll|\s+(?:will|need\s+to|want\s+to|should))\s+(?:decide(?=[.!,\s]*$|\s+(?:later|tomorrow|tonight|soon|next\s+week|after\b|once\b|when\b|on\s+(?:mon|tue|wed|thu|fri|sat|sun)))|think\s+about\s+(?:it|this)\b|(?:think(?:\s+about\s+(?:it|this))?|review|check|look|revisit|get\s+back\s+to\s+you)\s+(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|after\b)|get\s+back\s+to\s+you\b)|let\s+me\s+(?:think(?:\s+about\s+(?:it|this))?|sleep\s+on\s+(?:it|this)|decide\s+(?:later|tomorrow)|check\s+first|get\s+back\s+to\s+you)|give\s+me\s+(?:a\s+(?:day|moment|minute|sec(?:ond)?|hour|bit)|some\s+time)|(?:ask|ping|remind|check\s+with)\s+me\s+(?:again\s+)?(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|in\s+\d)|(?:check|circle)\s+back\s+(?:later|tomorrow|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun))|revisit\s+(?:this\s+)?(?:later|tomorrow|next\s+week)|decide\s+(?:later|tomorrow)|park\s+(?:this|that|it)\s+for\s+now|need\s+more\s+time(?:\s+to\s+decide)?|still\s+(?:thinking|deciding)|defer\s+(?:this|that|it|the\s+\w+))\b/i;

const DEFERRAL_PHRASE_CLAUSE_RE =
  /\b(?:not\s+(?:yet|sure\s+yet|decided\s+yet|ready\b)|hold\s+off|wait\s+(?:until|till)\b|(?:i|we)(?:['’]?ll|\s+(?:will|need\s+to|want\s+to|should))\s+(?:decide(?=[.!,\s]*$|\s+(?:later|tomorrow|tonight|soon|next\s+week|after\b|once\b|when\b|on\s+(?:mon|tue|wed|thu|fri|sat|sun)))|think\s+about\s+(?:it|this)\b|(?:think(?:\s+about\s+(?:it|this))?|review|check|look|revisit|get\s+back\s+to\s+you)\s+(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|after\b)|get\s+back\s+to\s+you\b)|let\s+me\s+(?:think(?:\s+about\s+(?:it|this))?|sleep\s+on\s+(?:it|this)|decide\s+(?:later|tomorrow)|check\s+first|get\s+back\s+to\s+you)|give\s+me\s+(?:a\s+(?:day|moment|minute|sec(?:ond)?|hour|bit)|some\s+time)|(?:ask|ping|remind|check\s+with)\s+me\s+(?:again\s+)?(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|in\s+\d)|(?:check|circle)\s+back\s+(?:later|tomorrow|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun))|revisit\s+(?:this\s+)?(?:later|tomorrow|next\s+week)|decide\s+(?:later|tomorrow)|park\s+(?:this|that|it)\s+for\s+now|need\s+more\s+time(?:\s+to\s+decide)?|still\s+(?:thinking|deciding)|defer\s+(?:this|that|it|the\s+\w+))\b(?:(?!\b(?:but|then)\b)[^,.;!])*/gi;

function isDecisionDeferral(text: string): boolean {
  return (
    DECISION_DEFERRAL_RE.test(text) &&
    !CONCRETE_DECISION_ACTION_RE.test(
      text.replace(DEFERRED_CLAUSE_RE, ' ').replace(DEFERRAL_PHRASE_CLAUSE_RE, ' ')
    )
  );
}

const EXPLICIT_AUTH_COMPLETION_RE =
  /^(?:(?:ok(?:ay)?|yes|yep|yeah|alright|sure)[.,!\s]+)?(?:all\s+done(?:\s+(?:now|here|thanks|thank\s+you|with\s+(?:the\s+|that\s+)?(?:grant|login|sign[ -]?in|auth))|\s*[,.\-—–]+\s*(?:thanks|thank\s+you|(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on)))?|done(?:\s+(?:now|here|thanks|thank\s+you|with\s+(?:the\s+|that\s+)?(?:grant|login|sign[ -]?in|auth)))?|(?:done|granted|approved|renewed)\s*[,.\-—–]+\s*(?:thanks|thank\s+you|(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on))|approved(?:\s+it)?|granted(?:\s+it)?|completed(?:\s+it)?|renewed(?:\s+it)?|all\s+set|signed\s+in|logged\s+in|re-?authenticated|re-?authed|carry\s+on|continue|proceed|go\s+ahead|resolved|fixed|try\s+(?:now|again))[.!\s]*$|^(?:all\s+done|done|granted|approved|renewed)[.,!\s\-—–]+(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on|thanks|thank\s+you)\b|^(?:ok(?:ay)?)[.,!\s\-—–]+(?:please\s+)?(?:try\s+(?:now|again)|(?:all\s+)?done)\b|\b(?:signed\s+in|logged\s+in|re-?authenticated|re-?authed|carry\s+on|(?:i\s+)?(?:approved|granted|completed|finished|renewed|did)\s+(?:it|that|this|(?:the\s+|that\s+|this\s+|my\s+)?(?:aws|sso|oauth|grant|login|sign[ -]?in|auth(?:entication)?|access))|(?:added|updated|set|rotated|saved)\s+(?:the\s+)?(?:api\s+)?(?:key|token|secret|credentials?)|(?:aws|sso|oauth|grant|login|sign[ -]?in|account|session|auth(?:entication)?|access)\s+(?:is\s+)?(?:done|completed?|approved|granted|renewed|active|working|ready|fixed|resolved)|(?:it(?:['’]?s|s|\s+is)|that(?:['’]?s|s|\s+is)|i(?:['’]?m|\s+am))\s+(?:all\s+)?(?:done|signed\s+in|logged\s+in|all\s+set|re-?authenticated))\b/i;

export function isExplicitAuthCompletion(message: string): boolean {
  const text = message.trim().replace(/\s+/g, ' ');
  if (!text || /^see the attached files\.?$/i.test(text)) return false;
  if (isAuthFollowUp(text)) return false;
  return EXPLICIT_AUTH_COMPLETION_RE.test(text);
}

/**
 * Questions, clarifications, status pings, or explicit keep-open directives that apply to any
 * card kind (including ordinary decision cards) without blocking legitimate answers like
 * "Use Postgres instead of MySQL" or "Don't deploy, merge only".
 */
export function isGeneralFollowUp(message: string): boolean {
  const text = message.trim().replace(/\s+/g, ' ');
  if (/^(?:status|updates?)[.!]*$/i.test(text)) return true;
  if (/\b(?:clarif(?:y|ication)|without approval|still broken|(?:do not|don't) mark|any updates?|status update)\b/i.test(text)) return true;
  if (isDecisionDeferral(text)) return true;
  if (/[?？]/.test(text)) return true;
  if (/^(?:how|when|where|which|what|why|is|are|does|did|(?:can|could|would|will)\s+(?:you|we|i|they|it)|do\s+(?:you|we|i|they))\b/i.test(text)) return true;
  return false;
}

export function isAuthFollowUp(message: string): boolean {
  const text = message.trim().replace(/\s+/g, ' ');
  if (isGeneralFollowUp(text)) return true;
  if (NEGATIVE_OR_UNRESOLVED_AUTH_RE.test(text)) return true;
  if (/\b(?:expir(?:ed|ing)|timed? out|no longer works?|does(?:n't| not) work)\b/i.test(text)) return true;
  const asksForLink = /\b(?:new|latest|updated|fresh|another|replacement|refresh(?:ed)?|renew|regenerate|resend|reissue|re-send|send|share|generate|retry)\b/i;
  return asksForLink.test(text) && /\b(?:links?|urls?|codes?|sign[ -]?in|log[ -]?in)\b/i.test(text);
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
  const lines = tail.split(/\r?\n/).map((l) => l.trim()
    .replace(/^\*\*(NEEDS YOU|DONE|RUNNING|FAILED)\*\*$/, '$1')
    .replace(/^\*\*(Needs operator|Default)(?::\*\*|\*\*:)\s*/i, '$1: '));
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
  let currentDef: string | null = null;
  let hadExplicitAskLine = false;

  const pushAskWithDefault = (ask: string, rawDef: string | null) => {
    const defInfo = classifyDefaultAction(rawDef, ask);
    const combined = `${defInfo.defaultAction} ${ask}`;
    const deadlineAt = parseDeadlineToIso(combined, anchorIso);
    const deadlinePkt = extractDeadlineLabel(combined);
    items.push({
      itemNumber: items.length + 1,
      ask,
      defaultAction: defInfo.defaultAction,
      hasDefault: defInfo.hasDefault,
      reversible: defInfo.reversible,
      deadlinePkt,
      deadlineAt,
    });
  };

  const flushCurrent = () => {
    if (currentAsk && !isNoOpAsk(currentAsk)) {
      pushAskWithDefault(currentAsk, currentDef);
    }
    currentAsk = null;
    currentDef = null;
  };

  for (let i = stateIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) {
      if (currentDef !== null) flushCurrent();
      continue;
    }
    if (/^---+$/.test(line) || line === 'NEEDS YOU' || line === 'DONE' || line === 'RUNNING' || line === 'FAILED') {
      flushCurrent();
      continue;
    }
    const askMatch = line.match(/^Needs operator:\s*(.+)$/i);
    if (askMatch) {
      hadExplicitAskLine = true;
      flushCurrent();
      currentAsk = askMatch[1].trim();
      continue;
    }
    const defMatch = line.match(/^Default:\s*(.+)$/i);
    if (defMatch) {
      const defText = defMatch[1].trim();
      if (currentAsk) {
        currentDef = currentDef ? `${currentDef} ${defText}` : defText;
      }
      continue;
    }
    if (currentDef !== null) {
      // Preserve wrapped continuation lines of Default: (e.g. "Default: Save a draft\nand email the team when ready").
      currentDef = `${currentDef} ${line}`.trim();
      continue;
    }
    if (currentAsk) {
      currentAsk = `${currentAsk} ${line}`.trim();
      continue;
    }
  }
  flushCurrent();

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
          const defInfo = classifyDefaultAction(subRawDef, subAsk);
          const subCombined = `${defInfo.defaultAction} ${subAsk}`;
          const ownIso = parseDeadlineToIso(subCombined, anchorIso);
          const ownPkt = extractDeadlineLabel(subCombined);
          expanded.push({
            itemNumber: i + 1,
            ask: subAsk,
            defaultAction: defInfo.defaultAction,
            hasDefault: defInfo.hasDefault,
            reversible: defInfo.reversible,
            deadlinePkt: ownPkt ?? (!inlineDefs && defInfo.hasDefault ? closingDeadlinePkt : null),
            deadlineAt: ownIso ?? (!inlineDefs && defInfo.hasDefault ? closingDeadlineAt : null),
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
    /\*\*Draft for ([^,\n*]+),\s*([^*\n]+)\*\*\s*\n+([\s\S]*?)(?=\n(?:Used:|Assumed:|(?:\*\*)?(?:NEEDS YOU|DONE)|\*\*Draft for)|$)/g;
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
  const isUrgent = /\b(urgent|asap|overdue|blocked|outage|incident|revoke|expir(?:es|ing|ed))\b/.test(low);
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
    /\b(?:send|reply|message|ask|ping|text|contact|notify|tell|update|confirm|check\s+with|reach\s+out|follow\s+up)\b[^.\n]{0,60}\bon\s+(?:whatsapp|missive|email|gmail|zoho)\b/.test(
      low
    ) ||
    (!isInternalCodeReply && /\breply\s+to\s+[a-z0-9@._-]{2,}\b/.test(low)) ||
    /\b(?:approve\s+(?:a\s+|the\s+|this\s+)?draft|review\s+and\s+send|confirm\s+sending|ready\s+to\s+send|ok\s+to\s+send)\b/.test(
      low
    )
  ) {
    return { kind: 'outbound_draft', priority: isUrgent ? 'urgent' : 'high' };
  }
  if (
    /\b(?:sign[ -]?in|log[ -]?in|sso|oauth|reauth|re-?authenticate|search\s+console|2fa|otp|productionmaintenance)\b/.test(
      low
    ) ||
    /\baws\b[^.\n]{0,40}\b(?:sign[ -]?in|log[ -]?in|sso|grant|auth|console|session|credentials?|access|profile|login)\b|\b(?:sign[ -]?in|log[ -]?in|sso|grant|auth|console|session|credentials?|access|file)\b[^.\n]{0,40}\baws\b/.test(
      low
    ) ||
    /\b(?:grant\s+(?:the\s+|my\s+|our\s+|[\w-]+\s+){0,3}(?:access|permission|role|approval|aws|sso)|(?:file|approve|renew|extend)\s+(?:the\s+|a\s+)?(?:[\w-]+\s+){0,3}grant)\b/.test(
      low
    ) ||
    /\b(?:rotate|revoke|renew|refresh|expired|missing|provide|enter|paste|re-?enter|unlock|add|share|set|configure)\b[^.\n]{0,40}\b(?:api\s+key|credential|secret|password|(?<!design[\s-]|color[\s-]|css[\s-]|context[\s-]|input[\s-]|output[\s-]|prompt[\s-]|max[\s-])token(?![\s-]+(?:bucket|limit|budget|count|window|usage|length|size|rate|cost)))\b|\b(?:api\s+key|credential|secret|(?<!design[\s-]|color[\s-]|css[\s-]|context[\s-]|input[\s-]|output[\s-]|prompt[\s-]|max[\s-])token(?![\s-]+(?:bucket|limit|budget|count|window|usage|length|size|rate|cost)))\b[^.\n]{0,30}\b(?:expired|invalid|revoked|missing|required)\b/.test(
      low
    )
  ) {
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
  const norm = keyText.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 140);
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

export async function runT3Sql<T>(
  config: RuntimeConfig,
  query: string
): Promise<{ rows: T[]; error: string | null }> {
  try {
    const { stdout } = await execFileAsync(
      config.t3HistoryBin,
      ['sql', '--json', '--max-rows', '400', '--timeout', '15', query],
      { maxBuffer: 12 * 1024 * 1024, timeout: 20000 }
    );
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed)
      ? { rows: parsed as T[], error: null }
      : { rows: [], error: 'Invalid T3 history response' };
  } catch (err: unknown) {
    const e = err as { code?: number; stderr?: string; stdout?: string; message?: string };
    const stderr = (e.stderr ?? '').trim();
    const stdout = (e.stdout ?? '').trim();
    // t3-history sql exits with code 1 and empty stderr when a valid SELECT returns 0 rows
    if (e.code === 1 && !stderr && (!stdout || stdout === '[]')) {
      return { rows: [], error: null };
    }
    // Errors can include a CLI command or a fragment of the response.
    return { rows: [], error: 't3-history sql failed' };
  }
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
    `SELECT title FROM orchestration_v2_projection_threads WHERE thread_id = '${escaped}' LIMIT 1`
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

interface RawThreadRow {
  thread_id: string;
  project_id: string;
  title: string;
  provider_instance_id: string | null;
  default_provider: string;
  updated_at: string;
  payload_json: string;
  msg_count: number;
  total_threads: number;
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
  run_id?: string | null;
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
      json_extract(payload_json, '$.runId') AS run_id,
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
      runId: m.run_id,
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
  if (res.error || res.rows.length === 0) return null;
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
 * Positive-evidence check for open/snoozed T3 thread IDs: returns ONLY thread IDs that T3
 * explicitly reports as non-user-opened (agent/scheduled/subagent/excluded/meta).
 * Never closes threads due to pagination caps or archived/unseen status alone.
 */
export async function findNonUserThreadIds(
  config: RuntimeConfig,
  threadIds: string[]
): Promise<Set<string>> {
  const nonUser = new Set<string>();
  const validIds = Array.from(new Set(threadIds)).filter((id) => isValidThreadId(id));
  if (validIds.length === 0) return nonUser;

  for (let i = 0; i < validIds.length; i += 50) {
    const chunk = validIds.slice(i, i + 50);
    const idList = chunk.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const res = await runT3Sql<{
      thread_id: string;
      title: string | null;
      created_by: string | null;
      parent_id: string | null;
      lineage_parent_id: string | null;
    }>(
      config,
      `SELECT
        thread_id,
        title,
        json_extract(payload_json, '$.createdBy') AS created_by,
        json_extract(payload_json, '$.parentThreadId') AS parent_id,
        json_extract(payload_json, '$.lineage.parentThreadId') AS lineage_parent_id
      FROM orchestration_v2_projection_threads
      WHERE thread_id IN (${idList})`
    );
    if (res.error) continue;
    for (const r of res.rows) {
      const title = r.title ?? '';
      const isNonUserOrigin =
        r.created_by !== 'user' ||
        Boolean(r.parent_id) ||
        Boolean(r.lineage_parent_id) ||
        r.thread_id.startsWith('thread:project:') ||
        r.thread_id.startsWith('thread:delegated-task:') ||
        r.thread_id.startsWith('thread:subagent:') ||
        isExcludedThreadTitle(config, title) ||
        isMetaThreadTitle(config, title);
      if (isNonUserOrigin) {
        nonUser.add(r.thread_id);
      }
    }
  }
  return nonUser;
}

export interface LatestHumanMessageInfo {
  messageId: string;
  createdAt: string;
  text: string;
}

export interface T3CollectionResult {
  coverage: T3Coverage;
  pullRequestsByThread: Map<string, PullRequestState[]>;
  cards: Omit<InboxCard, 'id' | 'updatedAt'>[];
  workstreams: Workstream[];
  projects: T3Project[];
  projectsOk: boolean;
  draftComms: CommsItem[];
  providerRuns24h: Map<string, { runs: number; failed: number }>;
  latestHumanReplyByThread: Map<string, string>;
  latestHumanMessageByThread: Map<string, LatestHumanMessageInfo>;
  latestAuthConfirmByThread: Map<string, string>;
  /** Human reply timestamp on threads where the agent already moved past the reply into a later closing block (e.g. RUNNING). */
  latestProgressAfterReplyByThread: Map<string, string>;
  latestDoneAtByThread: Map<string, string>;
  t3Error: string | null;
}

export interface DispatchedReplyRecord {
  id?: string;
  messageHash: string;
  messageId: string | null;
  createdAtMs: number;
}

export type DispatchedRepliesByThread = Map<string, DispatchedReplyRecord[]>;

const DISPATCH_MATCH_BACKWARD_MS = 15_000;
const DISPATCH_MATCH_FORWARD_MS = 10 * 60_000;
const THREAD_MSG_WINDOW_SIZE = 60;

export function findDispatchedMessageIndices(
  messages: { message_id: string; role: string; created_by: string | null; created_at: string; text: string | null }[],
  dispatched: DispatchedReplyRecord[] | undefined,
  windowFull = messages.length >= 30 // Older callers supplied 30-message windows.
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

  // If the fetched window is full, any dispatch older than the earliest message in the window
  // already scrolled off; skip it in Pass 2 so a later direct T3 message with identical text is never swallowed.
  const earliestWindowMs =
    windowFull ? Date.parse(messages[0]?.created_at ?? '') : NaN;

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
  dispatchedRepliesByThread: DispatchedRepliesByThread = new Map(),
  runtimeThreadIds: ReadonlySet<string> = new Set(),
  openThreadIds: readonly string[] = [],
  options?: { reconcileCards?: boolean }
): Promise<T3CollectionResult> {
  const since14d = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
  const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const titleExclSql = buildSqlExclusionClauses(config, 't.title');
  const parentTitleExclSql = buildSqlExclusionClauses(config, 'pt.title');

  const coverage: T3Coverage = {
    incomplete: true, threadsScanned: 0, threadsOmitted: 0, messageWindowsTruncated: 0, asksOmitted: 0,
  };
  const pullRequestsByThread = new Map<string, PullRequestState[]>();
  const priorityIds = [...new Set([...openThreadIds, ...runtimeThreadIds])].filter(isValidThreadId)
    .slice(0, 200).map((id) => "'" + id + "'").join(',') || 'NULL';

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
      COUNT(*) OVER () AS total_threads,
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
    ORDER BY CASE
      WHEN t.thread_id IN (${priorityIds}) OR json_extract(t.payload_json, '$.pendingRequestCount') > 0 THEN 0
      WHEN EXISTS (SELECT 1 FROM (
          SELECT m.payload_json FROM orchestration_v2_projection_messages m
          WHERE m.thread_id = t.thread_id AND m.role = 'assistant' ORDER BY m.created_at DESC LIMIT ${THREAD_MSG_WINDOW_SIZE}
        ) WHERE payload_json LIKE '%NEEDS YOU%') THEN 1
      WHEN json_extract(t.payload_json, '$.pinned') OR json_extract(t.payload_json, '$.openPullRequestCount') > 0 THEN 2
      ELSE 3 END, t.updated_at DESC, t.thread_id
    LIMIT 200`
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
      latestHumanMessageByThread: new Map(),
      latestAuthConfirmByThread: new Map(),
      latestProgressAfterReplyByThread: new Map(),
      latestDoneAtByThread: new Map(),
      coverage, pullRequestsByThread, t3Error: threadsRes.error,
    };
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

  // Six threads of 60 messages fit under the history reader's 400-row cap.
  const topThreads = activeThreads.filter((t) => isValidThreadId(t.thread_id));
  coverage.threadsOmitted = Math.max(0, Number(threadsRes.rows[0]?.total_threads ?? 0) - threadsRes.rows.length);
  const cards: Omit<InboxCard, 'id' | 'updatedAt'>[] = [];
  const workstreams: Workstream[] = [];
  const draftComms: CommsItem[] = [];
  const latestHumanReplyByThread = new Map<string, string>();
  const latestHumanMessageByThread = new Map<string, LatestHumanMessageInfo>();
  const latestAuthConfirmByThread = new Map<string, string>();
  const latestProgressAfterReplyByThread = new Map<string, string>();
  const latestDoneAtByThread = new Map<string, string>();

  if (topThreads.length === 0) {
    coverage.incomplete = coverage.threadsOmitted > 0;
    return {
      cards,
      workstreams,
      projects,
      projectsOk: !projectsRes.error,
      draftComms,
      providerRuns24h,
      latestHumanReplyByThread,
      latestHumanMessageByThread,
      latestAuthConfirmByThread,
      latestProgressAfterReplyByThread,
      latestDoneAtByThread,
      coverage, pullRequestsByThread, t3Error: null,
    };
  }

  const msgsByThread = new Map<string, RawMsgRow[]>();
  const THREAD_BATCH_SIZE = Math.floor(400 / THREAD_MSG_WINDOW_SIZE);
  const withMessages = topThreads.filter((thread) => thread.msg_count !== 0);
  for (let b = 0; b < withMessages.length; b += THREAD_BATCH_SIZE) {
    const batch = withMessages.slice(b, b + THREAD_BATCH_SIZE);
    const idList = batch.map((t) => `'${t.thread_id.replace(/'/g, "''")}'`).join(',');
    const batchRes = await runT3Sql<RawMsgRow>(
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
      WHERE rn <= ${THREAD_MSG_WINDOW_SIZE}
      ORDER BY thread_id, created_at ASC`
    );

    if (batchRes.error) {
      return {
        cards: [],
        workstreams: [],
        projects,
        projectsOk: !projectsRes.error,
        draftComms: [],
        providerRuns24h,
        latestHumanReplyByThread,
        latestHumanMessageByThread,
        latestAuthConfirmByThread,
        latestProgressAfterReplyByThread,
        latestDoneAtByThread,
        coverage, pullRequestsByThread, t3Error: batchRes.error,
      };
    }

    for (const m of batchRes.rows) {
      const arr = msgsByThread.get(m.thread_id) ?? [];
      arr.push(m);
      msgsByThread.set(m.thread_id, arr);
    }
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
    const activeOptions = readT3Options(modelSelection.options);

    // Open PRs from thread payload (T3 stores state and CI/review details under pr.snapshot)
    const rawPrs = Array.isArray(payload.pullRequests)
      ? (payload.pullRequests as Record<string, unknown>[])
      : [];
    const openPrs: OpenPullRequest[] = normalizeOpenPullRequests(rawPrs, config);
    const tracked = trackedPullRequests(rawPrs);
    pullRequestsByThread.set(th.thread_id, tracked);
    coverage.threadsScanned++;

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
      dispatchedRepliesByThread.get(th.thread_id),
      threadMsgs.length >= THREAD_MSG_WINDOW_SIZE
    );
    // Pure housekeeping directives (status check-ins, lane toggles, inbox echoes) never count as
    // answering an open ask. Ordinary answers like "Use Postgres, and can you rebase first?" DO
    // answer normal decision asks, while auth_grant cards separately require explicit auth completion.
    const isPureStatusOrLaneHousekeeping = (txt: string): boolean => {
      const trimmed = txt.trim().replace(/\s+/g, ' ');
      return (
        /^(?:status|updates?|eta|ping|checking\s+in|any\s+updates?(?:\s+on\s+(?:this|that|it))?|update\s+and\s+eta|status\s+update|update\s+me(?:\s+on(?:\s+the)?\s+status)?|are\s+you\s+(?:done|there)|hello[?!.,\s]*(?:are\s+you\s+there)?|anything\s+blocked(?:\s+on\s+me)?|what\s+do\s+you\s+need(?:\s+from\s+me)?|what(?:['’]?s|\s+is)\s+left|what(?:['’]?s|\s+is)\s+(?:the\s+)?(?:current\s+)?status|how(?:['’]?s|\s+is)\s+(?:it|this|that)\s+going|where\s+are\s+we(?:\s+on\s+this)?)[.!?]*$/i.test(
          trimmed
        ) ||
        /^all\s+done\s*[?!]*\?[?!]*$/i.test(trimmed) ||
        /^(?:use\s+|switch(?:\s+to)?\s+)?(?:min|max)\s+lane[.!]*$/i.test(trimmed) ||
        /^Sent message to .+\.$/i.test(trimmed) ||
        /^Revise the draft for /i.test(trimmed) ||
        /^Go with your default:/i.test(trimmed) ||
        /^Confirmed sent\.$/i.test(trimmed)
      );
    };

    const isHousekeepingText = (txt: string): boolean => {
      const trimmed = txt.trim().replace(/\s+/g, ' ');
      return (
        isPureStatusOrLaneHousekeeping(trimmed) ||
        /\b(?:without approval|(?:do not|don['’]?t) mark)\b/i.test(trimmed)
      );
    };

    const isUnresolvedProgressFollowUp = (txt: string): boolean => {
      // Strip optional lane prefix and server-appended "Attached files:" block before evaluating
      // so file-only inbox replies ("See the attached files.\n\nAttached files:\n- ...") never
      // count as a substantive progress reply that closes an open sign-in card.
      const withoutAttachments = txt
        .replace(/\n\nAttached files:\n[\s\S]*$/i, '')
        .replace(/^(?:min|max)\s+lane\s*\n\n/i, '');
      const trimmed = withoutAttachments.trim().replace(/\s+/g, ' ');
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
    };

    let lastHumanIdx = -1;
    let lastAuthConfirmIdx = -1;
    for (let i = threadMsgs.length - 1; i >= 0; i--) {
      if (threadMsgs[i].role !== 'user' || threadMsgs[i].created_by !== 'user') continue;
      const msgText = threadMsgs[i].text ?? '';
      if (dispatchedIndices.has(i)) continue;
      if (lastAuthConfirmIdx === -1 && isExplicitAuthCompletion(msgText)) {
        lastAuthConfirmIdx = i;
        latestAuthConfirmByThread.set(th.thread_id, threadMsgs[i].created_at);
      }
      if (lastHumanIdx === -1 && !isHousekeepingText(msgText) && !isDecisionDeferral(msgText)) {
        lastHumanIdx = i;
        latestHumanReplyByThread.set(th.thread_id, threadMsgs[i].created_at);
        latestHumanMessageByThread.set(th.thread_id, {
          messageId: threadMsgs[i].message_id,
          createdAt: threadMsgs[i].created_at,
          text: msgText,
        });
      }
      if (lastHumanIdx !== -1 && lastAuthConfirmIdx !== -1) break;
    }

    // Track explicit DONE closing blocks AND per-RUNNING causal progress pairs across the fetched
    // window. An earlier auth_grant clears on later progress ONLY when an unblocked RUNNING block
    // (no Needs operator ask, and prose does not request/await/require sign-in) immediately follows
    // a substantive, non-negative operator reply (with no unresolved/negative/hold/keep-open human
    // reply sitting between that reply and the RUNNING block). Evaluating per RUNNING block ensures
    // a later unrelated question AFTER the RUNNING block never resurrects an already-resolved ask.
    const agentStillNeedsAuthRe =
      /\b(?:still\s+(?:needs?|waiting\s+(?:for|on)|requires?|blocked\s+on|pending)|please\s+(?:sign[- ]?in|log[- ]?in|re-?auth(?:enticate)?|approve|grant|complete\s+(?:the\s+)?(?:sign[- ]?in|log[- ]?in|auth|grant))|waiting\s+(?:for|on)\s+(?:you\s+to\s+|your\s+)?(?:[\w-]+\s+){0,3}(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|re-?auth|approval)|blocked\s+until\s+(?:you(?:['’]?(?:re|ve)|\s+(?:are|have))?\s+)?(?:[\w-]+\s+){0,3}(?:sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|re-?auth(?:ed|enticated?)?|approv(?:e|ed)|grant(?:ed)?|auth(?:orized|enticated))|(?:cannot|can['’]?t|unable\s+to)\s+(?:continue|proceed|deploy|run|access|connect|fetch)\s+(?:until|without)\s+(?:you(?:['’]?(?:re|ve)|\s+(?:are|have))?\s+)?(?:[\w-]+\s+){0,3}(?:sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|re-?auth(?:ed|enticated?)?|approv(?:e|ed)|grant(?:ed)?|auth)|(?:once|after|when)\s+you\s+(?:(?:are|have)\s+(?:sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|re-?auth(?:ed|enticated?)?|approv(?:e|ed)|grant(?:ed)?)|sign[- ]?in|log[- ]?in|re-?auth(?:enticate)?|approve|complete\s+(?:the\s+)?(?:sign[- ]?in|log[- ]?in))|(?:once|after|when)\s+you['’](?:re|ve)\s+(?:signed[- ]?in|logged[- ]?in|re-?auth(?:ed|enticated)|approved|granted)|(?:session|token|login|sign[- ]?in|sso|oauth|auth(?:entication)?|credentials?)\s+(?:has\s+|is\s+)?expired\b|(?:sign[- ]?in|log[- ]?in)\s+again\b|you(?:['’]?re|\s+are)\s+not\s+(?:yet\s+)?(?:signed[- ]?in|logged[- ]?in|authenticated|authorized)\b|(?:needs?|requires?|awaiting|pending|blocked\s+on)\s+(?:you\s+to\s+|your\s+|operator\s+)?(?:[\w-]+\s+){0,3}(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|device\s+code|re-?auth|credentials?)|(?:complete|finish)\s+(?:the\s+|your\s+)?(?:aws\s+|sso\s+|oauth\s+)?(?:sign[- ]?in|log[- ]?in|re-?auth(?:entication)?|grant))\b|\b(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|device\s+code)\b[^.\n]{0,35}\b(?:(?:is|was|has)\s+not|(?:isn['’]?t|wasn['’]?t|hasn['’]?t)|not)\s+(?:yet\s+)?(?:been\s+)?(?:complete(?:d)?|done|finished|granted|confirmed|verified|active|working)\b|(?<!\bno\s+)(?<!\bno\s+[a-z0-9_-]+\s+)\b(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|device\s+code)\b(?![^.\n]{0,35}\b(?:no\s+longer|not\s+(?:needed|required))\b)[^.\n]{0,35}\bstill\s+(?:needed|required|pending|missing|open|waiting)\b|(?<!\bno\s+)(?<!\bno\s+[a-z0-9_-]+\s+)\b(?:sign[- ]?in|log[- ]?in|auth(?:entication|orization)?|grant|device\s+code)\b(?![^.,;\n]{0,25}\b(?:no\s+longer|not\s+(?:needed|required))\b)[^.,;\n]{0,25}\b(?:(?:is|remains?)\s+)?(?:needed|required|pending|waiting)\b/i;
    let latestResolvedProgressHumanIdx = -1;
    let latestResolvedProgressRunningIdx = -1;
    for (let i = 0; i < threadMsgs.length; i++) {
      const msg = threadMsgs[i];
      if (msg.role !== 'assistant' || !msg.text) continue;
      const parsed = parseClosingBlock(msg.text);
      if (parsed) {
        if (parsed.state === 'DONE') {
          latestDoneAtByThread.set(th.thread_id, msg.created_at);
        } else if (
          parsed.state === 'RUNNING' &&
          parsed.items.length === 0 &&
          !agentStillNeedsAuthRe.test(msg.text)
        ) {
          // Find the latest non-status/non-lane human message before this unblocked RUNNING block.
          // Keep-open directives ("Do not mark this done yet", "without approval"), holds,
          // plain acknowledgements, questions, file-only replies, and negative follow-ups act as
          // barriers and do NOT qualify.
          let priorHumanIdx = -1;
          for (let j = i - 1; j >= 0; j--) {
            if (threadMsgs[j].role !== 'user' || threadMsgs[j].created_by !== 'user') continue;
            if (isPureStatusOrLaneHousekeeping(threadMsgs[j].text ?? '')) continue;
            priorHumanIdx = j;
            break;
          }
          if (
            priorHumanIdx !== -1 &&
            !isUnresolvedProgressFollowUp(threadMsgs[priorHumanIdx].text ?? '')
          ) {
            latestResolvedProgressHumanIdx = priorHumanIdx;
            latestResolvedProgressRunningIdx = i;
          }
        }
      }
    }
    if (latestResolvedProgressHumanIdx !== -1 && latestResolvedProgressRunningIdx > latestResolvedProgressHumanIdx) {
      latestProgressAfterReplyByThread.set(
        th.thread_id,
        threadMsgs[latestResolvedProgressHumanIdx].created_at
      );
    }
    const latestDoneMs = latestDoneAtByThread.has(th.thread_id)
      ? Date.parse(latestDoneAtByThread.get(th.thread_id)!)
      : NaN;

    // Only flag a truncated message window when older messages were cut off WITHOUT a closing DONE
    // boundary inside the scanned window, so finished long threads do not cause false warnings.
    if (th.msg_count > THREAD_MSG_WINDOW_SIZE && !latestDoneAtByThread.has(th.thread_id)) {
      coverage.messageWindowsTruncated++;
    }

    // Scan assistant messages after the applicable human cutoff:
    // - Normal asks clear on lastHumanIdx (ordinary answer) or DONE.
    // - Sign-in / auth_grant asks clear ONLY on lastAuthConfirmIdx (explicit completion) or DONE.
    const unresolvedAsks: { idx: number; block: ParsedClosingBlock }[] = [];
    let latestAsstBlock: ParsedClosingBlock | null = null;
    const latestDraftByKey = new Map<string, CommsItem>();
    const draftId = (contact: string, channel: string, body: string, askMsgId?: string | null) =>
      'draft_' +
      crypto
        .createHash('sha1')
        .update(
          `${th.thread_id}|draft|${contact.trim().toLowerCase()}|${normalizeCommsChannel(channel).toLowerCase()}|${askMsgId ?? ''}|${body.trim()}`
        )
        .digest('hex')
        .slice(0, 20);

    const scanStart = Math.min(lastHumanIdx, lastAuthConfirmIdx) + 1;
    for (let i = scanStart; i < threadMsgs.length; i++) {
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
          const primaryCheck = parsed.items[0]?.ask ?? msg.text.slice(0, 400);
          const inferred = inferCardKindAndPriority(parsed.state, primaryCheck, false);
          const isAuthAsk = inferred.kind === 'auth_grant';
          // An auth_grant ask clears on later progress only after a substantive, non-negative
          // operator reply followed by an unblocked RUNNING closing block.
          const supersededByLaterProgress =
            isAuthAsk &&
            latestResolvedProgressHumanIdx !== -1 &&
            i < latestResolvedProgressHumanIdx &&
            latestResolvedProgressRunningIdx > latestResolvedProgressHumanIdx;
          const answeredByHuman = isAuthAsk
            ? i <= lastAuthConfirmIdx || supersededByLaterProgress
            : i <= lastHumanIdx;
          if (!answeredByHuman) {
            unresolvedAsks.push({ idx: i, block: parsed });
          }
        }
      }

      // Always extract explicit **Draft for X, channel** blocks after the latest human reply.
      // Key by (contact, channel, normalized ask) so distinct asks stay separate (even with
      // identical 80-char openings), while revisions of the SAME ask or explicit discard/replace
      // corrections retire the superseded older draft cleanly.
      if (!completedByDone && i > lastHumanIdx) {
        const drafts = extractDraftBlocks(msg.text);
        const askKey = parsed
          ? (parsed.items.length > 1
              ? parsed.items.map((it) => it.ask).join('\n')
              : (parsed.items[0]?.ask ?? '')
            )
              .trim()
              .toLowerCase()
              .replace(/\s+/g, ' ')
          : '';
        const explicitReplace =
          /\b(?:discard|replace|supersede|ignore)\b[^.\n]{0,40}\b(?:old|previous|earlier|prior)\b[^.\n]{0,20}\bdraft\b|\buse\s+this\s+(?:one|draft)\s+instead\b/i.test(
            msg.text
          );
        for (const dr of drafts) {
          const normChannel = normalizeCommsChannel(dr.channel);
          const commId = draftId(dr.contact, normChannel, dr.body, msg.message_id);
          const recipientChannelPrefix = `${dr.contact.trim().toLowerCase()}::${normChannel.toLowerCase()}::`;
          if (explicitReplace) {
            for (const existingKey of Array.from(latestDraftByKey.keys())) {
              if (existingKey.startsWith(recipientChannelPrefix)) {
                latestDraftByKey.delete(existingKey);
              }
            }
          }
          const slotKey = askKey
            ? `${recipientChannelPrefix}ask:${askKey}`
            : `${recipientChannelPrefix}id:${commId}`;
          latestDraftByKey.set(slotKey, {
            id: commId,
            workspace,
            channel: normChannel,
            direction: 'outbound_draft',
            state: 'pending_review',
            sourceMessageId: msg.message_id,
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
    for (const draftItem of latestDraftByKey.values()) {
      draftComms.push(draftItem);
    }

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

      const rawItems = entry.block.items;
      const primaryAsk =
        rawItems[0]?.ask ??
        askMsg.text?.split(/\r?\n/).find((l) => l.trim().length > 12)?.trim().slice(0, 160) ??
        `${th.title} needs your input`;
      const extractedDrafts = extractDraftBlocks(askMsg.text ?? '');
      const hasDraft = extractedDrafts.length > 0;
      const primaryDraft = extractedDrafts[0] ?? null;

      // Classify EVERY item (not just items[0]) so a sensitive secondary item (auth_grant / outbound_draft)
      // can NEVER pass as reversible or be authorized by one-tap Take Default.
      const KIND_SEVERITY: Record<CardKind, number> = {
        auth_grant: 6,
        outbound_draft: 5,
        failed_run: 4,
        connector_alert: 4,
        pr_review: 3,
        decision: 2,
        tracker_triage: 1,
      };
      const PRIO_SEVERITY: Record<Priority, number> = {
        urgent: 4,
        high: 3,
        normal: 2,
        low: 1,
      };

      const baseClassified = inferCardKindAndPriority(
        entry.block.state as 'NEEDS YOU' | 'FAILED',
        primaryAsk,
        hasDraft
      );
      let kind: CardKind = baseClassified.kind;
      let priority: Priority = baseClassified.priority;

      const items: NeedsOperatorItem[] = rawItems.map((it, idx) => {
        const itemClass = inferCardKindAndPriority(
          entry.block.state as 'NEEDS YOU' | 'FAILED',
          `${it.ask} ${it.context ?? ''} ${it.defaultAction}`,
          false
        );
        if (KIND_SEVERITY[itemClass.kind] > KIND_SEVERITY[kind]) {
          kind = itemClass.kind;
        }
        if (PRIO_SEVERITY[itemClass.priority] > PRIO_SEVERITY[priority]) {
          priority = itemClass.priority;
        }
        const sensitiveItem =
          itemClass.kind === 'auth_grant' || itemClass.kind === 'outbound_draft';
        return {
          ...it,
          itemNumber: it.itemNumber ?? idx + 1,
          reversible: sensitiveItem ? false : it.reversible,
        };
      });

      const defaultEntries = items
        .map((it, idx) => ({ num: it.itemNumber ?? idx + 1, it }))
        .filter(({ it }) => it.hasDefault && it.defaultAction.trim().length > 0);
      const primaryDefault =
        items.length === 1
          ? (defaultEntries[0]?.it.defaultAction ?? null)
          : defaultEntries.length > 0
            ? defaultEntries.map(({ num, it }) => `${num}. ${it.defaultAction}`).join(' | ')
            : null;
      const deadlinePkt = items.find((it) => it.deadlinePkt)?.deadlinePkt ?? null;
      const dueAt =
        items
          .map((it) => it.deadlineAt)
          .filter((d): d is string => Boolean(d) && Number.isFinite(Date.parse(d!)))
          .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;

      // Outbound drafts & auth grants are never eligible for one-tap Take Default;
      // multi-item cards are only one-tap reversible when EVERY item has a real reversible default.
      const reversibleDefault =
        kind !== 'outbound_draft' &&
        kind !== 'auth_grant' &&
        items.length > 0 &&
        items.every((it) => Boolean(it.hasDefault) && Boolean(it.reversible) && it.defaultAction.trim().length > 0);

      const key = items.length > 1 ? items.map((item) => item.ask).join('\n') : primaryAsk;
      const fp = fingerprintAsk(th.thread_id, kind,
        key.length > 140 ? crypto.createHash('sha256').update(key).digest('hex') : key);
      if (seenFingerprints.has(fp)) continue;
      seenFingerprints.add(fp);

      candidates.push({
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
          pullRequests: tracked,
          ...(primaryDraft
            ? {
                draftId: draftId(
                  primaryDraft.contact,
                  primaryDraft.channel,
                  primaryDraft.body,
                  askMsg.message_id
                ),
                draftBody: primaryDraft.body,
                draftContact: primaryDraft.contact,
                draftChannel: normalizeCommsChannel(primaryDraft.channel),
              }
            : {}),
        },
      });
    }

    const closures =
      options?.reconcileCards === false
        ? new Map<(typeof candidates)[number], 'superseded_duplicate' | 'pr_merged' | 'pr_closed'>()
        : cardResolutions(candidates, pullRequestsByThread);
    let outstanding = 0;
    for (const card of candidates) {
      const reason = closures.get(card);
      if (reason) {
        cards.push({ ...card, status: 'done', resolutionNote: reason, resolutionReason: reason,
          resolvedAt: new Date().toISOString() });
        continue;
      }
      if (outstanding >= 10) {
        coverage.asksOmitted++;
        continue;
      }
      outstanding++;
      cards.push(card);
      for (const ask of card.items.length ? card.items.map((it) => it.ask) : [card.summary]) {
        if (!blockedOnMeSummary.includes(ask)) blockedOnMeSummary.push(ask);
      }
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
      runtimeThreadIds.has(th.thread_id) ||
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
        activeOptions,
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

  coverage.incomplete = coverage.threadsOmitted > 0 || coverage.messageWindowsTruncated > 0 || coverage.asksOmitted > 0;
  return {
    cards,
    workstreams,
    projects,
    projectsOk: !projectsRes.error,
    draftComms,
    providerRuns24h,
    latestHumanReplyByThread,
    latestHumanMessageByThread,
    latestAuthConfirmByThread,
    latestProgressAfterReplyByThread,
    latestDoneAtByThread,
    coverage, pullRequestsByThread, t3Error: null,
  };
}
