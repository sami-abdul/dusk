import { timeZoneOffsetMinutes } from '../onboarding/quiet-hours.js';
import { momentOf, personOffsetMs, personTimeZone } from '../person-time.js';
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

function isValidExplicitCalendarDate(year: number, month0: number, day: number): boolean {
  if (day < 1 || day > 31 || month0 < 0 || month0 > 11) return false;
  const dt = new Date(Date.UTC(year, month0, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month0 && dt.getUTCDate() === day;
}

const DAY_TOKEN = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{4})?|today|tomorrow|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)(?=\b|T\d)/gi;
/** Short names of zones. One that is missing reads as the person's own zone, which most agents write in. */
const ZONE_HOURS: Record<string, number> = {
  PKT: 5, UTC: 0, GMT: 0, Z: 0, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6,
  PST: -8, PDT: -7, BST: 1, CET: 1, CEST: 2, EET: 2, EEST: 3, IST: 5.5, SGT: 8, HKT: 8,
  AWST: 8, JST: 9, KST: 9, AEST: 10, AEDT: 11, NZST: 12, NZDT: 13,
};
/** Short names that hold in summer and in winter. */
const ZONE_PLACES: Record<string, string> = {
  ET: 'America/New_York', CT: 'America/Chicago', MT: 'America/Denver', PT: 'America/Los_Angeles',
};
const normalizePlace = (place: string) => place.normalize('NFD').replace(/\p{Mn}/gu, '');

/** Places taken from the runtime's time zones: "Istanbul" -> ["Europe/Istanbul"], "New York" -> ["America/New_York"]. */
export function placeZonesFrom(timeZones: readonly string[]): Map<string, string[]> {
  const byPlace = new Map<string, string[]>();
  for (const zone of timeZones) {
    if (!zone.includes('/') || zone.startsWith('Etc/')) continue;
    const place = normalizePlace(zone.split('/').at(-1)!.replace(/_/g, ' '));
    if (!/^[A-Z]/.test(place)) continue;
    const list = byPlace.get(place);
    if (list) list.push(zone);
    else byPlace.set(place, [zone]);
  }
  return byPlace;
}

const PLACE_ZONES = placeZonesFrom(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []);

/** Offset of a named place at `at`, or null when unknown or shared by zones with different offsets at that moment. */
export function placeZoneOffsetMs(
  place: string,
  at: number,
  zones: ReadonlyMap<string, readonly string[]> = PLACE_ZONES,
  offsetOf: (zone: string, date: Date) => number = timeZoneOffsetMinutes,
): number | null {
  const candidates = zones.get(normalizePlace(place));
  if (!candidates?.length) return null;
  let shared: number | null = null;
  const date = new Date(at);
  for (const zone of candidates) {
    let minutes: number;
    try {
      minutes = offsetOf(zone, date);
    } catch {
      return null;
    }
    if (shared === null) shared = minutes;
    else if (shared !== minutes) return null;
  }
  return shared === null ? null : shared * 60_000;
}

