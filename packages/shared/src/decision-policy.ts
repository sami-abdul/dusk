import type { NeedsOperatorItem } from './types.js';

// Shared by the T3 collector, cached decision validation and the browser.
const REFERENCE_ONLY = /^(?:(?:use|take|follow|apply|do|go\s+with|pick|choose|select|keep|proceed\s+with)\s+(?:the\s+|all\s+(?:the\s+)?|both\s+(?:the\s+)?)?(?:(?:all|both|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)?(?:(?:stated|listed|recommended|proposed|earlier|previous|prior|remaining|default)\s+){0,2}(?:defaults?|both|all(?:\s+of\s+them)?|above|below|table\s+above|(?:options?|choices?|items?|steps?|proposals?|recommendations?|actions?|plans?|changes?)(?:\s+(?:above|below|(?:from|in)\s+(?:(?:my|the|our)\s+(?:last|earlier|previous|prior)|(?:that|this))\s+(?:message|note|reply|update|thread|summary|comment|post)|(?:from|in)\s+the\s+(?:message|note|reply|update|comment|post|summary)\s+above|(?:that\s+)?(?:i|we)\s+(?:discussed|proposed|outlined|listed|shared|sent|described|mentioned|suggested|recommended|wrote|posted|noted|stated)(?:\s+\w+){0,4}))?|(?:option|choice|plan|variant|approach|item)\s+[a-z0-9#]+(?:\s+(?:from|in|per)\s+(?:the\s+\w+\s+)?above|\s+above)?)(?:\s+(?:above|below|(?:from|in)\s+(?:(?:my|the|our)\s+(?:last|earlier|previous|prior)|(?:that|this))\s+(?:message|note|reply|update|thread|summary|comment|post)|(?:from|in)\s+the\s+(?:message|note|reply|update|comment|post|summary)\s+above|(?:that\s+)?(?:i|we)\s+(?:discussed|proposed|outlined|listed|shared|sent|described|mentioned|suggested|recommended|wrote|posted|noted|stated)(?:\s+\w+){0,4}))?|see\s+(?:the\s+)?(?:\w+\s+){0,3}(?:above|below)|as\s+(?:noted|stated|described|shown|listed|above|below)(?:\s+(?:above|below))?|same\s+as\s+above)\.?$/i;

/** The "as" before a reason, and not the one in "as agreed", "as soon as it is green" or "as a draft". */
const REASON_AS =
  /as(?!\s+(?:(?:soon|long|far|much|many|well|per|of|in|is|if|before|usual|always|follows|\w+ed)\b|an?\s+\w+\s*(?:[.,;)]|$)))/.source;
const WAITS_WITH_A_REASON = new RegExp(
  `^(?:(?:i|we)\\s+)?(?:hold(?:ing)?|paus(?:e|ing)|stop(?:ping)?)(?:[\\s,;:(\u2013\u2014-]+(?:because|since)|\\s*[,;:(]\\s*${REASON_AS})\\b`
);

/** The line in lower case, without "please" and "I will" before the action. */
const bareAction = (text: string) =>
  text.toLowerCase().replace(/\s+/g, ' ').replace(/’/g, "'")
    .replace(/^(?:(?:please|kindly)\s+)+/, '')
    .replace(/^(?:(?:(?:i|we)(?:'ll|'m|'re| will| shall| am| are)|(?:the )?agent(?:'s| is| will)|will|shall)\s+)(?:just\s+|simply\s+|only\s+)?/, '')
    .replace(/^(?:(?:please|kindly)\s+)+/, '');

/** True for a line that only points at defaults written elsewhere, such as "use the defaults above". */
export const pointsToOtherDefaults = (raw: string | null | undefined): boolean =>
  REFERENCE_ONLY.test(bareAction(raw?.trim() ?? ''));

/** Return only a concrete proposal. Preserve its original text for exact approval checks. */
export function proposedDefaultAction(raw: string | null | undefined): string {
  const text = raw?.trim() ?? '';
  if (!text) return '';
  const action = bareAction(text);
  if (
    /^(?:none(?!\s+(?:but|except|other\s+than)\b)|nothing(?!\s+(?:but|except|other\s+than)\b)|n\s*\/\s*a|not applicable|no[- ]?op|tbd|to\s+be\s+(?:decided|determined)|undecided|no (?:default|(?:further |additional |more )?(?:actions?|changes?))|take no (?:further |additional |other )?action|make no (?:further |additional |other )?changes?|do nothing)\b/.test(action) ||
    /^(?:(?:i|we)\s+)?(?:wait(?:ing)?|await(?:ing)?)\b/.test(action) ||
    /^(?:(?:i|we)\s+)?(?:stop(?:ping)?|paus(?:e|ing))(?=[.!,\s]*$|\s+(?:here|now|for\s+now|work|working|and\s+wait|until\b|till\b|for\s+(?:you|your|operator|approval|confirmation|input|reply|decision|answer)|on\s+(?:this|that|it)\b|(?:this|that|it|everything|all)(?=[.!,\s]*$|\s+(?:one\b|for\s+now|until\b|till\b|open|pending))|(?:the\s+)?(?:ask|card|item|decision|issue|question|request|thread|task|run|work|agent)(?=[.!,\s]*$|\s+(?:open|pending|for\s+now|until\b|till\b))))/.test(action) ||
    WAITS_WITH_A_REASON.test(action) ||
    /^(?:(?:i|we)\s+)?hold(?:ing)?(?=[.!,\s]*$|\s+(?:off\b|on(?=[.!,\s]*$|\s+(?:this|that|it|for\s+now|until\b|till\b))|here|now|for\s+now|until\b|till\b|for\s+(?:you|your|operator|approval|confirmation|input|reply|decision|answer)|(?:this|that|it|everything|all)(?=[.!,\s]*$|\s+(?:one\b|for\s+now|until\b|till\b|open|pending|off\b))|(?:the\s+)?(?:ask|card|item|decision|issue|question|request|thread|task|action|change|changes)(?=[.!,\s]*$|\s+(?:open|pending|for\s+now|until\b|till\b))))/.test(action) ||
    /^(?:(?:i|we)\s+)?(?:hold(?:ing)?|paus(?:e|ing)|stop(?:ping)?)\s+[^.!?;]{1,45}\b(?:until\s+(?:you|i\s+hear|approved|confirmed|further\s+notice)|for\s+your\s+(?:approval|confirmation|decision|reply|input|answer|choice))\b/.test(action) ||
    /^(?:(?:i|we)\s+)?(?:hold(?:ing)?|paus(?:e|ing)|stop(?:ping)?)\s+(?:(?:the|this|that|my|our)\s+)?(?:deploy(?:ment|ing)?|release|releasing|merge|merging|ship(?:ping)?|publish(?:ing)?|push(?:ing)?|rollout|rolling\s+out|cutover|migration|migrating|send(?:ing)?|launch(?:ing)?|posting|applying|execution|update|updating|pr|pull\s+request|build)(?:(?:\s+(?:for\s+now|here|now|open|pending))?[.!,\s]*|\s+(?:until|till|for\s+(?:you|your|operator|approval|confirmation|input|reply|decision|answer))\b[^.!?;]*(?:[.!][.!,\s]*)?)$/.test(action) ||
    /^(?:keep|stay|remain)\s+(?:waiting|awaiting|paused|on\s+hold|pending|idle)\b/.test(action) ||
    /^(?:leave|keep)\s+(?:(?:this|that|it|the\s+(?:ask|card|item|decision|issue|question|request|thread|task))\s+)?(?:open|pending|waiting|on\s+hold|paused|unanswered|unresolved)\b/.test(action) ||
    /^(?:not|do not|don't|will not|(?:i |we )?won't)\s+(?:proceed|act|continue|do anything|change anything|make (?:any )?(?:further )?changes?|take (?:any )?(?:further )?action|touch anything)\b/.test(action) ||
    REFERENCE_ONLY.test(action)
  ) return '';
  return text;
}

// "Wait", "none", "I will hold", "do nothing": what follows is group 1.
const WAITING =
  /^(?:(?:please|kindly|just|simply|i|we|the|agent|will|shall|am|are|is|i'll|we'll|i'm|we're)\s+)*(?:wait|waits|waiting|await|awaiting|hold|holds|holding|pause|pausing|stop|stops|stopping|none|nothing|no default|n\s*\/\s*a|not applicable|no[- ]?op|tbd|undecided|do nothing|keep|leave|stay|remain|not|do not|don't|won't)(?![\w-])(.*)$/i;
const ONLY_WAITS = /\b(?:you|your|operator|i hear|further notice|for now)\b/i;
const NAMES_A_TIME =
  /\d|\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tonight|tomorrow|noon|midnight|then|(?:minute|hour|day|week|month)s?|morning|afternoon|evening|night|overnight|weekend|while|later|soon)\b/i;
// "wait until main is green" ends by itself, "wait until you answer" does not.
const UNTIL_SOMETHING = /\b(?:until|till) (?!(?:you|your|(?:the )?operator|i hear|further notice|approved|confirmed|answered|decided|told)\b)/i;
const NAMES_A_DAY =
  /\d:\d\d|\b\d{1,2} ?(?:am|pm)\b|\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tonight|tomorrow|noon|midnight)\b|\bin (?:an?|half an|a few|\d+) (?:minute|hour|day|week|month)s?\b/i;
const BEFORE_A_REASON = new RegExp(
  `[,.;:]\\s+(?:(?:because|since|${REASON_AS})\\s+)?|\\s+[\u2013\u2014-]+\\s+(?:because\\s+)?|\\s+\\((?:because\\s+)?|\\s+(?:because|since)\\s+`,
  'i'
);
const GOES_ON = /^(?:and|then|until|till|or|otherwise|unless|if)\b/i;
// "I use the small plan" and "we're merging it" are something the agent does. "I cannot do this without you", "I asked
// Dana", "I keep it open", "I send nothing" and "once I send it" are why it waits.
const LEAD_IN = '(?:will|shall|just|also|then|now|only|still)';
const NO_ACT =
  `(?:${LEAD_IN}|am|are|was|were|have|had|not|never|cannot|can|could|would|should|(?:do|did) not|(?:do|did|wo|ca|have|had|would|could|should)n['\u2019]t|` +
  'need|want|lack|know|see|think|believe|expect|hope|prefer|suggest|recommend|understand|agree|await|wait|hold|leave|stay|remain|' +
  'keep(?! [a-z]+ing\\b)|(?:stop|pause)(?= (?:here|now|for|until|and)\\b|[.,;!)]|$)|(?:ask|tell|remind) (?:you|again)|' +
  '[a-z]+[^e\\W]ed|agreed|sent|told|wrote|said|found|saw|got|made|took|went|gave|ran|left|kept|paid|built|lost|[a-z]+ (?:nothing|no|none))\\b';
const AGENT_ACTS = new RegExp(
  '(?<!\\b(?:once|when|whenever|if|unless|until|till|before|after|as soon as|what|which|that|whether|how) )\\b(?:[Ii]|[Ww]e)' +
  `(?:(?:['\u2019]ll)? (?:${LEAD_IN} )*(?!${NO_ACT})[a-z]|` +
  `(?:['\u2019](?:m|re)| am| are) (?:${LEAD_IN} )*(?!(?:(?:wait|hold|paus|stopp|leav|keep|stay|miss|lack)ing|[a-z]+ (?:nothing|no|none))\\b)[a-z]+ing\\b)`
);

/** "Then the page is deployed", "after that it goes to everybody". */
const THEN = /\b(?:then|afterwards|after that),? (?=(?:the|it|this|that|they|these|those|all|every[a-z]*|our|my|your) )/i;
const LETS_THE_AGENT = /\b(?:so (?:that )?(?:I|we) can|(?:for|lets?|allows?|enables?) (?:me|us)(?: to)?)(?= )/g;

/**
 * What the agent does once the person has done their part, as in "sign in, then I publish it" and "sign in so I can publish it",
 * and what then happens by itself: each from there to the end of its sentence.
 */
export function whatComesThen(text: string): string[] {
  return text.replace(LETS_THE_AGENT, '; I').split(/(?<=[.!?])\s+|\n+/).flatMap((sentence) => {
    const then = THEN.exec(sentence);
    const at = [sentence.search(AGENT_ACTS), then ? then.index + then[0].length : -1].filter((place) => place >= 0);
    return at.length ? [sentence.slice(Math.min(...at))] : [];
  });
}

export interface DefaultNote {
  /** True when `text` is why the agent waits. False when it is what the agent does by itself. */
  waits: boolean;
  text: string;
}

/**
 * What a default line says when it proposes no action: the reason in "wait, because a sent message
 * cannot be taken back", or the whole line when it is more than waiting ("wait until 18:00, then
 * use the small plan"). Null for a proposal, and for a bare "wait" or "none".
 */
export function readDefaultNote(raw: string | null | undefined): DefaultNote | null {
  const text = raw?.replace(/\s+/g, ' ').trim() ?? '';
  if (!text || proposedDefaultAction(text)) return null;
  const own = { waits: false, text };
  const cut = text.match(BEFORE_A_REASON);
  const after = text.slice(0, cut?.index).replace(/[\u2018\u2019]/g, "'").match(WAITING)?.[1].trim();
  if (after === undefined || NAMES_A_TIME.test(after) || UNTIL_SOMETHING.test(after)) return own;
  if (after.split(' ').length > 2 && !ONLY_WAITS.test(after)) return own;
  if (!cut) return null;
  const reason = text.slice(cut.index! + cut[0].length).replace(cut[0].includes('(') ? /(?<![\s.)])[\s.)]+$/ : /(?<![\s.])[\s.]+$/, '');
  if (!reason) return null;
  const explained = /\b(?:because|since|as)\s+$/i.test(cut[0]);
  const goesOn = GOES_ON.test(reason) || NAMES_A_DAY.test(reason) || AGENT_ACTS.test(reason);
  return !explained && goesOn ? own : { waits: true, text: reason };
}

