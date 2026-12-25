/**
 * The lines below an agent's closing word: `Needs operator:` and `Default:`, with their words behind them or
 * as a list on the lines below. Every word ends up in a question, in what stands beside it or in its default, or
 * in the `rest` of the pair above it, because the page shows the questions in place of these lines. Whether a
 * question needs the person is for `parseClosingBlock`.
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
  /** What stands below it and is no part of it, such as a paragraph on the tests. */
  beside: string[];
  rawDefault: string | null;
  /** Its words up to the first blank line, with their line breaks: the part that can say "none". */
  said: string;
  /** All of its lines but its default. */
  lines: string[];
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
  /** What stands there and belongs to none of its questions, with its blank lines. */
  rest: string[];
}

const ASK = /^Needs operator:\s*(.*)$/i;
const DEFAULT = /^Default:\s*(.*)$/i;
/** A default below its own question can carry a mark, stars or a second word. */
const OWN_DEFAULT = /^(?:[-*•+–]\s+)?[*_]{0,2}(?:Proposed\s+)?Default(?:\s+action)?[*_]{0,2}\s*:\s*[*_]{0,2}\s*(.*)$/i;
const ENDS_PAIR = /^(?:---+|NEEDS YOU|DONE|RUNNING|FAILED)$/;
/** The row of marks between the heading of a table and its rows. */
const TABLE_RULE = /^(?=.*\|)[|:\s-]+$/;
/** One line of code, or the lines of a code block. */
const IS_CODE = /^`[^`]+`(?:\n`[^`]+`)*$/;
/** The last words of a sentence. A line without them goes on in the next one. */
const SENTENCE_END = /[.!?:;…？][)\]"'”’»*_`]*$/;
/** A line this long was wrapped, so the next one goes on with it although it starts with a capital letter. */
const WRAPPED_AT = 70;

export const FENCED_CODE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
/** Holds the lines of a code block together until the text is split into lines. */
const CODE_BREAK = '\u2028';
const codeRow = (block: string) => {
  const lines = block.slice(3, -3).split('\n');
  // Behind the marks can stand the language.
  const code = (lines.length > 1 ? lines.slice(1) : lines).map((line) => line.replace(/`/g, "'").trim()).filter(Boolean);
  return code.map((line) => `\`${line}\``).join(CODE_BREAK);
};
/** The text with each code block as one line of code, so that no line in it is a closing line or a point of a list. */
export function codeInRows(text: string): string {
  const all: string[] = [];
  let from = 0;
  for (const block of text.matchAll(FENCED_CODE)) {
    all.push(text.slice(from, block.index), codeRow(block[0]));
    from = block.index + block[0].length;
  }
  all.push(text.slice(from));
  // The line that a block ends or begins on is no blank line.
  return all.map((part, i) => {
    if (i % 2) return part;
    const [first, last] = [part.indexOf('\n'), part.lastIndexOf('\n')];
    const end = i < all.length - 1 && last >= 0 && !part.slice(last + 1).trim() ? last : part.length;
    const start = i && first >= 0 && !part.slice(0, first).trim() ? first + 1 : 0;
    return start > end ? null : part.slice(start, end);
  }).filter((part) => part !== null).join('\n');
}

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
      .replace(/^Default\s+(?:for\s+)?#?(\d{1,2}):\s*/i, 'Default: $1. ')
      .replaceAll(CODE_BREAK, '\n'),
  };
}

