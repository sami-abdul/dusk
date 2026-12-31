/**
 * Single source of truth for when the person is needed next, shared by Needs you,
 * Workstreams, navigation badges, and alerts. Pure functions with no Node or browser
 * globals; every calendar day and clock is computed in `timeZone` (the viewer's own
 * time zone when omitted).
 */

import { isFlowCard } from './flow.js';
import type { AskRead } from './contracts/asks.js';
import type { Needed } from './contracts/needed.js';
import type { InboxCard, NeedsOperatorItem, RunFailure } from './types.js';

/** Cards that offer something and report no fault: a tidying plan or a machine to connect. */
export const OFFER_CHECK_IDS = new Set<unknown>(['pick-tidying-plan', 'maintenance-plan', 'connect-machine']);

/** Whether a card is an offer rather than a fault or blocked work. */
export const isOfferCard = ({ metadata }: Partial<Pick<InboxCard, 'metadata'>>): boolean =>
  OFFER_CHECK_IDS.has(metadata?.checkId);

/** How long T3 may take to have an agent go on once the limit that stopped it is over. */
const GOES_ON_WITHIN_MS = 2 * 60_000;

/** Whether a failed run waits for nobody, because T3 has its agent go on by itself once a limit is over. */
export function goesOnByItself(
  { kind, metadata }: Partial<Pick<InboxCard, 'kind' | 'metadata'>>, nowMs = Date.now()
): boolean {
  const { goesOn, limitEndsAt } = (metadata?.failure ?? {}) as Partial<RunFailure>;
  return kind === 'failed_run' && Boolean(goesOn && limitEndsAt && nowMs < Date.parse(limitEndsAt) + GOES_ON_WITHIN_MS);
}

/** Day-based buckets for Needs you and Workstreams, ordered top to bottom. */
export type WhenBucketKind = 'overdue' | 'today' | 'tomorrow' | 'day' | 'month' | 'no_date' | 'flow';

/** Coarse urgency standing of a heading, for styling and badges. */
export type WhenStanding = 'overdue' | 'today' | 'later' | 'no_date';

/** A visible list heading derived from a schedule. */
export interface WhenHeading {
  /** Stable identifier: `overdue`, `today`, `tomorrow`, `day:YYYY-MM-DD`, `month:YYYY-MM`, or `no_date`. */
  id: string;
  kind: WhenBucketKind;
  /** Plain heading label: `Overdue`, `Today`, `Tomorrow`, `Tue 29 Dec`, `January`, or `No date`. */
  label: string;
  /** Coarse standing: `overdue`, `today`, `later`, or `no_date`. */
  standing: WhenStanding;
}

/**
 * Plain schedule point used by both cards and non-card rows (such as Workstreams' `nextNeeded`).
 * `now: true` means something already stands still and waits today even without a date;
 * when `day` and `at` are both null and `now` is false, the item stands under `No date`.
 */
export interface WhenPoint {
  day: string | null;
  at: string | null;
  is?: Needed['is'];
  now?: boolean;
}

/** A civil calendar day independent of DST or host timezone. */
export interface CalendarDay {
  year: number;
  month: number;
  day: number;
  /** `YYYY-MM-DD`. */
  iso: string;
  /** Integer civil day number (`Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)`). */
  ordinal: number;
}

/** Resolved schedule for one dated item or card-level deadline. */
export interface ItemWhen {
  /** Whether the person is needed by this time (`by`) or starting from it (`from`). */
  is: Needed['is'];
  /** Local civil day in `timeZone`. */
  day: CalendarDay;
  /** True only when a concrete clock time was given. Date-only schedules never show `00:00` or `18:00`. */
  hasTime: boolean;
  /** Exact epoch millisecond when `hasTime` is true; `null` for date-only schedules. */
  atMs: number | null;
  /** Epoch millisecond used for deadline comparisons (exact `atMs`, or end of `day` in `timeZone` when date-only). */
  deadlineMs: number;
  /** True when the item explicitly asks for `Now`. */
  isNow: boolean;
  /** Bucket heading for this item at `nowMs` in `timeZone`. */
  heading: WhenHeading;
}

/** Resolved schedule and bucket placement for an open card. */
export interface CardWhen {
  bucket: WhenBucketKind;
  heading: WhenHeading;
  /** Non-null when the card has a date (from an unanswered item or card deadline). */
  item: ItemWhen | null;
  /** The open question that puts the card there. Null for a card without questions, and for a schedule point. */
  ask: NeedsOperatorItem | null;
  /** True when the card counts in the Overdue + Today sidebar and phone badges. */
  countsToday: boolean;
  /** Something on it can be answered now: an item without a day, or one that is overdue, for today or until some time today. */
  asksNow: boolean;
}

/** Formatted chip for a card row or an individual decision item. */
export interface WhenChip {
  label: string;
  tone: 'overdue' | 'soon' | 'later';
  ms: number | null;
}