/** Maximum characters peeked after a clock to check for a place zone and its boundary. */
const PLACE_PEEK = 120;
const PLACE_LEAD = /^[*_`]{0,20}(?:[ \t]{1,20}[*_`(\[]{0,20}|[(\[][*_`]{0,20})/;
const PLACE_WORDS = /^(\p{Lu}\p{L}*(?:-\p{L}+)*)(?:[ \t]+(\p{L}+(?:-\p{L}+)*))?(?:[ \t]+(\p{L}+(?:-\p{L}+)*))?/u;
const PLACE_TIME = /^[*_`]{0,20}[ \t]+time\b/i;
const PLACE_DAY = new RegExp(
  String.raw`^(?:[Oo]n[ \t]+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}[ \t]+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b|(?:[Tt]oday|[Tt]omorrow|(?:[Ss]un|[Mm]on|[Tt]ues|[Ww]ednes|[Tt]hurs|[Ff]ri|[Ss]atur)day|Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)\b)`
);
const PLACE_PUNCT = /^(?:[.,;:?!)\]\r\n]|[ \t]*[(\[]|["\u201d\u00bb](?:$|[\s.,;:?!)\]]))/;

/** Reads a capitalized runtime place name right after a clock when cleanly bounded, in O(1). */
function readPlaceZone(text: string, from: number): { consumed: number; zone: string } | null {
  const head = text.slice(from, from + PLACE_PEEK);
  const atEnd = from + PLACE_PEEK >= text.length;
  const lead = PLACE_LEAD.exec(head);
  if (!lead) return null;
  const start = lead[0].length;
  const rest = head.slice(start);
  const words = PLACE_WORDS.exec(rest);
  if (!words) return null;
  const parts = [words[1], words[2], words[3]].filter((word): word is string => word !== undefined);
  for (let count = parts.length; count >= 1; count--) {
    let end = words[1].length;
    for (let i = 1; i < count; i++) {
      end = rest.indexOf(parts[i], end) + parts[i].length;
    }
    const candidate = parts.slice(0, count).join(' ');
    if (!PLACE_ZONES.has(normalizePlace(candidate))) continue;
    const tail = rest.slice(end);
    const withTime = PLACE_TIME.exec(tail);
    if (withTime && (atEnd || withTime[0].length < tail.length)) {
      return { consumed: start + end + withTime[0].length, zone: `${candidate} time` };
    }
    const afterMarks = tail.replace(/^[*_`]{0,20}/, '');
    const punct = afterMarks === '' ? atEnd : PLACE_PUNCT.exec(afterMarks);
    if (punct && (punct === true || atEnd || punct[0].length < afterMarks.length || !/["\u201d\u00bb]$/.test(punct[0]))) {
      return { consumed: start + end, zone: candidate };
    }
    if (/^[ \t]+/.test(afterMarks)) {
      const afterSpace = afterMarks.replace(/^[ \t]+/, '');
      const day = PLACE_DAY.exec(afterSpace);
      if (day && (atEnd || day[0].length < afterSpace.length)) {
        return { consumed: start + end, zone: candidate };
      }
    }
  }
  return null;
}
/** Where a short name of the first list means the person's own zone. */
const OWN_NAMES: Record<string, RegExp> = {
  BST: /^Asia\/Dhaka$/, CST: /^(?:Asia\/(?:Shanghai|Taipei|Macau)|America\/Havana)$/,
  IST: /^(?:Asia\/(?:Jerusalem|Tel_Aviv)|Europe\/Dublin)$/, PST: /^Asia\/Manila$/,
};
const ZONE_NAMES = Object.keys({ ...ZONE_HOURS, ...ZONE_PLACES });
const UTC = '(?:[Uu][Tt][Cc]|[Gg][Mm][Tt])';
// "+1", "+01", "+0100" or "+01:00", but not "+10 minutes", nor the end of "10:00 UTC-11:00 UTC".
const OFFSET = String.raw`(?:0?\d|1[0-4])(?::?[0-5]\d)?(?!:?\d|\s*(?:%|min|h(?:ours?)?\b|${UTC}))`;
const ZONE = [
  // U+2212 is the minus sign of typeset text.
  String.raw`${UTC}\s?[+\u2212-]${OFFSET}`,
  String.raw`\+(?=\d\d)${OFFSET}`,
  // In "09:00-11:00" the second time is an end. A minus is a zone after a space or a bracket, in "09:00-0500", or in
  // a full "T09:00:00-05:00".
  String.raw`(?<=[\s(\[]|T\d\d:\d\d|:\d\d:\d\d(?:\.\d+)?)-(?=\d\d)${OFFSET}`,
  String.raw`-(?=\d{4}(?!\d))${OFFSET}`,
  String.raw`Etc/GMT[+-]\d{1,2}`,
  String.raw`(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Canada|Etc|Europe|Indian|Pacific|US)(?:/[A-Z][\w-]+){1,2}`,
  UTC,
  ...ZONE_NAMES,
  // In small letters "est.", "ist" and "et" are words, except in "5pm est".
  ...ZONE_NAMES.filter((name) => !/^(?:[EI]ST|.T|Z)$/.test(name)).map((name) => name.toLowerCase()),
  String.raw`(?<=[AaPp][Mm]\s?)(?:est|ist|et|ct|mt|pt)`,
].join('|');
const CLOCK = String.raw`(\d{1,2})(?::(\d{2})(?::\d{2}(?:\.\d+)?)?|(?=\s*[AaPp][Mm]\b))(?:\s*([AaPp][Mm]))?`;
/** "18:00", "5 pm ET", or a span with its end, "09:00-11:00 UTC". */
const CLOCK_TOKEN = new RegExp(
  String.raw`(?:\b|(?<=\dT))${CLOCK}(?:(?!${ZONE})-${CLOCK})?(?:[*_\x60]{0,20}\s*[*_\x60(\[]{0,20}(${ZONE}))?\b`,
  'g'
);
const HAS_CLOCK = /\d(?::\d|\s*[ap]\.?m\b)/i;
/** A sentence without any of these says nothing about when. */
const SAYS_WHEN = new RegExp(`${HAS_CLOCK.source}|${DAY_TOKEN.source}|\\b(?:now|immediately|asap)\\b`, 'i');
/** A sentence with more times than this is a table or a log. Its first ones are read. */
const MAX_TIMES = 40;
/** The words that say what a time is for stand at most this far before it. */
const NEAR_CHARS = 400;
const wordsBefore = (text: string, index: number) => text.slice(Math.max(0, index - NEAR_CHARS), index);
/** "5:00 p.m. ET" is one time. A dot that ends a sentence there stays. */
const DOTTED = /(?<=\d\s?)([AaPp])\.([Mm])\b(\.)?/g;
const DOTTED_CONTINUES = new RegExp(
  String.raw`^(?:\S|\s+(?:[a-z\d(\u2013\u2014-]|[*_\x60]*(?:${ZONE}|${DAY_TOKEN.source})\b))`
);
/** "2026-12-26 18:00-05:00" ends with a zone, "2026-12-26 09:00-11:00" with the end of a span. */
const DATED_ZONE = /(\d{4}-\d\d-\d\d\s+(\d\d:\d\d))-(?=(\d\d:\d\d)\b)/g;
/** What stands between two times that share what follows them: "09:00 to 11:00 UTC", "between 1 and 3 pm". */
const JOINT = String.raw`[*_\x60)\]]*\s*(?:[-\u2013\u2014]|to|until|and|or)\s*[*_\x60]*`;
const SPAN = new RegExp(`^${JOINT}$`, 'i');
/** The start of "1:00-3:00 pm" or "1-3 pm", with the half of the day only at the end. */
const NO_HALF = new RegExp(
  String.raw`(?<![A-Za-z\d:./#-])(\d{1,2})(?::(\d{2}))?(?=(${JOINT})(\d{1,2})(?::(\d{2}))?\s*([AaPp][Mm])\b)`,
  'gi'
);
/** Before a bare number that is an hour: "at 2 to 5 pm", but not "option 2 - 5 pm". */
const HOUR_NEXT = new RegExp(`(?:^|[,:(]|\\b(?:at|by|before|until|between|around|from|than|due)|${DAY_TOKEN.source})[\\s*_\`]*$`, 'i');
const FROM = /\bfrom\s+[*_`]*$/i;
/** "The launch moved from 18:00 to 20:00" names an old time and a new one. */
const MOVED_FROM = /\b(?:mov|chang|shift|push|postpon|delay|extend|reschedul)\w*\s[^,;]*\bfrom\s+[*_`]*$/i;
const DAY_BEFORE = new RegExp(`(?:${DAY_TOKEN.source})[\\s,]*(?:(?:at|from)\\s+)?[*_\`]*$`, 'i');
const DAY_AFTER = new RegExp(`^[*_\`)\\]]*\\s*(?:on\\s+)?(?:${DAY_TOKEN.source})`, 'i');
/** "It ran at 14:00 and 18:00 today is the cutoff": the second time starts a sentence of its own. */
const SUBJECT = new RegExp(`^[*_\`)\\]]*(?:\\s+(?:on\\s+)?(?:${DAY_TOKEN.source}))?\\s+(?:is|was|will|would|works?|has)\\b`, 'i');
const STRONG_FINISH_CUE = /\b(?:by|before|due|deadline|no later than)\s*:?\s*(?:(?:on|at)\s*)?[`"'*_(\[]*$/i;
const UNTIL_FINISH_CUE = /\buntil\s*:?\s*(?:(?:on|at)\s*)?[`"'*_(\[]*$/i;
const BACKGROUND_UNTIL_CUE = /\b(?:runs?|running|lasts?|lasting|continues?|continuing|stays?\s+open|scheduled|active|ongoing)\s+until\s*(?:(?:on|at)\s*)?[`"'*_(\[]*$/i;
const FINISH_CUE = /\b(?:by|before|until|due|deadline|no later than)\s*:?\s*(?:(?:on|at)\s*)?[`"'*_(\[]*$/i;
const START_CUE = /\b(?:from|since|starting|starts?|started|began|opened|merged|verified|shipped|deployed|published|created|ran|checked|landed|completed|finished|ended|stopped|arrived|occurred|happened|took\s+place|tested|last\s+update(?:d)?|updated|sent|posted|logged|recorded|captured|saved|built|generated|synced|exported|imported|fetched|no earlier than|not before|no sooner than)\s*(?:(?:was|were)\s+)?(?:yesterday\s+)?(?:(?:on|at)\s*)?(?:(?:this|next|the)\s+)?[`"'*_(\[]*$/i;
const PAST_EVENT_CUE = /\b(?:failed|crashed|broke|timed\s+out|expired|previous\s+deadline\s+was|deadline\s+was)\s*(?:yesterday\s+)?(?:(?:on|at|before|by|around)\s*)?[`"'*_(\[]*$|\byesterday\s*(?:(?:on|at|before|by|around)\s*)?[`"'*_(\[]*$/i;
const CANCELLED_DEADLINE_SENTENCE_RE =
  /\bdeadline(?:\s+(?:of|at|for|on)\s+(?=\S)[^,;.\n]{1,25})?\s+(?:was|is|has\s+been)\s+(?:cancelled|canceled|removed|dropped|lifted|waived|cleared|revoked)\b|\b(?:cancelled|canceled|removed|dropped|lifted|waived)\s+(?:the\s+)?(?:[\w: -]{0,20}\s+)?deadline\b/i;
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
const RECURRING_AFTER = new RegExp(`^[\`"'*_)\\]]*\\s*(?:on\\s+)?(?:every|each|daily|nightly|weekly|monthly|weekdays|weekends|${WEEKDAY}s)\\b`, 'i');
// "closed on Friday" says how things are, not when something happens.
const STATE_ON_DAY = /\b(?:closed|open|shut|off|away|free|busy)\s+(?:on\s+)?[`"'*_(\[]*$/i;
// "Dana lands on Friday at 10:00": what begins then is not what the person has to be done with.
const EVENT_CUE = /\b(?:starts|opens|begins|lands|arrives|returns)\s+(?:(?:on|at|from)\s+)?[`"'*_(\[]*$/i;
// "Check it before the shop opens at 09:00" is a deadline again.
const BEFORE_EVENT_CUE = /\b(?:before|by\s+the\s+time)\s[^,;]{0,150}\b(?:starts?|opens?|begins?|lands?|arrives?|returns?)\s+(?:(?:on|at)\s+)?[`"'*_(\[]*$/i;
// "now" as the end or the start of a request, not "the page now loads fast" or "as it is now".
const NOW =
  /\b(?:immediately|asap)\b|(?:^|[,;:]\s+|\b(?:please|kindly)\s+)now\b(?!\s+that\b)|(?<!\b(?:for|not|from|until|as\s+of|do|does|did|is|are|was|were|has|have|had|just|works?|runs?|looks?|stands?)\s+)\bnow(?=\s*(?:$|[^\w\s'\u2019-])|\s+(?:and|or|so|to|before|because|while|if|please|as|since|for|with|in|on|at|by|unless)\b)/i;
const QUOTED = /"[^"\n]{1,200}"|\u201c[^\u201d\n]{1,200}\u201d|\u00ab[^\u00bb\n]{1,200}\u00bb/g;
// "because it is cheaper I take the small one at 22:05": the reason ends where the agent acts.
const REASON = /\b(?:because|since)\s+(?:(?:I|[Ww]e)\s+)?(?:(?!\s(?:I|[Ww]e)\s)[^,;.])*/g;
const TIME_WORDS = /\b(?:on|at|by|before|after|until|from|to|and|or|due|deadline|no|earlier|later|than|the|this|next|finish)\b/gi;

const DECIDES =
  'approve|confirm|decide|answer|reply|respond|choose|pick|select|sign|log\\s+in|grant|review|authori[sz]e|accept|reject|allow|agree';
const ANSWER = 'answer|decision|approval|reply|response|confirmation|input|choice|sign-?off|go-?ahead';
const LEAD = '(?:(?:please|kindly|now|then|also|just|and|but|so|ok(?:ay)?)[\\s,]+)*';
const STARTS_WITH_DECISION = new RegExp(`^${LEAD}(?:${DECIDES})\\b`, 'i');
const ASKS_THE_PERSON = new RegExp(
  '\\b(?:can|could|would|will)\\s+you\\b(?!\\s+(?:like|prefer|rather|want|need|expect|mind\\s+if)\\b)|' +
    `\\b(?:do|are)\\s+you\\s+(?:(?:able|ready|willing|free)\\s+to\\b|(?:ok(?:ay)?|fine|happy|good)\\b|(?:want\\s+to\\s+)?(?:${DECIDES})\\b)|` +
    '\\b(?:may|can|could|might)\\s+(?:i|we)\\s+(?:please\\s+)?(?:have|get)\\b|' +
    `\\b(?:please|kindly|let\\s+me\\s+know|tell\\s+me)\\b|\\byour\\s+(?:${ANSWER}|ok(?:ay)?)\\b`,
  'i'
);
const ANSWER_NEEDED = new RegExp(
  `\\b(?:${ANSWER})\\s+(?:(?:is|are)\\s+)?(?:needed|required|wanted|due)\\b|^(?:your\\s+)?(?:${ANSWER})\\s+(?:by|before|until|today|now)\\b|` +
    `\\b(?:need|want|require)(?:s|ed)?\\s+(?:(?:an?|the|this)\\s+)?(?:${ANSWER})\\b|\\bdeadline\\s*(?::\\s*)?(?=\\d|today|tomorrow|${WEEKDAY})`,
  'i'
);
// "Any objections before I publish at 22:00?", "at 22:00, unless you object": the agent's own plan.
const AGENT_GOES_ON = /\b(?:unless|otherwise)\b|\bbefore\s+(?:i|we)\b|^(?:i|we)\b/i;
// A question about the time itself, about the past, or about a wish: "Would you like the report by Monday?"
const ABOUT_THE_TIME = new RegExp(
  `^${LEAD}(?:did|was|were|had|when|(?:since|until)\\s+when|how\\s+(?:long|late|early|soon|often)|` +
    '(?:what|which)\\s+(?:time|day|date|hours?|deadline)|' +
    '(?:do|would)\\s+you\\s+(?:like|prefer|rather|want|need|expect|mean)(?!\\s+(?:(?:me|us)\\s+)?to\\b)|' +
    '(?:does|is|are)\\b[^,;]*\\b(?:need|want|expect|prefer|like)s?)\\b',
  'i'
);
const ABOUT_A_FACT = new RegExp(`^${LEAD}(?:does|is|are|has|have)\\b`, 'i');
const CONDITION = /^(?:if|when|while|once|after|since|as|although|though|because|given|unless|until)\b[^,?]*,\s*/i;
// "The page loads faster now." A sentence like "The token needs a new key now" asks for something.
const TELLS = new RegExp(
  "^(?:the|an?|this|that|these|those|it|it['\u2019]s|there|he|she|they|our|my|his|her|their|its|all|both|some|no|nobody|nothing|everybody|everything)\\b" +
    `(?!.*\\b(?:you|your|need(?:s|ed)?|required?|requires|must|has\\s+to|have\\s+to|should|due|deadline|expires?|ends?|closes?|waits?|urgent|unless|${ANSWER})\\b)`,
  'i'
);
// "whether the cafe closes by 18:00 on Friday" is about the cafe.
const HAPPENS =
  '\\b(?:closes|shuts|opens|ends|starts|begins|stays|lasts|leaves|lands|arrives|' +
  '(?:is|are|be|stays?)\\s+(?:still\\s+)?(?:open|closed|shut|off|away|free|busy|live)|(?<=:\\s+)(?:open|closed)|' +
  '(?<!\\b(?:and|or|to|then|please|you|i|we)\\s+)(?:close|open|end|start|begin|land|arrive|leave))' +
  '(?<!\\b(?:before|by\\s+the\\s+time)\\s[^,;]{0,150})\\s+(?:by|at|on|until|before|from|today|tomorrow|now)\\b[^,;]*';
const HAPPENS_THEN = new RegExp(HAPPENS, 'gi');
// "Is Dana back by Friday?", "Is the deadline 18:00?"
const IS_SO_THEN =
  /\b(?:open|closed|shut|off|away|free|busy|live|back|there|here|ready|done|over|finished|paid|needed|required|wanted|expected|planned|scheduled|due|deadline)\s+(?:(?:by|at|on|until|before|from|today|tomorrow|now)\b|\d)[^,;]*/gi;
const FACT_TO_CHECK = new RegExp(`(\\b(?:whether|if|that|confirm|check|verify)\\b[^,;]{0,150}?)${HAPPENS}`, 'gi');
const SENTENCES = /[\r\n]+|(?<=(?<!\.)[.!?])\s+/;
const QUESTION = /(?<![^\p{L}\p{N}])[^\p{L}\p{N}?\uff1f]*[?\uff1f][^\p{L}\p{N}]*$/u;
// "A: ship now", "(b) ship on Friday": what one can choose, with the times that belong to it.
const OPTION = /^(?:option\s+\w{1,2}\s*[:.)]|[a-h]\s*[:)])\s/i;
const OPTIONS = /\([a-h]\)\s[^,;()]*/gi;
const MARKERS = /^[\s>*#_`"'\u201c(\[-]*(?:\d{1,2}[.)]\s+)?/;

const LEAD_IN =
  /^(?:(?:should|shall|can|could|may)\s+(?:i|we)|(?:(?:do\s+you\s+)?want|would\s+you\s+like)\s+me\s+to|(?:is\s+it\s+)?(?:ok(?:ay)?|fine|good|alright|safe)\s+(?:(?:for\s+me\s+)?to|if\s+(?:i|we)))\s+/i;
const NO_ACT =
  /^(?:which|what|who|whom|whose|where|when|why|how|is|are|was|were|does|do|did|has|have|had|should|shall|can|could|may|will|would|the|an?|this|that|these|those|it|there|any|or|and|so|if)\b/i;
// "Dana pays on Friday" tells what Dana does.
const NAME_DOES = /^\p{Lu}[\p{L}'\u2019-]*\s+(?:is|was|has|\p{Ll}+s)\b/u;

/**
 * Which line of a closing block a text is. The default says when the agent goes on, so a time in it
 * counts. In the ask a time counts as well, unless it is part of what the agent asks about. In free
 * text every time counts.
 */
type Line = 'ask' | 'default' | 'text';

/**
 * What a sentence of the ask does.
 * - `asks`: asks the person for something, or says what the agent will do. Every time counts.
 * - `tells`: tells how things are. "Now" is no deadline, and "at 18:00" gives way to the default's time.
 * - `offers`: asks what the agent should do, or how things are. Only "by 18:00" and its like count, and give way too.
 * - `wonders`: asks about the time itself, the past or a wish. No time counts.
 */
type Voice = 'asks' | 'tells' | 'offers' | 'wonders';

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
  /** True for a time that only counts when nothing else says when. */
  givesWay: boolean;
  /** True when the sentence asks the person for something, so its day is the day of the answer. */
  request: boolean;
}

/** Whether two times of a line are the start and the end of one span. */
function isSpan(before: string, start: RegExpMatchArray, joint: string, end: RegExpMatchArray, after: string): boolean {
  if (!SPAN.test(joint) || start[4] || end[4] || (start[7] && end[7] && start[7] !== end[7])) return false;
  // "The window is 09:00 until 17:00" ends at 17:00, "restart it at 09:00 until 17:00" is for 09:00.
  if (/until/i.test(joint)) return /\bat\s+[*_`]*$/i.test(before);
  if (MOVED_FROM.test(before)) return false;
  return !/\s[-\u2013\u2014]\s|and|or/i.test(joint) || /\bbetween\s+[*_`]*$/i.test(before) || !SUBJECT.test(after);
}

/** Finds clock tokens in `text`, extending bare clocks with a following runtime place zone in O(1) each. */
function matchClocks(text: string, limit = Infinity): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  CLOCK_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while (out.length < limit && (match = CLOCK_TOKEN.exec(text)) !== null) {
    if (!match[7]) {
      const end = match.index + match[0].length;
      const place = readPlaceZone(text, end);
      if (place) {
        match[0] += text.slice(end, end + place.consumed);
        match[7] = place.zone;
        CLOCK_TOKEN.lastIndex = end + place.consumed;
      }
    }
    out.push(match);
  }
  return out;
}

function stripClocks(text: string): string {
  const clocks = matchClocks(text);
  if (!clocks.length) return text;
  let out = '';
  let done = 0;
  for (const clock of clocks) {
    out += text.slice(done, clock.index) + ' ';
    done = clock.index + clock[0].length;
  }
  return out + text.slice(done);
}

/**
 * A line with each time in one form, before anything reads it or cuts it into parts: "5 p.m. (ET)" as
 * "5 pm ET", and a span with all that its start and its end share after it, "1 to 3 pm ET" as "1 pm-3 pm ET".
 */
function plainLine(raw: string): string {
  const text = raw
    .replace(DOTTED, (whole, a: string, m: string, dot: string | undefined, at: number, line: string) => {
      if (!dot) return `${a}${m}`;
      const after = line.slice(at + whole.length, at + whole.length + PLACE_PEEK);
      return DOTTED_CONTINUES.test(after) || readPlaceZone(line, at + whole.length) !== null ? `${a}${m}` : `${a}${m}.`;
    })
    .replace(DATED_ZONE, (dated, start, clock, other) => (other > clock ? dated : `${start} -`))
    .replace(NO_HALF, (start, hour, minute, joint, endHour, endMinute, half, at, line) => {
      if (hour < 1 || hour > 12 || (!minute && joint.length > 1 && !HOUR_NEXT.test(wordsBefore(line, at)))) return start;
      // "08:00 to 9 pm" starts in the morning, while both times of "08:00-09:00 pm" are written the same way.
      if (hour.startsWith('0') && !(endHour.length === 2 && endMinute)) return start;
      // "1-3 pm" starts in the afternoon, and "11-1 pm" before noon.
      const later = (hour % 12) * 60 + Number(minute ?? 0) > (endHour % 12) * 60 + Number(endMinute ?? 0);
      return `${start} ${!later ? half : /a/i.test(half) ? 'pm' : 'am'}`;
    });
  const clocks = matchClocks(text);
  let plain = '';
  let done = 0;
  for (let index = 0; index < clocks.length; index++) {
    const start = clocks[index];
    const end = clocks[index + 1];
    const before = wordsBefore(text, start.index);
    let after = start.index + start[0].length;
    let time = start[0].replace(/[*`(\[]|_(?!\w)|(?<!\w)_/g, '').replace(/\s+/g, ' ');
    const joined = end && isSpan(before, start, text.slice(after, end.index), end, text.slice(end.index + end[0].length));
    if (joined) {
      const [from, to] = [start, end].map(([, hour, minute, half]) => hour + (minute ? `:${minute}` : '') + (half ? ` ${half}` : ''));
      time = [`${from}-${to}`, end[7] ?? start[7]].filter(Boolean).join(' ');
      after = end.index + end[0].length;
      index++;
    }
    // In "today 22:00-02:00 tomorrow" each time has its own day.
    const endDay = (joined || start[4]) && DAY_BEFORE.test(before) ? text.slice(after).match(DAY_AFTER)?.[0].length : 0;
    plain += text.slice(done, start.index) + time;
    done = after + (endDay ?? 0);
  }
  return plain + text.slice(done);
}

const plainTimes = (raw: string) => (HAS_CLOCK.test(raw) ? raw.replace(/[^\r\n]+/g, plainLine) : raw);

const isTimeOnly = (text: string) =>
  !/[\p{L}\p{N}]/u.test(stripClocks(text).replace(DAY_TOKEN, ' ').replace(TIME_WORDS, ' '));

/** A quoted text is something to write or say, so a time in it is not the agent's own. A quoted time is. */
const withoutQuotes = (text: string) => text.replace(QUOTED, (quoted) => (isTimeOnly(quoted) ? quoted : ' '));

/** "Pay it by Friday" and "I need it by Friday", but not "Dana pays by Friday" or "The invoice is due on Friday". */
const isRequest = (sentence: string) =>
  ASKS_THE_PERSON.test(sentence) || ANSWER_NEEDED.test(sentence) ||
  (!QUESTION.test(sentence) && !NO_ACT.test(sentence.replace(CONDITION, '')) && !NAME_DOES.test(sentence));

function voiceOf(sentence: string, question: boolean): Voice {
  const main = sentence.replace(CONDITION, '');
  if (ASKS_THE_PERSON.test(sentence) || AGENT_GOES_ON.test(main)) return 'asks';
  // "The disk is full, so free some space now" asks for something after all.
  if (!question) return main.split(/[;:]\s+|,?\s+so\s+/i).every((clause) => TELLS.test(clause)) ? 'tells' : 'asks';
  if (STARTS_WITH_DECISION.test(main)) return 'asks';
  return ABOUT_THE_TIME.test(main) ? 'wonders' : 'offers';
}

/** The parts of an ask's sentence with what each does, without the times that are part of a fact. */
function readSentence(raw: string): { text: string; voice: Voice }[] {
  const sentence = raw.replace(MARKERS, '').replace(OPTIONS, ' ');
  if (OPTION.test(sentence)) return [];
  const question = QUESTION.test(sentence);
  const voice = voiceOf(sentence, question);
  if (!question || voice === 'asks') return [{ text: sentence.replace(FACT_TO_CHECK, '$1'), voice }];
  // "Decision needed by 18:00: ship A or B?", "By 18:00, which plan do you want?", "Ship it (deadline 18:00)?"
  const parts = sentence.split(/[:;]\s+|\s+[-\u2013\u2014]\s+|\s*\(/);
  const comma = parts[0].indexOf(',');
  if (comma > 0 && isTimeOnly(parts[0].slice(0, comma))) {
    parts.splice(0, 1, parts[0].slice(0, comma), parts[0].slice(comma + 1).trimStart());
  }
  const says = (part: string, index: number) =>
    (ANSWER_NEEDED.test(part) && !ABOUT_THE_TIME.test(part) && !ABOUT_A_FACT.test(part)) ||
    (index === 0 && /^(?:by|before|until|no\s+later|due)\b/i.test(part) && isTimeOnly(part));
  const asked = parts.find((part, index) => !says(part, index)) ?? '';
  const asks = voiceOf(asked, true);
  const withoutFact = (part: string) => (ABOUT_A_FACT.test(asked) ? part.replace(IS_SO_THEN, ' ') : part).replace(HAPPENS_THEN, ' ');
  return parts.map((part, index) => says(part, index) ? { text: part, voice: 'asks' } : { text: withoutFact(part), voice: asks });
}

/** Choose a single deadline before interpreting its date, AM/PM and time zone. The times are in plain form. */
function readDeadline(plain: string, line: Line): DeadlineReading | null {
  // The reason for a default is not when the agent goes on.
  const text = line === 'text' ? plain : line === 'ask' ? withoutQuotes(plain) : withoutQuotes(plain).replace(REASON, ' ');
  let best: DeadlineReading | null = null;
  let request = false;
  function consider(token: DeadlineToken, rank: number, voice: Voice) {
    const givesWay = voice === 'offers' || (voice === 'tells' && rank < STATED);
    if (!best || (best.givesWay === givesWay ? rank > best.rank : best.givesWay)) best = { token, rank, givesWay, request };
  }

  // A weekday can scope a later clock in the same sentence, even across a comma.
  // When a sentence mentions a cancelled deadline alongside a new deadline after a comma/semicolon
  // (e.g. "The 12:00 PKT deadline was cancelled, please reply by 16:00 PKT today"), strip ONLY the
  // cancelled clause so the replacement deadline is still captured.
  for (const rawSentence of text.split(SENTENCES)) {
    if (!SAYS_WHEN.test(rawSentence)) continue;
    for (const { text: part, voice } of line === 'ask' ? readSentence(rawSentence) : [{ text: rawSentence, voice: 'asks' as Voice }]) {
    if (voice === 'wonders') continue;
    request = voice === 'asks' && isRequest(part);
    const sentenceParts = CANCELLED_DEADLINE_SENTENCE_RE.test(part)
      ? part.split(/\s*[,;]\s*/).filter((clause) => !CANCELLED_DEADLINE_SENTENCE_RE.test(clause))
      : [part];
    for (const sentence of sentenceParts) {
    if (!sentence.trim()) continue;
    const isEvent = (prefix: string) => !BEFORE_EVENT_CUE.test(prefix) &&
      (START_CUE.test(prefix) || PAST_EVENT_CUE.test(prefix) || (line === 'ask' && EVENT_CUE.test(prefix)));
    const days = [...sentence.matchAll(DAY_TOKEN)].filter(([word]) => {
      // Short weekdays and month names are case sensitive to avoid "sat" and "3 may be 4".
      if (/^[a-z]{3,5}$/i.test(word) && word.toLowerCase() !== 'today') return /^[A-Z]/.test(word);
      return !/^\d+\s+[a-z]/.test(word);
    }).slice(0, MAX_TIMES);
    for (const clock of matchClocks(sentence, MAX_TIMES)) {
      // "From 09:00 to 11:00" says when something happens, "from 09:00" alone since when.
      const prefix = clock[4] ? wordsBefore(sentence, clock.index).replace(FROM, '') : wordsBefore(sentence, clock.index);
      if (isEvent(prefix) || RECURRING_CLOCK.test(prefix) || RECURRING_AFTER.test(sentence.slice(clock.index + clock[0].length))) continue;
      const clockStrongFinish = STRONG_FINISH_CUE.test(prefix) || BEFORE_EVENT_CUE.test(prefix);
      const clockBackgroundUntil = BACKGROUND_UNTIL_CUE.test(prefix);
      const clockUntilFinish = !clockStrongFinish && !clockBackgroundUntil && UNTIL_FINISH_CUE.test(prefix);
      const clockFinish = clockStrongFinish || clockUntilFinish || clockBackgroundUntil;
      const trailingDate = days.find(
        (day) =>
          day.index >= clock.index + clock[0].length &&
          /^[`"'*_)\]]{0,20}\s*(?:on\s+)?[`"'*_(\[]{0,20}$/i.test(
            sentence.slice(clock.index + clock[0].length, day.index)
          )
      );
      const precedingDate = days.findLast((day) => day.index < clock.index);
      const rawDate = trailingDate ?? precedingDate;
      const dateStarted = Boolean(!trailingDate && rawDate && isEvent(wordsBefore(sentence, rawDate.index)));
      const recurring = Boolean(rawDate && RECURRING_DAY.test(wordsBefore(sentence, rawDate.index)));
      if ((dateStarted || recurring) && !clockFinish) continue;
      const date = dateStarted || recurring ? undefined : rawDate;
      const day = date?.[0];
      const datePrefix = date ? wordsBefore(sentence, date.index) : '';
      const byDayStrong = Boolean(date && (STRONG_FINISH_CUE.test(datePrefix) || BEFORE_EVENT_CUE.test(datePrefix)));
      const byDayBgUntil = Boolean(date && BACKGROUND_UNTIL_CUE.test(datePrefix));
      const byDayUntil = Boolean(date && !byDayStrong && !byDayBgUntil && UNTIL_FINISH_CUE.test(datePrefix));
      const strongFinish = clockStrongFinish || byDayStrong;
      const untilFinish = clockUntilFinish || byDayUntil;
      const finish = strongFinish || untilFinish || clockBackgroundUntil || byDayBgUntil;
      const at = /\bat\s*[`"'*_(\[]*$/i.test(prefix);
      if (!finish && !at && !clock[7] && !day) continue;
      if (voice === 'offers' && !strongFinish) continue;
      const label = [day, clock[0]].filter(Boolean).join(' ');
      const rank = strongFinish
        ? 7
        : untilFinish
          ? 6
          : clockBackgroundUntil || byDayBgUntil
            ? 3
            : day
              ? 4
              : at
                ? 3
                : 2;
      consider({ day, clock, label }, rank, voice);
    }
    for (const date of days) {
      const prefix = wordsBefore(sentence, date.index);
      const day = date[0];
      if (isEvent(prefix) || RECURRING_DAY.test(prefix)) continue;
      const finish = FINISH_CUE.test(prefix);
      if (voice === 'offers' && !STRONG_FINISH_CUE.test(prefix)) continue;
      const onDay = /\bon\s+[`"'*_(\[]*$/i.test(prefix) && !STATE_ON_DAY.test(prefix) &&
        WEEKDAY_INDEX[day.toLowerCase()] !== undefined;
      const suffix = sentence.slice(date.index + day.length);
      const explicitToday =
        day.toLowerCase() === 'today' &&
        !/^['’]s\b|^\s+(?:is|was|will|has|had|looks|seems)\b/i.test(suffix) &&
        !NON_DEADLINE_TODAY_PREFIX.test(prefix) && !STATE_ON_DAY.test(prefix);
      if (finish || onDay || explicitToday || day === sentence.trim().replace(/[.!?]$/, '')) {
        consider({ day, label: day }, finish ? 5 : explicitToday ? 3 : 1, voice);
      }
    }
    // What the agent does now by itself is no deadline for the person.
    if (line !== 'default' && voice === 'asks' && !NON_URGENT_NOW_SENTENCE_RE.test(sentence)) {
      if (IMMEDIATE_DECISION_CUE.test(sentence)) {
        consider({ label: 'Now' }, 8, voice);
      } else if (NOW.test(sentence)) {
        consider({ label: 'Now' }, 3, voice);
      }
    }
    }
    }
  }
  return best;
}

/** How far a clock in the zone an agent wrote is ahead of UTC at a moment. Without a zone it is the person's. */
function clockOffsetMs(zone: string | undefined, at: number): number {
  if (!zone) return personOffsetMs(at);
  // The place "Etc/GMT-5" is five hours ahead of UTC, not behind it.
  const offset = zone.includes('/') ? null : zone.match(/([+\u2212-])(\d{1,2}):?(\d{2})?$/);
  if (offset) return (offset[1] === '+' ? 1 : -1) * (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * 60_000;
  const name = zone.toUpperCase();
  if (name in ZONE_HOURS) return OWN_NAMES[name]?.test(personTimeZone() ?? '') ? personOffsetMs(at) : ZONE_HOURS[name] * 3600_000;
  const place = zone.replace(/[ \t]+time$/i, '');
  const placeOffset = placeZoneOffsetMs(place, at);
  if (placeOffset !== null) return placeOffset;
  try {
    return timeZoneOffsetMinutes(ZONE_PLACES[name] ?? zone, new Date(at)) * 60_000;
  } catch {
    // Not the name of a place this runtime knows.
    return personOffsetMs(at);
  }
}

/** Null for a time that no clock shows. */
function minuteOfDay(hour: string, minute = '0', half?: string): number | null {
  if (Number(minute) > 59 || (half ? Number(hour) < 1 || Number(hour) > 12 : Number(hour) > 23)) return null;
  return (half ? Number(hour) % 12 + (/p/i.test(half) ? 12 : 0) : Number(hour)) * 60 + Number(minute);
}

function deadlineInstant(token: DeadlineToken | null, anchorIso?: string): string | null {
  // Immediate asks have a stable Now label, never an invented clock that turns overdue.
  if (!token || token.label === 'Now') return null;
  const { day, clock } = token;
  const offsetAt = (at: number) => clockOffsetMs(clock?.[7], at);
  const anchorMs = anchorIso && Number.isFinite(Date.parse(anchorIso)) ? Date.parse(anchorIso) : Date.now();
  const local = new Date(anchorMs + offsetAt(anchorMs));
  let year = local.getUTCFullYear();
  let month = local.getUTCMonth();
  let date = local.getUTCDate();
  const weekday = day ? WEEKDAY_INDEX[day.toLowerCase()] : undefined;
  const start = clock ? minuteOfDay(clock[1], clock[2], clock[3]) : weekday === undefined ? 23 * 60 + 59 : 18 * 60;
  if (start === null) return null;
  const instant = (minute = start) => momentOf(Date.UTC(year, month, date, 0, minute), offsetAt);
  const isOver = (at: number) => at < anchorMs - 30 * 60_000;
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
  } else if (day?.toLowerCase() === 'tomorrow') {
    date++;
  }
  if (isOver(instant())) {
    // A span that had begun when the agent asked counts until its end.
    const end = clock?.[4] ? minuteOfDay(clock[4], clock[5], clock[6]) : null;
    const endsAt = end === null ? null : instant(end < start ? end + 24 * 60 : end);
    if (endsAt !== null && !isOver(endsAt)) return new Date(endsAt).toISOString();
    if (weekday !== undefined) date += 7;
    else if (!day) date++;
  }
  return new Date(instant()).toISOString();
}

export function extractDeadlineLabel(text: string): string | null {
  return readDeadline(plainTimes(text), 'text')?.token.label ?? null;
}

export function parseDeadlineToIso(text: string | null | undefined, anchorIso?: string): string | null {
  return text ? deadlineInstant(readDeadline(plainTimes(text), 'text')?.token ?? null, anchorIso) : null;
}

const AGREES = /^(?:(?:yes|ok(?:ay)?|sure|agreed?|approved?|go\s+ahead|do\s+(?:it|so|that))\b|go\s*(?:$|[.,;!]))/i;
const GOES_ON = /\b(?:go(?:es)?\s+(?:on|ahead)|proceed|continue|do\s+(?:it|so|that))\b/i;

/** The step a sentence of the ask is about, without "Should I" before it. Null when it names none. */
function stepOf(sentence: string): string | null {
  const step = sentence.replace(MARKERS, '').replace(LEAD_IN, '');
  return NO_ACT.test(step) ? null : step;
}

/** Whether the default takes a step: "yes", "I go on", or the same verb, as in "deploy it at 10:00". */
function stepsOf(rawDefault: string): (step: string) => boolean {
  if (AGREES.test(rawDefault)) return () => true;
  const goesOn = GOES_ON.test(rawDefault);
  const verb = rawDefault.replace(/^(?:(?:yes|ok(?:ay)?|sure|then|and|i|we|will)\b(?:['\u2019]ll)?[\s,:]*)+/i, '').match(/^[a-z]{3,}/i)?.[0];
  const sameVerb = verb && !NO_ACT.test(verb) && !STARTS_WITH_DECISION.test(verb) ? new RegExp(`\\b${verb.slice(0, 6)}`, 'i') : null;
  return (step) => (goesOn && !STARTS_WITH_DECISION.test(step)) || Boolean(sameVerb?.test(step));
}

/**
 * The day an ask names without a time, when the default's time falls on it: "Decide on Friday", or
 * "Deploy on Friday?" with "deploy it at 10:00". In "Pick the banner for the sale on Friday" the day
 * is the sale's, so a default about something else keeps its own time.
 */
function sharedDay(ask: string, rawDefault: string): string | null {
  const takesStep = stepsOf(rawDefault);
  for (const sentence of withoutQuotes(ask).split(SENTENCES)) {
    const step = stepOf(sentence);
    const days = [...(step ?? '').matchAll(DAY_TOKEN)];
    if (!step || days.length !== 1) continue;
    const [day] = days[0];
    const before = step.slice(0, days[0].index);
    const near = /^(?:today|tomorrow)$/i.test(day);
    if (!near && !(/^[A-Z\d]/.test(day) && /(?<!\b(?:is|are|was|were|be)\s+)\bon\s+$/i.test(before))) continue;
    if (STATE_ON_DAY.test(before) || START_CUE.test(before) || PAST_EVENT_CUE.test(before)) continue;
    const forTheAnswer = !near && isRequest(sentence.replace(MARKERS, '')) && !/\b(?:for|of|about|during|at)\s/i.test(before);
    if (forTheAnswer || takesStep(step)) return day;
  }
  return null;
}

/** The time in the question that the default agrees to: "Deploy at 22:00?" with "yes". */
function agreedTime(ask: string, rawDefault: string): DeadlineToken | null {
  if (/\b(?:now|immediately)\b/i.test(rawDefault)) return null;
  const takesStep = stepsOf(rawDefault);
  for (const sentence of withoutQuotes(ask).split(SENTENCES)) {
    const step = QUESTION.test(sentence) ? stepOf(sentence) : null;
    if (step && takesStep(step)) return readDeadline(step.replace(/\buntil\b[^,;]*/gi, ' '), 'default')?.token ?? null;
  }
  return null;
}

/** When the agent goes on, or when it needs the answer: the earlier of the two, if both lines say so. */
export function itemDeadline(rawAsk: string, writtenDefault: string | null, anchorIso?: string) {
  const ask = plainTimes(rawAsk);
  const rawDefault = writtenDefault && plainTimes(writtenDefault);
  const stated = readDeadline(ask, 'ask');
  let planned = (rawDefault && (readDeadline(rawDefault, 'default')?.token ?? agreedTime(ask, rawDefault))) || null;
  const at = (token: DeadlineToken) => Date.parse(deadlineInstant(token, anchorIso) ?? '');
  const asked = anchorIso && Number.isFinite(Date.parse(anchorIso)) ? Date.parse(anchorIso) : Date.now();
  let token = stated?.token ?? null;
  if (planned && token?.label !== 'Now') {
    if (planned.clock && !planned.day) {
      // The ask can name the day and leave the clock to the default. "Today at 00:00" would be over already.
      const day = (stated?.request && stated.rank >= STATED && stated.token.day) || sharedDay(ask, rawDefault!);
      const dated = day ? { ...planned, day, label: day + ' ' + planned.label } : planned;
      if (at(dated) >= asked - 30 * 60_000) planned = dated;
    }
    // "By Friday" ends with the day, so a time on that day is the more exact one.
    const wholeDay = token && !token.clock && WEEKDAY_INDEX[token.day!.toLowerCase()] !== undefined ? 6 * 3600_000 - 60_000 : 0;
    const askFirst = stated && !stated.givesWay && !(at(token!) + wholeDay >= at(planned)) && !Number.isNaN(at(token!));
    if (!askFirst) token = planned;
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
