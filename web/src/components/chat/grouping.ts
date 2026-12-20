/** Pakistan time is a fixed UTC+5 with no daylight saving, so day math is plain arithmetic. */
const PKT_OFFSET_MS = 5 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

/** Messages from one sender this close together read as one burst and share a group. */
export const GROUP_WINDOW_MS = 5 * 60 * 1000;

export type ChatSide = 'in' | 'out';
export type ChatDelivery = 'pending' | 'queued' | 'sent' | 'read';
export type ChatVariant = 'message' | 'ask' | 'draft' | 'note';

export interface ChatMessage {
  id: string;
  /** `in` is the agent or the contact, on the left. `out` is the operator, on the right. */
  side: ChatSide;
  sender: string;
  sentAt: string | null;
  text: string;
  /** The server cut the text short; the whole message can be fetched. */
  truncated?: boolean;
  delivery?: ChatDelivery;
  variant?: ChatVariant;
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

/** The calendar day in Pakistan time, as `YYYY-MM-DD`. Null when the time is missing or bad. */
export function pktDayKey(iso: string | null): string | null {
  const ms = timeOf(iso);
  if (ms === null) return null;
  return new Date(ms + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Today`, `Yesterday`, or a short date such as `17 Dec` (with the year when it is not this one). */
export function datePillLabel(dayKey: string, nowMs: number = Date.now()): string {
  const today = new Date(nowMs + PKT_OFFSET_MS).toISOString().slice(0, 10);
  if (dayKey === today) return 'Today';
  const yesterday = new Date(nowMs + PKT_OFFSET_MS - DAY_MS).toISOString().slice(0, 10);
  if (dayKey === yesterday) return 'Yesterday';
  const [year, month, day] = dayKey.split('-').map(Number);
  const label = `${day} ${MONTHS[month - 1] ?? ''}`.trim();
  return year === Number(today.slice(0, 4)) ? label : `${label} ${year}`;
}

/** Clock time in Pakistan time, 24 hour: `14:05`. Empty when the time is missing or bad. */
export function pktClock(iso: string | null): string {
  const ms = timeOf(iso);
  if (ms === null) return '';
  return new Date(ms + PKT_OFFSET_MS).toISOString().slice(11, 16);
}

/**
 * Lay a conversation out as rows: a date row wherever the Pakistan-time day changes, then the
 * messages, each marked first and last of its group. A group is one sender's run of messages
 * with no more than five minutes between neighbours. An ask or a draft always stands alone.
 * Messages keep the order they came in: the server sends them oldest first.
 */
export function groupChatMessages(messages: ChatMessage[], nowMs: number = Date.now()): ChatRow[] {
  const rows: ChatRow[] = [];
  let lastDay: string | null = null;
  let previous: { message: ChatMessage; row: Extract<ChatRow, { type: 'message' }>; at: number | null } | null = null;

  for (const message of messages) {
    const day = pktDayKey(message.sentAt);
    const at = timeOf(message.sentAt);
    let dayChanged = false;
    if (day && day !== lastDay) {
      rows.push({ type: 'date', key: `date-${day}-${message.id}`, dayKey: day, label: datePillLabel(day, nowMs) });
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
      (previous.message.delivery === 'queued') === (message.delivery === 'queued') &&
      at !== null &&
      previous.at !== null &&
      Math.abs(at - previous.at) <= GROUP_WINDOW_MS;

    if (joins && previous) previous.row.last = false;
    const row: Extract<ChatRow, { type: 'message' }> = {
      type: 'message',
      key: message.id,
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
