import type { EnvironmentSource } from '@dusk/shared/types';
import type { InboxCard } from '../types.js';

/**
 * Where the card of a paired link came from, as its row keeps it in `metadata.environment`. What
 * changes with the connection, such as the route in use, is added when the card is shown.
 */
export type LinkedSource = Pick<EnvironmentSource, 'environmentId' | 'environmentName' | 'environmentKind' | 'request' | 'runId' | 'textHash'>
  & { threadId: string; askId: string; askAt?: string };

/** Where a card that a paired link keeps came from. Null for every other card, the history reader's too. */
export function linkedSource(card: Pick<InboxCard, 'metadata'>): LinkedSource | null {
  const source = card.metadata.environment as Partial<EnvironmentSource> | undefined;
  return source?.threadId && source.askId ? (source as LinkedSource) : null;
}

/** How a card was when its thread closed it, so it can come back the same way. */
export interface BeforeClosing {
  note: string;
  status: 'open' | 'snoozed';
  snoozedUntil: string | null;
  /** The message that answered its ask, as far as T3 shows it. */
  by?: string | null;
}

/** How a card was before its thread closed it, or null when a person closed it, before or since. */
export function closedByThread(card: Pick<InboxCard, 'status' | 'resolutionNote' | 'metadata'>): BeforeClosing | null {
  const before = card.metadata.closedByThread as BeforeClosing | undefined;
  return before && card.status === 'done' && card.resolutionNote === before.note ? before : null;
}
