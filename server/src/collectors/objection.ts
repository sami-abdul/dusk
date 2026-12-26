import { partsOf, plain, readPlainAsk, REPORTED, sentencesOf, type PlainAsk } from './plain-ask.js';

// "If I hear nothing" can address the person. "If I hear nothing from the vendor" cannot.
const SILENCE = String.raw`\b(?:unless (?:i|we) hear (?:otherwise|back|from you)|if (?:`
  + String.raw`(?:i|we) (?:hear nothing|(?:don't|do not) hear (?:otherwise|back|from you))|`
  + String.raw`(?:(?:i|we) (?:get|receive) |there(?: is|'s) )?no (?:answer|reply)))\b`;
const OTHER_SOURCE = String.raw`[^,;.!?]*?\bfrom (?!you\b)`;

/** The person stops the agent from acting by itself: "unless you object", "unless I hear otherwise", "if nobody objects". */
const OBJECTION_CLAUSE =
  "(?:\\bunless (?:you(?:'d| would| do)? (?:object\\b|stop (?:me|us)\\b|tell (?:me|us) (?:not to|otherwise)\\b|say (?:not to|otherwise|no)\\b|prefer otherwise\\b|want (?:otherwise|(?:me|us) to (?:stop|hold|wait))\\b|veto\\b|have (?:an? |any )?objections?\\b|mind\\b|disagree\\b)|(?:someone|somebody|anyone|anybody) (?:objects?|stops? (?:me|us)|vetoes?)\\b|there (?:is an? |are (?:any )?)?objections?\\b)" +
  "|\\bif (?:(?:nobody|no one) (?:objects?|stops? (?:me|us)|vetoes?|minds?)\\b|you (?:don't|do not) (?:object|stop (?:me|us)|tell (?:me|us) not to|say otherwise|veto|mind)\\b|there (?:is no|are no) objections?\\b))";
/** Positive future commitment by the agent ("I will ...", "I'll ...", "We are going to ..."), never "I won't" / "I will not". */
const WILL_ACT = /\b(?:i|we)(?:'ll| will|(?:'m| am|'re| are) going to| plan to| intend to) (?!not\b)/;
const HAS_OBJECTION = new RegExp(`${OBJECTION_CLAUSE}|${SILENCE}(?!${OTHER_SOURCE})`, 'i');

export function readObjection(text: string): PlainAsk | null {
  if (!/\b(?:unless|if)\b/i.test(text)) return null;
  const parts = partsOf(text);
  const invitations: string[] = [];
  const clock: string[] = [];
  let reported = false;
  for (const [at, part] of parts.entries()) {
    const sentences = sentencesOf(part, at);
    if (!reported) {
      clock.push(part.seen);
      for (const { words, raw } of sentences) {
        if (HAS_OBJECTION.test(words) && WILL_ACT.test(words) && !REPORTED.test(words)) invitations.push(raw);
      }
    }
    if (part.kind !== 'item') reported = REPORTED.test(`${sentences.at(-1)?.words ?? ''} `);
  }
  return invitations.length
    ? { ask: plain(invitations.join(' ')), offer: false, sure: true, objectionOnly: true, deadlineText: clock.join('\n') }
    : null;
}

/** An ordinary question keeps its own wording, certainty and place in the thread. */
export function readWithObjection(text: string): PlainAsk | null {
  const ordinary = readPlainAsk(text);
  if (ordinary && !ordinary.offer) return ordinary;
  return readObjection(text) ?? ordinary;
}
