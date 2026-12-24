/**
 * What an agent asks of the person in plain words, for agents that do not write the closing lines
 * `parseClosingBlock` reads. This looks at one message and knows nothing of its thread.
 *
 * Three in four such asks have no question mark: "Tell me which one and I'll publish", "To continue, I need: …".
 * An offer of more work is put in the same words: "Tell me and I'll add tests". What separates the two is whether
 * the asked work is done, and a message says that first: "I haven't changed anything yet", or "Fixed."
 */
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
interface Sentence { raw: string; words: string; question: boolean; part: number; act: Act | null }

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
        raw: raw.slice(from, to).trim(), question: QUESTION.test(text), part, act: null,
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
  "\\bi(?:'ll| will) (?:\\w+ )?need (?:your|you to)\\b", `\\b(?:except|besides|apart from|other than|but)(?: for)? your (?:\\w+ )?${YOURS}\\W*$`,
  `\\byour (?:\\w+ )?${YOURS} is (?:the only thing |\\w+ )?(?:needed|required|missing|left)\\b`, `\\b(?:needed|missing|left) is (?:\\w+ )?your (?:\\w+ )?${YOURS}\\b`,
  `\\bno (?:\\w+ )?${YOURS} from you\\b(?!.*\\b(?:i|we) (?:took|used|chose|picked|decided|went)\\b)`, "\\b(?:is|it's|that's|but) your (?:call|choice|decision|turn)\\b", '^(?:so )?you decide\\W*$', '^your (?:call|choice|decision)(?:\\W*$|:)', `\\bready for your ${YOURS}\\b`,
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
  '|\\b(?:needs?|requires?) (?:no|nothing)|\\b(?:got|have|had|found|received) (?:\\w+ )?(?:all|everything|what|anything)(?: that)? (?:i|we) (?:\\w+ )?need(?:ed)?',
  '|\\b(?:questions?|decisions?) (?:\\w+ ){0,3}(?:is|are|was|were|been|got) (?:\\w+ )?(?:answered|settled|closed|resolved|made)',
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
  "\\b(?:i|we) (?:can't|cannot|can not|won't|will not|couldn't|could not|didn't|did not)\\b.{0,60}\\b(?:until|without|unless|before) your?\\b",
  "\\b(?:i|we) (?:can't|cannot|can not|couldn't) (?:continue|proceed|go on|go ahead|finish|start)\\b.{0,60}\\b(?:until|without|unless|before)\\b",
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

/** "Can you give me:" above a list ends with a colon instead of its question mark. */
const LEADS_LIST = /^(?:and |so |or )?(?:(?:can|could|would|will|do|did|are|have) you|(?:which|what) (?:\w+ ){0,3}(?:do|would|should) (?:you|i|we)|(?:should|shall) i)\b.*:$/;
/** Questions that only close a message politely. */
const COURTESY = any(
  '^(?:so |and |well |do you have |are there |got )*any (?:other |more |further )?(?:questions|thoughts on (?:this|that))\\b',
  '\\banything else\\b', '\\bhow (?:else )?(?:can|may) i (?:help|assist)\\b', '\\bwhat (?:else )?can i (?:help|do for you)\\b',
  '^(?:does|did) (?:that|this|it) (?:help|make sense|answer)\\b', '^makes? sense\\b',
  "\\bwhat(?:'s| is| should be)? (?:up )?next\\b(?!.*\\bor\\b)", '\\bwhat (?:would|do) you (?:like|want) (?:me )?to (?:do|work on|tackle|build) (?:next|today)\\b',
);
/** A question for a yes, so that the agent does something. */
const LEAVE = any(
  '\\b(?:should|shall|can|could|may) i\\b', "\\b(?:want|(?:would|do) you like|you(?:'d| would)? like) me to\\b",
  '\\bwould it (?:help|be (?:useful|helpful))\\b', '\\bwould you like (?:to see|a|an|some|more|another)\\b', '\\binterested in\\b', inOthers('leave'),
);
const EXTRA = any('\\b(?:too|also|as well|additionally)\\b', inOthers('extra'));
/** Steps that wait for a yes, whatever else is done. */
const STEP = /\b(?:go ahead|proceed|continue|carry on|keep going|go on|start|begin|merge|deploy|commit|push|publish|release|ship|submit|send|delete|remove|drop|overwrite|run)\b/;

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
const REPORTED = new RegExp("^(?!.*\\b(?:i|(?:as|like|what|which|that|all|everything) you) (?:\\w+ )?(?:wrote|asked)\\b|.*\\byou asked (?:me |us )?(?:to|for)\\b)"
  + "[^:]{1,60}\\b(?:wrote|writes|asked|asks|replied|commented)(?: [^:]{1,30})?: |^(?:and |so )?your (?:\\w+ )?question(?: \\w+)?: ");