export type ScheduleCard = Partial<
  Pick<
    InboxCard,
    'id' | 'kind' | 'priority' | 'threadId' | 'dueAt' | 'defaultDeadlinePkt' | 'askMessageId' | 'items' | 'metadata' | 'askReading' | 'request'
  >
> & { part?: CardPart };

/** The questions of a card that one of its rows has, by their places on the card. */
export interface CardPart {
  /** The first question under the day of the row, answered or not. It names the row, also once questions beside it are answered. */
  first: number;
  /** The open questions of the row, and the answered ones that no other row has. Each question of a card is in one row. */
  shows: readonly number[];
}

/** One row of the list: a card, and which of its questions stand there. Without a `part` it has all of them. */
export type CardRow = InboxCard & { part?: CardPart };

/** Names a row among all of the list, and with it what is typed there. It never is the ID of another card. */
export const placeKey = (cardId: string, first = 0): string => (first === 0 ? cardId : `${cardId}~${first}`);
export const rowKey = ({ id, part }: Pick<CardRow, 'id' | 'part'>): string => placeKey(id, part?.first);

export type ScheduleItem = Partial<Pick<NeedsOperatorItem, 'deadlineAt' | 'deadlinePkt' | 'needed' | 'reading'>>;

const DAY_MS = 86_400_000;
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_IN_LABEL_RE = /:|\d\s*(?:am|pm)\b/i;

const BUCKET_RANK: Record<WhenBucketKind, number> = {
  overdue: 0,
  today: 1,
  tomorrow: 2,
  day: 3,
  month: 4,
  no_date: 5,
  flow: 6,
};

/** Non-blocking card kinds that stand under `No date` when undated and not urgent. */
const NON_BLOCKING_KINDS = new Set<InboxCard['kind']>(['linked_item', 'tracker_triage']);
/** The last word of an agent that goes on with its work or is done with it. After any other it has stopped. */
const GOES_ON = new Set<unknown>(['RUNNING', 'DONE']);

const utcWeekdayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' });
const utcMonthShortFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'short' });
const utcMonthLongFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long' });

interface ZoneFormatters {
  parts: Intl.DateTimeFormat;
  clock: Intl.DateTimeFormat;
}
const zoneFormatters = new Map<string, ZoneFormatters>();

function formattersForZone(timeZone?: string): ZoneFormatters {
  const key = timeZone ?? '';
  let found = zoneFormatters.get(key);
  if (!found) {
    found = {
      parts: new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }),
      clock: new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    };
    zoneFormatters.set(key, found);
  }
  return found;
}

function makeDay(year: number, month: number, day: number): CalendarDay {
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return {
    year,
    month,
    day,
    iso: `${String(year).padStart(4, '0')}-${mm}-${dd}`,
    ordinal: Math.floor(Date.UTC(year, month - 1, day) / DAY_MS),
  };
}

/** Parses a strict `YYYY-MM-DD` civil date, returning null for malformed or impossible dates. */
export function parseIsoDay(raw: string | null | undefined): CalendarDay | null {
  if (!raw) return null;
  const match = ISO_DAY_RE.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return makeDay(year, month, day);
}

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function localPartsOf(ms: number, timeZone?: string): LocalDateTimeParts {
  const parts = formattersForZone(timeZone).parts.formatToParts(ms);
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
  }
  return { year, month, day, hour, minute, second };
}

/** Returns the civil calendar day of `ms` in `timeZone` (or the viewer's local zone when omitted). */
export function calendarDayOf(ms: number, timeZone?: string): CalendarDay {
  const { year, month, day } = localPartsOf(ms, timeZone);
  return makeDay(year, month, day);
}

/** Formats `ms` as `HH:mm` (24-hour) in `timeZone`. */
export function formatClock(ms: number, timeZone?: string): string {
  const raw = formattersForZone(timeZone).clock.format(ms);
  return raw.startsWith('24:') ? `00:${raw.slice(3)}` : raw;
}

/** Formats a civil calendar day as `Tue 29 Dec` (no comma). */
export function formatWeekdayDay(day: CalendarDay): string {
  const noonUtc = Date.UTC(day.year, day.month - 1, day.day, 12, 0, 0);
  return `${utcWeekdayFmt.format(noonUtc)} ${day.day} ${utcMonthShortFmt.format(noonUtc)}`;
}

/** Formats a civil calendar day as `29 Dec`. */
export function formatDayMonth(day: CalendarDay): string {
  const noonUtc = Date.UTC(day.year, day.month - 1, day.day, 12, 0, 0);
  return `${day.day} ${utcMonthShortFmt.format(noonUtc)}`;
}

/** Formats a civil calendar day as `Fri`. */
export function formatWeekdayShort(day: CalendarDay): string {
  const noonUtc = Date.UTC(day.year, day.month - 1, day.day, 12, 0, 0);
  return utcWeekdayFmt.format(noonUtc);
}

