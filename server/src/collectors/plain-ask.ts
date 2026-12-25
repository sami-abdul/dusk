import { inlineNumbered, worthKeeping } from './closing-lines.js';

/**
 * What an agent asks of the person in plain words, for agents that do not write the closing lines
 * `parseClosingBlock` reads. This looks at one message and knows nothing of its thread.
 *
 * Three in four such asks have no question mark: "Tell me which one and I'll publish", "To continue, I need: …".
 * An offer of more work is put in the same words: "Tell me and I'll add tests". What separates the two is whether
 * the asked work is done, and a message says that first: "I haven't changed anything yet", or "Fixed."
 */
export interface PlainAskItem {
  ask: string;
  itemNumber?: number;
  context?: string | null;
  defaultAction?: string;
}

export interface PlainAsk {
  /** What is asked, in one line, which heads the card. */
  ask: string;
  /** The agent is done and offers more work. It waits for nothing. */
  offer: boolean;
  /**
   * It puts a question to the person, or says itself that it waits for them. Agents talk to themselves while they
   * work, "I need the log first" or "How far is the build?", so only such an ask counts from a message that the
   * agent went on after in the same run.
   */
  sure: boolean;
  /** Separate points asked in the message, when there are several or when one names a default action. */
  items?: PlainAskItem[];
}

/** A heading, a paragraph or one item of a list. `seen` is as long as `raw`, with fillers for what is not the agent's own words. */
interface Part { kind: 'heading' | 'text' | 'item'; raw: string; seen: string }

/**
 * What a sentence wants of the person.
 * `asks`: an answer, in a question or a request such as "Tell me which one".
 * `leave`: a yes, such as "Should I …?" or "Say the word and I'll …". Whether the agent waits for it is up to the message.
 * `needs`: it names what is missing or left to decide, such as "I need your VAT number" or "Questions for you".
 * `waits`: it says that the agent goes on after the person did something.
 * `offers`: more work, if the person likes.
 */
type Act = 'asks' | 'leave' | 'needs' | 'waits' | 'offers';
interface Sentence { raw: string; words: string; question: boolean; part: number; act: Act | null; defaultAction: string | null }

/** Longer lines and sentences are data, not words. Reading only this much of them keeps every pattern here fast. */
const OPENING = 4_000;
const ENDING = 40_000;
const LONGEST_LINE = 2_000;
const LONGEST_PART = 6_000;
const LONGEST_SENTENCE = 600;
const LONGEST_TITLE = 280;

const fill = (text: string) => 'x'.repeat(text.length);
const any = (...patterns: string[]) => new RegExp(patterns.join('|'), 'u');

const HIDDEN_LINE = /^\s*(?:>|\||<!--)/;
const RULE_LINE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const HEADING = /^\s*#{1,6}\s+(?=\S)/;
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

/** The headings, paragraphs and list items of a message, without its code, quotes and tables. */
function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  let fence: string | null = null;
  let apart = true;
  let read = 0;
  for (const whole of text.replace(/\r\n?/g, '\n').split('\n')) {
    // Its beginning says what kind of line it is, and what it asks comes last.
    const line = whole.length <= LONGEST_LINE ? whole : `${whole.slice(0, LONGEST_LINE / 2)}. ${whole.slice(-LONGEST_LINE / 2)}`;
    read += whole.length + 1;
    // With more backticks behind the first ones, all of the code is in this line.
    const mark = /^\s*(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1] ?? null;
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
      continue;
    }
    if (mark) fence = mark;
    // Of a very long message its beginning and its end are read.
    const between = read > OPENING && read < text.length - ENDING;
    if (mark || between || !line.trim() || HIDDEN_LINE.test(line) || RULE_LINE.test(line)) {
      apart = true;
      continue;
    }
    const heading = HEADING.exec(line)?.[0] ?? '';
    const marker = heading || (ITEM.exec(line)?.[0] ?? '');
    const kind = heading ? 'heading' : marker || CHOICE.test(line) ? 'item' : 'text';
    const raw = line.slice(marker.length);
    const last = parts.at(-1);
    // A line that is set in belongs to the item above it, also after an empty line.
    const goesOn = kind === 'text' && last && (last.kind === 'item' ? /^(?: {2,}|\t)/.test(line) : last.kind === 'text' && !apart);
    if (goesOn) {
      // What is asked comes last.
      last.raw = `${last.raw} ${raw}`.slice(-LONGEST_PART);
      last.seen = `${last.seen} ${own(raw)}`.slice(-LONGEST_PART);
    } else {
      parts.push({ kind, raw, seen: own(raw) });
    }
    apart = false;
  }
  return parts;
}

const ABBREVIATED = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|approx|incl|cf|no|mr|mrs|ms|dr|st|\d{1,2})\.$/i;
/** What may still follow the mark that ends a sentence: closing brackets, quotes and emphasis. */
const BEHIND = '["\'”’»)\\]*_~`]*';
const END = new RegExp(`[.!?؟…।]+${BEHIND}(?=\\s|$)|[。！？]+[”’」』）*_]*`, 'g');
/** The marks of a question. A Japanese sentence may ask with its last syllable and end with a full stop. */
const QUESTION = new RegExp(`(?:[?？؟][.!?]*|(?:です|ます|ません|でしょう)か。)[」』）]*${BEHIND}[.]?$`);

