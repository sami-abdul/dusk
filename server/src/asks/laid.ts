import { hashDecisionItem } from '@dusk/shared/decisions';
import { PLAIN_ANSWERS, type AskItem, type AskReading, type InboxCard, type NeedsOperatorItem } from '@dusk/shared/types';
import { loose, plainWords } from './words.js';

/** What a plan says of an item in place of the words that the rules found. */
export type ReadWords = Pick<NeedsOperatorItem, 'ask' | 'context' | 'defaultAction' | 'hasDefault' | 'reversible'>;

/** An item that only a plan found, in the words of the agent, as the rules have theirs. */
export type FoundItem = NeedsOperatorItem & { mark: string; after: number; reading: AskItem };

/**
 * `metadata.askReading`: what the picked plan read of a card. It lies beside the items that the rules found, and these stay as they
 * were filed: every reader of T3 knows its card by them, and an answer is kept by them.
 */
export interface LaidReading extends Pick<AskReading, 'id' | 'title' | 'by' | 'at'> {
  askMessageId: string | null;
  /** By the index of the item of the rules that it was read of. */
  items: Record<string, { itemHash: string; words: ReadWords; reading: AskItem }>;
  /** The items behind those. */
  more: { item: FoundItem; words: ReadWords }[];
}

type WithItems = Pick<InboxCard, 'items'> & Partial<Pick<InboxCard, 'askMessageId' | 'metadata'>>;

/** What was read of the ask that a card shows. */
export function laidOn({ askMessageId, metadata }: Partial<Pick<InboxCard, 'askMessageId' | 'metadata'>>): LaidReading | undefined {
  const laid = metadata?.askReading as LaidReading | undefined;
  return laid && laid.askMessageId === (askMessageId ?? null) ? laid : undefined;
}

/**
 * All items of a card, by whose places its answers are kept: those of the rules, and behind them those that only a plan found. Each
 * has the words of the agent, and what was read of it. A card that goes to the page has them all already.
 */
export function allItems(card: WithItems): NeedsOperatorItem[] {
  const laid = laidOn(card);
  if (!laid || card.items.some(({ after }) => after !== undefined)) return card.items;
  const own = card.items.map((item, index) => {
    const { itemHash, reading } = laid.items[index] ?? {};
    return itemHash === hashDecisionItem(item) ? { ...item, reading } : item;
  });
  return [...own, ...laid.more.map(({ item }) => item)];
}

/** The asks of a card by its own items. One without any asks what its summary says. */
export function asksOf(card: Pick<InboxCard, 'items' | 'summary' | 'recommendedDefault'> & Partial<Pick<InboxCard, 'dueAt' | 'defaultDeadlinePkt'>>): NeedsOperatorItem[] {
  if (card.items.length) return card.items;
  const action = card.recommendedDefault ?? '';
  return [{ ask: card.summary, defaultAction: action, hasDefault: Boolean(action), reversible: false, deadlinePkt: card.defaultDeadlinePkt ?? null, deadlineAt: card.dueAt ?? null }];
}

/** What a button says for a plain yes or no. No message has to hold it. */
export const PLAIN = new Set<string>(Object.values(PLAIN_ANSWERS));
/** The words of the agent in an item. What it does by itself is in the item of the rules too, where they found one. */
const agentsWords = ({ reading, after }: Pick<NeedsOperatorItem, 'reading' | 'after'>): string[] => [
  reading!.quote, ...reading!.answers.flatMap(({ says, sent }) => (sent || PLAIN.has(says) ? [] : [says])),
  ...(after === undefined ? [] : reading!.default?.does.split(' ... ') ?? []),
];

/** Tells whether a message still says what was read of an item. An agent can change its message, and two readers of T3 can have it in two shapes. */
export function whatSays(message: string): (item: Pick<NeedsOperatorItem, 'reading' | 'after'>) => boolean {
  let said: string | undefined;
  return (item) => {
    said ??= loose(plainWords(message)).text;
    return agentsWords(item).every((words) => said!.includes(loose(words.replace(/\.{3}$/, '')).text));
  };
}