/** Formats a month heading (`January`, or `December 2027` when a year is needed to avoid ambiguity). */
export function formatMonthHeading(day: CalendarDay, today: CalendarDay): string {
  const noonUtc = Date.UTC(day.year, day.month - 1, day.day, 12, 0, 0);
  const name = utcMonthLongFmt.format(noonUtc);
  const needsYear = day.year > today.year + 1 || (day.year > today.year && day.month >= today.month);
  return needsYear ? `${name} ${day.year}` : name;
}

/** Computes the UTC offset in ms for `timeZone` at a given instant (`localAsUtc - utcMs`). */
function zoneOffsetMs(utcMs: number, timeZone?: string): number {
  const p = localPartsOf(utcMs, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** Returns the epoch ms for `23:59:59.999` on `day` in `timeZone` (DST-safe). */
export function endOfDayMs(day: CalendarDay, timeZone?: string): number {
  const targetLocalAsUtc = Date.UTC(day.year, day.month - 1, day.day, 23, 59, 59);
  const guess = targetLocalAsUtc - zoneOffsetMs(Date.UTC(day.year, day.month - 1, day.day, 12, 0, 0), timeZone);
  const refined = targetLocalAsUtc - zoneOffsetMs(guess, timeZone);
  return refined + 999;
}

/**
 * Returns milliseconds until the next local midnight in `timeZone` (plus a tiny buffer so `Date.now()`
 * is guaranteed to be on the new calendar day). Works across DST 23h/25h days and skipped midnights.
 */
export function msUntilNextMidnight(nowMs = Date.now(), timeZone?: string): number {
  const nextOrdinal = calendarDayOf(nowMs, timeZone).ordinal + 1;
  let lo = nowMs;
  let hi = nowMs + 26 * 3_600_000;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2);
    if (calendarDayOf(mid, timeZone).ordinal >= nextOrdinal) hi = mid;
    else lo = mid;
  }
  return Math.max(1000, hi - nowMs + 50);
}

/** What has a day can be answered now, unless that day is ahead or it is only possible from later today. */
const isOpenNow = (item: ItemWhen, nowMs: number) =>
  item.heading.standing !== 'later' && !(item.is === 'from' && item.atMs !== null && item.atMs > nowMs);

/** Computes the day heading for a dated schedule at `nowMs` in `timeZone`. */
export function headingForSchedule(
  args: { day: CalendarDay; is: Needed['is']; hasTime: boolean; atMs: number | null },
  nowMs = Date.now(),
  timeZone?: string
): WhenHeading {
  const today = calendarDayOf(nowMs, timeZone);
  const diff = args.day.ordinal - today.ordinal;

  if (args.is === 'by') {
    const isOverdue = args.hasTime && args.atMs !== null ? args.atMs < nowMs : diff < 0;
    if (isOverdue) return { id: 'overdue', kind: 'overdue', label: 'Overdue', standing: 'overdue' };
  } else {
    // `from` is not a deadline: once its day or moment has arrived, it is ready Today.
    const isReady = args.hasTime && args.atMs !== null ? args.atMs <= nowMs : diff <= 0;
    if (isReady) return { id: 'today', kind: 'today', label: 'Today', standing: 'today' };
  }

  if (diff <= 0) return { id: 'today', kind: 'today', label: 'Today', standing: 'today' };
  if (diff === 1) return { id: 'tomorrow', kind: 'tomorrow', label: 'Tomorrow', standing: 'later' };
  if (diff <= 13) return { id: `day:${args.day.iso}`, kind: 'day', label: formatWeekdayDay(args.day), standing: 'later' };
  const monthKey = `${String(args.day.year).padStart(4, '0')}-${String(args.day.month).padStart(2, '0')}`;
  return { id: `month:${monthKey}`, kind: 'month', label: formatMonthHeading(args.day, today), standing: 'later' };
}

const TODAY_HEADING: WhenHeading = { id: 'today', kind: 'today', label: 'Today', standing: 'today' };
const NO_DATE_HEADING: WhenHeading = { id: 'no_date', kind: 'no_date', label: 'No date', standing: 'no_date' };

