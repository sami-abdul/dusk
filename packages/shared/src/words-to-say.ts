import { movesAway } from './moves.js';

/**
 * The words that an ask wants to hear, as the rules find them: "fix it" in 'Say "fix it" to have the repair built.' A word in
 * quotation marks is often the name of a button, a page or what somebody else said, so all that is not surely asked for is left out.
 */
export interface WordToSay {
  label: string;
  /** What goes to the agent, letter by letter. */
  says: string;
  /** What the agent does then, in its own words: "to have the repair built", or '' where it does not say. */
  does: string;
  /** The ask goes on behind the sentence with the word, so `does` is not all that there is to know. */
  more?: true;
  /** The agent marks it as the one that it recommends. */
  recommended?: true;
}

const IN_QUOTES = /"([^"\n]+)"|[\u201c\u201e]([^\u201c-\u201e\n]+)[\u201c\u201d]|\u00ab([^\u00ab\u00bb\n]+)\u00bb|(?<![\p{L}\p{N}])['\u2018]([^'\u2018\u2019\n]+)['\u2019](?![\p{L}\p{N}])/gu;
/** "say", "just reply with" and the like, right before the word. "The label should say" and "he said" are none. */
const ASKS_TO_SAY = /(?:^|[.!?;:,(\u2013\u2014-]\s*|\b(?:and|then|or|please|just|simply|you can|you could|you may)\s+)(?:(?:say|reply|respond|tell me)(?:\s+(?:here|back|just|either))*(?:\s+with)?|answer\s+with)(?:\s+either)?\s*:?\s*$/i;
/** The same with "answer", which can also mean the question of that name: 'Answer "Opening hours" first'. */
const ASKS_TO_ANSWER = /(?:^|[.!?;:,(]\s*|\b(?:and|then|please|just)\s+)answer\s+$/i;
const ANOTHER = /(?:^\s*|[\s,;/)])(?:or|\/)\s*(?:(?:say|reply|respond|answer)\s+)?(?:with\s+)?$|[,;]\s*$/i;
/** Somebody else is quoted, or the agent says what is not to be said. */
const NOT_ITS_OWN = /\b(?:asks?|asked|says?|said|writes?|wrote|told|tells|reads)\b[^.!?]*[:,]\s*$|\b(?:not|never|don['\u2019]t|cannot|can['\u2019]t|without)\b[^,.;:]*$/i;
/** How an agent marks what it recommends. */
export const RECOMMENDED = /\((?:strongly )?recommended\)/i;
/** What can stand behind a word that is an answer. "Once you are signed in" makes it the word for a step, and behind one for somebody else stands "to Robin", "to the client" or "on the door". */
const GOES_ON = [
  /^\s*(?:$|[.,;:!)/\u2013\u2014-])/, /^\s+(?:or|here|below|back)\b/, /^\s+in (?:this|the) (?:thread|chat|conversation)\b/,
  /^\s+(?:and|then|so|so that)\s+(?:I|I['\u2019]ll|we|it|the agent|that|this)\b/, /^\s+(?:if|unless)\b/, /^\s+(?:when|once|as soon as) you(?:['\u2019]d| would)? (?:want|like|wish)\b/,
  /^\s+(?:when|whenever|once|as soon as) (?:you are |you['\u2019]re )?(?:ready|happy)(?=\s*(?:$|[.,;:!)]))/, /^\s+for\s+(?!\p{Lu})/u,
  /^\s+to\s+(?!(?:the|an?|any|all|every\w*|some\w*|any\w*|whoever|her|him|them|his|their|your|my|our|me|us|people|customers?|clients?|support)\b)\p{Ll}/u,
];
/** What leads over to the next word: "or", "and say", "or reply with". */
const LEADS_ON = /[\s,;]*(?:\b(?:and|or|then)\b[\s,;]*)?(?:\b(?:please|just|simply|you can|you could|you may)\s+)?(?:\b(?:say|reply|respond|answer|tell me)\b(?:\s+with)?)?\s*:?\s*$/i;
const isWord = (word: string): boolean =>
  word.length <= 40 && word.split(/\s+/).length <= 6 && /[\p{L}\p{N}]/u.test(word) && !/[?<>[\]{}|_=\u2026]|\.\.|:$/.test(word) &&
  !/^not now\b/i.test(word) && !movesAway(word);

/** Words before it that are no step of the person: a question, how things are, or for which case the word is. */
const NO_STEP = /\?$|^(?:the|an?|this|that|these|those|it|they|there|here|i|we|my|our|both|all|every\w*|nothing|nobody|no|one|two|three|if|when|once|to|for|in|as|so|otherwise|unless|or|and|then|please|just|simply|you (?:can|could|may))\b(?!.*\b(?:you (?:to|need|have|must|should))\b)|^\d/i;

/** With a capital, as on every other button. "iPhone" and "npm-safe" stay as they are. */
export const asLabel = (words: string): string => (/^\p{Ll}+(?![\p{L}\p{N}-])/u.test(words) ? words.charAt(0).toUpperCase() + words.slice(1) : words);

/** The sentence itself tells the person to approve what the agent recommends. A question, "the recommendation of the auditor" and "they accepted it" do not. */
const APPROVES_IT = /^(?:please )?(?:approve|accept|confirm|take|follow|go with) (?:the|my|this) recommendation(?:\s*[.,!]|\s*$|\s+or\b)(?!.*\?$)/i;

/** Up to four answers, or none where one of the choices is not surely a word to say: the others would look like all of them. */
export function wordsToSay(ask: string): WordToSay[] {
  const sentences = ask.replace(/[*`]/g, '').split(/(?<=[.!?]["\u201d'\u2019]?)\s+|\n+/).map((one) => one.trim()).filter(Boolean);
  const found: WordToSay[] = [];
  let before = '';
  let more = false;
  for (const sentence of sentences) {
    const quotes = [...sentence.matchAll(IN_QUOTES)].map((match) => ({ word: match.slice(1).find((one) => one !== undefined)!.trim().replace(/[.,!]+$/, ''), start: match.index, end: match.index + match[0].length }));
    let last = 0;
    for (const [place, { word, start, end }] of quotes.entries()) {
      const isFirst = last === 0;
      const lead = sentence.slice(last, start);
      const asks = ASKS_TO_SAY.exec(lead) ?? (/^\p{Ll}|^(?:yes|no|ok|go)\b/iu.test(word) ? ASKS_TO_ANSWER.exec(lead) : null);
      if (isFirst ? !asks : !asks && !ANOTHER.test(lead)) {
        if (!isFirst) return [];
        continue;
      }
      if (isFirst) {
        const upTo = lead.slice(0, asks!.index).trim();
        if (NOT_ITS_OWN.test(lead.slice(0, asks!.index + (/^[.!?;:,(\u2013\u2014-]/.exec(asks![0])?.[0].length ?? 0))) || [before, upTo].some((words) => words && !NO_STEP.test(words))) return [];
      }
      const rest = sentence.slice(end);
      const mark = /^\s*\([^)]*\)/.exec(rest)?.[0] ?? '';
      if (!isWord(word) || !GOES_ON.some((one) => one.test(RECOMMENDED.test(mark) ? rest.slice(mark.length) : rest))) return [];
      const next = quotes[place + 1]?.start;
      const does = next === undefined ? sentence.slice(end) : sentence.slice(end, next).replace(LEADS_ON, '');
      if (!found.some(({ says }) => says.toLowerCase() === word.toLowerCase())) {
        found.push({ label: asLabel(word), says: word, does: does.replace(RECOMMENDED, '').trim(), ...(RECOMMENDED.test(does) && { recommended: true as const }) });
      }
      last = end;
    }
    more ||= last === 0 && found.length > 0;
    before = found.length ? '' : sentence;
  }
  if (found.length > 4) return [];
  // Of two that it recommends nobody knows which one.
  if (found.filter(({ recommended }) => recommended).length > 1) for (const one of found) delete one.recommended;
  if (more) for (const one of found) one.more = true;
  return found.length || !sentences.some((one) => APPROVES_IT.test(one)) ? found : [{ label: 'Yes', says: 'Yes, as you recommend.', does: '', recommended: true }];
}
