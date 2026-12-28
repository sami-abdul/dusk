import type { Ending } from './closed-reason';
import { isUnstored, readShared, share, sharedUnder } from './every-window';

/**
 * How closed cards ended that hold something unsent. The page keeps the newest closed cards alone, and what had left
 * "Not sent" with its card would come back there once that card is no longer among them.
 */

export type Over = Exclude<Ending, 'put_away'>;
interface Kept { over: Over; closedAt: number }

const PREFIX = 'ci.over.';
/** What was typed for a card goes this long after it closed. Dusk deletes most closed cards after about as long. */
const KEPT_MS = 30 * 86_400_000;

function parse(text: string | null): Kept | null {
  try {
    const kept = JSON.parse(text ?? 'null') as Partial<Kept> | null;
    return kept && (kept.over === 'at_source' || kept.over === 'in_conversation') && typeof kept.closedAt === 'number' ? (kept as Kept) : null;
  } catch {
    return null;
  }
}

/** How a card ended, as far as this browser saw it. Null for one that waits, that was put away, or that nobody saw end. */
export const overAs = (cardId: string): Over | null => parse(readShared(PREFIX + cardId))?.over ?? null;

/** Keeps how a card ended, or forgets it. Without the time that it closed at, the first look at it counts. */
export function noteOver(cardId: string, over: Over | null, closedAt?: number): void {
  const kept = parse(readShared(PREFIX + cardId));
  if ((kept?.over ?? null) === over && (!kept || closedAt === undefined || kept.closedAt === closedAt)) return;
  share(PREFIX + cardId, over && JSON.stringify({ over, closedAt: closedAt ?? Date.now() } satisfies Kept));
  // Where the browser has no room for it, it goes, because what only the page has would keep a new version from loading.
  if (isUnstored(PREFIX + cardId)) share(PREFIX + cardId, null);
}

/** The cards that the browser keeps an end of, also those that hold nothing any more. */
export const notedOver = (): string[] => [...sharedUnder(PREFIX).keys()];

/** The cards that closed so long ago that what was typed for them can go, unless the page has them still. */
export const longOver = (nowMs: number): { id: string; over: Over }[] =>
  [...sharedUnder(PREFIX)].flatMap(([id, text]) => {
    const kept = parse(text);
    return kept && nowMs - kept.closedAt > KEPT_MS ? [{ id, over: kept.over }] : [];
  });
