import type { QuietHoursConfig } from '@dusk/shared/types';
import { whenCardNeeded } from '@dusk/shared/when-needed';
import { isQuietAt } from '../onboarding/quiet-hours.js';
import { momentOf, personTimeZone } from '../person-time.js';
import type { InboxCard } from '../types.js';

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
  /** It is still to come, so the ask alerts then and not before. */
  waits: boolean;
  /** The quiet hours would hold that alert until the deadline is near. So the ask alerts as it comes. */
  isLate: boolean;
}

/** Null for a card that names no day, or that asks for now. */
export function askDay(card: InboxCard, now: number, quietHours: QuietHoursConfig): AskDay | null {
  const { heading, item, asksNow } = whenCardNeeded(card, now, personTimeZone() ?? undefined);
  if (!item || item.isNow) return null;
  const { atMs, day, is } = item;
  if (is === 'from' && atMs !== null) return { names: new Date(atMs).toISOString(), alertsAt: atMs, waits: atMs > now && !asksNow, isLate: false };
  const clock = (time: string, days = 0) => momentOf(Date.parse(`${day.iso}T${time}:00Z`) + days * DAY_MS);
  const isLater = heading.standing === 'later';
  const morning = clock(DAY_BEGINS);
  if (atMs === null) return { names: day.iso, alertsAt: morning, waits: isLater, isLate: false };
  const lastCall = atMs - NOTICE_MS;
  const isHeld = (time: number) => card.priority !== 'urgent' && isQuietAt(quietHours, new Date(time));
  const isEarly = atMs < clock(EARLY_UNTIL) || (isHeld(morning) && isHeld(lastCall));
  const alertsAt = isEarly ? clock(EVENING, -1) : morning;
  const isLate = isHeld(alertsAt) && isHeld(lastCall);
  return { names: day.iso, alertsAt, waits: isLater && alertsAt > now && !isLate, isLate };
}
