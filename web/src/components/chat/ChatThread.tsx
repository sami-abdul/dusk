import { useEffect, useMemo, useRef, type ReactNode, type Ref } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Tone } from '@/components/ToneBadge';
import { ChatBubble, DatePill } from './ChatBubble';
import { groupChatMessages, type ChatMessage, type ChatRow } from './grouping';
import { useStuckDatePills } from './useStuckDatePills';

interface DaySection {
  key: string;
  label: string | null;
  rows: Extract<ChatRow, { type: 'message' }>[];
}

function toSections(rows: ChatRow[]): DaySection[] {
  const sections: DaySection[] = [];
  for (const row of rows) {
    if (row.type === 'date') {
      sections.push({ key: row.key, label: row.label, rows: [] });
      continue;
    }
    if (sections.length === 0) sections.push({ key: 'undated', label: null, rows: [] });
    const section = sections[sections.length - 1];
    section.rows.push(row);
    // A card that waits since yesterday can ask with a message of today. Its question then goes to another day,
    // and takes the section along, for a person may be typing in it.
    if (row.message.variant === 'ask') section.key = 'ask';
  }
  return sections;
}

/**
 * A conversation as chat bubbles: grouped by sender, split by day with sticky date pills, the
 * agent or contact on the left and the operator on the right. It only lays the rows out. The
 * scrolling belongs to the `MessageScroller` it sits in, so the Inbox and Comms share it.
 */
export function ChatThread({
  messages,
  nowMs,
  channelIcon,
  showSenderNames,
  renderSender,
  faces,
  askRef,
  askTone = 'normal',
  askBadge = 'Needs you',
  cardBadge = askBadge,
  onLoadFull,
  renderBody,
  renderFooter,
  draftBadge = 'Draft, not sent',
  markedId = null,
  epoch = 0,
}: {
  messages: ChatMessage[];
  nowMs?: number;
  channelIcon?: LucideIcon;
  /** Name each inbound group. Defaults to on when more than one person writes on the left. */
  showSenderNames?: boolean;
  /** Draws a sender's name, where a press on it leads somewhere. */
  renderSender?: (name: string, message: ChatMessage) => ReactNode;
  /** Off leaves out the faces on the left, where the head already says who writes. */
  faces?: boolean;
  /** Receives the ask bubble's row, or the last one when nothing is asked, so the view can bring it on screen. */
  askRef?: Ref<HTMLDivElement>;
  askTone?: Tone;
  askBadge?: string;
  /** What stands on the bubble of the card itself, where it has one. Null for nothing. */
  cardBadge?: string | null;
  onLoadFull?: (id: string) => Promise<string>;
  /** A custom body for a message: the inline editor of a draft, for example. */
  renderBody?: (message: ChatMessage) => ReactNode;
  renderFooter?: (message: ChatMessage) => ReactNode;
  draftBadge?: string;
  /** The message a link led to. It is ringed for a moment, so the eye finds it. */
  markedId?: string | null;
  /** Another number once history has joined, so that none of it springs in. */
  epoch?: number;
}) {
  const rows = useMemo(() => groupChatMessages(messages, nowMs), [messages, nowMs]);
  const sections = useMemo(() => toSections(rows), [rows]);
  const manySenders = useMemo(
    () => new Set(messages.filter((m) => m.side === 'in').map((m) => m.sender)).size > 1,
    [messages]
  );
  const namesOn = showSenderNames ?? manySenders;

  // History that is there when the thread opens does not animate, nor does history that joins later.
  // What arrives at the end springs in. Never put the thread up anew for this: a person may be
  // writing in one of its bubbles, and the field would lose the caret in the middle of a word.
  const seen = useRef<{ epoch: number; ids: Set<string> } | null>(null);
  if (seen.current?.epoch !== epoch) seen.current = { epoch, ids: new Set(messages.map((m) => m.id)) };
  const { ids } = seen.current;
  let lastSeen = messages.length - 1;
  while (lastSeen >= 0 && !ids.has(messages[lastSeen].id)) lastSeen -= 1;
  const arrived = new Set(messages.slice(lastSeen + 1).map((m) => m.id));
  useEffect(() => {
    for (const m of messages) ids.add(m.id);
  }, [messages, ids]);

  const rootRef = useRef<HTMLDivElement>(null);
  useStuckDatePills(rootRef, sections.length);
  const opensAt = messages.findLast(({ variant }) => variant === 'ask') ?? messages.at(-1);

  return (
    <div ref={rootRef} data-chat-thread className="flex flex-col">
      {sections.map((section) => (
        <section key={section.key} data-chat-day={section.label ?? undefined} className="flex flex-col">
          {section.label && <DatePill label={section.label} />}
          {section.rows.map((row) => {
            const variant = row.message.variant ?? 'message';
            return (
              <ChatBubble
                key={row.key}
                ref={row.message === opensAt ? askRef : undefined}
                message={row.message}
                first={row.first}
                last={row.last}
                showSender={namesOn}
                renderSender={renderSender}
                channelIcon={channelIcon}
                face={faces}
                animateIn={arrived.has(row.message.id)}
                marked={row.message.id === markedId}
                tone={askTone}
                badge={
                  variant === 'ask'
                    ? askBadge
                    : variant === 'card'
                    ? (cardBadge ?? undefined)
                    : variant === 'draft'
                      ? draftBadge
                      : variant === 'note'
                        ? 'Internal comment'
                        : undefined
                }
                onLoadFull={onLoadFull}
                footer={renderFooter?.(row.message)}
              >
                {renderBody?.(row.message)}
              </ChatBubble>
            );
          })}
        </section>
      ))}
    </div>
  );
}