function sentencesOf({ raw, seen }: Part, part: number): Sentence[] {
  const sentences: Sentence[] = [];
  let from = 0;
  const push = (to: number) => {
    const all = seen.slice(from, to).trim();
    if (/[\p{L}\p{N}]/u.test(all)) {
      const text = all.length <= LONGEST_SENTENCE ? all : `${all.slice(0, LONGEST_SENTENCE / 2)} ${all.slice(-LONGEST_SENTENCE / 2)}`;
      sentences.push({
        raw: raw.slice(from, to).trim(), question: QUESTION.test(text), part, act: null, defaultAction: null,
        words: text.replace(/[*_~()[\]]/g, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase(),
      });
    }
    from = to;
  };
  for (const end of seen.matchAll(END)) {
    const to = end.index + end[0].length;
    if (end[0] === '.' && ABBREVIATED.test(seen.slice(Math.max(0, to - 12), to))) continue;
    push(to);
  }
  push(seen.length);
  return sentences;
}

/**
 * The turns of speech below in other languages, one row for each, taken from real endings. A question mark needs
 * none of them, so an agent that writes in a language without a row is read by its question marks alone.
 */
const OTHERS: Record<'needs' | 'asks' | 'leave' | 'wish' | 'extra' | 'answered' | 'open', string>[] = [
  { // German
    needs: '(?:ich (?:\\p{L}+ ){0,2}(?:brauche|benötige)|(?:brauche|benötige|bräuchte) ich|mir fehl(?:t|en))(?! (?:\\p{L}+ ){0,3}(?:nichts|kein|nicht(?!\\p{L})))'
      + '|(?<!keine (?:\\p{L}+ )?)(?:fragen|entscheidungen?) (?:für|an) (?:dich|sie)|(?:muss ich|ich muss) wissen|warte (?!nicht )(?:\\p{L}+ )?auf (?:deine?|ihre?)',
    asks: '(?:sag|nenn|gib|schick|zeig)(?:e|en sie)? mir|geben sie mir|lass(?:en sie)? mich wissen|bitte (?:bestätig|wähl|entscheid|nenn|teil|sag|schick)',
    leave: 'soll ich|darf ich|(?:möchtest|willst) du, dass ich|möchten sie, dass ich',
    wish: 'wenn (?:du|sie) (?:magst|möchte\\p{L}*|will\\p{L}*|wollen)|bei bedarf|auf wunsch|bescheid, (?:wenn|falls)', extra: 'auch|zusätzlich', answered: 'ja|nein',
    open: 'noch nichts?|(?:habe|kann|konnte) [^.]{0,40}(?:nicht|nichts)',
  },
  { // Spanish
    needs: '(?<!(?<!\\p{L})(?:no|nada|tampoco) (?:(?:l[aoe]s?|me|te|se) )?)(?:necesito|me faltan?|espero (?:tu|su))'
      + '|(?<!(?:no (?:hay|tengo|quedan)|sin|ninguna) (?:más |otras )?)(?:decisiones|preguntas?) para (?:ti|usted)',
    asks: '(?:dime|dígame|indícame|indíqueme|confírmame|confírmeme|envíame|envíeme|mándame|pásame)|por favor,? (?:confirma|confirme|elige|elija|decide|indica|indique)',
    leave: '(?:quieres|quiere) que|¿(?:puedo|debo)',
    wish: 'si (?:l[oa]s? )?(?:quieres|quiere|deseas|desea|prefieres|prefiere)', extra: 'también|además', answered: 'sí|no',
    open: '(?:todavía|aún) no|nada todavía|no (?:l[aoe]s? )?(?:he|pude|puedo)',
  },
  { // French
    needs: "j'(?:ai|aurais) (?:\\p{L}+ )?besoin|il me (?:faut|manque|faudrait)|(?<!(?:pas|plus) de |aucune )(?:questions?|décisions?) pour (?:toi|vous)|j'attends (?:ta|ton|votre)",
    asks: '(?:dis|dites|indique|indiquez|envoie|envoyez|donne|donnez|confirme|confirmez|précise|précisez)-(?:le-)?moi|merci de (?:me )?(?:confirmer|dire|préciser|choisir|donner|envoyer)',
    leave: '(?:tu veux|vous voulez|veux-tu|voulez-vous|tu souhaites|vous souhaitez|souhaites-tu|souhaitez-vous) que j|(?:dois|puis)-je',
    wish: "si (?:tu|vous) (?:l[ea]s? |l'|en )?(?:veux|voulez|souhaites|souhaitez|préfères|préférez)", extra: 'aussi|également', answered: 'oui|non',
    open: "je n'ai (?:\\p{L}+ )?(?:pas|rien)|pas encore|je ne peux pas",
  },
  { // Japanese
    needs: '必要(?:です|があります)|お待ちし', asks: '(?:教えて|知らせて|お知らせ|選んで|決めて|送って|確認して|ご確認|ご指示|ご指定)(?:ください|いただければ|いただけ)',
    leave: 'しましょうか', wish: '場合は|必要であれば|よろしければ', extra: 'ついでに|あわせて', answered: 'はい|いいえ', open: 'まだ|ていません|できません',
  },
  { // Arabic
    needs: '(?<!(?<!\\p{L})و?(?:لا|لن|لم أعد) )(?:أحتاج|يلزمني|ينقصني|أنتظر)', asks: 'أخبرني|أرسل لي|أعطني|زودني|حدد لي|أك[ّ]?د لي|قل لي',
    leave: 'هل (?:تريد|ترغب|تود)[^؟]{0,12} أن أ|هل أ', wish: '(?:إن|إذا) (?:أردت|رغبت|أحببت)', extra: 'أيض[ًا]+|كذلك', answered: 'نعم|لا', open: 'لم أ|لا يمكنني|لا أستطيع',
  },
  { // Hindi
    needs: '(?:मुझे|आपसे|आपका|आपकी|आपके) (?:(?!नहीं)[^।])*(?:चाहिए|ज़रूरत|जरूरत)(?! नहीं)', asks: 'बताइए|बताइये|बताएँ|बताएं|बता दें|बता दीजिए|भेजें|भेजिए|भेज दें|चुनें|चुनिए|पुष्टि करें',
    leave: 'क्या मैं', wish: 'चाहें तो|अगर आप चाहें', extra: 'भी', answered: 'हाँ|हां|नहीं', open: 'नहीं (?:किया|की|कर)|अभी (?:तक )?(?:कुछ )?नहीं',
  },
];
/** Latin letters begin a word there. Japanese has no spaces, and Arabic writes "and" onto its word. */
const inOthers = (kind: keyof (typeof OTHERS)[number]) => `(?<!\\p{Script=Latin})(?:${OTHERS.map((row) => row[kind]).join('|')})`;

/** What only the person can give. */
const YOURS = '(?:decision|answer|choice|input|approval|confirmation|permission|go-ahead|sign-off|ok|okay|yes)';
/** What a person does to settle something. */
const SETTLE = '(?:confirm|approve|decide|answer|choose|pick|select|agree|reply|say|tell|give|share|send|provide|sign|log)';
/** The agent speaks of what it does next. A report on an app says "When you pick a month, the list updates", without it. */
const GOES_ON = "(?:i|we)(?:'ll| will)";

const NEEDS = any(
  "\\bi(?:'m| don't)? (?:\\w+ ){0,2}(?:need|missing)\\b(?! to\\b(?! know\\b| hear\\b))",
  `(?<!'d |would )\\bneeds? (?:you to\\b|your (?:\\w+ )?${YOURS}\\b|(?:an?|one|the|some) (?:\\w+ )?${YOURS}\\b|(?:\\w+ ){0,3}from you\\b)`,
  '^still (?:needed|missing|required)\\b', '\\bstill needs? .{0,40}\\byour\\b', '\\b(?:need|needed|missing|required) from you\\b',
  '\\b(?:questions?|decisions?|choices?)\\b.{0,30}\\b(?:for you|from you|before i)\\b', '^(?:open|my|a few|some|two|three|four) (?:\\w+ )?questions\\b.{0,30}$',
  "\\byou(?:'ll| will)? (?:need|have) to (?:decide|approve|choose between|pick (?:one|which|between))\\b", '\\bup to you\\b',
  "\\bi(?:'ll| will) (?:\\w+ )?need (?:your|you to)\\b", `\\bi(?:'d| would) (?:\\w+ )?like (?:to have )?your (?:\\w+ )?${YOURS}\\b`, `\\b(?:except|besides|apart from|other than|but)(?: (?:for|by|on))? your (?:\\w+ )?${YOURS}\\W*$`,
  `[,;–—-] ?(?:just|only) (?:for |by |on )?your (?:\\w+ )?${YOURS}\\W*$`,
  "(?:n't|\\b(?:not|never|without))(?: \\w+){0,2} (?:got|have|had|found|received) (?:\\w+ )?(?:all|everything|what)(?: \\w+){0,2} i need\\b",
  `\\byour (?:\\w+ )?${YOURS} is (?:the only thing |\\w+ )?(?:needed|required|missing|left)\\b`, `\\b(?:needed|missing|left) is (?:\\w+ )?your (?:\\w+ )?${YOURS}\\b`,
  `\\bno (?:\\w+ )?${YOURS} from you\\b(?!.*\\b(?:i|we) (?:took|used|chose|picked|decided|went)\\b)`, "\\b(?:is|it's|that's|but) your (?:call|choice|decision|turn)\\b", '\\b(?:choice|decision|call) is (?:all |entirely )?yours\\b',
  '(?<!\\b(?:no|none|neither)\\b.{0,30})\\b(?:decision|question|choice)s? (?:is|are|remains?|stays?) (?:still )?open\\b', '^(?:so )?you decide\\W*$', '^your (?:call|choice|decision)(?:\\W*$|:)', `\\bready for your ${YOURS}\\b`,
  '^to (?:continue|proceed|go on|go ahead|move forward|unblock|let me)\\b[^,:]*[,:]', inOthers('needs'),
);

/** Words after which something else is said. */
const JOINS = '(?:and|but|so|as|since|because|until|unless|while|if|once)\\b';
const WORD = `(?: (?!(?:i|we)\\b|${JOINS})[\\w'-]+)`;
const NEEDED = '(?:needs?|needed|requires?|required|necessary)';
/** One thing, and no more is said of it: "the date", and not "the date is wrong". */
const ONE_THING = "(?:the|your|an?|one|access) (?!(?:\\w+ )?(?:fyi|note|heads|reminder|update|summary|hint|tip|warning)\\b)(?!.*\\b(?:is|are|was|were|has|have|had|will|can|could|may|might|should|would|looks?|seems?|takes?|runs?)\\b)";
/** "I need nothing but the date" asks for the date, and so does "I don't need anything else, just the date". */
const BUT_ONE = `(?:(?!\\b(?:and|so|since|because|while|if|once)\\b)[^,;:])*(?:\\b(?:except(?! that\\b)|besides|apart from|aside from|(?:other|else|more) than)\\b`
  + `|(?:\\b(?:nothing|anything|none)(?: \\w+)?|\\bfrom you) but ${ONE_THING}|, (?:just|only|except(?: for)?|apart from|other than) ${ONE_THING})`;
/** "Nothing", and what may follow it. "The date: nothing else" is no such word, since the date is needed. */
const NONE = '(?:(?:nothing|none|n/a|nichts|nada|rien)(?: (?:new|at all|(?:right|for) now|at the moment|today|yet))*\\s*(?:[.,;!–—-].*)?|no\\W*)$';
/**
 * What says that something is not needed, up to the end of that thought: "No action needed from you", "None of the
 * changes needs your approval", "I don't think I need anything else", "What I need from you: nothing".
 */
const NOT_NEEDED = new RegExp([
  `(?=n't|\\b[dfghnqr])(?!${BUT_ONE})(?:`,
  "(?:\\b(?:not|never|no longer)|n't)(?: (?:really|even|yet|think|believe|expect|see|find|found|have|that|there|it|this|we|i|you|is|are|will|be|anything|any|else|more|further|\\w+ly))*",
  ` (?:${NEEDED}|ha(?:ve|s) to|missing|waiting|holding|blocked|pending)`,
  `|\\bno(?:${WORD}{0,4} ${NEEDED}|${WORD}{0,7} (?:is|are|was|were|be) (?:\\w+ )?(?:needed|required|necessary|missing|pending|waiting))`,
  `|\\b(?:nothing|none|neither|nobody)(?:(?: (?:else|more|that|left|here))* (?:i|we)|${WORD}{0,6}) ${NEEDED}`,
  '|\\b(?:nothing|none)(?: (?:else|more|left|now|here|there|is|are|of (?:it|this|these|them)|\\w+ly))* (?:missing|waiting|blocked|pending)',
  '|\\b(?:needs?|requires?) (?:no|nothing)',
  // "I still don't have everything I need" says the opposite of "I have everything I need".
  `|(?<!(?:n't|\\b(?:not|never|cannot|without))(?: (?!${JOINS})\\w+){0,2} )\\b(?:got|have|had|found|received) (?:\\w+ )?(?:all|everything|what|anything)(?: \\w+){0,2} (?:i|we) (?:\\w+ )?need(?:ed)?`,
  '|\\b(?:questions?|decisions?)(?: (?!not\\b|never\\b)\\w+){0,3} (?:is|are|was|were|been|got) (?:(?!not\\b|never\\b)\\w+ )?(?:answered|settled|closed|resolved|made)',
  // "There is no decision from you yet" says that the agent lacks one.
  '|\\bno (?:\\w+ ){0,2}(?:questions?|decisions?|choices?)\\b(?!(?: \\w+){0,2} from you\\b)',
  `)\\b(?:(?!\\b${JOINS})[^,;:])*`,
  `|^[^:]*: (?!${BUT_ONE})${NONE}`,
].join(''), 'gu');
/** The same below a heading or a line that leads to it: "What I need from you", and then "Nothing." */
const NOTHING = new RegExp(`^(?!${BUT_ONE})${NONE}`);

/** The agent says itself that it waits. */
const WAITS = any(
  `\\b(?:i|we)(?:'ll| will|'m| am|'ve| have)? (?:\\w+ )?(?:wait|waiting|hold|holding|held|paused|stopped)\\b.{0,60}\\b(?:you|your|${YOURS})\\b`,
  `\\b(?:pending|awaiting|waiting (?:on|for)|blocked (?:on|by|until)) (?:you(?= to\\b|:|\\W*$)|(?:your |an? )?${YOURS}\\b)`,
  "\\b(?:i|we) (?:can't|cannot|can not|won't|will not)\\b.{0,60}\\b(?:until|without|unless|before) (?:your\\b|you\\b(?! (?:ask|want|need|like|prefer|request|wish)\\b))",
  // "I didn't notice it before you told me" tells what happened, and "I didn't send it before you confirm" waits.
  `\\b(?:i|we) (?:couldn't|could not|didn't|did not|haven't|have not)\\b.{0,60}\\b(?:(?:until|without|unless|before) (?:you(?: ${SETTLE}\\b|(?:'ve| have) \\w+)|your (?:\\w+ )?${YOURS}\\b)|(?:without|before) asking(?: you| first|\\W*$))`,
  "\\b(?:i|we) (?:couldn't|could not)(?! have\\b)\\b.{0,60}\\bwithout your?\\b",
  "\\b(?:i|we) (?:can't|cannot|can not) (?:continue|proceed|go on|go ahead|finish|start)\\b.{0,60}\\b(?:until|without|unless|before)\\b",
  "\\b(?:i|we) (?:couldn't|could not) (?:continue|proceed|go on|go ahead|finish|start)\\b.{0,60}\\bwithout\\b",
  `\\b(?:deploy(?:ment)?|release|merge|import|migration|rest|step|publication|mail|it|this|that|everything|change|pull request) (?:still |now )?waits? (?:on|for) your (?:\\w+ )?${YOURS}\\b`,
  "\\bwithout (?:it|that|them|this|those)\\b.{0,20}\\b(?:i|we) (?:can't|cannot|can not) (?:continue|proceed|go on|go ahead|finish|start)\\b",
  '\\bnothing\\b.{0,60}\\b(?:until|unless|before) you (?:say (?:so|go|yes)|tell me)\\b',
  `\\bnothing (?:will|gets|has)\\b.{0,60}\\b(?:until|without|unless|before) (?:you(?:'ve| have)? ${SETTLE}|your ${YOURS})`,
  `\\b(?:once|after|when|as soon as) you(?:'ve| have)? ${SETTLE}\\b.*\\b${GOES_ON}\\b`,
  `\\bi(?:'ll|'d|'m| will| would| am)\\b.*\\b(?:once|after|when|as soon as|until|unless) you(?:'ve| have)? ${SETTLE}`,
);

/** A request without a question mark. */
const REQUEST = any(
  '(?:^|[,;:.] ?|\\b(?:and|then|or|so|please|just|but) )(?:please |just |then )*(?:(?:tell|send|give|show) me|let me know|point me)\\b',
  `\\bplease (?:${SETTLE}|advise|clarify|specify|paste|upload|grant|allow)\\b`,
  `^(?:please |just |then |or )*(?:${SETTLE}|paste|describe|check|run|add|put|upload)\\b.*\\b(?:(?:and|so|then) (?:${GOES_ON}|(?:i|we) can)|before i)\\b`, '\\bplease\\b.*\\bbefore i\\b',
  '\\bthen (?:i|we) can (?:continue|proceed|go on|go ahead|finish|start)\\b',
  '^reply\\b', inOthers('asks'),
);
/** A request that holds only if something else is so: "If the log shows another error, send me that log." */
const ON_CONDITION = /^if\b/;

/** Something comes first, and then the agent goes on. Whether that is the asked work is up to the message. */
const THEN = any(
  `^(?!if not\\b|otherwise\\b).*\\b(?:once|when|after|as soon as|if|with)\\b.*\\b${GOES_ON}\\b`,
  `^(?:if|once|when) you(?:'ve| have| can)? ${SETTLE}\\b.*\\b(?:i|we) can\\b`,
);
/** What the agent would need to do more, or to do it at all. */
const WOULD_NEED = /\b(?:i|we)(?:'d| would) (?:\w+ )?need\b(?! to\b)/;
/** "Say the word and I'll …" */
const GO = /^(?:please |just |then |or )*say (?:so|yes|go|the word)\b|\bsay (?:so|yes|go|the word|["“]x+["”]),? (?:and (?:i|we)|to)\b|\bgive me (?:the|a) (?:go|word|green light|go-ahead|yes)\b/;

/** It leaves more work to what the person likes. */
const WISH = any(
  "\\bif you(?:'d| would)? (?:like|want|prefer|rather|wish|need|have|run into|hit|see|notice|find|spot|get)\\b", '\\bwhenever you\\b', "\\bwhen you(?:'re| are) ready\\b",
  '\\blet me know (?:how (?:it|that|this|things)|what you think|if (?!that|this|it (?!does)|i\\b))', '\\bif (?:there|any|something)\\b', '\\bfeel free\\b', '\\bhappy to\\b', inOthers('wish'),
);

/** Of two things the person is to say which: "Let me know if you'd prefer the small or the large one." */
const WHICH = /\b(?:let me know|tell me|say) if you(?:'d| would)? (?:prefer|rather)\b.* or\b/;

/** "Can you give me:" above a list ends with a colon instead of its question mark. */
const LEADS_LIST = /^(?:and |so |or )?(?:(?:can|could|would|will|do|did|are|have) you|(?:which|what) (?:\w+ ){0,3}(?:do|would|should) (?:you|i|we)|(?:should|shall) i)\b.*:$/;
/** Questions that only close a message politely. "Should I change anything else before I publish it?" is none, nor is one that goes on with a choice. */
const COURTESY = any(
  '^(?:so |and |well |do you have |are there |got )*any (?:other |more |further )?(?:questions|thoughts on (?:this|that))\\b',
  '\\banything else\\b(?!.*\\b(?:before|or)\\b)', '\\bhow (?:else )?(?:can|may) i (?:help|assist)\\b', '\\bwhat (?:else )?can i (?:help|do for you)\\b',
  '^(?:does|did) (?:that|this|it) (?:help|make sense|answer)\\b(?!.*\\bor\\b)', '^makes? sense\\b(?!.*\\bor\\b)',
  "\\bwhat(?:'s| is| should be)? (?:up )?next\\b(?!.*\\bor\\b)", '\\bwhat (?:would|do) you (?:like|want) (?:me )?to (?:do|work on|tackle|build) (?:next|today)\\b(?!.*\\bor\\b)',
);
/** A question for a yes, so that the agent does something. */
const LEAVE = any(
  '\\b(?:should|shall|can|could|may) i\\b', "\\b(?:want|(?:would|do) you like|you(?:'d| would)? like) me to\\b",
  '\\bwould it (?:help|be (?:useful|helpful))\\b', '\\bwould you like (?:to see|a|an|some|more|another)\\b', '\\binterested in\\b', inOthers('leave'),
);
const EXTRA = any('\\b(?:too|also|as well|additionally)\\b', inOthers('extra'));
/** Steps that wait for a yes, whatever else is done. */
const STEP = /\b(?:go ahead|proceed|continue|carry on|keep going|go on|start|begin|merge|deploy|commit|push|publish|release|ship|submit|send|delete|remove|drop|overwrite|run)\b/;

/** In a heading other questions are titles of what stands below: "What should you test?" */
const ASKS_YOU = /\b(?:(?:should|shall) (?:i|we)|(?:do|would) you (?:want|prefer|like|rather)|want me to|which (?:one|of (?:these|them|those|the \w+)) should)\b/;

/** Who reads the message is meant. A report asks "What changed?" of nobody, and answers it. */
const TO_PERSON = /\b(?:you(?:r|rs|'d|'ll|'re|'ve)?|should|(?:shall|can|could|may|do|would|must|did) (?:i|we)|want me|which (?:one|of (?:these|them|those|the)))\b/;
const ASKS_WHAT = /^(?:and |so |but |then )*(?:what|why|how|when|where|who|which)\b/;
/** A question of fact, which an agent asks itself while it works: "Next: is the build through?" */
const TO_ITSELF = /(?:^|[:;,] )(?:and |so |but |then |now |next |first )*(?:what|why|how|when|where|who|which(?!.*\bor\b)|is|are|was|were|does|do|did|has|have|had|will)\b/;
/** The agent takes the next step itself: "Should I look at the log first? Let me see." */
const BY_ITSELF = /^(?:\w+,? )?(?:let me|let's|i'll|i will|i'm going to)\b/;
/** The person, in the languages here. */
const YOU = /\byou(?:rs?|'\w+)?\b|(?<!\p{L})(?:dich|dir|deine?\p{L}?|ti|usted|toi|vous|votre)(?!\p{L})|あなた|ご|منك|आप/u;
/**
 * What somebody else asked, or the person before, as the agent tells it: "The customer wrote: Can you send the invoice
 * again?" After "as you asked:" and "Here is what you asked for:" the agent speaks for itself.
 */
export const REPORTED = new RegExp("^(?!.*\\b(?:i|(?:as|like|what|which|that|all|everything) you) (?:\\w+ )?(?:wrote|asked)\\b|.*\\byou asked (?:me |us )?(?:to|for)\\b)"
  + "[^:]{1,60}\\b(?:(?:wrote|writes)(?! about\\b)|(?:asked|asks)(?!(?: (?:me|us|you|them))? (?:for|to|about)\\b)|replied(?! with\\b)|commented(?! on\\b))(?: [^:]{1,30})?: |^(?:and |so )?your (?:\\w+ )?question(?: \\w+)?: ");
/** The agent tells what was asked before: "You asked whether it is safe?" A question about "the address you mentioned" is its own. */
const TOLD = new RegExp('^(?:(?:and|so|but|then|now|also|first) )*(?:you (?:\\w+ )?(?:asked|wanted to know|wondered)(?: me| us)?'
  + ' (?:if|whether|about|why|what|which|how|when|where|who)|i asked myself)\\b(?!.*, (?:so |then )?(?:should|shall|may|can|could|do|would|which|what|how)\\b)');
/** A plain yes or no answers every question. "Yes or no is enough", "No rush" and "No one uses it" are none. */
const YES_OR_NO = any(
  '^(?:yes|yep|yeah|no|nope|not (?:really|yet|any ?more))\\s*(?:[,.:;!–—-]|$)', '^(?:yes|no) (?:i|you|it|they|we|that|this|there)\\b', '^[^,]{1,60}, (?:yes|no)\\W*$',
  '^no need(?: for (?:that|it|this|one|any|them)\\b|(?: to(?: do (?:so|that|it|this))?)?(?:\\W*$|[,.:;!–—-]| [–—-]))', '^(?:the )?(?:(?:short )?answer|in short)(?: is)?[,:]? (?:yes|no)\\b', `^${inOthers('answered')}\\s*(?:[,.:;!–—،।。、-]|$)`,
);
/** Which of the two it is. */
const YES = /^(?:yes|yep|yeah|ja|sí|oui|はい|نعم|हाँ|हां)/;
const ANSWERED = any(
  YES_OR_NO.source, '^(?:yes|no|because|not (?:really|yet|any ?more)|it (?:depends|was|is|does|did)|there (?:is|are|was|were)|turns out|short answer|in short)\\b',
);
/** What answers a question of fact: "Did anything break? Nothing did." */
const FOUND_OUT = any(ANSWERED.source, '^(?:nothing|nobody|everything) (?:is|was|does|did|has)\\b');
/** "Red or blue? Blue, as in the logo." names one of the two itself. "Blue is shorter." only says something of it. */
const PICKS = (words: string, next: string): boolean => {
  const first = /^(?:the |an? )?([^,.;:!?–—-]+?)\W*(?:[,.;:!–—-]|$)/.exec(next)?.[1];
  return Boolean(first && /\bor\b/.test(words)) && (/^(?:both|neither|either)$/.test(first!) || ` ${words.replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${first} `));
};
/** "Monday or Tuesday?" is for the reader, although it names nobody. "Is it fast or slow?" can be a question of fact. */
const CHOICES = /^(?!(?:(?:and|so|but|then) )*(?:is|are|was|were|does|do|did|has|have|had|will|what|why|how|when|where|who|which)\b).*\bor\b/;
/** What a report asks in the words of its reader, and then may answer: "How do you turn it off?", "How do I know?" */
const RHETORICAL = any(...[
  `(?!when (?:can|could) you (?:\\w+ )?(?:${SETTLE}|look|test|review|meet|call|come|join)\\b)(?:how|where|when|why) (?:do|can|could) you\\b(?! (?:want|like|prefer|think|feel|mean|need)\\b)(?!.*\\b(?:me|us)\\b)`, '(?:should you|what can you do)\\b',
  'how (?:do|can|could) (?:i|we) (?:know|tell|be sure)\\b', '(?:what|which|how|when|where) (?:\\w+ ){0,3}(?:could|would) i\\b',
].map((question) => `^(?:(?:and|so|but|then|now) )*${question}`));
/** The same, where whatever follows is the answer: "What do you need to do? Restart the app once." */
const FOR_READER = any(...[
  'what (?:do you (?:need|have) to|should you|can you|will you|must you) (?:do|check|test|try|watch|look|expect|see|know|notice|keep|remember|update|run|install)\\b',
  'what (?:does (?:this|that|it) (?:mean|change) for you|happens (?:if|when|once) you|do you get|did you ask)\\b', '(?:why|when|how often) should you\\b',
  'do you (?:need|have) to do (?:anything|something)\\b', 'which one (?:is|was) (?:the )?\\w+(?:er|est)\\b', 'who (?:can|could|will|may) (?:see|read|open|use) your\\b',
].map((question) => `^(?:(?:and|so|but|then|now) )*${question}(?!.*\\b(?:me|us)\\b)`));
/** The agent asks whether it has something right, which only the person can say. */
const CONFIRMS = /^(?:(?:and|so|but) )*(?:(?:is|are|was|were) (?:this|that|it|these|those|the) (?:[\w'-]+ ){0,4}(?:right|correct|ok|okay|fine|valid)\b|is it (?:ok|okay|fine|all right|alright)\b|which .*\b(?:right|correct)\b)/;
/** What follows a question that the agent cannot answer itself: "What is the budget? The ticket does not say." */
const UNKNOWN = any(
  "\\b(?:does|do)(?:n't| not) (?:say|tell|know|mention|name)\\b", "\\b(?:can't|cannot|can not|couldn't|could not) (?:tell|find (?:it|that|one|any))\\b", '\\bnot sure\\b', '\\bunclear\\b',
  '\\bno idea\\b', '^i (?:left|put|used|took|set|kept|called|named)\\b.*\\bfor now\\b',
);
/** What happened the agent knows, or finds out: "What went wrong? I couldn't find it at first." */
const PAST = /\b(?:was|were|did|had|happened|changed|failed|broke|went)\b/;
const TOLD_NEXT = any(ANSWERED.source, "^(?:you (?:can|could|just|only)|i(?:'d| would))\\b",
  '^(?:just |simply |then |first,? )?(?:press|open|click|tap|choose|select|go to|run|call|use|add|set|type|enter|pull|start|restart|reload|turn|switch|scroll|hold|under|in|on|at|with|from|below|above|through)\\b');
/** What the agent did it knows itself, unless it looks for a fault of its own: "What did I change?" */
const OWN_WORK = /^(?:(?:and|so|but|then|now) )*(?:what|which|how|when|where|why)\b.* did i\b(?! (?:miss|get|forget|overlook|misread|misunderstand|break|do wrong|send you|give you|tell you)\b)/;

/** Wants a look at what is done: "Can you have a look?", "Does it look right to you?", "Try it and tell me what you think." */
const LOOK = any(...[
  '(?:(?:can|could|would|will) you (?:\\w+ )?)?(?:(?:have|take) an? (?:\\w+ )?look|look (?:at|over|through)|test|try|review|go through|open (?:it|this|that)|see (?:if|whether|how))\\b',
  '(?:(?:can|could|would|will) you (?:\\w+ )?)?check (?:it|this|that|them|if|whether|how|the (?:new|page|preview|result|site|app|pull request|pr))\\b',
  '(?:how )?do(?:es)? (?:it|this|that|they|everything|the (?:\\w+ ){1,5}?) ?(?:\\w+ )?(?:look|feel|sound|read)\\b', 'does (?:it|this|that) work (?:on|in|with) your\\b',
  'what do you think\\b', '(?:how )?do you like (?:it|this|that|the)\\b', '(?:are you )?happy with (?:it|this|that|the)\\b', 'is (?:it|this|that) (?:what|how|the way) you\\b',
  'any (?:feedback|thoughts|comments)\\b', '(?:tell me|let me know) (?:what you think|how (?:it|this|that) (?:looks|feels|works|goes))\\b',
  '.*\\b(?:wait(?:ing)?|need|like|want)\\b.{0,20}\\byour (?:\\w+ )?(?:review|look|feedback|tests?|testing|opinion|thoughts|comments)\\W*$',
].map((wish) => `^(?:(?:and|so|but|then|now|please|just) )*(?:${wish})`));
/** What can follow "and" in the wish for a look. Any other word can be something to do, such as "send it to the bank". */
const LOOKS_ON = '(?:(?:then|also|please|just|maybe) )*(?:look|(?:have|take) an? (?:\\w+ )?look|test|try|check|see|tell me|let me know|say (?:what|how)|' +
  'the|an?|this|that|these|those|it|its|they|them|their|your|my|our|all|both|every\\w*|any\\w*|whether|how|what)\\b';
/** With a choice in it, something to do, send or say, or what the agent does next, that is more than a look. */
const MORE_THAN_LOOK = any(
  `\\b(?:and|then),? (?!${LOOKS_ON})\\w`,
  '\\b(?:which|or|should|(?:send|give|show) me|(?:and|so|then|before|when|until) (?:i|we)|(?:i|we) can|can (?:i|we))\\b',
  '\\b(?:approve|confirm|merge|sign|pay|fill in|choose|pick|decide|publish|deploy|delete|reply|answer)\\b',
  '\\b(?:tell me|let me know) (?!what you (?:think|like)|what (?:is|to|should)|how|if|whether|that|about|your (?:thoughts|opinion))',
);

/** What says that the asked work is not done, in the first paragraph of a message. */
const OPEN = any(
  "\\b(?:haven't|have not|hasn't been|couldn't|could not|can't|cannot|wasn't able|unable|didn't|did not|won't)\\b", '\\bnothing\\b', '\\bno (?:\\w+ ){1,3}(?:was|were|has been|have been)\\b',
  '\\bnot (?:yet|been|merged|published|sent|deployed)\\b', '\\byet\\b', '\\b(?:blocked|paused|stopped|unchanged|pending|missing)\\b', '\\bbefore i\\b',
  "\\b(?:i'd|i would) (?:approach|do|suggest|build|start|recommend)\\b", '\\bplan (?:is )?ready\\b|\\bready when you are\\b', inOthers('open'),
);
/** What an agent did not check speaks of the checks, not of the work. */
const NOT_CHECKED = /\b(?:haven't|have not|didn't|did not|couldn't|could not) (?:\w+ )?(?:tested|test|opened|open|checked|check|verified|verify|seen|see|tried|try|touched|touch|clicked)\b/g;

/** The person stops the agent from acting by itself: "unless you object", "unless I hear otherwise", "if nobody objects". */
const OBJECTION_CLAUSE =
  '(?:' +
    '\\bunless (?:' +
      "you(?:'d| would| do)? (?:object\\b|stop (?:me|us)\\b|tell (?:me|us) (?:not to|otherwise)\\b|say (?:not to|otherwise|no)\\b|prefer otherwise\\b|want (?:otherwise|(?:me|us) to (?:stop|hold|wait))\\b|veto\\b|have (?:an? |any )?objections?\\b|mind\\b|disagree\\b)" +
      '|(?:i|we) hear (?:otherwise|back|from you)\\b' +
      '|(?:someone|somebody|anyone|anybody) (?:objects?|stops? (?:me|us)|vetoes?)\\b' +
      '|there (?:is an? |are (?:any )?)?objections?\\b' +
    ')' +
    '|\\bif (?:' +
      "(?:i|we) (?:hear nothing|(?:don't|do not) hear (?:otherwise|back|from you))\\b" +
      '|(?:nobody|no one) (?:objects?|stops? (?:me|us)|vetoes?|minds?)\\b' +
      "|you (?:don't|do not) (?:object|stop (?:me|us)|tell (?:me|us) not to|say otherwise|veto|mind)\\b" +
      '|there (?:is no|are no) objections?\\b' +
    ')' +
  ')';
/** Positive future commitment by the agent ("I will ...", "I'll ...", "We are going to ..."), never "I won't" / "I will not". */
const WILL_ACT = "\\b(?:i|we)(?:'ll| will|(?:'m| am|'re| are) going to| plan to| intend to) (?!not\\b)";
const DEFAULT_ACT = any(
  `${OBJECTION_CLAUSE}[^.?!]{0,120}${WILL_ACT}`,
  `${WILL_ACT}[^.?!]{0,160}${OBJECTION_CLAUSE}`,
);
const OBJECTION_IN_RAW = new RegExp(OBJECTION_CLAUSE.replaceAll("'", "['’]"), 'i');
const WILL_IN_RAW = /\b(?:i|we)(?:['’]ll|\s+will|(?:['’]m|\s+am|['’]re|\s+are)\s+going\s+to|\s+plan\s+to|\s+intend\s+to)\s+(?!not\b)/i;
const CLAUSE_END_BEFORE_OBJ = /(?:[;—–]|[,:]\s*(?:and|so|but|then)?|\b(?:and|so|but|then))\s*$/i;
const TRAILING_CONTINUATION = /[,;]\s*(?:and|then)\b.+$/i;

/** A colon separating a lead-in from the first question of several ("I need two answers: Should ...?"), never a clock or URL. */
const COLON_LEAD = /^((?:[^:?؟:]|:(?=\d|\/))+?)\s*[:：]\s+(\S.*)$/;
const LEADS_QUESTIONS = new RegExp(
  `${NEEDS.source}|\\b(?:questions?|answers?|decisions?|choices?|things?|details?|points?|items?|before i)\\b`,
  'iu'
);

/** Words without the marks of Markdown, kept whole before splitting or clipping. */
function unmark(raw: string): string {
  return raw.slice(0, 2 * LONGEST_SENTENCE).replace(/!?\[([^\][]*)\]\([^()]*\)/g, '$1').replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|[\s("'])[*_](?=\S)|(?<=\S)[*_](?=$|[\s)"'.,;:!?])/g, '$1').replace(/\s+/g, ' ').trim();
}

/** Words as a person reads them in one line, without the marks of Markdown. */
function plain(raw: string): string {
  const text = unmark(raw);
  return text.length <= LONGEST_TITLE ? text : text.slice(0, LONGEST_TITLE).replace(/\s+\S*$/, '') + ' …';
}

/** The last match of a pattern in `text`, or null. */
function lastMatch(pattern: RegExp, text: string): RegExpExecArray | null {
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  let found: RegExpExecArray | null = null;
  for (const match of text.matchAll(global)) found = match;
  return found;
}

/** The concrete step an agent says it will take unless the person objects, stripped of the condition and leading "I will". */
function extractDefaultAction(raw: string): string | null {
  const text = unmark(raw);
  const objMatch = OBJECTION_IN_RAW.exec(text);
  if (!objMatch) return null;
  const beforeObj = text.slice(0, objMatch.index);
  const afterObj = text.slice(objMatch.index + objMatch[0].length);
  const willBefore = lastMatch(WILL_IN_RAW, beforeObj);
  const willAfter = WILL_IN_RAW.exec(afterObj);
  const beforeAction = willBefore
    ? beforeObj.slice(willBefore.index + willBefore[0].length).replace(/[\s,;–—(-]+$/, '').trim()
    : '';
  let action = '';
  if (willAfter && (!beforeAction || CLAUSE_END_BEFORE_OBJ.test(beforeObj))) {
    action = afterObj.slice(willAfter.index + willAfter[0].length).trim();
  } else if (beforeAction) {
    const continuation = TRAILING_CONTINUATION.exec(afterObj)?.[0].trim() ?? '';
    action = continuation ? `${beforeAction}${continuation}` : beforeAction;
  } else if (willBefore) {
    const afterComma = afterObj.indexOf(',');
    if (afterComma >= 0) action = afterObj.slice(afterComma + 1).trim();
  }
  action = action.replace(/[.!\s]+$/, '').trim();
  return action || null;
}

function actOf({ words, question }: Sentence, next: string, heading: boolean, before: Act | null): Act | null {
  const asked = words.replace(NOT_NEEDED, '');
  if (NEEDS.test(asked)) {
    const isNone = (question && YES_OR_NO.test(next)) || ((heading || !/[.!。]\W*$/.test(words)) && NOTHING.test(next));
    return isNone ? null : 'needs';
  }
  if (heading && !(question && ASKS_YOU.test(words))) return null;
  if (!question && !REPORTED.test(words) && DEFAULT_ACT.test(words)) return 'asks';
  if (question || LEADS_LIST.test(words)) {
    // Only the person knows whether they want it, whatever the agent says of it next.
    const isForPerson = LEAVE.test(words) || TO_PERSON.test(words) || CONFIRMS.test(words);
    const isUnknown = UNKNOWN.test(next) && !PAST.test(words) && !YES_OR_NO.test(next);
    const needless = /^no need to (\w{3,})/.exec(next)?.[1];
    const answer = RHETORICAL.test(words) ? TOLD_NEXT : isForPerson || CHOICES.test(words) ? YES_OR_NO : FOUND_OUT;
    const isTold = !isUnknown && (answer.test(next) || (!isForPerson && PICKS(words, next)) || TOLD.test(words) || OWN_WORK.test(words) || FOR_READER.test(words)
      // "Should I restart it? No need to restart it." and "Why did it fail? Because the token had run out."
      || (needless !== undefined && words.includes(` ${needless}`)) || (/\bwhy\b/.test(words) && /^because\b/.test(next)));
    if (REPORTED.test(words) || COURTESY.test(words) || (next && isTold)) return null;
    // A choice such as "Should I keep it, or start anew?" is no plain yes.
    if (LEAVE.test(words) && !ASKS_WHAT.test(words) && !/\bor\b/.test(words)) return EXTRA.test(words) ? 'offers' : 'leave';
    // A question that ends the message is for its reader. Any other may be one that the report answers itself.
    return !next || isForPerson || isUnknown || !ASKS_WHAT.test(words) ? 'asks' : null;
  }
  if (GO.test(words)) return 'leave';
  if (WHICH.test(words)) return 'asks';
  if (WISH.test(words)) return LEAVE.test(words) && STEP.test(words) ? 'leave' : 'offers';
  const request = REQUEST.test(words);
  if (request && !ON_CONDITION.test(words)) return 'asks';
  if (WAITS.test(asked) || (request && /^if (?:you|that|this)\b/.test(words))) return 'waits';
  // "I can add them if you like. I'd need the prices for that."
  if (WOULD_NEED.test(words)) return before === 'offers' ? 'offers' : 'leave';
  return !request && THEN.test(words) ? 'leave' : null;
}

/** `isDone`: the agent says that its work is done. A look at that is what it is there for, so the wish for one asks for nothing. */
export function readPlainAsk(text: string, { isDone = false } = {}): PlainAsk | null {
  const parts = partsOf(text);
  const sentences = parts.flatMap((part, at) => sentencesOf(part, at));
  if (!sentences.length) return null;
  /** Where the block of each part begins: a list belongs to what stands right above it. */
  const blocks: number[] = [];
  for (const [at, { kind }] of parts.entries()) blocks.push(kind === 'item' && at > 0 ? blocks[at - 1] : at);
  const end = blocks[parts.length - 1];
  const nearEnd = blocks[Math.max(0, end - 1)];
  const lastOf = new Map(sentences.map((sentence) => [sentence.part, sentence]));
  /** The paragraph or the list right below "The customer wrote:" is not the agent's own words. */
  const isReported = (part: number) => REPORTED.test(`${lastOf.get(parts[part].kind === 'item' ? blocks[part] : part - 1)?.words} `);
  /** What follows a question. "Yes: I merge it today. No: I close it." are its choices, and no answer. */
  const after = (at: number): string => {
    const below = sentences.slice(at + 1, at + 5);
    const asked = below.findIndex(({ question }) => question);
    const said = new Set(below.slice(0, asked < 0 ? undefined : asked)
      .flatMap(({ words }) => (YES_OR_NO.test(words) ? YES.test(words) : [])));
    return said.size > 1 && YES_OR_NO.test(below[0].words) ? '' : below[0]?.words ?? '';
  };
  sentences.forEach((sentence, at) => {
    const reported = isReported(sentence.part);
    const look = isDone && !reported && LOOK.test(sentence.words);
    // "Have a look and send it to the bank" is an order, and `actOf` knows of none.
    const order = look && MORE_THAN_LOOK.test(sentence.words);
    sentence.act = reported || (look && !order) ? null
      : actOf(sentence, after(at), parts[sentence.part].kind === 'heading', sentences[at - 1]?.act ?? null) ?? (order ? 'asks' : null);
    if (sentence.act !== null && !reported && !REPORTED.test(sentence.words) && DEFAULT_ACT.test(sentence.words)) {
      sentence.defaultAction = extractDefaultAction(sentence.raw);
    }
  });

  const leadsList = (sentence: Sentence) => parts[sentence.part].kind !== 'item' && parts[sentence.part + 1]?.kind === 'item'
    && sentence === lastOf.get(sentence.part);

  const first = parts.findIndex(({ kind }) => kind !== 'heading');
  const opening = sentences.filter(({ part }) => part === first).map(({ words }) => words).join(' ');
  const answered = ANSWERED.test(opening);
  const open = !answered && OPEN.test(opening.replace(NOT_CHECKED, ''));

  /** Whether the agent stands still until it has its yes. A message that is nothing but the question tells of no work that is done. */
  const isHeldUp = (sentence: Sentence) => open || STEP.test(sentence.words) || sentence === sentences[0] || /\bbefore i\b/.test(sentence.words)
    || (/\b(?:should|shall) i\b/.test(sentence.words) && !answered);

  /** How well a sentence tells what is asked, 0 when it does not ask. */
  const rank = (sentence: Sentence): number => {
    const { act, question, part } = sentence;
    if (act === 'needs') return leadsList(sentence) ? 4 : 2;
    if (act === 'waits') return 1;
    if (act !== 'asks' && !(act === 'leave' && isHeldUp(sentence))) return 0;
    // Further up a question that names nobody is part of the report, unless the work stands still.
    if (!open && part < nearEnd && !(question && (TO_PERSON.test(sentence.words) || LEAVE.test(sentence.words))) && !sentence.defaultAction) return 0;
    if (act === 'leave' && !question) return 1;
    if (act === 'asks' && leadsList(sentence)) return 7;
    return part < end ? 3 : act === 'asks' ? 6 : 5;
  };

  /** Items of a list are seldom sentences, so a comma keeps them apart. */
  const inOneLine = (said: readonly string[]) => plain(said.map(plain).filter(Boolean)
    .map((words, i, all) => (i === all.length - 1 || /[.,;:!?…。！？]$/.test(words) ? words : `${words},`)).join(' '));

  const pointsOf = (sentence: Sentence): { ask: string; items?: PlainAskItem[] } => {
    // Questions that stand together, or in one list, are asked together.
    const isQuestion = (other: Sentence | undefined) => Boolean(
      other?.question && (other.act === 'asks' || other.act === 'leave' || other.act === 'needs')
        && !COURTESY.test(other.words) && !REPORTED.test(other.words)
    );
    const inItem = (other: Sentence) => parts[other.part].kind === 'item';
    let from = sentences.indexOf(sentence);
    let to = from;
    let said = [sentence];
    if (sentence.question && inItem(sentence)) {
      const list = sentences.filter((other) => inItem(other) && blocks[other.part] === blocks[sentence.part]);
      // "Questions for you:" makes one of every item.
      const all = sentences[sentences.indexOf(list[0]) - 1]?.act === 'needs';
      said = list.filter((other, i) => (all ? other.part !== list[i - 1]?.part : isQuestion(other)));
      if (said.length > 1) {
        return {
          ask: inOneLine(said.map(({ raw }) => raw)),
          items: said.map((other, idx) => ({ itemNumber: idx + 1, ask: plain(other.raw) })),
        };
      }
    } else if (sentence.question) {
      while (isQuestion(sentences[from - 1]) && sentences[from - 1].part === sentence.part) said.unshift(sentences[--from]);
      while (isQuestion(sentences[to + 1]) && sentences[to + 1].part === sentence.part) said.push(sentences[++to]);
      if (
        /^(?:\(2\)|2[.)])\s+/.test(unmark(said[0].raw)) &&
        sentences[from - 1]?.part === sentence.part &&
        /(?:^|[:;\s])(?:\(1\)|1[.)])\s+/.test(unmark(sentences[from - 1].raw))
      ) {
        said.unshift(sentences[--from]);
      }
      if (/(?:^|[:;\s])(?:\(1\)|1[.)])\s+/.test(unmark(said[0].raw))) {
        while (sentences[to + 1]?.part === sentence.part) {
          const nextNum = said.length + 1;
          const nextPattern = new RegExp(`^(?:\\(${nextNum}\\)|${nextNum}[.)])\\s+`);
          if (!nextPattern.test(unmark(sentences[to + 1].raw))) break;
          said.push(sentences[++to]);
        }
      }
      const inline = !leadsList(sentence) ? inlineNumbered(said.map(({ raw }) => unmark(raw)).join(' ')) : null;
      if (inline) {
        const context = inline.lead;
        const items = inline.parts.map((part, idx): PlainAskItem => ({
          itemNumber: idx + 1, ask: plain(part), ...(context ? { context } : {}),
        }));
        return { ask: inOneLine(inline.parts), items };
      }
      if (said.length > 1) {
        const firstText = unmark(said[0].raw);
        const leadMatch = COLON_LEAD.exec(firstText);
        if (
          leadMatch &&
          QUESTION.test(leadMatch[2]) &&
          !COLON_LEAD.test(unmark(said[1].raw)) &&
          (said[0].act === 'needs' || LEADS_QUESTIONS.test(leadMatch[1].toLowerCase()))
        ) {
          const context = worthKeeping(leadMatch[1].trim());
          const texts = [plain(leadMatch[2]), ...said.slice(1).map(({ raw }) => plain(raw))];
          const items = texts.map((itemText, idx): PlainAskItem => ({
            itemNumber: idx + 1, ask: itemText, ...(context ? { context } : {}),
          }));
          return { ask: inOneLine(texts), items };
        }
        const texts = said.map(({ raw }) => plain(raw));
        return {
          ask: inOneLine(texts),
          items: texts.map((itemText, idx): PlainAskItem => ({ itemNumber: idx + 1, ask: itemText })),
        };
      }
    }
    const ask = inOneLine(said.map(({ raw }) => raw));
    // "I need two things from you:" says little without them.
    if (leadsList(sentence) && (sentence.act === 'needs' || /[:：]$/.test(ask))) {
      const items = parts.slice(sentence.part + 1);
      const length = items.findIndex(({ kind }) => kind !== 'item');
      const heads = items.slice(0, length < 0 ? undefined : length).map((item) => sentencesOf(item, 0)[0]?.raw ?? '');
      return { ask: plain(`${ask.replace(/[.:：]?$/, ':')} ${inOneLine(heads)}`) };
    }
    // So does "Please confirm.", unless the sentence before it is long. Below a list of choices that is the one that leads the list.
    const above = sentences.slice(0, from).findLast((other) => other.part === sentence.part || !inItem(other));
    let headline = ask;
    if (ask.length < 30 && said.length <= 1 && above) {
      const lead = plain(above.raw).replace(/[\s:：,;]+$/, '');
      const both = `${lead}${/[.!?…。！？؟]["'”’»)\]]*$/.test(lead) ? '' : '.'} ${ask}`;
      if (both.length <= 120) headline = both;
    }
    return sentence.defaultAction
      ? { ask: headline, items: [{ itemNumber: 1, ask: headline, defaultAction: sentence.defaultAction }] }
      : { ask: headline };
  };

  let best: Sentence | null = null;
  for (const sentence of sentences) {
    const value = rank(sentence);
    // What is needed is told first, and what is asked last.
    if (value && (!best || value > rank(best) || (value === rank(best) && sentence.act !== 'needs'))) best = sentence;
  }
  const isSure = (sentence: Sentence): boolean => {
    if (!sentence.question) return sentence.act === 'asks' || YOU.test(sentence.words);
    // More questions may follow, and the list that this one leads.
    const next = sentences.slice(sentences.indexOf(sentence) + 1)
      .find(({ act, part }) => (act === null || act === 'offers') && !(leadsList(sentence) && blocks[part] === blocks[sentence.part]));
    return TO_PERSON.test(sentence.words) ? !next || !BY_ITSELF.test(next.words) : !next && !TO_ITSELF.test(sentence.words);
  };
  if (best) {
    const { ask, items } = pointsOf(best);
    return { ask, offer: false, sure: isSure(best), ...(items ? { items } : {}) };
  }

  const offer = sentences.findLast(({ act, question, words, part }) => part >= nearEnd
    && (act === 'leave' ? question || GO.test(words) || /\byou\b/.test(words) : act === 'offers' && question && part >= end));
  if (!offer) return null;
  const { ask, items } = pointsOf(offer);
  return { ask, offer: true, sure: false, ...(items ? { items } : {}) };
}