const TOLD = /\b(?:you (?:asked|wanted to know|said|wrote|mentioned)|asked myself)\b/;
/** A plain yes or no answers every question. "Yes or no is enough", "No rush" and "No one uses it" are none. */
const YES_OR_NO = any(
  '^(?:yes|yep|yeah|no|nope|not (?:really|yet|any ?more))\\s*(?:[,.:;!–—-]|$)', '^(?:yes|no) (?:i|you|it|they|we|that|this|there)\\b',
  '^no need\\b(?! to (?:hurry|rush|decide|answer)\\b)', '^(?:the )?(?:(?:short )?answer|in short)(?: is)?[,:]? (?:yes|no)\\b', `^${inOthers('answered')}\\s*(?:[,.:;!–—،।。、-]|$)`,
);
const ANSWERED = any(
  YES_OR_NO.source, '^(?:yes|no|because|not (?:really|yet|any ?more)|it (?:depends|was|is|does|did)|there (?:is|are|was|were)|turns out|short answer|in short)\\b',
);
/** What a report asks in the words of its reader, and then answers: "How do you turn it off?", "How do I know?" */
const RHETORICAL = any(...[
  '(?:how|where|when|why) (?:do|can|could) you\\b(?! (?:want|like|prefer|think|feel|mean|need)\\b)', '(?:should you|what can you do)\\b',
  'how (?:do|can|could) (?:i|we) (?:know|tell|be sure)\\b', '(?:what|which|how|when|where) (?:\\w+ ){0,3}(?:could|would) i\\b',
].map((question) => `^(?:(?:and|so|but|then|now) )*${question}`));
const TOLD_NEXT = any(ANSWERED.source, "^(?:you (?:can|could|just|only)|i(?:'d| would))\\b");
/** What the agent did it knows itself, unless it looks for a fault of its own: "What did I change?" */
const OWN_WORK = /^(?:(?:and|so|but|then|now) )*(?:what|which|how|when|where|why)\b.* did i\b(?! (?:miss|get|forget|overlook|misread|misunderstand|break)\b)/;

