import { readPlainAsk } from './plain-ask.js';

const EDGE = /^[\s([{"'“”‘’«»*_`¿¡]+|[\s.,;:!?…)\]}"'“”‘’«»*_`]+$/gu;
/** The words as they stand: "C#", "-5", "/tmp/a" and "v1.5" keep their signs. */
const wordsIn = (text: string) => text.normalize('NFKC').replace(/’/g, "'").toLowerCase().split(/\s+/).map((word) => word.replace(EDGE, ''))
  .filter((word) => word && !/^[-–\u2014]+$/.test(word));
const alike = (a: string, b: string) => wordsIn(a).join(' ') === wordsIn(b).join(' ');

/** The words that such a lead-in is made of. One more, as in "Still open for the header:", and it is about something. */
const LEAD = new Set(('a ahead also am an and answer approval are as asked before blocked call choice decide decision earlier for from go go-ahead i i\'m input is just know me more my need needed needs of ok on once '
  + 'one open outstanding pending point points question questions remaining remains reminder repeat repeating reply response same side still the these thing things this three to two unanswered undecided up waiting we '
  + 'what what\'s with word yes you your again').split(' '));
const SAYS_SO = /\b(?:still|again|reminder|unanswered|remains|repeat|repeating|once more|same question|(?:as|from|asked) (?:before|earlier))\b/;

/** A label like “Waiting on you:” introduces a question, but only a reminder says it is a repeat. */
function leadIn(text: string) {
  const words = wordsIn(text);
  const label = words.length > 0 && words.length <= 10 && words.every((word) => LEAD.has(word));
  return { label, again: label && SAYS_SO.test(words.join(' ')) };
}

function apart(question: string) {
  const lead = /^(.{1,80}?)(:|,|\s[–\u2014-])[*_]*(?:\s+|$)/u.exec(question);
  if (lead) {
    const { label, again } = leadIn(lead[1]);
    if (again || (lead[2] === ':' && label)) return { words: question.slice(lead[0].length), again };
  }
  return { words: question, again: false };
}

/** Read the original messages. On older cards the short question and the sentence above it are one line. */
export function repeatsPlain(newer: { body: string }, older: { body: string }): boolean {
  const a = readPlainAsk(newer.body);
  const b = readPlainAsk(older.body);
  if (!a || !b || /…\s*$/.test(a.ask) || /…\s*$/.test(b.ask)) return false;
  const { words, again } = apart(a.question);
  if ((!words && !a.choices) || !alike(words, apart(b.question).words) || (a.choices && !alike(a.choices, b.choices))) return false;
  return again || leadIn(a.above).again || alike(newer.body, older.body);
}
