import type { NeedsOperatorItem } from '../types.js';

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

const DAY_TOKEN = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{4})?|today|tomorrow|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)(?=\b|T\d)/gi;
const CLOCK_TOKEN = /(?:\b|(?<=\dT))(\d{1,2})(?::(\d{2})(?::\d{2}(?:\.\d+)?)?|(?=\s*(?:am|pm)\b))(?:\s*(am|pm))?(?:[*_`]*\s*[*_`]*((?:GMT|UTC)?[+-]\d{2}:?\d{2}|PKT|UTC|GMT|Z|[EPCM][SD]T|BST|CET|CEST|AEST|AEDT|IST))?\b/gi;
const ZONE_HOURS: Record<string, number> = {
  PKT: 5, UTC: 0, GMT: 0, Z: 0, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6,
  PST: -8, PDT: -7, BST: 1, CET: 1, CEST: 2, AEST: 10, AEDT: 11, IST: 5.5,
};
const STRONG_FINISH_CUE = /\b(?:by|before|due|deadline|no later than)\s*:?\s*(?:(?:on|at)\s*)?[`"'*_(\[]*$/i;
const UNTIL_FINISH_CUE = /\buntil\s*:?\s*(?:(?:on|at)\s*)?[`"'*_(\[]*$/i;
const BACKGROUND_UNTIL_CUE = /\b(?:runs?|running|lasts?|lasting|continues?|continuing|stays?\s+open|scheduled|active|ongoing)\s+until\s*(?:(?:on|at)\s*)?[`"'*_(\[]*$/i;
const FINISH_CUE = /\b(?:by|before|until|due|deadline|no later than)\s*:?\s*(?:(?:on|at)\s*)?[`"'*_(\[]*$/i;
const START_CUE = /\b(?:from|since|starting|starts?|started|began|opened|merged|verified|shipped|deployed|published|created|ran|checked|landed|completed|finished|ended|stopped|arrived|occurred|happened|took\s+place|tested|last\s+update(?:d)?|updated|sent|posted|logged|recorded|captured|saved|built|generated|synced|exported|imported|fetched|no earlier than|not before|no sooner than)\s*(?:(?:was|were)\s+)?(?:yesterday\s+)?(?:(?:on|at)\s*)?(?:(?:this|next|the)\s+)?[`"'*_(\[]*$/i;
const PAST_EVENT_CUE = /\b(?:failed|crashed|broke|timed\s+out|expired|previous\s+deadline\s+was|deadline\s+was)\s*(?:yesterday\s+)?(?:(?:on|at|before|by|around)\s*)?[`"'*_(\[]*$|\byesterday\s*(?:(?:on|at|before|by|around)\s*)?[`"'*_(\[]*$/i;
const CANCELLED_DEADLINE_SENTENCE_RE =
  /\bdeadline(?:\s+(?:of|at|for|on)\s+[^,;.\n]{1,25})?\s+(?:was|is|has\s+been)\s+(?:cancelled|canceled|removed|dropped|lifted|waived|cleared|revoked)\b|\b(?:cancelled|canceled|removed|dropped|lifted|waived)\s+(?:the\s+)?(?:[\w: -]{0,20}\s+)?deadline\b/i;
const NON_URGENT_NOW_SENTENCE_RE =
  /\b(?:no\s+(?:deadline|rush|hurry|time\s+limit|need\s+to|action\s+(?:is\s+)?(?:needed|required))|(?:do|does|did)\s+not\s+(?:need|have)\s+to|don['’]?t\s+(?:need|have)\s+to|not\s+(?:needed|required)\s+(?:right\s+)?now|(?:is|are|was|were|seems?|looks?)\s+(?:ready|live|available|done|complete|completed|finished|open|closed|running|pending|active|green|healthy|working|fixed|resolved|clear|set|up)\s+(?:right\s+)?now)\b/i;
const IMMEDIATE_DECISION_CUE =
  /\b(?:(?:need(?:s|ed)?|require[sd]?|want(?:s)?)\s+(?:your\s+|an?\s+|operator\s+)?(?:decision|approval|answer|reply|response|confirmation|input|sign[- ]?off|choice|this|it)\s+(?:right\s+)?(?:now|immediately|asap)|(?:please\s+|kindly\s+)?(?:decide|approve|confirm|answer|reply|respond|choose|pick|select|grant|sign[- ]?in|log[- ]?in|authorize|review)(?:\s+(?:on\s+|for\s+)?(?:this|that|it|(?:the|this|that|my|our|your)\s+[\w-]+(?:\s+[\w-]+)?))?\s+(?:right\s+)?(?:now|immediately|asap)|(?:decision|approval|answer|reply|confirmation|input|sign[- ]?off)\s+(?:is\s+)?(?:needed|required)\s+(?:right\s+)?(?:now|immediately|asap))\b/i;
const NON_DEADLINE_TODAY_PREFIX =
  /(?:earlier|so\s+far|as\s+of|for|not|since|from)\s+[`"'*_(\[]*$|\b(?:started|failed|passed|merged|updated|created|opened|closed|happened|landed|ran|checked|received|completed|finished|occurred|broke|crashed|expired|timed\s+out|shipped|deployed|built|sent|published|released|fixed|reported|flagged|filed|was|were|did|had)\s+(?:[^.!?,;]{0,30}\s+)?[`"'*_(\[]*$/i;

const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
// "every Monday", "nightly at 02:00": something that comes back is no deadline.
const RECURRING_DAY = /\b(?:every|each)\s+(?:(?:other|second|single)\s+)?[`"'*_(\[]*$/i;
const RECURRING_CLOCK = new RegExp(
  `\\b(?:(?:every|each)\\s+(?:(?:other|second|single)\\s+)?(?:day|morning|afternoon|evening|night|week|month|hour|weekday|${WEEKDAY})|` +
    `daily|nightly|weekly|monthly|hourly|weekdays|weekends|${WEEKDAY}s)\\s+(?:(?:on|at|by|before|around)\\s+)?[\`"'*_(\\[]*$`,
  'i'
);
// "closed on Friday" says how things are, not when something happens.
const STATE_ON_DAY = /\b(?:closed|open|shut|off|away|free|busy)\s+on\s+[`"'*_(\[]*$/i;
const QUOTED = /"[^"\n]{1,200}"|\u201c[^\u201d\n]{1,200}\u201d|\u00ab[^\u00bb\n]{1,200}\u00bb/g;
const REASON = /\b(?:because|since)\b[^,;.]*/gi;
const TIME_WORDS = /\b(?:on|at|by|before|after|until|from|to|and|or|due|deadline|no|earlier|later|than|the|this|next|finish)\b/gi;

const DECIDES =
  'approve|confirm|decide|answer|reply|respond|choose|pick|select|sign|log\\s+in|grant|review|authori[sz]e|accept|reject|allow';
const ACTS =
  'send|pay|call|open|run|give|tell|share|provide|enter|paste|upload|add|set|create|connect|install|start|stop|restart|renew|file|submit|' +
  'book|order|buy|cancel|delete|remove|move|update|merge|publish|post|ship|deploy|test|check|try|read|write|fill|finish|complete|join|' +
  'meet|bring|return|visit|scan|turn|switch|make|let|do|take|get|hand|deliver|collect|print|put|fix';
const POLITE = '(?:(?:please|kindly|now|then|also|just|and)\\s+)*';
const STARTS_WITH_DECISION = new RegExp(`^${POLITE}(?:${DECIDES})\\b`, 'i');
const STARTS_WITH_ACTION = new RegExp(`^${POLITE}(?:${DECIDES}|${ACTS})\\b`, 'i');
const ASKS_THE_PERSON = new RegExp(
  `\\b(?:(?:can|could|would|will)\\s+you\\b(?!\\s+(?:like|prefer|rather|want|say|expect|mind\\s+if)\\b)|(?:please|kindly)\\b)\\s*${POLITE}[\\w-]*|` +
    '\\byour\\s+(?:answer|decision|approval|reply|response|confirmation|input|choice|ok(?:ay)?|sign-?off|go-?ahead)\\b',
  'i'
);
// "Confirm the slot on Friday at 10:00": the time is part of what is confirmed, so only "by" and its like count.
const ABOUT_A_FACT = /\b(?:confirm|decide|choose|pick|select|check|verify|say|tell|see|look|find|read|name|explain|note|remember)$/i;
// "whether the cafe closes by 18:00" is about the cafe. "If you agree by 18:00" is about the person.
const FACT = /\b(?:(?:whether|if)(?!\s+(?:possible|needed|you|i|we)\b)|that\s+(?:the|an?|it|we|our|all|every|each|these|they|there|no)\b)/i;
const NEEDED = /\b(?:need|needed|required|wanted|due)\b/i;
const CONDITION = /^(?:if|when|while|once|after|since|as|although|though|because|given|unless|until)\b/i;
// Between "confirm" and "today": "confirm the budget today", but not "confirm the shop is open today".
const FEW_WORDS = /^(?:\s+(?!(?:is|are|was|were|be|has|have)\b)[\w'-]+){0,3}\s+$/i;
const MARKERS = /^[\s>*#_`"'\u201c(\[-]*(?:\d{1,2}[.)]\s+)?/;

/**
 * Which line of a closing block a text is. The default says when the agent goes on, so a time in it
 * counts. In the ask only a stated deadline does, and the time the person is asked to act. In free
 * text every time counts.
 */
type Line = 'ask' | 'default' | 'text';

/** From this rank on, words such as "by", "before" or "until" mark the time as a deadline. */
const STATED = 5;

interface DeadlineToken {
  label: string;
  day?: string;
  clock?: RegExpMatchArray;
}

interface DeadlineReading {
  token: DeadlineToken;
  rank: number;
}

const isTimeOnly = (text: string) =>
  !/[\p{L}\p{N}]/u.test(text.replace(CLOCK_TOKEN, ' ').replace(DAY_TOKEN, ' ').replace(TIME_WORDS, ' '));

/** A quoted text is something to write or say, so a time in it is not the agent's own. A quoted time is. */
const withoutQuotes = (text: string) => text.replace(QUOTED, (quoted) => (isTimeOnly(quoted) ? quoted : ' '));

interface Scope {
  text: string;
  /** The lowest rank that counts in the text. */
  lowest: number;
  /** Where the words end that tell the person what to do, such as "can you approve", or null. */
  asked: number | null;
}

/** The part of an ask's sentence that can hold its deadline, or null. */
function askScope(sentence: string): Scope | null {
  const text = sentence.replace(MARKERS, '');
  const question = /[?\uff1f][^\p{L}\p{N}]*$/u.test(text);
  // "On Friday, approve the change" starts with "approve".
  const comma = text.indexOf(',');
  const lead = comma > 0 && isTimeOnly(text.slice(0, comma)) ? text.slice(comma + 1).trimStart() : text;
  const request = text.match(ASKS_THE_PERSON) ?? lead.match(question ? STARTS_WITH_DECISION : STARTS_WITH_ACTION);
  if (request) {
    const asked = text.indexOf(request[0]) + request[0].length;
    const fact = text.slice(asked).search(FACT);
    return {
      text: fact < 0 ? text : text.slice(0, asked + fact),
      lowest: ABOUT_A_FACT.test(request[0]) ? STATED : 0,
      asked,
    };
  }
  if (!question) return { text, lowest: isTimeOnly(text) || NEEDED.test(text) ? 0 : STATED, asked: null };
  // Any other question holds the times it asks about. A deadline can stand before it: "Decision
  // needed by 18:00: ship A or B?", "By 18:00, which plan do you want?"
  const end = text.search(/[,:;]\s/);
  if (end < 0 || CONDITION.test(text)) return null;
  const before = text.slice(0, end);
  return { text: before, lowest: NEEDED.test(before) ? 0 : STATED, asked: null };
}

/** Choose a single deadline before interpreting its date, AM/PM and time zone. */
function readDeadline(raw: string, line: Line): DeadlineReading | null {
  // The reason for a default is not when the agent goes on.
  const text = line === 'text' ? raw : line === 'ask' ? withoutQuotes(raw) : withoutQuotes(raw).replace(REASON, ' ');
  let best: DeadlineReading | null = null;
  let lowest = 0;
  function consider(token: DeadlineToken, rank: number) {
    if (rank >= lowest && rank > (best?.rank ?? 0)) best = { token, rank };
  }

  // A weekday can scope a later clock in the same sentence, even across a comma.
  // When a sentence mentions a cancelled deadline alongside a new deadline after a comma/semicolon
  // (e.g. "The 12:00 PKT deadline was cancelled, please reply by 16:00 PKT today"), strip ONLY the
  // cancelled clause so the replacement deadline is still captured.
  for (const rawSentence of text.split(/[\r\n]+|(?<=(?<!\.)[.!?])\s+/)) {
    const scope: Scope | null = line === 'ask' ? askScope(rawSentence) : { text: rawSentence, lowest: 0, asked: null };
    if (!scope) continue;
    lowest = scope.lowest;
    const asksFor = (sentence: string, index: number) =>
      scope.asked !== null && sentence === scope.text && FEW_WORDS.test(sentence.slice(scope.asked, index));
    const sentenceParts = CANCELLED_DEADLINE_SENTENCE_RE.test(scope.text)
      ? scope.text.split(/\s*[,;]\s*/).filter((part) => !CANCELLED_DEADLINE_SENTENCE_RE.test(part))
      : [scope.text];
    for (const sentence of sentenceParts) {
    if (!sentence.trim()) continue;
    const days = [...sentence.matchAll(DAY_TOKEN)].filter(([word]) => {
      // Short weekdays and month names are case sensitive to avoid "sat" and "3 may be 4".
      if (/^[a-z]{3,5}$/i.test(word) && word.toLowerCase() !== 'today') return /^[A-Z]/.test(word);
      return !/^\d+\s+[a-z]/.test(word);
    });
    for (const clock of sentence.matchAll(CLOCK_TOKEN)) {
      const prefix = sentence.slice(0, clock.index);
      if (START_CUE.test(prefix) || PAST_EVENT_CUE.test(prefix) || RECURRING_CLOCK.test(prefix)) continue;
      const clockStrongFinish = STRONG_FINISH_CUE.test(prefix);
      const clockBackgroundUntil = BACKGROUND_UNTIL_CUE.test(prefix);
      const clockUntilFinish = !clockStrongFinish && !clockBackgroundUntil && UNTIL_FINISH_CUE.test(prefix);
      const clockFinish = clockStrongFinish || clockUntilFinish || clockBackgroundUntil;
      const trailingDate = days.find(
        (day) =>
          day.index >= clock.index + clock[0].length &&
          /^[`"'*_)\]]*\s*(?:on\s+)?[`"'*_(\[]*$/i.test(
            sentence.slice(clock.index + clock[0].length, day.index)
          )
      );
      const precedingDate = days.findLast((day) => day.index < clock.index);
      const rawDate = trailingDate ?? precedingDate;
      const dateStarted = Boolean(
        !trailingDate &&
          rawDate &&
          (START_CUE.test(sentence.slice(0, rawDate.index)) || PAST_EVENT_CUE.test(sentence.slice(0, rawDate.index)))
      );
      const recurring = Boolean(rawDate && RECURRING_DAY.test(sentence.slice(0, rawDate.index)));
      if ((dateStarted || recurring) && !clockFinish) continue;
      const date = dateStarted || recurring ? undefined : rawDate;
      const day = date?.[0];
      const datePrefix = date ? sentence.slice(0, date.index) : '';
      const byDayStrong = Boolean(date && STRONG_FINISH_CUE.test(datePrefix));
      const byDayBgUntil = Boolean(date && BACKGROUND_UNTIL_CUE.test(datePrefix));
      const byDayUntil = Boolean(date && !byDayStrong && !byDayBgUntil && UNTIL_FINISH_CUE.test(datePrefix));
      const strongFinish = clockStrongFinish || byDayStrong;
      const untilFinish = clockUntilFinish || byDayUntil;
      const finish = strongFinish || untilFinish || clockBackgroundUntil || byDayBgUntil;
      const at = /\bat\s*[`"'*_(\[]*$/i.test(prefix);
      if (!finish && !at && !clock[4] && !day) continue;
      const cleanClock = clock[0].replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
      const label = day ? day + ' ' + cleanClock : cleanClock;
      const rank = strongFinish
        ? 7
        : untilFinish
          ? 6
          : clockBackgroundUntil || byDayBgUntil
            ? 3
            : day
              ? day.toLowerCase() === 'today' && asksFor(sentence, date!.index) ? 5 : 4
              : at
                ? 3
                : 2;
      consider({ day, clock, label }, rank);
    }
    for (const date of days) {
      const prefix = sentence.slice(0, date.index);
      const day = date[0];
      if (START_CUE.test(prefix) || PAST_EVENT_CUE.test(prefix) || RECURRING_DAY.test(prefix)) continue;
      const finish = FINISH_CUE.test(prefix);
      const onDay = /\bon\s+[`"'*_(\[]*$/i.test(prefix) && !STATE_ON_DAY.test(prefix) &&
        WEEKDAY_INDEX[day.toLowerCase()] !== undefined;
      const suffix = sentence.slice(date.index + day.length);
      const explicitToday =
        day.toLowerCase() === 'today' &&
        !/^['’]s\b|^\s+(?:is|was|will|has|had|looks|seems)\b/i.test(suffix) &&
        !NON_DEADLINE_TODAY_PREFIX.test(prefix);
      if (finish || onDay || explicitToday || day === sentence.trim().replace(/[.!?]$/, '')) {
        consider({ day, label: day }, finish || (explicitToday && asksFor(sentence, date.index)) ? 5 : explicitToday ? 3 : 1);
      }
    }
    if (!NON_URGENT_NOW_SENTENCE_RE.test(sentence)) {
      if (IMMEDIATE_DECISION_CUE.test(sentence)) {
        consider({ label: 'Now' }, 8);
      } else if (line !== 'default') {
        const now = sentence.match(/\b(?:immediately|asap|(?<!for |not |from |until |as of )now(?!\s+that\b|-))\b/i);
        // "Restart the server now" tells the person when, whatever the agent does later.
        if (now) consider({ label: 'Now' }, scope.asked !== null && (lowest === 0 || asksFor(sentence, now.index!)) ? 8 : 3);
      }
    }
    }
  }
  return best;
}

function clockOffsetMs(zone: string | undefined): number {
  if (!zone) return PKT_OFFSET_MS;
  const offset = zone.match(/([+-])(\d{2}):?(\d{2})$/);
  if (!offset) return ZONE_HOURS[zone.toUpperCase()] * 3600_000;
  const minutes = Number(offset[2]) * 60 + Number(offset[3]);
  return (offset[1] === '-' ? -1 : 1) * minutes * 60_000;
}

function deadlineInstant(token: DeadlineToken | null, anchorIso?: string): string | null {
  // Immediate asks have a stable Now label, never an invented clock that turns overdue.
  if (!token || token.label === 'Now') return null;
  const { day, clock } = token;
  const offset = clockOffsetMs(clock?.[4]);
  const anchorMs = anchorIso && Number.isFinite(Date.parse(anchorIso)) ? Date.parse(anchorIso) : Date.now();
  const local = new Date(anchorMs + offset);
  let year = local.getUTCFullYear();
  let month = local.getUTCMonth();
  let date = local.getUTCDate();
  const weekday = day ? WEEKDAY_INDEX[day.toLowerCase()] : undefined;
  let hour = clock ? Number(clock[1]) : weekday === undefined ? 23 : 18;
  const minute = clock ? Number(clock[2] ?? 0) : weekday === undefined ? 59 : 0;
  if (clock?.[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (clock[3].toLowerCase() === 'pm' ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  const instant = () => Date.UTC(year, month, date, hour, minute) - offset;
  if (day && /^\d/.test(day)) {
    if (day.includes('-')) {
      const [y, m, d] = day.split('-').map(Number);
      year = y;
      month = m - 1;
      date = d;
    } else {
      const [d, name, y] = day.split(/\s+/);
      date = Number(d);
      month = MONTH_INDEX[name.toLowerCase()];
      if (y) year = Number(y);
      else if (instant() < anchorMs - 180 * 86400_000) year++;
    }
    if (!isValidExplicitCalendarDate(year, month, date)) return null;
  } else if (weekday !== undefined) {
    date += (weekday - local.getUTCDay() + 7) % 7;
    if (instant() < anchorMs - 30 * 60_000) date += 7;
  } else if (day?.toLowerCase() === 'tomorrow') {
    date++;
  } else if (!day && instant() < anchorMs - 30 * 60_000) {
    date++;
  }
  return new Date(instant()).toISOString();
}

export function extractDeadlineLabel(text: string): string | null {
  return readDeadline(text, 'text')?.token.label ?? null;
}

export function parseDeadlineToIso(text: string | null | undefined, anchorIso?: string): string | null {
  return text ? deadlineInstant(readDeadline(text, 'text')?.token ?? null, anchorIso) : null;
}

const LEAD_IN =
  /^(?:(?:should|shall|can|could|may)\s+(?:i|we)|do\s+you\s+want\s+me\s+to|would\s+you\s+like\s+me\s+to|(?:is\s+it\s+)?ok(?:ay)?(?:\s+for\s+me)?\s+to)\s+/i;

/**
 * The day an ask names for what its default does: "Deploy on Friday?" with "deploy it at 10:00".
 * A default about something else keeps its own time.
 */
function sharedDay(ask: string, rawDefault: string): string | null {
  const text = withoutQuotes(ask);
  const days = [...text.matchAll(DAY_TOKEN)].filter((day) => {
    const prefix = text.slice(0, day.index);
    return /\bon\s+$/i.test(prefix) && /^[A-Z\d]/.test(day[0]) &&
      !STATE_ON_DAY.test(prefix) && !START_CUE.test(prefix) && !PAST_EVENT_CUE.test(prefix);
  });
  if (days.length !== 1) return null;
  const verb = ask.replace(MARKERS, '').replace(LEAD_IN, '').match(/^[a-z]{3,}/i)?.[0].toLowerCase();
  if (!verb || STARTS_WITH_DECISION.test(verb)) return null;
  const same = /^(?:yes|ok(?:ay)?|sure|do it|go ahead)\b/i.test(rawDefault) || new RegExp(`\\b${verb.slice(0, 6)}`, 'i').test(rawDefault);
  return same ? days[0][0] : null;
}

/**
 * When the agent goes on, or needs the answer: a deadline stated in the ask, else the time in the
 * default, else a bare time in a sentence that tells the person what to do.
 */
export function itemDeadline(ask: string, rawDefault: string | null, anchorIso?: string) {
  const stated = readDeadline(ask, 'ask');
  const planned = rawDefault ? readDeadline(rawDefault, 'default') : null;
  const best = planned && (!stated || stated.rank < STATED || planned.rank > stated.rank) ? planned : stated;
  let token = best?.token ?? null;
  if (token && best === planned && token.clock && !token.day) {
    // The ask can name the day and leave its cutoff to the default. A time of its own stays whole.
    const day = (stated && !stated.token.clock && stated.token.day) || sharedDay(ask, rawDefault!);
    if (day) token = { ...token, day, label: day + ' ' + token.label };
  }
  return { deadlinePkt: token?.label ?? null, deadlineAt: deadlineInstant(token, anchorIso) };
}

export function cardDeadline(items: Pick<NeedsOperatorItem, 'deadlineAt' | 'deadlinePkt'>[]) {
  const earliest = items.filter((item) => item.deadlineAt)
    .sort((a, b) => Date.parse(a.deadlineAt!) - Date.parse(b.deadlineAt!))[0];
  return {
    dueAt: earliest?.deadlineAt ?? null,
    defaultDeadlinePkt: earliest?.deadlinePkt ?? items.find((item) => item.deadlinePkt)?.deadlinePkt ?? null,
  };
}