/** The questions a line holds after "1.", "2." and so on, and the words before the first when they say more than "two things". */
export function inlineNumbered(text: string, source: 'closing' | 'plain' = 'closing'): { lead: string | null; parts: string[] } | null {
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
  const rawLead = trimmed.slice(0, matches[0].index).trim();
  if (
    source === 'plain' && rawLead &&
    (OFFERS_CHOICE.test(rawLead) || /\bprefer\b/i.test(rawLead)) &&
    !parts.every((part) => /[?？؟]["'”’»)\]*_~`]*$/.test(part))
  ) {
    return null;
  }
  return parts.length >= 2 ? { lead: worthKeeping(rawLead), parts } : null;
}

// ---- What says that nothing is needed ----

const words = (list: string) => `(?:${list.trim().split(/\s*\|\s*/).map((word) => word.replace(/ /g, '\\s+')).join('|')})`;

const NOW = 'right now|for now|now|yet|at the moment|at present|at this point|at this stage|at this time|for the moment|for the time being|currently';
/** The next words of "needs your approval". "Nothing needs your approval but the price" goes on with something else. */
const OF_YOURS = `(?: (?!${words('except|excluding|barring|but|besides|outside|only|save|beyond|than|until|till|unless|if|while|when|once|before|after|as|because|since|for|from|on|in|at|to|with|about')}\\b)[\\w-]+){1,3}`;
/** "none", and what agents write for it: "nothing right now", "no action needed", "none until the import has ended". */
const NOTHING = new RegExp(
  `^(?:none|nil|nobody|no\\s+one|n\\s*/\\s*a|not\\s+${words(`applicable|needed|required|necessary|${NOW}`)}|all\\s+${words('good|set|clear|done|fine')}` +
    `|nothing(?:\\s+${words('else|new|more|further|open|specific|blocking|urgent|outstanding|pending|left|remaining')})*(?:\\s+(?:that\\s+)?` +
    `${words(`you need to do|you have to do|needs you|needs your${OF_YOURS}|needs the operator|requires you|requires your${OF_YOURS}|requires action|waits|depends|` +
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
/** The wish for a look, which is what finished work waits for. */
const STARTS_WITH_LOOK = new RegExp(`^(?:${words('and|please|just|then|also|now|first')}\\s+)*${words('review|check|verify|test|try|read|look at|listen to|watch')}\\b`, 'i');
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

/** "No approval yet" can say that one is missing. "No approval needed" and "no open decision" cannot. */
const IS_MISSING = new RegExp(`^(?!.*\\b${words('needed|required|necessary|open|pending|outstanding|left|remaining')}\\b)` +
  `no\\s.*\\b${words('answer|reply|response|approval|decision|input|confirmation|review|sign-off|help')}s?\\b`, 'i');

/** Says it of a part only, such as "nothing urgent" and "nothing else". The rest can be open. "No further action needed" says it of all. */
const OF_A_PART = /^nothing\s+(?:else|more|further|specific)\b|\b(?:new|other|urgent|immediate|blocking)\b/i;

/** Whether nothing stands there but "none" or its like, also "nothing urgent". "None for the import" says more. */
function saysNothing(text: string): boolean {
  const plain = withoutMarks(text);
  return NO.test(plain) || (!/[\p{L}\p{N}]/u.test(plain.replace(NOTHING, '')) && !IS_MISSING.test(plain));
}
/** The same for all that could be needed, so that nothing can be open. */
export const isBareNothing = (text: string): boolean => saysNothing(text) && !OF_A_PART.test(withoutMarks(text));

/** The question without the "None." before it, as in "None tonight. The release waits for your word." */
export function behindNothing(text: string): string {
  const nothing = text.match(NOTHING)?.[0] ?? '';
  const end = nothing && saysNothing(nothing) && text.slice(nothing.length).match(/^\s*[.!]\s+(?=\S)/);
  return end ? text.slice(nothing.length + end[0].length) : text;
}

/**
 * Whether the words behind `Needs operator:` only say that this message brings no question, such as "nothing new" or
 * "nothing beyond the two above". What was open before it still is. This is for `RUNNING` and `DONE` as well.
 */
export function asksNothingNew(text: string): boolean {
  const plain = withoutMarks(text);
  return /^nothing\s+(?:new|beyond|for\s+this)\b/i.test(plain) && !/[?\uff1f]/.test(plain);
}

/**
 * A link, "#12", or behind a colon a path to a file or from the root, and any behind "Branch:". "Landing page: yes/no" and
 * "New version: 1.2/1.3" are a choice.
 */
const POINTER = new RegExp('https?:\\/\\/\\S+|#\\d+\\b|(?<=\\bbranch:\\s*`?)[\\w.-]+\\/[\\w./-]+' +
  '|(?<=:\\s*`?)(?!v?\\d+(?:\\.\\d+)+(?:\\/v?\\d+(?:\\.\\d+)+)+(?![\\w/-]|\\.\\w))(?=[~/]|[\\w./-]*\\.\\w)[\\w.~-]*\\/[\\w./-]+', 'gi');
/** With any other word a line says more than where the work is: "Approve https://…", "PR #7: merge on green". */
const PLACE_WORDS = new RegExp(`\\b${words('pr|prs|pull requests?|merge requests?|issues?|ticket|commits?|branch|links?|url|page|landing page|start page|site|website|' +
  'preview|repo|repository|files|folder|report|notes|docs?|document|screenshots?|pictures?|video|build|version|the|new|live|on|main|checks|tests|ci|green|passed|' +
  'merged|deployed|published|is|are|as|and|all')}\\b`, 'gi');
/** Whether a line only says where something is, such as "PR: https://…" or "Branch: feat/new-price". */
export function isPlace(line: string): boolean {
  const rest = line.replace(POINTER, ' ');
  return rest !== line && !/[\p{L}\p{N}?\uff1f]/u.test(rest.replace(PLACE_WORDS, ' '));
}

/**
 * Whether every line from `Needs operator:` to its default says "none" and no more, or only where the work is. Any
 * other word there can be something that is still open, and no rule can tell. Below the default a remark may stand,
 * and no order but the wish for a look. Others read the questions there, and what the default says.
 */
export function needsNothing(rows: ClosingRow[]): boolean {
  let label: 'ask' | 'default' | null = null;
  return rows.every(({ text }) => {
    const ask = text.match(ASK);
    const isDefault = OWN_DEFAULT.test(text);
    if (ask || isDefault) label = ask ? 'ask' : 'default';
    if (label !== 'ask') {
      const below = markOf(text)?.words ?? text;
      return label === null || isDefault || !STARTS_WITH_ORDER.test(below) || STARTS_WITH_LOOK.test(below);
    }
    const said = withoutMarks(ask ? ask[1] : text);
    const nothing = said.match(NOTHING)?.[0] ?? '';
    const left = said.slice(nothing.length);
    return isBareNothing(nothing) && (isBareNothing(left) || isPlace(left));
  });
}

// ---- Lists ----

interface Mark {
  /** Null where none stands there. */
  number: number | null;
  /** A dash or its like stands first, also when the agent's own number follows it. */
  isBullet: boolean;
  words: string;
}

function numberOf(text: string): Mark | null {
  const number = text.match(/^(?:#{1,6}\s+)?(\*\*)?\(?(\d{1,2})[.):]+(\*\*)?(?:\s+(.*))?$/);
  return number && { number: Number(number[2]), isBullet: false, words: `${number[1] && !number[3] ? '**' : ''}${number[4] ?? ''}`.trim() };
}

/** What stands behind the number of a day, as in "24. December". "2. May I send it?" is no day. */
const NAMES_MONTH = new RegExp(
  `^(?:${words('january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec')}\\b` +
    `|may\\b(?!\\s+${words('i|we|you|he|she|they|it|the|this|that|our|your')}\\b))`,
  'i'
);

/** The mark that starts a line of a list: "1.", "2)", "(3)", "**4.**", "-", "•" or "- [ ]". "- 1." has both. */
function markOf(text: string): Mark | null {
  const bullet = text.match(/^(?:[-*+\u2013\u2014]\s+|•\s*)(?:\[ ?\]\s+)?(.*)$/);
  const number = numberOf(bullet ? bullet[1] : text);
  return bullet ? { number: number?.number ?? null, isBullet: true, words: number?.words ?? bullet[1].trim() } : number;
}

/** The line of a list as the page reads one, so that it sets the points apart. */
const asLine = (mark: Pick<Mark, 'number' | 'words'>) => `${mark.number === null ? '-' : `${mark.number}.`} ${mark.words}`;

type Kind = 'number' | 'bullet' | 'plain';
/** What stands first in a line says what kind of list it is in. */
const kindOf = (mark: Mark | null): Kind => (mark ? (mark.isBullet ? 'bullet' : 'number') : 'plain');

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
export const worthKeeping = (text: string | null) => (text && /[\p{L}\p{N}]/u.test(text.replace(SAYS_NO_MORE, ' ')) && !saysNothing(text) ? text : null);
/** "Pick one of these:" and "Which one fits:" ask one question, and the list has what one can choose. */
const OFFERS_CHOICE =
  /\b(?:which|either|options?|one\s+of|between|choices?)\b|\b(?:pick|choose|select|take)\s+(?:an?|one|the|your|our)\b(?!\s+(?:following|[\w-]*[^\Ws]s)\b)/i;

interface Entry {
  number: number | null;
  words: string;
  more: string[];
  beside: string[];
  /** The default that stands below this point. */
  own: string | null;
}

/** Several lines as one text, with a mark between those that end without one. */
const inOneLine = (lines: string[]) => lines.reduce((all, line) => (all ? `${all}${/[.!?:;,…]$/.test(all) ? '' : ';'} ${line}` : line), '');

/** What speaks to the person, and not only of the work, such as a link to it. */
const mayAsk = (text: string) => /[?\uff1f]|\b(?:you|yours?|please|operator)\b/i.test(text.replace(/https?:\/\/\S+/g, ' ')) || STARTS_WITH_ORDER.test(text);

/** "The tests are green as well" says something of the work, and "The day, Monday or Tuesday" names a question. */
const STATES = /\b(?:is|are|was|were|has|have|had|goes|went|works?|worked|runs?|ran|pass(?:es|ed)?|took)\b/i;
/** The last line above a list that belongs to it: "What I did:", or one that is a heading or in bold. */
const LEADS = /:[*_]*$|^#{1,6}\s|^\*\*.+\*\*$/;
/** "I go on with the import" is no question of its own among others. */
const TELLS = /^(?:I|We)(?:['\u2019](?:m|re|ll|ve))?\s(?!.*(?:[?\uff1f]|\b(?:you|your|need|please)\b))/i;

/** Whether a line goes on with the sentence of the one above it. */
const goesOnWith = (before: string, text: string) => !SENTENCE_END.test(before) && (/^\p{Ll}/u.test(text) || before.length >= WRAPPED_AT);

const isQuestion = (text: string) => /[?\uff1f][^\p{L}\p{N}]*$/u.test(text);
/**
 * Whether a line right below a default is a question, or has a default of its own. `end`: the next default below it, or a
 * blank line. With a capital letter it begins one, however long the default above it is.
 */
function beginsAsk(text: string, before: string, end: string): boolean {
  const own = end.match(OWN_DEFAULT);
  // "Default 2:" is the second default of one list.
  return (isQuestion(text) || (own !== null && !numberOf(own[1]))) && (markOf(text) !== null || /^[^\p{L}]*\p{Lu}/u.test(text) || !goesOnWith(before, text));
}

/** The points of a list, up to the default that is for all of them. The rows start with the first point. */
function readEntries(rows: ClosingRow[], asks: boolean): { entries: Entry[]; rest: ClosingRow[] } {
  const base = rows[0].depth + 1;
  const kind = kindOf(markOf(rows[0].text));
  const entries: Entry[] = [];
  const lastDefault = rows.findLastIndex((row) => OWN_DEFAULT.test(row.text));
  let before = '';
  let inDefault = false;
  /** In a paragraph that asks nothing, and in a list below it that could be taken for this one. */
  let inText = false;
  let inItsList = false;
  let apart = false;
  /** The next row below this one that is blank or a default. */
  let end = 0;

  /** The next row below each one that begins a point for sure: one with a number, or a bullet with words that ask. */
  const nextBelow: (Mark | null)[] = [];
  for (let at = rows.length - 1, next: Mark | null = null; at >= 0; at--) {
    nextBelow[at] = next;
    const mark = rows[at].depth <= base ? markOf(rows[at].text) : null;
    if (mark && (mark.number !== null ? kind === 'number' || mark.isBullet : kind !== 'number' && mayAsk(mark.words))) next = mark;
  }
  /** Whether a row has the number that comes after the one of the last point. */
  const isNext = (mark: Mark | null) => mark !== null && mark.number === (entries.at(-1)?.number ?? NaN) + 1;
  const isPoint = (mark: Mark | null) => mark !== null && (kind === 'number' ? mark.number !== null : kind === 'bullet' && (mark.isBullet || isNext(mark)));
  /** Whether row `at` stands between two points of the list. */
  const isBetween = (at: number) => isNext(nextBelow[at]) || (kind === 'bullet' && nextBelow[at] !== null);

  /** Whether the default in row `at` is for the point above it alone. */
  function isOwn(at: number, said: string): boolean {
    if (rows[at].depth > base || entries.slice(0, -1).some((entry) => entry.own !== null) || isNext(nextBelow[at])) return true;
    // Below an empty `Default:` stands its own list.
    if (kind === 'number' || entries.length > 1 || !said || said.endsWith(':')) return false;
    const later = rows.slice(at + 1).filter((row) => row.text);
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
    // Ordinary text can stand below a question and its default, or between the two. It belongs to what stands above it.
    if (apart && asks && last && kind === 'plain') {
      const words = paragraphAt(rows, at);
      inText = !mayAsk(words) && (at > lastDefault || (last.own === null && STATES.test(words)));
    } else if (apart && asks && last && depth <= base) {
      // The list goes on below a paragraph, unless that one leads to a list of its own.
      inText = !mark || (inText && (inItsList || LEADS.test(before)));
    }
    if (!inItsList && depth <= base && isNext(mark)) inText = false;
    const told = asks && (kind === 'plain' ? !mark && (inText || TELLS.test(text) || IS_CODE.test(text)) : inText && !mayAsk(mark?.words ?? text));
    if (inDefault && end <= at) end = endOfText(rows, at);
    const goesOn = !apart && goesOnWith(before, text) && !(inDefault && asks && beginsAsk(text, before, rows[end]?.text ?? ''));
    if (own) {
      if (!isOwn(at, own[1].trim())) return { entries, rest: rows.slice(at) };
      last.own = [last.own, own[1].trim()].filter(Boolean).join(' ');
      inDefault = true;
    } else if (!last || (depth <= base && !told && (kind !== 'plain' ? isPoint(mark) : !mark && !goesOn))) {
      entries.push({ number: mark?.number ?? null, words: mark ? mark.words : text, more: [], beside: [], own: null });
      inDefault = false;
    } else if (inDefault && !apart) {
      last.own = mark ? inOneLine([last.own ?? '', mark.words]) : `${last.own} ${text}`.trim();
    } else {
      inDefault = false;
      const line = last.more.at(-1) ?? last.words;
      // The words of a default are one text.
      const said = !mark ? text : asks || mark.number !== null ? asLine(mark) : mark.words;
      if (told && isPoint(mark)) inItsList = true;
      if (told && inText && !isBetween(at)) last.beside.push(...(apart && last.beside.length ? ['', said] : [said]));
      else if (mark || apart || told || text.includes('\n') || SENTENCE_END.test(line)) last.more.push(said);
      else if (last.more.length) last.more[last.more.length - 1] = `${line} ${text}`;
      else last.words = `${line} ${text}`.trim();
    }
    before = text;
    apart = false;
  }
  return { entries, rest: [] };
}

const linesOf = (entry: Entry) => [entry.words, ...entry.more, ...entry.beside];
const wordsOf = (entry: Entry) => inOneLine(linesOf(entry));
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
/** The next row from `at` on that is blank or a default. */
const endOfText = (rows: readonly ClosingRow[], at: number) => {
  while (rows[at]?.text && !OWN_DEFAULT.test(rows[at].text)) at++;
  return at;
};
/** The text that begins in this row, up to a blank line or a default. */
const paragraphAt = (rows: readonly ClosingRow[], at: number) => rows.slice(at, endOfText(rows, at)).map((row) => row.text).join(' ');

/** The defaults from the first `Default:` on, and the rows below them. `spaced`: blank lines stand between the questions as well. */
function readDefaults(below: ClosingRow[], spaced: boolean): { intro: string | null; entries: Entry[]; rest: ClosingRow[] } {
  let rows = below.map((row) => ({ ...row, text: row.text.replace(OWN_DEFAULT, '$1').trim() }));
  const oneText = (text: string): Entry[] => [{ number: null, words: text, more: [], beside: [], own: null }];
  let intro: string | null = null;
  if (rows[0]?.text) {
    const text = untilBlank(rows);
    const blank = rows.findIndex((row) => !row.text);
    const rest = blank < 0 ? [] : below.slice(blank);
    const inline = inlineNumbered(text);
    if (inline) return { intro: inline.lead, entries: inline.parts.map((part, i) => ({ ...oneText(part)[0], number: i + 1 })), rest };
    if (!markOf(rows[0].text)) {
      const next = rows.slice(1).find((row) => row.text);
      if (!announces(rows[0].text) || !next || !markOf(next.text)) return { intro, entries: oneText(text), rest };
      intro = rows[0].text;
      rows = rows.slice(1);
    }
  }
  while (rows.length && !rows[0].text) rows = rows.slice(1);
  if (!rows.length) return { intro, entries: [], rest: [] };
  const kind = kindOf(markOf(rows[0].text));
  const end = rows.findIndex((row, i) => i > 0 && !rows[i - 1].text && row.text && !markOf(row.text) && row.depth <= rows[0].depth + 1 &&
    (kind !== 'plain' || !spaced));
  return { intro, entries: readEntries(end < 0 ? rows : rows.slice(0, end), false).entries, rest: end < 0 ? [] : below.slice(below.length - rows.length + end) };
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
  const all = asOneText(given);
  return entries.map(() => all);
}

/**
 * The same with an order above the points in front. An agent counts its defaults by the points, so the order has none, unless there
 * is one for it as well or one stands for all of them.
 */
function withOrder(order: Entry[], entries: Entry[], given: Entry[]): (string | null)[] {
  if (order.length && given.length === entries.length + 1) return assignDefaults([...order, ...entries], given);
  const each = assignDefaults(entries, given);
  const isForAll = each.every((one) => one === asOneText(given)) && !(given.length === entries.length && given[0].number !== null);
  return [...order.map(() => (isForAll ? each[0] : null)), ...each];
}

interface Points extends Omit<ClosingPair, 'defaults' | 'rest'> {
  /** The rows below its last default that belong to none of its questions. */
  rest: ClosingRow[];
}
const nothingIn = (rest: ClosingRow[]): Points => ({ isChoice: false, intro: null, defaultIntro: null, points: [], rest });

/** How many rows stand above a list and speak of it. A question among them stands for itself, unless the list begins right below it. */
function rowsOfLead(rows: ClosingRow[]): number {
  const list = rows.findIndex((row) => markOf(row.text));
  if (list > 0 && !rows.slice(0, list).some((row) => mayAsk(row.text) || OWN_DEFAULT.test(row.text))) return list;
  const next = rows.findIndex((row, i) => i > 0 && row.text && !(/^\p{Ll}/u.test(row.text) && !SENTENCE_END.test(rows[i - 1].text)));
  return next > 0 && markOf(rows[next].text) ? next : 0;
}

/** What can say "none": the words on the line, and those right below it. */
function saidAt(line: string, below: ClosingRow[]): string {
  const end = below.findIndex((row) => !row.text || DEFAULT.test(row.text));
  return [line, ...(end < 0 ? below : below.slice(0, end)).map((row) => row.text)].join('\n');
}

/** Whether a point above the first default in these rows is a question or an order. */
function holdsAsk(rows: ClosingRow[]): boolean {
  const end = rows.findIndex((row) => OWN_DEFAULT.test(row.text));
  return (end < 0 ? rows : rows.slice(0, end)).some((row) => {
    const mark = markOf(row.text);
    return mark !== null && (isQuestion(mark.words) || STARTS_WITH_ORDER.test(mark.words));
  });
}

/** Whether two points stand in these rows, or one with a default of its own. The first row is a point. One that says "none" is none. */
function holdsList(rows: ClosingRow[]): boolean {
  const base = rows[0].depth + 1;
  const kind = kindOf(markOf(rows[0].text));
  let points = 0;
  return rows.some(({ depth, text }) => {
    const mark = depth > base ? null : markOf(text);
    if (mark && kindOf(mark) === kind && !NOTHING.test(withoutMarks(mark.words))) points++;
    return points > 1 || (points > 0 && depth > base && OWN_DEFAULT.test(text));
  });
}

function readList(line: string, below: ClosingRow[]): Points {
  let rows = below.slice(below.findIndex((row) => row.text));
  let lead = line;
  if (!lead && !markOf(rows[0].text)) {
    const above = rowsOfLead(rows);
    lead = rows.slice(0, above).map((row) => row.text).filter(Boolean).join(' ');
    rows = rows.slice(above);
  }
  const { entries: found, rest: shared } = readEntries(rows, true);
  const isDay = found.length === 1 && found[0].number !== null && NAMES_MONTH.test(found[0].words);
  const entries = isDay ? [{ ...found[0], number: null, words: `${found[0].number}. ${found[0].words}` }] : found;
  const spaced = entries.length > 1 && rows.some((row, i) => !row.text && i < rows.length - shared.length - 1);
  const { intro: defaultIntro, entries: given, rest } = readDefaults(shared, spaced);

  const defaults = Math.max(entries.filter((entry) => entry.own !== null).length, given.length === entries.length ? given.length : 0);
  // One below the last point can be for all of them.
  const hasOwn = entries.slice(0, -1).some((entry) => entry.own !== null);
  const choice = OFFERS_CHOICE.test(lead);
  const each = entries.some((entry) => isQuestion(entry.words) || (!choice && STARTS_WITH_ORDER.test(entry.words)));
  // Words that ask nothing are a heading above points with a number, which want an answer each.
  const isHeading = announces(lead) || !worthKeeping(lead) || (!mayAsk(lead) && entries.every((entry) => entry.number !== null));
  // Points that all say "none" leave the question to the words above them.
  const isBare = worthKeeping(lead) !== null && entries.every((entry) => NOTHING.test(withoutMarks(entry.words)));
  if (lead && (isBare || (defaults < 2 && !each && (choice || !(isHeading || hasOwn))))) {
    const own = entries.flatMap((entry) => (entry.own ? [hasOwn ? `${entry.words}: ${entry.own}` : entry.own] : []));
    const isMarked = markOf(rows[0].text) !== null;
    const choices = entries.flatMap((entry) => [isMarked ? asLine(entry) : entry.words, ...entry.more]);
    const beside = entries.flatMap((entry) => entry.beside);
    return {
      isChoice: true, intro: null, defaultIntro: worthKeeping(defaultIntro), rest,
      points: [{
        number: null, ask: lead, said: line ? saidAt(line, below) : lead, rawDefault: inOneLine([...own, asOneText(given) ?? ''].filter(Boolean)) || null,
        more: choices, beside, lines: [lead, ...choices, ...beside],
      }],
    };
  }
  // Among points that ask, an order above them is an ask of its own. Numbers below it would count without it.
  const order: Entry[] = each && /[.!]$/.test(lead) && mayAsk(lead) && !isHeading && entries.every((entry) => entry.number === null)
    ? [{ number: null, words: lead, more: [], beside: [], own: null }] : [];
  const defaultOf = withOrder(order, entries, given);
  if (order.length) {
    entries.unshift(...order);
    lead = '';
  }
  // One that goes only to points with a default of their own stands below the first of them.
  const taken = new Set(entries.flatMap((entry, i) => (entry.own === null ? [defaultOf[i]] : [])));
  const spare = entries.map((_, i) => (defaultOf[i] && !taken.has(defaultOf[i]) && defaultOf.indexOf(defaultOf[i]) === i ? [`Default: ${defaultOf[i]}`] : []));
  // Where only some points have a number behind their dash, it is a part of their words.
  const isMixed = entries.some((entry) => entry.number === null);
  return {
    isChoice: false, intro: worthKeeping(lead), defaultIntro: worthKeeping(defaultIntro), rest,
    points: entries.map((entry, i) => {
      const ask = isMixed && entry.number !== null && !isBareNothing(entry.words) ? asLine(entry) : entry.words;
      const beside = [...entry.beside, ...spare[i]];
      return {
        number: isMixed ? null : entry.number, ask, more: entry.more, beside, lines: [ask, ...entry.more, ...beside],
        rawDefault: entry.own ?? defaultOf[i], said: [entry.words, ...entry.more].join('\n'),
      };
    }),
  };
}

/**
 * A question on the line itself, which goes on up to its default. The default goes on up to a blank line, or up to
 * the next question. The line may hold several questions, as "(1) ... (2) ..." does.
 */
function readText(line: string, below: ClosingRow[]): Points {
  const lines: string[] = [];
  let rawDefault: string | null = null;
  let defaultIntro: string | null = null;
  let rest: ClosingRow[] = [];
  for (let at = 0, end = 0; at < below.length; at++) {
    const { text } = below[at];
    if (!text) {
      if (rawDefault === null) continue;
      rest = below.slice(at);
      break;
    }
    const own = text.match(DEFAULT);
    if (own && !own[1].trim() && rawDefault === null) {
      const given = readDefaults(below.slice(at), false);
      [rawDefault, defaultIntro, rest] = [asOneText(given.entries), worthKeeping(given.intro), given.rest];
      break;
    }
    if (!own && rawDefault !== null) {
      if (end <= at) end = endOfText(below, at);
      if (beginsAsk(text, below[at - 1].text, below[end]?.text ?? '')) {
        rest = below.slice(at);
        break;
      }
    }
    if (own || rawDefault !== null) rawDefault = [rawDefault, own ? own[1].trim() : text].filter(Boolean).join(' ');
    else lines.push(text);
  }
  // A code block of several lines stands below the question, and a single line of code in it.
  const isBlock = (text: string) => text.includes('\n');
  const ask = [line, ...lines.filter((text) => !isBlock(text))].join(' ');
  return { isChoice: false, intro: null, defaultIntro, points: [{ number: null, ask, more: lines.filter(isBlock), beside: [], lines: [line, ...lines], rawDefault, said: saidAt(line, below) }], rest };
}

/** The number of a point that stands in the middle of a line. */
const NUMBER_IN_LINE = /(?<=^|[;:\s])\(?(\d{1,2})[.)](?=\s)/g;
/** The words before a list that begins on the line itself, and its first points: "Two things: 1. Approve it", with "2." below. */
function listOnLine(line: string, below: ClosingRow[]): { lead: string; points: ClosingRow[] } | null {
  const next = below.find((row) => markOf(row.text));
  const { number, isBullet } = markOf(next?.text ?? '') ?? {};
  if (isBullet) return markOf(line)?.isBullet ? { lead: '', points: [{ depth: next!.depth, text: line }] } : null;
  const starts = [...line.matchAll(NUMBER_IN_LINE)];
  if (!starts.length || starts.some((start, i) => Number(start[1]) !== number! - starts.length + i)) return null;
  const points = starts.map((start, i) => ({ depth: next!.depth, text: line.slice(start.index, starts[i + 1]?.index).replace(/[;\s]+$/, '') }));
  return { lead: line.slice(0, starts[0].index).trim(), points };
}

function readPair(line: string, below: ClosingRow[], inPassing: boolean): Points {
  const at = below.findIndex((row) => row.text);
  const first = below[at];
  const mark = first && !DEFAULT.test(first.text) ? markOf(first.text) : null;
  if (line) {
    const isNone = NOTHING.test(withoutMarks(line));
    const onLine = isNone ? null : listOnLine(line, below);
    if (onLine) return readList(onLine.lead, [...onLine.points, ...below]);
    // Below "none" stands a list of asks or of what was done. An agent that waits for nobody has to ask in it.
    const isList = mark && ((isNone && holdsAsk(below)) || (!(isNone && inPassing) && (announces(line) || isQuestion(line) || holdsList(below.slice(at)))));
    return isList ? readList(saysNothing(line) ? '' : line, below) : readText(line, below);
  }
  if (!first || DEFAULT.test(first.text)) return nothingIn(below);
  // Below an empty line, a blank one and a state word that says that the agent needs nobody, a link or a remark is no question.
  const isAside = inPassing && !below[0].text && !below.some(({ text }) => markOf(text) || DEFAULT.test(text) || IS_CODE.test(text) || mayAsk(text));
  if (isAside) return nothingIn(below);
  // "none" on the line below says what it says on the line itself.
  return !mark && NOTHING.test(withoutMarks(first.text)) ? readPair(first.text, below.slice(at + 1), inPassing) : readList('', below);
}

/** Whether below the default of a question another one begins in row `at`: a default stands right below it, or it is the first thing there and asks. */
function beginsPair(rows: ClosingRow[], at: number, inPassing: boolean): boolean {
  const { text } = rows[at];
  if (!text || OWN_DEFAULT.test(text) || rows[at - 1]?.text) return false;
  const mark = markOf(text);
  const own = rows[endOfText(rows, at)]?.text.match(OWN_DEFAULT);
  if (own && !isBareNothing(own[1])) return true;
  const isFirst = rows.findIndex((row) => row.text) === at;
  return Boolean(own || (isFirst && ((mark && !inPassing) || rows.some((row) => OWN_DEFAULT.test(row.text))))) && mayAsk(mark?.words ?? paragraphAt(rows, at));
}

/** The questions of one `Needs operator:`, with those below its default. */
function readPairs(line: string, below: ClosingRow[], inPassing: boolean): Points[] {
  const pair = readPair(line, below, inPassing);
  const at = pair.rest.findIndex((_, i) => beginsPair(pair.rest, i, inPassing));
  return at < 0 ? [pair] : [{ ...pair, rest: pair.rest.slice(0, at) }, ...readPairs('', pair.rest.slice(at), inPassing)];
}

/** The lines of every default in these rows, each up to the first blank one below its words. */
function linesOfDefaults(rows: ClosingRow[]): string[][] {
  const all: string[][] = [];
  let isOpen = false;
  for (const { text } of rows) {
    const own = text.match(OWN_DEFAULT);
    if (own && !isOpen) all.push([]);
    isOpen = Boolean(own) || (isOpen && (Boolean(text) || !all.at(-1)!.some(Boolean)));
    const line = own ? own[1].trim() : text;
    if (isOpen) all.at(-1)!.push(markOf(line)?.words ?? line);
  }
  return all;
}

/**
 * Every `Needs operator:` in the rows below the closing word, and what stands there without one. `inPassing`: that word
 * is RUNNING or DONE, so the agent waits for nobody.
 */
export function readClosingPairs(all: ClosingRow[], inPassing: boolean): ClosingPair[] {
  const rows = all.filter((row) => !TABLE_RULE.test(row.text));
  const pairs: ClosingPair[] = [];
  let start = 0;
  for (let at = 1; at <= rows.length; at++) {
    if (rows[at] && !ASK.test(rows[at].text) && !ENDS_PAIR.test(rows[at].text)) continue;
    const ask = rows[start].text.match(ASK);
    const part = rows.slice(start, at);
    const read = ask ? readPairs(ask[1].trim(), part.slice(1), inPassing) : [nothingIn(part)];
    pairs.push(...read.map((pair, i) => ({
      ...pair, defaults: i ? [] : linesOfDefaults(part), rest: pair.rest.map((row) => row.text).filter((text) => !ENDS_PAIR.test(text)),
    })));
    start = at;
  }
  return pairs;
}
