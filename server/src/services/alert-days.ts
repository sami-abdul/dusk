import type { QuietHoursConfig } from '@dusk/shared/types';
import { whenCardNeeded } from '@dusk/shared/when-needed';
import { isQuietAt } from '../onboarding/quiet-hours.js';
import { momentOf, personTimeZone } from '../person-time.js';
import type { InboxCard } from '../types.js';

/** When a day alone alerts, on the person's clock. */
const DAY_BEGINS = '09:00';
/** So long before a deadline the person hears of it at the latest. */
const NOTICE_MS = 3_600_000;

/** For when a card asks something, and what its alert makes of that. */
export interface AskDay {
  /** The day, such as "2026-12-29", or the moment from which on the person is needed. Each alerts once. */
  names: string;
  /** When that alert goes out, in milliseconds. */
  alertsAt: number;
  /** It is still to come, so the ask alerts then and not before. */
  waits: boolean;
  /** The quiet hours would hold that alert until the deadline is near. So the ask alerts as it comes. */
  isLate: boolean;
}

/** Null for a card that names no day, or that asks for now. */
export function askDay(card: InboxCard, now: number, quietHours: QuietHoursConfig): AskDay | null {
  const { heading, item } = whenCardNeeded(card, now, personTimeZone() ?? undefined);
  if (!item || item.isNow) return null;
  const { atMs, day, is } = item;
  if (is === 'from' && atMs !== null) return { names: new Date(atMs).toISOString(), alertsAt: atMs, waits: atMs > now, isLate: false };
  const clock = (time: string) => momentOf(Date.parse(`${day.iso}T${time}:00Z`));
  const isLater = heading.standing === 'later';
  if (atMs === null) return { names: day.iso, alertsAt: clock(DAY_BEGINS), waits: isLater, isLate: false };
  const lastCall = Math.max(clock('00:00'), atMs - NOTICE_MS);
  const alertsAt = Math.min(clock(DAY_BEGINS), lastCall);
  const isLate = card.priority !== 'urgent' && [alertsAt, lastCall].every((time) => isQuietAt(quietHours, new Date(time)));
  return { names: day.iso, alertsAt, waits: isLater && !isLate, isLate };
}