/** Resolves a plain `WhenPoint` (`{ day, at, is?, now? }`) into a `CardWhen`-compatible placement. */
export function resolveWhenPoint(
  point: WhenPoint | null | undefined,
  nowMs = Date.now(),
  timeZone?: string
): CardWhen {
  if (!point || typeof point !== 'object') {
    return { bucket: 'no_date', heading: NO_DATE_HEADING, item: null, ask: null, countsToday: false, asksNow: true };
  }
  const is: Needed['is'] = point.is === 'from' ? 'from' : 'by';
  const parsedAt = point.at ? Date.parse(point.at) : NaN;
  let item: ItemWhen | null = null;
  if (Number.isFinite(parsedAt)) {
    const day = calendarDayOf(parsedAt, timeZone);
    item = {
      is,
      day,
      hasTime: true,
      atMs: parsedAt,
      deadlineMs: parsedAt,
      isNow: false,
      heading: headingForSchedule({ day, is, hasTime: true, atMs: parsedAt }, nowMs, timeZone),
    };
  } else {
    const day = parseIsoDay(point.day);
    if (day) {
      item = {
        is,
        day,
        hasTime: false,
        atMs: null,
        deadlineMs: endOfDayMs(day, timeZone),
        isNow: false,
        heading: headingForSchedule({ day, is, hasTime: false, atMs: null }, nowMs, timeZone),
      };
    }
  }

  if (item) {
    // When `now` is explicitly set (something already stands still today) and the point is not overdue,
    // keep the date on `item` while placing the row under Today if it would otherwise be later.
    const heading = point.now && item.heading.kind !== 'overdue' ? TODAY_HEADING : item.heading;
    const bucket = heading.kind;
    return {
      bucket,
      heading,
      item: heading === item.heading ? item : { ...item, heading },
      ask: null,
      countsToday: bucket === 'overdue' || bucket === 'today',
      asksNow: Boolean(point.now) || isOpenNow(item, nowMs),
    };
  }

  if (point.now) {
    return { bucket: 'today', heading: TODAY_HEADING, item: null, ask: null, countsToday: true, asksNow: true };
  }
  return { bucket: 'no_date', heading: NO_DATE_HEADING, item: null, ask: null, countsToday: false, asksNow: true };
}

/**
 * Heading for a plain `{ day, at, is?, now? }` schedule point at `nowMs` in `timeZone`:
 * key (`id`), label (`Overdue`, `Today`, `Tomorrow`, `Tue 29 Dec`, `January`, `No date`),
 * bucket kind, and standing (`overdue`, `today`, `later`, `no_date`).
 */
export function whenHeadingOf(point: WhenPoint | null | undefined, nowMs = Date.now(), timeZone?: string): WhenHeading {
  return resolveWhenPoint(point, nowMs, timeZone).heading;
}

/** Orders two plain `{ day, at, is?, now? }` schedule points for a place that can name only the first, see `compareNextWhen`. */
export function compareWhenPoints(
  a: WhenPoint | null | undefined,
  b: WhenPoint | null | undefined,
  nowMs = Date.now(),
  timeZone?: string
): number {
  return compareNextWhen(resolveWhenPoint(a, nowMs, timeZone), resolveWhenPoint(b, nowMs, timeZone));
}

/**
 * Plain words for one `{ day, at, is?, now? }` schedule point inside a sentence:
 * `"today, 14:00"`, `"tomorrow"`, `"Tue 29 Dec, 08:00"`, `"Tue 29 Dec"` (no time when only the
 * day is known), `"today"` when `now` is set with no date, or `""` when undated and not `now`.
 */
export function whenWordsInSentence(
  point: WhenPoint | null | undefined,
  nowMs = Date.now(),
  timeZone?: string
): string {
  const resolved = resolveWhenPoint(point, nowMs, timeZone);
  if (!resolved.item) return resolved.bucket === 'today' ? 'today' : '';
  const today = calendarDayOf(nowMs, timeZone);
  const diff = resolved.item.day.ordinal - today.ordinal;
  const dayText = diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : formatWeekdayDay(resolved.item.day);
  if (resolved.item.hasTime && resolved.item.atMs !== null) {
    return `${dayText}, ${formatClock(resolved.item.atMs, timeZone)}`;
  }
  return dayText;
}

/** Resolves a structured `Needed` object into an `ItemWhen` at `nowMs` in `timeZone`. */
export function resolveNeeded(needed: Needed | null | undefined, nowMs = Date.now(), timeZone?: string): ItemWhen | null {
  if (!needed || typeof needed !== 'object') return null;
  const is: Needed['is'] = needed.is === 'from' ? 'from' : 'by';
  const parsedAt = needed.at ? Date.parse(needed.at) : NaN;
  if (Number.isFinite(parsedAt)) {
    const day = calendarDayOf(parsedAt, timeZone);
    return {
      is,
      day,
      hasTime: true,
      atMs: parsedAt,
      deadlineMs: parsedAt,
      isNow: false,
      heading: headingForSchedule({ day, is, hasTime: true, atMs: parsedAt }, nowMs, timeZone),
    };
  }
  const day = parseIsoDay(needed.day);
  if (!day) return null;
  return {
    is,
    day,
    hasTime: false,
    atMs: null,
    deadlineMs: endOfDayMs(day, timeZone),
    isNow: false,
    heading: headingForSchedule({ day, is, hasTime: false, atMs: null }, nowMs, timeZone),
  };
}

function isDateOnlyLabel(label: string | null | undefined): boolean {
  if (!label) return false;
  const trimmed = label.trim();
  if (!trimmed || trimmed.toLowerCase() === 'now') return false;
  return !CLOCK_IN_LABEL_RE.test(trimmed);
}

