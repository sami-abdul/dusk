
import type { CommsReaction } from '@dusk/shared/types';

/** Messages from one sender this close together read as one burst and share a group. */
export const GROUP_WINDOW_MS = 5 * 60 * 1000;

export type ChatSide = 'in' | 'out';
export type ChatDelivery = 'pending' | 'queued' | 'sent' | 'read';
/** `card` is what a card shows that no thread waited behind, such as due tasks. It stands above the conversation. */
export type ChatVariant = 'message' | 'ask' | 'card' | 'draft' | 'note';

export interface ChatMessage {
  id: string;
  /** `in` is the agent or the contact, on the left. `out` is the operator, on the right. */
  side: ChatSide;
  sender: string;
  /** The name on a message of the operator, where only that name says that they wrote it. */
  signed?: string;
  sentAt: string | null;
  text: string;
  /** The text was never Markdown, such as an error, and shows as it was written. */
  asWritten?: boolean;
  /** The server cut the text short; the whole message can be fetched. */
  truncated?: boolean;
  delivery?: ChatDelivery;
  variant?: ChatVariant;
  /** Its bubble, when that is on the page before the message is known. Without it the id names the bubble. */
  bubble?: string;
  /** Standing emoji reactions on this message, oldest first. */
  reactions?: CommsReaction[];
  /** What an agent got with these words from a card. `cut`: the server sent only a part of it. */
  along?: { text: string; cut: boolean };
}

export type ChatRow =
  | { type: 'date'; key: string; dayKey: string; label: string }
  | {
      type: 'message';
      key: string;
      message: ChatMessage;
      /** First of its group: shows the sender name and the full top corner. */
      first: boolean;
      /** Last of its group: carries the foot avatar. */
      last: boolean;
    };

function timeOf(iso: string | null): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const pad2 = (value: number) => String(value).padStart(2, '0');
const dayOf = (at: Date) => `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;

/** The calendar day on the viewer's clock, as `YYYY-MM-DD`. Null when the time is missing or bad. */
export function localDayKey(iso: string | null): string | null {
  const ms = timeOf(iso);
  if (ms === null) return null;
  return dayOf(new Date(ms));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Today`, `Yesterday`, or a short date such as `17 Dec` (with the year when it is not this one). */
export function datePillLabel(dayKey: string, nowMs: number = Date.now()): string {
  const now = new Date(nowMs);
  const today = dayOf(now);
  if (dayKey === today) return 'Today';
  now.setDate(now.getDate() - 1);
  if (dayKey === dayOf(now)) return 'Yesterday';
  const [year, month, day] = dayKey.split('-').map(Number);
  const label = `${day} ${MONTHS[month - 1] ?? ''}`.trim();
  return year === Number(today.slice(0, 4)) ? label : `${label} ${year}`;
}

/** Clock time on the viewer's clock, 24 hour: `14:05`. Empty when the time is missing or bad. */
export function localClock(iso: string | null): string {
  const ms = timeOf(iso);
  if (ms === null) return '';
  const at = new Date(ms);
  return `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

/**
 * Lay a conversation out as rows: a date row wherever the viewer's calendar day changes, then the
 * messages, each marked first and last of its group. A group is one sender's run of messages
 * with no more than five minutes between neighbours. An ask or a draft always stands alone.
 * Messages keep the order they came in: the server sends them oldest first.
 */
export function groupChatMessages(messages: ChatMessage[], nowMs: number = Date.now()): ChatRow[] {
  const rows: ChatRow[] = [];
  // A day's row keeps its key when earlier messages of that day join above it, so nothing remounts.
  const timesSeen = new Map<string, number>();
  let lastDay: string | null = null;
  let previous: { message: ChatMessage; row: Extract<ChatRow, { type: 'message' }>; at: number | null } | null = null;

  for (const message of messages) {
    const day = localDayKey(message.sentAt);
    const at = timeOf(message.sentAt);
    let dayChanged = false;
    if (day && day !== lastDay) {
      const nth = (timesSeen.get(day) ?? 0) + 1;
      timesSeen.set(day, nth);
      rows.push({ type: 'date', key: nth === 1 ? `date-${day}` : `date-${day}-${nth}`, dayKey: day, label: datePillLabel(day, nowMs) });
      lastDay = day;
      dayChanged = true;
    }

    const standsAlone = (m: ChatMessage) => (m.variant ?? 'message') !== 'message';
    const joins =
      previous !== null &&
      !dayChanged &&
      !standsAlone(message) &&
      !standsAlone(previous.message) &&
      previous.message.side === message.side &&
      previous.message.sender === message.sender &&
      previous.message.signed === message.signed &&
      (previous.message.delivery === 'queued') === (message.delivery === 'queued') &&
      at !== null &&
      previous.at !== null &&
      Math.abs(at - previous.at) <= GROUP_WINDOW_MS;

    if (joins && previous) previous.row.last = false;
    const row: Extract<ChatRow, { type: 'message' }> = {
      type: 'message',
      key: message.bubble ?? message.id,
      message,
      first: !joins,
      last: true,
    };
    rows.push(row);
    previous = { message, row, at };
  }
  return rows;
}

/**
 * Corner radii of a bubble, as `top-left top-right bottom-right bottom-left`. The corner at the
 * sender's foot is tight (5px), and inside a group the sender-side top corner tightens too, so
 * a burst reads as one stack. The operator's side is the mirror image.
 */
export function bubbleRadius(side: ChatSide, first: boolean): [number, number, number, number] {
  const top = first ? 18 : 5;
  return side === 'in' ? [top, 18, 18, 5] : [18, top, 5, 18];
}

/** Up to two initials for an avatar: `Partner One` gives `PO`, `agent` gives `A`. */
export function initialsOf(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/** A steady hue for a name, so one contact keeps one avatar colour. */
export function avatarHue(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return hash % 360;
}