// A step beside the waiting: what comes "then", or a verb where a step stands, after a comma, an "and" or "the agent".
// In "none, merge is blocked" there is none.
const STEP =
  '(?:send|e-?mail|whatsapp|message|reply|answer|ask|ping|text|contact|call|tell|notify|inform|dm|post|publish|share|invite|forward|' +
  'delete|drop|wipe|purge|erase|destroy|terminate|remove|overwrite|truncate|archive|clear|clean|' +
  'pay|buy|charge|purchase|order|book|refund|wire|transfer|upgrade|renew|cancel|revoke|rotate|grant|give|approve|accept|' +
  'release|ship|deploy|launch|go (?:live|on|ahead)|roll (?:out|back)|merge|push|submit|sign|close|open|' +
  'run|rerun|start|restart|execute|apply|migrate|import|export|sync|install|upload|download|build|' +
  'use|take|pick|choose|switch|change|set|reset|update|add|create|make|write|edit|fix|move|rename|replace|copy|revert|enable|disable|turn|schedule|continue|proceed|finish)';
const NAMES_A_STEP = new RegExp(
  '\\b(?:then|otherwise|afterwards|after that)\\b|' +
  `(?:[,.;:!?(] ?|\\s[\\u2013\\u2014-]+ |\\b(?:and|or|so|but) )(?:just |also )?${STEP}(?![\\w-]| (?:nothing|no|none|only|is|are|was|were|has|have|can|cannot|needs?|will)\\b)|` +
  `\\bagent(?: will)? ${STEP}(?:e?s)?\\b`,
  'i'
);
// "Wait for your reply and give Dana access", also with a verb that is not in the list. "Your yes or no" is no step.
const AND_MORE = /\b(?:and|or|but|plus) (?!(?:no|not|see|nothing|do nothing|hold|wait|leave it|keep it|ask (?:you|again))\b)/i;
// "No action needed", "I will make no changes": the same as "none".
const NO_CHANGE =
  /^(?:(?:please|kindly|just|simply|i|we|i'll|we'll|will|shall) )*(?:(?:take|make) )?no (?:(?:further|additional|more|other) )?(?:actions?|changes?)\b/i;