/** What says that the asked work is not done, in the first paragraph of a message. */
const OPEN = any(
  "\\b(?:haven't|have not|hasn't been|couldn't|could not|can't|cannot|wasn't able|unable|didn't|did not|won't)\\b", '\\bnothing\\b', '\\bno (?:\\w+ ){1,3}(?:was|were|has been|have been)\\b',
  '\\bnot (?:yet|been|merged|published|sent|deployed)\\b', '\\byet\\b', '\\b(?:blocked|paused|stopped|unchanged|pending|missing)\\b', '\\bbefore i\\b',
  "\\b(?:i'd|i would) (?:approach|do|suggest|build|start|recommend)\\b", '\\bplan (?:is )?ready\\b|\\bready when you are\\b', inOthers('open'),
);
/** What an agent did not check speaks of the checks, not of the work. */
const NOT_CHECKED = /\b(?:haven't|have not|didn't|did not|couldn't|could not) (?:\w+ )?(?:tested|test|opened|open|checked|check|verified|verify|seen|see|tried|try|touched|touch|clicked)\b/g;

/** Words as a person reads them in one line, without the marks of Markdown. */
function plain(raw: string): string {
  const text = raw.slice(0, 2 * LONGEST_SENTENCE).replace(/!?\[([^\][]*)\]\([^()]*\)/g, '$1').replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|[\s("'])[*_](?=\S)|(?<=\S)[*_](?=$|[\s)"'.,;:!?])/g, '$1').replace(/\s+/g, ' ').trim();
  return text.length <= LONGEST_TITLE ? text : text.slice(0, LONGEST_TITLE).replace(/\s+\S*$/, '') + ' …';
}

function actOf({ words, question }: Sentence, next: string, heading: boolean, before: Act | null): Act | null {
  const asked = words.replace(NOT_NEEDED, '');
  if (NEEDS.test(asked)) {
    const isNone = (question && YES_OR_NO.test(next)) || ((heading || !/[.!。]\W*$/.test(words)) && NOTHING.test(next));
    return isNone ? null : 'needs';
  }
  if (heading) return null;
  if (question || LEADS_LIST.test(words)) {
    // Only the person knows whether they want it, whatever the agent says of it next.
    const answer = RHETORICAL.test(words) ? TOLD_NEXT : LEAVE.test(words) || TO_PERSON.test(words) ? YES_OR_NO : ANSWERED;
    const isTold = answer.test(next) || TOLD.test(words) || OWN_WORK.test(words) || (/\bwhy\b/.test(words) && /^because\b/.test(next));
    if (REPORTED.test(words) || COURTESY.test(words) || (next && isTold)) return null;
    // A choice such as "Should I keep it, or start anew?" is no plain yes.
    if (LEAVE.test(words) && !ASKS_WHAT.test(words) && !/\bor\b/.test(words)) return EXTRA.test(words) ? 'offers' : 'leave';
    // A question that ends the message is for its reader. Any other may be one that the report answers itself.
    return !next || TO_PERSON.test(words) || !ASKS_WHAT.test(words) ? 'asks' : null;
  }
  if (GO.test(words)) return 'leave';
  if (WISH.test(words)) return LEAVE.test(words) && STEP.test(words) ? 'leave' : 'offers';
  const request = REQUEST.test(words);
  if (request && !ON_CONDITION.test(words)) return 'asks';
  if (WAITS.test(asked) || (request && /^if (?:you|that|this)\b/.test(words))) return 'waits';
  // "I can add them if you like. I'd need the prices for that."
  if (WOULD_NEED.test(words)) return before === 'offers' ? 'offers' : 'leave';
  return !request && THEN.test(words) ? 'leave' : null;
}

export function readPlainAsk(text: string): PlainAsk | null {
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
  sentences.forEach((sentence, at) => {
    sentence.act = isReported(sentence.part) ? null
      : actOf(sentence, sentences[at + 1]?.words ?? '', parts[sentence.part].kind === 'heading', sentences[at - 1]?.act ?? null);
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
    // Further up a question is part of the report, unless the work stands still.
    if (!open && part < nearEnd) return 0;
    if (act === 'leave' && !question) return 1;
    if (act === 'asks' && leadsList(sentence)) return 7;
    return part < end ? 3 : act === 'asks' ? 6 : 5;
  };

  /** Items of a list are seldom sentences, so a comma keeps them apart. */
  const inOneLine = (said: readonly string[]) => plain(said.map(plain).filter(Boolean)
    .map((words, i, all) => (i === all.length - 1 || /[.,;:!?…。！？]$/.test(words) ? words : `${words},`)).join(' '));

  const title = (sentence: Sentence): string => {
    // Questions that stand together, or in one list, are asked together.
    const isQuestion = (other: Sentence | undefined) => Boolean(other?.question && (other.act === 'asks' || other.act === 'leave'));
    const inItem = (other: Sentence) => parts[other.part].kind === 'item';
    let from = sentences.indexOf(sentence);
    let said = [sentence];
    if (sentence.question && inItem(sentence)) {
      const list = sentences.filter((other) => inItem(other) && blocks[other.part] === blocks[sentence.part]);
      // "Questions for you:" makes one of every item.
      const all = sentences[sentences.indexOf(list[0]) - 1]?.act === 'needs';
      said = list.filter((other, i) => (all ? other.part !== list[i - 1]?.part : isQuestion(other)));
    } else if (sentence.question) {
      while (isQuestion(sentences[from - 1]) && sentences[from - 1].part === sentence.part) said.unshift(sentences[--from]);
    }
    const ask = inOneLine(said.map(({ raw }) => raw));
    // "I need two things from you:" says little without them.
    if (leadsList(sentence) && (sentence.act === 'needs' || /[:：]$/.test(ask))) {
      const items = parts.slice(sentence.part + 1);
      const length = items.findIndex(({ kind }) => kind !== 'item');
      const heads = items.slice(0, length < 0 ? undefined : length).map((item) => sentencesOf(item, 0)[0]?.raw ?? '');
      return plain(`${ask.replace(/[.:：]?$/, ':')} ${inOneLine(heads)}`);
    }
    // So does "Please confirm.", unless the sentence before it is long. Below a list of choices that is the one that leads the list.
    const above = sentences.slice(0, from).findLast((other) => other.part === sentence.part || !inItem(other));
    if (ask.length >= 30 || said.length > 1 || !above) return ask;
    const lead = plain(above.raw).replace(/[\s:：,;]+$/, '');
    const both = `${lead}${/[.!?…。！？؟]["'”’»)\]]*$/.test(lead) ? '' : '.'} ${ask}`;
    return both.length <= 120 ? both : ask;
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
  if (best) return { ask: title(best), offer: false, sure: isSure(best) };

  const offer = sentences.findLast(({ act, question, words, part }) => part >= nearEnd
    && (act === 'leave' ? question || GO.test(words) || /\byou\b/.test(words) : act === 'offers' && question && part >= end));
  return offer ? { ask: title(offer), offer: true, sure: false } : null;
}
