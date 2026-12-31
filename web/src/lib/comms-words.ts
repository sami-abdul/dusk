import { BRAND, isSlackChannel, type CommsAbout, type CommsFact, type CommsPerson } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { localClock, localDayKey } from '@/components/chat/grouping';
import { hasClosedDraft, isComment, timeOf as momentOf, waitingSinceOf, type CommsThread } from './comms-people';
import { NoAnswerError } from './reach';
import type { CommsItem } from './types';

/** The sentences of the Comms screen. One place, so the list, the conversation and the panel agree. */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A day without a time, as a call record gives it: `2026-12-16`. */
const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const isDayOnly = (iso: string | null | undefined) => DAY_ONLY.test(iso ?? '');

const timeOf = (iso: string | null | undefined) => {
  const day = DAY_ONLY.exec(iso ?? '');
  // Noon on the reader's clock. As midnight in UTC it would be the day before west of it
  const ms = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 12).getTime() : Date.parse(iso ?? '');
  return Number.isFinite(ms) ? ms : null;
};
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Calendar days between two moments on the reader's clock. Positive when `ms` is in the past. */
function daysAgo(ms: number, nowMs: number): number {
  const day = (value: number) => {
    const at = new Date(value);
    return Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
  };
  return Math.round((day(nowMs) - day(ms)) / 86_400_000);
}

const dateOf = (ms: number, nowMs: number) => {
  const at = new Date(ms);
  const label = `${at.getDate()} ${MONTHS[at.getMonth()]}`;
  return at.getFullYear() === new Date(nowMs).getFullYear() ? label : `${label} ${at.getFullYear()}`;
};

/** A day inside a sentence: "today", "yesterday", "on Monday", "on 12 Dec". */
function dayWords(ms: number, nowMs: number): string {
  const days = daysAgo(ms, nowMs);
  if (days === 0) return 'today';
  if (Math.abs(days) === 1) return days > 0 ? 'yesterday' : 'tomorrow';
  return `on ${Math.abs(days) < 7 ? WEEKDAYS[new Date(ms).getDay()] : dateOf(ms, nowMs)}`;
}

/** The page's clock moves twice a minute, so what just came in can lie a moment ahead of it. */
const CLOCK_LAG_MS = 2 * MINUTE;

/** A moment inside a sentence: "3 hours ago", "yesterday at 14:05", "on Monday", "on 12 Dec". */
export function whenWords(iso: string | null | undefined, nowMs: number): string {
  const ms = timeOf(iso);
  if (ms === null) return '';
  if (isDayOnly(iso)) return dayWords(ms, nowMs);
  const ago = nowMs - ms;
  if (ago < -CLOCK_LAG_MS) return aheadWords(ms, nowMs);
  if (ago < MINUTE) return 'just now';
  if (ago < HOUR) return `${count(Math.floor(ago / MINUTE), 'minute')} ago`;
  const days = daysAgo(ms, nowMs);
  if (days === 0 || ago < 6 * HOUR) return `${count(Math.floor(ago / HOUR), 'hour')} ago`;
  if (days === 1) return `yesterday at ${localClock(iso!)}`;
  if (days < 7) return `on ${WEEKDAYS[new Date(ms).getDay()]}`;
  return `on ${dateOf(ms, nowMs)}`;
}

function aheadWords(ms: number, nowMs: number): string {
  const clock = localClock(new Date(ms).toISOString());
  const days = -daysAgo(ms, nowMs);
  if (days === 0) return `today at ${clock}`;
  if (days === 1) return `tomorrow at ${clock}`;
  if (days < 7) return `on ${WEEKDAYS[new Date(ms).getDay()]} at ${clock}`;
  return `on ${dateOf(ms, nowMs)} at ${clock}`;
}

/** A moment that stands alone, as under a line: "3 hours ago", "Friday", "12 Dec". */
export const momentWords = (iso: string | null | undefined, nowMs: number) => whenWords(iso, nowMs).replace(/^on /, '');

/** When something planned takes place: "today at 15:00", "tomorrow at 09:30". */
export function plannedWords(iso: string | null | undefined, nowMs: number): string {
  const ms = timeOf(iso);
  return ms === null ? '' : (isDayOnly(iso) ? dayWords : aheadWords)(ms, nowMs).replace(/^on /, '');
}