// "Wait for the build" ends by itself, "wait for your reply" and "wait for the sign-in" do not.
const WAITS_FOR_SOMETHING =
  /\b(?:(?:wait|hold)(?:s|ing)?(?: (?!(?:for|on)\b)\w+){0,3} (?:for|on)|await(?:s|ing)?) (?!(?:you|yours?|now|this|that|it|the (?:moment|time being)|(?:the |an? |any |some )?(?:operator|person|answer|reply|response|approval|decision|confirmation|feedback|(?:log|sign)-?(?:in|off)|go-ahead|green light|ok|okay|word|choice|input|permission))\b)/i;
const COMES_BY_ITSELF =
  /(?<!\bat )\b(?:once|as soon as|when|whenever|after)\b(?! (?:i|we|you)\b)|(?<!\b(?:i|we) ?)(?:\bwill(?! not\b)|'ll\b)|\b(?:later|going to)\b/i;
const CLAUSES = /(?<![,.;:!?)])[,.;:!?)]+(?: |$)| \(| [\u2013\u2014-]+ | (?=(?:because|since)\b)/i;
// Why the agent waits says how things are: "main is red", "the key is missing", "blocked by a red test". A clause without
// a subject of its own is a step, such as "going with the small plan" and "discard the branch".
const HOW_THINGS_ARE = new RegExp(
  '^(?:(?:and|so|just|only|now|simply|still) )*(?:' +
  '(?:the|an?|this|that|these|those|my|your|our|its|their|his|her|i|we|you|it|he|she|they|there|here|who|what|which|where|why|how|' +
  'no|not|nothing|nobody|none|neither|both|all|every[a-z]*|some[a-z]*|any[a-z]*|because|since|as|when|once|if|unless|until|till|while|before|after|' +
  'for|in|on|at|by|with|without|from|of|per|given|(?:due|up)? ?to|please|see|wait|hold|waiting|missing|pending|same|too|very|maybe|perhaps|probably|already|done|sent|' +
  "needs?|cannot|can't)\\b|" +
  '\\d|(?:leave|keep) (?:it|this|that|them|everything|things|all|open|as)\\b|(?!(?:embed|shred|shed)\\b)[a-z]+[^e\\W]ed\\b|' +
  "(?!(?:let|have|get|make|help|put) )\\S+(?: (?!(?:the|an?|your|my|our|it|them|that|what|which|when|if|once|because|and|or|to|for|with|on|in|all|everything)\\b)\\S+)? " +
  "(?:(?:is|are|was|were|has|have|had|does|do|did|could|would|should|must)(?:n't)?|can(?:not|'t)?|may|might|needs?|stays?|remains?|fail(?:s|ed)?|broke|lacks?|depends?|exists?|expired|seems?|belongs?|says?|said|waits?|" +
  '(?:needed|required|missing|pending)(?=$| (?:for|by|before|from|in|on|here|now)\\b))\\b)',
  'i'
);

/** Nothing happens by such a line: "wait", "I wait for you", "none, because main is red". In doubt it is not one of them. */
export function onlyRests(raw: string): boolean {
  const text = raw.replace(/\s+/g, ' ').replace(/[\u2018\u2019]/g, "'").trim().replace(NO_CHANGE, 'none');
  // What was cut off could be a step.
  if (text.endsWith('…') || proposedDefaultAction(text) || AGENT_ACTS.test(text) || NAMES_A_STEP.test(text)) return false;
  const [lead, ...reasons] = text.split(CLAUSES).filter(Boolean);
  return WAITING.test(lead) && ![NAMES_A_TIME, UNTIL_SOMETHING, WAITS_FOR_SOMETHING, AND_MORE].some((more) => more.test(lead)) &&
    reasons.every((clause) => HOW_THINGS_ARE.test(clause) &&
      (/^(?:because|since|as(?! soon\b))\b/i.test(clause) ||
        ![NAMES_A_DAY, UNTIL_SOMETHING, COMES_BY_ITSELF].some((more) => more.test(clause))));
}

/** The person says or gives something: "you decide", "your yes". "Your files are deleted" and "you lose it" are none. */
const THEIR_WORD =
  "(?:(?:you|the operator)(?:'ve| have| had)? (?:(?:first|either|can|do|explicitly|also) )?" +
  '(?:say|said|answer|decid|approv|agree|confirm|repl|respond|tell|told|cho|pick|ok|want|giv|gave|ask|object|disagree|mind|let|writ|wrote|look|see|read|review|check|sign|(?:are|come|came) (?:back|here))[a-z]*\\b|' +
  '(?:your|the operator\'s) (?:(?:next|final|clear|explicit|own|written) )?(?:yes|no|ok|okay|word|answer|reply|response|approval|decision|go|go-ahead|confirmation|choice|permission|consent|say|say-so|input|feedback|sign-off)(?=[.!;]*$| (?:is (?:here|in)|comes|arrives|on|to|for|about|here)\\b))';
/** "Until you decide", with nothing behind it. A date, a time or "and then" there is more than waiting. */
const UNTIL_THEY_SAY = new RegExp(`\\b(?:until|till) ${THEIR_WORD}(?!.*(?:\\d|\\b(?:and|or|then|but)\\b))[^.!?;:,]{0,60}$`, 'i');
/** "Neither is sent without your yes" and "nothing goes out before you say so", where the first half says that nothing is done. */
const WITHOUT_THEIR_WORD = new RegExp(`\\b(?:before|unless|without) ${THEIR_WORD}(?!.*(?:\\d|\\b(?:and|or|then|but)\\b))[^.!?;:,]{0,60}$`, 'i');
/** What an agent does, or what happens. Only a "no" to one of these leaves all as it is: "nothing blocks it" and "no review is needed" do not. */
const DEED =
  '(?:(?:done|do|live|out|used?|using|mail|text|act)\\b|(?:happen|chang|send|sent|build|built|start|begin|began|begun|merg|publish|delet|remov|pay|paid|buy|bought|order|releas|deploy|mov|writ|post|book|mak|made|' +
  'ship|push|launch|touch|shar|sign|spen|upload|install|renam|replac|creat|add|edit|updat|charg|refund|transfer|archiv|overwrit|migrat|submit|revok|rotat|grant|giv|schedul|continu|proceed|e-?mail|messag|contact|invit|print|fix|repair|draft|ask)[a-z]*\\b)';
/** What is spoken of, where no article stands before it: "PR 12", "both pages". "Say it" and "publish what" are steps. */
const BARE_SUBJECT = `(?!(?:say|assume|treat|mark|claim|note|explain|warn|${STEP.slice(3, -1)})\\b)(?:(?!(?:that|which|who|whom|what|where|when|while|if|as|not|is|are|am|will|it|this|they|these|those|we|i|he|she|the|an?|your|my|our)\\b)[\\w.#-]+ ){1,3}`;
const IS = "(?:(?:is|are|gets?|will(?: be)?|goes|go|has been|have been) )?";
/** The "no" has to be about the step itself. "Merge with no review" and "delete what is not in use" do something. */
const NOT_DONE = new RegExp(
  `^(?:(?:please|just|simply|then|so) )?(?:(?:do not|don't|never|not) (?:yet )?${DEED}|` +
  `(?:neither|none|nobody|nothing)(?: (?:else|more|new|further|of (?:it|this|that|them|these|both)))? ${IS}${DEED}|` +
  `no (?!longer\\b)(?:(?!that\\b|which\\b|who\\b)[\\w-]+ ){0,3}?(?:${IS}${DEED})|` +
  `(?:(?:i'm|we're|it's|they're|that's) not|(?:i|we) (?:cannot|can't|can not|am not)|` +
  `(?:(?:it|this|that|they|these|those|both|all|i|we) |(?:the|your|my|our|any|each|every) (?:(?!that\\b|which\\b|who\\b|not\\b|is\\b|are\\b)[\\w.#-]+ ){1,3}|${BARE_SUBJECT})(?:(?:is|are|will|do|does|goes|go)(?: not|n't)|won't|never)) (?:(?:yet|be|get|being) ){0,2}${DEED})`, 'i'
);
/** A second half tells of something else: "nothing is sent so the branch gets merged". */
const TELLS_MORE = /\b(?:and|but|then|so|because|since|as|while|which) |:|\b(?:is|are|gets?|goes?|will|won't)\b.*\b(?:is|are|gets?|goes?|will)\b/i;
const SAYS_NO = /\b(?:neither|none|nothing|nobody|no|not|never|cannot)\b|n't\b/i;
/** What is not kept or stopped until then goes on or goes away. */
const NOT_A_REST = /\b(?:stop|end|ceas|quit|rest|paus|wait|hold|held|keep|kept|leav|left|sav(?:e|ing)|stay|remain|refus|if|block|prevent|delay|cancel)[a-z]*\b/i;
const STAYS = /^(?:(?:please|just|simply|i|we|i'll|we'll|the agent|will|and) )*(?:keep|leave)s?\b(?! up\b)|\b(?:stays?|remains?|(?:is|are) (?:kept|left))\b/i;
/** "Keep on paying" and "keep the ads running" go on with something. */
const GOES_ON_WITH = /\b(?!(?:(?:every|any|some|no)?thing|pending|waiting|missing|existing|building|meeting|listing|setting|heading|string|spring)\b)[a-z]+ing\b/i;
/** Why it stays so, or what happens beside it. */
const FOR_A_REASON = /\b(?:so|because|since|while) (?=\S)|:/i;

/**
 * Whether a default leaves all as it is for as long as the person says nothing: "keep it due today until you decide", "neither is built
 * until you say so". Such a line is filed as a default, and answers are kept by its words, so only who shows or takes it asks this.
 */
export function waitsForTheirWord(raw: string | null | undefined): boolean {
  const text = (raw ?? '').replace(/\s+/g, ' ').replace(/[\u2018\u2019]/g, "'").replace(/[*_`]/g, '').trim();
  const [first, ...more] = text.split(/(?<=[.!?;])\s+/).map((one) => one.replace(/[\s.!;]+$/, ''));
  if (!first || text.endsWith('…') || first.includes(',') || AGENT_ACTS.test(text) || NAMES_A_STEP.test(text)) return false;
  const [half] = first.split(new RegExp(`\\b(?:until|till|before|unless|without) (?=${THEIR_WORD})`, 'i'));
  const rests = SAYS_NO.test(half)
    ? NOT_DONE.test(half) && ![TELLS_MORE, NOT_A_REST].some((more) => more.test(half)) && (UNTIL_THEY_SAY.test(first) || WITHOUT_THEIR_WORD.test(first))
    : STAYS.test(half) && ![GOES_ON_WITH, FOR_A_REASON].some((more) => more.test(half)) && UNTIL_THEY_SAY.test(first);
  return rests && more.every((one) => HOW_THINGS_ARE.test(one) && ![NAMES_A_DAY, UNTIL_SOMETHING, COMES_BY_ITSELF].some((other) => other.test(one)));
}

/** "n/a", "tbd", "no default" and a bare "none" or "nothing" say that there is none. */
const SAYS_NONE = /^(?:(?:n\s*\/\s*a|not applicable|tbd|to\s+be\s+(?:decided|determined)|undecided|no default)\b|(?:none|nothing)[.!;,:\s]*$)/;

/** True when a default line says only that there is no default. */
export const saysNoDefault = (raw: string | null | undefined): boolean => SAYS_NONE.test(bareAction(raw?.trim() ?? ''));

export interface OwnDefault {
  /** The default line as the agent wrote it. */
  text: string;
  /** Nothing happens by it. False for "wait until 18:00, then use the small plan" and for "use the defaults above". */
  rests: boolean;
}

/**
 * A default that names no step to approve, such as "wait", "none, because main is red" or "keep it until you decide". One that
 * rests is no choice, and the page has no button for it. Null when the default is a step, and when there is none.
 */
export function ownDefault(item: Pick<NeedsOperatorItem, 'hasDefault' | 'defaultAction' | 'defaultNote'>): OwnDefault | null {
  const line = item.hasDefault ? item.defaultAction.trim() : '';
  const text = line || (item.defaultNote ?? '').trim();
  const waits = waitsForTheirWord(text);
  if (!text || (proposedDefaultAction(line) && !waits) || saysNoDefault(text)) return null;
  return { text, rests: waits || onlyRests(text) };
}

/** What the agent reads when the person agrees with its default to wait. It never says that something was done. */
export const agreesToWait = (text: string, itemNumber: number | null): string =>
  `${itemNumber === null ? 'Your' : `Item ${itemNumber}: your`} default is fine: ${text.replace(/[\s.]+$/, '')}. Leave it so and ask again only when something changes.`;

const SUBORDINATE_CONDITION_PREFIX =
  /^(?:(?:when(?!\s+(?:should|shall|can|could|would|will|do|does|did|is|are|was|were)\b)|if|once|after|before|while|as\s+soon\s+as|provided(?:\s+that)?|assuming(?:\s+that)?)\s+[^,?;!]+,\s*)+/i;

const POLITE_REQUEST_PREFIX =
  /^(?:(?:please|kindly)\s+)*(?:(?:(?:can|could|would|will)\s+you\s+|(?:i|we)\s+(?:still\s+|also\s+)?(?:need|want)\s+you\s+to\s+)(?:(?:please|kindly)\s+)*)?/i;

const WH_WORDS = '(?:who|whom|whose|what|which|where|when|why|how)';

const PREP_WH_PREFIX_RE = new RegExp(
  `^(?:in|on|at|to|from|for|by|with|of|under|into|onto|about|after|before|via|through|against|using|between|among|over|until)\\s+${WH_WORDS}\\b`,
  'i'
);

const VALUE_SLOT_NOUN =
  '(?:region|regions|country|countries|currency|currencies|font|fonts|branch|branches|repo|repos|repository|repositories|workspace|workspaces|project(?:\\s+id)?|id|ids|name|names|owner|assignee|reviewer|contact|person|email|handle|account|profile|tenant|org|organization|environment|env|cluster|namespace|host|hostname|domain|url|endpoint|port|path|file|folder|directory|bucket|table|database|db|schema|column|key|token|secret|value|values|limit|limits|budget|cap|threshold|quota|rate|amount|count|number|size|tier|plan|price|cost|version|tag|label|color|colour|theme|option|options|choice|choices|variant|channel|provider|vendor|carrier|model|slot|lane|target|destination|source|schedule|window|date|time|timezone|deadline|priority|scope|format|language|locale|mode|strategy|policy|rule|parameter|setting|config|configuration|template|method|address|phone)';

const SLOT_MODIFIER =
  '(?:target|deployment|deploy|release|launch|build|test|testing|staging|prod|production|spending|spend|ad|ads|advertising|marketing|billing|payment|monthly|annual|daily|weekly|budget|retry|default|preferred|desired|next|new|right|best|correct|final|primary|fallback|active|exact|full|specific|required|expected|needed|missing|on-?call|cutover|backup|destination|source|output|input|base|head|feature|working|current|selected|chosen|workspace|project|service|app|api|shipping|delivery)';

const WH_LEAD_IN_RE = new RegExp(
  `^(?:(?:tell\\s+(?:me|us)|let\\s+(?:me|us)\\s+know|say|specify|confirm|verify|clarify|share|provide|supply|indicate|advise(?:\\s+(?:me|us))?|explain|name|state|choose|pick|select|decide(?:\\s+on)?|set|know|do\\s+you\\s+know)\\s+)?${WH_WORDS}\\b`,
  'i'
);

const POLITE_VALUE_REQUEST_RE = new RegExp(
  `^(?:can|could|would|will)\\s+you\\s+(?:(?:please|kindly)\\s+)?(?:confirm|verify|share|provide|supply|specify|name|enter|give(?:\\s+(?:me|us))?|tell\\s+(?:me|us)|let\\s+(?:me|us)\\s+know|pick|choose|select|set|decide(?:\\s+on)?)\\s+(?:the\\s+|an?\\s+|our\\s+|your\\s+|${WH_WORDS}\\b)`,
  'i'
);

const FIRST_PERSON_INFO_REQUEST_RE = new RegExp(
  `^(?:may|can|could|might)\\s+(?:i|we)\\s+(?:(?:please|kindly)\\s+)?(?:know(?!\\s+(?:if|whether)\\b)|ask\\s+(?:(?:you\\s+)?(?:${WH_WORDS}\\b|for\\s+(?:the|an?|your|our)\\b)|(?:the|your|our|an?)\\s+(?:[a-z0-9_-]+\\s+){0,2}(?:${VALUE_SLOT_NOUN})(?:\\s+(?:for|of|to|on|in|during)\\b|[?.!]*$))|(?:get|have)\\s+(?:(?:the|an?|your|our)\\s+(?!(?:approval|confirmation|go-?ahead|permission|green\\s*light|sign-?off|ok(?:ay)?)(?:\\s+(?:to|for|on)\\b|[?.!]*$))|${WH_WORDS}\\b)|confirm\\s+(?:${WH_WORDS}\\b|(?:the|your|our|an?)\\s+(?:[a-z0-9_-]+\\s+){0,2}(?:${VALUE_SLOT_NOUN})(?:\\s+(?:for|of|to|on|in|during)\\b|[?.!]*$)))`,
  'i'
);

const SUPPLY_VERB_RE =
  /^(?:provide|supply|specify|share|enter|paste|fill\s+in|name|state|indicate|list|give(?:\s+(?:me|us))?|send\s+(?:me|us)|advise(?:\s+(?:me|us))?|(?:tell\s+(?:me|us)|let\s+(?:me|us)\s+know)(?!\s+(?:if|whether)\b))\b/i;

const NEED_VALUE_RE =
  /^(?:(?:i|we)\s+)?(?:still\s+|also\s+)?need\s+(?:to\s+know\b|(?:the|a|an|your|our)\s+(?!(?:approval|confirmation|go-?ahead|permission|green\s*light|sign-?off|ok(?:ay)?)(?:\s+(?:to|for|on|before|first|now)\b|[?.!]*$)))/i;

const UNSPECIFIED_ONE_OF_RE =
  /\b(?:approve|pick|choose|select|decide(?:\s+on)?|use|go\s+with|deploy|merge|ship|enable|run|send|apply|keep|adopt|take)\s+(?:one|either)\s+of\b/i;

// Never allow a bare "Approve" ("Approved. Please proceed.") when the ask only refers back to unshown defaults, options,
// or proposed steps from an earlier message/discussion or "above". Its own default stands on the card and can be taken,
// but never in one press.
const IMPLICIT_REFERENCE_APPROVAL_RE =
  /\b(?:approve|confirm|accept|take|use|follow|apply|go\s+with|proceed\s+with|sign\s+off\s+on)\s+(?:the\s+|all\s+(?:the\s+)?|both\s+(?:the\s+)?)?(?:(?:all|both|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)?(?:(?:stated|listed|recommended|proposed|earlier|previous|prior|remaining|other)\s+){0,2}(?:defaults?|options?|choices?|items?|steps?|proposals?|recommendations?|changes?|actions?|plans?)\s+(?:above|below|(?:from|in)\s+(?:(?:my|the|our)\s+(?:last|earlier|previous|prior)|(?:that|this))\s+(?:message|note|reply|update|thread|summary|comment|post)|(?:from|in)\s+the\s+(?:message|note|reply|update|comment|post|summary)(?:\s+above)?|(?:that\s+)?(?:i|we)\s+(?:discussed|proposed|outlined|listed|shared|sent|described|mentioned|suggested|recommended|wrote|posted|noted|stated)(?:\s+\w+){0,4})\b|\b(?:approve|confirm|accept|go\s+with|proceed\s+with)\s+(?:the\s+|all\s+(?:the\s+)?|both\s+(?:the\s+)?)?(?:(?:all|both|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)?(?:(?:stated|listed|recommended|proposed|earlier|previous|prior|remaining)\s+)*(?:defaults?|proposed\s+steps?|proposed\s+options?|recommended\s+options?)\s*[?.!]*$/i;

export function isImplicitReferenceApproval(ask: string): boolean {
  const normalized = ask.trim().replace(/^[\s>*#_`-]+/, '').replace(/\s+/g, ' ');
  return Boolean(normalized && IMPLICIT_REFERENCE_APPROVAL_RE.test(normalized));
}

// Concrete option selectors like "Choose the blue branch" or "Choose the first option" name a specific
// proposal that bare Approve can confirm, unlike open value slots ("Pick the font.", "Choose the currency.",
// "Choose the deployment country.", "Select the target branch.").
const CONCRETE_SELECTED_THE_PHRASE_RE =
  /^(?:choose|pick|select|decide(?:\s+on)?)\s+the\s+(?:blue|red|green|amber|yellow|orange|purple|black|white|gr[ae]y|dark|light|first|second|third|fourth|last|1st|2nd|3rd|left|right|top|bottom|smaller|larger|shorter|longer|faster|slower|cheaper|simpler|recommended|proposed|existing|previous|older|newer)\s+(?:branch|option|one|plan|variant|path|route|version|approach|colou?r|theme|design|layout|size)\s*[?.!]*$/i;

const SELECTION_VERB_RE = new RegExp(
  `^(?:(?:choose|pick|select|decide(?:\\s+on)?)\\s+(?:the\\s+|an?\\s+|one\\b|your\\b|our\\b|${WH_WORDS}\\b|(?:${SLOT_MODIFIER}\\s+)*${VALUE_SLOT_NOUN}\\b)|set\\s+(?:the\\s+|an?\\s+|your\\b|our\\b|${WH_WORDS}\\b)(?!.*\\s+(?:to|as|=)\\s+\\S))`,
  'i'
);

const CONFIRM_VALUE_RE = new RegExp(
  `^(?:confirm|verify)\\s+(?:the\\s+|your\\s+|our\\s+|a\\s+|an\\s+)(?:[a-z0-9_-]+\\s+){0,2}(?:${VALUE_SLOT_NOUN})(?:\\s+(?:for|of|to|on|in|during)\\b|[?.!]*$)`,
  'i'
);

const BARE_SLOT_QUESTION_RE = new RegExp(
  `^(?:the\\s+|your\\s+|our\\s+)?(?:${SLOT_MODIFIER}\\s+)*${VALUE_SLOT_NOUN}\\s*\\?$`,
  'i'
);

const YES_NO_OR_ACTION_ALLOWLIST_RE =
  /^(?:(?:may|can|could|should|shall|might)\s+(?:i|we)\b|(?:is\s+it|would\s+it\s+be|are\s+(?:we|you))\s+(?:ok(?:ay)?|alright|good|fine|safe|ready)\b|(?:ok(?:ay)?|alright|good|fine|safe|all\s+good)\s+(?:to\b|if\s+(?:i|we)\b)|(?:permission|ready)\s+(?:to\b|for\s+(?:me|us)\s+to\b)|(?:(?:i|we)\s+)?(?:still\s+|also\s+)?need(?:s)?\s+(?:your\s+|an?\s+|operator\s+)?(?:approval|permission|confirmation|go-?ahead|sign-?off|green\s*light|ok(?:ay)?)\b|(?:your\s+|operator\s+)?(?:approval|permission|confirmation|sign-?off|go-?ahead|green\s*light)\s+(?:needed|required|requested|to\b|for\b)|(?:waiting\s+(?:for|on)|awaiting|requesting)\s+(?:your\s+|operator\s+)?(?:approval|permission|confirmation|go-?ahead|sign-?off|green\s*light)\b|(?:do\s+you|would\s+you|will\s+you)\s+(?:approve|allow|authorize|agree|want\s+(?:me|us)\s+to|like\s+(?:me|us)\s+to|confirm\b)|(?:want|like)\s+(?:me|us)\s+to\b|does\s+(?:this|that|it)\s+look\s+(?:ok(?:ay)?|good|right|fine)\b|(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:approve|allow|authorize|sign\s*off|confirm\b)|(?:(?:please|kindly)\s+)*(?:approve|allow|authorize|confirm)\b|(?:proceed|continue|merge|deploy|release|ship|publish|push|rebase|run|execute|start|enable|disable|delete|drop|remove|apply|migrate|restart|rollback|cancel|close|reopen|keep|use|go\s+with|choose|pick|select)\b)/i;

const CONDITIONAL_BRIDGE_PREFIX_RE =
  /^(?:(?:if\s+(?:so|yes|approved|confirmed|needed|necessary|possible|ready|applicable|that\s+(?:works|helps|sounds\s+good|is\s+ok(?:ay)?)|we\s+do|you\s+(?:agree|approve|confirm))|when\s+(?:ready|approved|confirmed|applicable)|once\s+(?:ready|approved|confirmed)|in\s+that\s+case)\s*,?\s*)+/i;

const EMBEDDED_PREP_WH_QUESTION_RE =
  /\b(?:against|using|to|in|into|onto|for|on|with|from|at|by|under|over|via|through|until)\s+(?:(?:which|what|whose)(?!\s+(?:i|we|you|he|she|it|they|this|that|these|those|there)\b)|who|whom|where|when)\b/i;

const EMBEDDED_INTERROGATIVE_WH_RE =
  /\b(?:(?:which|what|whose)\s+(?:[a-z0-9_-]+\s+){0,3}|(?:who|whom|where|when)\s+)(?:should|shall|can|could|would|will|do|does|did)\s+(?:i|we|you|it|they|this|that|the\b)|\b(?:run|execute|deploy|merge|ship|publish|push|rebase|use|target|update|delete|drop|remove|restart|rollback|enable|disable|migrate|apply|tag|notify|ping|email|send|review|approve|pick|choose|select|check|set|open|close|reopen|keep|edit|fix|test|build|schedule|assign|route|promote|scale|connect|grant)\s+(?:which|what|whose)\s+(?!(?:i|we|you|he|she|it|they|this|that|these|those|there)\b)[a-z0-9_-]+(?:\s+[a-z0-9_-]+){0,3}\s*\?$|\b(?:which|what|who|whom|whose|where|when)\s*\?$/i;

function isSingleClauseValueSeeking(clause: string): boolean {
  if (!clause) return false;
  const effective = clause.replace(CONDITIONAL_BRIDGE_PREFIX_RE, '').trim() || clause;
  if (
    /\sor\s(?!not\b)/i.test(effective) ||
    /\b(?:choose|pick|select|decide)\s+between\b/i.test(effective) ||
    UNSPECIFIED_ONE_OF_RE.test(effective) ||
    IMPLICIT_REFERENCE_APPROVAL_RE.test(effective)
  ) {
    return true;
  }
  if (
    /\?\s*$/.test(effective) &&
    (EMBEDDED_PREP_WH_QUESTION_RE.test(effective) || EMBEDDED_INTERROGATIVE_WH_RE.test(effective))
  ) {
    return true;
  }
  if (POLITE_VALUE_REQUEST_RE.test(effective)) return true;
  if (FIRST_PERSON_INFO_REQUEST_RE.test(effective)) return true;
  if (NEED_VALUE_RE.test(effective)) return true;
  if (BARE_SLOT_QUESTION_RE.test(effective)) return true;
  if (PREP_WH_PREFIX_RE.test(effective)) return true;
  const body = effective.replace(POLITE_REQUEST_PREFIX, '').trim();
  if (!body) return false;
  if (CONCRETE_SELECTED_THE_PHRASE_RE.test(body)) return false;
  return (
    WH_LEAD_IN_RE.test(body) ||
    PREP_WH_PREFIX_RE.test(body) ||
    SUPPLY_VERB_RE.test(body) ||
    SELECTION_VERB_RE.test(body) ||
    CONFIRM_VALUE_RE.test(body)
  );
}

function isExplicitValueSeeking(clause: string): boolean {
  if (isSingleClauseValueSeeking(clause)) return true;
  const subClauses = clause
    .split(/(?:\s*,\s*(?:and\s+|also\s+|plus\s+)?|\s+(?:and|plus)\s+|\s+[—–-]{1,2}\s+)/i)
    .map((s) =>
      s
        .replace(/^(?:also|plus|and|then)\b\s*,?\s*/i, '')
        .replace(CONDITIONAL_BRIDGE_PREFIX_RE, '')
        .trim()
    )
    .filter(Boolean);
  if (subClauses.length <= 1) return false;
  return subClauses.some((sub) => isSingleClauseValueSeeking(sub));
}

/** Approving a question cannot supply a missing value or pick between alternatives. */
export function requiresExplicitAnswer(ask: string): boolean {
  const normalized = ask.trim().replace(/^[\s>*#_`-]+/, '').replace(/\s+/g, ' ');
  if (!normalized) return false;
  const withoutYesNo = normalized.replace(/(?<![,? ])[,? ]+yes or no[?.!]*$/i, '').trim();
  const hasExplicitYesNo = withoutYesNo !== normalized;

  const sentences = withoutYesNo.split(/(?<=[.!?;])\s+/).filter(Boolean);
  const reply = requestedReply(normalized);
  const mainClauses = sentences.map((s, index) => {
    const trimmed = s.trim();
    const afterCondition = trimmed.replace(SUBORDINATE_CONDITION_PREFIX, '').trim();
    const clause = afterCondition || trimmed;
    // "Give me a yes" names permission. Keep checking the rest for another question.
    return index === 0 && reply === 'yes' ? clause.replace(/^give (?:me|us) /i, '') : clause;
  });

  if (mainClauses.some((clause) => isExplicitValueSeeking(clause))) return true;
  if (reply) return reply === 'words';
  if (hasExplicitYesNo) return false;

  // Allow bare Approve only when the ask reads as a yes/no permission or concrete authorization.
  return !mainClauses.some((clause) => YES_NO_OR_ACTION_ALLOWLIST_RE.test(clause));
}

/** A step put as a question: "Can you sign in?", "Have you signed in?", "Signed in to the portal?", "Sign in to AWS?". */
const POLITE_STEP = /^(?:(?:please|kindly)\s+)*(?:can|could|would|will)\s+you\b(?!\s+(?:like|want|prefer|rather)\b)/i;
const HAVE_YOU_STEP =
  /^(?:have\s+you\s+|did\s+you\s+|are\s+you\s+)?(?:signed[ -]?in|logged[ -]?in|re-?auth(?:ed|enticated)|granted|approved|completed|finished|filed)\b/i;
const IMPERATIVE_AUTH_STEP =
  /^(?:(?:please|kindly)\s+)*(?:sign[ -]?in|log[ -]?in|re-?auth(?:enticate)?|approve\s+(?:the\s+|this\s+|your\s+)?(?:[\w-]+\s+){0,3}(?:grant|sso|login|sign[ -]?in|auth|access)|grant\s+(?:the\s+|this\s+|me\s+|us\s+)?access|complete\s+(?:the\s+|this\s+)?(?:[\w-]+\s+){0,3}(?:grant|sso|oauth|login|sign[ -]?in|auth))\b/i;
const STEP_QUESTION = (sentence: string) =>
  POLITE_STEP.test(sentence) || HAVE_YOU_STEP.test(sentence) || IMPERATIVE_AUTH_STEP.test(sentence);
/** What a person can hand over as text. */
const HANDED_OVER = '(?:codes?|otp|pin|passcode|passwords?|keys?|tokens?|secrets?|credentials?|ids?|numbers?|address|links?|urls?)';
const WANTS_WORDS = [
  // Told or given to the agent, and not "tell me when you are in", "tell me if it works" or "give me access".
  /\b(?:tell|give|send|show|forward)\s+(?:me|us)\s+(?!(?:when|once|if|whether|after|that)\b|(?:[\w-]+\s+){0,3}(?:access(?!\s+(?:key|token|code))|permissions?|rights|role|invit\w+)\b)/i,
  /\blet\s+(?:me|us)\s+know\s+(?:which|what|who|where|how|the|your)\b/i,
  // Written into the conversation. A code to "enter here: https://…" or to "enter below" goes elsewhere.
  /\b(?:paste|type|share|enter|provide|send|post|reply)\b.{0,200}\b(?:here(?!\s*:)|in\s+(?:this|the)\s+(?:chat|thread|card|reply)\b)/i,
  /\b(?:paste|reply)\b.{0,200}\bbelow[.!]*$/i,
  // Something to hand over, and nobody else named who gets it.
  new RegExp(
    `^(?:paste|share|provide|supply|specify|send|reply\\s+with)\\s+(?:(?:the|your|an?|any|that|this|its)\\s+)?(?:(?!(?:the|your|an?)\\b)[\\w-]+\\s+){0,3}${HANDED_OVER}\\b(?!.*\\s(?:at|into|on|in|via|(?:to|with)(?!\\s+(?:me|us)\\b))\\s)`,
    'i'
  ),
  new RegExp(`^(?:(?:i|we)\\s+(?:still\\s+|also\\s+)?)?need\\s+(?:the|your|an?)\\s+(?:[\\w-]+\\s+){0,4}${HANDED_OVER}\\b`, 'i'),
];

/** A single word or phrase in quotes that the ask tells the person to say or reply after the step. */
const QUOTED_REPLY_RE = /\b(?:say|reply|respond|answer)(?:\s+with)?\s+(?:"([^"\n]{1,60})"|“([^”\n]{1,60})”)/gi;
const ANOTHER_QUOTED_CHOICE_RE = /^(?:\s+here)?\s*(?:,?\s*\bor\b|,|\/)\s*["“]/i;

/**
 * The single quoted word or phrase the ask tells the person to say or reply back (such as `reply "filed" here`
 * or `say "done"`). Null when the ask names none, or gives more than one choice (`reply "a" or "b"`).
 */
export function doneReplyWord(ask: string): string | null {
  let found: string | null = null;
  for (const match of ask.matchAll(QUOTED_REPLY_RE)) {
    if (found !== null) return null;
    const word = (match[1] ?? match[2] ?? '').trim();
    if (!word) return null;
    const after = ask.slice((match.index ?? 0) + match[0].length);
    if (ANOTHER_QUOTED_CHOICE_RE.test(after)) return null;
    found = word;
  }
  return found;
}

/** How a person stops what the agent would do by itself. */
const OBJECT = '(?:object|stop me|disagree|veto|say otherwise|tell me (?:not to|otherwise))';
/** The agent will act unless the person objects. */
const INTENT = "(?:i(?:'ll|'d|'m| will| would| am)|we(?:'ll| will|'re going to| are going to))";
export const OBJECTION = new RegExp([
  `\\b${INTENT}\\b.*\\bunless you ${OBJECT}\\b`,
  `^(?:(?:and|so|but|then) )*unless you ${OBJECT}\\b.*\\b${INTENT}\\b`,
].join('|'), 'u');

/** What "Done" sends to the agent for this ask, with `prefix` (`"1. "` on a card with several items, `""` on one). */
export function doneAnswerText(ask: string, prefix: string): string {
  const word = doneReplyWord(ask);
  if (word) {
    return word.replace(/\.+$/, '').toLowerCase() === 'done' ? `${prefix}Done.` : `${prefix}Done: "${word}"`;
  }
  return prefix ? `${prefix}Done.` : 'I did it.';
}

/**
 * Whether a step that only the person can do, such as a sign-in, ends with words for the agent: a code, a key or an
 * answer. "Done" says nothing then. False where the text leaves it open, or only names a single word to say/reply
 * back once done (which "Done" sends itself).
 */
export function stepAsksForWords(ask: string): boolean {
  const cleaned = doneReplyWord(ask) ? ask.replace(QUOTED_REPLY_RE, '') : ask;
  const sentences = cleaned.trim().replace(/^[\s>*#_`-]+/, '').replace(/\s+/g, ' ').split(/(?<=[.!?;])\s+/);
  return sentences.some((sentence) =>
    (sentence.endsWith('?') && !STEP_QUESTION(sentence)) ||
    sentence.split(/\s*,\s+(?:(?:and|then)\s+)*|\s+(?:and|then)\s+(?:then\s+)?/i)
      .some((part) => WANTS_WORDS.some((wanted) => wanted.test(part.replace(POLITE_REQUEST_PREFIX, '')))));
}

/** Time word or digit inside a leading time phrase such as "by 18:30," or "before 23 December, 12:00:". */
const HAS_TIME_WORD_RE =
  /\d|\b(?:today|tonight|tomorrow|noon|midnight|morning|afternoon|evening|night|eod|eow|asap|week|month|(?:mon|tues|wednes|thurs|fri|satur|sun)day|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;
const TIME_CHUNK = '(?:[^,.;:?!]|:(?=\\d))';
const LEADING_TIME_RE = new RegExp(
  `^(?:(?:by|before|after|until|till|on|at)\\s+(${TIME_CHUNK}{1,30}(?:,\\s*(?:\\d{1,2}:\\d{2}|(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tonight|tomorrow|morning|afternoon|evening|night)${TIME_CHUNK}{0,20})?)|(?:today|tonight|tomorrow|this\\s+(?:morning|afternoon|evening|week)|next\\s+(?:week|month|(?:mon|tues|wednes|thurs|fri|satur|sun)day)))[*_\`]*(?:\\s*[,;—–-]\\s*|:\\s+)`,
  'i'
);
/** A leading issue/task key ("ABC-12,", "ABC-12:", "[ABC-12]", "PR #12:"). */
const LEADING_TASK_KEY_RE =
  /^(?:\[[A-Za-z][A-Za-z0-9]{1,11}-\d+\]\s*(?:[,:;—–-]\s*)?|(?:[A-Za-z][A-Za-z0-9]{1,11}-\d+|(?:PR\s*)?#\d+)[*_`]*\s*[,:;—–-]\s*)/i;
const LEADING_PLEASE_RE = /^(?:(?:please|kindly)[,:\s]+)+/i;
const QUESTION_WORD_START_RE = new RegExp(`^${WH_WORDS}\\b`, 'i');
/** First-step verbs that only ask the person to say or choose something, not to do a task outside Dusk. */
const SAY_OR_CHOOSE_FIRST_STEP_RE = /^(?:say|reply|answer|tell|choose|pick|select|decide|name)\b/i;

function stripAskLeadIn(sentence: string): string {
  let rest = sentence.trim().replace(/^[\s>*#_`-]+/, '');
  for (let i = 0; i < 4; i++) {
    const before = rest;
    const timeMatch = rest.match(LEADING_TIME_RE);
    if (timeMatch && (!timeMatch[1] || HAS_TIME_WORD_RE.test(timeMatch[1]))) {
      rest = rest.slice(timeMatch[0].length);
    }
    rest = rest.replace(LEADING_TASK_KEY_RE, '').replace(LEADING_PLEASE_RE, '').trim();
    if (rest === before) break;
  }
  return rest;
}

// Match the thing requested, not a later mention of it after a step such as "file the request".
const COUNT = '(?:two|three|four|five|six|seven|eight|nine|ten|\\d+)';
const DESCRIPTION = new RegExp(
  `^(?:an?|another|the|your|our|one|${COUNT}) (?:(?:exact|new|next|short|full|final|other|preferred|travel|${COUNT}) ){0,2}`, 'i'
);
const REPLY_VALUE = /^(?:days?|dates?|times?|deadlines?|names?|(?:user )?ids?|(?:(?:phone|order) )?numbers?|email address(?:es)?|counts?|answers?|decisions?|repl(?:y|ies)|choices?|prices?|amounts?)(?=$|[.,?!;:]| (?:for|of|on|from|to|about|by|so|and|or|you)\b)/i;
// "The client" can receive a reply. "The client text" and "the owner's draft" can receive approval.
const DESTINATION_END = '(?=$|[.,?!;:]| (?:about|on|for|by|so|who|that|before|after|with|if|once|and|in|to|today|tomorrow)\\b)';
const RECIPIENT = new RegExp(
  '^(?:(?:the|my|our|your|both|all|a) (?:(?!about |of |to |for |on )\\w+ ){0,2})?' +
  '(?:him|her|them|(?:client|customer|team|colleague|bank|landlord|tenant|owner|manager|supplier|vendor|partner|lawyer|accountant|' +
  'insurer|contractor|developer|designer|investor|candidate|guest|school|office|staff)s?|boss(?:es)?|(?:agenc|famil)(?:y|ies))' +
  DESTINATION_END, 'i'
);
const REPLY_PLACE = new RegExp(
  '\\b(?:(?:on|in) (?:\\w+ ){0,2}(?:pull request|issue|ticket|slack|teams|whatsapp|linkedin|github|linear|gmail|notion|' +
  'form|portal|app|page|site|thread|document|sheet|calendar|survey|invitation)|by (?:email|mail|phone|text))' + DESTINATION_END, 'i'
);
const AGENT_QUESTION = new RegExp(
  '^(?:\\d+\\b|' + WH_WORDS + '\\b|(?:this|these|both|it|all ' + COUNT + ')[.!?]*$|' +
  '(?:(?:the|my|both|all|these|this|that) )?(?:\\w+ of the )?(?:\\w+ ){0,2}' +
  '(?:question|point|number|offer|option|item|row|decision|proposal|suggestion|list)s?\\b)', 'i'
);
const APPROVAL_CHOICE = new RegExp('^(?:(?:to|on|for) )?(?:which|what|when|where|who|how|(?:one|' + COUNT + ') of|either)\\b', 'i');

function namesRecipient(target: string): boolean {
  return /^\p{Lu}/u.test(target) || RECIPIENT.test(target);
}

const ELSEWHERE = /\b(?:in (?:the )?(?:\w+ )?(?:app|portal|calendar)|on the phone)\b/i;
const REQUEST_YES = /^(?:confirm whether\b|(?:give (?:me|us) )?(?:a|one|the|your) (?:yes|go(?:-ahead)?|ok)(?=$|[.,?!;:]| (?:to|for|on|or|and|plus|also|then)\b))/i;
const CONFIRM_QUESTION = new RegExp(`^confirm ${WH_WORDS}\\b`, 'i');

function firstRequest(sentence: string): string {
  const first = stripAskLeadIn(sentence);
  const afterCondition = first.replace(SUBORDINATE_CONDITION_PREFIX, '').trim() || first;
  return afterCondition.replace(POLITE_REQUEST_PREFIX, '').trim();
}

/** The kind of reply the first request names. Leave uncertain cases to the existing step and approval rules. */
export function requestedReply(ask: string): 'yes' | 'words' | null {
  const normalized = ask.trim().replace(/\s+/g, ' ');
  return replyFor(firstRequest(normalized.split(/(?<=[.!?;]) /, 1)[0]), normalized);
}

function asksForMore(ask: string): boolean {
  return ask.split(/, *|[.!?;] | (?:and|plus|also|then) /i).slice(1).some((part) => {
    const next = part.replace(/^(?:(?:and|plus|also|then) )+/i, '');
    return /^(?:which|what|when|where|who|how|whether|tell me|say|let (?:us|me) know)\b/i.test(next)
      || REPLY_VALUE.test(next.replace(DESCRIPTION, '')) || /^(?:the |a |your )?budget\b/i.test(next);
  });
}

function replyFor(body: string, ask: string): 'yes' | 'words' | null {
  const anotherStep = /, then (?!i\b|we\b)/i.test(body);
  const permission = body.match(REQUEST_YES);
  if (permission) {
    const rest = body.slice(permission[0].length).trim();
    // "OK to Dana" is a step. "OK to the text, so I can send it to Dana" is permission.
    const first = rest.split(/,| (?:and|plus|also|then|so) /i, 1)[0];
    const target = first.match(/^to (.+)/i);
    if ((target && namesRecipient(target[1])) || ELSEWHERE.test(first)) return null;
    if (APPROVAL_CHOICE.test(rest) || /\bor\b/i.test(rest)) return 'words';
    if (asksForMore(ask)) return 'words';
    return anotherStep ? null : 'yes';
  }
  if (anotherStep) return null;
  if (/^confirm /i.test(body)) {
    if (ELSEWHERE.test(body)) return null;
    const choice = /^confirm (?:option )?[\w:.-]+(?: [ap]m)? or /i.test(body) || /\bor (?:say|tell me|reply)\b/i.test(body);
    return choice || CONFIRM_QUESTION.test(body) ? 'words' : null;
  }
  if (/^let (?:me|us) know (?:which|what|who|where|how)\b/i.test(body)) return 'words';
  const time = /^(?:set |suggest |propose |fix (?=a ))/i;
  const request = body.replace(time, '').replace(/^(?:(?:give|send|tell) (?:me|us)|let (?:me|us) know) /i, '');
  const value = request.replace(DESCRIPTION, '');
  if (value === request) return null;
  if (time.test(body)) {
    if (/\b(?:with|in|on|to|at|through|via|using)\b/i.test(value)) return null;
    return /^(?:days?|dates?|times?|deadlines?)(?=$|[.,?!;:]| (?:for|of)\b)/i.test(value) ? 'words' : null;
  }
  if (/^(?:answers?|repl(?:y|ies))\b/i.test(value)) {
    const first = value.split(/,| so /i, 1)[0];
    if (REPLY_PLACE.test(first)) return null;
    const to = first.match(/\bto (.+)/i);
    if (to) return AGENT_QUESTION.test(to[1]) ? 'words' : null;
    const recipient = first.match(/\bfor (.+)/i);
    return recipient && namesRecipient(recipient[1]) ? null : 'words';
  }
  if (/^(?:names?|(?:(?:phone|order) )?numbers?|(?:user )?ids?|dates?) on\b/i.test(value)) return null;
  return REPLY_VALUE.test(value) ? 'words' : null;
}

/**
 * Whether an ask should NOT offer "Done": a question ending with "?" (other than a polite order like
 * "Can you send ...?" or a step check like "Signed in to the portal?"), an ask starting with a question word,
 * an ask whose first step is only to say or choose something (say, reply, answer, tell, choose, pick, select,
 * decide, name), or an implicit reference approval pointing at unshown earlier defaults.
 */
export function isPlainQuestion(ask: string): boolean {
  const normalized = ask.trim().replace(/^[\s>*#_`-]+/, '').replace(/\s+/g, ' ');
  if (!normalized) return false;
  if (IMPLICIT_REFERENCE_APPROVAL_RE.test(normalized)) return true;
  const sentences = normalized.split(/(?<=[.!?;])\s+/).filter(Boolean);
  for (const sentence of sentences) {
    if (!sentence.endsWith('?') || /https?:\/\/\S*\?$/.test(sentence)) continue;
    const lead = stripAskLeadIn(sentence);
    if (HAVE_YOU_STEP.test(lead) || IMPERATIVE_AUTH_STEP.test(lead)) continue;
    if (POLITE_STEP.test(lead)) {
      const politeBody = lead.replace(POLITE_REQUEST_PREFIX, '').trim();
      if (!politeBody || QUESTION_WORD_START_RE.test(politeBody) || SAY_OR_CHOOSE_FIRST_STEP_RE.test(politeBody)) {
        return true;
      }
      continue;
    }
    return true;
  }
  const body = firstRequest(sentences[0] ?? normalized);
  if (!body) return false;
  return QUESTION_WORD_START_RE.test(body) || PREP_WH_PREFIX_RE.test(body) ||
    SAY_OR_CHOOSE_FIRST_STEP_RE.test(body) || replyFor(body, normalized) !== null;
}