/** Resolves a legacy `(at, label)` deadline pair into an `ItemWhen`. */
export function resolveLegacyDeadline(
  at: string | null | undefined,
  label: string | null | undefined,
  nowMs = Date.now(),
  timeZone?: string
): ItemWhen | null {
  if (label && label.trim() === 'Now') {
    const day = calendarDayOf(nowMs, timeZone);
    return {
      is: 'by',
      day,
      hasTime: true,
      atMs: nowMs,
      deadlineMs: nowMs,
      isNow: true,
      heading: TODAY_HEADING,
    };
  }

  // Exact civil date string in `label` (such as tracker dueDate "2026-12-29") or bare `at`.
  const exactDay = parseIsoDay(label) ?? parseIsoDay(at);
  if (exactDay) {
    return {
      is: 'by',
      day: exactDay,
      hasTime: false,
      atMs: null,
      deadlineMs: endOfDayMs(exactDay, timeZone),
      isNow: false,
      heading: headingForSchedule({ day: exactDay, is: 'by', hasTime: false, atMs: null }, nowMs, timeZone),
    };
  }

  const parsedAt = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(parsedAt)) return null;

  const day = calendarDayOf(parsedAt, timeZone);
  if (isDateOnlyLabel(label)) {
    return {
      is: 'by',
      day,
      hasTime: false,
      atMs: null,
      deadlineMs: endOfDayMs(day, timeZone),
      isNow: false,
      heading: headingForSchedule({ day, is: 'by', hasTime: false, atMs: null }, nowMs, timeZone),
    };
  }

  return {
    is: 'by',
    day,
    hasTime: true,
    atMs: parsedAt,
    deadlineMs: parsedAt,
    isNow: false,
    heading: headingForSchedule({ day, is: 'by', hasTime: true, atMs: parsedAt }, nowMs, timeZone),
  };
}

/**
 * Resolves when a single open item is needed. `item.needed` always takes precedence over
 * legacy `deadlineAt` / `deadlinePkt`.
 */
export function whenItemNeeded(
  item: ScheduleItem | null | undefined,
  nowMs = Date.now(),
  timeZone?: string
): ItemWhen | null {
  if (!item || typeof item !== 'object') return null;
  if (item.needed) {
    const resolved = resolveNeeded(item.needed, nowMs, timeZone);
    if (resolved) return resolved;
  }
  return resolveLegacyDeadline(item.deadlineAt, item.deadlinePkt, nowMs, timeZone);
}

/** Compares two dated `ItemWhen` values: earliest heading/day first, timed before date-only on the same day. */
export function compareItemWhen(a: ItemWhen, b: ItemWhen): number {
  const bucketDiff = BUCKET_RANK[a.heading.kind] - BUCKET_RANK[b.heading.kind];
  if (bucketDiff !== 0) return bucketDiff;
  if (a.heading.kind === 'overdue') {
    // Earlier overdue moment/day comes first.
    const aMs = a.hasTime && a.atMs !== null ? a.atMs : a.deadlineMs;
    const bMs = b.hasTime && b.atMs !== null ? b.atMs : b.deadlineMs;
    if (aMs !== bMs) return aMs - bMs;
  }
  const dayDiff = a.day.ordinal - b.day.ordinal;
  if (dayDiff !== 0) return dayDiff;
  // On the same day: timed asks (by clock) come before date-only asks.
  if (a.hasTime !== b.hasTime) return a.hasTime ? -1 : 1;
  if (a.atMs !== null && b.atMs !== null && a.atMs !== b.atMs) return a.atMs - b.atMs;
  // Deadlines (`by`) before start windows (`from`) at the exact same time.
  if (a.is !== b.is) return a.is === 'by' ? -1 : 1;
  return 0;
}

function answeredMapOf(card: Pick<ScheduleCard, 'askMessageId' | 'metadata'>): Record<string, unknown> {
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  if ('items' in obj && obj.items && typeof obj.items === 'object') {
    const storedAskId = typeof obj.askMessageId === 'string' ? obj.askMessageId : null;
    const currentAskId = card.askMessageId ?? null;
    if (storedAskId !== currentAskId) return {};
    return obj.items as Record<string, unknown>;
  }
  return obj;
}

/** The questions of a card that have no answer yet. */
export function remainingItemsOf(card: Pick<ScheduleCard, 'askMessageId' | 'items' | 'metadata' | 'part'>): NeedsOperatorItem[] {
  return openPlacesOf(card).map((place) => card.items![place]);
}

/** Where they stand on the card. */
export function openPlacesOf(card: Pick<ScheduleCard, 'askMessageId' | 'items' | 'metadata' | 'part'>): number[] {
  const items = Array.isArray(card.items) ? card.items : [];
  if (items.length === 0) return [];
  const answered = answeredMapOf(card);
  return items.flatMap((item, place) =>
    (item && typeof item === 'object' && !(String(place) in answered) && (!card.part || card.part.shows.includes(place)) ? [place] : []));
}

