import type { NeedsOperatorItem, QuietHoursConfig } from '@dusk/shared/types';
import { compareItemWhen, remainingItemsOf, rowsOfCard, whenCardNeeded, whenItemNeeded } from '@dusk/shared/when-needed';
import { isSignIn } from '../collectors/closing-card.js';
import { isQuietAt } from '../onboarding/quiet-hours.js';
import { momentOf, personTimeZone } from '../person-time.js';
import type { InboxCard } from '../types.js';
import { withAllAsks } from './decisions.js';

/** When a day alone alerts, on the person's clock. */
const DAY_BEGINS = '09:00';
/** What has to be done before this hour alerts on the evening before. In the morning the person could hear of it too late. */
const EARLY_UNTIL = '10:00';
const EVENING = '18:00';
const DAY_MS = 86_400_000;
/** An alert that comes later than this before a deadline is too late. */
const NOTICE_MS = 3_600_000;

/** For when a card asks something, and what its alert makes of that. */
export interface AskDay {
  /** The day, such as "2026-12-29", or the moment from which on the person is needed. Each alerts once. */
  names: string;
  /** When that alert goes out, in milliseconds. */
  alertsAt: number;
  /** The day is not here yet. */
  isLater: boolean;
  /** The alert is still to come, so the ask alerts then and not before. */
  waits: boolean;
  /** The quiet hours would hold that alert until the deadline is near. So the ask alerts as it comes. */
  isLate: boolean;
}

/** Whether the agent of a card did not stop for it: it goes on, or is done. */
export const goesOn = ({ metadata }: Pick<InboxCard, 'metadata'>): boolean => metadata?.closingState === 'RUNNING' || metadata?.closingState === 'DONE';

/**
 * A card as the alert on its day goes by it, with all that it asks. What an agent asks while it goes on or when it is done is silent as it comes, so there
 * only what names a day counts, the first of it first, and the sign-in that an agent waits for beside its work.
 */
export function askedForItsDay(filed: InboxCard, now: number): InboxCard {
  const card = withAllAsks(filed);
  if (!goesOn(card)) return card;
  const dayOf = (item: NeedsOperatorItem) => {
    const when = whenItemNeeded(item, now, personTimeZone() ?? undefined);
    return when?.isNow ? null : when;
  };
  const left = remainingItemsOf(card);
  const dated = left.flatMap((item) => {
    const when = dayOf(item);
    return when ? [{ item, when }] : [];
  });
  if (!dated.length) return card;
  const waitsNow = card.metadata.closingState === 'RUNNING' ? left.filter((item) => !dayOf(item) && isSignIn(item)) : [];
  const { answeredDecisions: _answered, ...metadata } = card.metadata;
  return { ...card, metadata, items: [...dated.sort((a, b) => compareItemWhen(a.when, b.when)).map(({ item }) => item), ...waitsNow] };
}

/** What a card asks for each day, when that is several, as a card with those questions alone. The list shows each of them under its day. */
export function askedByDay(filed: InboxCard, now: number): InboxCard[] {
  const card = withAllAsks(filed);
  const rows = rowsOfCard(card, now, personTimeZone() ?? undefined);
  if (rows.length < 2) return [];
  // The questions of a row stand at other places than on the card, and what only a plan found is among them already.
  const { answeredDecisions: _answered, askReading: _reading, ...metadata } = card.metadata;
  // The date of the card as a whole is that of its first question, so a row without a day must not take it for its own.
  return rows.map((row) => ({ ...card, metadata, dueAt: null, defaultDeadlinePkt: null, items: remainingItemsOf(row) }));
}

/** Null for a card that names no day, or that asks for now. */
export function askDay(card: InboxCard, now: number, quietHours: QuietHoursConfig): AskDay | null {
  const { heading, item, asksNow } = whenCardNeeded(askedForItsDay(card, now), now, personTimeZone() ?? undefined);
  if (!item || item.isNow) return null;
  const { atMs, day, is } = item;
  if (is === 'from' && atMs !== null) {
    const isLater = atMs > now && !asksNow;
    return { names: new Date(atMs).toISOString(), alertsAt: atMs, isLater, waits: isLater, isLate: false };
  }
  const clock = (time: string, days = 0) => momentOf(Date.parse(`${day.iso}T${time}:00Z`) + days * DAY_MS);
  const isLater = heading.standing === 'later';
  const morning = clock(DAY_BEGINS);
  if (atMs === null) return { names: day.iso, alertsAt: morning, isLater, waits: isLater, isLate: false };
  const lastCall = atMs - NOTICE_MS;
  const isHeld = (time: number) => card.priority !== 'urgent' && isQuietAt(quietHours, new Date(time));
  const isEarly = atMs < clock(EARLY_UNTIL) || (isHeld(morning) && isHeld(lastCall));
  const alertsAt = isEarly ? clock(EVENING, -1) : morning;
  const isLate = isHeld(alertsAt) && isHeld(lastCall);
  return { names: day.iso, alertsAt, isLater, waits: isLater && alertsAt > now && !isLate, isLate };
}
