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
export function aboutNow({ index, expectedQuote, expectedAsk }: DecisionSelection, items: InboxCard['items']): number[] {
  const seen = plain(expectedQuote ?? expectedAsk);
  const asks = items.map(({ ask, reading }) => plain(reading?.quote ?? ask));
  if (!seen.trim() || asks[index] === seen) return [index];
  const about = asks.flatMap((ask, at) => (ask.trim() && (seen.includes(ask) || ask.includes(seen)) ? [at] : []));
  return about.length > 0 ? about : [index];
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
  return {
    description: `Your earlier words were not sent: “${short.length > 80 ? `${short.slice(0, 79)}…` : short}”`,
    duration: LONG_MS,
    action: {
      label: 'Copy',
      onAction: () => void copyText(words).then((worked) => (worked ? cardToast.success('Copied', card) : cardToast.error('Copy failed', card))),
    },
  };
}
