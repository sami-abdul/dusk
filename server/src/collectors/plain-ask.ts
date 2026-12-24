/**
 * What an agent asks at the end of a message in plain words, for agents that do not write the closing lines
 * `parseClosingBlock` reads. This looks at one message and knows nothing of its thread.
 *
 * An agent that waits says so last. So only the end of a message counts: its last paragraph, or what stands
 * right above a list at the end. A question further up is part of the report. Code, quotes, headings, tables
 * and links are not the agent's own words, so a question mark in them asks nothing.
 */
export interface PlainAsk {
  /** The question in one line, which heads the card. */
  ask: string;
  /** The agent is done and offers more work. It waits for nothing. */
  offer: boolean;
}

/** A paragraph or one item of a list. `seen` is as long as `raw` and has fillers for what is not the agent's own words. */
interface Part { item: boolean; raw: string; seen: string }
interface Sentence { raw: string; words: string; question: boolean }

const fill = (text: string) => 'x'.repeat(text.length);
const HIDDEN_LINE = /^\s*(?:>|\||#{1,6}\s|<!--)/;
const RULE_LINE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^\s*(?:[-*+•‣–]|\(?(?:\d{1,2}|[a-zA-Z])[.):]|\[[ xX]\])\s+(?=\S)/;
/** Choices often come as lines of their own, such as "**Option A:** keep it". */
const CHOICE = /^\s*[*_]{0,2}(?:option|choice|variant|plan|approach)\s+[a-z0-9]{1,2}\b/i;

/** A line as long as before, with fillers in place of code, addresses and quoted words. */
function own(line: string): string {
  return line
    .replace(/(`+)(?!`).*?[^`]\1(?!`)/g, fill)
    .replace(/(\]\()([^)\s]*)((?:\s[^)]*)?\))/g, (_, open: string, target: string, rest: string) => open + fill(target) + fill(rest.slice(0, -1)) + ')')
    .replace(/\bhttps?:\/\/\S*[^\s.,;:!?)\]}'"*_>]/gi, fill)
    .replace(/"[^"\n]{1,200}"|“[^”\n]{1,200}”|«[^»\n]{1,200}»|「[^」\n]{1,200}」/g, (quoted) => quoted[0] + fill(quoted.slice(1, -1)) + quoted.at(-1));
}

/** The paragraphs and list items of a message, without what is not the agent's own words. */
function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  let fence: string | null = null;
  let apart = true;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? null;
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
      apart = true;
      continue;
    }
    if (mark) fence = mark;
    if (mark || !line.trim() || HIDDEN_LINE.test(line) || RULE_LINE.test(line)) {
      apart = true;
      continue;
    }
    const last = parts.at(-1);
    const marker = ITEM.exec(line)?.[0] ?? '';
    const item = Boolean(marker) || CHOICE.test(line);
    const raw = line.slice(marker.length);
    // A line that is set in belongs to the item above it, also after an empty line.
    const goesOn = !item && last && (last.item ? /^(?: {2,}|\t)/.test(line) : !apart);
    if (goesOn) {
      last.raw += ' ' + raw;
      last.seen += ' ' + own(raw);
    } else {
      parts.push({ item, raw, seen: own(raw) });
    }
    apart = false;
  }
  return parts;
}

const ABBREVIATED = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|approx|incl|cf|no|mr|mrs|ms|dr|st|\d{1,2})\.$/i;
/** What may still follow the mark that ends a sentence: closing brackets, quotes and emphasis. */
const BEHIND = '["\'”’»)\\]*_~`]*';
const END = new RegExp(`[.!?؟…]+${BEHIND}(?=\\s|$)|[。！？]+[”’」』）*_]*`, 'g');
const ASKS = new RegExp(`[?？؟][.!?]*[」』）]*${BEHIND}[.]?$`);