/** Whether the picked plan read that this ask waits for nobody: what is left of it are offers. */
function waitsForNobody({ askMessageId, metadata }: ScheduleCard): boolean {
  const read = metadata?.askRead as Partial<AskRead> | undefined;
  return read?.needsYou === false && (read.askMessageId ?? null) === (askMessageId ?? null);
}

/** True when an undated card holds nobody up and therefore belongs under `No date` rather than `Today`. */
export function isNonBlockingUndatedCard(card: ScheduleCard, nowMs = Date.now()): boolean {
  if (card.priority === 'urgent') return false;
  if (goesOnByItself(card, nowMs)) return true;
  if (card.kind && NON_BLOCKING_KINDS.has(card.kind)) return true;
  // An agent that has stopped is held up by all it asks, also by a review or a merge.
  if (card.kind === 'pr_review' && (!card.threadId || GOES_ON.has(card.metadata?.closingState))) return true;
  if (isOfferCard(card)) return true;
  if (card.askReading?.needsYou === false || waitsForNobody(card)) return true;
  const remaining = remainingItemsOf(card);
  if (remaining.length > 0 && remaining.every((item) => item.reading?.kind === 'offer')) return true;
  return false;
}

/** Older cards may store a clock only at card level, not on individual items. */
const questionsHaveDays = (card: ScheduleCard): boolean =>
  (Array.isArray(card.items) ? card.items : []).some(
    (item) =>
      Boolean(item && typeof item === 'object') &&
      (Boolean(item.needed) || Boolean(item.deadlineAt) || item.deadlinePkt?.trim() === 'Now')
  );

/**
 * Resolves when an open card is needed, returning its heading (`Overdue`, `Today`, `Tomorrow`,
 * `Tue 29 Dec`, `January`, or `No date`), earliest open item schedule (if any), and whether
 * it counts in the Overdue + Today badge. What the agent of a card asks stands in that card, so
 * whichever of the two is needed first decides.
 */
export function whenCardNeeded(card: ScheduleCard, nowMs = Date.now(), timeZone?: string): CardWhen {
  if (isFlowCard(card)) return {
    bucket: 'flow', heading: { id: 'flow', kind: 'flow', label: 'Flow', standing: 'today' },
    item: null, ask: null, countsToday: true, asksNow: true,
  };
  const own = whenItselfNeeded(card, nowMs, timeZone);
  const asked = card.request?.ask ? whenItselfNeeded(card.request.ask, nowMs, timeZone) : own;
  return compareCardWhen(asked, own) < 0 ? asked : own;
}

function whenItselfNeeded(card: ScheduleCard, nowMs: number, timeZone?: string): CardWhen {
  const all = Array.isArray(card.items) ? card.items : [];
  const open = remainingItemsOf(card);
  const days = open.map((item) => whenItemNeeded(item, nowMs, timeZone));
  const itemsHaveDays = questionsHaveDays(card);
  // An open item without a day waits now, also beside one that is for a later day.
  const holdsNobodyUp = isNonBlockingUndatedCard(card, nowMs);
  const undated = open.find((item, index) => !days[index] && item.reading?.kind !== 'offer');
  const waitsNow = itemsHaveDays && !holdsNobodyUp && undated !== undefined;
  if (!itemsHaveDays && (all.length === 0 || open.length > 0)) {
    days.push(resolveLegacyDeadline(card.dueAt, card.defaultDeadlinePkt, nowMs, timeZone));
  }

  const item = days.filter((day) => day !== null).sort(compareItemWhen)[0] ?? null;
  const placed = item && !(waitsNow && item.heading.standing === 'later') ? item : null;
  const heading = placed?.heading ?? (holdsNobodyUp ? NO_DATE_HEADING : TODAY_HEADING);
  return {
    bucket: heading.kind,
    heading,
    item: placed,
    // A date of the card as a whole is behind those of its questions, and belongs to the first of them.
    ask: (placed ? open[days.indexOf(placed)] : undated) ?? open[0] ?? null,
    countsToday: heading.kind === 'overdue' || heading.kind === 'today',
    asksNow: waitsNow || days.some((day) => day !== null && isOpenNow(day, nowMs)),
  };
}

/**
 * The same for each open question of a card that has a day of its own, or that an agent waits for now, in the order of the
 * card. Where the card as a whole has the date there is only that one.
 */
export function whenQuestionsNeeded(card: ScheduleCard, nowMs = Date.now(), timeZone?: string): CardWhen[] {
  if (!questionsHaveDays(card)) return [whenCardNeeded(card, nowMs, timeZone)];
  const holdsNobodyUp = isNonBlockingUndatedCard(card, nowMs);
  return remainingItemsOf(card).flatMap((ask) => {
    const item = whenItemNeeded(ask, nowMs, timeZone);
    if (!item && (holdsNobodyUp || ask.reading?.kind === 'offer')) return [];
    const heading = item?.heading ?? TODAY_HEADING;
    const countsToday = heading.kind === 'overdue' || heading.kind === 'today';
    return [{ bucket: heading.kind, heading, item, ask, countsToday, asksNow: !item || isOpenNow(item, nowMs) }];
  });
}

