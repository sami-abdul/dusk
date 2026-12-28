import type { DecisionSelection } from './api';
import { cardToast, type CardToastLinkData } from './cardToast';
import { copyText } from './copy-text';
import type { InboxCard } from './types';

/** What a message that was not sent holds beside a newer one for the same questions. */

const plain = (words = ''): string => ` ${words.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/**
 * The questions of the card that an answer is about by now. A plan can have cut the agent's message another way since it was
 * given, and then these are the questions that lie within its words, or that its words lie within.
 */
export function aboutNow({ index, expectedQuote, expectedPlace, expectedAsk }: DecisionSelection, items: InboxCard['items']): number[] {
  const seen = plain(expectedQuote ?? expectedAsk);
  const asks = items.map(({ ask, reading }) => plain(reading?.quote ?? ask));
  const isIt = (at: number) => asks[at] === seen && items[at].reading?.place === expectedPlace;
  if (!seen.trim() || isIt(index)) return [index];
  // The same words can stand at several places, and then the place tells the question.
  const moved = expectedPlace ? asks.findIndex((_, at) => isIt(at)) : -1;
  if (moved >= 0) return [moved];
  const isElsewhere = (at: number) => Boolean(expectedPlace) && asks[at] === seen && Boolean(items[at].reading?.place);
  const about = asks.flatMap((ask, at) => (ask.trim() && (seen.includes(ask) || ask.includes(seen)) && !isElsewhere(at) ? [at] : []));
  return about.length > 0 || expectedPlace ? about : [index];
}

/** Wider than what the server takes for such a question: a password in a notice is worse than words that nobody can copy there. */
const NAMES_SECRET = /pass(?:word|phrase|code|key|wort)|kennwort|(?:keys?|codes?|tokens?|secrets?|credentials?|schl(?:ü|ue)ssel|daten)(?!\p{L})|(?<!\p{L})(?:passwd|pwd|pw|pass|2fa|mfa|otp|pins?|log[\s-]?ins?|sign[\s-]?ins?)(?!\p{L})/iu;
/** Stands in a notice for what was typed there. */
const LEFT_OUT = '[an answer about a password, a key or a code]';

/**
 * What the person typed in these answers, for a notice. A word of the agent that they pressed is none of it, and of a question about
 * a password, a key or a code it says only that there was an answer.
 */
export function typedIn(answers: readonly DecisionSelection[], items: InboxCard['items']): (string | undefined)[] {
  return answers.map((one) => {
    if (one.quoted) return undefined;
    const asked = [one.expectedQuote, one.expectedAsk, ...aboutNow(one, items).flatMap((at) => [items[at]?.ask, items[at]?.reading?.quote])];
    return one.overrideText && asked.some((words) => words && NAMES_SECRET.test(words)) ? LEFT_OUT : one.overrideText;
  });
}

/** Those of the older texts, oldest first, that none of the newer ones has. */
export function notIn(newer: readonly (string | undefined)[], older: readonly (string | undefined)[]): string | undefined {
  // Whole words only: a "No" is not in "Not now". What has no letters is compared as it stands.
  const has = (one: string, text: string) => (plain(text).trim() ? plain(one).includes(plain(text)) : one.includes(text));
  const left = older.flatMap((text) => (text?.trim() && !newer.some((one) => one && has(one, text.trim())) ? [text.trim()] : []));
  return [...new Set(left)].join('\n\n') || undefined;
}

/** Long enough to read the words and press Copy. */
const LONG_MS = 12_000;

/** What a notice says of earlier words that went nowhere, with a button that copies them. */
export function offersCopy(words: string, card: CardToastLinkData) {
  const short = words.replace(/\s+/g, ' ');
  const own = words.split('\n\n').filter((one) => one !== LEFT_OUT).join('\n\n');
  return {
    description: `Your earlier words were not sent: “${short.length > 80 ? `${short.slice(0, 79)}…` : short}”`,
    duration: LONG_MS,
    ...(own && { action: {
      label: 'Copy',
      onAction: () => void copyText(own).then((worked) => (worked ? cardToast.success('Copied', card) : cardToast.error('Copy failed', card))),
    } }),
  };
}