function sentencesOf({ raw, seen }: Part): Sentence[] {
  const sentences: Sentence[] = [];
  let from = 0;
  const push = (to: number) => {
    const text = seen.slice(from, to);
    if (/[\p{L}\p{N}]/u.test(text)) {
      sentences.push({
        raw: raw.slice(from, to), question: ASKS.test(text.trim()),
        words: text.replace(/[*_~()[\]]/g, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase(),
      });
    }
    from = to;
  };
  for (const end of seen.matchAll(END)) {
    const to = end.index + end[0].length;
    if (end[0] === '.' && ABBREVIATED.test(seen.slice(0, to))) continue;
    push(to);
  }
  push(seen.length);
  return sentences;
}

/** Whether words are meant for the person who reads them. A report asks "What changed?" of nobody. */
const TO_PERSON = new RegExp([
  "\\byou(?:r|rs|'d|'ll|'re|'ve)?\\b", '\\b(?:should|shall|can|could|may|do|would|must|did) (?:i|we)\\b', '\\bwant me\\b',
  '\\b(?:ok|okay|fine|good|alright|safe) (?:to|if|with|for)\\b', '\\bwhich (?:one|way|option|approach|version|variant|direction|of (?:these|them|the|those))\\b',
  '\\bprefer', '\\bgo ahead\\b', '\\bsounds? (?:good|right|ok|okay)\\b',
].join('|'));

/** Questions that only close a message politely. */
const COURTESY_QUESTION = new RegExp([
  "^(?:so |and |well |do you have |are there |got )*any (?:other |more |further )?(?:questions|thoughts on (?:this|that))\\b",
  '\\banything else\\b', '\\bhow (?:else )?(?:can|may) i (?:help|assist)\\b', '\\bwhat (?:else )?can i (?:help|do for you)\\b',
  '^(?:does|did) (?:that|this|it) (?:help|make sense|answer)\\b', '^makes? sense\\b',
  "\\bwhat(?:'s| is| should be)? (?:up )?next\\b(?!.*\\bor\\b)", '\\bwhat (?:would|do) you (?:like|want) (?:me )?to (?:do|work on|tackle|build) (?:next|today)\\b',
].join('|'));

/** What asks the person for something without a question mark. */
const REQUEST = new RegExp([
  '\\b(?:let me know|tell me|(?:just )?say|reply with|answer with|i need to know|i would like to know)\\b:? (?:which|whether|where|who)\\b',
  "\\b(?:let me know|tell me|i need to know)\\b:? what (?:you(?:'d| would)? (?:want|prefer|like|decide|choose|need)|to (?:do|use|pick|call)|should|the|your)\\b",
  "\\b(?:let me know|tell me|i need to know)\\b:? how (?:you(?:'d| would)? (?:want|like|prefer)|to (?:proceed|go on|continue)|i should|we should|should)\\b",
  "\\b(?:let me know|tell me|ping me|say so)\\b:? (?:when|once|as soon as) (?:you|it|that|this)\\b",
  "\\b(?:let me know|tell me)\\b if (?:i (?:should|can|may)|we (?:should|can)|(?:that|this|it)(?:'s| is| looks| sounds| works)?\\b.*\\b(?:ok|okay|fine|right|good|works?|correct|acceptable)|you(?:'re| are)? (?:ok|okay|fine|happy|agree|approve))\\b",
  "\\b(?:let me know|tell me|say (?:yes|go|so|the word)|give me (?:the|a) (?:go|word|green light|go-ahead|yes)[a-z -]*),? (?:and|so) (?:i|we)\\b",
  '\\bplease (?:confirm|choose|pick|decide|approve|advise|clarify|specify|select|reply|respond|answer|authori[sz]e|grant|provide|paste|share|send me|give me|tell me|log ?in|sign ?in|let me know (?:which|whether|what|how|when))\\b',
  "\\b(?:wait|waiting|hold|holding|pause|pausing|paused|stop|stopping|stopped|standing by|blocked)\\b.{0,60}\\b(?:for you|on you|for your|on your|until you|till you|before you|unless you)\\b",
  '\\bawaiting (?:your|a decision|an answer|confirmation|approval)\\b',
  "\\b(?:i|we|this|that|it) (?:still |also |now |only |just )?needs? (?:you to\\b|(?:a|an|one|two|three|some|the|your)\\b.{0,50}\\b(?:from you|decision|approval|answer|input|confirmation|go-ahead|permission|sign-off|ok)\\b)",
  '\\b(?:needed|need|missing|required) from you\\b', '\\b(?:questions?|decisions?) for you\\b',
  "\\b(?:once|as soon as|after|when) you(?:'ve| have)? (?:confirm|decide|approve|choose|pick|repl|answer|tell|told|say|said|give|given|log|sign|grant|send|sent|share|provide|done|ran|run)[a-z]*\\b.*\\b(?:i|we)(?:'ll| will| can)\\b",
  "\\bi (?:can't|cannot|can not|won't|will not|couldn't) (?:continue|go on|proceed|finish|start|merge|deploy|publish|push|do (?:this|that|it))\\b.{0,60}\\b(?:until|without|unless|before)\\b.{0,30}\\byou",
  '^(?:please |just )?(?:pick|choose|select|decide)\\b', "\\b(?:it's |that's |this is )?your (?:call|choice|decision)\\b",
].join('|'));

/** Words that close a message politely, whatever else is in them. */
const COURTESY = new RegExp([
  "\\blet me know if (?:you(?:'d| would)? (?:like|want|need|have|run|hit|see|notice|find|spot|prefer|get)|there|any|something|it does|it doesn|it still|it breaks)",
  '\\bfeel free\\b', '\\bhow (?:it|that|this) goes\\b', '\\bhow you get on\\b', '\\bwhat you think\\b',
].join('|'));

const OFFERS = new RegExp([
  "\\b(?:want|like|need|prefer) me to\\b", '\\b(?:should|shall|can|could|may) i (?:also|additionally|next)\\b', '\\bwould it (?:help|be (?:useful|helpful))\\b',
  '\\b(?:would|do) you (?:like|want) (?:to see|a|an|some|more|another)\\b', '\\binterested in\\b',
].join('|'));
/** An offer to finish the work itself is no extra: the agent goes on once the person says yes. */
const HOLDS = new RegExp([
  '\\b(?:go ahead|proceed|continue|carry on|keep going|go on|start|begin|instead|either|first|before|or)\\b',
  '\\b(?:merge|deploy|commit|push|publish|release|ship|submit|apply|delete|drop|remove|overwrite|roll (?:it )?back|revert|send|implement|run (?:it|this|them|that)|make (?:the|this|that|these) (?:change|fix|edit)s?)\\b',
].join('|'));

/** A question that a report asks itself, such as "What changed?" or "Why did it fail?", and then answers. */
const OWN_QUESTION = /^(?:and |so |but |then )*(?:what|why|how|when|where|who|which)\b(?!.*\bshould\b)|\byou (?:asked|wanted to know|said|wrote|mentioned)\b/;
const ANSWERED = /^(?:yes|yep|yeah|no|nope|because|not (?:really|yet|any ?more)|it depends|turns out|short answer|in short)\b/;
/** What says that the question before it is still open. */
const DEPENDS = /^(?:and |but )?(?:if|otherwise|in that case|then|until then|once|i would|i'd)\b/;
const ASKS_HOW = /^(?:and |so |but |then )*(?:what|why|how|when|where|who|which)\b/;
const SHORT_WORDS = 4;
const LONGEST = 280;

interface Found { from: number; to: number; strong: boolean }

/** Where the sentences of a paragraph ask, and whether they clearly mean the person. `after`: what a list right below begins with. */
function asking(sentences: readonly Sentence[], after = ''): Found | null {
  const asks = (i: number) => {
    const { words, question } = sentences[i];
    if (!question) return REQUEST.test(words) && !COURTESY.test(words);
    const next = i + 1 < sentences.length ? sentences[i + 1].words : after;
    if (COURTESY_QUESTION.test(words) || ANSWERED.test(next)) return false;
    // A question that ends the message is for its reader. Any other may be one that the report answers itself.
    if (!next || TO_PERSON.test(words)) return !/\byou (?:asked|wanted to know)\b/.test(words) || !next;
    return !OWN_QUESTION.test(words) && (after === next || DEPENDS.test(next));
  };
  for (let to = sentences.length - 1; to >= 0; to--) {
    if (!asks(to)) continue;
    let from = to;
    while (from > 0 && asks(from - 1)) from--;
    return { from, to, strong: sentences.slice(from, to + 1).some(({ words }) => TO_PERSON.test(words) || REQUEST.test(words)) };
  }
  return null;
}

/** Words as a person reads them in one line, without the marks of Markdown. */
function plain(raw: string): string {
  const text = raw.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|[\s("'])[*_](?=\S)|(?<=\S)[*_](?=$|[\s)"'.,;:!?])/g, '$1').replace(/\s+/g, ' ').trim();
  return text.length <= LONGEST ? text : text.slice(0, LONGEST).replace(/\s+\S*$/, '') + ' …';
}

const count = (text: string) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

/** The question of a paragraph, with the sentence before it when it is too short to be understood alone. */
function tell(sentences: readonly Sentence[], { from, to }: Found, before: Part | undefined): PlainAsk {
  const said = sentences.slice(from, to + 1);
  let ask = plain(said.map(({ raw }) => raw).join(''));
  if (count(ask) <= SHORT_WORDS) {
    const context = sentences[from - 1] ?? (before && !before.item ? sentencesOf(before).at(-1) : undefined);
    const told = context && plain(context.raw);
    if (told && told.length + ask.length < LONGEST) ask = `${told} ${ask}`;
  }
  return { ask, offer: said.every(({ words }) => OFFERS.test(words) && !HOLDS.test(words) && !ASKS_HOW.test(words)) };
}

export function readPlainAsk(text: string): PlainAsk | null {
  if (!text) return null;
  const parts = partsOf(text);
  /** The question at the end of the first `length` parts. */
  const atEnd = (length: number): (PlainAsk & { strong: boolean }) | null => {
    const last = parts[length - 1];
    if (!last) return null;
    if (!last.item) {
      const sentences = sentencesOf(last);
      const found = asking(sentences);
      return found && { ...tell(sentences, found, parts[length - 2]), strong: found.strong };
    }
    let start = length;
    while (start > 0 && parts[start - 1].item) start--;
    const lead = parts[start - 1];
    const sentences = lead ? sentencesOf(lead) : [];
    const above = asking(sentences, sentencesOf(parts[start])[0]?.words ?? '');
    if (above) return { ...tell(sentences, above, parts[start - 2]), strong: true };
    // A list that is itself made of questions.
    const questions = parts.slice(start, length).flatMap((part) => {
      const said = sentencesOf(part);
      return said.at(-1)?.question && !COURTESY_QUESTION.test(said.at(-1)!.words) ? [plain(said.at(-1)!.raw)] : [];
    });
    if (!questions.length) return null;
    return { ask: plain(questions.join(' ')), offer: false, strong: true };
  };
  const found = atEnd(parts.length);
  if (found) return { ask: found.ask, offer: found.offer };
  // One short paragraph may follow the question, such as what the agent would choose.
  const last = parts.at(-1);
  if (!last || last.item || last.raw.length > 240 || ANSWERED.test(sentencesOf(last)[0]?.words ?? '')) return null;
  const earlier = atEnd(parts.length - 1);
  return earlier?.strong ? { ask: earlier.ask, offer: earlier.offer } : null;
}