/** Agents ask several things at once on these. Every other card is about one thing, whatever its agent asks beside it. */
const ASKS_BY_DAY = new Set<InboxCard['kind']>(['decision', 'auth_grant']);

/**
 * The rows of a card in the list: one for each heading that its open questions stand under, the one that is needed first
 * first. A question without a day stands under Today while its agent waits for it, and else under No date. A card with one
 * row and no other row before it comes back as it is.
 */
export function rowsOfCard(card: InboxCard, nowMs = Date.now(), timeZone?: string): CardRow[] {
  const items = Array.isArray(card.items) ? card.items : [];
  if (items.length < 2 || card.status !== 'open' || card.request || card.source === 'health' || !ASKS_BY_DAY.has(card.kind) || !questionsHaveDays(card)) return [card];
  const open = openPlacesOf(card);
  if (open.length === 0) return [card];
  const holdsNobodyUp = isNonBlockingUndatedCard(card, nowMs);
  const headings = items.map((item) => {
    const isOffer = item?.reading?.kind === 'offer' && card.priority !== 'urgent';
    return (whenItemNeeded(item, nowMs, timeZone)?.heading ?? (holdsNobodyUp || isOffer ? NO_DATE_HEADING : TODAY_HEADING)).id;
  });
  const ids = [...new Set(open.map((place) => headings[place]))];
  const all = items.map((_, place) => place);
  if (ids.length === 1) {
    const first = headings.indexOf(ids[0]);
    return first === 0 ? [card] : [{ ...card, part: { first, shows: all } }];
  }
  const placed = ids
    .map((id) => ({ id, when: whenCardNeeded({ ...card, part: { first: 0, shows: open.filter((place) => headings[place] === id) } }, nowMs, timeZone) }))
    .sort((a, b) => compareCardWhen(a.when, b.when));
  return placed.map(({ id }, row) => ({
    ...card,
    part: { first: headings.indexOf(id), shows: all.filter((place) => headings[place] === id || (row === 0 && !ids.includes(headings[place]))) },
  }));
}

/** True when a card falls under `Overdue` or `Today` and counts in the Needs you badge. */
export function isNeededTodayOrOverdue(card: ScheduleCard, nowMs = Date.now(), timeZone?: string): boolean {
  return whenCardNeeded(card, nowMs, timeZone).countsToday;
}

/** Sort rank for a bucket kind (`overdue` = 0 .. `no_date` = 5). */
export function whenBucketRank(kind: WhenBucketKind): number {
  return BUCKET_RANK[kind];
}

/** Compares two `CardWhen` results in list order: bucket first, then earliest day/time, dated before undated. */
export function compareCardWhen(a: CardWhen, b: CardWhen): number {
  const bucketDiff = BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket];
  if (bucketDiff !== 0) return bucketDiff;
  if (a.item && b.item) return compareItemWhen(a.item, b.item);
  if (a.item !== b.item) return a.item ? -1 : 1;
  return 0;
}

/** Overdue, then what waits now and has no time, then the rest. */
const nextRank = ({ bucket, item }: CardWhen): number => (bucket === 'overdue' ? 0 : bucket === 'today' && (item?.isNow ?? true) ? 1 : 2);

/**
 * Compares two of them for a place that can name only the first, such as a row of Workstreams: whoever stands still now goes
 * before an hour that is still to come. A list that shows all of them keeps to `compareCardWhen`.
 */
export const compareNextWhen = (a: CardWhen, b: CardWhen): number => nextRank(a) - nextRank(b) || compareCardWhen(a, b);