/** What the panel says for a fact, with the time that belongs to it: "WhatsApp, 3 hours ago". */
export function factWords({ label, value, at }: CommsFact, nowMs: number): string {
  const ms = timeOf(at);
  if (ms === null) return value;
  // After "since" stands a day
  const when = /\bsince$/i.test(label) ? dayWords(ms, nowMs).replace(/^on /, '') : momentWords(at, nowMs);
  return [value, when].filter(Boolean).join(', ');
}

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** How a photo, a voice note or a file stands in a stored message: `[Photo] The room before the move`. */
const MEDIA_RE = /^\[(Photo|Video|Voice note|Contact|Location|Document|Sticker)\]\s*/;

/** A photo or a file in a message, and the words that came with it. */
export function mediaIn(text: string): { label: string; caption: string } | null {
  const match = MEDIA_RE.exec(text);
  return match && { label: match[1], caption: text.slice(match[0].length).trim() };
}

/** A message where only one line shows: "Photo: The room before the move". In a group its sender stands before it. */
export function plainLine(text: string): string {
  const [, sender = '', said = text] = /^([^:[\]\n]{1,60}: )(\[[\s\S]*)$/.exec(text) ?? [];
  const media = mediaIn(said);
  return !media ? text : `${sender}${media.label}${media.caption && `: ${media.caption}`}`;
}

/** The start of a text, letter by letter as it was written, and never half of an emoji. */
export function startOf(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

/** The first words of a text, for a sentence that has to say which one it means. */
export const excerptOf = (text: string, max = 90): string => startOf(plainWords(text), max);

/** The facts that say who someone is. The others, such as your own address, mean nothing without their label. */
const WHO = new Set(['Email', 'Phone', 'Who writes here']);

/** Who someone is in one short line, where the panel is folded away. */
export const aboutLine = (about: CommsAbout | null) =>
  about?.facts.filter(({ label }) => WHO.has(label)).slice(0, 2).map(({ value }) => value).join(' · ') || null;

/** The start of a stretch of time: "since 09:12", "since yesterday", "since Monday", "since 12 Dec". */
export function sinceWords(iso: string | null | undefined, nowMs: number): string {
  const ms = timeOf(iso);
  if (ms === null) return '';
  const days = daysAgo(ms, nowMs);
  if (days <= 0) return `since ${isDayOnly(iso) ? 'today' : localClock(iso!)}`;
  if (days === 1) return 'since yesterday';
  if (days < 7) return `since ${WEEKDAYS[new Date(ms).getDay()]}`;
  return `since ${dateOf(ms, nowMs)}`;
}

/** The narrow form in a row: "now", "12m", "3h", "2d", then a date. */
export function shortAge(iso: string | null | undefined, nowMs: number): string {
  const ms = timeOf(iso);
  if (ms === null) return '';
  const ago = Math.max(0, nowMs - ms);
  if (ago < MINUTE) return 'now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)}m`;
  if (ago < 24 * HOUR) return `${Math.floor(ago / HOUR)}h`;
  const days = daysAgo(ms, nowMs);
  return days < 7 ? `${Math.max(1, days)}d` : dateOf(ms, nowMs);
}

/** The whole moment, for a tooltip: "Mon 14 Dec, 09:12". */
export function fullMoment(iso: string | null | undefined): string {
  const ms = timeOf(iso);
  if (ms === null) return '';
  const at = new Date(ms);
  const day = `${WEEKDAYS[at.getDay()].slice(0, 3)} ${at.getDate()} ${MONTHS[at.getMonth()]}`;
  return isDayOnly(iso) ? day : `${day}, ${localClock(iso!)}`;
}

export const isToday = (iso: string | null | undefined, nowMs: number) =>
  Boolean(iso) && localDayKey(iso!) === localDayKey(new Date(nowMs).toISOString());

/** Small words in a person's name, or before what somebody added to it. "Parcel notices" has another one, so it names no person. */
const SMALL_IN_NAMES = new Set(('af al av bin bint da das de del della den der des di do dos du el ibn la las le los ten ter van vom von zu zum zur ' +
  'at aus from of the via').split(' '));

/**
 * What to call someone in a sentence: a person's first name. A group, an address, a call and a machine
 * keep theirs in full. The `~` before a name that somebody gave themselves in WhatsApp stays with the full name.
 */
export function shortName(person: Pick<CommsPerson, 'kind' | 'name'> & Partial<Pick<CommsPerson, 'conversations'>>): string {
  const { kind, conversations } = person;
  if (kind === 'group') return person.name;
  const name = person.name.replace(/^~\s*(?=\S)/, '');
  if (name.includes('@') || /^[+\d]/.test(name)) return name;
  if (conversations?.length && conversations.every((conversation) => conversation.kind === 'call')) return name;
  const words = name.split(/\s+/);
  // "Reyes, Dana" puts the first name last
  if (words.length > 1 && words[0].endsWith(',')) return words[1];
  if (/^\p{Lu}/u.test(name) && words.some((word) => /^\p{Ll}/u.test(word) && !SMALL_IN_NAMES.has(word))) return name;
  return words.length > 1 && Array.from(words[0]).length > 1 && !words[0].endsWith('.') ? words[0] : name;
}

export type Turn = 'you' | 'draft' | 'them' | 'none';

/** Who has the next move, as the row says it. Nobody's turn is said with the date alone. */
export const TURN_WORDS: Record<Turn, string> = { you: 'Your turn', draft: 'Draft', them: 'Their turn', none: '' };

export interface Standing {
  turn: Turn;
  /** The state in two or three words. */
  lead: string;
  /** Who did what and when, in one sentence. */
  detail: string;
}

/** The operator's newest standing reaction on somebody else's message in this conversation. */
function lastOwnReaction(item: CommsItem | null) {
  const messages = item?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].isOperator) continue;
    const reaction = messages[i].reactions?.findLast((r) => r.by === 'you');
    if (reaction) return reaction;
  }
  return null;
}

