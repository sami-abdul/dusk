/**
 * The lines below an agent's closing word: `Needs operator:` and `Default:`, with their words behind them or
 * as a list on the lines below. Every word ends up in a question, in its context or in its default. Whether
 * a question needs the person is for `parseClosingBlock`.
 */

export interface ClosingRow {
  /** How far the line is indented. */
  depth: number;
  text: string;
}

/** One question, as the agent wrote it. */
export interface ClosingPoint {
  /** Its number in the agent's list. */
  number: number | null;
  ask: string;
  /** What else the agent wrote about it. */
  more: string[];
  rawDefault: string | null;
  /** Its words up to the first blank line, with their line breaks: the part that can say "none". */
  said: string;
}

/** One `Needs operator:` with all that belongs to it. */
export interface ClosingPair {
  points: ClosingPoint[];
  /** True when the points of the list are what one can choose from. The pair is one question then. */
  isChoice: boolean;
  /** What the agent wrote above the list, unless it only counts the points. */
  intro: string | null;
  /** The same above the defaults. */
  defaultIntro: string | null;
  /** The lines of each default in it, without the marks of a list. */
  defaults: string[][];
}

const ASK = /^Needs operator:\s*(.*)$/i;
const DEFAULT = /^Default:\s*(.*)$/i;
/** A default below its own question can carry a mark, stars or a second word. */
const OWN_DEFAULT = /^(?:[-*•+–]\s+)?[*_]{0,2}(?:Proposed\s+)?Default(?:\s+action)?[*_]{0,2}\s*:\s*[*_]{0,2}\s*(.*)$/i;
const ENDS_PAIR = /^(?:---+|NEEDS YOU|DONE|RUNNING|FAILED)$/;
/** The last words of a sentence. A line without them goes on in the next one. */
const SENTENCE_END = /[.!?:;…？][)\]"'”’»*_`]*$/;
/** A line this long was wrapped, so the next one goes on with it although it starts with a capital letter. */
const WRAPPED_AT = 70;