function formatDurationCompact(absMs: number): string {
  const mins = Math.max(1, Math.round(absMs / 60_000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return `${hrs}h`;
  const days = Math.round(hrs / 24);
  return `${days}d`;
}

/**
 * Formats an `ItemWhen` into the compact chip shown on a queue row or decision item.
 * Date-only schedules never display a fabricated clock time such as `00:00` or `18:00`.
 */
export function formatWhenChip(item: ItemWhen | null, nowMs = Date.now(), timeZone?: string): WhenChip {
  if (!item) return { label: 'No deadline', tone: 'later', ms: null };
  const today = calendarDayOf(nowMs, timeZone);
  const dayDiff = item.day.ordinal - today.ordinal;

  if (item.is === 'from') {
    if (item.hasTime && item.atMs !== null) {
      const delta = item.atMs - nowMs;
      if (delta <= 0) return { label: 'Now', tone: 'soon', ms: item.atMs };
      const clock = formatClock(item.atMs, timeZone);
      const dayText =
        dayDiff <= 0
          ? 'today'
          : dayDiff === 1
            ? 'tomorrow'
            : dayDiff <= 5
              ? formatWeekdayShort(item.day)
              : formatDayMonth(item.day);
      return {
        label: `From ${dayText} ${clock}`,
        tone: delta <= DAY_MS ? 'soon' : 'later',
        ms: item.atMs,
      };
    }
    if (dayDiff <= 0) return { label: 'Today', tone: 'soon', ms: item.deadlineMs };
    const dayText = dayDiff === 1 ? 'tomorrow' : formatDayMonth(item.day);
    return { label: `From ${dayText}`, tone: 'later', ms: item.deadlineMs };
  }

  // `is === 'by'`
  if (item.isNow) return { label: 'Now', tone: 'soon', ms: item.deadlineMs };

  if (item.hasTime && item.atMs !== null) {
    const delta = item.atMs - nowMs;
    if (delta < 0) return { label: `Overdue ${formatDurationCompact(-delta)}`, tone: 'overdue', ms: item.atMs };
    if (delta === 0) return { label: 'Now', tone: 'soon', ms: item.atMs };
    const clock = formatClock(item.atMs, timeZone);
    const dayText =
      dayDiff <= 0
        ? 'Today'
        : delta >= 6 * DAY_MS
          ? formatDayMonth(item.day)
          : formatWeekdayShort(item.day);
    return {
      label: `Due ${dayText} ${clock}`,
      tone: delta <= DAY_MS ? 'soon' : 'later',
      ms: item.atMs,
    };
  }

  // Date-only `by`
  if (dayDiff < 0) {
    return { label: `Overdue ${-dayDiff}d`, tone: 'overdue', ms: item.deadlineMs };
  }
  if (dayDiff === 0) {
    return { label: 'Due Today', tone: 'soon', ms: item.deadlineMs };
  }
  return {
    label: `Due ${formatDayMonth(item.day)}`,
    tone: dayDiff <= 1 ? 'soon' : 'later',
    ms: item.deadlineMs,
  };
}

/**
 * Formats the calm summary shown when no open card is Overdue or Today:
 * `"Nothing needs you today. Next: Tue 29 Dec, 08:00, <title>."` (omitting time when date-only),
 * or `"Nothing needs you today."` when all remaining open cards have no date.
 * Returns `null` when `nextCard` is already needed today or overdue.
 */
export function formatNextNeededLine(
  nextCard: ScheduleCard | null | undefined,
  title: string,
  nowMs = Date.now(),
  timeZone?: string
): string | null {
  if (!nextCard) return null;
  const when = whenCardNeeded(nextCard, nowMs, timeZone);
  if (when.countsToday) return null;
  if (!when.item) return 'Nothing needs you today.';

  const today = calendarDayOf(nowMs, timeZone);
  const diff = when.item.day.ordinal - today.ordinal;
  const dayText = diff === 1 ? 'Tomorrow' : formatWeekdayDay(when.item.day);
  const clock = when.item.hasTime && when.item.atMs !== null ? formatClock(when.item.atMs, timeZone) : null;
  const cleanTitle = title.trim().replace(/\.+$/, '');
  const pieces = [dayText, ...(clock ? [clock] : []), ...(cleanTitle ? [cleanTitle] : [])];
  return `Nothing needs you today. Next: ${pieces.join(', ')}.`;
}

/**
 * When a card is needed, as an alert says it: `"Needed today, 14:00"`, `"Needed today"`, `"Needed since Mon 28 Dec"` for one
 * from before, or `"Needed tomorrow by 07:05"` on the evening before an early deadline.
 */
export function neededWords(card: ScheduleCard, nowMs = Date.now(), timeZone?: string): string {
  const { item } = whenCardNeeded(card, nowMs, timeZone);
  if (!item) return '';
  const at = item.atMs === null ? null : new Date(item.atMs).toISOString();
  const words = whenWordsInSentence({ day: item.day.iso, at, is: item.is }, nowMs, timeZone);
  const ahead = item.day.ordinal - calendarDayOf(nowMs, timeZone).ordinal;
  return `Needed ${ahead < 0 ? 'since ' : ''}${ahead > 0 && item.is === 'by' ? words.replace(', ', ' by ') : words}`;
}

/** The same for several cards in one alert: `"today"`, `"by tomorrow morning"` or `"by tomorrow"` on the evening before, or `""` when they differ. */
export function neededTogether(cards: readonly ScheduleCard[], nowMs = Date.now(), timeZone?: string): string {
  const today = calendarDayOf(nowMs, timeZone).ordinal;
  const items = cards.map((card) => whenCardNeeded(card, nowMs, timeZone).item);
  const ahead = items.map((item) => (item?.day.ordinal ?? today) - today);
  if (!ahead.every((days) => days > 0)) return ahead.every((days) => days === 0) ? 'today' : '';
  // Twelve hours after a time of the morning it is still the same day.
  const isMorning = items.every((item) => item && item.atMs !== null && calendarDayOf(item.atMs + 12 * 3_600_000, timeZone).ordinal === item.day.ordinal);
  return isMorning ? 'by tomorrow morning' : 'by tomorrow';
}