/** Why nobody has the next move, for a conversation that rests. */
function restingLine(item: CommsItem | null, name: string, nowMs: number): string {
  const when = whenWords(item?.lastActivityAt ?? item?.updatedAt, nowMs);
  if (!item) return '';
  if (item.direction === 'outbound_draft') return `You sent the last message ${whenWords(item.updatedAt, nowMs)}.`;
  switch (item.waitReason) {
    case 'operator_reacted': {
      const reaction = lastOwnReaction(item);
      if (!reaction) return 'You reacted to the last message.';
      const reactedWhen = reaction.at ? whenWords(reaction.at, nowMs) : '';
      return reactedWhen ? `You reacted with ${reaction.emoji} ${reactedWhen}.` : `You reacted with ${reaction.emoji}.`;
    }
    case 'automated': return `An automated message came ${when}. It needs no answer.`;
    case 'acknowledged': return `${name} closed it with thanks ${when}.`;
    case 'call': return `A call took place ${when}.`;
    case 'unparsed': return `A note was filed ${when}.`;
    case 'archive_backfill': return `Older messages, the last one came ${when}.`;
    case 'bridge_stub': return `A system notice came ${when}. It needs no answer.`;
    case 'handled_by_team': return `A teammate answered. The last message came ${when}.`;
    case 'for_someone_else': return `The last message came ${when}. It was for somebody else.`;
    case 'resolved_by_reconciler': return `It was answered already. The last message came ${when}.`;
    case 'dismissed': return `You dismissed it. The last message came ${when}.`;
    default: return `The last message came ${when}.`;
  }
}

/** What the page knows about a conversation beyond its data. */
export interface StandingContext {
  status?: 'open' | 'archived' | 'gone';
  /** When an answer went out from here, if nothing else waits and nobody wrote since. */
  answeredAt?: string | null;
}

/** How much older a wait has to be than the last message before a sentence names both. */
const WAIT_APART_MS = HOUR;

/** For a draft that closed while the operator was in the middle of it. Beside others its first words say which one. */
const sayBelow = ({ drafts }: CommsThread) =>
  `Say below whether you sent ${drafts.length > 1 ? `“${excerptOf(drafts[0].item?.fullText ?? '', 40)}”` : 'it'}.`;

/** Since when they wait in this conversation. The list says the same when they wait nowhere else. */
function waitStart(person: CommsPerson, thread: CommsThread): string | null {
  const here = thread.entries.filter(({ conversation }) => conversation.next === 'you');
  const everywhere = person.conversations.filter(({ next }) => next === 'you');
  if (person.waitingSince && here.length === everywhere.length) return person.waitingSince;
  const starts = here.map(({ conversation, item }) => (item && waitingSinceOf(item)) ?? conversation.lastActivityAt);
  return starts.sort((a, b) => momentOf(a) - momentOf(b))[0] ?? null;
}

