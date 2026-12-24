import { groupCommsPeople } from '@/lib/comms';
import { readDirectory, withHeldDrafts, type PeopleDirectory } from '@/lib/comms-people';
import type { CommsItem, CommsMessage, DashboardSnapshot, InboxCard } from '@/lib/types';

/** Made-up conversations for the tests of the Comms screen. */

export const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const MINUTE = 60_000;
export const HOUR = 60;
export const DAY = 24 * HOUR;
export const ago = (minutes: number) => new Date(NOW - minutes * MINUTE).toISOString();

/** `[minutes ago, who, text]`. Anyone but "me" and "them" is named as they are. */
type Line = [minutesAgo: number, who: string, text: string, more?: Partial<CommsMessage>];

export interface ChatSpec extends Partial<Omit<CommsItem, 'messages'>> {
  id: string;
  contact: string;
  lines: Line[];
  /** Whether they wait on an answer. Left out, the last line decides. */
  waits?: boolean;
}

export function chat({ id, contact, lines, waits, ...more }: ChatSpec): CommsItem {
  const messages: CommsMessage[] = lines.map(([minutesAgo, who, text, extra], i) => ({
    id: `${id}-m${i + 1}`,
    sender: who === 'me' ? 'Operator' : who === 'them' ? contact : who,
    isOperator: who === 'me',
    sentAt: ago(minutesAgo),
    text,
    ...extra,
  }));
  const last = messages.at(-1);
  const waiting = waits ?? !last?.isOperator;
  return {
    id,
    workspace: 'studio',
    channel: 'WhatsApp',
    direction: waiting ? 'inbound' : 'waiting_external',
    state: waiting ? 'needs_reply' : 'waiting',
    waitReason: waiting ? null : 'operator_replied',
    conversationKey: `test:${id}`,
    sourceMessageId: last?.id ?? null,
    lastInboundAt: messages.findLast((message) => !message.isOperator)?.sentAt ?? null,
    lastActivityAt: last?.sentAt ?? ago(0),
    contact,
    subject: contact,
    preview: last?.text ?? '',
    fullText: messages.map((message) => `${message.sender}: ${message.text}`).join('\n'),
    messages,
    sourceFile: null,
    threadId: null,
    threadLink: null,
    createdAt: messages[0]?.sentAt ?? ago(0),
    updatedAt: last?.sentAt ?? ago(0),
    ...more,
  };
}

export function draft({ id, contact, minutesAgo = 10, text = 'Hi, Thursday works for us.', ...more }: Partial<CommsItem> & {
  id: string;
  contact: string;
  minutesAgo?: number;
  text?: string;
}): CommsItem {
  return {
    id,
    workspace: 'studio',
    channel: 'WhatsApp',
    direction: 'outbound_draft',
    state: 'pending_review',
    contact,
    subject: `Draft reply for ${contact}`,
    preview: text.slice(0, 80),
    fullText: text,
    sourceMessageId: null,
    sourceFile: null,
    threadId: `thread-${id}`,
    threadLink: `t3-thread://v2/env-test/thread-${id}`,
    createdAt: ago(minutesAgo),
    updatedAt: ago(minutesAgo),
    ...more,
  };
}

/** A card in Needs you that carries a draft. */
export const draftCard = (item: CommsItem, metadata: Record<string, unknown> = { commsId: item.id }): InboxCard =>
  ({ id: `card-${item.id}`, status: 'open', kind: 'outbound_draft', workspace: item.workspace, threadId: item.threadId, metadata }) as unknown as InboxCard;

export function snapshotOf(comms: CommsItem[], more: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    syncedAt: ago(2),
    workspaces: [{ id: 'studio', label: 'Studio' }, { id: 'northwind', label: 'Northwind' }],
    cards: [],
    workstreams: [],
    health: [],
    subscriptions: [],
    comms,
    people: groupCommsPeople(comms),
    ...more,
  } as unknown as DashboardSnapshot;
}

export const directoryOf = (comms: CommsItem[], cards: InboxCard[] = [], workspace = 'all'): PeopleDirectory =>
  readDirectory(snapshotOf(comms, { cards }), workspace);

/** The same after a draft closed that the operator was in the middle of. The server still stores it. */
export function closedMeanwhile(held: CommsItem, others: CommsItem[], {
  state = 'archived' as CommsItem['state'], unheard = false, workspace = 'all',
} = {}): PeopleDirectory {
  const person = directoryOf([...others, held]).people.find(({ conversations }) => conversations.some(({ itemId }) => itemId === held.id))!;
  return withHeldDrafts(directoryOf([...others, { ...held, state }], [], workspace), [{ item: held, person, unheard }], workspace);
}