export function closingRow(line: string): ClosingRow {
  return {
    depth: line.match(/^[ \t]*/)![0].replace(/\t/g, '    ').length,
    text: line.trim()
      .replace(/^\*\*(NEEDS YOU|DONE|RUNNING|FAILED)\*\*$/, '$1')
      // The mark of a list or a heading before the label, and stars around the whole line.
      .replace(/^(?:[-*\u2022]|#{1,6})\s+(?=(?:\*\*)?(?:Needs operator|Default)(?:\*\*)?:)/i, '')
      .replace(/^\*\*((?:Needs operator|Default):(?:(?!\*\*).)+)\*\*$/i, '$1')
      .replace(/^\*\*(Needs operator|Default)(?::\*\*|\*\*:)\s*/i, '$1: ')
      // "Default 2: use Monday" is the second of a list.
      .replace(/^Default\s+(?:for\s+)?#?(\d{1,2}):\s*/i, 'Default: $1. '),
  };
}

/** The questions a line holds after "1.", "2." and so on, and the words before the first when they say more than "two things". */
export function inlineNumbered(text: string): { lead: string | null; parts: string[] } | null {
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
    const seg = trimmed.slice(start, end).replace(/(?<![;\s])[;\s]+$/, '').trim();
    if (seg) parts.push(seg);
  }
  // If any intermediate segment ends with "or" / "vs", this is a single-question choice list, not N decisions
  if (parts.slice(0, -1).some((p) => /\b(?:or|vs\.?)$/i.test(p))) {
    return null;
  }
  return parts.length >= 2 ? { lead: worthKeeping(trimmed.slice(0, matches[0].index).trim()), parts } : null;
}

// ---- What says that nothing is needed ----

const words = (list: string) => `(?:${list.trim().split(/\s*\|\s*/).map((word) => word.replace(/ /g, '\\s+')).join('|')})`;

const NOW = 'right now|for now|now|yet|at the moment|at present|at this point|at this stage|at this time|for the moment|for the time being|currently';
/** "none", and what agents write for it: "nothing right now", "no action needed", "none until the import has ended". */
const NOTHING = new RegExp(
  `^(?:none|nil|nobody|no\\s+one|n\\s*/\\s*a|not\\s+${words(`applicable|needed|required|necessary|${NOW}`)}|all\\s+${words('good|set|clear|done|fine')}` +
    `|nothing(?:\\s+${words('else|new|more|further|open|specific|blocking|urgent|outstanding|pending|left|remaining')})*(?:\\s+(?:that\\s+)?` +
    `${words('you need to do|you have to do|needs you|needs your(?: \\w+){1,3}|needs the operator|requires you|requires your(?: \\w+){1,3}|requires action|waits|depends|' +
      '(?:for you )?to(?: [a-z]+){1,2}|is needed|is required|is pending|is open|is left|is outstanding|is waiting|is blocked')})?` +
    `|no\\s+longer\\s+${words('needed|required|necessary|open|blocked')}` +
    `|no(?:\\s+${words('operator|human|further|new|immediate|more|other|additional|open|blocking|outstanding|pending|remaining|urgent|manual')})*` +
    `\\s+${words('action|input|decision|answer|reply|response|approval|question|blocker|step|change|help|need|ask|item|request|confirmation|review|' +
      'sign-off|intervention|task|issue')}s?(?:\\s+(?:is|are))?)` +
    `(?:\\s+${words(`${NOW}|today|tonight|so far|this time|at all|here|pending|open|left|remaining|outstanding|further|needed|required|necessary|` +
      'on your side|on your end|on you|of you|from you|from your side|from your end|from the operator|of the operator|for the operator|for you|on the operator')})*` +
    `(?=\\s*(?:$|\\n|[.,;:!()/\\[\\]\\u2013\\u2014-])|\\s+${words('until|till|unless|if|while|when|once|before|after|as|because|since|for|from|on|in|at|and|that')}\\b)`,
  'i'
);
const NO = /^(?:no|[-\u2013\u2014]+)\s*[.!]?$/i;

const VERBS = words('say|tell|confirm|approve|reject|reply to|respond to|answer|decide|choose|pick|select|take|use|keep|press|click|click on|tap|run|' +
  'execute|start|restart|stop|open|close|grant|allow|authorize|authorise|enter|type|paste|copy|scan|send|share|give|provide|upload|download|' +
  'install|update|review|check|verify|test|try|read|look at|listen to|watch|accept|enable|disable|rotate|revoke|renew|merge|deploy|publish|' +
  'release|fix|add|create|make|remove|delete|rename|move|set|change|edit|write|post|file|submit|pay|buy|order|book|call|ask|invite|join|name|' +
  'mark|plug in|connect|disconnect|unlock|put|finish|complete|decide on|agree to|sign off on');
const OBJECT = words("the|this|that|these|those|a|an|it|them|one|two|both|each|every|another|either|your|my|our|me|us|whether|if|which|what|who|" +
  "when|where|how|yes|between|pull|pr");
/** The start of a request, such as "review the" or "sign in". "Merge follows" is none, and "tell me if you want more" is an offer. */
const ORDER = `(?:${words('and|please|just|only|then|also|now|first')}\\s+)*(?!${words('tell me|ask me')}\\s+${words('if|when|once|should|in case')}\\b)` +
  `(?:(?:sign|log)[ -]?in\\b(?!\\s+${words('is|was|works|page|flow|follows')}\\b)|${VERBS}\\s+(?:${OBJECT}\\b|[#"'\u201c\\d]))`;
const STARTS_WITH_ORDER = new RegExp(`^[*_"'\u201c]*${ORDER}`, 'i');
/** What makes a request of a line that begins with "none". */
const ASKS_ALL_THE_SAME = new RegExp(
  [
    '[?\uff1f]',
    `\\b${words('please|but|except|however|although|though|apart from|besides|other than|optional|optionally|only your|only you')}\\b`,
    `\\byou\\s+${words('need|have to|must|should')}\\b`,
    `\\b(?:waits?|waiting|needs?|blocked)\\s+(?:(?:for|on)\\s+)?your?\\b`,
    `\\b${words('until|till|unless|if|when|once|before|after')}\\s+you\\b(?!['\u2019]d\\b|\\s+${words('want|prefer|like|wish|object|disagree|' +
      'see|notice|find|would|say otherwise|tell me otherwise|change your mind|are back|come back')}\\b)`,
    `(?:^|[.!;:,()\\n\u2013\u2014]\\s*|\\s-\\s+)${ORDER}`,
  ].join('|'),
  'i'
);

/** Without the marks around a word, the brackets around it all, and the mark of a list. */
const withoutMarks = (text: string) =>
  text.replace(/[*_`"\u201c\u201d]/g, '').trim().replace(/^(?:[-+\u2013\u2014\u2022]\s+|[([]\s*)+/, '').replace(/[)\]]$/, '');

/**
 * Whether the words behind `Needs operator:` say that nothing is needed. This is for `RUNNING` and `DONE`,
 * where "none" in its many shapes is the usual word. A link or a command in it is no request there.
 */
export function asksNothing(text: string): boolean {
  const plain = withoutMarks(text);
  if (!plain || NO.test(plain)) return true;
  const nothing = plain.match(NOTHING);
  // "Please ignore the earlier alert" is no request to do something.
  return Boolean(nothing) && !ASKS_ALL_THE_SAME.test(plain.slice(nothing![0].length).replace(/\bplease\s+(?=(?:ignore|disregard)\b)/gi, ''));
}

/**
 * Whether the words behind `Needs operator:` only say that this message brings no question, such as "nothing new" or
 * "nothing beyond the two above". What was open before it still is.
 */
export function asksNothingNew(text: string): boolean {
  const plain = withoutMarks(text);
  return /^nothing\s+(?:new|beyond|for\s+this)\b/i.test(plain) && !/[?\uff1f]/.test(plain);
}

// ---- Lists ----

interface Mark {
  /** Null for a bullet. */
  number: number | null;
  words: string;
}

function numberOf(text: string): Mark | null {
  const number = text.match(/^(?:#{1,6}\s+)?(\*\*)?\(?(\d{1,2})[.):]+(\*\*)?(?:\s+(.*))?$/);
  return number && { number: Number(number[2]), words: `${number[1] && !number[3] ? '**' : ''}${number[4] ?? ''}`.trim() };
}

/** What stands behind the number of a day, as in "24. December". "2. May I send it?" is no day. */
const NAMES_MONTH = new RegExp(
  `^(?:${words('january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec')}\\b` +
    `|may\\b(?!\\s+${words('i|we|you|he|she|they|it|the|this|that|our|your')}\\b))`,
  'i'
);

/** The mark that starts a line of a list: "1.", "2)", "(3)", "**4.**", "-", "•" or "- [ ]". A bullet with a number behind it is a number. */
function markOf(text: string): Mark | null {
  const bullet = text.match(/^(?:[-*+\u2013\u2014]\s+|•\s*)(?:\[ ?\]\s+)?(.*)$/);
  return numberOf(bullet ? bullet[1] : text) ?? (bullet && { number: null, words: bullet[1].trim() });
}

type Kind = 'number' | 'bullet' | 'plain';
const kindOf = (mark: Mark | null): Kind => (mark ? (mark.number === null ? 'bullet' : 'number') : 'plain');

const COUNT = words('one|two|three|four|five|six|seven|eight|nine|ten|\\d{1,2}|a few|some|several|these|those|the following|both|all');
const COUNTED = words('thing|decision|question|point|item|answer|step|ask|approval|choice|topic|part|matter|call|request|task|sign-in|sign-off') + 's?';
const COUNTS_POINTS = new RegExp(`\\b${COUNT}\\s+(?:[\\w-]+\\s+){0,2}${COUNTED}\\b|^(?:yes|see\\s+below|below|the\\s+following|these)\\b`, 'i');
const SAYS_NO_MORE = new RegExp(
  `\\b(?:${COUNT}|${COUNTED}|${words('yes|see|below|there|are|is|i|have|here|still|only|just|please|and|small|open|quick|short|more|last|for|from|to|need|' +
    'needs|left|your|yours|you|wait|waiting|waits|on|the|operator|following|as|follows|of|now|today')})\\b`,
  'gi'
);
/** "Two things are yours." announces a list. */
const announces = (text: string) => text.endsWith(':') || (text.length <= 120 && !/[?\uff1f]/.test(text) && COUNTS_POINTS.test(text));
/** "Two things:" says nothing about the points, "For the March letter:" does. */
const worthKeeping = (text: string | null) => (text && /[\p{L}\p{N}]/u.test(text.replace(SAYS_NO_MORE, ' ')) ? text : null);
/** "Pick one of these:" and "Which one fits:" ask one question, and the list has what one can choose. */
const OFFERS_CHOICE =
  /\b(?:which|either|options?|one\s+of|between|choices?)\b|\b(?:pick|choose|select|take)\s+(?:an?|one|the|your|our)\b(?!\s+(?:following|[\w-]*[^\Ws]s)\b)/i;

interface Entry {
  number: number | null;
  words: string;
  more: string[];
  /** The default that stands below this point. */
  own: string | null;
}

/** Several lines as one text, with a mark between those that end without one. */
const inOneLine = (lines: string[]) => lines.reduce((all, line) => (all ? `${all}${/[.!?:;,…]$/.test(all) ? '' : ';'} ${line}` : line), '');

/** What speaks to the person, and not only of the work, such as a link to it. */
const mayAsk = (text: string) => /[?\uff1f]|\b(?:you|yours?|please|operator)\b/i.test(text.replace(/https?:\/\/\S+/g, ' ')) || STARTS_WITH_ORDER.test(text);

/** "I go on with the import" is no question of its own among others. */
const TELLS = /^(?:I|We)(?:['\u2019](?:m|re|ll|ve))?\s(?!.*(?:[?\uff1f]|\b(?:you|your|need|please)\b))/i;

/** The points of a list, up to the default that is for all of them. The rows start with the first point. */
function readEntries(rows: ClosingRow[], asks: boolean): { entries: Entry[]; rest: ClosingRow[] } {
  const base = rows[0].depth + 1;
  const kind = kindOf(markOf(rows[0].text));
  const entries: Entry[] = [];
  const lastDefault = rows.findLastIndex((row) => OWN_DEFAULT.test(row.text));
  let before = '';
  let inDefault = false;
  let inText = false;
  let apart = false;

  /** Whether the default in row `at` is for the point above it alone. */
  function isOwn(at: number, said: string): boolean {
    if (rows[at].depth > base || entries.slice(0, -1).some((entry) => entry.own !== null)) return true;
    const later = rows.slice(at + 1).filter((row) => row.text);
    if (kind === 'number') {
      const next = later.map((row) => (row.depth <= base ? markOf(row.text) : null)).find((mark) => mark?.number != null);
      return next != null && next.number === (entries.at(-1)!.number ?? 0) + 1;
    }
    // Below an empty `Default:` stands its own list.
    if (entries.length > 1 || !said || said.endsWith(':')) return false;
    if (kind === 'plain') return later.some((row) => OWN_DEFAULT.test(row.text));
    return kindOf(later.length ? markOf(later[0].text) : null) === 'bullet';
  }

  for (let at = 0; at < rows.length; at++) {
    const { depth, text } = rows[at];
    if (!text) {
      apart = true;
      continue;
    }
    const last = entries.at(-1);
    const own = last && text.match(OWN_DEFAULT);
    const mark = own ? null : markOf(text);
    // Ordinary text can follow a list without marks and its defaults. It belongs to what stands above it.
    if (apart) inText = asks && kind === 'plain' && at > lastDefault && !mayAsk(untilBlank(rows.slice(at)));
    const told = asks && kind === 'plain' && !mark && (inText || TELLS.test(text));
    const goesOn = !apart && !SENTENCE_END.test(before) && (/^\p{Ll}/u.test(text) || before.length >= WRAPPED_AT);
    if (own) {
      if (!isOwn(at, own[1].trim())) return { entries, rest: rows.slice(at) };
      last.own = [last.own, own[1].trim()].filter(Boolean).join(' ');
      inDefault = true;
    } else if (!last || (depth <= base && (kind !== 'plain' ? kindOf(mark) === kind : !mark && !goesOn && !told))) {
      entries.push({ number: mark?.number ?? null, words: mark ? mark.words : text, more: [], own: null });
      inDefault = false;
    } else if (inDefault && !apart) {
      last.own = mark ? inOneLine([last.own ?? '', mark.words]) : `${last.own} ${text}`.trim();
    } else {
      inDefault = false;
      const line = last.more.at(-1) ?? last.words;
      if (mark || apart || told || SENTENCE_END.test(line)) last.more.push(mark?.number != null ? `${mark.number}. ${mark.words}` : mark?.words ?? text);
      else if (last.more.length) last.more[last.more.length - 1] = `${line} ${text}`;
      else last.words = `${line} ${text}`.trim();
    }
    before = text;
    apart = false;
  }
  return { entries, rest: [] };
}

const wordsOf = (entry: Entry) => inOneLine([entry.words, ...entry.more]);
/** The same with its number, unless that only says that it is the first: "24. December", or "2." for the second choice. */
const inWords = (entry: Entry) =>
  (entry.number === null || (entry.number === 1 && !NAMES_MONTH.test(entry.words)) ? wordsOf(entry) : `${entry.number}. ${wordsOf(entry)}`.trim());
/** All defaults of a list as one text. */
function asOneText(entries: Entry[]): string | null {
  if (entries.length < 2) return entries.length ? inWords(entries[0]) : null;
  if (entries.every((entry) => entry.number !== null)) return entries.map((entry) => `${entry.number}. ${wordsOf(entry)}`).join(' ');
  return inOneLine(entries.map(wordsOf));
}

/** The rows of one text, up to the first blank line. */
const untilBlank = (rows: ClosingRow[]) => {
  const blank = rows.findIndex((row) => !row.text);
  return (blank < 0 ? rows : rows.slice(0, blank)).map((row) => row.text).join(' ');
};

/** The defaults from the first `Default:` on. `spaced`: blank lines stand between the questions as well. */
function readDefaults(below: ClosingRow[], spaced: boolean): { intro: string | null; entries: Entry[] } {
  let rows = below.map((row) => ({ ...row, text: row.text.replace(DEFAULT, '$1').trim() }));
  const oneText = (text: string): Entry[] => [{ number: null, words: text, more: [], own: null }];
  let intro: string | null = null;
  if (rows[0]?.text) {
    const text = untilBlank(rows);
    const inline = inlineNumbered(text);
    if (inline) return { intro: inline.lead, entries: inline.parts.map((part, i) => ({ ...oneText(part)[0], number: i + 1 })) };
    if (!markOf(rows[0].text)) {
      const next = rows.slice(1).find((row) => row.text);
      if (!announces(rows[0].text) || !next || !markOf(next.text)) return { intro, entries: oneText(text) };
      intro = rows[0].text;
      rows = rows.slice(1);
    }
  }
  while (rows.length && !rows[0].text) rows = rows.slice(1);
  if (!rows.length) return { intro, entries: [] };
  const kind = kindOf(markOf(rows[0].text));
  const end = rows.findIndex((row, i) => i > 0 && !rows[i - 1].text && row.text && !markOf(row.text) && row.depth <= rows[0].depth + 1 &&
    (kind !== 'plain' || !spaced));
  return { intro, entries: readEntries(end < 0 ? rows : rows.slice(0, end), false).entries };
}

/** The default of each question: by its number, else by its place, and a single one for all. */
function assignDefaults(entries: Entry[], given: Entry[]): (string | null)[] {
  const numbers = given.map((entry) => entry.number);
  const places = entries.map((entry, i) => entry.number ?? i + 1);
  const isDay = given.length === 1 && places.length === 1 && entries[0].number === null && NAMES_MONTH.test(given[0].words);
  if (given.length && !isDay && new Set(numbers).size === numbers.length && numbers.every((number) => number !== null && places.includes(number))) {
    return places.map((place) => given.filter((entry) => entry.number === place).map(wordsOf)[0] ?? null);
  }
  if (given.length === entries.length) return given.map(numbers.every((number, i) => number === i + 1) && !isDay ? wordsOf : inWords);
  // One for all. When the numbers do not fit, every question shows the whole text, and nothing is guessed.
  return entries.map(() => asOneText(given));
}

type Points = Omit<ClosingPair, 'defaults'>;

function readList(line: string, below: ClosingRow[]): Points {
  let rows = below.slice(below.findIndex((row) => row.text));
  let lead = line;
  if (!lead && !markOf(rows[0].text)) {
    // Words above marks belong to all of them.
    const next = rows.findIndex((row, i) => i > 0 && row.text && !(/^\p{Ll}/u.test(row.text) && !SENTENCE_END.test(rows[i - 1].text)));
    if (next > 0 && markOf(rows[next].text)) {
      lead = untilBlank(rows.slice(0, next));
      rows = rows.slice(next);
    }
  }
  const { entries: found, rest } = readEntries(rows, true);
  const isDay = found.length === 1 && found[0].number !== null && NAMES_MONTH.test(found[0].words);
  const entries = isDay ? [{ ...found[0], number: null, words: `${found[0].number}. ${found[0].words}` }] : found;
  const spaced = entries.length > 1 && rows.some((row, i) => !row.text && i < rows.length - rest.length - 1);
  const { intro: defaultIntro, entries: given } = readDefaults(rest, spaced);

  const defaults = Math.max(entries.filter((entry) => entry.own !== null).length, given.length === entries.length ? given.length : 0);
  const choice = OFFERS_CHOICE.test(lead);
  const each = entries.some((entry) => /[?\uff1f][^\p{L}\p{N}]*$/u.test(entry.words) || (!choice && STARTS_WITH_ORDER.test(entry.words)));
  if (lead && defaults < 2 && !each && (choice || !announces(lead))) {
    const own = entries.find((entry) => entry.own);
    return {
      isChoice: true, intro: null, defaultIntro: worthKeeping(defaultIntro),
      points: [{
        number: null, ask: lead, said: lead, rawDefault: own ? `${own.words}: ${own.own}` : asOneText(given),
        more: entries.flatMap((entry) => [`${entry.number === null ? '' : `${entry.number}. `}${entry.words}`, ...entry.more]),
      }],
    };
  }
  const shared = assignDefaults(entries, given);
  return {
    isChoice: false, intro: worthKeeping(lead), defaultIntro: worthKeeping(defaultIntro),
    points: entries.map((entry, i) => ({
      number: entry.number, ask: entry.words, more: entry.more, rawDefault: entry.own ?? shared[i], said: [entry.words, ...entry.more].join('\n'),
    })),
  };
}

/**
 * A question on the line itself, which goes on up to its default. The default goes on up to a blank line.
 * The line may hold several questions, as "(1) ... (2) ..." does.
 */
function readText(line: string, below: ClosingRow[]): Points {
  let ask = line;
  let rawDefault: string | null = null;
  const end = below.findIndex((row) => !row.text || DEFAULT.test(row.text));
  const said = [line, ...(end < 0 ? below : below.slice(0, end)).map((row) => row.text)].join('\n');
  for (let at = 0; at < below.length; at++) {
    const { text } = below[at];
    if (!text) {
      if (rawDefault !== null) break;
      continue;
    }
    const own = text.match(DEFAULT);
    if (own && !own[1].trim() && rawDefault === null) {
      rawDefault = asOneText(readDefaults(below.slice(at), false).entries);
      break;
    }
    if (own || rawDefault !== null) rawDefault = [rawDefault, own ? own[1].trim() : text].filter(Boolean).join(' ');
    else ask = `${ask} ${text}`.trim();
  }
  return { isChoice: false, intro: null, defaultIntro: null, points: ask ? [{ number: null, ask, more: [], rawDefault, said }] : [] };
}

function readPair(line: string, below: ClosingRow[], goesOn: boolean): Points {
  const first = below.find((row) => row.text);
  const mark = first && !DEFAULT.test(first.text) ? markOf(first.text) : null;
  if (line) return mark && (announces(line) || /[?\uff1f]$/.test(line)) ? readList(line, below) : readText(line, below);
  if (!first || DEFAULT.test(first.text)) return readText('', []);
  // Below an empty line, a blank one and a state word that says that the agent needs nobody, a link or a remark is no question.
  const isAside = goesOn && !below[0].text && !below.some((row) => markOf(row.text) || DEFAULT.test(row.text) || mayAsk(row.text));
  if (isAside) return readText('', []);
  // "none" on the line below, with more words after it, is one text.
  return !mark && NOTHING.test(withoutMarks(first.text)) ? readText(first.text, below.slice(below.indexOf(first) + 1)) : readList('', below);
}

/** The lines of every default in these rows, each up to the first blank one below its words. */
function linesOfDefaults(rows: ClosingRow[]): string[][] {
  const all: string[][] = [];
  let isOpen = false;
  for (const { text } of rows) {
    const own = text.match(DEFAULT);
    if (own && !isOpen) all.push([]);
    isOpen = Boolean(own) || (isOpen && (Boolean(text) || !all.at(-1)!.some(Boolean)));
    const line = own ? own[1].trim() : text;
    if (isOpen) all.at(-1)!.push(markOf(line)?.words ?? line);
  }
  return all;
}

/**
 * Every `Needs operator:` in the rows below the closing word, and a `Default:` without one. `goesOn`: that word is
 * RUNNING or DONE.
 */
export function readClosingPairs(rows: ClosingRow[], goesOn: boolean): ClosingPair[] {
  const pairs: ClosingPair[] = [];
  let start = 0;
  for (let at = 1; at <= rows.length; at++) {
    if (rows[at] && !ASK.test(rows[at].text) && !ENDS_PAIR.test(rows[at].text)) continue;
    const ask = rows[start].text.match(ASK);
    const part = rows.slice(start, at);
    const defaults = linesOfDefaults(part);
    if (ask) pairs.push({ ...readPair(ask[1].trim(), part.slice(1), goesOn), defaults });
    else if (defaults.length) pairs.push({ ...readText('', []), defaults });
    start = at;
  }
  return pairs;
}