/** The line above the messages: whose turn it is in this conversation, and why. */
export function standingOf(
  person: CommsPerson, thread: CommsThread, nowMs: number, { status = 'open', answeredAt = null }: StandingContext = {}
): Standing {
  const name = shortName(person);
  const newest = [...thread.entries].reverse();
  const closed = hasClosedDraft(thread);
  if (answeredAt) {
    const answered = `You answered ${whenWords(answeredAt, nowMs)}.`;
    if (status === 'archived') return { turn: 'none', lead: 'Archived', detail: answered };
    if (status === 'open' && closed) return { turn: 'draft', lead: 'Draft closed', detail: `${answered} ${sayBelow(thread)}` };
    if (status === 'open' && thread.drafts.length > 0) return { turn: 'draft', lead: 'Draft to check', detail: `${answered} The draft below was not sent.` };
    // Whether somebody answers in a channel is known only when they mention the operator
    const inChannel = newest.some(({ item }) => item && isSlackChannel(item));
    return inChannel ? { turn: 'none', lead: 'Answered', detail: answered } : { turn: 'them', lead: 'Their turn', detail: answered };
  }
  if (status === 'gone') return { turn: 'none', lead: 'Closed', detail: 'This is how it last looked.' };
  if (status === 'archived') {
    const at = newest[0]?.item?.updatedAt ?? thread.drafts[0]?.item?.updatedAt ?? thread.sent?.item?.updatedAt;
    return { turn: 'none', lead: 'Archived', detail: at ? `It was put away ${whenWords(at, nowMs)}.` : 'It was put away.' };
  }
  if (thread.next === 'you') {
    const waiting = newest.find(({ conversation }) => conversation.next === 'you');
    const last = waiting?.item?.messages?.filter((message) => !message.isOperator && !isComment(waiting.item!, message)).at(-1);
    const wroteAt = last?.sentAt ?? waiting?.item?.lastInboundAt ?? waiting?.conversation.lastActivityAt ?? thread.lastActivityAt;
    const who = person.kind === 'group' && last ? shortName({ kind: 'person', name: last.sender }) : name;
    const since = waitStart(person, thread);
    const long = momentOf(wroteAt) - momentOf(since) >= WAIT_APART_MS && since ? ` ${sinceWords(since, nowMs)}` : '';
    const drafted = thread.drafts.length > 0;
    // A draft that was older than their message went out after it, or an answer left something open
    const yours = waiting?.item?.messages?.filter((message) => message.isOperator && !isComment(waiting.item!, message)).at(-1);
    const wroteSince = Math.max(momentOf(yours?.sentAt), momentOf(thread.sent?.conversation.lastActivityAt)) > momentOf(wroteAt);
    const answer = closed ? `A draft closed. ${sayBelow(thread)}`
      : wroteSince ? `You wrote since, ${drafted ? 'and an answer is drafted below' : 'but this is still open'}.`
      : long ? `No answer${long}${drafted ? ', one is drafted below' : ''}.`
      : drafted ? 'An answer is drafted below.' : 'No answer yet.';
    return { turn: 'you', lead: 'Your turn', detail: `${who} wrote ${whenWords(wroteAt, nowMs)}. ${answer}` };
  }
  if (thread.next === 'draft' && closed) return { turn: 'draft', lead: 'Draft closed', detail: sayBelow(thread) };
  if (thread.next === 'draft') {
    const at = whenWords(thread.drafts[0]?.conversation.lastActivityAt, nowMs);
    return { turn: 'draft', lead: 'Draft to check', detail: `An agent wrote it ${at}. Nothing was sent.` };
  }
  if (thread.next === 'them') {
    return { turn: 'them', lead: 'Their turn', detail: `You wrote ${whenWords(thread.lastActivityAt, nowMs)}. No answer yet.` };
  }
  const item = newest[0]?.item ?? thread.sent?.item ?? null;
  return { turn: 'none', lead: 'Nothing open', detail: restingLine(item, name, nowMs) };
}

/** How fresh the messages are, for the title line: "Last checked 2 min ago". */
export function readWords(iso: string | null | undefined, nowMs: number): string {
  const ms = timeOf(iso);
  // A server that has not read anything yet reports the start of the epoch
  if (ms === null || ms < 946_684_800_000) return 'Not checked yet';
  const ago = nowMs - ms;
  if (ago < MINUTE) return 'Last checked just now';
  if (ago < HOUR) return `Last checked ${Math.floor(ago / MINUTE)} min ago`;
  return `Last checked ${whenWords(iso, nowMs)}`;
}

/** Where an answer goes, inside a sentence: "by email", "in WhatsApp". */
export function onChannel(channel: string): string {
  const name = channel.trim();
  return /^e?-?mail$/i.test(name) ? 'by email' : `in ${name || 'the channel'}`;
}

/** What a failed request says. When nothing answered, the browser's own words would help nobody. */
export function errorWords(error: unknown, then = 'Try again in a moment.'): string {
  if (error instanceof Error && error.message && !(error instanceof TypeError)) return error.message;
  const why = error instanceof NoAnswerError ? error.message : `${BRAND.name} did not answer.`;
  return `${why} ${then}`.trim();
}
